import { defineConfig } from 'vitest/config'

// テスト専用の設定。vite.config.ts を使うと Electron のビルド用プラグインまで動くため、分けている
export default defineConfig({
  test: {
    // main プロセス側と共用コードのテスト（Node.js で動かす）
    include: ['electron/**/*.test.ts', 'src/**/*.test.ts'],
    environment: 'node',
    // TCP で実際に通信するテストがあるため、既定（5秒）より少し長めにする
    testTimeout: 15_000,
  },
})
