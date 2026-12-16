/* testro2 のサンプル: 受け取ったデータをそのまま送信元へ返す */
#include <string.h>
#include "testro2.h"

int on_receive(const char *from, const uint8_t *data, size_t len, uint8_t *resp, size_t resp_cap) {
  (void)from;
  if (len > resp_cap) return -1;
  memcpy(resp, data, len);
  return (int)len;
}
