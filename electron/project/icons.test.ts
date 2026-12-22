import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MAX_ICON_BYTES, readIconDataUrl } from './icons'

// ユーザーの画像のアイコン（#66）を読む

describe('readIconDataUrl', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'testro2-icons-'))
  const projectFile = path.join(dir, 'p.testro.json')
  fs.mkdirSync(path.join(dir, 'icons'))
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="5"/></svg>'
  fs.writeFileSync(path.join(dir, 'icons', 'door.svg'), svg)
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  fs.writeFileSync(path.join(dir, 'icons', 'lamp.png'), png)

  it('相対パスは、プロジェクトファイルのフォルダから数える', () => {
    expect(readIconDataUrl('icons/door.svg', projectFile)).toBe(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`)
    expect(readIconDataUrl('icons/lamp.png', projectFile)).toBe(`data:image/png;base64,${png.toString('base64')}`)
  })

  it('絶対パスはそのまま読む', () => {
    expect(readIconDataUrl(path.join(dir, 'icons', 'lamp.png'), null)).toMatch(/^data:image\/png;base64,/)
  })

  it('.svg / .png 以外・見つからない・大きすぎるときは、理由を付けて失敗する', () => {
    expect(() => readIconDataUrl('icons/door.jpg', projectFile)).toThrow(/\.svg か \.png です/)
    expect(() => readIconDataUrl('icons/none.svg', projectFile)).toThrow(/見つかりません（icons\/none\.svg）/)
    fs.writeFileSync(path.join(dir, 'icons', 'big.png'), Buffer.alloc(MAX_ICON_BYTES + 1))
    expect(() => readIconDataUrl('icons/big.png', projectFile)).toThrow(/大きすぎます/)
  })
})
