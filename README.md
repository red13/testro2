# testro2

組み込み開発向けのテスト環境を構築するためのデスクトップアプリです。

テスト対象のデバイスと、その周りのデバイス（テストランナー・スタブなど）を画面上にノードとして並べ、ノード同士をつないで、デバイス間の通信を PC 上で模擬します。各ノードは仮想デバイスとして実際に TCP で待ち受け、コネクションは実際の TCP ソケットでデータを送ります。

## できること

- **構成の編集**（System Architecture 画面）
  - ノード（デバイス）の追加・削除・ドラッグでの配置
  - ノードのデバイス情報（名前・種別・host・port）の編集
  - ノード同士の接続（コネクション）の追加・削除
  - 構成をプロジェクトファイル（`*.testro.json`）に保存・読み込み
- **通信の模擬**
  - Start / Stop で、全ノードを仮想デバイス（TCP サーバー）として起動・停止
  - コネクションを指定して、テキスト（UTF-8）または HEX でデータを送信
  - 各ノードに割り当てられたポートと、コネクションの状態（接続中・接続済み・切断・エラー）を画面に表示
- **通信ログ**
  - 送受信・接続状態の変化・エラーを画面下部のパネルに表示（時刻・送信元 → 送信先・HEX と ASCII）
  - シミュレーション1回（Start〜Stop）ごとに、ログを JSON Lines のファイルに記録

## 必要な環境

- Node.js 18 以上
- Windows / macOS / Linux

## はじめかた

```bash
npm install
npm run dev
```

`npm run dev` で開発用にアプリが起動します。

### ビルド

```bash
npm run build
```

型チェック（`vue-tsc`）→ ビルド（Vite）→ インストーラーの作成（electron-builder）を行います。インストーラーは `release/<バージョン>/` に出力されます。electron-builder は基本的に、配布先と同じ OS 上で実行してください。

## 使いかた

1. サイドバーの **System Architecture** を開く
2. **+ Add Node** でノードを追加し、右クリック →「Edit Configuration」で名前やデバイス情報を設定する
   - port を `0` にすると、起動時に空いているポートが自動で割り当てられる
3. 接続元のノードを右クリック →「Connect Node」を選び、接続先のノードをクリックする
   - 接続先を選んでいる間はキャンバス上部にバナーが出る。Esc または何もない所をクリックでキャンセル
4. ツールバーの **▶ Start** でシミュレーションを開始する
   - 実行中は構成を変更できない（ノードのドラッグのみ可）
5. コネクションの線を右クリック →「Send Data」で送信パネルを開き、データを送る
   - Text / HEX を切り替えられる。HEX は `01 02 FF` / `0102ff` / `0x01,0x02` の形式で入力
   - Ctrl+Enter（Mac は Cmd+Enter）でも送信できる
6. 画面下部の **Communication Log** で送受信を確認する
7. **■ Stop** で停止する

### 構成の保存・読み込み

ツールバーの **Save** / **Save As** で構成をプロジェクトファイル（`*.testro.json`、JSON 形式）に保存し、**Open** で読み込みます。

- ツールバーとウィンドウのタイトルに、現在のファイル名を表示します。保存していない変更があると、先頭に `*` が付きます
- 保存していない変更があるときに Open したりアプリを閉じたりすると、保存するか確認します
- シミュレーション実行中は Open できません
- 壊れたファイルや testro2 以外のファイルを開いた場合は、理由を表示して読み込みません（現在の構成はそのまま）

### 通信ログファイル

サイドバーの **Settings** で、ファイル出力の ON/OFF と保存先を設定できます（既定は ON）。

既定の保存先は、アプリのデータフォルダの `logs/` です。

| OS | 既定の保存先 |
|---|---|
| Windows | `%APPDATA%\testro2\logs` |
| macOS | `~/Library/Application Support/testro2/logs` |
| Linux | `~/.config/testro2/logs` |

ファイル名は開始時刻（例: `20261214-130501.jsonl`）で、1行に1つのイベントを JSON で記録します。

```json
{"at":"2026-12-14T13:05:01.123+09:00","type":"sent","from":"Device1","to":"Device2","connectionId":"...","size":5,"hex":"48 65 6C 6C 6F"}
```

| type | 内容 |
|---|---|
| `start` | 1行目。構成（ノード・コネクション） |
| `listening` | 実際に割り当てられたポート |
| `sent` / `received` | 送信・受信したデータ |
| `linkState` | コネクションの状態変化 |
| `error` | エラー |
| `stop` | 最終行 |

## 制限事項

- 通信は TCP のみで、同じ PC 内（localhost）での模擬を前提としています
- TCP はデータの区切りを保たないため、続けて送ったデータが受信側で1回分にまとまって届くことがあります（フレーミングは未対応）

## ディレクトリ構成

```
electron/            Electron の main プロセス
  main.ts            ウィンドウ作成・IPC の登録
  preload.ts         画面に公開する API（window.sim / window.settings / window.project）
  settings.ts        アプリ設定の保存・読み込み
  project/
    store.ts         構成の正本（検証・変更通知・保存・読み込み）
  sim/               通信の模擬
    device.ts        仮想デバイス（TCP サーバー）
    link.ts          コネクション（TCP クライアント）
    manager.ts       デバイスとコネクションの起動・停止・送受信
    handlers.ts      IPC から呼ばれる処理
    logWriter.ts     通信ログファイルの書き出し
src/                 画面（Vue 3）
  components/        画面の部品
  state/             画面の状態（構成・シミュレーション・通信ログ）
  shared/            画面と main で共用する型と処理
```

## 技術スタック

Electron / Vue 3 / TypeScript / Vite / electron-builder

プロジェクトのひな形（Vue 3 + TypeScript + Vite）の説明は [readme_vue3.md](readme_vue3.md) にあります。

## 開発の進めかた

- 開発は `develop` ブランチで行い、リリース時に `main` へマージします
- 作業は Issue 単位でブランチを切り（例: `feature/20-log-file`）、`develop` への Pull Request でマージします
- `develop` / `main` への Pull Request では、GitHub Actions でテストと型チェックが自動で実行されます

### テスト

```bash
npm test
```

テストには [Vitest](https://vitest.dev/) を使っています。テストファイルは対象のすぐ隣に `*.test.ts` で置きます（例: `electron/engine/engine.test.ts`）。設定は `vitest.config.ts` です。

- 対象は main プロセス側と、画面と共用のコード（Node.js で動く部分）です
- 通信の模擬のテストは、実際に `127.0.0.1` で TCP の待ち受け・接続を行います
- 仮想時間の実行エンジンは「同じ入力なら毎回同じ順序・同じ結果になる」ことが要なので、処理順そのものもテストで固定しています。処理順を意図して変えた場合は、テストの期待値も合わせて更新してください
