#!/bin/bash
# Baut die Installationsdatei samt Hilfsprogrammen auf einem Ubuntu-Rechner der Zielarchitektur und legt alles für das Release bereit.
# Aufruf: linux/ci.sh ZIELORDNER     (Node.js 22 im Pfad; RADE_SRC und OPUS_URL nur, wenn ohne Netz gebaut wird)
set -euo pipefail
OUT=$(mkdir -p "$1" && cd "$1" && pwd); cd "$(dirname "$0")/.."; ROOT=$PWD; W=$(mktemp -d); trap 'rm -rf "$W"' EXIT
case "$(uname -m)" in aarch64) ARCH=arm64;; x86_64) ARCH=x64;; esac
V=$(sed -n "s/^const VERSION = '\([^']*\)'.*/\1/p" src/main.js); B=$(sed -n "s/^const VERSION = '[^']*', BASE = '\([^']*\)'.*/\1/p" src/main.js)
[[ $V =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; [ "$V" = "$(node -p "require('./package.json').version")" ]
sed -n "/^## ${V//./\\.}\$/,/^## [0-9]/p" CHANGELOG.md | sed '/^## [0-9]/d' | sed '/./,$!d' > "$W/notes.md"; [ -s "$W/notes.md" ] || { echo "Kein Abschnitt für $V in CHANGELOG.md"; exit 1; }

# RADE (rade_c v2.0.0, fester Stand)
RC=9d7a950dd6139d3a054a57a98aa19fae52471f6c; R=${RADE_SRC:-$W/rade_c}
if [ -z "${RADE_SRC:-}" ]; then git init -q "$R"; git -C "$R" fetch -q --depth 1 https://github.com/freedv/rade_c "$RC"; git -C "$R" checkout -q FETCH_HEAD; fi
[ "$(git -C "$R" rev-parse HEAD)" = "$RC" ]
cmake -S "$R" -B "$W/rade" -DCMAKE_BUILD_TYPE=Release ${OPUS_URL:+-DOPUS_URL="$OPUS_URL" -DOPUS_URL_HASH=SHA256=6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1} > "$W/rade.log" 2>&1 && cmake --build "$W/rade" -j"$(nproc)" >> "$W/rade.log" 2>&1 || { tail -40 "$W/rade.log"; exit 1; }

ARCH=$ARCH NODE_BIN=$(node -p process.execPath) RADE=$R RADE_BUILD=$W/rade bash linux/build.sh
F=ML-Remote-Linux-$V-$ARCH.sh; cp "linux/out/$ARCH/$F" linux/install.sh "$OUT/"

# Prüfen: Paket auspacken, Module laden, FT8 erzeugen, Gateway starten
S=$W/t; mkdir -p "$S" "$W/data"; tail -c +$((10#$(sed -n '2s/.* off=\([0-9]*\).*/\1/p' "$OUT/$F") + 1)) "$OUT/$F" | tar xz -C "$S"; N=$S/node/node
"$N" -e "const a=require('$S/node_modules/audify');new a.RtAudio(a.RtAudioApi.LINUX_ALSA).getDevices();new a.OpusEncoder(48000,1,2048);if(!require('$S/node_modules/serialport').SerialPort)throw 1;console.log('Module geladen')" 2>/dev/null
gcc -shared -fPIC -O1 -o "$W/lines.so" linux/test/lines.c -ldl; for t in normal defekt; do LINES_TEST=$t LD_PRELOAD=$W/lines.so "$N" linux/test/lines.js "$S"; done
printf 'G ft8 1000 CQ DL1ABC JN58\nQ\n' | "$S/native/ftx/mlr-ftx" > "$W/ftx"; [ "$(stat -c %s "$W/ftx")" -gt 100000 ]; echo "FT8 in Ordnung"
printf 'Q\0\0\0\0' | timeout 20 "$S/native/rade/mlr-rade" >/dev/null 2>&1; echo "RADE startet"
printf testtest12 | MLR_DATA=$W/data "$N" "$S/src/cli.js" password test; MLR_DATA=$W/data "$N" "$S/src/cli.js" port 18080
MLR_DATA=$W/data MLR_SERVICE=1 "$N" "$S/src/main.js" >"$W/gw.log" 2>&1 & P=$!; OK=; for i in $(seq 40); do sleep .5; curl -s --noproxy '*' http://127.0.0.1:18080/api/status | grep -q "\"version\":\"$V\"" && { OK=1; break; }; done; kill $P; wait $P || true
[ -n "$OK" ] || { cat "$W/gw.log"; exit 1; }; echo "Gateway startet"

{ echo "version=$V"; echo "base=$B"; echo "size_$ARCH=$(stat -c %s "$OUT/$F")"; echo "sha256_$ARCH=$(sha256sum "$OUT/$F" | cut -d' ' -f1)"; } > "$OUT/version.txt"
sed 's/\*\*//g; s/`//g' "$W/notes.md" > "$OUT/changes.txt"
{ echo "**Installation auf dem Raspberry Pi** (Raspberry Pi OS ab Version 13, 64 Bit):"; echo; echo '```'; echo "curl -fsSL https://github.com/DD2ML/ML-Remote-Linux/releases/latest/download/install.sh | sudo bash"; echo '```'; echo; cat "$W/notes.md"; } > "$OUT/../release.md"
cat "$OUT/version.txt"
