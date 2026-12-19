/*
 * testro2_host.c - testro2 のデバイスホスト
 *
 * ユーザーのライブラリ（.a / .dll）とリンクして実行ファイルにし、testro2 が子プロセスとして起動する。
 * testro2 とは標準入出力で、区切り付きのバイナリのメッセージをやり取りする（数値はリトルエンディアン）。
 *
 *   メッセージ = 種類(1バイト) + 長さ(4バイト) + 中身(長さ分)
 *
 *   testro2 → ホスト（呼び出し。ホストは処理を終えたら RESULT か DONE を返す）
 *     0x01 RECEIVE : 仮想時間(8) + 送信元名の長さ(2) + 送信元名(UTF-8) + 受信データ → on_receive → RESULT
 *     0x03 INIT    : 仮想時間(8)                 → testro2_init（ある場合）→ DONE
 *     0x04 TIMER   : 仮想時間(8) + タイマーID(4)  → 登録された関数 → DONE
 *     0x02 QUIT    : なし。ホストは正常終了する（gcov のカバレッジ出力のため exit で終わる）
 *   ホスト → testro2
 *     0x81 READY   : プロトコルのバージョン(4)。起動できたことの合図
 *     0x82 RESULT  : on_receive の戻り値(4、符号付き) + 応答データ（戻り値 > 0 のとき）
 *     0x86 DONE    : なし。INIT / TIMER の処理が終わった
 *     呼び出しの処理中（RESULT / DONE の前）に、ライブラリが関数を呼んだ順に送る:
 *     0x83 SEND         : あて先名の長さ(2) + あて先名(UTF-8) + データ        （testro2_send）
 *     0x84 TIMER_SET    : タイマーID(4) + 時間ms(4) + 繰り返し(1: every / 0: after)
 *     0x85 TIMER_CANCEL : タイマーID(4)                                     （testro2_cancel）
 *
 * ユーザーのコードの printf がやり取りを壊さないよう、起動時に標準出力を標準エラーへ付け替え、
 * やり取りには元の標準出力を複製したものを使う。
 *
 * ライブラリに testro2_init があるときは、testro2 が -DTESTRO2_HAS_INIT を付けてビルドする。
 *
 * 環境変数 TESTRO2_WAIT_DEBUGGER=1 のときは、起動直後（READY を返す前）に、デバッガがアタッチされるまで待つ（#69）。
 * testro2_init など、起動直後に呼ばれる処理にもブレークポイントを置けるようにするため。
 */
#if !defined(_WIN32) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L /* fileno / fdopen / dup を使うため */
#endif
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define TESTRO2_HOST_IMPL /* testro2.h: API の関数をここで定義し、ライブラリから探せるよう公開する */
#include "testro2.h"

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h> /* IsDebuggerPresent / Sleep */
#include <fcntl.h>
#include <io.h>
#define dup _dup
#define dup2 _dup2
#define fdopen _fdopen
#define fileno _fileno
#else
#include <time.h>
#include <unistd.h>
#endif

#define PROTOCOL_VERSION 2u
#define MSG_RECEIVE 0x01
#define MSG_QUIT 0x02
#define MSG_INIT 0x03
#define MSG_TIMER 0x04
#define MSG_READY 0x81
#define MSG_RESULT 0x82
#define MSG_SEND 0x83
#define MSG_TIMER_SET 0x84
#define MSG_TIMER_CANCEL 0x85
#define MSG_DONE 0x86
/* 1回のメッセージの中身の上限（これを超えるメッセージは壊れているとみなす） */
#define MAX_PAYLOAD (16u * 1024u * 1024u)

static FILE *proto_out;
/* testro2 から呼ばれている最中か（testro2_send などはこの間だけ使える） */
static int in_call = 0;
static uint64_t current_time = 0;

/* 登録されたタイマーの関数。ID は 1 から順に振り、表の位置（ID - 1）に関数を置く */
static testro2_timer_fn *timers = NULL;
static int timer_count = 0;
static int timer_cap = 0;

static void fail(const char *message) {
  fprintf(stderr, "[testro2 host] %s\n", message);
  exit(2);
}

static void warn(const char *message) {
  fprintf(stderr, "[testro2 host] %s\n", message);
}

static int read_exact(void *buf, size_t len) {
  return fread(buf, 1, len, stdin) == len;
}

static void write_exact(const void *buf, size_t len) {
  if (fwrite(buf, 1, len, proto_out) != len) fail("testro2 への書き込みに失敗しました");
}

static uint32_t get_u32(const unsigned char *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static uint64_t get_u64(const unsigned char *p) {
  return (uint64_t)get_u32(p) | ((uint64_t)get_u32(p + 4) << 32);
}

static void put_u32(unsigned char *p, uint32_t v) {
  p[0] = (unsigned char)(v & 0xff);
  p[1] = (unsigned char)((v >> 8) & 0xff);
  p[2] = (unsigned char)((v >> 16) & 0xff);
  p[3] = (unsigned char)((v >> 24) & 0xff);
}

static void send_message(unsigned char type, const void *a, size_t alen, const void *b, size_t blen) {
  unsigned char header[5];
  header[0] = type;
  put_u32(header + 1, (uint32_t)(alen + blen));
  write_exact(header, sizeof header);
  if (alen) write_exact(a, alen);
  if (blen) write_exact(b, blen);
  fflush(proto_out);
}

/* ---- ライブラリから呼ばれる関数（testro2.h） ---- */

TESTRO2_EXPORT int testro2_send(const char *to, const uint8_t *data, size_t len) {
  if (!in_call) {
    warn("testro2_send は testro2 から呼ばれている間（on_receive・testro2_init・タイマーの関数の中）だけ使えます");
    return -1;
  }
  if (!to || (!data && len > 0)) return -2;
  size_t to_len = strlen(to);
  if (to_len > 0xffff || len > MAX_PAYLOAD) return -2;
  unsigned char *buf = malloc(2 + to_len);
  if (!buf) fail("メモリを確保できませんでした");
  buf[0] = (unsigned char)(to_len & 0xff);
  buf[1] = (unsigned char)((to_len >> 8) & 0xff);
  memcpy(buf + 2, to, to_len);
  send_message(MSG_SEND, buf, 2 + to_len, data, len);
  free(buf);
  return 0;
}

static int set_timer(uint32_t ms, testro2_timer_fn fn, int repeat) {
  if (!in_call) {
    warn("testro2_every / testro2_after は testro2 から呼ばれている間（on_receive・testro2_init・タイマーの関数の中）だけ使えます");
    return -1;
  }
  if (!fn || (repeat && ms == 0)) return -2;
  if (timer_count == timer_cap) {
    int cap = timer_cap ? timer_cap * 2 : 16;
    testro2_timer_fn *grown = realloc(timers, (size_t)cap * sizeof *timers);
    if (!grown) fail("メモリを確保できませんでした");
    timers = grown;
    timer_cap = cap;
  }
  timers[timer_count++] = fn;
  int id = timer_count;

  unsigned char body[9];
  put_u32(body, (uint32_t)id);
  put_u32(body + 4, ms);
  body[8] = (unsigned char)(repeat ? 1 : 0);
  send_message(MSG_TIMER_SET, body, sizeof body, NULL, 0);
  return id;
}

TESTRO2_EXPORT int testro2_every(uint32_t period_ms, testro2_timer_fn fn) {
  return set_timer(period_ms, fn, 1);
}

TESTRO2_EXPORT int testro2_after(uint32_t delay_ms, testro2_timer_fn fn) {
  return set_timer(delay_ms, fn, 0);
}

TESTRO2_EXPORT void testro2_cancel(int timer_id) {
  if (!in_call) {
    warn("testro2_cancel は testro2 から呼ばれている間（on_receive・testro2_init・タイマーの関数の中）だけ使えます");
    return;
  }
  if (timer_id <= 0 || timer_id > timer_count) return;
  unsigned char body[4];
  put_u32(body, (uint32_t)timer_id);
  send_message(MSG_TIMER_CANCEL, body, sizeof body, NULL, 0);
}

TESTRO2_EXPORT uint64_t testro2_now(void) {
  return current_time;
}

/* ---- デバッガを待つ（#69） ---- */

/* デバッガがアタッチされているか */
static int debugger_attached(void) {
#ifdef _WIN32
  return IsDebuggerPresent();
#else
  /* Linux など：/proc/self/status の TracerPid が 0 でなければアタッチされている */
  FILE *f = fopen("/proc/self/status", "r");
  if (!f) return 0;
  char line[256];
  int attached = 0;
  while (fgets(line, sizeof line, f)) {
    if (strncmp(line, "TracerPid:", 10) == 0) {
      attached = atoi(line + 10) != 0;
      break;
    }
  }
  fclose(f);
  return attached;
#endif
}

/* TESTRO2_WAIT_DEBUGGER=1 なら、デバッガがアタッチされるまで 100ms ごとに確かめて待つ */
static void wait_debugger(void) {
  const char *v = getenv("TESTRO2_WAIT_DEBUGGER");
  if (!v || strcmp(v, "1") != 0) return;
  while (!debugger_attached()) {
#ifdef _WIN32
    Sleep(100);
#else
    struct timespec ts = {0, 100 * 1000 * 1000};
    nanosleep(&ts, NULL);
#endif
  }
}

/* ---- メインループ ---- */

int main(void) {
  /* やり取り用に元の標準出力を複製し、標準出力は標準エラーへ付け替える */
  int proto_fd = dup(fileno(stdout));
  if (proto_fd < 0 || dup2(fileno(stderr), fileno(stdout)) < 0) fail("標準出力の付け替えに失敗しました");
#ifdef _WIN32
  _setmode(fileno(stdin), _O_BINARY);
  _setmode(proto_fd, _O_BINARY);
#endif
  proto_out = fdopen(proto_fd, "wb");
  if (!proto_out) fail("標準出力の複製を開けませんでした");
  /* ユーザーの出力がすぐログに届くよう、バッファリングしない */
  setvbuf(stdout, NULL, _IONBF, 0);
  setvbuf(stderr, NULL, _IONBF, 0);

  unsigned char *resp = malloc(TESTRO2_RESP_CAP);
  if (!resp) fail("メモリを確保できませんでした");

  /* デバッガを待つ設定なら、ここで待つ。アタッチしたら、ブレークポイントを置いて continue する */
  wait_debugger();

  unsigned char ready[4];
  put_u32(ready, PROTOCOL_VERSION);
  send_message(MSG_READY, ready, sizeof ready, NULL, 0);

  for (;;) {
    unsigned char header[5];
    if (!read_exact(header, sizeof header)) break; /* testro2 側が閉じた */
    uint32_t len = get_u32(header + 1);
    if (len > MAX_PAYLOAD) fail("受け取ったメッセージが大きすぎます");

    unsigned char *payload = malloc(len ? len : 1);
    if (!payload) fail("メモリを確保できませんでした");
    if (len && !read_exact(payload, len)) fail("メッセージの途中で入力が終わりました");

    if (header[0] == MSG_QUIT) {
      free(payload);
      break;
    }
    if (len < 8) fail("時刻のないメッセージを受け取りました");
    current_time = get_u64(payload);

    if (header[0] == MSG_RECEIVE) {
      if (len < 10) fail("RECEIVE の中身が短すぎます");
      size_t from_len = (size_t)payload[8] | ((size_t)payload[9] << 8);
      if (10 + from_len > len) fail("送信元名の長さが不正です");
      char *from = malloc(from_len + 1);
      if (!from) fail("メモリを確保できませんでした");
      memcpy(from, payload + 10, from_len);
      from[from_len] = '\0';

      in_call = 1;
      int ret = on_receive(from, payload + 10 + from_len, len - 10 - from_len, resp, TESTRO2_RESP_CAP);
      in_call = 0;
      if (ret > TESTRO2_RESP_CAP) ret = -1; /* 応答がバッファを超えた */

      unsigned char result[4];
      put_u32(result, (uint32_t)ret);
      send_message(MSG_RESULT, result, sizeof result, resp, ret > 0 ? (size_t)ret : 0);
      free(from);
    } else if (header[0] == MSG_INIT) {
      in_call = 1;
#ifdef TESTRO2_HAS_INIT
      testro2_init();
#endif
      in_call = 0;
      send_message(MSG_DONE, NULL, 0, NULL, 0);
    } else if (header[0] == MSG_TIMER) {
      if (len < 12) fail("TIMER の中身が短すぎます");
      uint32_t id = get_u32(payload + 8);
      if (id == 0 || id > (uint32_t)timer_count) fail("知らないタイマー ID を受け取りました");
      in_call = 1;
      timers[id - 1]();
      in_call = 0;
      send_message(MSG_DONE, NULL, 0, NULL, 0);
    } else {
      fail("知らない種類のメッセージを受け取りました");
    }
    free(payload);
  }

  free(resp);
  free(timers);
  fflush(proto_out);
  return 0; /* exit で終わるので、--coverage でビルドしていれば .gcda が出力される */
}
