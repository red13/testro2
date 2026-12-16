/*
 * testro2 のサンプル: 1秒ごとにカウンタの値を "Monitor" へ送る。
 * "reset" を受け取ったらカウンタを 0 に戻し、"ok" を返す。
 *
 * 周期処理は OS のタイマーや sleep ではなく、testro2_every で登録する（時刻は testro2 の仮想時間）。
 */
#include <stdio.h>
#include <string.h>
#include "testro2.h"

static int counter = 0;

static void every_second(void) {
  char msg[32];
  int n = snprintf(msg, sizeof msg, "count %d", ++counter);
  testro2_send("Monitor", (const uint8_t *)msg, (size_t)n);
  printf("sent count %d at %llu ms\n", counter, (unsigned long long)testro2_now());
}

/* 開始時（仮想時間 0）に1回呼ばれる */
void testro2_init(void) {
  testro2_every(1000, every_second);
}

int on_receive(const char *from, const uint8_t *data, size_t len, uint8_t *resp, size_t resp_cap) {
  (void)from; (void)resp_cap;
  if (len == 5 && memcmp(data, "reset", 5) == 0) counter = 0;
  memcpy(resp, "ok", 2);
  return 2;
}
