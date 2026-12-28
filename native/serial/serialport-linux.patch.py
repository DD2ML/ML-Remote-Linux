#!/usr/bin/env python3
# Passt @serialport/bindings-cpp 13.0.0 für ML-Remote Linux an. DTR/RTS können ein Radio tasten (CW, PTT):
#  1. Linux schaltet beim Öffnen DTR und RTS ein. Sie gehen sofort danach wieder aus, noch vor allen Port-Einstellungen.
#  2. Lehnt der Treiber den Break-Befehl ab (CP2105, zweiter Port, ab Linux 6.5), werden DTR/RTS trotzdem gesetzt. Bisher blieben beide an.
#  3. Nach dem Setzen wird zurückgelesen. Stimmen DTR/RTS nicht, meldet set() einen Fehler.
import sys
s = open(sys.argv[1]).read()
def r(a, b):
    global s
    assert s.count(a) == 1, (s.count(a), a); s = s.replace(a, b)
r('    return;\n  }\n\n  if (-1 == setup(fd, this)) {', '    return;\n  }\n\n  int lines = TIOCM_DTR | TIOCM_RTS;\n  ioctl(fd, TIOCMBIC, &lines);\n\n  if (-1 == setup(fd, this)) {')
r('  if (-1 == result) {\n    snprintf(errorString, sizeof(errorString), "Error: %s, cannot set"', '  if (-1 == result && brk) {\n    snprintf(errorString, sizeof(errorString), "Error: %s, cannot set"')
r('  if (-1 == ioctl(fd, TIOCMSET, &bits)) {\n    snprintf(errorString, sizeof(errorString), "Error: %s, cannot set", strerror(errno));\n    this->SetError(errorString);\n    return;\n  }\n',
  '  if (-1 == ioctl(fd, TIOCMSET, &bits)) {\n    snprintf(errorString, sizeof(errorString), "Error: %s, cannot set", strerror(errno));\n    this->SetError(errorString);\n    return;\n  }\n  int now = 0;\n  if (-1 == ioctl(fd, TIOCMGET, &now) || ((now ^ bits) & (TIOCM_DTR | TIOCM_RTS))) {\n    snprintf(errorString, sizeof(errorString), "Error: DTR/RTS not as requested, cannot set");\n    this->SetError(errorString);\n    return;\n  }\n')
open(sys.argv[2], 'w').write(s)
