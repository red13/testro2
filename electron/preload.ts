import { ipcRenderer, contextBridge, type IpcRendererEvent } from 'electron'
import type { ProjectApi, ProjectSnapshot, SettingsApi, SimApi, SimEvent } from '../src/shared/model'
import type { ScenarioApi, ScenarioRunResult } from '../src/shared/scenario'
import { SIM_CHANNEL, SETTINGS_CHANNEL, PROJECT_CHANNEL, SCENARIO_CHANNEL, ANALYTICS_CHANNEL } from './sim/channels'
import type { AnalyticsApi } from '../src/shared/analytics'

// --------- シミュレーション用の API だけを renderer に公開する ---------
const sim: SimApi = {
  // 構成は main が持っているので、画面からは渡さない
  start: () => ipcRenderer.invoke(SIM_CHANNEL.start),
  stop: () => ipcRenderer.invoke(SIM_CHANNEL.stop),
  send: (connectionId, data) => ipcRenderer.invoke(SIM_CHANNEL.send, connectionId, data),
  onEvent: callback => {
    const listener = (_: IpcRendererEvent, event: SimEvent) => callback(event)
    ipcRenderer.on(SIM_CHANNEL.event, listener)
    return () => {
      ipcRenderer.off(SIM_CHANNEL.event, listener)
    }
  },
}

contextBridge.exposeInMainWorld('sim', sim)

// --------- アプリの設定 ---------
const settings: SettingsApi = {
  get: () => ipcRenderer.invoke(SETTINGS_CHANNEL.get),
  update: patch => ipcRenderer.invoke(SETTINGS_CHANNEL.update, patch),
  chooseLogDir: () => ipcRenderer.invoke(SETTINGS_CHANNEL.chooseLogDir),
  openLogDir: () => ipcRenderer.invoke(SETTINGS_CHANNEL.openLogDir),
  chooseGcc: () => ipcRenderer.invoke(SETTINGS_CHANNEL.chooseGcc),
}

contextBridge.exposeInMainWorld('settings', settings)

// --------- プロジェクト（構成） ---------
const project: ProjectApi = {
  get: () => ipcRenderer.invoke(PROJECT_CHANNEL.get),
  // 引数は contextBridge を通った時点でコピー済み。Vue のリアクティブな値（Proxy）は
  // contextBridge を通れないので、呼び出す側（renderer）でプレーンにしてから渡すこと
  update: architecture => ipcRenderer.invoke(PROJECT_CHANNEL.update, architecture),
  save: () => ipcRenderer.invoke(PROJECT_CHANNEL.save),
  saveAs: () => ipcRenderer.invoke(PROJECT_CHANNEL.saveAs),
  open: () => ipcRenderer.invoke(PROJECT_CHANNEL.open),
  chooseLibrary: current => ipcRenderer.invoke(PROJECT_CHANNEL.chooseLibrary, current),
  chooseIcon: current => ipcRenderer.invoke(PROJECT_CHANNEL.chooseIcon, current),
  iconData: icon => ipcRenderer.invoke(PROJECT_CHANNEL.iconData, icon),
  onChanged: callback => {
    const listener = (_: IpcRendererEvent, snapshot: ProjectSnapshot) => callback(snapshot)
    ipcRenderer.on(PROJECT_CHANNEL.changed, listener)
    return () => {
      ipcRenderer.off(PROJECT_CHANNEL.changed, listener)
    }
  },
}

contextBridge.exposeInMainWorld('project', project)

// --------- シナリオ ---------
const scenario: ScenarioApi = {
  list: () => ipcRenderer.invoke(SCENARIO_CHANNEL.list),
  read: file => ipcRenderer.invoke(SCENARIO_CHANNEL.read, file),
  save: (file, text) => ipcRenderer.invoke(SCENARIO_CHANNEL.save, file, text),
  validate: text => ipcRenderer.invoke(SCENARIO_CHANNEL.validate, text),
  create: name => ipcRenderer.invoke(SCENARIO_CHANNEL.create, name),
  remove: file => ipcRenderer.invoke(SCENARIO_CHANNEL.remove, file),
  run: file => ipcRenderer.invoke(SCENARIO_CHANNEL.run, file),
  cancel: () => ipcRenderer.invoke(SCENARIO_CHANNEL.cancel),
  latestResults: () => ipcRenderer.invoke(SCENARIO_CHANNEL.latestResults),
  history: file => ipcRenderer.invoke(SCENARIO_CHANNEL.history, file),
  openLog: resultFile => ipcRenderer.invoke(SCENARIO_CHANNEL.openLog, resultFile),
  onProgress(listener) {
    const handler = (_: IpcRendererEvent, result: ScenarioRunResult) => listener(result)
    ipcRenderer.on(SCENARIO_CHANNEL.progress, handler)
    return () => ipcRenderer.off(SCENARIO_CHANNEL.progress, handler)
  },
}

contextBridge.exposeInMainWorld('scenario', scenario)

// --------- Analytics & Reports（#97） ---------
const analytics: AnalyticsApi = {
  get: () => ipcRenderer.invoke(ANALYTICS_CHANNEL.get),
  exportMarkdown: () => ipcRenderer.invoke(ANALYTICS_CHANNEL.exportMarkdown),
}

contextBridge.exposeInMainWorld('analytics', analytics)
