import fs from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import {
  type Architecture,
  type Connection,
  type DeviceNode,
  type NodeRole,
  type ProjectSnapshot,
  DEFAULT_NODE_ROLE,
  NODE_ROLES,
  type Transport,
  TRANSPORTS,
  copyLibraryRef,
  createDefaultArchitecture,
  isValidDelay,
  isValidNodeName,
  MAX_CONNECTION_DELAY_MS,
  NODE_NAME_RULE,
} from '../../src/shared/model'
import { readStubRules } from '../../src/shared/stub'
import { isIconFile } from '../../src/shared/nodeIcons'

/** プロジェクトファイルの形式のバージョン。形式を変えたら上げる */
export const PROJECT_FILE_VERSION = 1

/** プロジェクトファイルの拡張子 */
export const PROJECT_FILE_EXTENSION = '.testro.json'


export type ValidationResult =
  | { ok: true; architecture: Architecture }
  | { ok: false; errors: string[] }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/**
 * 構成を検証し、決まった項目だけを持つ新しいオブジェクトにして返す（余分な項目は捨てる）。
 * 画面からの更新とファイルの読み込みの両方で使う
 */
export const validateArchitecture = (data: unknown): ValidationResult => {
  const errors: string[] = []
  if (!isObject(data)) return { ok: false, errors: ['構成がオブジェクトではありません'] }
  if (!Array.isArray(data.nodes)) errors.push('nodes が配列ではありません')
  if (!Array.isArray(data.connections)) errors.push('connections が配列ではありません')
  if (errors.length > 0) return { ok: false, errors }

  const nodes: DeviceNode[] = []
  const nodeIds = new Set<string>()
  const rawStubs: { index: number; at: string; raw: unknown }[] = []
  // シナリオ（#22）・ライブラリの送信先（#33）はノードを名前で指定するため、名前の重複は認めない
  const nodeNames = new Set<string>()
  ;(data.nodes as unknown[]).forEach((n, i) => {
    const at = `nodes[${i}]`
    if (!isObject(n)) {
      errors.push(`${at} がオブジェクトではありません`)
      return
    }
    const device = isObject(n.device) ? n.device : null
    const before = errors.length
    if (!isNonEmptyString(n.id)) errors.push(`${at}.id がありません`)
    else if (nodeIds.has(n.id)) errors.push(`${at}.id「${n.id}」が重複しています`)
    if (!isNonEmptyString(n.name)) errors.push(`${at}.name がありません`)
    else if (!isValidNodeName(n.name)) {
      errors.push(`ノード名「${n.name}」は使えません。${NODE_NAME_RULE}（プロジェクトファイルの ${at}.name を変えてください。` +
        'シナリオやライブラリの中で使っている名前も合わせて変えてください）')
    } else if (nodeNames.has(n.name)) errors.push(`ノード名「${n.name}」が重複しています（ノード名は重複しないようにしてください）`)
    if (!isFiniteNumber(n.x) || !isFiniteNumber(n.y)) errors.push(`${at} の位置（x, y）が数値ではありません`)
    // color は #66 でなくした。それより前に保存したファイルの color は、読み込むときに無視する
    // アイコン（#66）：組み込みの ID か、ユーザーの画像（.svg / .png）のパス。知らない ID は誤りにせず、汎用のアイコンで表示する
    if (n.icon !== undefined && (typeof n.icon !== 'string' || n.icon.trim() === '')) {
      errors.push(`${at}.icon は、アイコンの ID か画像（.svg / .png）のパスです`)
    } else if (typeof n.icon === 'string' && /[\\/.]/.test(n.icon) && !isIconFile(n.icon)) {
      errors.push(`${at}.icon の画像は .svg か .png です（${n.icon}）`)
    }
    // role は #34 で追加した項目。書いていない（それより前に保存した）ファイルはテスト対象として扱う
    if (n.role !== undefined && !NODE_ROLES.includes(n.role as NodeRole)) {
      errors.push(`${at}.role は ${NODE_ROLES.join(' / ')} のいずれかです`)
    }
    if (!device) {
      errors.push(`${at}.device がありません`)
    } else {
      if (typeof device.kind !== 'string') errors.push(`${at}.device.kind が文字列ではありません`)
      if (!isNonEmptyString(device.host)) errors.push(`${at}.device.host がありません`)
      if (!Number.isInteger(device.port) || (device.port as number) < 0 || (device.port as number) > 65535) {
        errors.push(`${at}.device.port は 0〜65535 の整数です`)
      }
      if (device.library !== undefined && !(isObject(device.library) && isNonEmptyString(device.library.path))) {
        errors.push(`${at}.device.library.path がありません`)
      } else if (isObject(device.library) && device.library.waitDebugger !== undefined && typeof device.library.waitDebugger !== 'boolean') {
        errors.push(`${at}.device.library.waitDebugger は true か false です`)
      }
    }
    // ルール（外部のノードのスタブ #111・テスト対象のノードのモデル #122）。
    // 中身は、すべてのノードを読んでから調べる（送信元・宛先のノードID を確かめるため）。
    // テスト対象のノードは、ライブラリとルールのどちらか一方で動かす
    if (device?.stub !== undefined && device.library !== undefined) {
      errors.push(`${at}: ライブラリ（device.library）とルール（device.stub）は同時に設定できません`)
    }
    if (errors.length > before || !device) return

    if (device.stub !== undefined) rawStubs.push({ index: nodes.length, at: `${at}.device.stub`, raw: device.stub })
    nodeIds.add(n.id as string)
    nodeNames.add(n.name as string)
    nodes.push({
      id: n.id as string,
      name: n.name as string,
      role: (n.role as NodeRole | undefined) ?? DEFAULT_NODE_ROLE,
      x: n.x as number,
      y: n.y as number,
      ...(typeof n.icon === 'string' ? { icon: n.icon } : {}),
      device: {
        kind: device.kind as string,
        host: device.host as string,
        port: device.port as number,
        ...(isObject(device.library)
          ? { library: copyLibraryRef({ path: device.library.path as string, waitDebugger: device.library.waitDebugger === true }) }
          : {}),
      },
    })
  })

  for (const { index, at, raw } of rawStubs) {
    const { rules, errors: stubErrors } = readStubRules(raw, at, nodeIds)
    errors.push(...stubErrors)
    if (rules.length > 0) nodes[index].device.stub = rules
  }

  const connections: Connection[] = []
  const connectionIds = new Set<string>()
  const routes = new Set<string>()
  ;(data.connections as unknown[]).forEach((c, i) => {
    const at = `connections[${i}]`
    if (!isObject(c)) {
      errors.push(`${at} がオブジェクトではありません`)
      return
    }
    const before = errors.length
    if (!isNonEmptyString(c.id)) errors.push(`${at}.id がありません`)
    else if (connectionIds.has(c.id)) errors.push(`${at}.id「${c.id}」が重複しています`)
    if (!isNonEmptyString(c.from) || !nodeIds.has(c.from)) errors.push(`${at}.from が存在しないノードを指しています`)
    if (!isNonEmptyString(c.to) || !nodeIds.has(c.to)) errors.push(`${at}.to が存在しないノードを指しています`)
    if (c.from === c.to) errors.push(`${at} が自分自身に接続しています`)
    else if (routes.has(`${c.from}\n${c.to}`)) errors.push(`${at} と同じ向きのコネクションがすでにあります`)
    if (!TRANSPORTS.includes(c.transport as Transport)) errors.push(`${at}.transport は ${TRANSPORTS.join(' / ')} のいずれかです`)
    if (c.delayMs !== undefined && !isValidDelay(c.delayMs)) {
      errors.push(`${at}.delayMs は 0〜${MAX_CONNECTION_DELAY_MS} の整数（ms）です`)
    }
    if (errors.length > before) return

    connectionIds.add(c.id as string)
    routes.add(`${c.from}\n${c.to}`)
    connections.push({
      id: c.id as string, from: c.from as string, to: c.to as string, transport: c.transport as Transport,
      // 遅延（#125）は 0 なら書かない
      ...(typeof c.delayMs === 'number' && c.delayMs > 0 ? { delayMs: c.delayMs } : {}),
    })
  })

  return errors.length > 0 ? { ok: false, errors } : { ok: true, architecture: { nodes, connections } }
}

/** 検証エラーを1つのメッセージにする（多いときは先頭の数件だけ） */
const errorMessage = (title: string, errors: string[]) => {
  const shown = errors.slice(0, 5).join(' / ')
  return `${title}: ${shown}${errors.length > 5 ? ` ほか ${errors.length - 5} 件` : ''}`
}

/** 構成をプロジェクトファイルの内容（JSON）にする */
export const serializeProject = (architecture: Architecture): string =>
  JSON.stringify({ version: PROJECT_FILE_VERSION, ...architecture }, null, 2) + '\n'

/** プロジェクトファイルの内容を読み込む。形式が不正ならエラーを投げる */
export const parseProjectFile = (text: string): Architecture => {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('プロジェクトファイルを読み込めません: JSON の形式が正しくありません')
  }
  if (!isObject(data) || !('version' in data)) {
    throw new Error('プロジェクトファイルを読み込めません: testro2 のプロジェクトファイルではありません（version がありません）')
  }
  if (data.version !== PROJECT_FILE_VERSION) {
    throw new Error(`プロジェクトファイルを読み込めません: 対応していない形式のバージョンです（${String(data.version)}）`)
  }
  const result = validateArchitecture(data)
  if (!result.ok) throw new Error(errorMessage('プロジェクトファイルを読み込めません', result.errors))
  return result.architecture
}

/**
 * ライブラリのパスのうち相対パスのものを、プロジェクトファイルのフォルダからのパスにする（#74）。
 * プロジェクトをリポジトリに置いて、別の PC（CI のランナーなど）でも同じ構成で動かせるようにするため。
 * プロジェクトを保存していなければ（projectFile が null）そのまま返す
 */
export const resolveLibraryPaths = (architecture: Architecture, projectFile: string | null): Architecture => {
  if (!projectFile) return architecture
  const base = path.dirname(projectFile)
  return {
    ...architecture,
    nodes: architecture.nodes.map(n => {
      const lib = n.device.library?.path
      if (!lib || path.isAbsolute(lib) || path.win32.isAbsolute(lib)) return n
      return { ...n, device: { ...n.device, library: { ...n.device.library, path: path.resolve(base, lib) } } }
    }),
  }
}

/**
 * ファイル選択で選んだライブラリのパスを、保存する形にする（#80）。
 * プロジェクトを保存済みで、ライブラリがプロジェクトファイルのフォルダの下にあれば、そこからの相対パス
 * （区切りは / にそろえる。ほかの PC・CI のランナーでも同じ書き方で読めるように）にする。
 * それ以外（未保存・フォルダの外・別のドライブ）は、選んだ絶対パスのまま
 */
export const toProjectRelativePath = (file: string, projectFile: string | null, pathImpl: typeof path = path): string => {
  if (!projectFile) return file
  const rel = pathImpl.relative(pathImpl.dirname(projectFile), file)
  if (rel === '' || rel === '..' || rel.startsWith(`..${pathImpl.sep}`) || pathImpl.isAbsolute(rel)) return file
  return rel.split(pathImpl.sep).join('/')
}

/** ノードの位置（x, y）以外が同じか */
const onlyLayoutChanged = (a: Architecture, b: Architecture): boolean => {
  const withoutLayout = (arch: Architecture) =>
    JSON.stringify({ ...arch, nodes: arch.nodes.map(({ x: _x, y: _y, ...rest }) => rest) })
  return withoutLayout(a) === withoutLayout(b)
}

type StoreEvents = {
  /** 構成または状態（ファイル・未保存・ロック）が変わった */
  changed: [ProjectSnapshot]
}

/**
 * 構成の正本。main プロセスに1つだけ置き、画面・シミュレーション・保存・読み込みが同じ構成を使う。
 * Electron に依存しないので、単体でテストできる。
 */
export class ProjectStore extends EventEmitter<StoreEvents> {
  private architecture: Architecture
  private filePath: string | null = null
  private dirty = false
  private revision = 0
  private locked = false

  constructor(initial: Architecture = createDefaultArchitecture()) {
    super()
    const result = validateArchitecture(initial)
    if (!result.ok) throw new Error(errorMessage('初期の構成が不正です', result.errors))
    this.architecture = result.architecture
  }

  /** 現在の状態のコピー（書き換えても正本には影響しない） */
  snapshot(): ProjectSnapshot {
    return structuredClone({
      architecture: this.architecture,
      filePath: this.filePath,
      dirty: this.dirty,
      revision: this.revision,
      locked: this.locked,
    })
  }

  /** 現在の構成のコピー */
  getArchitecture(): Architecture {
    return structuredClone(this.architecture)
  }

  /**
   * 構成全体を置き換える。検証エラーのときは変更せずにエラーを投げる。
   * 実行中（ロック中）は、ノードの位置（x, y）だけの変更に限って受け付ける（位置はシミュレーションに影響しないため）
   */
  update(data: unknown): ProjectSnapshot {
    const result = validateArchitecture(data)
    if (!result.ok) throw new Error(errorMessage('構成が不正です', result.errors))
    // 内容が同じなら何もしない（未保存にもしない）
    if (JSON.stringify(result.architecture) === JSON.stringify(this.architecture)) return this.snapshot()
    if (this.locked && !onlyLayoutChanged(this.architecture, result.architecture)) this.assertUnlocked()

    this.architecture = result.architecture
    this.dirty = true
    this.revision++
    return this.notify()
  }

  /** シミュレーション実行中は構成の変更（更新・読み込み）を受け付けない */
  setLocked(locked: boolean): void {
    if (this.locked === locked) return
    this.locked = locked
    this.notify()
  }

  /** 指定したファイルに保存し、そのファイルを現在のファイルにする */
  saveTo(filePath: string): ProjectSnapshot {
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    // 書き込み途中で失敗しても元のファイルが壊れないよう、一時ファイルに書いてから置き換える
    const temp = `${filePath}.tmp`
    fs.writeFileSync(temp, serializeProject(this.architecture))
    fs.renameSync(temp, filePath)
    this.filePath = filePath
    this.dirty = false
    return this.notify()
  }

  /** ファイルを読み込む。読めない・不正な内容なら、現在の構成を変えずにエラーを投げる */
  openFrom(filePath: string): ProjectSnapshot {
    this.assertUnlocked()
    const architecture = parseProjectFile(fs.readFileSync(filePath, 'utf8'))
    this.architecture = architecture
    this.filePath = filePath
    this.dirty = false
    this.revision++
    return this.notify()
  }

  private assertUnlocked() {
    if (this.locked) throw new Error('シミュレーション実行中は構成を変更できません（Stop してください）')
  }

  private notify(): ProjectSnapshot {
    const snapshot = this.snapshot()
    this.emit('changed', snapshot)
    return this.snapshot()
  }
}
