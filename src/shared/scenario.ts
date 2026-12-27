// シナリオ（#22）の型・検証・データの照合。renderer と main で共用する（YAML の読み込みは main で行う）
//
// 1シナリオ = 1つの YAML ファイル。プロジェクトファイルと同じフォルダの scenarios/ に置く。
//
//   version: 1
//   id: 6f1c...                     # 作成時に振る UUID。名前を変えても履歴とひも付けるため
//   name: 停止中に開始指令を受けたら起動を通知する
//   req: [REQ-012]                  # 対応する要求（任意）
//   given:                          # 前提を作る（任意）
//     - send:   { from: ctrl, to: gw, json: { cmd: "reset" } }
//   when:                           # 操作
//     - send:   { from: ctrl, to: gw, json: { cmd: "start" } }
//   then:                           # 結果
//     - expect:      { from: gw, to: ctrl, json: { status: "running" }, within: 500ms }
//     - expect_none: { to: alarm }
//     - unordered:                  # 順不同グループ（#42）。中の expect がすべて届けば、順番は問わない
//         - expect: { from: gw, to: ctrl, text: "A" }
//         - expect: { from: gw, to: alarm, text: "B" }
//       within: 1s                  # 判定の範囲はグループに書く（任意）
//
// ノードはプロジェクト内の名前で指定する。send / expect / expect_none は、外部（external）のノードの側で書く
// （send の from、expect / expect_none の to は外部のノード）。

import type { Architecture, DeviceNode } from './model'
import { checkMessage, DEFAULT_MESSAGE_KEY, INTERFACE_FILE_NAME, type InterfaceLoad, messageJson } from './interfaces'

/** シナリオファイルの形式のバージョン */
export const SCENARIO_VERSION = 1

/** シナリオを置くフォルダ（プロジェクトファイルと同じフォルダの下） */
export const SCENARIO_DIR_NAME = 'scenarios'

export const SCENARIO_SECTIONS = ['given', 'when', 'then'] as const
export type ScenarioSection = (typeof SCENARIO_SECTIONS)[number]

export const SECTION_LABEL: Record<ScenarioSection, string> = {
  given: 'given（前提）',
  when: 'when（操作）',
  then: 'then（結果）',
}

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

/**
 * データ。種類はキー名で区別する
 * - bytes: 16進表記（例 "01 02 ff"）。expect では `**` でその1バイトを問わない
 * - text: テキスト（UTF-8）
 * - json: 構造化データ。送るときは JSON 文字列（UTF-8）にする。expect では書いたキーだけを比べる（#35）
 */
export type DataSpec = { bytes: string } | { text: string } | { json: JsonValue }

export const DATA_KEYS = ['bytes', 'text', 'json'] as const

/** 判定の範囲（#37）。within は仮想時間、until はイベントで区切る */
export type Within = { value: number; unit: 'ms' | 'cycles' }

/** 受信の条件（expect / expect_none / until） */
export type MessagePattern = { from?: string; to?: string; data?: DataSpec }

export type SendStep = { op: 'send'; from: string; to: string; data: DataSpec }
export type ExpectStep = { op: 'expect' | 'expect_none'; from?: string; to: string; data?: DataSpec; within?: Within; until?: MessagePattern }
/** 順不同グループの中の expect（範囲はグループに書くので、within / until は持たない） */
export type GroupExpect = { from?: string; to: string; data?: DataSpec }
/**
 * 順不同グループ（#42）。中の expect がすべて範囲内に届けば成功（届く順番は問わない）。
 * 1つの受信は、グループの中の1つの expect にしか使わない
 */
export type UnorderedStep = { op: 'unordered'; expects: GroupExpect[]; within?: Within; until?: MessagePattern }
/**
 * 故障を起こす（#124）。コネクション（両端のノード名。順不同）かノードのどちらか1つに、1つの故障を起こす。
 * - コネクション：drop（捨てる。'all' は解くまで、数は次の N 件）・corrupt（化かす。1 バイト目の最下位ビットを反転）・delayMs（遅延に足す）
 * - ノード：stop（止める。受信・タイマーを呼ばず、届いたデータは捨てる。状態は残る）
 * 故障は recover で解くか、シナリオが終わるまで続く
 */
export type FaultStep = {
  op: 'fault'
  connection?: [string, string]
  node?: string
  drop?: 'all' | number
  corrupt?: 'all' | number
  delayMs?: number
  stop?: true
}
/** 故障を解く（#124）。コネクションかノードを指定する。どちらもなければすべて */
export type RecoverStep = { op: 'recover'; connection?: [string, string]; node?: string }

export type ScenarioStep = SendStep | ExpectStep | UnorderedStep | FaultStep | RecoverStep
export type StepOp = ScenarioStep['op']

export const STEP_OPS: readonly StepOp[] = ['send', 'expect', 'expect_none', 'unordered', 'fault', 'recover']

export type Scenario = {
  version: typeof SCENARIO_VERSION
  id: string
  name: string
  description?: string
  req: string[]
  given: ScenarioStep[]
  when: ScenarioStep[]
  then: ScenarioStep[]
}

/** 検証で見つかった誤り。section / index があれば、どの区切りの何番目のステップかを表す */
export type ScenarioIssue = {
  section?: ScenarioSection
  /** ステップの番号（0 始まり） */
  index?: number
  op?: string
  /** YAML の書き方の誤りの行（1 始まり） */
  line?: number
  /**
   * 'warning' は注意（#92）。保存・実行はできる。省略は誤り（直すまで実行できない）
   */
  level?: 'warning'
  message: string
}

/** 注意か（誤りではない） */
export const isWarning = (issue: ScenarioIssue): boolean => issue.level === 'warning'
/** 誤りだけ（注意を除く） */
export const errorsOf = (issues: ScenarioIssue[]): ScenarioIssue[] => issues.filter(i => !isWarning(i))
/** 注意だけ */
export const warningsOf = (issues: ScenarioIssue[]): ScenarioIssue[] => issues.filter(isWarning)

/** 誤りの場所を含めた、画面・ログに出す文 */
export const formatIssue = (issue: ScenarioIssue): string => {
  const where: string[] = []
  if (issue.line !== undefined) where.push(`${issue.line} 行目`)
  if (issue.section) {
    where.push(issue.index !== undefined
      ? `${issue.section} の ${issue.index + 1} 番目${issue.op ? `（${issue.op}）` : ''}`
      : issue.section)
  }
  return where.length > 0 ? `${where.join(' ')}: ${issue.message}` : issue.message
}

// ---- データ ----

/** bytes の1バイト。null は `**`（問わない） */
export type BytePattern = (number | null)[]

/** 16進表記を読む。空白は区切りとして無視する（"0102ff" も "01 02 ff" も可）。不正なら理由を投げる */
export const parseBytesPattern = (text: string, allowWildcard: boolean): BytePattern => {
  const compact = text.replace(/\s+/g, '')
  if (compact.length % 2 !== 0) throw new Error(`bytes「${text}」の桁数が奇数です（1バイト = 16進2桁）`)
  const out: BytePattern = []
  for (let i = 0; i < compact.length; i += 2) {
    const pair = compact.slice(i, i + 2)
    if (pair === '**') {
      if (!allowWildcard) throw new Error('send の bytes には ** を使えません')
      out.push(null)
    } else if (/^[0-9a-fA-F]{2}$/.test(pair)) {
      out.push(parseInt(pair, 16))
    } else {
      throw new Error(`bytes「${text}」に16進でない「${pair}」があります`)
    }
  }
  return out
}

/** bytes のパターンと受信データが一致するか（長さも一致すること） */
export const matchBytes = (pattern: BytePattern, data: Uint8Array): boolean =>
  pattern.length === data.length && pattern.every((b, i) => b === null || b === data[i])

/** 送るデータをバイト列にする */
export const encodeData = (spec: DataSpec): Uint8Array => {
  if ('bytes' in spec) return Uint8Array.from(parseBytesPattern(spec.bytes, false) as number[])
  if ('text' in spec) return new TextEncoder().encode(spec.text)
  return new TextEncoder().encode(JSON.stringify(spec.json))
}

/** json の期待値で「値は問わない（キーがあればよい）」を表す値 */
export const JSON_WILDCARD = '*'

/**
 * json の部分一致（#35）。違いを「場所: 期待値 / 実際の値」の形で返す（一致すれば空）。
 * - オブジェクト：期待値に書いたキーだけを比べる。受信側に余分なキーがあってもよい
 * - "*"：キーがあれば値は問わない
 * - 配列：要素の数が同じで、要素ごとに同じ規則で一致すること
 * - それ以外（文字列・数・真偽・null）：値が同じこと
 */
export const diffJson = (expected: JsonValue, actual: unknown, at = '$'): string[] => {
  if (expected === JSON_WILDCARD) return []
  const show = (v: unknown) => (v === undefined ? '（なし）' : JSON.stringify(v))
  const differ = () => [`${at}: 期待値 ${show(expected)} / 実際の値 ${show(actual)}`]
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return differ()
    return expected.flatMap((e, i) => diffJson(e, actual[i], `${at}[${i}]`))
  }
  if (expected !== null && typeof expected === 'object') {
    if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) return differ()
    const obj = actual as Record<string, unknown>
    return Object.entries(expected).flatMap(([key, e]) => {
      const path = /^[A-Za-z_$][\w$]*$/.test(key) ? `${at}.${key}` : `${at}[${JSON.stringify(key)}]`
      if (!(key in obj)) return [`${path}: 期待値 ${show(e)} / 実際の値 （キーがない）`]
      return diffJson(e, obj[key], path)
    })
  }
  return expected === actual ? [] : differ()
}

/** 受信データを JSON として読む。読めなければ undefined */
export const parseJsonData = (data: Uint8Array): { value: unknown } | undefined => {
  try {
    return { value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)) }
  } catch {
    return undefined
  }
}

/** 受信データが data の指定に一致するか */
export const matchData = (spec: DataSpec, data: Uint8Array): boolean => {
  if ('bytes' in spec) return matchBytes(parseBytesPattern(spec.bytes, true), data)
  if ('text' in spec) return new TextDecoder().decode(data) === spec.text
  const parsed = parseJsonData(data)
  return parsed !== undefined && diffJson(spec.json, parsed.value).length === 0
}

/** 一致しなかった理由（表示用）。json は違ったキーと期待値・実際の値、それ以外は空 */
export const explainMismatch = (spec: DataSpec, data: Uint8Array): string[] => {
  if (!('json' in spec)) return []
  const parsed = parseJsonData(data)
  if (!parsed) return ['JSON として読めません']
  return diffJson(spec.json, parsed.value)
}

// ---- 検証 ----

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

/** within（"500ms" / "2s" / "3 cycles"）を読む。不正なら null */
export const parseWithin = (v: unknown): Within | null => {
  if (typeof v !== 'string') return null
  const m = /^\s*(\d+)\s*(ms|s|cycles?)\s*$/.exec(v)
  if (!m) return null
  const n = Number(m[1])
  if (n <= 0) return null
  if (m[2] === 'ms') return { value: n, unit: 'ms' }
  if (m[2] === 's') return { value: n * 1000, unit: 'ms' }
  return { value: n, unit: 'cycles' }
}

type Ctx = {
  issues: ScenarioIssue[]
  section: ScenarioSection
  index: number
  op: string
  /** 名前 → ノード（同じ名前が複数あれば null） */
  byName: Map<string, DeviceNode | null>
  /** ノードID の組（どちら向きでも）→ コネクションがある */
  linked: Set<string>
  /** インタフェースの定義（#123。interfaces.yaml がなければ null） */
  interfaces: InterfaceLoad | null
  /** 注意（#123 の定義との照らし合わせ）。誤りがないときだけ issues に加える */
  warnings: ScenarioIssue[]
}

const push = (ctx: Ctx, message: string) =>
  ctx.issues.push({ section: ctx.section, index: ctx.index, op: ctx.op, message })

/** ノード名を確かめて、ノードを返す（誤りなら記録して null） */
const nodeByName = (ctx: Ctx, key: string, name: unknown): DeviceNode | null => {
  if (!isNonEmptyString(name)) {
    push(ctx, `${key} にノード名を書いてください`)
    return null
  }
  if (!ctx.byName.has(name)) {
    push(ctx, `${key}: ノード「${name}」がプロジェクトにありません`)
    return null
  }
  const node = ctx.byName.get(name) ?? null
  if (!node) push(ctx, `${key}: ノード「${name}」が複数あります（ノード名を重複しないように変えてください）`)
  return node
}

const requireExternal = (ctx: Ctx, key: string, node: DeviceNode | null) => {
  if (node && node.role !== 'external') {
    push(ctx, `${key}: ノード「${node.name}」はテスト対象です。シナリオから送る・受信を確かめるのは外部のノードだけです`)
  }
}

const requireLink = (ctx: Ctx, a: DeviceNode | null, b: DeviceNode | null) => {
  if (a && b && !ctx.linked.has(`${a.id}\n${b.id}`)) {
    push(ctx, `ノード「${a.name}」と「${b.name}」の間にコネクションがありません`)
  }
}

const warn = (ctx: Ctx, message: string) =>
  ctx.warnings.push({ section: ctx.section, index: ctx.index, op: ctx.op, level: 'warning', message })

/**
 * JSON のデータを、インタフェースの定義（#123）と照らし合わせて注意を記録する。
 * 種類のキーを持つオブジェクトだけを調べる。partial は expect などの「書いた部分だけ比べる」とき
 */
const checkWithInterfaces = (ctx: Ctx, value: JsonValue, partial: boolean) => {
  const key = ctx.interfaces?.set?.key ?? DEFAULT_MESSAGE_KEY
  if (!isObject(value) || !(key in value)) return
  if (!ctx.interfaces?.set) {
    warn(ctx, `メッセージ「${String(value[key])}」を定義と照らし合わせられません（${INTERFACE_FILE_NAME} がありません）`)
    return
  }
  for (const p of checkMessage(ctx.interfaces.set, value, partial)) warn(ctx, p)
}

/**
 * msg と fields（#123）で書いたデータを読み、JSON のデータにする（{ [key]: msg, ...fields }）。
 * 定義に合わない点は注意にする
 */
const readMessage = (ctx: Ctx, obj: Record<string, unknown>, allowWildcard: boolean): DataSpec | null => {
  const others = DATA_KEYS.filter(k => k in obj)
  if (others.length > 0) {
    push(ctx, `msg と ${others.join(', ')} は同時に書けません（データはどれか1つの書き方で書いてください）`)
    return null
  }
  if (!isNonEmptyString(obj.msg)) {
    push(ctx, obj.msg === undefined ? 'fields を書くときは、msg にメッセージの名前を書いてください' : 'msg にはメッセージの名前を書いてください')
    return null
  }
  const fields = obj.fields ?? {}
  if (!isObject(fields)) {
    push(ctx, 'fields は「項目: 値」の形で書いてください（例 { cmd: unlock }）')
    return null
  }
  const key = ctx.interfaces?.set?.key ?? DEFAULT_MESSAGE_KEY
  if (key in fields) {
    push(ctx, `fields に「${key}」は書けません（メッセージの種類は msg に書きます）`)
    return null
  }
  const json = messageJson(key, obj.msg, fields as Record<string, JsonValue>)
  checkWithInterfaces(ctx, json, allowWildcard)
  return { json }
}

/** data のキー（bytes / text / json、または msg と fields）を読む。ないときは undefined */
const readData = (ctx: Ctx, obj: Record<string, unknown>, allowWildcard: boolean): DataSpec | undefined | null => {
  if ('msg' in obj || 'fields' in obj) return readMessage(ctx, obj, allowWildcard)
  const keys = DATA_KEYS.filter(k => k in obj)
  if (keys.length === 0) return undefined
  if (keys.length > 1) {
    push(ctx, `データは ${DATA_KEYS.join(' / ')} のどれか1つだけ書いてください（${keys.join(', ')} があります）`)
    return null
  }
  const key = keys[0]
  const value = obj[key]
  if (key === 'bytes') {
    if (typeof value !== 'string') {
      push(ctx, 'bytes は16進の文字列で書いてください（例 "01 02 ff"）')
      return null
    }
    try {
      parseBytesPattern(value, allowWildcard)
    } catch (err) {
      push(ctx, (err as Error).message)
      return null
    }
    return { bytes: value }
  }
  if (key === 'text') {
    if (typeof value !== 'string') {
      push(ctx, 'text は文字列で書いてください')
      return null
    }
    return { text: value }
  }
  if (value === undefined) {
    push(ctx, 'json に値を書いてください')
    return null
  }
  checkWithInterfaces(ctx, value as JsonValue, allowWildcard)
  return { json: value as JsonValue }
}

const checkKeys = (ctx: Ctx, obj: Record<string, unknown>, allowed: readonly string[]) => {
  const unknown = Object.keys(obj).filter(k => !allowed.includes(k))
  if (unknown.length > 0) push(ctx, `使えない項目があります: ${unknown.join(', ')}（使えるのは ${allowed.join(', ')}）`)
}

const PATTERN_KEYS = ['from', 'to', ...DATA_KEYS, 'msg', 'fields'] as const

/** until の条件を読む */
const readUntil = (ctx: Ctx, v: unknown): MessagePattern | null => {
  if (!isObject(v)) {
    push(ctx, 'until には { from, to, bytes / text / json } の形で、区切りになる受信を書いてください')
    return null
  }
  const before = ctx.issues.length
  checkKeys(ctx, v, PATTERN_KEYS)
  if (v.from === undefined && v.to === undefined) push(ctx, 'until には from か to の少なくとも一方を書いてください')
  const from = v.from !== undefined ? nodeByName(ctx, 'until.from', v.from) : null
  const to = v.to !== undefined ? nodeByName(ctx, 'until.to', v.to) : null
  requireLink(ctx, from, to)
  const data = readData(ctx, v, true)
  if (ctx.issues.length > before) return null
  return {
    ...(from ? { from: from.name } : {}),
    ...(to ? { to: to.name } : {}),
    ...(data ? { data } : {}),
  }
}

/** 判定の範囲（within / until）を読む。誤りは記録する */
const readRange = (ctx: Ctx, body: Record<string, unknown>): { within?: Within; until?: MessagePattern } => {
  let within: Within | undefined
  let until: MessagePattern | undefined
  if (body.within !== undefined && body.until !== undefined) push(ctx, 'within と until は同時に書けません')
  if (body.within !== undefined) {
    const w = parseWithin(body.within)
    if (!w) push(ctx, `within「${String(body.within)}」が読めません（例 500ms / 2s / 3 cycles）`)
    else within = w
  }
  if (body.until !== undefined) until = readUntil(ctx, body.until) ?? undefined
  return { ...(within ? { within } : {}), ...(until ? { until } : {}) }
}

/** expect / expect_none / グループの中の expect の、受信の条件（from・to・データ）を読む */
const readCondition = (ctx: Ctx, body: Record<string, unknown>): GroupExpect | null => {
  const to = nodeByName(ctx, 'to', body.to)
  requireExternal(ctx, 'to', to)
  const from = body.from !== undefined ? nodeByName(ctx, 'from', body.from) : null
  if (from && to && from.id === to.id) push(ctx, 'from と to が同じノードです')
  else requireLink(ctx, from, to)
  const data = readData(ctx, body, true)
  if (!to) return null
  return { ...(from ? { from: from.name } : {}), to: to.name, ...(data ? { data } : {}) }
}

const UNORDERED_KEYS = ['unordered', 'within', 'until'] as const

/**
 * 順不同グループ（#42）を読む。
 *   - unordered:
 *       - expect: { ... }
 *       - expect: { ... }
 *     within: 1s        # 任意（until も可）
 */
const readUnordered = (ctx: Ctx, raw: Record<string, unknown>): UnorderedStep | null => {
  ctx.op = 'unordered'
  const before = ctx.issues.length
  checkKeys(ctx, raw, UNORDERED_KEYS)
  const items = raw.unordered
  if (!Array.isArray(items) || items.length === 0) {
    push(ctx, 'unordered には expect を1つ以上、- で始まる行で書いてください（例 - expect: { from: gw, to: ctrl, text: "A" }）')
    return null
  }
  const range = readRange(ctx, raw)
  const expects: GroupExpect[] = []
  items.forEach((item, i) => {
    ctx.op = `unordered の ${i + 1} 番目`
    if (!isObject(item) || Object.keys(item).length !== 1 || !('expect' in item)) {
      push(ctx, 'unordered の中には expect だけを書けます（send・expect_none・unordered は書けません）')
      return
    }
    const body = item.expect
    if (!isObject(body)) {
      push(ctx, 'expect の中身を { ... } の形で書いてください')
      return
    }
    if (body.within !== undefined || body.until !== undefined) {
      push(ctx, 'unordered の中の expect には within / until を書けません。unordered と同じ高さに書いてください')
    }
    checkKeys(ctx, body, [...PATTERN_KEYS, 'within', 'until'])
    const condition = readCondition(ctx, body)
    if (condition) expects.push(condition)
  })
  ctx.op = 'unordered'
  if (ctx.issues.length > before) return null
  return { op: 'unordered', expects, ...range }
}

/** 故障・回復の対象（connection: [a, b] か node: x）を読む */
const readFaultTarget = (ctx: Ctx, body: Record<string, unknown>): { connection?: [string, string]; node?: string } | null => {
  if (body.connection !== undefined && body.node !== undefined) {
    push(ctx, 'connection と node は同時に書けません（どちらか1つに書いてください）')
    return null
  }
  if (body.connection !== undefined) {
    const c = body.connection
    if (!Array.isArray(c) || c.length !== 2) {
      push(ctx, 'connection には、コネクションの両端のノード名を2つ書いてください（例 connection: [CGW, ZoneRear]）')
      return null
    }
    const a = nodeByName(ctx, 'connection', c[0])
    const b = nodeByName(ctx, 'connection', c[1])
    if (a && b && a.id === b.id) {
      push(ctx, 'connection の2つのノードが同じです')
      return null
    }
    requireLink(ctx, a, b)
    return a && b ? { connection: [a.name, b.name] } : null
  }
  if (body.node !== undefined) {
    const n = nodeByName(ctx, 'node', body.node)
    return n ? { node: n.name } : null
  }
  return {}
}

const FAULT_KEYS = ['connection', 'node', 'drop', 'corrupt', 'delay', 'stop'] as const
const CONNECTION_FAULTS = ['drop', 'corrupt', 'delay'] as const

/** 捨てる・化かす件数（'all' か 1 以上の整数） */
const readCount = (ctx: Ctx, key: string, v: unknown): 'all' | number | null => {
  if (v === 'all') return 'all'
  if (typeof v === 'number' && Number.isInteger(v) && v >= 1) return v
  push(ctx, `${key} は all（解くまですべて）か、1 以上の整数（次の N 件）で書いてください`)
  return null
}

/**
 * 故障（#124）を読む。
 *   - fault: { connection: [CGW, ZoneRear], drop: all }
 *   - fault: { connection: [CGW, ZoneRear], delay: 50ms }
 *   - fault: { node: ZoneRear, stop: true }
 */
const readFault = (ctx: Ctx, body: Record<string, unknown>): FaultStep | null => {
  const before = ctx.issues.length
  checkKeys(ctx, body, FAULT_KEYS)
  const target = readFaultTarget(ctx, body)
  if (target && !target.connection && !target.node) {
    push(ctx, 'fault には connection（コネクションの両端）か node（ノード）を書いてください')
    return null
  }
  const actions = [...CONNECTION_FAULTS, 'stop'].filter(k => k in body)
  if (actions.length !== 1) {
    push(ctx, actions.length === 0
      ? 'fault には、起こす故障を1つ書いてください（コネクションは drop / corrupt / delay、ノードは stop）'
      : `fault に書ける故障は1つだけです（${actions.join(', ')} があります。複数の故障は fault を分けて書いてください）`)
    return null
  }
  const action = actions[0]
  if (!target) return null
  if (target.node && action !== 'stop') {
    push(ctx, `ノードに起こせる故障は stop だけです（${action} はコネクションに書きます）`)
    return null
  }
  if (target.connection && action === 'stop') {
    push(ctx, 'stop はノードに起こす故障です（node: ノード名 と一緒に書いてください）')
    return null
  }
  const step: FaultStep = { op: 'fault', ...target }
  if (action === 'stop') {
    if (body.stop !== true) push(ctx, 'stop は true で書いてください（再開は recover で行います）')
    else step.stop = true
  } else if (action === 'delay') {
    const w = parseWithin(body.delay)
    if (!w || w.unit !== 'ms') push(ctx, `delay「${String(body.delay)}」が読めません（例 50ms / 2s）`)
    else step.delayMs = w.value
  } else {
    const count = readCount(ctx, action, body[action])
    if (count !== null) step[action as 'drop' | 'corrupt'] = count
  }
  return ctx.issues.length > before ? null : step
}

/**
 * 故障を解く（#124）。
 *   - recover: { connection: [CGW, ZoneRear] }
 *   - recover: { node: ZoneRear }
 *   - recover: {}      # すべて
 */
const readRecover = (ctx: Ctx, body: Record<string, unknown>): RecoverStep | null => {
  const before = ctx.issues.length
  checkKeys(ctx, body, ['connection', 'node'])
  const target = readFaultTarget(ctx, body)
  return !target || ctx.issues.length > before ? null : { op: 'recover', ...target }
}

const readStep = (ctx: Ctx, raw: unknown): ScenarioStep | null => {
  if (isObject(raw) && 'unordered' in raw) return readUnordered(ctx, raw)
  if (!isObject(raw) || Object.keys(raw).length !== 1) {
    push(ctx, `ステップは ${STEP_OPS.join(' / ')} のどれか1つで書いてください（例 - send: { from: ctrl, to: gw, text: "PING" }）`)
    return null
  }
  const op = Object.keys(raw)[0]
  ctx.op = op
  const body = raw[op]
  if (!STEP_OPS.includes(op as StepOp)) {
    push(ctx, `「${op}」という操作はありません（使えるのは ${STEP_OPS.join(' / ')}）`)
    return null
  }
  if (!isObject(body)) {
    push(ctx, `${op} の中身を { ... } の形で書いてください`)
    return null
  }
  if (op === 'fault') return readFault(ctx, body)
  if (op === 'recover') return readRecover(ctx, body)
  const before = ctx.issues.length

  if (op === 'send') {
    checkKeys(ctx, body, PATTERN_KEYS)
    const from = nodeByName(ctx, 'from', body.from)
    const to = nodeByName(ctx, 'to', body.to)
    requireExternal(ctx, 'from', from)
    if (from && to && from.id === to.id) push(ctx, 'from と to が同じノードです')
    else requireLink(ctx, from, to)
    const data = readData(ctx, body, false)
    if (data === undefined) push(ctx, `send には送るデータ（${DATA_KEYS.join(' / ')}）を書いてください`)
    if (ctx.issues.length > before || !from || !to || !data) return null
    return { op: 'send', from: from.name, to: to.name, data }
  }

  // expect / expect_none
  checkKeys(ctx, body, [...PATTERN_KEYS, 'within', 'until'])
  const condition = readCondition(ctx, body)
  const range = readRange(ctx, body)
  if (ctx.issues.length > before || !condition) return null
  return { op: op as ExpectStep['op'], ...condition, ...range }
}

export type ScenarioValidation = { scenario: Scenario | null; issues: ScenarioIssue[] }

export const EXPECT_NONE_ORDER_WARNING =
  'expect の後の expect_none は、その expect で使った受信より先に届いた受信を見逃します。' +
  '「来てはいけない受信」を確かめるなら、expect より前に書いてください' +
  '（受けた後に来ないことを確かめたいなら、このままで構いません）'

/**
 * expect_none を、send を挟まずに expect / unordered の後に書いていたら注意を返す（#92）。
 * expect_none は、前の expect で使った受信より後に届いたものだけを見るため、その expect より先に届いた受信を見逃す（#90）。
 * 前の expect と expect_none の間に send があれば、send の後の受信はすべて見るので注意しない。
 * 判定の位置は区切り（given / when / then）をまたいで続くので、区切りをまたいでも見る
 */
export const expectNoneOrderWarnings = (sections: Record<ScenarioSection, ScenarioStep[]>): ScenarioIssue[] => {
  const warnings: ScenarioIssue[] = []
  let afterExpect = false
  for (const section of SCENARIO_SECTIONS) {
    sections[section].forEach((step, index) => {
      if (step.op === 'send') afterExpect = false
      else if (step.op === 'expect' || step.op === 'unordered') afterExpect = true
      else if (step.op === 'expect_none' && afterExpect) warnings.push({ section, index, op: step.op, level: 'warning', message: EXPECT_NONE_ORDER_WARNING })
    })
  }
  return warnings
}

const TOP_KEYS = ['version', 'id', 'name', 'description', 'req', ...SCENARIO_SECTIONS]

/**
 * YAML から読み込んだシナリオを、プロジェクトの構成と照らし合わせて検証する。
 * 誤りがなければ scenario を返す（誤りがあれば null）。issues には、誤りのほかに注意（level: 'warning'）も入る
 */
export const validateScenario = (data: unknown, architecture: Architecture, interfaces: InterfaceLoad | null = null): ScenarioValidation => {
  const issues: ScenarioIssue[] = []
  if (!isObject(data)) return { scenario: null, issues: [{ message: 'シナリオは「キー: 値」の形（YAML のマップ）で書いてください' }] }

  const unknown = Object.keys(data).filter(k => !TOP_KEYS.includes(k))
  if (unknown.length > 0) issues.push({ message: `使えない項目があります: ${unknown.join(', ')}` })
  if (data.version !== SCENARIO_VERSION) issues.push({ message: `version は ${SCENARIO_VERSION} です` })
  if (!isNonEmptyString(data.id)) issues.push({ message: 'id がありません' })
  if (!isNonEmptyString(data.name)) issues.push({ message: 'name がありません' })
  if (data.description !== undefined && typeof data.description !== 'string') issues.push({ message: 'description は文字列で書いてください' })
  const req = data.req ?? []
  if (!Array.isArray(req) || !req.every(isNonEmptyString)) issues.push({ message: 'req は要求 ID の配列で書いてください（例 [REQ-012]）' })

  // 名前で引けるようにする（同じ名前のノードは引けないようにする）
  const byName = new Map<string, DeviceNode | null>()
  for (const n of architecture.nodes) byName.set(n.name, byName.has(n.name) ? null : n)
  const linked = new Set<string>()
  for (const c of architecture.connections) {
    linked.add(`${c.from}\n${c.to}`)
    linked.add(`${c.to}\n${c.from}`)
  }

  const sections = {} as Record<ScenarioSection, ScenarioStep[]>
  const warnings: ScenarioIssue[] = []
  for (const section of SCENARIO_SECTIONS) {
    sections[section] = []
    const raw = data[section]
    if (raw === undefined || raw === null) {
      if (section !== 'given') issues.push({ section, message: `${section} にステップを1つ以上書いてください` })
      continue
    }
    if (!Array.isArray(raw)) {
      issues.push({ section, message: `${section} はステップの配列（- で始まる行）で書いてください` })
      continue
    }
    if (raw.length === 0 && section !== 'given') issues.push({ section, message: `${section} にステップを1つ以上書いてください` })
    raw.forEach((step, index) => {
      const ctx: Ctx = { issues, section, index, op: '', byName, linked, interfaces, warnings }
      const s = readStep(ctx, step)
      if (s) sections[section].push(s)
    })
  }

  if (issues.length > 0) return { scenario: null, issues }
  // 注意（#92）は、誤りがないときだけ調べる。注意があっても scenario は返す（保存・実行できる）
  issues.push(...expectNoneOrderWarnings(sections))
  // インタフェースの定義（#123）との照らし合わせも注意。定義ファイル自体の誤りも、ここで知らせる
  issues.push(...warnings)
  if (interfaces && interfaces.errors.length > 0) {
    issues.push({ level: 'warning', message: `${INTERFACE_FILE_NAME} に誤りがあります（誤りのある定義は使いません）: ${interfaces.errors.join(' / ')}` })
  }
  return {
    scenario: {
      version: SCENARIO_VERSION,
      id: data.id as string,
      name: data.name as string,
      ...(typeof data.description === 'string' ? { description: data.description } : {}),
      req: req as string[],
      ...sections,
    },
    issues,
  }
}

/** 新しいシナリオのひな形（YAML） */
export const scenarioTemplate = (id: string, name: string, architecture: Architecture): string => {
  const quote = (s: string) => JSON.stringify(s)
  const external = architecture.nodes.find(n => n.role === 'external')
  const peer = external && architecture.connections
    .map(c => (c.from === external.id ? c.to : c.to === external.id ? c.from : null))
    .map(id => architecture.nodes.find(n => n.id === id))
    .find(n => n !== undefined)
  const from = quote(external?.name ?? '外部ノード')
  const to = quote(peer?.name ?? 'テスト対象ノード')
  return [
    `version: ${SCENARIO_VERSION}`,
    `id: ${id}`,
    `name: ${quote(name)}`,
    'req: []',
    '# given:   # 前提を作る（任意）',
    'when:',
    `  - send:   { from: ${from}, to: ${to}, text: "PING" }`,
    'then:',
    `  - expect: { from: ${to}, to: ${from}, text: "PONG" }`,
    '',
  ].join('\n')
}

// ---- 画面（renderer）とのやりとり ----

/** シナリオ一覧の1件 */
export type ScenarioSummary = {
  /** scenarios/ の中のファイル名 */
  file: string
  /** 読めなければ null */
  id: string | null
  name: string | null
  req: string[]
  /** ステップの数（誤りがあれば 0） */
  steps: number
  issues: ScenarioIssue[]
}

export type ScenarioList = {
  /** シナリオを置くフォルダ。プロジェクトを保存していなければ null（シナリオを使えない） */
  dir: string | null
  scenarios: ScenarioSummary[]
}

/** preload が window.scenario として公開する API。ファイルは scenarios/ の中のファイル名で指定する */
export type ScenarioApi = {
  list(): Promise<ScenarioList>
  read(file: string): Promise<{ text: string; issues: ScenarioIssue[] }>
  /** 内容をそのまま保存し、検証の結果を返す（誤りがあっても保存する） */
  save(file: string, text: string): Promise<ScenarioIssue[]>
  /** 保存せずに検証する（編集中の表示用） */
  validate(text: string): Promise<ScenarioIssue[]>
  /** ひな形から新しいシナリオを作り、ファイル名を返す */
  create(name: string): Promise<string>
  /** 確認してから削除する。削除したら true */
  remove(file: string): Promise<boolean>
  /** 保存済みのシナリオを実行し、終わったら結果を返す。途中経過は onProgress で届く */
  run(file: string): Promise<ScenarioRunResult>
  /** 実行中のシナリオを中断する */
  cancel(): Promise<void>
  /** シナリオのファイル名 → 保存済みの最新の結果（プロジェクトを保存していなければ空） */
  latestResults(): Promise<Record<string, ScenarioRunResult>>
  /** シナリオの実行履歴（#24）。保存済みの結果を、新しい順に返す（シナリオの id でまとめる） */
  history(file: string): Promise<ScenarioRunResult[]>
  /** 結果ファイルに記録された通信ログファイルを開く（#24） */
  openLog(resultFile: string): Promise<void>
  /** 実行の進捗を購読する。戻り値で購読解除 */
  onProgress(listener: (result: ScenarioRunResult) => void): () => void
}

// ---- 実行（#23） ----

/**
 * within / until を書かなかったときの判定範囲（#43）。
 * 「いま動いている周期タイマーのうち最も長い周期」の DEFAULT_RANGE_CYCLES 周期分。
 * ただし DEFAULT_RANGE_MS（仮想時間、ms）より短くはしない（周期タイマーがないときも DEFAULT_RANGE_MS）
 */
export const DEFAULT_RANGE_CYCLES = 3
export const DEFAULT_RANGE_MS = 1000

/** 既定の判定範囲（ms）。cycle は最も長い周期（周期タイマーがなければ null） */
export const defaultRangeMs = (cycle: number | null): number =>
  cycle === null ? DEFAULT_RANGE_MS : Math.max(DEFAULT_RANGE_MS, DEFAULT_RANGE_CYCLES * cycle)

/** until の区切りの受信を待つ上限（仮想時間、ms）。届かなければ打ち切って失敗にする */
export const UNTIL_LIMIT_MS = 60_000

export type StepStatus = 'pending' | 'running' | 'passed' | 'failed' | 'skipped'

/** 判定に使った（または範囲内に届いた）受信。ノードは名前 */
export type ObservedMessage = {
  vt: number
  from: string
  to: string
  bytes: number[]
  /** 期待値と違ったところ（json の場合。失敗時の表示用） */
  diff?: string[]
}

export type StepResult = {
  section: ScenarioSection
  /** 区切りの中での番号（0 始まり） */
  index: number
  /** 画面に出すステップの要約（例 send ctrl → gw text "PING"） */
  label: string
  status: StepStatus
  /** ステップを始めた・終えた仮想時間（ms） */
  startVt?: number
  endVt?: number
  /** 失敗の理由 */
  message?: string
  /** 期待した内容（失敗時の表示用） */
  expected?: string
  /** 範囲内に届いた、比較の対象になった受信（失敗時の表示用） */
  actual?: ObservedMessage[]
}

/**
 * シナリオの結果
 * - passed: すべてのステップが成功
 * - failed: when / then のステップが失敗（要求の不合格）
 * - precondition: given のステップが失敗（前提を作れなかった。要求の不合格ではない。#40）
 * - cancelled: 途中で中断した
 * - error: 実行できなかった（ビルドの失敗、無限往復など）
 */
export type ScenarioOutcome = 'running' | 'passed' | 'failed' | 'precondition' | 'cancelled' | 'error'

export type ScenarioRunResult = {
  file: string
  id: string
  name: string
  req: string[]
  outcome: ScenarioOutcome
  /** 実時間（epoch ms） */
  startedAt: number
  finishedAt?: number
  /** 終えた時点の仮想時間（ms） */
  vt: number
  steps: StepResult[]
  /** outcome が error のときの理由 */
  error?: string
  /** この実行の通信ログファイル（出力しない設定なら null） */
  logFile: string | null
  /** この結果を保存したファイル（#38。保存前・保存できなかったときはなし） */
  resultFile?: string
  /** 実行したときのシナリオの内容（YAML。#24。あとでシナリオを編集しても、当時の内容が分かるように） */
  source?: string
}

/** 結果を置くフォルダ（プロジェクトファイルと同じフォルダの下） */
export const RESULT_DIR_NAME = 'results'
export const RESULT_FORMAT = 'testro2-scenario-result'
export const RESULT_FORMAT_VERSION = 1


/**
 * 結果ファイル（results/日時_シナリオ名.json）の中身（#38）。
 * 実行1回の ScenarioRunResult に、形式の名前とバージョンを付けたもの
 */
export type ScenarioResultFile = { format: typeof RESULT_FORMAT; version: typeof RESULT_FORMAT_VERSION } & ScenarioRunResult

export const OUTCOME_LABEL: Record<ScenarioOutcome, string> = {
  running: '実行中',
  passed: '成功',
  failed: '失敗',
  precondition: '前提エラー',
  cancelled: '中断',
  error: 'エラー',
}

// ---- 要求ごとの集計（#40） ----

/**
 * 要求の結果
 * - passed: その要求のシナリオがすべて成功
 * - failed: 失敗したシナリオがある（要求の不合格）
 * - precondition: 失敗はないが、前提を作れなかったシナリオがある
 * - untested: 失敗・前提エラーはないが、まだ成功していないシナリオがある（未実行・中断・エラー・誤りがある）
 */
export type RequirementStatus = 'passed' | 'failed' | 'precondition' | 'untested'

export const REQUIREMENT_STATUS_LABEL: Record<RequirementStatus, string> = {
  passed: '合格',
  failed: '不合格',
  precondition: '前提エラー',
  untested: '未テスト',
}

export type RequirementSummary = {
  req: string
  status: RequirementStatus
  /** その要求に対応するシナリオと、最新の結果（未実行なら null） */
  scenarios: { file: string; name: string; outcome: ScenarioOutcome | null }[]
}

/** シナリオの一覧と最新の結果から、要求 ID ごとの結果をまとめる（要求 ID の順） */
export const summarizeRequirements = (
  scenarios: { file: string; name: string | null; req: string[] }[],
  results: Record<string, { outcome: ScenarioOutcome } | undefined>,
): RequirementSummary[] => {
  const byReq = new Map<string, RequirementSummary['scenarios']>()
  for (const s of scenarios) {
    for (const req of s.req) {
      const list = byReq.get(req) ?? []
      list.push({ file: s.file, name: s.name ?? s.file, outcome: results[s.file]?.outcome ?? null })
      byReq.set(req, list)
    }
  }
  const statusOf = (outcomes: (ScenarioOutcome | null)[]): RequirementStatus => {
    if (outcomes.includes('failed')) return 'failed'
    if (outcomes.includes('precondition')) return 'precondition'
    return outcomes.every(o => o === 'passed') ? 'passed' : 'untested'
  }
  return [...byReq.entries()]
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
    .map(([req, list]) => ({ req, status: statusOf(list.map(s => s.outcome)), scenarios: list }))
}

/** 受信したバイト列を、表示用の文字列にする（UTF-8 の文字として読めればテキスト、読めなければ16進） */
export const formatBytes = (bytes: ArrayLike<number>): string => {
  const data = Uint8Array.from(bytes as ArrayLike<number>)
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data)
    // eslint-disable-next-line no-control-regex
    if (!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return JSON.stringify(text)
  } catch {
    // 16進で出す
  }
  return Array.from(data, b => b.toString(16).padStart(2, '0')).join(' ')
}

export const describeData = (spec: DataSpec): string => {
  if ('bytes' in spec) return `bytes "${spec.bytes}"`
  if ('text' in spec) return `text ${JSON.stringify(spec.text)}`
  return `json ${JSON.stringify(spec.json)}`
}

/** until などの受信の条件の要約（例 gw → ctrl json {"status":"stopped"}） */
export const describePattern = (p: MessagePattern): string => {
  const route = p.from && p.to ? `${p.from} → ${p.to}` : p.from ? `${p.from} →` : `→ ${p.to}`
  return p.data ? `${route} ${describeData(p.data)}` : route
}

/** 受信の条件の要約（例 gw → ctrl text "PONG"）。from を書かなければ「→ to」 */
export const describeCondition = (c: GroupExpect): string => {
  const route = c.from ? `${c.from} → ${c.to}` : `→ ${c.to}`
  return c.data ? `${route} ${describeData(c.data)}` : route
}

const describeRange = (step: { within?: Within; until?: MessagePattern }): string =>
  step.within
    ? ` within ${step.within.value}${step.within.unit === 'ms' ? 'ms' : ' cycles'}`
    : step.until ? ` until ${describePattern(step.until)}` : ''

/** ステップの要約（画面・結果ファイル用） */
/** 故障・回復の対象の説明 */
const describeFaultTarget = (step: FaultStep | RecoverStep) =>
  (step.connection ? `${step.connection[0]} — ${step.connection[1]}` : step.node ?? 'すべて')

export const describeStep = (step: ScenarioStep): string => {
  if (step.op === 'send') return `send ${step.from} → ${step.to} ${describeData(step.data)}`
  if (step.op === 'fault') {
    const what = step.stop ? '停止'
      : step.delayMs !== undefined ? `遅延 +${step.delayMs}ms`
        : step.drop !== undefined ? `欠落（${step.drop === 'all' ? 'すべて' : `次の ${step.drop} 件`}）`
          : `化け（${step.corrupt === 'all' ? 'すべて' : `次の ${step.corrupt} 件`}）`
    return `fault ${describeFaultTarget(step)} ${what}`
  }
  if (step.op === 'recover') return `recover ${describeFaultTarget(step)}`
  if (step.op === 'unordered') {
    return `unordered [${step.expects.map(e => `expect ${describeCondition(e)}`).join('; ')}]${describeRange(step)}`
  }
  return `${step.op} ${describeCondition(step)}${describeRange(step)}`
}
