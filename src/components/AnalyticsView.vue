<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import {
  JUDGED_OUTCOMES,
  TREND_DAYS,
  type AnalyticsReport,
  type JudgedOutcome,
} from '../shared/analytics'
import { OUTCOME_LABEL, REQUIREMENT_STATUS_LABEL, type ScenarioOutcome } from '../shared/scenario'

// Analytics & Reports（#97）。results/ のシナリオの実行結果をすべて読み、分析した結果を表示する。
// 分析は main プロセスで行い、ここでは表示だけをする

const report = ref<AnalyticsReport | null>(null)
const loading = ref(false)
const error = ref('')
const notice = ref('')

const api = () => (typeof window !== 'undefined' ? window.analytics : undefined)

const message = (err: unknown) =>
  (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

const load = async () => {
  const a = api()
  if (!a) {
    error.value = '分析は Electron アプリとして起動したときだけ使えます'
    return
  }
  loading.value = true
  error.value = ''
  try {
    report.value = await a.get()
  } catch (err) {
    error.value = `結果を読み込めませんでした: ${message(err)}`
  } finally {
    loading.value = false
  }
}

const exportMarkdown = async () => {
  notice.value = ''
  error.value = ''
  try {
    const file = await api()!.exportMarkdown()
    if (file) notice.value = `レポートを保存しました: ${file}`
  } catch (err) {
    error.value = `レポートを保存できませんでした: ${message(err)}`
  }
}

onMounted(load)

/** 結果の色（成功・失敗・前提エラー・エラー。明るさも変えて、色だけに頼らない） */
const COLORS: Record<JudgedOutcome | 'notRun', string> = {
  passed: '#4ade80',
  failed: '#f87171',
  precondition: '#fbbf24',
  error: '#c084fc',
  notRun: '#52525b',
}
const LEGEND = [...JUDGED_OUTCOMES.map(o => ({ key: o, label: OUTCOME_LABEL[o] })), { key: 'notRun' as const, label: '未実行' }]

const fmtTime = (t: number | null) => (t === null ? '—' : new Date(t).toLocaleString())
const fmtRate = (r: number | null) => (r === null ? '—' : `${r}%`)
const outcomeLabel = (o: ScenarioOutcome | null) => (o ? OUTCOME_LABEL[o] : '未実行')

const hasRuns = computed(() => (report.value?.totals.runs ?? 0) > 0)

/** 最新の結果の内訳（帯グラフ用。幅は %） */
const latestBar = computed(() => {
  const r = report.value
  if (!r) return []
  const total = r.totals.scenarios
  return LEGEND.map(l => ({ ...l, count: r.latest[l.key], width: total ? (r.latest[l.key] / total) * 100 : 0, color: COLORS[l.key] }))
    .filter(s => s.count > 0)
})

/** 日ごとの推移（棒グラフ用。高さは最大の日に対する %） */
const trendBars = computed(() => {
  const r = report.value
  if (!r) return []
  const max = Math.max(1, ...r.trend.map(d => d.runs))
  return r.trend.map(d => ({
    day: d.day.slice(5).replace('-', '/'),
    runs: d.runs,
    title: `${d.day}: 実行 ${d.runs} 回（${JUDGED_OUTCOMES.map(o => `${OUTCOME_LABEL[o]} ${d.counts[o]}`).join(' / ')}）`,
    segments: JUDGED_OUTCOMES.filter(o => d.counts[o] > 0).map(o => ({ key: o, height: (d.counts[o] / max) * 100, color: COLORS[o] })),
  }))
})

const reqCount = computed(() => report.value?.requirements.summary.length ?? 0)
</script>

<template>
  <div class="analytics">
    <div class="toolbar">
      <h2>Analytics &amp; Reports</h2>
      <div class="actions">
        <button type="button" :disabled="loading" @click="load">{{ loading ? '読み込み中…' : '更新' }}</button>
        <button type="button" :disabled="!report?.projectFile" @click="exportMarkdown">レポートを保存（Markdown）</button>
      </div>
    </div>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="notice" class="notice">{{ notice }}</p>

    <template v-if="report">
      <div v-if="!report.projectFile" class="card empty">
        プロジェクトを保存すると、シナリオの実行結果（プロジェクトと同じフォルダの results/）を分析して表示します。
      </div>
      <template v-else>
        <p class="meta">
          {{ fmtTime(report.generatedAt) }} 時点。results/ の実行結果 {{ report.totals.runs }} 件を分析しています
          <span v-if="report.totals.firstRunAt">（{{ fmtTime(report.totals.firstRunAt) }} 〜 {{ fmtTime(report.totals.lastRunAt) }}）</span>。
          <span v-if="report.totals.orphanRuns > 0">削除したシナリオの結果 {{ report.totals.orphanRuns }} 件は含めていません。</span>
        </p>

        <!-- 概要 -->
        <div class="tiles">
          <div class="tile">
            <p class="tile-label">シナリオ</p>
            <p class="tile-value">{{ report.totals.scenarios }}</p>
          </div>
          <div class="tile">
            <p class="tile-label">実行回数</p>
            <p class="tile-value">{{ report.totals.runs }}</p>
          </div>
          <div class="tile">
            <p class="tile-label">最新の結果での合格率</p>
            <p class="tile-value">{{ fmtRate(report.latestPassRate) }}</p>
          </div>
          <div class="tile">
            <p class="tile-label">要求の合格</p>
            <p class="tile-value">{{ report.requirements.counts.passed }}<span class="tile-sub"> / {{ reqCount }}</span></p>
          </div>
        </div>

        <div v-if="report.totals.scenarios === 0" class="card empty">シナリオがありません。Scenarios 画面でシナリオを作ってください。</div>
        <div v-else-if="!hasRuns" class="card empty">まだ実行結果がありません。Scenarios 画面でシナリオを実行すると、ここに分析が表示されます。</div>

        <template v-else>
          <div class="grid2">
            <!-- 最新の結果の内訳 -->
            <section class="card">
              <h3>最新の結果の内訳</h3>
              <p class="hint">各シナリオの最新の結果（{{ report.totals.scenarios }} 件）</p>
              <div class="stack" role="img" :aria-label="latestBar.map(s => `${s.label} ${s.count}`).join('、')">
                <span v-for="s in latestBar" :key="s.key" :style="{ width: `${s.width}%`, background: s.color }" :title="`${s.label} ${s.count}`"></span>
              </div>
              <ul class="legend">
                <li v-for="l in LEGEND" :key="l.key">
                  <span class="swatch" :style="{ background: COLORS[l.key] }"></span>{{ l.label }} <b>{{ report.latest[l.key] }}</b>
                </li>
              </ul>
            </section>

            <!-- 要求ごと -->
            <section class="card">
              <h3>要求ごとの結果</h3>
              <p class="hint">
                合格 {{ report.requirements.counts.passed }} / 不合格 {{ report.requirements.counts.failed }} /
                前提エラー {{ report.requirements.counts.precondition }} / 未テスト {{ report.requirements.counts.untested }}
              </p>
              <p v-if="reqCount === 0" class="hint">シナリオに要求 ID（req）が書かれていません。</p>
              <div v-else class="scroll">
                <table>
                  <thead><tr><th>要求</th><th>結果</th><th>シナリオ</th></tr></thead>
                  <tbody>
                    <tr v-for="q in report.requirements.summary" :key="q.req">
                      <td class="mono nowrap">{{ q.req }}</td>
                      <td class="nowrap"><span class="status" :class="q.status">{{ REQUIREMENT_STATUS_LABEL[q.status] }}</span></td>
                      <td class="muted">{{ q.scenarios.map(s => s.name).join('、') }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>
          </div>

          <!-- 推移 -->
          <section class="card">
            <h3>直近 {{ TREND_DAYS }} 日の推移</h3>
            <p class="hint">日ごとの実行回数と結果の内訳</p>
            <div class="trend" role="img" :aria-label="trendBars.map(b => `${b.day} ${b.runs} 回`).join('、')">
              <div v-for="b in trendBars" :key="b.day" class="trend-col" :title="b.title">
                <span class="trend-runs">{{ b.runs || '' }}</span>
                <div class="trend-bar">
                  <span v-for="s in b.segments" :key="s.key" :style="{ height: `${s.height}%`, background: s.color }"></span>
                </div>
                <span class="trend-day">{{ b.day }}</span>
              </div>
            </div>
          </section>

          <!-- シナリオごと -->
          <section class="card">
            <h3>シナリオごとの結果</h3>
            <p class="hint">最新が成功でないもの、連続して失敗しているもの、合格率が低いものから順に並べています。中断した実行は合格率に含めません。</p>
            <div class="scroll">
              <table>
                <thead>
                  <tr><th>シナリオ</th><th>最新</th><th class="num">合格率</th><th class="num">実行</th><th class="num">連続失敗</th><th class="num">結果の変化</th><th>最後の成功</th></tr>
                </thead>
                <tbody>
                  <tr v-for="s in report.scenarios" :key="s.file">
                    <td>{{ s.name }}<br><span class="muted mono">{{ s.file }}</span></td>
                    <td class="nowrap"><span class="outcome" :class="s.latest ?? 'notRun'">{{ outcomeLabel(s.latest) }}</span></td>
                    <td class="num">
                      <span class="rate"><span :style="{ width: `${s.passRate ?? 0}%` }"></span></span>
                      {{ fmtRate(s.passRate) }}
                    </td>
                    <td class="num">{{ s.runs }}</td>
                    <td class="num" :class="{ warn: s.failStreak > 0 }">{{ s.failStreak }}</td>
                    <td class="num">{{ s.changes }}</td>
                    <td class="muted">{{ fmtTime(s.lastPassedAt) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <!-- よく失敗するステップ -->
          <section class="card">
            <h3>よく失敗するステップ</h3>
            <p class="hint">失敗したステップを回数の多い順に。原因は、その回の結果と通信ログ（Scenarios 画面の「履歴」）で確かめられます。</p>
            <p v-if="report.failingSteps.length === 0" class="hint">失敗したステップはありません。</p>
            <div v-else class="scroll">
              <table>
                <thead><tr><th class="num">回数</th><th>シナリオ</th><th>ステップ</th><th>最後の失敗</th></tr></thead>
                <tbody>
                  <tr v-for="f in report.failingSteps" :key="`${f.file}-${f.section}-${f.index}-${f.label}`">
                    <td class="num">{{ f.count }}</td>
                    <td>{{ f.scenario }}</td>
                    <td><span class="muted">{{ f.section }} の {{ f.index + 1 }} 番目</span><br><code>{{ f.label }}</code></td>
                    <td class="muted">{{ fmtTime(f.lastAt) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        </template>
      </template>
    </template>
  </div>
</template>

<style scoped>
.analytics { display: flex; flex-direction: column; gap: 16px; }
.toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
.toolbar h2 { margin: 0; font-size: 1.2rem; font-weight: 500; color: var(--text-main); }
.actions { display: flex; flex-wrap: wrap; gap: 8px; }
button {
  min-height: 36px; padding: 0 14px; border-radius: 8px; border: 1px solid var(--border-color);
  background: rgba(255, 255, 255, 0.06); color: var(--text-main); cursor: pointer; font: inherit; font-size: 0.85rem;
}
button:hover:not(:disabled) { border-color: var(--accent); }
button:disabled { opacity: 0.5; cursor: default; }
.error { margin: 0; color: #f87171; font-size: 0.85rem; }
.notice { margin: 0; color: #4ade80; font-size: 0.85rem; word-break: break-all; }
.meta, .hint { margin: 0; color: var(--text-muted); font-size: 0.8rem; line-height: 1.6; }
.card {
  background: var(--bg-panel); border: 1px solid var(--border-color); border-radius: 12px;
  padding: 16px 18px; display: flex; flex-direction: column; gap: 10px; min-width: 0;
}
.card h3 { margin: 0; font-size: 0.95rem; font-weight: 600; color: var(--text-main); }
.empty { color: var(--text-muted); font-size: 0.9rem; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; }
.tile { background: var(--bg-panel); border: 1px solid var(--border-color); border-radius: 12px; padding: 14px 16px; }
.tile-label { margin: 0; color: var(--text-muted); font-size: 0.8rem; }
.tile-value { margin: 4px 0 0; color: var(--text-main); font-size: 1.6rem; font-weight: 600; }
.tile-sub { font-size: 0.95rem; color: var(--text-muted); font-weight: 400; }
.grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 16px; align-items: start; }
.stack { display: flex; height: 18px; border-radius: 6px; overflow: hidden; background: rgba(255, 255, 255, 0.05); }
.stack span { display: block; height: 100%; }
.legend { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 0.8rem; color: var(--text-muted); }
.legend li { display: flex; align-items: center; gap: 6px; }
.legend b { color: var(--text-main); font-weight: 600; }
.swatch { width: 10px; height: 10px; border-radius: 2px; display: inline-block; }
.trend { display: flex; gap: 6px; align-items: flex-end; height: 160px; padding-top: 4px; }
.trend-col { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 4px; height: 100%; min-width: 0; }
.trend-runs { font-size: 0.7rem; color: var(--text-muted); height: 14px; }
.trend-bar { flex: 1; width: 100%; max-width: 28px; display: flex; flex-direction: column-reverse; background: rgba(255, 255, 255, 0.03); border-radius: 4px 4px 0 0; overflow: hidden; }
.trend-bar span { display: block; width: 100%; }
.trend-day { font-size: 0.7rem; color: var(--text-muted); white-space: nowrap; }
.scroll { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: 0.85rem; color: var(--text-main); }
th { text-align: left; font-weight: 500; color: var(--text-muted); padding: 6px 8px; border-bottom: 1px solid var(--border-color); white-space: nowrap; }
td { padding: 6px 8px; border-bottom: 1px solid rgba(255, 255, 255, 0.04); vertical-align: top; }
.num { text-align: right; white-space: nowrap; }
.nowrap { white-space: nowrap; }
.muted { color: var(--text-muted); }
.mono, code { font-family: ui-monospace, 'Cascadia Code', Consolas, monospace; font-size: 0.8rem; }
code { color: #e4e4e7; word-break: break-all; }
.warn { color: #fbbf24; font-weight: 600; }
.rate { display: inline-block; width: 48px; height: 6px; margin-right: 6px; vertical-align: middle; border-radius: 3px; background: rgba(255, 255, 255, 0.08); overflow: hidden; }
.rate span { display: block; height: 100%; background: #4ade80; }
.outcome.passed, .status.passed { color: #4ade80; }
.outcome.failed, .status.failed { color: #f87171; }
.outcome.precondition, .status.precondition { color: #fbbf24; }
.outcome.error { color: #c084fc; }
.outcome.cancelled, .outcome.running, .outcome.notRun, .status.untested { color: var(--text-muted); }
</style>
