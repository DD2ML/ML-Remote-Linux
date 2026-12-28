# Verwendete Komponenten

ML-Remote steht unter der GPLv3 (siehe `LICENSE`). Darin enthalten oder mitgeliefert sind:

| Komponente | Verwendung | Lizenz |
|---|---|---|
| [AetherSDR](https://github.com/aethersdr/AetherSDR) | Wasserfall in `public/app.js`: Farbverstärkung, Schwarzpunkt, Auto Black, Farbschema und Vorgabewerte, nach JavaScript übertragen und angepasst (DD2ML, 2026) | GPLv3, `LICENSE` |
| [ft8_lib](https://github.com/kgoba/ft8_lib), Kārlis Goba | FT8/FT4, `native/ftx` | MIT, `native/ftx/LICENSE-ft8_lib.txt` |
| [KISS FFT](https://github.com/mborgerding/kissfft), Mark Borgerding | in ft8_lib, `native/ftx/fft` | BSD-3-Clause, `native/ftx/LICENSE-kissfft.txt` |
| [rade_c](https://github.com/freedv/rade_c), [radae](https://github.com/drowe67/radae) | RADE V2, `native/rade` | BSD-2-Clause, `native/rade/LICENSE-rade_c.txt`, `LICENSE-radae.txt` |
| [freedv-backend](https://github.com/freedv/freedv-backend) | Rufzeichen in RADE, `native/rade/text` | BSD-2-Clause, `native/rade/LICENSE-freedv-backend.txt` |
| [Opus](https://opus-codec.org) | Sprachcodec, in `mlr-rade` und `audify` | BSD-3-Clause, `native/rade/LICENSE-opus.txt` |
| [RtAudio](https://github.com/thestk/rtaudio) | Soundkarte, in `audify`; für Linux angepasst mit `native/audio/rtaudio-linux.patch.py` (DD2ML, 2026) | MIT-ähnlich, `licenses/LICENSE-rtaudio.txt` |
| [Node.js](https://nodejs.org) | Laufzeit in der Installationsdatei | MIT u. a., `licenses/LICENSE-nodejs.txt` |
| npm-Pakete (audify, serialport, selfsigned, ws und deren Abhängigkeiten); `@serialport/bindings-cpp` für Linux angepasst mit `native/serial/serialport-linux.patch.py` (DD2ML, 2026) | siehe `package-lock.json` | MIT, ISC, BSD, Apache-2.0 u. a., Texte in den Paketordnern unter `node_modules` |

Nicht enthalten, aber genutzt: `alsa-utils` und `rtl-sdr` (Pakete von Debian, holt das Installationsskript), [ZeroTier](https://www.zerotier.com) (Paket des Herstellers, holt das Installationsskript; enthalten ist nur dessen öffentlicher Signaturschlüssel `linux/system/zerotier.asc`) und `libft4222` von FTDI für das Scope des FT-710 (wird bei der ersten Benutzung vom Paketserver PyPI geladen und per Prüfsumme geprüft).

Produktnamen gehören ihren jeweiligen Inhabern. ML-Remote ist ein unabhängiges Projekt.
