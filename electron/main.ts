import { app, BrowserWindow, ipcMain, dialog, shell, type OpenDialogOptions } from 'electron'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import { createSimHandlers } from './sim/handlers'
import { SIM_CHANNEL, SETTINGS_CHANNEL } from './sim/channels'
import { createSettingsStore } from './settings'

const require = createRequire(import.meta.url)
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

// ---- デバイス間通信シミュレーション ----
// ---- 設定 ----
const settings = createSettingsStore(path.join(app.getPath('userData'), 'settings.json'))
const defaultLogDir = () => path.join(app.getPath('userData'), 'logs')
/** 通信ログの保存先（設定が空なら既定のフォルダ） */
const logDir = () => settings.get().log.dir || defaultLogDir()

ipcMain.handle(SETTINGS_CHANNEL.get, () => ({ settings: settings.get(), defaultLogDir: defaultLogDir() }))
ipcMain.handle(SETTINGS_CHANNEL.update, (_, patch) => settings.update(patch))
ipcMain.handle(SETTINGS_CHANNEL.chooseLogDir, async () => {
  const options: OpenDialogOptions = { title: '通信ログの保存先', defaultPath: logDir(), properties: ['openDirectory', 'createDirectory'] }
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  return result.canceled ? null : result.filePaths[0] ?? null
})
ipcMain.handle(SETTINGS_CHANNEL.openLogDir, async () => {
  const dir = logDir()
  fs.mkdirSync(dir, { recursive: true })
  const error = await shell.openPath(dir)
  if (error) throw new Error(error)
})

const sim = createSimHandlers(event => {
  if (win && !win.isDestroyed()) win.webContents.send(SIM_CHANNEL.event, event)
}, {
  // 通信ログは設定が ON のときだけファイルに出力する
  logDir: () => (settings.get().log.enabled ? logDir() : null),
})

ipcMain.handle(SIM_CHANNEL.start, (_, config) => sim.start(config))
ipcMain.handle(SIM_CHANNEL.stop, () => sim.stop())
ipcMain.handle(SIM_CHANNEL.send, (_, connectionId, data) => sim.send(connectionId, data))

// 終了時に待ち受けポートとソケットを閉じる
app.on('before-quit', () => {
  void sim.stop()
})

app.whenReady().then(createWindow)
