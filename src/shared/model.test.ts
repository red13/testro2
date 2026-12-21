import { describe, it, expect } from 'vitest'
import { createDefaultArchitecture, isValidHistoryLimit, isValidNodeName, reducesHistory, uniqueNodeName } from './model'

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

describe('ノード名に使える文字（#114）', () => {
  it('英数字と - _ だけを受け付ける', () => {
    for (const ok of ['CGW', 'ZoneFront', 'zone_front', 'ECU-1', '_', '0']) expect(isValidNodeName(ok)).toBe(true)
    for (const ng of ['', 'Zone Front', '前方ゾーン', 'a,b', 'a;b', 'a/b', 'a.b', 'a\nb', ' CGW']) expect(isValidNodeName(ng)).toBe(false)
  })

  it('最初の構成のノード名は、すべて決まりに合う', () => {
    for (const n of createDefaultArchitecture().nodes) expect(isValidNodeName(n.name)).toBe(true)
  })

  it('重ならない名前は _ でつなぎ、決まりに合う', () => {
    expect(uniqueNodeName('NewNode', ['CGW'])).toBe('NewNode')
    expect(uniqueNodeName('NewNode', ['NewNode', 'NewNode_2'])).toBe('NewNode_3')
    expect(isValidNodeName(uniqueNodeName('NewNode', ['NewNode']))).toBe(true)
  })
})
