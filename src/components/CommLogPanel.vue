<script setup lang="ts">
import { ref, watch, nextTick } from 'vue'
import { commLog, clearLog, type LogEntry } from '../state/commLog'
import { simulation } from '../state/simulation'
import { toHex } from '../shared/payload'

/** 1行に表示する最大バイト数。超えた分は省略する */
const MAX_SHOWN_BYTES = 64

const listEl = ref<HTMLElement | null>(null)
// 一番下を見ているときだけ、新しいログで自動スクロールする
const followTail = ref(true)

const onScroll = () => {
  const el = listEl.value
  if (el) followTail.value = el.scrollHeight - el.scrollTop - el.clientHeight < 8
}

watch(() => commLog.entries.length, async () => {
  if (!followTail.value) return
  await nextTick()
  if (listEl.value) listEl.value.scrollTop = listEl.value.scrollHeight
})

const time = (at: number) => {
  const d = new Date(at)
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`
}

const shown = (bytes: Uint8Array) => bytes.subarray(0, MAX_SHOWN_BYTES)
const rest = (bytes: Uint8Array) => Math.max(0, bytes.length - MAX_SHOWN_BYTES)

/** 表示できる ASCII 文字以外は '.' にする */
const ascii = (bytes: Uint8Array) =>
  Array.from(bytes, b => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.')).join('')

/** 記録中のログファイル名（パスの最後の部分） */
const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p

const openError = ref('')
const openLogDir = async () => {
  openError.value = ''
  try {
    await window.settings.openLogDir()
  } catch (err) {
    openError.value = 'ログフォルダを開けませんでした: ' +
      (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
  }
}

const KIND_LABEL: Record<LogEntry['kind'], string> = {
  sent: 'SEND',
  received: 'RECV',
  linkState: 'LINK',
  error: 'ERR',
  output: 'OUT',
  host: 'HOST',
  fault: 'FAULT',
}
</script>

<template>
  <div class="comm-log">
    <div class="log-header">
      <span class="title">Communication Log</span>
      <span class="count">{{ commLog.entries.length }} 件</span>
      <span v-if="openError" class="open-error">{{ openError }}</span>
      <span v-else-if="simulation.logFile" class="recording" :title="simulation.logFile">● 記録中: {{ fileName(simulation.logFile) }}</span>
      <button type="button" class="btn" title="通信ログファイルの保存先を開く" @click="openLogDir">ログフォルダを開く</button>
      <button type="button" class="btn" :disabled="commLog.entries.length === 0" @click="clearLog">Clear</button>
    </div>

    <div ref="listEl" class="log-list" @scroll="onScroll">
      <div v-if="commLog.entries.length === 0" class="empty">
        シミュレーションを開始してデータを送信すると、ここに送受信が表示されます
      </div>

      <div v-for="e in commLog.entries" :key="e.id" class="log-row" :class="'kind-' + e.kind">
        <span class="col-time">{{ time(e.at) }}</span>
        <span class="col-kind">{{ KIND_LABEL[e.kind] }}</span>
        <span class="col-route">
          <template v-if="e.toName">{{ e.fromName }} → {{ e.toName }}</template>
          <template v-else>{{ e.fromName }}</template>
        </span>
        <template v-if="e.bytes">
          <span class="col-size">{{ e.bytes.length }} B</span>
          <span class="col-data">
            <span class="hex">{{ toHex(shown(e.bytes)) }}<template v-if="rest(e.bytes) > 0"> …(+{{ rest(e.bytes) }})</template></span>
            <span class="ascii">{{ ascii(shown(e.bytes)) }}</span>
          </span>
        </template>
        <span v-else class="col-data message">{{ e.message }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.comm-log {
  height: 220px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--border-color);
  background: rgba(0, 0, 0, 0.4);
}

.log-header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 16px;
  border-bottom: 1px solid var(--border-color);
}

.title {
  font-weight: 600;
  font-size: 0.9rem;
  color: var(--text-main);
}

.count {
  flex: 1;
  color: var(--text-muted);
  font-size: 0.8rem;
}

.recording {
  color: #f87171;
  font-size: 0.8rem;
  font-family: ui-monospace, monospace;
}

.open-error {
  color: #ef4444;
  font-size: 0.8rem;
}

.btn {
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--border-color);
  color: var(--text-main);
  padding: 4px 12px;
  border-radius: 6px;
  cursor: pointer;
  font-family: inherit;
  font-size: 0.8rem;
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.log-list {
  flex: 1;
  overflow-y: auto;
  padding: 4px 0;
  font-family: ui-monospace, monospace;
  font-size: 0.78rem;
}

.empty {
  padding: 12px 16px;
  color: var(--text-muted);
  font-family: inherit;
}

.log-row {
  display: flex;
  gap: 12px;
  padding: 2px 16px;
  color: var(--text-main);
  white-space: nowrap;
}

.log-row:hover {
  background: rgba(255, 255, 255, 0.04);
}

.col-time {
  color: var(--text-muted);
}

.col-kind {
  width: 36px;
  font-weight: 600;
}

.col-route {
  width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.col-size {
  width: 64px;
  text-align: right;
  color: var(--text-muted);
}

.col-data {
  display: flex;
  gap: 16px;
  min-width: 0;
}

.ascii {
  color: var(--text-muted);
}

.kind-sent .col-kind { color: #60a5fa; }
.kind-received .col-kind { color: #10b981; }
.kind-linkState { color: var(--text-muted); }
.kind-linkState .col-kind { color: #a1a1aa; }
.kind-error,
.kind-error .col-kind { color: #ef4444; }
/* ライブラリ（ユーザーのコード）の出力 */
.kind-output .col-kind { color: #facc15; }
.kind-output .message { white-space: pre; }
.kind-host .col-kind { color: #c084fc; }
.kind-fault .col-kind, .kind-fault .message { color: #fb923c; }
</style>
