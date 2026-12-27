import os from 'node:os'
import path from 'node:path'
import type { SendData, SimConfig, SimEvent, SimMode, SimStartResult } from '../../src/shared/model'
import { toBytes } from '../../src/shared/payload'
import { SimManager } from './manager'
import { VirtualRunner } from './virtualRunner'
import { LogWriter } from './logWriter'
import { libraryTargets, startLibraryNodes, type LibraryNodes, type LibraryOptions } from '../host/libraryNodes'
import { defaultGccPath } from '../host/build'
import { VirtualEngine } from '../engine/engine'
import { stubBehaviors, stubNodes } from '../engine/stub'
import { runScenario } from './scenarioRunner'
import type { Scenario, ScenarioRunResult } from '../../src/shared/scenario'
import { checkBytes, INTERFACE_FILE_NAME, type InterfaceLoad } from '../../src/shared/interfaces'

const isArray = (v: unknown): v is unknown[] => Array.isArray(v)

export type SimHandlerOptions = {
  /** 通信ログの保存先フォルダ。null を返したらファイルに出力しない */
  logDir?: () => string | null
  manager?: SimManager
  /** ライブラリのリンクに使う gcc と、実行ファイルを置くフォルダ */
  library?: () => LibraryOptions
  /** インタフェースの定義（#123）。流れたデータを定義と照らし合わせ、合わなければ通信ログで知らせる */
  interfaces?: () => InterfaceLoad | null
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
  /** 実行中のシナリオの中断（実行していなければ null） */
  let scenarioAbort: AbortController | null = null

  /** 実行中に使うインタフェースの定義（#123。Start・シナリオの実行のたびに読み直す） */
  let interfaces: InterfaceLoad | null = null

  const emit = (e: SimEvent) => {
    log?.event(e)
    notify(e)
    // 送られたデータが定義に合わなければ、送ったノードの注意として通信ログに出す（実行は止めない）
    if (e.type === 'sent' && interfaces?.set) {
      for (const p of checkBytes(interfaces.set, e.bytes)) {
        emit({ type: 'error', at: e.at, ...(e.vt !== undefined ? { vt: e.vt } : {}), nodeId: e.from, message: `注意（インタフェース）: ${p}` })
      }
    }
  }

  /** 定義を読み直す。定義ファイルに誤りがあれば、通信ログで知らせる */
  const loadInterfaceSet = () => {
    interfaces = options.interfaces?.() ?? null
    if (interfaces && interfaces.errors.length > 0) {
      emit({ type: 'error', at: now(), vt: 0, message: `注意（インタフェース）: ${INTERFACE_FILE_NAME} に誤りがあります（誤りのある定義は使いません）: ${interfaces.errors.join(' / ')}` })
    }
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

    /** シナリオを実行中か */
    get scenarioRunning(): boolean {
      return scenarioAbort !== null
    },

    async start(config: SimConfig): Promise<SimStartResult> {
      if (!config || !isArray(config.nodes) || !isArray(config.connections)) {
        throw new Error('構成が不正です（nodes と connections が必要）')
      }
      if (scenarioAbort) throw new Error('シナリオの実行中は開始できません')
      // 前回のシミュレーションを止めてからログを開く（前回分の停止イベントが混ざらないように）
      await stopCurrent()
      const nextMode = decideMode(config)

      const dir = options.logDir?.() ?? null
      if (dir) log = new LogWriter(dir, config, Date.now(), { virtualTime: nextMode === 'virtual' })
      loadInterfaceSet()

      if (nextMode === 'tcp' && libraryTargets(config).length > 0) {
        log?.close()
        log = null
        throw new Error('ライブラリを紐付けた構成は、内部キュー方式でだけ動かせます。コネクションを内部キューにしてください')
      }
      if (nextMode === 'tcp' && stubNodes(config).length > 0) {
        log?.close()
        log = null
        throw new Error('スタブ・モデル（ルール）を設定した構成は、内部キュー方式でだけ動かせます。コネクションを内部キューにしてください')
      }

      if (nextMode === 'virtual') {
        try {
          // ライブラリを紐付けたノードは、デバイスホストをビルドして起動する（Start のたび）
          libraries = await startLibraryNodes(config, libraryOptions(), (nodeId, text) =>
            emit({ type: 'output', at: now(), vt: runner.now, nodeId, text }), (nodeId, pid, exe, waiting) =>
            emit({ type: 'host', at: now(), vt: 0, nodeId, pid, exe, ...(waiting ? { waiting } : {}) }), (nodeId, message) =>
            emit({ type: 'error', at: now(), vt: runner.now, nodeId, message }))
        } catch (err) {
          log?.error(`開始できませんでした: ${(err as Error).message}`)
          closeLog()
          throw err
        }
        mode = 'virtual'
        // 外部のノードのスタブ（#111）・テスト対象のノードのモデル（#122）も、ライブラリと同じくエンジンの振る舞いとして動かす
        await runner.start(config, { ...stubBehaviors(config), ...libraries.behaviors })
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

    /**
     * シナリオを実行する（#23）。内部キュー方式の構成だけを、仮想時間で待たずに進める。
     * 送受信は通常のシミュレーションと同じように通知・記録する。
     * ライブラリを紐付けたノードは、実行のたびにビルドして起動し、終わったら止める
     */
    async runScenario(config: SimConfig, scenario: Scenario, file: string,
      onProgress?: (result: ScenarioRunResult) => void): Promise<ScenarioRunResult> {
      if (scenarioAbort) throw new Error('ほかのシナリオを実行中です')
      if (mode !== null) throw new Error('シミュレーションの実行中はシナリオを実行できません（Stop してください）')
      if (decideMode(config) !== 'virtual') {
        throw new Error('シナリオは内部キュー方式の構成でだけ実行できます。コネクションを内部キューにしてください')
      }
      const abort = new AbortController()
      scenarioAbort = abort

      const dir = options.logDir?.() ?? null
      const runLog = dir ? new LogWriter(dir, config, Date.now(), { virtualTime: true }) : null
      log = runLog
      loadInterfaceSet()
      let engine: VirtualEngine | null = null
      let nodes: LibraryNodes | null = null
      const failed = (error: string): ScenarioRunResult => ({
        file, id: scenario.id, name: scenario.name, req: scenario.req, outcome: 'error', startedAt: Date.now(),
        finishedAt: Date.now(), vt: 0, steps: [], error, logFile: runLog?.filePath ?? null,
      })
      try {
        try {
          nodes = await startLibraryNodes(config, libraryOptions(), (nodeId, text) =>
            emit({ type: 'output', at: now(), vt: engine?.now ?? 0, nodeId, text }), (nodeId, pid, exe, waiting) =>
            emit({ type: 'host', at: now(), vt: 0, nodeId, pid, exe, ...(waiting ? { waiting } : {}) }), (nodeId, message) =>
            emit({ type: 'error', at: now(), vt: engine?.now ?? 0, nodeId, message }))
        } catch (err) {
          const message = `開始できませんでした: ${(err as Error).message}`
          runLog?.error(message)
          const result = failed(message)
          onProgress?.(result)
          return result
        }
        engine = new VirtualEngine(config, { ...stubBehaviors(config), ...nodes.behaviors })
        engine.on('event', emit)
        for (const c of config.connections) emit({ type: 'linkState', at: now(), vt: 0, connectionId: c.id, state: 'open' })
        const result = await runScenario(engine, config, scenario, {
          file, logFile: runLog?.filePath ?? null, onProgress, signal: abort.signal,
        })
        if (result.error) runLog?.error(result.error)
        return result
      } finally {
        const vt = engine?.now
        for (const c of config.connections) emit({ type: 'linkState', at: now(), vt: vt ?? 0, connectionId: c.id, state: 'closed' })
        // デバイスホストは正常終了させる（gcov のカバレッジ出力のため）
        await nodes?.stop()
        closeLog(vt)
        scenarioAbort = null
      }
    },

    /** 実行中のシナリオを中断する（実行中のステップの区切りで止まる） */
    cancelScenario(): void {
      scenarioAbort?.abort()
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
