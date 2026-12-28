'use strict';
// 4O3A Antenna Genius (mit Output-Modul) über die Text-API (TCP 9007): Bänder, Gruppen (Stacks) und Ausgänge lesen,
// Relaisstand abonnieren, Ausgang schalten. Läuft parallel zu anderen Clients (z. B. Node-RED).
const net = require('net');
const EventEmitter = require('events');

const kv = (s) => { const o = {}; for (const m of String(s).matchAll(/(\w+)=(\S*)/g)) o[m[1]] = m[2]; return o; };
const big = (hex) => { try { return BigInt('0x' + (hex || '0')); } catch { return 0n; } };
// Frequenzangabe der AG in MHz (manche Firmware: kHz/Hz) -> Hz
const toHz = (v) => { const f = parseFloat(v); if (!f) return 0; return f < 1e4 ? Math.round(f * 1e6) : f < 1e7 ? Math.round(f * 1e3) : Math.round(f); };

class AntennaGenius extends EventEmitter {
  constructor(dev) {
    super();
    this.dev = dev; this.id = dev.id; this.seq = 1; this.buf = ''; this.pending = new Map();
    this.connected = false; this.error = ''; this.stopped = false;
    this.bands = new Map(); this.groups = new Map(); this.outputs = new Map(); this.relay = '0';
  }
  log(m) { this.emit('log', m); }
  start() { this.stopped = false; this.open(); }
  stop() { this.stopped = true; clearTimeout(this.retryT); clearTimeout(this.reT); clearInterval(this.pingT); clearInterval(this.refreshT); try { this.sock && this.sock.destroy(); } catch {} this.sock = null; this.setConn(false); }
  setConn(v, err) { const ch = this.connected !== v || (err !== undefined && err !== this.error); this.connected = v; if (err !== undefined) this.error = err; if (ch) this.changed(); }
  changed() { clearTimeout(this.chT); this.chT = setTimeout(() => this.emit('state', this.status()), 80); }

  open() {
    if (this.stopped) return; this.seen = {}; this.first = true; this.bandsRead = false;
    const host = String(this.dev.host || '').trim(), port = +this.dev.port || 9007;
    if (!host) { this.setConn(false, 'Keine Adresse eingestellt'); return; }
    const s = net.connect({ host, port }); this.sock = s; this.buf = '';
    s.setNoDelay(true);
    const fail = (why) => { if (this.sock !== s) return; this.sock = null; clearInterval(this.pingT); clearInterval(this.refreshT); clearTimeout(this.reT); if (!this.stopped) this.log(`AG Verbindung getrennt: ${why}`); this.setConn(false, why); for (const p of this.pending.values()) p.reject(new Error(why)); this.pending.clear(); if (!this.stopped) this.retryT = setTimeout(() => this.open(), 5000); };
    s.setTimeout(8000, () => { s.destroy(); });
    s.on('connect', () => {
      s.setTimeout(0); this.log(`Antenna Genius ${host}:${port} verbunden`); this.setConn(true, '');
      this.init().catch((e) => this.log('AG Init: ' + e.message));
    });
    s.on('data', (d) => { this.buf += d.toString('latin1'); let i; while ((i = this.buf.search(/[\r\n]/)) >= 0) { const l = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1); if (l) this.onLine(l); } });
    s.on('error', (e) => fail(e.message));
    s.on('close', () => fail(this.error || 'Verbindung getrennt'));
  }
  // Befehl senden; Antwort = alle Zeilen R<seq>|<code>|… bis zur leeren Zeile bzw. kurzer Pause
  cmd(text) {
    return new Promise((resolve, reject) => {
      if (!this.sock) return reject(new Error('nicht verbunden'));
      const n = this.seq++; if (this.seq > 255) this.seq = 1;   // AG-API: Folgenummer 1–255
      const p = { lines: [], code: 0, resolve, reject };
      // ohne jede Antwortzeile innerhalb 1,5 s: Fehler (sonst würde eine fehlende Antwort wie eine leere Liste behandelt)
      p.t = setTimeout(() => { this.pending.delete(n); if (p.lines.length) resolve(p.lines); else reject(new Error('keine Antwort')); }, 1500);
      this.pending.set(n, p);
      this.sock.write(`C${n}|${text}\n`);
    });
  }
  onLine(l) {
    if (this.first) { this.first = false; this.log(`AG erste Zeile: ${l}`); }
    const m = l.match(/^R(\d+)\|([0-9A-Fa-f]+)\|(.*)$/);
    if (m) {
      const p = this.pending.get(+m[1]); if (!p) return;
      const code = parseInt(m[2], 16), body = m[3];
      if (code) { clearTimeout(p.t); this.pending.delete(+m[1]); return p.reject(new Error(`AG Fehler 0x${m[2]}${body ? ': ' + body : ''}`)); }
      if (body.trim() === '') { clearTimeout(p.t); this.pending.delete(+m[1]); return p.resolve(p.lines); }
      p.lines.push(body);
      // Einzeilige Antworten ohne Leerzeile: nach kurzer Pause abschließen
      clearTimeout(p.t); p.t = setTimeout(() => { this.pending.delete(+m[1]); p.resolve(p.lines); }, 250);
      return;
    }
    const s = l.match(/^S[0-9A-Fa-f]*\|(.*)$/);
    if (s) this.onStatus(s[1]);
  }
  onStatus(t) {
    if (/^relay\b/.test(t)) { const o = kv(t); if (o.state !== undefined && o.state !== this.relay) { this.relay = o.state; this.changed(); } }
    else if (/^(output|group)\b/.test(t)) {
      // Wie der Node-RED-Flow: Gruppen/Ausgänge nur beim Verbinden lesen; Statusmeldungen dazu nicht auswerten, nur einmal protokollieren
      const k = t.split(/\s/)[0]; this.seen = this.seen || {};
      if (!this.seen[k]) { this.seen[k] = true; this.log(`AG Statusmeldung (nicht ausgewertet): ${t}`); }
    }
  }
  parseBand(l) {
    const m = String(l).match(/^band\s+(\d+)\s+(.*)$/); if (!m) return;
    const o = kv(m[2]); this.bands.set(+m[1], { idx: +m[1], name: (o.name || '').replace(/_/g, ' '), lo: toHz(o.freq_start), hi: toHz(o.freq_stop) });
  }
  parseGroup(l) {
    const m = String(l).match(/^group\s+(\d+)\s+(.*)$/); if (!m) return;
    const o = kv(m[2]); const idx = +m[1];
    if (o.in_use === '0') { this.groups.delete(idx); this.changed(); return; }
    const mask = big(o.bands), bands = []; for (let i = 0; i < 64; i++) if ((mask >> BigInt(i)) & 1n) bands.push(i);
    this.groups.set(idx, { idx, name: (o.name || 'Gruppe ' + idx).replace(/_/g, ' '), mode: o.mode || '', bands, allowNone: o.allow_none === '1' });
    this.changed();
  }
  parseOutput(l) {
    const m = String(l).match(/^output\s+(\d+)\s+(.*)$/); if (!m) return;
    const o = kv(m[2]); const num = +m[1];
    if (o.in_use === '0') { this.outputs.delete(num); this.changed(); return; }
    const prev = this.outputs.get(num) || {};
    this.outputs.set(num, { num, group: o.group !== undefined ? +o.group : prev.group, name: (o.name || prev.name || 'Ausgang ' + num).replace(/_/g, ' '), mask: o.mask || prev.mask || '0', state: o.state || prev.state || '0' });
    this.changed();
  }
  async init() {
    await this.refresh();
    await this.cmd('sub relay').catch((e) => this.log('sub relay: ' + e.message));
    await this.cmd('keepalive enable').catch(() => {});
    clearInterval(this.pingT); this.pingT = setInterval(() => this.cmd('ping').catch(() => {}), 2000);
    this.changed();
  }
  // Bänder, Gruppen und Ausgänge lesen. Bleibt eine Antwort aus, bleiben die zuletzt gelesenen Daten stehen und es wird nach 5 s erneut gefragt.
  async refresh() {
    clearTimeout(this.reT); const err = [];
    if (!this.bandsRead) { try { for (const l of await this.cmd('band list')) this.parseBand(l); this.bandsRead = true; } catch (e) { err.push('band list: ' + e.message); } }
    try { const ls = await this.cmd('group list'); this.groups.clear(); for (const l of ls) this.parseGroup(l); } catch (e) { err.push('group list: ' + e.message); }
    try { const ls = await this.cmd('output list'); this.outputs.clear(); for (const l of ls) this.parseOutput(l); } catch (e) { err.push('output list: ' + e.message); }
    if (err.length) {
      // nur die erste Fehlschlag-Serie protokollieren; alte Daten bleiben stehen, nach 5 s erneut fragen
      if (!this.noAns) this.log(`AG: ${err.join(', ')} – behalte die zuletzt gelesenen Gruppen/Ausgänge, frage alle 5 s erneut`);
      this.noAns = true;
      if (this.sock && !this.stopped) this.reT = setTimeout(() => this.refresh().catch(() => {}), 5000);
      return;
    }
    if (this.noAns) { this.noAns = false; this.log('AG antwortet wieder'); }
    const st = this.status().groups;
    this.log(`AG gelesen: ${this.groups.size} Gruppen, ${this.outputs.size} Ausgänge, davon ${st.length} Stack-Gruppen (${st.map(g => g.name + ':' + g.outputs.length).join(', ') || '–'})`);
  }
  select(num) {
    if (!this.outputs.has(+num)) throw new Error('Ausgang unbekannt');
    return this.cmd(`output set ${+num} active=1`);
  }
  status() {
    const relay = big(this.relay);
    const groups = [...this.groups.values()].map(g => ({
      idx: g.idx, name: g.name, bands: g.bands,
      outputs: [...this.outputs.values()].filter(o => o.group === g.idx).sort((a, b) => a.num - b.num)
        .map(o => { const mk = big(o.mask); return { num: o.num, name: o.name, active: mk !== 0n && (relay & mk) === (big(o.state) & mk) }; })
    })).filter(g => g.outputs.length > 1).sort((a, b) => a.idx - b.idx);
    return { id: this.id, name: this.dev.name, connected: this.connected, error: this.error, bands: [...this.bands.values()].filter(b => b.hi > 0), groups };
  }
}

module.exports = AntennaGenius;
