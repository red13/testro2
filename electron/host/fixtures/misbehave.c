/* printf を出す・エラーを返す・クラッシュする（テスト用） */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "testro2.h"

int on_receive(const char *from, const uint8_t *data, size_t len, uint8_t *resp, size_t resp_cap) {
  (void)resp_cap;
  if (len == 5 && memcmp(data, "crash", 5) == 0) abort();
  if (len == 5 && memcmp(data, "error", 5) == 0) return -3;
  printf("hello from %s\n", from);     /* 標準出力（やり取りを壊さないこと） */
  fprintf(stderr, "len=%u\n", (unsigned)len);
  resp[0] = 'o'; resp[1] = 'k';
  return 2;
}
