/* 100ms ごとのタイマーの処理に、実時間で 400ms かかる（gdb でブレークしている状態の代わり。テスト用） */
#if !defined(_WIN32) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L
#endif
#include <stdio.h>
#include "testro2.h"
#ifdef _WIN32
#include <windows.h>
static void wait_ms(int ms) { Sleep((DWORD)ms); }
#else
#include <time.h>
static void wait_ms(int ms) {
  struct timespec ts = { ms / 1000, (long)(ms % 1000) * 1000000L };
  nanosleep(&ts, NULL);
}
#endif

static int done = 0;

static void tick(void) {
  if (done) return;
  done = 1;
  printf("tick start at %llu\n", (unsigned long long)testro2_now());
  wait_ms(400);
  printf("tick end\n");
}

void testro2_init(void) {
  testro2_every(100, tick);
}

int on_receive(const char *from, const uint8_t *data, size_t len, uint8_t *resp, size_t resp_cap) {
  (void)from; (void)data; (void)len; (void)resp; (void)resp_cap;
  return 0;
}
