import { describe, it, expect, beforeEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ScenarioRunResult } from '../../src/shared/scenario'
import { latestResults, pruneResults, readResult, resultHistory, resultsDir, saveResult } from './results'

// シナリオの実行結果のファイル（#38）

const result = (file: string, startedAt: number, outcome: ScenarioRunResult['outcome'] = 'passed'): ScenarioRunResult => ({
  file,
  id: 'id-1',
  name: 'PING / PONG',
  req: ['REQ-1'],
  outcome,
  startedAt,
  finishedAt: startedAt + 5,
  vt: 1000,
  steps: [
    { section: 'when', index: 0, label: 'send ctrl → gw text "PING"', status: 'passed', startVt: 0, endVt: 0 },
    {
      section: 'then', index: 0, label: 'expect gw → ctrl text "PONG"', status: outcome === 'passed' ? 'passed' : 'failed',
      startVt: 0, endVt: 1000, expected: 'gw → ctrl text "PONG"', actual: [{ vt: 0, from: 'gw', to: 'ctrl', bytes: [80, 73] }],
    },
  ],
  logFile: null,
})

let dir: string
beforeEach(() => {
  dir = resultsDir(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'testro2-results-')), 'p.testro.json'))
})

describe('結果ファイル', () => {
  it('プロジェクトファイルと同じフォルダの results/ に置く', () => {
    expect(resultsDir(path.join('work', 'p.testro.json'))).toBe(path.join('work', 'results'))
  })

  it('保存した結果を、そのまま読み戻せる（形式の名前とバージョン付きの JSON）', () => {
    const r = result('ping.yaml', new Date(2026, 11, 18, 9, 30, 15, 7).getTime(), 'failed')
    const file = saveResult(dir, r)
    expect(path.basename(file)).toBe('20261218-093015-007_ping.json')
    const json = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(json).toMatchObject({ format: 'testro2-scenario-result', version: 1, file: 'ping.yaml', outcome: 'failed' })
    expect(json.resultFile).toBeUndefined()
    expect(readResult(file)).toEqual({ ...r, resultFile: file })
  })

  it('同じ時刻の結果は上書きしない', () => {
    const r = result('ping.yaml', 1_000)
    const a = saveResult(dir, r)
    const b = saveResult(dir, r)
    expect(a).not.toBe(b)
    expect(path.basename(b)).toMatch(/_ping-2\.json$/)
  })

  it('シナリオごとに最新の結果を返す。testro2 の結果でないファイルは無視する', () => {
    saveResult(dir, result('ping.yaml', 1_000, 'failed'))
    saveResult(dir, result('ping.yaml', 3_000, 'passed'))
    saveResult(dir, result('other.yaml', 2_000, 'cancelled'))
    fs.writeFileSync(path.join(dir, 'memo.json'), '{"a":1}')
    fs.writeFileSync(path.join(dir, 'broken.json'), '{')
    const latest = latestResults(dir)
    expect(Object.keys(latest).sort()).toEqual(['other.yaml', 'ping.yaml'])
    expect(latest['ping.yaml']).toMatchObject({ startedAt: 3_000, outcome: 'passed' })
    expect(latest['other.yaml'].outcome).toBe('cancelled')
  })

  it('フォルダがなければ空', () => {
    expect(latestResults(dir)).toEqual({})
  })

  it('フォルダがなければ履歴も空', () => {
    expect(resultHistory(dir, 'id-1')).toEqual([])
    expect(pruneResults(dir, 'id-1')).toBe(0)
  })
})

describe('実行履歴（#24）', () => {
  const withId = (r: ScenarioRunResult, id: string, extra: Partial<ScenarioRunResult> = {}) => ({ ...r, id, ...extra })

  it('実行したときのシナリオの内容（source）も保存し、読み戻せる', () => {
    const r = { ...result('ping.yaml', 1_000), source: 'version: 1\nname: PING\n' }
    expect(readResult(saveResult(dir, r))?.source).toBe('version: 1\nname: PING\n')
  })

  it('シナリオの id が同じ結果を新しい順に返す。名前やファイル名を変えても同じ履歴（issue の完了条件）', () => {
    saveResult(dir, withId(result('ping.yaml', 1_000), 'id-1'))
    saveResult(dir, withId(result('ping.yaml', 3_000, 'failed'), 'id-1'))
    // 名前とファイル名を変えたあとの実行
    saveResult(dir, withId(result('renamed.yaml', 5_000), 'id-1', { name: '新しい名前' }))
    saveResult(dir, withId(result('other.yaml', 4_000), 'id-2'))
    const history = resultHistory(dir, 'id-1')
    expect(history.map(r => [r.startedAt, r.file, r.outcome])).toEqual([
      [5_000, 'renamed.yaml', 'passed'],
      [3_000, 'ping.yaml', 'failed'],
      [1_000, 'ping.yaml', 'passed'],
    ])
    expect(history.every(r => r.resultFile && fs.existsSync(r.resultFile))).toBe(true)
  })

  it('シナリオごとに新しいものから決まった数だけ残し、古いものを削除する。ほかのシナリオの結果は消さない', () => {
    for (let i = 1; i <= 5; i++) saveResult(dir, withId(result('ping.yaml', i * 1_000), 'id-1'))
    saveResult(dir, withId(result('other.yaml', 500), 'id-2'))
    expect(pruneResults(dir, 'id-1', 3)).toBe(2)
    expect(resultHistory(dir, 'id-1').map(r => r.startedAt)).toEqual([5_000, 4_000, 3_000])
    expect(resultHistory(dir, 'id-2')).toHaveLength(1)
    expect(pruneResults(dir, 'id-1', 3)).toBe(0)
  })

  it('保持件数 0（無制限）なら削除しない。件数を減らすと、超えた分をまとめて削除する（#84）', () => {
    for (const t of [1_000, 2_000, 3_000, 4_000, 5_000]) saveResult(dir, result('ping.yaml', t))
    expect(pruneResults(dir, 'id-1', 0)).toBe(0)
    expect(resultHistory(dir, 'id-1')).toHaveLength(5)
    expect(pruneResults(dir, 'id-1', 2)).toBe(3)
    expect(resultHistory(dir, 'id-1').map(r => r.startedAt)).toEqual([5_000, 4_000])
  })
})
