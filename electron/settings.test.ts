import { describe, it, expect, beforeEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSettingsStore } from './settings'

const DEFAULTS = { log: { enabled: true, dir: '' }, library: { gccPath: '', coverage: false }, history: { limit: 100 } }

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
    expect(createSettingsStore(file).get()).toEqual({ log: { enabled: false, dir: '/tmp/mylogs' }, library: { gccPath: '', coverage: false }, history: { limit: 100 } })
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

  it('カバレッジのオン・オフを保存でき、gcc の場所の変更では変わらない（#70）', () => {
    const store = createSettingsStore(file)
    expect(store.get().library.coverage).toBe(false)
    store.update({ library: { coverage: true } })
    store.update({ library: { gccPath: 'gcc' } })
    expect(createSettingsStore(file).get().library).toEqual({ gccPath: 'gcc', coverage: true })
    store.update({ library: { coverage: 'yes' as unknown as boolean } })
    expect(store.get().library.coverage).toBe(true)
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
    expect(createSettingsStore(file).get()).toEqual({ log: { enabled: false, dir: '' }, library: { gccPath: '', coverage: false }, history: { limit: 100 } })
  })

  describe('実行履歴の保持件数（#84）', () => {
    it('既定は 100 件。古い設定ファイル（項目なし）も 100 件として読む', () => {
      expect(createSettingsStore(file).get().history.limit).toBe(100)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, JSON.stringify({ log: { enabled: true, dir: '' } }))
      expect(createSettingsStore(file).get().history.limit).toBe(100)
    })

    it('件数と無制限（0）を保存でき、次に作ったときに読み込まれる', () => {
      createSettingsStore(file).update({ history: { limit: 20 } })
      expect(createSettingsStore(file).get().history.limit).toBe(20)
      createSettingsStore(file).update({ history: { limit: 0 } })
      expect(createSettingsStore(file).get().history.limit).toBe(0)
      // ほかの項目を変えても保持件数は変わらない
      createSettingsStore(file).update({ log: { enabled: false } })
      expect(createSettingsStore(file).get().history.limit).toBe(0)
    })

    it('正しくない件数はエラーにし、設定を変えない', () => {
      const store = createSettingsStore(file)
      store.update({ history: { limit: 30 } })
      for (const bad of [-1, 1.5, 100_001, '10' as unknown as number]) {
        expect(() => store.update({ history: { limit: bad } })).toThrow(/保持件数/)
      }
      expect(store.get().history.limit).toBe(30)
    })

    it('ファイルの正しくない件数は既定値にする', () => {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, JSON.stringify({ history: { limit: -5 } }))
      expect(createSettingsStore(file).get().history.limit).toBe(100)
    })
  })
})
