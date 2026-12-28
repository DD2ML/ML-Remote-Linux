'use strict';
// Interlock Optibeam: Steht ein Gerät auf 12 oder 17 m, gehört ihm der Optibeam. Kein anderes Gerät darf dann auf 10/15/20 m senden,
// solange im Stack dieses Bandes eine Taste mit Optibeam aktiv ist. Zwei Geräte auf 12/17 m: wer zuerst dort war, darf senden.
// Im Zweifel (Antenna Genius nicht verbunden, keine Taste erkannt) ist gesperrt.
// Flex: eine stille Verbindung (kein Bedienclient, kein Slice) liest Slices mit und sperrt das Senden im Radio (interlock type=ANT).
const net = require('net');
const WARC = [['12 m', 24.8e6, 25.1e6], ['17 m', 18.0e6, 18.3e6]];
const STACK = [['10 m', 27.9e6, 29.8e6], ['15 m', 20.9e6, 21.55e6], ['20 m', 13.9e6, 14.45e6]];
const inOf = (list, f) => { const b = list.find(([, lo, hi]) => f >= lo && f <= hi); return b ? b[0] : ''; };
const kv = (s) => { const o = {}; for (const m of String(s).matchAll(/(\w+)=(\S*)/g)) o[m[1]] = m[2]; return o; };
const RETRY = 10000, PING = 2000, DEAD = 8000;

// Stille Verbindung zu einem Flex
class FlexWatch {
  constructor(name, ip, log) { this.name = name; this.ip = ip; this.log = log; this.slices = new Map(); this.up = false; this.want = ''; this.id = ''; this.open(); }
  open() {
    if (this.dead) return; clearTimeout(this.rt); this.buf = ''; this.seq = 1; this.cb = new Map(); this.slices.clear(); this.id = ''; this.busy = false; this.state = '';
    const s = this.sock = net.connect({ host: this.ip, port: +process.env.MLR_FLEX_PORT || 4992 }); s.setNoDelay(true); s.setTimeout(5000, () => { if (!this.up) s.destroy(); });
    s.on('data', (d) => { if (this.sock !== s) return; this.last = Date.now(); this.buf += d.toString('latin1'); let i; while ((i = this.buf.search(/[\r\n]/)) >= 0) { const l = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1); if (l) try { this.line(l); } catch (e) { this.log(`Interlock ${this.name}: ${e.message}`); } } });
    s.on('error', () => {}); s.on('close', () => { if (this.sock === s) this.lost(); });
  }
  lost() { const was = this.up; this.up = false; this.sock = null; this.slices.clear(); this.id = ''; clearInterval(this.pt); if (was) this.log(`Interlock: Beobachter-Verbindung zu ${this.name} getrennt`); if (!this.dead) { clearTimeout(this.rt); this.rt = setTimeout(() => this.open(), was ? 2000 : RETRY); } }
  cmd(text, cb) { if (!this.sock || !this.up) return; const n = this.seq++; if (cb) this.cb.set(n, cb); this.sock.write(`C${n}|${text}\n`); }
  line(l) {
    if (l[0] === 'H' && !this.up) {
      this.up = true; this.log(`Interlock: Beobachter-Verbindung zu ${this.name} (${this.ip}) steht`);
      this.cmd('client program ML-Remote-Interlock'); this.cmd('sub slice all'); this.cmd('sub tx all'); this.cmd('sub radio all'); this.cmd('keepalive enable');
      clearInterval(this.pt); this.pt = setInterval(() => { if (Date.now() - this.last > DEAD) return this.sock && this.sock.destroy(); this.cmd('ping'); }, PING); return;
    }
    let m = /^R(\d+)\|([0-9A-Fa-f]+)\|?(.*)$/.exec(l); if (m) { const f = this.cb.get(+m[1]); if (f) { this.cb.delete(+m[1]); f(parseInt(m[2], 16), m[3].trim()); } return; }
    m = /^S[0-9A-Fa-f]+\|(\S+)\s*(.*)$/.exec(l); if (!m) return;
    if (m[1] === 'slice') {
      const x = /^(\d+)\s*(.*)$/.exec(m[2]); if (!x) return; const o = kv(x[2]), i = +x[1]; if (o.in_use === '0') { this.slices.delete(i); return; }
      const s = this.slices.get(i) || { freq: 0, tx: false }; if (o.RF_frequency) s.freq = Math.round(parseFloat(o.RF_frequency) * 1e6); if (o.tx !== undefined) s.tx = o.tx === '1'; this.slices.set(i, s);
    } else if (m[1] === 'interlock') { const o = kv(m[2]); if (o.state) this.state = o.state; }
  }
  // Sperre setzen (Text) oder lösen (''). Sie besteht im Radio nur, solange sie gebraucht wird
  block(why) {
    if (!this.up || this.busy) return;
    if (!why) { if (this.id) { const id = this.id; this.id = ''; this.cmd('interlock remove ' + id, (c) => { if (c) this.log(`Interlock: Sperre in ${this.name} lösen – Fehler 0x${c.toString(16)}`); }); this.log(`Interlock: ${this.name} wieder frei`); } return; }
    if (this.id) { if (this.state === 'TRANSMITTING' && Date.now() - (this.xAt || 0) > 500) { this.xAt = Date.now(); this.cmd('interlock not_ready ' + this.id); this.cmd('xmit 0'); } return; }
    if (Date.now() < (this.failTill || 0)) return;
    this.busy = true; clearTimeout(this.bt); this.bt = setTimeout(() => { this.busy = false; }, 3000);
    const make = (args, last) => this.cmd('interlock create ' + args, (c, id) => {
      if (c || !id) { if (!last) return make('type=ANT name=ML-Remote serial=ML-Interlock', true); this.busy = false; this.failTill = Date.now() + 10000; if (!this.failed) this.log(`Interlock: ${this.name} nimmt die Sperre nicht an (0x${c.toString(16)})`); this.failed = true; return; }
      this.busy = false; this.failed = false; this.id = id; this.cmd('interlock not_ready ' + id); if (this.state === 'TRANSMITTING') this.cmd('xmit 0'); this.log(`Interlock: ${this.name} ist g${why.slice(1)}`);
    });
    make('type=ANT name=ML-Remote model=ML-Remote serial=ML-Interlock valid_antennas=ANT1,ANT2', false);
  }
  close() { this.dead = true; clearTimeout(this.rt); clearTimeout(this.bt); clearInterval(this.pt); const s = this.sock; if (s) { if (this.id) this.cmd('interlock remove ' + this.id); this.sock = null; s.end(); setTimeout(() => s.destroy(), 500).unref(); } this.up = false; }
}

class Interlock {
  constructor(st) { this.st = st; this.since = new Map(); this.watch = new Map(); this.iv = setInterval(() => { try { this.tick(); } catch (e) { st.log('Interlock: ' + e.message); } }, 100); this.iv.unref(); }
  get on() { const c = this.st.cfg.interlock; return !!(c && c.enabled); }
  stop() { clearInterval(this.iv); for (const w of this.watch.values()) w.close(); this.watch.clear(); }
  // Frequenzen, auf denen ein Gerät steht. Ausgeschaltet, nicht verbunden oder Flex ohne Slice: keine
  freqs(rig) {
    const out = [], r = rig.radio, st = rig.running && r ? r.state : null, w = this.watch.get(rig.id);
    if (w && w.up) for (const s of w.slices.values()) out.push(s.freq);
    if (st && st.connected && !rig.off) { for (const s of st.slices || []) out.push(s.freq); if (rig.dev.type !== 'flex' && st.split) out.push(st.freqB || 0); }
    return out;
  }
  // Belegung 12/17 m mit Zeitpunkt, seit wann
  update() {
    const now = Date.now(); for (const id of this.since.keys()) if (!this.st.rigs.has(id)) this.since.delete(id);
    for (const rig of this.st.rigs.values()) {
      if (rig.dev.type === 'demo') continue; const b = this.freqs(rig).map(f => inOf(WARC, f)).find(Boolean), e = this.since.get(rig.id);
      if (!b) this.since.delete(rig.id); else if (e) e.band = b; else this.since.set(rig.id, { band: b, at: now, n: this.n = (this.n || 0) + 1, name: rig.dev.name });
    }
  }
  // Optibeam im Stack zu dieser Frequenz: true, false oder null = nicht bekannt
  opti(f) {
    const ags = [...(this.st.ags || new Map()).values()], sel = this.st.cfg.interlock.opti || {}; if (!ags.length) return null; let res = false;
    for (const ag of ags) {
      if (!ag.connected || !ag.outputs.size || !ag.bands.size) return null; const s = ag.status(), marks = new Set(sel[ag.id] || []);
      for (const g of s.groups) {
        if (!g.bands.some(i => { const b = ag.bands.get(i); return b && b.hi > 0 && f >= b.lo - 50000 && f <= b.hi + 50000; })) continue;
        if (!g.outputs.some(o => marks.has(o.num))) continue; const act = g.outputs.filter(o => o.active);
        if (!act.length) res = null; else if (act.some(o => marks.has(o.num))) return true;
      }
    }
    return res;
  }
  // Warum darf dieses Gerät auf dieser Frequenz nicht senden? '' = frei
  why(rig, f) {
    if (!this.on || !f || rig.dev.type === 'demo') return ''; const o = [...this.since].filter(([id]) => id !== rig.id).map(([, e]) => e).sort((a, b) => a.n - b.n)[0]; if (!o) return '';
    if (inOf(WARC, f)) { const me = this.since.get(rig.id); return !me || o.n < me.n ? `Gesperrt: ${o.name} steht auf ${o.band} (Optibeam)` : ''; }
    const b = inOf(STACK, f); if (!b) return ''; const x = this.opti(f);
    return x === false ? '' : x ? `Gesperrt: ${o.name} steht auf ${o.band} (Optibeam)` : `Gesperrt: ${o.name} steht auf ${o.band} und der Stack für ${b} ist nicht bekannt (Optibeam)`;
  }
  // vor dem Tasten: erst den aktuellen Stand holen, dann prüfen
  check(rig, f) { if (!this.on) return ''; this.update(); this.abort(); return this.why(rig, f); }
  abort() { for (const rig of this.st.rigs.values()) if (rig.tx) { const s = rig.txSlice(), w = s && this.why(rig, s.freq); if (w) rig.unkey(w); } }
  tick() {
    if (!this.on) { if (this.watch.size) { for (const w of this.watch.values()) w.close(); this.watch.clear(); } this.since.clear(); return; }
    for (const [id, w] of this.watch) { const r = this.st.rigs.get(id); if (!r || r.dev.type !== 'flex' || this.st.flexIpOf(r) !== w.ip) { w.close(); this.watch.delete(id); } }
    for (const r of this.st.rigs.values()) if (r.dev.type === 'flex' && !this.watch.has(r.id)) { const ip = this.st.flexIpOf(r); if (ip) this.watch.set(r.id, new FlexWatch(r.dev.name, ip, (m) => this.st.log(m))); }
    this.update(); this.abort();
    for (const [id, w] of this.watch) { const r = this.st.rigs.get(id); let why = ''; for (const s of w.slices.values()) if (s.tx && (why = this.why(r, s.freq))) break; w.block(why); }
  }
}
// Einstellung prüfen: { enabled, opti: { AG-Id: [Ausgangsnummern] } }
function clean(c, ags) {
  const o = {}; for (const a of ags || []) { const l = c && c.opti && Array.isArray(c.opti[a.id]) ? c.opti[a.id] : []; o[a.id] = [...new Set(l.map(Number).filter(n => Number.isInteger(n) && n > 0 && n < 256))].sort((x, y) => x - y); }
  return { enabled: !!(c && c.enabled), opti: o };
}
module.exports = { Interlock, clean };
