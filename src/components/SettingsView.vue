<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import type { AppSettings, SettingsPatch } from '../shared/model'

const settings = ref<AppSettings | null>(null)
const defaultLogDir = ref('')
const defaultGccPath = ref('')
const error = ref('')

const api = () => (typeof window !== 'undefined' ? window.settings : undefined)

const message = (err: unknown) =>
  (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/** 実際に使われる保存先（未設定なら既定のフォルダ） */
const effectiveLogDir = computed(() => settings.value?.log.dir || defaultLogDir.value)
const isDefaultDir = computed(() => !settings.value?.log.dir)

/** 実際に使われる gcc（未設定なら既定の MSYS2 UCRT64 の gcc） */
const effectiveGcc = computed(() => settings.value?.library.gccPath || defaultGccPath.value)
const isDefaultGcc = computed(() => !settings.value?.library.gccPath)

onMounted(async () => {
  const s = api()
  if (!s) {
    error.value = '設定は Electron アプリとして起動したときだけ使えます'
    return
  }
  try {
    const result = await s.get()
    settings.value = result.settings
    defaultLogDir.value = result.defaultLogDir
    defaultGccPath.value = result.defaultGccPath
  } catch (err) {
    error.value = `設定を読み込めませんでした: ${message(err)}`
  }
})

const update = async (log: Partial<AppSettings['log']>) => save({ log })

const save = async (patch: SettingsPatch) => {
  const s = api()
  if (!s) return
  error.value = ''
  try {
    settings.value = await s.update(patch)
  } catch (err) {
    error.value = `設定を保存できませんでした: ${message(err)}`
  }
}

const chooseDir = async () => {
  const s = api()
  if (!s) return
  try {
    const dir = await s.chooseLogDir()
    if (dir) await update({ dir })
  } catch (err) {
    error.value = message(err)
  }
}

const chooseGcc = async () => {
  const s = api()
  if (!s) return
  try {
    const gcc = await s.chooseGcc()
    if (gcc) await save({ library: { gccPath: gcc } })
  } catch (err) {
    error.value = message(err)
  }
}

const openDir = async () => {
  try {
    await api()?.openLogDir()
  } catch (err) {
    error.value = `フォルダを開けませんでした: ${message(err)}`
  }
}
</script>

<template>
  <div class="settings">
    <h2>Settings</h2>

    <p v-if="error" class="error">{{ error }}</p>

    <section v-if="settings" class="section">
      <h3>通信ログ</h3>
      <p class="hint">シミュレーションの Start〜Stop ごとに、送受信・接続状態・エラーを1つのファイル（JSON Lines）に記録します。変更は次の Start から反映されます。</p>

      <label class="row toggle">
        <input type="checkbox"
               :checked="settings.log.enabled"
               @change="update({ enabled: ($event.target as HTMLInputElement).checked })" />
        <span>ファイルに出力する</span>
      </label>

      <div class="row" :class="{ disabled: !settings.log.enabled }">
        <span class="label">保存先</span>
        <span class="path" :title="effectiveLogDir">{{ effectiveLogDir }}</span>
        <span v-if="isDefaultDir" class="badge">既定</span>
      </div>

      <div class="actions">
        <button type="button" class="btn" @click="chooseDir">変更…</button>
        <button type="button" class="btn" :disabled="isDefaultDir" @click="update({ dir: '' })">既定に戻す</button>
        <button type="button" class="btn" @click="openDir">フォルダを開く</button>
      </div>
    </section>

    <section v-if="settings" class="section">
      <h3>ライブラリ</h3>
      <p class="hint">テスト対象のデバイスに紐付けたライブラリ（.a / .dll）は、Start のたびにこの gcc で testro2 のデバイスホストとリンクして動かします。MSYS2 の UCRT64 環境の gcc（ucrt64\bin\gcc.exe）を指定してください。</p>

      <div class="row">
        <span class="label">gcc</span>
        <span class="path" :title="effectiveGcc">{{ effectiveGcc }}</span>
        <span v-if="isDefaultGcc" class="badge">既定</span>
      </div>

      <div class="actions">
        <button type="button" class="btn" @click="chooseGcc">変更…</button>
        <button type="button" class="btn" :disabled="isDefaultGcc" @click="save({ library: { gccPath: '' } })">既定に戻す</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.settings {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 760px;
}

h2 {
  font-size: 1.2rem;
  font-weight: 500;
  color: var(--text-main);
}

.section {
  background: var(--panel-bg, rgba(255, 255, 255, 0.03));
  border: 1px solid var(--border-color);
  border-radius: 12px;
  padding: 20px 24px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

h3 {
  font-size: 1rem;
  font-weight: 600;
  color: var(--text-main);
}

.hint {
  color: var(--text-muted);
  font-size: 0.85rem;
  line-height: 1.6;
}

.row {
  display: flex;
  align-items: center;
  gap: 12px;
  color: var(--text-main);
  font-size: 0.9rem;
}

.row.disabled {
  opacity: 0.5;
}

.toggle {
  cursor: pointer;
}

.toggle input {
  width: 16px;
  height: 16px;
  accent-color: var(--accent);
  cursor: pointer;
}

.label {
  width: 56px;
  color: var(--text-muted);
}

.path {
  font-family: ui-monospace, monospace;
  font-size: 0.85rem;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 6px 10px;
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.badge {
  color: var(--text-muted);
  font-size: 0.75rem;
  border: 1px solid var(--border-color);
  border-radius: 999px;
  padding: 2px 8px;
}

.actions {
  display: flex;
  gap: 8px;
  padding-left: 68px;
}

.btn {
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--border-color);
  color: var(--text-main);
  padding: 6px 14px;
  border-radius: 6px;
  cursor: pointer;
  font-family: inherit;
  font-size: 0.85rem;
}

.btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.1);
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.error {
  color: #ef4444;
  font-size: 0.9rem;
}
</style>
