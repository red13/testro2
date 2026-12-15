import fs from 'node:fs'
import path from 'node:path'
import { type AppSettings, DEFAULT_SETTINGS } from '../src/shared/model'

/**
 * アプリの設定を JSON ファイルに保存・読み込みする。
 * Electron に依存しないので、単体でテストできる。
 */
export const createSettingsStore = (filePath: string) => {
  const load = (): AppSettings => {
    try {
      const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'))
      // 足りない項目は既定値で補う（古い設定ファイルや一部壊れたファイルでも起動できるように）
      return {
        log: {
          enabled: typeof saved?.log?.enabled === 'boolean' ? saved.log.enabled : DEFAULT_SETTINGS.log.enabled,
          dir: typeof saved?.log?.dir === 'string' ? saved.log.dir : DEFAULT_SETTINGS.log.dir,
        },
      }
    } catch {
      return structuredClone(DEFAULT_SETTINGS)
    }
  }

  let current = load()

  return {
    get(): AppSettings {
      return structuredClone(current)
    },

    update(patch: { log?: Partial<AppSettings['log']> }): AppSettings {
      const log = patch?.log ?? {}
      current = {
        log: {
          enabled: typeof log.enabled === 'boolean' ? log.enabled : current.log.enabled,
          dir: typeof log.dir === 'string' ? log.dir.trim() : current.log.dir,
        },
      }
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      fs.writeFileSync(filePath, JSON.stringify(current, null, 2) + '\n')
      return structuredClone(current)
    },
  }
}

export type SettingsStore = ReturnType<typeof createSettingsStore>
