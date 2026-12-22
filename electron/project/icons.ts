import fs from 'node:fs'
import path from 'node:path'
import { isIconFile } from '../../src/shared/nodeIcons'

/** ユーザーの画像の大きさの上限（アイコンなので小さくてよい。大きな画像を画面に送らないため） */
export const MAX_ICON_BYTES = 1024 * 1024

/**
 * ユーザーの画像（#66）を、画面の <img> に使える data URL にする。
 * 相対パスはプロジェクトファイルのフォルダから数える（ライブラリのパスと同じ。未保存なら今のフォルダから）。
 * .svg / .png 以外・見つからない・大きすぎるときは、理由を付けて失敗する
 */
export const readIconDataUrl = (icon: string, projectFile: string | null): string => {
  if (!isIconFile(icon)) throw new Error(`アイコンの画像は .svg か .png です（${icon}）`)
  const file = path.isAbsolute(icon) || path.win32.isAbsolute(icon) || !projectFile
    ? icon
    : path.resolve(path.dirname(projectFile), icon)
  let size: number
  try {
    size = fs.statSync(file).size
  } catch {
    throw new Error(`アイコンの画像が見つかりません（${icon}）`)
  }
  if (size > MAX_ICON_BYTES) throw new Error(`アイコンの画像が大きすぎます（${icon}。1MB まで）`)
  const type = /\.svg$/i.test(file) ? 'image/svg+xml' : 'image/png'
  return `data:${type};base64,${fs.readFileSync(file).toString('base64')}`
}
