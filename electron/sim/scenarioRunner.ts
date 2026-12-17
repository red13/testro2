import type { SimConfig, SimEvent } from '../../src/shared/model'
import {
  DEFAULT_RANGE_MS,
  SCENARIO_SECTIONS,
  type ExpectStep,
  type ObservedMessage,
  type Scenario,
  type ScenarioRunResult,
  type ScenarioStep,
  type StepResult,
  describeData,
  describeStep,
  encodeData,
  explainMismatch,
  matchData,
} from '../../src/shared/scenario'
import type { VirtualEngine, VirtualTime } from '../engine/engine'

// シナリオの実行（#23）。ステップを順に進め、判定する。
//
// - 仮想時間のエンジンを待たずに進める（実時間には合わせない）
// - send は現在の仮想時間に外部のノードから送り、その時刻の処理（応答など）が終わるまで進める
// - expect は、判定の範囲の終わりまで時刻を進めながら、外部のノードに届いた受信を
//   前のステップで使った受信の次から順に見て、条件に合うものを探す（書いた順に来ること）
// - expect_none は、判定の範囲の終わりまで時刻を進め、条件に合う受信が届かなければ成功
// - 1つでも失敗したら、残りのステップは実行しない
//
// Electron に依存しないので、単体でテストできる。

export type ScenarioRunOptions = {
  /** 結果の固定部分（ファイル名・ログファイルなど） */
  file: string
  logFile: string | null
  /** 進捗の通知。ステップの状態が変わるたびに、結果全体を渡す */
  onProgress?: (result: ScenarioRunResult) => void
  /** 中断の合図 */
  signal?: AbortSignal
}

const clone = (r: ScenarioRunResult): ScenarioRunResult => ({ ...r, steps: r.steps.map(s => ({ ...s })) })

/**
 * エンジンの上でシナリオを実行して結果を返す。
 * エンジンは新しく作ったもの（まだ時刻を進めていないもの）を渡す。ノードの開始処理（仮想時間 0）から始める
 */
export const runScenario = async (
  engine: VirtualEngine,
  config: SimConfig,
  scenario: Scenario,
  options: ScenarioRunOptions,
): Promise<ScenarioRunResult> => {
  const idByName = new Map(config.nodes.map(n => [n.name, n.id]))
  const nameById = new Map(config.nodes.map(n => [n.id, n.name]))
  const nodeId = (name: string) => {
    const id = idByName.get(name)
    if (!id) throw new Error(`ノード「${name}」がありません`)
    return id
  }

  // ノードに届いた受信を、届いた順にすべて記録する（判定はここから探す）
  const received: ObservedMessage[] = []
  const onEvent = (e: SimEvent) => {
    if (e.type === 'received') {
      received.push({ vt: e.vt ?? engine.now, from: (e.from && nameById.get(e.from)) ?? e.from ?? '', to: nameById.get(e.to) ?? e.to, bytes: Array.from(e.bytes) })
    }
  }
  engine.on('event', onEvent)

  const steps: { section: StepResult['section']; step: ScenarioStep; result: StepResult }[] = []
  for (const section of SCENARIO_SECTIONS) {
    scenario[section].forEach((step, index) => {
      steps.push({ section, step, result: { section, index, label: describeStep(step), status: 'pending' } })
    })
  }

  const result: ScenarioRunResult = {
    file: options.file,
    id: scenario.id,
    name: scenario.name,
    req: scenario.req,
    outcome: 'running',
    startedAt: Date.now(),
    vt: 0,
    steps: steps.map(s => s.result),
    logFile: options.logFile,
  }
  const progress = () => {
    result.vt = engine.now
    options.onProgress?.(clone(result))
  }
  const aborted = () => options.signal?.aborted === true

  /** 判定に使い終わった受信の位置（次の expect はここから探す） */
  let cursor = 0

  /** 時刻を end まで進める。途中で found が true になるか、中断されたら止める */
  const advance = async (end: VirtualTime, found: () => boolean) => {
    if (found() || aborted()) return
    await engine.runUntil(end, { stopWhen: () => found() || aborted() })
  }

  const runExpect = async (step: ExpectStep, r: StepResult) => {
    const deadline = engine.now + DEFAULT_RANGE_MS
    const to = step.to
    const isCandidate = (m: ObservedMessage) => m.to === to && (step.from === undefined || m.from === step.from)
    const matches = (m: ObservedMessage) =>
      isCandidate(m) && m.vt <= deadline && (step.data === undefined || matchData(step.data, Uint8Array.from(m.bytes)))
    let hit = -1
    const search = () => {
      if (hit >= 0) return true
      for (let i = cursor; i < received.length; i++) {
        if (matches(received[i])) {
          hit = i
          return true
        }
      }
      return false
    }
    await advance(deadline, search)
    if (aborted() && hit < 0) return
    if (hit >= 0) {
      cursor = hit + 1
      r.status = 'passed'
      return
    }
    r.status = 'failed'
    r.message = `${DEFAULT_RANGE_MS}ms 以内に、条件に合う受信が ${to} に届きませんでした`
    r.expected = [step.from ? `${step.from} → ${to}` : `→ ${to}`, step.data ? describeData(step.data) : '（データは問わない）'].join(' ')
    const data = step.data
    r.actual = received.slice(cursor).filter(m => isCandidate(m) && m.vt <= deadline)
      // json は、違ったキーと期待値・実際の値を添える（#35）
      .map(m => (data && 'json' in data ? { ...m, diff: explainMismatch(data, Uint8Array.from(m.bytes)) } : m))
  }

  /**
   * expect_none（#36）：範囲の終わりまで時刻を進め、条件に合う受信が to に届かなければ成功。
   * 見るのは、前のステップで使った受信より後に届いたもの。届いたらその時点で失敗にする。
   * 受信を「使う」ことはないので、次のステップが見る位置は変えない
   */
  const runExpectNone = async (step: ExpectStep, r: StepResult) => {
    const deadline = engine.now + DEFAULT_RANGE_MS
    const to = step.to
    const violates = (m: ObservedMessage) =>
      m.to === to && (step.from === undefined || m.from === step.from) && m.vt <= deadline &&
      (step.data === undefined || matchData(step.data, Uint8Array.from(m.bytes)))
    const found = () => received.slice(cursor).some(violates)
    await advance(deadline, found)
    const hits = received.slice(cursor).filter(violates)
    if (hits.length === 0) {
      if (!aborted()) r.status = 'passed'
      return
    }
    r.status = 'failed'
    r.message = `${DEFAULT_RANGE_MS}ms 以内に、来ないはずの受信が ${to} に届きました`
    r.expected = `届かないこと: ${step.from ? `${step.from} → ${to}` : `→ ${to}`} ${step.data ? describeData(step.data) : '（データは問わない）'}`
    r.actual = hits
  }

  try {
    // ノードの開始処理（ライブラリの testro2_init など）を済ませる
    await engine.runUntil(0)

    for (const { step, result: r } of steps) {
      if (aborted()) break
      r.status = 'running'
      r.startVt = engine.now
      progress()

      if (step.op === 'send') {
        engine.inject(nodeId(step.from), nodeId(step.to), encodeData(step.data))
        // その時刻の処理（応答など）が終わるまで進める
        await engine.runUntil(engine.now)
        r.status = 'passed'
      } else if (step.op === 'expect') {
        await runExpect(step, r)
      } else {
        await runExpectNone(step, r)
      }

      // runExpect の中で書き換わるので、型の絞り込みを外して読む
      const status = r.status as StepResult['status']
      if (aborted() && status === 'running') {
        r.status = 'pending'
        delete r.startVt
        break
      }
      r.endVt = engine.now
      if (status === 'failed') break
    }

    const failed = steps.some(s => s.result.status === 'failed')
    const unfinished = steps.some(s => s.result.status === 'pending')
    result.outcome = failed ? 'failed' : unfinished ? 'cancelled' : 'passed'
  } catch (err) {
    result.outcome = 'error'
    result.error = err instanceof Error ? err.message : String(err)
    for (const s of steps) if (s.result.status === 'running') s.result.status = 'failed'
  } finally {
    engine.off('event', onEvent)
  }

  // 実行しなかったステップ
  for (const s of steps) if (s.result.status === 'pending') s.result.status = 'skipped'
  result.finishedAt = Date.now()
  progress()
  return clone(result)
}
