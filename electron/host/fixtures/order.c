/* 送信・応答・タイマー（after）の順番と、testro2_now を確かめる（テスト用） */
#include <stdio.h>
#include <string.h>
#include "testro2.h"

static void later(void) {
  printf("later at %llu\n", (unsigned long long)testro2_now());
  testro2_send("Ext", (const uint8_t *)"later", 5);
}

static void soon(void) {
  printf("soon at %llu\n", (unsigned long long)testro2_now());
  testro2_send("Ext", (const uint8_t *)"soon", 4);
}

int on_receive(const char *from, const uint8_t *data, size_t len, uint8_t *resp, size_t resp_cap) {
  (void)data; (void)len; (void)resp_cap;
  printf("receive from %s at %llu\n", from, (unsigned long long)testro2_now());
  testro2_after(50, later);
  testro2_after(0, soon);
  testro2_send("Other", (const uint8_t *)"notify", 6);
  memcpy(resp, "resp", 4);
  return 4; /* 応答は、上の送信のあとで返る */
}
