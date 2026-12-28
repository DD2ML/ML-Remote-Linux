'use strict';
// Yaesu FT-710: CAT über den „Enhanced COM Port“, Audio über die USB-Soundkarte (USB Audio CODEC), CW über DTR am
// „Standard COM Port“ (Menü PC KEYING), Spektrum/Wasserfall aus dem Scope des Geräts – alles über ein USB-Kabel.
// Befehle nach „FT-710 CAT Operation Reference Manual“ (2306-C).
//  • Das Scope kommt nicht über CAT, sondern über einen eigenen USB-Baustein (FT4222H, Menü SCU-LAN10 = ON).
//    Ihn liest das Hilfsprogramm mlr-ft710 (native/ft710), das ML-Remote selbst startet und beendet.
//  • Die Scope-Daten enthalten keine Frequenz. Deshalb steht das Scope auf CENTER, und Spanne und Lage kommen über CAT.
//  • Nur eine Antenne, kein CW-Text über CAT.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const CatSerialRadio = require('./catserial');
const { DATA_DIR } = require('../config');
const ftdi = require('../ftdilib');

// MD-Codes. DATA = DATA-U, DATA-R = DATA-L, CW = CW-U, CW-R = CW-L (Namen wie bei den anderen Radios)
const MODE_OUT = { 1: 'LSB', 2: 'USB', 3: 'CW', 4: 'FM', 5: 'AM', 6: 'RTTY-L', 7: 'CW-R', 8: 'DATA-R', 9: 'RTTY-U', A: 'DATA-FM', B: 'FM-N', C: 'DATA', D: 'AM-N', E: 'PSK', F: 'DATA-FM-N' };
const MODE_IN = Object.fromEntries(Object.entries(MODE_OUT).map(([k, v]) => [v, k]));
const AGC = { off: 0, fast: 1, med: 2, slow: 3, auto: 4 };
// Bandbreite je WIDTH-Stellung (SH00 nn, Tabelle 3 im Handbuch). Stellung 00 = Grundeinstellung, ihre Breite meldet das Radio nicht
const W_SSB = [0, 300, 400, 600, 850, 1100, 1200, 1500, 1650, 1800, 1950, 2100, 2250, 2400, 2450, 2500, 2600, 2700, 2800, 2900, 3000, 3200, 3500, 4000];
const W_CW = [0, 50, 100, 150, 200, 250, 300, 350, 400, 450, 500, 600, 800, 1200, 1400, 1700, 2000, 2400, 3000, 3200, 3500, 4000];
const NARROW = /^(CW|RTTY|PSK|DATA(-R)?$)/;
const widthTable = (m) => NARROW.test(m) ? W_CW : /^(LSB|USB)$/.test(m) ? W_SSB : null;
// Messwerte 0–255 → Anzeige (Stützpunkte; Zwischenwerte linear)
const PO = [[0, 0], [27, 5], [94, 25], [147, 50], [176, 75], [205, 100], [255, 145]];
const SWR = [[0, 1], [26, 1.2], [52, 1.5], [89, 2], [126, 3], [173, 4], [236, 5], [255, 9.9]];
const SM = [[0, -127], [12, -121], [27, -115], [40, -109], [55, -103], [65, -97], [80, -91], [95, -85], [112, -79], [130, -73], [150, -63], [172, -53], [190, -43], [220, -33], [240, -23], [255, -13]];
const curve = (t, x) => { let i = 1; while (i < t.length - 1 && x > t[i][0]) i++; const [a, b] = t[i - 1], [c, d] = t[i]; return b + (x - a) * (d - b) / (c - a); };
const scale = (v, from, to) => Math.round(Math.max(0, Math.min(from, v)) * to / from);
const pad = (v, n) => String(v).padStart(n, '0');

const SPANS = [1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000, 1000000];   // SS05, Code 0–9
const SCOPE_MAX = 1000000, ROW = 1024, BINS = 850;
const ROW_WIDTH = 1.0695;      // Eine Zeile ist breiter als die eingestellte Spanne (am Gerät gemessen)
const CENTER = { 1: '0', 2: '0', 6: '3', 7: '4', 9: '3', A: '4' };   // SS06: CURSOR/FIX → CENTER in derselben Darstellung (3DSS, EXPAND, NORMAL)

const BIN = path.join(__dirname, '..', '..', 'native', 'ft710', 'mlr-ft710');
const LIB_RETRY = 600000;       // fehlgeschlagener Download der Bibliothek: neuer Versuch nach 10 min
const NOTE = { 'nolib libft4222.so': 'libft4222.so fehlt', nodev: 'USB-Baustein nicht gefunden (Menü SCU-LAN10 = ON?)', nodata: 'keine Daten' };

// Panadapter-Quelle „Scope“: gleiche Schnittstelle wie der SDR-Stick (request/freeze/stop)
class Ft710Scope {
  constructor(onRow, onStatus) { this.c = 0; this.bw = 0; this.freeze = false; this.onRow = onRow; this.onStatus = onStatus; this.stopped = true; }
  request(c, bw) { this.c = c; this.bw = bw; }
  setGain() { throw new Error('Beim FT-710 kommt das Spektrum aus dem Scope des Geräts – keine Verstärkung einstellbar'); }
  start() {
    this.stopped = false;
    if (!fs.existsSync(BIN)) return this.onStatus('err Hilfsprogramm fehlt');
    const p = this.p = spawn(BIN, [path.dirname(BIN), DATA_DIR], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let buf = Buffer.alloc(0); this.seen = Date.now();
    p.stdout.on('data', (d) => {
      if (this.p !== p) return;
      this.seen = Date.now(); buf = buf.length ? Buffer.concat([buf, d]) : d;
      while (buf.length >= 3) {
        const n = buf.readUInt16LE(1); if (buf.length < 3 + n) break;
        const id = buf[0], v = buf.subarray(3, 3 + n); buf = buf.subarray(3 + n);
        if (id === 0x52 && n === BINS) this.onRow(v); else if (id === 0x53) this.onStatus(v.toString('utf8'));
      }
    });
    p.stdin.on('error', () => {}); if (this.paused) this.pause(true);
    p.on('error', (e) => this.onStatus('err ' + e.message));
    p.on('close', () => { if (this.p === p) { this.p = null; clearInterval(this.wd); if (!this.stopped) this.rt = setTimeout(() => this.start(), 3000); } });
    // Das Öffnen des USB-Bausteins kann hängen: ohne Lebenszeichen neu starten
    clearInterval(this.wd); this.wd = setInterval(() => { if (this.p === p && Date.now() - this.seen > 20000) p.kill('SIGKILL'); }, 2000);
  }
  // Beim Senden nichts vom Scope lesen: Der Datenstrom stört auf demselben USB-Kabel das Sendeaudio
  pause(on) { this.paused = on; try { this.p && this.p.stdin.write(on ? 'P' : 'G'); } catch {} }
  stop() { this.stopped = true; clearInterval(this.wd); clearTimeout(this.rt); const p = this.p; this.p = null; if (p) { try { p.stdin.end(); } catch {} setTimeout(() => { if (p.exitCode === null) p.kill('SIGKILL'); }, 1000).unref(); } }
}

class FT710 extends CatSerialRadio {
  constructor(cfg, dev) {
    super(cfg, dev);
    this.state.model = dev.name || 'Yaesu FT-710';
    this.state.modes = ['LSB', 'USB', 'CW', 'CW-R', 'AM', 'FM', 'DATA', 'DATA-R', 'RTTY-L', 'RTTY-U'];
    const ssb = [1800, 2100, 2400, 2700, 3000], cw = [200, 300, 500, 800], dig = [500, 1200, 2400, 3000], rt = [300, 500, 800, 2400];
    this.state.filters = { LSB: ssb, USB: ssb, CW: cw, 'CW-R': cw, DATA: dig, 'DATA-R': dig, 'RTTY-L': rt, 'RTTY-U': rt };
    this.state.options = ['nb', 'nr', 'agc', 'rit', 'audio', 'rfgain'];
    this.state.agcModes = ['off', 'fast', 'med', 'slow', 'auto'];
    this.state.caps = { pan: false, cw: false, slices: false, voiceTx: true };
    this.state.slices = [{ idx: 0, freq: 14200000, mode: 'USB', filterLo: 0, filterHi: 0 }];
    this.audioRate = 44100;   // bei 48 kHz sind die Audiopakete für den USB-Weg des Raspberry Pi zu groß (192 statt höchstens 188 Byte) und werden zerlegt
    this.canPower = true; this.n = 0; this.vs = false; this.vf = { A: 0, B: 0 };
  }
  async start() { await super.start(); if (this.sc.scopeEnabled !== false) this.startScope(); }

  // ---------- CAT ----------
  pollCmds() {
    const n = this.n++, sc = this.sdr && n % 4 === 1 ? this.scopeCmds(n) : '';
    if (this.state.tx) return `F${this.letter('A')};TX;RM5;RM6;` + (n % 8 === 0 ? 'PC;' : '');
    if (n % 8 === 4) return 'FA;FB;VS;MD0;SM0;TX;CF000;CF001;PA0;RA0;BC0;BI;MG;PL;PR0;VX;LK;AC;KP;SH0;NA0;';
    if (n % 8 === 0) return 'FA;FB;VS;MD0;SM0;TX;ST;PC;KS;NB0;NR0;GT0;AG0;RG0;';
    return 'FA;FB;VS;MD0;SM0;TX;' + sc;
  }
  unkeyCmd() { return 'TX0;'; }
  onReply(r) {
    const c = r.slice(0, 2), v = r.slice(2);
    switch (c) {
      case 'FA': case 'FB': if (/^\d{9}$/.test(v)) { this.vf[c[1]] = +v; this.showFreq(); } break;
      // Mit der Taste A/B kann am Gerät VFO B der Haupt-VFO sein. MD0, SH0 usw. gelten immer für den Haupt-VFO.
      case 'VS': if (/^[01]$/.test(v) && this.vs !== (v === '1')) { this.vs = v === '1'; this.vfo.A.hold = this.vfo.B.hold = 0; this.showFreq(); } break;
      case 'MD': if (v[0] === '0' && MODE_OUT[v[1]]) this.upd({ mode: MODE_OUT[v[1]] }); break;
      case 'SM': if (/^0\d{3}$/.test(v)) this.meter({ smeter: Math.round(curve(SM, +v.slice(1))) }); break;
      case 'TX': if (/^[012]$/.test(v)) { const tx = v !== '0'; if (!tx && this.state.tx) this.meter({ fwdW: 0, swr: null }); this.chg({ tx }); } break;
      case 'RM': if (/^[56]\d{3}/.test(v) && this.state.tx) {
        const x = +v.slice(1, 4);
        if (v[0] === '5') this.meter({ fwdW: Math.round(curve(PO, x)) });
        else this.meter({ swr: Math.round(curve(SWR, x) * 10) / 10 });
      } break;
      case 'PC': if (/^\d{3}$/.test(v)) this.chg({ rfPower: +v }); break;
      case 'KS': if (/^\d{3}$/.test(v)) this.chg({ cwWpm: +v }); break;
      case 'SH': if (/^00\d{2}$/.test(v)) { this.sh = +v.slice(2); this.showWidth(); } break;
      case 'NA': if (/^0[01]$/.test(v)) { this.na = v[1] === '1'; this.showWidth(); } break;
      case 'NB': if (/^0\d$/.test(v)) this.upd({ nb: v[1] === '1' }); break;
      case 'NR': if (/^0\d$/.test(v)) { this.upd({ nr: v[1] === '1' }); this.chg({ nrOn: v[1] === '1' }); } break;
      // 4–6 = AUTO, vom Radio gewählt: FAST, MID oder SLOW
      case 'GT': if (/^0\d$/.test(v)) { const x = Math.min(4, +v[1]); this.upd({ agc: Object.keys(AGC).find(k => AGC[k] === x) }); } break;
      // CF 0 0 0 r x 000 = RIT/XIT ein, CF 0 0 1 ±oooo = Ablage
      case 'CF':
        if (/^000[01][01]/.test(v)) { this.upd({ rit: v[3] === '1' }); this.chg({ ritOn: v[3] === '1', xitOn: v[4] === '1' }); }
        else if (/^001[+-]\d{4}/.test(v)) this.chg({ ritOffset: (v[3] === '-' ? -1 : 1) * +v.slice(4, 8) || 0 });
        break;
      case 'PA': if (/^0\d$/.test(v)) this.chg({ pre: +v[1] > 0, preLvl: Math.min(2, +v[1]) }); break;
      case 'RA': if (/^0\d$/.test(v)) this.chg({ att: +v[1] > 0, attLvl: Math.min(3, +v[1]) }); break;
      case 'BC': if (/^0\d$/.test(v)) this.chg({ notch: v[1] === '1' }); break;
      case 'BI': if (/^\d$/.test(v)) this.chg({ qsk: v === '1' }); break;
      case 'ST': if (/^\d$/.test(v)) this.chg({ split: v !== '0' }); break;
      case 'MG': if (/^\d{3}$/.test(v)) this.chg({ mic: scale(+v, 100, 60) }); break;
      case 'PL': if (/^\d{3}$/.test(v)) { this.cmpLvl = scale(+v, 100, 40); this.chg({ cmp: this.cmpOn ? this.cmpLvl : 0 }); } break;
      case 'PR': if (/^0[012]$/.test(v)) { this.cmpOn = v[1] === '2'; this.chg({ cmp: this.cmpOn ? (this.cmpLvl || 0) : 0 }); } break;   // 1 = aus, 2 = ein
      case 'VX': if (/^\d$/.test(v)) this.chg({ vox: v === '1' }); break;
      case 'LK': if (/^\d$/.test(v)) this.chg({ lock: v !== '0' }); break;
      case 'AC': if (/^00\d$/.test(v)) this.chg({ atu: v[2] !== '0' }); break;
      case 'KP': if (/^\d{2}$/.test(v)) this.chg({ pitch: 300 + +v * 10 }); break;
      case 'AG': if (/^0\d{3}$/.test(v)) this.upd({ audio: scale(+v.slice(1), 255, 100) }); break;
      case 'RG': if (/^0\d{3}$/.test(v)) this.upd({ rfgain: scale(+v.slice(1), 255, 250) }); break;
      case 'EX': case 'SS': this.scopeReply(c, v); break;
    }
  }
  upd(patch) { patch = this.passband(patch); const s = this.state.slices[0]; let ch = false; for (const k in patch) if (s[k] !== patch[k]) { ch = true; break; } if (ch) this.setSlice(0, patch); }
  chg(patch) { let ch = false; for (const k in patch) if (this.state[k] !== patch[k]) { ch = true; break; } if (ch) this.set(patch); }
  meter(p) { Object.assign(this.state, p); this.emit('meter', p); }
  // Filter in DATA-U/DATA-L liegt um 1500 Hz neben dem Träger
  passband(patch) {
    const p = super.passband(patch); if (!('filterHi' in p)) return p;
    const m = p.mode || this.state.slices[0].mode, bw = p.filterHi - p.filterLo; if (!/^DATA(-R)?$/.test(m) || !bw) return p;
    const lo = Math.max(0, 1500 - Math.round(bw / 2)); return m === 'DATA' ? { ...p, filterLo: lo, filterHi: lo + bw } : { ...p, filterLo: -lo - bw, filterHi: -lo };
  }

  // ---------- Frequenz: 'A' ist für ML-Remote immer der Haupt-VFO ----------
  get freqDigits() { return 9; }
  letter(k) { return this.vs ? (k === 'A' ? 'B' : 'A') : k; }
  showFreq() {
    const a = this.vf[this.letter('A')], b = this.vf[this.letter('B')];
    if (a && !this.held('A')) this.upd({ freq: a });
    if (b && !this.held('B')) this.chg({ freqB: b });
  }
  sendFreq(k, hz) { super.sendFreq(this.letter(k), hz); }
  readFreq(k) { super.readFreq(this.letter(k)); }

  // ---------- Bedienung ----------
  setMode(m) { if (MODE_IN[m]) this.write(`MD0${MODE_IN[m]};MD0;SH0;NA0;`); }
  // Bandbreite über WIDTH, NAR aus. Gesetzt wird die nächstliegende Breite, zurückgegeben wird sie auch.
  setFilterWidth(hz, mode) {
    const t = widthTable(mode || (this.active() || {}).mode || ''); if (!t) return;
    let best = 1; for (let i = 2; i < t.length; i++) if (Math.abs(t[i] - hz) < Math.abs(t[best] - hz)) best = i;
    this.write(`NA00;SH00${pad(best, 2)};SH0;NA0;`);
    return t[best];
  }
  // NAR hat eine eigene, im Menü eingestellte Breite, die CAT nicht meldet
  showWidth() {
    const t = widthTable((this.active() || {}).mode || ''); if (this.sh === undefined) return;
    this.upd({ filterLo: 0, filterHi: !t || this.na ? 0 : t[this.sh] || 0 });
  }
  setOption(key, val) {
    switch (key) {
      case 'nb': return this.write(`NB0${val ? 1 : 0};NB0;`);
      case 'nr': return this.write(`NR0${val ? 1 : 0};NR0;`);
      case 'agc': if (val === 'mid') val = 'med'; if (val in AGC) this.write(`GT0${AGC[val]};GT0;`); return;
      case 'rit': return this.setRit(!!val);
      case 'ritClear': return this.setRitOffset(0);
      case 'audio': return this.write(`AG0${pad(scale(+val, 100, 255), 3)};AG0;`);
      case 'rfgain': return this.write(`RG0${pad(scale(+val, 250, 255), 3)};RG0;`);
    }
  }
  ptt(on) { if (on && this.sdr) this.sdr.pause(true); this.write(on ? 'TX1;' : 'TX0;'); if (!on && this.sdr) this.sdr.pause(false); }
  // Prüfton und FT8: kommt der Ton vom Radio vollständig zurück?
  txPacketsReset() { if (this.audio) this.audio.countStart(); }
  txPackets() { const r = this.audio && this.audio.countEnd(); return r ? `USB-Audio vom Radio ${(r / this.audioRate * 100).toFixed(1)} % (${Math.round(r)} von ${this.audioRate} Werten/s)` : null; }
  cwSpeed(w) { this.write(`KS${pad(Math.max(4, Math.min(60, Math.round(w))), 3)};KS;`); }
  setPower(w) { this.write(`PC${pad(Math.max(5, Math.min(+this.sc.maxPower || 100, 100, Math.round(w))), 3)};PC;`); }
  setBand(n) { if (n >= 0 && n <= 10) { this.vfoFree(); this.write(`BS${pad(n, 2)};FA;FB;`); } }
  // Haupt-VFO auf den anderen kopieren (mit Mode), dann dessen Frequenz und Split ein
  async splitOn(hz) { this.copyAB(); this.tuneB(hz); this.setSplit(true); }
  async splitOff() { this.setSplit(false); }
  setSplit(on) { this.write(`ST${on ? 1 : 0};ST;`); }
  setModeB(m) { if (MODE_IN[m]) this.write(`MD1${MODE_IN[m]};`); }
  swapAB() { this.vfoFree(); this.write('SV;FA;FB;MD0;'); }
  copyAB() { this.vfoFree(); this.write((this.vs ? 'BA;' : 'AB;') + 'FA;FB;'); }
  clar(r, x) { this.write(`CF000${r ? 1 : 0}${x ? 1 : 0}000;CF000;`); }
  setRit(on) { this.clar(on, this.state.xitOn); }
  setXit(on) { this.clar(this.state.ritOn, on); }
  setRitOffset(hz) { hz = Math.max(-9990, Math.min(9990, Math.round(hz))); this.write(`CF001${hz < 0 ? '-' : '+'}${pad(Math.abs(hz), 4)};CF001;`); }
  // ---------- Befehle der Flex-Emulation ----------
  setPreLevel(l) { this.write(`PA0${Math.max(0, Math.min(2, l | 0))};PA0;`); }        // 0 IPO, 1 AMP1, 2 AMP2
  setAttLevel(l) { this.write(`RA0${Math.max(0, Math.min(3, l | 0))};RA0;`); }        // 0 aus, 1–3 = 6/12/18 dB
  setRxAnt() {}        // nur eine Antenne
  setAnt() {}
  setNb(on) { this.setOption('nb', on); }
  toggleNr() { this.setOption('nr', !this.state.nrOn); }
  toggleNotch() { this.write(`BC0${this.state.notch ? 0 : 1};BC0;`); }
  setAgcGt(g) { this.write(`GT0${g === 0 ? 0 : g <= 2 ? 1 : g === 3 ? 2 : 3};GT0;`); }
  agcOffToggle() { this.write('GT00;GT0;'); }
  setMic(v) { this.write(`MG${pad(scale(+v, 60, 100), 3)};MG;`); }
  setCmp(v) { v = Math.max(0, Math.min(40, Math.round(+v))); this.write((v > 0 ? `PL${pad(Math.max(1, scale(v, 40, 100)), 3)};` : '') + `PR0${v > 0 ? 2 : 1};PL;PR0;`); }
  setVox(on) { this.write(`VX${on ? 1 : 0};VX;`); }
  setLock(on) { this.write(`LK${on ? 1 : 0};LK;`); }
  sw(code) {
    switch (code) {
      case 'SWT11': return this.swapAB();
      case 'SWT13': return this.copyAB();
      case 'SWH16': case 'SWT19': return this.write('AC001;AC002;');                         // Tuner ein und abstimmen
      case 'SWH19': return this.write(`AC00${this.state.atu ? 0 : 1};AC;`);
      case 'SWH10': return this.write(`BI${this.state.qsk ? 0 : 1};BI;`);
      case 'SWT32': return this.toggleNotch();
      case 'SWT34': return this.toggleNr();
      case 'SWH27': return this.agcOffToggle();
      case 'RX': return this.write('TX0;');
    }
  }

  // ---------- Scope als Panadapter ----------
  startScope() {
    this.state.caps = { ...this.state.caps, pan: true };
    const span = Math.max(5000, Math.min(SCOPE_MAX, +this.sc.sdrSpan || 100000));
    this.state.pan = { center: (this.active() || {}).freq || 14200000, bandwidth: span, minDbm: -135, maxDbm: -55 }; this.panBase = [-135, -55]; this.calTop = -20.5;   // Anschlag des Scopes
    this.scSpan = 0; this.scMode = ''; this.scFilter = false; this.scNote = '';
    this.sdr = new Ft710Scope((v) => this.scopeRow(v), (s) => this.scopeStatus(s));
    this.sdr.request(this.state.pan.center, span); this.sdr.start();
    this.set({ caps: this.state.caps, pan: this.state.pan }); this.panLevels();
    this.on('state', (patch) => {
      if (patch.tx !== undefined) { this.sdr.freeze = !!patch.tx; this.sdr.pause(!!patch.tx); }
      if (patch.slices) this.followVfo();
    });
  }
  scopeStatus(s) {
    if (/^open/.test(s)) { if (s !== 'open') this.log('Scope: ' + s.slice(5) + ' geöffnet'); this.scNote = ''; }
    else { this.scNote = 'Scope: ' + (NOTE[s] || s.replace(/^(err|nolib) /, '')); this.log(this.scNote); }
    this.chg({ scopeErr: this.scNote });
    clearTimeout(this.libT); if (s === 'nolib ' + ftdi.NAME) this.getLib();
  }
  // FTDI-Bibliothek fehlt: im Hintergrund holen. Das Hilfsprogramm sieht alle 3 s nach und öffnet das Scope dann von selbst
  async getLib() {
    const note = (t) => { if (!this.stopped && this.scNote.includes(ftdi.NAME)) this.chg({ scopeErr: this.scNote = 'Scope: ' + t }); };
    note(ftdi.NAME + ' wird geladen …');
    try { await ftdi.fetchLib(DATA_DIR); this.log(`Scope: ${ftdi.NAME} geladen und geprüft`); }
    catch (e) {
      this.log(`Scope: Download von ${ftdi.NAME} fehlgeschlagen: ${(e.cause && e.cause.message) || e.message}`); note(ftdi.NAME + ' fehlt, Download fehlgeschlagen');
      if (!this.stopped && this.scNote.includes(ftdi.NAME)) this.libT = setTimeout(() => this.getLib(), LIB_RETRY);
    }
  }
  async stop() { clearTimeout(this.libT); await super.stop(); }
  // Jede Sekunde Spanne, Darstellung und Lage lesen; SCU-LAN10 alle 10 s
  scopeCmds(n) { return (n % 40 === 1 ? 'EX030126;' : '') + 'SS05;SS06;EX040202;'; }
  scopeReply(c, v) {
    if (!this.sdr) return;
    if (c === 'EX') {
      if (v === '0301260') { this.log('Menü SCU-LAN10 eingeschaltet'); this.write('EX0301261;'); }
      else if (/^040202[01]$/.test(v)) this.scFilter = v[6] === '0';
      return;
    }
    if (/^05\d/.test(v)) {
      this.scSpan = SPANS[+v[2]]; const want = this.wantSpan();
      if (want !== this.scSpan) this.write(`SS05${SPANS.indexOf(want)}0000;SS05;`);
    } else if (/^06[0-9A]/i.test(v)) {
      this.scMode = v[2].toUpperCase(); const to = CENTER[this.scMode];
      if (to) { this.log('Scope auf CENTER gestellt'); this.write(`SS06${to}0000;SS06;`); }
    }
  }
  setPan(q) {
    if (!this.sdr) return;
    const p = this.state.pan;
    const bw = q.bandwidth ? Math.max(5000, Math.min(SCOPE_MAX, Math.round(q.bandwidth))) : p.bandwidth;
    const c = q.center ? Math.round(q.center) : p.center;
    this.set({ pan: { ...p, center: c, bandwidth: bw } });
    this.sdr.request(c, bw);
    const want = this.wantSpan(); if (this.scSpan && want !== this.scSpan && !this.state.tx) this.write(`SS05${SPANS.indexOf(want)}0000;SS05;`);
  }
  // SCOPE CTR = FILTER: Mitte liegt 1,5 kHz neben dem Träger (SSB und DATA), sonst auf der Frequenz
  scopeMid() { const a = this.active() || {}; return (a.freq || 0) + (!this.scFilter ? 0 : /^(USB|DATA)$/.test(a.mode) ? 1500 : /^(LSB|DATA-R)$/.test(a.mode) ? -1500 : 0); }
  // kleinste Spanne, deren Zeile den angeforderten Ausschnitt abdeckt
  wantSpan() { const need = this.sdr.bw + 2 * Math.abs(this.sdr.c - this.scopeMid()); return SPANS.find(s => s * ROW_WIDTH >= need) || SCOPE_MAX; }
  // Zeile (850 Werte, klein = stark) → dBm-Zeile für den angeforderten Ausschnitt. Ohne bekannte Spanne oder außerhalb von CENTER keine Anzeige
  scopeRow(v) {
    if (!this.sdr || this.sdr.freeze || !this.scSpan || !/^[034]$/.test(this.scMode)) return;
    const c = this.sdr.c, bw = this.sdr.bw, mid = this.scopeMid(); if (!c || !bw || !mid) return;
    const row = new Float32Array(ROW), per = this.scSpan * ROW_WIDTH / BINS, lo = mid - per * (BINS - 1) / 2, start = c - bw / 2, step = bw / ROW;
    for (let i = 0; i < ROW; i++) {
      const x = (start + (i + 0.5) * step - lo) / per;
      if (x < 0 || x > BINS - 1) { row[i] = -150; continue; }
      const k = Math.floor(x), a = v[k], b = v[Math.min(BINS - 1, k + 1)];
      row[i] = -20 - (a + (b - a) * (x - k)) * 0.5;
    }
    this.panRow(row, c, bw);
  }
}

module.exports = FT710;
