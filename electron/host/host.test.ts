import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { buildDeviceHost, defaultGccPath, fileStemOf, fileStemsOf, hostBuildDir, hostExePath, removeStaleHosts, writeHostSources } from './build'
import { DeviceHost, WAIT_DEBUGGER_ENV } from './deviceHost'
import { createSimHandlers } from '../sim/handlers'
import { VirtualRunner } from '../sim/virtualRunner'
import { LogWriter } from '../sim/logWriter'
import { VirtualEngine } from '../engine/engine'
import { startLibraryNodes } from './libraryNodes'
import { createConnection, createDeviceNode, type SimConfig, type SimEvent } from '../../src/shared/model'
import { validateScenario } from '../../src/shared/scenario'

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
const library = (name: 'echo' | 'counter' | 'misbehave' | 'no_entry' | 'periodic' | 'order' | 'badsend' | 'slow', kind: 'a' | 'dll'): string => {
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
  const exePath = await buildDeviceHost({ gcc, outDir: buildDir, fileStem: `t${seq++}`, nodeName: 'Device', libraryPath: lib })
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
describe('デバイスホストのソースの書き出し（#89）', () => {
  it('ノードごとに別のフォルダに書き出す（並行に動くビルドが、同じファイルを書き直さないように）', () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'testro2-src-'))
    const a = writeHostSources(out, 'node-a')
    const b = writeHostSources(out, 'node/b')
    expect(a).not.toBe(b)
    expect(path.dirname(a)).toBe(path.join(out, 'src'))
    expect(path.basename(b)).toBe('node_b')
    for (const dir of [a, b]) {
      expect(fs.readFileSync(path.join(dir, 'testro2_host.c'), 'utf8')).toContain('int main(')
      expect(fs.existsSync(path.join(dir, 'testro2.h'))).toBe(true)
    }
  })
})

describe('デバイスホストのビルド先と名前（#67）', () => {
  it('保存済みのプロジェクトなら、プロジェクトの隣の .testro2/host。未保存なら fallback', () => {
    const project = path.join(os.tmpdir(), 'sys', 'my.testro.json')
    expect(hostBuildDir(project, '/fallback')).toBe(path.join(os.tmpdir(), 'sys', '.testro2', 'host'))
    expect(hostBuildDir(null, '/fallback')).toBe('/fallback')
  })

  it('ノード名をファイル名に使える形にする', () => {
    expect(fileStemOf('ZoneFront')).toBe('ZoneFront')
    expect(fileStemOf('前方ゾーン ECU')).toBe('前方ゾーン ECU')
    expect(fileStemOf('a/b\\c:d*e?"f<g>h|i')).toBe('a_b_c_d_e__f_g_h_i')
    expect(fileStemOf('ecu. ')).toBe('ecu__')
    expect(fileStemOf('')).toBe('_')
  })

  it('置き換えた名前が重なるときは、後のノードにノードID を足す（大文字・小文字の違いも重なりとみなす）', () => {
    const stems = fileStemsOf([
      { id: 'n1', name: 'a/b' }, { id: 'n2', name: 'a_b' }, { id: 'n3', name: 'ECU' }, { id: 'n4', name: 'ecu' },
    ])
    expect([...stems.values()]).toEqual(['a_b', 'a_b-n2', 'ECU', 'ecu-n4'])
  })

  it('今のノードにない、前に作った実行ファイルとソースのフォルダを消す（ほかのファイルは消さない）', () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'testro2-stale-'))
    for (const stem of ['Keep', 'Old']) {
      fs.writeFileSync(hostExePath(out, stem), 'x')
      writeHostSources(out, stem)
    }
    fs.writeFileSync(path.join(out, 'memo.txt'), 'x')
    removeStaleHosts(out, ['keep'])
    expect(fs.existsSync(hostExePath(out, 'Keep'))).toBe(true)
    expect(fs.existsSync(path.join(out, 'src', 'Keep'))).toBe(true)
    expect(fs.existsSync(hostExePath(out, 'Old'))).toBe(false)
    expect(fs.existsSync(path.join(out, 'src', 'Old'))).toBe(false)
    expect(fs.existsSync(path.join(out, 'memo.txt'))).toBe(true)
    // フォルダがまだなくても失敗しない
    expect(() => removeStaleHosts(path.join(out, 'none'), [])).not.toThrow()
  })
})

const suite = hasGcc ? describe : describe.skip
if (!hasGcc) console.warn(`gcc（${gcc}）が見つからないため、デバイスホストのテストを飛ばします`)

suite('デバイスホスト', () => {
  it('ライブラリ付きのノードが複数あっても、並行のビルドが失敗しない（#89）', async () => {
    // 修正前は、共有のソースを書き直し合うため、何回かに1回 main のないソースをコンパイルして失敗していた
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'testro2-parallel-'))
    const lib = library('echo', 'a')
    for (let round = 0; round < 3; round++) {
      const builds = Array.from({ length: 4 }, (_, i) =>
        buildDeviceHost({ gcc, outDir, fileStem: `n${i}`, nodeName: `Node${i}`, libraryPath: lib }))
      const results = await Promise.allSettled(builds)
      expect(results.filter(r => r.status === 'rejected').map(r => String((r as PromiseRejectedResult).reason).slice(0, 200))).toEqual([])
    }
  }, 120_000)

  for (const kind of ['a', 'dll'] as const) {
    it(`.${kind} をリンクして起動し、on_receive の応答を受け取れる。QUIT で正常終了する`, async () => {
      const host = await startHost(library('echo', kind))
      const result = await host.receive(0, 'Ext', bytes('hello'))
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
      expect([...(await host.receive(0, 'Ext', data)).resp]).toEqual([...data])
      expect((await host.receive(0, 'Ext', new Uint8Array())).ret).toBe(0)
    } finally {
      await host.quit()
    }
  })

  it('ユーザーのコードの printf はやり取りを壊さず、出力として受け取れる', async () => {
    const host = await startHost(library('misbehave', 'a'))
    const lines: string[] = []
    host.on('output', l => lines.push(l))
    try {
      const result = await host.receive(0, 'Ext', bytes('hi'))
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
      expect((await host.receive(0, 'Ext', bytes('error'))).ret).toBe(-3)
    } finally {
      await host.quit()
    }
  })

  it('quit は、時間内に自分で終了したら true、強制終了したら false を返す（#70）', async () => {
    const quick = await startHost(library('echo', 'a'))
    expect(await quick.quit()).toBe(true)
    // 400ms かかるタイマーの処理中に、100ms で打ち切る
    const slow = await startHost(library('slow', 'a'))
    await slow.init(0)
    const busy = slow.timer(100, 1).catch(() => 'killed')
    await new Promise(r => setTimeout(r, 50))
    expect(await slow.quit(100)).toBe(false)
    expect(await busy).toBe('killed')
  })

  it('ライブラリの中でクラッシュしても testro2 は落ちず、エラーになる。以後の呼び出しもエラー', async () => {
    const host = await startHost(library('misbehave', 'a'))
    const exited = new Promise<{ expected: boolean }>(r => host.once('exit', e => r(e)))

    await expect(host.receive(0, 'Ext', bytes('crash'))).rejects.toThrow(/ライブラリのプロセスが終了しました/)
    expect((await exited).expected).toBe(false)
    expect(host.running).toBe(false)
    await expect(host.receive(0, 'Ext', bytes('hi'))).rejects.toThrow(/終了しています/)
  })

  it('同じライブラリを2台で使っても、static 変数は台ごとに独立している', async () => {
    const lib = library('counter', 'a')
    const a = await startHost(lib)
    const b = await startHost(lib)
    try {
      const call = async (h: DeviceHost) => text((await h.receive(0, 'Ext', bytes('x'))).resp)
      expect(await call(a)).toBe('Ext:1')
      expect(await call(a)).toBe('Ext:2')
      expect(await call(b)).toBe('Ext:1')
      expect(await call(a)).toBe('Ext:3')
    } finally {
      await Promise.all([a.quit(), b.quit()])
    }
  })

  it('ビルドの失敗は原因が分かるエラーになる', async () => {
    const base = { gcc, outDir: buildDir, fileStem: 'err', nodeName: 'ECU' }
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

  it('デバイスホストのプロセス ID と実行ファイルのパスを、イベントと通信ログに出す（#68）', async () => {
    const { config: cfg } = config(library('echo', 'a'))
    const { sim, events } = newSim()
    const { logFile } = await sim.start(cfg)
    const host = events.find((e): e is Extract<SimEvent, { type: 'host' }> => e.type === 'host')
    if (!host) throw new Error('host イベントがありません')
    try {
      expect(host).toMatchObject({ type: 'host', nodeId: cfg.nodes[1].id, vt: 0 })
      expect(host.pid).toBeGreaterThan(0)
      expect(path.basename(host.exe)).toMatch(/^host-Echo(\.exe)?$/)
      expect(fs.existsSync(host.exe)).toBe(true)
      // その PID のプロセスが動いている（シグナル 0 は存在の確認だけ）
      expect(() => process.kill(host.pid, 0)).not.toThrow()
    } finally {
      await sim.stop()
    }
    const lines = fs.readFileSync(logFile!, 'utf8').trim().split('\n').map(l => JSON.parse(l))
    expect(lines.filter(l => l.type === 'host')).toEqual([{ vt: 0, type: 'host', node: 'Echo', pid: host.pid, exe: host.exe }])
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

  describe('シナリオの実行（#23）', () => {
    const scenario = (cfg: SimConfig, expected: string) => validateScenario({
      version: 1, id: 'id-echo', name: 'echo', req: [],
      when: [{ send: { from: 'Ext', to: 'Echo', text: 'PING' } }],
      then: [{ expect: { from: 'Echo', to: 'Ext', text: expected } }],
    }, cfg).scenario!

    it('ライブラリが応答するシナリオは成功し、期待値を変えると失敗して実際の値が残る', async () => {
      const { config: cfg } = config(library('echo', 'dll'))
      const { sim } = newSim()

      const ok = await sim.runScenario(cfg, scenario(cfg, 'PING'), 'echo.yaml')
      expect(ok.outcome).toBe('passed')
      expect(ok.steps.map(s => s.status)).toEqual(['passed', 'passed'])

      // 2回目もビルドし直して動く（前回のデバイスホストは止まっている）
      const ng = await sim.runScenario(cfg, scenario(cfg, 'PONG'), 'echo.yaml')
      expect(ng.outcome).toBe('failed')
      expect(ng.steps[1].expected).toBe('Echo → Ext text "PONG"')
      expect(ng.steps[1].actual?.map(m => text(Uint8Array.from(m.bytes)))).toEqual(['PING'])
      expect(sim.scenarioRunning).toBe(false)
    })

    it('ビルドに失敗したら「エラー」', async () => {
      const { config: cfg } = config(path.join(work, 'missing.dll'))
      const { sim } = newSim()
      const result = await sim.runScenario(cfg, scenario(cfg, 'PING'), 'echo.yaml')
      expect(result.outcome).toBe('error')
      expect(result.error).toMatch(/「Echo」のライブラリが見つかりません/)
      expect(sim.scenarioRunning).toBe(false)
    })
  })
})

suite('周期送信・タイマー（#33）', () => {
  /** 外部の Ext・Other と、ライブラリを紐付けたテスト対象の Dev。Dev からは Ext・Other へ、Ext からは Dev へつなぐ */
  const config = (lib: string): SimConfig => {
    const ext = createDeviceNode({ name: 'Ext', x: 0, y: 0, color: 'primary', role: 'external' })
    const other = createDeviceNode({ name: 'Other', x: 0, y: 0, color: 'primary', role: 'external' })
    const dev = createDeviceNode({ name: 'Dev', x: 0, y: 0, color: 'accent', role: 'target', device: { library: { path: lib } } })
    return JSON.parse(JSON.stringify({
      nodes: [ext, other, dev],
      connections: [createConnection(ext.id, dev.id), createConnection(dev.id, other.id)],
    }))
  }

  it('カバレッジ（#70）：--coverage でビルドした .a を2つのノードで使っても、.gcda に両方の実行分が足し合わされる', async () => {
    const covDir = fs.mkdtempSync(path.join(os.tmpdir(), 'testro2-cov-'))
    const src = path.join(here, 'fixtures', 'echo.c')
    const obj = path.join(covDir, 'echo.o')
    execFileSync(gcc, ['-c', '-g', '-O0', '--coverage', `-I${here}`, '-o', obj, src])
    const lib = path.join(covDir, 'libecho.a')
    execFileSync(ar, ['rcs', lib, obj])

    const ext = createDeviceNode({ name: 'Ext', x: 0, y: 0, color: 'primary', role: 'external' })
    const a = createDeviceNode({ name: 'A', x: 0, y: 0, color: 'accent', role: 'target', device: { library: { path: lib } } })
    const b = createDeviceNode({ name: 'B', x: 0, y: 0, color: 'accent', role: 'target', device: { library: { path: lib } } })
    const cfg: SimConfig = JSON.parse(JSON.stringify({ nodes: [ext, a, b], connections: [createConnection(ext.id, a.id), createConnection(ext.id, b.id)] }))
    const warnings: string[] = []
    const libs = await startLibraryNodes(cfg, { gcc, buildDir: fs.mkdtempSync(path.join(os.tmpdir(), 'testro2-covb-')), coverage: true },
      () => {}, () => {}, (_, m) => warnings.push(m))
    const engine = new VirtualEngine(cfg, libs.behaviors)
    try {
      engine.inject(ext.id, a.id, bytes('to-a'))
      engine.inject(ext.id, b.id, bytes('to-b'))
      await engine.runUntil(100)
    } finally {
      await libs.stop()
    }
    expect(warnings).toEqual([])
    expect(fs.existsSync(path.join(covDir, 'echo.gcda'))).toBe(true)
    // gcov で、on_receive の memcpy の行が2回（A と B の分）実行されたことを確かめる
    const gcov = path.isAbsolute(gcc) ? path.join(path.dirname(gcc), `gcov${exe}`) : 'gcov'
    const report = execFileSync(gcov, ['-t', '-o', covDir, src], { cwd: covDir, encoding: 'utf8' })
    expect(report.split('\n').find(l => l.includes('memcpy('))).toMatch(/^\s*2\*?:/)
  }, 60_000)

  it('カバレッジがオンでも、--coverage なしのライブラリは今どおり動く（#70）', async () => {
    const cfg = config(library('echo', 'a'))
    const libs = await startLibraryNodes(cfg, { gcc, buildDir, coverage: true }, () => {})
    expect(libs.count).toBe(1)
    await libs.stop()
  }, 60_000)

  it('「起動時にデバッガを待つ」は画面からの実行だけ。使わない設定（コマンドライン）では待たずに動く（#69）', async () => {
    const cfg = config(library('echo', 'a'))
    cfg.nodes[2].device.library!.waitDebugger = true
    const started: string[] = []
    // allowWaitDebugger なし（コマンドラインと同じ）：待たずに起動し、waiting なしで1回だけ知らせる
    const libs = await startLibraryNodes(cfg, { gcc, buildDir }, () => {}, (_, pid, __, waiting) => started.push(`${pid > 0} ${waiting}`))
    await libs.stop()
    expect(started).toEqual(['true false'])
  }, 60_000)

  // gdb で実際にアタッチして確かめる（Linux。Windows の CI には gdb がないので飛ばす）
  const hasGdb = process.platform !== 'win32' && spawnSync('gdb', ['--version']).status === 0
  ;(hasGdb ? it : it.skip)('デバッガを待つノードは、gdb がアタッチして continue するまで動き始めない（#69）', async () => {
    const cfg = config(library('echo', 'a'))
    cfg.nodes[2].device.library!.waitDebugger = true
    const started: { pid: number; waiting: boolean }[] = []
    let gdb: ReturnType<typeof spawn> | null = null
    const starting = startLibraryNodes(cfg, { gcc, buildDir, allowWaitDebugger: true }, () => {}, (_, pid, __, waiting) => {
      started.push({ pid, waiting })
    })
    // プロセスはできて PID は先に知らされるが、起動はまだ終わらない（READY を返さずに待っている）
    await new Promise(r => setTimeout(r, 1500))
    expect(started).toHaveLength(1)
    expect(started[0].waiting).toBe(true)
    const pending = await Promise.race([starting.then(() => 'started'), new Promise(r => setTimeout(() => r('waiting'), 300))])
    expect(pending).toBe('waiting')

    // gdb でアタッチして continue すると動き始める
    gdb = spawn('gdb', ['-q', '-batch', '-p', String(started[0].pid), '-ex', 'continue'], { stdio: 'ignore' })
    const libs = await starting
    try {
      expect(started).toEqual([{ pid: started[0].pid, waiting: true }, { pid: started[0].pid, waiting: false }])
    } finally {
      await libs.stop()
      gdb.kill()
    }
  }, 60_000)

  it('デバッガを待つのは上限まで。アタッチされなければ、分かるメッセージで起動に失敗する（#104）', async () => {
    const cfg = config(library('echo', 'a'))
    cfg.nodes[2].device.library!.waitDebugger = true
    const waiting: boolean[] = []
    await expect(startLibraryNodes(cfg, { gcc, buildDir, allowWaitDebugger: true, debuggerWaitTimeoutMs: 800 }, () => {},
      (_, __, ___, w) => waiting.push(w)))
      .rejects.toThrow(/「Dev」のライブラリを起動できませんでした: 800ms 以内にデバッガがアタッチされませんでした/)
    // PID は先に知らされている（アタッチ待ち）
    expect(waiting).toEqual([true])
  }, 60_000)

  it('ホストは、環境変数で頼まれたときだけデバッガを待つ（#69）', async () => {
    const exePath = await buildDeviceHost({ gcc, outDir: buildDir, fileStem: 'wait', nodeName: 'Wait', libraryPath: library('echo', 'a') })
    // 待つ設定：起動の上限を短くすると、READY が来ずに失敗する
    await expect(DeviceHost.start(exePath, { env: { ...process.env, [WAIT_DEBUGGER_ENV]: '1' }, startTimeoutMs: 500 }))
      .rejects.toThrow(/起動しませんでした/)
    // 待たない設定（0）は、すぐ起動する
    const host = await DeviceHost.start(exePath, { env: { ...process.env, [WAIT_DEBUGGER_ENV]: '0' }, startTimeoutMs: 5000 })
    await host.quit()
  }, 60_000)

  it('実行ファイルはノード名で名付け、名前を変えたら古いものは消す（#67）', async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'testro2-named-'))
    const cfg = config(library('echo', 'a'))
    const libs = await startLibraryNodes(cfg, { gcc, buildDir: outDir }, () => {})
    await libs.stop()
    expect(fs.existsSync(hostExePath(outDir, 'Dev'))).toBe(true)
    expect(fs.existsSync(path.join(outDir, 'src', 'Dev', 'testro2_host.c'))).toBe(true)

    cfg.nodes[2].name = 'Dev2'
    const again = await startLibraryNodes(cfg, { gcc, buildDir: outDir }, () => {})
    await again.stop()
    expect(fs.existsSync(hostExePath(outDir, 'Dev2'))).toBe(true)
    expect(fs.existsSync(hostExePath(outDir, 'Dev'))).toBe(false)
    expect(fs.existsSync(path.join(outDir, 'src', 'Dev'))).toBe(false)
  }, 60_000)

  /** ライブラリを起動して仮想時間のエンジンで動かす（実時間を待たない）。結果は「vt 種類 送信元->送信先 内容」 */
  const runVirtual = async (lib: string, until: number, inject?: (engine: VirtualEngine, cfg: SimConfig) => Promise<void>) => {
    const cfg = config(lib)
    const names = Object.fromEntries(cfg.nodes.map(n => [n.id, n.name]))
    const trace: string[] = []
    const libs = await startLibraryNodes(cfg, { gcc, buildDir }, (nodeId, line) => trace.push(`out ${names[nodeId]}: ${line}`))
    const engine = new VirtualEngine(cfg, libs.behaviors)
    const events: SimEvent[] = []
    engine.on('event', e => {
      events.push(e)
      if (e.type === 'sent') trace.push(`${e.vt} sent ${names[e.from]}->${names[e.to]} ${text(e.bytes)}`)
      if (e.type === 'error') trace.push(`${e.vt} error ${e.message}`)
    })
    try {
      if (inject) await inject(engine, cfg)
      await engine.runUntil(until)
    } finally {
      await libs.stop()
    }
    return { trace, events, cfg }
  }

  it('周期送信するライブラリが、仮想時間に沿って送信する（実時間は待たない）', async () => {
    const started = performance.now()
    const { trace } = await runVirtual(library('periodic', 'a'), 60_000) // 仮想時間 60 秒
    const elapsed = performance.now() - started

    const sends = trace.filter(l => l.includes(' sent '))
    expect(sends).toHaveLength(600)
    expect(sends.slice(0, 3)).toEqual(['100 sent Dev->Ext tick 1', '200 sent Dev->Ext tick 2', '300 sent Dev->Ext tick 3'])
    expect(sends[599]).toBe('60000 sent Dev->Ext tick 600')
    expect(elapsed).toBeLessThan(30_000)
  })

  it('周期送信が通信ログに仮想時間（vt）で記録され、2回実行してもログが一致する', async () => {
    const runWithLog = async () => {
      const cfg = config(library('periodic', 'dll'))
      const libs = await startLibraryNodes(cfg, { gcc, buildDir }, () => {})
      const engine = new VirtualEngine(cfg, libs.behaviors)
      const log = new LogWriter(path.join(work, 'vlogs'), cfg, Date.now(), { virtualTime: true })
      engine.on('event', e => log.event(e))
      await engine.runUntil(1000)
      await libs.stop()
      log.close(Date.now(), engine.now)
      return fs.readFileSync(log.filePath, 'utf8').trim().split('\n')
    }
    const a = await runWithLog()
    const b = await runWithLog()
    const sent = a.map(l => JSON.parse(l)).filter(l => l.type === 'sent')
    expect(sent.map(l => `${l.vt} ${l.from}->${l.to} ${Buffer.from(l.hex.replace(/ /g, ''), 'hex').toString()}`))
      .toEqual(Array.from({ length: 10 }, (_, i) => `${(i + 1) * 100} Dev->Ext tick ${i + 1}`))
    // ノードID はどちらも同じ構成なので異なる。ID を除いて比べる
    const strip = (lines: string[]) => lines.slice(1).map(l => l.replace(/"connectionId":"[^"]*",?/, ''))
    expect(strip(b)).toEqual(strip(a))
  })

  it('受信の中でタイマーを止められる（testro2_cancel）', async () => {
    const { trace } = await runVirtual(library('periodic', 'a'), 1000, async (engine, cfg) => {
      await engine.runUntil(350)
      engine.inject(cfg.nodes[0].id, cfg.nodes[2].id, bytes('stop'))
    })
    const ticks = trace.filter(l => l.includes('sent Dev->Ext tick'))
    expect(ticks).toEqual(['100 sent Dev->Ext tick 1', '200 sent Dev->Ext tick 2', '300 sent Dev->Ext tick 3'])
  })

  it('送信は呼んだ順、応答はその後。after(0) は同じ時刻の後で、after(50) は 50ms 後に呼ばれ、testro2_now は仮想時間を返す', async () => {
    const { trace } = await runVirtual(library('order', 'a'), 1000, async (engine, cfg) => {
      await engine.runUntil(200)
      engine.inject(cfg.nodes[0].id, cfg.nodes[2].id, bytes('go'))
    })
    // 送信の順番（ライブラリの出力は標準エラーで別に届くので、送信とは分けて確かめる）
    expect(trace.filter(l => l.includes(' sent '))).toEqual([
      '200 sent Ext->Dev go',
      '200 sent Dev->Other notify',
      '200 sent Dev->Ext resp',
      '200 sent Dev->Ext soon',
      '250 sent Dev->Ext later',
    ])
    expect(trace.filter(l => l.startsWith('out'))).toEqual([
      'out Dev: receive from Ext at 200',
      'out Dev: soon at 200',
      'out Dev: later at 250',
    ])
  })

  it('存在しないあて先への送信はエラーになり、ほかの送信は行われる', async () => {
    const { trace } = await runVirtual(library('badsend', 'a'), 10)
    expect(trace).toContain('0 error あて先「Nobody」というノードがありません')
    expect(trace).toContain('0 sent Dev->Ext y')
  })

  it('testro2_init がないライブラリもビルドでき、動く', async () => {
    const { trace } = await runVirtual(library('echo', 'dll'), 100, async (engine, cfg) => {
      engine.inject(cfg.nodes[0].id, cfg.nodes[2].id, bytes('hi'))
    })
    expect(trace).toEqual(['0 sent Ext->Dev hi', '0 sent Dev->Ext hi'])
  })

  it('ライブラリの処理が終わるまで（gdb でブレーク中など）仮想時間は進まず、終わったあとも一気には進まない', async () => {
    const cfg = config(library('slow', 'a'))
    const lines: { line: string; at: number }[] = []
    const libs = await startLibraryNodes(cfg, { gcc, buildDir }, (_, line) => lines.push({ line, at: performance.now() }))
    const runner = new VirtualRunner()
    const waitFor = async (check: () => boolean) => {
      const start = Date.now()
      while (!check()) {
        if (Date.now() - start > 5000) throw new Error('待ち時間を超えました')
        await new Promise(r => setTimeout(r, 5))
      }
    }
    try {
      await runner.start(cfg, libs.behaviors)
      // 仮想時間 100ms のタイマーで、ライブラリが実時間 400ms 止まる
      await waitFor(() => lines.some(l => l.line.startsWith('tick start')))
      await new Promise(r => setTimeout(r, 200))
      expect(runner.now).toBe(100) // 止まっている間は進まない

      await waitFor(() => lines.some(l => l.line === 'tick end'))
      await new Promise(r => setTimeout(r, 100))
      // 止まっていた 400ms 分は飛ばさない（飛ばしていれば 500 を超える）
      expect(runner.now).toBeLessThan(400)
      expect(runner.now).toBeGreaterThan(100)
    } finally {
      await runner.stop()
      await libs.stop()
    }
  })
})
