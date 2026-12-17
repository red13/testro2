# testro2

組み込み開発向けのテスト環境を構築するためのデスクトップアプリです。

テスト対象のデバイスと、その周りのデバイス（テストランナー・スタブなど）を画面上にノードとして並べ、ノード同士をつないで、デバイス間の通信を PC 上で模擬します。テスト対象のノードにはユーザーのコード（MSYS2 の gcc でビルドしたライブラリ）を載せて動かせます。通信は testro2 が管理する仮想時間で動くので、周期処理を含む構成でも毎回同じ順序・同じ結果になります。

## できること

- **構成の編集**（System Architecture 画面）
  - ノード（デバイス）の追加・削除・ドラッグでの配置
  - ノードのデバイス情報（名前・役割・種別・host・port）の編集
  - ノードの役割は **テスト対象**（ユーザーのコードを載せる）と **外部**（シナリオから操作・観測する、システムの外側のデバイス）。外部のノードは枠が点線
  - ノード同士の接続（コネクション）の追加・削除
  - 構成をプロジェクトファイル（`*.testro.json`）に保存・読み込み
- **シナリオ**（Scenarios 画面）
  - 要求ごとの確認手順を、前提（given）・操作（when）・結果（then）に分けて YAML で書く
  - 作成・編集・保存。書き方の誤り（存在しないノード名・不正なステップなど）は、どの区切りの何番目のステップかを表示する
  - シナリオの実行は今後対応（#23）
- **ユーザーのコードを動かす**
  - テスト対象のノードに、MSYS2（UCRT64）の gcc でビルドした **ライブラリ（`.a` / `.dll`）** を紐付けると、データを受信したときにライブラリの `on_receive` が呼ばれ、その応答が送信元へ返る
  - Start のたびに、testro2 のデバイスホストとライブラリを gcc でリンクして実行ファイルを作り、ノードごとに別プロセスで動かす（同じライブラリを複数のノードで使っても、変数はノードごとに独立）
  - ライブラリから `testro2_every` / `testro2_after` でタイマーを登録し、`testro2_send` で周期送信などができる（時刻は仮想時間）
  - ライブラリの `printf` などの出力は通信ログに記録される。ライブラリがクラッシュしても testro2 は止まらない
- **通信の模擬**
  - コネクションの方式は2種類：**内部キュー**（標準。仮想時間で動き、毎回同じ順序・同じ結果になる）と **TCP**（外部のプロセスや実機との接続用。実時間で動く）
  - Start / Stop でシミュレーションを開始・停止
  - コネクションを指定して、テキスト（UTF-8）または HEX でデータを送信
  - 各ノードに割り当てられたポートと、コネクションの状態（接続中・接続済み・切断・エラー）を画面に表示
- **通信ログ**
  - 送受信・接続状態の変化・エラーを画面下部のパネルに表示（時刻・送信元 → 送信先・HEX と ASCII）
  - シミュレーション1回（Start〜Stop）ごとに、ログを JSON Lines のファイルに記録

## 必要な環境

- Windows（当面のサポート対象）
- ライブラリを紐付ける場合は [MSYS2](https://www.msys2.org/) の UCRT64 環境の gcc（`pacman -S mingw-w64-ucrt-x86_64-gcc`）
- 開発する場合は Node.js 18 以上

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
4. 必要ならコネクションの線を右クリックして、方式（内部キュー / TCP）を選ぶ（新しいコネクションは内部キュー）
   - 線は、内部キューが実線、TCP が点線
5. ツールバーの **▶ Start** でシミュレーションを開始する
   - すべて内部キューなら仮想時間で、すべて TCP なら各ノードが実際にポートを開いて動く。2つの方式を混ぜた構成は開始できない
   - 実行中は構成を変更できない（ノードのドラッグのみ可）
6. コネクションの線を右クリック →「Send Data」で送信パネルを開き、データを送る
   - Text / HEX を切り替えられる。HEX は `01 02 FF` / `0102ff` / `0x01,0x02` の形式で入力
   - Ctrl+Enter（Mac は Cmd+Enter）でも送信できる
7. 画面下部の **Communication Log** で送受信を確認する
8. **■ Stop** で停止する

### ライブラリ（ユーザーのコード）を紐付ける

1. ライブラリに、受信時に呼ばれる関数 `on_receive` を実装する（形は [`electron/host/testro2.h`](electron/host/testro2.h) を参照）
   ```c
   // 戻り値: >0 = resp に書いた応答のバイト数（送信元へ返す） / 0 = 応答なし / <0 = エラー
   int on_receive(const char *from, const uint8_t *data, size_t len, uint8_t *resp, size_t resp_cap);
   ```
   周期処理などは、開始時に呼ばれる `testro2_init`（任意）でタイマーを登録する
   | 関数 | 内容 |
   |---|---|
   | `void testro2_init(void)` | （ライブラリが実装・任意）開始時（仮想時間 0）に1回呼ばれる |
   | `testro2_every(period_ms, fn)` | period_ms ごとに fn を呼ぶ。タイマー ID を返す |
   | `testro2_after(delay_ms, fn)` | delay_ms 後に1回だけ fn を呼ぶ |
   | `testro2_cancel(id)` | タイマーを止める |
   | `testro2_send(to, data, len)` | ノード名 to へ送る（受信への応答以外の送信） |
   | `testro2_now()` | 現在の仮想時間（ms） |

   これらは testro2 から呼ばれている間（`on_receive`・`testro2_init`・タイマーの関数の中）だけ使える
2. MSYS2 の UCRT64 環境の gcc で `.a` または `.dll` にビルドする（[`samples/echo`](samples/echo)、周期送信の例は [`samples/periodic`](samples/periodic) を参照）
   - `.dll` でも、`testro2_send` などを使うために追加のファイルやオプションは要りません（これらの関数は、実行時にデバイスホストから探して呼びます）
3. テスト対象のノードを右クリック →「Edit Configuration」→「ライブラリ」でファイルを選ぶ
4. gcc が既定の場所（`C:\msys64\ucrt64\bin\gcc.exe`）にない場合は、**Settings** の「ライブラリ」で指定する
5. コネクションを内部キューにして Start する（ライブラリは内部キュー方式でだけ動く）

- ライブラリは OS のタイマーや sleep を使わないでください（時刻は testro2 が管理する仮想時間です。ライブラリが処理している間は、gdb でブレークしていても仮想時間は進みません）
- ビルドに失敗した場合は、gcc のエラーがツールバーに表示されます（マウスを乗せると全文）

### 構成の保存・読み込み

ツールバーの **Save** / **Save As** で構成をプロジェクトファイル（`*.testro.json`、JSON 形式）に保存し、**Open** で読み込みます。

- ツールバーとウィンドウのタイトルに、現在のファイル名を表示します。保存していない変更があると、先頭に `*` が付きます
- 保存していない変更があるときに Open したりアプリを閉じたりすると、保存するか確認します
- シミュレーション実行中は Open できません
- 壊れたファイルや testro2 以外のファイルを開いた場合は、理由を表示して読み込みません（現在の構成はそのまま）

### シナリオ

システムの外側から見える振る舞いが要求どおりかを確かめる手順を、**シナリオ**として書きます。1シナリオ = 1つの YAML ファイルで、プロジェクトファイルと同じフォルダの `scenarios/` に置きます（プロジェクトを保存してから使えます）。

サイドバーの **Scenarios** 画面で、名前を入れて「作成」するとひな形ができます。右側のエディタで直接書き、**保存**（Ctrl+S）します。書いている途中から誤りを下に表示します（誤りがあっても保存はできます）。

```yaml
version: 1
id: 6f1c0d2e-...            # 作成時に振られる ID（変えない）
name: 停止中に開始指令を受けたら起動を通知する
req: [REQ-012]              # 対応する要求の ID（任意）
given:                      # 前提を作る（任意）
  - send:   { from: ctrl, to: gw, json: { cmd: "reset" } }
  - expect: { from: gw, to: ctrl, json: { status: "idle" } }
when:                       # 操作
  - send:   { from: ctrl, to: gw, json: { cmd: "start" } }
then:                       # 結果
  - expect:      { from: gw, to: ctrl, json: { status: "running" }, within: 500ms }
  - expect_none: { to: alarm }
```

| 操作 | 内容 | 書ける項目 |
|---|---|---|
| `send` | `from` から `to` へデータを送る | `from`・`to`（必須）、データ（必須） |
| `expect` | 期待する受信が `to` に来ることを確かめる | `to`（必須）、`from`・データ・`within` / `until`（任意） |
| `expect_none` | 受信が `to` に来ないことを確かめる | `expect` と同じ |

- ノードはプロジェクト内の**名前**で指定します（そのためノード名は重複できません）
- シナリオから送る・受信を確かめるのは**外部**のノードだけです（`send` の `from`、`expect` / `expect_none` の `to` は外部のノード）。テスト対象のノード同士のやり取りは判定に使いません
- `send` / `expect` の2つのノードの間にはコネクションが必要です（向きは問いません）
- データは次のどれか1つで書きます

  | キー | 例 | 内容 |
  |---|---|---|
  | `text` | `text: "PING"` | テキスト（UTF-8） |
  | `bytes` | `bytes: "01 02 ff"` | 16進。`expect` では `**` でその1バイトを問わない（例 `"01 ** ff"`） |
  | `json` | `json: { cmd: "start" }` | 構造化データ。JSON 文字列（UTF-8）として送る |

- 判定の範囲は `within`（仮想時間で区切る。例 `500ms`・`2s`・`3 cycles`）か `until`（区切りになる受信。例 `until: { from: gw, json: { status: "stopped" } }`）で指定します。範囲の扱い・`json` の部分一致・`expect_none` の判定は、シナリオの実行（#23 ほか）とあわせて対応します

### 通信ログファイル

サイドバーの **Settings** で、ファイル出力の ON/OFF と保存先を設定できます（既定は ON）。

既定の保存先は、アプリのデータフォルダの `logs/` です。

| OS | 既定の保存先 |
|---|---|
| Windows | `%APPDATA%\testro2\logs` |
| macOS | `~/Library/Application Support/testro2/logs` |
| Linux | `~/.config/testro2/logs` |

ファイル名は開始時刻（例: `20261214-130501.jsonl`）で、1行に1つのイベントを JSON で記録します。内部キュー方式（仮想時間）で動かした場合は、各行の時刻を実際の時刻（`at`）ではなく仮想時間（`vt`、ミリ秒）で記録します（1行目だけは実行した日時）。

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

- TCP 方式は同じ PC 内（localhost）での模擬を前提としています
- TCP 方式はデータの区切りを保たないため、続けて送ったデータが受信側で1回分にまとまって届くことがあります（フレーミングは未対応）。内部キュー方式では1回の送信が1回の受信として届きます
- 内部キューと TCP を混ぜた構成は動かせません（[#44](https://github.com/red13/testro2/issues/44) で検討中）
- ライブラリを紐付けたノードは、内部キュー方式の構成でだけ動かせます
- Windows のインストーラーには署名をしていないため、実行時に SmartScreen の警告が表示されます（「詳細情報」→「実行」で起動できます）

## ディレクトリ構成

```
electron/            Electron の main プロセス
  main.ts            ウィンドウ作成・IPC の登録
  preload.ts         画面に公開する API（window.sim / window.settings / window.project / window.scenario）
  settings.ts        アプリ設定の保存・読み込み
  project/
    store.ts         構成の正本（検証・変更通知・保存・読み込み）
    scenarios.ts     シナリオファイル（scenarios/*.yaml）の読み書き
  engine/
    engine.ts        仮想時間の実行エンジン
  host/              デバイスホスト（ユーザーのライブラリを動かす）
    testro2_host.c   ライブラリとリンクする C のプログラム（testro2 と標準入出力でやり取り）
    testro2.h        ライブラリが実装する関数の宣言
    build.ts         gcc でのリンク
    deviceHost.ts    子プロセスとのやり取り
  sim/               通信の模擬
    device.ts        仮想デバイス（TCP サーバー）
    link.ts          コネクション（TCP クライアント）
    manager.ts       デバイスとコネクションの起動・停止・送受信
    handlers.ts      IPC から呼ばれる処理
    logWriter.ts     通信ログファイルの書き出し
samples/             ライブラリのサンプル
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
