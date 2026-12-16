/* 受信した回数を数えて返す。static 変数がデバイスごとに独立していることの確認用（テスト用） */
#include <stdio.h>
#include "testro2.h"

static int count = 0;

int on_receive(const char *from, const uint8_t *data, size_t len, uint8_t *resp, size_t resp_cap) {
  (void)data; (void)len; (void)resp_cap;
  count++;
  return snprintf((char *)resp, resp_cap, "%s:%d", from, count);
}
