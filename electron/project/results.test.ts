import { describe, it, expect, beforeEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ScenarioRunResult } from '../../src/shared/scenario'
import { latestResults, readResult, resultsDir, saveResult } from './results'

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
})
