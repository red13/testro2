import fs from 'node:fs'
import path from 'node:path'
import { load } from 'js-yaml'
import type { Architecture } from '../../src/shared/model'
import type { InterfaceLoad } from '../../src/shared/interfaces'
import {
  SCENARIO_DIR_NAME,
  SCENARIO_SECTIONS,
  type ScenarioIssue,
  type ScenarioSummary,
  type ScenarioValidation,
  scenarioTemplate,
  validateScenario,
} from '../../src/shared/scenario'

// シナリオファイル（#22）の読み書き。Electron に依存しないので、単体でテストできる

/** プロジェクトファイルの場所から、シナリオを置くフォルダを決める */
export const scenarioDir = (projectFile: string): string => path.join(path.dirname(projectFile), SCENARIO_DIR_NAME)

const isScenarioFile = (name: string) => /\.ya?ml$/i.test(name)

/** YAML の文字列を読み、プロジェクトの構成と照らし合わせて検証する */
export const parseScenarioText = (text: string, architecture: Architecture, interfaces: InterfaceLoad | null = null): ScenarioValidation => {
  let data: unknown
  try {
    data = load(text)
  } catch (err) {
    const e = err as { reason?: string; mark?: { line?: number }; message?: string }
    const issue: ScenarioIssue = { message: `YAML の書き方が正しくありません: ${e.reason ?? e.message ?? String(err)}` }
    if (typeof e.mark?.line === 'number') issue.line = e.mark.line + 1
    return { scenario: null, issues: [issue] }
  }
  return validateScenario(data, architecture, interfaces)
}

/**
 * フォルダの中のファイル名を確かめて、フルパスを返す。
 * 画面から渡されるので、フォルダの外を指す名前（.. やパス区切りを含む）は受け付けない
 */
const fileIn = (dir: string, file: string): string => {
  if (typeof file !== 'string' || /[\\/]/.test(file) || file !== path.basename(file) || file.startsWith('.') || !isScenarioFile(file)) {
    throw new Error(`シナリオのファイル名が正しくありません: ${String(file)}`)
  }
  return path.join(dir, file)
}

/** フォルダの中のシナリオの一覧（ファイル名順）。フォルダがなければ空 */
export const listScenarios = (dir: string, architecture: Architecture, interfaces: InterfaceLoad | null = null): ScenarioSummary[] => {
  let files: string[]
  try {
    files = fs.readdirSync(dir).filter(f => isScenarioFile(f) && !f.startsWith('.') && fs.statSync(path.join(dir, f)).isFile())
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  files.sort((a, b) => a.localeCompare(b))

  const summaries = files.map((file): ScenarioSummary => {
    let text: string
    try {
      text = fs.readFileSync(path.join(dir, file), 'utf8')
    } catch (err) {
      return { file, id: null, name: null, req: [], steps: 0, issues: [{ message: `読み込めません: ${(err as Error).message}` }] }
    }
    const { scenario, issues } = parseScenarioText(text, architecture, interfaces)
    // 誤りがあっても、読めた範囲の名前・id は一覧に出す
    const raw = scenario ?? (safeLoad(text) as Record<string, unknown> | null)
    const str = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v : null)
    return {
      file,
      id: str(raw?.id),
      name: str(raw?.name),
      req: scenario?.req ?? [],
      steps: scenario ? SCENARIO_SECTIONS.reduce((sum, s) => sum + scenario[s].length, 0) : 0,
      issues,
    }
  })

  // id は履歴とひも付けるためのもの。ファイルをコピーして作ると重複するので知らせる
  const byId = new Map<string, string[]>()
  for (const s of summaries) if (s.id) byId.set(s.id, [...(byId.get(s.id) ?? []), s.file])
  for (const s of summaries) {
    const same = s.id ? byId.get(s.id)! : []
    if (same.length > 1) {
      s.issues = [...s.issues, { message: `id が ${same.filter(f => f !== s.file).join(', ')} と同じです（どちらかの id を変えてください）` }]
    }
  }
  return summaries
}

const safeLoad = (text: string): unknown => {
  try {
    const data = load(text)
    return typeof data === 'object' && data !== null && !Array.isArray(data) ? data : null
  } catch {
    return null
  }
}

export const readScenario = (dir: string, file: string): string => fs.readFileSync(fileIn(dir, file), 'utf8')

/** 書いた内容をそのまま保存する（誤りがあっても保存し、誤りは画面に出す。書きかけを失わないため） */
export const saveScenario = (dir: string, file: string, text: string): void => {
  if (typeof text !== 'string') throw new Error('シナリオの内容が文字列ではありません')
  const target = fileIn(dir, file)
  fs.mkdirSync(dir, { recursive: true })
  // 書き込み途中で失敗しても元のファイルが壊れないよう、一時ファイルに書いてから置き換える
  const temp = `${target}.tmp`
  fs.writeFileSync(temp, text)
  fs.renameSync(temp, target)
}

export const deleteScenario = (dir: string, file: string): void => {
  fs.rmSync(fileIn(dir, file))
}

/** シナリオの名前からファイル名を作る（Windows で使えない文字を除き、既存のファイルと重ならないようにする） */
export const scenarioFileName = (dir: string, name: string): string => {
  const base = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .slice(0, 80) || 'scenario'
  const exists = (f: string) => fs.existsSync(path.join(dir, f))
  if (!exists(`${base}.yaml`)) return `${base}.yaml`
  for (let i = 2; ; i++) if (!exists(`${base}-${i}.yaml`)) return `${base}-${i}.yaml`
}

/** 新しいシナリオをひな形から作り、ファイル名を返す */
export const createScenario = (dir: string, name: string, id: string, architecture: Architecture): string => {
  const title = typeof name === 'string' && name.trim() !== '' ? name.trim() : '新しいシナリオ'
  const file = scenarioFileName(dir, title)
  saveScenario(dir, file, scenarioTemplate(id, title, architecture))
  return file
}
