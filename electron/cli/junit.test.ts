import { describe, it, expect } from 'vitest'
import { escapeXml, toJUnitXml } from './junit'
import type { CliEntry } from './run'
import type { ScenarioRunResult } from '../../src/shared/scenario'

// JUnit XML（#41）

const result = (file: string, outcome: ScenarioRunResult['outcome'], extra: Partial<ScenarioRunResult> = {}): ScenarioRunResult => ({
  file, id: `id-${file}`, name: `${file} の名前`, req: [], outcome, startedAt: 1_000, finishedAt: 1_250, vt: 1000, steps: [], logFile: null, ...extra,
})

const failedStep = {
  section: 'then' as const, index: 0, label: 'expect gw → ctrl text "PONG"', status: 'failed' as const,
  message: '1000ms 以内に、条件に合う受信が ctrl に届きませんでした', expected: 'gw → ctrl text "PONG"',
  actual: [{ vt: 0, from: 'gw', to: 'ctrl', bytes: [80, 73, 78, 71] }],
}

const entries: CliEntry[] = [
  { file: 'ok.yaml', result: result('ok.yaml', 'passed', { req: ['REQ-1', 'REQ-2'] }) },
  { file: 'ng.yaml', result: result('ng.yaml', 'failed', { steps: [failedStep] }) },
  { file: 'pre.yaml', result: result('pre.yaml', 'precondition', { steps: [{ ...failedStep, section: 'given' }] }) },
  { file: 'bad.yaml', error: 'シナリオに誤りがあるため実行できません\nwhen の 1 番目（send）: from: ノード「nobody」がプロジェクトにありません' },
]

describe('toJUnitXml', () => {
  const xml = toJUnitXml(entries, { timestamp: Date.UTC(2026, 11, 19, 2, 0, 0) })

  it('1シナリオ = 1 testcase。件数（失敗・エラー）と所要時間を数える', () => {
    expect(xml).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>\n<testsuites name="testro2" tests="4" failures="1" errors="2" skipped="0" time="0.750">/)
    expect(xml).toContain('<testsuite name="testro2" tests="4" failures="1" errors="2" skipped="0" time="0.750" timestamp="2026-12-19T02:00:00">')
    expect(xml.match(/<testcase /g)).toHaveLength(4)
  })

  it('成功は中身なし。要求 ID は property に入れる', () => {
    expect(xml).toContain([
      '    <testcase classname="ok.yaml" name="ok.yaml の名前" time="0.250">',
      '      <properties>',
      '        <property name="req" value="REQ-1"/>',
      '        <property name="req" value="REQ-2"/>',
      '      </properties>',
      '    </testcase>',
    ].join('\n'))
  })

  it('失敗は failure。失敗したステップと期待値・実際の値を入れる', () => {
    expect(xml).toContain('<failure message="then の 1 番目: 1000ms 以内に、条件に合う受信が ctrl に届きませんでした" type="failed">')
    expect(xml).toContain('期待値  : gw → ctrl text &quot;PONG&quot;')
    expect(xml).toContain('実際の値: 0ms gw → ctrl &quot;PING&quot;')
  })

  it('前提エラーと、実行できなかったものは error（種類で区別する）', () => {
    expect(xml).toMatch(/<testcase classname="pre.yaml"[^]*?<error message="前提エラー（given で失敗）: 1000ms 以内に[^"]*" type="precondition">/)
    expect(xml).toMatch(/<testcase classname="bad.yaml" name="bad.yaml" time="0.000">\n {6}<error message="シナリオに誤りがあるため実行できません" type="error">[^<]*ノード「nobody」がプロジェクトにありません<\/error>/)
  })

  it('XML の特殊文字はエスケープし、使えない制御文字は取り除く', () => {
    expect(escapeXml('a<b>&"c\'\u0001d')).toBe('a&lt;b&gt;&amp;&quot;c&apos;d')
    const x = toJUnitXml([{ file: 'x.yaml', result: result('x.yaml', 'passed', { name: '<&>' }) }])
    expect(x).toContain('name="&lt;&amp;&gt;"')
  })

  it('シナリオがなくても、形の正しい XML にする', () => {
    expect(toJUnitXml([])).toMatch(/tests="0" failures="0" errors="0"/)
  })
})
