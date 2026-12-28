'use strict';
// FT8/FT4 im Gateway: Audio sammeln, je Zeitschlitz dekodieren (mlr-ftx, ft8_lib), QSO-Ablauf wie WSJT-X,
// Senden über das Radio (Flex: DAX-TX, sonst Soundkarte), Loggen ins Stationslog bzw. Wavelog des Operators.
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const EventEmitter = require('events');
const clock = require('./clock');

const RATE = 12000;
const SLOT = { FT8: 15, FT4: 7.5 };
const DT_CAL = { FT8: 0.64, FT4: 0.55 };          // Zeitlage des Dekoders für ein Signal bei +0,5 s
const DECODE_AT = { FT8: 13.4, FT4: 5.3 };        // kurz nach Signalende dekodieren (Mehrfachdekodierung braucht ~1 s)
const LATE_START = { FT8: 2.3, FT4: 0.8 };       // so spät darf eine Aussendung im Schlitz noch beginnen
const TX_LEAD = 0.12;   // so weit wird das Sendeaudio vorausgeschickt (Flex-Puffer; zu viel kann überlaufen)
// Übliche Arbeitsfrequenzen (Dial, Hz)
const DIAL = {
  FT8: { '160m': 1840000, '80m': 3573000, '60m': 5357000, '40m': 7074000, '30m': 10136000, '20m': 14074000, '17m': 18100000, '15m': 21074000, '12m': 24915000, '10m': 28074000, '6m': 50313000, '2m': 144174000 },
  FT4: { '80m': 3575500, '40m': 7047500, '30m': 10140000, '20m': 14080000, '17m': 18104000, '15m': 21140000, '12m': 24919000, '10m': 28180000, '6m': 50318000, '2m': 144170000 }
};

const isCall = (s) => /^[A-Z0-9]{0,3}\/?[0-9]?[A-Z]{0,2}[0-9][A-Z0-9]*[A-Z](\/[A-Z0-9]+)?$/.test(s || '') && /\d/.test(s) && s.length >= 3 && s.length <= 13;
const isGrid = (s) => /^[A-R]{2}[0-9]{2}$/.test(s || '') && s !== 'RR73';
const isRpt = (s) => /^[+-]\d{2}$/.test(s || '');
const isRRpt = (s) => /^R[+-]\d{2}$/.test(s || '');
const fmtRpt = (snr) => { const v = Math.max(-30, Math.min(49, Math.round(snr))); return (v < 0 ? '-' : '+') + String(Math.abs(v)).padStart(2, '0'); };
const strip = (c) => String(c || '').replace(/^<|>$/g, '');

function binPath() {
  const exe = 'mlr-ftx';
  return path.join(__dirname, '..', 'native', 'ftx', exe);
}

// ----- Hilfsprozess mlr-ftx -----
class Codec {
  constructor(log) { this.log = log; this.q = Promise.resolve(); this.p = null; }
  ensure() {
    if (this.p) return;
    const bin = binPath();
    if (!fs.existsSync(bin)) throw new Error('FT8-Dekoder fehlt: ' + bin);
    const p = spawn(bin, [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.p = p; this.buf = Buffer.alloc(0); this.waiters = [];
    p.stdout.on('data', (d) => { this.buf = Buffer.concat([this.buf, d]); this.pump(); });
    p.on('exit', (code) => { if (this.p === p) { this.p = null; for (const w of this.waiters) w(null); this.waiters = []; this.log('FT8-Dekoder beendet (' + code + ')'); } });
    p.on('error', (e) => this.log('FT8-Dekoder: ' + e.message));
    p.stdin.on('error', () => {});
  }
  pump() {
    while (this.waiters.length) { const r = this.waiters[0](this.buf); if (r === undefined) return; this.buf = this.buf.slice(r); this.waiters.shift(); }
  }
  line() { return new Promise((res) => { this.waiters.push((b) => { if (b === null) return res(null); const i = b.indexOf(10); if (i < 0) return undefined; res(b.slice(0, i).toString('utf8')); return i + 1; }); this.pump(); }); }
  bytes(n) { return new Promise((res) => { this.waiters.push((b) => { if (b === null) return res(null); if (b.length < n) return undefined; res(Buffer.from(b.slice(0, n))); return n; }); this.pump(); }); }
  run(fn) { const r = this.q.then(fn, fn); this.q = r.catch(() => {}); return r; }
  decode(mode, f32) {
    return this.run(async () => {
      this.ensure();
      this.p.stdin.write(`D ${mode.toLowerCase()} ${f32.length}\n`);
      this.p.stdin.write(Buffer.from(f32.buffer, f32.byteOffset, f32.length * 4));
      const out = [];
      for (;;) {
        const l = await this.line(); if (l === null) throw new Error('Dekoder abgebrochen');
        if (l[0] === 'E') return out;
        const m = l.match(/^M (-?\d+) (-?[\d.]+) (\d+) (.+)$/); if (m) out.push({ snr: +m[1], t: +m[2], freq: +m[3], msg: m[4].trim().replace(/\s+/g, ' ') });
      }
    });
  }
  generate(mode, freq, text) {
    return this.run(async () => {
      this.ensure();
      this.p.stdin.write(`G ${mode.toLowerCase()} ${Math.round(freq)} ${text}\n`);
      const l = await this.line(); if (l === null) throw new Error('Dekoder abgebrochen');
      if (l[0] !== 'S') throw new Error('Nachricht nicht kodierbar: ' + text);
      const n = +l.split(' ')[1]; const b = await this.bytes(n * 4);
      return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + n * 4));
    });
  }
  stop() { try { this.p && this.p.stdin.write('Q\n'); } catch {} this.p = null; }
}

class Ftx extends EventEmitter {
  constructor(station) {
    super();
    this.st = station; this.codec = new Codec((m) => station.log(m));
    this.on_ = false; this.mode = 'FT8';
    this.txFreq = 1500; this.rxFreq = 1500; this.period = 1; this.auto = true; this.txEnabled = false;
    this.cqMode = false; this.callers = {}; this.level = station.audioLevels ? station.audioLevels().tone : 60; this.maxTries = 5; this.qso = null; this.next = ''; this.tries = 0; this.decodes = [];
    this.ctl = null; this.sending = false; this.lastSlotHeard = -1;
    this.resetAudio();
  }
  resetAudio() { this.chunks = []; this.total = 0; this.t0 = null; }

  // ----- Status für den Browser -----
  status() {
    return { t: 'ftx', on: this.on_, mode: this.mode, level: this.level, testing: !!this.testing, txFreq: this.txFreq, rxFreq: this.rxFreq, period: this.period, auto: this.auto,
      cqMode: !!this.cqMode, txEnabled: this.txEnabled, sending: this.sending, next: this.next, tries: this.tries, maxTries: this.maxTries,
      audio: this.audioInfo || null,
      qso: this.qso, user: this.ctl ? this.ctl.user.name : '', myCall: this.myCall(), myGrid: this.myGrid(), dial: DIAL[this.mode], dials: DIAL };
  }
  push() { this.st.broadcast(this.status()); if (this.st.pushRadios) this.st.pushRadios(); }
  // Eigenes Rufzeichen und Locator = aktives Profil des Operators, sonst die der Station
  myCall() { return String((this.ctl && this.ctl.user.call) || this.st.cfg.station.callsign || '').toUpperCase(); }
  myGrid() { return String((this.ctl && this.ctl.user.locator) || this.st.cfg.station.locator || '').toUpperCase().slice(0, 4); }

  // ----- Ein/Aus -----
  async start(c, mode) {
    this.mode = mode === 'FT4' ? 'FT4' : 'FT8';
    if (this.st.rtty && this.st.rtty.on_) this.st.rtty.stop('FT8/FT4 gestartet'); if (this.st.rade) this.st.rade.stop('FT8/FT4 gestartet');
    this.ctl = c; this.on_ = true; this.resetAudio();
    try { this.codec.ensure(); } catch (e) { this.on_ = false; throw e; }
    const r = this.st.radio;
    if (this.st.endSplit) await this.st.endSplit('in FT8/FT4 gibt es kein Split');
    if (this.st.applyDigMode) { try { this.st.applyDigMode(); } catch (e) { this.st.log('Digimode einstellen: ' + e.message); } }   // Nicht-Flex: Mode + 3 kHz
    if (this.st.dev && this.st.dev.type === 'flex') {   // Flex: DIGU einstellen, falls nicht schon gewählt
      const s = this.actSlice();
      if (s && s.mode !== 'DIGU' && r.setMode) { this.st.log(`FT8/FT4: Mode ${s.mode} → DIGU`); r.setMode('DIGU', s.idx); }
    }
    this.xitWarned = null; this.warnXit();
    this.useDax = false;
    if (r.ftxStart) this.useDax = await r.ftxStart().catch(() => false);
    this.attach();
    this.startedAt = Date.now(); this.lastAudio = 0; this.audioInfo = null;
    clearInterval(this.tick); this.tick = setInterval(() => this.onTick(), 50);
    this.st.log(`FT8/FT4: ${this.mode} gestartet von ${c.user.name}` + (this.useDax ? ' (DAX-Audio)' : ''));
    this.push();
  }
  stop(reason) {
    if (!this.on_) return;
    this.haltTx(reason || 'FT8 aus');
    clearInterval(this.tick); this.on_ = false; this.cqMode = false; this.callers = {}; this.qso = null; this.next = '';
    try { this.st.radio.ftxStop && this.st.radio.ftxStop(); } catch {}
    this.detach(); this.push();
  }
  // Audio vom (neu gestarteten) Radio abholen
  attach() {
    this.detach(); const r = this.st.radio; this.radio = r;
    this.onAudio = (f) => this.feed(f);
    r.on(this.useDax ? 'ftxaudio' : 'audio', this.onAudio);
  }
  detach() { if (this.radio && this.onAudio) { this.radio.off('ftxaudio', this.onAudio); this.radio.off('audio', this.onAudio); } this.onAudio = null; }
  // Flex nach einem Verbindungsabbruch neu verbunden: DAX-Strom neu anlegen (kurz warten, bis der letzte Stand geladen ist)
  reconnected() {
    if (!this.on_) return; clearTimeout(this.reconT);
    this.startedAt = Date.now(); this.lastAudio = 0; this.resetAudio();
    this.reconT = setTimeout(async () => {
      const r = this.st.radio; if (!this.on_ || !r || !r.ftxStart || !r.state.connected) return;
      this.useDax = await r.ftxStart().catch(() => false);
      if (!this.on_ || r !== this.st.radio) return;
      this.startedAt = Date.now(); this.lastAudio = 0; this.resetAudio(); this.attach();
      this.st.log('FT8/FT4: nach Neuverbindung fortgesetzt' + (this.useDax ? ' (DAX-Audio)' : ''));
    }, 2600);
  }
  radioChanged() { if (!this.on_) return; this.stop('Radio gewechselt'); }

  // ----- Audio mit Zeitbezug sammeln -----
  feed(f32) {
    this.lastAudio = Date.now(); let e = 0; for (let i = 0; i < f32.length; i += 4) e += f32[i] * f32[i]; this.eAcc = (this.eAcc || 0) + e; this.nAcc = (this.nAcc || 0) + Math.ceil(f32.length / 4);
    const now = clock.now() / 1000;
    this.chunks.push(f32); this.total += f32.length;
    // Startzeit des ersten Samples: früheste Schätzung über Ankunftszeiten (Netzwerkverzögerung fällt so heraus)
    const est = now - this.total / RATE;
    if (this.t0 === null || est < this.t0 || est - this.t0 > 1) this.t0 = est; else this.t0 += 0.00005;
    // höchstens 40 s vorhalten
    while (this.total - this.chunks[0].length > RATE * 40) { this.total -= this.chunks[0].length; this.t0 += this.chunks[0].length / RATE; this.chunks.shift(); }
  }
  extract(tStart, tEnd) {
    const n = Math.max(0, Math.round((tEnd - tStart) * RATE)); const out = new Float32Array(n);
    if (this.t0 === null) return out;
    let pos = Math.round((tStart - this.t0 - 0.05) * RATE); // 50 ms Laufzeit Radio->Gateway
    let k = 0;
    for (const c of this.chunks) {
      if (pos >= c.length) { pos -= c.length; continue; }
      let i = Math.max(0, pos); if (pos < 0) { k += -pos; pos = 0; }
      while (i < c.length && k < n) out[k++] = c[i++];
      pos = 0; if (k >= n) break;
    }
    return out;
  }

  // ----- Zeitsteuerung -----
  // Empfangspegel und Wächter: kommt überhaupt Audio an?
  checkAudio() {
    const now = Date.now(); if (now - (this.audioChk || 0) < 1000) return; this.audioChk = now;
    const startedAgo = now - (this.startedAt || now);
    let info;
    if (!this.lastAudio || now - this.lastAudio > 5000) info = startedAgo > 5000 ? { ok: false, text: this.useDax ? 'keine DAX-Daten (Kanal 2)' : 'kein Audio vom Radio' } : null;
    else { const dbfs = this.nAcc ? 10 * Math.log10(this.eAcc / this.nAcc + 1e-12) : -120; info = { ok: dbfs > -90, dbfs: Math.round(dbfs), text: dbfs > -90 ? '' : 'Audio ist stumm' }; }
    this.eAcc = 0; this.nAcc = 0;
    const was = JSON.stringify(this.audioInfo || null), cur = JSON.stringify(info);
    if (info && !info.ok && (!this.audioInfo || this.audioInfo.ok !== false)) this.st.log('FT8: ' + info.text);
    this.audioInfo = info;
    if (was !== cur && (now - (this.audioPushed || 0) > 2000 || !info || !info.ok)) { this.audioPushed = now; this.push(); }
  }
  onTick() {
    this.checkAudio();
    const now = clock.now() / 1000, slot = SLOT[this.mode];
    const idx = Math.floor(now / slot), within = now - idx * slot;
    if (within >= DECODE_AT[this.mode] && this.lastDecoded !== idx) { this.lastDecoded = idx; this.decodeSlot(idx); }
    // Senden vorbereiten (0,3 s vor Signalbeginn tasten)
    // Antwort kam erst nach Schlitzbeginn? Dann noch im laufenden Schlitz senden (wie WSJT-X, DT wird größer)
    const nextIdx = (within <= 0.2 || (within < LATE_START[this.mode] && idx % 2 === this.period)) ? idx : idx + 1;
    if (this.txEnabled && !this.sending && this.next && nextIdx % 2 === this.period && this.txPrepared !== nextIdx) {
      const startAt = nextIdx * slot;
      if (startAt - now < 1.2) { this.txPrepared = nextIdx; this.transmit(startAt).catch((e) => this.st.log('FT8 TX: ' + e.message)); }
    }
  }

  async decodeSlot(idx) {
    const slot = SLOT[this.mode], start = idx * slot;
    if (this.sending || this.sentSlot === idx) return;      // eigener Sendeschlitz
    const buf = this.extract(start, Math.min(start + slot - 0.2, clock.now() / 1000 - 0.05));
    const t1 = clock.now();
    if (buf.length < RATE * (slot * 0.6)) return;
    let res;
    try { res = await this.codec.decode(this.mode, buf); } catch (e) { this.st.log('FT8: ' + e.message); return; }
    if (clock.now() - t1 > 1800) this.st.log(`FT8: Dekodieren dauerte ${clock.now() - t1} ms`);
    const d = new Date(start * 1000); const hhmmss = d.toISOString().slice(11, 19).replace(/:/g, '');
    const list = res.map(r => ({ time: hhmmss, slot: idx, snr: r.snr - 1, dt: Math.round((r.t - DT_CAL[this.mode]) * 10) / 10, freq: r.freq, msg: r.msg }))
      .sort((a, b) => a.freq - b.freq);
    for (const x of list) Object.assign(x, this.classify(x));
    this.st.broadcastDecodes({ t: 'ftxDecodes', slot: idx, time: hhmmss, mode: this.mode, decodes: list });
    this.decodes = list;
    if (this.on_) this.sequence(list, idx);
  }

  classify(d) {
    const tk = d.msg.split(' '); const my = this.myCall(); const o = {};
    if (tk[0] === 'CQ') {
      o.cq = true; let i = 1; if (tk.length >= 3 && !isCall(strip(tk[1])) && /^[A-Z]{1,4}$/.test(tk[1])) i = 2;
      o.from = strip(tk[i]); o.grid = isGrid(tk[i + 1]) ? tk[i + 1] : '';
    } else if (tk.length >= 2) {
      o.to = strip(tk[0]); o.from = strip(tk[1]); o.x = tk[2] || '';
      if (isGrid(o.x)) o.grid = o.x;
      if (o.to === my) o.toMe = true;
    }
    return o;
  }

  // ----- QSO-Ablauf -----
  setNext(msg, keepTries) { if (msg !== this.next) { this.next = msg; this.txPrepared = null; } if (!keepTries) this.tries = 0; }
  // Klick auf eine Dekodierzeile
  answer(c, d) {
    this.requireCtl(c);
    const my = this.myCall(), g = this.myGrid();
    const info = this.classify(d);
    if (!info.from || info.from === my) throw new Error('Kein Rufzeichen in dieser Zeile');
    this.period = (d.slot + 1) % 2;
    this.rxFreq = d.freq;
    if (info.toMe) { this.qso = { call: info.from, grid: info.grid || '', start: clock.now() }; this.handleToMe(d, info); }
    else { this.qso = { call: info.from, grid: info.grid || '', rptSent: fmtRpt(d.snr), start: clock.now(), state: 'calling' }; this.setNext(`${info.from} ${my} ${g}`); }
    this.txEnabled = true; this.push();
  }
  // CQ-Betrieb: läuft weiter, bis er ausgeschaltet wird; Anrufer werden automatisch beantwortet, danach wieder CQ
  cq(c, on) {
    this.requireCtl(c);
    this.cqMode = on === undefined ? !this.cqMode : !!on;
    if (this.cqMode) { if (!this.qso || ['cq', 'done'].includes(this.qso.state) || this.qso.logged) this.toCq(); else this.txEnabled = true; }
    else { if (this.qso && this.qso.state === 'cq') { this.qso = null; this.setNext(''); this.haltTx('CQ beendet'); } }
    this.push();
  }
  toCq() { this.qso = { state: 'cq' }; this.setNext(`CQ ${this.myCall()} ${this.myGrid()}`); this.txEnabled = true; }
  // nach einem QSO / ohne Antwort: im CQ-Betrieb wartende Anrufer bedienen oder wieder CQ rufen, sonst anhalten
  idle() {
    const caller = this.nextCaller();
    if (caller && (this.cqMode || this.auto)) { this.startQsoWith(caller); return; }
    if (this.cqMode) this.toCq(); else { this.txEnabled = false; this.next = ''; }
  }
  // Anrufer der letzten beiden Durchgänge, die noch nicht gearbeitet sind (stärkster zuerst)
  nextCaller() {
    const now = clock.now();
    const list = Object.values(this.callers || {}).filter(x => now - x.at < 35000 && !(this.done && this.done[x.d.from] && now - this.done[x.d.from] < 600000));
    list.sort((a, b) => b.d.snr - a.d.snr); return list[0] ? list[0].d : null;
  }
  startQsoWith(d) {
    this.qso = { call: d.from, grid: d.grid || '', start: clock.now() };
    this.period = (d.slot + 1) % 2; this.rxFreq = d.freq;
    delete this.callers[d.from];
    this.handleToMe(d, d); this.txEnabled = true;
  }
  handleToMe(d, info) {
    const my = this.myCall(), q = this.qso, x = info.x || '';
    q.call = info.from; if (info.grid) q.grid = info.grid;
    if (!x || isGrid(x)) { q.rptSent = fmtRpt(d.snr); q.state = 'report'; this.setNext(`${q.call} ${my} ${q.rptSent}`); }
    else if (isRpt(x)) { q.rptRcvd = x; q.rptSent = q.rptSent || fmtRpt(d.snr); q.state = 'rreport'; this.setNext(`${q.call} ${my} R${q.rptSent}`); }
    else if (isRRpt(x)) { q.rptRcvd = x.slice(1); q.rptSent = q.rptSent || fmtRpt(d.snr); q.state = 'rr73'; this.setNext(`${q.call} ${my} RR73`); }
    else if (x === 'RRR' || x === 'RR73') { q.state = '73'; this.setNext(`${q.call} ${my} 73`); }
    else if (x === '73') { if (q.state === 'rr73' || q.state === 'done') { this.finish(); return; } q.state = '73'; this.setNext(`${q.call} ${my} 73`); }
  }
  sequence(list, idx) {
    if (!this.auto) return;
    const mine = list.filter(d => d.toMe && d.from);
    // Anrufer merken (auch wenn gerade ein QSO läuft – sie kommen danach dran)
    this.callers = this.callers || {};
    for (const d of mine) this.callers[d.from] = { d, at: clock.now() };
    const q = this.qso;
    // Gegenstation des gerade geloggten QSOs wiederholt ihren Rapport (hat unser RR73 nicht gehört): einmal RR73 nachschicken
    const again = mine.find(x => this.lastDone && x.from === this.lastDone.call && isRRpt(x.x || '') && clock.now() - this.lastDone.at < 120000);
    if (again && (!q || q.state === 'cq' || q.logged)) {
      delete this.callers[again.from];
      this.qso = { call: again.from, state: 'rr73', logged: true, again: true }; this.period = (again.slot + 1) % 2;
      this.setNext(`${again.from} ${this.myCall()} RR73`); this.txEnabled = true; this.push(); return;
    }
    if (q && q.call && !q.logged) {
      const d = mine.find(x => x.from === q.call);
      if (d && idx % 2 !== this.period) { delete this.callers[d.from]; this.handleToMe(d, d); this.push(); }
      return;
    }
    // frei (CQ läuft oder nichts los): jemand ruft mich -> automatisch antworten und TX einschalten
    if (!q || q.state === 'cq' || q.state === 'done' || q.logged) {
      const d = this.nextCaller();
      if (d) { this.startQsoWith(d); this.push(); }
    }
  }
  finish() {
    const q = this.qso; if (!q || !q.call || q.logged) { this.idle(); this.push(); return; }
    q.logged = true; q.state = 'done';
    this.done = this.done || {}; this.done[q.call] = clock.now(); this.lastDone = { call: q.call, at: clock.now() };
    const r = this.st.radio; const s = this.st.txSlice ? this.st.txSlice() : null;
    const dial = s ? s.freq : 0;
    try {
      const user = this.ctl ? this.ctl.user : null;
      if (!this.ctl) throw new Error('Kein Operator für das Log');
      const rec = this.st.logQso({ call: q.call, freq: dial, mode: this.mode, rstS: q.rptSent || '', rstR: q.rptRcvd || '', grid: q.grid || '', comment: `${this.mode} ${Math.round(this.txFreq)} Hz` }, this.ctl);
      this.st.broadcast({ t: 'notice', level: 'info', text: `FT8: ${q.call} geloggt (${q.rptSent || ''}/${q.rptRcvd || ''})` });
      this.st.sendToUser(this.ctl.user.name, { t: 'logChanged' });
      void rec; void r;
    } catch (e) { this.st.broadcast({ t: 'notice', level: 'error', text: 'FT8-Log: ' + e.message }); }
    this.idle(); this.push();
  }

  // ----- Senden -----
  actSlice() { const st = this.st.radio && this.st.radio.state; return st && st.slices ? st.slices.find(x => x.idx === st.activeSlice) || st.slices[0] || null : null; }
  sendSlice() { return (this.st.txSlice && this.st.txSlice()) || this.actSlice(); }
  // Warnung bei eingeschaltetem XIT (Flex): beim Start und beim Senden, je Wert einmal
  warnXit() {
    const s = this.sendSlice(), v = s && s.xit ? Math.round(s.xitFreq || 0) : 0;
    if (!v) { this.xitWarned = null; return; }
    if (this.xitWarned === v) return; this.xitWarned = v;
    const text = `XIT ist an (${v > 0 ? '+' : '−'}${Math.abs(v)} Hz) – FT8/FT4 sendet um diesen Wert versetzt`;
    this.st.log('FT8/FT4: ' + text); this.st.broadcast({ t: 'notice', level: 'warn', text: `${this.st.dev ? this.st.dev.name + ': ' : ''}${text}` });
  }
  txInfo(tone) {
    const s = this.sendSlice(); if (!s) return `TX-Ton ${tone} Hz`;
    const xit = s.xit === undefined ? '' : `, XIT ${s.xit ? Math.round(s.xitFreq || 0) + ' Hz' : 'aus'}`;
    return `Mode ${s.mode}, ${(s.freq / 1e6).toFixed(6)} MHz${xit}, TX-Ton ${tone} Hz`;
  }
  requireCtl(c) {
    if (!this.on_) throw new Error('FT8/FT4 ist nicht gestartet');
    if (!this.st.isController(c)) throw new Error('Nur wer die Kontrolle hat, darf FT8 senden');
    this.ctl = c;
  }
  async transmit(startAt) {
    const c = this.ctl; const msg = this.next; if (!c || !msg) return;
    if (c.ws.readyState !== 1 || !this.st.isController(c)) { this.txEnabled = false; this.push(); return; }
    const wave = await this.codec.generate(this.mode, this.txFreq, msg);
    const now = clock.now() / 1000;
    if (!this.txEnabled || this.next !== msg) return;
    if (now - startAt > LATE_START[this.mode]) return;
    // Tasten 0,3 s vor Signalbeginn
    await new Promise(r => setTimeout(r, Math.max(0, (startAt + 0.2 - clock.now() / 1000) * 1000)));
    if (!this.txEnabled || this.next !== msg) return;
    if (!this.st.keyFtx(c)) { this.txEnabled = false; this.push(); return; }
    this.warnXit(); const info = this.txInfo(Math.round(this.txFreq));
    this.sending = true; this.sentSlot = Math.round(startAt / SLOT[this.mode]); this.tries++;
    if (this.qso && (this.qso.state === 'rr73' || this.qso.state === '73') && this.tries === 1) this.pendingFinish = true;
    this.push();
    // Zeitleiste ab jetzt (Tasten): Stille bis zum Signalbeginn, dann die Aussendung
    const keyAt = clock.now() / 1000, sigAt = Math.max(startAt + 0.5, keyAt + 0.25);
    const lead = Math.round((sigAt - keyAt) * RATE), tl = new Float32Array(lead + wave.length + RATE / 10);
    for (let i = 0; i < wave.length; i++) tl[lead + i] = wave[i];   // Pegel erst beim Ausgeben (stream)
    if (this.st.radio.txPacketsReset) this.st.radio.txPacketsReset();
    // Kommt die Dekodierung erst nach Sendebeginn und ändert die nächste Aussendung (z. B. Anrufer auf CQ),
    // wird die veraltete Aussendung abgebrochen und die neue im selben Zeitschlitz verspätet gesendet (wie WSJT-X).
    const stale = () => this.next !== msg && clock.now() / 1000 - startAt < LATE_START[this.mode] - 0.3;
    const stats = await this.stream(tl, keyAt, () => this.st.tx && this.st.tx.kind === 'ftx' && !(this.haltNow && !this.txEnabled) && !stale());
    const aborted = this.next !== msg && stats.aborted && !!this.next;
    if (aborted) { this.pendingFinish = false; this.st.log(`FT8: „${msg}“ abgebrochen, jetzt „${this.next}“`); }
    this.st.log(`FT8 TX ${msg}: ${(wave.length / RATE).toFixed(1)} s, DT ${(sigAt - startAt - 0.5).toFixed(2)} s, ${info}, ${stats.text}`);
    this.haltNow = false;
    if (this.st.tx && this.st.tx.kind === 'ftx') this.st.unkey('FT8 fertig');
    this.sending = false;
    if (this.pendingFinish) { this.pendingFinish = false; this.finish(); }
    else if (this.qso && ['calling', 'report', 'rreport'].includes(this.qso.state)) {
      if (this.tries >= this.maxTries) { const who = this.qso.call; this.qso = null; this.st.broadcast({ t: 'notice', level: 'warn', text: `FT8: keine Antwort von ${who}` + (this.cqMode ? ' – weiter mit CQ' : ' – angehalten') }); this.idle(); }
    } else if (this.qso && this.qso.state === 'cq' && !this.cqMode && this.tries >= 20) { this.txEnabled = false; }
    this.push();
  }
  // Audio lückenlos und nach Uhrzeit ans Radio geben, mit dem gerade eingestellten Pegel (Änderungen weich über einen Block). Rückgabe: Statistik zu Vorlauf und Lücken.
  stream(tl, t0, alive) {
    return new Promise((done) => {
      let lvl = this.level / 100;
      let aborted = false, sent = 0, minAhead = Infinity, gaps = 0, ticks = 0, maxTick = 0, last = clock.now();
      const iv = setInterval(() => {
        const nowMs = clock.now(); maxTick = Math.max(maxTick, nowMs - last); last = nowMs; ticks++;
        if (!alive()) { clearInterval(iv); aborted = sent < tl.length; return finish(); }
        const now = nowMs / 1000, played = (now - t0) * RATE;
        if (sent > 0 && sent < tl.length) { const ahead = (sent - played) / RATE; if (ahead < 0) gaps++; if (ahead < minAhead) minAhead = ahead; }
        const want = Math.min(tl.length, Math.round(played + TX_LEAD * RATE));
        if (want > sent) {
          const blk = tl.slice(sent, want), to = this.level / 100, d = (to - lvl) / blk.length;
          for (let i = 0; i < blk.length; i++) blk[i] *= d ? lvl + d * (i + 1) : lvl;
          lvl = to; this.st.radio.txAudio(blk); sent = want;
        }
        if (sent >= tl.length && played >= tl.length) { clearInterval(iv); finish(); }
      }, 5);
      const finish = () => {
        if (this.st.radio.txFlush) this.st.radio.txFlush();
        const pk = this.st.radio.txPackets ? this.st.radio.txPackets() : null;
        done({ gaps, minAhead, aborted, text: `Vorlauf min ${isFinite(minAhead) ? Math.round(minAhead * 1000) : '–'} ms, Lücken ${gaps}, längster Timer-Abstand ${maxTick} ms` + (pk ? `, ${pk}` : '') });
      };
    });
  }
  // Prüfton (1500 Hz, 5 s) über denselben Weg wie FT8 – zeigt, ob das Sendeaudio sauber ankommt
  async testTone(c) {
    if (!this.st.isController(c)) throw new Error('Nur mit Kontrolle');
    if (this.testing || this.sending) throw new Error('Es wird bereits gesendet');
    if (!this.st.keyFtx(c)) throw new Error('Senden nicht erlaubt');
    this.testing = true; this.push();
    const n = RATE * 5, lead = Math.round(0.25 * RATE), tl = new Float32Array(lead + n + RATE / 10);
    for (let i = 0; i < n; i++) { const env = Math.min(1, i / 120, (n - i) / 120); tl[lead + i] = env * Math.sin(2 * Math.PI * 1500 * i / RATE); }
    if (this.st.radio.txPacketsReset) this.st.radio.txPacketsReset();
    const stats = await this.stream(tl, clock.now() / 1000, () => this.st.tx && this.st.tx.kind === 'ftx' && this.testing);
    if (this.st.tx && this.st.tx.kind === 'ftx') this.st.unkey('FT8 fertig');
    this.testing = false; this.push();
    const txt = `Prüfton 1500 Hz: ${stats.text}`;
    this.st.log(txt); this.st.broadcast({ t: 'notice', level: stats.gaps ? 'warn' : 'info', text: txt });
  }
  haltTx(reason) {
    this.testing = false;
    this.txEnabled = false; this.haltNow = true;
    if (this.st.tx && this.st.tx.kind === 'ftx') this.st.unkey(reason || 'FT8 angehalten');
    this.sending = false; this.push();
  }

  // ----- Befehle aus dem Browser -----
  async command(c, m) {
    switch (m.action) {
      case 'start': if (!this.st.isController(c)) throw new Error('Nur mit Kontrolle'); return this.start(c, m.mode);
      case 'stop': if (!this.st.isController(c)) throw new Error('Nur mit Kontrolle'); return this.stop('FT8 beendet');
      case 'answer': return this.answer(c, { slot: +m.slot, snr: +m.snr, freq: +m.freq, msg: String(m.msg || '').toUpperCase().slice(0, 40) });
      case 'cq': return this.cq(c, m.on);
      case 'halt': this.cqMode = false; this.haltTx('FT8 angehalten'); return;
      case 'test': return this.testTone(c);
      case 'enable': this.requireCtl(c); this.txEnabled = !!m.on; if (!m.on) { this.cqMode = false; this.haltTx('FT8 angehalten'); } this.push(); return;
      case 'set': {
        // Der Sendepegel gilt auch für den Prüfton und die Sprache, deshalb geht er auch ohne laufendes FT8
        if (m.level !== undefined) { if (!this.st.isController(c)) throw new Error('Nur mit Kontrolle'); this.level = Math.max(5, Math.min(100, Math.round(+m.level) || 60)); this.st.saveTone(this.level); if (!this.on_) return this.push(); }
        this.requireCtl(c);
        if (m.txFreq !== undefined) this.txFreq = Math.max(200, Math.min(3000, Math.round(+m.txFreq)));
        if (m.rxFreq !== undefined) this.rxFreq = Math.max(100, Math.min(3200, Math.round(+m.rxFreq)));
        if (m.period !== undefined) this.period = +m.period ? 1 : 0;
        if (m.auto !== undefined) this.auto = !!m.auto;
        if (m.maxTries !== undefined) this.maxTries = Math.max(1, Math.min(15, Math.round(+m.maxTries)));
        if (m.next !== undefined) { const t = String(m.next).toUpperCase().replace(/[^A-Z0-9 +\-\/<>.?]/g, '').slice(0, 37).trim(); this.setNext(t); if (!t) this.qso = null; }
        if (m.mode !== undefined && m.mode !== this.mode) { this.stop('Modus gewechselt'); await this.start(c, m.mode); }
        this.push(); return;
      }
      case 'clearQso': this.requireCtl(c); this.qso = null; this.setNext(''); if (this.cqMode) { this.toCq(); this.push(); } else this.haltTx('QSO verworfen'); return;
    }
  }
}

module.exports = { Ftx, DIAL };
