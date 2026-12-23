import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { interfaceFile, loadInterfaces } from './interfaces'

// インタフェースの定義ファイル（#123）を読む

describe('loadInterfaces', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'testro2-if-'))
  const projectFile = path.join(dir, 'p.testro.json')

  it('未保存・ファイルがないときは null（定義なし）', () => {
    expect(loadInterfaces(null)).toBeNull()
    expect(loadInterfaces(projectFile)).toBeNull()
  })

  it('プロジェクトファイルと同じフォルダの interfaces.yaml を読む', () => {
    expect(interfaceFile(projectFile)).toBe(path.join(dir, 'interfaces.yaml'))
    fs.writeFileSync(interfaceFile(projectFile), 'messages:\n  Ping:\n    fields:\n      seq: integer\n')
    expect(loadInterfaces(projectFile)).toEqual({ set: { key: 'msg', messages: { Ping: { fields: { seq: { type: 'integer' } } } } }, errors: [] })
  })

  it('YAML の誤りは errors で返す', () => {
    fs.writeFileSync(interfaceFile(projectFile), 'messages: [\n')
    const r = loadInterfaces(projectFile)
    expect(r!.set).toBeNull()
    expect(r!.errors[0]).toMatch(/^YAML の書き方が正しくありません/)
  })
})
