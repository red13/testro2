import { ipcRenderer, contextBridge, type IpcRendererEvent } from 'electron'
import type { SettingsApi, SimApi, SimEvent } from '../src/shared/model'
import { SIM_CHANNEL, SETTINGS_CHANNEL } from './sim/channels'

// --------- シミュレーション用の API だけを renderer に公開する ---------
const sim: SimApi = {
  // 引数は contextBridge を通った時点でコピー済み。Vue のリアクティブな値（Proxy）は
  // contextBridge を通れないので、呼び出す側（renderer）でプレーンにしてから渡すこと
  start: config => ipcRenderer.invoke(SIM_CHANNEL.start, config),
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
}

contextBridge.exposeInMainWorld('settings', settings)
