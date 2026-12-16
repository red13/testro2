/*
 * testro2.h - testro2 のデバイスにリンクするライブラリ（.a / .dll）のためのヘッダー
 *
 * テスト対象のデバイスに紐付けるライブラリは、次の関数を実装してください。
 *   - on_receive   （必須）データを受信したときに呼ばれる
 *   - testro2_init （任意）開始時（仮想時間 0）に1回呼ばれる。周期処理のタイマーはここで登録する
 *
 * testro2 は Start のたびに、このライブラリと testro2 のデバイスホストを
 * MSYS2（UCRT64）の gcc でリンクして実行ファイルを作り、デバイスごとに別プロセスで動かします。
 *
 * 注意:
 *   - OS のタイマーや sleep は使わないでください。時刻は testro2 が管理する仮想時間です。
 *     周期処理は testro2_every / testro2_after で登録してください
 *   - testro2_send / testro2_every / testro2_after / testro2_cancel / testro2_now は、
 *     testro2 から呼ばれている間（on_receive・testro2_init・タイマーの関数の中）だけ使えます
 *   - printf などの標準出力・標準エラーへの出力は、testro2 の通信ログに記録されます
 *   - デバイスごとに別プロセスなので、グローバル変数・static 変数はデバイスごとに独立しています
 */
#ifndef TESTRO2_H
#define TESTRO2_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/** on_receive の resp に書ける最大のバイト数 */
#define TESTRO2_RESP_CAP 65536

/* ---- ライブラリが実装する関数 ---- */

/**
 * データを受信したときに呼ばれる（必須）。
 *
 * @param from     送信元のデバイス名（UTF-8、NUL 終端）
 * @param data     受信したデータ
 * @param len      受信したデータのバイト数
 * @param resp     応答を書くバッファ
 * @param resp_cap resp に書ける最大のバイト数（TESTRO2_RESP_CAP）
 * @return >0: resp に書いた応答のバイト数（送信元へ返す）
 *          0: 応答なし
 *         <0: エラー（testro2 のログにエラーとして記録される）
 */
int on_receive(const char *from, const uint8_t *data, size_t len,
               uint8_t *resp, size_t resp_cap);

/**
 * 開始時（仮想時間 0）に1回呼ばれる（任意。実装しなくてもよい）。
 * 周期送信などのタイマーは、ここで testro2_every / testro2_after を使って登録する。
 */
void testro2_init(void);

/* ---- testro2 が提供する関数（デバイスホストに含まれる） ---- */

/** タイマーで呼ばれる関数 */
typedef void (*testro2_timer_fn)(void);

/*
 * 以下の関数の説明:
 *
 * int testro2_send(const char *to, const uint8_t *data, size_t len);
 *   デバイス名 to へデータを送る（受信への応答以外の送信。周期送信など）。
 *   送ったデータは、同じ仮想時間のうちに届く。to へのコネクションがなければ testro2 のログにエラーが記録される。
 *   @return 0: 送信を受け付けた / <0: 使えない場面で呼んだ、または引数が不正
 *
 * int testro2_every(uint32_t period_ms, testro2_timer_fn fn);
 *   period_ms（1 以上）ごとに fn を呼ぶタイマーを登録する。最初の呼び出しは period_ms 後。
 *   @return タイマー ID（>0）。testro2_cancel で止められる / <0: 使えない場面で呼んだ、または引数が不正
 *
 * int testro2_after(uint32_t delay_ms, testro2_timer_fn fn);
 *   delay_ms 後に1回だけ fn を呼ぶタイマーを登録する。0 なら同じ仮想時間のうちに、いまの処理のあとで呼ぶ。
 *   @return タイマー ID（>0） / <0: 使えない場面で呼んだ、または引数が不正
 *
 * void testro2_cancel(int timer_id);
 *   タイマーを止める。
 *
 * uint64_t testro2_now(void);
 *   現在の仮想時間（ms）。
 */
#if defined(_WIN32) && !defined(TESTRO2_HOST_IMPL)
/*
 * Windows の DLL（.dll）は、リンクするときに使う関数がすべて見つかっていなければならない。
 * これらの関数はデバイスホスト（実行ファイル）の中にあるので、ライブラリ側では
 * 実行時にデバイスホストから関数を探して呼ぶ（.a でも同じ仕組みで動く）。
 * ライブラリのビルドに、追加のファイルやオプションは要らない。
 */
typedef void (*testro2__proc)(void);
void *testro2__module(const char *name) __asm__("GetModuleHandleA");
testro2__proc testro2__symbol(void *module, const char *name) __asm__("GetProcAddress");
static inline testro2__proc testro2__find(const char *name) {
  return testro2__symbol(testro2__module(NULL), name);
}
static inline int testro2_send(const char *to, const uint8_t *data, size_t len) {
  static int (*fn)(const char *, const uint8_t *, size_t);
  if (!fn) fn = (int (*)(const char *, const uint8_t *, size_t))testro2__find("testro2_send");
  return fn ? fn(to, data, len) : -1;
}
static inline int testro2_every(uint32_t period_ms, testro2_timer_fn cb) {
  static int (*fn)(uint32_t, testro2_timer_fn);
  if (!fn) fn = (int (*)(uint32_t, testro2_timer_fn))testro2__find("testro2_every");
  return fn ? fn(period_ms, cb) : -1;
}
static inline int testro2_after(uint32_t delay_ms, testro2_timer_fn cb) {
  static int (*fn)(uint32_t, testro2_timer_fn);
  if (!fn) fn = (int (*)(uint32_t, testro2_timer_fn))testro2__find("testro2_after");
  return fn ? fn(delay_ms, cb) : -1;
}
static inline void testro2_cancel(int timer_id) {
  static void (*fn)(int);
  if (!fn) fn = (void (*)(int))testro2__find("testro2_cancel");
  if (fn) fn(timer_id);
}
static inline uint64_t testro2_now(void) {
  static uint64_t (*fn)(void);
  if (!fn) fn = (uint64_t (*)(void))testro2__find("testro2_now");
  return fn ? fn() : 0;
}
#else
#if defined(_WIN32)
#define TESTRO2_EXPORT __declspec(dllexport)
#else
#define TESTRO2_EXPORT
#endif
TESTRO2_EXPORT int testro2_send(const char *to, const uint8_t *data, size_t len);
TESTRO2_EXPORT int testro2_every(uint32_t period_ms, testro2_timer_fn fn);
TESTRO2_EXPORT int testro2_after(uint32_t delay_ms, testro2_timer_fn fn);
TESTRO2_EXPORT void testro2_cancel(int timer_id);
TESTRO2_EXPORT uint64_t testro2_now(void);
#endif

#ifdef __cplusplus
}
#endif

#endif /* TESTRO2_H */
