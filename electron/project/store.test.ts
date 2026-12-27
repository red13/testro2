import { describe, it, expect, beforeEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ProjectStore, parseProjectFile, resolveLibraryPaths, serializeProject, toProjectRelativePath, validateArchitecture } from './store'
import type { Architecture, ProjectSnapshot } from '../../src/shared/model'

const node = (id: string, name: string, x = 0, y = 0) =>
  ({ id, name, role: 'target' as const, x, y, device: { kind: 'ECU', host: '127.0.0.1', port: 0 } })
const conn = (id: string, from: string, to: string) => ({ id, from, to, transport: 'tcp' as const })

const sample = (): Architecture => ({
  nodes: [node('a', 'Device1', 100, 50), node('b', 'Device2', 300, 80)],
  connections: [conn('c1', 'a', 'b')],
})

/** 検証エラーのメッセージ（1件目） */
const firstError = (data: unknown) => {
  const result = validateArchitecture(data)
  return result.ok ? null : result.errors[0]
}

describe('validateArchitecture', () => {
  it('正しい構成は通り、決まった項目だけのオブジェクトになる', () => {
    const data = { ...sample(), extra: 1 }
    ;(data.nodes[0] as Record<string, unknown>).unknown = 'x'
    const result = validateArchitecture(data)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.architecture).toEqual(sample())
    }
  })

  it('構成の形が違えばエラー', () => {
    expect(firstError(null)).toMatch(/オブジェクトではありません/)
    expect(firstError({ nodes: [] })).toMatch(/connections が配列ではありません/)
  })

  it('ノードの不正な項目を見つける', () => {
    const bad = (patch: Record<string, unknown>) => ({ nodes: [{ ...node('a', 'A'), ...patch }], connections: [] })
    expect(firstError(bad({ id: '' }))).toMatch(/id がありません/)
    expect(firstError(bad({ name: ' ' }))).toMatch(/name がありません/)
    // ノード名は英数字と - _ だけ（#114）。読み込めないエラーにして、変え方を示す
    expect(firstError(bad({ name: 'Zone Front' }))).toMatch(/ノード名「Zone Front」は使えません。ノード名に使えるのは、英数字と - _ だけです（プロジェクトファイルの nodes\[0\]\.name を変えてください/)
    expect(firstError(bad({ name: '前方' }))).toMatch(/は使えません/)
    expect(firstError(bad({ x: 'left' }))).toMatch(/位置/)
    expect(firstError(bad({ icon: 3 }))).toMatch(/icon は、アイコンの ID か画像/)
    expect(firstError(bad({ icon: 'icons/door.jpg' }))).toMatch(/icon の画像は \.svg か \.png です/)
    expect(firstError(bad({ device: undefined }))).toMatch(/device がありません/)
    expect(firstError(bad({ device: { kind: 'ECU', host: '127.0.0.1', port: 70000 } }))).toMatch(/port は 0〜65535/)
    expect(firstError({ nodes: [node('a', 'A'), node('a', 'B')], connections: [] })).toMatch(/重複/)
  })

  it('コネクションの不正を見つける', () => {
    const nodes = [node('a', 'A'), node('b', 'B')]
    expect(firstError({ nodes, connections: [conn('c', 'a', 'zzz')] })).toMatch(/存在しないノード/)
    expect(firstError({ nodes, connections: [conn('c', 'a', 'a')] })).toMatch(/自分自身/)
    expect(firstError({ nodes, connections: [conn('c1', 'a', 'b'), conn('c2', 'a', 'b')] })).toMatch(/同じ向き/)
    expect(firstError({ nodes, connections: [conn('c1', 'a', 'b'), conn('c1', 'b', 'a')] })).toMatch(/重複/)
    expect(firstError({ nodes, connections: [{ ...conn('c', 'a', 'b'), transport: 'udp' }] })).toMatch(/transport/)
  })

  it('方式は内部キュー（queue）と TCP（tcp）のどちらも使える', () => {
    const nodes = [node('a', 'A'), node('b', 'B')]
    const result = validateArchitecture({ nodes, connections: [{ ...conn('c1', 'a', 'b'), transport: 'queue' }, conn('c2', 'b', 'a')] })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.architecture.connections.map(c => c.transport)).toEqual(['queue', 'tcp'])
  })

  it('逆向きのコネクションは別のものとして作れる', () => {
    expect(validateArchitecture({ nodes: [node('a', 'A'), node('b', 'B')], connections: [conn('c1', 'a', 'b'), conn('c2', 'b', 'a')] }).ok).toBe(true)
  })
})

describe('ノード名の重複（#22）', () => {
  it('同じ名前のノードがあればエラー（シナリオ・ライブラリの送信先で名前を使うため）', () => {
    expect(firstError({ nodes: [node('a', 'Gw'), node('b', 'Gw')], connections: [] })).toMatch(/ノード名「Gw」が重複/)
    expect(firstError({ nodes: [node('a', 'Gw'), node('b', 'gw')], connections: [] })).toBeNull()
  })

  it('名前が重複する構成での更新は受け付けない', () => {
    const store = new ProjectStore(sample())
    const next = sample()
    next.nodes[1].name = next.nodes[0].name
    expect(() => store.update(next)).toThrow(/重複/)
    expect(store.getArchitecture()).toEqual(sample())
  })
})

describe('ノードの役割（テスト対象 / 外部）', () => {
  it('target / external を受け付け、それ以外はエラー', () => {
    const result = validateArchitecture({ nodes: [{ ...node('a', 'A'), role: 'external' }, node('b', 'B')], connections: [] })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.architecture.nodes.map(n => n.role)).toEqual(['external', 'target'])
    expect(firstError({ nodes: [{ ...node('a', 'A'), role: 'tester' }], connections: [] })).toMatch(/role は target \/ external/)
  })

  it('役割を書いていない古いファイル（#34 より前に保存）は、テスト対象として読み込む', () => {
    const old = { version: 1, nodes: [{ id: 'a', name: 'A', x: 0, y: 0, color: 'primary', device: { kind: 'ECU', host: '127.0.0.1', port: 0 } }], connections: [] }
    expect(parseProjectFile(JSON.stringify(old)).nodes[0].role).toBe('target')
  })

  it('アイコン（#66）を保存・読み込みできる。color（#66 より前）は読み込むときに無視する。知らない ID は誤りにしない', () => {
    const file = { version: 1, nodes: [
      { ...node('a', 'A'), icon: 'gateway', color: 'accent' },
      { ...node('b', 'B'), icon: 'icons/door.svg' },
      { ...node('c', 'C'), icon: 'no-such-icon' },
      node('d', 'D'),
    ], connections: [] }
    const nodes = parseProjectFile(serializeProject(parseProjectFile(JSON.stringify(file)))).nodes
    expect(nodes.map(n => n.icon)).toEqual(['gateway', 'icons/door.svg', 'no-such-icon', undefined])
    expect(nodes.every(n => !('color' in n))).toBe(true)
  })

  it('既定の構成（ゾーン型）では、CGW とゾーン ECU がテスト対象、それ以外が外部（#64）', () => {
    const roles = new ProjectStore().getArchitecture().nodes.map(n => `${n.name}:${n.role}`)
    expect(roles).toEqual([
      'Tester:external', 'CGW:target', 'ZoneFront:target', 'ZoneRear:target',
      'Switch:external', 'Lamp:external', 'DoorLock:external',
    ])
    // 構成の検証を通り（ノード名の重複なし）、すべて内部キューでつながっている
    const arch = new ProjectStore().getArchitecture()
    expect(validateArchitecture(JSON.parse(JSON.stringify(arch))).ok).toBe(true)
    const name = (id: string) => arch.nodes.find(n => n.id === id)?.name
    expect(arch.connections.map(c => `${name(c.from)}-${name(c.to)}:${c.transport}`)).toEqual([
      'Tester-CGW:queue', 'CGW-ZoneFront:queue', 'CGW-ZoneRear:queue',
      'Switch-ZoneFront:queue', 'ZoneFront-Lamp:queue', 'ZoneRear-DoorLock:queue',
    ])
  })

  it('役割を設定して保存し、新しいストアで読み込むと元どおり', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'testro2-role-'))
    const file = path.join(dir, 'role.testro.json')
    const store = new ProjectStore(sample())
    const edited = sample()
    edited.nodes[0].role = 'external'
    store.update(edited)
    store.saveTo(file)

    expect(JSON.parse(fs.readFileSync(file, 'utf8')).nodes.map((n: { role: string }) => n.role)).toEqual(['external', 'target'])
    expect(new ProjectStore().openFrom(file).architecture.nodes.map(n => n.role)).toEqual(['external', 'target'])
  })
})

describe('ライブラリの紐付け', () => {
  it('device.library.path を保存・読み込みでき、空のパスはエラー', () => {
    const withLib = { nodes: [{ ...node('a', 'A'), device: { kind: 'ECU', host: '127.0.0.1', port: 0, library: { path: 'C:\\work\\libecu.a' } } }], connections: [] }
    const result = validateArchitecture(withLib)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(parseProjectFile(serializeProject(result.architecture)).nodes[0].device.library).toEqual({ path: 'C:\\work\\libecu.a' })
    }
    expect(firstError({ nodes: [{ ...node('a', 'A'), device: { kind: 'ECU', host: '127.0.0.1', port: 0, library: { path: '' } } }], connections: [] }))
      .toMatch(/library.path がありません/)
  })

  it('「起動時にデバッガを待つ」（#69）を保存・読み込みできる。false は書かない。真偽値でなければエラー', () => {
    const lib = (library: unknown) => ({ nodes: [{ ...node('a', 'A'), device: { kind: 'ECU', host: '127.0.0.1', port: 0, library } }], connections: [] })
    const on = validateArchitecture(lib({ path: 'lib/a.a', waitDebugger: true }))
    expect(on.ok && parseProjectFile(serializeProject(on.architecture)).nodes[0].device.library).toEqual({ path: 'lib/a.a', waitDebugger: true })
    const off = validateArchitecture(lib({ path: 'lib/a.a', waitDebugger: false }))
    expect(off.ok && off.architecture.nodes[0].device.library).toEqual({ path: 'lib/a.a' })
    expect(firstError(lib({ path: 'lib/a.a', waitDebugger: 'yes' }))).toMatch(/waitDebugger は true か false/)
    // 相対パスを解決しても、設定は残る
    const resolved = resolveLibraryPaths((on as { architecture: Architecture }).architecture, path.join(os.tmpdir(), 'p.testro.json'))
    expect(resolved.nodes[0].device.library).toEqual({ path: path.join(os.tmpdir(), 'lib', 'a.a'), waitDebugger: true })
  })

  it('スタブ（#111）・モデル（#122）を保存・読み込みできる。消したノードを指すルールは取り除く', () => {
    const ext = (stub: unknown, role = 'external') => ({
      nodes: [{ ...node('a', 'A'), role, device: { kind: 'Sensor', host: '127.0.0.1', port: 0, stub } }, node('b', 'B')],
      connections: [],
    })
    const stub = [
      { type: 'reply', from: 'b', when: { json: { cmd: 'unlock' } }, reply: { json: { status: 'unlocked' } } },
      { type: 'every', periodMs: 100, to: 'gone', send: { text: 'off' } },
    ]
    const ok = validateArchitecture(ext(stub))
    expect(ok.ok && parseProjectFile(serializeProject(ok.architecture)).nodes[0].device.stub).toEqual([stub[0]])
    // テスト対象のノードにも設定できる（モデル、#122）。ただしライブラリとは同時に設定できない
    const target = validateArchitecture(ext(stub, 'target'))
    expect(target.ok && target.architecture.nodes[0].device.stub).toEqual([stub[0]])
    const both = ext(stub, 'target') as { nodes: { device: Record<string, unknown> }[] }
    both.nodes[0].device.library = { path: 'lib/a.a' }
    expect(firstError(both)).toMatch(/ライブラリ（device\.library）とルール（device\.stub）は同時に設定できません/)
    // 受信したら送信（#122）。送るデータを省略すると転送
    const send = [
      { type: 'send', from: 'b', when: { text: 'door=unlock' }, to: 'b', send: { text: 'unlock' } },
      { type: 'send', to: 'b' },
    ]
    const sent = validateArchitecture(ext(send, 'target'))
    expect(sent.ok && parseProjectFile(serializeProject(sent.architecture)).nodes[0].device.stub).toEqual(send)
    expect(firstError(ext([{ type: 'send', send: { text: 'x' } }]))).toMatch(/stub\[0\]\.to が文字列ではありません/)
    expect(firstError(ext([{ type: 'nope' }]))).toMatch(/type は reply \/ send \/ every のどれか/)
    expect(firstError(ext([{ type: 'every', periodMs: -1, to: 'b', send: { text: 'x' } }]))).toMatch(/nodes\[0\]\.device\.stub\[0\]\.periodMs は 1 以上の整数/)
  })

  it('コネクションの遅延（#125）を保存・読み込みできる。0 は書かない。範囲外はエラー', () => {
    const arch = (delayMs: unknown) => ({ nodes: [node('a', 'A'), node('b', 'B')], connections: [{ ...conn('c', 'a', 'b'), transport: 'queue', delayMs }] })
    const ok = validateArchitecture(arch(5))
    expect(ok.ok && parseProjectFile(serializeProject(ok.architecture)).connections[0].delayMs).toBe(5)
    const zero = validateArchitecture(arch(0))
    expect(zero.ok && 'delayMs' in zero.architecture.connections[0]).toBe(false)
    expect(firstError(arch(-1))).toMatch(/connections\[0\]\.delayMs は 0〜60000 の整数（ms）です/)
    expect(firstError(arch(1.5))).toMatch(/delayMs は 0〜60000/)
    expect(firstError(arch(60001))).toMatch(/delayMs は 0〜60000/)
  })

  it('ライブラリを指定していないノードには library が付かない', () => {
    const result = validateArchitecture({ nodes: [node('a', 'A')], connections: [] })
    expect(result.ok && 'library' in result.architecture.nodes[0].device).toBe(false)
  })
})

describe('ライブラリの相対パス（#74）', () => {
  const withLib = (p: string): Architecture => ({ nodes: [{ ...node('a', 'A'), device: { kind: 'ECU', host: '127.0.0.1', port: 0, library: { path: p } } }], connections: [] })
  const libOf = (a: Architecture) => a.nodes[0].device.library?.path

  it('相対パスは、プロジェクトファイルのフォルダから数える', () => {
    const projectFile = path.join(os.tmpdir(), 'work', 'system.testro.json')
    expect(libOf(resolveLibraryPaths(withLib('lib/libecu.a'), projectFile))).toBe(path.join(os.tmpdir(), 'work', 'lib', 'libecu.a'))
    expect(libOf(resolveLibraryPaths(withLib('../build/libecu.dll'), projectFile))).toBe(path.join(os.tmpdir(), 'build', 'libecu.dll'))
  })

  it('絶対パス（Windows の書き方も）・未保存のプロジェクト・ライブラリなしのノードはそのまま', () => {
    const projectFile = path.join(os.tmpdir(), 'work', 'system.testro.json')
    const abs = path.join(os.tmpdir(), 'libecu.a')
    expect(libOf(resolveLibraryPaths(withLib(abs), projectFile))).toBe(abs)
    expect(libOf(resolveLibraryPaths(withLib('C:\\work\\libecu.a'), projectFile))).toBe('C:\\work\\libecu.a')
    expect(libOf(resolveLibraryPaths(withLib('lib/libecu.a'), null))).toBe('lib/libecu.a')
    expect(resolveLibraryPaths(sample(), projectFile)).toEqual(sample())
  })
})

describe('parseProjectFile', () => {
  it('serializeProject で書いた内容を読み戻せる', () => {
    const text = serializeProject(sample())
    expect(JSON.parse(text).version).toBe(1)
    expect(parseProjectFile(text)).toEqual(sample())
  })

  it('JSON でない・testro2 の形式でない・バージョン違い・内容が不正なら、理由つきのエラー', () => {
    expect(() => parseProjectFile('{ broken')).toThrow(/JSON の形式/)
    expect(() => parseProjectFile('{"name":"other app"}')).toThrow(/version がありません/)
    expect(() => parseProjectFile('{"version":99,"nodes":[],"connections":[]}')).toThrow(/バージョン/)
    expect(() => parseProjectFile('{"version":1,"nodes":[],"connections":[{"id":"c","from":"a","to":"b","transport":"tcp"}]}'))
      .toThrow(/存在しないノード/)
  })
})

describe('ProjectStore', () => {
  let dir: string
  let store: ProjectStore
  let changes: ProjectSnapshot[]

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'testro2-project-'))
    store = new ProjectStore(sample())
    changes = []
    store.on('changed', s => changes.push(s))
  })

  it('最初は未保存の変更なし・ファイルなし', () => {
    expect(store.snapshot()).toMatchObject({ filePath: null, dirty: false, revision: 0, locked: false })
    expect(new ProjectStore().snapshot().architecture.nodes).toHaveLength(7) // 既定の構成（ゾーン型）
  })

  it('更新すると構成が変わり、未保存になって変更が通知される', () => {
    const next = sample()
    next.nodes[0].x = 999
    const snapshot = store.update(next)

    expect(snapshot.architecture.nodes[0].x).toBe(999)
    expect(snapshot).toMatchObject({ dirty: true, revision: 1 })
    expect(changes).toHaveLength(1)
    expect(changes[0].architecture.nodes[0].x).toBe(999)
  })

  it('内容が同じ更新では、未保存にも通知にもならない', () => {
    store.update(sample())
    expect(store.snapshot().dirty).toBe(false)
    expect(changes).toHaveLength(0)
  })

  it('不正な構成での更新はエラーになり、構成は変わらない', () => {
    expect(() => store.update({ nodes: sample().nodes, connections: [conn('c', 'a', 'nobody')] })).toThrow(/構成が不正/)
    expect(store.getArchitecture()).toEqual(sample())
    expect(changes).toHaveLength(0)
  })

  it('戻り値やスナップショットを書き換えても、正本は変わらない', () => {
    store.snapshot().architecture.nodes[0].name = 'changed'
    store.getArchitecture().nodes.pop()
    expect(store.getArchitecture()).toEqual(sample())
  })

  it('実行中（ロック中）でも、ノードの位置だけの変更は受け付ける', () => {
    store.setLocked(true)
    const moved = sample()
    moved.nodes[0].x = 123
    moved.nodes[1].y = 456
    expect(store.update(moved).architecture.nodes.map(n => [n.x, n.y])).toEqual([[123, 50], [300, 456]])

    const renamed = store.getArchitecture()
    renamed.nodes[0].name = 'Renamed'
    expect(() => store.update(renamed)).toThrow(/実行中/)
  })

  it('実行中（ロック中）は更新・読み込みを受け付けないが、保存はできる', () => {
    const file = path.join(dir, 'locked.testro.json')
    store.saveTo(file)
    store.setLocked(true)
    expect(changes[changes.length - 1].locked).toBe(true)

    expect(() => store.update({ ...sample(), nodes: sample().nodes.slice(0, 1), connections: [] })).toThrow(/実行中/)
    expect(() => store.openFrom(file)).toThrow(/実行中/)
    expect(() => store.saveTo(file)).not.toThrow()

    store.setLocked(false)
    expect(() => store.update({ nodes: sample().nodes.slice(0, 1), connections: [] })).not.toThrow()
  })

  it('保存 → 新しいストア（アプリ再起動に相当）で読み込むと、構成が元どおりになる', () => {
    const file = path.join(dir, 'sub', 'project.testro.json')
    const edited = sample()
    edited.nodes[1] = { ...edited.nodes[1], x: 420, y: 240, device: { kind: 'Sensor', host: '127.0.0.1', port: 5000 } }
    store.update(edited)

    const saved = store.saveTo(file)
    expect(saved).toMatchObject({ filePath: file, dirty: false })
    expect(fs.existsSync(`${file}.tmp`)).toBe(false)

    const restarted = new ProjectStore()
    const opened = restarted.openFrom(file)
    expect(opened.architecture).toEqual(edited)
    expect(opened).toMatchObject({ filePath: file, dirty: false })
  })

  it('壊れたファイル・別形式のファイルを読み込むとエラーになり、現在の構成とファイルは変わらない', () => {
    const good = path.join(dir, 'good.testro.json')
    store.saveTo(good)
    const before = store.snapshot()

    const broken = path.join(dir, 'broken.testro.json')
    fs.writeFileSync(broken, '{ "version": 1, "nodes": [ ')
    const other = path.join(dir, 'package.json')
    fs.writeFileSync(other, '{ "name": "something-else" }')

    expect(() => store.openFrom(broken)).toThrow(/JSON の形式/)
    expect(() => store.openFrom(other)).toThrow(/testro2 のプロジェクトファイルではありません/)
    expect(() => store.openFrom(path.join(dir, 'missing.testro.json'))).toThrow()
    expect(store.snapshot()).toEqual(before)
  })
})

describe('toProjectRelativePath（#80）', () => {
  const projectFile = path.join(os.tmpdir(), 'work', 'system.testro.json')
  const inWork = (...p: string[]) => path.join(os.tmpdir(), 'work', ...p)

  it('プロジェクトのフォルダの下は、相対パス（/ 区切り）にする', () => {
    expect(toProjectRelativePath(inWork('lib', 'libecu.a'), projectFile)).toBe('lib/libecu.a')
    expect(toProjectRelativePath(inWork('libecu.dll'), projectFile)).toBe('libecu.dll')
  })

  it('フォルダの外・未保存のプロジェクトは、選んだ絶対パスのまま', () => {
    const outside = path.join(os.tmpdir(), 'other', 'libecu.a')
    expect(toProjectRelativePath(outside, projectFile)).toBe(outside)
    expect(toProjectRelativePath(inWork('lib', 'libecu.a'), null)).toBe(inWork('lib', 'libecu.a'))
    // 名前が work で始まるだけの隣のフォルダは外
    const sibling = path.join(os.tmpdir(), 'work2', 'libecu.a')
    expect(toProjectRelativePath(sibling, projectFile)).toBe(sibling)
  })

  it('Windows：下のフォルダは / 区切りの相対パス、別のドライブは絶対パスのまま', () => {
    const win = 'C:\\work\\system.testro.json'
    expect(toProjectRelativePath('C:\\work\\build\\out\\libecu.dll', win, path.win32)).toBe('build/out/libecu.dll')
    expect(toProjectRelativePath('D:\\libs\\libecu.dll', win, path.win32)).toBe('D:\\libs\\libecu.dll')
    expect(toProjectRelativePath('C:\\other\\libecu.dll', win, path.win32)).toBe('C:\\other\\libecu.dll')
  })

  it('相対パスにしたものは、resolveLibraryPaths で元の場所に戻る', () => {
    const lib = inWork('build', 'libecu.a')
    const node = { ...sample().nodes[0], device: { ...sample().nodes[0].device, library: { path: toProjectRelativePath(lib, projectFile) } } }
    const resolved = resolveLibraryPaths({ nodes: [node], connections: [] }, projectFile)
    expect(resolved.nodes[0].device.library?.path).toBe(lib)
  })
})
