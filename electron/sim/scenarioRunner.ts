import type { SimConfig, SimEvent } from '../../src/shared/model'
import {
  SCENARIO_SECTIONS,
  UNTIL_LIMIT_MS,
  type MessagePattern,
  type ExpectStep,
  type GroupExpect,
  type ObservedMessage,
  type Scenario,
  type ScenarioRunResult,
  type ScenarioStep,
  type StepResult,
  type UnorderedStep,
  defaultRangeMs,
  describeCondition as describeGroupCondition,
  describeData,
  describePattern,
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
// - unordered（順不同グループ）は、中の expect がすべて範囲内に届けば成功（届く順番は問わない）
// - fault は故障を起こし（#124）、recover で解く。どちらも時刻は進めない
// - 判定の範囲は within（仮想時間）・until（区切りの受信まで）・省略（既定の範囲）のどれか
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

  /**
   * 判定の範囲（#37）。
   * - within: 仮想時間で区切る。cycles は、いま動いている周期タイマーのうち最も長い周期を1周期とする
   * - until: 区切りになる受信が届くまで（届かなければ UNTIL_LIMIT_MS で打ち切って失敗）
   * - 省略: 既定の範囲（最も長い周期の 3 周期分。ただし 1000ms 以上）
   */
  const rangeOf = (step: Pick<ExpectStep, 'within' | 'until'>): { end: VirtualTime; until?: MessagePattern; label: string } => {
    const now = engine.now
    if (step.within?.unit === 'ms') return { end: now + step.within.value, label: `${step.within.value}ms 以内` }
    if (step.within?.unit === 'cycles') {
      const cycle = longestPeriod()
      if (cycle === null) {
        throw new Error('within の cycles は、周期処理（testro2_every など）が動いているときだけ使えます。ms で指定してください')
      }
      const ms = step.within.value * cycle
      return { end: now + ms, label: `${step.within.value} 周期（${ms}ms）以内` }
    }
    if (step.until) return { end: now + UNTIL_LIMIT_MS, until: step.until, label: `「${describePattern(step.until)}」が届くまで` }
    // 省略時（#43）：最も長い周期の数周期分。ただし短くなりすぎないよう、下限を設ける
    const ms = defaultRangeMs(longestPeriod())
    return { end: now + ms, label: `${ms}ms 以内` }
  }

  /** いま動いている周期タイマーのうち、最も長い周期（なければ null） */
  const longestPeriod = (): VirtualTime | null => {
    const periods = engine.periods()
    return periods.length > 0 ? Math.max(...periods) : null
  }

  const matchesPattern = (p: MessagePattern, m: ObservedMessage) =>
    (p.from === undefined || m.from === p.from) && (p.to === undefined || m.to === p.to) &&
    (p.data === undefined || matchData(p.data, Uint8Array.from(m.bytes)))

  /**
   * 範囲を決め、範囲の終わり（until なら区切りの受信）まで、stop が true を返すまで時刻を進める。
   * 範囲内の受信（前のステップで使った受信より後のもの）の位置を返す
   */
  const observe = async (step: Pick<ExpectStep, 'within' | 'until'>, stop: (inRange: number[]) => boolean) => {
    const range = rangeOf(step)
    /** until の区切りの受信の位置（まだ届いていなければ -1） */
    let untilAt = -1
    const inRange = (): number[] => {
      const list: number[] = []
      for (let i = cursor; i < received.length; i++) {
        const m = received[i]
        if (m.vt > range.end) break
        if (range.until && untilAt < 0 && matchesPattern(range.until, m)) {
          untilAt = i
          break
        }
        if (untilAt >= 0 && i >= untilAt) break
        list.push(i)
      }
      return list
    }
    const done = () => stop(inRange()) || untilAt >= 0
    if (!done() && !aborted()) await engine.runUntil(range.end, { stopWhen: () => done() || aborted() })
    return { range, indexes: inRange(), untilReached: untilAt >= 0 }
  }

  const route = (step: ExpectStep) => (step.from ? `${step.from} → ${step.to}` : `→ ${step.to}`)
  const describeCondition = (step: ExpectStep) => `${route(step)} ${step.data ? describeData(step.data) : '（データは問わない）'}`
  const isCandidate = (step: GroupExpect, m: ObservedMessage) => matchesPattern({ from: step.from, to: step.to }, m)

  /**
   * expect：範囲内に、条件に合う受信が to に届けば成功（受信は書いた順に使う）
   */
  const runExpect = async (step: ExpectStep, r: StepResult) => {
    const condition: MessagePattern = { from: step.from, to: step.to, data: step.data }
    const hitOf = (indexes: number[]) => indexes.find(i => matchesPattern(condition, received[i]))
    const { range, indexes, untilReached } = await observe(step, indexes => hitOf(indexes) !== undefined)
    const hit = hitOf(indexes)
    if (hit !== undefined) {
      cursor = hit + 1
      r.status = 'passed'
      return
    }
    if (aborted()) return
    r.status = 'failed'
    r.message = range.until && !untilReached
      ? `区切りの受信（${describePattern(range.until)}）が ${UNTIL_LIMIT_MS}ms 以内に届かず、条件に合う受信も ${step.to} に届きませんでした`
      : `${range.label}に、条件に合う受信が ${step.to} に届きませんでした`
    r.expected = describeCondition(step)
    const data = step.data
    r.actual = indexes.map(i => received[i]).filter(m => isCandidate(step, m))
      // json は、違ったキーと期待値・実際の値を添える（#35）
      .map(m => (data && 'json' in data ? { ...m, diff: explainMismatch(data, Uint8Array.from(m.bytes)) } : m))
  }

  /**
   * expect_none（#36）：範囲の終わりまで時刻を進め、条件に合う受信が to に届かなければ成功。
   * 見るのは、前のステップで使った受信より後に届いたもの。届いたらその時点で失敗にする。
   * 受信を「使う」ことはないので、次のステップが見る位置は変えない
   */
  const runExpectNone = async (step: ExpectStep, r: StepResult) => {
    const condition: MessagePattern = { from: step.from, to: step.to, data: step.data }
    const hitsOf = (indexes: number[]) => indexes.filter(i => matchesPattern(condition, received[i]))
    const { range, indexes, untilReached } = await observe(step, indexes => hitsOf(indexes).length > 0)
    const hits = hitsOf(indexes).map(i => received[i])
    if (hits.length === 0) {
      if (aborted()) return
      if (range.until && !untilReached) {
        r.status = 'failed'
        r.message = `区切りの受信（${describePattern(range.until)}）が ${UNTIL_LIMIT_MS}ms 以内に届きませんでした`
        r.expected = `届かないこと: ${describeCondition(step)}`
        r.actual = []
        return
      }
      r.status = 'passed'
      return
    }
    r.status = 'failed'
    r.message = `${range.label}に、来ないはずの受信が ${step.to} に届きました`
    r.expected = `届かないこと: ${describeCondition(step)}`
    r.actual = hits
  }

  /**
   * 順不同グループ（#42）の受信の割り当てを探す。
   * グループの expect ごとに、条件に合う受信を1つずつ、重ならないように選ぶ（最大マッチング）。
   * 戻り値は expect ごとの受信の位置（割り当てられなければ undefined）
   */
  const assignGroup = (expects: GroupExpect[], indexes: number[]): (number | undefined)[] => {
    const candidates = expects.map(e => indexes.filter(i => matchesPattern(e, received[i])))
    const owner = new Map<number, number>() // 受信の位置 → expect の番号
    const tryAssign = (k: number, seen: Set<number>): boolean => {
      for (const i of candidates[k]) {
        if (seen.has(i)) continue
        seen.add(i)
        const other = owner.get(i)
        if (other === undefined || tryAssign(other, seen)) {
          owner.set(i, k)
          return true
        }
      }
      return false
    }
    expects.forEach((_, k) => tryAssign(k, new Set()))
    const assigned: (number | undefined)[] = expects.map(() => undefined)
    for (const [i, k] of owner) assigned[k] = i
    return assigned
  }

  /**
   * unordered（#42）：範囲内に、グループの expect がすべて届けば成功（届く順番は問わない）。
   * 次のステップは、グループで使った受信のうち最後のものの次から見る
   */
  const runUnordered = async (step: UnorderedStep, r: StepResult) => {
    const complete = (indexes: number[]) => assignGroup(step.expects, indexes).every(i => i !== undefined)
    const { range, indexes, untilReached } = await observe(step, complete)
    const assigned = assignGroup(step.expects, indexes)
    if (assigned.every(i => i !== undefined)) {
      cursor = Math.max(...(assigned as number[])) + 1
      r.status = 'passed'
      return
    }
    if (aborted()) return
    const missing = step.expects.filter((_, k) => assigned[k] === undefined)
    r.status = 'failed'
    const head = range.until && !untilReached
      ? `区切りの受信（${describePattern(range.until)}）が ${UNTIL_LIMIT_MS}ms 以内に届かず、`
      : `${range.label}に、`
    r.message = `${head}順不同グループの ${step.expects.length} 件のうち ${missing.length} 件の受信が届きませんでした`
    r.expected = missing.map(describeGroupCondition).join(' / ')
    r.actual = indexes.map(i => received[i]).filter(m => step.expects.some(e => isCandidate(e, m)))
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
      } else if (step.op === 'fault') {
        // 故障を起こす（#124）。時刻は進めない（次のステップから効く）
        if (step.connection) {
          engine.setConnectionFault(nodeId(step.connection[0]), nodeId(step.connection[1]), {
            ...(step.drop !== undefined ? { drop: step.drop } : {}),
            ...(step.corrupt !== undefined ? { corrupt: step.corrupt } : {}),
            ...(step.delayMs !== undefined ? { delayMs: step.delayMs } : {}),
          })
        } else if (step.node) {
          engine.setNodeStopped(nodeId(step.node), true)
        }
        r.status = 'passed'
      } else if (step.op === 'recover') {
        engine.clearFaults({
          ...(step.connection ? { between: [nodeId(step.connection[0]), nodeId(step.connection[1])] as [string, string] } : {}),
          ...(step.node ? { node: nodeId(step.node) } : {}),
        })
        r.status = 'passed'
      } else if (step.op === 'expect') {
        await runExpect(step, r)
      } else if (step.op === 'unordered') {
        await runUnordered(step, r)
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

    const failed = steps.find(s => s.result.status === 'failed')
    const unfinished = steps.some(s => s.result.status === 'pending')
    // given で失敗したら、要求の不合格ではなく「前提を作れなかった」（#40）
    result.outcome = failed ? (failed.section === 'given' ? 'precondition' : 'failed') : unfinished ? 'cancelled' : 'passed'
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
