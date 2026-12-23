import { describe, it, expect } from 'vitest'
import { checkBytes, checkMessage, DEFAULT_MESSAGE_KEY, messageJson, parseInterfaces } from './interfaces'

// インタフェースの定義（#123）

const defs = {
  messages: {
    DoorCommand: {
      description: 'ドアの施錠・解錠の指示',
      fields: {
        cmd: { type: 'string', values: ['lock', 'unlock'] },
        seq: { type: 'integer', min: 0, max: 255, optional: true },
      },
    },
    DoorStatus: { fields: { locked: 'boolean', temp: { type: 'number' } } },
  },
}

describe('定義を読む（parseInterfaces）', () => {
  it('正しい定義を読む。型だけの短い形も受け付ける。key の既定は msg', () => {
    const { set, errors } = parseInterfaces(defs)
    expect(errors).toEqual([])
    expect(set!.key).toBe(DEFAULT_MESSAGE_KEY)
    expect(set!.messages.DoorStatus.fields).toEqual({ locked: { type: 'boolean' }, temp: { type: 'number' } })
    expect(set!.messages.DoorCommand.fields.seq).toEqual({ type: 'integer', min: 0, max: 255, optional: true })
    expect(parseInterfaces({ key: 'type', messages: {} }).set!.key).toBe('type')
  })

  it('誤りのある定義は取り除き、理由を返す', () => {
    const { set, errors } = parseInterfaces({
      extra: 1,
      messages: {
        'Bad Name': { fields: {} },
        M: { fields: { a: { type: 'text' }, b: { type: 'boolean', values: [true] }, c: { type: 'string', min: 1 }, msg: 'string', ok: 'integer' } },
      },
    })
    expect(errors).toEqual([
      '使えない項目があります: extra（使えるのは key, messages）',
      'messages.Bad Name: メッセージの名前に使えるのは、英数字と - _ だけです',
      'messages.M.fields.a: type は string / integer / number / boolean のどれかです',
      'messages.M.fields.b: values は、boolean には書けません',
      'messages.M.fields.c: min は integer・number の項目に、数で書いてください',
      'messages.M.fields.msg: 「msg」はメッセージの種類を表すキーなので、項目にはできません',
    ])
    expect(Object.keys(set!.messages)).toEqual(['M'])
    expect(Object.keys(set!.messages.M.fields)).toEqual(['c', 'ok'])
    expect(parseInterfaces([]).errors).toEqual(['定義は「キー: 値」の形（YAML のマップ）で書いてください'])
  })
})

describe('メッセージを定義と照らし合わせる（checkMessage）', () => {
  const set = parseInterfaces(defs).set!

  it('合っていれば空', () => {
    expect(checkMessage(set, { msg: 'DoorCommand', cmd: 'unlock', seq: 3 }, false)).toEqual([])
    expect(checkMessage(set, { msg: 'DoorCommand', cmd: 'lock' }, false)).toEqual([])
  })

  it('合わない点をすべて返す', () => {
    expect(checkMessage(set, { msg: 'Nope' }, false)).toEqual(['メッセージ「Nope」は定義にありません'])
    expect(checkMessage(set, { msg: 'DoorCommand', cmd: 'open', seq: 300, x: 1 }, false)).toEqual([
      '「DoorCommand」の cmd は "lock" / "unlock" のどれかです（"open"）',
      '「DoorCommand」の seq は 255 以下です（300）',
      '項目「x」は「DoorCommand」の定義にありません',
    ])
    expect(checkMessage(set, { msg: 'DoorStatus', locked: 'yes' }, false)).toEqual([
      '「DoorStatus」の locked は boolean です（"yes"）',
      '「DoorStatus」の必須の項目「temp」がありません',
    ])
    expect(checkMessage(set, { msg: 'DoorCommand', cmd: 'lock', seq: 1.5 }, false)).toEqual(['「DoorCommand」の seq は integer です（1.5）'])
  })

  it('書いた部分だけ比べるとき（expect）は、必須の項目がなくてもよく、"*" は値を問わない', () => {
    expect(checkMessage(set, { msg: 'DoorStatus', locked: '*' }, true)).toEqual([])
    expect(checkMessage(set, { msg: 'DoorStatus', locked: '*' }, false)).toEqual([
      '「DoorStatus」の locked は boolean です（"*"）',
      '「DoorStatus」の必須の項目「temp」がありません',
    ])
  })
})

describe('流れたデータを照らし合わせる（checkBytes）', () => {
  const set = parseInterfaces(defs).set!
  const utf8 = (s: string) => new TextEncoder().encode(s)

  it('種類のキーを持つ JSON のオブジェクトだけを調べる', () => {
    expect(checkBytes(set, utf8('{"msg":"DoorCommand","cmd":"open"}'))).toEqual(['「DoorCommand」の cmd は "lock" / "unlock" のどれかです（"open"）'])
    expect(checkBytes(set, utf8('{"msg":"DoorCommand","cmd":"lock"}'))).toEqual([])
    for (const other of ['PING', '{"status":"idle"}', '[1,2]', '{"msg":']) expect(checkBytes(set, utf8(other))).toEqual([])
    expect(checkBytes(set, Uint8Array.from([0xff, 0xfe]))).toEqual([])
  })

  it('メッセージ名と項目から JSON を作る', () => {
    expect(messageJson('msg', 'DoorCommand', { cmd: 'unlock' })).toEqual({ msg: 'DoorCommand', cmd: 'unlock' })
  })
})
