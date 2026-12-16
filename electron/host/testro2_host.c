/*
 * testro2_host.c - testro2 のデバイスホスト
 *
 * ユーザーのライブラリ（.a / .dll）とリンクして実行ファイルにし、testro2 が子プロセスとして起動する。
 * testro2 とは標準入出力で、区切り付きのバイナリのメッセージをやり取りする。
 *
 *   メッセージ = 種類(1バイト) + 長さ(4バイト、リトルエンディアン) + 中身(長さ分)
 *
 *   testro2 → ホスト
 *     0x01 RECEIVE : 送信元名の長さ(2バイト) + 送信元名(UTF-8) + 受信データ
 *     0x02 QUIT    : なし。ホストは正常終了する（gcov のカバレッジ出力のため exit で終わる）
 *   ホスト → testro2
 *     0x81 READY   : プロトコルのバージョン(4バイト)。起動できたことの合図
 *     0x82 RESULT  : on_receive の戻り値(4バイト、符号付き) + 応答データ（戻り値 > 0 のとき）
 *
 * ユーザーのコードの printf がやり取りを壊さないよう、起動時に標準出力を標準エラーへ付け替え、
 * やり取りには元の標準出力を複製したものを使う。
 */
#if !defined(_WIN32) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L /* fileno / fdopen / dup を使うため */
#endif
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "testro2.h"

#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#define dup _dup
#define dup2 _dup2
#define fdopen _fdopen
#define fileno _fileno
#else
#include <unistd.h>
#endif

#define PROTOCOL_VERSION 1u
#define MSG_RECEIVE 0x01
#define MSG_QUIT 0x02
#define MSG_READY 0x81
#define MSG_RESULT 0x82
/* 1回の受信データの上限（これを超えるメッセージは壊れているとみなす） */
#define MAX_PAYLOAD (16u * 1024u * 1024u)

static FILE *proto_out;

static void fail(const char *message) {
  fprintf(stderr, "[testro2 host] %s\n", message);
  exit(2);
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
    if (header[0] != MSG_RECEIVE || len < 2) fail("知らない種類のメッセージを受け取りました");

    size_t from_len = (size_t)payload[0] | ((size_t)payload[1] << 8);
    if (2 + from_len > len) fail("送信元名の長さが不正です");
    char *from = malloc(from_len + 1);
    if (!from) fail("メモリを確保できませんでした");
    memcpy(from, payload + 2, from_len);
    from[from_len] = '\0';

    const uint8_t *data = payload + 2 + from_len;
    size_t data_len = len - 2 - from_len;
    int ret = on_receive(from, data, data_len, resp, TESTRO2_RESP_CAP);
    if (ret > TESTRO2_RESP_CAP) ret = -1; /* 応答がバッファを超えた */

    unsigned char result[4];
    put_u32(result, (uint32_t)ret);
    send_message(MSG_RESULT, result, sizeof result, resp, ret > 0 ? (size_t)ret : 0);

    free(from);
    free(payload);
  }

  free(resp);
  fflush(proto_out);
  return 0; /* exit で終わるので、--coverage でビルドしていれば .gcda が出力される */
}
