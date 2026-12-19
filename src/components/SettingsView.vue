<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import {
  type AppSettings,
  type SettingsPatch,
  DEFAULT_HISTORY_LIMIT,
  HISTORY_UNLIMITED,
  MAX_HISTORY_LIMIT,
  isValidHistoryLimit,
  reducesHistory,
} from '../shared/model'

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

// ---- 実行履歴の保持件数（#84） ----
/** 入力中の値（保存するまで設定には反映しない） */
const historyUnlimited = ref(false)
const historyInput = ref('')

const resetHistoryDraft = () => {
  const limit = settings.value?.history.limit ?? DEFAULT_HISTORY_LIMIT
  historyUnlimited.value = limit === HISTORY_UNLIMITED
  historyInput.value = String(limit === HISTORY_UNLIMITED ? DEFAULT_HISTORY_LIMIT : limit)
}

/** 入力中の値（無制限なら 0）。正しくなければ null */
const historyDraft = computed<number | null>(() => {
  if (historyUnlimited.value) return HISTORY_UNLIMITED
  const text = historyInput.value.trim()
  if (!/^\d+$/.test(text)) return null
  const n = Number(text)
  return n >= 1 && isValidHistoryLimit(n) ? n : null
})
const historyChanged = computed(() => settings.value !== null && historyDraft.value !== settings.value.history.limit)
/** 前の設定より少ない件数にしようとしている（保存すると古い結果が削除される） */
const historyReducing = computed(() =>
  settings.value !== null && historyDraft.value !== null && reducesHistory(settings.value.history.limit, historyDraft.value))

const saveHistory = async () => {
  if (historyDraft.value === null) return
  await save({ history: { limit: historyDraft.value } })
  resetHistoryDraft()
}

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
    resetHistoryDraft()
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

      <label class="row toggle">
        <input type="checkbox"
               :checked="settings.library.coverage"
               @change="save({ library: { coverage: ($event.target as HTMLInputElement).checked } })" />
        <span>カバレッジを取る（gcov / lcov）</span>
      </label>
      <p class="hint">
        オンのときは、デバイスホストのリンクに gcov の実行時ライブラリを足し、Stop のときにデバイスホストを1つずつ正常終了させます。
        ライブラリを --coverage 付きでビルドしておくと、ライブラリをビルドしたフォルダに .gcda が書き出され、lcov で集計できます（実行のたびに足し合わされます）。
        変更は次の Start から反映されます（コマンドラインからの実行も同じ設定を使います）。
      </p>
    </section>

    <section v-if="settings" class="section">
      <h3>実行履歴</h3>
      <p class="hint">シナリオの実行結果（プロジェクトの results/）を、シナリオごとに何件残すかを指定します。件数を超えた古い結果は、次にそのシナリオを実行して結果を保存したときに削除します（画面からの実行・コマンドラインからの実行とも）。</p>

      <div class="row">
        <span class="label">件数</span>
        <input v-model="historyInput" class="number" type="number" min="1" :max="MAX_HISTORY_LIMIT" step="1"
               :disabled="historyUnlimited" @keydown.enter="saveHistory" />
        <span>件</span>
        <label class="toggle inline">
          <input v-model="historyUnlimited" type="checkbox" />
          <span>無制限（削除しない）</span>
        </label>
        <span v-if="settings.history.limit === DEFAULT_HISTORY_LIMIT" class="badge">既定</span>
      </div>

      <p v-if="historyDraft === null" class="error">1〜{{ MAX_HISTORY_LIMIT }} の整数を入力してください</p>
      <p v-else-if="historyReducing" class="warning">
        前の設定（{{ settings.history.limit === HISTORY_UNLIMITED ? '無制限' : `${settings.history.limit} 件` }}）より少なくなります。
        保存すると、{{ historyDraft }} 件を超えた古い実行結果は、各シナリオを次に実行したときにまとめて削除されます（元に戻せません）。
      </p>

      <div class="actions">
        <button type="button" class="btn" :disabled="!historyChanged || historyDraft === null" @click="saveHistory">保存</button>
        <button type="button" class="btn" :disabled="!historyChanged" @click="resetHistoryDraft">元に戻す</button>
        <button type="button" class="btn" :disabled="settings.history.limit === DEFAULT_HISTORY_LIMIT && !historyChanged"
                @click="historyUnlimited = false; historyInput = String(DEFAULT_HISTORY_LIMIT)">既定（{{ DEFAULT_HISTORY_LIMIT }} 件）にする</button>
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

.number {
  width: 110px;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  color: var(--text-main);
  padding: 6px 10px;
  font-family: inherit;
}

.number:disabled {
  opacity: 0.5;
}

.toggle.inline {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: 12px;
}

.warning {
  color: #fbbf24;
  background: rgba(245, 158, 11, 0.08);
  border: 1px solid rgba(245, 158, 11, 0.5);
  border-radius: 8px;
  padding: 8px 12px;
  font-size: 0.85rem;
  line-height: 1.6;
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
