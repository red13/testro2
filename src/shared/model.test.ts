import { describe, it, expect } from 'vitest'
import { isValidHistoryLimit, reducesHistory } from './model'

describe('実行履歴の保持件数（#84）', () => {
  it('0（無制限）か 1〜100000 の整数だけを受け付ける', () => {
    for (const ok of [0, 1, 100, 100_000]) expect(isValidHistoryLimit(ok)).toBe(true)
    for (const ng of [-1, 1.5, 100_001, NaN, '10', null]) expect(isValidHistoryLimit(ng)).toBe(false)
  })

  it('件数を減らす変更（無制限から件数ありも含む）を見分ける', () => {
    expect(reducesHistory(100, 50)).toBe(true)
    expect(reducesHistory(0, 100)).toBe(true)
    expect(reducesHistory(100, 100)).toBe(false)
    expect(reducesHistory(50, 100)).toBe(false)
    expect(reducesHistory(100, 0)).toBe(false)
  })
})
