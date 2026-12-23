import { reactive, readonly } from 'vue'
import type { SimEvent } from '../shared/model'
import { nodes, connections } from './architecture'
import { onSimEvent } from './simulation'

export type LogEntry = {
  id: number
  at: number
  kind: 'sent' | 'received' | 'linkState' | 'error' | 'output' | 'host' | 'fault'
  /** 送信元・送信先の表示名（記録した時点の名前） */
  fromName: string
  toName: string
  connectionId: string | null
  bytes: Uint8Array | null
  /** 状態変化やエラーの説明 */
  message: string
}

/** 保持する最大件数。古いものから捨てる */
export const MAX_LOG_ENTRIES = 1000
/** 送信時にコネクション線を強調表示する時間（ms） */
const FLASH_MS = 600

const state = reactive({
  entries: [] as LogEntry[],
  /** 送信直後で強調表示中のコネクションID */
  flashing: {} as Record<string, boolean>,
})

export const commLog = readonly(state)

let nextId = 1

const nodeName = (id: string | null) =>
  id === null ? '外部' : nodes.value.find(n => n.id === id)?.name ?? '?'

const connectionEnds = (connectionId: string) => {
  const c = connections.value.find(x => x.id === connectionId)
  return { from: c ? nodeName(c.from) : '?', to: c ? nodeName(c.to) : '?' }
}

const toEntry = (e: SimEvent): Omit<LogEntry, 'id'> => {
  switch (e.type) {
    case 'sent':
    case 'received':
      return { at: e.at, kind: e.type, fromName: nodeName(e.from), toName: nodeName(e.to), connectionId: e.connectionId, bytes: e.bytes, message: '' }
    case 'linkState': {
      const ends = connectionEnds(e.connectionId)
      return { at: e.at, kind: 'linkState', fromName: ends.from, toName: ends.to, connectionId: e.connectionId, bytes: null, message: e.error ? `${e.state}（${e.error}）` : e.state }
    }
    case 'error':
      return { at: e.at, kind: 'error', fromName: e.nodeId ? nodeName(e.nodeId) : '', toName: '', connectionId: null, bytes: null, message: e.message }
    case 'output':
      return { at: e.at, kind: 'output', fromName: nodeName(e.nodeId), toName: '', connectionId: null, bytes: null, message: e.text }
    case 'host':
      return { at: e.at, kind: 'host', fromName: nodeName(e.nodeId), toName: '', connectionId: null, bytes: null, message: e.waiting
        ? `PID ${e.pid}  ${e.exe}  デバッガのアタッチ待ち（gdb -p ${e.pid} でアタッチして continue すると動き始めます）`
        : `PID ${e.pid}  ${e.exe}` }
    case 'fault': {
      // 故障の注入（#124）。コネクションの故障は両端を、ノードの故障はノード名を出す
      const ends = e.connectionId ? connectionEnds(e.connectionId) : { from: '', to: '' }
      return { at: e.at, kind: 'fault', fromName: e.nodeId ? nodeName(e.nodeId) : ends.from, toName: e.nodeId ? '' : ends.to, connectionId: e.connectionId ?? null, bytes: null, message: e.message }
    }
  }
}

const flashTimers = new Map<string, ReturnType<typeof setTimeout>>()

const flash = (connectionId: string) => {
  state.flashing[connectionId] = true
  // 続けて送信したら、最後の送信から FLASH_MS 後に消す
  clearTimeout(flashTimers.get(connectionId))
  flashTimers.set(connectionId, setTimeout(() => {
    delete state.flashing[connectionId]
    flashTimers.delete(connectionId)
  }, FLASH_MS))
}

export const addLogEvent = (e: SimEvent) => {
  state.entries.push({ id: nextId++, ...toEntry(e) })
  if (state.entries.length > MAX_LOG_ENTRIES) {
    state.entries.splice(0, state.entries.length - MAX_LOG_ENTRIES)
  }
  if (e.type === 'sent') flash(e.connectionId)
}

export const clearLog = () => {
  state.entries.splice(0)
}

// main からのイベントをログに記録する（アプリ起動中ずっと購読）
onSimEvent(addLogEvent)
