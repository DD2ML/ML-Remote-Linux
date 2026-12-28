# ML-Remote Linux

Fernbedienung für Amateurfunkstationen im Browser. Dieses Projekt ist die **Linux-Version** des Gateways für Raspberry Pi OS (64 Bit) ab Version 13 (trixie). Die Windows-Version ist ein eigenes Projekt: [DD2ML/ML-Remote](https://github.com/DD2ML/ML-Remote).

**Version 1.0.3**, Basis Windows 1.9.49. Die Nummern beider Versionen sind unabhängig, die Basis steht bei jeder Version dabei.

> **Hinweis:** An echten Geräten geprüft sind bisher das Sendeaudio von IC-7300 und FT-710 sowie das Ein- und Ausschalten des FT-710. Alles andere ist nur mit simulierten Geräten getestet. Bitte zuerst mit Dummyload senden.

## Unterschiede zur Windows-Version

| | Windows 1.9.49 | Linux 1.0.3 |
|---|---|---|
| Installation | Setup-Programm, Tray-Symbol | eine Skriptdatei, Dienst, Befehl `ml-remote` |
| Update | neues Setup | im Browser über „Nach Update suchen“ oder `ml-remote update` |
| Fernzugriff | eigener Reverse-Proxy oder VPN | zusätzlich ZeroTier, einzurichten im Browser |
| Bedienung im Browser | gleich | gleich, dazu USB-Liste und Reiter „Update“ |
| FlexRadio, Antenna Genius, PGXL, Denkovi | ja | ja, unverändert |
| IC-7300, FT-710, K3/K3S, FT-2000 | ja | ja, Port und Soundkarte aus der USB-Liste |
| SDR-Stick, FT8/FT4, RADE V2 | ja | ja |
| Rotoren GS-232, rotctld, Node-RED | ja | ja |
| Rotor Pro.Sis.Tel (CBOX) | nein | ja |
| microHAM | ja | noch nicht |
| RTTY | FSK und AFSK | nur AFSK |
| Übernahme aus ML-Control | ja | nein |
| Allgemeine Sendesperre | ja | nein, nur das Senderecht je Benutzer |
| Equalizer für gesendete Sprache | nein | ja |
| Radio ein- und ausschalten | nein | FT-710, FT-2000, IC-7300 |
| Soundkarte des FT-710 | 48 kHz | 44,1 kHz |

## Installation

Raspberry Pi mit Raspberry Pi OS ab Version 13 (64 Bit), dann:

```
curl -fsSL https://github.com/DD2ML/ML-Remote-Linux/releases/latest/download/install.sh | sudo bash
```

Es fragt nur nach Name und Passwort des ersten Admins.

Anleitung: [LIESMICH.md](LIESMICH.md), Bedienung: [BEDIENUNG.md](BEDIENUNG.md), Änderungen: [CHANGELOG.md](CHANGELOG.md)

Wer senden darf, legt der Admin beim Benutzer fest. Verantwortlich für die Aussendung ist der Funkamateur, der die Station betreibt.

## Aufbau

| Ordner | Inhalt |
|---|---|
| `src` | Gateway (Node.js 22) |
| `public` | Oberfläche im Browser |
| `native` | Hilfsprogramme für FT8/FT4, RADE und FT-710 (C/C++), Anpassung von RtAudio |
| `linux` | Installationsskript, Dienst, Befehl, Bau der Installationsdatei |

## Selbst bauen

GitHub baut jede neue Version selbst (`.github/workflows/release.yml`, Ablauf in `linux/ci.sh`): Steht in `src/main.js` und `package.json` eine neue Versionsnummer und in `CHANGELOG.md` der Abschnitt dazu, entsteht nach dem Hochladen automatisch ein Release.

Von Hand:

Unter Debian x64 mit Node.js 22, Python 3, `g++`, `libasound2-dev` und für ARM64 `g++-aarch64-linux-gnu`. Vorher [rade_c](https://github.com/freedv/rade_c) v2.0.0 für die Zielarchitektur bauen.

```
ARCH=arm64 NODE_BIN=/pfad/node-arm64 RADE=/pfad/rade_c RADE_BUILD=/pfad/rade_c/build-arm64 \
ASOUND=/pfad/mit/libasound.so.2-arm64 linux/build.sh
```

Ergebnis: `linux/out/arm64/ML-Remote-Linux-1.0.3-arm64.sh`

## Lizenz

GPLv3, siehe [LICENSE](LICENSE). Verwendete Komponenten: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)

73, DD2ML
