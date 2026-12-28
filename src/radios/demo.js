'use strict';
// Demo-Radio: simuliert Panadapter, S-Meter und Audio, damit die Oberfläche ohne Gerät testbar ist.
const RadioBase = require('./base');

const MODES = ['LSB', 'USB', 'CW', 'AM', 'FM', 'DIGU', 'DIGL'];
const FILTERS = { LSB: [1800, 2400, 2700, 3000], USB: [1800, 2400, 2700, 3000], CW: [100, 250, 400, 600, 1000], AM: [6000, 8000], DIGU: [1000, 3000], DIGL: [1000, 3000], FM: [] };
// Simulierte Signale: Frequenz (Hz), Stärke dB über Rauschen, Art
const SIGNALS = [
  [14025000, 35, 'cw'], [14031500, 22, 'cw'], [14074000, 20, 'ft8'], [14080000, 15, 'ft8'], [14195000, 40, 'ssb'], [14230000, 25, 'ssb'], [14270000, 30, 'ssb'], [14100000, 18, 'cw'],
  [7012000, 30, 'cw'], [7074000, 25, 'ft8'], [7150000, 45, 'ssb'], [3573000, 20, 'ft8'], [3700000, 40, 'ssb'], [21020000, 25, 'cw'], [21250000, 30, 'ssb'], [28074000, 20, 'ft8']
];
const MORSE = { C: '-.-.', Q: '--.-', D: '-..', E: '.', M: '--', L: '.-..', T: '-', S: '...', '2': '..---' };

function keyed(t, text) { // einfacher Morse-Taktgeber, 20 WpM
  const u = 0.06; let seq = [];
  for (const ch of text) { if (ch === ' ') { seq.push([0, 4]); continue; } for (const s of MORSE[ch] || '') seq.push([1, s === '.' ? 1 : 3], [0, 1]); seq.push([0, 2]); }
  seq.push([0, 10]);
  const total = seq.reduce((a, b) => a + b[1], 0) * u; let x = t % total;
  for (const [on, len] of seq) { if (x < len * u) return on; x -= len * u; }
  return 0;
}

class DemoRadio extends RadioBase {
  constructor(cfg) {
    super(cfg);
    this.state.model = 'Demo-Radio';
    this.state.modes = MODES; this.state.filters = FILTERS;
    this.state.options = ['nb', 'nr', 'anf', 'agc', 'rit', 'audio', 'rfgain'];
    this.state.caps = { pan: true, cw: true, slices: true, voiceTx: true };
    this.state.slices = [{ idx: 0, freq: 14025000, mode: 'CW', filterLo: -200, filterHi: 200, nb: false, nr: false, anf: false, agc: 'med', rit: false, ritFreq: 0, audio: 50, tx: true }];
    this.state.pan = { center: 14100000, bandwidth: 200000, minDbm: -130, maxDbm: -40 };
    this.t = 0; this.phase = {}; this.cw = null;
  }
  async start() {
    this.set({ connected: true, status: 'Demo läuft' });
    this.panTimer = setInterval(() => this.makePan(), 66);
    this.audioTimer = setInterval(() => this.makeAudio(), 20);
  }
  async stop() { clearInterval(this.panTimer); clearInterval(this.audioTimer); }

  makePan() {
    const p = this.state.pan, N = 1024, bins = new Uint8Array(N), span = p.maxDbm - p.minDbm;
    const t = this.t;
    for (let i = 0; i < N; i++) {
      const f = p.center - p.bandwidth / 2 + (i / N) * p.bandwidth;
      let db = -122 + Math.random() * 6 - 3 * Math.cos(f / 3e5);
      for (const [sf, st, kind] of SIGNALS) {
        const w = kind === 'ssb' ? 1300 : kind === 'ft8' ? 25 : 15;
        const c = kind === 'ssb' ? sf + 1500 : sf;
        const d = Math.abs(f - c); if (d > w * 4) continue;
        let on = 1;
        if (kind === 'cw') on = keyed(t + sf / 1e4, 'CQ DE DL2MT');
        else if (kind === 'ssb') on = 0.6 + 0.4 * Math.sin(t * 3 + sf);
        else if (kind === 'ft8') on = ((t % 15) < 12.6) ? 1 : 0;
        if (!on) continue;
        const shape = kind === 'ssb' ? (d < w ? 1 : Math.exp(-(d - w) / 200)) : Math.exp(-(d * d) / (2 * w * w));
        db = Math.max(db, -122 + st * on * shape + Math.random() * 3);
      }
      for (const s of this.state.slices) if (this.state.tx && s.tx && Math.abs(f - s.freq) < 200) db = -20;
      bins[i] = Math.max(0, Math.min(255, Math.round(255 * (db - p.minDbm) / span)));
    }
    this.emit('pan', bins);
  }

  makeAudio() {
    const n = 240, out = new Float32Array(n), s = this.active(); if (!s) return;
    const dial = s.freq + (s.rit ? s.ritFreq : 0);
    const lsb = s.mode === 'LSB' || s.mode === 'DIGL';
    const pitch = s.mode === 'CW' ? 600 : 0;
    const vol = (s.audio ?? 50) / 50;
    let strongest = -127;
    for (let i = 0; i < n; i++) {
      const t = this.t + i / 12000;
      let v = (Math.random() * 2 - 1) * (s.nr ? 0.01 : 0.03);
      for (const [sf, st, kind] of SIGNALS) {
        let off = lsb ? dial - sf : sf - dial; off += pitch;
        if (kind === 'ssb') off += 1500;
        if (off < 100 || off > 3000) continue;
        if (Math.abs(off - pitch) > Math.max(150, (s.filterHi - s.filterLo)) && s.mode === 'CW') continue;
        let on = kind === 'cw' ? keyed(t + sf / 1e4, 'CQ DE DL2MT') : kind === 'ft8' ? ((t % 15) < 12.6 ? 1 : 0) : (0.5 + 0.5 * Math.sin(t * 5 + sf));
        if (!on) continue;
        const amp = Math.pow(10, (st - 40) / 20) * 0.3;
        if (kind === 'ssb') v += amp * (Math.sin(2 * Math.PI * (300 + 200 * Math.sin(t * 2)) * t) * 0.5 + (Math.random() - 0.5) * 0.4) * on;
        else if (kind === 'ft8') v += amp * Math.sin(2 * Math.PI * (off + 6.25 * Math.floor((t * 6.25) % 8)) * t);
        else v += amp * Math.sin(2 * Math.PI * off * t);
        strongest = Math.max(strongest, -122 + st);
      }
      out[i] = Math.max(-1, Math.min(1, v * vol));
    }
    // CW-Mithörton beim Senden
    if (this.cw && this.state.tx) {
      for (let i = 0; i < n; i++) { const t = this.t + i / 12000; if (keyed(t - this.cw.start, this.cw.text.replace(/[^A-Z0-9 ]/g, 'E'))) out[i] += 0.2 * Math.sin(2 * Math.PI * 600 * t); }
      if (this.t - this.cw.start > this.cw.text.length * 0.6 + 1) { this.cw = null; this.set({ tx: false }); }
    }
    this.t += n / 12000;
    const sm = Math.max(-121, strongest) + Math.random() * 2;
    Object.assign(this.state, { smeter: sm }); this.emit('meter', { smeter: sm, fwdW: this.state.tx ? this.state.rfPower : 0, swr: this.state.tx ? 1.3 : 1 });
    this.emit('audio', out);
  }

  tune(hz, slice) {
    const idx = slice ?? this.state.activeSlice; this.setSlice(idx, { freq: Math.round(hz) });
    const p = this.state.pan;
    if (Math.abs(hz - p.center) > p.bandwidth * 0.45) this.set({ pan: { ...p, center: Math.round(hz) } });
  }
  setMode(m, slice) {
    const idx = slice ?? this.state.activeSlice; if (!MODES.includes(m)) return;
    const w = (FILTERS[m] || [2700])[Math.min(2, (FILTERS[m] || [2700]).length - 1)] || 2700;
    this.setSlice(idx, { mode: m }); this.setFilterWidth(w, idx);
  }
  setFilterWidth(w, slice) {
    const idx = slice ?? this.state.activeSlice; const s = this.state.slices.find(x => x.idx === idx); if (!s) return;
    const [lo, hi] = s.mode === 'CW' || s.mode === 'AM' ? [-w / 2, w / 2] : s.mode === 'LSB' || s.mode === 'DIGL' ? [-w - 100, -100] : [100, w + 100];
    this.setSlice(idx, { filterLo: lo, filterHi: hi });
  }
  setOption(key, val, slice) {
    const idx = slice ?? this.state.activeSlice;
    if (key === 'rfgain') return this.set({ pan: { ...this.state.pan, rfgain: +val } });
    if (key === 'txSlice') { for (const s of this.state.slices) s.tx = s.idx === idx; return this.emit('state', { slices: this.state.slices }); }
    this.setSlice(idx, { [key]: val });
  }
  setPan({ center, bandwidth }) { this.set({ pan: { ...this.state.pan, ...(center ? { center } : {}), ...(bandwidth ? { bandwidth } : {}) } }); }
  sliceCreate() {
    if (this.state.slices.length >= 4) return;
    const used = this.state.slices.map(s => s.idx); let i = 0; while (used.includes(i)) i++;
    const a = this.active();
    this.setSlice(i, { freq: (a ? a.freq : 14200000) + 5000, mode: a ? a.mode : 'USB', filterLo: a ? a.filterLo : 100, filterHi: a ? a.filterHi : 2800, agc: 'med', audio: 50, tx: false });
  }
  async splitOn(hz, mode) {
    if (this.state.slices.length >= 4) throw new Error('Kein freier Slice');
    const used = this.state.slices.map(s => s.idx); let i = 0; while (used.includes(i)) i++;
    const a = this.active();
    for (const s of this.state.slices) s.tx = false;
    this.setSlice(i, { freq: hz, mode, filterLo: a.filterLo, filterHi: a.filterHi, agc: 'med', audio: 50, tx: true });
    this.set({ split: true, splitIdx: i });
  }
  async splitOff() {
    const i = this.state.splitIdx; if (i == null) return;
    this.set({ split: false, splitIdx: null }); this.removeSlice(i);
    const a = this.active(); if (a) this.setSlice(a.idx, { tx: true });
  }
  tuneB(hz) { if (this.state.splitIdx != null) this.setSlice(this.state.splitIdx, { freq: hz }); }
  setModeB(m) { if (this.state.splitIdx != null) this.setSlice(this.state.splitIdx, { mode: m }); }
  swapAB() { const b = this.state.slices.find(s => s.idx === this.state.splitIdx), a = this.active(); if (!a || !b) return; const f = a.freq; this.tune(b.freq, a.idx); this.tuneB(f); }
  sliceRemove(idx) { if (this.state.slices.length > 1) this.removeSlice(idx); }
  ptt(on) { this.set({ tx: !!on }); if (!on) this.cw = null; }
  cwSend(text) { this.cw = { text: String(text).toUpperCase(), start: this.t }; this.set({ tx: true }); }
  cwStop() { this.cw = null; this.set({ tx: false }); }
  cwSpeed(w) { this.set({ cwWpm: Math.round(w) }); }
  setPower(w) { this.set({ rfPower: Math.round(w) }); }
}

module.exports = DemoRadio;
