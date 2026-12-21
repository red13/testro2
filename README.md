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
  - 最初の構成は、自動車の E/E アーキテクチャ（ゾーン型）を模した 7 ノード。サンプルのシナリオ（`samples/zonal`）とサンプルライブラリですぐ試せる
- **シナリオ**（Scenarios 画面）
  - 要求ごとの確認手順を、前提（given）・操作（when）・結果（then）に分けて YAML で書く
  - 作成・編集・保存。書き方の誤り（存在しないノード名・不正なステップなど）は、どの区切りの何番目のステップかを表示する。誤りではないが見逃しにつながりやすい書き方（`expect` の後の `expect_none`）は「注意」として表示する（注意があっても実行できる）
  - 選んで実行し、各ステップの成功・失敗と、失敗したステップの期待値・実際の値を表示する（内部キュー方式の構成で、仮想時間を待たずに進める）
  - 順番を問わない確認（順不同グループ `unordered`）、シナリオごとの実行履歴（履歴タブ）、要求 ID ごとの結果
  - コマンドラインからの実行（`testro2.exe run`）と JUnit XML の出力で、CI でもシナリオを回せる
- **分析とレポート**（Results 画面の Analytics & Reports）
  - `results/` の実行結果をすべて読み込み、最新の結果の内訳・合格率、要求ごとの結果、直近 14 日の推移、シナリオごとの結果（合格率・連続失敗・結果の変化）、よく失敗するステップを表示する
  - 分析の結果を Markdown のレポートとして保存できる
- **ユーザーのコードを動かす**
  - テスト対象のノードに、MSYS2（UCRT64）の gcc でビルドした **ライブラリ（`.a` / `.dll`）** を紐付けると、データを受信したときにライブラリの `on_receive` が呼ばれ、その応答が送信元へ返る
  - Start のたびに、testro2 のデバイスホストとライブラリを gcc でリンクして実行ファイルを作り、ノードごとに別プロセスで動かす（同じライブラリを複数のノードで使っても、変数はノードごとに独立）
  - ライブラリから `testro2_every` / `testro2_after` でタイマーを登録し、`testro2_send` で周期送信などができる（時刻は仮想時間）
  - ライブラリの `printf` などの出力は通信ログに記録される。ライブラリがクラッシュしても testro2 は止まらない
  - gdb でのデバッグ（実行中のデバイスホストにアタッチ。起動直後から止めることもできる）と、gcov / lcov でのカバレッジの計測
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

### 最初の構成（ゾーン型の E/E アーキテクチャ）

プロジェクトを開いていないときは、自動車の E/E アーキテクチャ（ゾーン型）を模した構成で始まります。

```
 [Tester]                      ← 診断ツール（外部）
    │
  [CGW]                        ← セントラルゲートウェイ（テスト対象）
   ╱   ╲
[ZoneFront] [ZoneRear]         ← ゾーン ECU（テスト対象）
  │    │        │
[Switch] [Lamp] [DoorLock]     ← スイッチ・ランプ・ドアロック（外部）
```

- コネクションはすべて内部キューです（1 対 1 の接続なので、CAN のようなバスではなく、ゾーン型の中心の Ethernet などを模しています）
- テスト対象の3ノードに [red13/testro2-library-sample](https://github.com/red13/testro2-library-sample) のサンプルライブラリ（`cgw`・`zone_front`・`zone_rear`）を紐付けると、ランプ点灯・ドア解錠・診断の流れを動かせます。サンプルのシナリオと試しかたは [`samples/zonal`](samples/zonal/README.md) にあります
- 自分の構成を作るときは、ノードを消したり足したりして変えてください

### 構成を作って動かす

1. サイドバーの **System Architecture** を開く
2. **+ Add Node** でノードを追加し、右クリック →「Edit Configuration」で名前やデバイス情報を設定する
   - ノード名に使えるのは、**英数字と `-` `_` だけ**です（#114。例：`ZoneFront`・`zone_front`・`ECU-1`）。シナリオ・ライブラリ・実行ファイル名でノード名をそのまま使うためです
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
   - パスは、プロジェクトファイルのフォルダからの相対パス（例 `lib/libecu.a`）でも書けます。プロジェクトをリポジトリに置いて、別の PC や CI でも同じ構成で動かすときは相対パスにしてください
   - 「選択…」で選んだライブラリが、保存済みのプロジェクトファイルのフォルダの下にあれば、自動で相対パス（区切りは `/`）にして入れます。フォルダの外にあるとき・プロジェクトを保存していないときは、絶対パスのままです
4. gcc が既定の場所（`C:\msys64\ucrt64\bin\gcc.exe`）にない場合は、**Settings** の「ライブラリ」で指定する
5. コネクションを内部キューにして Start する（ライブラリは内部キュー方式でだけ動く）

- ライブラリは OS のタイマーや sleep を使わないでください（時刻は testro2 が管理する仮想時間です。ライブラリが処理している間は、gdb でブレークしていても仮想時間は進みません）
- ビルドに失敗した場合は、gcc のエラーがツールバーに表示されます（マウスを乗せると全文）
- デバイスホストの実行ファイルは、プロジェクトファイルと同じフォルダの `.testro2/host/` に、ノード名で `host-<ノード名>.exe` として作ります（#67。gdb でアタッチするときに、どのノードのものか分かるように）。プロジェクトを保存していないときは、アプリのデータフォルダの `host-build/` に作ります
  - Start のたびに作り直します。ノード名を変えたり、ノードを消したりして使わなくなった実行ファイルは、次の Start で消します
  - `.testro2/` はビルドのたびに作られるものなので、リポジトリには入れないでください（`.gitignore` に `.testro2/` を足してください）
  - 起動したデバイスホストのプロセス ID（PID）と実行ファイルのパスは、通信ログに `HOST` として出し、実行中はノードにも `PID 1234` と表示します（#68。実行ファイルのパスはマウスを乗せると表示）。gdb では `gdb -p <PID>` でアタッチできます
  - `testro2_init` など起動直後の処理をデバッグするときは、ノードの「Edit Configuration」で **「起動時にデバッガを待つ」** をオンにします（#69）。Start すると、そのノードのデバイスホストは、gdb がアタッチするまで動き始めずに待ちます（ノードには `アタッチ待ち` と表示）。通信ログの PID に `gdb -p <PID>` でアタッチし、ブレークポイントを置いてから `continue` すると動き始めます
    - アタッチを待つのは最大 **10 分**です（#104。ふだんの起動の上限は 10 秒）。10 分以内にアタッチされなければ、Start（シナリオの実行）は「デバッガがアタッチされませんでした」という失敗で終わります。すぐにやめたいときは、そのデバイスホスト（`host-<ノード名>.exe`）のプロセスを終了してください
    - デバッガを待つノードが複数あるときは、1つずつ順に起動するので、1つ目にアタッチして動き始めてから、2つ目の PID が出ます
    - この設定はプロジェクトファイルに保存されますが、コマンドラインからの実行（`testro2.exe run`）では待ちません
    - gdb でブレークしたまま Stop すると、3 秒待ってからデバイスホストを強制終了します
  - ユーザーの `.dll` はコピーせず、ビルドした場所から読み込みます（gdb がデバッグ情報からソースを見つけられるように）。そのため、シミュレーションの実行中は `.dll` が使用中になり、ライブラリ側で再ビルドできません。**Stop してからビルドしてください**

### カバレッジを取る（gcov / lcov）

シミュレーションやシナリオで動かしたときに、ライブラリのどこが実行されたかを lcov で確かめられます（#70）。

1. ライブラリを `--coverage` 付きでビルドする（コンパイルとリンクの両方。`.dll` は DLL のリンクにも付ける）
   ```sh
   gcc -c -g -O0 --coverage -o build/ecu.o src/ecu.c
   ar rcs build/libecu.a build/ecu.o
   ```
2. **Settings** の「ライブラリ」で **「カバレッジを取る」** をオンにする
3. Start → Stop（またはシナリオを実行）すると、ライブラリをビルドしたフォルダ（`.gcno` の隣）に `.gcda` が書き出される
4. ライブラリのリポジトリで、いつもどおり lcov で集計する
   ```sh
   lcov --capture --directory build --output-file coverage.info
   genhtml coverage.info --output-directory coverage-html
   ```

- testro2 のデバイスホスト自体は計測しません。オンのときは、ホストのリンクに gcov の実行時ライブラリ（`-lgcov`）を足すだけです。`--coverage` なしでビルドしたライブラリは、オンでも今どおり動きます
- 実行のたびに、同じ `.gcda` に足し合わされます（シナリオをまとめて流したあとの合計を見られます）。数え直すときは、ライブラリのリポジトリで `lcov --zerocounters --directory build` を実行してください
- 同じライブラリを複数のノードで使っても、Stop のときにデバイスホストを1つずつ終了させるので、`.gcda` は壊れず、両方の実行分が足し合わされます
- `.gcda` はデバイスホストが正常終了したときに書き出されます。ライブラリがクラッシュした場合や、終了に 30 秒以上かかって強制終了した場合は書き出されず、通信ログに警告が出ます
- コマンドラインからの実行（`testro2.exe run`）でも、Settings の設定を使います

### 構成の保存・読み込み

ツールバーの **Save** / **Save As** で構成をプロジェクトファイル（`*.testro.json`、JSON 形式）に保存し、**Open** で読み込みます。

- ツールバーとウィンドウのタイトルに、現在のファイル名を表示します。保存していない変更があると、先頭に `*` が付きます
- 保存していない変更があるときに Open したりアプリを閉じたりすると、保存するか確認します
- シミュレーション実行中は Open できません
- 壊れたファイルや testro2 以外のファイルを開いた場合は、理由を表示して読み込みません（現在の構成はそのまま）

### シナリオ

システムの外側から見える振る舞いが要求どおりかを確かめる手順を、**シナリオ**として書きます。構成の準備から実行、失敗したときの調べ方までの作業の流れは [docs/scenario-guide.md](docs/scenario-guide.md) にまとめています。1シナリオ = 1つの YAML ファイルで、プロジェクトファイルと同じフォルダの `scenarios/` に置きます（プロジェクトを保存してから使えます）。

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
  - expect_none: { to: alarm }                      # expect_none は expect より前に書く（#90）
  - expect:      { from: gw, to: ctrl, json: { status: "running" }, within: 500ms }
```

| 操作 | 内容 | 書ける項目 |
|---|---|---|
| `send` | `from` から `to` へデータを送る | `from`・`to`（必須）、データ（必須） |
| `expect` | 期待する受信が `to` に来ることを確かめる | `to`（必須）、`from`・データ・`within` / `until`（任意） |
| `expect_none` | 受信が `to` に来ないことを確かめる | `expect` と同じ |
| `unordered` | 中の `expect` がすべて届くことを確かめる（届く順番は問わない） | 中に `expect` を1つ以上（`within` / `until` はグループに書く） |

- ノードはプロジェクト内の**名前**で指定します（そのためノード名は重複できません。使える文字は英数字と `-` `_` だけ）
- シナリオから送る・受信を確かめるのは**外部**のノードだけです（`send` の `from`、`expect` / `expect_none` の `to` は外部のノード）。テスト対象のノード同士のやり取りは判定に使いません
- `send` / `expect` の2つのノードの間にはコネクションが必要です（向きは問いません）
- データは次のどれか1つで書きます

  | キー | 例 | 内容 |
  |---|---|---|
  | `text` | `text: "PING"` | テキスト（UTF-8） |
  | `bytes` | `bytes: "01 02 ff"` | 16進。`expect` では `**` でその1バイトを問わない（例 `"01 ** ff"`） |
  | `json` | `json: { cmd: "start" }` | 構造化データ。JSON 文字列（UTF-8）として送る。`expect` では**書いたキーだけ**を比べ（受信側に余分なキーがあってもよい）、`"*"` は「キーがあれば値は問わない」。配列は要素の数が同じで、要素ごとに同じ規則で比べる |

- 判定の範囲（`expect` / `expect_none` がどこまで待って判定するか）は、ステップを始めた時点から数えて、次のどれかで指定します
  - `within`：仮想時間で区切る。`500ms`・`2s`、または `3 cycles`（いま動いている周期タイマー（`testro2_every` など）のうち、最も長い周期を1周期とする。周期タイマーがないときは使えない）
  - `until`：区切りになる受信が届くまで。例 `until: { from: gw, json: { status: "stopped" } }`（`from`・`to`・データのうち書いたものが一致する受信。外部以外のノードへの受信も使える）。60 秒（仮想時間）以内に届かなければ失敗
  - 省略：既定の範囲。いま動いている周期タイマーのうち最も長い周期の **3 周期分**（ただし **1000ms 以上**。周期タイマーがないときは 1000ms）
- 届く順番を問わない受信は `unordered`（順不同グループ）で書きます。判定の範囲はグループに書きます

  ```yaml
  then:
    - unordered:              # ctrl への状態通知と alarm への通知が、どちらの順でも届けばよい
        - expect: { from: gw, to: ctrl, json: { status: "running" } }
        - expect: { from: gw, to: alarm, text: "ON" }
      within: 500ms           # 任意（until も可。省略時は既定の範囲）
  ```

#### シナリオの実行

シナリオを選んで **▶ 実行** します（編集中なら保存してから実行）。「実行結果」に各ステップの状態（✓ 成功 / ✗ 失敗 / – 未実行）と仮想時間を表示し、失敗したステップには期待値と、範囲内に届いた実際の受信を並べて表示します（`json` の場合は、違ったキーと期待値・実際の値も表示します）。

- 現在のプロジェクトの構成で、内部キュー方式のシミュレーションを開始 → ステップを順に実行 → 停止、の順に動きます。TCP のコネクションがある構成では実行できません
- 仮想時間を実時間に合わせず、待たずに進めます（範囲の終わりまで待つステップも一瞬で終わります）
- `send` は、その時刻の処理（応答など）が終わるまで進めてから次のステップへ進みます
- `expect` は、判定の範囲の終わりまで時刻を進めながら、条件に合う受信を探します。受信は書いた順に使います（前の `expect` で使った受信より後に届いたものだけを見る）。範囲を書かない場合は既定の範囲
- `expect_none` は、判定の範囲の終わりまで時刻を進め、条件に合う受信が届かなければ成功です。届いたらその時点で失敗にし、届いた受信を表示します。受信を使わないので、後の `expect` はその受信も見られます
- **`expect_none` は、同じ区切りの `expect` より前に書いてください**（#90）。`expect_none` も、前の `expect` で使った受信より後に届いたものだけを見るため、`expect` の後に書くと、期待した受信より**先に**届いた「来てはいけない受信」を見逃し、成功してしまいます。ライブラリが `on_receive` の中で `testro2_send` した送信は、`on_receive` の応答より先に届くので、「応答（`expect`）のあとに、ほかへ何も届かないこと（`expect_none`）」と書くと、まさにこの見逃しが起きます

  ```yaml
  then:
    - expect_none: { to: Lamp }                                       # 先に書く
    - expect: { from: ZoneFront, to: Switch, text: "error=unknown" }  # 後に書く（expect_none は受信を使わないので、同じ受信を見られる）
  ```

  「〜を受けた**後は**、〜が来ないこと」を確かめたいときだけ、`expect` の後に書きます

  `send` を挟まずに `expect`（または `unordered`）の後に書いた `expect_none` には、エディタの下に「注意」を表示します（#92）。誤りではないので、保存・実行はそのままできます。「受けた後は来ないこと」を確かめたくて後ろに書いた場合は、注意が出たままで構いません。間に `send` があれば、`send` の後に届いた受信はすべて見るので注意しません
- `unordered`（順不同グループ）は、判定の範囲の終わりまで時刻を進めながら、中の `expect` がすべて届くのを待ちます。届く順番は問いません。1つの受信は、グループの中の1つの `expect` にしか使いません（条件が重なる場合も、全体として割り当てられれば成功）。後のステップは、グループで使った受信のうち最後のものより後に届いたものだけを見ます。失敗したときは、届かなかった条件を表示します
- **given（前提）のステップで失敗したときは「失敗」ではなく「前提エラー」**とします。要求の不合格ではなく、テストの前提を作れなかったことを表します
- 1つでも失敗したら、残りのステップは実行しません。**Cancel** で中断できます
- 実行中は、Architecture Editor での Start・送信・構成の変更はできません。送受信は通信ログ（画面下部とファイル）に記録されます

#### 要求ごとの結果

シナリオの一覧の下に、`req` に書いた要求 ID ごとの結果を、各シナリオの最新の結果から集計して表示します。

| 表示 | 意味 |
|---|---|
| 不合格 | その要求のシナリオに「失敗」がある |
| 前提エラー | 「失敗」はないが、「前提エラー」がある |
| 未テスト | 上のどちらでもなく、まだ成功していないシナリオがある（未実行・中断・エラー） |
| 合格 | その要求のシナリオがすべて成功 |

#### 実行の履歴

シナリオを選んで **履歴** タブを開くと、そのシナリオの過去の実行結果が新しい順に並びます（実行日時・結果・仮想時間・所要時間）。1件選ぶと「実行結果」タブにその回の結果を表示します（「最新の結果を表示」で戻ります）。

- 履歴はシナリオの `id` でまとめます。シナリオの名前やファイル名を変えても、それ以前の結果は同じシナリオの履歴として並びます
- 各回の結果には、実行したときのシナリオの内容（「実行したときのシナリオ」）と、通信ログファイル（「開く」で開く）が残ります
- シナリオごとに直近 **100 件**（既定）を残し、それより古い結果ファイルは実行のたびに削除します
  - 件数はサイドバーの **Settings** の「実行履歴」で変えられます（1〜100000 件、または「無制限」で削除しない）。コマンドラインからの実行でも同じ値を使います
  - 前の設定より少ない件数にすると、超えた古い結果は、各シナリオを次に実行したときにまとめて削除されます（元に戻せません。Settings 画面で保存する前に注意を表示します）

#### 実行結果のファイル

実行のたびに、結果をプロジェクトファイルと同じフォルダの `results/` に JSON で保存します（ファイル名は `日時_シナリオのファイル名.json`。例 `20261218-093015-007_ping.json`）。一覧の前回の結果は、アプリを起動し直してもここから読み込みます。

```json
{
  "format": "testro2-scenario-result",
  "version": 1,
  "file": "ping.yaml", "id": "6f1c...", "name": "PING を送ると PONG が返る", "req": ["REQ-001"],
  "outcome": "failed",
  "startedAt": 1797813015007, "finishedAt": 1797813015120, "vt": 1000,
  "steps": [
    { "section": "when", "index": 0, "label": "send ctrl → gw text \"PING\"", "status": "passed", "startVt": 0, "endVt": 0 },
    { "section": "then", "index": 0, "label": "expect gw → ctrl text \"PONG\"", "status": "failed", "startVt": 0, "endVt": 1000,
      "message": "1000ms 以内に、条件に合う受信が ctrl に届きませんでした",
      "expected": "gw → ctrl text \"PONG\"",
      "actual": [{ "vt": 0, "from": "gw", "to": "ctrl", "bytes": [80, 73, 78, 71] }] }
  ],
  "logFile": "C:\\...\\logs\\testro2-....jsonl",
  "source": "version: 1\nid: 6f1c...\n..."
}
```

- `outcome`：`passed`（成功）/ `failed`（失敗）/ `precondition`（前提エラー：given で失敗）/ `cancelled`（中断）/ `error`（実行できなかった。理由は `error`）
- 各ステップの `status`：`passed` / `failed` / `skipped`（実行しなかった）。時刻は仮想時間（ms）
- `actual` は、範囲内に届いた比較の対象の受信（`bytes` はバイト列、`json` の失敗には違いの説明 `diff` が付く）
- `source` は、実行したときのシナリオの内容（YAML）

#### コマンドラインからの実行（CI 向け）

インストールした testro2 に `run` と引数を付けて起動すると、画面を出さずにシナリオを実行し、終了コードで合否を返して終わります。CI（GitHub Actions など）でシナリオを自動で回すときに使います。

```sh
testro2.exe run <プロジェクトファイル> [--scenario <シナリオのファイル名>]... [--junit <出力ファイル>]
```

- `--scenario`（`-s`）を省略すると、`scenarios/` のシナリオをすべて実行します（ファイル名の順に1つずつ）。複数指定できます
- 実行のしかたと判定は、画面での実行と同じです。結果は標準出力に出し（シナリオごとの合否、失敗したステップと期待値・実際の値、最後に件数のまとめ）、画面での実行と同じく `results/` にも保存します
- gcc の場所・通信ログの出力先・実行履歴の保持件数は、アプリの **Settings** の値を使います（設定していなければ既定値。gcc は `C:\msys64\ucrt64\bin\gcc.exe`）
- 書き方に誤りのあるシナリオは実行せず、「実行できなかった」として数えます
- `--junit` を付けると、結果を **JUnit XML** でも出力します（CI のテスト結果の表示用。下の「JUnit XML」）

| 終了コード | 意味 |
|---|---|
| 0 | すべて成功 |
| 1 | 失敗したシナリオがある |
| 2 | 失敗はないが、前提エラー（given の失敗）のシナリオがある |
| 3 | 実行できなかったものがある（引数・プロジェクトの誤り、シナリオの書き方の誤り、ビルドの失敗など） |

複数が当てはまるときは 3 → 1 → 2 の順に優先します。

```
testro2: C:\work\system\system.testro.json のシナリオを 2 件実行します
✗ 失敗  ping.yaml  PING を送ると PONG が返る（仮想時間 1000ms）
    then の 1 番目: expect gw → ctrl text "PONG"
      1000ms 以内に、条件に合う受信が ctrl に届きませんでした
      期待値  : gw → ctrl text "PONG"
      実際の値: 0ms gw → ctrl "PING"
✓ 成功  door.yaml  ドアを開けると通知する（仮想時間 1000ms）

成功 1 / 失敗 1 / 前提エラー 0 / 実行できなかった 0（合計 2）
```

testro2 は画面のアプリとして作られているため、Windows のコマンドプロンプトや PowerShell から直接起動すると、終わるのを待たずに戻り、標準出力も表示されません。終わるまで待って、出力と終了コードを受け取るには、PowerShell で次のように起動します。

```powershell
$exe = "$env:LOCALAPPDATA\Programs\testro2\testro2.exe"   # 既定のインストール先
$p = Start-Process $exe -ArgumentList 'run', '"C:\work\system\system.testro.json"' `
  -Wait -PassThru -NoNewWindow -RedirectStandardOutput out.txt -RedirectStandardError err.txt
Get-Content out.txt, err.txt
"終了コード: $($p.ExitCode)"
```

##### GitHub Actions で回す例

プロジェクト（プロジェクトファイル・`scenarios/`・ライブラリ）を置いたリポジトリで、Windows のランナーを使って実行する例です。MSYS2 はランナーに入っているもの（`C:\msys64`）を使うので、gcc の場所を設定しなくても動きます。

```yaml
name: シナリオ
on: [push, pull_request]
jobs:
  scenario:
    runs-on: windows-latest
    steps:
      - uses: actions/checkout@v4

      # MSYS2（UCRT64）の gcc。ランナーに入っている C:\msys64 を使う（testro2 の既定の gcc の場所）
      - uses: msys2/setup-msys2@v2
        with:
          msystem: UCRT64
          release: false
          install: mingw-w64-ucrt-x86_64-gcc

      # testro2 を入れる（GitHub Release のインストーラーを、画面を出さずに実行する）
      - name: Install testro2
        shell: pwsh
        env:
          GH_TOKEN: ${{ github.token }}
        run: |
          gh release download --repo red13/testro2 --pattern '*-Setup.exe' --output testro2-setup.exe
          Start-Process .\testro2-setup.exe -ArgumentList '/S' -Wait

      # ライブラリをビルドする手順があればここに書く（例: MSYS2 のシェルで make）

      - name: Run scenarios
        shell: pwsh
        run: |
          $exe = "$env:LOCALAPPDATA\Programs\testro2\testro2.exe"
          $p = Start-Process $exe -ArgumentList 'run', 'system.testro.json', '--junit', 'junit.xml' `
            -Wait -PassThru -NoNewWindow -RedirectStandardOutput out.txt -RedirectStandardError err.txt
          Get-Content out.txt, err.txt
          exit $p.ExitCode

      # 結果ファイルと JUnit XML を残す
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: scenario-results
          path: |
            results/
            junit.xml
```

- ライブラリのパスは、プロジェクトファイルのフォルダからの相対パスにしておきます（絶対パスだと、ランナーでは見つかりません）。ライブラリをプロジェクトのフォルダの下に置いて「選択…」で選べば、自動で相対パスになります

##### JUnit XML

`--junit <ファイル>` で出力する結果の形です。JUnit XML を読めるテスト結果の表示（GitHub Actions のテスト結果を表示するアクションなど）で、シナリオごとの合否を確認できます。

| 結果 | JUnit XML |
|---|---|
| 成功 | 中身のない `<testcase>` |
| 失敗 | `<failure type="failed">`（失敗したステップと期待値・実際の値） |
| 前提エラー | `<error type="precondition">` |
| 実行できなかった（書き方の誤り・ビルドの失敗など） | `<error type="error">` |

- 1回の実行 = 1つの `<testsuite name="testro2">`、1シナリオ = 1つの `<testcase>`（`classname` はシナリオのファイル名、`name` はシナリオの名前、`time` は実際にかかった秒数）
- 要求 ID は `<testcase>` の `<property name="req" value="REQ-012"/>` に入れます
- 書き出せなかったときは、終了コード 3 で終わります

```xml
<testsuites name="testro2" tests="2" failures="1" errors="0" skipped="0" time="0.120">
  <testsuite name="testro2" tests="2" failures="1" errors="0" skipped="0" time="0.120" timestamp="2026-12-19T02:00:00">
    <testcase classname="ping.yaml" name="PING を送ると PONG が返る" time="0.080">
      <properties>
        <property name="req" value="REQ-001"/>
      </properties>
      <failure message="then の 1 番目: 1000ms 以内に、条件に合う受信が ctrl に届きませんでした" type="failed">…</failure>
    </testcase>
    <testcase classname="door.yaml" name="ドアを開けると通知する" time="0.040"/>
  </testsuite>
</testsuites>
```

### 分析とレポート（Analytics & Reports）

サイドバーの **Results** を開くと、プロジェクトの `results/` にあるシナリオの実行結果をすべて読み込み、分析した結果を表示します。結果が増えたら「更新」で読み直します。

| 項目 | 内容 |
|---|---|
| 概要 | シナリオ数・実行回数・最新の結果での合格率・要求の合格数 |
| 最新の結果の内訳 | 各シナリオの最新の結果（成功 / 失敗 / 前提エラー / エラー / 未実行） |
| 要求ごとの結果 | 要求 ID ごとの合格 / 不合格 / 前提エラー / 未テスト（シナリオ画面の集計と同じ決め方） |
| 直近 14 日の推移 | 日ごとの実行回数と結果の内訳 |
| シナリオごとの結果 | 最新の結果・合格率・実行回数・連続失敗・結果の変化の回数・最後に成功した日時。最新が成功でないもの、連続して失敗しているもの、合格率が低いものから順に並べる |
| よく失敗するステップ | 失敗したステップ（シナリオ・区切り・位置・内容が同じもの）を、回数の多い順に 10 件 |

- シナリオとの対応はシナリオの `id` でとります（名前やファイル名を変えても同じシナリオ）。削除したシナリオの結果は件数だけを示し、分析には含めません
- 中断した実行は、合格率・連続失敗・結果の変化に含めません
- 「結果の変化」は、前の回と結果が違った回数です。仮想時間で毎回同じ結果になるので、変わったときはライブラリかシナリオが変わっています
- **レポートを保存（Markdown）** で、同じ内容を Markdown のファイルに保存できます（既定の保存先はプロジェクトのフォルダ）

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
| `output` | ライブラリの標準出力・標準エラーへの出力（ノードごと） |
| `host` | ライブラリを動かすデバイスホストを起動した（ノード名・プロセス ID `pid`・実行ファイル `exe`） |
| `error` | エラー |
| `stop` | 最終行 |

## 制限事項

- TCP 方式は同じ PC 内（localhost）での模擬を前提としています
- TCP 方式はデータの区切りを保たないため、続けて送ったデータが受信側で1回分にまとまって届くことがあります（フレーミングは未対応）。内部キュー方式では1回の送信が1回の受信として届きます
- 内部キューと TCP を混ぜた構成は動かせません（[#44](https://github.com/red13/testro2/issues/44) で検討中）
- ライブラリを紐付けたノードは、内部キュー方式の構成でだけ動かせます
- シナリオは内部キュー方式の構成でだけ実行できます。また、v0.2.0 までに保存した、ノード名が重複しているプロジェクトは読み込めません（名前を重複しないように変えてください）。v0.5.0 までに保存した、英数字と `-` `_` 以外の文字（日本語・空白など）を含むノード名のプロジェクトも読み込めません（#114。エラーに出る `nodes[n].name` を変えてください。シナリオ・ライブラリの中の名前も合わせて変えてください）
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
    results.ts       シナリオの実行結果（results/*.json）の保存・読み込み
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
    scenarioRunner.ts シナリオの実行と判定
    handlers.ts      IPC から呼ばれる処理
    logWriter.ts     通信ログファイルの書き出し
docs/                手順書（シナリオの実行、開発の進めかた）
  scenario-guide.md  シナリオ実行の手順
samples/             ライブラリのサンプル（echo・periodic）と、ゾーン型の構成のサンプルのシナリオ（zonal）
src/                 画面（Vue 3）
  components/        画面の部品
  state/             画面の状態（構成・シミュレーション・通信ログ）
  shared/            画面と main で共用する型と処理
```

## 技術スタック

Electron / Vue 3 / TypeScript / Vite / electron-builder

プロジェクトのひな形（Vue 3 + TypeScript + Vite）の説明は [readme_vue3.md](readme_vue3.md) にあります。

## 開発の進めかた

issue の作成からリリースまでの流れと決まりごとは [docs/development-process.md](docs/development-process.md) にまとめています。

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
