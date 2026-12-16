import { EventEmitter } from 'node:events'
import type { Connection, SimConfig, SimEvent } from '../../src/shared/model'
import { VirtualEngine, type NodeBehavior, type VirtualTime } from '../engine/engine'

/** 実時間に合わせて仮想時間を進める間隔（ms） */
const TICK_MS = 20

type RunnerEvents = {
  /** 送受信・接続状態・エラー（vt に仮想時間が入る） */
  event: [SimEvent]
}

/**
 * 内部キュー方式のコネクションだけの構成を、仮想時間のエンジンで動かす。
 *
 * 画面から操作する場合に使う。仮想時間は実時間に合わせて進める（1ms = 1ms）。
 * ただし、ノードの振る舞い（ライブラリなど）が返事をするまでは次に進まないので、
 * 時間のかかる処理（gdb でのブレークなど）の間は仮想時間が止まる。
 * 時刻ごとの処理順はエンジンが決めるので、同じ操作なら同じ順序で処理される。
 * シナリオ実行のように待たずに進める場合は、エンジンを直接使う。
 */
export class VirtualRunner extends EventEmitter<RunnerEvents> {
  private engine: VirtualEngine | null = null
  private connections: Connection[] = []
  private timer: ReturnType<typeof setInterval> | null = null
  /** 実時間の基準。仮想時間が止まっていた間（返事待ち）の分は後ろにずらす */
  private startedAt = 0
  /** エンジンへの操作は1つずつ順に行う（前の操作が終わってから次へ） */
  private chain: Promise<void> = Promise.resolve()
  private advancing = false

  get running(): boolean {
    return this.engine !== null
  }

  /** 現在の仮想時間（停止中は 0） */
  get now(): VirtualTime {
    return this.engine?.now ?? 0
  }

  async start(config: SimConfig, behaviors: Record<string, NodeBehavior> = {}): Promise<void> {
    await this.stop()
    const engine = new VirtualEngine(config, behaviors)
    engine.on('event', e => this.emit('event', e))
    this.engine = engine
    this.connections = config.connections

    // 内部キューは接続の手順がないので、開始と同時にすべて open にする
    for (const c of this.connections) {
      this.emit('event', { type: 'linkState', at: Date.now(), vt: 0, connectionId: c.id, state: 'open' })
    }

    this.startedAt = performance.now()
    await this.enqueue(() => this.run(engine, 0))
    this.timer = setInterval(() => this.advance(), TICK_MS)
  }

  /** 画面からの送信。現在の仮想時間に送ったものとして、その時刻のうちに処理する */
  async send(connectionId: string, bytes: Uint8Array): Promise<void> {
    const engine = this.engine
    if (!engine) throw new Error('シミュレーションが実行中ではありません')
    const connection = this.connections.find(c => c.id === connectionId)
    if (!connection) throw new Error(`コネクションが見つかりません: ${connectionId}`)

    await this.enqueue(async () => {
      if (this.engine !== engine) return
      await this.run(engine, this.target(engine))
      engine.inject(connection.from, connection.to, bytes)
      await this.run(engine, engine.now)
    })
  }

  /** 停止し、停止した時点の仮想時間を返す。処理中の操作が終わるのを待つ */
  async stop(): Promise<VirtualTime> {
    const engine = this.engine
    if (!engine) return 0
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.engine = null
    await this.chain
    for (const c of this.connections) {
      this.emit('event', { type: 'linkState', at: Date.now(), vt: engine.now, connectionId: c.id, state: 'closed' })
    }
    this.connections = []
    return engine.now
  }

  /** 実時間の経過に合わせて仮想時間を進める（前回の分が終わっていなければ何もしない） */
  private advance() {
    const engine = this.engine
    if (!engine || this.advancing) return
    this.advancing = true
    void this.enqueue(async () => {
      if (this.engine === engine) await this.run(engine, this.target(engine))
    }).finally(() => {
      this.advancing = false
    })
  }

  /** 実時間から求めた、いま進めるべき仮想時間 */
  private target(engine: VirtualEngine): VirtualTime {
    return Math.max(engine.now, Math.floor(performance.now() - this.startedAt))
  }

  private async run(engine: VirtualEngine, until: VirtualTime) {
    const before = performance.now()
    try {
      await engine.runUntil(until)
    } catch {
      // 同じ時刻での無限往復など、エンジンが止まった場合。エラーはエンジンが通知済みなので、時刻を進めるのをやめる
      if (this.timer) clearInterval(this.timer)
      this.timer = null
    }
    // 返事待ちで実時間だけが進んだ分は、仮想時間を飛ばさないよう基準をずらす（ブレーク明けに一気に進まないように）
    const waited = performance.now() - before
    if (waited > TICK_MS) this.startedAt += waited - TICK_MS
  }

  private enqueue(op: () => Promise<void>): Promise<void> {
    const p = this.chain.then(op)
    this.chain = p.catch(() => {})
    return p
  }
}
