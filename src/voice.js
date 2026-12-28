'use strict';
// Sprachspeicher: Aufnahmen F1–F12 je Profil. Aufgenommen wird im Browser, abgespielt vom Gateway direkt ins Radio.
// Eine Aufnahme besteht aus Blöcken zu 124 Byte (4 Byte ADPCM-Startzustand + 240 Werte, 20 ms bei 12 kHz) – wie die Blöcke des Live-Mikrofons.
const cfgMod = require('./config');
const fs = require('fs');
const path = require('path');
const { decode } = require('../public/adpcm');
const { norm } = require('../public/level');

const RATE = 12000, BLK = 124, MAX = 1000, LEAD = 0.12, KEY = 0.2, TAIL = 0.12, DONE = 'Sprachspeicher fertig';
const PHONE = /^(LSB|USB|AM|SAM|FM|NFM|FM-N)$/;
const safe = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9_.@-]/g, '_').slice(0, 40) || '_';
const file = (key) => `voice/${safe(key)}.json`;
const slot = (i) => { i = +i; if (!Number.isInteger(i) || i < 0 || i > 11) throw new Error('Ungültige Taste'); return i; };

function load(key) {
  const d = cfgMod.readJson(file(key), null) || {}, l = d.loop || {};
  return { labels: Array.from({ length: 12 }, (_, i) => String((Array.isArray(d.labels) ? d.labels[i] : i === 0 ? 'CQ' : '') ?? '').slice(0, 12)), loop: { on: !!l.on, pause: Math.max(1, Math.min(60, +l.pause || 3)) }, clips: d.clips && typeof d.clips === 'object' ? d.clips : {} };
}
function save(key, d) { fs.mkdirSync(path.join(cfgMod.DATA_DIR, 'voice'), { recursive: true }); cfgMod.writeJson(file(key), d); }
const secs = (b64) => b64 ? Math.round(Buffer.byteLength(b64, 'base64') / BLK * 0.2) / 10 : 0;
function meta(key) { const d = load(key); return { labels: d.labels, loop: d.loop, sec: d.labels.map((_, i) => secs(d.clips[i])) }; }
function setMeta(key, b) { const d = load(key); if (Array.isArray(b.labels)) d.labels = d.labels.map((x, i) => String(b.labels[i] ?? x).trim().slice(0, 12)); if (b.loop) d.loop = { on: !!b.loop.on, pause: Math.max(1, Math.min(60, +b.loop.pause || 3)) }; save(key, d); return meta(key); }
function clip(key, i) { return load(key).clips[slot(i)] || ''; }
function setClip(key, i, b64) {
  i = slot(i); const buf = Buffer.from(String(b64 || ''), 'base64');
  if (!buf.length || buf.length % BLK || buf.length > BLK * MAX) throw new Error('Aufnahme ungültig (höchstens 20 s)');
  const d = load(key); d.clips[i] = buf.toString('base64'); save(key, d); return meta(key);
}
function delClip(key, i) { const d = load(key); delete d.clips[slot(i)]; save(key, d); return meta(key); }
function retire(key) { try { fs.rmSync(path.join(cfgMod.DATA_DIR, file(key)), { force: true }); } catch {} }
function pcm(b64) {
  const buf = Buffer.from(b64, 'base64'), n = Math.floor(buf.length / BLK), out = new Float32Array(n * 240);
  for (let i = 0; i < n; i++) out.set(decode(buf.subarray(i * BLK, (i + 1) * BLK), 0), i * 240);
  return out;
}

// Wiedergabe an einem Radio. cur = laufende Aufnahme oder wartende CQ-Schleife
class Player {
  constructor(rig) { this.rig = rig; this.cur = null; this.iv = null; }
  state() { const c = this.cur; return c ? { user: c.user, i: c.i, loop: c.loop, wait: c.until ? Math.max(0, c.until - Date.now()) : 0 } : null; }
  start(c, i, key) {
    const rig = this.rig, old = this.cur; i = slot(i);
    if (old) { rig.requireControl(c); this.cancel(); if (old.i === i) return; }      // gleiche Taste noch einmal: nur abbrechen
    rig.requireControl(c); const s = rig.txSlice(); if (!s || !PHONE.test(s.mode)) throw new Error('Sprachspeicher nur in SSB, AM und FM');
    const d = load(key); if (!d.clips[i]) throw new Error(`F${i + 1}: keine Aufnahme vorhanden`);
    if (rig.ftx.on_) throw new Error('Zuerst FT8/FT4 beenden'); if (rig.rade.on_) throw new Error('Sprachspeicher ist in RADE nicht möglich');
    if (rig.tx) throw new Error('Es wird bereits gesendet');
    this.cur = { i, user: c.user.name, pcm: pcm(d.clips[i]), gain: 1, loop: i === 0 && d.loop.on, pause: d.loop.pause, freq: s.freq, mode: s.mode, until: 0 };
    this.cur.gain = norm(this.cur.pcm, rig.ftx.level / 100);   // auf die Höhe des Prüftons
    this.play();
  }
  // Schleife beenden, die laufende Aufnahme aber zu Ende spielen
  endLoop() { const c = this.cur; if (!c || !c.loop) return; if (c.until) return this.cancel(); c.loop = false; this.rig.pushState(); }
  // keepTx: Der Benutzer übernimmt mit PTT, der Sender bleibt an
  cancel(keepTx) {
    const c = this.cur; if (!c) return; this.cur = null; clearInterval(this.iv); this.iv = null; const tx = this.rig.tx;
    if (tx && tx.play === c) { delete tx.play; if (keepTx) tx.lastBeat = Date.now(); else this.rig.unkey('losgelassen'); }
    this.rig.pushState();
  }
  play() {
    const c = this.cur, rig = this.rig, me = rig.clients().find(x => x.user.name === c.user);
    c.until = 0; if (!me || !rig.key(me, 'voice')) { this.cur = null; rig.pushState(); return; }
    rig.tx.play = c; rig.pushState();
    // Tasten, kurz warten, Ton nach der Uhr mit etwas Vorlauf ausgeben, nach dem Ende noch kurz halten
    const t0 = process.hrtime.bigint(), lead = Math.round(KEY * RATE), len = lead + c.pcm.length + Math.round(TAIL * RATE); let sent = 0;
    clearInterval(this.iv); this.iv = setInterval(() => {
      if (this.cur !== c || !rig.tx || rig.tx.play !== c) { clearInterval(this.iv); return; }
      rig.tx.lastBeat = Date.now(); const played = Number(process.hrtime.bigint() - t0) / 1e9 * RATE, want = Math.min(len, Math.round(played + LEAD * RATE));
      if (want > sent) { const b = new Float32Array(want - sent); for (let k = 0; k < b.length; k++) { const p = sent + k - lead; if (p >= 0 && p < c.pcm.length) b[k] = c.pcm[p] * c.gain; } sent = want; rig.radio.txAudio(rig.speechOut(b, c.user)); }
      if (played < len) return;
      clearInterval(this.iv); if (rig.radio.txFlush) rig.radio.txFlush();
      if (c.loop) { c.until = Date.now() + c.pause * 1000; this.iv = setInterval(() => this.waitTick(c), 100); } else this.cur = null;
      rig.unkey(DONE);
    }, 10);
  }
  // Pause der CQ-Schleife: endet bei PTT (auch vom Logprogramm), anderer Frequenz oder Betriebsart, Kontrollwechsel und getrenntem Browser
  waitTick(c) {
    const rig = this.rig, s = rig.radio && rig.radio.state.connected ? rig.txSlice() : null;
    if (this.cur !== c) { clearInterval(this.iv); return; }
    if (rig.tx || !s || s.mode !== c.mode || Math.abs(s.freq - c.freq) > 100 || rig.controller !== c.user || !rig.clients().some(x => x.user.name === c.user)) return this.cancel();
    if (Date.now() >= c.until) { clearInterval(this.iv); this.play(); }
  }
  // Sendung wurde von anderer Stelle beendet (Zeitlimit, SWR, STOP TX, Kontrolle, Verbindung): nichts läuft weiter
  ended(play, reason) { if (reason === DONE || this.cur !== play) return; this.cur = null; clearInterval(this.iv); this.iv = null; }
}
module.exports = { Player, DONE, meta, setMeta, clip, setClip, delClip, retire };
