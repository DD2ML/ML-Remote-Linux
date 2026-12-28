'use strict';
// Icom IC-7300: CI-V (binär) über den USB-COM-Port, Audio über die USB-Soundkarte (USB Audio CODEC),
// Spektrum/Wasserfall aus dem Scope des Geräts (CI-V 27 00).
// Portiert aus ML-Control (K3Cat.Icom.cs, RtlPan.Scope.cs).
//  • CI-V ist halbduplex: Frames einzeln senden, den nächsten erst nach der Antwort (oder nach 80 ms).
//  • Scope: 27 10/11 schalten Anzeige und Datenausgabe ein, 27 14 Center-Modus, 27 15 Spanne;
//    27 00 liefert die Wellenform in Teilstücken (Teil 1: Modus, Frequenz, Spanne, Bereichsüberschreitung).
//  • Kein Band-Befehl → zuletzt benutzte Frequenz je Band. Nur eine Antenne, kein APF, kein AGC-Aus über CI-V.
const CatSerialRadio = require('./catserial');

const ME = 0xE0;
// Icom-Modus → Name (DATA = USB-D, DATA-R = LSB-D)
const MODE_OUT = { 0x00: 'LSB', 0x01: 'USB', 0x02: 'AM', 0x03: 'CW', 0x04: 'RTTY', 0x05: 'FM', 0x07: 'CW-R', 0x08: 'RTTY-R' };
const MODE_IN = { LSB: [0x00, 0], USB: [0x01, 0], AM: [0x02, 0], CW: [0x03, 0], RTTY: [0x04, 0], FM: [0x05, 0], 'CW-R': [0x07, 0], 'RTTY-R': [0x08, 0], DATA: [0x01, 1], 'DATA-R': [0x00, 1] };
const FILTERS = { LSB: [1800, 2400, 2700, 3000], USB: [1800, 2400, 2700, 3000], DATA: [500, 1000, 2000, 3000], 'DATA-R': [500, 1000, 2000, 3000],
  CW: [100, 250, 500, 1200], 'CW-R': [100, 250, 500, 1200], RTTY: [250, 500, 1000, 2400], 'RTTY-R': [250, 500, 1000, 2400], AM: [3000, 6000, 9000], FM: [] };
// Bandnummern wie K3 BN00–BN10 (160 … 6 m) – Flex-Emulation und FlexControl nutzen sie
const BAND_DEF = [1840000, 3700000, 5351500, 7100000, 10120000, 14200000, 18120000, 21200000, 24940000, 28500000, 50150000];
const BAND_EDGE = [[1.8e6, 2.0e6], [3.5e6, 4.0e6], [5.25e6, 5.45e6], [7.0e6, 7.3e6], [10.1e6, 10.15e6], [14.0e6, 14.35e6], [18.068e6, 18.168e6], [21.0e6, 21.45e6], [24.89e6, 24.99e6], [28.0e6, 29.7e6], [50.0e6, 54.0e6]];
const SPANS = [2500, 5000, 10000, 25000, 50000, 100000, 250000, 500000];   // ± Hz
const SCOPE_MAX = 1000000;   // breiteste Scope-Spanne (± 500 kHz)
const ROW = 1024;            // Punkte je Spektrumzeile

const bcd = (v) => { v = Math.max(0, Math.min(99, v | 0)); return ((v / 10 | 0) << 4) | (v % 10); };
const fromBcd = (b) => (b >> 4) * 10 + (b & 0x0F);
const bcd2 = (v) => { v = Math.max(0, Math.min(9999, Math.round(v))); return [bcd(v / 100 | 0), bcd(v % 100)]; };
const fromBcd2 = (d, i) => (i + 1 < d.length ? fromBcd(d[i]) * 100 + fromBcd(d[i + 1]) : -1);
const bcdFreq = (hz) => { const b = []; hz = Math.round(hz); for (let i = 0; i < 5; i++) { b.push(bcd(hz % 100)); hz = Math.floor(hz / 100); } return b; };
const fromBcdFreq = (d, i, n = 5) => { if (i + n > d.length) return -1; let f = 0; for (let k = n - 1; k >= 0; k--) f = f * 100 + fromBcd(d[i + k]); return f; };
const bandOf = (hz) => BAND_EDGE.findIndex(([lo, hi]) => hz >= lo && hz <= hi);
const scale = (v, from, to) => Math.round(Math.max(0, Math.min(from, v)) * to / from);

// Panadapter-Quelle „Scope“: gleiche Schnittstelle wie der SDR-Stick (request/freeze/stop)
class IcScope {
  constructor() { this.c = 0; this.bw = 0; this.freeze = false; }
  request(c, bw) { this.c = c; this.bw = bw; }
  setGain() { throw new Error('Beim IC-7300 kommt das Spektrum aus dem Scope des Geräts – keine Verstärkung einstellbar'); }
  stop() {}
}

class IC7300 extends CatSerialRadio {
  constructor(cfg, dev) {
    super(cfg, dev);
    this.state.model = dev.name || 'Icom IC-7300';
    this.state.modes = Object.keys(MODE_IN); this.state.filters = FILTERS;
    this.state.options = ['nb', 'nr', 'agc', 'rit', 'audio', 'rfgain'];
    this.state.agcModes = ['fast', 'mid', 'slow'];
    this.state.caps = { pan: false, cw: true, slices: false, voiceTx: true };
    this.state.slices = [{ idx: 0, freq: 14200000, mode: 'USB', filterLo: 0, filterHi: 2400 }];
    this.addr = parseInt(String(dev.civAddr || '94').replace(/^0x/i, ''), 16) || 0x94;
    this.maxW = +dev.maxPower || 100;
    this.q = []; this.wait = false; this.sent = 0; this.buf = Buffer.alloc(0); this.n = 0;
    this.icMode = 0x01; this.icFil = 1; this.icWidth = -1; this.icData = false; this.cmpOn = false;
    this.bandFreq = {}; this.canPower = true;
    this.scopeSpan = 0; this.scopeOn = false; this.scopeDue = 0; this.scopeParts = null;
  }

  async start() {
    await super.start();
    clearInterval(this.pumpT); this.pumpT = setInterval(() => this.pump(), 10);
    if (this.sc.scopeEnabled !== false) this.startScope();
  }
  async stop() {
    clearInterval(this.pumpT);
    if (this.port && this.port.isOpen) { try { this.port.write(Buffer.concat([this.frame([0x1C, 0x00, 0x00]), this.frame([0x27, 0x11, 0x00])])); } catch {} }   // Senden aus, Scope-Ausgabe aus
    await super.stop();
  }

  // ---------- CI-V senden ----------
  frame(body) { return Buffer.from([0xFE, 0xFE, this.addr, ME, ...body, 0xFD]); }
  add(body, read) {
    if (!read) this.vfoFlush();
    const b = this.frame(body);
    if (read) { if (this.q.length > 40 || this.q.some(f => f.read && f.b.equals(b))) return; }
    this.q.push({ b, read: !!read });
  }
  pump() {
    if (!this.port || !this.port.isOpen || this.pwrHold) return;
    if (this.wait && Date.now() - this.sent < 80) return;
    const f = this.q.shift(); if (!f) { this.wait = false; return; }
    this.raw(f.b); this.wait = true; this.sent = Date.now();
  }
  offText() { return `Keine Antwort vom Radio (ausgeschaltet? CI-V ${this.addr.toString(16).toUpperCase()}h)`; }
  probeCmd() { return this.frame([0x03]); }
  // Zum Wecken verlangt das Handbuch bei 115200 Bd etwa 150 x FE vor dem Befehl 18 01
  async pwrSend(on, nap) {
    this.q = []; this.wait = false; if (!on) return this.raw(this.frame([0x18, 0x00]));
    this.scopeOn = false; const b = Buffer.concat([Buffer.alloc(150, 0xFE), this.frame([0x18, 0x01])]); this.raw(b); await nap(1500); if (!this.aliveAt) this.raw(b);
  }
  write() {}           // kein ASCII-CAT
  unkeyCmd() { return ''; }

  // Abfragen (alle 250 ms von der Basis)
  poll() {
    if (Date.now() - this.lastRx > 5000) this.set({ status: 'Keine Antwort vom Radio (CI-V ' + this.addr.toString(16).toUpperCase() + 'h)' });
    else if (this.state.status !== 'Verbunden') this.set({ status: 'Verbunden' });
    const n = this.n++, R = (...b) => this.add(b, true);
    R(0x03); R(0x1C, 0x00);
    if (this.state.tx) { R(0x15, 0x11); R(0x15, 0x12); if (n % 8 === 0) R(0x14, 0x0A); }
    else {
      R(0x15, 0x02);
      if (n % 4 === 0) { R(0x04); R(0x1A, 0x06); R(0x1A, 0x03); R(0x25, 0x01); R(0x0F); R(0x21, 0x00); R(0x21, 0x01); R(0x21, 0x02); }
      if (n % 8 === 2) { R(0x14, 0x0A); R(0x14, 0x0C); R(0x16, 0x22); R(0x16, 0x40); R(0x16, 0x12); R(0x14, 0x01); R(0x14, 0x02); R(0x16, 0x02); R(0x11); R(0x16, 0x41); }
      if (n % 8 === 6) { R(0x16, 0x47); R(0x14, 0x09); R(0x14, 0x0B); R(0x14, 0x0E); R(0x16, 0x44); R(0x16, 0x46); R(0x16, 0x50); R(0x1C, 0x01); }
    }
    if (n % 4 === 0) this.scopeTick();
  }

  // ---------- CI-V empfangen ----------
  onData(d) {
    this.lastRx = Date.now();
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      const st = this.buf.indexOf(Buffer.from([0xFE, 0xFE]));
      if (st < 0) { this.buf = this.buf.length > 1 ? this.buf.subarray(this.buf.length - 1) : this.buf; break; }
      let p = st + 2; while (p < this.buf.length && this.buf[p] === 0xFE) p++;   // Präambel überspringen
      const end = this.buf.indexOf(0xFD, p);
      if (end < 0) { this.buf = this.buf.subarray(p - 2); if (this.buf.length > 4096) this.buf = Buffer.alloc(0); break; }
      const fr = this.buf.subarray(p - 2, end + 1); this.buf = this.buf.subarray(end + 1);
      if (fr.length < 6) continue;
      const to = fr[2], from = fr[3];
      if (from === ME) continue;                                     // Echo der eigenen Befehle
      if (from !== this.addr || (to !== ME && to !== 0x00)) continue;
      const body = fr.subarray(4, fr.length - 1);
      const scope = body.length >= 2 && body[0] === 0x27 && body[1] === 0x00;
      this.aliveAt = Date.now();
      if (to === ME && !scope) this.wait = false;                     // Antwort → nächster Frame darf raus
      try { this.onCiv(body); } catch (e) { this.log('CI-V: ' + e.message); }
    }
  }

  bwHz() {
    const m = this.icMode, f = this.icFil, w = this.icWidth;
    if (m === 0x05) return f === 1 ? 15000 : f === 2 ? 10000 : 7000;
    if (m === 0x02) return w >= 0 ? 200 + w * 200 : (f === 1 ? 9000 : f === 2 ? 6000 : 3000);
    if (w < 0) return m === 0x03 || m === 0x07 ? (f === 1 ? 1200 : f === 2 ? 500 : 250) : (f === 1 ? 3000 : f === 2 ? 2400 : 1800);
    return w <= 9 ? 50 + w * 50 : 600 + (w - 10) * 100;
  }
  modeName() {
    if (this.icData && this.icMode === 0x01) return 'DATA';
    if (this.icData && this.icMode === 0x00) return 'DATA-R';
    return MODE_OUT[this.icMode] || 'USB';
  }
  onCiv(d) {
    if (!d.length) return;
    const c = d[0];
    switch (c) {
      case 0x00: case 0x03: { const f = fromBcdFreq(d, 1); if (f > 0 && !this.held('A')) { this.upd({ freq: f }); const b = bandOf(f); if (b >= 0) this.bandFreq[b] = f; } break; }
      case 0x25: if (d.length >= 7) { const f = fromBcdFreq(d, 2); if (f > 0) { if (d[1] === 0x01) { if (!this.held('B')) this.chg({ freqB: f }); } else if (d[1] === 0x00 && !this.held('A')) this.upd({ freq: f }); } } break;
      case 0x01: case 0x04:
        if (d.length >= 2) {
          this.icMode = d[1]; if (d.length >= 3) this.icFil = d[2];
          if (![0x00, 0x01, 0x02, 0x05].includes(this.icMode)) this.icData = false;
          this.upd({ mode: this.modeName(), filterLo: 0, filterHi: this.bwHz() });
        }
        break;
      case 0x1A:
        if (d.length >= 3 && d[1] === 0x03) { this.icWidth = fromBcd(d[2]); this.upd({ filterLo: 0, filterHi: this.bwHz() }); }
        else if (d.length >= 3 && d[1] === 0x06) { this.icData = d[2] > 0; this.upd({ mode: this.modeName() }); }
        break;
      case 0x15:
        if (d.length >= 4) {
          const v = fromBcd2(d, 2);
          if (d[1] === 0x02) { const dbm = v <= 120 ? -127 + v * 54 / 120 : -73 + (v - 120) * 60 / 121; this.meter({ smeter: Math.round(dbm) }); }
          else if (d[1] === 0x11 && this.state.tx) {
            const pct = v <= 143 ? v / 143 * 50 : 50 + (v - 143) / 70 * 50;   // 0 = 0 %, 143 = 50 %, 213 = 100 %
            this.meter({ fwdW: Math.round(Math.max(0, Math.min(120, pct)) * this.maxW / 100) });
          } else if (d[1] === 0x12 && this.state.tx) {
            const swr = v <= 48 ? 1 + v / 48 * 0.5 : v <= 80 ? 1.5 + (v - 48) / 32 * 0.5 : v <= 120 ? 2 + (v - 80) / 40 : 3 + (v - 120) / 45;   // 48 = 1,5  80 = 2,0  120 = 3,0
            this.meter({ swr: Math.round(Math.min(9.9, swr) * 10) / 10 });
          }
        }
        break;
      case 0x1C:
        if (d.length >= 3 && d[1] === 0x00) { const tx = d[2] > 0; if (!tx && this.state.tx) this.meter({ fwdW: 0, swr: null }); this.chg({ tx }); }
        else if (d.length >= 3 && d[1] === 0x01) this.chg({ atu: d[2] > 0 });
        break;
      case 0x14:
        if (d.length >= 4) {
          const v = fromBcd2(d, 2);
          switch (d[1]) {
            case 0x01: this.upd({ audio: Math.round(v / 2.55) }); break;
            case 0x02: this.upd({ rfgain: scale(v, 255, 250) }); break;
            case 0x09: this.chg({ pitch: 300 + Math.round(v * 600 / 255) }); break;
            case 0x0A: this.chg({ rfPower: scale(v, 255, this.maxW) }); break;
            case 0x0B: this.chg({ mic: scale(v, 255, 60) }); break;
            case 0x0C: this.chg({ cwWpm: 6 + scale(v, 255, 42) }); break;
            case 0x0E: this.compLvl = scale(v, 255, 40); this.chg({ cmp: this.cmpOn ? this.compLvl : 0 }); break;
          }
        }
        break;
      case 0x11: if (d.length >= 2) this.chg({ att: d[1] > 0 }); break;
      case 0x16:
        if (d.length >= 3) {
          const on = d[2] > 0;
          switch (d[1]) {
            case 0x02: this.chg({ pre: on, preLvl: Math.min(2, d[2]) }); break;
            case 0x22: this.upd({ nb: on }); break;
            case 0x12: this.upd({ agc: d[2] === 0x01 ? 'fast' : d[2] === 0x02 ? 'mid' : 'slow' }); break;
            case 0x40: this.upd({ nr: on }); this.chg({ nrOn: on }); break;
            case 0x41: this.chg({ notch: on }); break;
            case 0x47: this.chg({ qsk: d[2] === 0x02 }); break;
            case 0x46: this.chg({ vox: on }); break;
            case 0x50: this.chg({ lock: on }); break;
            case 0x44: this.cmpOn = on; this.chg({ cmp: on ? (this.compLvl || 0) : 0 }); break;
          }
        }
        break;
      case 0x21:
        if (d.length >= 5 && d[1] === 0x00) { let off = fromBcd(d[2]) + fromBcd(d[3]) * 100; if (d[4] === 1) off = -off; this.chg({ ritOffset: off }); }
        else if (d.length >= 3 && d[1] === 0x01) { this.upd({ rit: d[2] > 0 }); this.chg({ ritOn: d[2] > 0 }); }
        else if (d.length >= 3 && d[1] === 0x02) this.chg({ xitOn: d[2] > 0 });
        break;
      case 0x0F: if (d.length >= 2) this.chg({ split: d[1] === 0x01 }); break;
      case 0x27: if (d.length >= 2 && d[1] === 0x00) this.scopeFrame(d); break;
      case 0xFA: if (!this.ngLogged) { this.ngLogged = true; this.log('IC-7300 hat einen CI-V-Befehl abgelehnt (FA) – weitere Meldungen unterdrückt'); } break;
    }
  }
  upd(patch) { patch = this.passband(patch); const s = this.state.slices[0]; let ch = false; for (const k in patch) if (s[k] !== patch[k]) { ch = true; break; } if (ch) this.setSlice(0, patch); }
  chg(patch) { let ch = false; for (const k in patch) if (this.state[k] !== patch[k]) { ch = true; break; } if (ch) this.set(patch); }
  meter(p) { Object.assign(this.state, p); this.emit('meter', p); }

  // ---------- Scope als Panadapter ----------
  startScope() {
    this.state.caps = { ...this.state.caps, pan: true };
    const span = Math.max(5000, Math.min(SCOPE_MAX, +this.sc.sdrSpan || 100000));
    this.state.pan = { center: (this.active() || {}).freq || 14200000, bandwidth: span, minDbm: -135, maxDbm: -55 }; this.panBase = [-135, -55]; this.calTop = -55.5;   // Anschlag des Scopes
    this.sdr = new IcScope(); this.sdr.request(this.state.pan.center, span);
    this.scopeDue = Date.now() + 1500;
    this.set({ caps: this.state.caps, pan: this.state.pan }); this.panLevels();
    this.on('state', (patch) => {
      if (patch.tx !== undefined) this.sdr.freeze = !!patch.tx;
      if (patch.slices) this.followVfo();
    });
    this.log(`Spektrum/Wasserfall aus dem Scope (CI-V ${this.addr.toString(16).toUpperCase()}h, Spanne ${Math.round(span / 1000)} kHz)`);
  }
  setPan(q) {
    if (!this.sdr) return;
    const p = this.state.pan;
    const bw = q.bandwidth ? Math.max(5000, Math.min(SCOPE_MAX, Math.round(q.bandwidth))) : p.bandwidth;
    const c = q.center ? Math.round(q.center) : p.center;
    this.set({ pan: { ...p, center: c, bandwidth: bw } });
    this.sdr.request(c, bw);
    this.scopeDue = 0;   // Spanne sofort nachführen
  }
  // Scope-Spanne so wählen, dass der angeforderte Ausschnitt um den VFO herum abgedeckt ist (Center-Modus)
  scopeTick() {
    if (!this.sdr) return;
    const now = Date.now(); if (now < this.scopeDue) return; this.scopeDue = now + 1000;
    const vfo = (this.active() || {}).freq || 0; if (!vfo || !this.sdr.bw) return;
    const need = Math.min(SCOPE_MAX, this.sdr.bw + 2 * Math.abs(this.sdr.c - vfo));
    const half = SPANS.find(h => h * 2 >= need) || SPANS[SPANS.length - 1];
    if (!this.scopeOn || half !== this.scopeSpan || new Date().getSeconds() % 10 === 0) {
      this.add([0x27, 0x10, 0x01]);                    // Scope-Anzeige ein
      this.add([0x27, 0x11, 0x01]);                    // Wellenform über CI-V ausgeben
      this.add([0x27, 0x14, 0x00, 0x00]);              // Center-Modus
      this.add([0x27, 0x15, 0x00, ...bcdFreq(half)]);  // Spanne ±
      if (!this.scopeOn || half !== this.scopeSpan) this.log(`Scope: Spanne ±${half >= 1000 ? half / 1000 + ' kHz' : half + ' Hz'}`);
      this.scopeOn = true; this.scopeSpan = half;
    }
  }
  scopeFrame(d) {
    if (d.length < 5) return;
    const seq = fromBcd(d[3]), max = fromBcd(d[4]);
    let p = 5;
    if (seq === 1) {
      if (d.length < 17) return;
      const mode = d[5], f1 = fromBcdFreq(d, 6), f2 = fromBcdFreq(d, 11);
      if (mode === 0x00 || mode === 0x02) { this.scLo = f1 - f2; this.scHi = f1 + f2; } else { this.scLo = f1; this.scHi = f2; }
      this.scopeParts = []; this.scNext = 2;
      if (d[16] !== 0) { this.scopeParts = null; return; }   // Bereichsüberschreitung
      p = 17;
    } else {
      if (!this.scopeParts || seq !== this.scNext) { this.scopeParts = null; return; }   // Teil fehlt → Zeile verwerfen
      this.scNext = seq + 1;
    }
    for (let i = p; i < d.length; i++) this.scopeParts.push(d[i]);
    if (seq === max && this.scopeParts.length > 10 && this.scHi > this.scLo) { const v = this.scopeParts; this.scopeParts = null; this.scopeRow(v, this.scLo, this.scHi); }
  }
  // Wellenform (0–160) → dBm-Zeile für den angeforderten Ausschnitt
  scopeRow(vals, lo, hi) {
    if (!this.sdr || this.sdr.freeze) return;
    if (!this.scopeSeen) { this.scopeSeen = true; this.log(`Scope-Daten empfangen: ${vals.length} Punkte, ${(lo / 1e6).toFixed(4)}–${(hi / 1e6).toFixed(4)} MHz`); }
    const c = this.sdr.c, bw = this.sdr.bw; if (!c || !bw) return;
    const n = vals.length, row = new Float32Array(ROW), start = c - bw / 2, step = bw / ROW, per = (hi - lo) / (n - 1);
    for (let i = 0; i < ROW; i++) {
      const f = start + (i + 0.5) * step, x = (f - lo) / per;
      if (x < 0 || x > n - 1) { row[i] = -150; continue; }
      const k = Math.floor(x), t = x - k, a = vals[k], b = vals[Math.min(n - 1, k + 1)];
      row[i] = -135 + (a + (b - a) * t) * 0.5;
    }
    this.panRow(row, c, bw);
  }

  // ---------- Bedienung ----------
  vfoGap() { return 40; }
  // Frequenz hinter den letzten Befehl, aber vor wartende Abfragen stellen; eine noch wartende ältere Frequenz wird ersetzt
  sendFreq(k, hz) {
    const b = this.frame(k === 'A' ? [0x05, ...bcdFreq(hz)] : [0x25, 0x01, ...bcdFreq(hz)]); let i = -1;
    this.q.forEach((f, n) => { if (!f.read) i = n; });
    if (i >= 0 && this.q[i].vfo === k) this.q[i].b = b; else this.q.splice(i + 1, 0, { b, read: false, vfo: k });
    if (k === 'A') { const n = bandOf(hz); if (n >= 0) this.bandFreq[n] = hz; }
  }
  readFreq(k) { this.add(k === 'A' ? [0x03] : [0x25, 0x01], true); }
  setMode(m) {
    const x = MODE_IN[m]; if (!x) return;
    const [im, data] = x, fil = Math.max(1, Math.min(3, this.icFil));
    this.add([0x06, im, fil]);
    if ([0x00, 0x01, 0x02, 0x05].includes(im)) this.add([0x1A, 0x06, data ? 0x01 : 0x00, data ? fil : 0x00]);
    this.add([0x04], true); this.add([0x1A, 0x06], true); this.add([0x1A, 0x03], true);
  }
  setFilterWidth(hz) {
    if (this.icMode === 0x05) return;   // FM: feste Filter
    const idx = this.icMode === 0x02 ? Math.max(0, Math.min(49, Math.round((hz - 200) / 200)))
      : hz <= 500 ? Math.max(0, Math.min(9, Math.round((hz - 50) / 50))) : Math.max(10, Math.min(40, 10 + Math.round((hz - 600) / 100)));
    this.add([0x1A, 0x03, bcd(idx)]); this.add([0x1A, 0x03], true);
  }
  setOption(key, val) {
    switch (key) {
      case 'nb': this.add([0x16, 0x22, val ? 1 : 0]); return this.add([0x16, 0x22], true);
      case 'nr': this.add([0x16, 0x40, val ? 1 : 0]); return this.add([0x16, 0x40], true);
      case 'agc': { const a = { fast: 1, mid: 2, med: 2, slow: 3 }[val]; if (a) { this.add([0x16, 0x12, a]); this.add([0x16, 0x12], true); } return; }
      case 'rit': return this.setRit(!!val);
      case 'ritClear': return this.setRitOffset(0);
      case 'audio': this.add([0x14, 0x01, ...bcd2(Math.max(0, Math.min(100, +val)) * 2.55)]); return this.add([0x14, 0x01], true);
      case 'rfgain': this.add([0x14, 0x02, ...bcd2(scale(+val, 250, 255))]); return this.add([0x14, 0x02], true);
    }
  }
  ptt(on) { this.add([0x1C, 0x00, on ? 1 : 0]); this.add([0x1C, 0x00], true); }
  // CW-Text über CI-V 17 (höchstens 30 Zeichen je Frame)
  cwSend(text) {
    const t = String(text).toUpperCase().replace(/[^A-Z0-9 /?.,=+\-@:'()"]/g, '');
    for (let i = 0; i < t.length; i += 30) this.add([0x17, ...Buffer.from(t.slice(i, i + 30), 'ascii')]);
  }
  cwStop() { this.add([0x17, 0xFF]); }
  cwSpeed(w) { this.add([0x14, 0x0C, ...bcd2(scale(Math.max(6, Math.min(48, Math.round(w))) - 6, 42, 255))]); this.add([0x14, 0x0C], true); }
  setPower(w) { this.add([0x14, 0x0A, ...bcd2(scale(+w, this.maxW, 255))]); this.add([0x14, 0x0A], true); }
  // VFO B, Split, A/B, RIT/XIT, Band (FlexControl und Flex-Emulation)
  // 07 A0 gleicht VFO B an A an (mit Mode), dann Frequenz B und Split ein
  async splitOn(hz) { this.copyAB(); this.tuneB(hz); this.setSplit(true); }
  async splitOff() { this.setSplit(false); }
  setModeB(m) { const x = MODE_IN[m]; if (x) this.add([0x26, 0x01, x[0], x[1] ? 0x01 : 0x00, Math.max(1, Math.min(3, this.icFil))]); }
  setSplit(on) { this.add([0x0F, on ? 0x01 : 0x00]); this.add([0x0F], true); }
  swapAB() { this.vfoFree(); this.add([0x07, 0xB0]); this.add([0x03], true); this.add([0x25, 0x01], true); }
  copyAB() { this.vfoFree(); this.add([0x07, 0xA0]); this.add([0x25, 0x01], true); }
  setRitOffset(hz) { hz = Math.max(-9999, Math.min(9999, Math.round(hz))); const m = Math.abs(hz); this.add([0x21, 0x00, bcd(m % 100), bcd(m / 100 | 0), hz < 0 ? 1 : 0]); this.add([0x21, 0x00], true); }
  setRit(on) { this.add([0x21, 0x01, on ? 1 : 0]); this.add([0x21, 0x01], true); }
  setXit(on) { this.add([0x21, 0x02, on ? 1 : 0]); this.add([0x21, 0x02], true); }
  setBand(n) { if (n < 0 || n > 10) return; this.tune(this.bandFreq[n] || BAND_DEF[n]); }
  // Befehle der Flex-Emulation (wie ML-Control)
  setPreLevel(l) { this.add([0x16, 0x02, Math.max(0, Math.min(2, l | 0))]); this.add([0x16, 0x02], true); }
  setAttLevel(l) { this.add([0x11, l > 0 ? 0x20 : 0x00]); this.add([0x11], true); }
  setRxAnt() {}        // nur eine Antenne
  setAnt() {}
  setNb(on) { this.setOption('nb', on); }
  toggleNr() { this.setOption('nr', !this.state.nrOn); }
  toggleNotch() { this.add([0x16, 0x41, this.state.notch ? 0 : 1]); this.add([0x16, 0x41], true); }
  setAgcGt(gt) { const a = gt <= 2 ? 1 : gt === 3 ? 2 : 3; this.add([0x16, 0x12, a]); this.add([0x16, 0x12], true); }
  agcOffToggle() {}    // AGC aus gibt es über CI-V nicht
  setMic(v) { this.add([0x14, 0x0B, ...bcd2(scale(+v, 60, 255))]); this.add([0x14, 0x0B], true); }
  setCmp(v) { v = Math.max(0, Math.min(40, Math.round(+v))); if (v > 0) this.add([0x14, 0x0E, ...bcd2(scale(v, 40, 255))]); this.add([0x16, 0x44, v > 0 ? 1 : 0]); this.add([0x16, 0x44], true); this.add([0x14, 0x0E], true); }
  setVox(on) { this.add([0x16, 0x46, on ? 1 : 0]); this.add([0x16, 0x46], true); }
  setLock(on) { this.add([0x16, 0x50, on ? 1 : 0]); this.add([0x16, 0x50], true); }
  // K3-Schaltercodes der Emulation (ML-Control IcSwitch)
  sw(code) {
    switch (code) {
      case 'SWT11': return this.swapAB();
      case 'SWT13': return this.copyAB();
      case 'SWH16': case 'SWT19': return this.add([0x1C, 0x01, 0x02]);                                  // Tuner abstimmen
      case 'SWH19': this.add([0x1C, 0x01, this.state.atu ? 0 : 1]); return this.add([0x1C, 0x01], true); // Tuner ein/aus
      case 'SWH10': this.add([0x16, 0x47, this.state.qsk ? 0 : 2]); return this.add([0x16, 0x47], true); // Full Break-in
      case 'SWT32': return this.toggleNotch();
      case 'SWT34': return this.toggleNr();
      case 'RX': return this.ptt(false);
    }
  }
}

module.exports = IC7300;
