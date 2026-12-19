import { reactive, readonly } from 'vue'
import type { LinkState, SendData, SimEvent, SimMode } from '../shared/model'
import { whenSynced } from './architecture'

export type SimStatus = 'stopped' | 'starting' | 'running' | 'stopping'

const state = reactive({
  status: 'stopped' as SimStatus,
  /** ノードID → 実際に待ち受けているポート */
  ports: {} as Record<string, number>,
  /** 実行中の通信ログのファイルパス（出力しない設定なら null） */
  logFile: null as string | null,
  /** 実行のしかた（停止中は null）。内部キューなら virtual（仮想時間）、TCP なら tcp */
  mode: null as SimMode | null,
  /** コネクションID → 状態 */
  links: {} as Record<string, LinkState>,
  /** コネクションID → エラー理由 */
  linkErrors: {} as Record<string, string>,
  /** 開始・停止の失敗など、画面に出すエラー */
  error: '',
  /** ノードID → デバイスホストのプロセス ID と実行ファイル（#68。シミュレーション・シナリオの実行中だけ） */
  hosts: {} as Record<string, { pid: number; exe: string; waiting: boolean }>,
})

/** シミュレーションの状態（読み取り専用） */
export const simulation = readonly(state)

// ---- イベント購読 ----
// main からのイベントは1か所で受け、状態を更新してから各購読者（通信ログなど）に配る

const listeners = new Set<(e: SimEvent) => void>()
let unsubscribe: (() => void) | null = null

const api = () => (typeof window !== 'undefined' ? window.sim : undefined)

/** デバイスホストの表示を消す（シミュレーション・シナリオの開始時） */
export const clearHosts = () => {
  state.hosts = {}
}

const handleEvent = (e: SimEvent) => {
  if (e.type === 'host') state.hosts[e.nodeId] = { pid: e.pid, exe: e.exe, waiting: e.waiting === true }
  if (e.type === 'linkState') {
    state.links[e.connectionId] = e.state
    if (e.error) state.linkErrors[e.connectionId] = e.error
    else delete state.linkErrors[e.connectionId]
  }
  listeners.forEach(l => l(e))
}

const ensureSubscribed = () => {
  const sim = api()
  if (!unsubscribe && sim) unsubscribe = sim.onEvent(handleEvent)
}

/** シミュレーションのイベントを購読する。戻り値で購読解除 */
export const onSimEvent = (listener: (e: SimEvent) => void): (() => void) => {
  ensureSubscribed()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// ---- 開始・停止 ----

const message = (err: unknown) =>
  // ipcRenderer.invoke の失敗は "Error invoking remote method 'sim:start': Error: ..." の形になるので本文だけにする
  (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/** main が持つ現在の構成でシミュレーションを開始する */
export const startSimulation = async () => {
  const sim = api()
  if (!sim) {
    state.error = 'シミュレーションは Electron アプリとして起動したときだけ使えます'
    return
  }
  if (state.status !== 'stopped') return

  ensureSubscribed()
  state.status = 'starting'
  state.error = ''
  state.ports = {}
  state.links = {}
  state.linkErrors = {}
  state.hosts = {}
  try {
    // 画面で直前に行った変更が main に届いてから開始する
    await whenSynced()
    const { mode, ports, logFile } = await sim.start()
    state.mode = mode
    state.ports = ports
    state.logFile = logFile
    state.status = 'running'
  } catch (err) {
    state.error = `開始できませんでした: ${message(err)}`
    state.links = {}
    state.status = 'stopped'
  }
}

export const stopSimulation = async () => {
  const sim = api()
  if (!sim || state.status !== 'running') return

  state.status = 'stopping'
  try {
    await sim.stop()
  } catch (err) {
    state.error = `停止中にエラーが発生しました: ${message(err)}`
  } finally {
    state.ports = {}
    state.hosts = {}
    state.logFile = null
    state.mode = null
    state.links = {}
    state.linkErrors = {}
    state.status = 'stopped'
  }
}

// ---- 送信 ----

/** コネクション経由でデータを送る。失敗したらエラーメッセージ付きの Error を投げる */
export const sendData = async (connectionId: string, data: SendData): Promise<void> => {
  const sim = api()
  if (!sim || state.status !== 'running') throw new Error('シミュレーションが実行中ではありません')
  try {
    await sim.send(connectionId, data)
  } catch (err) {
    throw new Error(message(err))
  }
}
