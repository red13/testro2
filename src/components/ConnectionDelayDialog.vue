<script setup lang="ts">
// コネクションの遅延（#125）を設定するダイアログ
import { ref, computed } from 'vue'
import { MAX_CONNECTION_DELAY_MS, isValidDelay } from '../shared/model'

const props = defineProps<{ title: string; delayMs: number; tcp: boolean }>()
const emit = defineEmits<{ save: [delayMs: number]; cancel: [] }>()

const value = ref(String(props.delayMs))
const parsed = computed(() => (value.value.trim() === '' ? NaN : Number(value.value)))
const error = computed(() => (isValidDelay(parsed.value) ? '' : `0〜${MAX_CONNECTION_DELAY_MS} の整数（ms）で入力してください`))

const save = () => {
  if (!error.value) emit('save', parsed.value)
}
</script>

<template>
  <div class="overlay" @mousedown.self="emit('cancel')">
    <form class="dialog" @submit.prevent="save">
      <h3>遅延 — {{ title }}</h3>
      <label>
        <span>遅延</span>
        <input v-model="value" type="number" min="0" :max="MAX_CONNECTION_DELAY_MS" step="1" autofocus />
        <span class="unit">ms</span>
      </label>
      <p class="hint">
        送ったデータが、この時間（仮想時間）だけ後に届きます。両方の向きで同じです。0 はすぐ届きます。
        判定は今までどおり pass/fail で、within などの範囲の中に届くかを確かめます。
      </p>
      <p v-if="tcp" class="hint warn">このコネクションは TCP 方式なので、遅延は使われません（内部キュー方式だけで使います）</p>
      <p v-if="error" class="hint error">{{ error }}</p>
      <div class="buttons">
        <button type="button" class="btn" @click="emit('cancel')">Cancel</button>
        <button type="submit" class="btn btn-primary" :disabled="!!error">Save</button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}

.dialog {
  width: 380px;
  background: #18181b;
  border: 1px solid var(--border-color);
  border-radius: 12px;
  padding: 20px 24px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.6);
  color: var(--text-main);
}

h3 {
  margin: 0;
  font-size: 1rem;
}

label {
  display: flex;
  align-items: center;
  gap: 12px;
}

label > span:first-child {
  width: 48px;
  color: var(--text-muted);
  font-size: 0.85rem;
}

input {
  width: 120px;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  color: var(--text-main);
  padding: 6px 10px;
  font-family: inherit;
}

.unit {
  color: var(--text-muted);
  font-size: 0.85rem;
}

.hint {
  margin: 0;
  color: var(--text-muted);
  font-size: 0.75rem;
  line-height: 1.5;
}

.hint.warn {
  color: #f59e0b;
}

.hint.error {
  color: #ef4444;
}

.buttons {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.btn {
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--border-color);
  color: var(--text-main);
  border-radius: 6px;
  padding: 6px 14px;
  cursor: pointer;
  font-family: inherit;
}

.btn-primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
