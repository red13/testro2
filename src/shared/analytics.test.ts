import { describe, it, expect } from 'vitest'
import { TREND_DAYS, buildAnalytics, dayOf, formatAnalyticsMarkdown, type AnalyticsScenario } from './analytics'
import type { ScenarioOutcome, ScenarioRunResult, StepResult } from './scenario'

// Analytics & Reports（#97）の分析

const DAY = 24 * 60 * 60 * 1000
/** 「今」：2026-12-19 12:00（ローカル時刻） */
const NOW = new Date(2026, 11, 19, 12, 0, 0).getTime()

const failedStep = (label: string, section: StepResult['section'] = 'then', index = 0): StepResult =>
  ({ section, index, label, status: 'failed' })

let seq = 0
const run = (id: string, outcome: ScenarioOutcome, daysAgo: number, steps: StepResult[] = []): ScenarioRunResult => ({
  file: `${id}.yaml`, id, name: id, req: [], outcome, startedAt: NOW - daysAgo * DAY + seq++, finishedAt: NOW - daysAgo * DAY + 50,
  vt: 1000, steps, logFile: null,
})

const scenarios: AnalyticsScenario[] = [
  { file: 'ping.yaml', id: 'ping', name: 'PING', req: ['REQ-1'] },
  { file: 'door.yaml', id: 'door', name: 'ドア', req: ['REQ-1', 'REQ-2'] },
  { file: 'alarm.yaml', id: 'alarm', name: '警報', req: ['REQ-3'] },
  { file: 'new.yaml', id: 'new', name: '未実行', req: ['REQ-4'] },
]

const results: ScenarioRunResult[] = [
  // ping: 失敗 → 成功 → 成功（最新は成功）
  run('ping', 'failed', 3, [failedStep('expect gw → ctrl text "PONG"')]),
  run('ping', 'passed', 2),
  run('ping', 'passed', 0),
  // door: 成功 → 失敗 → 中断 → 失敗（最新は失敗。中断は飛ばして連続失敗 2）
  run('door', 'passed', 5),
  run('door', 'failed', 1, [failedStep('expect → hmi text "OPEN"')]),
  run('door', 'cancelled', 1),
  run('door', 'failed', 0, [failedStep('expect → hmi text "OPEN"')]),
  // alarm: 前提エラー
  run('alarm', 'precondition', 0, [failedStep('expect → ctrl', 'given')]),
  // 削除したシナリオの結果
  run('gone', 'passed', 0),
  // 範囲より古い結果（推移には入らないが、ほかの集計には入る）
  run('ping', 'passed', TREND_DAYS + 3),
]

describe('buildAnalytics', () => {
  const r = buildAnalytics('C:/work/p.testro.json', scenarios, results, NOW)

  it('件数：今のシナリオの結果だけを数え、削除したシナリオの結果は別に数える', () => {
    expect(r.totals).toMatchObject({ scenarios: 4, runs: 9, orphanRuns: 1 })
    expect(r.totals.firstRunAt).toBe(Math.min(...results.filter(x => x.id !== 'gone').map(x => x.startedAt)))
  })

  it('最新の結果の内訳と、最新の結果での合格率', () => {
    expect(r.latest).toEqual({ passed: 1, failed: 1, precondition: 1, error: 0, notRun: 1 })
    expect(r.latestPassRate).toBe(33.3)
  })

  it('要求ごと：各シナリオの最新の結果から決める（#40 と同じ）', () => {
    expect(r.requirements.summary.map(q => [q.req, q.status])).toEqual([
      ['REQ-1', 'failed'], ['REQ-2', 'failed'], ['REQ-3', 'precondition'], ['REQ-4', 'untested'],
    ])
    expect(r.requirements.counts).toEqual({ passed: 0, failed: 2, precondition: 1, untested: 1 })
  })

  it('シナリオごと：合格率・連続失敗・結果の変化・最後の成功。中断は合格率と連続失敗に入れない', () => {
    const door = r.scenarios.find(s => s.file === 'door.yaml')!
    expect(door).toMatchObject({ runs: 4, counts: { passed: 1, failed: 2, precondition: 0, error: 0 }, passRate: 33.3, latest: 'failed', failStreak: 2, changes: 1 })
    expect(door.lastPassedAt).toBe(results[3].startedAt)
    const ping = r.scenarios.find(s => s.file === 'ping.yaml')!
    expect(ping).toMatchObject({ runs: 4, passRate: 75, latest: 'passed', failStreak: 0, changes: 2 })
    expect(r.scenarios.find(s => s.file === 'new.yaml')).toMatchObject({ runs: 0, passRate: null, latest: null, lastRunAt: null, lastPassedAt: null })
  })

  it('シナリオは気にかけるべき順：最新が成功でない（連続失敗の多い順）→ 未実行 → 成功', () => {
    expect(r.scenarios.map(s => s.file)).toEqual(['door.yaml', 'alarm.yaml', 'new.yaml', 'ping.yaml'])
  })

  it('推移：今日を含む直近の日ごとに、実行回数と内訳を数える（範囲より古いものは入れない）', () => {
    expect(r.trend).toHaveLength(TREND_DAYS)
    expect(r.trend[TREND_DAYS - 1]).toEqual({ day: '2026-12-19', runs: 3, counts: { passed: 1, failed: 1, precondition: 1, error: 0 } })
    expect(r.trend[TREND_DAYS - 2]).toEqual({ day: '2026-12-18', runs: 2, counts: { passed: 0, failed: 1, precondition: 0, error: 0 } })
    expect(r.trend[0].day).toBe(dayOf(NOW - (TREND_DAYS - 1) * DAY))
    expect(r.trend.reduce((n, d) => n + d.runs, 0)).toBe(8)
  })

  it('よく失敗するステップ：同じシナリオ・位置・内容をまとめ、回数の多い順', () => {
    expect(r.failingSteps.map(f => [f.file, f.section, f.label, f.count])).toEqual([
      ['door.yaml', 'then', 'expect → hmi text "OPEN"', 2],
      ['alarm.yaml', 'given', 'expect → ctrl', 1],
      ['ping.yaml', 'then', 'expect gw → ctrl text "PONG"', 1],
    ])
  })

  it('プロジェクトを保存していない・結果がないときも、空の分析を返す', () => {
    const empty = buildAnalytics(null, [], [], NOW)
    expect(empty).toMatchObject({ projectFile: null, totals: { scenarios: 0, runs: 0, firstRunAt: null }, latestPassRate: null, failingSteps: [] })
    expect(empty.trend).toHaveLength(TREND_DAYS)
    const noRuns = buildAnalytics('p.json', scenarios, [], NOW)
    expect(noRuns.latest.notRun).toBe(4)
    expect(noRuns.requirements.counts.untested).toBe(4)
  })
})

describe('formatAnalyticsMarkdown', () => {
  it('分析の結果を Markdown のレポートにする', () => {
    const md = formatAnalyticsMarkdown(buildAnalytics('C:/work/p.testro.json', scenarios, results, NOW))
    expect(md).toMatch(/^# testro2 シナリオ分析レポート\n/)
    expect(md).toContain('- シナリオ: 4 件 / 実行: 9 回')
    expect(md).toContain('- 削除したシナリオの結果 1 件は含めていません')
    expect(md).toContain('最新の結果での合格率: **33.3%**')
    expect(md).toContain('| 1 | 1 | 1 | 0 | 1 |')
    expect(md).toContain('| REQ-1 | 不合格 | PING（成功）、ドア（失敗） |')
    expect(md).toContain('| 2026-12-19 | 3 | 1 | 1 | 1 | 0 |')
    expect(md).toContain('| ドア（door.yaml） | 失敗 | 33.3% | 4 | 2 | 1 |')
    expect(md).toContain('| 2 | ドア | then の 1 番目: `expect → hmi text "OPEN"` |')
  })

  it('表の中の | と改行は書き換える', () => {
    const md = formatAnalyticsMarkdown(buildAnalytics('p.json', [{ file: 'a.yaml', id: 'a', name: 'A|B\nC', req: [] }], [], NOW))
    expect(md).toContain('| A\\|B C（a.yaml） | 未実行 |')
  })
})
