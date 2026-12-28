#!/bin/bash
# ML-Remote Linux: neueste Version von GitHub holen und installieren oder aktualisieren
#   curl -fsSL https://github.com/DD2ML/ML-Remote-Linux/releases/latest/download/install.sh | sudo bash
URL=${MLR_URL:-https://github.com/DD2ML/ML-Remote-Linux/releases}; T=; ST=
state() { [ -z "$ST" ] || { echo "$*" > "$ST.neu" && mv -f "$ST.neu" "$ST"; }; }
die() { state "error $*"; echo; echo "Abbruch: $*" >&2; exit 1; }
trap '[ -n "$T" ] && rm -rf "$T"' EXIT
get() { curl -fsSL --retry 3 --connect-timeout 20 "$@"; }
val() { sed -n "s/^$1=\([A-Za-z0-9._-]*\)$/\1/p" "$T/v" | head -1; }
main() {
  [ "${1:-}" = --service ] && { ST=/run/ml-remote/update; mkdir -p /run/ml-remote; }
  [ "$EUID" = 0 ] || die "Bitte mit sudo starten"
  command -v apt-get >/dev/null && command -v systemctl >/dev/null || die "Nötig ist Raspberry Pi OS oder Debian mit systemd"
  local a v f sha size p n free
  case "$(uname -m)" in aarch64) a=arm64;; x86_64) a=x64;; *) die "Nötig ist ein 64-Bit-System. Dieser Rechner meldet $(uname -m).";; esac
  T=$(mktemp -d /var/tmp/ml-remote.XXXXXX) || die "kein temporärer Ordner"
  state "download 0"; get -o "$T/v" "$URL/latest/download/version.txt" || die "GitHub ist nicht erreichbar oder es gibt noch keine Veröffentlichung"
  v=$(val version); sha=$(val "sha256_$a"); size=$(val "size_$a"); f=ML-Remote-Linux-$v-$a.sh
  [[ $v =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "Die Versionsangabe auf GitHub ist nicht lesbar"
  [[ $sha =~ ^[0-9a-f]{64}$ && $size =~ ^[0-9]+$ ]] || die "Version $v gibt es nicht für diesen Rechner ($a)"
  free=$(df -Pm /var/tmp | awk 'NR==2{print $4}'); [ "$free" -gt 500 ] || die "Zu wenig freier Speicherplatz (500 MB nötig)"
  echo "Lade ML-Remote Linux $v ($((size / 1000000)) MB) …"
  get -o "$T/$f" "$URL/download/v$v/$f" & p=$!
  while kill -0 $p 2>/dev/null; do n=$(stat -c %s "$T/$f" 2>/dev/null || echo 0); n=$((n * 100 / size)); state "download $n"; [ -t 1 ] && printf '\r  %d %%' $n; sleep 1; done
  wait $p || die "Der Download ist fehlgeschlagen"; [ -t 1 ] && printf '\r  100 %%\n'
  [ "$(sha256sum "$T/$f" | cut -d' ' -f1)" = "$sha" ] || die "Die geladene Datei ist unvollständig oder verändert"
  if [ -n "$ST" ]; then   # laufende Sendung abwarten, höchstens 3 min
    p=$(runuser -u ml-remote -- sh -c 'cd /; MLR_DATA=/var/lib/ml-remote /opt/ml-remote/current/node/node /opt/ml-remote/current/src/cli.js show' | cut -d' ' -f1); [[ $p =~ ^[0-9]+$ ]] || p=8080
    for n in $(seq 180); do curl -s -m 3 --noproxy '*' "http://127.0.0.1:$p/api/status" | grep -q '"tx":true' || break; state "wait"; sleep 1; done
    state "install"; bash "$T/$f" > "$T/log" 2>&1; n=$?; cat "$T/log"
    [ $n = 0 ] || die "$(sed -n 's/^Abbruch: //p' "$T/log" | tail -1)"
    [ -s /opt/ml-remote/rollback ] && die "Version $v ist nicht gestartet, die vorige läuft wieder"
    state "done $v"
  else bash "$T/$f" </dev/null || exit 1; fi
}
main "$@"; exit $?
