// mlr-ft710: liest das Scope des Yaesu FT-710 über dessen USB-Baustein FT4222H (D2XX + LibFT4222 von FTDI)
// und gibt die Zeilen an das Gateway weiter. Ohne Fenster; endet, sobald das Gateway endet (stdin zu).
//
// Aufruf:  mlr-ft710 [Ordner mit den FTDI-Bibliotheken …]
// Ausgabe: Blöcke  Kennung (1 Byte) + Länge (2 Byte, little endian) + Daten
//   'S' Status:  open <Name> | nolib <Datei> | nodev | nodata | err <Text>
//   'R' Scope-Zeile, 850 Byte (kleiner Wert = starkes Signal, links = tiefe Frequenz)
//   'H' Lebenszeichen, etwa jede Sekunde
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef _WIN32
#include <windows.h>
#include <fcntl.h>
#include <io.h>
#define API WINAPI
typedef HMODULE Lib;
#define SYM(l, n) ((void *)GetProcAddress(l, n))
#define D2XX "ftd2xx.dll"
#define L4222 "LibFT4222-64.dll"
#define SEP "\\"
static double now(void) { return GetTickCount64() / 1000.0; }
static void nap(int ms) { Sleep(ms); }
static void quit(int c) { TerminateProcess(GetCurrentProcess(), c); }   // auch dann, wenn ein FTDI-Aufruf hängt
#else
#include <dlfcn.h>
#include <pthread.h>
#include <time.h>
#include <unistd.h>
#define API
typedef void *Lib;
#define SYM(l, n) dlsym(l, n)
#define D2XX "libft4222.so"      // unter Linux enthält libft4222 auch D2XX
#define L4222 "libft4222.so"
#define SEP "/"
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec + t.tv_nsec / 1e9; }
static void nap(int ms) { usleep(ms * 1000); }
static void quit(int c) { _exit(c); }
#endif

#define FRAME 4096
#define CHUNK (2 * FRAME)      // zwei Rahmen je Lesevorgang: einer davon ist immer vollständig
#define BINS 850
#define PERIOD 0.05            // höchstens 20 Zeilen/s
#define ID_FT4222 0x0403601Cu

typedef void *H;
typedef uint32_t (API *tList)(uint32_t *);
typedef uint32_t (API *tInfo)(uint32_t, uint32_t *, uint32_t *, uint32_t *, uint32_t *, char *, char *, H *);
typedef uint32_t (API *tOpen)(int, H *);
typedef uint32_t (API *tClose)(H);
typedef int (API *tInit)(H, int, int, int, int, uint8_t);
typedef int (API *tClock)(H, int);
typedef int (API *tRead)(H, uint8_t *, uint16_t, uint16_t *, int);
typedef int (API *tUninit)(H);
static tList fList; static tInfo fInfo; static tOpen fOpen; static tClose fClose;
static tInit fInit; static tClock fClock; static tRead fRead; static tUninit fUninit;

static void put(char id, const void *d, int n) {
  uint8_t h[3] = { (uint8_t)id, (uint8_t)(n & 255), (uint8_t)(n >> 8) };
  if (fwrite(h, 1, 3, stdout) != 3 || (n && fwrite(d, 1, n, stdout) != (size_t)n) || fflush(stdout)) quit(0);
}
// Status nur bei Änderung melden
static void status(const char *s) { static char last[200]; if (strcmp(last, s)) { snprintf(last, sizeof last, "%s", s); put('S', s, (int)strlen(s)); } }

static volatile int paused = 0;   // 'P' = nicht lesen (Radio sendet), 'G' = weiter
static void order(char c) { if (c == 'P') paused = 1; else if (c == 'G') paused = 0; }
#ifdef _WIN32
static DWORD WINAPI watch(LPVOID p) { char c; DWORD n; (void)p; while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), &c, 1, &n, NULL) && n) order(c); quit(0); return 0; }
#else
static void *watch(void *p) { char c; (void)p; while (read(0, &c, 1) > 0) order(c); quit(0); return NULL; }
#endif

static Lib load(const char *name, int argc, char **argv) {
  char f[1024];
  for (int i = 1; i < argc; i++) {
    snprintf(f, sizeof f, "%s%s%s", argv[i], SEP, name);
#ifdef _WIN32
    wchar_t w[1024]; if (!MultiByteToWideChar(CP_UTF8, 0, f, -1, w, 1024)) continue;
    Lib l = LoadLibraryExW(w, NULL, LOAD_WITH_ALTERED_SEARCH_PATH); if (l) return l;
#else
    Lib l = dlopen(f, RTLD_NOW | RTLD_GLOBAL); if (l) return l;
#endif
  }
#ifdef _WIN32
  return LoadLibraryExA(name, NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);   // vom Windows-Treiber mitgebracht
#else
  return NULL;
#endif
}
static const char *libs(int argc, char **argv) {
  static Lib a, b;
  if (!a) a = load(D2XX, argc, argv);
  if (!a) return D2XX;
  if (!b) b = load(L4222, argc, argv);
  if (!b) return L4222;
  fList = (tList)SYM(a, "FT_CreateDeviceInfoList"); fInfo = (tInfo)SYM(a, "FT_GetDeviceInfoDetail");
  fOpen = (tOpen)SYM(a, "FT_Open"); fClose = (tClose)SYM(a, "FT_Close");
  if (!fList || !fInfo || !fOpen || !fClose) return D2XX;
  fInit = (tInit)SYM(b, "FT4222_SPIMaster_Init"); fClock = (tClock)SYM(b, "FT4222_SetClock");
  fRead = (tRead)SYM(b, "FT4222_SPIMaster_SingleRead"); fUninit = (tUninit)SYM(b, "FT4222_UnInitialize");
  if (!fInit || !fClock || !fRead || !fUninit) return L4222;
  return NULL;
}

// Baustein suchen: er meldet sich mit zwei Schnittstellen, die Daten kommen auf A
static H openScope(void) {
  uint32_t n = 0; int pick = -1; char name[64] = "", msg[120]; H h = NULL;
  uint32_t e = fList(&n); if (e) { snprintf(msg, sizeof msg, "err USB-Liste (%u)", e); status(msg); return NULL; }
  for (uint32_t i = 0; i < n; i++) {
    uint32_t fl, ty, id = 0, loc; H x; char ser[64] = "", desc[128] = "";
    if (fInfo(i, &fl, &ty, &id, &loc, ser, desc, &x) || id != ID_FT4222) continue;
    size_t l = strlen(desc); int isA = l && desc[l - 1] == 'A';
    if (pick < 0 || isA) { pick = (int)i; snprintf(name, sizeof name, "%s", desc); }
    if (isA) break;
  }
  if (pick < 0) { status("nodev"); return NULL; }
  if ((e = fOpen(pick, &h)) || !h) { snprintf(msg, sizeof msg, "err Öffnen (%u)", e); status(msg); return NULL; }
  // SPI-Master, eine Datenleitung, Takt/16, Ruhepegel hoch, zweite Flanke, SS0; Systemtakt 48 MHz
  int s = fInit(h, 1, 4, 1, 1, 1); if (!s) s = fClock(h, 2);
  if (s) { snprintf(msg, sizeof msg, "err SPI (%d)", s); status(msg); fUninit(h); fClose(h); return NULL; }
  snprintf(msg, sizeof msg, "open %s", name); status(msg);
  return h;
}

// Ende des letzten vollständigen Rahmens (Kennung am Rahmenende: 4 × FF 01 EE 01), sonst 0
static int frameEnd(const uint8_t *b, int n) {
  static const uint8_t t[16] = { 255, 1, 238, 1, 255, 1, 238, 1, 255, 1, 238, 1, 255, 1, 238, 1 };
  for (int e = n; e >= FRAME; e--) if (!memcmp(b + e - 16, t, 16)) return e;
  return 0;
}

int main(int argc, char **argv) {
  static uint8_t buf[CHUNK];
#ifdef _WIN32
  _setmode(_fileno(stdout), _O_BINARY);
  SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);
  CreateThread(NULL, 0, watch, NULL, 0, NULL);
#else
  pthread_t th; pthread_create(&th, NULL, watch, NULL);
#endif
  double beat = 0;
  for (;;) {
    put('H', NULL, 0);
    const char *miss = libs(argc, argv);
    if (miss) { char m[80]; snprintf(m, sizeof m, "nolib %s", miss); status(m); nap(3000); continue; }
    H h = openScope(); if (!h) { nap(2000); continue; }
    double good = now();
    for (;;) {
      double t = now(); uint16_t got = 0;
      if (t - beat >= 1) { beat = t; put('H', NULL, 0); }
      if (paused) { good = t; nap(20); continue; }
      // Übertragung nach jedem Lesen beenden, sonst verschieben Lesepausen den Datenstrom um einzelne Bits
      int s = fRead(h, buf, CHUNK, &got, 1);
      if (s) { char m[80]; snprintf(m, sizeof m, "err Lesen (%d)", s); status(m); break; }
      int e = frameEnd(buf, got > CHUNK ? CHUNK : got);
      if (e) { good = now(); status("open"); put('R', buf + e - FRAME, BINS); }
      else if (now() - good > 3) { status("nodata"); break; }   // neu öffnen
      double w = PERIOD - (now() - t); if (w > 0) nap((int)(w * 1000));
    }
    fUninit(h); fClose(h); nap(1000);
  }
}
