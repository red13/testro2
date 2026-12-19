/// <reference types="vite-plugin-electron/electron-env" />

declare namespace NodeJS {
  interface ProcessEnv {
    /**
     * The built directory structure
     *
     * ```tree
     * ├─┬─┬ dist
     * │ │ └── index.html
     * │ │
     * │ ├─┬ dist-electron
     * │ │ ├── main.js
     * │ │ └── preload.js
     * │
     * ```
     */
    APP_ROOT: string
    /** /dist/ or /public/ */
    VITE_PUBLIC: string
  }
}

// Used in Renderer process, expose in `preload.ts`
interface Window {
  /** デバイス間通信シミュレーションの API */
  sim: import('../src/shared/model').SimApi
  /** アプリの設定の API */
  settings: import('../src/shared/model').SettingsApi
  /** プロジェクト（構成の保持・保存・読み込み）の API */
  project: import('../src/shared/model').ProjectApi
  /** シナリオ（作成・編集・検証）の API */
  scenario: import('../src/shared/scenario').ScenarioApi
  /** Analytics & Reports（#97）の API */
  analytics: import('../src/shared/analytics').AnalyticsApi
}
