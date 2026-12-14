<script setup lang="ts">
import { ref, computed } from 'vue'
import { parseHex, toHex } from '../shared/payload'
import { simulation, sendData } from '../state/simulation'

const props = defineProps<{
  connectionId: string
  fromName: string
  toName: string
}>()
const emit = defineEmits<{ close: [] }>()

type Mode = 'text' | 'hex'
const mode = ref<Mode>('text')
const input = ref('')
const sending = ref(false)
const result = ref<{ ok: boolean; message: string } | null>(null)

const linkState = computed(() => simulation.links[props.connectionId] ?? 'closed')

// 入力から送信するバイト列を作る。HEX が不正ならエラー文を返す
const preview = computed((): { bytes: Uint8Array } | { error: string } => {
  if (mode.value === 'text') return { bytes: new TextEncoder().encode(input.value) }
  try {
    return { bytes: parseHex(input.value) }
  } catch (err) {
    return { error: (err as Error).message }
  }
})

const canSend = computed(() =>
  !sending.value &&
  linkState.value === 'open' &&
  'bytes' in preview.value &&
  preview.value.bytes.length > 0)

const send = async () => {
  if (!canSend.value) return
  sending.value = true
  result.value = null
  try {
    const data = mode.value === 'text' ? { text: input.value } : { hex: input.value }
    await sendData(props.connectionId, data)
    const size = 'bytes' in preview.value ? preview.value.bytes.length : 0
    result.value = { ok: true, message: `送信しました（${size} バイト）` }
  } catch (err) {
    result.value = { ok: false, message: (err as Error).message }
  } finally {
    sending.value = false
  }
}

const switchMode = (next: Mode) => {
  mode.value = next
  result.value = null
}
</script>

<template>
  <div class="send-panel" @click.stop @contextmenu.stop @mousedown.stop>
    <div class="panel-header">
      <span class="title">Send Data</span>
      <span class="route">{{ fromName }} → {{ toName }}</span>
      <button type="button" class="close" title="閉じる" @click="emit('close')">×</button>
    </div>

    <div class="mode">
      <button type="button" :class="{ active: mode === 'text' }" @click="switchMode('text')">Text</button>
      <button type="button" :class="{ active: mode === 'hex' }" @click="switchMode('hex')">HEX</button>
      <span v-if="linkState !== 'open'" class="link-state">コネクション: {{ linkState }}</span>
    </div>

    <textarea v-model="input"
              rows="4"
              :placeholder="mode === 'text' ? '送信するテキスト（UTF-8）' : '例: 01 02 FF'"
              @keydown.ctrl.enter.prevent="send"
              @keydown.meta.enter.prevent="send" />

    <div class="preview">
      <template v-if="'error' in preview">
        <span class="error">{{ preview.error }}</span>
      </template>
      <template v-else-if="preview.bytes.length > 0">
        {{ preview.bytes.length }} バイト<template v-if="mode === 'text'">: {{ toHex(preview.bytes.slice(0, 32)) }}{{ preview.bytes.length > 32 ? ' …' : '' }}</template>
      </template>
    </div>

    <div class="actions">
      <span v-if="result" :class="result.ok ? 'ok' : 'error'">{{ result.message }}</span>
      <button type="button" class="btn btn-primary" :disabled="!canSend" title="Ctrl+Enter でも送信" @click="send">
        {{ sending ? 'Sending…' : 'Send' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.send-panel {
  position: absolute;
  top: 16px;
  right: 16px;
  width: 340px;
  background: rgba(24, 24, 27, 0.98);
  border: 1px solid var(--border-color);
  border-radius: 10px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.6);
  color: var(--text-main);
  z-index: 500;
  cursor: default;
}

.panel-header {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.title {
  font-weight: 600;
}

.route {
  flex: 1;
  color: var(--text-muted);
  font-size: 0.85rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.close {
  background: none;
  border: none;
  color: var(--text-muted);
  font-size: 1.2rem;
  cursor: pointer;
  line-height: 1;
}

.mode {
  display: flex;
  align-items: center;
  gap: 4px;
}

.mode button {
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--border-color);
  color: var(--text-muted);
  padding: 4px 12px;
  border-radius: 6px;
  cursor: pointer;
  font-family: inherit;
  font-size: 0.8rem;
}

.mode button.active {
  border-color: var(--accent);
  color: var(--text-main);
}

.link-state {
  margin-left: auto;
  color: #facc15;
  font-size: 0.8rem;
}

textarea {
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  color: var(--text-main);
  padding: 8px 10px;
  font-family: ui-monospace, monospace;
  font-size: 0.85rem;
  resize: vertical;
}

textarea:focus {
  outline: none;
  border-color: var(--accent);
}

.preview {
  min-height: 1.2em;
  color: var(--text-muted);
  font-size: 0.8rem;
  font-family: ui-monospace, monospace;
  word-break: break-all;
}

.actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  font-size: 0.8rem;
}

.actions span {
  flex: 1;
}

.ok {
  color: #10b981;
}

.error {
  color: #ef4444;
}

.btn {
  border: 1px solid var(--border-color);
  padding: 6px 16px;
  border-radius: 6px;
  cursor: pointer;
  font-family: inherit;
  font-size: 0.9rem;
}

.btn-primary {
  background: var(--accent);
  border-color: var(--accent);
  color: white;
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
