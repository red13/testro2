import { EventEmitter } from 'node:events'
import type { Connection, DeviceNode, SimConfig, SimEvent } from '../../src/shared/model'

/** 仮想時間（ms、0 以上の整数）。実際の時刻とは関係なく、エンジンが進める */
export type VirtualTime = number

/** 予約したタイマーを取り消す関数 */
export type Cancel = () => void

/** ノードの振る舞いから使える操作 */
export type NodeContext = {
  /** 現在の仮想時間 */
  readonly now: VirtualTime
  readonly nodeId: string
  /**
   * 接続先のノードへデータを送る。同じ時刻のうちに、送った順に届く（コネクションに遅延（#125）があれば、その分だけ後に届く）。
   * 送れるのは、どちら向きでもコネクションがあるノードだけ（受信への応答を返せるように）
   */
  send(to: string, bytes: Uint8Array): void
  /**
   * delay（ms）後に fn を呼ぶ。0 なら同じ時刻のうちに、いま予約済みの処理のあとで呼ぶ。
   * fn が Promise を返したら、終わるまで次のイベントに進まない
   */
  after(delay: VirtualTime, fn: () => void | Promise<void>): Cancel
  /** period（ms）ごとに fn を呼ぶ。最初の呼び出しは first（既定は period）後 */
  every(period: VirtualTime, fn: () => void | Promise<void>, options?: { first?: VirtualTime }): Cancel
}

/**
 * ノードの振る舞い。ここにライブラリ（デバイスホスト）の呼び出しなどをつなぐ。
 * OS のタイマーや sleep は使わず、時刻にかかわる処理は ctx.after / ctx.every で行う。
 * Promise を返した場合、エンジンはそれが終わるまで次のイベントに進まない（別プロセスの返事を待つため）
 */
export type NodeBehavior = {
  /** 実行開始時（仮想時間 0）に、構成のノード順で呼ばれる */
  start?(ctx: NodeContext): void | Promise<void>
  /** データを受信したときに呼ばれる */
  receive?(ctx: NodeContext, message: { from: string; bytes: Uint8Array }): void | Promise<void>
}

export type EngineOptions = {
  /**
   * 1つの時刻で処理するイベント数の上限。超えたら、メッセージが同じ時刻のうちに
   * 無限に往復しているとみなして実行を止める
   */
  maxEventsPerInstant?: number
}

export type RunResult = {
  /** 実行を終えた時点の仮想時間 */
  now: VirtualTime
  /** stopWhen で止まったか */
  stopped: boolean
}

type EngineEvents = {
  /** 送受信・エラー（通信ログと同じ形。vt に仮想時間が入る） */
  event: [SimEvent]
  /** ある時刻に処理すべきイベントがすべて終わった（小さな静止状態）。判定はここで行う */
  settled: [{ time: VirtualTime }]
}

/**
 * コネクションの故障（#124）。シナリオの fault で起こす。
 * drop：捨てる（'all' は解くまですべて、数は次の N 件）。corrupt：化かす（同じ）。delayMs：遅延に足す
 */
export type ConnectionFault = { drop?: 'all' | number; corrupt?: 'all' | number; delayMs?: number }

type Scheduled = {
  at: VirtualTime
  /** 予約した順番。同じ時刻のイベントはこの順に処理する */
  seq: number
  run: () => void | Promise<void>
  cancelled: boolean
}

const DEFAULT_MAX_EVENTS_PER_INSTANT = 10_000

const assertTime = (value: number, name: string, allowZero: boolean) => {
  if (!Number.isInteger(value) || value < 0 || (!allowZero && value === 0)) {
    throw new Error(`${name} は ${allowZero ? '0 以上' : '1 以上'}の整数（ms）で指定してください: ${value}`)
  }
}

/**
 * 仮想時間で動く実行エンジン。
 *
 * - イベントを時刻順（同じ時刻なら予約した順）に1つずつ処理する。実際には待たない
 * - ある時刻のイベントがすべて終わったら 'settled' を通知し、次のイベントの時刻まで一気に進める
 * - 処理順は構成のノード順と予約順だけで決まるので、同じ構成・同じ振る舞いなら毎回同じ結果になる
 *
 * Electron に依存しないので、単体でテストできる。
 */
export class VirtualEngine extends EventEmitter<EngineEvents> {
  /** (at, seq) の昇順に並べたイベントキュー */
  private readonly queue: Scheduled[] = []
  private seq = 0
  private current: VirtualTime = 0
  private started = false
  /** runUntil の実行中か（同時に2つ動かさない） */
  private busy = false
  private readonly nodes: DeviceNode[]
  private readonly connections: Connection[]
  private readonly maxEventsPerInstant: number
  /** 動いている周期タイマー（every）と、その周期。シナリオの判定範囲（cycles）の基準に使う */
  private readonly timers = new Map<object, VirtualTime>()
  /** コネクションID → 故障（#124） */
  private readonly faults = new Map<string, ConnectionFault>()
  /** 止めているノード（#124）。受信・タイマー・開始処理を呼ばず、届いたデータは捨てる */
  private readonly stopped = new Set<string>()

  constructor(
    config: SimConfig,
    private readonly behaviors: Record<string, NodeBehavior>,
    options: EngineOptions = {},
  ) {
    super()
    this.nodes = config.nodes
    this.connections = config.connections
    this.maxEventsPerInstant = options.maxEventsPerInstant ?? DEFAULT_MAX_EVENTS_PER_INSTANT
  }

  /** 現在の仮想時間 */
  get now(): VirtualTime {
    return this.current
  }

  /** 動いている周期タイマー（every で登録し、まだ取り消していないもの）の周期の一覧 */
  periods(): VirtualTime[] {
    return [...this.timers.values()]
  }

  /**
   * 仮想時間 end まで実行する。end までにイベントがなくなっても、時刻は end まで進める。
   * stopWhen を渡すと、各時刻の処理が終わる（settled）たびに呼び、true ならそこで止める
   */
  async runUntil(end: VirtualTime, options: { stopWhen?: (time: VirtualTime) => boolean } = {}): Promise<RunResult> {
    assertTime(end, '終了時刻', true)
    if (end < this.current) throw new Error(`終了時刻 ${end} が現在の時刻 ${this.current} より前です`)
    if (this.busy) throw new Error('前の実行が終わる前に、次の実行を始めることはできません')

    this.busy = true
    try {
      if (!this.started) this.start()

      while (true) {
        const next = this.peekTime()
        if (next === undefined || next > end) break

        this.current = next
        await this.processInstant()
        this.emit('settled', { time: this.current })
        if (options.stopWhen?.(this.current)) return { now: this.current, stopped: true }
      }
      this.current = end
      return { now: this.current, stopped: false }
    } finally {
      this.busy = false
    }
  }

  /** 現在の時刻から duration（ms）だけ実行する */
  async runFor(duration: VirtualTime, options: { stopWhen?: (time: VirtualTime) => boolean } = {}): Promise<RunResult> {
    assertTime(duration, '実行時間', true)
    return this.runUntil(this.current + duration, options)
  }

  /**
   * ノード from から to へ、外部（画面やシナリオ）の操作としてデータを送る。
   * 現在の時刻のイベントとして予約され、次の runUntil で処理される
   */
  inject(from: string, to: string, bytes: Uint8Array): void {
    if (!this.started) this.start()
    this.send(from, to, bytes)
  }

  /**
   * ノード a と b の間のコネクションに故障を起こす（#124）。前の故障に重ねる（同じ種類は置き換える）。
   * コネクションがなければエラー
   */
  setConnectionFault(a: string, b: string, fault: ConnectionFault): void {
    const connection = this.findConnection(a, b)
    if (!connection) throw new Error(`${this.name(a)} と ${this.name(b)} の間にコネクションがありません`)
    this.faults.set(connection.id, { ...this.faults.get(connection.id), ...fault })
  }

  /** ノードを止める・再開する（#124）。止めている間の状態（変数・タイマー）はそのまま残る */
  setNodeStopped(nodeId: string, stopped: boolean): void {
    if (stopped) this.stopped.add(nodeId)
    else this.stopped.delete(nodeId)
  }

  /** 故障を解く（#124）。指定がなければすべて */
  clearFaults(target: { between?: [string, string]; node?: string } = {}): void {
    if (target.between) {
      const connection = this.findConnection(...target.between)
      if (connection) this.faults.delete(connection.id)
    }
    if (target.node) this.stopped.delete(target.node)
    if (!target.between && !target.node) {
      this.faults.clear()
      this.stopped.clear()
    }
  }

  /** 故障の「次の N 件」を1つ使う。使ったら true */
  private take(fault: ConnectionFault, key: 'drop' | 'corrupt'): boolean {
    const v = fault[key]
    if (v === 'all') return true
    if (typeof v === 'number' && v > 0) {
      fault[key] = v - 1
      return true
    }
    return false
  }

  /** 各ノードの start を、仮想時間 0 のイベントとして構成のノード順に予約する */
  private start() {
    this.started = true
    for (const node of this.nodes) {
      const behavior = this.behaviors[node.id]
      if (behavior?.start) {
        this.schedule(0, () => this.call(node.id, () => behavior.start!(this.context(node.id))))
      }
    }
  }

  /** 現在の時刻のイベントを、途中で同じ時刻に追加されたものも含めてすべて、1つずつ順に処理する */
  private async processInstant() {
    let count = 0
    while (this.peekTime() === this.current) {
      const event = this.queue.shift()!
      if (event.cancelled) continue
      if (++count > this.maxEventsPerInstant) {
        const message = `仮想時間 ${this.current}ms で ${this.maxEventsPerInstant} 件を超えるイベントが発生しました。` +
          'メッセージが同じ時刻のうちに無限に往復している可能性があります'
        this.emitEvent({ type: 'error', message })
        throw new Error(message)
      }
      await event.run()
    }
  }

  private peekTime(): VirtualTime | undefined {
    // 取り消し済みのイベントは先頭から捨てる
    while (this.queue.length > 0 && this.queue[0].cancelled) this.queue.shift()
    return this.queue[0]?.at
  }

  /** イベントを予約する。同じ時刻のイベントのうちでは最後に並ぶ */
  private schedule(at: VirtualTime, run: () => void): Scheduled {
    const event: Scheduled = { at, seq: this.seq++, run, cancelled: false }
    // at が同じものの後ろに入れる（seq は単調増加なので、これで (at, seq) の昇順になる）
    let lo = 0
    let hi = this.queue.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (this.queue[mid].at <= at) lo = mid + 1
      else hi = mid
    }
    this.queue.splice(lo, 0, event)
    return event
  }

  private context(nodeId: string): NodeContext {
    const engine = this
    return {
      get now() {
        return engine.current
      },
      nodeId,
      send: (to, bytes) => this.send(nodeId, to, bytes),
      after: (delay, fn) => {
        assertTime(delay, '待ち時間', true)
        const event = this.schedule(this.current + delay, () => this.call(nodeId, fn))
        return () => {
          event.cancelled = true
        }
      },
      every: (period, fn, options = {}) => {
        assertTime(period, '周期', false)
        const first = options.first ?? period
        assertTime(first, '最初の呼び出しまでの時間', true)
        let next: Scheduled | null = null
        let cancelled = false
        const tick = () => {
          if (cancelled) return
          // 次回を先に予約してから呼ぶ（fn の中で取り消されても正しく止まるように）
          next = this.schedule(this.current + period, tick)
          return this.call(nodeId, fn)
        }
        next = this.schedule(this.current + first, tick)
        const key = {}
        this.timers.set(key, period)
        return () => {
          cancelled = true
          this.timers.delete(key)
          if (next) next.cancelled = true
        }
      },
    }
  }

  private send(from: string, to: string, bytes: Uint8Array) {
    const connection = this.findConnection(from, to)
    if (!connection) {
      this.emitEvent({ type: 'error', nodeId: from, message: `${this.name(from)} から ${this.name(to)} へのコネクションがありません` })
      return
    }
    if (this.stopped.has(from)) {
      this.emitEvent({ type: 'fault', nodeId: from, connectionId: connection.id, message: `${this.name(from)} は止まっているので送れません` })
      return
    }
    // 送信後に呼び出し元がバッファを書き換えても影響しないよう、コピーして運ぶ
    const copy = new Uint8Array(bytes)
    this.emitEvent({ type: 'sent', connectionId: connection.id, from, to, bytes: copy })
    // 故障（#124）：捨てる・化かす・遅延を足す
    const fault = this.faults.get(connection.id)
    const route = `${this.name(from)} → ${this.name(to)}`
    if (fault && this.take(fault, 'drop')) {
      this.emitEvent({ type: 'fault', connectionId: connection.id, message: `欠落：${route} のデータを捨てました` })
      return
    }
    // 化けたデータは別に作る（送信のイベントには、送ったときのデータを残す）
    let delivered = copy
    if (fault && copy.length > 0 && this.take(fault, 'corrupt')) {
      delivered = new Uint8Array(copy)
      delivered[0] ^= 0x01
      this.emitEvent({ type: 'fault', connectionId: connection.id, message: `化け：${route} のデータの 1 バイト目の最下位ビットを反転しました` })
    }
    // コネクションの遅延（#125）と故障の遅延の分だけ後に届ける。同じコネクションで続けて送ったものは、送った順に届く
    this.schedule(this.current + (connection.delayMs ?? 0) + (fault?.delayMs ?? 0), () => {
      if (this.stopped.has(to)) {
        this.emitEvent({ type: 'fault', nodeId: to, connectionId: connection.id, message: `停止中の ${this.name(to)} に届いたデータを捨てました（${route}）` })
        return
      }
      this.emitEvent({ type: 'received', connectionId: connection.id, from, to, bytes: delivered })
      const behavior = this.behaviors[to]
      if (behavior?.receive) {
        return this.call(to, () => behavior.receive!(this.context(to), { from, bytes: new Uint8Array(delivered) }))
      }
    })
  }

  /** from → to のコネクション。なければ逆向き（応答を返す場合）。どちらもなければ undefined */
  private findConnection(from: string, to: string): Connection | undefined {
    return this.connections.find(c => c.from === from && c.to === to) ??
      this.connections.find(c => c.from === to && c.to === from)
  }

  /** 振る舞いの中で起きた例外は、エラーとして通知して実行を続ける。Promise なら終わるまで待つ */
  private async call(nodeId: string, fn: () => void | Promise<void>) {
    // 止めているノード（#124）の処理（タイマー・開始処理）は呼ばない
    if (this.stopped.has(nodeId)) return
    try {
      await fn()
    } catch (err) {
      this.emitEvent({ type: 'error', nodeId, message: err instanceof Error ? err.message : String(err) })
    }
  }

  private emitEvent(e: DistributiveOmit<SimEvent, 'at' | 'vt'>) {
    this.emit('event', { ...e, at: Date.now(), vt: this.current } as SimEvent)
  }

  private name(nodeId: string): string {
    return this.nodes.find(n => n.id === nodeId)?.name ?? nodeId
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
