// Umrechnung der Abtastrate mit einem steilen Tiefpass (gefenstertes sinc). Für die Wiedergabe (12 oder 48 kHz -> Soundkarte)
// und das Mikrofon (Soundkarte -> 12 kHz), in den Audio-Threads (worklet.js) wie auf der Seite (app.js).
// Der Tiefpass liegt bei 45 % der kleineren Rate, bei 12 kHz also bei 5,4 kHz: keine Spiegeltöne beim Hochrechnen, keine Faltung beim Herunterrechnen.
(function (root) {
  const PH = 128, MAXBLK = 4096;
  class Resampler {
    constructor(inRate, outRate) {
      const lo = Math.min(inRate, outRate), n = this.n = 2 * Math.ceil(24 * inRate / lo), c = 0.45 * lo / inRate, mid = n / 2 - 1;
      const tb = this.tb = new Float32Array((PH + 1) * n);
      for (let p = 0; p <= PH; p++) {
        let sum = 0; const o = p * n;
        for (let j = 0; j < n; j++) {
          const x = j - mid - p / PH, u = x / (n / 2), w = Math.abs(u) < 1 ? 0.42 + 0.5 * Math.cos(Math.PI * u) + 0.08 * Math.cos(2 * Math.PI * u) : 0;
          sum += tb[o + j] = (x === 0 ? 2 * c : Math.sin(2 * Math.PI * c * x) / (Math.PI * x)) * w;
        }
        for (let j = 0; j < n; j++) tb[o + j] /= sum;
      }
      this.h = new Float32Array(MAXBLK + n); this.w = n;   // die letzten n Eingangswerte stehen lückenlos vor w
    }
    push(x) { if (this.w === this.h.length) { this.h.copyWithin(0, this.w - this.n); this.w = this.n; } this.h[this.w++] = x; }
    // Wert zwischen den beiden mittleren gespeicherten Eingangswerten, f = 0…1
    get(f) {
      const n = this.n, q = f * PH, p = Math.min(PH - 1, q | 0), u = q - p, h = this.h, t = this.tb, b = this.w - n; let a = p * n, s = 0, r = 0;
      for (let j = 0; j < n; j++, a++) { const v = h[b + j]; s += v * t[a]; r += v * t[a + n]; }
      return s + (r - s) * u;
    }
  }
  root.MLResampler = Resampler; if (typeof module !== 'undefined' && module.exports) module.exports = Resampler;
})(typeof globalThis !== 'undefined' ? globalThis : self);
