import os from 'node:os'
import path from 'node:path'
import type { SendData, SimConfig, SimEvent, SimMode, SimStartResult } from '../../src/shared/model'
import { toBytes } from '../../src/shared/payload'
import { SimManager } from './manager'
import { VirtualRunner } from './virtualRunner'
import { LogWriter } from './logWriter'
import { libraryTargets, startLibraryNodes, type LibraryNodes, type LibraryOptions } from '../host/libraryNodes'
import { defaultGccPath } from '../host/build'

const isArray = (v: unknown): v is unknown[] => Array.isArray(v)

export type SimHandlerOptions = {
  /** 通信ログの保存先フォルダ。null を返したらファイルに出力しない */
  logDir?: () => string | null
  manager?: SimManager
  /** ライブラリのリンクに使う gcc と、実行ファイルを置くフォルダ */
  library?: () => LibraryOptions
}

/**
 * コネクションの方式から実行のしかたを決める。
 * 内部キューと TCP の混在は、仮想時間と実時間の両立のしかたが決まるまで（#44）扱わない
 */
export const decideMode = (config: SimConfig): SimMode => {
  const transports = new Set(config.connections.map(c => c.transport))
  if (transports.size > 1) {
    throw new Error('内部キューと TCP のコネクションは同時に使えません。どちらかの方式にそろえてください')
  }
  return transports.has('tcp') ? 'tcp' : 'virtual'
}

/**
 * IPC から呼ばれる処理と、イベント通知をまとめる。
 * Electron に依存しないので、単体でテストできる。
 * @param notify renderer へイベントを送る関数
 */
export const createSimHandlers = (notify: (event: SimEvent) => void, options: SimHandlerOptions = {}) => {
  const manager = options.manager ?? new SimManager()
  const runner = new VirtualRunner()
  const now = () => Date.now()
  /** 実行中のしかた（停止中は null） */
  let mode: SimMode | null = null
  /** ライブラリを動かしているデバイスホスト（仮想時間のときだけ） */
  let libraries: LibraryNodes | null = null
  const libraryOptions = (): LibraryOptions =>
    options.library?.() ?? { gcc: defaultGccPath(), buildDir: path.join(os.tmpdir(), 'testro2-host') }
  /** 実行中の通信ログファイル（出力しない設定のときは null） */
  let log: LogWriter | null = null

  const emit = (e: SimEvent) => {
    log?.event(e)
    notify(e)
  }

  const closeLog = (vt?: number) => {
    log?.close(Date.now(), vt)
    log = null
  }

  /** 実行中のシミュレーションを止める */
  const stopCurrent = async () => {
    const current = mode
    mode = null
    if (current === 'virtual') {
      const vt = await runner.stop()
      // デバイスホストは正常終了させる（gcov のカバレッジ出力のため）
      await libraries?.stop()
      libraries = null
      closeLog(vt)
    } else {
      await manager.stop()
      closeLog()
    }
  }

  // 仮想時間のイベントは、そのまま通知・記録する
  runner.on('event', emit)

  manager.on('received', e =>
    emit({ type: 'received', at: now(), connectionId: e.connectionId, from: e.from, to: e.to, bytes: new Uint8Array(e.bytes) }))
  manager.on('linkState', e =>
    emit({ type: 'linkState', at: now(), ...e }))
  manager.on('socketError', e =>
    emit({ type: 'error', at: now(), nodeId: e.nodeId, message: e.error.message }))

  return {
    manager,
    runner,

    /** 実行中のしかた（停止中は null） */
    get mode(): SimMode | null {
      return mode
    },

    async start(config: SimConfig): Promise<SimStartResult> {
      if (!config || !isArray(config.nodes) || !isArray(config.connections)) {
        throw new Error('構成が不正です（nodes と connections が必要）')
      }
      // 前回のシミュレーションを止めてからログを開く（前回分の停止イベントが混ざらないように）
      await stopCurrent()
      const nextMode = decideMode(config)

      const dir = options.logDir?.() ?? null
      if (dir) log = new LogWriter(dir, config, Date.now(), { virtualTime: nextMode === 'virtual' })

      if (nextMode === 'tcp' && libraryTargets(config).length > 0) {
        log?.close()
        log = null
        throw new Error('ライブラリを紐付けた構成は、内部キュー方式でだけ動かせます。コネクションを内部キューにしてください')
      }

      if (nextMode === 'virtual') {
        try {
          // ライブラリを紐付けたノードは、デバイスホストをビルドして起動する（Start のたび）
          libraries = await startLibraryNodes(config, libraryOptions(), (nodeId, text) =>
            emit({ type: 'output', at: now(), vt: runner.now, nodeId, text }))
        } catch (err) {
          log?.error(`開始できませんでした: ${(err as Error).message}`)
          closeLog()
          throw err
        }
        mode = 'virtual'
        await runner.start(config, libraries.behaviors)
        return { mode, ports: {}, logFile: log?.filePath ?? null }
      }

      try {
        const ports = await manager.start(config.nodes, config.connections)
        mode = 'tcp'
        log?.listening(ports)
        return { mode, ports, logFile: log?.filePath ?? null }
      } catch (err) {
        log?.error(`開始できませんでした: ${(err as Error).message}`)
        closeLog()
        throw err
      }
    },

    async stop(): Promise<void> {
      await stopCurrent()
    },

    async send(connectionId: string, data: SendData): Promise<void> {
      const bytes = toBytes(data)
      if (mode === 'virtual') {
        // 送信・受信のイベントはエンジンが出す
        await runner.send(connectionId, bytes)
        return
      }
      const link = manager.getLink(connectionId)
      await manager.send(connectionId, Buffer.from(bytes))
      if (link) {
        emit({ type: 'sent', at: now(), connectionId, from: link.from, to: link.to, bytes })
      }
    },
  }
}

export type SimHandlers = ReturnType<typeof createSimHandlers>
