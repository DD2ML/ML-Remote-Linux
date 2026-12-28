#!/bin/bash
#MLR v=@V@ base=@B@ arch=@A@ sys=@S@ off=@OFF@ len=@LEN@ sha=@SHA@
# ML-Remote Linux – Installation und Update. Aufruf: sudo bash DATEI
SELF=$(readlink -f "$0"); H=/opt/ml-remote; D=/var/lib/ml-remote; L=/usr/local/lib/ml-remote; S=ml-remote.service; T=
die() { echo; echo "Abbruch: $*" >&2; exit 1; }
trap '[ -n "$T" ] && rm -rf "$T"' EXIT
who() { ss "$1" "sport = :$2" | sed -n 's/.*users:(("\([^"]*\)".*/\1/p' | sort -u | paste -sd, ; }
main() {
  [ "$EUID" = 0 ] || die "Bitte mit sudo starten: sudo bash $(basename "$SELF")"
  local m; m=$(uname -m); case "@A@:$m" in arm64:aarch64|x64:x86_64) ;; *) die "Diese Datei ist für @A@, dieser Rechner ist $m. Nötig ist ein 64-Bit-System.";; esac
  local c; for c in apt-get systemctl ss runuser udevadm; do command -v $c >/dev/null || die "Der Befehl „$c“ fehlt. Nötig ist Raspberry Pi OS oder Debian mit systemd."; done
  grep -qs GLIBCXX_3.4.32 /usr/lib/*-linux-gnu/libstdc++.so.6 || die "Dieses System ist zu alt. Nötig ist Raspberry Pi OS oder Debian ab Version 13 (trixie)."
  local new=1 owner; [ -L $H/current ] && new=0
  echo "ML-Remote Linux @V@ (Basis: Windows @B@)"
  if [ $new = 1 ]; then
    [ -z "$(ss -ltnH 'sport = :8080')" ] || { owner=$(who -ltnpH 8080); die "Port 8080 ist belegt${owner:+ durch: $owner}. Bitte das Programm zuerst abschalten. SolidSDR: sudo systemctl disable --now solid-sdr.service"; }
  else echo "Vorhanden: $(cat $H/current/VERSION). Einstellungen bleiben erhalten."; fi
  [ "$(df -Pm /opt | awk 'NR==2{print $4}')" -gt 700 ] || die "Zu wenig freier Speicherplatz (700 MB nötig)"

  echo "Prüfe Datei …"; T=$(mktemp -d) || die "kein temporärer Ordner"
  [ "$(tail -c +$((10#@OFF@ + 1)) "$SELF" | sha256sum | cut -d' ' -f1)" = "@SHA@" ] || die "Die Datei ist unvollständig oder beschädigt"
  mkdir "$T/p"; tail -c +$((10#@OFF@ + 1)) "$SELF" | tar xz --no-same-owner -C "$T/p" || die "Entpacken fehlgeschlagen"

  local need= p; for p in ca-certificates curl alsa-utils rtl-sdr; do dpkg-query -W -f='${db:Status-Abbrev}' $p 2>/dev/null | grep -q '^ii' || need="$need $p"; done
  mkdir -p $L
  if [ -n "$need" ]; then
    echo "Hole Pakete:$need …"; dpkg-query -W -f='${Package}\n' | sort > "$T/a"
    apt-get update -qq || echo "Hinweis: Paketlisten nicht vollständig aktualisiert"
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends $need >"$T/apt" 2>&1 || { tail -5 "$T/apt"; die "Pakete ließen sich nicht installieren"; }
    dpkg-query -W -f='${Package}\n' | sort > "$T/b"; comm -13 "$T/a" "$T/b" >> $L/packages; sort -u -o $L/packages $L/packages
  fi

  getent group plugdev >/dev/null || groupadd --system plugdev
  id ml-remote >/dev/null 2>&1 || useradd --system --user-group --home-dir $D --no-create-home --shell /usr/sbin/nologin ml-remote || die "Benutzer ml-remote ließ sich nicht anlegen"
  install -d -o ml-remote -g ml-remote -m 755 $H $H/versions; install -d -o ml-remote -g ml-remote -m 750 $D

  # Systemteile gehören root, das Programm selbst dem Dienstbenutzer (damit das Update im Browser geht)
  local s="$T/p/system"; install -m 755 "$s/start.sh" $L/start.sh; install -m 755 "$s/ml-remote" /usr/local/bin/ml-remote
  install -m 755 "$s/helper" "$s/zerotier" "$s/install.sh" $L/; install -m 644 "$s/zerotier.asc" $L/zerotier.asc
  install -m 644 "$s/ml-remote-helper.socket" "$s/ml-remote-helper@.service" "$s/ml-remote-update.service" /etc/systemd/system/
  install -D -m 644 "$s/ml-remote.service" /etc/systemd/system/ml-remote.service; install -D -m 644 "$s/70-ml-remote.rules" /etc/udev/rules.d/70-ml-remote.rules
  install -D -m 644 "$s/ml-remote-sdr.conf" /etc/modprobe.d/ml-remote-sdr.conf; echo @S@ > $L/system
  udevadm control --reload 2>/dev/null; udevadm trigger --subsystem-match=usb 2>/dev/null; modprobe -r dvb_usb_rtl28xxu 2>/dev/null
  systemctl daemon-reload; systemctl enable -q ml-remote-helper.socket; systemctl restart ml-remote-helper.socket || echo "Hinweis: Der Hilfsdienst startet nicht. Update-Suche und ZeroTier im Browser gehen dann nicht."
  if [ $new = 1 ]; then echo "Hole ZeroTier …"; $L/zerotier setup || echo "Hinweis: ZeroTier ließ sich nicht holen. ML-Remote versucht es beim Verbinden im Browser noch einmal."; fi

  local dir=$H/versions/@V@-$(date +%s) old; mv "$T/p" "$dir" && chown -R ml-remote:ml-remote "$dir" && chmod 755 "$dir" || die "Kopieren fehlgeschlagen"
  if [ $new = 0 ]; then
    old=$(readlink -f $H/current); systemctl stop $S; echo "$old" > $H/probe; rm -f $H/probe.n $H/rollback; chown ml-remote:ml-remote $H/probe
  fi
  ln -sfn "$dir" $H/current.neu && mv -T $H/current.neu $H/current; chown -h ml-remote:ml-remote $H/current

  if [ ! -s $D/users.json ]; then
      echo; echo "Ersten Admin anlegen"; local n a b
      while :; do
        read -rp "Name: " n </dev/tty || { echo "Kein Admin angelegt. Später nachholen: sudo ml-remote password NAME"; break; }; read -rsp "Passwort (mindestens 8 Zeichen): " a </dev/tty; echo; read -rsp "Noch einmal: " b </dev/tty; echo
        [ "$a" = "$b" ] || { echo "Die Eingaben sind verschieden."; continue; }
        ( cd / && printf '%s' "$a" | runuser -u ml-remote -- env MLR_DATA=$D HOME=$D $H/current/node/node $H/current/src/cli.js password "$n" ) && break
      done
  fi
  systemctl enable -q $S; systemctl restart $S || die "Der Dienst startet nicht. Siehe: ml-remote log"
  echo "Starte …"; local i; for i in $(seq 90); do sleep 1; [ -f $H/probe ] || break; done
  echo; ml-remote status
  if [ $new = 1 ]; then
    owner=$(who -lunpH 4992 | tr ',' '\n' | grep -vx node | paste -sd,); [ -z "$owner" ] || echo "Hinweis: $owner nutzt UDP 4992. Findet ML-Remote das Flex nicht, im Gerätedialog die IP eintragen."
    echo; echo "Fernzugriff über Caddy (Caddyfile wird nicht verändert):"; echo "  remote.deine-domain.de {"; echo "      reverse_proxy localhost:8080"; echo "  }"; echo; echo "Alle Befehle: ml-remote help"
  fi
}
main "$@"; exit $?
