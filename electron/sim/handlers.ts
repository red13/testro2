import type { SendData, SimConfig, SimEvent } from '../../src/shared/model'
import { toBytes } from '../../src/shared/payload'
import { SimManager } from './manager'

const isArray = (v: unknown): v is unknown[] => Array.isArray(v)

/**
 * IPC から呼ばれる処理と、イベント通知をまとめる。
 * Electron に依存しないので、単体でテストできる。
 * @param notify renderer へイベントを送る関数
 */
export const createSimHandlers = (notify: (event: SimEvent) => void, manager = new SimManager()) => {
  const now = () => Date.now()

  manager.on('received', e =>
    notify({ type: 'received', at: now(), connectionId: e.connectionId, from: e.from, to: e.to, bytes: new Uint8Array(e.bytes) }))
  manager.on('linkState', e =>
    notify({ type: 'linkState', at: now(), ...e }))
  manager.on('socketError', e =>
    notify({ type: 'error', at: now(), nodeId: e.nodeId, message: e.error.message }))

  return {
    manager,

    async start(config: SimConfig): Promise<{ ports: Record<string, number> }> {
      if (!config || !isArray(config.nodes) || !isArray(config.connections)) {
        throw new Error('構成が不正です（nodes と connections が必要）')
      }
      const ports = await manager.start(config.nodes, config.connections)
      return { ports }
    },

    stop(): Promise<void> {
      return manager.stop()
    },

    async send(connectionId: string, data: SendData): Promise<void> {
      const bytes = toBytes(data)
      const link = manager.getLink(connectionId)
      await manager.send(connectionId, Buffer.from(bytes))
      if (link) {
        notify({ type: 'sent', at: now(), connectionId, from: link.from, to: link.to, bytes })
      }
    },
  }
}

export type SimHandlers = ReturnType<typeof createSimHandlers>
