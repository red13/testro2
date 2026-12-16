/* 存在しないあて先へ送る（テスト用） */
#include "testro2.h"

void testro2_init(void) {
  testro2_send("Nobody", (const uint8_t *)"x", 1);
  testro2_send("Ext", (const uint8_t *)"y", 1);
}

int on_receive(const char *from, const uint8_t *data, size_t len, uint8_t *resp, size_t resp_cap) {
  (void)from; (void)data; (void)len; (void)resp; (void)resp_cap;
  return 0;
}
