import { describe, it, expect } from 'vitest'
import type { Architecture, DeviceNode, NodeRole } from './model'
import { type InterfaceLoad, parseInterfaces } from './interfaces'
import {
  type ScenarioIssue,
  type ScenarioOutcome,
  defaultRangeMs,
  describeStep,
  diffJson,
  encodeData,
  explainMismatch,
  errorsOf,
  expectNoneOrderWarnings,
  formatIssue,
  isWarning,
  matchBytes,
  matchData,
  parseBytesPattern,
  parseWithin,
  scenarioTemplate,
  summarizeRequirements,
  validateScenario,
} from './scenario'

const node = (id: string, name: string, role: NodeRole): DeviceNode =>
  ({ id, name, role, x: 0, y: 0, device: { kind: 'ECU', host: '127.0.0.1', port: 0 } })

// ctrl（外部）→ gw（テスト対象）→ alarm（外部）。panel（外部）はどこともつながっていない
const arch = (): Architecture => ({
  nodes: [node('c', 'ctrl', 'external'), node('g', 'gw', 'target'), node('a', 'alarm', 'external'), node('p', 'panel', 'external')],
  connections: [
    { id: 'c1', from: 'c', to: 'g', transport: 'queue' },
    { id: 'c2', from: 'g', to: 'a', transport: 'queue' },
  ],
})

/** issue の例（concept.md・#22 の例） */
const example = () => ({
  version: 1,
  id: '6f1c0000-0000-4000-8000-000000000000',
  name: '停止中に開始指令を受けたら起動を通知する',
  req: ['REQ-012'],
  given: [
    { send: { from: 'ctrl', to: 'gw', json: { cmd: 'reset' } } },
    { expect: { from: 'gw', to: 'ctrl', json: { status: 'idle' } } },
  ],
  when: [{ send: { from: 'ctrl', to: 'gw', json: { cmd: 'start' } } }],
  // expect_none は expect より前に書く（#90・#92）
  then: [
    { expect_none: { to: 'alarm' } },
    { expect: { from: 'gw', to: 'ctrl', json: { status: 'running' }, within: '500ms' } },
  ],
})

const issuesOf = (data: unknown): ScenarioIssue[] => validateScenario(data, arch()).issues
const only = (data: unknown) => {
  const issues = issuesOf(data)
  expect(issues).toHaveLength(1)
  return issues[0]
}
/** example() の then の1つ目を差し替えたもの */
const withThen = (step: unknown) => ({ ...example(), then: [step] })
const withWhen = (step: unknown) => ({ ...example(), when: [step] })

describe('validateScenario', () => {
  it('issue の例の形式は誤りなく読め、ステップが決まった形になる', () => {
    const { scenario, issues } = validateScenario(example(), arch())
    expect(issues).toEqual([])
    expect(scenario?.name).toBe('停止中に開始指令を受けたら起動を通知する')
    expect(scenario?.req).toEqual(['REQ-012'])
    expect(scenario?.given).toHaveLength(2)
    expect(scenario?.when[0]).toEqual({ op: 'send', from: 'ctrl', to: 'gw', data: { json: { cmd: 'start' } } })
    expect(scenario?.then).toEqual([
      { op: 'expect_none', to: 'alarm' },
      { op: 'expect', from: 'gw', to: 'ctrl', data: { json: { status: 'running' } }, within: { value: 500, unit: 'ms' } },
    ])
  })

  it('存在しないノード名は、どの区切りの何番目のステップかと一緒に報告する', () => {
    const issue = only(withThen({ expect_none: { to: 'siren' } }))
    expect(issue).toMatchObject({ section: 'then', index: 0, op: 'expect_none' })
    expect(formatIssue(issue)).toBe('then の 1 番目（expect_none）: to: ノード「siren」がプロジェクトにありません')

    const data = example()
    data.given[1] = { expect: { from: 'gw', to: 'ctrl', json: { status: 'idle' } } }
    data.given.push({ send: { from: 'nobody', to: 'gw', json: { cmd: 'x' } } } as never)
    expect(formatIssue(only(data))).toMatch(/^given の 3 番目（send）: from: ノード「nobody」/)
  })

  it('テスト対象のノードから送る・テスト対象で受信を確かめるのは誤り（#34 から引き継ぎ）', () => {
    expect(only(withWhen({ send: { from: 'gw', to: 'ctrl', text: 'x' } })).message).toMatch(/「gw」はテスト対象です/)
    expect(only(withThen({ expect: { from: 'ctrl', to: 'gw', text: 'x' } })).message).toMatch(/「gw」はテスト対象です/)
    expect(only(withThen({ expect_none: { to: 'gw' } })).message).toMatch(/「gw」はテスト対象です/)
  })

  it('コネクションのないノードの間の send / expect は誤り。コネクションの向きは問わない', () => {
    expect(only(withWhen({ send: { from: 'panel', to: 'gw', text: 'x' } })).message).toMatch(/「panel」と「gw」の間にコネクションがありません/)
    // alarm ← gw（コネクションは gw → alarm）だが、alarm から gw へも送れる
    expect(issuesOf(withWhen({ send: { from: 'alarm', to: 'gw', text: 'x' } }))).toEqual([])
  })

  it('同じ名前のノードが複数ある構成では、その名前を使えない', () => {
    const a = arch()
    a.nodes.push(node('c2', 'ctrl', 'external'))
    const issues = validateScenario(example(), a).issues
    expect(issues.length).toBeGreaterThan(0)
    expect(issues[0].message).toMatch(/「ctrl」が複数あります/)
  })

  it('ステップの書き方の誤りを見つける', () => {
    expect(only(withWhen({ sned: { from: 'ctrl', to: 'gw', text: 'x' } })).message).toMatch(/「sned」という操作はありません/)
    expect(only(withWhen({ send: { from: 'ctrl', to: 'gw', text: 'x' }, expect: {} })).message).toMatch(/どれか1つ/)
    expect(only(withWhen({ send: { from: 'ctrl', to: 'gw' } })).message).toMatch(/送るデータ/)
    expect(only(withWhen({ send: { from: 'ctrl', to: 'gw', text: 'a', bytes: '01' } })).message).toMatch(/どれか1つだけ/)
    expect(issuesOf(withWhen({ send: { form: 'ctrl', to: 'gw', text: 'x' } })).map(i => i.message)).toEqual([
      '使えない項目があります: form（使えるのは from, to, bytes, text, json, msg, fields）',
      'from にノード名を書いてください',
    ])
    expect(only(withWhen({ send: { from: 'ctrl', to: 'gw', bytes: '01 **' } })).message).toMatch(/send の bytes には \*\* を使えません/)
    expect(only(withThen({ expect: { to: 'ctrl', bytes: '0g' } })).message).toMatch(/16進でない「0g」/)
    expect(only(withThen({ expect: { to: 'ctrl', bytes: '012' } })).message).toMatch(/奇数/)
    expect(only(withThen({ expect: { to: 'ctrl', within: 'soon' } })).message).toMatch(/within「soon」が読めません/)
    expect(only(withThen({ expect: { to: 'ctrl', within: '1s', until: { from: 'gw' } } })).message).toMatch(/同時に書けません/)
    expect(only(withThen({ expect: { to: 'ctrl', text: 'x', extra: 1 } })).message).toMatch(/使えない項目があります: extra/)
  })

  it('send に未知の項目（within など）は書けない', () => {
    expect(only(withWhen({ send: { from: 'ctrl', to: 'gw', text: 'x', within: '1s' } })).message).toMatch(/使えない項目があります: within/)
  })

  it('until の区切りを読める', () => {
    const { scenario, issues } = validateScenario(withThen({ expect_none: { to: 'alarm', until: { from: 'gw', json: { status: 'stopped' } } } }), arch())
    expect(issues).toEqual([])
    expect(scenario?.then[0]).toEqual({ op: 'expect_none', to: 'alarm', until: { from: 'gw', data: { json: { status: 'stopped' } } } })
    expect(only(withThen({ expect_none: { to: 'alarm', until: {} } })).message).toMatch(/from か to/)
  })

  describe('順不同グループ unordered（#42）', () => {
    const group = (extra: Record<string, unknown> = {}) => ({
      unordered: [
        { expect: { from: 'gw', to: 'ctrl', text: 'A' } },
        { expect: { to: 'alarm', text: 'B' } },
      ],
      ...extra,
    })

    it('中の expect と、グループの範囲を読める', () => {
      const { scenario, issues } = validateScenario(withThen(group({ within: '1s' })), arch())
      expect(issues).toEqual([])
      expect(scenario?.then[0]).toEqual({
        op: 'unordered',
        expects: [{ from: 'gw', to: 'ctrl', data: { text: 'A' } }, { to: 'alarm', data: { text: 'B' } }],
        within: { value: 1000, unit: 'ms' },
      })
      expect(describeStep(scenario!.then[0])).toBe('unordered [expect gw → ctrl text "A"; expect → alarm text "B"] within 1000ms')
    })

    it('until もグループに書ける', () => {
      const { scenario, issues } = validateScenario(withThen(group({ until: { from: 'gw', to: 'ctrl', text: 'END' } })), arch())
      expect(issues).toEqual([])
      expect(scenario?.then[0]).toMatchObject({ op: 'unordered', until: { from: 'gw', to: 'ctrl', data: { text: 'END' } } })
    })

    it('書き方の誤りを、グループの中の何番目かと一緒に報告する', () => {
      expect(only(withThen({ unordered: [] })).message).toMatch(/expect を1つ以上/)
      expect(only(withThen({ unordered: { expect: { to: 'ctrl' } } })).message).toMatch(/expect を1つ以上/)
      const send = only(withThen({ unordered: [{ send: { from: 'ctrl', to: 'gw', text: 'x' } }] }))
      expect(send).toMatchObject({ section: 'then', index: 0, op: 'unordered の 1 番目' })
      expect(send.message).toMatch(/expect だけを書けます/)
      expect(only(withThen({ unordered: [{ expect: { to: 'ctrl', within: '1s' } }] })).message).toMatch(/unordered と同じ高さに/)
      const target = only(withThen({ unordered: [{ expect: { to: 'ctrl' } }, { expect: { to: 'gw' } }] }))
      expect(formatIssue(target)).toMatch(/^then の 1 番目（unordered の 2 番目）: to: ノード「gw」はテスト対象です/)
      expect(only(withThen(group({ extra: 1 }))).message).toMatch(/使えない項目があります: extra/)
      expect(only(withThen(group({ within: '1s', until: { from: 'gw' } }))).message).toMatch(/同時に書けません/)
    })
  })

  it('全体の項目の誤りを見つける', () => {
    const bad = (patch: Record<string, unknown>) => issuesOf({ ...example(), ...patch }).map(i => i.message)
    expect(bad({ version: 2 })).toEqual(['version は 1 です'])
    expect(bad({ id: '' })).toEqual(['id がありません'])
    expect(bad({ name: undefined })).toEqual(['name がありません'])
    expect(bad({ req: 'REQ-1' })[0]).toMatch(/req は要求 ID の配列/)
    expect(bad({ then: [] })).toEqual(['then にステップを1つ以上書いてください'])
    expect(bad({ when: undefined })).toEqual(['when にステップを1つ以上書いてください'])
    expect(bad({ then: { expect: {} } })[0]).toMatch(/ステップの配列/)
    expect(bad({ steps: [] })[0]).toMatch(/使えない項目があります: steps/)
    // given と req は書かなくてよい
    expect(bad({ given: undefined, req: undefined })).toEqual([])
    expect(issuesOf('text')[0].message).toMatch(/キー: 値/)
  })

  it('誤りは1つ目で止めず、すべて報告する', () => {
    const data = { ...example(), when: [{ send: { from: 'x', to: 'gw', text: 'a' } }], then: [{ expect: { to: 'y' } }, { expect_none: { to: 'gw' } }] }
    expect(issuesOf(data).map(formatIssue)).toEqual([
      'when の 1 番目（send）: from: ノード「x」がプロジェクトにありません',
      'then の 1 番目（expect）: to: ノード「y」がプロジェクトにありません',
      'then の 2 番目（expect_none）: to: ノード「gw」はテスト対象です。シナリオから送る・受信を確かめるのは外部のノードだけです',
    ])
  })
})

describe('expect の後の expect_none の注意（#92）', () => {
  const warningsFor = (sections: { given?: unknown[]; when?: unknown[]; then: unknown[] }) => {
    const { scenario, issues } = validateScenario({ ...example(), given: [], when: [{ send: { from: 'ctrl', to: 'gw', text: 'GO' } }], ...sections }, arch())
    // 注意があっても、誤りはなく、実行できる（scenario が返る）
    expect(errorsOf(issues)).toEqual([])
    expect(scenario).not.toBeNull()
    return issues.map(i => ({ ...i, text: formatIssue(i) }))
  }

  it('send を挟まずに expect の後に書いた expect_none に、注意を出す', () => {
    const issues = warningsFor({ then: [{ expect: { to: 'ctrl' } }, { expect_none: { to: 'alarm' } }] })
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ section: 'then', index: 1, op: 'expect_none', level: 'warning' })
    expect(isWarning(issues[0])).toBe(true)
    expect(issues[0].text).toMatch(/^then の 2 番目（expect_none）: expect の後の expect_none は/)
  })

  it('unordered の後も注意する。expect_none が続けば、それぞれに注意する', () => {
    const issues = warningsFor({
      then: [{ unordered: [{ expect: { to: 'ctrl' } }] }, { expect_none: { to: 'alarm' } }, { expect_none: { to: 'ctrl' } }],
    })
    expect(issues.map(i => i.index)).toEqual([1, 2])
  })

  it('expect より前の expect_none、send を挟んだ expect_none には注意しない', () => {
    expect(warningsFor({ then: [{ expect_none: { to: 'alarm' } }, { expect: { to: 'ctrl' } }] })).toEqual([])
    expect(warningsFor({
      then: [{ expect: { to: 'ctrl' } }, { send: { from: 'ctrl', to: 'gw', text: 'AGAIN' } }, { expect_none: { to: 'alarm' } }],
    })).toEqual([])
  })

  it('判定の位置は区切りをまたいで続くので、区切りをまたいでも注意する', () => {
    const issues = warningsFor({
      when: [{ send: { from: 'ctrl', to: 'gw', text: 'GO' } }, { expect: { to: 'ctrl' } }],
      then: [{ expect_none: { to: 'alarm' } }],
    })
    expect(issues).toMatchObject([{ section: 'then', index: 0, level: 'warning' }])
    // given の expect の後でも、when の send を挟めば注意しない
    expect(warningsFor({ given: [{ expect: { to: 'ctrl' } }], then: [{ expect_none: { to: 'alarm' } }] })).toEqual([])
  })

  it('誤りがあるときは注意を調べない（誤りだけを返す）', () => {
    const { scenario, issues } = validateScenario({
      ...example(),
      then: [{ expect: { to: 'nobody' } }, { expect_none: { to: 'alarm' } }],
    }, arch())
    expect(scenario).toBeNull()
    expect(issues.every(i => !isWarning(i))).toBe(true)
  })

  it('expectNoneOrderWarnings は、読み込んだステップから直接調べられる', () => {
    const step = (op: 'send' | 'expect' | 'expect_none') =>
      op === 'send' ? { op, from: 'ctrl', to: 'gw', data: { text: 'x' } } : { op, to: 'ctrl' }
    expect(expectNoneOrderWarnings({ given: [], when: [step('send')], then: [step('expect'), step('expect_none')] } as never))
      .toHaveLength(1)
  })
})

describe('データ', () => {
  it('bytes は空白あり・なしのどちらでも読め、** は問わない1バイト', () => {
    expect(parseBytesPattern('01 02 ff', false)).toEqual([1, 2, 255])
    expect(parseBytesPattern('0102FF', false)).toEqual([1, 2, 255])
    expect(parseBytesPattern('01 ** 03', true)).toEqual([1, null, 3])
    expect(() => parseBytesPattern('01 **', false)).toThrow(/\*\*/)
  })

  it('bytes の照合は、長さが同じで ** 以外が一致すること', () => {
    const p = parseBytesPattern('01 ** 03', true)
    expect(matchBytes(p, Uint8Array.from([1, 9, 3]))).toBe(true)
    expect(matchBytes(p, Uint8Array.from([1, 9, 4]))).toBe(false)
    expect(matchBytes(p, Uint8Array.from([1, 9, 3, 0]))).toBe(false)
    expect(matchBytes(p, Uint8Array.from([1, 9]))).toBe(false)
  })

  it('送るデータのバイト列：bytes はそのまま、text と json は UTF-8', () => {
    expect([...encodeData({ bytes: '50 49' })]).toEqual([0x50, 0x49])
    expect(new TextDecoder().decode(encodeData({ text: 'PING' }))).toBe('PING')
    expect(new TextDecoder().decode(encodeData({ json: { cmd: 'start', n: 1 } }))).toBe('{"cmd":"start","n":1}')
  })

  it('受信データの照合（text・bytes・json）', () => {
    const utf8 = (s: string) => new TextEncoder().encode(s)
    expect(matchData({ text: 'PONG' }, utf8('PONG'))).toBe(true)
    expect(matchData({ text: 'PONG' }, utf8('PONG!'))).toBe(false)
    expect(matchData({ bytes: '50 4f ** 47' }, utf8('PONG'))).toBe(true)
    expect(matchData({ json: { a: 1 } }, utf8('{ "a": 1, "b": 2 }'))).toBe(true)
    expect(matchData({ json: { a: 1 } }, utf8('not json'))).toBe(false)
  })

  it('within は ms / s / cycles を読む', () => {
    expect(parseWithin('500ms')).toEqual({ value: 500, unit: 'ms' })
    expect(parseWithin('2s')).toEqual({ value: 2000, unit: 'ms' })
    expect(parseWithin('3 cycles')).toEqual({ value: 3, unit: 'cycles' })
    expect(parseWithin('1 cycle')).toEqual({ value: 1, unit: 'cycles' })
    expect(parseWithin('0ms')).toBeNull()
    expect(parseWithin(500)).toBeNull()
  })
})

describe('scenarioTemplate', () => {
  it('外部のノードと、そのつなぎ先のノードを使ったひな形を作る', () => {
    const text = scenarioTemplate('id-1', '新規', arch())
    expect(text).toContain('id: id-1')
    expect(text).toContain('name: "新規"')
    expect(text).toContain('send:   { from: "ctrl", to: "gw", text: "PING" }')
    expect(text).toContain('expect: { from: "gw", to: "ctrl", text: "PONG" }')
  })
})

describe('json の部分一致（#35）', () => {
  const utf8 = (v: unknown) => new TextEncoder().encode(JSON.stringify(v))

  it('期待値に書いたキーだけを比べ、"*" は値を問わない（issue の完了条件）', () => {
    const spec = { json: { status: 'ok', id: '*' } }
    expect(matchData(spec, utf8({ status: 'ok', id: 3, extra: 1 }))).toBe(true)
    expect(matchData(spec, utf8({ status: 'ng', id: 3 }))).toBe(false)
    // "*" でもキーは必要
    expect(matchData(spec, utf8({ status: 'ok' }))).toBe(false)
  })

  it('入れ子のオブジェクトも部分一致。配列は要素の数が同じで、要素ごとに部分一致', () => {
    const spec = { json: { body: { temp: 25 }, list: [{ id: 1 }, '*'] } }
    expect(matchData(spec, utf8({ body: { temp: 25, unit: 'C' }, list: [{ id: 1, x: 0 }, 9] }))).toBe(true)
    expect(matchData(spec, utf8({ body: { temp: 25 }, list: [{ id: 1 }] }))).toBe(false)
    expect(matchData(spec, utf8({ body: { temp: '25' }, list: [{ id: 1 }, 9] }))).toBe(false)
  })

  it('JSON として読めない受信は一致しない', () => {
    expect(matchData({ json: { a: 1 } }, new TextEncoder().encode('{a:1}'))).toBe(false)
    expect(matchData({ json: '*' }, new TextEncoder().encode('not json'))).toBe(false)
    expect(matchData({ json: '*' }, new TextEncoder().encode('3'))).toBe(true)
  })

  it('違ったキーと、期待値・実際の値を示す', () => {
    expect(diffJson({ status: 'ok', id: '*', body: { temp: 25 } }, { status: 'ng', body: { temp: 30 } })).toEqual([
      '$.status: 期待値 "ok" / 実際の値 "ng"',
      '$.id: 期待値 "*" / 実際の値 （キーがない）',
      '$.body.temp: 期待値 25 / 実際の値 30',
    ])
    expect(diffJson({ 'a-b': [1, 2] }, { 'a-b': [1] })).toEqual(['$["a-b"]: 期待値 [1,2] / 実際の値 [1]'])
    expect(diffJson({ a: 1 }, [1])).toEqual(['$: 期待値 {"a":1} / 実際の値 [1]'])
    expect(explainMismatch({ json: { a: 1 } }, new TextEncoder().encode('x'))).toEqual(['JSON として読めません'])
    expect(explainMismatch({ text: 'x' }, new TextEncoder().encode('y'))).toEqual([])
  })
})

describe('summarizeRequirements（#40）', () => {
  const scenarios = [
    { file: 'a.yaml', name: 'A', req: ['REQ-2', 'REQ-10'] },
    { file: 'b.yaml', name: 'B', req: ['REQ-2'] },
    { file: 'c.yaml', name: null, req: ['REQ-3'] },
    { file: 'd.yaml', name: 'D', req: [] },
  ]

  it('要求ごとに、不合格 > 前提エラー > 未テスト > 合格 の順で結果を決める', () => {
    const summary = summarizeRequirements(scenarios, {
      'a.yaml': { outcome: 'passed' },
      'b.yaml': { outcome: 'precondition' },
    })
    expect(summary.map(r => [r.req, r.status])).toEqual([
      ['REQ-2', 'precondition'],
      ['REQ-3', 'untested'],
      ['REQ-10', 'passed'],
    ])
    expect(summary[0].scenarios).toEqual([
      { file: 'a.yaml', name: 'A', outcome: 'passed' },
      { file: 'b.yaml', name: 'B', outcome: 'precondition' },
    ])
    expect(summary[1].scenarios[0]).toEqual({ file: 'c.yaml', name: 'c.yaml', outcome: null })
  })

  it('前提エラーは不合格と区別し、不合格があれば不合格', () => {
    const status = (a: ScenarioOutcome, b: ScenarioOutcome) =>
      summarizeRequirements(scenarios.slice(0, 2), { 'a.yaml': { outcome: a }, 'b.yaml': { outcome: b } })[0].status
    expect(status('failed', 'precondition')).toBe('failed')
    expect(status('passed', 'passed')).toBe('passed')
    expect(status('passed', 'cancelled')).toBe('untested')
    expect(status('error', 'passed')).toBe('untested')
  })
})

describe('defaultRangeMs（#43）', () => {
  it('最も長い周期の 3 周期分。ただし 1000ms 以上。周期がなければ 1000ms', () => {
    expect(defaultRangeMs(500)).toBe(1500)
    expect(defaultRangeMs(100)).toBe(1000)
    expect(defaultRangeMs(null)).toBe(1000)
  })
})

describe('インタフェースの定義と照らし合わせる（#123）', () => {
  const interfaces = parseInterfaces({
    messages: {
      Start: { fields: { cmd: { type: 'string', values: ['start', 'reset'] }, seq: { type: 'integer', optional: true } } },
      Status: { fields: { status: { type: 'string', values: ['idle', 'running'] } } },
    },
  })
  const scenario = (when: unknown[], then: unknown[]) => ({ ...example(), given: [], when, then })
  const run = (data: unknown, defs: InterfaceLoad | null = interfaces) => validateScenario(data, arch(), defs)

  it('msg と fields で書くと、種類のキーを付けた JSON になる。定義に合っていれば注意なし', () => {
    const { scenario: s, issues } = run(scenario(
      [{ send: { from: 'ctrl', to: 'gw', msg: 'Start', fields: { cmd: 'start' } } }],
      [{ expect: { from: 'gw', to: 'ctrl', msg: 'Status', fields: { status: 'running' } } }],
    ))
    expect(issues).toEqual([])
    expect(s!.when[0]).toMatchObject({ op: 'send', data: { json: { msg: 'Start', cmd: 'start' } } })
    expect(s!.then[0]).toMatchObject({ op: 'expect', data: { json: { msg: 'Status', status: 'running' } } })
  })

  it('定義に合わないときは注意（実行はできる）。expect は書いた部分だけ比べる', () => {
    const { scenario: s, issues } = run(scenario(
      [{ send: { from: 'ctrl', to: 'gw', msg: 'Start', fields: { cmd: 'go', extra: 1 } } }],
      [
        { expect: { from: 'gw', to: 'ctrl', msg: 'Stat' } },
        { expect: { from: 'gw', to: 'ctrl', json: { msg: 'Status', status: 'stopped' } } },
        { expect: { from: 'gw', to: 'ctrl', msg: 'Status' } },
      ],
    ))
    expect(s).not.toBeNull()
    expect(errorsOf(issues)).toEqual([])
    expect(issues.map(formatIssue)).toEqual([
      'when の 1 番目（send）: 「Start」の cmd は "start" / "reset" のどれかです（"go"）',
      'when の 1 番目（send）: 項目「extra」は「Start」の定義にありません',
      'then の 1 番目（expect）: メッセージ「Stat」は定義にありません',
      'then の 2 番目（expect）: 「Status」の status は "idle" / "running" のどれかです（"stopped"）',
    ])
  })

  it('send は必須の項目がないと注意する', () => {
    const { issues } = run(scenario([{ send: { from: 'ctrl', to: 'gw', msg: 'Start' } }], [{ expect: { to: 'ctrl' } }]))
    expect(issues.map(formatIssue)).toEqual(['when の 1 番目（send）: 「Start」の必須の項目「cmd」がありません'])
  })

  it('書き方の誤りは誤りにする', () => {
    const errs = (step: Record<string, unknown>) => errorsOf(run(scenario([{ send: { from: 'ctrl', to: 'gw', ...step } }], [{ expect: { to: 'ctrl' } }])).issues).map(i => i.message)
    expect(errs({ fields: { cmd: 'start' } })).toEqual(['fields を書くときは、msg にメッセージの名前を書いてください'])
    expect(errs({ msg: 'Start', text: 'x' })).toEqual(['msg と text は同時に書けません（データはどれか1つの書き方で書いてください）'])
    expect(errs({ msg: 'Start', fields: [1] })).toEqual(['fields は「項目: 値」の形で書いてください（例 { cmd: unlock }）'])
    expect(errs({ msg: 'Start', fields: { msg: 'x' } })).toEqual(['fields に「msg」は書けません（メッセージの種類は msg に書きます）'])
  })

  it('定義ファイルがないときは、照らし合わせられないことを注意する。定義ファイルの誤りも注意で知らせる', () => {
    const data = scenario([{ send: { from: 'ctrl', to: 'gw', msg: 'Start', fields: { cmd: 'start' } } }], [{ expect: { to: 'ctrl' } }])
    expect(run(data, null).issues.map(formatIssue)).toEqual(['when の 1 番目（send）: メッセージ「Start」を定義と照らし合わせられません（interfaces.yaml がありません）'])
    const broken = parseInterfaces({ messages: { Start: { fields: { cmd: { type: 'string', values: ['start'] } } } }, extra: 1 })
    expect(run(data, broken).issues.map(formatIssue)).toEqual(['interfaces.yaml に誤りがあります（誤りのある定義は使いません）: 使えない項目があります: extra（使えるのは key, messages）'])
  })

  it('種類のキーを持たない json や text は、定義の対象外（注意しない）', () => {
    expect(run(example()).issues).toEqual([])
  })
})

describe('故障の注入（#124）', () => {
  const run = (steps: unknown[]) => validateScenario({ ...example(), given: [], when: steps, then: [{ expect: { to: 'ctrl' } }] }, arch())
  const errs = (step: unknown) => errorsOf(run([step]).issues).map(i => i.message)

  it('コネクションとノードの故障、回復を読む', () => {
    const { scenario, issues } = run([
      { fault: { connection: ['gw', 'ctrl'], drop: 'all' } },
      { fault: { connection: ['ctrl', 'gw'], drop: 2 } },
      { fault: { connection: ['gw', 'alarm'], corrupt: 1 } },
      { fault: { connection: ['gw', 'alarm'], delay: '2s' } },
      { fault: { node: 'gw', stop: true } },
      { recover: { connection: ['alarm', 'gw'] } },
      { recover: { node: 'gw' } },
      { recover: {} },
    ])
    expect(issues).toEqual([])
    expect(scenario!.when).toEqual([
      { op: 'fault', connection: ['gw', 'ctrl'], drop: 'all' },
      { op: 'fault', connection: ['ctrl', 'gw'], drop: 2 },
      { op: 'fault', connection: ['gw', 'alarm'], corrupt: 1 },
      { op: 'fault', connection: ['gw', 'alarm'], delayMs: 2000 },
      { op: 'fault', node: 'gw', stop: true },
      { op: 'recover', connection: ['alarm', 'gw'] },
      { op: 'recover', node: 'gw' },
      { op: 'recover' },
    ])
    expect(scenario!.when.map(describeStep)).toEqual([
      'fault gw — ctrl 欠落（すべて）', 'fault ctrl — gw 欠落（次の 2 件）', 'fault gw — alarm 化け（次の 1 件）',
      'fault gw — alarm 遅延 +2000ms', 'fault gw 停止', 'recover alarm — gw', 'recover gw', 'recover すべて',
    ])
  })

  it('書き方の誤りを見つける', () => {
    expect(errs({ fault: { drop: 'all' } })).toEqual(['fault には connection（コネクションの両端）か node（ノード）を書いてください'])
    expect(errs({ fault: { connection: ['gw'], drop: 'all' } })).toEqual(['connection には、コネクションの両端のノード名を2つ書いてください（例 connection: [CGW, ZoneRear]）'])
    expect(errs({ fault: { connection: ['ctrl', 'alarm'], drop: 'all' } })).toEqual(['ノード「ctrl」と「alarm」の間にコネクションがありません'])
    expect(errs({ fault: { connection: ['gw', 'ctrl'] } })).toEqual(['fault には、起こす故障を1つ書いてください（コネクションは drop / corrupt / delay、ノードは stop）'])
    expect(errs({ fault: { connection: ['gw', 'ctrl'], drop: 'all', corrupt: 1 } })).toEqual(['fault に書ける故障は1つだけです（drop, corrupt があります。複数の故障は fault を分けて書いてください）'])
    expect(errs({ fault: { connection: ['gw', 'ctrl'], drop: 0 } })).toEqual(['drop は all（解くまですべて）か、1 以上の整数（次の N 件）で書いてください'])
    expect(errs({ fault: { connection: ['gw', 'ctrl'], delay: '3 cycles' } })).toEqual(['delay「3 cycles」が読めません（例 50ms / 2s）'])
    expect(errs({ fault: { node: 'gw', drop: 'all' } })).toEqual(['ノードに起こせる故障は stop だけです（drop はコネクションに書きます）'])
    expect(errs({ fault: { node: 'gw', stop: false } })).toEqual(['stop は true で書いてください（再開は recover で行います）'])
    expect(errs({ fault: { connection: ['gw', 'ctrl'], stop: true } })).toEqual(['stop はノードに起こす故障です（node: ノード名 と一緒に書いてください）'])
    expect(errs({ recover: { node: 'nobody' } })).toEqual(['node: ノード「nobody」がプロジェクトにありません'])
  })

  it('故障・回復のステップは、expect_none の書く順番の注意（#92）に影響しない', () => {
    const { issues } = validateScenario({ ...example(), given: [],
      when: [{ send: { from: 'ctrl', to: 'gw', text: 'x' } }],
      then: [{ expect_none: { to: 'alarm' } }, { fault: { node: 'gw', stop: true } }, { expect: { to: 'ctrl' } }] }, arch())
    expect(issues).toEqual([])
  })
})
