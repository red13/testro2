import fs from 'node:fs'
import path from 'node:path'
import { load } from 'js-yaml'
import { INTERFACE_FILE_NAME, type InterfaceLoad, parseInterfaces } from '../../src/shared/interfaces'

/** プロジェクトファイルの場所から、インタフェースの定義ファイル（#123）の場所を決める */
export const interfaceFile = (projectFile: string): string => path.join(path.dirname(projectFile), INTERFACE_FILE_NAME)

/**
 * インタフェースの定義（#123）を読む。プロジェクトが未保存・ファイルがないときは null（定義なし）。
 * YAML の誤りや定義の誤りは errors に入れる（誤りのない部分は使う）
 */
export const loadInterfaces = (projectFile: string | null): InterfaceLoad | null => {
  if (!projectFile) return null
  let text: string
  try {
    text = fs.readFileSync(interfaceFile(projectFile), 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    return { set: null, errors: [`読み込めません: ${(err as Error).message}`] }
  }
  try {
    return parseInterfaces(load(text))
  } catch (err) {
    const e = err as { reason?: string; message?: string }
    return { set: null, errors: [`YAML の書き方が正しくありません: ${e.reason ?? e.message ?? String(err)}`] }
  }
}
