'use strict';
// Panadapter aus einem RTL-SDR-Stick über das rtl_tcp-Protokoll (übernommen aus ML-Control, RtlPan.cs).
// rtl_tcp wird bei Bedarf selbst gestartet. IQ (8 bit) → NCO auf die Mitte → FIR-Dezimation → FFT → dB-Zeile.
// rtl_tcp-Befehle: 5 Byte (Befehl + 32-Bit-Parameter, Big Endian).
const net = require('net');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const EventEmitter = require('events');

const DISP_BINS = 1024;
// Verstärkungsstufen des R820T/R820T2 (Nooelec NESDR SMArt v5) in dB
const R820_GAINS = [0.0, 0.9, 1.4, 2.7, 3.7, 7.7, 8.7, 12.5, 14.4, 15.7, 16.6, 19.7, 20.7, 22.9, 25.4, 28.0, 29.7, 32.8, 33.8, 36.4, 37.2, 38.6, 40.2, 42.1, 43.4, 43.9, 44.5, 48.0, 49.6];
const TUNERS = ['unbekannt', 'E4000', 'FC0012', 'FC0013', 'FC2580', 'R820T', 'R828D'];

class Fft {
  constructor(n) {
    this.n = n; let bits = 0; while ((1 << bits) < n) bits++;
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); this.rev[i] = r; }
    this.cos = new Float32Array(n / 2); this.sin = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) { const a = -2 * Math.PI * i / n; this.cos[i] = Math.cos(a); this.sin[i] = Math.sin(a); }
  }
  transform(re, im) {
    const n = this.n, rev = this.rev, C = this.cos, S = this.sin;
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0, t = 0; k < half; k++, t += step) {
          const a = start + k, b = a + half, wr = C[t], wi = S[t];
          const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        }
      }
    }
  }
}
function blackmanHarris(n) { const w = new Float32Array(n); for (let i = 0; i < n; i++) { const x = 2 * Math.PI * i / (n - 1); w[i] = 0.35875 - 0.48829 * Math.cos(x) + 0.14128 * Math.cos(2 * x) - 0.01168 * Math.cos(3 * x); } return w; }

// Ein Ausschnitt: NCO → FIR-Dezimation → FFT
class PanView {
  setup(fsr, center, span) {
    this.fs = fsr;
    span = Math.max(5000, Math.min(span, Math.floor(fsr * 0.85)));
    this.span = span; this.center = center;
    const D = this.D = Math.max(1, Math.floor(fsr / (2 * span)));
    this.fd = fsr / D;
    if (D > 1) {
      let L = 11 * D + 1; if (L > 4001) L = 4001; if (L % 2 === 0) L++;
      this.L = L; const taps = this.taps = new Float32Array(L);
      const fc = 0.5 / D, M = (L - 1) / 2; let sum = 0;
      for (let n = 0; n < L; n++) {
        const k = n - M; const sn = k === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * k) / (Math.PI * k);
        const w = 0.42 - 0.5 * Math.cos(2 * Math.PI * n / (L - 1)) + 0.08 * Math.cos(4 * Math.PI * n / (L - 1));
        taps[n] = sn * w; sum += sn * w;
      }
      for (let n = 0; n < L; n++) taps[n] /= sum;
      this.hRe = new Float32Array(2 * L); this.hIm = new Float32Array(2 * L);
    }
    const want = Math.ceil(DISP_BINS * this.fd / span);
    let N = 512; while (N < want && N < 65536) N <<= 1;
    this.N = N; this.fft = new Fft(N); this.win = blackmanHarris(N);
    let ws = 0; for (const x of this.win) ws += x;
    this.dbNorm = -20 * Math.log10(ws);
    this.bRe = new Float32Array(N); this.bIm = new Float32Array(N); this.wRe = new Float32Array(N); this.wIm = new Float32Array(N);
    this.hop = Math.max(N / 4, Math.floor(this.fd / 25));
    this.nRe = 1; this.nIm = 0; this.ncoRe = 1; this.ncoIm = 0; this.ncoCount = 0;
    this.restart();
  }
  restart() { this.bpos = 0; this.filled = 0; this.since = 0; this.hpos = 0; this.dec = 0; if (this.hRe) { this.hRe.fill(0); this.hIm.fill(0); } }
  setNco(center, lo) { const a = -2 * Math.PI * (center - lo) / this.fs; this.ncoRe = Math.cos(a); this.ncoIm = Math.sin(a); this.center = center; }
  // Block aus Rohdaten verarbeiten; ruft onRow(dbRow) je fertiger FFT
  process(I, Q, count, onRow) {
    let nRe = this.nRe, nIm = this.nIm; const wr = this.ncoRe, wi = this.ncoIm;
    const D = this.D, L = this.L, taps = this.taps, hRe = this.hRe, hIm = this.hIm;
    for (let s = 0; s < count; s++) {
      const i = I[s], q = Q[s];
      const mr = i * nRe - q * nIm, mi = i * nIm + q * nRe;
      const t = nRe * wr - nIm * wi; nIm = nRe * wi + nIm * wr; nRe = t;
      if (++this.ncoCount >= 4096) { this.ncoCount = 0; const m = Math.sqrt(nRe * nRe + nIm * nIm); nRe /= m; nIm /= m; }
      if (D === 1) { this.push(mr, mi, onRow); continue; }
      let hp = this.hpos; hRe[hp] = mr; hRe[hp + L] = mr; hIm[hp] = mi; hIm[hp + L] = mi;
      if (++hp === L) hp = 0; this.hpos = hp;
      if (++this.dec < D) continue;
      this.dec = 0;
      let sr = 0, si = 0;
      for (let k = 0, j = hp; k < L; k++, j++) { const c = taps[k]; sr += c * hRe[j]; si += c * hIm[j]; }
      this.push(sr, si, onRow);
    }
    this.nRe = nRe; this.nIm = nIm;
  }
  push(re, im, onRow) {
    const N = this.N; this.bRe[this.bpos] = re; this.bIm[this.bpos] = im;
    this.bpos = (this.bpos + 1) & (N - 1);
    if (this.filled < N) this.filled++;
    if (++this.since >= this.hop && this.filled >= N) { this.since = 0; onRow(this.doFft()); }
  }
  doFft() {
    const N = this.N, wRe = this.wRe, wIm = this.wIm, win = this.win;
    for (let k = 0; k < N; k++) { const j = (this.bpos + k) & (N - 1); wRe[k] = this.bRe[j] * win[k]; wIm[k] = this.bIm[j] * win[k]; }
    this.fft.transform(wRe, wIm);
    const row = new Float32Array(DISP_BINS), binHz = this.fd / N, pixHz = this.span / DISP_BINS;
    for (let p = 0; p < DISP_BINS; p++) {
      const f0 = -this.span / 2 + p * pixHz;
      const k0 = Math.floor(f0 / binHz + 0.5); let k1 = Math.floor((f0 + pixHz) / binHz + 0.5) - 1; if (k1 < k0) k1 = k0;
      let best = 0;
      for (let k = k0; k <= k1; k++) { const idx = k & (N - 1); const pw = wRe[idx] * wRe[idx] + wIm[idx] * wIm[idx]; if (pw > best) best = pw; }
      row[p] = 10 * Math.log10(best + 1e-20) + this.dbNorm;
    }
    return row;
  }
}

class RtlPan extends EventEmitter {
  constructor(o) {
    super();
    this.o = Object.assign({ host: '127.0.0.1', port: 1234, rate: 2048000, ppm: 0, gain: -1, direct: true, invert: false, upconv: 0, autoStart: true, exe: '', device: 0 }, o || {});
    this.link = 'stopped'; this.error = ''; this.tuner = ''; this.directActive = false;
    this.lo = 0; this.freeze = false; this.view = new PanView(); this.viewOk = false;
    this.req = { center: 0, span: 100000, gen: 1 }; this.applied = 0;
    this.dcI = 0; this.dcQ = 0; this.discard = 0; this.pend = -1;
  }
  log(m) { this.emit('log', m); }
  status() { return { link: this.link, error: this.error, tuner: this.tuner, direct: this.directActive, gain: this.o.gain, gains: R820_GAINS }; }
  setLink(l, err) { const ch = l !== this.link || (err !== undefined && err !== this.error); this.link = l; if (err !== undefined) this.error = err; if (ch) this.emit('status', this.status()); }

  start() { this.running = true; this.loop(); }
  stop() {
    this.running = false; clearTimeout(this.retryT);
    try { this.sock && this.sock.destroy(); } catch {}
    this.sock = null; this.killProc(); this.setLink('stopped');
  }
  killProc() { const p = this.proc; this.proc = null; if (p && p.exitCode === null) { try { p.kill(); } catch {} } }
  request(center, span) {
    if (center === this.req.center && span === this.req.span) return;
    this.req = { center, span, gen: this.req.gen + 1 };
    if (this.sock && this.connected) this.applyReq();
  }

  isLocal() { return this.o.host === '127.0.0.1' || /^localhost$/i.test(this.o.host); }
  async ensureProc() {
    if (!this.o.autoStart || !this.isLocal()) return;
    if (this.proc && this.proc.exitCode === null) return;
    const exe = this.o.exe || process.env.MLR_RTL_TCP || '/usr/bin/rtl_tcp';
    if (!fs.existsSync(exe)) throw new Error('rtl_tcp fehlt – bitte „sudo apt install rtl-sdr“ ausführen');
    let out = '';
    const p = spawn(exe, ['-a', '127.0.0.1', '-p', String(this.o.port), '-s', String(this.o.rate), '-d', String(this.o.device)], { cwd: path.dirname(exe), windowsHide: true });
    this.proc = p;
    const add = (d) => { out = (out + d.toString()).slice(-4000); this.procOut = out; };
    p.stdout.on('data', add); p.stderr.on('data', add);
    p.on('error', (e) => { out += '\n' + e.message; });
    for (let t = 0; t < 8000 && this.running; t += 50) {
      if (p.exitCode !== null) break;
      if (/listening|Tuned to/i.test(out)) { await new Promise(r => setTimeout(r, 400)); return; }   // „listening“ bleibt unter Linux im Ausgabepuffer, „Tuned to“ kommt sofort
      await new Promise(r => setTimeout(r, 50));
    }
    if (p.exitCode !== null || p.signalCode) {
      if (/No supported devices/i.test(out)) throw new Error('rtl_tcp: kein SDR-Stick angesteckt');
      if (/usb_claim_interface|Failed to open/i.test(out)) throw new Error('rtl_tcp: Stick wird von einem anderen Programm oder dem DVB-Treiber benutzt');
      if (/bind|address already in use/i.test(out)) throw new Error('rtl_tcp: Port belegt – läuft schon ein rtl_tcp?');
      throw new Error('rtl_tcp beendet' + (out.trim() ? ': ' + out.trim().split('\n').pop() : ''));
    }
  }
  async loop() {
    while (this.running) {
      try {
        this.setLink('connecting');
        await this.ensureProc();
        await this.connect();
        this.setLink('connected', '');
        await new Promise((res) => { this.sock.once('close', res); });
        if (this.running) throw new Error(this.closeReason || 'rtl_tcp hat die Verbindung geschlossen');
      } catch (e) {
        if (!this.running) break;
        this.setLink('error', e.message); this.log('SDR: ' + e.message);
      }
      this.connected = false; this.viewOk = false; this.lo = 0;
      try { this.sock && this.sock.destroy(); } catch {}
      this.sock = null;
      if (!this.running) break;
      await new Promise(r => { this.retryT = setTimeout(r, 3000); });
    }
  }
  connect() {
    return new Promise((resolve, reject) => {
      const s = net.connect({ host: this.o.host, port: this.o.port }); this.sock = s;
      let hdr = Buffer.alloc(0), got = false;
      const to = setTimeout(() => { s.destroy(); reject(new Error(`rtl_tcp unter ${this.o.host}:${this.o.port} nicht erreichbar`)); }, 3000);
      s.on('error', (e) => { clearTimeout(to); this.closeReason = e.message; if (!got) reject(e); });
      s.on('data', (d) => {
        if (!got) {
          hdr = Buffer.concat([hdr, d]); if (hdr.length < 12) return;
          clearTimeout(to);
          if (hdr.toString('latin1', 0, 4) !== 'RTL0') { s.destroy(); return reject(new Error('Kein rtl_tcp-Server (Kennung fehlt)')); }
          const tt = hdr.readInt32BE(4); this.tuner = TUNERS[tt] || 'Tuner ' + tt;
          got = true; this.connected = true;
          this.cmd(0x02, this.o.rate);
          if (this.o.ppm) this.cmd(0x05, this.o.ppm >>> 0);
          this.applyGain();
          this.directSent = -1; this.lo = 0; this.applied = 0;
          this.applyReq();
          resolve();
          d = hdr.subarray(12); if (!d.length) return;
        }
        this.onData(d);
      });
    });
  }
  cmd(c, p) { if (!this.sock) return; const b = Buffer.alloc(5); b[0] = c; b.writeUInt32BE(p >>> 0, 1); this.sock.write(b); }
  applyGain() {
    this.cmd(0x08, 0);   // RTL-AGC immer aus: sie würde den Pegel verändern und jede Eichung hinfällig machen
    if (this.o.gain < 0) this.cmd(0x03, 0); else { this.cmd(0x03, 1); this.cmd(0x04, Math.round(this.o.gain)); }
  }
  // Verstärkung live ändern (Zehntel dB, -1 = automatisch)
  setGain(tenths) {
    if (tenths !== undefined) this.o.gain = tenths < 0 ? -1 : +tenths;
    if (this.connected) this.applyGain();
    this.emit('status', this.status());
  }
  tuneLo(lo) {
    const direct = this.o.direct && !this.o.upconv && lo < 24000000;
    const ds = direct ? 2 : 0;
    if (ds !== this.directSent) { this.cmd(0x09, ds); this.directSent = ds; if (direct !== this.directActive) { this.directActive = direct; this.emit('status', this.status()); } }
    this.cmd(0x01, Math.max(0, Math.min(0xffffffff, lo + this.o.upconv)));
    this.lo = lo; this.discard = Math.floor(this.o.rate / 8);   // ~125 ms alte Daten verwerfen
  }
  neededLo(c, span, force) {
    const fsr = this.o.rate, usable = 0.42 * fsr, guard = Math.max(span * 0.05, 2000), avoidDc = span + guard <= usable;
    const off = c - this.lo;
    if (!force && this.lo > 0) {
      const inside = Math.abs(off) + span / 2 <= (avoidDc ? usable : 0.47 * fsr);
      const dcOk = !avoidDc || Math.abs(off) >= span / 2 + guard;
      if (inside && dcOk) return -1;
    }
    const o = avoidDc ? (guard + usable) / 2 : Math.max(0, 0.45 * fsr - span / 2);
    return Math.max(0, Math.round(c - o));
  }
  applyReq() {
    const r = this.req; if (!(r.center > 0)) return;
    if (r.gen === this.applied) return;
    if (!this.viewOk || r.span !== this.view.reqSpan) { this.view.setup(this.o.rate, r.center, r.span); this.view.reqSpan = r.span; this.viewOk = true; this.avg = null; }
    const lo = this.neededLo(r.center, this.view.span, this.lo === 0);
    if (lo >= 0) { this.tuneLo(lo); this.view.restart(); }
    this.view.setNco(r.center, this.lo);
    this.applied = r.gen;
  }
  onData(d) {
    if (!this.viewOk || !this.lo) return;
    if (this.clip !== undefined && !this.discard) for (let i = 0; i < d.length; i++) if (d[i] === 0 || d[i] === 255) this.clip++;   // nur beim Eichen: Übersteuerung zählen
    let off = 0; const n = d.length;
    const cnt = Math.floor((n + (this.pend >= 0 ? 1 : 0)) / 2);
    if (!this.I || this.I.length < cnt + 1) { this.I = new Float32Array(cnt + 1024); this.Q = new Float32Array(cnt + 1024); }
    const I = this.I, Q = this.Q, inv = this.o.invert ? -1 : 1;
    let k = 0, dcI = this.dcI, dcQ = this.dcQ;
    const take = (bi, bq) => {
      if (this.discard > 0) { this.discard--; return; }
      let i = (bi - 127.4) / 128, q = inv * (bq - 127.4) / 128;
      dcI += (i - dcI) * 0.0002; dcQ += (q - dcQ) * 0.0002;
      I[k] = i - dcI; Q[k] = q - dcQ; k++;
    };
    if (this.pend >= 0) { take(this.pend, d[0]); this.pend = -1; off = 1; }
    for (; off + 1 < n; off += 2) take(d[off], d[off + 1]);
    if (off < n) this.pend = d[off];
    this.dcI = dcI; this.dcQ = dcQ;
    if (!k) return;
    this.view.process(I, Q, k, (row) => { if (!this.freeze) this.emit('row', row, this.view.center, this.view.span); });
  }
}

RtlPan.R820_GAINS = R820_GAINS;
module.exports = RtlPan;
