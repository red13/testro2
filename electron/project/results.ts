import fs from 'node:fs'
import path from 'node:path'
import {
  HISTORY_LIMIT,
  RESULT_DIR_NAME,
  RESULT_FORMAT,
  RESULT_FORMAT_VERSION,
  type ScenarioResultFile,
  type ScenarioRunResult,
} from '../../src/shared/scenario'

// シナリオの実行結果のファイル（#38）。実行のたびに1ファイル（JSON）を、
// プロジェクトファイルと同じフォルダの results/ に書く。実行履歴（#24）もここから読み、
// シナリオ（id）ごとに HISTORY_LIMIT 件を超えたら古いものから削除する

export const resultsDir = (projectFile: string): string => path.join(path.dirname(projectFile), RESULT_DIR_NAME)

const pad = (n: number, width = 2) => String(n).padStart(width, '0')

/** ファイル名に使う日時（ローカル時刻。例 20261218-093015-123） */
const stamp = (epoch: number) => {
  const d = new Date(epoch)
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${pad(d.getMilliseconds(), 3)}`
}

/** 結果を保存し、保存したファイルのパスを返す。ファイル名は「日時_シナリオのファイル名.json」 */
export const saveResult = (dir: string, result: ScenarioRunResult): string => {
  fs.mkdirSync(dir, { recursive: true })
  const stem = path.basename(result.file).replace(/\.ya?ml$/i, '')
  let file = path.join(dir, `${stamp(result.startedAt)}_${stem}.json`)
  for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, `${stamp(result.startedAt)}_${stem}-${i}.json`)
  const content: ScenarioResultFile = {
    format: RESULT_FORMAT,
    version: RESULT_FORMAT_VERSION,
    ...result,
    resultFile: undefined,
  }
  delete content.resultFile
  fs.writeFileSync(file, `${JSON.stringify(content, null, 2)}\n`)
  return file
}

/** 結果ファイルを読む。testro2 の結果ファイルでなければ null */
export const readResult = (file: string): ScenarioRunResult | null => {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<ScenarioResultFile>
    if (data.format !== RESULT_FORMAT || data.version !== RESULT_FORMAT_VERSION) return null
    if (typeof data.file !== 'string' || typeof data.startedAt !== 'number' || !Array.isArray(data.steps)) return null
    const { format: _format, version: _version, ...result } = data as ScenarioResultFile
    void _format
    void _version
    return { ...result, resultFile: file }
  } catch {
    return null
  }
}

/** フォルダの中の結果ファイルをすべて読む（フォルダがなければ空。testro2 の結果ファイルでないものは除く） */
const readAll = (dir: string): ScenarioRunResult[] => {
  let names: string[]
  try {
    names = fs.readdirSync(dir).filter(n => n.endsWith('.json'))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  return names.map(name => readResult(path.join(dir, name))).filter((r): r is ScenarioRunResult => r !== null)
}

/** シナリオのファイル名 → 最新の結果（フォルダがなければ空） */
export const latestResults = (dir: string): Record<string, ScenarioRunResult> => {
  const latest: Record<string, ScenarioRunResult> = {}
  for (const result of readAll(dir)) {
    const current = latest[result.file]
    if (!current || result.startedAt > current.startedAt) latest[result.file] = result
  }
  return latest
}

/**
 * シナリオの実行履歴（#24）。シナリオの id が同じ結果を、新しい順に返す。
 * id でまとめるので、シナリオの名前やファイル名を変えても、それ以前の結果が同じシナリオの履歴になる
 */
export const resultHistory = (dir: string, id: string): ScenarioRunResult[] =>
  readAll(dir).filter(r => r.id === id).sort((a, b) => b.startedAt - a.startedAt)

/**
 * シナリオ（id）ごとに、新しいものから limit 件だけ結果ファイルを残し、それより古いものを削除する（#24）。
 * 削除したファイルの数を返す
 */
export const pruneResults = (dir: string, id: string, limit = HISTORY_LIMIT): number => {
  const old = resultHistory(dir, id).slice(limit)
  for (const r of old) if (r.resultFile) fs.rmSync(r.resultFile, { force: true })
  return old.length
}
