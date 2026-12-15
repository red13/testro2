import net from 'node:net'
import { EventEmitter } from 'node:events'

/** 仮想デバイスが受信したデータ */
export type ReceivedData = {
  /** 受信したノードのID */
  nodeId: string
  /** 送信元のアドレスとポート（Link との対応づけに使う） */
  remoteAddress: string
  remotePort: number
  bytes: Buffer
}

type DeviceEvents = {
  data: [ReceivedData]
  socketError: [{ nodeId: string; error: Error }]
}

/**
 * ノード1つ分の仮想デバイス。
 * TCP サーバーとして待ち受け、受信したデータを 'data' イベントで通知する。
 */
export class VirtualDevice extends EventEmitter<DeviceEvents> {
  private server: net.Server | null = null
  private readonly sockets = new Set<net.Socket>()
  private actualPort = 0

  constructor(
    readonly nodeId: string,
    private readonly host: string,
    private readonly port: number,
  ) {
    super()
  }

  /** 実際に待ち受けているポート（起動前は 0） */
  get listeningPort(): number {
    return this.actualPort
  }

  get running(): boolean {
    return this.server !== null
  }

  /** 待ち受けを開始し、実際のポート番号を返す */
  start(): Promise<number> {
    if (this.server) return Promise.resolve(this.actualPort)

    const server = net.createServer(socket => this.handleSocket(socket))

    return new Promise((resolve, reject) => {
      const onError = (err: Error) => {
        server.close()
        reject(err)
      }
      server.once('error', onError)
      server.listen(this.port, this.host, () => {
        server.off('error', onError)
        this.server = server
        this.actualPort = (server.address() as net.AddressInfo).port
        resolve(this.actualPort)
      })
    })
  }

  /** 接続中のソケットを切断し、待ち受けを止める */
  stop(): Promise<void> {
    const server = this.server
    if (!server) return Promise.resolve()

    this.server = null
    this.actualPort = 0
    for (const socket of this.sockets) socket.destroy()
    this.sockets.clear()

    return new Promise(resolve => server.close(() => resolve()))
  }

  private handleSocket(socket: net.Socket) {
    this.sockets.add(socket)
    const remoteAddress = socket.remoteAddress ?? ''
    const remotePort = socket.remotePort ?? 0

    socket.on('data', chunk => {
      // setEncoding していないので常に Buffer だが、型上は string もあり得る
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      this.emit('data', { nodeId: this.nodeId, remoteAddress, remotePort, bytes })
    })
    // 相手側の切断（ECONNRESET など）でプロセスが落ちないようにする
    socket.on('error', error => {
      this.emit('socketError', { nodeId: this.nodeId, error })
    })
    socket.on('close', () => {
      this.sockets.delete(socket)
    })
  }
}
