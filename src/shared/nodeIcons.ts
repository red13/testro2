// ノードの組み込みのアイコン（#66）。testro2 で自作した SVG で、アプリに同梱する（外部の素材は使わない）。
// 24×24、線の太さ 1.6、角を丸めた線だけのアイコン。暗い背景で見やすいよう、白っぽい線（色は付けない）

/** 線の色（テーマの文字色に近い白） */
const STROKE = '#e4e4e7'

/** 組み込みのアイコン（ID・名前・SVG の中身）。この順に一覧に並べる */
export const BUILTIN_ICONS = [
  {
    id: 'tester',
    label: 'テスター',
    body: '<rect x="6" y="2.5" width="12" height="19" rx="2"/><rect x="8.5" y="5" width="7" height="5" rx="0.8"/><path d="M9 14h2M13 14h2M9 17.5h2M13 17.5h2"/>',
  },
  {
    id: 'gateway',
    label: 'ゲートウェイ',
    body: '<rect x="8" y="8" width="8" height="8" rx="1.5"/><path d="M4 12h4M16 12h4M12 4v4M12 16v4"/><circle cx="3" cy="12" r="1.2"/><circle cx="21" cy="12" r="1.2"/><circle cx="12" cy="3" r="1.2"/><circle cx="12" cy="21" r="1.2"/>',
  },
  {
    id: 'zone',
    label: 'ゾーン ECU',
    body: '<rect x="2" y="3.5" width="20" height="17" rx="3" stroke-dasharray="2.2 2.2"/><rect x="7.5" y="8" width="9" height="8" rx="1.5"/><path d="M5 10h2.5M5 14h2.5M16.5 10H19M16.5 14H19"/>',
  },
  {
    id: 'ecu',
    label: 'ECU',
    body: '<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M7 17v3M12 17v3M17 17v3"/><path d="M7 9.5h5"/><circle cx="16.5" cy="10" r="1.2"/>',
  },
  {
    id: 'processor',
    label: 'プロセッサー',
    body: '<rect x="6" y="6" width="12" height="12" rx="1.5"/><rect x="9.5" y="9.5" width="5" height="5" rx="0.6"/><path d="M9 3v3M12 3v3M15 3v3M9 18v3M12 18v3M15 18v3M3 9h3M3 12h3M3 15h3M18 9h3M18 12h3M18 15h3"/>',
  },
  {
    id: 'sensor',
    label: 'センサー',
    body: '<circle cx="12" cy="12" r="2"/><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8"/>',
  },
  {
    id: 'switch',
    label: 'スイッチ',
    body: '<rect x="2.5" y="7.5" width="19" height="9" rx="4.5"/><circle cx="16.5" cy="12" r="2.6"/>',
  },
  {
    id: 'lamp',
    label: 'ランプ',
    body: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.7.5 1.1 1.3 1.1 2.1V16h5v-.1c0-.8.4-1.6 1.1-2.1A6 6 0 0 0 12 3z"/>',
  },
  {
    id: 'buzzer',
    label: 'ブザー',
    body: '<path d="M4 9.5v5h3.5L13 19V5L7.5 9.5z"/><path d="M16.5 9a4 4 0 0 1 0 6M19 6.5a7.5 7.5 0 0 1 0 11"/>',
  },
  {
    id: 'motor',
    label: 'モーター',
    body: '<rect x="2.5" y="7" width="13" height="10" rx="2"/><path d="M15.5 12h6"/><path d="M6.5 7v10M10.5 7v10"/>',
  },
  {
    id: 'lock',
    label: 'ドアロック',
    body: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11"/><path d="M12 15v2.5"/>',
  },
  {
    id: 'monitor',
    label: 'モニター',
    body: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M8.5 20.5h7M12 16v4.5"/>',
  },
  {
    id: 'pc',
    label: 'PC',
    body: '<rect x="5" y="5" width="14" height="10" rx="1"/><path d="M2.5 19h19l-1.6-4H4.1z"/>',
  },
  {
    id: 'server',
    label: 'クラウド・サーバー',
    body: '<path d="M7 18.5h10a4 4 0 0 0 .6-8 6 6 0 0 0-11.4-1.6A4.8 4.8 0 0 0 7 18.5z"/>',
  },
  {
    id: 'generic',
    label: '汎用',
    body: '<rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="12" cy="12" r="2"/>',
  },
] as const

export type BuiltinIconId = (typeof BUILTIN_ICONS)[number]['id']

/** アイコンを選んでいないとき・知らない ID のときに使うアイコン */
export const DEFAULT_ICON: BuiltinIconId = 'generic'

const BY_ID = new Map<string, (typeof BUILTIN_ICONS)[number]>(BUILTIN_ICONS.map(i => [i.id, i]))

/** 組み込みのアイコンの ID か */
export const isBuiltinIcon = (icon: string): icon is BuiltinIconId => BY_ID.has(icon)

/** 組み込みのアイコンの SVG（知らない ID は汎用のアイコン） */
export const builtinIconSvg = (id: string): string => {
  const icon = BY_ID.get(id) ?? BY_ID.get(DEFAULT_ICON)!
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${STROKE}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${icon.body}</svg>`
}

/** 組み込みのアイコンを <img> に使える data URL にする */
export const builtinIconUrl = (id: string): string => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(builtinIconSvg(id))}`

/** ユーザーの画像（SVG・PNG）のファイルか（組み込みのアイコンの ID ではないもの） */
export const isIconFile = (icon: string): boolean => /\.(svg|png)$/i.test(icon)
