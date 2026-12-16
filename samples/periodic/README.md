# サンプル: 周期送信

1秒ごとにカウンタの値（`count 1`、`count 2`、…）を、`Monitor` という名前のデバイスへ送るライブラリです。`reset` を受け取るとカウンタを 0 に戻し、`ok` を返します。

周期処理を、OS のタイマーや sleep ではなく testro2 のタイマー（`testro2_every`）で書く例です。時刻は testro2 が管理する仮想時間で、ライブラリが処理している間（gdb でブレークしている間も）は進みません。

## ビルド（MSYS2 の UCRT64 環境）

```sh
# 静的ライブラリ（.a）
gcc -c -g periodic.c -o periodic.o
ar rcs libperiodic.a periodic.o

# 共有ライブラリ（.so）
gcc -shared -g periodic.c -o libperiodic.so
```

## testro2 での使い方

1. System Architecture で、次の2つのノードを作る
   - `Monitor`：役割は「外部」
   - テスト対象のノード（名前は任意）：役割は「テスト対象」で、ライブラリに `libperiodic.a` か `libperiodic.so` を選ぶ
2. テスト対象 → `Monitor` と、`Monitor` → テスト対象 を内部キューでつなぐ
3. ▶ Start すると、1秒ごとに `count N` が `Monitor` へ送られ、通信ログに出る
4. `Monitor` → テスト対象 のコネクションから `reset` を送ると、カウンタが戻る

送信先はノードの**名前**で指定します（`testro2_send("Monitor", ...)`）。同じ名前のノードが複数あるとエラーになります。
