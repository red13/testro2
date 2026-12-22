// ノードのアイコン（#66）を、画面の <img> に使える URL にする。
// 組み込みのアイコンはその場で作る。ユーザーの画像（.svg / .png）は main に読んでもらい（相対パスはプロジェクトのフォルダから）、
// 結果をプロジェクトのファイルごとに覚えておく

import { reactive } from 'vue'
import { builtinIconUrl, DEFAULT_ICON, isIconFile } from '../shared/nodeIcons'
import { project } from './architecture'

type Loaded = { url: string } | { error: string } | { loading: true }

/** キーは「プロジェクトファイル + 画像のパス」（相対パスはプロジェクトによって指す場所が変わるため） */
const cache = reactive(new Map<string, Loaded>())

const keyOf = (icon: string) => `${project.filePath ?? ''}\n${icon}`

const load = (icon: string, key: string) => {
  const api = typeof window !== 'undefined' ? window.project : undefined
  if (!api) {
    cache.set(key, { error: '画像のアイコンは Electron アプリとして起動したときだけ表示できます' })
    return
  }
  cache.set(key, { loading: true })
  api.iconData(icon).then(
    url => cache.set(key, { url }),
    err => cache.set(key, { error: err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err) }),
  )
}

/** アイコンの表示用の URL。画像が読めない・読み込み中のときは汎用のアイコン */
export const iconUrl = (icon: string | undefined): string => {
  if (!icon || !isIconFile(icon)) return builtinIconUrl(icon ?? DEFAULT_ICON)
  const key = keyOf(icon)
  const loaded = cache.get(key)
  // 描画の途中で状態を変えないよう、読み込みは描画のあとで始める
  if (!loaded) queueMicrotask(() => { if (!cache.has(key)) load(icon, key) })
  return loaded && 'url' in loaded ? loaded.url : builtinIconUrl(DEFAULT_ICON)
}

/** ユーザーの画像が読めなかったときの理由（読めていれば・組み込みなら null） */
export const iconError = (icon: string | undefined): string | null => {
  if (!icon || !isIconFile(icon)) return null
  const loaded = cache.get(keyOf(icon))
  return loaded && 'error' in loaded ? loaded.error : null
}

/** ユーザーの画像を読み直す（ファイルを差し替えたとき） */
export const reloadIcon = (icon: string) => {
  cache.delete(keyOf(icon))
}
