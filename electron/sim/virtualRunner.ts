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
 * 時刻ごとの処理順はエンジンが決めるので、同じ操作なら同じ順序で処理される。
 * シナリオ実行のように待たずに進める場合は、エンジンを直接使う。
 */
export class VirtualRunner extends EventEmitter<RunnerEvents> {
  private engine: VirtualEngine | null = null
  private connections: Connection[] = []
  private timer: ReturnType<typeof setInterval> | null = null
  private startedAt = 0

  get running(): boolean {
    return this.engine !== null
  }

  /** 現在の仮想時間（停止中は 0） */
  get now(): VirtualTime {
    return this.engine?.now ?? 0
  }

  start(config: SimConfig, behaviors: Record<string, NodeBehavior> = {}): void {
    this.stop()
    const engine = new VirtualEngine(config, behaviors)
    engine.on('event', e => this.emit('event', e))
    this.engine = engine
    this.connections = config.connections

    // 内部キューは接続の手順がないので、開始と同時にすべて open にする
    for (const c of this.connections) {
      this.emit('event', { type: 'linkState', at: Date.now(), vt: 0, connectionId: c.id, state: 'open' })
    }

    this.startedAt = performance.now()
    this.run(0)
    this.timer = setInterval(() => this.advance(), TICK_MS)
  }

  /** 画面からの送信。現在の仮想時間に送ったものとして、その時刻のうちに処理する */
  send(connectionId: string, bytes: Uint8Array): void {
    const engine = this.engine
    if (!engine) throw new Error('シミュレーションが実行中ではありません')
    const connection = this.connections.find(c => c.id === connectionId)
    if (!connection) throw new Error(`コネクションが見つかりません: ${connectionId}`)

    this.advance()
    engine.inject(connection.from, connection.to, bytes)
    this.run(engine.now)
  }

  /** 停止し、停止した時点の仮想時間を返す */
  stop(): VirtualTime {
    const engine = this.engine
    if (!engine) return 0
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    for (const c of this.connections) {
      this.emit('event', { type: 'linkState', at: Date.now(), vt: engine.now, connectionId: c.id, state: 'closed' })
    }
    this.engine = null
    this.connections = []
    return engine.now
  }

  /** 実時間の経過に合わせて仮想時間を進める */
  private advance() {
    const engine = this.engine
    if (!engine) return
    const target = Math.floor(performance.now() - this.startedAt)
    if (target > engine.now) this.run(target)
  }

  private run(until: VirtualTime) {
    try {
      this.engine?.runUntil(until)
    } catch {
      // 同じ時刻での無限往復など、エンジンが止まった場合。エラーはエンジンが通知済みなので、時刻を進めるのをやめる
      if (this.timer) clearInterval(this.timer)
      this.timer = null
    }
  }
}
