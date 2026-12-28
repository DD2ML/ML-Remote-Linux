'use strict';
// Icom RC-28 (WebHID), Lynovation CTR2-MIDI (Web MIDI) und FlexRadio FlexControl (Web Serial) als Bedienknopf im Browser.
// Einstellungen je Benutzer (Gateway, knobs.json), Gerätefreigabe je Browser.
//
// RC-28, Eingang 32 Byte ohne Report-ID: [0]=1, [1]=Impulse seit dem letzten Report, [3]=Richtung (1 rechts, 2 links),
//   [5]=Tasten, 0 = gedrückt: Bit 0 TRANSMIT, Bit 1 F-1, Bit 2 F-2. Ausgang: [0]=1, [1]=LEDs, 0 = an: Bit 0 TX, 1 F-1, 2 F-2, 3 LINK.
// CTR2-MIDI: CC 100 drehen (WheelA: 64 ± 1/10/50 je nach Tempo), CC 101 drücken und drehen (0–127). Tasten senden erst beim Loslassen:
//   Note 1–6 kurz, 11–16 lang; Buchse 20/21 bzw. 30/31. Mit „Extended BTN mode“: 1–24 kurz, 25–48 lang (je 6 pro Knopfmodus), Buchse 96–99.
// FlexControl: COM-Port 9600 8N1 (USB 2192:0010), Text mit „;“: U/D eine Rastung, U02–U06/D02–D06 schneller, X1S/X1C/X1L … X3L Taste kurz/doppelt/lang.
const FC_USB = { usbVendorId: 0x2192, usbProductId: 0x0010 }, FC_ACCEL = [1, 1, 2, 4, 8, 12, 20], FC_RIT_MAX = 100;   // RIT höchstens in 100-Hz-Schritten
const isFcPort = (p) => { const i = p.getInfo ? p.getInfo() : {}; return i.usbVendorId === FC_USB.usbVendorId && i.usbProductId === FC_USB.usbProductId; };
const KNOB_DEF = {
  fc: { on: false, rev: false, accel: true, x1s: 'step', x1c: 'ab', x1l: 'bandup', x2s: 'target', x2c: 'ritclr', x2l: 'banddn', x3s: 'split', x3c: 'atob', x3l: 'rit' },
  rc28: { on: false, rev: false, tx: 'ptt', f1: 'step', f1l: 'split', f2: 'ab', f2l: 'mode' },
  ctr2: { on: false, rev: false, ext: false, push: 'vol', jack: 'ptt', b1: 'step', b1l: 'split', b2: 'ab', b2l: 'mode', b3: 'bandup', b3l: 'none', b4: 'banddn', b4l: 'none', b5: 'm1', b5l: 'none', b6: 'm2', b6l: 'none' }
};
const KNOB_LONG = 600, KNOB_HOLD = 700;   // ms: langer Druck am RC-28; so lange gilt beim Drehen die eigene Frequenz statt überholter Rückmeldungen

// Kontakte, die „halten = senden“ bedeuten (Fußschalter, RC-28, CTR2-Buchse): gesendet wird, solange einer davon geschlossen ist
const Held = new Set();

const Knob = {
  cfg: JSON.parse(JSON.stringify(KNOB_DEF)), owner: false, last: null, srv: 0, holdT: null, msgT: 0,
  st: { rc28: 'off', ctr2: 'off', fc: 'off' }, ev: { rc28: '', ctr2: '', fc: '' },
  target: 0, lastB: null, srvB: 0, holdB: null, rit: null, ser: null, serGen: 0,
  dev: null, gen: 0, btn: 7, lp: {}, led: -1,
  midi: null, port: null, notes: new Set(), cc: {},
  hidOk() { return window.isSecureContext && 'hid' in navigator; },
  midiOk() { return window.isSecureContext && 'requestMIDIAccess' in navigator; },
  serOk() { return window.isSecureContext && 'serial' in navigator; },
  any() { return this.cfg.rc28.on || this.cfg.ctr2.on || this.cfg.fc.on; },
  live() { return this.owner && S.view !== 'profile' && S.view !== 'admin'; },   // im Profil wird nur angezeigt, nicht bedient

  // ----- PTT -----
  hold(src, on, lost) {
    if (on) { Held.add(src); if (this.live()) PTT.footDown(); return; }
    if (Held.delete(src) && !Held.size) PTT.footUp(lost, PTT_TAIL);
  },

  // ----- Abstimmen -----
  ctl() { if (isCtl()) return true; const n = performance.now(); if (!this.msgT || n - this.msgT > 3000) { this.msgT = n; toast(S.st.controller ? t('controlBy', { u: S.st.controller }) : t('noControl'), 'warn'); } return false; },
  turn(n) {
    if (!n || !this.live() || !this.ctl()) return;
    const a = act(); if (!a || !a.freq) return;
    const l = this.last, fresh = l && l.radio === S.radioId && l.idx === a.idx && performance.now() - l.t < KNOB_HOLD;
    if (fresh) a.freq = l.f; else this.srv = a.freq;
    tuneSteps(n);
    this.last = { radio: S.radioId, idx: a.idx, f: a.freq, t: performance.now() };
    if (document.hidden) radioCmd({ cmd: 'tune', hz: a.freq });   // im Hintergrund laufen die Zeitgeber der Seite zu langsam
    clearTimeout(this.holdT); this.holdT = setTimeout(() => this.settle(), KNOB_HOLD);
  },
  // Rückmeldung vom Gateway während des Drehens: merken, aber die eigene Frequenz weiter anzeigen
  onSlices(full) {
    const l = this.last; if (!l) return;
    const a = act(); if (full || !a || a.idx !== l.idx || l.radio !== S.radioId) { this.last = null; clearTimeout(this.holdT); return; }
    this.srv = a.freq; a.freq = l.f;
  },
  settle() {   // fertig gedreht: ab jetzt gilt wieder das Radio (auch wenn es die Frequenz abgelehnt hat)
    const l = this.last, a = act(); this.last = null; if (!l || !a || a.idx !== l.idx || l.radio !== S.radioId) return;
    if (this.srv && a.freq !== this.srv) { a.freq = this.srv; renderRadio(); }
  },
  // VFO B und RIT (Ziel des FlexControl). Beim Drehen gilt wie bei A die eigene Frequenz statt überholter Rückmeldungen
  setB(f) { const r = S.radio; if (r.split && r.splitIdx != null) { const b = r.slices.find(x => x.idx === r.splitIdx); if (b) b.freq = f; } else r.freqB = f; },
  needB() { if (hzB()) return true; this.hint(S.radio.caps && S.radio.caps.slices ? t('kbNoSplit') : t('kbNoB')); return false; },
  hint(txt) { const n = performance.now(); if (this.hintT && n - this.hintT < 3000) return; this.hintT = n; toast(txt, 'warn'); },
  turnB(n) {
    if (!n || !this.live() || !this.ctl() || !this.needB()) return;
    const l = this.lastB; if (l && l.radio === S.radioId && performance.now() - l.t < KNOB_HOLD) this.setB(l.f); else this.srvB = hzB();
    tuneStepsB(n); this.lastB = { radio: S.radioId, f: hzB(), t: performance.now() };
    if (document.hidden) radioCmd({ cmd: 'tuneB', hz: this.lastB.f });
    clearTimeout(this.holdB); this.holdB = setTimeout(() => this.settleB(), KNOB_HOLD);
  },
  onB(full) {
    const l = this.lastB; if (!l) return; const f = hzB(); if (full || !f || l.radio !== S.radioId) { this.lastB = null; clearTimeout(this.holdB); return; }
    this.srvB = f; this.setB(l.f);
  },
  settleB() { const l = this.lastB; this.lastB = null; if (!l || l.radio !== S.radioId || !hzB()) return; if (this.srvB && hzB() !== this.srvB) { this.setB(this.srvB); renderVfoB(); } },
  ritHz() { const a = act() || {}; return S.radio.ritOffset !== undefined ? S.radio.ritOffset : a.ritFreq || 0; },
  turnRit(n) {
    if (!n || !this.live() || !this.ctl() || !act()) return; const now = performance.now(), l = this.rit;
    const f = Math.max(-9990, Math.min(9990, (l && l.radio === S.radioId && now - l.t < KNOB_HOLD ? l.f : this.ritHz()) + n * Math.min(S.step, FC_RIT_MAX)));
    this.rit = { radio: S.radioId, f, t: now }; const send = () => radioCmd({ cmd: 'ritHz', hz: f });
    if (document.hidden) return send(); throttle('rit', send, 60); clearTimeout(this.ritT); this.ritT = setTimeout(send, 120);
  },
  volume(v) {   // Regler folgt dem Knopf in kleinen Schritten, damit die Lautstärke beim ersten Drehen nicht springt
    if (!this.live()) return;
    const s = $('#volSl'), max = +s.max, want = Math.round(v / 127 * max), cur = +s.value;
    s.value = cur + Math.max(-6, Math.min(6, want - cur)); Audio_.setVol();
  },

  // ----- Funktionen -----
  run(act_) {
    if (!act_ || act_ === 'none' || act_ === 'ptt' || !this.live()) return;
    if (act_ === 'step') { S.step = S.step === 10 ? 100 : S.step === 100 ? 1000 : 10; localStorage.setItem('mlr_step', S.step); $('#stepSel').value = S.step; renderStInfo(); return; }
    if (/^target/.test(act_)) { this.target = act_ === 'target' ? (this.target + 1) % 3 : { targetA: 0, targetB: 1, targetRit: 2 }[act_]; return this.showState('fc'); }
    if (!this.ctl()) return;
    if (/^m\d+$/.test(act_)) return sendMacro(+act_.slice(1) - 1);
    if (S.radio.tx || S.st.tx) return;   // der FT-2000 meldet das Senden erst später
    const a = act(); if (!a) return;
    if (act_ === 'split') $('#splitBtn').click();
    else if (act_ === 'ab') { if (this.needB()) $('#swapBtn').click(); }
    else if (act_ === 'atob') { if (this.needB()) radioCmd({ cmd: 'copyAB' }); }
    else if (act_ === 'rit') radioCmd({ cmd: 'option', key: 'rit', val: !a.rit });
    else if (act_ === 'ritclr') { this.rit = null; clearTimeout(this.ritT); radioCmd({ cmd: 'ritHz', hz: 0 }); }
    else if (act_ === 'nb' || act_ === 'nr') radioCmd({ cmd: 'option', key: act_, val: !a[act_] });
    else if (act_ === 'rxant') { if (S.radio.rxAnt === undefined) this.hint(t('kbNoRxAnt')); else radioCmd({ cmd: 'rxAnt', on: !S.radio.rxAnt }); }
    else if (act_ === 'filter') { const c = [250, 400, 2400], bw = Math.abs((a.filterHi || 0) - (a.filterLo || 0)), i = c.reduce((m, x, k) => Math.abs(x - bw) < Math.abs(c[m] - bw) ? k : m, 0); radioCmd({ cmd: 'filter', width: c[(i + 1) % 3] }); }
    else if (act_ === 'mode') { const c = ['LSB', 'USB', 'CW', 'DATA', 'AM', 'FM'].filter(m => S.radio.modes.includes(m)); if (c.length) radioCmd({ cmd: 'mode', mode: c[(c.indexOf(a.mode) + 1) % c.length] }); }
    else if (act_ === 'bandup' || act_ === 'banddn') {
      const n = BANDS.length, cur = bandOf(a.freq), k = a.freq / 1000, i = cur ? BANDS.findIndex(b => b[0] === cur[0]) : -1;
      let to; if (i >= 0) to = act_ === 'bandup' ? (i + 1) % n : (i + n - 1) % n;
      else { const up = BANDS.findIndex(b => b[1] > k); to = act_ === 'bandup' ? (up < 0 ? 0 : up) : (up < 0 ? n - 1 : (up + n - 1) % n); }
      gotoBand(BANDS[to]);
    }
  },
  note(d, txt) { this.ev[d] = txt; if (S.view === 'profile') this.showState(d); },

  // ----- RC-28 -----
  async hidConnect() {
    if (!this.cfg.rc28.on || !this.owner || this.dev) return;
    if (!this.hidOk()) return this.set('rc28', 'unsup');
    const my = ++this.gen; let d; await this.closing; if (my !== this.gen) return;   // erst das Schließen von vorhin abwarten
    try { d = (await navigator.hid.getDevices()).find(x => x.vendorId === 0x0C26 && x.productId === 0x001E); } catch {}
    if (my !== this.gen) return;
    if (!d) return this.set('rc28', 'none');
    try { if (!d.opened) await d.open(); } catch { if (my === this.gen) this.set('rc28', 'busy'); return; }
    if (my !== this.gen) { if (this.dev !== d) d.close().catch(() => {}); return; }
    this.dev = d; this.btn = 7; this.led = -1; d.oninputreport = (e) => { if (this.dev === d) this.hidReport(new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength)); };
    this.set('rc28', 'ready'); this.leds();
  },
  hidClose(s, lost) {
    this.gen++; const d = this.dev; this.dev = null; for (const k in this.lp) clearTimeout(this.lp[k]); this.lp = {};
    for (const k of ['tx', 'f1', 'f2']) this.hold('rc28' + k, false, lost);
    if (d) { d.oninputreport = null; const off = () => d.close().catch(() => {}); if (d.opened) this.closing = Promise.race([this.sendLed(d, 15).catch(() => {}), new Promise(r => setTimeout(r, 300))]).then(off); }
    this.set('rc28', s);
  },
  hidReport(b) {
    if (b.length < 6 || b[0] !== 1) return;
    const bt = b[5] & 7, ch = bt ^ this.btn; this.btn = bt;
    [['tx', 1, 'TRANSMIT'], ['f1', 2, 'F-1'], ['f2', 4, 'F-2']].forEach(([k, m, n]) => { if (ch & m) this.hidKey(k, !(bt & m), n); });
    if (bt !== 7 || !b[1] || (b[3] !== 1 && b[3] !== 2)) return;   // bei gedrückter Taste verstellt der Knopf nichts
    const n = (b[3] === 1 ? 1 : -1) * b[1]; this.note('rc28', t('kbTurn') + ' ' + (n > 0 ? '+' : '−') + Math.abs(n));
    this.turn(this.cfg.rc28.rev ? -n : n);
  },
  hidKey(k, down, name) {
    const c = this.cfg.rc28, s = c[k], l = c[k + 'l'] || 'none';
    this.note('rc28', name + (down ? ' ▼' : ' ▲'));
    if (s === 'ptt') return this.hold('rc28' + k, down);
    if (l === 'none') { if (down) this.run(s); return; }
    if (down) this.lp[k] = setTimeout(() => { delete this.lp[k]; this.note('rc28', name + ' ' + t('kbLong')); this.run(l); }, KNOB_LONG);
    else if (this.lp[k]) { clearTimeout(this.lp[k]); delete this.lp[k]; this.run(s); }
  },
  sendLed(d, v) {
    let n = 32; for (const c of d.collections || []) for (const r of c.outputReports || []) if (!r.reportId) { const bits = (r.items || []).reduce((x, i) => x + i.reportSize * i.reportCount, 0); if (bits >= 16) n = bits / 8; }
    const o = new Uint8Array(n); o[0] = 1; o[1] = v; return d.sendReport(0, o);
  },
  leds() {   // TX beim Senden, F-1/F-2 bei eingeschaltetem Split, LINK solange verbunden
    if (!this.dev) return;
    const c = this.cfg.rc28, lit = (x) => x === 'split' && !!S.radio.split; let v = 7;
    if (S.st.tx || S.radio.tx) v &= ~1; if (lit(c.f1) || lit(c.f1l)) v &= ~2; if (lit(c.f2) || lit(c.f2l)) v &= ~4;
    if (v !== this.led) { this.led = v; this.sendLed(this.dev, v).catch(() => {}); }
  },
  async hidChoose() {
    if (!this.hidOk()) return;
    try { const r = await navigator.hid.requestDevice({ filters: [{ vendorId: 0x0C26, productId: 0x001E }] }); if (!r.length) return; } catch (e) { return toast(e.message, 'error'); }
    this.hidClose('none'); this.hidConnect();
  },

  // ----- FlexControl -----
  async serConnect() {
    clearTimeout(this.serT); if (!this.cfg.fc.on || !this.owner || this.ser) return;
    if (!this.serOk()) return this.set('fc', 'unsup');
    const my = ++this.serGen; let p; await this.serClosing; if (my !== this.serGen) return;
    try { p = (await navigator.serial.getPorts()).find(isFcPort); } catch {}
    if (my !== this.serGen) return;
    if (!p) return this.set('fc', 'none');
    try { await p.open({ baudRate: 9600 }); } catch { if (my === this.serGen) { this.set('fc', 'busy'); this.serT = setTimeout(() => this.serConnect(), 3000); } return; }
    if (my !== this.serGen) { p.close().catch(() => {}); return; }
    this.ser = p; this.set('fc', 'ready'); this.serRead(p, my);
  },
  async serRead(p, my) {
    let buf = '', bad = 0;
    while (my === this.serGen && p.readable && bad < 20) {   // nach einem Übertragungsfehler liefert der Port einen neuen Datenstrom
      const rd = this.serRd = p.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await rd.read(); if (done || my !== this.serGen) break; bad = 0;
          for (const c of value) { if (c === 59) { if (buf) this.serMsg(buf); buf = ''; } else if (c > 32 && c < 127) buf = (buf + String.fromCharCode(c)).slice(-16); }
        }
      } catch { bad++; buf = ''; } finally { try { rd.releaseLock(); } catch {} }
    }
    if (my === this.serGen) { this.serClose('none'); this.serT = setTimeout(() => this.serConnect(), 2000); }
  },
  serClose(s) {
    this.serGen++; clearTimeout(this.serT); const p = this.ser, rd = this.serRd; this.ser = null; this.serRd = null;
    if (p) this.serClosing = Promise.race([(async () => { try { await rd.cancel(); } catch {} try { rd.releaseLock(); } catch {} try { await p.close(); } catch {} })(), new Promise(r => setTimeout(r, 1000))]);
    this.set('fc', s);
  },
  serMsg(m) {
    const c = this.cfg.fc; let x;
    if ((x = /^([UD])(\d{0,2})$/.exec(m))) {
      let n = c.accel ? FC_ACCEL[Math.min(6, +x[2] || 1)] : 1; if (x[1] === 'D') n = -n;
      this.note('fc', t('kbTurn') + ' ' + (n > 0 ? '+' : '−') + Math.abs(n)); if (c.rev) n = -n;
      return this.target === 2 ? this.turnRit(n) : this.target === 1 ? this.turnB(n) : this.turn(n);
    }
    if ((x = /^X([123])([SCL])$/.exec(m))) { this.note('fc', 'AUX ' + x[1] + ' ' + t({ S: 'kbShort', C: 'kbDouble', L: 'kbLong' }[x[2]])); return this.run(c[('x' + x[1] + x[2]).toLowerCase()]); }
    if (/^[SCL]$/.test(m)) this.note('fc', t('kbKnobPress') + ' – ' + t('kbUnused'));
  },
  async serChoose() {
    if (!this.serOk()) return;
    try { await navigator.serial.requestPort({ filters: [FC_USB] }); } catch (e) { if (e.name !== 'NotFoundError') toast(e.message, 'error'); return; }
    this.serClose('none'); this.serConnect();
  },

  // ----- CTR2-MIDI -----
  async midiConnect(gesture) {
    if (!this.cfg.ctr2.on || !this.owner) return;
    if (!this.midiOk()) return this.set('ctr2', 'unsup');
    if (!this.midi) {
      let perm = 'prompt'; try { perm = (await navigator.permissions.query({ name: 'midi' })).state; } catch {}
      if (perm !== 'granted' && !gesture) return this.set('ctr2', 'none');   // ohne Klick nicht nach der Freigabe fragen
      try { this.midi = await navigator.requestMIDIAccess(); } catch { return this.set('ctr2', 'denied'); }
      this.midi.onstatechange = () => this.midiPort();
    }
    this.midiPort();
  },
  midiPort() {
    if (!this.midi || !this.cfg.ctr2.on || !this.owner) return;
    const p = [...this.midi.inputs.values()].find(i => i.state === 'connected' && /CTR2|XIAO/i.test(i.name || ''));
    if (p === this.port) { if (!p) this.set('ctr2', 'none'); return; }
    this.midiClose('none', true); if (!p) return;
    this.port = p; p.onmidimessage = (e) => { if (this.port === p) this.midiMsg(e.data); };
    p.open().then(() => { if (this.port === p) this.set('ctr2', 'ready'); }, () => { if (this.port === p) this.midiClose('busy', true); });
  },
  midiClose(s, lost) {
    const p = this.port; this.port = null; if (p) { p.onmidimessage = null; if (p.state === 'connected') p.close().catch(() => {}); }
    this.notes.clear(); this.hold('ctr2', false, lost); this.set('ctr2', s);
  },
  midiMsg(d) {
    if (d.length < 3) return; const ty = d[0] & 0xF0, n = d[1], v = d[2], c = this.cfg.ctr2;
    if (ty === 0xB0) {
      if (n === 100) {   // WheelA um 64; WheelB sendet 1 und 126/127
        const s = v === 1 ? 1 : v >= 126 ? -1 : v - 64; if (!s) return;
        this.note('ctr2', t('kbTurn') + ' ' + (s > 0 ? '+' : '−') + Math.abs(s)); return this.turn(c.rev ? -s : s);
      }
      if (n === 101) { this.note('ctr2', t('kbPush') + ' ' + v); if (c.push === 'vol') this.volume(v); return; }
      return this.note('ctr2', 'CC ' + n + ' – ' + t('kbUnused'));
    }
    const on = ty === 0x90 && v > 0, off = ty === 0x80 || (ty === 0x90 && !v); if (!on && !off) return;
    // Diese Nummern gibt es nur im „Extended BTN mode“: umschalten, sonst würden Tasten als Buchse gelten
    if (on && !c.ext && ((n >= 7 && n <= 10) || (n >= 17 && n <= 19) || (n >= 22 && n <= 29) || (n >= 32 && n <= 48))) { c.ext = true; this.notes.clear(); this.hold('ctr2', false, true); this.save(); this.show(); toast(t('kbExtFound'), 'warn'); }
    const jack = n >= 96 && n <= 99 || (!c.ext && (n === 20 || n === 21 || n === 30 || n === 31));
    if (jack) {
      if (on && !this.notes.has(n)) this.notes.add(n); else this.notes.delete(n);   // gleiche Nummer noch einmal ohne Ende dazwischen: loslassen
      this.note('ctr2', t('kbJack') + (this.notes.size ? ' ▼' : ' ▲'));
      if (c.jack === 'ptt' || !this.notes.size) { if (this.notes.size && Held.has('ctr2')) return; this.hold('ctr2', this.notes.size > 0); }
      return;
    }
    if (off) return;
    let b = 0, long = false;
    if (c.ext) { if (n >= 1 && n <= 48) { b = (n - 1) % 6 + 1; long = n > 24; } } else if (n >= 1 && n <= 6) b = n; else if (n >= 11 && n <= 16) { b = n - 10; long = true; }
    if (!b) return this.note('ctr2', 'Note ' + n + ' – ' + t('kbUnused'));
    this.note('ctr2', 'BTN' + b + (long ? ' ' + t('kbLong') : '')); this.run(c['b' + b + (long ? 'l' : '')]);
  },
  async midiChoose() { if (!this.midiOk()) return; if (this.midi) return this.midiPort(); await this.midiConnect(true); },

  // ----- Nur ein Fenster bedient: das zuletzt benutzte -----
  claim() {
    if (this.owner || !this.any() || this.claiming || !navigator.locks) return;
    this.claiming = true;
    navigator.locks.request('mlr-knob', document.hasFocus() ? { steal: true } : { ifAvailable: true }, (lock) => lock && new Promise((res) => { this.free = res; this.claiming = false; this.owner = true; this.hidConnect(); this.midiConnect(); this.serConnect(); }))
      .catch(() => {}).finally(() => { this.claiming = false; if (this.owner) { this.owner = false; this.closeAll('other'); } });
  },
  closeAll(s) { this.hidClose(this.cfg.rc28.on ? s : 'off', true); this.midiClose(this.cfg.ctr2.on ? s : 'off', true); this.serClose(this.cfg.fc.on ? s : 'off'); },
  apply() {
    if (!this.any()) { if (this.owner) { this.owner = false; this.free(); } this.closeAll('off'); return this.show(); }
    if (!this.owner) { for (const d of ['rc28', 'ctr2', 'fc']) this.set(d, !this.cfg[d].on ? 'off' : (d === 'rc28' ? this.hidOk() : d === 'fc' ? this.serOk() : this.midiOk()) ? 'other' : 'unsup'); this.claim(); return this.show(); }
    if (!this.cfg.rc28.on) this.hidClose('off'); else if (!this.dev) this.hidConnect();
    if (!this.cfg.ctr2.on) this.midiClose('off'); else if (!this.port) this.midiConnect();
    if (!this.cfg.fc.on) this.serClose('off'); else if (!this.ser) this.serConnect();
    this.led = -1; this.leds(); this.show();
  },
  set(d, s) { this.st[d] = s; this.showState(d); },

  // ----- Einstellungen -----
  async load() {
    try { const r = await api('/api/me/knobs'); for (const d in KNOB_DEF) this.cfg[d] = { ...KNOB_DEF[d], ...((r.knobs || {})[d] || {}) }; } catch {}
    this.apply();
  },
  save() { api('/api/me/knobs', { method: 'PUT', body: this.cfg }).catch(e => toast(e.message, 'error')); },
  showState(d) {
    const s = this.st[d]; if (d === 'fc') renderStInfo();
    const txt = t({ ready: 'kbReady', none: 'kbNone', busy: 'kbBusy', denied: 'kbDenied', unsup: { rc28: 'kbUnsupHid', fc: 'kbUnsupSer' }[d] || 'kbUnsupMidi', other: 'kbOther' }[s] || 'kbOff');
    const e = $('#kb-' + d + '-st'); if (e) { e.className = 'ptthint ' + (s === 'ready' ? 'ok' : 'warn'); e.textContent = txt + (s === 'ready' && this.ev[d] ? ' · ' + this.ev[d] : ''); }
    const n = $('#knobSt'); if (n) { const L = [['rc28', 'RC-28'], ['ctr2', 'CTR2'], ['fc', 'FlexControl']].filter(([k]) => this.cfg[k].on); n.classList.toggle('hidden', !L.length); n.className = 'footst small ' + (L.every(([k]) => this.st[k] === 'ready') ? 'ok' : 'warn') + (L.length ? '' : ' hidden'); n.textContent = L.map(([k, x]) => x + ' ' + (this.st[k] !== 'ready' ? '–' : k === 'fc' ? '→ ' + ['A', 'B', 'RIT'][this.target] : '✓')).join(' · '); }
  },
  show() {
    const box = $('#knobBox'); if (!box) return;
    const names = { none: t('kbNo'), ptt: t('kbPtt'), step: t('kbStep'), split: 'Split', ab: 'A/B', mode: t('kbMode'), bandup: t('kbBandUp'), banddn: t('kbBandDn'), target: t('kbTarget'), targetA: t('kbTargetX') + ' VFO A', targetB: t('kbTargetX') + ' VFO B', targetRit: t('kbTargetX') + ' RIT', atob: 'A → B', rit: t('kbRit'), ritclr: t('kbRitClr'), filter: 'Filter 250/400/2400', nb: 'NB', nr: 'NR', rxant: 'RX ANT (K3S, FT-2000)' };
    const base = ['none', 'step', 'split', 'ab', 'mode', 'bandup', 'banddn'], mac = macros().map((m, i) => ['m' + (i + 1), `CW F${i + 1}: ${m[0]}`]);
    const sel = (d, k, label, list, withMac) => h('label', {}, h('span', {}, label), h('select', { id: `kb-${d}-${k}`, onchange: (e) => { this.closeHeld(d); this.cfg[d][k] = e.target.value; this.save(); this.apply(); } },
      ...list.map(x => h('option', { value: x, selected: this.cfg[d][k] === x }, k === 'push' && x === 'vol' ? t('kbVol') : names[x])), ...(withMac ? mac.map(([v, n]) => h('option', { value: v, selected: this.cfg[d][k] === v }, n)) : [])));
    const chk = (d, k, label) => h('label', { class: 'switch small' }, h('input', { type: 'checkbox', id: `kb-${d}-${k}`, checked: this.cfg[d][k], onchange: (e) => { this.closeHeld(d); this.cfg[d][k] = e.target.checked; this.save(); this.apply(); } }), h('span', {}, label));
    const sec = (d, name, ok, choose, fields, help) => h('div', { class: 'footsec' }, chk(d, 'on', name + ' ' + t('kbUse')),
      this.cfg[d].on ? h('div', {}, h('div', { id: `kb-${d}-st`, class: 'ptthint', 'aria-live': 'polite' }), h('button', { type: 'button', class: 'btn small', disabled: !ok, onclick: () => choose() }, t('kbChoose')), h('div', { class: 'fgrid' }, ...fields), chk(d, 'rev', t('kbRev')), d === 'ctr2' ? chk(d, 'ext', t('kbExt')) : d === 'fc' ? chk(d, 'accel', t('kbAccel')) : '', h('div', { class: 'muted small' }, help)) : '');
    const fcAct = ['none', 'step', 'target', 'targetA', 'targetB', 'targetRit', 'split', 'ab', 'atob', 'rit', 'ritclr', 'mode', 'filter', 'bandup', 'banddn', 'nb', 'nr', 'rxant'];
    const pb = ['none', 'ptt', ...base.slice(1)], S1 = ' ' + t('kbShort'), S2 = ' ' + t('kbLong');
    box.replaceChildren(
      sec('rc28', 'Icom RC-28', this.hidOk(), () => this.hidChoose(), [sel('rc28', 'tx', 'TRANSMIT', pb, true), h('span', {}), sel('rc28', 'f1', 'F-1' + S1, pb, true), sel('rc28', 'f1l', 'F-1' + S2, base, true), sel('rc28', 'f2', 'F-2' + S1, pb, true), sel('rc28', 'f2l', 'F-2' + S2, base, true)], t('kbHelpRc')),
      sec('ctr2', 'CTR2-MIDI', this.midiOk(), () => this.midiChoose(), [sel('ctr2', 'push', t('kbPush'), ['none', 'vol']), sel('ctr2', 'jack', t('kbJack'), ['none', 'ptt']),
        ...[1, 2, 3, 4, 5, 6].flatMap(i => [sel('ctr2', 'b' + i, 'BTN' + i + S1, base, true), sel('ctr2', 'b' + i + 'l', 'BTN' + i + S2, base, true)])], t('kbHelpCtr')),
      sec('fc', 'FlexControl', this.serOk(), () => this.serChoose(), [1, 2, 3].flatMap(i => [['s', S1], ['c', ' ' + t('kbDouble')], ['l', S2]].map(([k, l]) => sel('fc', 'x' + i + k, 'AUX ' + i + l, fcAct, true))), t('kbHelpFc')));
    this.showState('rc28'); this.showState('ctr2'); this.showState('fc');
  },
  // Belegung geändert, während etwas gedrückt ist: nichts darf weiter senden
  closeHeld(d) { if (d === 'fc') return; if (d === 'ctr2') { this.notes.clear(); this.hold('ctr2', false, true); } else for (const k of ['tx', 'f1', 'f2']) this.hold('rc28' + k, false, true); },
  init() {
    if (this.hidOk()) {
      navigator.hid.addEventListener('connect', () => this.hidConnect());
      navigator.hid.addEventListener('disconnect', (e) => { if (e.device === this.dev) this.hidClose('none', true); });
    }
    if (this.serOk()) {
      navigator.serial.addEventListener('connect', () => this.serConnect());
      navigator.serial.addEventListener('disconnect', (e) => { if (e.target === this.ser) this.serClose('none'); });
    }
    window.addEventListener('focus', () => this.claim());
    this.load();
  }
};
