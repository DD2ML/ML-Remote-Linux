'use strict';
// Tastung für Radios ohne Netzwerk-API (K3S, FT-2000) über eigene COM-Ports, z. B. die virtuellen Ports
// des microHAM Routers: PTT über RTS/DTR, CW über WinKeyer (WK2/WK3-Hostmodus) oder über eine Tastleitung.
const EventEmitter = require('events');
const { nativeRequire } = require('./native');
const { portError } = require('./usb');

// ---------- gemeinsam genutzte COM-Ports (PTT und CW können auf demselben Port liegen) ----------
const pool = new Map();
// Die Leitungen lassen sich nicht sicher steuern: Port schließen und bis zum Neuanstecken oder Speichern nicht wieder öffnen (jedes Öffnen könnte tasten)
function fault(e, er) {
  if (e.bad || !e.port.isOpen) return;
  e.bad = true; e.ready = false; e.waiters = []; clearInterval(e.retry); e.err = 'DTR/RTS lassen sich nicht sicher ausschalten, der Port wurde deshalb geschlossen. Tastung ist aus. Sendet das Radio, USB-Kabel abziehen';
  e.log(`${e.path}: ${e.err} (${er.message})`); try { e.port.close(() => {}); } catch {}
  for (const f of e.onFault) f();
}
function openPort(path, baud, log, wk) {
  let e = pool.get(path);
  if (e) { e.refs++; return e; }
  e = { path, refs: 1, port: null, lines: { rts: false, dtr: !!wk }, ready: false, err: '', onData: null, waiters: [], onFault: [], log };
  pool.set(path, e);
  const { SerialPort } = nativeRequire('serialport');
  const port = new SerialPort({ path, baudRate: baud || 9600, stopBits: wk ? 2 : 1, autoOpen: false, hupcl: true, rtscts: false });   // hupcl: beim Schließen schaltet auch Linux selbst DTR/RTS aus, selbst nach einem Absturz
  e.port = port;
  e.open = (quiet) => port.open((err) => {
    if (e.dead) return void (err || port.close(() => {}));
    if (err) { e.err = portError(path, err); if (!quiet) log(`${path}: ${e.err}`); return; }
    // Linux setzt DTR/RTS beim Öffnen aktiv, die angepasste Bibliothek schaltet sie sofort aus. Benutzt wird der Port erst, wenn die Ruhelage bestätigt ist
    port.set({ rts: e.lines.rts, dtr: e.lines.dtr }, (er) => {
      if (er) return fault(e, er);
      e.err = ''; e.ready = true; for (const w of e.waiters.splice(0)) w();
    });
  });
  e.open();
  port.on('data', (d) => e.onData && e.onData(d));
  port.on('error', (er) => { e.err = er.message; log(`${path}: ${er.message}`); });
  port.on('close', () => { e.ready = false; });
  if (!wk) e.retry = setInterval(() => { if (!e.ready && !port.isOpen && !port.opening) e.open(true); }, 3000);   // nach dem Wiederanstecken
  return e;
}
function closePort(e) {
  if (!e || --e.refs > 0) return;
  pool.delete(e.path); clearInterval(e.retry);
  e.dead = true; if (!e.port.isOpen) return;   // öffnet er sich gerade erst, schließt ihn e.open
  try { e.port.set({ rts: false, dtr: false }, () => { try { e.port.close(); } catch {} }); } catch { try { e.port.close(); } catch {} }
}
function setLine(e, line, on) {
  if (!e) return;
  e.lines[line] = on;
  const apply = () => e.port.set({ rts: e.lines.rts, dtr: e.lines.dtr }, (er) => { if (er) fault(e, er); });
  if (e.ready) apply(); else if (!e.bad) e.waiters.push(apply);
}

// ---------- Morse für die Tastleitung ----------
const { MORSE } = require('./morse');
// Ablauf als Liste [an?, Dauer in Punkten]
function toTimeline(text) {
  const out = []; const t = String(text).toUpperCase();
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === ' ') { if (out.length) out[out.length - 1][1] = Math.max(out[out.length - 1][1], 7); continue; }
    const code = MORSE[ch]; if (!code) continue;
    for (let k = 0; k < code.length; k++) { out.push([true, code[k] === '.' ? 1 : 3]); out.push([false, k < code.length - 1 ? 1 : 3]); }
  }
  return out;
}
const hr = () => Number(process.hrtime.bigint() / 1000n) / 1000; // ms
// Präzises Warten: grob mit setTimeout (Windows-Timer sind ~15 ms grob), die letzten ms mit setImmediate
function waitUntil(t) {
  return new Promise((res) => {
    const step = () => { const d = t - hr(); if (d <= 0.3) return res(); if (d > 20) setTimeout(step, d - 18); else setImmediate(step); };
    step();
  });
}

class Keying extends EventEmitter {
  constructor(dev, log) {
    super();
    this.dev = dev; this.log = log || (() => {});
    this.pttMode = dev.pttMode === 'com' && dev.pttPort ? 'com' : 'cat';
    this.cwMode = dev.cwMode === 'winkey' && dev.wkPort ? 'winkey' : dev.cwMode === 'com' && dev.cwPort ? 'com' : 'cat';
    this.busy = false; this.wk = null; this.seq = 0;
  }
  get pttExternal() { return this.pttMode === 'com'; }
  get cwExternal() { return this.cwMode !== 'cat'; }
  start() {
    const d = this.dev;
    if (this.pttMode === 'com') { this.pttP = openPort(d.pttPort, 9600, this.log); this.pttLine = d.pttLine === 'DTR' ? 'dtr' : 'rts'; this.ptt(false); }
    if (this.cwMode === 'com') { this.cwP = openPort(d.cwPort, 9600, this.log); this.cwLine = d.cwLine === 'RTS' ? 'rts' : 'dtr'; this.key(false); }
    if (this.cwMode === 'winkey') this.openWk();
    for (const e of new Set([this.pttP, this.cwP, this.wk])) if (e) e.onFault.push(() => this.emit('status'));
  }
  stop() {
    this.abort();
    try { this.ptt(false); this.key(false); } catch {}
    if (this.wk) { try { this.wk.port.write(Buffer.from([0x0A, 0x00, 0x03])); } catch {} }
    const ps = [this.pttP, this.cwP, this.wk]; this.pttP = this.cwP = this.wk = null;
    clearInterval(this.wkTimer); clearTimeout(this.wkLeadT); clearTimeout(this.wkInitT);
    setTimeout(() => ps.forEach(closePort), 100);
  }
  status() {
    return { ptt: this.pttMode === 'com' ? `${this.dev.pttPort} ${this.pttLine.toUpperCase()}` : 'CAT', cw: this.cwMode === 'winkey' ? `WinKeyer ${this.dev.wkPort}` + (this.wkVer ? ` (v${this.wkVer})` : this.wkFail ? ' ⚠ keine Antwort' : '') : this.cwMode === 'com' ? `${this.dev.cwPort} ${this.cwLine.toUpperCase()}` : 'CAT', error: (this.pttP && this.pttP.err) || (this.cwP && this.cwP.err) || (this.wk && this.wk.err) || (this.wkFail && !this.wkVer ? `WinKeyer ${this.dev.wkPort}: keine Antwort – neuer Versuch alle 10 s` : '') };
  }

  // ---------- PTT ----------
  ptt(on) { if (this.pttP) setLine(this.pttP, this.pttLine, !!on !== !!this.dev.pttInvert); this.pttOn = !!on; }

  // ---------- Tastleitung ----------
  key(on) { if (this.cwP) setLine(this.cwP, this.cwLine, !!on !== !!this.dev.cwInvert); }

  // ---------- CW senden ----------
  cwSend(text, wpm) {
    if (this.cwMode === 'winkey') return this.wkSend(text, wpm);
    if (this.cwMode === 'com') return this.comSend(text, wpm);
  }
  abort() {
    this.seq++; this.wkEnd = 0;
    if (this.cwMode === 'com') { this.key(false); if (this.cwPtt) { this.cwPtt = false; this.ptt(false); } this.queue = []; this.busy = false; }
    if (this.wk) { this.wkOut = []; this.wkPending = []; this.wkQueued = 0; if (this.wk.ready) this.wk.port.write(Buffer.from([0x0A])); }
  }
  cwBusy() {
    if (this.wkEnd && Date.now() > this.wkEnd + 1500 && !this.wkBusy && !(this.wkOut && this.wkOut.length)) { this.wkEnd = 0; this.wkPending = []; this.wkQueued = 0; }
    return this.busy || (this.queue && this.queue.length > 0) || !!this.wkBusy || !!(this.wkPending && this.wkPending.length) || !!(this.wkOut && this.wkOut.length);
  }

  async comSend(text, wpm) {
    this.queue = (this.queue || []).concat(toTimeline(text + ' '));
    if (this.busy) return;
    this.busy = true; const my = this.seq;
    const dot = 1200 / Math.max(5, Math.min(60, wpm || 25));
    // PTT zuerst (microHAM-Ablaufsteuerung), dann tasten
    if (this.pttExternal && !this.pttOn) { this.cwPtt = true; this.ptt(true); await waitUntil(hr() + (+this.dev.cwPttLead || 20)); }
    let t = hr();
    while (this.queue.length && my === this.seq) {
      const [on, len] = this.queue.shift();
      this.key(on); t += len * dot; await waitUntil(t);
    }
    this.key(false);
    if (my === this.seq) { await waitUntil(hr() + (+this.dev.cwPttTail || 150)); if (this.cwPtt && my === this.seq && !this.queue.length) { this.cwPtt = false; this.ptt(false); } }
    this.busy = false;
  }

  // ---------- WinKeyer (microHAM micro KEYER II / MK2R+: WK2-kompatibel) ----------
  openWk() {
    const e = openPort(this.dev.wkPort, 1200, this.log, true); this.wk = e;   // 1200 Baud 8N2, DTR ein (K1EL, microHAM)
    this.wkPending = [];
    e.onData = (d) => {
      for (const b of d) {
        if (this.wkGet) { this.wkGet.push(b); if (this.wkGet.length === 15) this.wkValues(); continue; }
        if (!this.wkVer && this.wkOpenAt) { this.wkVer = b; this.wkOpenAt = 0; this.wkFail = false; this.log(`WinKeyer ${this.dev.wkPort}: Version ${b}`); this.emit('status'); this.wkGetValues(); continue; }
        if ((b & 0xC0) === 0xC0) {           // Statusbyte: Bit 2 = BUSY, Bit 0 = XOFF (Puffer fast voll)
          const wasBusy = this.wkBusy; this.wkBusy = !!(b & 0x04); this.wkXoff = !!(b & 0x01);
          if (!this.wkBusy && wasBusy && this.wkPending.length && !(this.wkOut && this.wkOut.length)) { this.wkPending = []; this.wkQueued = 0; }
          if (!this.wkXoff) this.wkFlush();
        } else if ((b & 0xC0) === 0x80) { /* Poti-Wert, ignorieren */ }
        else if (this.wkPending.length) { this.wkPending.shift(); this.wkQueued = Math.max(0, (this.wkQueued || 0) - 1); }  // Echo eines gesendeten Zeichens
      }
    };
    const init = () => {
      // Hostmodus öffnen (Admin 0x00 0x02 → Antwort Versionsbyte)
      this.wkVer = 0; this.wkOpenAt = Date.now();
      e.port.write(Buffer.from([0x00, 0x02]));
      setTimeout(() => { if (this.wk === e && !this.wkVer && this.wkOpenAt) { this.wkOpenAt = 0; this.wkEcho(); this.wkFailed('keine Antwort auf Host-Öffnen'); } }, 1500);
    };
    if (e.ready) init(); else e.waiters.push(init);
    // Ohne Antwort bzw. nach Verlust des Ports alle 10 s neu versuchen
    clearInterval(this.wkTimer);
    this.wkTimer = setInterval(() => {
      if (this.wk !== e) return;
      if (!e.ready) {
        if (this.wkVer) { this.wkVer = 0; this.wkGet = null; this.wkLeadZero = false; this.abort(); }
        this.wkFailed(e.err || 'Port geschlossen');
        if (!e.waiters.includes(init)) e.waiters.push(init);
        if (!e.port.isOpen && !e.port.opening) e.open(true);
      } else if (!this.wkVer && !this.wkOpenAt && Date.now() - (this.wkUsed || 0) > 10000) init();
    }, 10000);
  }
  // Echo der gesendeten Zeichen einschalten (Modusregister Bit 2), damit das Ende erkannt wird
  wkEcho() { if (this.wk && this.wk.ready) this.wk.port.write(Buffer.from([0x0E, 0x04])); }
  // Werte auslesen (Admin 07, Reihenfolge wie „Load Defaults“): gebraucht werden PTT-Vorlauf (5.) und -Nachlauf (6.)
  wkGetValues() {
    this.wkGet = []; this.wkLead = null; this.wkLeadZero = false; this.wk.port.write(Buffer.from([0x00, 0x07]));
    clearTimeout(this.wkInitT); this.wkInitT = setTimeout(() => this.wkValues(), 600);
  }
  wkValues() {
    clearTimeout(this.wkInitT); const v = this.wkGet; this.wkGet = null; if (!v) return;
    if (v.length === 15 && v[4] <= 25 && v[5] <= 25) this.wkLead = [v[4], v[5]];
    this.log(this.wkLead ? `WinKeyer ${this.dev.wkPort}: PTT-Vorlauf ${v[4] * 10} ms, Nachlauf ${v[5] * 10} ms` : `WinKeyer ${this.dev.wkPort}: PTT-Vorlauf nicht lesbar, bleibt unverändert`);
    this.wkEcho();
  }
  // Paddle direkt: PTT hält ML-Remote, deshalb Vor-/Nachlauf des WinKeyers so lange auf 0, danach zurück
  paddle(on) {
    clearTimeout(this.wkLeadT); if (!this.wk || !this.wk.ready || !this.wkLead || !(this.wkLead[0] || this.wkLead[1])) return;
    if (on) { if (!this.wkLeadZero) { this.wkLeadZero = true; this.wk.port.write(Buffer.from([0x04, 0, 0])); } }
    else this.wkLeadT = setTimeout(() => this.wkLeadBack(), 1500);
  }
  wkLeadBack() { clearTimeout(this.wkLeadT); if (!this.wkLeadZero || !this.wk || !this.wk.ready) return; this.wkLeadZero = false; this.wk.port.write(Buffer.from([0x04, ...this.wkLead])); }
  wkFailed(why) { if (this.wkFail) return; this.wkFail = true; this.log(`WinKeyer ${this.dev.wkPort}: ${why} – neuer Versuch alle 10 s`); this.emit('status'); }
  // Taste direkt über den WinKeyer (Befehl 0x0B „Key Immediate“: 01 = gedrückt, 00 = los; WinKeyer lässt nach 100 s selbst los)
  get hasWinkey() { return this.cwMode === 'winkey' && !!this.wk; }
  keyImmediate(down) { if (!this.wk || !this.wk.ready) return false; this.wkUsed = Date.now(); this.wk.port.write(Buffer.from([0x0B, down ? 1 : 0])); return true; }
  wkSpeed(wpm) { if (!this.wk || !this.wk.ready) return; this.wk.port.write(Buffer.from([0x02, Math.max(5, Math.min(99, Math.round(wpm)))])); }
  wkSend(text, wpm) {
    if (!this.wk) return; this.wkUsed = Date.now();
    const t = String(text).toUpperCase().replace(/[^A-Z0-9 ?\/.,=+\-@]/g, '');
    this.wkOut = (this.wkOut || []); this.wkLeadBack(); this.wkSpan(t, wpm);
    if (wpm) this.wkOut.push(Buffer.from([0x02, Math.max(5, Math.min(99, Math.round(wpm)))]));
    for (const ch of t) { this.wkOut.push(Buffer.from(ch, 'latin1')); this.wkPending.push(ch); }
    this.wkQueued = (this.wkQueued || 0) + t.length;
    this.wkFlush();
  }
  // Zwei Zeichen ohne Pause (Betriebszeichen wie SK) – Befehl 1B
  wkMerge(two, wpm) { if (!this.wk) return; this.wkUsed = Date.now(); this.wkOut = this.wkOut || []; this.wkLeadBack(); this.wkSpan(two, wpm); this.wkOut.push(Buffer.from([0x1B, two.charCodeAt(0), two.charCodeAt(1)])); this.wkPending.push(two); this.wkFlush(); }
  // spätestes Ende nach Textlänge – falls der WinKeyer weder Echo noch BUSY meldet
  wkSpan(t, wpm) { const dots = toTimeline(t + ' ').reduce((a, x) => a + x[1], 0); this.wkEnd = Math.max(Date.now(), this.wkEnd || 0) + dots * 1200 / Math.max(5, wpm || 20) * 1.3; }
  wkFlush() {
    if (!this.wk || !this.wk.ready || this.wkXoff || !this.wkOut || !this.wkOut.length) return;
    // in Häppchen schreiben – der WinKeyer meldet XOFF, wenn der Puffer voll wird
    const chunk = this.wkOut.splice(0, 32);
    this.wk.port.write(Buffer.concat(chunk));
    if (this.wkOut.length) setTimeout(() => this.wkFlush(), 150);
  }
}

module.exports = { Keying, toTimeline };
