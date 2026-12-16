import { describe, it, expect, beforeEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSettingsStore } from './settings'

const DEFAULTS = { log: { enabled: true, dir: '' }, library: { gccPath: '' } }

describe('createSettingsStore', () => {
  let file: string

  beforeEach(() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'testro2-settings-'))
    file = path.join(dir, 'nested', 'settings.json')
  })

  it('ファイルがなければ既定値', () => {
    expect(createSettingsStore(file).get()).toEqual(DEFAULTS)
  })

  it('更新は保存され、次に作ったときに読み込まれる', () => {
    const store = createSettingsStore(file)
    store.update({ log: { enabled: false } })
    store.update({ log: { dir: '  /tmp/mylogs  ' } })
    expect(createSettingsStore(file).get()).toEqual({ log: { enabled: false, dir: '/tmp/mylogs' }, library: { gccPath: '' } })
  })

  it('get の戻り値を書き換えても内部の設定は変わらない', () => {
    const store = createSettingsStore(file)
    store.get().log.enabled = false
    expect(store.get().log.enabled).toBe(true)
  })

  it('gcc の場所を保存できる', () => {
    const store = createSettingsStore(file)
    store.update({ library: { gccPath: ' D:\\msys64\\ucrt64\\bin\\gcc.exe ' } })
    expect(createSettingsStore(file).get().library.gccPath).toBe('D:\\msys64\\ucrt64\\bin\\gcc.exe')
  })

  it('型が違う値は無視する', () => {
    const store = createSettingsStore(file)
    store.update({ log: { enabled: 'yes' as unknown as boolean, dir: 1 as unknown as string } })
    expect(store.get()).toEqual(DEFAULTS)
  })

  it('壊れたファイルでも既定値で起動する', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{ broken')
    expect(createSettingsStore(file).get()).toEqual(DEFAULTS)
  })

  it('一部だけのファイルは、足りない項目を既定値で補う', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{"log":{"enabled":false}}')
    expect(createSettingsStore(file).get()).toEqual({ log: { enabled: false, dir: '' }, library: { gccPath: '' } })
  })
})
