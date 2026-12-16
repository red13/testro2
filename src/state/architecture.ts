import { ref, reactive, readonly } from 'vue'
import {
  type Architecture,
  type Connection,
  type DeviceNode,
  type ProjectFileResult,
  type ProjectSnapshot,
  createDefaultArchitecture,
} from '../shared/model'

// エディタの構成。正本は main プロセスの構成ストアにあり、ここはその写し。
// 画面で変更したら commitArchitecture() で main に送り、main で変わったら onChanged で写しを更新する

export const nodes = ref<DeviceNode[]>([])
export const connections = ref<Connection[]>([])

const state = reactive({
  /** 保存先・読み込み元のファイル。未保存なら null */
  filePath: null as string | null,
  /** 最後に保存・読み込みしてから変更があるか */
  dirty: false,
  /** 保存・読み込み・構成の更新の失敗など、画面に出すエラー */
  error: '',
})

/** プロジェクトの状態（読み取り専用） */
export const project = readonly(state)

const api = () => (typeof window !== 'undefined' ? window.project : undefined)

const message = (err: unknown) =>
  (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/** main の状態を写しに反映する */
const apply = (s: ProjectSnapshot) => {
  nodes.value = s.architecture.nodes
  connections.value = s.architecture.connections
  state.filePath = s.filePath
  state.dirty = s.dirty
}

/** 写しの構成を、main に送れるプレーンなオブジェクトにする（Vue の Proxy は contextBridge を通れないため） */
const plain = (): Architecture => JSON.parse(JSON.stringify({ nodes: nodes.value, connections: connections.value }))

// 変更は送った順に main へ届けるため、直前の送信が終わってから次を送る
let pending: Promise<void> = Promise.resolve()

/** 画面での変更（追加・削除・移動の終了・編集・接続）を main に送る */
export const commitArchitecture = (): Promise<void> => {
  const p = api()
  if (!p) return pending
  const architecture = plain()
  pending = pending.then(async () => {
    try {
      apply(await p.update(architecture))
      state.error = ''
    } catch (err) {
      // 受け付けられなかった（検証エラー・実行中など）ときは、main の構成に戻す
      state.error = `構成を更新できませんでした: ${message(err)}`
      apply(await p.get())
    }
  })
  return pending
}

/** それまでに送った変更が main に届くまで待つ（シミュレーション開始の前などに使う） */
export const whenSynced = (): Promise<void> => pending

const runFileAction = async (action: (p: NonNullable<ReturnType<typeof api>>) => Promise<ProjectFileResult>, label: string) => {
  const p = api()
  if (!p) {
    state.error = `${label}は Electron アプリとして起動したときだけ使えます`
    return
  }
  await whenSynced()
  try {
    const result = await action(p)
    apply(result.snapshot)
    state.error = ''
  } catch (err) {
    state.error = `${label}できませんでした: ${message(err)}`
  }
}

export const saveProject = () => runFileAction(p => p.save(), '保存')
export const saveProjectAs = () => runFileAction(p => p.saveAs(), '保存')
export const openProject = () => runFileAction(p => p.open(), '読み込み')

export const clearProjectError = () => {
  state.error = ''
}

// ---- 起動時 ----
const p = api()
if (p) {
  p.onChanged(apply)
  void p.get().then(apply)
} else {
  // Electron 以外（ブラウザで画面だけ開いた場合）は、保存できない手元だけの構成で動かす
  const fallback = createDefaultArchitecture()
  nodes.value = fallback.nodes
  connections.value = fallback.connections
}
