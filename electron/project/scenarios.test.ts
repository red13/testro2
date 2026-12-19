import { describe, it, expect, beforeEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Architecture, DeviceNode, NodeRole } from '../../src/shared/model'
import { formatIssue } from '../../src/shared/scenario'
import {
  createScenario,
  deleteScenario,
  listScenarios,
  parseScenarioText,
  readScenario,
  saveScenario,
  scenarioDir,
  scenarioFileName,
} from './scenarios'

const node = (id: string, name: string, role: NodeRole): DeviceNode =>
  ({ id, name, role, x: 0, y: 0, color: 'primary', device: { kind: 'ECU', host: '127.0.0.1', port: 0 } })

const arch = (): Architecture => ({
  nodes: [node('c', 'ctrl', 'external'), node('g', 'gw', 'target'), node('a', 'alarm', 'external')],
  connections: [
    { id: 'c1', from: 'c', to: 'g', transport: 'queue' },
    { id: 'c2', from: 'g', to: 'a', transport: 'queue' },
  ],
})

/** issue #22 の例そのまま */
const EXAMPLE = `version: 1
id: 6f1c0000-0000-4000-8000-000000000000
name: 停止中に開始指令を受けたら起動を通知する
req: [REQ-012]
given:
  - send:   { from: ctrl, to: gw, json: { cmd: "reset" } }
  - expect: { from: gw, to: ctrl, json: { status: "idle" } }
when:
  - send:   { from: ctrl, to: gw, json: { cmd: "start" } }
then:
  - expect_none: { to: alarm }
  - expect:      { from: gw, to: ctrl, json: { status: "running" }, within: 500ms }
`

let dir: string
beforeEach(() => {
  const project = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'testro2-scenario-')), 'my.testro.json')
  dir = scenarioDir(project)
})

describe('parseScenarioText', () => {
  it('issue の例の YAML を誤りなく読める', () => {
    const { scenario, issues } = parseScenarioText(EXAMPLE, arch())
    expect(issues).toEqual([])
    expect(scenario?.then[1]).toMatchObject({ op: 'expect', within: { value: 500, unit: 'ms' } })
  })

  it('YAML の書き方の誤りは行番号つきで報告する', () => {
    const text = EXAMPLE.replace('  - send:   { from: ctrl, to: gw, json: { cmd: "start" } }', '  - send:   { from: ctrl, to: gw, json: { cmd: "start" }')
    const { scenario, issues } = parseScenarioText(text, arch())
    expect(scenario).toBeNull()
    expect(issues).toHaveLength(1)
    expect(issues[0].message).toMatch(/^YAML の書き方が正しくありません/)
    expect(issues[0].line).toBeGreaterThanOrEqual(9)
    expect(formatIssue(issues[0])).toMatch(/^\d+ 行目: YAML/)
  })

  it('存在しないノード名は区切りとステップの番号つきで報告する', () => {
    const { issues } = parseScenarioText(EXAMPLE.replace('{ to: alarm }', '{ to: siren }'), arch())
    expect(issues.map(formatIssue)).toEqual(['then の 1 番目（expect_none）: to: ノード「siren」がプロジェクトにありません'])
  })

  it('空のファイルは誤り', () => {
    expect(parseScenarioText('', arch()).issues[0].message).toMatch(/キー: 値/)
  })
})

describe('シナリオファイル', () => {
  it('プロジェクトファイルと同じフォルダの scenarios/ に置く', () => {
    expect(scenarioDir(path.join('work', 'p.testro.json'))).toBe(path.join('work', 'scenarios'))
  })

  it('フォルダがまだなければ一覧は空', () => {
    expect(listScenarios(dir, arch())).toEqual([])
  })

  it('作成・保存・再読み込みができる（書いた内容がそのまま残る）', () => {
    const file = createScenario(dir, 'PING を送ると PONG が返る', 'id-1', arch())
    expect(file).toBe('PING を送ると PONG が返る.yaml')
    const created = readScenario(dir, file)
    expect(parseScenarioText(created, arch()).issues).toEqual([])

    const edited = `# コメントも残る\n${EXAMPLE}`
    saveScenario(dir, file, edited)
    expect(readScenario(dir, file)).toBe(edited)

    const list = listScenarios(dir, arch())
    expect(list).toEqual([{
      file,
      id: '6f1c0000-0000-4000-8000-000000000000',
      name: '停止中に開始指令を受けたら起動を通知する',
      req: ['REQ-012'],
      steps: 5,
      issues: [],
    }])
  })

  it('誤りのあるシナリオも保存でき、一覧に誤りとして出る（読めた名前は出す）', () => {
    saveScenario(dir, 'bad.yaml', EXAMPLE.replace('{ to: alarm }', '{ to: gw }'))
    saveScenario(dir, 'broken.yml', 'name: [')
    fs.writeFileSync(path.join(dir, 'memo.txt'), 'シナリオではない')
    const list = listScenarios(dir, arch())
    expect(list.map(s => s.file)).toEqual(['bad.yaml', 'broken.yml'])
    expect(list[0]).toMatchObject({ name: '停止中に開始指令を受けたら起動を通知する', steps: 0 })
    expect(list[0].issues[0].message).toMatch(/テスト対象/)
    expect(list[1]).toMatchObject({ name: null, id: null })
    expect(list[1].issues[0].message).toMatch(/YAML/)
  })

  it('expect の後の expect_none は注意（#92）として出る。ステップは数え、誤りにはしない', () => {
    const later = EXAMPLE.replace(
      '  - expect_none: { to: alarm }\n  - expect:      { from: gw, to: ctrl, json: { status: "running" }, within: 500ms }\n',
      '  - expect:      { from: gw, to: ctrl, json: { status: "running" }, within: 500ms }\n  - expect_none: { to: alarm }\n')
    expect(later).not.toBe(EXAMPLE)
    saveScenario(dir, 'later.yaml', later)
    const [s] = listScenarios(dir, arch())
    expect(s.steps).toBe(5)
    expect(s.issues).toMatchObject([{ section: 'then', index: 1, op: 'expect_none', level: 'warning' }])
  })

  it('構成が変わると検証の結果も変わる（ノード名の変更）', () => {
    saveScenario(dir, 'a.yaml', EXAMPLE)
    const renamed = arch()
    renamed.nodes[2].name = 'siren'
    expect(listScenarios(dir, renamed)[0].issues.map(formatIssue)).toEqual(['then の 1 番目（expect_none）: to: ノード「alarm」がプロジェクトにありません'])
  })

  it('id が同じシナリオ（ファイルのコピーなど）は、一覧で知らせる', () => {
    saveScenario(dir, 'a.yaml', EXAMPLE)
    saveScenario(dir, 'b.yaml', EXAMPLE)
    const list = listScenarios(dir, arch())
    expect(list[0].issues[0].message).toMatch(/id が b.yaml と同じです/)
    expect(list[1].issues[0].message).toMatch(/id が a.yaml と同じです/)
  })

  it('ファイル名は Windows で使えない文字を除き、既存のファイルと重ならないようにする', () => {
    expect(scenarioFileName(dir, 'a/b:c?')).toBe('a_b_c_.yaml')
    expect(scenarioFileName(dir, '  ')).toBe('scenario.yaml')
    createScenario(dir, '同じ名前', 'id-1', arch())
    expect(createScenario(dir, '同じ名前', 'id-2', arch())).toBe('同じ名前-2.yaml')
  })

  it('scenarios/ の外を指すファイル名は受け付けない', () => {
    saveScenario(dir, 'a.yaml', EXAMPLE)
    expect(() => readScenario(dir, '../my.testro.json')).toThrow(/ファイル名が正しくありません/)
    expect(() => saveScenario(dir, '../x.yaml', 'x')).toThrow(/ファイル名が正しくありません/)
    expect(() => saveScenario(dir, 'x.txt', 'x')).toThrow(/ファイル名が正しくありません/)
    expect(() => deleteScenario(dir, '..\\a.yaml')).toThrow(/ファイル名が正しくありません/)
  })

  it('削除できる', () => {
    saveScenario(dir, 'a.yaml', EXAMPLE)
    deleteScenario(dir, 'a.yaml')
    expect(listScenarios(dir, arch())).toEqual([])
  })
})
