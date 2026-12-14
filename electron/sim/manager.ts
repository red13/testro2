import { EventEmitter } from 'node:events'
import type { DeviceNode } from '../../src/shared/model'
import { VirtualDevice, type ReceivedData } from './device'

type ManagerEvents = {
  data: [ReceivedData]
  socketError: [{ nodeId: string; error: Error }]
}

/**
 * 仮想デバイスをまとめて起動・停止する。
 * コネクション（Link）の管理は #4 で追加する。
 */
export class SimManager extends EventEmitter<ManagerEvents> {
  private readonly devices = new Map<string, VirtualDevice>()

  get running(): boolean {
    return this.devices.size > 0
  }

  /**
   * ノードごとに仮想デバイスを起動し、ノードID → 実ポート の対応を返す。
   * 1つでも起動に失敗したら、起動済みのものを止めてからエラーを投げる。
   */
  async start(nodes: DeviceNode[]): Promise<Record<string, number>> {
    await this.stop()

    const ports: Record<string, number> = {}
    try {
      for (const node of nodes) {
        const device = new VirtualDevice(node.id, node.device.host, node.device.port)
        device.on('data', e => this.emit('data', e))
        device.on('socketError', e => this.emit('socketError', e))
        this.devices.set(node.id, device)
        ports[node.id] = await device.start()
      }
    } catch (err) {
      await this.stop()
      throw err
    }
    return ports
  }

  async stop(): Promise<void> {
    const devices = [...this.devices.values()]
    this.devices.clear()
    await Promise.all(devices.map(d => d.stop()))
  }

  getDevice(nodeId: string): VirtualDevice | undefined {
    return this.devices.get(nodeId)
  }
}
