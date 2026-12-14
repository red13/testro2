import net from 'node:net'
import { EventEmitter } from 'node:events'
import type { LinkState } from '../../src/shared/model'

export type { LinkState }

export type LinkStateChange = {
  connectionId: string
  state: LinkState
  /** state が 'error' のときの理由 */
  error?: string
}

type LinkEvents = {
  state: [LinkStateChange]
}

/** 待ち受け用の全アドレス指定は、接続先としては使えない環境があるので localhost に読み替える */
const toConnectHost = (host: string): string =>
  host === '0.0.0.0' || host === '' ? '127.0.0.1' : host === '::' ? '::1' : host

/**
 * コネクション1本分の TCP クライアント。
 * 送信側デバイスから受信側デバイスのサーバーへ接続し、データを送る。
 * 自動再接続はしない。
 */
export class Link extends EventEmitter<LinkEvents> {
  private socket: net.Socket | null = null
  private currentState: LinkState = 'closed'

  constructor(
    readonly connectionId: string,
    readonly from: string,
    readonly to: string,
    private readonly host: string,
    private readonly port: number,
  ) {
    super()
  }

  get state(): LinkState {
    return this.currentState
  }

  /** 接続元のポート。受信側で「どのコネクションから来たか」を判別するのに使う */
  get localPort(): number | undefined {
    return this.socket?.localPort
  }

  /** 接続する。失敗したら state を 'error' にして reject する */
  open(): Promise<void> {
    if (this.socket) return Promise.resolve()

    this.setState('connecting')
    const socket = net.connect(this.port, toConnectHost(this.host))
    this.socket = socket

    return new Promise((resolve, reject) => {
      let opened = false

      socket.once('connect', () => {
        opened = true
        this.setState('open')
        resolve()
      })

      socket.on('error', err => {
        if (this.socket !== socket) return
        this.fail(err.message)
        if (!opened) reject(err)
      })

      // 相手側から切断された場合（自分で close したときは this.socket が null になっている）
      socket.on('close', () => {
        if (this.socket !== socket) return
        this.fail('受信側から切断されました')
      })
    })
  }

  send(bytes: Buffer): Promise<void> {
    const socket = this.socket
    if (!socket || this.currentState !== 'open') {
      return Promise.reject(new Error(`コネクションが開いていません（state: ${this.currentState}）`))
    }
    return new Promise((resolve, reject) => {
      socket.write(bytes, err => (err ? reject(err) : resolve()))
    })
  }

  close(): Promise<void> {
    const socket = this.socket
    if (!socket) return Promise.resolve()

    this.socket = null
    this.setState('closed')
    if (socket.destroyed) return Promise.resolve()
    return new Promise(resolve => {
      socket.once('close', () => resolve())
      socket.end()
      // 相手が応答しなくても止まらないよう、少し待って強制的に閉じる
      setTimeout(() => socket.destroy(), 1000).unref()
    })
  }

  private fail(message: string) {
    const socket = this.socket
    this.socket = null
    socket?.destroy()
    this.setState('error', message)
  }

  private setState(state: LinkState, error?: string) {
    if (this.currentState === state && state !== 'error') return
    this.currentState = state
    this.emit('state', { connectionId: this.connectionId, state, ...(error ? { error } : {}) })
  }
}
