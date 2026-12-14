import { EventEmitter } from 'node:events'
import type { Connection, DeviceNode } from '../../src/shared/model'
import { VirtualDevice, type ReceivedData } from './device'
import { Link, type LinkStateChange } from './link'

/** 仮想デバイスが受信したデータ。どのコネクション経由かを付けたもの */
export type Received = {
  /** 受信したノードのID */
  to: string
  /** 送信元ノードID。シミュレーション外から接続された場合は null */
  from: string | null
  connectionId: string | null
  bytes: Buffer
}

type ManagerEvents = {
  received: [Received]
  linkState: [LinkStateChange]
  socketError: [{ nodeId: string; error: Error }]
}

/**
 * 仮想デバイスとコネクションをまとめて管理する。
 * 起動順序: 全デバイスの待ち受け開始 → 全コネクションの接続
 */
export class SimManager extends EventEmitter<ManagerEvents> {
  private readonly devices = new Map<string, VirtualDevice>()
  private readonly links = new Map<string, Link>()

  get running(): boolean {
    return this.devices.size > 0
  }

  /**
   * シミュレーションを開始し、ノードID → 実ポート の対応を返す。
   * デバイスが1つでも起動できなければ、起動済みのものを止めてエラーを投げる。
   * コネクションの接続失敗では止めず、そのコネクションを 'error' 状態にする。
   */
  async start(nodes: DeviceNode[], connections: Connection[]): Promise<Record<string, number>> {
    await this.stop()

    const ports: Record<string, number> = {}
    try {
      for (const node of nodes) {
        const device = new VirtualDevice(node.id, node.device.host, node.device.port)
        device.on('data', e => this.emit('received', this.identify(e)))
        device.on('socketError', e => this.emit('socketError', e))
        this.devices.set(node.id, device)
        ports[node.id] = await device.start()
      }
    } catch (err) {
      await this.stop()
      throw err
    }

    const hosts = new Map(nodes.map(n => [n.id, n.device.host]))
    await Promise.all(connections.map(c => this.openLink(c, hosts.get(c.to))))
    return ports
  }

  async stop(): Promise<void> {
    // 先にコネクションを閉じる（デバイスを先に止めると「切断された」エラーになるため）
    const links = [...this.links.values()]
    this.links.clear()
    await Promise.all(links.map(l => l.close()))

    const devices = [...this.devices.values()]
    this.devices.clear()
    await Promise.all(devices.map(d => d.stop()))
  }

  /** コネクション経由でデータを送る */
  async send(connectionId: string, bytes: Buffer): Promise<void> {
    const link = this.links.get(connectionId)
    if (!link) throw new Error(`コネクションが見つかりません: ${connectionId}`)
    await link.send(bytes)
  }

  /** 実行中にコネクションを削除する */
  async removeConnection(connectionId: string): Promise<void> {
    const link = this.links.get(connectionId)
    if (!link) return
    this.links.delete(connectionId)
    await link.close()
  }

  getDevice(nodeId: string): VirtualDevice | undefined {
    return this.devices.get(nodeId)
  }

  getLink(connectionId: string): Link | undefined {
    return this.links.get(connectionId)
  }

  private async openLink(conn: Connection, host: string | undefined) {
    const target = this.devices.get(conn.to)
    if (!target || !this.devices.has(conn.from) || host === undefined) {
      // 存在しないノードを指すコネクションは接続しない
      this.emit('linkState', { connectionId: conn.id, state: 'error', error: '接続先または接続元のノードがありません' })
      return
    }

    const link = new Link(conn.id, conn.from, conn.to, host, target.listeningPort)
    link.on('state', e => this.emit('linkState', e))
    this.links.set(conn.id, link)
    // 失敗は linkState イベントで通知済みなので、ここでは握りつぶす
    await link.open().catch(() => {})
  }

  /** 受信ソケットの送信元ポートから、どのコネクション経由かを判別する */
  private identify(e: ReceivedData): Received {
    for (const link of this.links.values()) {
      if (link.to === e.nodeId && link.localPort === e.remotePort) {
        return { to: e.nodeId, from: link.from, connectionId: link.connectionId, bytes: e.bytes }
      }
    }
    return { to: e.nodeId, from: null, connectionId: null, bytes: e.bytes }
  }
}
