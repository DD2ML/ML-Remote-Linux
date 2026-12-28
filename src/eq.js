'use strict';
// Equalizer für die gesendete Sprache: fünf Glockenfilter bei 12 kHz. Bänder mit 0 dB werden ausgelassen, bei lauter Nullen bleibt der Ton unverändert.
const BANDS = [100, 300, 800, 1600, 2700], MAX = 12, Q = 1.1, RATE = 12000;

const clean = (v) => ({ on: !!(v && v.on), g: BANDS.map((_, i) => { const n = Math.round(+(v && Array.isArray(v.g) ? v.g[i] : 0)); return Number.isFinite(n) ? Math.max(-MAX, Math.min(MAX, n)) : 0; }) });

class Equalizer {
  constructor() { this.key = ''; this.f = BANDS.map(() => ({ c: null, x1: 0, x2: 0, y1: 0, y2: 0 })); }
  reset() { for (const f of this.f) f.x1 = f.x2 = f.y1 = f.y2 = 0; }
  // Werte übernehmen; der Filterzustand bleibt, damit es beim Verstellen während des Sprechens nicht knackt
  set(v) {
    const key = v.on ? v.g.join() : ''; if (key === this.key) return; this.key = key;
    this.f.forEach((f, i) => {
      const db = v.on ? v.g[i] : 0;
      const A = 10 ** (db / 40), w = 2 * Math.PI * BANDS[i] / RATE, al = Math.sin(w) / (2 * Q), a0 = 1 + al / A, k = -2 * Math.cos(w) / a0;
      f.c = { b0: (1 + al * A) / a0, b1: k, b2: (1 - al * A) / a0, a2: (1 - al / A) / a0, flat: db === 0 };
    });
  }
  process(x) {
    if (!this.key || !/[1-9]/.test(this.key)) { this.reset(); return x; }
    const out = Float32Array.from(x);
    for (const f of this.f) {
      const { b0, b1, b2, a2, flat } = f.c; let { x1, x2, y1, y2 } = f;
      if (flat) { f.x1 = f.x2 = f.y1 = f.y2 = 0; continue; }
      for (let i = 0; i < out.length; i++) { const v = out[i], y = b0 * v + b1 * x1 + b2 * x2 - b1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = y; out[i] = y; }
      f.x1 = x1; f.x2 = x2; f.y1 = Math.abs(y1) < 1e-20 ? 0 : y1; f.y2 = Math.abs(y2) < 1e-20 ? 0 : y2;
    }
    return out;
  }
}
module.exports = { Equalizer, BANDS, MAX, clean };
