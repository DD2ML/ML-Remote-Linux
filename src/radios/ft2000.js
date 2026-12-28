'use strict';
// Yaesu FT-2000: CAT seriell + Audio über Soundkarte. CW-Text per CAT wird nicht unterstützt.
const CatSerialRadio = require('./catserial');

const MODE_OUT = { 1: 'LSB', 2: 'USB', 3: 'CW', 4: 'FM', 5: 'AM', 6: 'RTTY-L', 7: 'CW-R', 8: 'PKT-L', 9: 'RTTY-U', A: 'PKT-FM', B: 'FM-N', C: 'PKT-U' };
const MODE_IN = Object.fromEntries(Object.entries(MODE_OUT).map(([k, v]) => [v, k]));
const AGC = { off: 0, fast: 1, med: 2, slow: 3 };

// Bandbreite je WIDTH-Stellung (SH0 00–31), am FT-2000 abgelesen:
// CW 6 = 400, 7 = 500, 8 = 800, 10 = 1400, 11 = 1700 · SSB 9 = 1800, 12 = 2100, 14 = 2250, 16 = 2400, 19 = 2450, 22 = 2700, 25 = 3000.
// Die Stellungen dazwischen sind aus den Stufen im Handbuch ergänzt.
const FT_W_CW = [25, 25, 50, 100, 200, 300, 400, 500, 800, 1200, 1400, 1700, 2000, 2400, 2400, 2400, 2400, 2400, 2400, 2400, 2400, 2400, 2400, 2400, 2400, 2400, 2400, 2400, 2400, 2400, 2400, 2400];
const FT_W_SSB = [200, 200, 400, 600, 850, 1100, 1350, 1500, 1650, 1800, 1950, 2100, 2100, 2250, 2250, 2400, 2400, 2400, 2400, 2450, 2500, 2600, 2700, 2800, 2900, 3000, 3200, 3400, 3600, 3800, 4000, 4000];
// RTTY/PKT: Mittelstellung ist hier 500 Hz, Rechtsanschlag 2,4 kHz; die übrigen Stellungen sind nicht bekannt (0 = keine Anzeige)
const FT_W_DIG = Array.from({ length: 32 }, (_, i) => i === 16 ? 500 : i === 31 ? 2400 : 0);
const widthTable = (m) => /^CW/.test(m) ? FT_W_CW : /^(RTTY|PKT-[UL])/.test(m) ? FT_W_DIG : FT_W_SSB;
// Leistung: PC 000–255, nicht linear. Am Gerät abgelesen: 5 W = 6, 50 W = 145, 100 W = 255 (FT-2000D mit 200 W entsprechend doppelt)
const FT_PC = [[5, 6], [50, 145], [100, 255]];
function interp(x, from, to) {
  const i = x <= FT_PC[1][from] ? 0 : 1, p = FT_PC[i], q = FT_PC[i + 1];
  return p[to] + (x - p[from]) * (q[to] - p[to]) / (q[from] - p[from]);
}
class FT2000 extends CatSerialRadio {
  constructor(cfg, dev) {
    super(cfg, dev);
    this.state.model = dev.name || 'Yaesu FT-2000';
    this.state.modes = ['LSB', 'USB', 'CW', 'CW-R', 'AM', 'FM', 'PKT-U', 'PKT-L', 'RTTY-L', 'RTTY-U'];
    // Auswahl nur mit Breiten, deren WIDTH-Stellung bekannt ist
    const ssb = [1800, 2100, 2400, 2700, 3000], cw = [300, 400, 500], dig = [500, 2400];
    this.state.filters = { LSB: ssb, USB: ssb, CW: cw, 'CW-R': cw, 'PKT-U': dig, 'PKT-L': dig, 'RTTY-L': dig, 'RTTY-U': dig };
    this.state.options = ['nb', 'nr', 'agc', 'rit', 'audio'];
    this.state.agcModes = ['off', 'fast', 'med', 'slow'];
    this.state.caps = { pan: false, cw: false, slices: false, voiceTx: true };
    this.state.slices = [{ idx: 0, freq: 14000000, mode: 'USB', filterLo: 0, filterHi: 0 }];
    this.n = 0; this.canPower = true;
  }
  // Beim Senden: RM5 = Leistung (0–255 über die Maximalleistung), RM6 = SWR (Skala undokumentiert, Näherung)
  pollCmds() {
    const n = this.n++; if (this.state.tx) return (n % 8 === 0) ? 'FA;TX;RM5;RM6;PC;' : 'FA;TX;RM5;RM6;';
    // Zusätzlich für die Flex-Emulation (wie ML-Control): IF (RIT/XIT), PA/RA, DNF, Break-in, Split, Mikrofon, Kompressor, VOX, Lock, Tuner, Pitch
    if (n % 8 === 4) return 'FA;MD0;SM0;TX;IF;PA0;RA0;BC0;BI;FT;MG;PL;PR;VX;LK;AC;KP;SH0;NA0;';
    return (n % 8 === 0) ? 'FA;MD0;SM0;TX;PC;KS;NB0;NR0;GT0;RT;AG0;FB;AN0;' : (n % 4 === 0) ? 'FA;MD0;SM0;TX;AN0;' : 'FA;MD0;SM0;TX;';
  }
  unkeyCmd() { return 'TX0;'; }
  onReply(r) {
    const c = r.slice(0, 2), v = r.slice(2);
    switch (c) {
      case 'FA': if (/^\d{8}$/.test(v) && !this.held('A')) this.upd({ freq: +v }); break;
      case 'MD': if (MODE_OUT[v[1]]) this.upd({ mode: MODE_OUT[v[1]] }); break;
      case 'SM': if (/^\d{4}$/.test(v)) { const s = +v.slice(1); const dbm = s <= 130 ? -127 + s * 54 / 130 : -73 + (s - 130) * 60 / 125; this.meter({ smeter: Math.round(dbm) }); } break;
      case 'TX': { const tx = v !== '0'; if (!tx && this.state.tx) this.meter({ fwdW: 0, swr: null }); this.chg({ tx }); break; }
      case 'RM': if (/^[56]\d{3}/.test(v) && this.state.tx) {
        const n = +v.slice(1, 4);
        if (v[0] === '5') { const max = +this.sc.maxPower || 100; this.meter({ fwdW: Math.round(n / 255 * max) }); }
        else this.meter({ swr: Math.round((1 + n / 255 * 4) * 10) / 10 });
      } break;
      case 'PC': if (/^\d+/.test(v)) this.chg({ rfPower: this.pcToW(parseInt(v, 10)) }); break;
      case 'KS': if (/^\d+$/.test(v)) this.chg({ cwWpm: +v }); break;
      case 'SH': if (/^0\d{2}$/.test(v)) { this.sh = +v.slice(1); this.showWidth(); } break;
      case 'NA': if (/^0\d$/.test(v)) { this.na = v[1] === '1'; this.showWidth(); } break;
      case 'NB': this.upd({ nb: v[1] === '1' }); break;
      case 'NR': this.upd({ nr: v[1] === '1' }); this.chg({ nrOn: v[1] === '1' }); break;
      case 'GT': { const m = Object.keys(AGC).find(k => AGC[k] === +v[1]); if (m) this.upd({ agc: m }); break; }
      case 'RT': this.upd({ rit: v === '1' }); this.chg({ ritOn: v === '1' }); break;
      // IF ccc ffffffff ±oooo r x … (RIT-Ablage, RIT, XIT)
      case 'IF': if (v.length >= 18) { const off = parseInt(v.slice(12, 16), 10); const p = { ritOn: v[16] === '1', xitOn: v[17] === '1' }; if (!isNaN(off)) p.ritOffset = v[11] === '-' ? -off : off; this.chg(p); } break;
      case 'PA': if (/^0\d/.test(v)) this.chg({ pre: +v[1] > 0, preLvl: Math.min(2, +v[1]) }); break;
      case 'RA': if (/^0\d/.test(v)) this.chg({ att: +v[1] > 0, attLvl: Math.min(3, +v[1]) }); break;
      case 'BC': if (/^0\d/.test(v)) this.chg({ notch: +v[1] > 0 }); break;
      case 'BI': if (/^\d/.test(v)) this.chg({ qsk: +v[0] > 0 }); break;
      case 'FT': if (/^\d/.test(v)) this.chg({ split: v[0] === '1' }); break;
      case 'MG': if (/^\d{3}/.test(v)) this.chg({ mic: Math.round(+v.slice(0, 3) * 60 / 255) }); break;
      case 'PL': if (/^\d{3}/.test(v)) { this.cmpLvl = Math.round(+v.slice(0, 3) * 40 / 255); this.chg({ cmp: this.cmpOn ? this.cmpLvl : 0 }); } break;
      case 'PR': if (/^\d/.test(v)) { this.cmpOn = v[0] === '1'; this.chg({ cmp: this.cmpOn ? (this.cmpLvl || 0) : 0 }); } break;
      case 'VX': if (/^\d/.test(v)) this.chg({ vox: v[0] === '1' }); break;
      case 'LK': if (/^\d/.test(v)) this.chg({ lock: v[0] !== '0' }); break;
      case 'AC': if (/^\d{3}/.test(v)) this.chg({ atu: +v[2] > 0 }); break;
      case 'KP': if (/^\d{2}/.test(v)) this.chg({ pitch: 300 + +v.slice(0, 2) * 50 }); break;
      case 'AG': if (/^\d{4}$/.test(v)) this.upd({ audio: Math.round(+v.slice(1) / 2.55) }); break;
      case 'FB': if (/^\d{8}$/.test(v) && !this.held('B')) this.chg({ freqB: +v }); break;
      // AN0 a r …: a = ANT 1/2, r = RX ANT 0/1
      case 'AN': if (v.length >= 3) { const a = v[1], rr = v[2]; const p = {}; if (a === '1' || a === '2') p.ant = 'ANT' + a; if (rr === '0' || rr === '1') p.rxAnt = rr === '1'; this.chg(p); } break;
    }
  }
  upd(patch) { patch = this.passband(patch); const s = this.state.slices[0]; let ch = false; for (const k in patch) if (s[k] !== patch[k]) { ch = true; break; } if (ch) this.setSlice(0, patch); }
  chg(patch) { let ch = false; for (const k in patch) if (this.state[k] !== patch[k]) { ch = true; break; } if (ch) this.set(patch); }
  meter(p) { Object.assign(this.state, p); this.emit('meter', p); }

  get freqDigits() { return 8; }
  setMode(m) { m = { DATA: 'PKT-U', 'DATA-R': 'PKT-L' }[m] || m; if (MODE_IN[m]) this.write(`MD0${MODE_IN[m]};MD0;`); }   // DATA aus der Flex-Emulation = PKT (wie ML-Control)
  // Bandbreite über den WIDTH-Regler, NAR aus. Gesetzt wird die nächstliegende bekannte Breite, zurückgegeben wird sie auch.
  setFilterWidth(hz, mode) {
    const m = mode || (this.active() || {}).mode || '';
    const t = widthTable(m);
    let best = 16, bd = Infinity;
    for (let i = 0; i < t.length; i++) { if (!t[i]) continue; const d = Math.abs(t[i] - hz); if (d < bd || (d === bd && Math.abs(i - 16) < Math.abs(best - 16))) { bd = d; best = i; } }
    this.write(`NA00;SH0${String(best).padStart(2, '0')};SH0;NA0;`);
    return t[best];
  }
  // Angezeigte Breite aus WIDTH-Stellung und NAR-Taste (NAR: 500 Hz bzw. 1,8 kHz ab Werk); AM/FM ohne Angabe
  showWidth() {
    const m = (this.active() || {}).mode || '', nar = /^(CW|RTTY|PKT-[UL])/.test(m), ok = nar || /^(LSB|USB)$/.test(m);
    if (this.sh === undefined) return;
    this.upd({ filterLo: 0, filterHi: !ok ? 0 : this.na ? (nar ? 500 : 1800) : widthTable(m)[Math.max(0, Math.min(31, this.sh))] });
  }
  setOption(key, val) {
    switch (key) {
      case 'nb': return this.write(`NB0${val ? 1 : 0};NB0;`);
      case 'nr': return this.write(`NR0${val ? 1 : 0};NR0;`);
      case 'agc': if (val in AGC) this.write(`GT0${AGC[val]};GT0;`); return;
      case 'rit': return this.write(`RT${val ? 1 : 0};RT;`);
      case 'ritClear': return this.write('RC;');
      case 'audio': return this.write(`AG0${String(Math.round(Math.max(0, Math.min(100, +val)) * 2.55)).padStart(3, '0')};AG0;`);
    }
  }
  ptt(on) { this.write(on ? 'TX1;' : 'TX0;'); }
  cwSpeed(w) { this.write(`KS${String(Math.max(4, Math.min(60, Math.round(w)))).padStart(3, '0')};KS;`); }
  antInfo() { return { tx: ['ANT1', 'ANT2'], rx: ['TX', 'RXANT'], cur: this.state.ant && this.state.rxAnt !== undefined ? [{ tx: this.state.ant, rx: this.state.rxAnt ? 'RXANT' : 'TX' }] : null }; }
  // RX ANT ein = AN05, aus = Antenne erneut wählen
  applyAnt(tx, rx) { const a = tx === 'ANT2' ? 2 : 1; this.write(`AN0${a};` + (rx === 'RXANT' ? 'AN05;' : '') + 'AN0;'); }
  // ---------- Befehle der Flex-Emulation (Umsetzung wie ML-Control K3Cat.Ft2000.cs) ----------
  setBand(n) { if (n >= 0 && n <= 10) { this.vfoFree(); this.write(`BS${String(n).padStart(2, '0')};FA;`); } }
  // AB kopiert VFO A nach B (mit Mode), dann Frequenz B und TX auf B
  async splitOn(hz) { this.write('AB;'); this.tuneB(hz); this.setSplit(true); }
  async splitOff() { this.setSplit(false); }
  setModeB(m) { if (MODE_IN[m]) this.write(`MD1${MODE_IN[m]};`); }
  setSplit(on) { this.write(on ? 'FT3;FT;' : 'FT2;FT;'); }
  swapAB() { this.vfoFree(); this.write('SV;FA;FB;'); }
  copyAB() { this.vfoFree(); this.write('AB;FB;'); }
  setPreLevel(l) { this.write(`PA0${Math.max(0, Math.min(2, l | 0))};PA0;`); }        // 0 IPO, 1 AMP1, 2 AMP2
  setAttLevel(l) { this.write(`RA0${Math.max(0, Math.min(3, l | 0))};RA0;`); }        // 0 aus, 1–3 = 6/12/18 dB
  setRxAnt(on) { const a = this.state.ant === 'ANT2' ? 2 : 1; this.write(on ? 'AN05;AN0;' : `AN0${a};AN0;`); }
  setAnt(n) { if (n === 1 || n === 2) this.write(`AN0${n};AN0;`); }
  setNb(on) { this.setOption('nb', on); }
  toggleNr() { this.setOption('nr', !this.state.nrOn); }
  toggleNotch() { this.write(`BC0${this.state.notch ? 0 : 1};BC0;`); }
  setAgcGt(g) { this.write(`GT0${g === 0 ? 0 : g <= 2 ? 1 : g === 3 ? 2 : 3};GT0;`); }      // K3 002 FAST, 003 MID, 004 SLOW
  agcOffToggle() { this.write('GT00;GT0;'); }
  setRit(on) { this.write(`RT${on ? 1 : 0};RT;IF;`); }
  setXit(on) { this.write(`XT${on ? 1 : 0};IF;`); }
  setRitOffset(hz) { hz = Math.max(-9999, Math.min(9999, Math.round(hz))); this.write('RC;' + (hz ? `${hz < 0 ? 'RD' : 'RU'}${String(Math.abs(hz)).padStart(4, '0')};` : '') + 'IF;'); }
  setMic(v) { this.write(`MG${String(Math.round(Math.max(0, Math.min(60, +v)) * 255 / 60)).padStart(3, '0')};MG;`); }
  setCmp(v) { v = Math.max(0, Math.min(40, Math.round(+v))); this.write(`PL${String(Math.round(v * 255 / 40)).padStart(3, '0')};PR${v > 0 ? 1 : 0};PL;PR;`); }
  setVox(on) { this.write(`VX${on ? 1 : 0};VX;`); }
  setLock(on) { this.write(`LK${on ? 1 : 0};LK;`); }
  // K3-Schaltercodes der Emulation (ML-Control FtSwitch)
  sw(code) {
    switch (code) {
      case 'SWT11': return this.swapAB();
      case 'SWT13': return this.copyAB();
      case 'SWH16': case 'SWT19': return this.write('AC001;AC002;');                         // Tuner ein und abstimmen
      case 'SWH19': return this.write(`AC00${this.state.atu ? 0 : 1};AC;`);                 // Tuner ein/aus
      case 'SWH10': return this.write(`BI${this.state.qsk ? 0 : 1};BI;`);                   // Break-in
      case 'SWT32': return this.toggleNotch();                                              // DNF
      case 'SWT34': return this.toggleNr();                                                 // DNR
      case 'SWH27': return this.agcOffToggle();                                             // AGC aus
      case 'RX': return this.write('TX0;');
    }
  }
  maxW() { return +this.sc.maxPower || 100; }
  pcToW(v) { return Math.max(5, Math.min(this.maxW(), Math.round(interp(v, 1, 0) * this.maxW() / 100))); }
  setPower(w) { const k = 100 / this.maxW(), v = Math.round(interp(Math.max(5, Math.min(100, w * k)), 0, 1)); this.write(`PC${String(Math.max(0, Math.min(255, v))).padStart(3, '0')};PC;`); }
}

module.exports = FT2000;
