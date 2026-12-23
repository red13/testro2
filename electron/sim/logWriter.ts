import fs from 'node:fs'
import path from 'node:path'
import type { SimConfig, SimEvent } from '../../src/shared/model'
import { toHex } from '../../src/shared/payload'

const pad = (n: number, w = 2) => String(Math.abs(n)).padStart(w, '0')

/** ローカル時刻＋時差の ISO 形式（例: 2026-12-14T13:05:01.123+09:00） */
export const localIso = (ms: number): string => {
  const d = new Date(ms)
  const off = -d.getTimezoneOffset()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}` +
    `${off >= 0 ? '+' : '-'}${pad(Math.trunc(off / 60))}:${pad(off % 60)}`
}

/** ファイル名用の開始時刻（例: 20261214-130501） */
const fileStamp = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

export type LogWriterOptions = {
  /**
   * 仮想時間で実行する場合は true。各行の時刻を実際の時刻（at）ではなく仮想時間（vt、ms）で記録する。
   * 同じ構成・同じシナリオなら、1行目（実行した日時）以外は毎回同じ内容になる
   */
  virtualTime?: boolean
}

/**
 * シミュレーション1回分（Start〜Stop）の通信ログを JSON Lines で書き出す。
 * アプリが途中で終了してもそれまでの記録が残るよう、1行ずつ同期で書き込む。
 */
export class LogWriter {
  private fd: number | null = null
  /** ノードID → ノード名 */
  private readonly names = new Map<string, string>()
  /** コネクションID → [送信元ID, 送信先ID] */
  private readonly ends = new Map<string, [string, string]>()
  readonly filePath: string
  private readonly virtualTime: boolean

  constructor(dir: string, config: SimConfig, startedAt = Date.now(), options: LogWriterOptions = {}) {
    this.virtualTime = options.virtualTime ?? false
    fs.mkdirSync(dir, { recursive: true })
    this.filePath = this.uniquePath(dir, fileStamp(startedAt))
    this.fd = fs.openSync(this.filePath, 'a')

    for (const n of config.nodes) this.names.set(n.id, n.name)
    for (const c of config.connections) this.ends.set(c.id, [c.from, c.to])

    // 1行目: 構成。実行した日時は仮想時間でも実際の時刻で残す
    this.line({
      at: localIso(startedAt),
      type: 'start',
      ...(this.virtualTime ? { clock: 'virtual' } : {}),
      nodes: config.nodes.map(n => ({
        id: n.id, name: n.name, role: n.role, kind: n.device.kind, host: n.device.host, port: n.device.port,
        ...(n.device.library ? { library: n.device.library.path } : {}),
      })),
      connections: config.connections.map(c => ({ id: c.id, from: this.name(c.from), to: this.name(c.to) })),
    })
  }

  /** 実際に割り当てられたポートを記録する */
  listening(ports: Record<string, number>, at = Date.now()) {
    const byName: Record<string, number> = {}
    for (const [id, port] of Object.entries(ports)) byName[this.name(id)] = port
    this.line({ at: localIso(at), type: 'listening', ports: byName })
  }

  event(e: SimEvent) {
    const time = this.time(e.at, e.vt)
    switch (e.type) {
      case 'sent':
      case 'received':
        this.line({ ...time, type: e.type, from: e.from === null ? null : this.name(e.from), to: this.name(e.to),
          connectionId: e.connectionId, size: e.bytes.length, hex: toHex(e.bytes) })
        break
      case 'linkState': {
        const [from, to] = this.ends.get(e.connectionId) ?? ['', '']
        this.line({ ...time, type: 'linkState', connectionId: e.connectionId, from: this.name(from), to: this.name(to),
          state: e.state, ...(e.error ? { error: e.error } : {}) })
        break
      }
      case 'error':
        this.line({ ...time, type: 'error', ...(e.nodeId ? { node: this.name(e.nodeId) } : {}), message: e.message })
        break
      case 'output':
        this.line({ ...time, type: 'output', node: this.name(e.nodeId), text: e.text })
        break
      case 'host':
        this.line({ ...time, type: 'host', node: this.name(e.nodeId), pid: e.pid, exe: e.exe, ...(e.waiting ? { waiting: true } : {}) })
        break
      case 'fault':
        this.line({
          ...time, type: 'fault',
          ...(e.nodeId ? { node: this.name(e.nodeId) } : {}),
          ...(e.connectionId ? { connection: e.connectionId } : {}),
          message: e.message,
        })
        break
    }
  }

  /** 開始失敗など、イベント以外のエラーを記録する */
  error(message: string, at = Date.now()) {
    this.line({ at: localIso(at), type: 'error', message })
  }

  /** 最終行（stop）を書いて閉じる。仮想時間で実行した場合は vt に終了時の仮想時間を渡す */
  close(at = Date.now(), vt?: number) {
    if (this.fd === null) return
    this.line({ ...this.time(at, vt), type: 'stop' })
    fs.closeSync(this.fd)
    this.fd = null
  }

  /** 行の時刻。仮想時間の実行では vt（ms）、そうでなければ実際の時刻 at */
  private time(at: number, vt: number | undefined): { at: string } | { vt: number } {
    return this.virtualTime && vt !== undefined ? { vt } : { at: localIso(at) }
  }

  private name(id: string): string {
    return this.names.get(id) ?? id
  }

  private line(obj: object) {
    if (this.fd === null) return
    fs.writeSync(this.fd, JSON.stringify(obj) + '\n')
  }

  /** 同じ秒に複数回開始しても上書きしないよう、重複したら連番を付ける */
  private uniquePath(dir: string, stamp: string): string {
    let p = path.join(dir, `${stamp}.jsonl`)
    for (let i = 2; fs.existsSync(p); i++) p = path.join(dir, `${stamp}-${i}.jsonl`)
    return p
  }
}
