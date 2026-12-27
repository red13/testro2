import { describe, it, expect, beforeEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EXIT, cliArgsOf, exitCodeOf, parseRunArgs, runCommand, type CliEntry } from './run'
import { createSimHandlers } from '../sim/handlers'
import { serializeProject } from '../project/store'
import { resultHistory } from '../project/results'
import { createConnection, createDeviceNode, type Architecture } from '../../src/shared/model'
import type { ScenarioRunResult } from '../../src/shared/scenario'

// コマンドラインからのシナリオ実行（#74）。画面と同じ実行の処理（createSimHandlers）で、実際にシナリオを動かす

/** ctrl（外部）— gw（テスト対象。ライブラリなしなので何も返さない） */
const architecture = (): Architecture => {
  const ctrl = createDeviceNode({ name: 'ctrl', x: 0, y: 0, role: 'external' })
  const gw = createDeviceNode({ name: 'gw', x: 0, y: 0, role: 'target' })
  return { nodes: [ctrl, gw], connections: [createConnection(ctrl.id, gw.id)] }
}

const yaml = (name: string, body: string) => `version: 1\nid: id-${name}\nname: ${name}\nreq: []\n${body}`
const SCENARIOS: Record<string, string> = {
  // gw は何も返さないので、「来ないこと」は成功する
  'ok.yaml': yaml('ok', 'when:\n  - send: { from: ctrl, to: gw, text: "PING" }\nthen:\n  - expect_none: { to: ctrl }\n'),
  // 返事を期待すると失敗する
  'ng.yaml': yaml('ng', 'when:\n  - send: { from: ctrl, to: gw, text: "PING" }\nthen:\n  - expect: { from: gw, to: ctrl, text: "PONG" }\n'),
  // given で失敗すると前提エラー
  'pre.yaml': yaml('pre', 'given:\n  - expect: { to: ctrl }\nwhen:\n  - send: { from: ctrl, to: gw, text: "PING" }\nthen:\n  - expect_none: { to: ctrl }\n'),
  // 書き方の誤り（存在しないノード）
  'bad.yaml': yaml('bad', 'when:\n  - send: { from: nobody, to: gw, text: "PING" }\nthen:\n  - expect_none: { to: ctrl }\n'),
}

let dir: string
let projectFile: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'testro2-cli-'))
  projectFile = path.join(dir, 'system.testro.json')
  fs.writeFileSync(projectFile, serializeProject(architecture()))
  fs.mkdirSync(path.join(dir, 'scenarios'))
  for (const [file, text] of Object.entries(SCENARIOS)) fs.writeFileSync(path.join(dir, 'scenarios', file), text)
})

const run = async (args: string[], historyLimit?: number) => {
  const out: string[] = []
  const err: string[] = []
  const sim = createSimHandlers(() => {}, { logDir: () => null })
  const { code, entries } = await runCommand(args, { sim, io: { out: l => out.push(l), err: l => err.push(l) }, cwd: dir, historyLimit })
  return { code, entries, out: out.join('\n'), err: err.join('\n') }
}
const only = (...files: string[]) => ['system.testro.json', ...files.flatMap(f => ['--scenario', f])]

describe('runCommand（testro2 run）', () => {
  it('すべて成功なら終了コード 0。結果を標準出力と results/ に出す', async () => {
    const { code, out, entries } = await run(only('ok.yaml'))
    expect(code).toBe(EXIT.passed)
    expect(out).toMatch(/✓ 成功\s+ok\.yaml\s+ok（仮想時間 1000ms）/)
    expect(out).toMatch(/成功 1 \/ 失敗 0 \/ 前提エラー 0 \/ 実行できなかった 0（合計 1）/)
    // 画面での実行と同じく results/ に保存し、実行したときのシナリオの内容も残す
    const history = resultHistory(path.join(dir, 'results'), 'id-ok')
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({ outcome: 'passed', source: SCENARIOS['ok.yaml'] })
    expect(entries[0].result?.resultFile).toBe(history[0].resultFile)
  })

  it('失敗があれば 1。失敗したステップと期待値・実際の値を出す', async () => {
    const { code, out } = await run(only('ok.yaml', 'ng.yaml'))
    expect(code).toBe(EXIT.failed)
    expect(out).toMatch(/✗ 失敗\s+ng\.yaml/)
    expect(out).toMatch(/then の 1 番目: expect gw → ctrl text "PONG"/)
    expect(out).toMatch(/期待値  : gw → ctrl text "PONG"/)
    expect(out).toMatch(/実際の値: （該当する受信なし）/)
  })

  it('失敗がなく前提エラーがあれば 2', async () => {
    const { code, out } = await run(only('ok.yaml', 'pre.yaml'))
    expect(code).toBe(EXIT.precondition)
    expect(out).toMatch(/! 前提エラー\s*pre\.yaml/)
  })

  it('書き方に誤りのあるシナリオは実行せずにエラーとして数え、3 を返す（失敗より優先）', async () => {
    const { code, out } = await run(only('ok.yaml', 'ng.yaml', 'bad.yaml'))
    expect(code).toBe(EXIT.error)
    expect(out).toMatch(/✗ エラー\s+bad\.yaml/)
    expect(out).toMatch(/when の 1 番目（send）: from: ノード「nobody」がプロジェクトにありません/)
    expect(out).toMatch(/成功 1 \/ 失敗 1 \/ 前提エラー 0 \/ 実行できなかった 1（合計 3）/)
  })

  it('--scenario を省略すると、すべてのシナリオを順に実行する', async () => {
    const { code, entries } = await run(['system.testro.json'])
    expect(code).toBe(EXIT.error)
    expect(entries.map(e => e.file)).toEqual(['bad.yaml', 'ng.yaml', 'ok.yaml', 'pre.yaml'])
  })

  it('実行できない場合は 3：引数の誤り・プロジェクトがない・シナリオがない', async () => {
    expect((await run([])).code).toBe(EXIT.error)
    expect((await run([])).err).toMatch(/使い方: testro2 run/)
    expect((await run(['nothing.testro.json'])).err).toMatch(/プロジェクトファイルが見つかりません/)
    const missing = await run(only('nothing.yaml'))
    expect(missing.code).toBe(EXIT.error)
    expect(missing.out).toMatch(/シナリオが見つかりません/)
    fs.rmSync(path.join(dir, 'scenarios'), { recursive: true })
    const empty = await run(['system.testro.json'])
    expect(empty.code).toBe(EXIT.error)
    expect(empty.err).toMatch(/シナリオがありません/)
  })

  it('--junit で、結果を JUnit XML でも出力する（#41）', async () => {
    const { code, out } = await run([...only('ok.yaml', 'ng.yaml'), '--junit', 'reports/junit.xml'])
    expect(code).toBe(EXIT.failed)
    const file = path.join(dir, 'reports', 'junit.xml')
    expect(out).toContain(`JUnit XML: ${file}`)
    const xml = fs.readFileSync(file, 'utf8')
    expect(xml).toMatch(/<testsuites name="testro2" tests="2" failures="1" errors="0"/)
    expect(xml).toContain('<testcase classname="ok.yaml" name="ok"')
    expect(xml).toContain('<failure message="then の 1 番目: 1000ms 以内に、条件に合う受信が ctrl に届きませんでした" type="failed">')
  })

  it('JUnit XML を書き出せなければ 3', async () => {
    fs.writeFileSync(path.join(dir, 'reports'), 'ファイル')   // フォルダを作れないようにする
    const { code, err } = await run([...only('ok.yaml'), '--junit', 'reports/junit.xml'])
    expect(code).toBe(EXIT.error)
    expect(err).toMatch(/JUnit XML を書き出せませんでした/)
  })

  it('Settings の保持件数で古い結果を削除する。0 は無制限（#84）', async () => {
    const results = path.join(dir, 'results')
    for (let i = 0; i < 3; i++) await run(only('ok.yaml'), 0)
    expect(resultHistory(results, 'id-ok')).toHaveLength(3)
    // 件数を減らすと、次に保存したときに超えた分をまとめて削除する
    await run(only('ok.yaml'), 2)
    expect(resultHistory(results, 'id-ok')).toHaveLength(2)
  })

  it('テスト対象のノードをルール（モデル）で動かして、シナリオを確かめられる（#122）', async () => {
    const a = architecture()
    // ライブラリの代わりに、gw を「PING を受けたら PONG を返す」ルールで動かす
    a.nodes[1].device.stub = [{ type: 'reply', when: { text: 'PING' }, reply: { text: 'PONG' } }]
    fs.writeFileSync(projectFile, serializeProject(a))
    const { code, out } = await run(only('ng.yaml'))
    expect(code).toBe(EXIT.passed)
    expect(out).toMatch(/✓ 成功\s+ng\.yaml/)
  })

  it('TCP の構成など、実行の処理が受け付けない場合もエラーとして数える', async () => {
    const a = architecture()
    a.connections[0].transport = 'tcp'
    fs.writeFileSync(projectFile, serializeProject(a))
    const { code, out } = await run(only('ok.yaml'))
    expect(code).toBe(EXIT.error)
    expect(out).toMatch(/内部キュー方式の構成でだけ実行できます/)
  })
})

describe('引数と終了コード', () => {
  it('プロジェクトファイルと --scenario（複数可）を読む', () => {
    expect(parseRunArgs(['p.testro.json'])).toEqual({ project: 'p.testro.json', scenarios: [] })
    expect(parseRunArgs(['--scenario', 'a.yaml', 'p.testro.json', '-s', 'b.yaml', '--scenario=c.yaml']))
      .toEqual({ project: 'p.testro.json', scenarios: ['a.yaml', 'b.yaml', 'c.yaml'] })
    expect(() => parseRunArgs([])).toThrow(/プロジェクトファイルを指定/)
    expect(() => parseRunArgs(['a', 'b'])).toThrow(/1つだけ/)
    expect(() => parseRunArgs(['p', '--scenario'])).toThrow(/ファイル名を書いて/)
    expect(() => parseRunArgs(['p', '--verbose'])).toThrow(/知らないオプション/)
    expect(parseRunArgs(['p', '--junit', 'out/junit.xml'])).toEqual({ project: 'p', scenarios: [], junit: 'out/junit.xml' })
    expect(parseRunArgs(['p', '--junit=r.xml']).junit).toBe('r.xml')
    expect(() => parseRunArgs(['p', '--junit'])).toThrow(/出力するファイル/)
  })

  it('終了コードは 3 → 1 → 2 の順に優先する', () => {
    const e = (outcome: ScenarioRunResult['outcome']): CliEntry => ({ file: 'a.yaml', result: { outcome } as ScenarioRunResult })
    expect(exitCodeOf([e('passed'), e('passed')])).toBe(0)
    expect(exitCodeOf([e('passed'), e('precondition')])).toBe(2)
    expect(exitCodeOf([e('precondition'), e('failed')])).toBe(1)
    expect(exitCodeOf([e('failed'), e('error')])).toBe(3)
    expect(exitCodeOf([e('failed'), { file: 'b.yaml', error: '誤り' }])).toBe(3)
    expect(exitCodeOf([])).toBe(3)
  })

  it('run で始まるときだけ、コマンドとして扱う（配布版と開発中で引数の位置が違う）', () => {
    expect(cliArgsOf(['testro2.exe', 'run', 'p.json'], true)).toEqual(['p.json'])
    expect(cliArgsOf(['electron', '.', 'run', 'p.json', '-s', 'a.yaml'], false)).toEqual(['p.json', '-s', 'a.yaml'])
    // Chromium・Electron のスイッチが前に入っていても読める
    expect(cliArgsOf(['electron', '--no-sandbox', '.', 'run', 'p.json'], false)).toEqual(['p.json'])
    expect(cliArgsOf(['testro2.exe', '--disable-gpu', 'run', 'p.json', '--scenario', 'a.yaml'], true)).toEqual(['p.json', '--scenario', 'a.yaml'])
    expect(cliArgsOf(['testro2.exe'], true)).toBeNull()
    expect(cliArgsOf(['testro2.exe', 'p.json'], true)).toBeNull()
  })
})
