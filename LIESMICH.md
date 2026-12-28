# ML-Remote Linux 1.0.3

Gateway für Raspberry Pi OS ab Version 13 „trixie“ (64 Bit, auch Lite). Basis ist die Windows-Version 1.9.49. Linux hat eine eigene Versionsnummer.

## Installieren

Auf dem Pi diese Zeile eingeben:

```
curl -fsSL https://github.com/DD2ML/ML-Remote-Linux/releases/latest/download/install.sh | sudo bash
```

Das Skript holt die neueste Version, prüft ihre Prüfsumme und installiert sie. Port 8080 muss frei sein, sonst bricht es ab und nennt das Programm, das ihn belegt.

Ohne Internet am Pi: die Datei `ML-Remote-Linux-…-arm64.sh` von der [Release-Seite](https://github.com/DD2ML/ML-Remote-Linux/releases) auf den Pi kopieren und mit `sudo bash DATEI` starten. Die Pakete `alsa-utils` und `rtl-sdr` müssen dann schon vorhanden sein.

Gefragt wird nur nach Name und Passwort des ersten Admins. Danach steht die Adresse da, z. B. `http://192.168.1.20:8080`. Alles Weitere geschieht im Browser unter **Admin → Geräte**.

Caddy, Node-RED und andere Dienste werden nicht verändert. Für den Zugriff über Caddy gehört ins Caddyfile:

```
remote.deine-domain.de {
    reverse_proxy localhost:8080
}
```

Mikrofon im Browser geht nur über HTTPS: über Caddy oder `https://<IP>:8443`.

## Befehle

| Befehl | Wirkung |
|---|---|
| `ml-remote status` | Zustand, Version, Adresse |
| `ml-remote start` / `stop` / `restart` | Dienst schalten |
| `ml-remote log` | Protokoll mitlesen |
| `ml-remote port 8085` | Port ändern |
| `ml-remote password NAME` | Passwort neu setzen |
| `ml-remote update` | neueste Version von GitHub einspielen, Einstellungen bleiben |
| `ml-remote update DATEI` | Version aus einer Datei einspielen |
| `ml-remote remove` | alles vollständig entfernen, auch Einstellungen, Benutzer und Logs |

`remove` fragt vorher nach. Pakete, die erst das Installationsskript geholt hat, werden mit entfernt.

## Update im Browser

**Admin → Update → Nach Update suchen** zeigt, ob es auf GitHub eine neue Version gibt und was sich ändert. **Jetzt aktualisieren** lädt sie, prüft sie und installiert sie. Eine laufende Sendung wird vorher abgewartet. Einstellungen, Benutzer und Logs bleiben, danach müssen sich alle neu anmelden. Startet die neue Version nicht, läuft nach spätestens etwa zweieinhalb Minuten wieder die alte.

Von allein sucht und installiert ML-Remote nichts. Ohne Internet lässt sich darunter eine Installationsdatei hochladen.

## Fernzugriff über ZeroTier

Unter **Admin → Netzwerk** die Network-ID eintragen und **Verbinden** drücken.

1. Bei einem privaten Netz steht dort „wartet auf Freigabe“ mit der Geräte-ID. Das Gerät einmal auf https://my.zerotier.com freigeben.
2. Danach zeigt ML-Remote seine Adresse im ZeroTier-Netz an, auch nach jedem Neustart. Für das Mikrofon die Adresse mit `https` verwenden und die Zertifikatswarnung im Browser bestätigen.
3. PC, Tablet oder Handy der Benutzer brauchen ebenfalls ZeroTier im selben Netz.

Mitglieder des ZeroTier-Netzes erreichen **alle** Dienste auf dem Pi, also z. B. auch Node-RED oder SSH, nicht nur ML-Remote. Andere Geräte im Stationsnetz erreichen sie nicht. Nur Geräte freigeben, denen du vertraust, und für den Zweck am besten ein eigenes, privates Netz anlegen.

Das ZeroTier-Programm kommt bei der Installation vom Hersteller mit und läuft erst, wenn ein Netz eingetragen ist. War ZeroTier schon vorhanden, bleiben seine anderen Netze unberührt, auch bei `ml-remote remove`.

## USB-Geräte

Ein angestecktes Gerät erscheint nach etwa einer Sekunde unter **Admin → Geräte → Angesteckte USB-Geräte**. **+ einrichten** öffnet den Dialog. ML-Remote sendet nichts an ein Gerät, bevor es eingerichtet ist.

| Gerät | Anschluss | Vorausgefüllt |
|---|---|---|
| IC-7300 | ein USB-Kabel | Port und Soundkarte |
| FT-710 | ein USB-Kabel | beide Ports und Soundkarte |
| K3/K3S | USB oder USB→RS232 | Port; Soundkarte wählen |
| FT-2000 | USB→RS232 und USB-Soundkarte | Port; Soundkarte wählen |
| Pro.Sis.Tel (CBOX) | USB→RS232 | Port |
| GS-232-Rotor | USB→RS232 | Port |
| SDR-Stick (RTL2832U) | USB | einschaltbar bei K3S und FT-2000 |

- FlexRadio, ARCO und andere Netzwerkrotoren, Antenna Genius, PGXL und Denkovi laufen wie bisher über das Netzwerk.
- **Umstecken:** Geräte mit Seriennummer werden an jeder Buchse wiedererkannt. Wandler ohne Seriennummer und einzelne Soundkarten merkt sich ML-Remote nach der Buchse, sie sollten also an ihrer Buchse bleiben. Die Soundkarte im IC-7300 oder FT-710 folgt ihrem Radio.
- **Ein Port, ein Programm:** Führt ein anderes Programm den Port in seinem Aufruf (z. B. `rigctld`), steht dessen Name am Gerät. Beide dürfen nicht gleichzeitig laufen.
- **Beim Öffnen eines Ports** schaltet Linux DTR und RTS für wenige Millisekunden ein, bevor ML-Remote sie ausschalten kann. Hängt an diesen Leitungen PTT oder CW, zuerst am Dummyload prüfen.
- **FT-710:** RPTT SELECT = OFF in allen Betriebsarten, PC KEYING = DTR nur, wenn CW aus ML-Remote gebraucht wird.
- **Lautstärke:** ML-Remote stellt die Soundkarte beim Öffnen auf feste Werte und schaltet AGC und Mithören aus. Den Pegel stellst du wie bisher in ML-Remote und am Radio ein.
- **Strom:** Bei mehreren USB-Geräten das 27-W-Netzteil des Pi 5 oder einen USB-Verteiler mit eigenem Netzteil verwenden.
- **Scope des FT-710:** Beim ersten Mal lädt ML-Remote dafür eine FTDI-Bibliothek aus dem Internet.

## Pro.Sis.Tel

Fest 9600 Baud, 8N1. **Stopp** ist der Sanftstopp der Box (`G977`) und geht immer. Ein Richtungswechsel ist erst 5 s nach der letzten Bewegung möglich. Ohne gemeldete Position dreht ML-Remote nicht.

## PTT und microHAM

microHAM ist noch nicht enthalten. K3S und FT-2000 hängen direkt am Pi, die PTT geht per CAT. Der Sequenzer im microHAM-Interface ist dann nicht beteiligt. FSK-RTTY gibt es unter Linux nicht, RTTY läuft als AFSK.

## Interlock

Das Interlock Optibeam wirkt nur zwischen Radios an **demselben** Gateway. Sind Radios auf den Windows-PC und den Pi verteilt, wissen die beiden Gateways nichts voneinander.

## Bedienung

Siehe [BEDIENUNG.md](BEDIENUNG.md).
