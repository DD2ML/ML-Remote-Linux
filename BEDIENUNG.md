# ML-Remote – Bedienung

Diese Anleitung stammt aus der Windows-Version 1.9.49 und gilt für die Bedienung im Browser auch unter Linux. Nicht unter Linux gilt alles zu Installation, Tray-Symbol, ML-Control, microHAM, FSK und `rtl_tcp.exe`. Installation und Unterschiede stehen in [LIESMICH.md](LIESMICH.md).

## Installation

1. `ML-Remote-Setup-1.3.0.exe` starten. Das Setup ist nicht signiert. Zeigt Windows „Der Computer wurde durch Windows geschützt“, dann auf **Weitere Informationen → Trotzdem ausführen** klicken.
2. Auswählen, was eingerichtet werden soll: Desktop-Verknüpfung, Autostart bei der Anmeldung, Firewall-Freigabe.
3. Am Ende startet ML-Remote. Neben der Uhr erscheint das Symbol, und der Browser öffnet die Ersteinrichtung. Dort legst du das Admin-Konto an. Das geht nur direkt an diesem PC.

Eine Update-Installation über eine ältere Version ist möglich. Einstellungen, Benutzer und Log bleiben erhalten.
Deinstallieren über *Einstellungen → Apps*. Die Daten in `C:\ProgramData\ML-Remote` bleiben dabei, außer du bestätigst das Löschen.

## Tray-Symbol

Doppelklick öffnet die Station im Browser. Rechtsklick zeigt das Menü: Station, Op Desk und Admin öffnen, Protokoll anzeigen, Datenordner, Neu starten, Beenden.
Stürzt der Server ab, startet das Tray-Programm ihn neu und meldet das in einer Sprechblase. Startfehler wie ein belegter Port erscheinen ebenfalls dort und stehen in `C:\ProgramData\ML-Remote\ml-remote.log`.

## Geräte einrichten (Admin → Geräte)

- **+ Radio hinzufügen**, Typ wählen (FlexRadio, Elecraft K3/K3S, Yaesu FT-2000, Demo), Felder ausfüllen und speichern.
  - FlexRadio: **Im Netz suchen** findet das Radio im selben Netz, ein Klick übernimmt IP und Name. Liegt es in einem anderen Netz, die IP von Hand eintragen.
  - K3S/FT-2000: COM-Port und Soundkarte aus der Liste wählen.
- **Mehrere Radios gleichzeitig:** Jeder Benutzer wählt oben links sein Radio (ein Benutzer – ein Radio). Belegte Radios stehen in der Liste mit dem Namen dessen, der die Kontrolle hat. Du kannst sie trotzdem wählen, hörst dann mit und stellst dich an. Kontrolle, Warteschlange, Sendeschutz und FT8 gelten je Radio, alle Radios dürfen gleichzeitig senden.
- Verbunden ist ein Radio nur, solange es jemand gewählt hat. 10 s nachdem niemand es mehr gewählt hat, trennt ML-Remote die Verbindung – nicht während gesendet wird und nicht, solange FT8 läuft. Läuft FT8 ohne Benutzer weiter, endet es nach 5 Minuten.
- Wechselt jemand das Radio, gibt er die Kontrolle über das alte sofort ab. Während er sendet, geht der Wechsel nicht.
- **Power Genius XL** ist je Radio ein- und ausschaltbar (Adresse, Code, Eingang A/B), auch am K3S/FT-2000. Am Flex kommt die Adresse vom Radio. Operate/Standby geht nur über ein verknüpftes Flex, sonst zeigt ML-Remote nur die Werte an.
- **Antennenumschaltung (Stack Match):** Unter Admin → Geräte → *Antenna Genius hinzufügen* Adresse und Port (9007) eintragen. ML-Remote verbindet sich direkt mit der Antenna Genius, dein Node-RED-Flow kann parallel weiterlaufen. In der Rotorleiste erscheinen die Stack-Gruppen (mit mehr als einem Ausgang), die zum Band deines Radios passen; der aktive Ausgang ist grün, ein Klick schaltet. Umschalten darf, wer an einem Radio die Kontrolle hat (oder ein Admin), und es ist gesperrt, solange irgendein Radio sendet.
- Flex: ML-Remote meldet sich als Programm „ML-Remote“ mit dem Stationsnamen aus den Geräteeinstellungen (Standard „ML-Remote“). SmartSDR CAT und DAX zeigen den Client damit zur Auswahl an. Für FT8 nutzt ML-Remote den DAX-Kanal 4.
- **+ Rotor hinzufügen**: GS-232 über Netzwerk (z. B. microHAM ARCO), GS-232 über COM-Port, Hamlib rotctld oder **Node-RED** (eigener Flow nötig, nicht enthalten). Alle Rotoren stehen unten in der Rotorleiste, unabhängig vom Radio. Ein Klick öffnet die Drehsteuerung. Drehen darf, wer an irgendeinem Radio die Kontrolle hat (oder ein Admin).
- **Antennen am Mast**: Je Rotor lassen sich mehrere Antennen mit Versatz und Bändern eintragen (z. B. 40m-Beam +90°). Im Rotor-Panel wählst du die Antenne, Richtungen beziehen sich auf sie. Weitere Antennen erscheinen als eigener Zeiger im Kompass. **Zum Spot** sucht Rotor und Antenne passend zum Band des Spots.
- Hinweis zum Flex: ML-Remote belegt einen multiFLEX-Platz (6600: 2, 6400: 1).

Station & Senden, DX-Cluster, Wavelog und Netzwerk haben ebenfalls eigene Seiten unter Admin. Netzwerk-Änderungen werden mit **Jetzt neu starten** wirksam.

## Wavelog (Mein Profil)

Jeder Operator richtet seinen eigenen Wavelog-Zugang ein, unter **Mein Profil** oben im Menü:

1. In Wavelog unter *Konto → API-Schlüssel* einen Schlüssel mit **Lesen+Schreiben** anlegen (ab Wavelog 1.8.6).
2. URL und Schlüssel eintragen, **Verbindung testen**, das Stationsprofil wählen, den Haken **Meine QSOs zu Wavelog hochladen** setzen und speichern.

Was dann passiert:
- Jeder Benutzer hat sein eigenes Log auf dem Gateway, ein Stationslog gibt es nicht. Für eine Clubstation legst du einen eigenen Benutzer mit dem Club-Rufzeichen und dessen Wavelog-Zugang an. Das bisherige gemeinsame Log wird beim ersten Start von 1.6 auf die Benutzer verteilt (die alte Datei bleibt als `log-migriert.json` erhalten).
- Die QSOs dieses Operators gehen in sein Wavelog. Die Spalte *WL* zeigt den Stand: ✓ hochgeladen, … wartet, ✗ fehlgeschlagen. Fehlgeschlagene Uploads werden jede Minute erneut versucht.
- Worked-before im Log und die Spot-Farben kommen aus seinem Wavelog: **rot** = DXCC unbestätigt, **orange** = auf dem Band unbestätigt, **grau** = auf dem Band schon gearbeitet.
- Ohne eigenen Zugang wird nur in seinem Log auf dem Gateway geloggt. Worked-before und Spot-Farben kommen dann aus diesem Log.
- Den API-Schlüssel sieht nur der Operator selbst. Unter Admin → Wavelog sieht der Admin nur, wer einen Zugang hinterlegt hat.

## Ton im Browser

Der Ton funktioniert auch über `http://<IP>:8080`. Für das **Mikrofon** (Senden aus dem Browser) verlangen Safari und Chrome aber **HTTPS**: `https://<IP>:8443` oder deine Caddy-Adresse.
Auf dem iPad stellt ML-Remote die Wiedergabe so ein, dass die Stummschaltung den Ton nicht unterdrückt.

## Mikrofon und Fernzugriff

Im Reiter „Senden“ prüft **Mikrofon testen** das Mikrofon ohne zu senden. Klappt es nicht, steht dort der genaue Grund (im Browser gesperrt, vom System gesperrt, keins gefunden, belegt) mit den passenden Schritten für dein Gerät.


Browser geben das Mikrofon nur über HTTPS frei (oder auf `localhost`). Für den Fernzugriff ist dein Caddy am besten geeignet:

```
remote.example.org {
    reverse_proxy <IP-des-Stations-PCs>:8080
}
```

Unter Admin → Netzwerk die IP des Caddy-Pis bei „Vertraute Reverse-Proxys“ eintragen.

## Senden

Senden darf, wer beim Benutzer das Senderecht hat und die Kontrolle über das Radio besitzt. PTT fällt ab beim Loslassen, bei Verbindungsverlust, bei fehlendem Heartbeat, nach der maximalen Sendedauer und bei STOP TX. Außerhalb der freigegebenen Sendebereiche (Admin → Station & Senden) wird nicht gesendet.

**Equalizer:** Im Reiter „Senden“ unter dem Mikrofon lassen sich fünf Bänder der gesendeten Sprache um bis zu 12 dB anheben oder absenken. Die Werte gelten je Benutzer und Radio und auch für den Sprachspeicher. FT8, RTTY, RADE und der Prüfton bleiben unverändert. Die Begrenzung kommt nach dem Equalizer, das Radio wird also nicht übersteuert. Den Equalizer im Radio ausschalten, sonst wirken beide.

**Radio ein- und ausschalten (FT-710, FT-2000, IC-7300):** Neben der Radioauswahl steht der Knopf **TRX an** (grün) oder **TRX aus** (rot). Schalten kann, wer die Kontrolle über das Radio hat (sonst ist der Knopf grau und durchgestrichen), nicht während des Sendens. Das Radio muss dafür am Strom hängen. Verschwindet beim Ausschalten auch der USB-Anschluss des Radios, geht das Einschalten nur am Gerät.
Tastatur: Leertaste = PTT · F1–F12 = CW-Makros · Esc = Stopp · Mausrad = abstimmen · Strg+Mausrad = Zoom

## K3/K3S und FT-2000: Funktionen aus ML-Control (neu in 1.7)

Für den K3 muss ML-Control nicht mehr laufen. Im Gerätedialog (Admin → Geräte → K3S → Bearbeiten) holt **Aus ML-Control übernehmen** alle passenden Einstellungen aus `%AppData%\ML-Control\settings*.ini` (bei mehreren Profilen wird gefragt). Danach prüfen und speichern. ML-Control darf für den K3 anschließend nicht mehr parallel laufen (COM-Port, SDR-Stick und Emulations-IP würden sich überschneiden). Für FT-2000 und IC-7300 kann ML-Control weiter laufen.

Alle Zusatzfunktionen laufen, solange das Radio verbunden ist – also solange es ein Benutzer gewählt hat (Trennen 10 s danach).

- **SDR-Stick (rtl_tcp)** als Panadapter und Wasserfall: Pfad zu `rtl_tcp.exe`, automatisch starten, Stick-Nummer, **Tuner-Verstärkung** (automatisch oder 0–49,6 dB), ppm, Direct Sampling unter 24 MHz, Spanne, Referenz/Bereich. Unter 24 MHz (Direct Sampling) wirkt die Tuner-Verstärkung nicht. Live verstellbar im Spektrum unter **Pegel → SDR** (wer die Kontrolle hat). Die Mitte folgt dem VFO, Zoom und Klick-Abstimmen wie beim Flex; beim Senden friert der Wasserfall ein.
- **Flex-Emulation für die PGXL**: Name, Seriennummer, Modell, Version, eigene IP – am besten die Werte aus ML-Control übernehmen, dann muss die PGXL nicht neu zugeordnet werden. Windows-Firewall: TCP und UDP 4992 erlauben.
- **PGXL Operate/Standby** geht jetzt an jedem Radio direkt über die PGXL (nicht während des Sendens).
- **Denkovi-Relaiskarte (SNMP)**: Relais je Band, nie während des Sendens umschalten, Watchdog ohne CAT, beim Trennen alle aus.
- **FlexControl**: ab 1.9.48 unter „Mein Profil“ › „Bedienknopf“, siehe unten.

Die Zustände stehen als kleine Felder neben der Frequenz (Antennen, Flex-Emu, Relais, FC).

## Feste Antennenanschlüsse (neu in 1.7)

Je Gerät legt der Admin im Gerätedialog unter **Feste Antennenanschlüsse** die TX- und RX-Anschlüsse fest (K3/FT-2000: ANT1/ANT2 und RX-ANT-Eingang ja/nein; Flex: TX ANT1/ANT2, RX ANT1/ANT2/RX A/RX B für alle Slices). Die Vorgabe wird bei jedem Verbinden gesetzt und überwacht: Verstellt jemand den Anschluss am Gerät oder in einem anderen Programm, stellt ML-Remote sofort zurück, und bis die Vorgabe wieder stimmt, ist das Senden an diesem Gerät gesperrt (Schutz der RF-Limiter). Benutzer können die Anschlüsse nicht umschalten, auch Admins nur über die Einstellungen. Erzwingen kann ML-Remote das nur, solange es mit dem Gerät verbunden ist.

## Hauptfenster und eigene Ansicht

Oben steht die Frequenz mit Modus, Filter und Schritt zur Auswahl, daneben PWR und die Anzeigen S/SWR/ALC. Darunter die PGXL-Zeile, das Spektrum, links groß FT8 und rechts die Bedienung, unten die Rotoren.

Über **▦ Ansicht** passt jeder Benutzer das Fenster an: Bereiche ein- und ausblenden (Auge) und mit ▲/▼ sortieren, die Spektrumhöhe am unteren Rand und die Breite FT8/Bedienung an der Trennlinie ziehen, die Schriftgröße (90–150 %) einstellen oder eine Vorlage wählen (Standard, FT8, SSB/CW, Kompakt). **Zurücksetzen** stellt die Grundeinstellung her. Die Ansicht wird pro Benutzer auf dem Gateway gespeichert, getrennt für Handy/Tablet und PC.

## FlexRadio: Einstellungen (Reiter „Flex“)

Der Reiter erscheint nur beim Flex. Die Abschnitte lassen sich auf- und zuklappen:
- **Antennen:** RX- und TX-Antenne des aktiven Slices, Diversity.
- **Empfang:** Preamp, AGC und AGC-Schwelle, NB/NR/ANF/WNB/APF mit Pegel, Squelch, Stummschalten.
- **Senden:** Leistung, Tune-Leistung, TUNE (endet spätestens nach 20 s), ATU und Bypass, Mikrofon, Processor, Monitor, VOX, XIT, ALC und PA-Temperatur.
- **CW:** Tempo, Pitch, Break-in und Verzögerung, Iambic A/B, Mithörton.
- **Panadapter & Slices:** Pegel oben/unten, Mittelung, FPS, Slice anlegen, Split, TX-Slice.
- **Endstufe:** steht jetzt als eigene Zeile über dem Spektrum (OPERATE/STANDBY, Zustand, Ausgang, SWR, DRV, PA- und Lasttemperatur, Strom, Vdd, Netzspannung). ML-Remote verbindet sich direkt mit der PGXL (Port 9008).

Über dem Wasserfall stellt **Pegel** Schwarzwert und Kontrast ein. Die Werte gelten pro Browser. In CW stimmt ein Klick ins Spektrum genau auf die Spitze des nächsten Signals ab (Zero-Beat).

## FT8 / FT4

1. Kontrolle übernehmen, FT8 oder FT4 wählen, **Start** drücken und ein Band anklicken. Das Radio geht auf die Arbeitsfrequenz und DIGU.
2. Jede Zeile in der Liste ist eine Dekodierung. Grün = CQ, rot = an dich, rosa = neues Land, orange = neues Band, grau = schon gearbeitet (dein Log).
3. **Zeile anklicken** ruft die Station an. Danach läuft der QSO-Ablauf automatisch (Rapport, R-Rapport, RR73/73). Nach dem letzten Durchgang wird das QSO ins Log geschrieben und, falls eingerichtet, in dein Wavelog.
4. **CQ** ruft selbst CQ. **Halt** beendet sofort das Senden, **TX aus** schaltet die Sendefreigabe ab.
5. Doppelklick auf eine Zeile setzt nur die RX-Frequenz. **TX=RX** sendet auf derselben Audiofrequenz.
6. **Pegel** bestimmt die Lautstärke des Sendeaudios. Beim Flex folgt die Ausgangsleistung diesem Pegel, achte auf die ALC. **Prüfton** sendet 5 s lang 1500 Hz. Danach steht im Protokoll, ob das Sendeaudio lückenlos beim Radio ankam (Vorlauf, Lücken, Pakete pro Sekunde, soll 187,5/s).

Für FT8 muss die Uhr des Gateway-PCs auf etwa 0,5 s genau gehen (Windows-Zeitsynchronisation oder Meinberg NTP). Beim Flex kommt das Audio über einen eigenen DAX-Strom (Kanal 4), gesendet wird über DAX-TX. Einen DAX-Treiber brauchst du nicht. Beim K3S und FT-2000 laufen Empfang und Senden über die Soundkarte des jeweiligen microHAM-Interfaces, PTT über CAT. FT8 läuft je Radio, also auch auf mehreren Radios gleichzeitig. Es gelten dieselben Sendeschutz-Regeln wie bei Sprache: Freigabe durch den Admin, nur mit Kontrolle und nur in den freigegebenen Bändern.

Der FT8/FT4-Dekoder basiert auf ft8_lib von Kārlis Goba (MIT-Lizenz). Dazu kommt eine eigene Mehrfachdekodierung: Dekodierte Signale werden neu erzeugt, vom Empfangssignal abgezogen und der Rest wird bis zu dreimal erneut dekodiert. So werden auch schwächere Stationen unter starken Signalen gefunden.

## Zeitabgleich für FT8/FT4 (ab 1.7.2)
Das Gateway fragt alle 5 Minuten selbst einen NTP-Server ab (Einstellungen → Station, voreingestellt ptbtime1.ptb.de, Ersatz pool.ntp.org) und rechnet die Abweichung der Windows-Uhr bei allen FT8/FT4-Zeitschlitzen ein. Die Windows-Uhr wird nicht verstellt. Auch der Countdown im Browser läuft nach der Gateway-Zeit, unabhängig von der Uhr des Endgeräts. Abweichung und Server stehen im FT8-Bereich (gelb ab 0,5 s, rot wenn kein Server erreichbar). Firewall: ausgehend UDP 123 muss erlaubt sein.

## Neu in 1.8.0
**Flex: Panadapter und Wasserfall.** Der Wasserfall kommt jetzt aus den Wasserfall-Zeilen des Radios. Jede Zeile trägt ihre exakte Frequenz, beim Verschieben und Zoomen laufen die alten Zeilen richtig mit. Die Frequenzachse des Spektrums richtet sich ebenfalls nach diesen Zeilen. Der Pegel wird in echten dBm angezeigt, ohne nachträgliche Umrechnung, Preamp-Stufen verschieben den Rauschteppich also sichtbar. Schwarzwert des Wasserfalls: „Auto“ (vom Radio, Voreinstellung) oder fest, unter „Pegel“. Im Reiter Flex → Empfang stehen der vom Radio gemeldete Preamp-Wert und eine Panadapter-Diagnose (Mitte laut Radio, Bereich laut Wasserfall-Zeile, Slice). Die Diagnose steht auch im Protokoll.

**K3S / FT-2000: Leistung und SWR beim Senden.** K3S: `BG;SW;` – das SWR ist genau, die Leistung kommt aus der Balkenanzeige (etwa 10-W-Stufen bei 100 W) und gilt nur bei Meter-Einstellung PWR, bei ALC wird ALC angezeigt. FT-2000: `RM5;RM6;` über die eingestellte Maximalleistung, das SWR ist eine Näherung.

**Tastung über microHAM (Gerätedialog → „Tastung (PTT / CW)“).** PTT: CAT-Befehl oder COM-Port mit RTS/DTR, z. B. der virtuelle PTT-Port des microHAM Routers. CW: CAT (nur K3S), WinKeyer (WinKey-Port des micro KEYER II / MK2R+, 1200 Baud, Geschwindigkeit vom Radio) oder CW-Port (Tastleitung DTR/RTS, Zeichen erzeugt das Gateway). Ist ein PTT-Port eingetragen, geht kein `TX;` mehr per CAT ans Radio.

**PGXL.** Die Anzeige wird fest alle 200 ms aktualisiert und blieb vorher bei SSB stehen. Leistung und SWR halten den Spitzenwert 1 s und fallen dann ab, ebenso Leistung und SWR des Radios.

## Neu in 1.8.1
- **FT8/FT4 am Flex:** Seit 1.6 lag der Slice auf DAX-Kanal 1, der Audio-Strom von ML-Remote aber auf Kanal 4, deshalb kam keine Dekodierung zustande. Behoben. Im FT8-Bereich steht jetzt der Empfangspegel („RX −25 dBFS“). Kommt kein Audio an, erscheint ein roter Hinweis, zusätzlich ein Eintrag im Protokoll.
- **Wasserfall:** Die Werte der Flex-Wasserfallzeilen werden laufend am Spektrum in dBm geeicht. Gezeichnet wird in voller Bildschirmauflösung mit neuer Farbskala, waagerecht weich statt pixelig. Neue Regler: Schwarz (dB über dem Rauschteppich), Kontrast (dB-Bereich), Tempo (langsam/normal/schnell). Fürs Spektrum gibt es Mittelung (aus/leicht/stark).

## Neu in 1.8.2
- **Flex-Spektrum:** Die Wasserfall-Zeilen des Flex decken einen anderen, meist größeren Bereich ab als das Spektrum. 1.8.0/1.8.1 hatten diese Breite auch fürs Spektrum genommen, deshalb passten oben und unten nicht zusammen. Das Spektrum nimmt jetzt wieder Mitte und Breite des Panadapters laut Radio, der Wasserfall seine eigene Frequenzangabe.
- **FT8 CQ-Betrieb:** „CQ“ schaltet den CQ-Betrieb ein, der Knopf zeigt dann „CQ an“. ML-Remote ruft CQ, beantwortet Anrufer automatisch und loggt nach RR73. Danach geht es mit dem nächsten wartenden Anrufer weiter oder wieder mit CQ, bis du CQ oder TX ausschaltest. Antwortet eine Station nicht mehr, geht es nach der eingestellten Zahl von Versuchen wieder mit CQ weiter.
- **Automatisch antworten:** Ist „Auto“ an und FT8 läuft, schaltet ML-Remote TX ein, sobald dich jemand anruft, auch ohne CQ-Betrieb.
- **Späte Dekodierung:** Kommt die Dekodierung erst nach Sendebeginn, bricht ML-Remote die veraltete Aussendung ab und sendet die richtige im selben Zeitschlitz, bis 2,3 s verspätet.
- Hat die Gegenstation dein RR73 nicht gehört und schickt ihren Rapport noch einmal, geht einmal RR73 hinterher, ohne doppelten Logeintrag.

## Neu in 1.9.0
- **Wasserfall (Flex) nach AetherSDR:** Die Werte der Wasserfall-Zeilen werden in der Einheit des Radios verwendet, ohne Umrechnung. Für jeden Bildpunkt wird aus Mitte und Breite des Panadapters die Frequenz bestimmt und der passende Wert linear interpoliert.
  - Jede Zeile wird mit ihrer eigenen Frequenzlage gespeichert, bei Zoom und Verschieben wird das Bild daraus neu gezeichnet.
  - Auto Black: Mittelwert der Werte unter dem Zeilenmittel, geglättet, beim Senden eingefroren.
  - Regler wie AetherSDR: Schwarz (bei Auto der Versatz 0–100, sonst Black Level 0–125) und Kontrast (Color Gain 0–100).
  - Farbschema „Default“ von AetherSDR. Nach dem Senden 400 ms keine Zeilen.
  - Das Tempo stellt die Zeilendauer am Radio ein (200/100/50 ms).
- **Zoom:** Die Grenzen meldet das Radio (min_bw/max_bw, beim 6600 ab 4,92 kHz). Die angeforderte Lage gilt sofort, auch wenn das Radio keine Statusmeldung schickt. Lehnt das Radio ab, wird sie zurückgenommen und im Protokoll vermerkt.
- **Bandschalter:** Auf einem anderen Band ruft er die zuletzt benutzte Frequenz und Betriebsart auf, der Panadapter folgt über autopan und der Zoom bleibt. Auf dem gleichen Band hat er keine Funktion. Den Doppelklick „ganzes Band“ gibt es nicht mehr.
- **Stacks:** Alle Stack-Gruppen des Antenna Genius werden dauerhaft angezeigt.
- **K3S als Flex für Maestro, AetherSDR und SmartSDR (nach ML-Control):**
  - Der Bedien-Client übernimmt VFO A/B als Slice A/B, den Panadapter und Wasserfall aus dem SDR-Stick und die Messwerte.
  - RX-Audio kommt von der Soundkarte, als Opus oder float32.
  - Senden: PTT über die Tastung, Mikrofon-Audio an die Soundkarte, TUNE mit Tune-Leistung.
  - CW: Taste und Paddle über WinKeyer „Key Immediate“, CWX über den WinKeyer-Puffer.
  - Mit eingeschalteter Emulation bleibt der K3S dauerhaft verbunden. Solange ein Bedien-Client verbunden ist, ist er für Browser-Benutzer gesperrt.
  - Für das Senden gelten die Sperren von ML-Remote: Admin-Freigabe, Bänder, Antennen, Zeitlimit. Dazu kommen die Sicherungen aus ML-Control: 3 s ohne Ping, Taste nach 5 s los.

## 1.9.1
- iPhone/iPad: Empfangston über den Lautsprecher statt die Hörmuschel. Das Mikrofon wird erst beim Drücken von PTT geöffnet und beim Loslassen wieder geschlossen (danach Audio-Modus „playback“). „Mikrofon testen“ schließt das Mikrofon nach 5 s wieder. Andere Geräte unverändert.
- Antenna Genius: Gruppen und Ausgänge werden nur beim Verbinden gelesen (wie im Node-RED-Flow), danach nur noch der Relaisstand. Status-Meldungen zu Gruppen/Ausgängen ändern die Stack-Liste nicht mehr; die erste jeder Art wird ins Protokoll geschrieben. Nach dem Lesen steht im Protokoll „AG gelesen: … Stack-Gruppen (…)“.

## 1.9.2
- Flex: In den Geräteeinstellungen unter „Feste Antennenanschlüsse“ sind jetzt auch XVTA und XVTB auswählbar.
- Flex: neue Liste „Antennen abweichend pro Band“ (z. B. 2 m → TX XVTA / RX XVTA). Wechselt ein Slice auf ein Band mit Eintrag, schaltet ML-Remote dessen Anschlüsse um; Bänder ohne Eintrag nutzen die allgemeine TX/RX-Einstellung. Ist „Feste Antennenanschlüsse“ an, wird gegen den Anschluss des jeweiligen Bandes geprüft; ein Bandwechsel gilt nicht als „verstellt“. RX gilt für alle Slices und richtet sich nach dem Band des Sende-Slice (ein Empfangszweig).

## 1.9.3
- iPhone/iPad: Änderung aus 1.9.1 (Mikrofon nur bei PTT, Audio-Modus „playback“) zurückgenommen – Audio wieder wie in 1.9.0. Alles andere aus 1.9.1 und 1.9.2 bleibt (Antenna Genius, XVTA/XVTB, Antennen pro Band).

## 1.9.4
- Flex FT8/FT4: DAX-Kanal 2 statt 4 für alle Flex. Der 6400 (2 Slices) lehnte „slice set … dax=4“ ab (Fehler 0x50000016), dadurch „keine DAX-Daten“.

## 1.9.5
- Neuer Radiotyp Icom IC-7300 (nach ML-Control): CI-V über den USB-COM-Port (115200 Bd, Adresse 94h), Audio über die USB-Soundkarte.
  - Frequenz/VFO B/Split, Mode inkl. DATA, Filterbreite, Leistung, Preamp/ATT, NB/NR/Notch, AGC, RIT/XIT, ATU, VOX, Kompressor, Mikrofon, Keyer-Tempo, CW-Text über CI-V, S-Meter, beim Senden Leistung und SWR. Bandtaste: letzte Frequenz je Band.
  - Spektrum und Wasserfall aus dem Scope des IC-7300 (CI-V 27 00, Center-Modus), Darstellung wie beim Flex; die Scope-Spanne (±2,5 kHz … ±500 kHz) folgt dem Zoom.
  - Flex-Emulation wie beim K3S (PGXL, Maestro/AetherSDR), Tastung über CI-V/PTT-Port/WinKeyer, Denkovi-Bandumschaltung (abschaltbar).
  - Im IC-7300: SET › Connectors › CI-V › CI-V USB Port = Unlink from [REMOTE], CI-V USB Baud Rate = 115200.

## 1.9.6
- Wavelog-Abgleich für DUPE/DXCC: Für jeden Benutzer mit Wavelog-Zugang holt ML-Remote die QSOs des eingetragenen Stationsprofils (api/get_contacts_adif) – beim Start und alle 5 Minuten, danach nur neue QSOs. Gespeichert in logs/<benutzer>.wavelog.json, getrennt vom eigenen Log; in Wavelog wird nichts geändert.
- DUPE, „schon gearbeitet“, neues Land / neues Band prüfen jetzt eigenes Log und Wavelog-QSOs zusammen (FT8, Spots, Logeingabe).
- Mein Profil › Wavelog: Anzahl der übernommenen QSOs, Zeit des letzten Abgleichs, Fehlermeldung von Wavelog und Knopf „Jetzt synchronisieren“. Wechsel des Stationsprofils lädt alles neu.

## 1.9.7
- Antenna Genius: Antwortet der AG nach einem Neuverbinden nicht auf band/group/output list, bleiben die zuletzt gelesenen Gruppen und Ausgänge erhalten (bisher wurden sie gelöscht und die Stacks verschwanden bis zum Neustart). ML-Remote fragt dann alle 5 s erneut, bis der AG antwortet.
- Protokoll: Grund für Verbindungsabbrüche zum AG („AG Verbindung getrennt: …“), erste Zeile des AG nach dem Verbinden, ausbleibende Antworten und „AG antwortet wieder“.

## 1.9.8
- FT8/FT4: Klick auf FT4 bzw. FT8 stellt das Radio auf die Frequenz dieses Modus im aktuellen Band (z. B. 20 m: 14,074 ↔ 14,080 MHz) – bei laufendem und gestopptem FT8. Für Bänder ohne FT4-Frequenz (160 m, 60 m) bleibt die Frequenz, mit Hinweis.
- Die Bandknöpfe zeigen immer die Frequenzen des gewählten Modus, auch wenn FT8/FT4 noch nicht gestartet ist.

## 1.9.9
- K3S, FT-2000, IC-7300: neues Feld „Mode für Digimodes“ im Geräte-Setup (K3S: DATA/DATA-R/USB/LSB, FT-2000: PKT-U/PKT-L/USB/LSB, IC-7300: DATA (USB-D)/DATA-R (LSB-D)/USB/LSB). Dieser Mode wird bei FT8/FT4-Start, FT8/FT4-Bandtasten, FT8/FT4-Umschalter und Klick auf FT8/FT4-Spots eingestellt, danach Bandbreite 3 kHz. Flex unverändert.
- FT-2000: Bandbreite einstellbar (WIDTH, Tabellen aus ML-Control); in PKT-U/PKT-L höchstens 2,4 kHz (Hinweis).
- FT8/FT4: Zeile mit „Nächste“, TX, Halt, CQ und QSO verwerfen steht jetzt direkt unter den Bandtasten.

## 1.9.10
- FT-2000: vollständige Flex-Emulation wie in ML-Control (PGXL, Maestro/AetherSDR): Frequenz/VFO B/Split, Mode (DIGU/DIGL = PKT-U/PKT-L), Bandbreite, Band, Leistung, IPO/AMP1/AMP2, ATT, NB, DNR, DNF, AGC, ANT/RX-ANT, RIT/XIT, Mikrofon, Kompressor, VOX, Lock, Break-in, Tuner. Panadapter vom SDR-Stick, ohne SDR-Stick simulierte Rauschlinie.
- Flex-Emulation (alle Geräte): Taste/Paddle und CWX aus Maestro gehen jetzt über den WinKeyer oder – wie ML-Control – über die Tastleitung (DTR/RTS) des CW-Ports, je nach Einstellung „Tastung › CW“. Protokoll nennt den verwendeten Weg.
- Radioauswahl: Bei Flex-Radios steht, welche anderen Clients verbunden sind (z. B. „verbunden: SmartSDR-Win (SHACK PC)“), aus dem Discovery-Broadcast des Radios – auch wenn ML-Remote selbst nicht verbunden ist.

## 1.9.11
- Antenna Genius: Folgenummer der Befehle läuft jetzt nur von 1 bis 255 (laut 4O3A-API). Bisher zählte ML-Remote bis 9999; nach gut 8 Minuten (Ping alle 2 s) antwortete der AG nicht mehr („keine Antwort“), bis ML-Remote neu gestartet wurde.

## 1.9.12
- PTT-Lock: Schalter „Lock“ im Reiter „Senden“ und am Handy über dem PTT-Knopf. Einmal drücken = senden, nochmal drücken = Ende (Knopf und Taste). Anzeige „TX LOCK“ mit Sendezeit. Ende auch bei STOP TX, Escape, Zeitlimit, Kontrollverlust, Verbindungsabbruch, Minimieren/Tabwechsel und beim Ausschalten von Lock. In einem anderen Fenster läuft das Senden weiter, solange ML-Remote sichtbar ist.
- PTT-Taste anlernbar („PTT-Taste anlernen“), mit Hinweis zur gedrückten Taste. Tasten ohne Schreibfunktion (F-Tasten, Pause, Rollen, Einfg, Bild auf/ab, Strg rechts) lösen PTT auch in Textfeldern aus.
- Lock und PTT-Taste werden je Benutzer auf dem Gateway gespeichert (ptt.json).

## 1.9.13
- K3/K3S: Beim Senden zählen nur noch BG-Antworten mit „T“ als Leistung/ALC. Bisher wurde der S-Meter-Wert („R“) direkt nach PTT als Leistung angezeigt.
- K3/K3S: SWR nur mit Aussteuerung (mindestens ein Balken Leistung oder ALC), sonst „–“. In Sprechpausen bleibt der letzte Wert 1 s stehen.
- K3/K3S: PWR-Skala wie am Gerät: bis 12 W eingestellte Leistung = 12 W Endausschlag (1 W je Balken), ab 13 W = 120 W (10 W je Balken).
- Spitzenwertanzeige beginnt bei jedem Senden neu.
- Protokoll: „K3 Meter beim ersten Senden …“ mit den Rohantworten auf BG und SW, einmal je Verbindung.
- Behoben: Der Browser kannte den Radiotyp nicht. Dadurch stellten FT8/FT4-Bandtasten und Klick auf FT8/FT4-Spots bei Flex seit 1.9.9 den Mode nicht mehr um, und der Tempo-Regler des Wasserfalls wirkte bei Flex seit 1.9.0 nicht auf das Radio.

## 1.9.14
- Flex: Nach einem Verbindungsabbruch während FT8/FT4 wird der DAX-Strom neu angelegt und die Dekodierung fortgesetzt.
- PTT: Nach Zeitlimit, SWR-Schutz oder STOP TX startet das Senden auch ohne Lock erst wieder, wenn PTT losgelassen und neu gedrückt wird. Nach kurzen Netzaussetzern läuft es bei gehaltener PTT wie bisher weiter.
- WinKeyer: Fehlt der Port oder kommt keine Antwort, versucht ML-Remote es alle 10 s neu. Der Zustand steht in der Statuszeile („⚠ keine Antwort“, rot).
- SWR-Schutz (Einstellungen › Station & Senden): beendet das Senden, wenn das SWR am Radio länger als 2 s über 3,0 liegt (einstellbar, abschaltbar). Nicht beim Abstimmen. CQ-Betrieb wird dabei ebenfalls beendet.
- Sicherung (Einstellungen › Sicherung): Einstellungen, Benutzer, Ansichten, PTT-Belegung und Logs herunterladen und wieder einspielen. Vor dem Einspielen wird der aktuelle Stand unter „backup“ im Datenordner abgelegt. Die Datei enthält Zugangsdaten.
- Die im Programm angezeigte Version stimmt wieder (stand seit 1.9.0 fest auf 1.9.0).

## 1.9.15
- FT8/FT4: Einfacher Klick und Doppelklick auf eine Zeile rufen die Station an und stellen Periode, RX-Frequenz und Text ein. Umschalt + Klick setzt nur die RX-Frequenz. Die Wartezeit nach dem Klick entfällt.
- FT8/FT4 am Flex: Beim Start wird der Mode auf DIGU gestellt, falls nötig.
- FT8/FT4 am Flex: Warnung mit Wert, wenn XIT beim Start oder beim Senden an ist (je Wert einmal). XIT wird nicht verändert.
- Protokoll: Bei jeder FT8/FT4-Aussendung stehen Mode, Slice-Frequenz, XIT (Flex) und TX-Ton.

## 1.9.16
- Split für alle Radios: VFO A/Slice A und VFO B/Slice B stehen nebeneinander, dazwischen „Split“ und „A ⇄ B“. Klick auf „Split“: B = A + 5 kHz (LSB/USB), + 1 kHz (CW), sonst gleiche Frequenz; Mode wie A, TX auf B. Nochmal klicken = Split aus, TX auf A.
- B abstimmen wie A: Mausrad, Wischen oder Klick zum Eintippen. Eine Mode-Änderung gilt bei Split für A und B.
- Flex: Slice B wird erst mit Split angelegt (Filter und Antennen wie A, Ton stumm) und beim Ausschalten wieder entfernt. Ist kein Slice frei, kommt eine Meldung und TX bleibt auf A.
- FT8/FT4: kein Split. Beim Start wird Split beendet, währenddessen ist er gesperrt.
- Wechselt A das Band, wird Split beendet. Während des Sendens lässt sich Split nicht umschalten.
- Sendefreigabe der Bänder prüft bei K3S, FT-2000 und IC-7300 jetzt mit Split die Frequenz von VFO B.
- Kopfzeile in einer Zeile, PWR-Regler kürzer. Antennen, Relais und FlexControl stehen rechts über dem Spektrum; die Anzeige von Flex-Emulation und PTT/CW-Port entfällt.
- Reiter Flex: Knopf „Split +1k“ entfernt (ersetzt durch „Split“).

## 1.9.17
- Fußschalter am Bedien-PC (Windows oder Mac) über einen USB-Seriell-Adapter: Kontakt zwischen RTS (Stift 7) und CTS (Stift 8). Einschalten unter „PTT-Taste anlernen“ › „Fußschalter verwenden“, dann „COM-Port auswählen“. Nur Chrome oder Edge, nur über https oder localhost.
- Die Einstellung gilt je Benutzer und ist standardmäßig aus. Der COM-Port wird je PC und Browser ausgewählt.
- Treten = senden, loslassen = Ende, unabhängig von Lock. Geht auch, wenn ein anderes Programm oder ein anderer Tab vorne ist.
- PTT geht sofort aus, wenn der Adapter abgezogen wird oder nicht mehr antwortet. Ist der Kontakt beim Verbinden schon geschlossen, erst loslassen.
- Jede PTT sendet nach dem Loslassen noch 80 ms weiter, damit das Wortende mitkommt. STOP TX, Esc, Zeitlimit und SWR-Schutz schalten weiterhin sofort ab.
- Das Lebenszeichen der PTT läuft getrennt von der Seite und wird im Hintergrund nicht mehr gebremst.

## 1.9.18
- WinKeyer (K3S, FT-2000, IC-7300): Port jetzt mit 1200 Baud 8N2 wie von K1EL und microHAM verlangt.
- Paddle am Maestro über den WinKeyer, wählbar im Gerätedialog unter „Tastung“ › „Paddle am Maestro“:
  „direkt“ (Standard): PTT bleibt während des Gebens an, PTT-Vorlauf und -Nachlauf des WinKeyers sind so lange 0 und werden danach zurückgesetzt.
  „als Text (verzögert)“: Zeichen werden erkannt und wie ein Makro gesendet, etwa 0,7 bis 1 s später.
- Nach CW-Makros ist die PTT kurz nach dem Textende wieder frei (vorher fest 2,5 s). Mit CW über CAT zählt der Sendezustand des Radios.
- CW-Taste und CW-Text vom Maestro nur, solange Senden erlaubt ist. Nach Zeitlimit, SWR-Schutz oder STOP TX bleibt die Taste los, bis 1 s lang nicht gegeben wurde.
- FT-2000: Filterbreite neben Mode für SSB, CW, PKT und RTTY; die am Gerät eingestellte Breite wird angezeigt.
- Wasserfall und Spektrum (Helligkeit, Schwarzwert, Auto, Tempo, Mittelung) werden je Benutzer und Radio auf dem Gateway gespeichert.
- Flex: Beim Übernehmen der Kontrolle bleibt das Radio auf seiner Frequenz. Nur nach einem neuen Verbindungsaufbau wird der letzte Stand des Radios geladen.
- Flex-Emulation: „Version = auto“ übernimmt die SmartSDR-Version des echten Flex aus dem Netz (bei mehreren die höchste) und merkt sie sich.

## 1.9.19
- Flex-Emulation (K3S, FT-2000, IC-7300): RX-Ton am Maestro war bei Opus stark verzerrt. Die Pakete werden jetzt in genauer Länge gesendet.

## 1.9.20
- K3S, FT-2000, IC-7300: Audio-Pegel der Soundkarte (microHAM) einstellbar, je −30 bis +20 dB, Standard 0 dB. „RX vom microHAM“ im Reiter Radio, „TX zum microHAM“ im Reiter Senden. Wirkt sofort, auch während des Sendens.
- RX gilt für Browser, Maestro und FT8-Decoder. TX gilt für Browser- und Maestro-Mikrofon sowie FT8/FT4 (zusätzlich zum FT8-Sendepegel).
- Pegelanzeige mit Warnung bei Übersteuerung. Bei RX wird der Eingang vor dem Regler gemessen, bei TX der Ausgang nach dem Regler.
- Gespeichert je Radio auf dem Gateway, für alle Benutzer gleich. Verstellen kann, wer die Kontrolle hat. In der Sicherung enthalten.

## 1.9.21
- SWR-Anzeige (Radio und PGXL) in Echtzeit, ohne Spitzenwert-Haltung. Die Leistung hält den Spitzenwert wie bisher.
- SWR-Schutz: Es zählt nur die Zeit, in der mit Leistung ein zu hohes SWR gemessen wird. Sprechpausen zählen nicht mehr, ein guter Messwert setzt auf null zurück, Werte einer früheren Sendung gelten nicht mehr.
- K3S: SWR wird nur übernommen, während Leistung kommt.
- Flex-Emulation (K3S, FT-2000, IC-7300): Die Messwerte (PWR, SWR, ALC, Mikrofon …) werden dem Maestro jetzt so beschrieben wie beim echten Flex.
- Flex-Emulation: Eine angemeldete PGXL bekommt wieder gültige Nummern für ihre Messwerte. Leistung und SWR der PGXL werden an den Maestro weitergegeben. Beim Trennen der PGXL wird ihr Eintrag entfernt.

## 1.9.22
- FT-2000, Leistung: Anzeige und Einstellung stimmen jetzt mit dem Gerät überein (am Gerät abgelesen: 5 W = 6, 50 W = 145, 100 W = 255; dazwischen linear). Gilt auch für den Maestro.
- FT-2000, Filterbreiten: Tabelle nach Messungen am Gerät korrigiert. Auswahl: SSB 1,8 / 2,1 / 2,4 / 2,7 / 3,0 kHz, CW 300 / 400 / 500 Hz, RTTY und PKT 500 Hz / 2,4 kHz. In RTTY/PKT wird die Breite nur in Mittelstellung und am Rechtsanschlag des WIDTH-Reglers angezeigt.
- FT-2000, FT8/FT4: In PKT-U wird jetzt 2,4 kHz eingestellt (vorher vermutlich 500 Hz). Mit „Mode für Digimodes“ = USB sind es 3 kHz.
- Filterbreiten wie 2,25 und 2,45 kHz werden mit zwei Nachkommastellen angezeigt.
- Audio-Pegel „RX vom microHAM“ und „TX zum microHAM“ samt Anzeigen stehen jetzt im Gerätedialog (Einstellungen › Geräte › Bearbeiten), nur für Admins. Verstellbar auch, während der Maestro das Radio bedient. Vorhandene Werte bleiben erhalten.

## 1.9.23
- Radioauswahl, Kopfzeile und Admin › Geräte zeigen „ausgeschaltet“, wenn ein Radio nicht erreichbar ist. Ein eingeschalteter, nicht gewählter Flex steht als „eingeschaltet“ mit grünem Punkt in der Liste.
  - Flex: ausgewertet wird die Meldung, die jeder Flex etwa einmal pro Sekunde ins Netz sendet. Fehlt sie, fragt ML-Remote bei bekannter IP zusätzlich direkt nach (TCP 4992), ohne das Radio zu belegen. Mehrere Flex-Radios sollten je eine feste IP eingetragen haben.
  - K3S, FT-2000, IC-7300: seit 5 s keine Antwort auf CAT. Nur bekannt, solange das Radio verbunden ist (gewählt oder mit Flex-Emulation).
- FT8/FT4: Der Pegel im FTx-Fenster wirkt sofort, auch während des Sendens und beim Prüfton. Der Regler lässt sich dabei ziehen.

## 1.9.24
- Abstimmen bei K3S, FT-2000 und IC-7300 ruhig wie am echten Flex, vor allem am VFO-Knopf des Maestro:
  - Die neue Frequenz gilt sofort. 500 ms lang werden die beim Drehen überholten Antworten des Radios nicht übernommen (wie ML-Control), danach wird die Frequenz des Radios nachgelesen.
  - Ans Radio geht nur die neueste Frequenz, höchstens alle 40 ms (FT-2000 mit 4800 Baud: 59 ms). Eine noch wartende Frequenz wird vor PTT, Split, A/B, Mode und Bandwechsel gesendet.
  - Wer selbst dreht, bekommt seine Frequenz erst 0,5 s nach dem letzten Schritt bestätigt. Andere verbundene Clients und Browser folgen sofort. Gilt für VFO A und B.

## 1.9.25
- Wasserfall-Tempo am Flex richtig zugeordnet: schnell etwa 20, normal 10, langsam 5 Zeilen/s (vorher war „schnell“ am langsamsten, „normal“ und „langsam“ gleich schnell). Die Spektrumlinie läuft mit 15, 10 oder 6 Bildern/s. Der FPS-Regler im Reiter Flex hat Vorrang, bis das Tempo geändert wird.
- Tempo gilt je Benutzer, auch am Flex und ohne Kontrolle. Das Radio läuft so schnell, wie es der schnellste Zuschauer braucht, die anderen bekommen weniger.
- Weniger Datenverkehr: Wasserfall mit einem statt zwei Byte je Punkt. Spektrum und Wasserfall werden nur übertragen, solange man sie sieht (nicht bei Tab im Hintergrund, Admin, Profil oder ausgeblendetem Spektrum). PGXL-Werte nur bei Änderung.
- K3S, FT-2000, IC-7300: Der Filterbereich im Spektrum liegt je nach Mode richtig: LSB, DATA-R und PKT-L links, USB, DATA und PKT-U rechts, CW und AM mittig, RTTY um Mark und Space.
- Nach dem Update geöffnete Browserfenster einmal neu laden.

## 1.9.26
- Icom RC-28 und Lynovation CTR2-MIDI als Bedienknopf im Browser: Einrichtung unter „Mein Profil“ › „Bedienknopf“, je Benutzer gespeichert, ab Werk aus. Das Gerät wird je Browser einmal ausgewählt.
  - RC-28: Chrome oder Edge am PC/Mac. CTR2-MIDI: per USB, Betriebsart MIDI, in Chrome, Edge oder Firefox. Beides nur über https (oder localhost).
  - Drehen = VFO in der eingestellten Schrittweite. RC-28: ein Impuls = ein Schritt. CTR2-MIDI: 1, 10 oder 50 Schritte je nach Drehtempo. Nur mit Kontrolle über das Radio.
  - PTT: TRANSMIT am RC-28, Klinkenbuchse am CTR2-MIDI (keine Paddles anschließen). Beim Abziehen geht das Radio sofort auf Empfang.
  - Tasten frei belegbar: Schrittweite, Split, A/B, Mode, Band +/−, CW-Makros F1–F12. RC-28-LEDs: TX beim Senden, F-1/F-2 bei Split, LINK bei Verbindung.
  - Bei mehreren offenen Fenstern wirkt der Knopf im zuletzt angeklickten.
- Nach dem Update geöffnete Browserfenster einmal neu laden.

## 1.9.27
- PGXL auf Operate: Die Leistung des Radios wird auf höchstens 15 W begrenzt (Einstellungen › Geräte › Bearbeiten › Power Genius XL, änderbar). Gilt für jedes Radio mit zugeordneter PGXL, auch bei Bedienung am Maestro oder direkt am Gerät, und beim Flex auch für die Tune-Leistung.
  - Beim Klick auf OPERATE wird zuerst das Radio reduziert und danach die PGXL eingeschaltet. Gelingt das Reduzieren nicht, bleibt sie auf Standby.
  - Kleinere Werte bleiben. Nach Standby bleibt die Leistung auf dem reduzierten Wert.
  - ML-Remote sendet erst, wenn das Radio höchstens den Grenzwert meldet. Reißt die Verbindung zur PGXL ab, gilt die Grenze noch 10 s.
- Profile je Benutzer („Mein Profil“ › „Profile“): Rufzeichen, Locator, Operator, eigenes Log, eigener Wavelog-Zugang und eigene CW-Makros. Umschalten in der Kopfzeile, nicht während des Sendens und bei laufendem FT8/FT4.
  - Bisheriges Log, Wavelog-Zugang und CW-Makros werden zum ersten Profil. Makros kommen aus dem Browser, der sich nach dem Update zuerst anmeldet.
  - Rufzeichen, Locator und Operator werden fest im QSO gespeichert und gehen so an Wavelog und in den ADIF-Export.
  - FT8/FT4 und {MYCALL} verwenden Rufzeichen und Locator des aktiven Profils.
  - Beim Löschen eines Profils bleibt sein Log als Datei auf dem Gateway (Ordner logs, „geloescht“ im Namen).
- Chat: Neue Nachrichten erscheinen auf jeder Seite als Pop-up mit Benutzer und Text.
- Nach dem Update geöffnete Browserfenster einmal neu laden.

## Neu in 1.9.28
- Gegenstelle für **ML-Remote Link** (eigenes Windows-Programm für Logprogramme): CAT mit RIT/XIT, PTT, WinKeyer und UDP-Logging.
  Link folgt dem Radio, das im Browser gewählt ist, und braucht dort die Kontrolle. Es zählt nicht als anwesender Benutzer.
- Sendet das Logprogramm in SSB, AM oder FM per PTT, kommt der Ton vom Mikrofon im Browser.

## Neu in 1.9.29
- K3S: Das falsche SWR 20.9 bei wenig Leistung (Silbenpausen in SSB, Anfang eines FT8-Durchgangs) wird nicht mehr angezeigt und schaltet das Senden nicht mehr ab.
  Es gilt der niedrigste Wert der letzten 3 s mit Leistung. Ein wirklich schlechtes SWR erscheint nach 3 s, der SWR-Schutz schaltet nach etwa 5 s ab.

## Neu in 1.9.30
- ML-Remote Link (ab 1.1.0) kann bei PTT vom Logprogramm dessen Ton senden, z. B. den SSB-CQ. Das Mikrofon im Browser bleibt dabei aus.

## Neu in 1.9.31
- ESM (Enter sends message) für CW in der Logeingabe, einschaltbar mit dem Haken „ESM“: Enter ohne Rufzeichen sendet F1 (CQ), mit Rufzeichen „Rufzeichen 5NN“ und springt zu RST empf.,
  Enter dort loggt das QSO und sendet F3 (TU). Esc bricht ab.
- In CW sind beide RST-Felder mit 599 vorbelegt.

## Neu in 1.9.32
- ESM: Wird das Rufzeichen nach „Rufzeichen 5NN“ noch geändert, sendet Enter bei RST empf. zuerst das geänderte Rufzeichen und dann TU.

## Neu in 1.9.33
- Logeingabe: Die Leertaste springt vom Rufzeichen zu RST empf. und von dort zurück ins Rufzeichenfeld (wie N1MM).

## Neu in 1.9.34
- **Sprachspeicher** für SSB, AM und FM (Reiter Senden): F1–F12 spielen eigene Aufnahmen, das Gateway gibt sie direkt ans Radio. In CW bleiben die CW-Makros auf F1–F12.
  Aufnehmen, anhören ohne Senden und löschen unter „Aufnahmen bearbeiten“, höchstens 20 s je Taste, eigene Aufnahmen je Profil, in der Sicherung enthalten.
  Dieselbe Taste, Esc oder STOP TX bricht ab. PTT übernimmt sofort mit dem Mikrofon.
- **CQ-Schleife:** dort „F1 (CQ) wiederholen“ mit einstellbarer Pause. Sie endet bei PTT, Esc, STOP TX, getipptem Rufzeichen, Frequenz- oder Betriebsartwechsel, Kontrollwechsel und getrenntem Browser.

## Neu in 1.9.35
- **Mithörton für CW-Text** (Reiter Senden, Bereich CW): F1–F12, ESM und freier Text sind im Browser zu hören, sobald das Radio sendet. Esc und STOP TX beenden auch den Ton.
  An/Aus, Tonhöhe und Lautstärke je Benutzer. Der Ton wird im Browser erzeugt und kann leicht versetzt zum Radio laufen. Ist der Mithörton des Radios schon im Empfangston zu hören, hier ausschalten.

## Neu in 1.9.36
- **OM2500A** über Node-RED: im Gerätedialog je Radio „Endstufe“ wählbar (keine / Power Genius XL / OM2500A). Bedienzeile wie bei der PGXL über dem Wasserfall, mit OPERATE, STANDBY, RESET, PA EIN/AUS, Status, Fehlertext und Leistung.
  PA EIN/AUS nur für Admins; Operate, Standby und RESET mit Kontrolle, nicht während des Sendens. Auf Operate höchstens 30 W vom TRX (änderbar).
  Der Flow dafür ist nicht enthalten.

## Neu in 1.9.37
- OM2500A: ein Schalter für Operate/Standby statt zwei Tasten. Er zeigt zugleich den Status (OPERATE, STANDBY, TRANSMIT, WARM-UP, NOT READY, OFF, FATAL FAULT), die eigene Statusanzeige entfällt. Die PGXL-Zeile ist unverändert.

## Neu in 1.9.38
- **RTTY** im FT8-Fenster (Auswahl FT8 / FT4 / RTTY): eigener Decoder im Gateway, 45,45 Baud, 170 Hz Shift. Abstimmanzeige für Mark und Space, Rauschsperre als Pegelbalken mit verschiebbarer Schwelle (je Benutzer), Invertieren, Löschen. Keine AFC.
- **Senden:** F1–F12 und freier Text, Abbruch mit Esc oder STOP TX. Flex und IC-7300 per AFSK, K3S und FT-2000 per FSK über den FSK-Port des microHAM Routers (45 Baud, 5N1,5). ML-Remote löst dabei keine PTT aus; RTS liegt auf dem FSK-Port während der Aussendung an.
- **Grab-Fenster:** zuletzt dekodierte Rufzeichen. EINFG übernimmt das neueste und sendet F5 + Leerzeichen + F2. Mausklick auf ein Rufzeichen: in CQ senden, in S&P nur übernehmen. F1 schaltet auf CQ, Wegdrehen auf S&P.
- **ESM** in CW und RTTY sendet jetzt F5 + F2 aus den Makros. Vorgabe für F2: 5NN (CW) bzw. 599 (RTTY).
- **Makros** für CW und RTTY getrennt, je Profil.
- **Gerätedialog, Abschnitt RTTY:** Mode, Bandbreite, Mark-Ton und FSK-Port je Radio. Der Mark-Ton muss zur Einstellung am Radio passen (K3S: PITCH). Falsche Polarität bei FSK: „Invert“ im microHAM Router.
- Log mit Mode RTTY und Mark-Frequenz; Klick auf einen RTTY-Spot stellt Mode, Bandbreite und Frequenz ein.

## Neu in 1.9.39
- **Yaesu FT-710** als Gerätetyp: CAT, Audio, CW und Wasserfall über ein USB-Kabel zum ML-Remote-PC. FT8/FT4, RTTY (AFSK in DATA-L), CW-Makros mit ESM, Sprachspeicher, Endstufen, Logging, Flex-Emulation und ML-Remote Link wie bei den anderen Radios.
- **Einrichten im Gerätedialog:** COM-Port = „Enhanced COM Port“, CW-Port = „Standard COM Port“, Audio = USB Audio CODEC.
- **Am FT-710 einstellen:**
  - OPERATION SETTING › GENERAL › CAT-1 RATE = 38400 (Werkseinstellung), CAT-1 TIME OUT TIMER = 1000 msec
  - RADIO SETTING › MODE SSB, MODE AM, MODE FM und MODE PSK/DATA › MOD SOURCE = USB oder AUTO, RPTT SELECT = OFF
  - CW SETTING › MODE CW › PC KEYING = DTR, RPTT SELECT = OFF; dazu BK-IN einschalten
- **Wasserfall:** kommt aus dem Scope des Radios, Spanne bis 1 MHz. ML-Remote schaltet SCU-LAN10 im Radio selbst ein und hält das Scope auf CENTER.
  Nötig sind der FTDI-USB-Treiber (kommt über Windows Update) und die FTDI-Datei LibFT4222-64.dll (siehe 1.9.40).

## Neu in 1.9.40
- **FT-710:** Fehlt die FTDI-Datei LibFT4222-64.dll für den Wasserfall, lädt ML-Remote sie beim ersten Verbinden im Hintergrund nach C:\ProgramData\ML-Remote. Der Wasserfall startet danach von selbst.
  Quelle ist das Paket ft4222 1.14.0 auf PyPI, weil FTDIs Webseite Abrufe durch Programme sperrt. Paket und Datei werden per SHA-256-Prüfsumme geprüft; stimmt sie nicht, wird nichts gespeichert.
  Ohne Internet steht ein Hinweis unter „Pegel“ über dem Wasserfall, nach 10 Minuten folgt ein neuer Versuch. Die Datei kann auch von Hand dort abgelegt werden. Alles andere am FT-710 läuft ohne sie.

## Neu in 1.9.41
- **RTTY-Nachlauf (ms)** je Radio im Gerätedialog, 0 bis 1000 ms, Vorgabe 300 ms (bisher fest 80 ms bei AFSK, 50 ms bei FSK). So lange bleibt der Sender nach dem letzten Zeichen mit Mark-Ton an. Fehlen am Ende Zeichen, den Wert erhöhen. Esc und STOP TX wirken weiterhin sofort.
  microHAM Router: „Strict bps“ am FSK-Port nicht anhaken. Damit wird die Ausgabe langsamer, und bei langen Texten fehlt das Ende.
- **RTTY-Abstimmanzeige:** Spektrumlinie statt Balken, doppelt so fein und flüssiger, mit Linien für Mark (M) und Space (S).
- **Spektrum:** Die Frequenzskala steht in der Farbe der Bandwahltasten vor dem Spektrum.

## Neu in 1.9.42
- **Empfangston:** Umrechnung für die Soundkarte mit sauberem Filter statt gerader Linien; die klirrenden Anteile über 6 kHz sind weg. Übertragung mit Opus (32 kbit/s) statt ADPCM (51 kbit/s), wenn der Browser es kann: Chrome und Edge ab 94, Firefox ab 130 am Computer, Safari ab 26, jeweils über https oder localhost. Alle anderen bekommen automatisch ADPCM.
- **Mikrofon:** steiler Filter vor der Umrechnung auf 12 kHz, Zischlaute stören den Sendeton nicht mehr.
- **Automatischer Mikrofonpegel („Auto“ neben dem Mikrofonregler, ab Werk ein):** hebt leise Sprache um bis zu 40 dB an, bis die Spitzen die Höhe des Prüftons erreichen. Die Verstärkung merkt sich der Browser. Ohne „Auto“ gilt der Regler.
  - Höchstwert ist immer der Sendepegel im FT8-Fenster, mit dem auch der Prüfton läuft. Die Marke in der Pegelanzeige zeigt ihn. Lauter als der Prüfton wird Sprache nie, auch nicht ohne „Auto“.
  - Der Sendepegel wird jetzt je Radio gespeichert und lässt sich auch ohne laufendes FT8 einstellen.
  - Sprachspeicher: Aufnahmen werden beim Senden auf dieselbe Höhe gebracht, auch ältere.

## Neu in 1.9.43
- **Panadapter eichen (K3S und FT-2000 mit SDR-Stick, IC-7300, FT-710):** Bisher waren die Pegel nicht in dBm geeicht.
  1. Radio in der Hauptansicht wählen und einen gleichmäßigen Träger um S9 einstellen (S6 bis S9+30), PRE/ATT wie gewohnt.
  2. Admin → Geräte → Bearbeiten → **Panadapter eichen**. Die Messung dauert 3 s und trägt den Eichwert ein. Danach speichern.
  - Der Wert lässt sich auch von Hand eintragen. Leeres Feld = nicht geeicht, Anzeige wie bisher.
  - Referenz und Bereich wandern mit. Die geeichten Werte gehen auch an Maestro/AetherSDR (Flex-Emulation).
  - SDR-Stick ab 24 MHz (Tuner): eigener Eichwert, nur mit fester Tuner-Verstärkung. Spätere Änderungen der Verstärkung werden eingerechnet. Auf „automatisch“ ist die Anzeige dort nicht geeicht.
  - IC-7300/FT-710: Nach dem Verstellen des Scope-Pegels (REF bzw. LEVEL) am Gerät neu eichen.
  - Wer den Wasserfall ohne „Auto“ betreibt, stellt „Schwarz“ danach einmal neu ein.
- **SDR-Stick:** Die RTL-AGC ist jetzt immer aus, die Schalter dafür entfallen.
- **K3S:** ML-Remote schaltet den erweiterten CAT-Modus (K31) ein. Im Grundmodus meldet der K3S S9 als 6, das S-Meter zeigte dann zu wenig an.

## Neu in 1.9.44
- **Sprachverstärkung (0 bis 20 dB)** unter dem Mikrofonregler, Vorgabe 10 dB. Hebt die leiseren Silben an und bringt so mehr mittlere Leistung. Die Spitzen bleiben auf der Höhe des Prüftons. Wirkt mit und ohne „Auto“ und bei allen Radios, der Browser merkt sich den Wert.
  - Raumgeräusche steigen in Sprechpausen um denselben Wert mit. Ab etwa 15 dB klingt die Stimme hörbar verdichtet.
  - Ist am Radio ein Kompressor eingeschaltet, dort ausschalten oder hier weniger nehmen.
- **Begrenzung nach der Hüllkurve:** Die Spitzenleistung der Sprache liegt nicht mehr über der des Prüftons (bisher in der Rechnung bis zu 19 % darüber).
- **Mikrofonregler ohne „Auto“:** jetzt bis +40 dB (bisher +9,5 dB), ganz links = stumm.
- **Sprachspeicher:** Neue Aufnahmen enthalten die Sprachverstärkung, vorhandene bleiben unverändert.

## Neu in 1.9.45
- **Mikrofon am Maestro (Flex-Emulation für K3S, FT-2000, IC-7300 und FT-710):** ML-Remote meldet dem Bedien-Client jetzt, dass der Mikrofonton über das Netz kommt. Bisher fehlte diese Meldung. Am Maestro M-MIC1, M-MIC2 oder M-LINE wählen, je nach Anschluss.
  - Der Ton bekommt automatischen Pegel, Sprachverstärkung und die Begrenzung auf den Prüfton, wie das Mikrofon im Browser.
  - Der Mikrofonregler am Maestro stellt die Sprachverstärkung ein: 0 bis 100 = 0 bis 20 dB, Vorgabe 50 = 10 dB. MIC GAIN am Radio verstellt er nicht mehr.
  - Im Log steht nach jedem Durchgang in SSB, AM oder FM, ob Mikrofonton angekommen ist und mit welchem Pegel.

## Neu in 1.9.46
- **Digitale Sprache RADE V2 (FreeDV)** für Flex, K3S, FT-2000, IC-7300 und FT-710: im Modus-Feld **RADE** wählen. ML-Remote stellt USB (Flex: DIGU) und 2,7 kHz Filter ein, auch auf 160, 80 und 40 m. Jede andere Betriebsart beendet RADE.
  - **Empfang:** Das Gateway dekodiert, im Browser kommt fertige Sprache an. „Ohne Signal“: Rauschen oder Stille.
  - **Anzeige unter der Frequenz:** Synchron, SNR, Ablage in Hz, Abstimmhilfe (höher/tiefer) und Rufzeichen der Gegenstation. Der Empfänger rastet nur bis etwa ±31 Hz Ablage ein.
  - **Senden:** Mikrofon im Browser mit PTT. Der Pegel ist fest auf das Verfahren eingestellt, die Sprachverstärkung ist in RADE aus. Die Spitzen liegen höchstens auf der Höhe des Prüftons (Sendepegel im FT8-Fenster).
  - Nach dem Loslassen der PTT folgt noch ein Schlussblock, der Sender geht etwa 0,7 s später aus. STOP TX schaltet sofort ab.
  - **Leistung:** Die mittlere Leistung liegt bei 45 bis 55 % der Spitzenleistung, also deutlich höher als bei SSB. TRX und Endstufe entsprechend zurücknehmen.
  - **Am Radio ausschalten:** Kompressor, TX-Equalizer, NR, NB und Notch.
  - **Rufzeichen:** Das eigene wird laufend mitgesendet. Zum Dekodieren braucht die Gegenseite etwa 10 s am Stück.
  - **Log:** Eintrag als FREEDV, in ADIF und Wavelog als MODE DIGITALVOICE, SUBMODE FREEDV.
  - Nicht möglich in RADE: Split, Sprachspeicher, Mikrofon am Maestro, Ton aus ML-Remote Link. PTT über Link geht, der Ton kommt dann vom Mikrofon im Browser. FT8/FT4, RTTY und eine Bedienung durch Maestro beenden RADE.
  - Verwendet: rade_c und radae (David Rowe u. a., BSD), Rufzeichenübertragung aus freedv-backend (BSD), Opus 1.6.1 (BSD). Lizenztexte unter `app\native\rade`.

## Neu in 1.9.47
- **FreeDV Reporter:** Schalter in der RADE-Zeile, ab Werk aus. Eingeschaltet ist deine Station auf https://qso.freedv.org und in FreeDV öffentlich sichtbar, mit Rufzeichen, Locator, Frequenz, Programmversion, Betriebssystem und ob gerade gesendet wird. Das gilt nur, solange RADE läuft.
  - Der Schalter gilt je Benutzer. Gemeldet wird, wer das Radio bedient, mit Rufzeichen und Locator aus dem aktiven Profil, sonst aus der Stationseinstellung.
  - Daneben steht der Stand: verbindet, sichtbar, abgelehnt oder keine Verbindung. Der Stations-PC braucht Internet (Port 443).
- **Datensicherung:** enthält jetzt auch die Einstellungen von RADE und FreeDV Reporter.

## Neu in 1.9.48
- **FlexControl** ist jetzt je Benutzer einstellbar und geht mit allen Radios (Flex, K3S, FT-2000, IC-7300, FT-710): „Mein Profil“ › „Bedienknopf“ › „FlexControl verwenden“, dann einmal „Gerät auswählen“. Ab Werk aus.
  - Das FlexControl steckt per USB an dem PC, an dem ML-Remote im Browser läuft. Es geht nur in Chrome oder Edge am PC/Mac über https. Der COM-Port darf nicht von einem anderen Programm belegt sein (SmartSDR, SerialLoom).
  - Der Knopf wirkt auf das gewählte Radio, solange du die Kontrolle hast. Ziel VFO A, VFO B oder RIT, Beschleunigung, Drehrichtung und AUX 1–3 (kurz, doppelt, lang) wie bisher.
  - Die Schrittweite ist die aus dem Feld „Schritt“, bei RIT höchstens 100 Hz. Ziel und Schritt stehen über dem Spektrum im Feld „FC“. Beim Flex gibt es VFO B nur bei eingeschaltetem Split.
  - Die alte Einstellung im Gerätedialog (COMx oder tcp:host:port) entfällt und wird nicht übernommen.
- Bedienknöpfe (auch RC-28 und CTR2-MIDI): Band-, Split- und Mode-Tasten sind am FT-2000 jetzt vom ersten Moment des Sendens an gesperrt.

## Neu in 1.9.49
- **Interlock Optibeam**: Steht ein Gerät auf 12 oder 17 m (auch nur zum Hören), kann kein anderes auf 10, 15 oder 20 m senden, solange im Stack dieses Bandes eine Taste mit Optibeam aktiv ist. Ist nur eine andere Antenne gewählt, bleibt das Senden frei. Andere Bänder sind nicht betroffen. Ab Werk aus.
  - Einrichten: „Admin“ › Bereich „Interlock Optibeam“ unter der Antenna Genius. Alle Tasten anhaken, an denen der Optibeam beteiligt ist, auch in Kombination, dann einschalten.
  - Zwei Geräte auf 12/17 m: Wer zuerst dort war, darf senden, das andere ist gesperrt.
  - Die Sperre gilt für SSB, CW, FT8/FT4, RTTY, RADE, Abstimmen, Link und Maestro. Wechselt ein anderes Gerät auf 12/17 m oder wird der Stack umgeschaltet, endet eine laufende Sendung sofort.
  - Meldet die Antenna Genius nichts, ist im Zweifel gesperrt.
  - Flex: ML-Remote liest über eine stille Verbindung mit und sperrt das Senden im Radio, also auch für SmartSDR und Maestro. Ohne angemeldeten Client zählt das Flex nicht. Ist im Dialog keine IP eingetragen, geht das erst, wenn das Radio einmal gewählt war oder nur ein Flex im Netz ist.
  - K3S, FT-2000, IC-7300 und FT-710 bleiben bei eingeschaltetem Interlock dauerhaft verbunden, der COM-Port ist also belegt. Ausgeschaltete Geräte zählen nicht.
  - Grenzen: Senden direkt am Gerät oder über andere Programme (z. B. N1MM über microHAM) kann ML-Remote bei diesen vier Radios nicht verhindern. Läuft ML-Remote nicht, gibt es keine Sperre. Es ersetzt keinen Schutz in der Hardware.

## Lizenz
ML-Remote steht unter der GNU General Public License, Version 3. Quelltext: https://github.com/DD2ML/ML-Remote. Lizenztext und Hinweise zu verwendeten Komponenten liegen im Ordner `app` (`LICENSE`, `THIRD-PARTY-NOTICES.md`).
