import { OUTCOME_LABEL } from '../../src/shared/scenario'
import { formatEntry, type CliEntry } from './run'

// シナリオの結果の JUnit XML（#41）。CI（GitHub Actions など）のテスト結果の表示で読めるようにする。
//
// - 1回の実行 = 1つの <testsuite>（名前は testro2）、1シナリオ = 1つの <testcase>
// - classname はシナリオのファイル名、name はシナリオの名前
// - 失敗（failed）は <failure>。失敗したステップと期待値・実際の値を中身に入れる
// - 前提エラー（precondition）と、実行できなかったもの（書き方の誤り・ビルドの失敗など）は <error>
//   （要求の不合格ではなく、確かめられなかったことを表すため）
// - 要求 ID は <property name="req"> に入れる

/** XML の属性・本文に入れられる形にする（XML で使えない制御文字は取り除く） */
export const escapeXml = (text: string): string =>
  text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')

const seconds = (ms: number) => (Math.max(0, ms) / 1000).toFixed(3)

/** 結果を JUnit XML にする */
export const toJUnitXml = (entries: CliEntry[], options: { timestamp?: number } = {}): string => {
  const cases: string[] = []
  let failures = 0
  let errors = 0
  let totalMs = 0
  for (const entry of entries) {
    const r = entry.result
    const ms = r?.finishedAt !== undefined ? r.finishedAt - r.startedAt : 0
    totalMs += ms
    const name = r?.name ?? entry.file
    const detail = escapeXml(formatEntry(entry).slice(1).map(l => l.trim()).join('\n'))
    const props = r && r.req.length > 0
      ? `\n      <properties>\n${r.req.map(q => `        <property name="req" value="${escapeXml(q)}"/>`).join('\n')}\n      </properties>`
      : ''
    let body = ''
    if (!r || entry.error || r.outcome === 'error' || r.outcome === 'cancelled') {
      errors++
      const message = entry.error?.split('\n')[0] ?? r?.error?.split('\n')[0] ?? (r ? OUTCOME_LABEL[r.outcome] : 'エラー')
      body = `\n      <error message="${escapeXml(message)}" type="error">${detail}</error>`
    } else if (r.outcome === 'failed') {
      failures++
      const step = r.steps.find(s => s.status === 'failed')
      const message = step ? `${step.section} の ${step.index + 1} 番目: ${step.message ?? step.label}` : '失敗'
      body = `\n      <failure message="${escapeXml(message)}" type="failed">${detail}</failure>`
    } else if (r.outcome === 'precondition') {
      errors++
      const step = r.steps.find(s => s.status === 'failed')
      const message = `前提エラー（given で失敗）${step?.message ? `: ${step.message}` : ''}`
      body = `\n      <error message="${escapeXml(message)}" type="precondition">${detail}</error>`
    }
    const open = `    <testcase classname="${escapeXml(entry.file)}" name="${escapeXml(name)}" time="${seconds(ms)}"`
    cases.push(props || body ? `${open}>${props}${body}\n    </testcase>` : `${open}/>`)
  }
  const timestamp = new Date(options.timestamp ?? Date.now()).toISOString().replace(/\.\d{3}Z$/, '')
  const counts = `tests="${entries.length}" failures="${failures}" errors="${errors}" skipped="0" time="${seconds(totalMs)}"`
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="testro2" ${counts}>`,
    `  <testsuite name="testro2" ${counts} timestamp="${timestamp}">`,
    ...cases,
    '  </testsuite>',
    '</testsuites>',
    '',
  ].join('\n')
}
