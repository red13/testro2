<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue'
import { DEFAULT_HISTORY_LIMIT, HISTORY_UNLIMITED } from '../shared/model'
import { nodes, connections, project, saveProject } from '../state/architecture'
import {
  type ScenarioIssue,
  type ScenarioList,
  type ScenarioRunResult,
  type StepStatus,
  OUTCOME_LABEL,
  REQUIREMENT_STATUS_LABEL,
  SECTION_LABEL,
  formatBytes,
  errorsOf,
  formatIssue,
  isWarning,
  summarizeRequirements,
  warningsOf,
} from '../shared/scenario'
import { scenarioRun, runScenario, cancelScenario, loadLatestResults } from '../state/scenarioRun'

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
/** 右側に出すもの（エディタ・実行結果・履歴） */
const tab = ref<'edit' | 'result' | 'history'>('edit')
/** 実行履歴（#24。新しい順） */
const history = ref<ScenarioRunResult[]>([])
/** Settings の保持件数（#84。0 は無制限） */
const historyLimit = ref(DEFAULT_HISTORY_LIMIT)
const loadHistoryLimit = async () => {
  try {
    const s = typeof window !== 'undefined' ? window.settings : undefined
    if (s) historyLimit.value = (await s.get()).settings.history.limit
  } catch {
    // 表示用なので、読めなければ既定値のまま
  }
}
/** 履歴から選んで「実行結果」に出している過去の結果（最新を出しているときは null） */
const viewing = ref<ScenarioRunResult | null>(null)

const api = () => (typeof window !== 'undefined' ? window.scenario : undefined)

const message = (err: unknown) =>
  (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

const dirty = computed(() => selected.value !== null && text.value !== savedText.value)
const current = computed(() => list.value.scenarios.find(s => s.file === selected.value) ?? null)
const latest = computed(() => (selected.value ? scenarioRun.results[selected.value] ?? null : null))
const result = computed(() => viewing.value ?? latest.value)
const running = computed(() => scenarioRun.running !== null)
/** 編集中のシナリオの誤り（直すまで実行できない）と注意（#92。実行はできる） */
const errors = computed(() => errorsOf(issues.value))
const warnings = computed(() => warningsOf(issues.value))
/** 実行できるか（保存済みで誤りがない。注意はあってもよい） */
const runnable = computed(() => current.value !== null && errorsOf(current.value.issues).length === 0 && !dirty.value)

/** 要求 ID ごとの結果（#40）。各シナリオの最新の結果から集計する */
const requirements = computed(() => summarizeRequirements(list.value.scenarios, scenarioRun.results))

const STATUS_ICON: Record<StepStatus, string> = { pending: '○', running: '◌', passed: '✓', failed: '✗', skipped: '–' }

/** 結果のステップを区切りごとにまとめる */
const resultSections = computed(() => {
  const r = result.value
  if (!r) return []
  return (['given', 'when', 'then'] as const)
    .map(section => ({ section, label: SECTION_LABEL[section], steps: r.steps.filter(s => s.section === section) }))
    .filter(g => g.steps.length > 0)
})

/** 実時間での所要時間（表示用） */
const duration = (r: ScenarioRunResult) => (r.finishedAt === undefined ? '' : `${r.finishedAt - r.startedAt}ms`)

/** 選んでいるシナリオの実行履歴を読み直す */
const loadHistory = () => guard(async () => {
  history.value = selected.value ? await api()!.history(selected.value) : []
})

/** 履歴の1件を「実行結果」に出す */
const showPast = (r: ScenarioRunResult) => {
  viewing.value = r
  tab.value = 'result'
}

const openLog = (r: { resultFile?: string }) => guard(async () => {
  if (r.resultFile) await api()!.openLog(r.resultFile)
})

const elapsed = (start?: number, end?: number) => (start === undefined ? '' : `${start}ms${end !== undefined && end !== start ? ` → ${end}ms` : ''}`)

const run = async () => {
  if (!selected.value || running.value) return
  if (dirty.value) await save()
  if (!runnable.value) {
    error.value = 'シナリオに誤りがあるため実行できません'
    return
  }
  tab.value = 'result'
  viewing.value = null
  await runScenario(selected.value)
  await loadHistory()
}

const guard = async (action: () => Promise<void>) => {
  error.value = ''
  try {
    await action()
  } catch (err) {
    error.value = message(err)
  }
}

const refresh = () => guard(async () => {
  const s = api()
  if (!s) {
    error.value = 'シナリオは Electron アプリとして起動したときだけ使えます'
    return
  }
  list.value = await s.list()
  loaded.value = true
  await loadLatestResults(false)
  if (selected.value && !list.value.scenarios.some(x => x.file === selected.value)) {
    // ほかで削除・名前変更された
    selected.value = null
    text.value = savedText.value = ''
    issues.value = []
  }
})

/** 未保存の変更があれば、捨ててよいか確認する */
const confirmDiscard = () => !dirty.value || window.confirm(`「${selected.value}」への変更は保存されていません。破棄しますか？`)

const open = (file: string) => guard(async () => {
  if (file === selected.value || !confirmDiscard()) return
  const loadedFile = await api()!.read(file)
  selected.value = file
  text.value = savedText.value = loadedFile.text
  issues.value = loadedFile.issues
  notice.value = ''
  viewing.value = null
  history.value = []
  tab.value = scenarioRun.results[file] ? 'result' : 'edit'
  await loadHistory()
})

const save = () => guard(async () => {
  if (!selected.value) return
  const content = text.value
  issues.value = await api()!.save(selected.value, content)
  savedText.value = content
  notice.value = errors.value.length > 0 ? '保存しました（誤りがあります）'
    : warnings.value.length > 0 ? '保存しました（注意があります）' : '保存しました'
  await refresh()
})

const create = () => guard(async () => {
  if (!confirmDiscard()) return
  const file = await api()!.create(newName.value)
  newName.value = ''
  await refresh()
  selected.value = null
  await open(file)
})

const remove = () => guard(async () => {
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
  timer = setTimeout(() => void guard(async () => {
    if (selected.value) issues.value = await api()!.validate(text.value)
  }), 300)
}
watch(text, () => {
  notice.value = ''
  validateSoon()
})

// プロジェクトのファイルや構成（ノード名・役割・コネクション）が変わったら、一覧と誤りを出し直す
watch(() => project.filePath, () => {
  void loadLatestResults(true)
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

onMounted(() => {
  void refresh()
  void loadHistoryLimit()
})
</script>

<template>
  <div class="scenarios">
    <div class="title-row">
      <h2>Scenarios</h2>
      <span v-if="list.dir" class="dir" :title="list.dir">{{ list.dir }}</span>
    </div>

    <p v-if="error || scenarioRun.error" class="error">{{ error || scenarioRun.error }}</p>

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
                :class="{ active: s.file === selected, invalid: errorsOf(s.issues).length > 0 }"
                @click="open(s.file)">
          <span class="name">{{ s.name ?? '（名前なし）' }}</span>
          <span class="meta">
            <span>{{ s.file }}</span>
            <span v-if="errorsOf(s.issues).length > 0" class="bad">誤り {{ errorsOf(s.issues).length }} 件</span>
            <span v-else>{{ s.steps }} ステップ</span>
            <span v-if="warningsOf(s.issues).length > 0" class="warn">注意 {{ warningsOf(s.issues).length }} 件</span>
            <span v-for="r in s.req" :key="r" class="req">{{ r }}</span>
            <span v-if="scenarioRun.results[s.file]" class="outcome" :class="scenarioRun.results[s.file].outcome">
              {{ OUTCOME_LABEL[scenarioRun.results[s.file].outcome] }}
            </span>
          </span>
        </button>

        <div v-if="requirements.length > 0" class="reqs">
          <h3>要求ごとの結果</h3>
          <div v-for="r in requirements" :key="r.req" class="req-row"
               :title="r.scenarios.map(s => `${s.name}: ${s.outcome ? OUTCOME_LABEL[s.outcome] : '未実行'}`).join('\n')">
            <span class="req-status" :class="r.status">{{ REQUIREMENT_STATUS_LABEL[r.status] }}</span>
            <span class="req-id">{{ r.req }}</span>
            <span class="meta">{{ r.scenarios.length }} シナリオ</span>
          </div>
        </div>
      </aside>

      <section v-if="selected" class="editor">
        <div class="toolbar">
          <span class="file">{{ dirty ? '* ' : '' }}{{ selected }}</span>
          <span v-if="notice" class="notice">{{ notice }}</span>
          <span class="tabs">
            <button type="button" :class="{ active: tab === 'edit' }" @click="tab = 'edit'">編集</button>
            <button type="button" :class="{ active: tab === 'result' }" @click="tab = 'result'">実行結果</button>
            <button type="button" :class="{ active: tab === 'history' }" @click="tab = 'history'; loadHistory(); loadHistoryLimit()">履歴</button>
          </span>
          <span class="spacer" />
          <button v-if="scenarioRun.running === selected" type="button" class="btn danger" @click="cancelScenario">Cancel</button>
          <button v-else type="button" class="btn run" :disabled="running || (!runnable && !dirty) || errors.length > 0"
                  :title="errors.length > 0 ? '誤りを直すと実行できます' : ''" @click="run">
            {{ dirty ? '保存して実行' : '▶ 実行' }}
          </button>
          <button type="button" class="btn primary" :disabled="!dirty" title="Ctrl+S" @click="save">保存</button>
          <button type="button" class="btn danger" :disabled="running" @click="remove">削除…</button>
        </div>

        <div v-if="tab === 'result'" class="result">
          <p v-if="!result" class="hint">まだ実行していません。「▶ 実行」で実行します（内部キュー方式の構成で、仮想時間を待たずに進めます）。</p>
          <template v-else>
            <p v-if="viewing" class="past">
              {{ new Date(viewing.startedAt).toLocaleString() }} の結果（履歴）を表示しています。
              <button type="button" class="link" @click="viewing = null">最新の結果を表示</button>
            </p>
            <div class="summary" :class="result.outcome">
              <span class="badge">{{ OUTCOME_LABEL[result.outcome] }}</span>
              <span>{{ result.name }}</span>
              <span class="spacer" />
              <span class="meta">仮想時間 {{ result.vt }}ms</span>
            </div>
            <p v-if="result.error" class="error">{{ result.error }}</p>
            <p v-if="result.outcome === 'precondition'" class="hint">
              given（前提）の手順で失敗したため、要求の判定（when / then）は行っていません。要求の不合格ではなく、テストの前提を作れなかったことを表します。
            </p>
            <div v-for="g in resultSections" :key="g.section" class="section">
              <h3>{{ g.label }}</h3>
              <div v-for="step in g.steps" :key="step.index" class="step" :class="step.status">
                <div class="step-line">
                  <span class="icon">{{ STATUS_ICON[step.status] }}</span>
                  <code>{{ step.label }}</code>
                  <span class="spacer" />
                  <span class="meta">{{ elapsed(step.startVt, step.endVt) }}</span>
                </div>
                <div v-if="step.status === 'failed' && (step.message || step.expected)" class="detail">
                  <p v-if="step.message">{{ step.message }}</p>
                  <table v-if="step.expected !== undefined">
                    <tbody>
                      <tr><th>期待値</th><td><code>{{ step.expected }}</code></td></tr>
                      <tr>
                        <th>実際の値</th>
                        <td>
                          <span v-if="!step.actual || step.actual.length === 0" class="none">（該当する受信なし）</span>
                          <div v-for="(m, i) in step.actual" :key="i">
                            <code>{{ m.vt }}ms {{ m.from }} → {{ m.to }} {{ formatBytes(m.bytes) }}</code>
                            <ul v-if="m.diff && m.diff.length > 0" class="diff">
                              <li v-for="d in m.diff" :key="d"><code>{{ d }}</code></li>
                            </ul>
                          </div>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
            <p class="meta">
              {{ new Date(result.startedAt).toLocaleString() }} に実行
              <span v-if="result.resultFile"><br />結果: {{ result.resultFile }}</span>
              <span v-if="result.logFile"><br />通信ログ: {{ result.logFile }}
                <button v-if="result.resultFile" type="button" class="link" @click="openLog(result)">開く</button>
              </span>
            </p>
            <details v-if="result.source" class="source">
              <summary>実行したときのシナリオ</summary>
              <pre>{{ result.source }}</pre>
            </details>
          </template>
        </div>

        <div v-if="tab === 'history'" class="result">
          <p v-if="history.length === 0" class="hint">保存された実行結果はまだありません。</p>
          <template v-else>
            <p class="meta">
              新しい順に {{ history.length }} 件。<template v-if="historyLimit === HISTORY_UNLIMITED">結果は削除せずにすべて残します。</template><template v-else>シナリオごとに直近 {{ historyLimit }} 件を残し、それより古いものは削除します。</template>（件数は Settings で変えられます）名前を変えても、同じシナリオ（id）の結果はここに並びます。
            </p>
            <table class="history">
              <thead>
                <tr><th>実行日時</th><th>結果</th><th>仮想時間</th><th>所要時間</th><th>名前</th></tr>
              </thead>
              <tbody>
                <tr v-for="r in history" :key="r.resultFile ?? r.startedAt" :class="{ active: viewing?.resultFile === r.resultFile }"
                    @click="showPast(r)">
                  <td>{{ new Date(r.startedAt).toLocaleString() }}</td>
                  <td><span class="outcome" :class="r.outcome">{{ OUTCOME_LABEL[r.outcome] }}</span></td>
                  <td>{{ r.vt }}ms</td>
                  <td>{{ duration(r) }}</td>
                  <td>{{ r.name }}</td>
                </tr>
              </tbody>
            </table>
          </template>
        </div>

        <textarea v-if="tab === 'edit'" v-model="text" spellcheck="false" wrap="off" @keydown="onKeydown" />
        <div v-if="tab === 'edit'" class="issues" :class="{ ok: issues.length === 0, warn: errors.length === 0 && warnings.length > 0 }">
          <p v-if="errors.length === 0">誤りはありません<span v-if="current && !dirty">（{{ current.steps }} ステップ）</span></p>
          <ul v-if="issues.length > 0">
            <li v-for="(issue, i) in issues" :key="i" :class="{ warning: isWarning(issue) }">
              <span class="level">{{ isWarning(issue) ? '注意' : '誤り' }}</span>{{ formatIssue(issue) }}
            </li>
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

.warn {
  color: #7dd3fc;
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

.issues.warn {
  border-color: rgba(56, 189, 248, 0.45);
  background: rgba(56, 189, 248, 0.06);
  color: #4ade80;
}

.issues li.warning {
  color: #7dd3fc;
}

.issues .level {
  font-weight: 600;
  margin-right: 6px;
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

.tabs {
  display: inline-flex;
  margin-left: 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  overflow: hidden;
}

.tabs button {
  background: transparent;
  border: none;
  color: var(--text-muted);
  padding: 4px 12px;
  cursor: pointer;
  font-family: inherit;
  font-size: 0.8rem;
}

.tabs button.active {
  background: rgba(255, 255, 255, 0.1);
  color: var(--text-main);
}

.btn.run {
  border-color: #22c55e;
  color: #4ade80;
}

.btn.run:hover:not(:disabled) {
  background: rgba(34, 197, 94, 0.15);
}

.outcome {
  border-radius: 999px;
  padding: 0 6px;
  font-family: inherit;
}

.outcome.passed { color: #4ade80; }
.outcome.failed, .outcome.error { color: #f87171; }
.outcome.precondition { color: #fbbf24; }
.outcome.cancelled, .outcome.running { color: var(--text-muted); }

.result {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  padding: 12px 16px;
}

.past {
  font-size: 0.85rem;
  color: #fbbf24;
}

.link {
  background: none;
  border: none;
  padding: 0 4px;
  color: var(--accent);
  cursor: pointer;
  text-decoration: underline;
  font: inherit;
}

.source summary {
  cursor: pointer;
  font-size: 0.8rem;
  color: var(--text-muted);
}

.source pre {
  margin-top: 6px;
  padding: 8px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.04);
  font-size: 0.8rem;
  overflow-x: auto;
  color: var(--text-main);
}

table.history {
  border-collapse: collapse;
  font-size: 0.85rem;
  color: var(--text-main);
}

table.history th {
  text-align: left;
  font-weight: 500;
  color: var(--text-muted);
  padding: 4px 8px;
  border-bottom: 1px solid var(--border-color);
}

table.history td {
  padding: 4px 8px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.04);
  white-space: nowrap;
}

table.history tbody tr {
  cursor: pointer;
}

table.history tbody tr:hover,
table.history tbody tr.active {
  background: rgba(255, 255, 255, 0.06);
}

.summary {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--text-main);
}

.badge {
  border-radius: 6px;
  padding: 2px 10px;
  font-weight: 600;
  background: rgba(255, 255, 255, 0.08);
}

.summary.passed .badge { background: rgba(34, 197, 94, 0.2); color: #4ade80; }
.summary.failed .badge, .summary.error .badge { background: rgba(239, 68, 68, 0.2); color: #f87171; }
.summary.cancelled .badge { background: rgba(148, 163, 184, 0.2); color: #cbd5e1; }
.summary.precondition .badge { background: rgba(245, 158, 11, 0.2); color: #fbbf24; }

.reqs {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.reqs h3 {
  font-size: 0.8rem;
  font-weight: 500;
  color: var(--text-muted);
  margin-bottom: 2px;
}

.req-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.85rem;
  color: var(--text-main);
}

.req-id {
  font-family: ui-monospace, monospace;
}

.req-status {
  min-width: 5.5em;
  text-align: center;
  border-radius: 6px;
  padding: 1px 6px;
  font-size: 0.75rem;
  background: rgba(255, 255, 255, 0.08);
  color: var(--text-muted);
}

.req-status.passed { background: rgba(34, 197, 94, 0.2); color: #4ade80; }
.req-status.failed { background: rgba(239, 68, 68, 0.2); color: #f87171; }
.req-status.precondition { background: rgba(245, 158, 11, 0.2); color: #fbbf24; }

.section h3 {
  font-size: 0.8rem;
  font-weight: 500;
  color: var(--text-muted);
  margin-bottom: 4px;
}

.step {
  padding: 4px 0;
  color: var(--text-main);
}

.step-line {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.85rem;
}

.icon {
  width: 1em;
  text-align: center;
}

.step.passed .icon { color: #4ade80; }
.step.failed .icon { color: #f87171; }
.step.running .icon { color: var(--accent); }
.step.pending, .step.skipped { color: var(--text-muted); }

.detail {
  margin: 6px 0 4px 24px;
  padding: 8px 12px;
  border-left: 2px solid #f87171;
  background: rgba(239, 68, 68, 0.06);
  font-size: 0.85rem;
  color: var(--text-main);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.detail th {
  text-align: left;
  font-weight: 500;
  color: var(--text-muted);
  padding-right: 12px;
  vertical-align: top;
  white-space: nowrap;
}

.none {
  color: var(--text-muted);
}

.diff {
  margin: 2px 0 4px 16px;
  color: #fbbf24;
}
</style>
