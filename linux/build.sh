#!/bin/bash
# Baut die Installationsdatei ML-Remote-Linux-<Version>-<Architektur>.sh (auf Linux x64, siehe README)
#  ARCH=arm64|x64   NODE_BIN=node-Programm der Zielarchitektur (Node.js 22)
#  NODE_INC=Ordner include/node von Node.js 22   RADE=Quelltext rade_c v2.0.0   RADE_BUILD=dessen Bauverzeichnis für die Zielarchitektur   ASOUND=Ordner mit libasound.so.2 der Zielarchitektur
set -e
: "${ARCH:=arm64}" "${NODE_BIN:?}" "${RADE:?}" "${RADE_BUILD:?}" "${ASOUND:=}"
cd "$(dirname "$0")/.."; ROOT=$PWD; O=$ROOT/linux/out/$ARCH; S=$O/stage; rm -rf "$S"; mkdir -p "$S/node" "$S/system"
X=; [ "$ARCH" = arm64 ] && [ "$(uname -m)" != aarch64 ] && X=aarch64-linux-gnu-
V=$(sed -n "s/^const VERSION = '\([^']*\)', BASE = '\([^']*\)'.*/\1/p" src/main.js); B=$(sed -n "s/^const VERSION = '\([^']*\)', BASE = '\([^']*\)'.*/\2/p" src/main.js); SYS=$(cat linux/system-level)
cp -r src public package.json package-lock.json LICENSE THIRD-PARTY-NOTICES.md LIESMICH.md BEDIENUNG.md CHANGELOG.md licenses "$S/"; echo "$V" > "$S/VERSION"; echo "$B" > "$S/BASE"
# Hilfsprogramme
for d in ftx ft710 rade; do mkdir -p "$S/native/$d"; cp native/$d/LICENSE-* "$S/native/$d/" 2>/dev/null || true; done
(cd native/ftx && ${X}gcc -O3 -I. -DHAVE_STPCPY -static -s -o "$S/native/ftx/mlr-ftx" mlr-ftx.c ft8/*.c common/monitor.c fft/*.c -lm 2>/dev/null)
(cd native/ft710 && ${X}gcc -O2 -s -o "$S/native/ft710/mlr-ft710" mlr-ft710.c -ldl -lpthread 2>/dev/null)
(cd native/rade && ${X}g++ -O2 -std=c++17 -I. -I"$RADE/src" mlr-rade.cpp text/rade_text.cpp -DIS_BUILDING_RADE_API=1 -static -s -o "$S/native/rade/mlr-rade" "$RADE_BUILD/src/librade_internal.a" "$RADE_BUILD/build_opus-prefix/src/build_opus/.libs/libopus.a" -lm)
# Node.js-Module; nur was unter Linux gebraucht wird
(cd "$S" && npm ci --omit=dev --ignore-scripts --silent && cd node_modules/audify && node ../prebuild-install/bin.js -r napi --platform linux --arch "$ARCH")
AU=$S/node_modules/audify; python3 native/audio/rtaudio-linux.patch.py "$AU/vendor/rtaudio/RtAudio.cpp" "$O/RtAudio.cpp"; mkdir -p "$O/inc"; ln -sfn /usr/include/alsa "$O/inc/alsa"
${X}g++ -O2 -fPIC -shared -s -std=c++11 -D__LINUX_ALSA__ -DHAVE_GETTIMEOFDAY -I"$AU/vendor/rtaudio" -idirafter "$O/inc" -Wl,-soname,librtaudio.so.8 -o "$AU/build/Release/librtaudio.so.8" "$O/RtAudio.cpp" ${ASOUND:+-L$ASOUND} -l:libasound.so.2 -lpthread
rm -f "$AU/build/Release/librtaudio.so" "$AU/build/Release/libopus.so"; cp "$AU/vendor/rtaudio/LICENSE" "$AU/LICENSE-rtaudio"; cp "$AU/vendor/opus/COPYING" "$AU/LICENSE-opus"; rm -rf "$AU/src" "$AU/vendor"
find "$S/node_modules/@serialport/bindings-cpp/prebuilds" -mindepth 1 -maxdepth 1 ! -name "linux-$ARCH" -exec rm -rf {} +
# Serielle Bibliothek mit sicheren DTR/RTS-Leitungen (NODE_INC = Header von Node.js, sonst neben node)
: "${NODE_INC:=$(dirname "$NODE_BIN")/../include/node}"; SP=$S/node_modules/@serialport/bindings-cpp; mkdir -p "$O/sp"; cp "$SP"/src/* "$O/sp/"; python3 native/serial/serialport-linux.patch.py "$SP/src/serialport_unix.cpp" "$O/sp/serialport_unix.cpp" 2>/dev/null || { echo "Anpassung der seriellen Bibliothek fehlgeschlagen"; exit 1; }
rm -f "$SP/prebuilds/linux-$ARCH/"*
${X}g++ -shared -fPIC -O2 -s -std=c++17 -DNAPI_CPP_EXCEPTIONS -DNODE_GYP_MODULE_NAME=bindings -DBUILDING_NODE_EXTENSION -I"$NODE_INC" -I"$S/node_modules/node-addon-api" "$O"/sp/{serialport,serialport_unix,serialport_linux,poller}.cpp -o "$SP/prebuilds/linux-$ARCH/@serialport+bindings-cpp.glibc.node"
cp "$NODE_BIN" "$S/node/node"; chmod 755 "$S/node/node"; cp linux/system/* linux/install.sh "$S/system/"; chmod 755 "$S/system/start.sh" "$S/system/ml-remote"
# Alles in eine Datei: Kopf (Skript) + tar.gz
tar -C "$S" --owner=0 --group=0 --sort=name --mtime=@0 -c . | gzip -9n > "$O/payload.tgz"
LEN=$(stat -c %s "$O/payload.tgz"); SHA=$(sha256sum "$O/payload.tgz" | cut -d' ' -f1); F=$O/ML-Remote-Linux-$V-$ARCH.sh
sed "s/@V@/$V/g; s/@B@/$B/g; s/@A@/$ARCH/g; s/@S@/$SYS/g; s/@LEN@/$LEN/g; s/@SHA@/$SHA/g" linux/install.head.sh > "$O/head"
N=$(sed 's/@OFF@/0000000000/g' "$O/head" | wc -c); sed "s/@OFF@/$(printf %010d "$N")/g" "$O/head" > "$F"; cat "$O/payload.tgz" >> "$F"; ls -l "$F"
