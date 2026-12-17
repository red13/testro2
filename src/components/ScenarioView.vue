<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue'
import { nodes, connections, project, saveProject } from '../state/architecture'
import { type ScenarioIssue, type ScenarioList, formatIssue } from '../shared/scenario'

// シナリオの一覧と、YAML を直接編集するエディタ（#22）。
// 編集中は少し待ってから main で検証し、誤りの場所（区切り・ステップ番号・行）を一覧で出す

const list = ref<ScenarioList>({ dir: null, scenarios: [] })
const selected = ref<string | null>(null)
/** エディタの内容と、最後に読み込み・保存した内容（未保存の変更があるかの判定用） */
const text = ref('')
const savedText = ref('')
const issues = ref<ScenarioIssue[]>([])
const error = ref('')
const notice = ref('')
const newName = ref('')
const loaded = ref(false)

const api = () => (typeof window !== 'undefined' ? window.scenario : undefined)

const message = (err: unknown) =>
  (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

const dirty = computed(() => selected.value !== null && text.value !== savedText.value)
const current = computed(() => list.value.scenarios.find(s => s.file === selected.value) ?? null)

const run = async (action: () => Promise<void>) => {
  error.value = ''
  try {
    await action()
  } catch (err) {
    error.value = message(err)
  }
}

const refresh = () => run(async () => {
  const s = api()
  if (!s) {
    error.value = 'シナリオは Electron アプリとして起動したときだけ使えます'
    return
  }
  list.value = await s.list()
  loaded.value = true
  if (selected.value && !list.value.scenarios.some(x => x.file === selected.value)) {
    // ほかで削除・名前変更された
    selected.value = null
    text.value = savedText.value = ''
    issues.value = []
  }
})

/** 未保存の変更があれば、捨ててよいか確認する */
const confirmDiscard = () => !dirty.value || window.confirm(`「${selected.value}」への変更は保存されていません。破棄しますか？`)

const open = (file: string) => run(async () => {
  if (file === selected.value || !confirmDiscard()) return
  const result = await api()!.read(file)
  selected.value = file
  text.value = savedText.value = result.text
  issues.value = result.issues
  notice.value = ''
})

const save = () => run(async () => {
  if (!selected.value) return
  const content = text.value
  issues.value = await api()!.save(selected.value, content)
  savedText.value = content
  notice.value = issues.value.length > 0 ? '保存しました（誤りがあります）' : '保存しました'
  await refresh()
})

const create = () => run(async () => {
  if (!confirmDiscard()) return
  const file = await api()!.create(newName.value)
  newName.value = ''
  await refresh()
  selected.value = null
  await open(file)
})

const remove = () => run(async () => {
  if (!selected.value) return
  if (!(await api()!.remove(selected.value))) return
  selected.value = null
  text.value = savedText.value = ''
  issues.value = []
  await refresh()
})

// 編集中は、打ち終わるのを少し待ってから検証する
let timer: ReturnType<typeof setTimeout> | undefined
const validateSoon = () => {
  clearTimeout(timer)
  timer = setTimeout(() => void run(async () => {
    if (selected.value) issues.value = await api()!.validate(text.value)
  }), 300)
}
watch(text, () => {
  notice.value = ''
  validateSoon()
})

// プロジェクトのファイルや構成（ノード名・役割・コネクション）が変わったら、一覧と誤りを出し直す
watch(() => project.filePath, () => {
  selected.value = null
  text.value = savedText.value = ''
  issues.value = []
  void refresh()
})
watch([nodes, connections], () => {
  void refresh()
  validateSoon()
}, { deep: true })

const onKeydown = (e: KeyboardEvent) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
    e.preventDefault()
    void save()
  }
  // Tab で字下げする（YAML は字下げが意味を持つため、フォーカスを移さない）
  if (e.key === 'Tab' && !e.shiftKey) {
    e.preventDefault()
    const el = e.target as HTMLTextAreaElement
    const { selectionStart: start, selectionEnd: end } = el
    text.value = text.value.slice(0, start) + '  ' + text.value.slice(end)
    requestAnimationFrame(() => el.setSelectionRange(start + 2, start + 2))
  }
}

onMounted(refresh)
</script>

<template>
  <div class="scenarios">
    <div class="title-row">
      <h2>Scenarios</h2>
      <span v-if="list.dir" class="dir" :title="list.dir">{{ list.dir }}</span>
    </div>

    <p v-if="error" class="error">{{ error }}</p>

    <div v-if="loaded && !list.dir" class="empty">
      <p>シナリオはプロジェクトファイルと同じフォルダの <code>scenarios/</code> に置きます。先にプロジェクトを保存してください。</p>
      <button type="button" class="btn primary" @click="saveProject">プロジェクトを保存…</button>
    </div>

    <div v-else-if="loaded" class="layout">
      <aside class="list">
        <form class="new" @submit.prevent="create">
          <input v-model="newName" placeholder="新しいシナリオの名前" />
          <button type="submit" class="btn">作成</button>
        </form>
        <p v-if="list.scenarios.length === 0" class="hint">シナリオはまだありません</p>
        <button v-for="s in list.scenarios" :key="s.file" type="button" class="item"
                :class="{ active: s.file === selected, invalid: s.issues.length > 0 }"
                @click="open(s.file)">
          <span class="name">{{ s.name ?? '（名前なし）' }}</span>
          <span class="meta">
            <span>{{ s.file }}</span>
            <span v-if="s.issues.length > 0" class="bad">誤り {{ s.issues.length }} 件</span>
            <span v-else>{{ s.steps }} ステップ</span>
            <span v-for="r in s.req" :key="r" class="req">{{ r }}</span>
          </span>
        </button>
      </aside>

      <section v-if="selected" class="editor">
        <div class="toolbar">
          <span class="file">{{ dirty ? '* ' : '' }}{{ selected }}</span>
          <span v-if="notice" class="notice">{{ notice }}</span>
          <span class="spacer" />
          <button type="button" class="btn primary" :disabled="!dirty" title="Ctrl+S" @click="save">保存</button>
          <button type="button" class="btn danger" @click="remove">削除…</button>
        </div>
        <textarea v-model="text" spellcheck="false" wrap="off" @keydown="onKeydown" />
        <div class="issues" :class="{ ok: issues.length === 0 }">
          <p v-if="issues.length === 0">誤りはありません<span v-if="current && !dirty">（{{ current.steps }} ステップ）</span></p>
          <ul v-else>
            <li v-for="(issue, i) in issues" :key="i">{{ formatIssue(issue) }}</li>
          </ul>
        </div>
      </section>
      <section v-else class="editor placeholder">
        <p class="hint">左の一覧からシナリオを選ぶか、名前を入れて作成してください。書き方は README の「シナリオ」を参照してください。</p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.scenarios {
  display: flex;
  flex-direction: column;
  gap: 16px;
  height: calc(100vh - 200px);
  min-height: 420px;
}

.title-row {
  display: flex;
  align-items: baseline;
  gap: 16px;
  min-width: 0;
}

h2 {
  font-size: 1.2rem;
  font-weight: 500;
  color: var(--text-main);
}

.dir, .meta, .file {
  font-family: ui-monospace, monospace;
  font-size: 0.8rem;
  color: var(--text-muted);
}

.dir {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.layout {
  display: flex;
  gap: 16px;
  flex: 1;
  min-height: 0;
}

.list {
  width: 280px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  overflow-y: auto;
}

.new {
  display: flex;
  gap: 6px;
  margin-bottom: 6px;
}

.new input {
  flex: 1;
  min-width: 0;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  color: var(--text-main);
  padding: 6px 10px;
  font-family: inherit;
}

.item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  text-align: left;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  padding: 10px 12px;
  color: var(--text-main);
  cursor: pointer;
  font-family: inherit;
}

.item:hover {
  background: rgba(255, 255, 255, 0.07);
}

.item.active {
  border-color: var(--accent);
  background: rgba(139, 92, 246, 0.12);
}

.item.invalid .name::before {
  content: '⚠ ';
  color: #f59e0b;
}

.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.bad {
  color: #f59e0b;
}

.req {
  border: 1px solid var(--border-color);
  border-radius: 999px;
  padding: 0 6px;
}

.editor {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.editor.placeholder {
  justify-content: center;
  align-items: center;
  border: 1px dashed var(--border-color);
  border-radius: 8px;
  padding: 24px;
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
}

.spacer {
  flex: 1;
}

.notice {
  color: var(--text-muted);
  font-size: 0.8rem;
}

textarea {
  flex: 1;
  min-height: 200px;
  resize: none;
  background: rgba(0, 0, 0, 0.35);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  color: var(--text-main);
  padding: 12px;
  font-family: ui-monospace, Consolas, monospace;
  font-size: 0.85rem;
  line-height: 1.5;
  tab-size: 2;
}

textarea:focus {
  outline: none;
  border-color: var(--accent);
}

.issues {
  max-height: 160px;
  overflow-y: auto;
  border: 1px solid rgba(245, 158, 11, 0.5);
  background: rgba(245, 158, 11, 0.08);
  border-radius: 8px;
  padding: 8px 12px;
  font-size: 0.85rem;
  color: #fbbf24;
}

.issues.ok {
  border-color: rgba(34, 197, 94, 0.4);
  background: rgba(34, 197, 94, 0.06);
  color: #4ade80;
}

.issues ul {
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
  color: var(--text-muted);
}

.hint {
  color: var(--text-muted);
  font-size: 0.85rem;
  line-height: 1.6;
}

code {
  font-family: ui-monospace, monospace;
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

.btn.primary {
  background: var(--accent);
  border-color: var(--accent);
}

.btn.primary:hover:not(:disabled) {
  background: var(--accent-hover);
}

.btn.danger:hover {
  border-color: #ef4444;
  color: #ef4444;
}

.error {
  color: #ef4444;
  font-size: 0.9rem;
}
</style>
