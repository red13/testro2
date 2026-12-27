import fs from 'node:fs'
import path from 'node:path'
import {
  OUTCOME_LABEL,
  formatBytes,
  errorsOf,
  formatIssue,
  type Scenario,
  type ScenarioIssue,
  type ScenarioRunResult,
} from '../../src/shared/scenario'
import type { Architecture } from '../../src/shared/model'
import { parseProjectFile, resolveLibraryPaths } from '../project/store'
import { listScenarios, parseScenarioText, readScenario, scenarioDir } from '../project/scenarios'
import { loadInterfaces } from '../project/interfaces'
import type { InterfaceLoad } from '../../src/shared/interfaces'
import { pruneResults, resultsDir, saveResult } from '../project/results'
import { toJUnitXml } from './junit'

// コマンドラインからのシナリオ実行（#74）。
//
//   testro2 run <プロジェクトファイル> [--scenario <ファイル名>]... [--junit <出力ファイル>]
//
// プロジェクトのシナリオ（scenarios/）を1つずつ順に実行し、結果を標準出力と results/ に出して、
// 終了コードで合否を返す。画面での実行と同じ処理（createSimHandlers().runScenario）を使う。
// Electron に依存しないので、単体でテストできる。

/** 終了コード */
export const EXIT = {
  /** すべて成功 */
  passed: 0,
  /** 失敗したシナリオがある */
  failed: 1,
  /** 失敗はないが、前提エラー（given の失敗）のシナリオがある */
  precondition: 2,
  /** 実行できなかった（引数・プロジェクトの誤り、シナリオの書き方の誤り、ビルドの失敗など） */
  error: 3,
} as const

export const USAGE = [
  '使い方: testro2 run <プロジェクトファイル> [--scenario <シナリオのファイル名>]... [--junit <出力ファイル>]',
  '',
  '  プロジェクトの scenarios/ のシナリオを順に実行し、結果を表示して results/ に保存します。',
  '  --scenario を省略すると、すべてのシナリオを実行します（複数指定できます）。',
  '  --junit を付けると、結果を JUnit XML でも出力します（CI のテスト結果の表示用）。',
  '',
  '終了コード: 0 = すべて成功 / 1 = 失敗あり / 2 = 前提エラーあり（失敗はなし） / 3 = 実行できなかったものがある',
].join('\n')

export type RunArgs = { project: string; scenarios: string[]; junit?: string }

/** run の後ろの引数を読む。誤りなら理由を投げる */
export const parseRunArgs = (args: string[]): RunArgs => {
  let project: string | undefined
  let junit: string | undefined
  const scenarios: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--scenario' || a === '-s') {
      const v = args[++i]
      if (!v) throw new Error(`${a} の後ろにシナリオのファイル名を書いてください`)
      scenarios.push(v)
    } else if (a.startsWith('--scenario=')) {
      scenarios.push(a.slice('--scenario='.length))
    } else if (a === '--junit' || a.startsWith('--junit=')) {
      const v = a === '--junit' ? args[++i] : a.slice('--junit='.length)
      if (!v) throw new Error('--junit の後ろに出力するファイルを書いてください')
      junit = v
    } else if (a.startsWith('-')) {
      throw new Error(`知らないオプションです: ${a}`)
    } else if (project === undefined) {
      project = a
    } else {
      throw new Error(`プロジェクトファイルは1つだけ指定してください（${project} と ${a}）`)
    }
  }
  if (!project) throw new Error('プロジェクトファイルを指定してください')
  return { project, scenarios, ...(junit ? { junit } : {}) }
}

/** シナリオ1つ分の結果。実行できたら result、書き方の誤りなどで実行できなければ error */
export type CliEntry = { file: string; result?: ScenarioRunResult; error?: string }

/** シナリオの結果から終了コードを決める（3 → 1 → 2 の順に優先） */
export const exitCodeOf = (entries: CliEntry[]): number => {
  const outcomes = entries.map(e => (e.result && !e.error ? e.result.outcome : 'error'))
  if (outcomes.length === 0 || outcomes.some(o => o !== 'passed' && o !== 'failed' && o !== 'precondition')) return EXIT.error
  if (outcomes.includes('failed')) return EXIT.failed
  if (outcomes.includes('precondition')) return EXIT.precondition
  return EXIT.passed
}

export type CliOutput = { out: (line: string) => void; err: (line: string) => void }

/** シナリオを実行する部分（画面と同じ処理。createSimHandlers().runScenario） */
export type ScenarioExecutor = {
  runScenario(config: Architecture, scenario: Scenario, file: string): Promise<ScenarioRunResult>
}

export type RunCommandOptions = {
  sim: ScenarioExecutor
  io: CliOutput
  /** 相対パスの基準（既定は process.cwd()） */
  cwd?: string
  /** シナリオごとに残す結果の数（Settings の値。0 は無制限。既定 100）（#84） */
  historyLimit?: number
}

const STATUS_MARK: Record<string, string> = { passed: '✓', failed: '✗', precondition: '!', error: '✗', cancelled: '–', running: '…' }

/** 1つのシナリオの結果を、人が読める形にする */
export const formatEntry = (entry: CliEntry): string[] => {
  const r = entry.result
  if (!r || entry.error) return [`✗ エラー  ${entry.file}`, ...(entry.error ?? '').split('\n').map(l => `    ${l}`)]
  const lines = [`${STATUS_MARK[r.outcome] ?? '?'} ${OUTCOME_LABEL[r.outcome]}  ${r.file}  ${r.name}（仮想時間 ${r.vt}ms）`]
  if (r.error) lines.push(...r.error.split('\n').map(l => `    ${l}`))
  for (const s of r.steps.filter(s => s.status === 'failed')) {
    lines.push(`    ${s.section} の ${s.index + 1} 番目: ${s.label}`)
    if (s.message) lines.push(`      ${s.message}`)
    if (s.expected !== undefined) lines.push(`      期待値  : ${s.expected}`)
    if (s.actual !== undefined) {
      if (s.actual.length === 0) lines.push('      実際の値: （該当する受信なし）')
      for (const [i, m] of s.actual.entries()) {
        lines.push(`      ${i === 0 ? '実際の値' : '        '}: ${m.vt}ms ${m.from} → ${m.to} ${formatBytes(m.bytes)}`)
        for (const d of m.diff ?? []) lines.push(`                ${d}`)
      }
    }
  }
  return lines
}

/** 件数のまとめ */
export const formatSummary = (entries: CliEntry[]): string => {
  const count = (o: string) => entries.filter(e => (e.result && !e.error ? e.result.outcome : 'error') === o).length
  const errors = entries.length - count('passed') - count('failed') - count('precondition')
  return `成功 ${count('passed')} / 失敗 ${count('failed')} / 前提エラー ${count('precondition')} / 実行できなかった ${errors}（合計 ${entries.length}）`
}

/**
 * run コマンドを実行して、終了コードと各シナリオの結果を返す。
 * 結果は1つずつ io に出し、プロジェクトの results/ に保存する（画面での実行と同じ）
 */
export const runCommand = async (args: string[], options: RunCommandOptions): Promise<{ code: number; entries: CliEntry[] }> => {
  const { io, sim } = options
  let parsed: RunArgs
  try {
    parsed = parseRunArgs(args)
  } catch (err) {
    io.err(`エラー: ${(err as Error).message}`)
    io.err(USAGE)
    return { code: EXIT.error, entries: [] }
  }

  const projectFile = path.resolve(options.cwd ?? process.cwd(), parsed.project)
  let architecture: Architecture
  try {
    // ライブラリの相対パスは、プロジェクトファイルのフォルダから数える
    architecture = resolveLibraryPaths(parseProjectFile(fs.readFileSync(projectFile, 'utf8')), projectFile)
  } catch (err) {
    const e = err as NodeJS.ErrnoException
    io.err(e.code === 'ENOENT'
      ? `エラー: プロジェクトファイルが見つかりません: ${projectFile}`
      : `エラー: プロジェクトファイルを読み込めません: ${projectFile}\n${e.message}`)
    return { code: EXIT.error, entries: [] }
  }

  const dir = scenarioDir(projectFile)
  // インタフェースの定義（#123）。シナリオの検証に使う（流れたデータの確認は、実行の処理（sim）が行う）
  const interfaces = loadInterfaces(projectFile)
  const summaries = listScenarios(dir, architecture, interfaces)
  const known = new Set(summaries.map(s => s.file))
  const targets = parsed.scenarios.length > 0 ? parsed.scenarios : summaries.map(s => s.file)
  if (targets.length === 0) {
    io.err(`エラー: シナリオがありません（${dir}）`)
    return { code: EXIT.error, entries: [] }
  }

  io.out(`testro2: ${projectFile} のシナリオを ${targets.length} 件実行します`)
  const entries: CliEntry[] = []
  const resultDir = resultsDir(projectFile)
  for (const file of targets) {
    const entry = await runOne(file, known.has(file), dir, resultDir, architecture, interfaces, sim, options.historyLimit)
    entries.push(entry)
    for (const line of formatEntry(entry)) io.out(line)
  }
  io.out('')
  io.out(formatSummary(entries))
  let code = exitCodeOf(entries)
  // JUnit XML（#41）。書き出せなければ、頼まれた出力ができなかったので「実行できなかった」にする
  if (parsed.junit) {
    const junitFile = path.resolve(options.cwd ?? process.cwd(), parsed.junit)
    try {
      fs.mkdirSync(path.dirname(junitFile), { recursive: true })
      fs.writeFileSync(junitFile, toJUnitXml(entries))
      io.out(`JUnit XML: ${junitFile}`)
    } catch (err) {
      io.err(`エラー: JUnit XML を書き出せませんでした: ${junitFile}\n${(err as Error).message}`)
      code = EXIT.error
    }
  }
  return { code, entries }
}

const runOne = async (file: string, exists: boolean, dir: string, resultDir: string, architecture: Architecture,
  interfaces: InterfaceLoad | null, sim: ScenarioExecutor, historyLimit?: number): Promise<CliEntry> => {
  if (!exists) return { file, error: `シナリオが見つかりません: ${path.join(dir, file)}` }
  let source: string
  let issues: ScenarioIssue[]
  let scenario: Scenario | null
  try {
    source = readScenario(dir, file)
    ;({ scenario, issues } = parseScenarioText(source, architecture, interfaces))
  } catch (err) {
    return { file, error: `シナリオを読み込めません: ${(err as Error).message}` }
  }
  if (!scenario) return { file, error: `シナリオに誤りがあるため実行できません\n${errorsOf(issues).map(formatIssue).join('\n')}` }

  let result: ScenarioRunResult
  try {
    result = { ...(await sim.runScenario(architecture, scenario, file)), source }
  } catch (err) {
    return { file, error: (err as Error).message }
  }
  // 画面での実行と同じく、結果を results/ に残す（#38・#24）
  try {
    result = { ...result, resultFile: saveResult(resultDir, result) }
    pruneResults(resultDir, result.id, historyLimit)
  } catch (err) {
    return { file, result, error: `結果を保存できませんでした: ${(err as Error).message}` }
  }
  return { file, result }
}

/** process.argv から、コマンドの部分（run とその引数）を取り出す。run で始まらなければ null */
export const cliArgsOf = (argv: string[], packaged: boolean): string[] | null => {
  // 配布版は [testro2.exe, ...]、開発中は [electron, <アプリのフォルダ>, ...]。
  // その前後に Chromium・Electron のスイッチ（--no-sandbox など）が入ることがあるので読み飛ばす
  let i = 1
  const skipSwitches = () => {
    while (i < argv.length && argv[i].startsWith('-')) i++
  }
  skipSwitches()
  if (!packaged) {
    i++
    skipSwitches()
  }
  return argv[i] === 'run' ? argv.slice(i + 1) : null
}
