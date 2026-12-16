/* 100ms ごとに "tick N" を Ext へ送る。"stop" を受け取ったらタイマーを止める（テスト用） */
#include <stdio.h>
#include <string.h>
#include "testro2.h"

static int timer_id = 0;
static int count = 0;

static void tick(void) {
  char msg[32];
  int n = snprintf(msg, sizeof msg, "tick %d", ++count);
  testro2_send("Ext", (const uint8_t *)msg, (size_t)n);
}

void testro2_init(void) {
  timer_id = testro2_every(100, tick);
}

int on_receive(const char *from, const uint8_t *data, size_t len, uint8_t *resp, size_t resp_cap) {
  (void)from; (void)resp_cap;
  if (len == 4 && memcmp(data, "stop", 4) == 0) testro2_cancel(timer_id);
  memcpy(resp, "ok", 2);
  return 2;
}
