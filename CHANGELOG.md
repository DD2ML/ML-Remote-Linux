# Änderungen

Jede Version nennt getrennt, was nur Linux betrifft und welcher Stand der Windows-Version enthalten ist.

## 1.0.3

**Nur Linux, alle Radios:**
- Equalizer für die gesendete Sprache im Reiter „Senden“: fünf Bänder (100, 300, 800, 1600 und 2700 Hz) mit je −12 bis +12 dB, gespeichert je Benutzer und Radio. Er wirkt auch auf den Sprachspeicher, nicht auf FT8, RTTY, RADE und den Prüfton.

**Übernommen aus Windows:** unverändert Stand 1.9.49.

## 1.0.2

**Nur Linux, alle Radios:**
- Die allgemeine Sendesperre ist entfallen. Wer senden darf, bestimmt nur noch das Senderecht beim Benutzer.
- FT-710, FT-2000 und IC-7300 lassen sich neben der Radioauswahl ein- und ausschalten (grün = an, rot = aus, grau durchgestrichen = Kontrolle fehlt), mit Kontrolle über das Radio und nicht während des Sendens.

**Nur Linux, nur Yaesu FT-710:**
- Gegen verzerrtes Sendeaudio (vermutlich gestörte Audiopakete auf dem USB-Weg des Raspberry Pi): Die Soundkarte des FT-710 läuft jetzt mit 44,1 statt 48 kHz.
- Solange das Radio sendet, liest ML-Remote das Scope nicht aus. Der Wasserfall steht so lange.
- Nach Prüfton und FT8 steht im Protokoll, ob das USB-Audio vom Radio vollständig ankam.

**Übernommen aus Windows:** unverändert Stand 1.9.49.

## 1.0.1

**Wichtig für alle mit einem Yaesu FT-710: bitte aktualisieren.** Mit 1.0.0 kann das Radio sofort nach dem Verbinden dauerhaft auf Sendung gehen, auch noch nach dem Beenden von ML-Remote. Bis zum Update das USB-Kabel abziehen.

**Nur Linux:**
- Ursache behoben: An dem Port, der CW und PTT tastet, blieben DTR und RTS nach dem Öffnen eingeschaltet. Sie gehen jetzt direkt beim Öffnen aus und werden geprüft.
- Lassen sich die Leitungen nicht sicher ausschalten, schließt ML-Remote den Port und meldet das am Radio und im Protokoll.
- Beim Beenden gehen die Leitungen immer aus, auch nach einem Absturz.
- Am FT-710 trotzdem RPTT SELECT = OFF in allen Betriebsarten einstellen: Linux schaltet DTR und RTS beim Öffnen für wenige Millisekunden ein.

**Übernommen aus Windows:** unverändert Stand 1.9.49.

## 1.0.0

**Übernommen aus Windows:** Stand 1.9.49 vollständig, außer den unten genannten Teilen.

**Nur Linux:**
- Installation mit einer Zeile von GitHub, Dienst unter systemd, Befehl `ml-remote`
- „Nach Update suchen“ im Browser, mit automatischer Rückkehr zur alten Version
- Fernzugriff über ZeroTier, einzurichten im Browser
- Angesteckte USB-Geräte erscheinen sofort im Browser, feste Zuordnung auch bei mehreren gleichnamigen Soundkarten
- Ports und Soundkarten verbinden sich nach Ab- und Anstecken von selbst wieder
- Rotor Pro.Sis.Tel (CBOX) über USB→RS232

**Nicht enthalten:** microHAM, FSK-RTTY, Übernahme aus ML-Control, Tray-Symbol, ML-Remote Link (das Windows-Programm Link gibt es weiter bei der Windows-Version)
