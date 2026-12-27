// コーディングなしで登録できる簡単な動作のルール。
// 外部のノードではスタブ（#111）、テスト対象のノードではモデル（#122。ライブラリの代わり）と呼ぶ
// - 受信したら応答：決まった受信（送信元・データ）に、決まったデータを送信元へ返す
// - 受信したら送信：決まった受信に、決まったデータ（省略すると受け取ったデータそのもの）を決まった宛先へ送る（#122）
// - 周期送信：決まった周期で、決まった宛先へ決まったデータを送る
// データの書き方と一致のしかたは、シナリオ（text / bytes / json。書いた部分だけ比べる）と同じ

import type { StubData, StubRule } from './model'
import { type DataSpec, type JsonValue, parseBytesPattern } from './scenario'

/** データの種類（シナリオの DataSpec のキー） */
export type StubDataKind = 'text' | 'bytes' | 'json'
export const STUB_DATA_KINDS: readonly StubDataKind[] = ['text', 'bytes', 'json']

export const STUB_RULE_LABEL: Record<StubRule['type'], string> = {
  reply: '受信したら応答',
  send: '受信したら送信',
  every: '周期送信',
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** データの種類 */
export const dataKindOf = (spec: StubData): StubDataKind => ('bytes' in spec ? 'bytes' : 'text' in spec ? 'text' : 'json')

/** データを入力欄の文字列にする（json は JSON の文字列） */
export const dataTextOf = (spec: StubData): string =>
  ('bytes' in spec ? spec.bytes : 'text' in spec ? spec.text : JSON.stringify(spec.json))

/**
 * 入力欄の文字列をデータにする。誤りは error に入れる。
 * allowWildcard：bytes の `**`（そのバイトを問わない）を使えるか（受信の条件だけ）
 */
export const parseStubData = (kind: StubDataKind, text: string, allowWildcard: boolean): { spec?: DataSpec; error?: string } => {
  if (kind === 'text') return { spec: { text } }
  if (kind === 'bytes') {
    if (text.trim() === '') return { error: 'bytes を16進で入力してください（例 01 02 ff）' }
    try {
      parseBytesPattern(text, allowWildcard)
      return { spec: { bytes: text.trim() } }
    } catch (err) {
      return { error: (err as Error).message.replace('send の bytes', '送るデータの bytes') }
    }
  }
  try {
    return { spec: { json: JSON.parse(text) as JsonValue } }
  } catch {
    return { error: `json「${text}」を JSON として読めません` }
  }
}

/** 保存されたデータ（プロジェクトファイル）を検証する。正しければ null */
const dataError = (v: unknown, allowWildcard: boolean): string | null => {
  if (!isObject(v)) return 'データがありません'
  const keys = STUB_DATA_KINDS.filter(k => k in v)
  if (keys.length !== 1) return 'データは text / bytes / json のどれか1つだけ書いてください'
  const key = keys[0]
  if (key === 'json') return null
  if (typeof v[key] !== 'string') return `${key} は文字列で書いてください`
  return key === 'bytes' ? parseStubData('bytes', v.bytes as string, allowWildcard).error ?? null : null
}

const copyData = (v: Record<string, unknown>): DataSpec =>
  ('bytes' in v ? { bytes: v.bytes as string } : 'text' in v ? { text: v.text as string } : { json: v.json as JsonValue })

/**
 * プロジェクトファイルの stub を検証して読む。
 * 消したノードを指すルール（送信元・宛先がもうない）は、誤りにせずに取り除く（ノードを消したときに直さなくてよいように）
 */
export const readStubRules = (raw: unknown, at: string, nodeIds: ReadonlySet<string>): { rules: StubRule[]; errors: string[] } => {
  const errors: string[] = []
  const rules: StubRule[] = []
  if (!Array.isArray(raw)) return { rules, errors: [`${at} が配列ではありません`] }
  raw.forEach((r, i) => {
    const where = `${at}[${i}]`
    if (!isObject(r)) {
      errors.push(`${where} がオブジェクトではありません`)
      return
    }
    if (r.type === 'reply') {
      if (r.from !== undefined && typeof r.from !== 'string') errors.push(`${where}.from が文字列ではありません`)
      const whenError = r.when === undefined ? null : dataError(r.when, true)
      if (whenError) errors.push(`${where}.when: ${whenError}`)
      const replyError = dataError(r.reply, false)
      if (replyError) errors.push(`${where}.reply: ${replyError}`)
      if (whenError || replyError || (r.from !== undefined && typeof r.from !== 'string')) return
      if (typeof r.from === 'string' && !nodeIds.has(r.from)) return
      rules.push({
        type: 'reply',
        ...(typeof r.from === 'string' ? { from: r.from } : {}),
        ...(isObject(r.when) ? { when: copyData(r.when) } : {}),
        reply: copyData(r.reply as Record<string, unknown>),
      })
    } else if (r.type === 'send') {
      if (r.from !== undefined && typeof r.from !== 'string') errors.push(`${where}.from が文字列ではありません`)
      if (typeof r.to !== 'string') errors.push(`${where}.to が文字列ではありません`)
      const whenError = r.when === undefined ? null : dataError(r.when, true)
      if (whenError) errors.push(`${where}.when: ${whenError}`)
      const sendError = r.send === undefined ? null : dataError(r.send, false)
      if (sendError) errors.push(`${where}.send: ${sendError}`)
      if (whenError || sendError || typeof r.to !== 'string' || (r.from !== undefined && typeof r.from !== 'string')) return
      if (!nodeIds.has(r.to) || (typeof r.from === 'string' && !nodeIds.has(r.from))) return
      rules.push({
        type: 'send',
        ...(typeof r.from === 'string' ? { from: r.from } : {}),
        ...(isObject(r.when) ? { when: copyData(r.when) } : {}),
        to: r.to,
        ...(isObject(r.send) ? { send: copyData(r.send) } : {}),
      })
    } else if (r.type === 'every') {
      const periodOk = Number.isInteger(r.periodMs) && (r.periodMs as number) >= 1
      if (!periodOk) errors.push(`${where}.periodMs は 1 以上の整数（ms）です`)
      if (typeof r.to !== 'string') errors.push(`${where}.to が文字列ではありません`)
      const sendError = dataError(r.send, false)
      if (sendError) errors.push(`${where}.send: ${sendError}`)
      if (!periodOk || typeof r.to !== 'string' || sendError) return
      if (!nodeIds.has(r.to)) return
      rules.push({ type: 'every', periodMs: r.periodMs as number, to: r.to, send: copyData(r.send as Record<string, unknown>) })
    } else {
      errors.push(`${where}.type は reply / send / every のどれかです`)
    }
  })
  return { rules, errors }
}

// ---- 画面のフォーム ----

/** フォームの1行（入力欄の文字列のまま持つ） */
export type StubRowForm = {
  type: StubRule['type']
  /** 受信したら応答：送信元のノードID（'' はすべて） */
  from: string
  whenKind: StubDataKind
  /** 受信の条件（'' は何でも） */
  whenText: string
  replyKind: StubDataKind
  replyText: string
  /** 周期送信：周期（ms） */
  periodMs: string
  /** 周期送信・受信したら送信：宛先のノードID */
  to: string
  sendKind: StubDataKind
  sendText: string
  /** 受信したら送信：受け取ったデータをそのまま送る（転送。送るデータは使わない） */
  forward: boolean
}

/** 新しい行 */
export const newStubRow = (type: StubRule['type'], firstPeer = ''): StubRowForm => ({
  type,
  from: '',
  whenKind: 'text',
  whenText: '',
  replyKind: 'text',
  replyText: '',
  periodMs: '1000',
  to: firstPeer,
  sendKind: 'text',
  sendText: '',
  forward: false,
})

/** 保存されたルールをフォームの行にする */
export const ruleToForm = (rule: StubRule): StubRowForm => {
  if (rule.type === 'reply') {
    return {
      ...newStubRow('reply'),
      from: rule.from ?? '',
      ...(rule.when ? { whenKind: dataKindOf(rule.when), whenText: dataTextOf(rule.when) } : {}),
      replyKind: dataKindOf(rule.reply),
      replyText: dataTextOf(rule.reply),
    }
  }
  if (rule.type === 'send') {
    return {
      ...newStubRow('send'),
      from: rule.from ?? '',
      ...(rule.when ? { whenKind: dataKindOf(rule.when), whenText: dataTextOf(rule.when) } : {}),
      to: rule.to,
      ...(rule.send ? { sendKind: dataKindOf(rule.send), sendText: dataTextOf(rule.send) } : { forward: true }),
    }
  }
  return {
    ...newStubRow('every'),
    periodMs: String(rule.periodMs),
    to: rule.to,
    sendKind: dataKindOf(rule.send),
    sendText: dataTextOf(rule.send),
  }
}

/**
 * フォームの行をルールにする。誤りは errors に入れる（そのときは rule なし）。
 * peers：選べるノード（つながっているノード）のID
 */
export const formToRule = (row: StubRowForm, peers: ReadonlySet<string>): { rule?: StubRule; errors: string[] } => {
  const errors: string[] = []
  if (row.type === 'reply') {
    if (row.from !== '' && !peers.has(row.from)) errors.push('送信元のノードとつながっていません')
    // 受信の条件は、空なら何でも（どの種類でも、空なら条件なし）
    const when: { spec?: DataSpec; error?: string } = row.whenText.trim() === '' ? {} : parseStubData(row.whenKind, row.whenText, true)
    if (when.error) errors.push(`受信の条件：${when.error}`)
    const reply = parseStubData(row.replyKind, row.replyText, false)
    if (reply.error) errors.push(`応答：${reply.error}`)
    if (errors.length > 0) return { errors }
    return {
      rule: { type: 'reply', ...(row.from ? { from: row.from } : {}), ...(when.spec ? { when: when.spec } : {}), reply: reply.spec! },
      errors,
    }
  }
  if (row.type === 'send') {
    if (row.from !== '' && !peers.has(row.from)) errors.push('送信元のノードとつながっていません')
    const when: { spec?: DataSpec; error?: string } = row.whenText.trim() === '' ? {} : parseStubData(row.whenKind, row.whenText, true)
    if (when.error) errors.push(`受信の条件：${when.error}`)
    if (row.to === '') errors.push('宛先を選んでください')
    else if (!peers.has(row.to)) errors.push('宛先のノードとつながっていません')
    const send: { spec?: DataSpec; error?: string } = row.forward ? {} : parseStubData(row.sendKind, row.sendText, false)
    if (send.error) errors.push(`送るデータ：${send.error}`)
    if (errors.length > 0) return { errors }
    return {
      rule: {
        type: 'send',
        ...(row.from ? { from: row.from } : {}),
        ...(when.spec ? { when: when.spec } : {}),
        to: row.to,
        ...(send.spec ? { send: send.spec } : {}),
      },
      errors,
    }
  }
  const period = Number(row.periodMs)
  if (row.periodMs.trim() === '' || !Number.isInteger(period) || period < 1) errors.push('周期は 1 以上の整数（ms）で入力してください')
  if (row.to === '') errors.push('宛先を選んでください')
  else if (!peers.has(row.to)) errors.push('宛先のノードとつながっていません')
  const send = parseStubData(row.sendKind, row.sendText, false)
  if (send.error) errors.push(`送るデータ：${send.error}`)
  if (errors.length > 0) return { errors }
  return { rule: { type: 'every', periodMs: period, to: row.to, send: send.spec! }, errors }
}
