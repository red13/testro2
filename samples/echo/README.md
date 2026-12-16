# サンプル: エコー

受け取ったデータを、そのまま送信元へ返すライブラリです。testro2 のデバイスにライブラリを紐付ける方法を試すためのサンプルです。

## ビルド（MSYS2 の UCRT64 環境）

MSYS2 の「UCRT64」のシェルで、このフォルダに移動して実行します。

```sh
# 静的ライブラリ（.a）
gcc -c -g echo.c -o echo.o
ar rcs libecho.a echo.o

# 共有ライブラリ（.so）
gcc -shared -g echo.c -o libecho.so
```

`testro2.h` は、testro2 のデバイスホストと同じヘッダーです（リポジトリの `electron/host/testro2.h` と同じ内容）。

## testro2 での使い方

1. System Architecture で、外部のノード（例: Test Runner）とテスト対象のノードを内部キューでつなぐ
2. テスト対象のノードを右クリック →「Edit Configuration」→「ライブラリ」で `libecho.a` か `libecho.so` を選ぶ
3. Settings の「ライブラリ」で、MSYS2 の gcc（例: `C:\msys64\ucrt64\bin\gcc.exe`）を指定する（既定の場所なら不要）
4. ▶ Start → 外部のノードからテスト対象へのコネクションを右クリック →「Send Data」で送ると、同じデータが返ってくる
