// インタフェースの定義（#123）。ノード間でやり取りするメッセージの種類と項目を決め、
// シナリオ・通信と照らし合わせる。定義はプロジェクトのフォルダの interfaces.yaml に書く
//
//   key: msg                 # メッセージの種類を表す JSON のキー（省略時 msg）
//   messages:
//     DoorCommand:
//       description: ドアの施錠・解錠の指示
//       fields:
//         cmd: { type: string, values: [lock, unlock] }
//         seq: { type: integer, min: 0, max: 255, optional: true }
//
// メッセージは JSON のオブジェクトとして流れる（{"msg":"DoorCommand","cmd":"unlock"}）。
// 定義に合わないときは「注意」にとどめ、実行は止めない（わざと不正なデータを送るテストもあるため）

import type { JsonValue } from './scenario'

/** 定義ファイルの名前（プロジェクトファイルと同じフォルダに置く） */
export const INTERFACE_FILE_NAME = 'interfaces.yaml'
/** メッセージの種類を表すキーの既定 */
export const DEFAULT_MESSAGE_KEY = 'msg'

export const FIELD_TYPES = ['string', 'integer', 'number', 'boolean'] as const
export type FieldType = (typeof FIELD_TYPES)[number]

export type FieldDef = {
  type: FieldType
  /** 取りうる値（string・integer・number） */
  values?: (string | number)[]
  /** 範囲（integer・number） */
  min?: number
  max?: number
  /** 省略できる項目か（既定は必須） */
  optional?: boolean
  description?: string
}

export type MessageDef = { description?: string; fields: Record<string, FieldDef> }

export type InterfaceSet = { key: string; messages: Record<string, MessageDef> }

/** 定義ファイルを読んだ結果。set は誤りのない部分（ファイルがなければ null） */
export type InterfaceLoad = { set: InterfaceSet | null; errors: string[] }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isName = (s: string) => /^[A-Za-z0-9_-]+$/.test(s)

/** YAML から読んだ定義を検証する。誤りのある項目・メッセージは取り除き、errors に理由を入れる */
export const parseInterfaces = (data: unknown): InterfaceLoad => {
  const errors: string[] = []
  if (!isObject(data)) return { set: null, errors: ['定義は「キー: 値」の形（YAML のマップ）で書いてください'] }
  const unknownTop = Object.keys(data).filter(k => k !== 'key' && k !== 'messages')
  if (unknownTop.length > 0) errors.push(`使えない項目があります: ${unknownTop.join(', ')}（使えるのは key, messages）`)
  let key = DEFAULT_MESSAGE_KEY
  if (data.key !== undefined) {
    if (typeof data.key === 'string' && data.key.trim() !== '') key = data.key
    else errors.push('key は文字列で書いてください（メッセージの種類を表す JSON のキー）')
  }
  const messages: Record<string, MessageDef> = {}
  if (!isObject(data.messages)) {
    errors.push('messages に、メッセージを「名前: { fields: ... }」の形で書いてください')
    return { set: { key, messages }, errors }
  }
  for (const [name, raw] of Object.entries(data.messages)) {
    const at = `messages.${name}`
    if (!isName(name)) {
      errors.push(`${at}: メッセージの名前に使えるのは、英数字と - _ だけです`)
      continue
    }
    if (!isObject(raw)) {
      errors.push(`${at}: { fields: ... } の形で書いてください`)
      continue
    }
    const fieldsRaw = raw.fields ?? {}
    if (!isObject(fieldsRaw)) {
      errors.push(`${at}.fields: 項目を「名前: { type: ... }」の形で書いてください`)
      continue
    }
    const fields: Record<string, FieldDef> = {}
    for (const [f, def] of Object.entries(fieldsRaw)) {
      const fat = `${at}.fields.${f}`
      if (f === key) {
        errors.push(`${fat}: 「${key}」はメッセージの種類を表すキーなので、項目にはできません`)
        continue
      }
      // 型だけを書いた短い形（cmd: string）も受け付ける
      const d: Record<string, unknown> | null = typeof def === 'string' ? { type: def } : isObject(def) ? def : null
      if (!d || !FIELD_TYPES.includes(d.type as FieldType)) {
        errors.push(`${fat}: type は ${FIELD_TYPES.join(' / ')} のどれかです`)
        continue
      }
      const type = d.type as FieldType
      const field: FieldDef = { type }
      if (d.values !== undefined) {
        if (!Array.isArray(d.values) || d.values.length === 0 || type === 'boolean' ||
          !d.values.every(v => (type === 'string' ? typeof v === 'string' : typeof v === 'number'))) {
          errors.push(`${fat}: values は、${type === 'boolean' ? 'boolean には書けません' : `${type} の値の配列で書いてください`}`)
          continue
        }
        field.values = d.values as (string | number)[]
      }
      for (const k of ['min', 'max'] as const) {
        if (d[k] === undefined) continue
        if ((type !== 'integer' && type !== 'number') || typeof d[k] !== 'number') {
          errors.push(`${fat}: ${k} は integer・number の項目に、数で書いてください`)
          continue
        }
        field[k] = d[k] as number
      }
      if (d.optional !== undefined) field.optional = d.optional === true
      if (typeof d.description === 'string') field.description = d.description
      fields[f] = field
    }
    messages[name] = { ...(typeof raw.description === 'string' ? { description: raw.description } : {}), fields }
  }
  return { set: { key, messages }, errors }
}

const typeOk = (type: FieldType, v: unknown) =>
  (type === 'string' ? typeof v === 'string'
    : type === 'boolean' ? typeof v === 'boolean'
      : type === 'integer' ? typeof v === 'number' && Number.isInteger(v)
        : typeof v === 'number')

const show = (v: unknown) => JSON.stringify(v)

/**
 * メッセージ（JSON のオブジェクト）を定義と照らし合わせ、合わない点を返す（合っていれば空）。
 * partial：シナリオの expect のように書いた項目だけを比べるとき（必須の項目がなくてもよい。"*" は値を問わない）
 */
export const checkMessage = (set: InterfaceSet, obj: Record<string, unknown>, partial: boolean): string[] => {
  const name = obj[set.key]
  if (typeof name !== 'string') return [`メッセージの種類（${set.key}）が文字列ではありません`]
  const def = set.messages[name]
  if (!def) return [`メッセージ「${name}」は定義にありません`]
  const problems: string[] = []
  for (const [f, v] of Object.entries(obj)) {
    if (f === set.key) continue
    const field = def.fields[f]
    if (!field) {
      problems.push(`項目「${f}」は「${name}」の定義にありません`)
      continue
    }
    if (partial && v === '*') continue
    if (!typeOk(field.type, v)) {
      problems.push(`「${name}」の ${f} は ${field.type} です（${show(v)}）`)
      continue
    }
    if (field.values && !field.values.includes(v as string | number)) {
      problems.push(`「${name}」の ${f} は ${field.values.map(show).join(' / ')} のどれかです（${show(v)}）`)
    }
    if (field.min !== undefined && (v as number) < field.min) problems.push(`「${name}」の ${f} は ${field.min} 以上です（${show(v)}）`)
    if (field.max !== undefined && (v as number) > field.max) problems.push(`「${name}」の ${f} は ${field.max} 以下です（${show(v)}）`)
  }
  if (!partial) {
    for (const [f, field] of Object.entries(def.fields)) {
      if (!field.optional && !(f in obj)) problems.push(`「${name}」の必須の項目「${f}」がありません`)
    }
  }
  return problems
}

/** メッセージ名と項目から、流す JSON のオブジェクトを作る（{ [key]: 名前, ...項目 }） */
export const messageJson = (key: string, name: string, fields: Record<string, JsonValue>): Record<string, JsonValue> =>
  ({ [key]: name, ...fields })

/**
 * 流れたデータ（バイト列）を定義と照らし合わせる（#123。実行中の通信の確認）。
 * JSON のオブジェクトで、種類のキーを持つものだけを調べる（それ以外のデータは、定義の対象外として調べない）
 */
export const checkBytes = (set: InterfaceSet, bytes: Uint8Array): string[] => {
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return []
  }
  if (!isObject(value) || !(set.key in value)) return []
  return checkMessage(set, value, false)
}
