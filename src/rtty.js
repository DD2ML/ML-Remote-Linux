'use strict';
const { nativeRequire } = require('./native');
// RTTY-Empfänger (45,45 Bd, 170 Hz): je Ton ein angepasstes Filter (Integration über ein Bit), Amplitude und Rauschen je Ton laufend geschätzt,
// daraus die Wahrscheinlichkeit je Bit. Die Zeichen findet eine Folgensuche über Start-, Daten- und Stoppbits (statt eines festen Startbit-Triggers).
const RATE = 12000, DEC = 8, FS = RATE / DEC, BAUD = 45.45, BIT = 33;   // 33 Schritte je Bit bei 1500 Hz
const LTRS = '\0E\nA SIU\rDRJNFCKTZLWHYPQOBG\x0eMXV\x0f', FIGS = "\x003\n- \x0787\r$4',!:(5\")2#6019?&\x0e./;\x0f";
const lnI0 = (x) => { if (x > 12) return x - 0.5 * Math.log(6.2832 * x) + 0.125 / x; const y = x * x / 4; let s = 1, t = 1; for (let k = 1; k < 40; k++) { t *= y / (k * k); s += t; if (t < 1e-9 * s) break; } return Math.log(s); };
const LT = new Float64Array(4097); for (let i = 0; i <= 4096; i++) LT[i] = lnI0(i / 64);
const li = (x) => { if (x >= 64) return x - 0.5 * Math.log(6.2832 * x) + 0.125 / x; const y = x * 64, k = y | 0; return LT[k] + (LT[k + 1] - LT[k]) * (y - k); };
const TAPS = (() => { const n = 51, m = 25, a = 2 * Math.PI * 130 / FS, h = []; for (let i = 0; i < n; i++) { const t = i - m; h.push((t ? Math.sin(a * t) / (Math.PI * t) : a / Math.PI) * (0.42 + 0.5 * Math.cos(Math.PI * t / m) + 0.08 * Math.cos(2 * Math.PI * t / m))); } const g = h.reduce((x, y) => x + y, 0); return h.map(v => v / g); })();
const BUF = 12288;                       // Ringgröße in Schritten (8 s)
class RttyDecoder {
  constructor(o = {}) { this.mark = o.mark || 2125; this.shift = o.shift === undefined ? 170 : o.shift; this.usos = o.usos !== false; this.onChar = o.onChar || (() => {}); this.reset(); }
  // Neu beginnen (Start, nach eigener Aussendung)
  reset() {
    this.phC = 0; this.phT = 0; this.aI = 0; this.aQ = 0; this.fp = 0; this.fI = new Float64Array(TAPS.length); this.fQ = new Float64Array(TAPS.length); this.k = 0; this.n = 0;
    this.rI = [0, 1].map(() => new Float64Array(BUF)); this.rQ = [0, 1].map(() => new Float64Array(BUF)); this.sum = [0, 0, 0, 0]; this.pw = [0, 1].map(() => new Float64Array(BUF));
    this.noise = 0; this.nq = 0; this.on = [0, 0]; this.dead = false; this.gh = new Float64Array(44); this.gx = 0.3; for (let g = 10; g < 38; g++) this.gh[g] = 0.7 * (g >= 12 && g <= 18 ? 0.09 : g >= 31 && g <= 35 ? 0.03 : 0.01); this.gc = new Float64Array(44); this.gapCost(); this.start = 0; this.figs = false; this.nextRun = 450; this.level = 0; this.prevGap = 0;
  }
  // Kosten je Abstand Stoppbit -> Startbit, gelernt aus den letzten Zeichen (Stationen senden mit festem Schritt)
  gapCost() { const h = this.gh; for (let g = 0; g < 44; g++) { let p = 0.0005; for (let d = -2; d <= 2; d++) if (h[g + d]) p += h[g + d] * [0.4, 0.24, 0.06][Math.abs(d)]; this.gc[g] = -Math.log(p); } this.pI = -Math.log(Math.max(0.02, Math.min(0.5, this.gx + 0.02))) ; }
  setTones(mark, shift) { if (mark !== this.mark || shift !== this.shift) { this.mark = mark; this.shift = shift; } }
  // Auf die Mitte zwischen Mark und Space mischen, auf 1500 Hz herabsetzen, Bandfilter ±130 Hz gegen Nachbarsignale, dann beide Töne trennen
  feed(x) {
    const w = 2 * Math.PI * (this.mark + this.shift / 2) / RATE, cw = Math.cos(w), sw = Math.sin(w); let c = Math.cos(this.phC), s = Math.sin(this.phC), I = this.aI, Q = this.aQ;
    for (let i = 0; i < x.length; i++) {
      I += x[i] * c; Q -= x[i] * s; const t = c * cw - s * sw; s = s * cw + c * sw; c = t;
      if (++this.k === DEC) {
        this.k = 0; const l = TAPS.length, p = this.fp = (this.fp + 1) % l; this.fI[p] = I; this.fQ[p] = Q; I = Q = 0;
        let a = 0, b = 0; for (let q = 0; q < l; q++) { const z = p - q < 0 ? p - q + l : p - q; a += TAPS[q] * this.fI[z]; b += TAPS[q] * this.fQ[z]; }
        // Mark liegt um den halben Shift unter, Space über der Mitte
        const ph = this.phT, ct = Math.cos(ph), st = Math.sin(ph); this.phT = (ph + Math.PI * this.shift / FS) % (2 * Math.PI);
        this.step([a * ct - b * st, a * st + b * ct, a * ct + b * st, b * ct - a * st]);
      }
    }
    this.phC = Math.atan2(s, c); this.aI = I; this.aQ = Q;
  }
  step(a) {
    const n = this.n, j = n % BUF, o = (n - BIT + BUF * 2) % BUF, q = this.sum;
    for (let c = 0; c < 2; c++) {
      const I = this.rI[c], Q = this.rQ[c];
      if (n >= BIT) { q[2 * c] -= I[o]; q[2 * c + 1] -= Q[o]; }
      I[j] = a[2 * c]; Q[j] = a[2 * c + 1]; q[2 * c] += I[j]; q[2 * c + 1] += Q[j];
      this.pw[c][j] = q[2 * c] * q[2 * c] + q[2 * c + 1] * q[2 * c + 1];   // Energie des Bits, das hier endet
    }
    if (++this.n >= this.nextRun) { this.nextRun = this.n + 150; this.run(); }
  }
  // Auswertung alle 100 ms: Abschnitt ab der letzten festen Zeichengrenze (plus Vorlauf für die Schätzung)
  run() {
    const T = RttyDecoder, now = this.n, PRE = 1500, from = Math.max(BIT, this.start - PRE, now - BUF + 64), L = now - from; if (L < 400) return;
    const P0 = new Float64Array(L), P1 = new Float64Array(L); let e0 = 0, e1 = 0;
    for (let i = 0; i < L; i++) { const j = (from + i) % BUF; e0 += P0[i] = this.pw[0][j]; e1 += P1[i] = this.pw[1][j]; }
    let N = Math.max(this.noise, 1e-12) > 1e-12 ? this.noise : Math.max(1e-12, Math.min(e0, e1) / L / 2);
    const lam = new Float64Array(L), W = RttyDecoder.W;
    const cw = [0, 1, 2, 3].map(() => new Float64Array(L + 1));
    // Fehlt ein Ton über längere Zeit (nur Mark oder nur Space), zählt je Ton die eigene Amplitude, sonst stützen sich beide gegenseitig
    const u = Math.max(0.01, this.on[0] / (this.noise || 1) - 1.5), w = Math.max(0.01, this.on[1] / (this.noise || 1) - 1.5), rt = Math.abs(Math.log(u / w)); if (this.nq > 100) this.dead = rt > (this.dead ? T.R0 : T.R1); const dead = this.dead;
    for (let it = 0; it < 4; it++) {
      let nz = 0, nw = 0;
      for (let i = 0; i < L; i++) {
        let p; if (!it) { const r = Math.sqrt(P0[i]) - Math.sqrt(P1[i]), s = Math.sqrt(P0[i] + P1[i]) + 1e-12; p = 1 / (1 + Math.exp(-6 * r / s)); } else p = 1 / (1 + Math.exp(-lam[i]));
        const wm = p * p * p, ws = (1 - p) ** 3;
        cw[0][i + 1] = cw[0][i] + wm; cw[1][i + 1] = cw[1][i] + wm * P0[i]; cw[2][i + 1] = cw[2][i] + ws; cw[3][i + 1] = cw[3][i] + ws * P1[i];
        nz += wm * P1[i] + ws * P0[i]; nw += wm + ws;
      }
      const Ne = Math.max(1e-12, nz / Math.max(1, nw)); if (this.nq > 30) N = Math.max(1e-12, this.noise); else N = Ne * 0.7;
      // Pegelsprung (AGC, Vorverstärker, Stille): Schätzung passt nicht mehr, neu ansetzen
      if (it < 2 && this.nq > 30 && (N > 6 * Ne || N < Ne / 25)) { N = this.noise = Ne * 0.7; this.nq = 0; }
      const gm = cw[1][L] / (cw[0][L] + 1e-9), gs = cw[3][L] / (cw[2][L] + 1e-9), K = RttyDecoder.K, gg = (gm + gs) / 2, rm = dead ? gm / gg : 1, rs = dead ? gs / gg : 1;   // langsamer Mittelwert als Vorwissen
      for (let i = 0; i < L; i++) {
        const lo = Math.max(0, i - W), hi = Math.min(L, i + W + 1);
        const a0 = cw[1][hi] - cw[1][lo] + K * gm, w0 = cw[0][hi] - cw[0][lo] + K, b0 = cw[3][hi] - cw[3][lo] + K * gs, w1 = cw[2][hi] - cw[2][lo] + K, KC = RttyDecoder.KC, c = (a0 + b0) / (w0 + w1), m = (a0 + KC * c * rm) / (w0 + KC), s = (b0 + KC * c * rs) / (w1 + KC);
        const A = Math.max(m - N, 0.05 * N), B = Math.max(s - N, 0.05 * N);
        lam[i] = li(2 * Math.sqrt(A * P0[i]) / N) - A / N - li(2 * Math.sqrt(B * P1[i]) / N) + B / N;
      }
    }
    this.search(from, L, lam, now);
    let am = 0; const q = Math.min(L, 300); for (let i = L - q; i < L; i++) am += Math.max(P0[i], P1[i]); this.level = Math.max(0.1, am / q / N - 1);   // Signal je Bit gegen Rauschen
  }
  search(from, L, lam, now) {
    const s0 = this.start - from > 0 ? this.start - from : BIT, C = new Float64Array(L + 1); // C = Summe der Ruhelage (Mark) je Schritt, bezogen auf die Schrittmitte des Bitfilters
    const at = (i) => lam[i < 0 ? 0 : i >= L ? L - 1 : i], H = 16;
    for (let i = 0; i < L; i++) C[i + 1] = C[i] + at(i + H) / 2 / BIT;
    // I[i] = bester Wert, zur Zeit i in Ruhe; E[i] = Zeichen (mit 1 Stoppbit) endet bei i; Zeichen dauert 7 Bit
    const I = new Float64Array(L + 1).fill(-1e18), E = new Float64Array(L + 1).fill(-1e18), bI = new Int32Array(L + 1).fill(-1), bS = new Int32Array(L + 1).fill(-1), D = 7 * BIT, T = RttyDecoder;
    const S = new Float64Array(L + 1).fill(-1e18), bG = new Int32Array(L + 1).fill(-1);
    I[s0] = 0; if (this.lastEnd !== undefined && this.lastEnd >= from) { E[this.lastEnd - from] = 0; I[s0] = -1e18; }
    const i0 = Math.min(s0, this.lastEnd !== undefined && this.lastEnd >= from ? this.lastEnd - from : s0);
    for (let i = i0; i <= L; i++) {
      if (i > i0) {
        const a = I[i - 1] + C[i] - C[i - 1], b = E[i - 1] + C[i] - C[i - 1] - this.pI; if (a >= b) { if (a > I[i]) { I[i] = a; bI[i] = -1; } } else if (b > I[i]) { I[i] = b; bI[i] = i - 1; }
      }
      // Beginn eines Zeichens bei i: aus der Ruhe oder mit üblichem Stoppschritt direkt nach dem vorigen
      let best = I[i] - T.pStart, bg = -1;
      for (let g = 4; g < 42; g++) { if (i - g < i0) break; const v = E[i - g] + C[i] - C[i - g] - this.gc[g]; if (v > best) { best = v; bg = i - g; } }
      S[i] = best; bG[i] = bg;
      const e = i + D; if (e > L || best < -1e17) continue;
      let m = -at(i + BIT - 1) / 2; for (let k = 1; k <= 5; k++) m += Math.abs(at(i + BIT * (k + 1) - 1)) / 2; m += at(i + BIT * 7 - 1) / 2;
      const v = best + m - 3.47; if (v > E[e]) { E[e] = v; bS[e] = i; }
    }
    // Rückverfolgung vom besten Ende; Zeichen in der Endphase zählen nicht als Ende (angefangene Zeichen: bester Stand in S)
    let bi = L, bv = -1e18, st = 'I'; for (let i = L; i > Math.max(i0, L - D); i--) { if (E[i] + C[L] - C[i] * 1 > bv && i === L) { bv = E[i]; bi = i; st = 'E'; } }
    if (I[L] > bv) { bv = I[L]; st = 'I'; bi = L; }
    for (let i = Math.max(i0, L - D + 1); i < L; i++) {   // Zeichen läuft noch: bekannte Bits werten
      if (S[i] < -1e17) continue; let m = 0; const nb = Math.floor((L - i) / BIT); if (nb < 1) continue; m -= at(i + BIT - 1) / 2; for (let k = 1; k < nb; k++) m += (k <= 5 ? Math.abs(at(i + BIT * (k + 1) - 1)) : at(i + BIT * 7 - 1)) / 2;
      const v = S[i] + m - 3.47 * Math.min(1, (nb - 1) / 5); if (v > bv) { bv = v; bi = i; st = 'S'; }
    }
    const chars = []; let i = bi;
    for (let guard = 0; guard < 2000; guard++) {
      if (st === 'S') { if (bG[i] >= 0) { i = bG[i]; st = 'E'; } else st = 'I'; }
      else if (st === 'I') { while (i > i0 && bI[i] < 0) i--; if (i <= i0) break; i = bI[i]; st = 'E'; }
      else { const s = bS[i]; if (s < 0) break; chars.push([s, i]); i = s; st = 'S'; }
    }
    chars.reverse();
    const lim = now - T.DELAY;
    for (const [s, e] of chars) {
      if (from + e > lim) break;
      let code = 0, q = 1e9; for (let k = 1; k <= 5; k++) { const v = at(s + BIT * (k + 1) - 1); if (v > 0) code |= 1 << (k - 1); q = Math.min(q, Math.abs(v)); }
      for (let k = 0; k <= 6; k++) { const i = s + BIT * (k + 1) - 1, j = (from + i) % BUF, v = k === 0 ? -1 : k === 6 ? 1 : at(i), pa = this.pw[0][j], pb = this.pw[1][j], nn = v > 0 ? Math.max(0, pb - 0.0045 * pa) : Math.max(0, pa - 0.0045 * pb); this.nq++; const c = v > 0 ? 0 : 1, gn = Math.max(1 / this.nq, T.ND); this.on[c] += ((v > 0 ? pa : pb) - this.on[c]) * gn; const g = Math.max(1 / this.nq, T.NA); this.noise += (nn - this.noise) * g; }
      this.noise = Math.max(this.noise, 0.003 * Math.max(this.on[0], this.on[1]));   // sehr saubere Signale: Rauschabstand auf 25 dB begrenzen
      const gap = this.lastEnd === undefined ? 99 : from + s - this.lastEnd; if (q > 1.5) { for (let g = 0; g < 44; g++) this.gh[g] *= 0.95; if (gap < 44) this.gh[gap] += 0.05; else this.gx = this.gx * 0.95 + 0.05; if (gap < 44) this.gx *= 0.95; this.gapCost(); }
      let lv = 0; for (let k = 1; k <= 5; k++) { const z = Math.min(L - 1, s + BIT * (k + 1) - 1), j = (from + z) % BUF; lv += Math.max(this.pw[0][j], this.pw[1][j]); }
      this.emit(code, 10 * Math.log10(Math.max(0.1, lv / 5 / (this.noise || 1e-12) - 1))); this.lastEnd = from + e; this.start = from + e;
    }
    if (from + L - this.start > 4500) { this.start = now - 1500; this.lastEnd = undefined; }   // lange Ruhe
  }
  emit(code, db) {
    if (code === 31) { this.figs = false; return; } if (code === 27) { this.figs = true; return; }
    const ch = (this.figs ? FIGS : LTRS)[code]; if (ch === ' ' && this.usos) this.figs = false;
    if (ch !== '\0') this.onChar(ch, db);
  }
}
RttyDecoder.W = 60; RttyDecoder.ND = 0.01; RttyDecoder.R0 = 1.2; RttyDecoder.R1 = 1.8; RttyDecoder.K = 40; RttyDecoder.NA = 0.02; RttyDecoder.KC = 200; RttyDecoder.DELAY = 300; RttyDecoder.pStart = 3;
// ---------- Sendetext in Fernschreibzeichen ----------
// Vor jeder Ziffernfolge steht BU, vor jeder Buchstabenfolge nach Ziffern ZI/BU – auch nach dem Leerzeichen, falls der Empfänger dort auf Buchstaben umschaltet
const clean = (t) => String(t || '').toUpperCase().replace(/=/g, '-').replace(/\r?\n/g, ' ').replace(/[^A-Z0-9 \-?:$!&#'()"\/.,;]/g, '').slice(0, 200);
function encode(text) {
  const o = []; let sh = null;
  for (const ch of text) {
    if (ch === ' ') { o.push(4); if (sh === 'F') sh = null; continue; }
    const l = LTRS.indexOf(ch), w = l < 0 ? 'F' : 'L', c = l < 0 ? FIGS.indexOf(ch) : l; if (c < 0) continue;
    if (sh !== w) { o.push(w === 'F' ? 27 : 31); sh = w; } o.push(c);
  }
  return o;
}

// ---------- Betrieb an einem Radio ----------
// Audio-Seitenlage wie LSB: Mark = eingestellter Ton, Space = Mark + 170 Hz. fsk = Tastung über den FSK-Port, sonst AFSK
const MODES = {
  flex: { RTTY: {}, DIGL: { lsb: true } },
  k3s: { 'FSK D': { mode: 'DATA', dt: 2, fsk: true }, 'AFSK A': { mode: 'DATA', dt: 1 } },
  ft2000: { 'RTTY-L': { fsk: true }, 'PKT-L': { lsb: true } },
  ic7300: { 'DATA-R': { lsb: true }, LSB: { lsb: true } },
  ft710: { 'DATA-R': { lsb: true }, LSB: { lsb: true } },
  demo: { DIGL: { lsb: true } }
};
const DONE = 'RTTY fertig', LEAD = 0.25, TAIL = 300, AHEAD = 0.12, FSK_BAUD = 45, now = () => Number(process.hrtime.bigint()) / 1e9;

class Rtty {
  constructor(rig) { this.rig = rig; this.on_ = false; this.ctl = null; this.level = 60; this.inv = false; this.job = null; this.out = ''; this.outL = []; this.dec = new RttyDecoder({ onChar: (ch, db) => { this.out += ch; this.outL.push(Math.round(db)); } }); }
  cfg() {
    const d = this.rig.dev, M = MODES[d.type] || MODES.demo, name = M[d.rttyMode] ? d.rttyMode : Object.keys(M)[0], x = M[name], ic = /^(ic7300|ft710)$/.test(d.type);
    return { name, mode: x.mode || name, dt: x.dt || 0, fsk: !!x.fsk, lsb: !!x.lsb, bw: Math.max(200, Math.min(3000, Math.round(+d.rttyBw) || 500)), mark: Math.max(500, Math.min(2700, Math.round(+d.rttyMark) || (ic ? 1415 : 2125))), port: String(d.fskPort || '').trim(),
      tail: (Number.isFinite(d.rttyTail) ? Math.max(0, Math.min(1000, Math.round(d.rttyTail))) : TAIL) / 1000 };   // Nachlauf in s: So lange bleibt der Sender nach dem letzten Zeichen an
  }
  // off = Abstand der Radioanzeige zur Mark-Frequenz (nur in LSB-Lagen, dort zeigt das Radio den unterdrückten Träger)
  status() { const c = this.cfg(); return { t: 'rtty', on: this.on_, name: c.name, mode: c.mode, fsk: c.fsk, off: c.lsb ? c.mark : 0, mark: c.mark, level: this.level, inv: this.inv, sending: !!this.job, user: this.ctl ? this.ctl.user.name : '', err: this.portErr || '' }; }
  push() { this.rig.broadcast(this.status()); }

  // Mode und Bandbreite aus dem Geräte-Setup
  applyMode() {
    const c = this.cfg(), r = this.rig.radio; if (!r || !this.rig.running) throw new Error('Radio nicht verbunden');
    if (c.dt && r.setRtty) r.setRtty(c.dt, c.bw);
    else { r.setMode(c.mode); if (r.rttyTones) r.rttyTones(c.mark, 170); if (r.setFilterWidth) r.setFilterWidth(c.bw, this.rig.dev.type === 'flex' ? undefined : c.mode); }
  }
  async start(c) {
    const rig = this.rig, r = rig.radio; if (!r || !rig.running || !r.state.connected) throw new Error('Radio nicht verbunden');
    if (rig.tx) throw new Error('Es wird bereits gesendet');
    if (rig.ftx.on_) rig.ftx.stop('RTTY gestartet'); if (rig.rade) rig.rade.stop('RTTY gestartet');
    if (this.on_) this.stop('neu gestartet');
    this.ctl = c; this.on_ = true; this.applyMode(); const k = this.cfg(); if (k.fsk) this.openFsk(k.port);
    this.dec.setTones(k.mark, 170); this.restartDec(); this.useDax = false;
    if (r.ftxStart) this.useDax = await r.ftxStart().catch(() => false);
    if (!this.on_ || rig.radio !== r) return;
    this.attach(); clearInterval(this.iv); this.iv = setInterval(() => this.tick(), 60);
    rig.log(`RTTY gestartet von ${c.user.name}: ${k.name}, ${k.bw} Hz, Mark ${k.mark} Hz, ${k.fsk ? 'FSK ' + (k.port || '(kein Port)') : 'AFSK'}`); this.push(); rig.pushRadios();
  }
  stop(reason) {
    if (!this.on_) return; const rig = this.rig, r = rig.radio;
    if (this.job) rig.unkey(reason || 'RTTY aus');
    this.on_ = false; clearInterval(this.iv); this.detach(); this.closeFsk();
    try { if (r.ftxStop) r.ftxStop(); } catch {} try { if (r.endRtty) r.endRtty(); } catch {}
    rig.log('RTTY beendet' + (reason ? ` (${reason})` : '')); this.push(); rig.pushRadios();
  }
  // Flex nach einem Verbindungsabbruch: DAX-Strom neu anlegen
  reconnected() {
    if (!this.on_) return; clearTimeout(this.recT);
    this.recT = setTimeout(async () => { const r = this.rig.radio; if (!this.on_ || !r || !r.ftxStart || !r.state.connected) return; this.useDax = await r.ftxStart().catch(() => false); if (this.on_ && r === this.rig.radio) { this.restartDec(); this.attach(); } }, 2600);
  }
  attach() { this.detach(); this.radio = this.rig.radio; this.ev = this.useDax ? 'ftxaudio' : 'audio'; this.cb = (f) => this.feed(f); this.radio.on(this.ev, this.cb); }
  detach() { if (this.cb && this.radio) this.radio.off(this.ev, this.cb); this.cb = null; }
  restartDec() { this.dec.reset(); this.spec = new Float32Array(2048); this.specN = 0; this.db = 0; }
  // Empfangston; während eigener Aussendungen ruht der Decoder. Invertiert: Mark und Space tauschen
  feed(f) {
    if (this.rig.tx) { this.wasTx = true; return; } if (this.wasTx) { this.wasTx = false; this.restartDec(); }
    const s = this.spec; if (f.length < s.length) { s.copyWithin(0, f.length); s.set(f, s.length - f.length); } this.dec.feed(f); this.heard = Date.now();
  }
  setInv(on) { this.inv = !!on; const m = this.cfg().mark; if (this.inv) this.dec.setTones(m + 170, -170); else this.dec.setTones(m, 170); this.restartDec(); }
  tick() {
    if (this.out) { this.rig.broadcast({ t: 'rttyRx', s: this.out, l: this.outL }); this.out = ''; this.outL = []; }
    if (this.rig.tx) return;
    // Pegel (Signal je Bit gegen Rauschen) und Spektrum ±310 Hz um die Mitte der beiden Töne für die Abstimmanzeige:
    // 125 Punkte im Abstand von 5 Hz, je ein Zeichen (Code 35 = 0 dB, 0,5 dB je Stufe)
    const lv = 10 * Math.log10(this.dec.level + 1e-3); this.db = this.db ? this.db * 0.86 + lv * 0.14 : lv;
    const mid = this.cfg().mark + 85, o = [], n = 2048, s = this.spec;
    for (let b = -62; b <= 62; b++) { const w = 2 * Math.PI * (mid + b * 5) / RATE, k = 2 * Math.cos(w); let a = 0, z = 0; for (let i = 0; i < n; i++) { const t = s[i] * HANN[i] + k * a - z; z = a; a = t; } o.push(10 * Math.log10(a * a + z * z - k * a * z + 1e-12)); }
    const floor = [...o].sort((a, b) => a - b)[30];
    this.rig.broadcast({ t: 'rttyLvl', db: Math.round(this.db * 10) / 10, sp: String.fromCharCode(...o.map(v => 35 + Math.max(0, Math.min(80, Math.round((v - floor + 5) * 2))))), quiet: Date.now() - (this.heard || 0) > 3000 });
  }

  // ---------- FSK-Port (z. B. microHAM Router): 45 Baud, 5 Datenbits, 1,5 Stoppbits. RTS liegt während der Aussendung an ----------
  openFsk(path) {
    this.closeFsk(); this.portErr = ''; if (!path) { this.portErr = 'kein FSK-Port eingestellt'; return; }
    try {
      const { SerialPort } = nativeRequire('serialport');
      const p = this.port = new SerialPort({ path, baudRate: FSK_BAUD, dataBits: 5, stopBits: 1.5, parity: 'none', autoOpen: false, hupcl: false, rtscts: false });
      const bad = (e) => { if (this.port !== p) return; this.portErr = `${path}: ${e.message}`; this.rig.log('FSK-Port ' + this.portErr); this.push(); };
      p.on('error', bad); p.open((e) => { if (e) return bad(e); if (this.port !== p) return p.close(() => {}); p.set({ rts: false, dtr: false }, () => {}); this.rig.log(`FSK-Port ${path} offen (45 Baud, 5N1,5)`); });
    } catch (e) { this.portErr = `${path}: ${e.message}`; this.rig.log('FSK-Port ' + this.portErr); }
  }
  closeFsk() { const p = this.port; this.port = null; if (!p) return; try { if (p.isOpen) p.set({ rts: false, dtr: false }, () => { try { p.close(() => {}); } catch {} }); } catch {} }

  // ---------- Senden ----------
  send(c, text) {
    const rig = this.rig, t = clean(text).trim(), k = this.cfg(); if (!t) return;
    if (!this.on_) throw new Error('RTTY ist nicht gestartet');
    rig.requireControl(c); const s = rig.txSlice(); if (!s || s.mode !== k.mode) throw new Error(`Radio steht nicht auf ${k.name}`);
    if (this.job) { if (this.job.user !== c.user.name) return; this.job.q.push(...encode(t + ' ')); if (this.job.resume) this.job.resume(); return this.echo(t); }
    if (rig.tx) throw new Error('Es wird bereits gesendet');
    if (k.fsk && !(this.port && this.port.isOpen)) throw new Error('FSK-Port nicht bereit: ' + (this.portErr || 'noch nicht offen'));
    if (!rig.key(c, 'rtty')) return;
    // Vorlauf aus BU-Zeichen, damit Sender und Gegenstation einrasten
    const j = this.job = { user: c.user.name, fsk: k.fsk, q: [31, ...(k.fsk ? [31] : []), 2, 8, ...encode(t + ' ')], t0: now(), mark: k.mark, tail: k.tail }; rig.tx.rtty = j; this.echo(t); this.push();
    if (k.fsk) this.runFsk(j); else this.runAfsk(j);
  }
  echo(t) { this.rig.broadcast({ t: 'rttyTx', s: t }); }
  alive(j) { return this.job === j && this.rig.tx && this.rig.tx.rtty === j; }
  runAfsk(j) {
    const spb = RATE / BAUD, wM = 2 * Math.PI * j.mark / RATE, wS = 2 * Math.PI * (j.mark + 170) / RATE, r = this.rig.radio; let sent = 0, ph = 0, bits = [[1, LEAD * RATE]], edge = LEAD * RATE, w = wM, endAt = 0, lvl = this.level / 100, amp = 0;
    if (r.txPacketsReset) r.txPacketsReset();
    const next = () => { bits.shift(); if (!bits.length) { if (j.q.length) { const c = j.q.shift(); bits.push([0, spb]); for (let k = 0; k < 5; k++) bits.push([c >> k & 1, spb]); bits.push([1, spb * 1.5]); } else if (!j.ending) { j.ending = true; bits.push([1, j.tail * RATE]); endAt = edge + j.tail * RATE; } else { bits.push([1, 1e9]); amp = -1; } } edge += bits[0][1]; w = bits[0][0] ? wM : wS; };
    // Neuer Text während des Nachlaufs: Ruheton beenden und weitersenden; war der Ton schon zu Ende, mit einem Zeichen Mark neu beginnen
    j.resume = () => { if (!j.ending) return; const off = endAt && sent > endAt - 120; j.ending = false; endAt = 0; if (off) amp = 0; edge = sent + (off ? 7.5 * spb : 0); bits = [[1, 0]]; w = wM; };
    j.iv = setInterval(() => {
      if (!this.alive(j)) return clearInterval(j.iv);
      const played = (now() - j.t0) * RATE, want = Math.round(played + AHEAD * RATE);
      if (want > sent && amp >= 0) {
        const b = new Float32Array(want - sent), to = this.level / 100;
        for (let i = 0; i < b.length; i++) { while (sent + i >= edge) next(); if (amp < 0) break; amp = Math.min(1, amp + 1 / 120); const e = endAt ? Math.max(0, Math.min(1, (endAt - sent - i) / 120)) : 1; ph += w; b[i] = Math.sin(ph) * amp * e * (lvl + (to - lvl) * i / b.length); }
        lvl = to; if (ph > 1e6) ph %= 2 * Math.PI; sent = want; r.txAudio(b);
      }
      if (endAt && played >= endAt) { clearInterval(j.iv); if (r.txFlush) r.txFlush(); this.rig.unkey(DONE); }
    }, 5);
  }
  // Höchstens zwei Zeichen im Voraus in den Port geben, damit ein Abbruch sofort wirkt
  runFsk(j) {
    const p = this.port, dur = 7.5 / FSK_BAUD; let sent = 0; p.set({ rts: true, dtr: false }, () => {});
    const step = () => {
      if (!this.alive(j)) return clearInterval(j.iv);
      const t = now() - j.t0, out = []; while (j.q.length && sent * dur < t + 2 * dur) { if (sent * dur < t) sent = t / dur; out.push(j.q.shift()); sent++; }
      if (out.length) p.write(Buffer.from(out));
      if (!j.q.length && t >= sent * dur + j.tail) { clearInterval(j.iv); this.rig.unkey(DONE); }
    };
    j.iv = setInterval(step, 10); step();
  }
  // vom Radio-Modul nach jedem Sendeende gerufen
  ended(j, reason) {
    clearInterval(j.iv); if (this.job === j) this.job = null; const p = this.port;
    if (j.fsk && p && p.isOpen) { if (reason !== DONE) try { p.flush(() => {}); } catch {} p.set({ rts: false, dtr: false }, () => {}); }
    this.push();
  }
  async command(c, m) {
    const rig = this.rig; rig.requireControl(c);
    switch (m.action) {
      case 'start': return this.start(c);
      case 'stop': return this.stop('');
      case 'mode': if (rig.tx) throw new Error('Nicht während des Sendens'); return this.applyMode();
      case 'send': return this.send(c, m.text);
      case 'halt': if (this.job) rig.unkey('RTTY abgebrochen'); return;
      case 'set': if (m.level !== undefined) this.level = Math.max(5, Math.min(100, Math.round(+m.level) || 60)); if (m.inv !== undefined) this.setInv(m.inv); return this.push();
    }
  }
}
const HANN = Float32Array.from({ length: 2048 }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / 2047));
module.exports = { Rtty, RttyDecoder, MODES, encode, clean, LTRS, FIGS, BAUD, RATE, DONE };
