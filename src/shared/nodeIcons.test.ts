import { describe, it, expect } from 'vitest'
import { BUILTIN_ICONS, builtinIconSvg, builtinIconUrl, DEFAULT_ICON, isBuiltinIcon, isIconFile } from './nodeIcons'
import { createDefaultArchitecture } from './model'

// ノードの組み込みのアイコン（#66）

describe('組み込みのアイコンセット', () => {
  it('15 個あり、ID は重ならず、ファイル名と区別できる（英小文字だけ）', () => {
    const ids = BUILTIN_ICONS.map(i => i.id)
    expect(ids).toHaveLength(15)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) {
      expect(id).toMatch(/^[a-z]+$/)
      expect(isIconFile(id)).toBe(false)
    }
    for (const id of ['tester', 'gateway', 'zone', 'switch', 'lamp', 'lock', 'buzzer', 'monitor', 'processor']) expect(isBuiltinIcon(id)).toBe(true)
  })

  it('SVG は線だけ（塗りなし）で、同じ大きさ・線の太さ', () => {
    for (const { id } of BUILTIN_ICONS) {
      const svg = builtinIconSvg(id)
      expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 24 24" fill="none" stroke="#e4e4e7" stroke-width="1\.6"/)
      expect(svg).not.toMatch(/<script|fill="#/)
    }
  })

  it('知らない ID は汎用のアイコンにする', () => {
    expect(builtinIconSvg('no-such')).toBe(builtinIconSvg(DEFAULT_ICON))
    expect(builtinIconUrl('gateway')).toMatch(/^data:image\/svg\+xml;charset=utf-8,%3Csvg/)
  })

  it('最初の構成のノードは、すべて組み込みのアイコンを使う', () => {
    const icons = Object.fromEntries(createDefaultArchitecture().nodes.map(n => [n.name, n.icon]))
    expect(icons).toEqual({ Tester: 'tester', CGW: 'gateway', ZoneFront: 'zone', ZoneRear: 'zone', Switch: 'switch', Lamp: 'lamp', DoorLock: 'lock' })
    for (const icon of Object.values(icons)) expect(isBuiltinIcon(icon!)).toBe(true)
  })
})

describe('ユーザーの画像のファイルか', () => {
  it('.svg / .png（大文字・小文字を問わない）だけ', () => {
    for (const f of ['door.svg', 'icons/door.PNG', 'C:\\\\icons\\\\a.png']) expect(isIconFile(f)).toBe(true)
    for (const f of ['gateway', 'door.jpg', 'svg']) expect(isIconFile(f)).toBe(false)
  })
})
