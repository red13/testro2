import { ipcRenderer, contextBridge, type IpcRendererEvent } from 'electron'
import type { SimApi, SimEvent } from '../src/shared/model'
import { SIM_CHANNEL } from './sim/channels'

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
