'use strict';
// Bandumschaltung über eine Denkovi-Relaiskarte (DAEnetIP2) per SNMP v1 – übernommen aus ML-Control (Denkovi.cs):
// Bitmaske auf der OID (Relais 1 = 1, Relais 2 = 2, Relais 3 = 4 …), immer nur ein Relais an, Rücklesen nach dem Schalten
// und alle 30 s, Watchdog ohne CAT → alle aus, nie während des Sendens umschalten (wird nach RX nachgeholt).
const dgram = require('dgram');
const EventEmitter = require('events');

const BANDS = ['160m', '80m', '60m', '40m', '30m', '20m', '17m', '15m', '12m', '10m', '6m'];
const DEFAULT_MAP = [1, 2, 0, 3, 0, 4, 0, 5, 0, 6, 0];
function bandOf(hz) {
  const m = hz / 1e6;
  const R = [[1.8, 2.0], [3.5, 4.0], [5.25, 5.45], [7.0, 7.3], [10.1, 10.15], [14.0, 14.35], [18.068, 18.168], [21.0, 21.45], [24.89, 24.99], [28.0, 29.7], [50.0, 54.0]];
  return R.findIndex(([a, b]) => m >= a && m <= b);
}

// ---------- minimales SNMP v1 (GET/SET eines INTEGER) ----------
const tlv = (tag, c) => { const n = c.length; const h = n < 128 ? [tag, n] : n < 256 ? [tag, 0x81, n] : [tag, 0x82, n >> 8, n & 255]; return Buffer.concat([Buffer.from(h), c]); };
function int(v) { const b = []; let x = v; do { b.unshift(x & 0xff); x = Math.floor(x / 256); } while (x !== 0 && x !== -1); if (v >= 0 && (b[0] & 0x80)) b.unshift(0); if (v < 0 && !(b[0] & 0x80)) b.unshift(0xff); return tlv(0x02, Buffer.from(b)); }
function oidBytes(oid) {
  const p = oid.trim().replace(/^\./, '').split('.').map(Number); const b = [p[0] * 40 + p[1]];
  for (const v0 of p.slice(2)) { let v = v0; const t = [v & 0x7f]; v = Math.floor(v / 128); while (v > 0) { t.unshift(0x80 | (v & 0x7f)); v = Math.floor(v / 128); } b.push(...t); }
  return tlv(0x06, Buffer.from(b));
}
function build(community, oid, setValue, id) {
  const value = setValue !== null ? int(setValue) : Buffer.from([0x05, 0x00]);
  const vbl = tlv(0x30, tlv(0x30, Buffer.concat([oidBytes(oid), value])));
  const pdu = tlv(setValue !== null ? 0xa3 : 0xa0, Buffer.concat([int(id), int(0), int(0), vbl]));
  return tlv(0x30, Buffer.concat([int(0), tlv(0x04, Buffer.from(community, 'ascii')), pdu]));
}
function parse(d) {
  let p = 0;
  const rd = () => { if (p + 2 > d.length) return null; const tag = d[p++]; let l = d[p++]; if (l & 0x80) { const n = l & 0x7f; l = 0; for (let i = 0; i < n; i++) l = (l << 8) | d[p++]; } const s = p; return { tag, s, l }; };
  const ri = (s, l) => { let v = d[s] & 0x80 ? -1 : 0; for (let i = 0; i < l; i++) v = v * 256 + d[s + i]; return v; };
  let t = rd(); if (!t || t.tag !== 0x30) return null; p = t.s;
  t = rd(); p = t.s + t.l; t = rd(); p = t.s + t.l;              // version, community
  t = rd(); if (!t || t.tag !== 0xa2) return null; p = t.s;
  t = rd(); const id = ri(t.s, t.l); p = t.s + t.l;
  t = rd(); const err = ri(t.s, t.l); p = t.s + t.l;
  t = rd(); p = t.s + t.l;
  t = rd(); p = t.s; t = rd(); p = t.s; t = rd(); p = t.s + t.l;   // varbind list, varbind, oid
  t = rd(); let val = null; if (t && (t.tag === 0x02 || t.tag === 0x41 || t.tag === 0x42)) val = ri(t.s, t.l);
  return { id, err, val };
}
let reqId = Math.floor(Math.random() * 100000) + 1;
function snmp(host, community, oid, setValue, timeoutMs) {
  return new Promise((resolve, reject) => {
    const id = ++reqId, pkt = build(community, oid, setValue === undefined ? null : setValue, id);
    const u = dgram.createSocket('udp4'); let tries = 0, done = false;
    const fin = (e, v) => { if (done) return; done = true; clearTimeout(t); try { u.close(); } catch {} e ? reject(e) : resolve(v); };
    let t;
    const send = () => { tries++; u.send(pkt, 161, host, (e) => e && fin(e)); t = setTimeout(() => tries < 2 ? send() : fin(new Error(`Keine Antwort von ${host} (IP, Community, Netzwerk prüfen)`)), timeoutMs); };
    u.on('message', (m) => {
      const r = parse(m); if (!r || r.id !== id) return;
      if (r.err) return fin(new Error('SNMP error-status ' + r.err + (r.err === 2 ? ' (noSuchName – OID prüfen)' : r.err === 3 ? ' (badValue)' : '')));
      if (r.val === null) return fin(new Error('Antwort ohne Zahlenwert'));
      fin(null, r.val);
    });
    u.on('error', (e) => fin(e));
    send();
  });
}

class Denkovi extends EventEmitter {
  constructor(o) {
    super();
    this.o = Object.assign({ ip: '192.168.1.50', community: 'private', oid: '.1.3.6.1.4.1.19865.1.2.1.33.0', map: DEFAULT_MAP, unassignedOff: false, watchdog: 10 }, o || {});
    this.requested = -1; this.active = -2; this.error = ''; this.band = -2; this.cand = -2; this.candSince = 0;
    this.pendingTx = false; this.watchdogOff = false; this.nextPoll = 0; this.lastSet = 0; this.busy = Promise.resolve();
  }
  status() { return { requested: this.requested, active: this.active, error: this.error, band: this.band >= 0 ? BANDS[this.band] : this.band === -1 ? 'außerhalb' : '', pendingTx: this.pendingTx, watchdogOff: this.watchdogOff }; }
  changed() { const st = JSON.stringify(this.status()); if (st !== this.lastSt) { this.lastSt = st; this.emit('status', this.status()); } }
  queue(fn) { this.busy = this.busy.then(fn).catch(() => {}); return this.busy; }
  async io(setRelay) {
    try {
      const v = await snmp(this.o.ip, this.o.community, this.o.oid, setRelay === undefined ? undefined : (setRelay <= 0 ? 0 : 1 << (setRelay - 1)), 1500);
      let a = 0; for (let r = 1; r <= 16; r++) if (v & (1 << (r - 1))) { if (a === 0) a = r; else { a = -1; break; } }
      this.active = a; this.error = '';
    } catch (e) { this.active = -2; this.error = e.message; }
    this.changed();
  }
  set(relay) { this.requested = relay; this.lastSet = Date.now(); this.nextPoll = Date.now() + 300; this.changed(); this.queue(() => this.io(relay)); }
  // Takt (alle 100 ms): Frequenz, Sendezustand, CAT lebt?
  tick(freq, tx, catAlive, silentSec) {
    const now = Date.now();
    if (!catAlive && silentSec >= this.o.watchdog) {
      if (!this.watchdogOff) { this.watchdogOff = true; this.band = -2; this.cand = -2; this.set(0); }
      return this.poll(now);
    }
    if (catAlive && this.watchdogOff) { this.watchdogOff = false; this.changed(); }
    const b = catAlive && freq > 0 ? bandOf(freq) : this.band;
    if (b !== this.cand) { this.cand = b; this.candSince = now; }
    if (catAlive && now - this.candSince >= 250 && this.cand !== this.band) { this.band = this.cand; this.changed(); }
    const map = this.o.map || DEFAULT_MAP;
    let target = this.requested;
    if (this.band >= 0 && this.band < map.length && map[this.band] > 0) target = map[this.band];
    else if (this.band !== -2 && this.o.unassignedOff) target = 0;
    const need = target >= 0 && (target !== this.requested || (this.active !== -2 && this.active !== target && now - this.lastSet > 3000));
    if (need) {
      if (tx) { if (!this.pendingTx) { this.pendingTx = true; this.changed(); } }
      else { this.pendingTx = false; this.set(target); }
    } else if (this.pendingTx) { this.pendingTx = false; this.changed(); }
    this.poll(now);
  }
  poll(now) { if (now < this.nextPoll) return; this.nextPoll = now + 30000; this.queue(() => this.io()); }
  // Beim Trennen/Beenden: alle Relais aus
  allOff() { return this.queue(() => this.io(0)); }
}

Denkovi.BANDS = BANDS; Denkovi.DEFAULT_MAP = DEFAULT_MAP; Denkovi.snmp = snmp;
module.exports = Denkovi;
