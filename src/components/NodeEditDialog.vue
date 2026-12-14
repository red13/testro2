<script setup lang="ts">
import { ref, computed } from 'vue'
import type { DeviceNode, NodeEdit } from '../shared/model'

const props = defineProps<{ node: DeviceNode }>()
const emit = defineEmits<{
  save: [edit: NodeEdit]
  cancel: []
}>()

// 編集はコピーに対して行い、保存時にだけ反映する
const name = ref(props.node.name)
const kind = ref(props.node.device.kind)
const host = ref(props.node.device.host)
const port = ref<number | string>(props.node.device.port)

const errors = computed(() => {
  const list: string[] = []
  if (name.value.trim() === '') list.push('名前を入力してください')
  if (host.value.trim() === '') list.push('host を入力してください')
  const p = Number(port.value)
  if (String(port.value).trim() === '' || !Number.isInteger(p) || p < 0 || p > 65535) {
    list.push('port は 0〜65535 の整数で入力してください（0 = 自動）')
  }
  return list
})

const save = () => {
  if (errors.value.length > 0) return
  emit('save', {
    name: name.value.trim(),
    device: {
      kind: kind.value.trim(),
      host: host.value.trim(),
      port: Number(port.value),
    },
  })
}
</script>

<template>
  <div class="overlay" @click.self="emit('cancel')" @keydown.esc="emit('cancel')">
    <form class="dialog" @submit.prevent="save">
      <h3>Edit Configuration</h3>

      <label>
        <span>名前</span>
        <input v-model="name" autofocus />
      </label>
      <label>
        <span>kind</span>
        <input v-model="kind" placeholder="例: ECU, Sensor, Stub" />
      </label>
      <label>
        <span>host</span>
        <input v-model="host" />
      </label>
      <label>
        <span>port</span>
        <input v-model="port" type="number" min="0" max="65535" />
      </label>

      <ul v-if="errors.length > 0" class="errors">
        <li v-for="e in errors" :key="e">{{ e }}</li>
      </ul>

      <div class="actions">
        <button type="button" class="btn" @click="emit('cancel')">Cancel</button>
        <button type="submit" class="btn btn-primary" :disabled="errors.length > 0">Save</button>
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
  z-index: 2000;
}

.dialog {
  background: rgba(24, 24, 27, 0.98);
  border: 1px solid var(--border-color);
  border-radius: 10px;
  padding: 24px;
  width: 360px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.6);
  color: var(--text-main);
}

h3 {
  margin: 0 0 4px;
  font-size: 1.05rem;
  font-weight: 600;
}

label {
  display: flex;
  align-items: center;
  gap: 12px;
}

label span {
  width: 56px;
  color: var(--text-muted);
  font-size: 0.85rem;
}

input {
  flex: 1;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  color: var(--text-main);
  padding: 6px 10px;
  font-family: inherit;
  font-size: 0.9rem;
}

input:focus {
  outline: none;
  border-color: var(--accent);
}

.errors {
  margin: 0;
  padding-left: 18px;
  color: #ef4444;
  font-size: 0.8rem;
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}

.btn {
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--border-color);
  color: var(--text-main);
  padding: 8px 16px;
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
