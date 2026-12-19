import {
  OUTCOME_LABEL,
  REQUIREMENT_STATUS_LABEL,
  summarizeRequirements,
  type RequirementStatus,
  type RequirementSummary,
  type ScenarioOutcome,
  type ScenarioRunResult,
  type ScenarioSection,
} from './scenario'

// Analytics & Reports（#97）。results/ にあるシナリオの実行結果をすべて読み、分析した結果。
//
// - 計算は main プロセスで行い、画面には結果だけを渡す（結果ファイルが多くても、画面とのやり取りを小さくする）
// - シナリオとの対応はシナリオの id でとる（名前やファイル名を変えても同じシナリオ）。
//   今のシナリオにない id の結果（削除したシナリオの結果）は、件数だけを数える
// - 中断した実行（cancelled）は、合格率の計算に入れない（合否を確かめていないため）

/** 合否として数える結果（実行中・中断は除く） */
export const JUDGED_OUTCOMES = ['passed', 'failed', 'precondition', 'error'] as const
export type JudgedOutcome = (typeof JUDGED_OUTCOMES)[number]

/** 推移として表示する日数（今日を含む） */
export const TREND_DAYS = 14
/** よく失敗するステップとして表示する数 */
export const TOP_FAILING_STEPS = 10

/** 分析の対象のシナリオ（今の scenarios/ にあるもの） */
export type AnalyticsScenario = { file: string; id: string | null; name: string | null; req: string[] }

export type OutcomeCounts = Record<JudgedOutcome, number>

/** シナリオごとの分析 */
export type ScenarioStats = {
  file: string
  name: string
  /** 実行回数（中断を含む） */
  runs: number
  /** 合否を確かめた回数ごとの内訳 */
  counts: OutcomeCounts
  /** 合格率（%。合否を確かめた回数がなければ null） */
  passRate: number | null
  /** 最新の結果（未実行なら null） */
  latest: ScenarioOutcome | null
  lastRunAt: number | null
  /** 最後に成功した日時（一度も成功していなければ null） */
  lastPassedAt: number | null
  /** 新しい方から数えて、成功以外が続いている回数（中断は数えずに飛ばす） */
  failStreak: number
  /** 結果が変わった回数（成功 → 失敗、失敗 → 成功 など。仮想時間で動くので、変わったときはコードかシナリオが変わっている） */
  changes: number
}

/** 日ごとの推移 */
export type TrendDay = { day: string; runs: number; counts: OutcomeCounts }

/** よく失敗するステップ */
export type FailingStep = {
  file: string
  scenario: string
  section: ScenarioSection
  index: number
  label: string
  count: number
  lastAt: number
}

export type AnalyticsReport = {
  generatedAt: number
  /** プロジェクトファイル（保存していなければ null。そのときほかの項目は空） */
  projectFile: string | null
  totals: {
    scenarios: number
    /** 今のシナリオの結果の数（実行回数） */
    runs: number
    firstRunAt: number | null
    lastRunAt: number | null
    /** 今のシナリオにない（削除した）シナリオの結果の数。分析には含めない */
    orphanRuns: number
  }
  /** 各シナリオの最新の結果の内訳（未実行・中断の最新は notRun） */
  latest: OutcomeCounts & { notRun: number }
  /** 最新の結果での合格率（%。実行済みのシナリオがなければ null） */
  latestPassRate: number | null
  requirements: { summary: RequirementSummary[]; counts: Record<RequirementStatus, number> }
  trend: TrendDay[]
  /** 気にかけるべき順（最新が成功でない → 連続失敗が多い → 合格率が低い） */
  scenarios: ScenarioStats[]
  failingSteps: FailingStep[]
}

export type AnalyticsApi = {
  /** results/ の結果をすべて読み、分析する */
  get(): Promise<AnalyticsReport>
  /** 分析の結果を Markdown のレポートとして保存する（保存先を選ぶ）。保存したファイル（取り消したら null）を返す */
  exportMarkdown(): Promise<string | null>
}

const emptyCounts = (): OutcomeCounts => ({ passed: 0, failed: 0, precondition: 0, error: 0 })
const isJudged = (o: ScenarioOutcome): o is JudgedOutcome => (JUDGED_OUTCOMES as readonly string[]).includes(o)
const rate = (passed: number, total: number) => (total === 0 ? null : Math.round((passed / total) * 1000) / 10)

/** その日時の日付（ローカル時刻、YYYY-MM-DD） */
export const dayOf = (t: number): string => {
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const statsOf = (scenario: AnalyticsScenario, runs: ScenarioRunResult[]): ScenarioStats => {
  // runs は新しい順
  const counts = emptyCounts()
  for (const r of runs) if (isJudged(r.outcome)) counts[r.outcome]++
  const judged = runs.filter(r => isJudged(r.outcome))
  let failStreak = 0
  for (const r of judged) {
    if (r.outcome === 'passed') break
    failStreak++
  }
  let changes = 0
  for (let i = 1; i < judged.length; i++) if (judged[i].outcome !== judged[i - 1].outcome) changes++
  const total = judged.length
  return {
    file: scenario.file,
    name: scenario.name ?? scenario.file,
    runs: runs.length,
    counts,
    passRate: rate(counts.passed, total),
    latest: runs[0]?.outcome ?? null,
    lastRunAt: runs[0]?.startedAt ?? null,
    lastPassedAt: runs.find(r => r.outcome === 'passed')?.startedAt ?? null,
    failStreak,
    changes,
  }
}

/** 気にかけるべき順に並べる */
const attention = (s: ScenarioStats): number[] => [
  s.latest === null ? 1 : s.latest === 'passed' ? 2 : 0,
  -s.failStreak,
  s.passRate ?? 101,
]
const compareAttention = (a: ScenarioStats, b: ScenarioStats) => {
  const x = attention(a)
  const y = attention(b)
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]
  return a.file.localeCompare(b.file)
}

/**
 * 実行結果を分析する。
 * scenarios は今の scenarios/ のシナリオ、results は results/ の結果すべて（順不同）
 */
export const buildAnalytics = (
  projectFile: string | null,
  scenarios: AnalyticsScenario[],
  results: ScenarioRunResult[],
  now = Date.now(),
): AnalyticsReport => {
  const byId = new Map<string, ScenarioRunResult[]>()
  const known = new Set(scenarios.map(s => s.id).filter((id): id is string => !!id))
  let orphanRuns = 0
  for (const r of results) {
    if (!known.has(r.id)) {
      orphanRuns++
      continue
    }
    const list = byId.get(r.id) ?? []
    list.push(r)
    byId.set(r.id, list)
  }
  for (const list of byId.values()) list.sort((a, b) => b.startedAt - a.startedAt)
  const runsOf = (s: AnalyticsScenario) => (s.id ? byId.get(s.id) ?? [] : [])
  const included = [...byId.values()].flat()

  // シナリオごと
  const stats = scenarios.map(s => statsOf(s, runsOf(s))).sort(compareAttention)

  // 最新の結果の内訳
  const latest = { ...emptyCounts(), notRun: 0 }
  for (const s of stats) {
    if (s.latest && isJudged(s.latest)) latest[s.latest]++
    else latest.notRun++
  }
  const latestJudged = latest.passed + latest.failed + latest.precondition + latest.error

  // 要求ごと（各シナリオの最新の結果から。#40 と同じ決め方）
  const latestByFile: Record<string, { outcome: ScenarioOutcome } | undefined> = {}
  for (const s of scenarios) {
    const r = runsOf(s)[0]
    if (r) latestByFile[s.file] = r
  }
  const summary = summarizeRequirements(scenarios, latestByFile)
  const reqCounts: Record<RequirementStatus, number> = { passed: 0, failed: 0, precondition: 0, untested: 0 }
  for (const r of summary) reqCounts[r.status]++

  // 日ごとの推移（今日を含む TREND_DAYS 日）
  const days: TrendDay[] = []
  const index = new Map<string, TrendDay>()
  const today = new Date(now)
  for (let i = TREND_DAYS - 1; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i)
    const day: TrendDay = { day: dayOf(d.getTime()), runs: 0, counts: emptyCounts() }
    days.push(day)
    index.set(day.day, day)
  }
  for (const r of included) {
    const day = index.get(dayOf(r.startedAt))
    if (!day) continue
    day.runs++
    if (isJudged(r.outcome)) day.counts[r.outcome]++
  }

  // よく失敗するステップ（シナリオ・区切り・位置・内容が同じものをまとめる）
  const steps = new Map<string, FailingStep>()
  for (const s of scenarios) {
    for (const r of runsOf(s)) {
      for (const step of r.steps) {
        if (step.status !== 'failed') continue
        const key = `${s.file}\u0000${step.section}\u0000${step.index}\u0000${step.label}`
        const found = steps.get(key)
        if (found) {
          found.count++
          found.lastAt = Math.max(found.lastAt, r.startedAt)
        } else {
          steps.set(key, { file: s.file, scenario: s.name ?? s.file, section: step.section, index: step.index, label: step.label, count: 1, lastAt: r.startedAt })
        }
      }
    }
  }
  const failingSteps = [...steps.values()]
    .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt)
    .slice(0, TOP_FAILING_STEPS)

  const times = included.map(r => r.startedAt)
  return {
    generatedAt: now,
    projectFile,
    totals: {
      scenarios: scenarios.length,
      runs: included.length,
      firstRunAt: times.length ? Math.min(...times) : null,
      lastRunAt: times.length ? Math.max(...times) : null,
      orphanRuns,
    },
    latest,
    latestPassRate: rate(latest.passed, latestJudged),
    requirements: { summary, counts: reqCounts },
    trend: days,
    scenarios: stats,
    failingSteps,
  }
}

const fmtTime = (t: number | null) => {
  if (t === null) return '—'
  const d = new Date(t)
  return `${dayOf(t)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
const fmtRate = (r: number | null) => (r === null ? '—' : `${r}%`)
/** 表の中に書けるようにする（| と改行） */
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')

/** 分析の結果を Markdown のレポートにする */
export const formatAnalyticsMarkdown = (r: AnalyticsReport): string => {
  const lines: string[] = []
  const push = (...l: string[]) => lines.push(...l)
  push('# testro2 シナリオ分析レポート', '')
  push(`- 作成日時: ${fmtTime(r.generatedAt)}`)
  push(`- プロジェクト: ${r.projectFile ?? '（未保存）'}`)
  push(`- シナリオ: ${r.totals.scenarios} 件 / 実行: ${r.totals.runs} 回（${fmtTime(r.totals.firstRunAt)} 〜 ${fmtTime(r.totals.lastRunAt)}）`)
  if (r.totals.orphanRuns > 0) push(`- 削除したシナリオの結果 ${r.totals.orphanRuns} 件は含めていません`)
  push('')

  push('## 最新の結果', '')
  push(`最新の結果での合格率: **${fmtRate(r.latestPassRate)}**`, '')
  push('| 成功 | 失敗 | 前提エラー | エラー | 未実行 |', '|---:|---:|---:|---:|---:|')
  push(`| ${r.latest.passed} | ${r.latest.failed} | ${r.latest.precondition} | ${r.latest.error} | ${r.latest.notRun} |`, '')

  push('## 要求ごとの結果', '')
  const rc = r.requirements.counts
  push(`合格 ${rc.passed} / 不合格 ${rc.failed} / 前提エラー ${rc.precondition} / 未テスト ${rc.untested}（合計 ${r.requirements.summary.length}）`, '')
  if (r.requirements.summary.length > 0) {
    push('| 要求 | 結果 | シナリオ |', '|---|---|---|')
    for (const q of r.requirements.summary) {
      const list = q.scenarios.map(s => `${s.name}（${s.outcome ? OUTCOME_LABEL[s.outcome] : '未実行'}）`).join('、')
      push(`| ${cell(q.req)} | ${REQUIREMENT_STATUS_LABEL[q.status]} | ${cell(list)} |`)
    }
    push('')
  }

  push(`## 直近 ${TREND_DAYS} 日の推移`, '')
  push('| 日付 | 実行 | 成功 | 失敗 | 前提エラー | エラー |', '|---|---:|---:|---:|---:|---:|')
  for (const d of r.trend) push(`| ${d.day} | ${d.runs} | ${d.counts.passed} | ${d.counts.failed} | ${d.counts.precondition} | ${d.counts.error} |`)
  push('')

  push('## シナリオごとの結果', '')
  if (r.scenarios.length === 0) push('シナリオがありません。', '')
  else {
    push('| シナリオ | 最新 | 合格率 | 実行 | 連続失敗 | 結果の変化 | 最後の成功 |', '|---|---|---:|---:|---:|---:|---|')
    for (const s of r.scenarios) {
      push(`| ${cell(s.name)}（${cell(s.file)}） | ${s.latest ? OUTCOME_LABEL[s.latest] : '未実行'} | ${fmtRate(s.passRate)} | ${s.runs} | ${s.failStreak} | ${s.changes} | ${fmtTime(s.lastPassedAt)} |`)
    }
    push('')
  }

  push('## よく失敗するステップ', '')
  if (r.failingSteps.length === 0) push('失敗したステップはありません。', '')
  else {
    push('| 回数 | シナリオ | ステップ | 最後の失敗 |', '|---:|---|---|---|')
    for (const f of r.failingSteps) {
      push(`| ${f.count} | ${cell(f.scenario)} | ${f.section} の ${f.index + 1} 番目: \`${cell(f.label)}\` | ${fmtTime(f.lastAt)} |`)
    }
    push('')
  }
  return lines.join('\n')
}
