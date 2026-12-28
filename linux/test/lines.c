// Test: bildet /dev/lines-test wie den zweiten Port des CP2105 (FT-710) unter Linux ab 6.5 nach.
// Öffnen schaltet DTR und RTS ein, der Break-Befehl wird abgelehnt. LINES_TEST=defekt: DTR lässt sich nicht ausschalten.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <termios.h>
#include <unistd.h>
static int F = -1, L, HUP = 1;
#define REAL(n, t) static __typeof__(t) *o; if (!o) o = dlsym(RTLD_NEXT, n)
static void say(const char *w) { fprintf(stderr, "L %s %d %d\n", w, !!(L & TIOCM_DTR), !!(L & TIOCM_RTS)); }
static int stuck(void) { const char *t = getenv("LINES_TEST"); return t && !strcmp(t, "defekt") ? TIOCM_DTR : 0; }
static int op(const char *p, int f, mode_t m) {
  REAL("open", int(const char *, int, ...)); if (strcmp(p, "/dev/lines-test")) return o(p, f, m);
  F = o("/dev/ptmx", f, 0); grantpt(F); unlockpt(F); L = TIOCM_DTR | TIOCM_RTS; say("auf"); return F;
}
int open(const char *p, int f, ...) { va_list a; va_start(a, f); mode_t m = va_arg(a, int); va_end(a); return op(p, f, m); }
int open64(const char *p, int f, ...) { va_list a; va_start(a, f); mode_t m = va_arg(a, int); va_end(a); return op(p, f, m); }
int close(int fd) { REAL("close", int(int)); if (fd >= 0 && fd == F) { if (HUP) L = 0; say("zu"); F = -1; } return o(fd); }
int tcsetattr(int fd, int a, const struct termios *t) { REAL("tcsetattr", int(int, int, const struct termios *)); if (fd == F) HUP = !!(t->c_cflag & HUPCL); return o(fd, a, t); }
int ioctl(int fd, unsigned long r, ...) {
  REAL("ioctl", int(int, unsigned long, ...)); va_list a; va_start(a, r); void *p = va_arg(a, void *); va_end(a);
  if (fd >= 0 && fd == F) switch (r) {
    case TIOCMGET: *(int *)p = L; return 0;
    case TIOCCBRK: case TIOCSBRK: errno = ENOTTY; return -1;
    case TIOCMSET: L = (*(int *)p & (TIOCM_DTR | TIOCM_RTS)) | stuck(); say("set"); return 0;
    case TIOCMBIC: L = (L & ~*(int *)p) | stuck(); say("aus"); return 0;
    case TIOCMBIS: L |= *(int *)p; say("an"); return 0;
  }
  return o(fd, r, p);
}
