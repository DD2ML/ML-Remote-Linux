'use strict';
// Digitale Sprache RADE V2 (FreeDV) an einem Radio. Modem und Sprachcodec laufen im Hilfsprogramm mlr-rade (native/rade), das nur
// läuft, solange RADE eingeschaltet ist. Gesendet wird immer im oberen Seitenband: USB, beim Flex DIGU (dort ohne Mikrofonklang und Prozessor).
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const cfgMod = require('./config'), auth = require('./auth');
const { FreedvReporter } = require('./freedvrep');
const { Limiter } = require('../public/level');
const RATE = 12000, BLK = 480, WIDTH = 2700, DONE = 'RADE fertig';
const JITTER = 0.1;          // s: Mikrofonton sammeln, bevor der Durchgang beginnt
const LEAD = 0.12;           // s: Stille vor dem Signal, zugleich Vorrat in der Soundkarte
const TAIL = 300;            // ms: Vorgabe für den Nachlauf (gleicher Wert wie bei RTTY im Geräte-Setup)
const BIN = path.join(__dirname, '..', 'native', 'rade', 'mlr-rade');
const now = () => Number(process.hrtime.bigint()) / 1e9;
const s16 = (f) => { const b = Buffer.allocUnsafe(f.length * 2); for (let i = 0; i < f.length; i++) { const v = Math.round(f[i] * 32767); b.writeInt16LE(v > 32767 ? 32767 : v < -32768 ? -32768 : v, i * 2); } return b; };
const f32 = (b) => { const f = new Float32Array(b.length >> 1); for (let i = 0; i < f.length; i++) f[i] = b.readInt16LE(i * 2) / 32768; return f; };
// Warteschlange für Tonwerte
class Fifo {
  constructor() { this.l = []; this.n = 0; }
  push(f) { if (f.length) { this.l.push(f); this.n += f.length; } }
  take(n) { const o = new Float32Array(n); let p = 0; while (p < n && this.l.length) { const a = this.l[0], k = Math.min(a.length, n - p); o.set(a.subarray(0, k), p); p += k; if (k === a.length) this.l.shift(); else this.l[0] = a.subarray(k); } this.n -= p; return o; }
  drop(n) { this.take(Math.min(n, this.n)); }
  clear() { this.l = []; this.n = 0; }
}
class Rade {
  constructor(rig) {
    this.rig = rig; this.on_ = false; this.ctl = null; this.job = null; this.rx = new Fifo(); this.clearRx(); this.skip = 0;
    const all = cfgMod.readJson('rade.json', {}); this.quiet = !!(Object.hasOwn(all, rig.id) && all[rig.id].quiet);
    this.rep = new FreedvReporter(() => this.push(), (t) => rig.log(t)); this.repOn = false;
  }
  mode() { return this.rig.dev.type === 'flex' ? 'DIGU' : 'USB'; }
  clearRx() { this.rx.clear(); this.play = false; this.g = 0; this.st = { sync: 0, snr: 0, foff: 0, mis: 0 }; }
  status() {
    return { t: 'rade', on: this.on_, mode: this.mode(), quiet: this.quiet, sending: !!this.job, user: this.ctl ? this.ctl.user.name : '', call: this.call || '', rep: { on: this.repOn, state: this.rep.state, why: this.rep.why }, ...this.st };
  }
  push() { this.sentAt = Date.now(); this.rig.broadcast(this.status()); }

  // ---------- Hilfsprogramm ----------
  open() {
    if (!fs.existsSync(BIN)) throw new Error('RADE-Hilfsprogramm fehlt: ' + BIN);
    const p = this.p = spawn(BIN, [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }); let b = Buffer.alloc(0); this.skip = 0;
    p.stdin.on('error', () => {});
    p.stdout.on('data', (d) => {
      if (this.p !== p) return; b = b.length ? Buffer.concat([b, d]) : d;
      while (b.length >= 5) { const n = b.readUInt32LE(1); if (b.length < 5 + n) break; const k = b[0], x = b.subarray(5, 5 + n); b = b.subarray(5 + n); try { this.got(String.fromCharCode(k), x); } catch (e) { this.rig.log('RADE: ' + e.message); } if (this.p !== p) return; }
    });
    const lost = (why) => { if (this.p !== p) return; this.p = null; this.rig.broadcast({ t: 'notice', level: 'error', text: `${this.rig.dev.name}: RADE beendet – ${why}` }); this.stop(why); };
    p.on('error', (e) => lost('Hilfsprogramm: ' + e.message)); p.on('exit', (c) => lost(`Hilfsprogramm beendet (${c})`));
  }
  close() { const p = this.p; this.p = null; if (!p) return; try { this.tell(p, 'Q'); p.stdin.end(); } catch {} const t = setTimeout(() => { try { p.kill(); } catch {} }, 2000); p.once('exit', () => clearTimeout(t)); }
  tell(p, k, d) { if (!p || !p.stdin.writable) return; const h = Buffer.alloc(5); h[0] = k.charCodeAt(0); h.writeUInt32LE(d ? d.length : 0, 1); p.stdin.write(d ? Buffer.concat([h, d]) : h); }
  got(k, d) {
    switch (k) {
      case 'S': if (!this.rig.tx) this.rx.push(f32(d)); return;
      case 'M': if (!this.skip && this.job) this.modem(this.job, f32(d)); return;
      case 'F': if (this.skip) { this.skip--; return; } if (this.job) this.job.endAt = this.job.out + (this.job.sent / RATE) + this.job.tail; return;
      case 'C': { const c = d.toString('latin1'); if (c !== this.call) this.rig.log(`RADE: Rufzeichen ${c} empfangen`); this.call = c; return this.push(); }
      case 'I': {
        const v = d.toString('latin1').split(' ').map(Number), was = this.st, s = this.st = { sync: v[0], snr: Math.round(v[1]), foff: Math.round(v[2]), mis: v[3] };
        if (s.sync && !was.sync && Date.now() - (this.lostAt || 0) > 3000) this.call = '';   // neue Station
        if (!s.sync && was.sync) this.lostAt = Date.now();
        if (s.sync !== was.sync || s.mis !== was.mis || (s.sync && Date.now() - (this.sentAt || 0) > 400)) this.push();
      }
    }
  }

  // ---------- FreeDV Reporter ----------
  // Gemeldet wird, wer das Radio bedient, mit dem Rufzeichen, das auch gesendet wird – nur wenn dieser Benutzer den Schalter eingeschaltet hat
  repUser() { const n = this.rig.controller; return n || (this.ctl && this.rig.clients().some(c => c.user.name === this.ctl.user.name) ? this.ctl.user.name : ''); }
  repSync() {
    const rig = this.rig, n = this.on_ ? this.repUser() : '', t = Date.now();
    if (n !== this.repName || t - (this.repAt || 0) > 2000) { this.repAt = t; this.repName = n; const all = cfgMod.readJson('freedvreporter.json', {}), on = !!n && Object.hasOwn(all, n) && all[n] === true, u = on ? auth.getUser(n) : null; this.repId = u ? [u.call || rig.cfg.station.callsign, u.locator || rig.cfg.station.locator].map(x => String(x || '').toUpperCase().trim()) : null; if (on !== this.repOn) { this.repOn = on; this.push(); } }
    if (!this.repId) { if (this.rep.id) this.rep.stop(); return; }
    this.rep.start(...this.repId); const r = rig.radio, a = r && r.state.connected ? r.active() : null; this.rep.update(a ? a.freq : 0, !!this.job);
  }

  // ---------- Ein/Aus ----------
  applyMode() {
    const r = this.rig.radio, m = this.mode(); if (!(r.state.modes || []).includes(m)) throw new Error(`${m} gibt es bei diesem Radio nicht`);
    this.grace = Date.now() + 2500; const flex = this.rig.dev.type === 'flex'; r.setMode(m); if (r.setFilterWidth) r.setFilterWidth(WIDTH, flex ? undefined : m);
  }
  async start(c) {
    const rig = this.rig, r = rig.radio; rig.requireControl(c); if (!r || !rig.running || !r.state.connected) throw new Error('Radio nicht verbunden');
    if (rig.tx) throw new Error('Es wird bereits gesendet'); if (this.on_) return;
    if (rig.ftx.on_) rig.ftx.stop('RADE gestartet'); if (rig.rtty.on_) rig.rtty.stop('RADE gestartet'); rig.vp.cancel();
    await rig.endSplit('in RADE gibt es kein Split'); this.applyMode(); this.open(); this.ctl = c; this.on_ = true; this.call = ''; this.clearRx(); const a = r.active(); this.band = rig.bandOf(a ? a.freq : 0); this.bandAt = 0; this.useDax = false;
    if (r.ftxStart) this.useDax = await r.ftxStart().catch(() => false);
    if (!this.on_ || rig.radio !== r) return;
    this.attach(); clearInterval(this.iv); this.iv = setInterval(() => this.watch(), 200);
    rig.log(`RADE V2 gestartet von ${c.user.name} (${this.mode()}${this.useDax ? ', DAX-Audio' : ''})`); this.repSync(); this.push(); rig.pushRadios();
  }
  stop(reason) {
    if (!this.on_) return; const rig = this.rig, r = rig.radio;
    if (this.job) rig.unkey(reason || 'RADE aus');
    this.on_ = false; clearInterval(this.iv); this.detach(); this.close(); this.clearRx(); this.call = ''; this.repSync();
    try { if (r && r.ftxStop) r.ftxStop(); } catch {}
    rig.log('RADE beendet' + (reason ? ` (${reason})` : '')); this.push(); rig.pushRadios();
  }
  reconnected() {
    if (!this.on_) return; clearTimeout(this.recT);
    this.recT = setTimeout(async () => { const r = this.rig.radio; if (!this.on_ || !r || !r.state.connected) return; try { this.applyMode(); } catch {} if (r.ftxStart) this.useDax = await r.ftxStart().catch(() => false); if (this.on_ && r === this.rig.radio) this.attach(); }, 1500);
  }
  // Nach einem Bandwechsel wieder USB einstellen (auch auf 160, 80 und 40 m); wird die Betriebsart am Radio geändert, endet RADE
  watch() {
    const rig = this.rig, r = rig.radio, a = r && r.state.connected ? r.active() : null; if (rig.clients().length) this.alone = 0; else if (!this.alone) this.alone = Date.now(); else if (Date.now() - this.alone > 60000) return this.stop('niemand hört zu');
    this.repSync();
    if (!a || rig.tx) return;
    const b = rig.bandOf(a.freq); if (b !== this.band) { this.band = b; this.bandAt = Date.now(); }
    if (a.mode === this.mode() || Date.now() < this.grace) return;
    if (Date.now() - this.bandAt < 4000) { this.bandAt = 0; try { return this.applyMode(); } catch {} }
    this.stop(`Betriebsart am Radio auf ${a.mode} geändert`);
  }

  // ---------- Empfang ----------
  attach() { this.detach(); this.radio = this.rig.radio; this.ev = this.useDax ? 'ftxaudio' : 'audio'; this.cb = (f) => this.feed(f); this.radio.on(this.ev, this.cb); }
  detach() { if (this.cb && this.radio) this.radio.off(this.ev, this.cb); this.cb = null; }
  feed(f) {
    if (this.rig.tx) { this.wasTx = true; return; }
    if (this.wasTx) { this.wasTx = false; this.tell(this.p, 'Z'); this.clearRx(); this.push(); }
    this.tell(this.p, 'R', s16(f));
  }
  // Ton für die Hörer, im Takt des Empfangstons: dekodierte Sprache, sonst je nach Einstellung Rauschen oder Stille.
  // Sprache kommt in Blöcken zu 40 ms, deshalb beginnt die Wiedergabe mit 100 ms Vorrat.
  mix(f) {
    const n = f.length, o = new Float32Array(n); if (this.rig.tx) return o;
    if (!this.play && this.rx.n >= RATE * 0.1) this.play = true;
    if (this.play && this.rx.n < n && !this.st.sync) { this.play = false; }
    if (this.rx.n > RATE) this.rx.drop(this.rx.n - RATE * 0.2);
    const v = this.play || (this.rx.n && !this.st.sync) ? this.rx.take(n) : null, to = this.play ? 0 : this.quiet ? 0 : 1;   // g = Anteil des Rauschens, weich überblendet
    for (let i = 0; i < n; i++) { this.g += (to - this.g) * 0.004; o[i] = f[i] * this.g + (v ? v[i] : 0); }
    return o;
  }

  // ---------- Senden ----------
  begin(c) {
    const j = this.job = { user: c.user.name, q: new Fifo(), t0: 0, fed: 0, sent: 0, out: 0, tail: (Number.isFinite(this.rig.dev.rttyTail) ? Math.max(0, Math.min(1000, this.rig.dev.rttyTail)) : TAIL) / 1000, lim: this.lim || (this.lim = new Limiter(1)), at: now() };
    j.lim.reset(); this.rig.tx.rade = j; this.tell(this.p, 'B', Buffer.from(String(c.user.call || this.rig.cfg.station.callsign || '').toUpperCase().replace(/[^A-Z0-9/]/g, '').slice(0, 32)));
    j.iv = setInterval(() => this.tick(j), 10); this.repSync(); this.push();
  }
  mic(f) { const j = this.job; if (!j || j.ending) return; if (!j.t0) j.t0 = now() + JITTER; j.q.push(f); if (j.q.n > RATE * 0.4) j.q.drop(j.q.n - Math.round(RATE * JITTER)); }
  // Mikrofonton nach der Uhr in Blöcken zu 40 ms ans Modem geben. Fehlt Ton, wird Stille ergänzt: Das Sendesignal darf keine Lücke haben.
  tick(j) {
    const rig = this.rig; if (this.job !== j || !rig.tx || rig.tx.rade !== j) return clearInterval(j.iv);
    const t = now(); if (!j.t0 && t - j.at > 0.6) j.t0 = t;
    if (j.ending) { rig.tx.lastBeat = Date.now(); if (j.endAt && t >= j.endAt || t - j.ending > 3) { clearInterval(j.iv); if (rig.radio.txFlush) rig.radio.txFlush(); rig.unkey(DONE); if (typeof j.again === 'function') try { j.again(); } catch (e) { rig.log('RADE: ' + e.message); } else if (j.again) { const c = rig.clients().find(x => x.user.name === j.user); if (c) rig.key(c, 'voice'); } } return; }
    while (j.t0 && t >= j.t0 + j.fed / RATE) { this.tell(this.p, 'T', s16(j.q.take(BLK))); j.fed += BLK; }
  }
  modem(j, m) {
    const r = this.rig.radio, a = 2 * 0.97 * 0.94 * this.rig.ftx.level / 100; j.lim.max = 0.94 * this.rig.ftx.level / 100;
    if (!j.out) { j.out = now(); const z = new Float32Array(Math.round(LEAD * RATE)); r.txAudio(z); j.sent = z.length; }
    for (let i = 0; i < m.length; i++) m[i] *= a; r.txAudio(j.lim.process(m)); j.sent += m.length;
  }
  // PTT losgelassen: Rest und Schlussblock noch senden, dann erst auf Empfang
  finish() { const j = this.job; if (!j || j.ending) return; j.ending = now(); while (j.q.n) this.tell(this.p, 'T', s16(j.q.take(Math.min(BLK, j.q.n)))); this.tell(this.p, 'E'); }
  // vom Radio-Modul nach jedem Sendeende gerufen
  ended(j) { clearInterval(j.iv); if (this.job !== j) return; this.job = null; if (!j.endAt) { this.skip++; if (!j.ending) this.tell(this.p, 'E'); } this.wasTx = true; this.repSync(); this.push(); }
  async command(c, m) {
    this.rig.requireControl(c);
    switch (m.action) {
      case 'start': return this.start(c);
      case 'stop': return this.stop('');
      case 'set': if (m.quiet !== undefined) { this.quiet = !!m.quiet; try { const all = cfgMod.readJson('rade.json', {}); all[this.rig.id] = { quiet: this.quiet }; cfgMod.writeJson('rade.json', all); } catch (e) { this.rig.log('RADE speichern: ' + e.message); } this.push(); }
        if (m.reporter !== undefined) { const all = cfgMod.readJson('freedvreporter.json', {}); all[c.user.name] = !!m.reporter; cfgMod.writeJson('freedvreporter.json', all); this.rep.stop(); this.repAt = 0; this.repSync(); this.push(); }
    }
  }
}
module.exports = { Rade, DONE };
