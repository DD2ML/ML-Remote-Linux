// Sendepegel der Sprache. Maß ist der Prüfton: Sprachspitzen sollen dessen Höhe erreichen, aber nie überschreiten.
//  MLLimiter: Begrenzer der Hüllkurve mit 5 ms Vorausschau, der Höchstwert wird nie überschritten (Mikrofon im Browser, zur Sicherheit noch einmal im Gateway)
//  MLAgc:     hebt leise Sprache langsam an (höchstens 40 dB), in Sprechpausen bleibt die Verstärkung stehen
//  norm:      Verstärkung, mit der eine fertige Aufnahme den Höchstwert erreicht (Sprachspeicher)
// Alles für 12 kHz. Wird in worklet.js, auf der Seite und im Gateway benutzt.
(function (root) {
  const L = 60, BLK = 240, MAX = 100, MIN = 0.1, FLOOR = 0.0006;   // 5 ms, 20 ms, +40 dB, -20 dB, -64 dBFS
  // Hilbert-Filter (121 Werte, nur ungerade Abstände, ungerade symmetrisch): liefert mit dem 5 ms verzögerten Signal die Hüllkurve
  const HB = Array.from({ length: L / 2 }, (_, k) => { const n = 2 * k + 1; return 2 / (Math.PI * n) * (0.54 + 0.46 * Math.cos(Math.PI * n / (L + 1))); });
  class Limiter {
    constructor(max) { this.max = max; this.reset(); }
    reset() { this.h = new Float32Array(4 * L); this.p = 0; this.x = new Float32Array(L); this.r = new Float32Array(L).fill(1); this.m = new Float32Array(L).fill(1); this.i = 0; this.rel = 1; this.sum = L; }
    // ein Wert hinein, der 10 ms ältere heraus. Begrenzt wird die Hüllkurve, sie bestimmt bei SSB die Leistung
    run(v) {
      const h = this.h, N = 2 * L, p = this.p = (this.p + 1) % N; h[p] = h[p + N] = v;     // doppelt abgelegt: h[p + N - k] = Wert vor k Schritten
      const mid = p + N - L; let q = 0; for (let k = 0, n = 1; k < HB.length; k++, n += 2) q += HB[k] * (h[mid - n] - h[mid + n]);
      const d = h[mid], c = this.max, i = this.i, a = Math.sqrt(d * d + q * q), want = a > c ? c / a : 1;
      this.rel = Math.min(want, this.rel + (1 - this.rel) * 0.001);          // Rückstellung etwa 80 ms
      this.r[i] = this.rel; let mn = 1; for (let k = 0; k < L; k++) if (this.r[k] < mn) mn = this.r[k];
      this.sum += mn - this.m[i]; this.m[i] = mn;
      this.x[i] = d; const n = this.i = (i + 1) % L; if (!n) { let s = 0; for (let k = 0; k < L; k++) s += this.m[k]; this.sum = s; }
      const y = this.x[n] * this.sum / L; return y > c ? c : y < -c ? -c : y;
    }
    process(f) { const o = new Float32Array(f.length); for (let k = 0; k < f.length; k++) o[k] = this.run(f[k]); return o; }
  }
  class Agc {
    constructor(gain, max) { this.g = gain; this.max = max; this.pk = 0; this.n = 0; this.nf = 0; this.h = new Float32Array(75); this.c = 0; }
    // on = es wird gesendet oder aufgenommen. Nur dann wird nachgeregelt, sonst würde der Empfangston aus dem Lautsprecher den Pegel verstellen
    run(v, on) {
      const a = Math.abs(v); if (a > this.pk) this.pk = a;
      if (++this.n >= BLK) { this.n = 0; if (on) this.block(this.pk); this.pk = 0; }
      return v * this.g;
    }
    // Maß ist die höchste Spitze der letzten 1,5 s Sprache
    block(p) {
      this.nf = !this.nf ? p : p < this.nf ? this.nf * 0.5 + p * 0.5 : this.nf * 1.006;   // Ruhepegel: folgt schnell nach unten, langsam nach oben (2,6 dB/s)
      if (p < FLOOR || p < this.nf * 3) return;                                          // Pause: Verstärkung halten
      this.h[this.c++ % 75] = p; let m = 0; for (let k = 0; k < 75; k++) if (this.h[k] > m) m = this.h[k];
      const d = Math.max(MIN, Math.min(MAX, this.max / m)) / this.g;
      if (d < 1) this.g *= Math.max(d, 0.7);                                              // herunter sofort
      else if (this.c >= 10) this.g *= Math.min(d, d > 2 ? 1.15 : 1.02);                   // hinauf mit 60 dB/s, nahe am Ziel mit 9 dB/s
    }
  }
  function norm(f, max) {
    const p = []; for (let o = 0; o + BLK <= f.length; o += BLK) { let m = 0; for (let k = 0; k < BLK; k++) { const a = Math.abs(f[o + k]); if (a > m) m = a; } p.push(m); }
    p.sort((a, b) => a - b); const t = p.length ? p[Math.floor((p.length - 1) * 0.95)] : 0;   // einzelne Knackser zählen nicht
    return t < FLOOR ? 1 : Math.max(MIN, Math.min(MAX, max / t));
  }
  root.MLLevel = { Limiter, Agc, norm }; if (typeof module !== 'undefined' && module.exports) module.exports = root.MLLevel;
})(typeof globalThis !== 'undefined' ? globalThis : self);
