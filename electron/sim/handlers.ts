import type { SendData, SimConfig, SimEvent } from '../../src/shared/model'
import { toBytes } from '../../src/shared/payload'
import { SimManager } from './manager'
import { LogWriter } from './logWriter'

const isArray = (v: unknown): v is unknown[] => Array.isArray(v)

export type SimHandlerOptions = {
  /** 通信ログの保存先フォルダ。null を返したらファイルに出力しない */
  logDir?: () => string | null
  manager?: SimManager
}

/**
 * IPC から呼ばれる処理と、イベント通知をまとめる。
 * Electron に依存しないので、単体でテストできる。
 * @param notify renderer へイベントを送る関数
 */
export const createSimHandlers = (notify: (event: SimEvent) => void, options: SimHandlerOptions = {}) => {
  const manager = options.manager ?? new SimManager()
  const now = () => Date.now()
  /** 実行中の通信ログファイル（出力しない設定のときは null） */
  let log: LogWriter | null = null

  const emit = (e: SimEvent) => {
    log?.event(e)
    notify(e)
  }

  const closeLog = () => {
    log?.close()
    log = null
  }

  manager.on('received', e =>
    emit({ type: 'received', at: now(), connectionId: e.connectionId, from: e.from, to: e.to, bytes: new Uint8Array(e.bytes) }))
  manager.on('linkState', e =>
    emit({ type: 'linkState', at: now(), ...e }))
  manager.on('socketError', e =>
    emit({ type: 'error', at: now(), nodeId: e.nodeId, message: e.error.message }))

  return {
    manager,

    async start(config: SimConfig): Promise<{ ports: Record<string, number>; logFile: string | null }> {
      if (!config || !isArray(config.nodes) || !isArray(config.connections)) {
        throw new Error('構成が不正です（nodes と connections が必要）')
      }
      // 前回のシミュレーションを止めてからログを開く（前回分の停止イベントが混ざらないように）
      await manager.stop()
      closeLog()

      const dir = options.logDir?.() ?? null
      if (dir) log = new LogWriter(dir, config)

      try {
        const ports = await manager.start(config.nodes, config.connections)
        log?.listening(ports)
        return { ports, logFile: log?.filePath ?? null }
      } catch (err) {
        log?.error(`開始できませんでした: ${(err as Error).message}`)
        closeLog()
        throw err
      }
    },

    async stop(): Promise<void> {
      try {
        await manager.stop()
      } finally {
        closeLog()
      }
    },

    async send(connectionId: string, data: SendData): Promise<void> {
      const bytes = toBytes(data)
      const link = manager.getLink(connectionId)
      await manager.send(connectionId, Buffer.from(bytes))
      if (link) {
        emit({ type: 'sent', at: now(), connectionId, from: link.from, to: link.to, bytes })
      }
    },
  }
}

export type SimHandlers = ReturnType<typeof createSimHandlers>
