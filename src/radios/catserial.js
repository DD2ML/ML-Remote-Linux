'use strict';
// Gemeinsame Basis für Radios mit ASCII-CAT über serielle Schnittstelle (Antworten enden mit ';').
const RadioBase = require('./base');
const { nativeRequire } = require('../native');
const { SoundcardIO } = require('./soundcard');
const { portError } = require('../usb');

class CatSerialRadio extends RadioBase {
  constructor(cfg, sub) {
    super(cfg);
    this.sc = sub; this.rx = ''; this.queue = []; this.stopped = false;
    this.vfo = { A: { want: 0, last: 0, hold: 0 }, B: { want: 0, last: 0, hold: 0 } };
  }
  async start() {
    this.stopped = false;
    this.openPort();
    this.startKeying();
    this.startSdr();
    this.audio = new SoundcardIO(this.sc.audioIn, this.sc.audioOut, (f) => this.emit('audio', f), (m) => this.log(m), this.sc.port, this.audioRate);
    if (this.au) this.audio.setGain(this.au.rx, this.au.tx);
    try { this.audio.start(); } catch (e) { this.log('Audio: ' + e.message); }
  }
  openPort() {
    if (!this.sc.port) { this.set({ connected: false, status: 'Kein Port eingestellt' }); return; }
    let SerialPort;
    try { ({ SerialPort } = nativeRequire('serialport')); } catch (e) { this.set({ status: 'serialport nicht ladbar: ' + e.message }); return; }
    this.set({ status: `Öffne ${this.sc.port.replace(/^.*\//, '')} @ ${this.sc.baud}` });
    const port = new SerialPort({ path: this.sc.port, baudRate: +this.sc.baud, autoOpen: false });
    this.port = port;
    if (this.canPower && !this.state.power) this.pwr('wait');
    port.open((err) => {
      if (err) { this.set({ connected: false, status: portError(this.sc.port, err) }); this.gone(); return this.retry(); }
      port.set({ dtr: true, rts: this.sc.type === 'ft2000' }, (e) => { if (e) this.log('DTR/RTS am CAT-Port: ' + e.message); });   // Leitungen wie unter Windows: DTR an, RTS aus. Der FT-2000 antwortet ab Werk nur mit RTS (Menü CAT RTS)
      this.set({ connected: true, status: 'Verbunden' }); this.lastRx = Date.now();
      this.aliveAt = 0; this.nOff = 0; this.openAt = Date.now(); this.pollTimer = setInterval(() => this.tick(), 250);
    });
    port.on('data', (d) => this.onData(d));
    port.on('close', () => { clearInterval(this.pollTimer); this.set({ connected: false, status: 'Schnittstelle geschlossen' }); this.gone(); this.retry(); });
    port.on('error', (e) => this.log('Seriell: ' + e.message));
  }
  // ASCII-CAT: Antworten enden mit ';' (der IC-7300 überschreibt das für CI-V)
  onData(d) {
    this.rx += d.toString('latin1'); this.lastRx = Date.now();
    let i; while ((i = this.rx.indexOf(';')) >= 0) { const r = this.rx.slice(0, i); this.rx = this.rx.slice(i + 1); if (r) { const q = r.replace(/^[\r\n]+/, ''); if (/^F[AB]\d{8,9}$/.test(q)) this.aliveAt = Date.now(); this.onReply(q); } }
    if (this.rx.length > 512) this.rx = '';
  }
  // Eine Spektrumzeile (dBm) an Flex-Emulation und Browser weitergeben (SDR-Stick und IC-7300-Scope)
  panRow(row, center, bw) {
    if (this.calRun) this.calRow(row, center, bw);
    const off = this.panOff(); if (off) for (let i = 0; i < row.length; i++) row[i] += off;
    this.emit('sdrrow', row, center, bw);   // Rohdaten (dBm) für die Flex-Emulation
    // leichtes Mitteln für die Spektrumlinie, Ausgabe höchstens 15 Bilder/s
    if (!this.sdrAvg || this.sdrAvg.length !== row.length || this.sdrAvgC !== center || this.sdrAvgB !== bw) { this.sdrAvg = Float32Array.from(row); this.sdrAvgC = center; this.sdrAvgB = bw; }
    else for (let i = 0; i < row.length; i++) this.sdrAvg[i] += (row[i] - this.sdrAvg[i]) * 0.5;
    const now = Date.now(); if (now - (this.sdrLast || 0) < 66) return; this.sdrLast = now;
    const p = this.state.pan, sp = Math.max(10, p.maxDbm - p.minDbm), out = new Uint8Array(row.length);
    for (let i = 0; i < row.length; i++) out[i] = Math.max(0, Math.min(255, Math.round(255 * (this.sdrAvg[i] - p.minDbm) / sp)));
    this.emit('pan', out, { center, bandwidth: bw });
  }
  // ---------- Eichung des Panadapters am S-Meter ----------
  // Eichwert in dB: panCal für Scope und Direct Sampling, panCalHi für den Tuner des Sticks (bezogen auf 0 dB Verstärkung).
  // Leer = nicht geeicht. Mit automatischer Tuner-Verstärkung gibt es keinen festen Bezug.
  tunerMode() { return !!(this.sdr && this.sdr.o && !this.sdr.directActive); }
  panOff() {
    const n = (v) => (v === '' || v === undefined || v === null || !Number.isFinite(+v) ? null : +v);
    if (!this.tunerMode()) return n(this.sc.panCal) || 0;
    const h = n(this.sc.panCalHi), g = this.sdr.o.gain; return h === null || g < 0 ? 0 : h - g / 10;
  }
  // Pegelbereich der Anzeige wandert mit dem Eichwert (wechselt beim Stick mit Direct Sampling/Tuner und Verstärkung)
  panLevels() {
    const p = this.state.pan, off = this.panOff(); if (!p || !this.panBase) return;
    const minDbm = this.panBase[0] + off, maxDbm = this.panBase[1] + off;
    if (p.minDbm !== minDbm || p.maxDbm !== maxDbm) { this.sdrAvg = null; this.set({ pan: { ...p, minDbm, maxDbm } }); }
  }
  // Durchlassbereich ± 300 Hz; meldet das Radio keine Filterbreite (Yaesu: WIDTH auf Standard), die übliche Breite der Betriebsart
  calBand(a) {
    let lo = Math.min(a.filterLo, a.filterHi), hi = Math.max(a.filterLo, a.filterHi); const m = a.mode || '';
    if (hi <= lo) { if (/^(CW|RTTY)/.test(m)) { lo = -250; hi = 250; } else if (/^(AM|FM|PKT-FM)/.test(m)) { lo = -3000; hi = 3000; } else if (/^(LSB|PKT-L|DATA-R)$/.test(m)) { lo = -2700; hi = 0; } else { lo = 0; hi = 2700; } }
    return [lo - 300, hi + 300];
  }
  calRow(row, center, bw) {
    const a = this.active(), c = this.calRun; if (!a) return;
    const at = (f) => (f - center + bw / 2) / bw * row.length, [lo, hi] = this.calBand(a);
    const i0 = Math.floor(at(a.freq + lo)), i1 = Math.ceil(at(a.freq + hi)); if (i0 < 0 || i1 >= row.length) { c.outside = true; return; }
    let pk = -Infinity; for (let i = i0; i <= i1; i++) if (row[i] > pk) pk = row[i];
    const s = Float32Array.from(row).filter(x => x > -150).sort(); c.peaks.push(pk); c.floors.push(s[s.length >> 1]);
  }
  // 3 s messen: Trägerspitze im Durchlassbereich gegen das S-Meter. Liefert den Eichwert, gespeichert wird im Gerätedialog.
  async calibrate() {
    if (this.calRun) throw new Error('Eichung läuft bereits');
    if (!this.sdr) throw new Error('Kein Panadapter eingerichtet');
    if (!this.state.connected) throw new Error('Radio nicht verbunden');
    if (this.state.tx) throw new Error('Nicht während des Sendens');
    const stick = !!this.sdr.o, tuner = this.tunerMode();
    if (stick && !this.sdr.connected) throw new Error('SDR-Stick nicht verbunden');
    if (tuner && this.sdr.o.gain < 0) throw new Error('Tuner-Verstärkung steht auf automatisch. Bitte zuerst einen festen Wert wählen');
    const c = this.calRun = { peaks: [], floors: [], sm: [], fine: [], gain: stick ? this.sdr.o.gain : 0, freq: (this.active() || {}).freq };
    const onM = (m) => { if (m.smeter !== undefined) c.sm.push(m.smeter); };
    if (stick) this.sdr.clip = 0; this.on('meter', onM);
    const ask = setInterval(() => this.calPoll(), 250);
    try { await new Promise(r => setTimeout(r, 3000)); }
    finally { clearInterval(ask); this.off('meter', onM); this.calRun = null; if (stick) { c.clip = this.sdr.clip; this.sdr.clip = undefined; } }
    const avg = (l) => l.reduce((x, y) => x + y, 0) / l.length, spread = (l) => Math.max(...l) - Math.min(...l);
    if (this.stopped || !this.state.connected) throw new Error('Verbindung zum Radio unterbrochen');
    if (this.state.tx || (this.active() || {}).freq !== c.freq || (stick && (this.sdr.o.gain !== c.gain || this.tunerMode() !== tuner))) throw new Error('Einstellung während der Messung geändert, bitte wiederholen');
    if (!c.peaks.length) throw new Error(c.outside ? 'Empfangsfrequenz liegt nicht im sichtbaren Bereich des Panadapters' : 'Keine Daten vom Panadapter');
    const sm = c.fine.length >= 3 ? c.fine : c.sm; if (sm.length < 3) throw new Error('Keine S-Meter-Werte vom Radio');
    const smeter = avg(sm), peak = 10 * Math.log10(avg(c.peaks.map(x => 10 ** (x / 10)))), floor = avg(c.floors), r = (x) => Math.round(x * 10) / 10;
    if (c.clip > 20 || Math.max(...c.peaks) >= (this.calTop ?? -1)) throw new Error('Panadapter übersteuert. Bitte ein schwächeres Signal nehmen');
    if (peak - floor < 15) throw new Error('Kein deutlicher Träger im Durchlassbereich gefunden');
    if (smeter < -92 || smeter > -42) throw new Error('Signal ungeeignet: Bitte einen Träger zwischen S6 und S9+30 dB nehmen');
    if (spread(sm) > 8 || spread(c.peaks) > 8) throw new Error('Signal schwankt zu stark. Bitte einen gleichmäßigen Träger nehmen');
    return { cal: r(smeter - peak + (tuner ? this.sdr.o.gain / 10 : 0)), key: tuner ? 'panCalHi' : 'panCal', smeter: r(smeter), floor: r(floor + smeter - peak) };
  }
  calPoll() {}
  // ---------- SDR-Stick am RX-ANT-Ausgang als Panadapter ----------
  startSdr() {
    const d = this.sc; if (!d.sdrEnabled) return;
    const RtlPan = require('./rtlpan');
    const minDbm = +(d.sdrRef ?? -30) - +(d.sdrRange ?? 80), maxDbm = +(d.sdrRef ?? -30);
    const span = Math.max(5000, Math.min(1700000, +d.sdrSpan || 100000)); this.panBase = [minDbm, maxDbm];
    this.state.caps = { ...this.state.caps, pan: true };
    this.state.pan = { center: (this.active() || {}).freq || 14100000, bandwidth: span, minDbm, maxDbm };
    const rp = this.sdr = new RtlPan({ exe: '', host: d.sdrHost || '127.0.0.1', port: +d.sdrPort || 1234, device: +d.sdrDevice || 0,
      rate: +d.sdrRate || 2048000, ppm: +d.sdrPpm || 0, gain: d.sdrGain === undefined ? -1 : +d.sdrGain,
      direct: d.sdrDirect !== false, invert: !!d.sdrInvert, upconv: +d.sdrUpconv || 0, autoStart: d.sdrAutoStart !== false });
    this.sdrAvg = null; this.sdrLast = 0;
    rp.on('log', (m) => this.log(m));
    rp.on('status', (st) => { this.set({ sdr: st }); this.panLevels(); });
    rp.on('row', (row, center, bw) => this.panRow(row, center, bw));
    this.set({ caps: this.state.caps, pan: this.state.pan, sdr: rp.status() });
    rp.request(this.state.pan.center, span);
    rp.start(); this.panLevels();
    this.on('state', (patch) => {
      if (patch.tx !== undefined) rp.freeze = !!patch.tx;
      if (patch.slices) this.followVfo();
    });
  }
  // Mitte folgt dem VFO, sobald er den sichtbaren Bereich verlässt
  followVfo() {
    const a = this.active(); const p = this.state.pan; if (!a || !p || !a.freq || !this.sdr || this.emuPan) return;   // bedient Maestro, bestimmt die Emulation die Lage
    if (Math.abs(a.freq - p.center) > p.bandwidth * 0.42) this.setPan({ center: a.freq });
  }
  setPan(q) {
    if (!this.sdr) return;
    const p = this.state.pan;
    const bw = q.bandwidth ? Math.max(5000, Math.min(1700000, Math.round(q.bandwidth))) : p.bandwidth;
    const c = q.center ? Math.round(q.center) : p.center;
    this.set({ pan: { ...p, center: c, bandwidth: bw } });
    this.sdr.request(c, bw);
  }
  sdrSet(gain) { if (!this.sdr) throw new Error('Kein SDR-Stick eingerichtet'); this.sdr.setGain(gain); }
  retry() { if (!this.stopped) { clearTimeout(this.rt); this.rt = setTimeout(() => this.openPort(), 3000); } }
  write(s) { if (this.pwrHold) return; this.vfoFlush(); this.raw(s); }
  raw(s) { if (this.port && this.port.isOpen) { this.wroteAt = Date.now(); this.port.write(s); } }
  // ---------- Radio ein- und ausschalten (canPower: FT-710, FT-2000, IC-7300) ----------
  // state.power: on = antwortet, off = antwortet nicht, wait = schaltet gerade. Ein ausgeschaltetes Radio wird nur alle 3 s kurz gefragt
  pwr(v) { if (this.state.power !== v) this.set({ power: v }); }
  gone() { if (this.canPower && !this.pwrHold && !this.stopped) this.pwr('off'); }
  tick() {
    if (!this.canPower) return this.poll(); if (this.pwrHold) return;
    if (Date.now() - this.aliveAt < 5000) { this.offCmd = false; this.pwr('on'); return this.poll(); }
    if (Date.now() - this.openAt > 2000) this.pwr('off'); const st = this.offCmd ? 'Ausgeschaltet' : Date.now() - this.lastRx > 5000 || this.nOff > 20 ? this.offText() : ''; if (st && this.state.status !== st) this.set({ status: st });
    if (this.nOff++ % 12 === 0) this.raw(this.probeCmd());
  }
  offText() { return 'Keine Antwort vom Radio (ausgeschaltet?)'; }
  probeCmd() { return 'FA;'; }
  // Yaesu: Der Einschaltbefehl gilt erst beim zweiten Mal, 1 bis 2 s nach dem ersten Zeichen
  async pwrSend(on, nap) { if (!on) return this.raw('PS0;'); this.raw('PS1;'); await nap(1200); this.raw('PS1;'); }
  async setTrx(on) {
    if (this.pwrHold) throw new Error('Das Radio schaltet gerade');
    if (!this.port || !this.port.isOpen) throw new Error('Keine Verbindung zum Anschluss des Radios. Schalten geht nur am Gerät');
    const nap = (ms) => new Promise(r => setTimeout(r, ms)); for (const q of [this.vfo.A, this.vfo.B]) { clearTimeout(q.t); clearTimeout(q.rt); q.t = null; q.want = 0; }
    this.pwrHold = true; this.pwr('wait');
    try {
      if (!on) { await this.pwrSend(false, nap); await nap(3000); this.aliveAt = 0; this.nOff = 1; this.offCmd = true; return; }
      const quiet = 2200 - (Date.now() - (this.wroteAt || 0)); if (quiet > 0) await nap(quiet);   // vorher Ruhe auf der Leitung, sonst stimmt der Abstand nicht
      this.aliveAt = 0; await this.pwrSend(true, nap);
      for (let i = 0; i < 15 && !this.aliveAt && !this.stopped; i++) { await nap(1000); if (!this.aliveAt) this.raw(this.probeCmd()); }
      if (!this.aliveAt && !this.stopped) throw new Error(`${this.state.model} hat sich nicht eingeschaltet`);
    } finally { this.pwrHold = false; if (!this.stopped) this.pwr(this.aliveAt ? 'on' : 'off'); }
  }
  // Lage des Filters zur angezeigten Frequenz: LSB-Seite links, USB-Seite rechts, CW/AM/FM mittig, RTTY um Mark/Space (170 Hz Shift).
  // Die Treiber melden nur die Breite; bei einem Mode-Wechsel wird die Lage sofort neu bestimmt.
  passband(patch) {
    if (!('mode' in patch) && !('filterHi' in patch)) return patch;
    const s = this.state.slices[0], m = patch.mode || s.mode || '', bw = 'filterHi' in patch ? Math.abs(patch.filterHi - patch.filterLo) : Math.abs((s.filterHi || 0) - (s.filterLo || 0));
    const mid = /^(CW|AM|FM|PKT-FM)/.test(m) ? 0 : /^(RTTY|RTTY-L)$/.test(m) || (this.rttyDt && m === 'DATA') ? -85 : /^RTTY-(U|R)$/.test(m) ? 85 : null;
    const lo = !bw ? 0 : mid !== null ? mid - Math.round(bw / 2) : /^(LSB|PKT-L|DATA-R)$/.test(m) ? -bw : 0;
    return { ...patch, filterLo: lo, filterHi: lo + bw };
  }
  // ---------- Abstimmen (wie ML-Control SetFreqA/B) ----------
  // Die neue Frequenz gilt sofort. 500 ms lang zählen die Antworten des Radios auf diese Frequenz nicht, sie sind beim Drehen schon überholt.
  // Gesendet wird höchstens alle vfoGap() ms und nur die neueste Frequenz. Danach wird die echte Frequenz des Radios nachgelesen.
  tune(hz) { this.vfoSet('A', hz); }
  tuneB(hz) { this.vfoSet('B', hz); }
  vfoSet(k, hz) {
    hz = Math.round(hz); if (!this.port || !this.port.isOpen || !(hz > 0)) return;
    const q = this.vfo[k], now = Date.now(); q.want = hz; q.hold = now + 500;
    if (k === 'A') this.upd({ freq: hz }); else this.chg({ freqB: hz });
    if (now - q.last >= this.vfoGap()) this.vfoSend(k);
    else if (!q.t) q.t = setTimeout(() => this.vfoSend(k), this.vfoGap() - (now - q.last));
    clearTimeout(q.rt); q.rt = setTimeout(() => { if (!this.stopped) this.readFreq(k); }, 520);
  }
  vfoSend(k) { const q = this.vfo[k], hz = q.want; clearTimeout(q.t); q.t = null; if (!hz) return; q.want = 0; q.last = Date.now(); this.sendFreq(k, hz); }
  // Vor jedem anderen Befehl muss eine noch wartende Frequenz hinaus (Reihenfolge, PTT, Split)
  vfoFlush() { for (const k of ['A', 'B']) if (this.vfo[k].want) this.vfoSend(k); }
  // Das Radio ändert die Frequenz gleich selbst (A/B tauschen oder kopieren, Bandwechsel): seine Antwort gilt sofort
  vfoFree() { this.vfoFlush(); this.vfo.A.hold = this.vfo.B.hold = 0; }
  held(k) { return Date.now() < this.vfo[k].hold; }
  vfoGap() { return Math.max(40, Math.ceil(28 * 10000 / (+this.sc.baud || 9600))); }
  sendFreq(k, hz) { this.write(`F${k}${String(hz).padStart(this.freqDigits, '0')};`); }
  readFreq(k) { this.write(`F${k};`); }
  poll() {
    if (Date.now() - this.lastRx > 5000) this.set({ status: 'Keine Antwort vom Radio' });
    else if (this.state.status !== 'Verbunden') this.set({ status: 'Verbunden' });
    this.write(this.pollCmds());
  }
  // Eigene Tastung (microHAM): PTT über RTS/DTR, CW über WinKeyer oder Tastleitung statt CAT
  startKeying() {
    const { Keying } = require('../keying');
    const k = new Keying(this.sc, (m) => this.log(m)); this.keying = k;
    if (!k.pttExternal && !k.cwExternal) return;
    const catPtt = Object.getPrototypeOf(this).ptt.bind(this);
    const catCwStop = Object.getPrototypeOf(this).cwStop ? Object.getPrototypeOf(this).cwStop.bind(this) : () => {};
    if (k.pttExternal) this.ptt = (on) => { this.vfoFlush(); k.ptt(on); };
    if (k.cwExternal) {
      this.cwSend = (text) => k.cwSend(text, this.state.cwWpm || 25);
      this.cwStop = () => { k.abort(); if (!k.pttExternal) catPtt(false); };
      this.cwBusy = () => k.cwBusy();
      this.state.caps = { ...this.state.caps, cw: true };
    } else if (k.pttExternal) this.cwStop = () => { catCwStop(); };
    k.on('status', () => this.set({ keying: k.status() }));
    try { k.start(); } catch (e) { this.log('Tastung: ' + e.message); }
    this.set({ caps: this.state.caps, keying: k.status() });
    this.log(`Tastung: PTT ${k.status().ptt}, CW ${k.status().cw}`);
  }
  // Pegel zwischen Soundkarte (microHAM) und ML-Remote in dB
  setAudioLevels(rx, tx) { this.au = { rx, tx }; if (this.audio) this.audio.setGain(rx, tx); }
  audioPeaks() { return this.audio ? this.audio.peaks() : null; }
  txAudio(f32) { this.audio && this.audio.write(f32); }
  txFlush() { this.audio && this.audio.flush(); }
  async stop() {
    this.stopped = true; for (const q of [this.vfo.A, this.vfo.B]) { clearTimeout(q.t); clearTimeout(q.rt); q.t = null; q.want = 0; }
    clearInterval(this.pollTimer); clearTimeout(this.rt);
    try { this.write(this.unkeyCmd()); } catch {}
    try { this.keying && this.keying.stop(); } catch {}
    try { this.audio && this.audio.stop(); } catch {}
    try { this.sdr && this.sdr.stop(); } catch {}
    try { this.port && this.port.isOpen && this.port.close(); } catch {}
  }
}

module.exports = CatSerialRadio;
