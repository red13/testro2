import { describe, it, expect } from 'vitest'
import type { StubRule } from './model'
import { formToRule, newStubRow, parseStubData, readStubRules, ruleToForm } from './stub'

// 外部のノードのスタブ（#111）：プロジェクトファイルの検証と、画面のフォームとの変換

describe('データの入力（parseStubData）', () => {
  it('text・bytes・json を読む', () => {
    expect(parseStubData('text', 'OK', false)).toEqual({ spec: { text: 'OK' } })
    expect(parseStubData('bytes', ' 01 02 ff ', false)).toEqual({ spec: { bytes: '01 02 ff' } })
    expect(parseStubData('json', '{"status":"unlocked"}', false)).toEqual({ spec: { json: { status: 'unlocked' } } })
  })

  it('誤りを返す。** は受信の条件だけで使える', () => {
    expect(parseStubData('bytes', '', false).error).toMatch(/16進で入力/)
    expect(parseStubData('bytes', '0g', false).error).toMatch(/16進でない/)
    expect(parseStubData('bytes', '01 **', false).error).toMatch(/送るデータの bytes には \*\* を使えません/)
    expect(parseStubData('bytes', '01 **', true)).toEqual({ spec: { bytes: '01 **' } })
    expect(parseStubData('json', '{status:1}', false).error).toMatch(/JSON として読めません/)
  })
})

describe('プロジェクトファイルの stub（readStubRules）', () => {
  const ids = new Set(['a', 'b'])
  const rules: StubRule[] = [
    { type: 'reply', from: 'a', when: { json: { cmd: 'unlock' } }, reply: { json: { status: 'unlocked' } } },
    { type: 'reply', reply: { bytes: '00' } },
    { type: 'every', periodMs: 100, to: 'b', send: { text: 'off' } },
  ]

  it('正しいルールをそのまま読む', () => {
    expect(readStubRules(JSON.parse(JSON.stringify(rules)), 'x', ids)).toEqual({ rules, errors: [] })
  })

  it('消したノードを指すルールは、誤りにせずに取り除く', () => {
    const r = readStubRules([{ ...rules[0], from: 'gone' }, { ...rules[2], to: 'gone' }, rules[1]], 'x', ids)
    expect(r).toEqual({ rules: [rules[1]], errors: [] })
  })

  it('形の誤りを見つける', () => {
    expect(readStubRules({}, 'x', ids).errors).toEqual(['x が配列ではありません'])
    const { errors } = readStubRules([
      { type: 'reply' },
      { type: 'reply', when: { text: 'a', json: 1 }, reply: { text: 'b' } },
      { type: 'every', periodMs: 0, to: 'b', send: { bytes: '01 **' } },
      { type: 'other' },
    ], 'x', ids)
    expect(errors).toEqual([
      'x[0].reply: データがありません',
      'x[1].when: データは text / bytes / json のどれか1つだけ書いてください',
      'x[2].periodMs は 1 以上の整数（ms）です',
      'x[2].send: 送るデータの bytes には ** を使えません',
      'x[3].type は reply / send / every のどれかです',
    ])
  })
})

describe('画面のフォーム（ruleToForm / formToRule）', () => {
  const peers = new Set(['a', 'b'])

  it('ルール → フォーム → ルールで元に戻る', () => {
    const rules: StubRule[] = [
      { type: 'reply', from: 'a', when: { bytes: '01 **' }, reply: { json: { ok: true } } },
      { type: 'reply', reply: { text: 'PONG' } },
      { type: 'every', periodMs: 250, to: 'b', send: { json: [1, 2] } },
    ]
    for (const r of rules) expect(formToRule(ruleToForm(r), peers)).toEqual({ rule: r, errors: [] })
  })

  it('受信の条件は、空なら何でも（条件なし）', () => {
    const row = { ...newStubRow('reply'), whenKind: 'json' as const, whenText: '  ', replyText: 'OK' }
    expect(formToRule(row, peers).rule).toEqual({ type: 'reply', reply: { text: 'OK' } })
  })

  it('誤りを行ごとに返す', () => {
    expect(formToRule({ ...newStubRow('reply'), from: 'x', whenKind: 'json', whenText: '{', replyKind: 'bytes', replyText: 'zz' }, peers).errors)
      .toEqual(['送信元のノードとつながっていません', '受信の条件：json「{」を JSON として読めません', '応答：bytes「zz」に16進でない「zz」があります'])
    expect(formToRule({ ...newStubRow('every'), periodMs: '0' }, peers).errors)
      .toEqual(['周期は 1 以上の整数（ms）で入力してください', '宛先を選んでください'])
    expect(formToRule({ ...newStubRow('every', 'x'), sendText: 'a' }, peers).errors).toEqual(['宛先のノードとつながっていません'])
  })
})

describe('受信したら送信（#122）', () => {
  const peers = new Set(['a', 'b'])

  it('ルール → フォーム → ルールで元に戻る。送るデータを省略したルールは「転送」', () => {
    const rules: StubRule[] = [
      { type: 'send', from: 'a', when: { text: 'door=unlock' }, to: 'b', send: { text: 'unlock' } },
      { type: 'send', to: 'b' },
    ]
    for (const rule of rules) expect(formToRule(ruleToForm(rule), peers)).toEqual({ rule, errors: [] })
    expect(ruleToForm(rules[1]).forward).toBe(true)
  })

  it('宛先・送るデータの誤りを見つける。転送のときは送るデータを見ない', () => {
    const row = { ...newStubRow('send'), to: '', sendKind: 'bytes' as const, sendText: '' }
    expect(formToRule(row, peers).errors).toEqual(['宛先を選んでください', '送るデータ：bytes を16進で入力してください（例 01 02 ff）'])
    expect(formToRule({ ...row, to: 'c' }, peers).errors[0]).toBe('宛先のノードとつながっていません')
    expect(formToRule({ ...row, to: 'b', forward: true }, peers)).toEqual({ rule: { type: 'send', to: 'b' }, errors: [] })
  })

  it('プロジェクトファイルから読む。消したノードを指すルールは取り除く', () => {
    const raw = [{ type: 'send', when: { bytes: '01 **' }, to: 'b' }, { type: 'send', to: 'gone', send: { text: 'x' } }]
    expect(readStubRules(raw, 'stub', peers)).toEqual({ rules: [raw[0]], errors: [] })
  })
})
