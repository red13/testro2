# zonal（ゾーン型の E/E アーキテクチャのサンプル）

testro2 の新しいプロジェクトの構成（ゾーン型の E/E アーキテクチャ）で、すぐに試せるサンプルのシナリオです。
テスト対象のノードには、[red13/testro2-library-sample](https://github.com/red13/testro2-library-sample) のサンプルライブラリを紐付けます。

```
 [Tester]                      ← 診断ツール（外部）
    │
  [CGW]                        ← libcgw
   ╱   ╲
[ZoneFront] [ZoneRear]         ← libzone_front / libzone_rear
  │    │        │
[Switch] [Lamp] [DoorLock]     ← スイッチ・ランプ・ドアロック（外部）
```

## シナリオ

| ファイル | 確かめること |
|---|---|
| `lamp_on.yaml` | Switch `lamp=on` → ZoneFront → Lamp `on`（1つのゾーンの中で完結） |
| `door_unlock.yaml` | 施錠した状態（given）から、Switch `door=unlock` → … → DoorLock `unlock`（ゾーンをまたぐ） |
| `diag_version.yaml` | Tester `diag=version` → CGW が `version=1.0.0` を返す |
| `unknown_data.yaml` | 不明なデータには `error=unknown` が返り、ほかのノードには何も届かない |

## いちばん早い試しかた（紐付け済みのプロジェクトを開く）

testro2-library-sample の [`testro2/`](https://github.com/red13/testro2-library-sample/tree/main/testro2) に、この構成で3つのライブラリを相対パスで紐付け済みのプロジェクトと、ここのシナリオを含むシナリオ一式（11 本）があります。コピーやライブラリの選択は要りません。

1. testro2-library-sample をビルドする（MSYS2 UCRT64 のシェルで `./build.sh`）
2. testro2 の **Open** で、testro2-library-sample の `testro2/zonal.testro.json` を開く
3. Scenarios 画面で各シナリオを ▶ 実行する（すべて成功する）

自分のプロジェクトでこのフォルダのシナリオを使うときは、下の手順で進めます。

## 試しかた（自分のプロジェクトで使う）

1. testro2-library-sample をビルドする（MSYS2 UCRT64 のシェルで `./build.sh`）。`build/out` に `libcgw`・`libzone_front`・`libzone_rear` の `.a` / `.dll` ができる
2. testro2 を起動する（プロジェクトを開いていなければ、ゾーン型の構成で始まる）。ツールバーの **Save As** で、好きなフォルダに保存する
3. そのフォルダに `scenarios/` を作り、このフォルダの `scenarios/*.yaml` をコピーする
4. テスト対象の3ノードを右クリック →「Edit Configuration」で、ライブラリを選ぶ
   - `CGW` → `libcgw.a`（または `.dll`）
   - `ZoneFront` → `libzone_front.a`
   - `ZoneRear` → `libzone_rear.a`
   - ライブラリをプロジェクトのフォルダの下（例 `lib/`）にコピーしてから選ぶと、相対パスで保存されるので、別の PC や CI でもそのまま動きます
5. Scenarios 画面で各シナリオを ▶ 実行する（すべて成功する）

コマンドラインからまとめて実行することもできます（README の「コマンドラインからの実行」）。

```sh
testro2.exe run <保存したプロジェクトファイル>
```

## 手で試す

Architecture Editor で ▶ Start し、外部のノード（Switch・Tester）からテスト対象のノードへ、上のデータ（`lamp=on`・`door=unlock`・`diag=version` など）をテキストで送ると、通信ログで流れを確認できます。
