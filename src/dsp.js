'use strict';
// Einfache Resampler mit FIR-Tiefpass. Interne Audiorate des Gateways: 12 kHz mono.

function designLowpass(taps, cutoff) { // cutoff relativ zur Abtastrate (0..0.5)
  const h = new Float32Array(taps); const m = (taps - 1) / 2; let sum = 0;
  for (let i = 0; i < taps; i++) {
    const x = i - m;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    const w = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / (taps - 1)) + 0.08 * Math.cos(4 * Math.PI * i / (taps - 1));
    h[i] = sinc * w; sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  return h;
}

// Ganzzahlige Dezimation, z.B. 24k->12k (2) oder 48k->12k (4)
class Decimator {
  constructor(factor, taps = 63) {
    this.f = factor; this.h = designLowpass(taps, 0.45 / factor);
    this.buf = new Float32Array(taps); this.pos = 0; this.phase = 0;
  }
  process(input) {
    const out = new Float32Array(Math.ceil(input.length / this.f) + 1); let o = 0;
    const h = this.h, buf = this.buf, n = h.length;
    for (let i = 0; i < input.length; i++) {
      buf[this.pos] = input[i]; this.pos = (this.pos + 1) % n;
      if (++this.phase >= this.f) {
        this.phase = 0; let acc = 0, p = this.pos;
        for (let k = 0; k < n; k++) { acc += h[k] * buf[p]; p = (p + 1) % n; }
        out[o++] = acc;
      }
    }
    return out.subarray(0, o);
  }
}

// Ganzzahlige Interpolation, z.B. 12k->24k (2) oder 12k->48k (4)
class Interpolator {
  constructor(factor, taps = 63) {
    this.f = factor; this.h = designLowpass(taps, 0.45 / factor);
    this.buf = new Float32Array(taps); this.pos = 0;
  }
  process(input) {
    const f = this.f, h = this.h, n = h.length, buf = this.buf;
    const out = new Float32Array(input.length * f); let o = 0;
    for (let i = 0; i < input.length; i++) {
      for (let z = 0; z < f; z++) {
        buf[this.pos] = z === 0 ? input[i] * f : 0; this.pos = (this.pos + 1) % n;
        let acc = 0, p = this.pos;
        for (let k = 0; k < n; k++) { acc += h[k] * buf[p]; p = (p + 1) % n; }
        out[o++] = acc;
      }
    }
    return out;
  }
}

// Gebrochenes Verhältnis up/down, z. B. 12k->44,1k (147/40) oder 44,1k->12k (40/147); Polyphasenfilter, blockweise lückenlos
class Resampler {
  constructor(up, down, width = 32) {
    const m = Math.max(up, down); this.up = up; this.down = down; this.n = Math.ceil(width * m / up);
    const h = designLowpass(this.n * up - 1, 0.45 / m); this.h = [];
    for (let k = 0; k < up; k++) { const a = new Float32Array(this.n); for (let i = 0; i < this.n; i++) a[i] = (h[i * up + k] || 0) * up; this.h.push(a); }
    this.buf = new Float32Array(this.n * 2); this.pos = 0; this.phase = 0;
  }
  process(input) {
    const out = new Float32Array(Math.ceil(input.length * this.up / this.down) + 1), n = this.n, buf = this.buf; let o = 0;
    for (let i = 0; i < input.length; i++) {
      this.pos = (this.pos + n - 1) % n; buf[this.pos] = buf[this.pos + n] = input[i];
      while (this.phase < this.up) { const h = this.h[this.phase]; let acc = 0; for (let k = 0, p = this.pos; k < n; k++, p++) acc += h[k] * buf[p]; out[o++] = acc; this.phase += this.down; }
      this.phase -= this.up;
    }
    return out.subarray(0, o);
  }
}

module.exports = { Decimator, Interpolator, Resampler, designLowpass };
