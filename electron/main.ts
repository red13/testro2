import { app, BrowserWindow, ipcMain, dialog, shell, type OpenDialogOptions, type FileFilter } from 'electron'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import { createSimHandlers } from './sim/handlers'
import { SIM_CHANNEL, SETTINGS_CHANNEL, PROJECT_CHANNEL, SCENARIO_CHANNEL, ANALYTICS_CHANNEL } from './sim/channels'
import { createSettingsStore } from './settings'
import { ProjectStore, PROJECT_FILE_EXTENSION, resolveLibraryPaths, toProjectRelativePath } from './project/store'
import { readIconDataUrl } from './project/icons'
import { loadInterfaces } from './project/interfaces'
import { defaultGccPath, hostBuildDir } from './host/build'
import { errorsOf, formatIssue, type ScenarioRunResult } from '../src/shared/scenario'
import { resultsDir, saveResult, latestResults, resultHistory, pruneResults, readResult, readAll } from './project/results'
import { buildAnalytics, dayOf, formatAnalyticsMarkdown, type AnalyticsReport } from '../src/shared/analytics'
import { scenarioDir, listScenarios, readScenario, saveScenario, parseScenarioText, createScenario, deleteScenario } from './project/scenarios'
import { type ProjectSnapshot, createId } from '../src/shared/model'
import { cliArgsOf, parseRunArgs, runCommand } from './cli/run'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// The built directory structure
//
// ├─┬─┬ dist
// │ │ └── index.html
// │ │
// │ ├─┬ dist-electron
// │ │ ├── main.js
// │ │ └── preload.mjs
// │
process.env.APP_ROOT = path.join(__dirname, '..')

// 🚧 Use ['ENV_NAME'] avoid vite:define plugin - Vite@2.x
export const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL']
export const MAIN_DIST = path.join(process.env.APP_ROOT, 'dist-electron')
export const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist')

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL ? path.join(process.env.APP_ROOT, 'public') : RENDERER_DIST

let win: BrowserWindow | null

function createWindow() {
  win = new BrowserWindow({
    icon: path.join(process.env.VITE_PUBLIC, 'app_logo.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.mjs'),
    },
  })

  // ウィンドウのタイトルは main で管理する（index.html の <title> で上書きさせない）
  win.on('page-title-updated', e => e.preventDefault())
  updateTitle(project.snapshot())

  // 未保存の変更があれば、閉じる前に確認する
  let allowClose = false
  let confirming = false
  win.on('close', e => {
    if (allowClose || !project.snapshot().dirty) return
    e.preventDefault()
    if (confirming) return
    confirming = true
    void confirmDiscard()
      .then(ok => {
        if (ok) {
          allowClose = true
          win?.close()
        }
      })
      .finally(() => {
        confirming = false
      })
  })

  if (VITE_DEV_SERVER_URL) {
    win.loadURL(VITE_DEV_SERVER_URL)
  } else {
    // win.loadFile('dist/index.html')
    win.loadFile(path.join(RENDERER_DIST, 'index.html'))
  }
}

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
    win = null
  }
})

app.on('activate', () => {
  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow()
  }
})

// ---- プロジェクト（構成の正本と、保存・読み込み） ----
const project = new ProjectStore()

const PROJECT_FILTERS: FileFilter[] = [
  { name: `testro2 プロジェクト (*${PROJECT_FILE_EXTENSION})`, extensions: ['json'] },
  { name: 'すべてのファイル', extensions: ['*'] },
]

const projectName = (s: ProjectSnapshot) => (s.filePath ? path.basename(s.filePath) : '無題')

function updateTitle(s: ProjectSnapshot) {
  if (win && !win.isDestroyed()) win.setTitle(`${s.dirty ? '* ' : ''}${projectName(s)} - testro2`)
}

// 構成や状態が変わったら、タイトルを更新して画面に知らせる
project.on('changed', s => {
  updateTitle(s)
  if (win && !win.isDestroyed()) win.webContents.send(PROJECT_CHANNEL.changed, s)
})

/** 保存する。ファイルが決まっていない（または saveAs）ならダイアログで選ぶ。保存したら true */
async function saveProject(chooseFile: boolean): Promise<boolean> {
  const current = project.snapshot().filePath
  let file = current
  if (chooseFile || !file) {
    const options = {
      title: 'プロジェクトを保存',
      defaultPath: current ?? path.join(app.getPath('documents'), `project${PROJECT_FILE_EXTENSION}`),
      filters: PROJECT_FILTERS,
    }
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return false
    file = result.filePath
    if (!file.toLowerCase().endsWith('.json')) file += PROJECT_FILE_EXTENSION
  }
  project.saveTo(file)
  return true
}

/** 未保存の変更があれば、保存するか確認する。続けてよければ true（保存した・保存しないを選んだ） */
async function confirmDiscard(): Promise<boolean> {
  const s = project.snapshot()
  if (!s.dirty) return true
  const options = {
    type: 'question' as const,
    buttons: ['保存する', '保存しない', 'キャンセル'],
    defaultId: 0,
    cancelId: 2,
    message: '変更を保存しますか？',
    detail: `「${projectName(s)}」への変更は保存されていません。`,
  }
  const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
  if (response === 0) return saveProject(false)
  return response === 1
}

ipcMain.handle(PROJECT_CHANNEL.get, () => project.snapshot())
ipcMain.handle(PROJECT_CHANNEL.update, (_, architecture) => project.update(architecture))
ipcMain.handle(PROJECT_CHANNEL.save, async () => ({ canceled: !(await saveProject(false)), snapshot: project.snapshot() }))
ipcMain.handle(PROJECT_CHANNEL.saveAs, async () => ({ canceled: !(await saveProject(true)), snapshot: project.snapshot() }))
ipcMain.handle(PROJECT_CHANNEL.open, async () => {
  if (project.snapshot().locked) throw new Error('シミュレーション実行中は開けません（Stop してください）')
  if (!(await confirmDiscard())) return { canceled: true, snapshot: project.snapshot() }

  const current = project.snapshot().filePath
  const options: OpenDialogOptions = {
    title: 'プロジェクトを開く',
    defaultPath: current ? path.dirname(current) : app.getPath('documents'),
    filters: PROJECT_FILTERS,
    properties: ['openFile'],
  }
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  const file = result.filePaths[0]
  if (result.canceled || !file) return { canceled: true, snapshot: project.snapshot() }

  // 読めない・不正なファイルならエラーを返す（現在の構成は変わらない）
  return { canceled: false, snapshot: project.openFrom(file) }
})
ipcMain.handle(PROJECT_CHANNEL.chooseLibrary, async (_, current?: string) => {
  const projectFile = project.snapshot().filePath
  // 今のパスが相対パスなら、プロジェクトファイルのフォルダから数えた場所を開く
  const currentPath = typeof current === 'string' && current
    ? (projectFile && !path.isAbsolute(current) ? path.resolve(path.dirname(projectFile), current) : current)
    : ''
  const options: OpenDialogOptions = {
    title: 'ライブラリを選ぶ（MSYS2 UCRT64 の gcc でビルドした .a / .dll）',
    defaultPath: currentPath || (projectFile ? path.dirname(projectFile) : app.getPath('documents')),
    filters: [
      { name: 'ライブラリ (*.a, *.dll)', extensions: ['a', 'dll'] },
      { name: 'すべてのファイル', extensions: ['*'] },
    ],
    properties: ['openFile'],
  }
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  const chosen = result.canceled ? null : result.filePaths[0] ?? null
  // プロジェクトのフォルダの下なら相対パスで保存する（#80。ほかの PC・CI でも同じ構成で動かすため）
  return chosen && toProjectRelativePath(chosen, projectFile)
})

// アイコンの画像（#66）。選び方はライブラリと同じ（プロジェクトのフォルダの下なら相対パスにする）
ipcMain.handle(PROJECT_CHANNEL.chooseIcon, async (_, current?: string) => {
  const projectFile = project.snapshot().filePath
  const currentPath = typeof current === 'string' && current
    ? (projectFile && !path.isAbsolute(current) ? path.resolve(path.dirname(projectFile), current) : current)
    : ''
  const options: OpenDialogOptions = {
    title: 'アイコンの画像を選ぶ（.svg / .png）',
    defaultPath: currentPath || (projectFile ? path.dirname(projectFile) : app.getPath('pictures')),
    filters: [{ name: 'アイコンの画像 (*.svg, *.png)', extensions: ['svg', 'png'] }],
    properties: ['openFile'],
  }
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  const chosen = result.canceled ? null : result.filePaths[0] ?? null
  return chosen && toProjectRelativePath(chosen, projectFile)
})

ipcMain.handle(PROJECT_CHANNEL.iconData, (_, icon: string) => readIconDataUrl(String(icon), project.snapshot().filePath))

// ---- シナリオ（#22） ----
// プロジェクトファイルと同じフォルダの scenarios/ に置く。ノード名などは現在の構成と照らし合わせて検証する

/** シナリオのフォルダ。プロジェクトを保存していなければエラー */
const requireScenarioDir = (): string => {
  const file = project.snapshot().filePath
  if (!file) throw new Error('シナリオを使うには、先にプロジェクトを保存してください（シナリオはプロジェクトファイルと同じフォルダの scenarios/ に置きます）')
  return scenarioDir(file)
}

ipcMain.handle(SCENARIO_CHANNEL.list, () => {
  const file = project.snapshot().filePath
  if (!file) return { dir: null, scenarios: [] }
  const dir = scenarioDir(file)
  return { dir, scenarios: listScenarios(dir, project.getArchitecture(), projectInterfaces()) }
})
ipcMain.handle(SCENARIO_CHANNEL.read, (_, file: string) => {
  const text = readScenario(requireScenarioDir(), file)
  return { text, issues: parseScenarioText(text, project.getArchitecture(), projectInterfaces()).issues }
})
ipcMain.handle(SCENARIO_CHANNEL.save, (_, file: string, text: string) => {
  saveScenario(requireScenarioDir(), file, text)
  return parseScenarioText(text, project.getArchitecture(), projectInterfaces()).issues
})
ipcMain.handle(SCENARIO_CHANNEL.validate, (_, text: string) =>
  parseScenarioText(typeof text === 'string' ? text : '', project.getArchitecture(), projectInterfaces()).issues)
ipcMain.handle(SCENARIO_CHANNEL.create, (_, name: string) =>
  createScenario(requireScenarioDir(), name, createId(), project.getArchitecture()))
ipcMain.handle(SCENARIO_CHANNEL.run, async (_, file: string) => {
  const dir = requireScenarioDir()
  const architecture = project.getArchitecture()
  const source = readScenario(dir, file)
  const { scenario, issues } = parseScenarioText(source, architecture, projectInterfaces())
  // ライブラリの相対パスは、プロジェクトファイルのフォルダから数える（#74）
  const runConfig = resolveLibraryPaths(architecture, project.snapshot().filePath)
  if (!scenario) {
    throw new Error(`シナリオに誤りがあるため実行できません: ${errorsOf(issues).map(formatIssue).join(' / ')}`)
  }
  // 実行中は構成を変えられないようにする（手動のシミュレーションと同じ）
  project.setLocked(true)
  const progress = (result: ScenarioRunResult) => {
    if (win && !win.isDestroyed()) win.webContents.send(SCENARIO_CHANNEL.progress, result)
  }
  let result: ScenarioRunResult
  try {
    result = await sim.runScenario(runConfig, scenario, file, progress)
  } finally {
    project.setLocked(false)
  }
  // 実行したときのシナリオの内容も残す（#24）
  result = { ...result, source }
  // 結果をファイルに残す（#38）。保存できなくても結果は画面に出す
  const projectFile = project.snapshot().filePath
  if (projectFile) {
    try {
      const resultDir = resultsDir(projectFile)
      result = { ...result, resultFile: saveResult(resultDir, result) }
      // シナリオごとに残す数を超えたら、古いものから削除する（#24）
      pruneResults(resultDir, result.id, settings.get().history.limit)
      progress(result)
    } catch (err) {
      console.error('シナリオの結果を保存できませんでした', err)
    }
  }
  return result
})
// ---- Analytics & Reports（#97）：results/ の結果をすべて読み、分析する ----
const analyze = (): AnalyticsReport => {
  const projectFile = project.snapshot().filePath
  if (!projectFile) return buildAnalytics(null, [], [])
  const scenarios = listScenarios(scenarioDir(projectFile), project.getArchitecture(), projectInterfaces())
  return buildAnalytics(projectFile, scenarios, readAll(resultsDir(projectFile)))
}
ipcMain.handle(ANALYTICS_CHANNEL.get, () => analyze())
ipcMain.handle(ANALYTICS_CHANNEL.exportMarkdown, async (event) => {
  const report = analyze()
  if (!report.projectFile) throw new Error('レポートを作るには、先にプロジェクトを保存してください')
  const win = BrowserWindow.fromWebContents(event.sender)
  const options = {
    title: 'レポートを保存',
    defaultPath: path.join(path.dirname(report.projectFile), `testro2-report-${dayOf(report.generatedAt)}.md`),
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  }
  const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
  if (result.canceled || !result.filePath) return null
  fs.writeFileSync(result.filePath, formatAnalyticsMarkdown(report))
  return result.filePath
})

ipcMain.handle(SCENARIO_CHANNEL.latestResults, () => {
  const file = project.snapshot().filePath
  return file ? latestResults(resultsDir(file)) : {}
})
ipcMain.handle(SCENARIO_CHANNEL.history, (_, file: string) => {
  const projectFile = project.snapshot().filePath
  if (!projectFile) return []
  // シナリオの id でまとめる（名前やファイル名を変えても、同じシナリオの履歴になる）
  const id = listScenarios(scenarioDir(projectFile), project.getArchitecture(), projectInterfaces()).find(s => s.file === file)?.id
  return id ? resultHistory(resultsDir(projectFile), id) : []
})
ipcMain.handle(SCENARIO_CHANNEL.openLog, async (_, resultFile: string) => {
  const projectFile = project.snapshot().filePath
  if (!projectFile || typeof resultFile !== 'string') throw new Error('結果ファイルがありません')
  // 開くのは、このプロジェクトの results/ にある結果ファイルに記録された通信ログだけ
  const dir = resultsDir(projectFile)
  const target = path.resolve(resultFile)
  if (path.dirname(target) !== path.resolve(dir)) throw new Error('このプロジェクトの結果ファイルではありません')
  const logFile = readResult(target)?.logFile
  if (!logFile) throw new Error('この実行の通信ログファイルはありません（ログを出力しない設定で実行しました）')
  if (!fs.existsSync(logFile)) throw new Error(`通信ログファイルが見つかりません: ${logFile}`)
  const error = await shell.openPath(logFile)
  if (error) throw new Error(error)
})
ipcMain.handle(SCENARIO_CHANNEL.cancel, () => sim.cancelScenario())
ipcMain.handle(SCENARIO_CHANNEL.remove, async (_, file: string) => {
  const dir = requireScenarioDir()
  const options = {
    type: 'warning' as const,
    buttons: ['削除する', 'キャンセル'],
    defaultId: 1,
    cancelId: 1,
    message: `シナリオ「${String(file)}」を削除しますか？`,
    detail: 'ファイルを削除します。元に戻せません。',
  }
  const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
  if (response !== 0) return false
  deleteScenario(dir, file)
  return true
})

// ---- 設定 ----
const settings = createSettingsStore(path.join(app.getPath('userData'), 'settings.json'))
const defaultLogDir = () => path.join(app.getPath('userData'), 'logs')
/** 通信ログの保存先（設定が空なら既定のフォルダ） */
const logDir = () => settings.get().log.dir || defaultLogDir()

/** ライブラリのリンクに使う gcc（設定が空なら既定の MSYS2 UCRT64 の gcc） */
const gccPath = () => settings.get().library.gccPath || defaultGccPath()

ipcMain.handle(SETTINGS_CHANNEL.get, () => ({ settings: settings.get(), defaultLogDir: defaultLogDir(), defaultGccPath: defaultGccPath() }))
ipcMain.handle(SETTINGS_CHANNEL.update, (_, patch) => settings.update(patch))
ipcMain.handle(SETTINGS_CHANNEL.chooseLogDir, async () => {
  const options: OpenDialogOptions = { title: '通信ログの保存先', defaultPath: logDir(), properties: ['openDirectory', 'createDirectory'] }
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  return result.canceled ? null : result.filePaths[0] ?? null
})
ipcMain.handle(SETTINGS_CHANNEL.chooseGcc, async () => {
  const options: OpenDialogOptions = {
    title: 'gcc を選ぶ（MSYS2 UCRT64 の ucrt64\\bin\\gcc.exe）',
    defaultPath: gccPath(),
    filters: process.platform === 'win32'
      ? [{ name: 'gcc (gcc.exe)', extensions: ['exe'] }, { name: 'すべてのファイル', extensions: ['*'] }]
      : [{ name: 'すべてのファイル', extensions: ['*'] }],
    properties: ['openFile'],
  }
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  return result.canceled ? null : result.filePaths[0] ?? null
})
ipcMain.handle(SETTINGS_CHANNEL.openLogDir, async () => {
  const dir = logDir()
  fs.mkdirSync(dir, { recursive: true })
  const error = await shell.openPath(dir)
  if (error) throw new Error(error)
})

/** コマンドラインから実行するときのプロジェクトファイル（画面では null。プロジェクトは ProjectStore が持つ） */
let cliProjectFile: string | null = null

/** インタフェースの定義（#123）。プロジェクトファイルと同じフォルダの interfaces.yaml を、使うたびに読む（なければ null） */
const projectInterfaces = () => loadInterfaces(cliProjectFile ?? project.snapshot().filePath)

const sim = createSimHandlers(event => {
  if (win && !win.isDestroyed()) win.webContents.send(SIM_CHANNEL.event, event)
}, {
  // 通信ログは設定が ON のときだけファイルに出力する
  logDir: () => (settings.get().log.enabled ? logDir() : null),
  // ライブラリはデバイスホストとリンクし、実行ファイルをプロジェクトの隣の .testro2/host に置く（#67）。
  // プロジェクトを保存していなければ、アプリのデータフォルダに置く
  library: () => ({
    gcc: gccPath(),
    buildDir: hostBuildDir(cliProjectFile ?? project.snapshot().filePath, path.join(app.getPath('userData'), 'host-build')),
    // 「起動時にデバッガを待つ」（#69）は画面からの実行だけ。コマンドラインからの実行では待たない
    allowWaitDebugger: cliProjectFile === null,
    // カバレッジ（#70）。画面からの実行・コマンドラインからの実行とも Settings の値を使う
    coverage: settings.get().library.coverage,
  }),
  interfaces: projectInterfaces,
})

// ---- デバイス間通信シミュレーション ----
// main が持つ構成で開始する。実行中は構成を変更できないようにロックする
ipcMain.handle(SIM_CHANNEL.start, async () => {
  project.setLocked(true)
  try {
    // ライブラリの相対パスは、プロジェクトファイルのフォルダから数える（#74）
    return await sim.start(resolveLibraryPaths(project.getArchitecture(), project.snapshot().filePath))
  } catch (err) {
    project.setLocked(false)
    throw err
  }
})
ipcMain.handle(SIM_CHANNEL.stop, async () => {
  try {
    await sim.stop()
  } finally {
    project.setLocked(false)
  }
})
ipcMain.handle(SIM_CHANNEL.send, (_, connectionId, data) => sim.send(connectionId, data))

// 終了時に待ち受けポートとソケットを閉じる
app.on('before-quit', () => {
  void sim.stop()
})

// `testro2 run <プロジェクト>` で起動したときは、画面を出さずにシナリオを実行して終了する（#74）
const cliArgs = cliArgsOf(process.argv, app.isPackaged)

/** 標準出力・標準エラーに書き、書き終わるまで待てるようにする（終了の直前に出力が切れないように） */
const writeLine = (stream: NodeJS.WriteStream) => (line: string) => {
  stream.write(`${line}\n`)
}
const flush = (stream: NodeJS.WriteStream) => new Promise<void>(resolve => stream.write('', () => resolve()))

if (cliArgs) {
  try {
    cliProjectFile = path.resolve(parseRunArgs(cliArgs).project)
  } catch {
    // 引数の誤りは runCommand が報告する
  }
  app.whenReady().then(async () => {
    let code = 3
    try {
      ;({ code } = await runCommand(cliArgs, {
        sim,
        io: { out: writeLine(process.stdout), err: writeLine(process.stderr) },
        historyLimit: settings.get().history.limit,
      }))
    } catch (err) {
      process.stderr.write(`エラー: ${err instanceof Error ? err.message : String(err)}\n`)
    }
    await Promise.all([flush(process.stdout), flush(process.stderr)])
    app.exit(code)
  })
} else {
  app.whenReady().then(createWindow)
}
