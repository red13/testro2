import { ipcRenderer, contextBridge, type IpcRendererEvent } from 'electron'
import type { SimApi, SimEvent } from '../src/shared/model'
import { SIM_CHANNEL } from './sim/channels'

// --------- シミュレーション用の API だけを renderer に公開する ---------
const sim: SimApi = {
  // Vue の reactive な値（Proxy）は IPC で送れないため、プレーンなオブジェクトにしてから渡す
  start: config => ipcRenderer.invoke(SIM_CHANNEL.start, JSON.parse(JSON.stringify(config))),
  stop: () => ipcRenderer.invoke(SIM_CHANNEL.stop),
  send: (connectionId, data) => ipcRenderer.invoke(SIM_CHANNEL.send, connectionId, { ...data }),
  onEvent: callback => {
    const listener = (_: IpcRendererEvent, event: SimEvent) => callback(event)
    ipcRenderer.on(SIM_CHANNEL.event, listener)
    return () => {
      ipcRenderer.off(SIM_CHANNEL.event, listener)
    }
  },
}

contextBridge.exposeInMainWorld('sim', sim)
