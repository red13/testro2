import { reactive, readonly } from 'vue'
import type { ScenarioRunResult } from '../shared/scenario'
import { whenSynced } from './architecture'
import { clearHosts } from './simulation'

// シナリオの実行（#23）の状態。実行は main で行い、進捗を受け取って表示する

const state = reactive({
  /** 実行中のシナリオのファイル名（実行していなければ null） */
  running: null as string | null,
  /** ファイル名 → 最後の実行結果（実行中のものを含む） */
  results: {} as Record<string, ScenarioRunResult>,
  /** 実行を始められなかった理由など */
  error: '',
})

/** シナリオの実行の状態（読み取り専用） */
export const scenarioRun = readonly(state)

const api = () => (typeof window !== 'undefined' ? window.scenario : undefined)

const message = (err: unknown) =>
  (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

let unsubscribe: (() => void) | null = null
const ensureSubscribed = () => {
  const s = api()
  if (!unsubscribe && s) {
    unsubscribe = s.onProgress(result => {
      state.results[result.file] = result
    })
  }
}

/** 保存済みのシナリオを実行する */
export const runScenario = async (file: string) => {
  const s = api()
  if (!s || state.running) return
  ensureSubscribed()
  state.running = file
  state.error = ''
  clearHosts()
  try {
    // 画面で直前に行った構成の変更が main に届いてから実行する
    await whenSynced()
    state.results[file] = await s.run(file)
  } catch (err) {
    state.error = message(err)
  } finally {
    state.running = null
  }
}

/**
 * 保存済みの最新の結果を読み込む（#38）。アプリを起動し直しても、前回の結果を一覧に出すため。
 * プロジェクトを開き直したときは、前のプロジェクトの結果を捨てる
 */
export const loadLatestResults = async (replace: boolean) => {
  const s = api()
  if (!s) return
  try {
    const latest = await s.latestResults()
    if (replace) {
      for (const file of Object.keys(state.results)) if (file !== state.running) delete state.results[file]
    }
    for (const [file, result] of Object.entries(latest)) {
      const current = state.results[file]
      if (file !== state.running && (!current || current.startedAt <= result.startedAt)) state.results[file] = result
    }
  } catch (err) {
    state.error = message(err)
  }
}

export const cancelScenario = async () => {
  if (state.running) await api()?.cancel()
}
