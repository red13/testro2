import fs from 'node:fs'
import path from 'node:path'
import { type AppSettings, type SettingsPatch, DEFAULT_SETTINGS, MAX_HISTORY_LIMIT, isValidHistoryLimit } from '../src/shared/model'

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
        library: {
          gccPath: typeof saved?.library?.gccPath === 'string' ? saved.library.gccPath : DEFAULT_SETTINGS.library.gccPath,
          coverage: typeof saved?.library?.coverage === 'boolean' ? saved.library.coverage : DEFAULT_SETTINGS.library.coverage,
        },
        history: {
          limit: isValidHistoryLimit(saved?.history?.limit) ? saved.history.limit : DEFAULT_SETTINGS.history.limit,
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

    update(patch: SettingsPatch): AppSettings {
      const log = patch?.log ?? {}
      const library = patch?.library ?? {}
      const history = patch?.history ?? {}
      // 保持件数は、誤った値を黙って無視せず知らせる（画面で入力した値がそのまま使われないと分かりにくいため）
      if (history.limit !== undefined && !isValidHistoryLimit(history.limit)) {
        throw new Error(`保持件数は 0（無制限）か、1〜${MAX_HISTORY_LIMIT} の整数で指定してください`)
      }
      current = {
        log: {
          enabled: typeof log.enabled === 'boolean' ? log.enabled : current.log.enabled,
          dir: typeof log.dir === 'string' ? log.dir.trim() : current.log.dir,
        },
        library: {
          gccPath: typeof library.gccPath === 'string' ? library.gccPath.trim() : current.library.gccPath,
          coverage: typeof library.coverage === 'boolean' ? library.coverage : current.library.coverage,
        },
        history: {
          limit: history.limit ?? current.history.limit,
        },
      }
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      fs.writeFileSync(filePath, JSON.stringify(current, null, 2) + '\n')
      return structuredClone(current)
    },
  }
}

export type SettingsStore = ReturnType<typeof createSettingsStore>
