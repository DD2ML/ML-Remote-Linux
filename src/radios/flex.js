'use strict';
// FlexRadio 6000/8000 über die SmartSDR-TCP-API (Port 4992) und VITA-49 über UDP.
// Das Gateway meldet sich als eigener GUI-Client an (belegt einen multiFLEX-Platz).
const net = require('net');
const dgram = require('dgram');
const RadioBase = require('./base');
const vita = require('./vita');
const { Decimator, Interpolator } = require('../dsp');

const MODES = ['LSB', 'USB', 'CW', 'AM', 'SAM', 'FM', 'NFM', 'DIGU', 'DIGL', 'RTTY'];
const FILTERS = { LSB: [1800, 2400, 2700, 3000], USB: [1800, 2400, 2700, 3000], CW: [100, 250, 400, 600, 1000], AM: [6000, 8000, 10000], SAM: [6000, 8000, 10000], DIGU: [1000, 2000, 3000, 4000], DIGL: [1000, 2000, 3000, 4000], RTTY: [250, 500, 1000], FM: [], NFM: [] };

function kv(str) {
  const o = {};
  for (const tok of str.trim().split(/\s+/)) { const i = tok.indexOf('='); if (i > 0) o[tok.slice(0, i)] = tok.slice(i + 1); }
  return o;
}
const hexId = s => parseInt(String(s).replace(/^0x/i, ''), 16) >>> 0;
const dbmW = (d) => Math.pow(10, (d - 30) / 10);
const rlSwr = (rl) => { if (rl >= 60) return 1; const r = Math.pow(10, -rl / 20); return r >= 0.999 ? 99.9 : Math.round((1 + r) / (1 - r) * 100) / 100; };

const USED_UDP = new Set();
const TEMPO = { 50: [88, 15], 100: [77, 10], 200: [68, 6] };   // ms je Zeile → [line_duration, Bilder/s]
class FlexRadio extends RadioBase {
  constructor(cfg, dev) {
    super(cfg);
    this.fc = { ...require('../config').RADIO_DEFAULTS.flex, ...dev };
    this.seq = 1; this.pending = new Map(); this.rxbuf = '';
    this.handle = 0; this.panId = 0; this.audioStream = 0; this.daxTx = 0;
    this.meters = {}; this.panStatus = {}; this.sliceMeta = {}; this.ownPans = new Set(); this.fft = null; this.txCount = 0;
    this.dec = new Decimator(2); this.interp = new Interpolator(2);
    this.state.modes = MODES; this.state.filters = FILTERS;
    this.state.options = ['nb', 'nr', 'anf', 'apf', 'agc', 'rit', 'audio', 'rfgain'];
    this.state.caps = { pan: true, cw: true, slices: true, voiceTx: true, flex: true, ftx: true };
    this.state.flex = { tx: {}, atu: {}, amp: null, interlock: {}, gain: null };
    this.state.mx = {};
    this.amps = {}; this.dec2 = new Decimator(2); this.fftSeen = new Map();
    this.state.model = dev.name || 'FlexRadio';
    this.stopped = false;
  }

  async start() {
    this.stopped = false;
    const ip = this.fc.ip || await this.discover();
    if (this.stopped) return;
    this.ip = ip;
    this.set({ status: 'Verbinde mit ' + ip });
    this.udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.udp.on('message', (m) => { this.lastRx = Date.now(); this.onUdp(m); });
    this.udp.on('error', (e) => this.log('UDP-Fehler: ' + e.message));
    // Mehrere Flex gleichzeitig: jeder braucht seinen eigenen UDP-Port
    const want = +this.fc.udpPort || 0, port = want && !USED_UDP.has(want) ? want : 0;
    await new Promise((res) => this.udp.bind(port, res));
    this.udpPort = this.udp.address().port; USED_UDP.add(this.udpPort);
    this.connectTcp();
  }

  discover() {
    return new Promise((resolve) => {
      this.set({ status: 'Suche FlexRadio im Netz (Discovery UDP 4992) …' });
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      s.on('message', (m, rinfo) => {
        const p = vita.parse(m);
        if (!p || p.pcc !== vita.PCC.DISCOVERY) return;
        const info = kv(p.payload.toString('ascii').replace(/\0/g, ''));
        this.set({ model: (info.model || 'FLEX') + ' ' + (info.nickname || '') });
        try { s.close(); } catch {}
        resolve(info.ip || rinfo.address);
      });
      s.on('error', (e) => this.log('Discovery: ' + e.message));
      s.bind(4992);
      this.discoverySock = s;
    });
  }

  connectTcp() {
    const sock = net.connect(4992, this.ip);
    this.sock = sock;
    sock.setNoDelay(true);
    sock.on('connect', () => this.log('TCP verbunden mit ' + this.ip));
    sock.on('data', (d) => {
      this.rxbuf += d.toString('utf8'); this.lastRx = Date.now();
      let i;
      while ((i = this.rxbuf.indexOf('\n')) >= 0) { const line = this.rxbuf.slice(0, i).replace(/\r$/, ''); this.rxbuf = this.rxbuf.slice(i + 1); if (line) this.onLine(line); }
    });
    const fail = (why) => {
      if (this.sock !== sock) return;
      this.sock = null; clearInterval(this.pingTimer); clearInterval(this.regTimer);
      this.daxRx = 0; this.ftxSlice = undefined;   // Ströme gelten nur für diese Verbindung
      this.set({ connected: false, status: 'Getrennt: ' + why, tx: false });
      for (const p of this.pending.values()) p.reject(new Error('disconnected'));
      this.pending.clear();
      if (!this.stopped) setTimeout(() => this.connectTcp(), 3000);
    };
    sock.on('error', (e) => fail(e.message));
    sock.on('close', () => fail('Verbindung geschlossen'));
  }

  cmd(text) {
    if (!this.sock) return Promise.reject(new Error('nicht verbunden'));
    const seq = this.seq++;
    this.sock.write(`C${seq}|${text}\n`);
    return new Promise((resolve, reject) => {
      this.pending.set(seq, { resolve, reject, text });
      setTimeout(() => { if (this.pending.delete(seq)) reject(new Error('Timeout: ' + text)); }, 5000);
    });
  }
  send(text) { this.cmd(text).catch((e) => this.log(e.message)); }

  onLine(line) {
    const c = line[0];
    if (c === 'V') { this.set({ status: 'API ' + line.slice(1) }); return; }
    if (c === 'H') { this.handle = hexId(line.slice(1)); this.init().catch((e) => this.log('Init: ' + e.message)); return; }
    if (c === 'R') {
      const [seqS, code, ...rest] = line.slice(1).split('|');
      const p = this.pending.get(+seqS); if (!p) return;
      this.pending.delete(+seqS);
      if (parseInt(code, 16) === 0) p.resolve(rest.join('|'));
      else p.reject(new Error(`${p.text} → Fehler 0x${code} ${rest.join('|')}`));
      return;
    }
    if (c === 'S') { const i = line.indexOf('|'); this.onStatus(line.slice(1, i), line.slice(i + 1)); return; }
    if (c === 'M') { this.log('Radio: ' + line.slice(line.indexOf('|') + 1)); }
  }

  async init() {
    this.set({ status: 'Initialisiere …' });
    // Zuerst den UDP-Port melden: Panadapter, die der Flex beim "client gui" selbst anlegt,
    // schicken ihre FFT-Daten sonst ins Leere (Wasserfall bleibt schwarz).
    await this.cmd('client udpport ' + this.udpPort).catch((e) => this.log('udpport: ' + e.message));
    const reg = () => { const m = Buffer.from(`client udp_register handle=0x${this.handle.toString(16).toUpperCase().padStart(8, '0')}`); try { this.udp.send(m, 4993, this.ip); this.udp.send(m, 4992, this.ip); } catch {} };
    reg(); this.regTimer = setInterval(reg, 5000);
    for (const s of ['radio', 'tx', 'slice', 'pan', 'meter', 'atu', 'cwx', 'amplifier']) this.send(`sub ${s} all`);
    // DAX in reduzierter Bandbreite: RX und TX als int16 mono 24 kHz
    this.send('client set send_reduced_bw_dax=1');
    // Programmname vor "client gui": SmartSDR CAT/DAX zeigen den Client dann zur Auswahl an
    await this.cmd('client program ML-Remote').catch((e) => this.log('client program: ' + e.message));
    const ids = require('../config').readJson('flexclients.json', {}); const key = this.fc.id || this.ip;
    let gid = await this.cmd('client gui' + (ids[key] ? ' ' + ids[key] : '')).catch(() => null);
    if (gid === null && ids[key]) gid = await this.cmd('client gui').catch((e) => { this.log('client gui: ' + e.message); return ''; });
    gid = String(gid || '').trim();
    if (/^[0-9A-Fa-f-]{8,}$/.test(gid) && gid !== ids[key]) { ids[key] = gid; try { require('../config').writeJson('flexclients.json', ids); } catch {} }
    const stName = String(this.fc.station || 'ML-Remote').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 30) || 'ML-Remote';
    this.send('client station ' + stName);
    this.send('keepalive enable');
    this.pingTimer = setInterval(() => this.send('ping'), 2000);

    // Der Flex legt für einen GUI-Client oft selbst einen Panadapter mit Slice an (Persistenz,
    // sonst 14,100 MHz). Kurz warten und diesen übernehmen, statt einen zweiten anzulegen.
    await new Promise((r) => setTimeout(r, 1500));
    const own = [...this.ownPans];
    if (own.length) {
      this.panId = own[0];
      for (const id of own.slice(1)) this.send(`display pan remove 0x${id.toString(16)}`);
      this.log(`Vorhandenen Panadapter 0x${this.panId.toString(16)} übernommen` + (own.length > 1 ? `, ${own.length - 1} weitere entfernt` : ''));
    } else {
      const panReply = await this.cmd(`display panafall create x=${this.fc.panWidth} y=${this.fc.panHeight}`);
      const ids = panReply.match(/0x[0-9a-f]+/ig) || [panReply];
      this.panId = hexId(ids[0]);
      if (ids[1]) { this.wfId = hexId(ids[1]); }
      await new Promise((r) => setTimeout(r, 700));
    }
    if (this.panStatus[this.panId]) { const ps = this.panStatus[this.panId]; if (ps.waterfall) this.wfId = hexId(ps.waterfall); this.applyPan(ps); }
    this.setupWaterfall();
    // Größe getrennt setzen und prüfen: die y-Pixel sind der Maßstab der FFT-Werte
    const P = `0x${this.panId.toString(16)}`;
    await this.cmd(`display pan set ${P} xpixels=${this.fc.panWidth} ypixels=${this.fc.panHeight}`)
      .then(() => { this.ypix = this.fc.panHeight; }).catch((e) => this.log(`Panadapter-Größe nicht gesetzt (${e.message}) – nutze y_pixels vom Radio`));
    this.send(`display pan set ${P} average=40`); this.setWfLine(this.wfLineMs || 100);
    this.pruneSlices();
    // Mehr als ein eigener Slice nach dem Start: nur den ersten behalten, der Rest kommt ggf. aus dem gespeicherten Stand
    const mine = this.state.slices.map(x => x.idx);
    for (const idx of mine.slice(1)) this.send(`slice remove ${idx}`);
    if (!mine.length) {
      await this.cmd(`slice create pan=0x${this.panId.toString(16)} freq=${Number(this.fc.startFreq).toFixed(6)} mode=${this.fc.startMode}`).catch((e) => this.log(e.message));
    }
    let a = await this.cmd('stream create type=remote_audio_rx compression=none').catch((e) => { this.log(e.message); return ''; });
    if (!a) a = await this.cmd('stream create type=remote_audio_rx compression=opus').catch((e) => { this.log('Kein Audio-Stream: ' + e.message); return ''; });
    if (a) this.log('Audio-Stream angelegt: ' + a);
    // Hinweis, falls nach 5 s noch kein Ton angekommen ist
    clearTimeout(this.audioCheck); this.audioCheck = setTimeout(() => { if (!this.audioSeen && this.sock) this.log('Nach 5 s noch kein Audio vom Radio angekommen (Firewall/UDP? Slice stumm?)'); }, 5000);
    this.audioStream = a ? hexId(a) : 0;
    const t = await this.cmd('stream create type=dax_tx').catch((e) => { this.log('DAX-TX: ' + e.message); return ''; });
    this.daxTx = t ? hexId(t) : 0;
    this.set({ connected: true, status: 'Verbunden' });
    this.emit('ready');
    this.cmd(`display pan rfgain_info 0x${this.panId.toString(16)}`).then((r) => { const [lo, hi, st] = String(r).split(',').map(Number); if (!isNaN(lo) && !isNaN(hi)) this.setFlex({ gain: { low: lo, high: hi, step: st || 1 } }); }).catch(() => {});
    clearTimeout(this.fftCheck);
    this.fftCheck = setTimeout(() => {
      if (this.fftOk || !this.sock) return;
      const seen = [...this.fftSeen.keys()].map(x => '0x' + x.toString(16));
      this.log(`Nach 5 s keine Panadapter-Daten für 0x${this.panId.toString(16)}` + (seen.length ? ` – empfangen wurden FFT-Streams ${seen.join(', ')}` : ' – überhaupt keine FFT-Pakete (Firewall/UDP?)'));
    }, 5000);
  }

  onStatus(fromHandle, body) {
    const own = hexId(fromHandle) === this.handle;
    const m = body.match(/^(\S+)\s?(.*)$/); if (!m) return;
    const obj = m[1], rest = m[2];
    if (obj === 'slice') {
      const sm = rest.match(/^(\d+)\s?(.*)$/); if (!sm) return;
      const idx = +sm[1], p = kv(sm[2]);
      const meta = this.sliceMeta[idx] = this.sliceMeta[idx] || {};
      if (p.in_use === '0') { delete this.sliceMeta[idx]; this.removeSlice(idx); if (idx === this.splitIdx) this.splitIdx = undefined; this.updSplit(); return; }
      if (p.client_handle) meta.handle = hexId(p.client_handle);
      if (p.pan) meta.pan = hexId(p.pan);
      if (!this.ownSlice(idx)) { if (this.state.slices.some(x => x.idx === idx)) this.removeSlice(idx); return; }
      const patch = {};
      if (p.RF_frequency) patch.freq = Math.round(parseFloat(p.RF_frequency) * 1e6);
      if (p.mode) patch.mode = p.mode;
      if (p.filter_lo !== undefined) patch.filterLo = +p.filter_lo;
      if (p.filter_hi !== undefined) patch.filterHi = +p.filter_hi;
      for (const k of ['nb', 'nr', 'anf', 'apf']) if (p[k] !== undefined) patch[k] = p[k] === '1';
      if (p.agc_mode) patch.agc = p.agc_mode;
      if (p.rit_on !== undefined) patch.rit = p.rit_on === '1';
      if (p.rit_freq !== undefined) patch.ritFreq = +p.rit_freq;
      if (p.audio_level !== undefined) patch.audio = +p.audio_level;
      if (p.tx !== undefined) patch.tx = p.tx === '1';
      if (p.rxant) patch.rxant = p.rxant;
      if (p.pan) patch.pan = hexId(p.pan);
      if (p.txant) patch.txant = p.txant;
      if (p.ant_list) patch.antList = p.ant_list.split(',').filter(Boolean);
      if (p.tx_ant_list) patch.txAntList = p.tx_ant_list.split(',').filter(Boolean);
      const NUM = { agc_threshold: 'agcThreshold', nb_level: 'nbLevel', nr_level: 'nrLevel', anf_level: 'anfLevel', apf_level: 'apfLevel', squelch_level: 'squelchLevel', xit_freq: 'xitFreq', dax: 'dax' };
      for (const k in NUM) if (p[k] !== undefined) patch[NUM[k]] = +p[k];
      const BOOL = { squelch: 'squelch', diversity: 'diversity', xit_on: 'xit', audio_mute: 'mute', wnb: 'wnb' };
      for (const k in BOOL) if (p[k] !== undefined) patch[BOOL[k]] = p[k] === '1';
      this.setSlice(idx, patch);
      this.updSplit();
      if (idx !== this.splitIdx && !(this.splitPending && !this.splitPending.includes(idx)) && this.state.activeSlice !== idx && (p.active === '1' || !this.state.slices.some(x => x.idx === this.state.activeSlice))) this.set({ activeSlice: idx });
    } else if (obj === 'display') {
      const wm = rest.match(/^waterfall\s+(0x[0-9a-f]+)\s.*\bline_duration=(\d+)/i); if (wm && hexId(wm[1]) === this.wfId) this.checkTempo(wm[2]);
      const pm = rest.match(/^pan\s+(0x[0-9a-f]+)\s?(.*)$/i); if (!pm) return;
      // Der Flex meldet den neuen Panadapter, bevor die Antwort mit seiner ID kommt -> alle Meldungen merken
      const id = hexId(pm[1]); const p = kv(pm[2]);
      this.panStatus[id] = { ...(this.panStatus[id] || {}), ...p };
      if (p.client_handle) { if (hexId(p.client_handle) === this.handle) this.ownPans.add(id); else this.ownPans.delete(id); }
      if (p.in_use === '0' || p.removed !== undefined) { this.ownPans.delete(id); delete this.panStatus[id]; }
      if (id !== this.panId) return;
      if (p.waterfall) { const w = hexId(p.waterfall); if (w && w !== this.wfId) { this.wfId = w; this.setupWaterfall(); } }
      this.applyPan(p);
      const px = {};
      if (p.wnb !== undefined) px.wnb = p.wnb === '1';
      if (p.wnb_level !== undefined) px.wnbLevel = +p.wnb_level;
      if (p.average !== undefined) px.average = +p.average;
      if (p.fps !== undefined) { px.fps = +p.fps; this.checkTempo(undefined, p.fps); }
      if (Object.keys(px).length) this.set({ pan: { ...this.state.pan, ...px } });
    } else if (obj === 'meter') {
      for (const part of rest.split('#')) {
        const mm = part.match(/^(\d+)\.(\w+)=(.*)$/); if (!mm) continue;
        (this.meters[mm[1]] = this.meters[mm[1]] || {})[mm[2]] = mm[3];
      }
    } else if (obj === 'interlock') {
      const p = kv(rest);
      if (p.state) {
        const tx = p.state === 'TRANSMITTING' || p.state === 'PTT_REQUESTED' || p.state === 'UNKEY_REQUESTED' && this.state.tx;
        if (!!tx !== !!this.state.tx) { const m = { swr: null, fwdW: 0 }; Object.assign(this.state, m); this.emit('meter', m); }   // Werte der vorigen Sendung gelten nicht weiter
        this.set({ tx });
      }
      const il = {}; if (p.state) il.state = p.state; if (p.reason !== undefined) il.reason = p.reason; if (p.tx_allowed !== undefined) il.txAllowed = p.tx_allowed === '1';
      if (Object.keys(il).length) this.setFlex({ interlock: { ...this.state.flex.interlock, ...il } });
    } else if (obj === 'transmit') {
      const p = kv(rest); const patch = {};
      if (p.rfpower !== undefined) patch.rfPower = +p.rfpower;
      if (p.speed !== undefined) patch.cwWpm = +p.speed;
      if (Object.keys(patch).length) this.set(patch);
      const T = { tunepower: 'tunePower', mic_level: 'micLevel', miclevel: 'micLevel', speech_processor_level: 'procLevel', mon_gain_sb: 'monGainSb', mon_gain_cw: 'monGainCw', vox_level: 'voxLevel', vox_delay: 'voxDelay', pitch: 'pitch', break_in_delay: 'breakInDelay', iambic_mode: 'iambicMode', speed: 'speed', rfpower: 'rfpower', max_power_level: 'maxPower' };
      const B = { tune: 'tune', speech_processor_enable: 'proc', mon: 'mon', vox_enable: 'vox', break_in: 'breakIn', iambic: 'iambic', sidetone: 'sidetone', dax: 'dax' };
      const tx = {};
      for (const k in T) if (p[k] !== undefined) tx[T[k]] = +p[k];
      for (const k in B) if (p[k] !== undefined) tx[B[k]] = p[k] === '1';
      if (Object.keys(tx).length) this.setFlex({ tx: { ...this.state.flex.tx, ...tx } });
    } else if (obj === 'atu') {
      const p = kv(rest); const a = {};
      if (p.status) a.status = p.status;
      if (p.atu_enabled !== undefined) a.enabled = p.atu_enabled === '1';
      if (p.memories_enabled !== undefined) a.memories = p.memories_enabled === '1';
      if (Object.keys(a).length) this.setFlex({ atu: { ...this.state.flex.atu, ...a } });
    } else if (obj === 'amplifier') {
      // Power Genius XL (und Tuner Genius XL) werden vom Radio als "amplifier <handle>" gemeldet
      const am = rest.match(/^(0x[0-9a-f]+)\s?(.*)$/i); if (!am) return;
      const h = am[1].toLowerCase(), p = kv(am[2]);
      if (/\bremoved\b/.test(am[2]) || p.removed !== undefined) delete this.amps[h];
      else if (hexId(h)) this.amps[h] = { ...(this.amps[h] || {}), ...p };
      this.syncAmp();
    } else if (obj === 'radio') {
      const p = kv(rest);
      if (p.model || p.nickname) this.set({ model: [p.model, p.nickname].filter(Boolean).join(' ') });
    }
    void own;
  }

  // Eigener Slice = gehört diesem Client und liegt in unserem Panadapter
  ownSlice(idx) {
    const m = this.sliceMeta[idx] || {};
    if (m.handle !== undefined && m.handle !== this.handle) return false;
    if (this.panId && m.pan !== undefined && m.pan !== this.panId) return false;
    return true;
  }
  pruneSlices() { for (const x of [...this.state.slices]) if (!this.ownSlice(x.idx)) this.removeSlice(x.idx); }

  // ----- Letzten Stand merken / wiederherstellen (pro Operator, siehe station.js) -----
  snapshot() {
    if (!this.state.connected || !this.state.slices.length) return null;
    const p = this.state.pan || {};
    return {
      slices: this.state.slices.map(x => ({ freq: x.freq, mode: x.mode, filterLo: x.filterLo, filterHi: x.filterHi, active: x.idx === this.state.activeSlice, tx: !!x.tx, ...(this.state.split && x.idx === this.splitIdx ? { split: true } : {}) })),
      pan: p.center ? { center: p.center, bandwidth: p.bandwidth } : null
    };
  }
  async restore(snap) {
    if (!snap || !Array.isArray(snap.slices) || !snap.slices.length || !this.panId || !this.sock) return;
    const want = snap.slices.filter(x => x && x.freq > 0).slice(0, 4); if (!want.length) return;
    const have = this.state.slices.map(x => x.idx);
    if (this.splitIdx !== undefined) { this.send(`slice set ${this.splitIdx} audio_mute=0`); this.splitIdx = undefined; }
    const idxs = [];
    for (let i = 0; i < want.length; i++) {
      const w = want[i]; let idx = have[i];
      const mode = MODES.includes(w.mode) ? w.mode : 'USB';
      if (idx === undefined) {
        const r = await this.cmd(`slice create pan=0x${this.panId.toString(16)} freq=${(w.freq / 1e6).toFixed(6)} mode=${mode}`).catch((e) => { this.log(e.message); return null; });
        if (r === null) continue; idx = parseInt(r, 10); if (isNaN(idx)) continue;
      } else {
        this.send(`slice set ${idx} mode=${mode}`);
        this.send(`slice tune ${idx} ${(w.freq / 1e6).toFixed(6)} autopan=0`);
        this.setSlice(idx, { freq: w.freq, mode });
      }
      if (w.filterLo !== undefined && w.filterHi !== undefined && w.filterHi > w.filterLo) this.send(`filt ${idx} ${Math.round(w.filterLo)} ${Math.round(w.filterHi)}`);
      if (w.split) { this.splitIdx = idx; this.send(`slice set ${idx} audio_mute=1`); }
      idxs[i] = idx;
    }
    for (const idx of have.slice(want.length)) this.send(`slice remove ${idx}`);
    const ti = want.findIndex(x => x.tx); if (ti >= 0 && idxs[ti] !== undefined) this.send(`slice set ${idxs[ti]} tx=1`);
    const ai = Math.max(0, want.findIndex(x => x.active)); if (idxs[ai] !== undefined) this.setActiveSlice(idxs[ai]);
    if (snap.pan && snap.pan.center) this.setPan(snap.pan);
    else if (idxs[ai] !== undefined) this.setPan({ center: want[ai].freq });
    this.updSplit();
    this.log(`Letzten Stand wiederhergestellt: ${want.map(x => (x.freq / 1e6).toFixed(3) + ' ' + x.mode).join(', ')}`);
  }

  applyPan(p) {
    const pan = { minDbm: -130, maxDbm: -40, ...(this.state.pan || {}) };
    if (p.center) pan.center = Math.round(parseFloat(p.center) * 1e6);
    if (p.bandwidth) pan.bandwidth = Math.round(parseFloat(p.bandwidth) * 1e6);
    if (p.min_dbm) pan.minDbm = parseFloat(p.min_dbm);
    if (p.max_dbm) pan.maxDbm = parseFloat(p.max_dbm);
    if (+p.y_pixels > 1) this.ypix = +p.y_pixels;
    // Zoomgrenzen des Radios (MHz), z. B. min_bw=0.004920 max_bw=14.745601
    if (+p.min_bw > 0) pan.minBw = Math.round(parseFloat(p.min_bw) * 1e6);
    if (+p.max_bw > 0) pan.maxBw = Math.round(parseFloat(p.max_bw) * 1e6);
    if (p.rfgain !== undefined) pan.rfgain = +p.rfgain;
    if (p.pre !== undefined) pan.pre = String(p.pre).replace(/_/g, ' ');
    if (!pan.center) { const a = this.active(); if (a && a.freq) pan.center = a.freq; }
    if (!pan.bandwidth) pan.bandwidth = 100000;
    const old = this.state.pan || {};
    if (old.center !== pan.center || old.bandwidth !== pan.bandwidth) {
      // Wie AetherSDR (kFrequencyRangeSettleMs = 300): Spektren der nächsten 300 ms gehören evtl. noch zur alten Lage
      this.panSettle = Date.now() + 300;
      if (old.bandwidth !== pan.bandwidth) {
        const req = this.panReq && this.panReq.bandwidth;
        this.log(`Panadapter: Breite ${(pan.bandwidth / 1000).toFixed(1)} kHz, Mitte ${(pan.center / 1e6).toFixed(4)} MHz` + (req && Math.abs(req - pan.bandwidth) > req * 0.02 ? ` (angefordert ${(req / 1000).toFixed(1)} kHz – das Radio hat angepasst)` : ''));
      }
    }
    this.set({ pan });
  }

  onUdp(msg) {
    const p = vita.parse(msg); if (!p) return;
    if (p.pcc === vita.PCC.FFT) {
      if (p.streamId === this.panId) { if (!this.fftOk) { this.fftOk = true; this.log(`Panadapter-Daten empfangen (0x${p.streamId.toString(16)})`); } return this.onFft(p.payload); }
      this.fftSeen.set(p.streamId, (this.fftSeen.get(p.streamId) || 0) + 1); return;
    }
    if (p.pcc === vita.PCC.WATERFALL) { if (!this.wfId && this.panId && (p.streamId ^ this.panId) === 0x02000000) this.wfId = p.streamId; if (p.streamId === this.wfId) return this.onTile(p.payload); return; }
    if (p.pcc === vita.PCC.METER) return this.onMeter(p.payload);
    if (p.pcc !== vita.PCC.AUDIO_F32 && p.pcc !== vita.PCC.AUDIO_I16 && p.pcc !== vita.PCC.OPUS) return;
    if (this.daxRx && p.streamId === this.daxRx) return this.onDax(p);
    // Das Radio schickt an unseren UDP-Port nur unsere eigenen Streams; einziger RX-Audiostream ist remote_audio_rx
    if (!this.audioSeen) {
      this.audioSeen = true;
      const fmt = p.pcc === vita.PCC.OPUS ? 'Opus' : p.pcc === vita.PCC.AUDIO_F32 ? 'Float32' : 'Int16';
      this.log(`Audio vom Radio empfangen (Stream 0x${p.streamId.toString(16)}, ${fmt}, ${p.payload.length} Byte)` + (this.audioStream && p.streamId !== this.audioStream ? ` – erwartet war 0x${this.audioStream.toString(16)}` : ''));
    }
    let mono;
    if (p.pcc === vita.PCC.AUDIO_F32) {
      const n = p.payload.length >> 3; mono = new Float32Array(n);
      for (let i = 0; i < n; i++) mono[i] = p.payload.readFloatBE(i * 8);
    } else if (p.pcc === vita.PCC.AUDIO_I16) {
      const n = p.payload.length >> 1; mono = new Float32Array(n);
      for (let i = 0; i < n; i++) mono[i] = p.payload.readInt16BE(i * 2) / 32768;
    } else {
      mono = this.decodeOpus(p.payload); if (!mono) return;
    }
    this.audioPkts = (this.audioPkts || 0) + 1;
    this.emit('audio', this.dec.process(mono));
  }
  decodeOpus(buf) {
    // Opus 24 kHz stereo (10-ms-Rahmen), dekodiert mit audify
    try {
      if (!this.opus) this.opus = new (require('../native').nativeRequire('audify').OpusDecoder)(24000, 2);
      const pcm = this.opus.decode(buf, 480);
      const n = pcm.length >> 2; const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = pcm.readInt16LE(i * 4) / 32768;
      return out;
    } catch (e) { if (!this.opusErr) { this.opusErr = true; this.log('Opus-Dekodierung fehlgeschlagen: ' + e.message); } return null; }
  }


  onFft(pl) {
    if (pl.length < 12) return;
    const start = pl.readUInt16BE(0), num = pl.readUInt16BE(2), total = pl.readUInt16BE(6), frame = pl.readUInt32BE(8);
    if (!this.fft || this.fft.frame !== frame || this.fft.raw.length !== total) this.fft = { frame, raw: new Uint16Array(total), got: 0 };
    for (let i = 0; i < num && 12 + i * 2 + 1 < pl.length && start + i < total; i++) this.fft.raw[start + i] = pl.readUInt16BE(12 + i * 2);
    this.fft.got += num;
    if (start + num < total) return;
    // Werte sind y-Pixel (0 = oben = max_dbm) im Maßstab der eingestellten y_pixels. Werte am unteren Rand
    // sind abgeschnittenes Rauschen – kein Grund, einen anderen Maßstab anzunehmen (sonst wird der Rauschpegel weggerechnet).
    const raw = this.fft.raw, ypix = this.ypix || 700;
    this.fftFrames = (this.fftFrames || 0) + 1;
    if (this.fftFrames === 20) { let lo = 65535, hi = 0; for (let i = 0; i < total; i++) { if (raw[i] < lo) lo = raw[i]; if (raw[i] > hi) hi = raw[i]; } this.log(`Panadapter: ${total} Punkte, y_pixels=${ypix}, Werte ${lo}–${hi}, Pegel ${this.state.pan ? this.state.pan.minDbm + '…' + this.state.pan.maxDbm : '?'} dBm`); }
    const pm = this.state.pan || {};
    // Frequenzlage des Spektrums: Mitte und Breite des Panadapters laut Radio. Die Wasserfall-Zeilen haben eine
    // eigene, oft größere Breite – sie werden mit ihrer eigenen Frequenzangabe gezeichnet, nicht für das Spektrum verwendet.
    if (Date.now() < (this.panSettle || 0)) return;
    const center = pm.center, bandwidth = pm.bandwidth;
    if (!center || !bandwidth) return;
    const bins = new Uint8Array(total), k = 255 / Math.max(1, ypix - 1);
    for (let i = 0; i < total; i++) { const v = 255 - raw[i] * k; bins[i] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v); }
    this.emit('pan', bins, { center, bandwidth, minDbm: pm.minDbm, maxDbm: pm.maxDbm });
  }

  // ----- Wasserfall-Zeilen (VITA 0x8004), wie AetherSDR: Werte int16/128 in der Einheit des Radios (KW-Rauschen ~96–120),
  // Frequenz der Zeile = Frequenz des ersten Bins + Bin-Breite. Die Zeilen reichen über die Ränder des Panadapters hinaus.
  setupWaterfall() {
    if (!this.wfId) return;
    this.setWfLine(this.wfLineMs || 100);
    this.log(`Wasserfall-Stream 0x${this.wfId.toString(16)}`);
  }
  // Tempo: gewünschte Zeit je Wasserfall-Zeile in ms. „line_duration“ ist beim Flex trotz des Namens eine Geschwindigkeit 1–100, höher = schneller
  // (am Gerät gemessen, AetherSDR WaterfallRate.h: 88 = 51 ms, 77 = 102 ms, 68 = 207 ms je Zeile). Die Spektrumlinie folgt mit 15, 10 oder 6 Bildern/s.
  setWfLine(ms) {
    const v = TEMPO[ms] ? +ms : 100; if (v !== this.wfLineMs) this.fpsUser = 0;   // FPS-Regler im Reiter Flex gilt, bis das Tempo geändert wird
    this.wfLineMs = v; this.tempoTry = 0; this.sendTempo();
  }
  sendTempo() {
    const [rate, fps0] = TEMPO[this.wfLineMs || 100], fps = this.fpsUser || fps0; this.tempoAt = Date.now();
    if (this.wfId) this.send(`display panafall set 0x${this.wfId.toString(16)} line_duration=${rate}`);
    if (this.panId) this.send(`display pan set 0x${this.panId.toString(16)} fps=${fps}`);
  }
  // Der Flex merkt sich beides je Band. Meldet er nach einem Bandwechsel andere Werte, wird das Tempo erneut gesetzt (höchstens 3-mal in Folge).
  checkTempo(rate, fps) {
    const [r, f0] = TEMPO[this.wfLineMs || 100], f = this.fpsUser || f0; if (rate !== undefined && +rate === r || fps !== undefined && +fps === f) { this.tempoTry = 0; return; }
    if (this.tempoT || (this.tempoTry || 0) >= 3) return;
    this.tempoT = setTimeout(() => { this.tempoT = null; if (this.stopped || !this.sock) return; this.tempoTry = (this.tempoTry || 0) + 1; this.sendTempo(); }, Math.max(300, 1500 - (Date.now() - (this.tempoAt || 0))));
  }
  onTile(pl) {
    if (pl.length < 36) return;
    const VF = 1048576; // Frequenzen als Hz × 2^20
    const low = Number(pl.readBigInt64BE(0)) / VF, binBw = Number(pl.readBigInt64BE(8)) / VF;
    const width = pl.readUInt16BE(20), height = pl.readUInt16BE(22), tc = pl.readUInt32BE(24);
    const totalBins = pl.readUInt16BE(32) || width, first = pl.readUInt16BE(34);
    if (!width || !height || binBw <= 0) return;
    let w = this.wf;
    if (!w || w.tc !== tc || w.row.length !== totalBins) w = this.wf = { tc, row: new Int16Array(totalBins), got: 0, low: low - first * binBw };
    const n = Math.min(width, totalBins - first, (pl.length - 36) >> 1);
    for (let i = 0; i < n; i++) w.row[first + i] = pl.readInt16BE(36 + i * 2);
    w.got += n;
    if (w.got < totalBins) return;
    this.wf = null;
    this.checkPanDiag(w.low + binBw * totalBins / 2, binBw * totalBins);
    this.emit('wfrow', w.row, { low: w.low, binBw });
  }
  // Diagnose: passen Statusmeldung, Wasserfall-Zeile und Slice zusammen?
  checkPanDiag(tc, tb) {
    const pm = this.state.pan || {}; const a = this.active();
    const bin = tb / 1024;
    const off = pm.center ? Math.abs(pm.center - tc) : 0, bwOff = pm.bandwidth ? Math.abs(pm.bandwidth - tb) : 0;
    const bad = off > Math.max(50, 2 * bin); void bwOff;   // Breite darf abweichen, Mitte nicht
    const key = `${Math.round(tc / 100)}|${Math.round(tb / 100)}|${bad}`;
    if (key === this.diagKey) return; this.diagKey = key;
    const f = (x) => (x / 1e6).toFixed(5);
    const line = `Radio ${pm.center ? f(pm.center) : '?'} MHz / ${pm.bandwidth ? (pm.bandwidth / 1000).toFixed(1) : '?'} kHz · Wasserfall ${f(tc - tb / 2)}–${f(tc + tb / 2)} MHz · Slice ${a ? f(a.freq) : '?'} MHz` + (a && (a.freq < tc - tb / 2 || a.freq > tc + tb / 2) ? ' (außerhalb)' : '');
    this.set({ pan: { ...(this.state.pan || {}), diag: line, diagOk: !bad } });
    if (bad || !this.diagLogged) { this.diagLogged = true; this.log('Panadapter-Diagnose: ' + line + (bad ? ' – Mitte weicht ab' : '')); }
  }

  onMeter(pl) {
    const act = this.state.activeSlice; const patch = {}; const mx = {};
    const amp = this.ampHandle ? hexId(this.ampHandle) : -1;
    for (let o = 0; o + 4 <= pl.length; o += 4) {
      const id = pl.readUInt16BE(o), raw = pl.readInt16BE(o + 2); const m = this.meters[id]; if (!m) continue;
      const u = String(m.unit || '').toLowerCase();
      const x = (u === 'volts' || u === 'amps') ? raw / 256 : (u === 'degc' || u === 'degf') ? raw / 64 : raw / 128;
      if (m.src === 'AMP') {
        if (hexId(m.num) !== amp) continue;
        if (m.nam === 'FWD') mx.ampFwdW = Math.round(dbmW(x));
        else if (m.nam === 'RL') mx.ampSwr = rlSwr(x);
        else if (m.nam === 'DRV') mx.ampDrvW = Math.round(dbmW(x) * 10) / 10;
        else if (m.nam === 'TEMP') mx.ampTemp = Math.round(x);
        else if (m.nam === 'ID') mx.ampCur = Math.round(x * 10) / 10;
        continue;
      }
      if (m.nam === 'LEVEL' && m.src === 'SLC' && +m.num === act) patch.smeter = x;
      else if (m.nam === 'FWDPWR') patch.fwdW = Math.round(dbmW(x) * 10) / 10;
      else if (m.nam === 'SWR') patch.swr = Math.round(x * 100) / 100;
      else if (m.nam === 'ALC') mx.alc = Math.round(x);
      else if (m.nam === 'PATEMP') mx.paTemp = Math.round(x);
      else if (m.nam === 'MICPEAK') mx.mic = Math.round(x);
      else if (m.nam === 'COMPPEAK') mx.comp = Math.round(x);
    }
    if (Object.keys(mx).length) { Object.assign(this.state.mx, mx); patch.mx = this.state.mx; }
    if (Object.keys(patch).length) { Object.assign(this.state, patch); this.emit('meter', patch); }
  }
  setFlex(patch) { this.state.flex = { ...this.state.flex, ...patch }; this.emit('state', { flex: this.state.flex }); }
  syncAmp() {
    // Endstufe = erstes Gerät, das kein Tuner Genius ist
    const list = Object.entries(this.amps).filter(([h, a]) => h !== '0x00000000' && !/TunerGenius/i.test(a.model || '')).sort();
    const tun = Object.entries(this.amps).find(([, a]) => /TunerGenius/i.test(a.model || ''));
    this.ampHandle = list.length ? list[0][0] : '';
    const a = list.length ? list[0][1] : null;
    const ip = (a && a.ip) || '';
    const amp = a ? { handle: this.ampHandle, model: a.model || 'PowerGeniusXL', state: a.state || '', ip } : null;
    this.setFlex({ amp, tuner: tun ? { handle: tun[0], model: tun[1].model, state: tun[1].state || '' } : null });
    if (ip !== this.lastAmpIp) { this.lastAmpIp = ip; this.emit('ampip', ip); }
  }
  // Antennen: Listen und Stand aller Slices; Setzen für alle Slices
  antInfo() {
    const sl = this.state.slices || []; const f = sl[0] || {};
    const cur = sl.length && sl.every(x => x.rxant && x.txant) ? sl.map(x => ({ slice: x.idx, tx: x.txant, rx: x.rxant, freq: x.freq || 0, txOn: !!x.tx, txList: x.txAntList || x.antList || [], rxList: x.antList || [] })) : null;
    return { tx: f.txAntList || f.antList || ['ANT1', 'ANT2'], rx: f.antList || ['ANT1', 'ANT2', 'RX_A', 'RX_B'], cur };
  }
  applyAnt(tx, rx) {
    const clean = (v) => String(v).replace(/[^A-Za-z0-9_]/g, '');
    for (const x of this.state.slices || []) if (x.txant !== tx || x.rxant !== rx) this.send(`slice set ${x.idx} rxant=${clean(rx)} txant=${clean(tx)}`);
  }
  // Anschlüsse eines einzelnen Slice setzen (Antennen pro Band)
  applyAntSlice(idx, tx, rx) {
    const clean = (v) => String(v).replace(/[^A-Za-z0-9_]/g, '');
    const x = (this.state.slices || []).find(s => s.idx === idx); if (!x) return;
    const p = []; if (rx && x.rxant !== rx) p.push(`rxant=${clean(rx)}`); if (tx && x.txant !== tx) p.push(`txant=${clean(tx)}`);
    if (p.length) this.send(`slice set ${idx} ${p.join(' ')}`);
  }
  // IP der PGXL, die das Radio kennt (für die direkte Verbindung im Gateway)
  ampIp() { return this.lastAmpIp || ''; }

  // ----- Einstellungen aus dem Browser (nur bekannte Schlüssel) -----
  flexSet(key, val, slice) {
    const i = this.sl(slice), P = '0x' + this.panId.toString(16);
    const n = (lo, hi) => Math.max(lo, Math.min(hi, Math.round(+val || 0))), b = val ? 1 : 0;
    const s = this.state.slices.find(x => x.idx === i);
    const SL = { agcThreshold: ['agc_threshold', 0, 100], nbLevel: ['nb_level', 0, 100], nrLevel: ['nr_level', 0, 100], anfLevel: ['anf_level', 0, 100], apfLevel: ['apf_level', 0, 100], squelchLevel: ['squelch_level', 0, 100], xitFreq: ['xit_freq', -99999, 99999] };
    const SB = { squelch: 'squelch', diversity: 'diversity', xit: 'xit_on', mute: 'audio_mute' };
    const TX = { tunePower: ['tunepower', 0, 100], micLevel: ['miclevel', 0, 100], procLevel: ['speech_processor_level', 0, 2], monGainSb: ['mon_gain_sb', 0, 100], monGainCw: ['mon_gain_cw', 0, 100], voxLevel: ['vox_level', 0, 100], voxDelay: ['vox_delay', 0, 100] };
    const TB = { proc: 'speech_processor_enable', mon: 'mon', vox: 'vox_enable' };
    const PN = { rfgain: ['rfgain', -20, 40], wnbLevel: ['wnb_level', 0, 100], minDbm: ['min_dbm', -180, 20], maxDbm: ['max_dbm', -170, 30], average: ['average', 0, 100], fps: ['fps', 1, 30] };
    if (SL[key]) return this.send(`slice set ${i} ${SL[key][0]}=${n(SL[key][1], SL[key][2])}`);
    if (SB[key]) return this.send(`slice set ${i} ${SB[key]}=${b}`);
    if (key === 'rxant' || key === 'txant') {
      const list = (key === 'rxant' ? s && s.antList : s && (s.txAntList || s.antList)) || [];
      if (list.length && !list.includes(val)) throw new Error('Antenne unbekannt: ' + val);
      return this.send(`slice set ${i} ${key}=${String(val).replace(/[^A-Za-z0-9_]/g, '')}`);
    }
    if (key === 'tunePower') return this.setTxW('tunepower', n(0, 100));
    if (TX[key]) return this.send(`transmit set ${TX[key][0]}=${n(TX[key][1], TX[key][2])}`);
    if (TB[key]) return this.send(`transmit set ${TB[key]}=${b}`);
    if (key === 'fps') this.fpsUser = n(1, 30);
    if (PN[key]) return this.send(`display pan set ${P} ${PN[key][0]}=${n(PN[key][1], PN[key][2])}`);
    if (key === 'wnb') return this.send(`display pan set ${P} wnb=${b}`);
    switch (key) {
      case 'pitch': return this.send(`cw pitch ${n(100, 6000)}`);
      case 'breakIn': return this.send(`cw break_in ${b}`);
      case 'breakInDelay': return this.send(`cw break_in_delay ${n(0, 2000)}`);
      case 'iambic': return this.send(`cw iambic ${b}`);
      case 'iambicMode': return this.send(`cw mode ${val ? 1 : 0}`);
      case 'sidetone': return this.send(`cw sidetone ${b}`);
      case 'atuStart': return this.send('atu start');
      case 'atuBypass': return this.send('atu bypass');
      case 'atuMemories': return this.send(`atu set memories_enabled=${b}`);
      case 'ampOperate': if (!this.ampHandle) throw new Error('Die PGXL ist nicht mit diesem Radio verknüpft – Operate/Standby geht nur über das Radio'); return this.send(`amplifier set ${this.ampHandle} operate=${b}`);
    }
    throw new Error('Unbekannte Flex-Einstellung: ' + key);
  }
  tuneTx(on) { this.send(`transmit tune ${on ? 1 : 0}`); }
  // ----- Split: Slice B wird erst mit Split angelegt (Mode, Filter, Antennen von A, stumm) und beim Ende wieder entfernt -----
  updSplit() {
    const b = this.splitIdx === undefined ? null : this.state.slices.find(x => x.idx === this.splitIdx), on = !!(b && b.tx);
    if (!!this.state.split !== on || this.state.splitIdx !== (on ? b.idx : null)) this.set({ split: on, splitIdx: on ? b.idx : null });
  }
  async splitOn(hz, mode) {
    const a = this.active(); if (!a) throw new Error('Kein Slice vorhanden');
    if (this.splitPending) return;
    if (this.splitIdx !== undefined) await this.splitOff();
    this.splitPending = this.state.slices.map(x => x.idx);
    try {
      let r;
      try { r = await this.cmd(`slice create pan=0x${this.panId.toString(16)} freq=${(hz / 1e6).toFixed(6)} mode=${mode}`); } catch (e) { throw new Error('Slice B lässt sich nicht anlegen – kein freier Slice am Radio? (' + e.message + ')'); }
      const idx = parseInt(r, 10); if (isNaN(idx)) throw new Error('Slice B lässt sich nicht anlegen');
      this.splitIdx = idx;
      if (a.filterHi > a.filterLo) this.send(`filt ${idx} ${Math.round(a.filterLo)} ${Math.round(a.filterHi)}`);
      if (a.rxant && a.txant) this.send(`slice set ${idx} rxant=${a.rxant} txant=${a.txant}`);
      this.send(`slice set ${idx} audio_mute=1`);
      this.send(`slice set ${a.idx} active=1`);
      await this.cmd(`slice set ${idx} tx=1`);
    } finally { this.splitPending = null; }
    this.updSplit();
  }
  async splitOff() {
    const i = this.splitIdx; if (i === undefined) return;
    const act = this.active(), a = act && act.idx !== i ? act : this.state.slices.find(x => x.idx !== i);
    if (!a) return;
    await this.cmd(`slice set ${a.idx} tx=1`);
    this.setSlice(a.idx, { tx: true });
    this.splitIdx = undefined; this.updSplit();
    this.send(`slice remove ${i}`);
  }
  tuneB(hz) { const i = this.splitIdx; if (i === undefined) return; this.send(`slice tune ${i} ${(hz / 1e6).toFixed(6)} autopan=0`); this.setSlice(i, { freq: Math.round(hz) }); }
  setModeB(m) { if (this.splitIdx !== undefined) this.setMode(m, this.splitIdx); }
  swapAB() { const a = this.active(), b = this.state.slices.find(x => x.idx === this.splitIdx); if (!a || !b || a === b) return; const f = a.freq; this.tune(b.freq, a.idx); this.tuneB(f); }

  // ----- DAX-RX für FT8/FT4 (eigener Audiostrom vom gewählten Slice) -----
  async ftxStart(slice) {
    const i = this.sl(slice);
    if (!this.daxRx) {
      const r = await this.cmd('stream create type=dax_rx dax_channel=2').catch((e) => { this.log('DAX-RX: ' + e.message); return ''; });
      this.daxRx = r ? hexId(r) : 0;
    }
    if (this.ftxSlice !== undefined && this.ftxSlice !== i) this.send(`slice set ${this.ftxSlice} dax=0`);
    // Slice auf denselben DAX-Kanal legen wie den Strom (Kanal 2 – den haben alle Flex, auch 6300/6400; Kanal 1 bleibt für WSJT-X & Co. frei)
    this.ftxSlice = i; this.send(`slice set ${i} dax=2`);
    return !!this.daxRx;
  }
  ftxStop() {
    if (this.ftxSlice !== undefined) this.send(`slice set ${this.ftxSlice} dax=0`);
    if (this.daxRx) this.send(`stream remove 0x${this.daxRx.toString(16)}`);
    this.daxRx = 0; this.ftxSlice = undefined;
  }
  onDax(p) {
    // DAX mit reduzierter Bandbreite: int16 mono 24 kHz; volle Bandbreite: float32 stereo 48 kHz.
    // Der Dekoder braucht 12 kHz.
    let mono;
    if (p.pcc === vita.PCC.AUDIO_I16) {
      const n = p.payload.length >> 1; mono = new Float32Array(n);
      for (let i = 0; i < n; i++) mono[i] = p.payload.readInt16BE(i * 2) / 32768;
      return this.emit('ftxaudio', this.dec2.process(mono));
    }
    if (p.pcc !== vita.PCC.AUDIO_F32) return;
    const n = p.payload.length >> 3; mono = new Float32Array(n);
    for (let i = 0; i < n; i++) mono[i] = p.payload.readFloatBE(i * 8);
    if (!this.dec4) this.dec4 = new Decimator(4);
    this.emit('ftxaudio', this.dec4.process(mono));
  }


  sl(slice) { return slice ?? this.state.activeSlice; }
  tune(hz, slice) {
    const i = this.sl(slice); this.send(`slice tune ${i} ${(hz / 1e6).toFixed(6)} autopan=1`);
    if (this.state.slices.some(x => x.idx === i)) this.setSlice(i, { freq: Math.round(hz) });
  }
  setMode(mode, slice) { if (!MODES.includes(mode)) return; const i = this.sl(slice); this.send(`slice set ${i} mode=${mode}`); if (this.state.slices.some(x => x.idx === i)) this.setSlice(i, { mode }); }
  setFilterWidth(w, slice) {
    const s = this.state.slices.find(x => x.idx === this.sl(slice)); if (!s) return;
    let lo, hi;
    switch (s.mode) {
      case 'LSB': case 'DIGL': lo = -w - 100; hi = -100; if (s.mode === 'DIGL') { lo = -w; hi = 0; } break;
      case 'CW': case 'AM': case 'SAM': lo = -w / 2; hi = w / 2; break;
      case 'RTTY': { const m = -(s.rttyShift || 170) / 2; lo = m - w / 2; hi = m + w / 2; break; }   // Mitte zwischen Mark (angezeigte Frequenz) und Space
      case 'DIGU': lo = 0; hi = w; break;
      default: lo = 100; hi = w + 100;
    }
    this.send(`filt ${s.idx} ${Math.round(lo)} ${Math.round(hi)}`);
  }
  rttyTones(mark, shift, slice) { this.send(`slice set ${this.sl(slice)} rtty_mark=${mark} rtty_shift=${shift}`); }
  setFilter(lo, hi, slice) { this.send(`filt ${this.sl(slice)} ${Math.round(lo)} ${Math.round(hi)}`); }
  setOption(key, val, slice) {
    const i = this.sl(slice);
    const b = v => (v ? 1 : 0);
    switch (key) {
      case 'nb': case 'nr': case 'anf': case 'apf': return this.send(`slice set ${i} ${key}=${b(val)}`);
      case 'agc': if (['off', 'slow', 'med', 'fast'].includes(val)) this.send(`slice set ${i} agc_mode=${val}`); return;
      case 'rit': return this.send(`slice set ${i} rit_on=${b(val)}`);
      case 'ritFreq': return this.send(`slice set ${i} rit_freq=${Math.round(+val)}`);
      case 'audio': return this.send(`slice set ${i} audio_level=${Math.max(0, Math.min(100, Math.round(+val)))}`);
      case 'rfgain': return this.send(`display pan set 0x${this.panId.toString(16)} rfgain=${Math.round(+val)}`);
      case 'txSlice': return this.send(`slice set ${i} tx=1`);
    }
  }
  // Panadapter verschieben/zoomen. Wie AetherSDR wird die angeforderte Lage sofort für die Anzeige übernommen
  // (die Statusmeldung des Radios überschreibt sie danach); die Breite wird auf min_bw/max_bw des Radios begrenzt.
  setPan({ center, bandwidth }) {
    if (!this.panId) return;
    const before = { ...(this.state.pan || {}) };
    if (bandwidth) { const lo = before.minBw || 0, hi = before.maxBw || Infinity; bandwidth = Math.round(Math.min(hi, Math.max(lo, bandwidth))); }
    const parts = [];
    if (center) parts.push(`center=${(center / 1e6).toFixed(6)}`);
    if (bandwidth) parts.push(`bandwidth=${(bandwidth / 1e6).toFixed(6)}`);
    if (!parts.length) return;
    this.panReq = { center: center ? Math.round(center) : 0, bandwidth: bandwidth || 0 };
    const next = { ...before }; if (center) next.center = Math.round(center); if (bandwidth) next.bandwidth = bandwidth;
    this.panSettle = Date.now() + 300;
    this.set({ pan: next });
    this.cmd(`display pan set 0x${this.panId.toString(16)} ${parts.join(' ')}`).catch((e) => {
      // abgelehnt: Anzeige auf den vorherigen Stand zurück
      this.log(`Panadapter: Radio lehnt „${parts.join(' ')}“ ab – ${e.message}`);
      this.set({ pan: { ...(this.state.pan || {}), center: before.center, bandwidth: before.bandwidth } });
    });
  }
  sliceCreate() {
    if (this.state.slices.length >= 4) return;
    const a = this.active(); const f = a ? (a.freq + 5000) / 1e6 : this.fc.startFreq;
    this.send(`slice create pan=0x${this.panId.toString(16)} freq=${f.toFixed(6)} mode=${a ? a.mode : 'USB'}`);
  }
  sliceRemove(idx) { if (idx === this.splitIdx) return this.splitOff(); if (this.state.slices.length > 1) this.send(`slice remove ${idx}`); }
  setActiveSlice(idx) { super.setActiveSlice(idx); this.send(`slice set ${idx} active=1`); }

  ptt(on) {
    if (on) { if (this.daxTx) this.send('transmit set dax=1'); this.send('xmit 1'); }
    else { this.send('xmit 0'); if (this.daxTx) setTimeout(() => this.send('transmit set dax=0'), 300); }
  }
  txAudio(f32) {
    // DAX-TX: immer volle Pakete zu 128 Samples (int16 mono 24 kHz), Rest bis zum nächsten Aufruf puffern
    if (!this.daxTx || !this.udp) return;
    const up = this.interp.process(f32);
    const all = this.txRest && this.txRest.length ? Float32Array.from([...this.txRest, ...up]) : up;
    let o = 0;
    for (; o + 128 <= all.length; o += 128) this.sendDaxTx(all.subarray(o, o + 128));
    this.txRest = all.slice(o);
  }
  txFlush() {
    if (this.txRest && this.txRest.length) { const p = new Float32Array(128); p.set(this.txRest); this.sendDaxTx(p); }
    this.txRest = null;
  }
  sendDaxTx(chunk) {
    const buf = Buffer.alloc(chunk.length * 2);
    for (let i = 0; i < chunk.length; i++) buf.writeInt16BE(Math.max(-32767, Math.min(32767, Math.round(chunk[i] * 32767))), i * 2);
    this.udp.send(vita.buildAudio(this.daxTx, this.txCount++, buf, vita.PCC.AUDIO_I16), 4991, this.ip);
    this.txPk = (this.txPk || 0) + 1; if (!this.txPkT0) this.txPkT0 = Date.now();
  }
  txPacketsReset() { this.txPk = 0; this.txPkT0 = 0; }
  txPackets() {
    const n = this.txPk || 0, dt = this.txPkT0 ? (Date.now() - this.txPkT0) / 1000 : 0; this.txPacketsReset();
    return n ? `${n} Pakete, ${dt ? Math.round(n / dt) : '–'}/s (soll 187,5/s)` : null;
  }

  cwSend(text) { const t = String(text).toUpperCase().replace(/"/g, '').replace(/ /g, '\x7f'); if (t) this.send(`cwx send "${t}"`); }
  cwStop() { this.send('cwx clear'); }
  cwSpeed(wpm) { this.send(`cw wpm ${Math.max(5, Math.min(60, Math.round(wpm)))}`); }
  setPower(w) { this.setTxW('rfpower', Math.max(0, Math.min(100, Math.round(w)))); }
  // Leistung setzen: Die Quittung (R…|0) gilt als Bestätigung, falls das Radio den Wert dem Absender nicht noch einmal meldet
  setTxW(key, v) {
    this.cmd(`transmit set ${key}=${v}`).then(() => {
      const f = this.state.flex || {}, k = key === 'rfpower' ? 'rfpower' : 'tunePower';
      if (!f.tx || f.tx[k] !== v) this.setFlex({ tx: { ...f.tx, [k]: v } });
      if (key === 'rfpower' && this.state.rfPower !== v) this.set({ rfPower: v });
    }).catch((e) => this.log(e.message));
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.pingTimer); clearInterval(this.regTimer);
    try { if (this.sock) { this.sock.write(`C${this.seq++}|xmit 0\n`); this.sock.end(); } } catch {}
    try { USED_UDP.delete(this.udpPort); this.udp && this.udp.close(); } catch {}
    try { this.discoverySock && this.discoverySock.close(); } catch {}
    this.sock = null;
  }
}

// Alle FlexRadios im Netz finden (Discovery-Broadcast auf UDP 4992, ca. 1x pro Sekunde)
FlexRadio.discoverAll = function (ms = 3500) {
  return new Promise((resolve) => {
    const found = new Map();
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    s.on('message', (m, rinfo) => {
      const p = vita.parse(m); if (!p || p.pcc !== vita.PCC.DISCOVERY) return;
      const i = kv(p.payload.toString('ascii').replace(/\0/g, ''));
      const ip = i.ip || rinfo.address;
      found.set(ip, { ip, model: i.model || 'FLEX', nickname: (i.nickname || '').replace(/_/g, ' '), serial: i.serial || '', version: i.version || '', status: i.status || '', inUse: i.gui_client_programs || '' });
    });
    s.on('error', () => {});
    try { s.bind(4992); } catch {}
    setTimeout(() => { try { s.close(); } catch {} resolve([...found.values()]); }, ms);
  });
};

module.exports = FlexRadio;
