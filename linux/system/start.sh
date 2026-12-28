#!/bin/sh
# Startet ML-Remote Linux. Nach einem Update läuft die neue Version auf Probe: Bestätigt sie sich nicht
# (Datei „probe“ verschwindet 10 s nach dem Start), wird nach zwei Versuchen auf die vorige zurückgeschaltet.
H=${MLR_HOME:-/opt/ml-remote}
[ -f "$H/probe" ] || exec "$H/current/node/node" "$H/current/src/main.js"

n=$(cat "$H/probe.n" 2>/dev/null || echo 0)
if [ "$n" -ge 2 ]; then
  old=$(cat "$H/probe"); bad=$(cat "$H/current/VERSION" 2>/dev/null)
  if [ -x "$old/node/node" ]; then ln -sfn "$old" "$H/current"; echo "$bad" > "$H/rollback"; echo "Version $bad startet nicht, zurück auf $(cat "$old/VERSION")"; fi
  rm -f "$H/probe" "$H/probe.n"
  exec "$H/current/node/node" "$H/current/src/main.js"
fi
echo $((n + 1)) > "$H/probe.n"
"$H/current/node/node" "$H/current/src/main.js" & p=$!
trap 'kill -TERM $p 2>/dev/null; wait $p; exit 0' TERM INT
i=0
while [ -f "$H/probe" ] && kill -0 $p 2>/dev/null; do
  i=$((i + 1)); [ $i -gt 60 ] && { echo "Neue Version antwortet nicht"; kill -TERM $p; sleep 5; kill -KILL $p 2>/dev/null; break; }
  sleep 1
done
wait $p; c=$?
[ $c -eq 0 ] && c=1   # auch ein vorzeitiges Ende ohne Fehler zählt als Neustart
exit $c
