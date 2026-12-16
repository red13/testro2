import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { buildDeviceHost, defaultGccPath } from './build'
import { DeviceHost } from './deviceHost'
import { createSimHandlers } from '../sim/handlers'
import { createConnection, createDeviceNode, type SimConfig, type SimEvent } from '../../src/shared/model'

// デバイスホスト（#21）。実際に gcc でユーザーのライブラリ（.a / .dll）とリンクして動かす。
// gcc は環境変数 TESTRO2_TEST_GCC（Windows の CI では MSYS2 UCRT64 の gcc）、なければ既定の gcc を使う。

const here = path.dirname(fileURLToPath(import.meta.url))
const gcc = process.env.TESTRO2_TEST_GCC || defaultGccPath()
const hasGcc = spawnSync(gcc, ['--version']).status === 0
const exe = process.platform === 'win32' ? '.exe' : ''
const ar = path.isAbsolute(gcc) ? path.join(path.dirname(gcc), `ar${exe}`) : 'ar'

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'testro2-host-test-'))
const buildDir = path.join(work, 'build')

/** テスト用のライブラリを .a / .dll としてビルドする（1回だけ） */
const libs = new Map<string, string>()
const library = (name: 'echo' | 'counter' | 'misbehave' | 'no_entry', kind: 'a' | 'dll'): string => {
  const key = `${name}.${kind}`
  const cached = libs.get(key)
  if (cached) return cached
  const src = path.join(here, 'fixtures', `${name}.c`)
  const out = path.join(work, `lib${name}.${kind}`)
  if (kind === 'a') {
    const obj = path.join(work, `${name}.o`)
    execFileSync(gcc, ['-c', '-g', `-I${here}`, '-o', obj, src])
    execFileSync(ar, ['rcs', out, obj])
  } else {
    execFileSync(gcc, ['-shared', '-fPIC', '-g', `-I${here}`, '-o', out, src])
  }
  libs.set(key, out)
  return out
}

let seq = 0
/** ライブラリとデバイスホストをリンクして起動する */
const startHost = async (lib: string) => {
  const exePath = await buildDeviceHost({ gcc, outDir: buildDir, id: `t${seq++}`, nodeName: 'Device', libraryPath: lib })
  const libDir = path.dirname(lib)
  const env = { ...process.env }
  const key = Object.keys(env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH'
  env[key] = [libDir, ...(path.isAbsolute(gcc) ? [path.dirname(gcc)] : []), env[key]].join(path.delimiter)
  return DeviceHost.start(exePath, { env })
}

const text = (b: Uint8Array) => Buffer.from(b).toString()
const bytes = (s: string) => new Uint8Array(Buffer.from(s))

// CI の Windows のジョブでは、gcc が見つからないまま「飛ばして成功」にならないよう、必ず失敗させる
if (!hasGcc && process.env.TESTRO2_REQUIRE_GCC) {
  throw new Error(`gcc（${gcc}）が見つかりません（TESTRO2_REQUIRE_GCC が指定されています）`)
}
const suite = hasGcc ? describe : describe.skip
if (!hasGcc) console.warn(`gcc（${gcc}）が見つからないため、デバイスホストのテストを飛ばします`)

suite('デバイスホスト', () => {
  for (const kind of ['a', 'dll'] as const) {
    it(`.${kind} をリンクして起動し、on_receive の応答を受け取れる。QUIT で正常終了する`, async () => {
      const host = await startHost(library('echo', kind))
      const result = await host.receive('Ext', bytes('hello'))
      expect(result.ret).toBe(5)
      expect(text(result.resp)).toBe('hello')

      const exited = new Promise<{ code: number | null; expected: boolean }>(r => host.once('exit', e => r(e)))
      await host.quit()
      expect(await exited).toMatchObject({ code: 0, expected: true })
    })
  }

  it('バイナリのデータ（0x00 や 0xFF を含む）・空のデータもそのまま渡る', async () => {
    const host = await startHost(library('echo', 'a'))
    try {
      const data = new Uint8Array([0x00, 0xff, 0x7e, 0x0a, 0x0d])
      expect([...(await host.receive('Ext', data)).resp]).toEqual([...data])
      expect((await host.receive('Ext', new Uint8Array())).ret).toBe(0)
    } finally {
      await host.quit()
    }
  })

  it('ユーザーのコードの printf はやり取りを壊さず、出力として受け取れる', async () => {
    const host = await startHost(library('misbehave', 'a'))
    const lines: string[] = []
    host.on('output', l => lines.push(l))
    try {
      const result = await host.receive('Ext', bytes('hi'))
      expect(result.ret).toBe(2)
      expect(text(result.resp)).toBe('ok')
      await new Promise(r => setTimeout(r, 100))
      expect(lines).toContain('hello from Ext')
      expect(lines).toContain('len=2')
    } finally {
      await host.quit()
    }
  })

  it('on_receive が負の値を返したら、その値を受け取れる', async () => {
    const host = await startHost(library('misbehave', 'a'))
    try {
      expect((await host.receive('Ext', bytes('error'))).ret).toBe(-3)
    } finally {
      await host.quit()
    }
  })

  it('ライブラリの中でクラッシュしても testro2 は落ちず、エラーになる。以後の呼び出しもエラー', async () => {
    const host = await startHost(library('misbehave', 'a'))
    const exited = new Promise<{ expected: boolean }>(r => host.once('exit', e => r(e)))

    await expect(host.receive('Ext', bytes('crash'))).rejects.toThrow(/ライブラリのプロセスが終了しました/)
    expect((await exited).expected).toBe(false)
    expect(host.running).toBe(false)
    await expect(host.receive('Ext', bytes('hi'))).rejects.toThrow(/終了しています/)
  })

  it('同じライブラリを2台で使っても、static 変数は台ごとに独立している', async () => {
    const lib = library('counter', 'a')
    const a = await startHost(lib)
    const b = await startHost(lib)
    try {
      const call = async (h: DeviceHost) => text((await h.receive('Ext', bytes('x'))).resp)
      expect(await call(a)).toBe('Ext:1')
      expect(await call(a)).toBe('Ext:2')
      expect(await call(b)).toBe('Ext:1')
      expect(await call(a)).toBe('Ext:3')
    } finally {
      await Promise.all([a.quit(), b.quit()])
    }
  })

  it('ビルドの失敗は原因が分かるエラーになる', async () => {
    const base = { gcc, outDir: buildDir, id: 'err', nodeName: 'ECU' }
    await expect(buildDeviceHost({ ...base, libraryPath: path.join(work, 'missing.a') }))
      .rejects.toThrow(/「ECU」のライブラリが見つかりません/)
    await expect(buildDeviceHost({ ...base, libraryPath: library('no_entry', 'a') }))
      .rejects.toThrow(/on_receive 関数がありません/)
    await expect(buildDeviceHost({ ...base, gcc: path.join(work, 'no-such-gcc'), libraryPath: library('echo', 'a') }))
      .rejects.toThrow(/gcc が見つかりません/)
  })
})

suite('ライブラリを紐付けた構成のシミュレーション', () => {
  /** 外部の Ext と、ライブラリを紐付けたテスト対象の Echo を内部キューでつなぐ */
  const config = (lib: string, transport: 'queue' | 'tcp' = 'queue') => {
    const ext = createDeviceNode({ name: 'Ext', x: 0, y: 0, color: 'primary', role: 'external' })
    const echo = createDeviceNode({ name: 'Echo', x: 0, y: 0, color: 'accent', role: 'target', device: { library: { path: lib } } })
    const c = createConnection(ext.id, echo.id, transport)
    return { config: JSON.parse(JSON.stringify({ nodes: [ext, echo], connections: [c] })) as SimConfig, c }
  }

  const newSim = () => {
    const events: SimEvent[] = []
    const logDir = path.join(work, 'logs')
    const sim = createSimHandlers(e => events.push(structuredClone(e)), {
      logDir: () => logDir,
      library: () => ({ gcc, buildDir }),
    })
    return { sim, events }
  }

  const summary = (events: SimEvent[], names: Record<string, string>) => events
    .filter(e => e.type === 'sent' || e.type === 'received' || e.type === 'output' || e.type === 'error')
    .map(e => {
      if (e.type === 'output') return `output ${names[e.nodeId]}: ${e.text}`
      if (e.type === 'error') return `error ${e.message}`
      return `${e.type} ${names[e.from ?? ''] ?? 'external'}->${names[e.to]} ${text(e.bytes)}`
    })

  it('外部から送ったデータにライブラリが応答し、送信元へ返る。ログにも記録される', async () => {
    const { config: cfg, c } = config(library('echo', 'dll'))
    const names = Object.fromEntries(cfg.nodes.map(n => [n.id, n.name]))
    const { sim, events } = newSim()

    const { logFile } = await sim.start(cfg)
    await sim.send(c.id, { text: 'ping' })
    await sim.stop()

    expect(summary(events, names)).toEqual([
      'sent Ext->Echo ping',
      'received Ext->Echo ping',
      'sent Echo->Ext ping',
      'received Echo->Ext ping',
    ])
    const lines = fs.readFileSync(logFile!, 'utf8').trim().split('\n').map(l => JSON.parse(l))
    expect(lines[0].nodes[1]).toMatchObject({ name: 'Echo', role: 'target', library: cfg.nodes[1].device.library!.path })
    expect(lines.filter(l => l.type === 'sent').map(l => `${l.from}->${l.to}`)).toEqual(['Ext->Echo', 'Echo->Ext'])
  })

  it('ライブラリの出力・エラー・クラッシュは通信ログに記録され、シミュレーションは続く', async () => {
    const { config: cfg, c } = config(library('misbehave', 'a'))
    const names = Object.fromEntries(cfg.nodes.map(n => [n.id, n.name]))
    const { sim, events } = newSim()

    await sim.start(cfg)
    await sim.send(c.id, { text: 'hi' })
    await sim.send(c.id, { text: 'error' })
    await sim.send(c.id, { text: 'crash' })
    await sim.send(c.id, { text: 'again' })
    await new Promise(r => setTimeout(r, 100))
    await sim.stop()

    const s = summary(events, names)
    expect(s).toContain('output Echo: hello from Ext')
    expect(s).toContain('error on_receive がエラーを返しました（戻り値 -3）')
    expect(s.some(l => /^error ライブラリのプロセスが終了しました/.test(l))).toBe(true)
    expect(s.some(l => /^error ライブラリのプロセスは終了しています/.test(l))).toBe(true)
    // 応答できたのは最初の1回だけ
    expect(s.filter(l => l.startsWith('sent Echo->Ext'))).toEqual(['sent Echo->Ext ok'])
  })

  it('ビルドに失敗したら開始しない', async () => {
    const { config: cfg } = config(path.join(work, 'missing.dll'))
    const { sim } = newSim()
    await expect(sim.start(cfg)).rejects.toThrow(/「Echo」のライブラリが見つかりません/)
    expect(sim.mode).toBeNull()
  })

  it('TCP 方式ではライブラリを使えない', async () => {
    const { config: cfg } = config(library('echo', 'a'), 'tcp')
    const { sim } = newSim()
    await expect(sim.start(cfg)).rejects.toThrow(/内部キュー方式でだけ動かせます/)
  })
})
