// IPC チャンネル名（main と preload で共用）
// preload は sandbox で動き node:net などを読めないため、このファイルは何も import しない
export const SIM_CHANNEL = {
  start: 'sim:start',
  stop: 'sim:stop',
  send: 'sim:send',
  event: 'sim:event',
} as const

export const SETTINGS_CHANNEL = {
  get: 'settings:get',
  update: 'settings:update',
  chooseLogDir: 'settings:chooseLogDir',
  openLogDir: 'settings:openLogDir',
  chooseGcc: 'settings:chooseGcc',
} as const

export const PROJECT_CHANNEL = {
  get: 'project:get',
  update: 'project:update',
  save: 'project:save',
  saveAs: 'project:saveAs',
  open: 'project:open',
  changed: 'project:changed',
  chooseLibrary: 'project:chooseLibrary',
  chooseIcon: 'project:chooseIcon',
  iconData: 'project:iconData',
} as const

export const SCENARIO_CHANNEL = {
  list: 'scenario:list',
  read: 'scenario:read',
  save: 'scenario:save',
  validate: 'scenario:validate',
  create: 'scenario:create',
  remove: 'scenario:remove',
  run: 'scenario:run',
  cancel: 'scenario:cancel',
  latestResults: 'scenario:latestResults',
  history: 'scenario:history',
  openLog: 'scenario:openLog',
  /** main → renderer：実行中のシナリオの進捗 */
  progress: 'scenario:progress',
} as const

/** Analytics & Reports（#97） */
export const ANALYTICS_CHANNEL = {
  get: 'analytics:get',
  exportMarkdown: 'analytics:exportMarkdown',
} as const
