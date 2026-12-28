'use strict';
// Kern des Gateways: Clients, Radiowahl je Benutzer (jedes Radio ein Rig), Chat, Rotoren, Cluster, Log und Wavelog je Benutzer.
const clock = require('./clock');
const cfgMod = require('./config');
const auth = require('./auth');
const logbook = require('./logbook');
const Rotor = require('./rotor');
const AntennaGenius = require('./ag');
const { Interlock } = require('./interlock');
const Cluster = require('./cluster');
const { Wavelog, lookupMode } = require('./wavelog');
const Rig = require('./rig');
const usb = require('./usb'), fs = require('fs');

const RANK = { listener: 0, operator: 1, admin: 2 };

class Station {
  constructor(cfg) {
    this.cfg = cfg;
    this.clients = new Set(); this.links = new (require('./link').LinkHub)(this);
    const st = cfgMod.readJson('state.json', {});
    this.txEnabled = !!st.txEnabled;
    this.chat = [];
    this.logLines = [];
    this.rigs = new Map();                 // Radio-ID -> Rig
    this.sel = cfgMod.readJson('selection.json', {});   // Benutzer -> gewähltes Radio
    clock.on('status', (st) => this.broadcast(st));
    clock.on('log', (m) => this.log(m));
    setInterval(() => this.broadcast(clock.status()), 60000).unref();   // Browser-Countdown nachführen
    this.oms = new Map();                  // Node-RED-Zugang -> { amp, subs }
    this.pgxls = new Map();                // Adresse -> { pg, subs }
    this.flexSeen = new Map();             // Flex-IP -> Discovery-Daten (andere verbundene Clients)
    this.startFlexWatch();
    this.bootAt = Date.now(); this.offWatch = setInterval(() => this.checkOff(), 1000); this.offWatch.unref();
    this.watchdog = setInterval(() => { for (const r of this.rigs.values()) r.checkTx(); }, 200);
    this.idleWatch = setInterval(() => { for (const r of this.rigs.values()) { r.checkIdle(); r.syncTempo(); } }, 2000);
    this.wls = new Map(); this.wlBusy = false;
    const n = logbook.migrate(auth.listUsers()); if (n) this.log(`Bisheriges Log (${n} QSOs) auf die Benutzer verteilt`);
    for (const key of auth.allKeys()) { const p = auth.getProfile(key), k = logbook.stampStation(key, p.call || this.cfg.station.callsign); if (k) this.log(`Log ${key}: ${k} QSOs mit Stationsrufzeichen ${p.call || this.cfg.station.callsign} gekennzeichnet`); }
    this.migrateWavelog();
    this.wlTimer = setInterval(() => this.wlRetry(), 60000);
    setTimeout(() => this.wlSyncAll(), 10000).unref(); this.wlSyncTimer = setInterval(() => this.wlSyncAll(), 5 * 60000); this.wlSyncTimer.unref();   // Wavelog-QSOs für DUPE/DXCC
    usb.on('change', () => { clearTimeout(this.usbT); this.usbT = setTimeout(() => this.pushUsb(), 300); });
    this.ilk = new Interlock(this);
    try { this.usbSeen = new Map(usb.scan().devs.map(g => [g.key, g.label])); if (this.usbSeen.size) this.log('USB-Geräte: ' + [...this.usbSeen.values()].join(', ')); } catch (e) { this.log('USB: ' + e.message); }
    this.syncRigs();
  }

  // ---------- USB-Geräte ----------
  // Angesteckte Geräte mit der Angabe, wo sie in ML-Remote schon eingetragen sind
  usbState() {
    const s = usb.scan(), real = (p) => { try { return fs.realpathSync((process.env.MLR_SYSROOT || '') + p); } catch { return ''; } };
    const uses = [];
    for (const d of this.cfg.radios || []) { for (const k of ['port', 'pttPort', 'wkPort', 'cwPort']) if (d[k]) uses.push([d[k], d.name]); for (const k of ['audioIn', 'audioOut']) if (d[k]) uses.push([d[k], d.name]); if (d.sdrEnabled && s.devs.filter(x => x.kind === 'sdr')[+d.sdrDevice || 0]) uses.push([s.devs.filter(x => x.kind === 'sdr')[+d.sdrDevice || 0].key, d.name]); }
    for (const d of this.cfg.rotors || []) if (d.serial) uses.push([d.serial, d.name]);
    const by = (l) => { const r = l.filter(Boolean).map(x => (x.startsWith('/dev/') && real(x)) || x); return [...new Set(uses.filter(([x]) => r.includes((x.startsWith('/dev/') && real(x)) || x)).map(u => u[1]))]; };
    for (const g of s.devs) g.usedBy = by([...g.ports, g.audioIn, g.audioOut, g.kind === 'sdr' && g.key]);
    for (const p of s.serial) p.usedBy = by([p.path, p.node]);
    return s;
  }
  pushUsb() {
    let s; try { s = this.usbState(); } catch (e) { return this.log('USB: ' + e.message); }
    const now = new Map(s.devs.map(g => [g.key, g.label])), old = this.usbSeen || new Map();
    for (const [k, l] of now) if (!old.has(k)) this.log('USB angesteckt: ' + l); for (const [k, l] of old) if (!now.has(k)) this.log('USB abgezogen: ' + l);
    this.usbSeen = now; for (const c of this.clients) if (this.can(c, 'admin')) this.send(c, { t: 'usb', ...s });
  }

  log(msg) {
    const line = new Date().toISOString().slice(11, 19) + ' ' + msg;
    console.log(line); this.logLines.push(line); if (this.logLines.length > 300) this.logLines.shift();
  }

  // ---------- Radios ----------
  // Rigs zur Geräteliste passend halten; geänderte Geräte neu starten
  syncRigs() {
    const devs = this.cfg.radios || [];
    for (const [id, rig] of this.rigs) if (!devs.some(d => d.id === id)) {
      rig.stopRadio('entfernt'); for (const c of rig.clients()) c.rigId = null; this.rigs.delete(id);
    }
    for (const d of devs) {
      const rig = this.rigs.get(d.id);
      if (!rig) { const nr = new Rig(this, d); this.rigs.set(d.id, nr); if (nr.permanent()) nr.ensureRunning(); continue; }
      if (JSON.stringify(rig.dev) !== JSON.stringify(d)) rig.restart(d); else if (rig.permanent()) rig.ensureRunning(); else rig.checkIdle();   // Interlock ein-/ausgeschaltet
    }
    this.pushRadios();
  }
  rig(id) { return this.rigs.get(id) || null; }
  rigOf(c) { return c.rigId ? this.rigs.get(c.rigId) || null : null; }
  radioList() { return { t: 'radios', list: [...this.rigs.values()].map(r => { const i = r.info(); if (r.dev.type === 'flex') { i.others = this.flexOthers(r); i.on = !!r.flexOnNow; } return i; }) }; }
  // ----- FlexRadio: andere verbundene Clients aus dem Discovery-Broadcast (gui_client_programs/stations/handles) -----
  startFlexWatch() {
    const dgram = require('dgram'), vita = require('./radios/vita');
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    s.on('message', (m, ri) => {
      const p = vita.parse(m); if (!p || p.pcc !== vita.PCC.DISCOVERY) return;
      const i = {}; for (const x of p.payload.toString('ascii').replace(/\0/g, '').matchAll(/(\w+)=(\S*)/g)) i[x[1]] = x[2];
      this.noteFlexVersion(i);
      const ip = i.ip || ri.address, list = (k) => String(i[k] || '').split(',').filter(Boolean);
      const e = { serial: i.serial || '', programs: list('gui_client_programs'), stations: list('gui_client_stations').map(x => x.replace(/_/g, ' ')), handles: list('gui_client_handles').map(x => parseInt(x, 16)) };
      const prev = this.flexSeen.get(ip), key = JSON.stringify(e);
      this.flexSeen.set(ip, { ...e, ts: Date.now(), key });
      if (!prev || prev.key !== key) this.pushRadios();
    });
    s.on('error', (e) => this.log('Flex-Discovery: ' + e.message));
    try { s.bind(4992); } catch (e) { this.log('Flex-Discovery: ' + e.message); }
    setInterval(() => { for (const [ip, e] of this.flexSeen) if (Date.now() - e.ts > 6000) { this.flexSeen.delete(ip); this.pushRadios(); } }, 2000).unref();
  }
  // ----- SmartSDR-Version echter Flex-Radios für die Emulation („auto“). Eigene Emulationen (auch aus ML-Control) zählen nicht. -----
  noteFlexVersion(i) {
    const ser = i.serial || '', ver = i.version || ''; if (!ser || !/^\d+(\.\d+){2,3}$/.test(ver)) return;
    if (/^2450-1213-6600-03\d\d$/.test(ser) || [...this.rigs.values()].some(r => r.dev.type !== 'flex' && r.dev.fxSerial === ser)) return;
    const all = this.flexVers = this.flexVers || cfgMod.readJson('flexversion.json', {});
    if (all[ser] && all[ser].version === ver) return;
    all[ser] = { version: ver, model: i.model || 'FLEX' }; cfgMod.writeJson('flexversion.json', all);
    this.log(`SmartSDR-Version ${ver} von ${i.model || 'Flex'} ${ser} übernommen – Emulation meldet ${this.flexVersion()}`);
  }
  // Bei mehreren Radios gilt die höchste Version
  flexVersion() {
    const all = this.flexVers = this.flexVers || cfgMod.readJson('flexversion.json', {}), n = (v) => v.split('.').map(Number);
    return Object.values(all).map(x => x.version).sort((a, b) => { const p = n(a), q = n(b); for (let k = 0; k < 4; k++) if ((p[k] || 0) !== (q[k] || 0)) return (q[k] || 0) - (p[k] || 0); return 0; })[0] || '';
  }
  // Adresse eines Flex wie in flexOthers: fest eingetragen, zuletzt verbunden oder das einzige echte Flex im Netz
  flexIpOf(r) {
    if (r.radio && r.radio.ip) r.flexIp = r.radio.ip; const ip = String(r.dev.ip || '').trim() || r.flexIp; if (ip) return ip;
    const emu = new Set([...this.rigs.values()].map(x => x.dev.fxIp).filter(Boolean)), real = [...this.flexSeen.keys()].filter(x => !emu.has(x)); return real.length === 1 ? real[0] : '';
  }
  flexOthers(r) {
    if (r.radio && r.radio.ip) r.flexIp = r.radio.ip;
    let ip = String(r.dev.ip || '').trim() || r.flexIp;
    if (!ip) {   // ohne feste IP: nur wenn genau ein echtes Flex im Netz ist (eigene Emulationen ausgenommen)
      const emu = new Set([...this.rigs.values()].map(x => x.dev.fxIp).filter(Boolean));
      const real = [...this.flexSeen.keys()].filter(x => !emu.has(x)); if (real.length === 1) ip = real[0];
    }
    const e = ip && this.flexSeen.get(ip); if (!e) return [];
    const own = r.radio && r.radio.state && r.radio.state.connected ? r.radio.handle : 0;
    return e.programs.map((p, k) => ({ program: p, station: e.stations[k] || '', handle: e.handles[k] }))
      .filter(x => !(own && x.handle === own)).map(({ program, station }) => ({ program, station }));
  }
  // ----- Ausgeschaltet? Flex: keine Meldung im Netz (Discovery) und bei bekannter IP auch keine Antwort auf TCP 4992 -----
  checkOff() {
    let ch = false;
    for (const r of this.rigs.values()) {
      const off = r.dev.type === 'flex' ? this.flexOff(r) : r.catOff(), on = r.dev.type === 'flex' && !off && (Date.now() - this.bootAt >= 8000 || !r.silentAt && !!r.seenOn);
      if (on !== !!r.flexOnNow) { r.flexOnNow = on; ch = true; }
      if (off !== !!r.off) { r.off = off; ch = true; this.log(`[${r.dev.name}] ${off ? 'ausgeschaltet (nicht erreichbar)' : 'eingeschaltet'}`); }
    }
    if (ch) this.pushRadios();
  }
  flexOff(r) {
    const now = Date.now(), x = r.radio, fixed = String(r.dev.ip || '').trim(), ip = fixed || (x && x.ip) || r.flexIp;
    if (r.running && x && x.state.connected && now - (x.lastRx || 0) < 6000) return this.flexOn(r);
    if (ip && this.flexSeen.has(ip)) return this.flexOn(r);
    if (!fixed) {   // ohne feste IP: jedes andere echte Flex im Netz kann es sein (eigene Emulationen und fest eingetragene Geräte zählen nicht)
      const emu = new Set([...this.rigs.values()].map(q => q === r ? '' : q.dev.type === 'flex' ? String(q.dev.ip || '').trim() : q.dev.fxIp).filter(Boolean)), ser = new Set([...this.rigs.values()].filter(q => q.dev.type !== 'flex').map(q => q.dev.fxSerial).filter(Boolean));
      if ([...this.flexSeen].some(([a, e]) => !emu.has(a) && !ser.has(e.serial) && !/^2450-1213-6600-03\d\d$/.test(e.serial))) return this.flexOn(r);
    }
    if (now - this.bootAt < 8000) return !!r.off;   // nach dem Start erst auf Meldungen warten
    if (!r.silentAt) { r.silentAt = now; r.probeFail = 0; r.probeAt = 0; }
    if (!ip) return true;
    // Meldung fehlt: direkt nachfragen, alle 10 s. Die Verbindung wird sofort wieder geschlossen und belegt nichts.
    if (!r.probing && now - r.probeAt >= (r.probeFail === 1 ? 3000 : 10000)) {
      r.probing = true; r.probeAt = now;
      const s = require('net').connect({ host: ip, port: 4992 }); let done = false;
      const end = (ok) => { if (done) return; done = true; r.probing = false; r.probeFail = ok ? 0 : r.probeFail + 1; s.destroy(); };
      s.setTimeout(2000, () => end(false)); s.on('connect', () => end(true)); s.on('error', () => end(false));
    }
    return r.probeFail >= 2 ? true : r.probeFail === 0 && r.probeAt && !r.probing ? false : !!r.off;
  }
  flexOn(r) { r.seenOn = true; r.silentAt = 0; r.probeFail = 0; return false; }
  pushRadios() { clearTimeout(this.rlT); this.rlT = setTimeout(() => this.broadcast(this.radioList()), 50); }
  // ----- Letzter Stand des Flex pro Radio (flexstate.json) -----
  radioStates() { if (!this.rstates) this.rstates = cfgMod.readJson('flexstate.json', {}); return this.rstates; }

  // ---------- PGXL: eine Verbindung je Adresse, von mehreren Radios genutzt ----------
  pgxlSubscribe(host, code, cb) {
    let e = this.pgxls.get(host);
    if (!e) {
      const { Pgxl } = require('./radios/pgxl');
      const pg = new Pgxl(host, code, (m) => this.log('[PGXL] ' + m));
      e = { pg, subs: new Set() }; this.pgxls.set(host, e);
      pg.on('status', (st) => { pg.lastError = st.error || ''; for (const f of e.subs) f(); });
      pg.on('state', () => { for (const f of e.subs) f(); });
      pg.start();
    }
    e.subs.add(cb);
    return () => { e.subs.delete(cb); if (!e.subs.size) { e.pg.stop(); this.pgxls.delete(host); } };
  }
  // ---------- OM2500A über Node-RED: eine Abfrage je Adresse, von mehreren Radios genutzt ----------
  omSubscribe(key, c, cb) {
    let e = this.oms.get(key);
    if (!e) {
      const { NrAmp } = require('./nramp');
      e = { amp: new NrAmp(c, (m) => this.log('[OM2500A] ' + m)), subs: new Set() }; this.oms.set(key, e);
      e.amp.on('state', () => { for (const f of e.subs) f(); }); e.amp.start();
    }
    e.subs.add(cb);
    return () => { e.subs.delete(cb); if (!e.subs.size) { e.amp.stop(); if (this.oms.get(key) === e) this.oms.delete(key); } };
  }
  omGet(key) { const e = this.oms.get(key); return e ? e.amp : null; }
  pgxlGet(host) { const e = this.pgxls.get(host); return e ? e.pg : null; }

  logcheckFor(userName, call, radio) {
    try {
      const a = radio && radio.active ? radio.active() : null; const band = a ? logbook.bandOf(a.freq) : '';
      const r = logbook.forUser(auth.activeKey(userName)).check(call, band, 'FT8');
      return { wkd: r.worked > 0, dupe: !!r.dupe, newCtry: !!r.newCountry, newBand: !!r.newBand && !r.newCountry };
    } catch { return null; }
  }
  async stopAll() { this.ilk.stop(); await Promise.all([...this.rigs.values()].map(r => r.stopRadio('Gateway beendet'))); for (const e of this.pgxls.values()) e.pg.stop(); for (const e of this.oms.values()) e.amp.stop(); for (const a of (this.ags || new Map()).values()) a.stop(); }

  startAux() {
    this.rotors = new Map();
    for (const dev of this.cfg.rotors || []) {
      const ro = new Rotor(dev); this.rotors.set(dev.id, ro);
      ro.on('state', (st) => this.broadcast({ t: 'rotor', ...st }));
      ro.on('log', (m) => this.log(`[${dev.name}] ${m}`));
      ro.start();
    }
    this.broadcast({ t: 'rotors', list: this.rotorList() });
    this.ags = new Map();
    for (const dev of this.cfg.ags || []) {
      const ag = new AntennaGenius(dev); this.ags.set(dev.id, ag);
      ag.on('state', () => this.broadcast({ t: 'stacks', list: this.stackList() }));
      ag.on('log', (m) => this.log(`[${dev.name}] ${m}`));
      ag.start();
    }
    this.broadcast({ t: 'stacks', list: this.stackList() });
    clock.configure(this.cfg.station);
    this.cluster = new Cluster(this.cfg);
    this.cluster.on('spot', (sp) => { for (const c of this.clients) this.send(c, { t: 'spot', spot: this.decorate(sp, c.user.name) }); this.enrichSpot(sp); });
    this.cluster.on('status', (s) => this.broadcast({ t: 'cluster', ...s }));
    this.cluster.on('log', (m) => this.log(m));
    this.cluster.start();
  }
  rotorList() { return [...this.rotors.values()].map(r => r.status()); }
  stackList() { return [...(this.ags || new Map()).values()].map(a => a.status()); }
  async restartAux() { for (const r of this.rotors.values()) r.stop(); for (const a of (this.ags || new Map()).values()) a.stop(); this.cluster.stop(); for (const w of this.wls.values()) w.cache.clear(); this.startAux(); }
  decorate(sp, userName) {
    const key = userName ? auth.activeKey(userName) : '', c = key ? logbook.forUser(key).check(sp.call, logbook.bandOf(sp.freq), '') : { worked: 0 };
    const wl = key && sp.wlBy ? sp.wlBy[key] : undefined;
    const { wlBy, ...rest } = sp; void wlBy;
    return { ...rest, worked: c.worked, newCountry: c.newCountry, newBand: c.newBand, ...(wl ? { wl } : {}) };
  }

  // ---------- Wavelog je Profil ----------
  // name ist hier überall der Profilschlüssel (auth.activeKey/profileKey). Instanz nur, wenn das Profil einen aktivierten Zugang hat
  wlFor(name) {
    const w = name && auth.getWavelog(name);
    if (!w || !w.enabled || !w.url || !w.apiKey) return null;
    let inst = this.wls.get(name);
    if (!inst) { inst = new Wavelog(() => auth.getWavelog(name)); this.wls.set(name, inst); }
    return inst;
  }
  // Wavelog-QSOs je Benutzer abholen (beim Start und alle 5 Minuten; nur neue QSOs)
  async wlSync(name) {
    const wl = this.wlFor(name), w = auth.getWavelog(name) || {}, book = logbook.forUser(name);
    if (!wl || !w.stationProfileId) return book.extInfo();
    this.wlSyncing = this.wlSyncing || new Set(); if (this.wlSyncing.has(name)) return book.extInfo();
    this.wlSyncing.add(name);
    try {
      const e = book.extEnsure(w.stationProfileId), first = !e.ts; let added = 0;
      for (let i = 0; i < 50; i++) {
        const r = await wl.contacts(e.lastId);
        if (r.n && r.adif) added += book.extAdd(r.adif);
        e.lastId = r.lastId;
        if (r.n < 20000) break;
      }
      const hadErr = !!e.err;
      book.extSave({ ts: Date.now(), err: '' });
      if (first || added || hadErr) this.log(`Wavelog-Abgleich ${name} (Profil #${w.stationProfileId}): ${added} neue QSOs, gesamt ${book.extInfo().n}`);
    } catch (err) {
      const msg = err.message || String(err), old = book.extData().err;
      book.extSave({ err: msg });
      if (old !== msg) this.log(`Wavelog-Abgleich ${name} fehlgeschlagen: ${msg}`);
    } finally { this.wlSyncing.delete(name); }
    return book.extInfo();
  }
  wlSyncAll() { for (const k of auth.allKeys()) if (this.wlFor(k)) this.wlSync(k); }
  wlReset(name) { setTimeout(() => this.wlSync(name), 500); this.wls.delete(name); for (const sp of this.cluster.spots) if (sp.wlBy) delete sp.wlBy[name]; this.enrichSpotsFor(name); }
  onlineNames() { return [...new Set([...this.clients].map(c => c.user.name))]; }
  sendToUser(name, obj) { for (const c of this.clients) if (c.user.name === name) this.send(c, obj); }
  enrichSpot(sp, onlyKey) {
    for (const name of onlyKey ? [onlyKey] : this.onlineNames().map(n => auth.activeKey(n))) {
      const wl = this.wlFor(name); if (!wl) continue;
      if (sp.wlBy && sp.wlBy[name]) continue;
      wl.lookup(sp.call, logbook.bandOf(sp.freq), '').then((v) => {
        if (!v) return; (sp.wlBy = sp.wlBy || {})[name] = v;
        const u = auth.userOfKey(name); if (auth.activeKey(u) === name) this.sendToUser(u, { t: 'spotUpdate', call: sp.call, freq: sp.freq, wl: v });
      });
    }
  }
  enrichSpotsFor(name) { if (this.cluster && this.wlFor(name)) for (const sp of this.cluster.spots.slice(0, 150)) this.enrichSpot(sp, name); }
  // Frühere Stations-Wavelog (Version 1.1/1.2) dem ersten Admin als persönlichen Zugang übertragen
  migrateWavelog() {
    const w = this.cfg.wavelog;
    if (!w || !w.url || !w.apiKey) return;
    const admin = auth.listUsers().find(u => u.role === 'admin' && !auth.getWavelog(u.name));
    if (admin) {
      auth.setWavelog(admin.name, { enabled: !!w.enabled, url: w.url, apiKey: w.apiKey, stationProfileId: w.stationProfileId || '', lookupOnlyStation: !!w.lookupOnlyStation });
      this.log(`Wavelog-Zugang der Station an ${admin.name} übertragen`);
      this.cfg.wavelog = { enabled: false, url: '', apiKey: '', stationProfileId: '', lookupOnlyStation: false };
      cfgMod.save(this.cfg);
    }
  }

  // ---------- Logbuch + Wavelog ----------
  logQso(q, user) {
    // Rufzeichen, Locator und Operator des aktiven Profils werden fest im QSO gespeichert
    const key = auth.activeKey(user.name), p = auth.getProfile(key) || {}, book = logbook.forUser(key), st = this.cfg.station;
    const rec = book.add({ ...q, station: p.call || st.callsign, myGrid: p.locator || st.locator || '' }, p.operator || p.call || user.name);
    if (this.wlFor(key)) { book.setField(rec.id, { wl: 'pending', wlUser: user.name }); this.wlUpload(key, rec); }
    try { this.links.qso(user.name, rec, p); } catch (e) { this.log('UDP-Logging: ' + e.message); }
    return rec;
  }
  async wlUpload(name, rec) {
    const book = logbook.forUser(name), wl = this.wlFor(name), me = auth.getProfile(name), user = auth.userOfKey(name);
    if (!wl) { book.setField(rec.id, { wl: 'err', wlErr: 'Kein Wavelog-Zugang' }); this.sendToUser(user, { t: 'logChanged' }); return; }
    try {
      await wl.upload(logbook.adifRecord(rec, (me && me.call) || this.cfg.station.callsign));
      book.setField(rec.id, { wl: 'ok', wlErr: '' }); wl.invalidate(rec.call);
    } catch (e) {
      book.setField(rec.id, { wl: 'err', wlErr: e.message }); wl.lastError = 'Upload: ' + e.message;
      this.log(`Wavelog-Upload ${rec.call} (${name}) fehlgeschlagen: ${e.message}`);
    }
    this.sendToUser(user, { t: 'logChanged' });
  }
  async wlRetry(onlyKey) {
    if (this.wlBusy) return 0;
    const todo = [];
    for (const k of auth.allKeys()) {
      if (onlyKey && k !== onlyKey) continue;
      if (!this.wlFor(k)) continue;
      for (const q of logbook.forUser(k).all()) if (q.wl === 'pending' || q.wl === 'err') todo.push([k, q]);
    }
    if (!todo.length) return 0;
    this.wlBusy = true;
    try { for (const [n, q] of todo.slice(0, 25)) await this.wlUpload(n, q); } finally { this.wlBusy = false; }
    return Math.min(25, todo.length);
  }


  // ---------- Clients ----------
  addClient(ws, user, ip) {
    const c = { ws, user, ip, audio: false, rigId: null, id: Math.random().toString(36).slice(2) };
    this.clients.add(c);
    this.send(c, {
      t: 'welcome', me: user, station: this.cfg.station, clock: clock.status(), radios: this.radioList(), rotors: this.rotorList(), stacks: this.stackList(),
      txBands: this.cfg.txBands, maxTx: this.cfg.tx.maxSeconds, chat: this.chat.slice(-50),
      cluster: this.cluster ? this.cluster.status() : null,
      spots: this.cluster ? this.cluster.spots.slice(0, 150).map(s => this.decorate(s, user.name)) : []
    });
    // zuletzt gewähltes Radio wieder aufnehmen (sonst das erste)
    const want = this.sel[user.name] && this.rigs.has(this.sel[user.name]) ? this.sel[user.name] : (this.rigs.keys().next().value || null);
    this.attach(c, want);
    this.enrichSpotsFor(auth.activeKey(user.name));
    ws.on('message', (data, isBinary) => {
      try {
        if (isBinary) { const r = this.rigOf(c); if (r) r.onBinary(c, data); }
        else this.onMessage(c, JSON.parse(data.toString()));
      } catch (e) { this.send(c, { t: 'notice', level: 'error', text: e.message }); }
    });
    ws.on('close', () => this.removeClient(c));
  }
  // Client einem Radio zuordnen (ein Benutzer – ein Radio: alle seine Sitzungen wechseln mit)
  attach(c, id) {
    const rig = id ? this.rigs.get(id) : null;
    c.rigId = rig ? rig.id : null;
    this.send(c, { t: 'selected', radio: c.rigId });   // zuerst: der Browser setzt damit seinen Radiozustand zurück
    if (rig) {
      rig.userJoined(c.user.name);
      this.send(c, { t: 'radio', full: rig.state() });
      this.send(c, rig.ftx.status()); this.send(c, rig.rtty.status()); this.send(c, rig.rade.status());
      if (rig.ampState) this.send(c, { t: 'amp', amp: rig.ampState });
      else this.send(c, { t: 'amp', amp: null });
      this.send(c, { t: 'antlock', lock: rig.antView() });
      this.send(c, { t: 'extras', extras: rig.extra || null });
    } else this.send(c, { t: 'radio', full: { connected: false, noRadio: true, status: 'Kein Radio eingerichtet', slices: [], caps: {} } });
    this.pushRadios();
  }
  selectRadio(c, id) {
    const rig = this.rigs.get(id); if (!rig) throw new Error('Radio unbekannt');
    const name = c.user.name, old = this.rigOf(c);
    if (old === rig) return;
    if (old && old.tx && old.tx.user === name) throw new Error('Während des Sendens nicht möglich');
    if (old && old.ftx.on_ && old.ftx.ctl && old.ftx.ctl.user.name === name && old.controller === name) old.ftx.stop('Radio gewechselt');
    if (old && old.rtty.on_ && old.rtty.ctl && old.rtty.ctl.user.name === name && old.controller === name) old.rtty.stop('Radio gewechselt');
    if (old && old.rade.on_ && old.rade.ctl && old.rade.ctl.user.name === name && old.controller === name) old.rade.stop('Radio gewechselt');
    const mine = [...this.clients].filter(x => x.user.name === name);
    for (const x of mine) x.rigId = null;
    if (old) old.userLeft(name, true);
    for (const x of mine) this.attach(x, id);
    this.sel[name] = id; cfgMod.writeJson('selection.json', this.sel);
    if (rig.controller && rig.controller !== name) this.send(c, { t: 'notice', level: 'info', text: `${rig.dev.name}: ${rig.controller} hat die Kontrolle – du hörst mit und kannst dich anstellen` });
  }
  removeClient(c) {
    this.clients.delete(c);
    const name = c.user.name, rig = this.rigOf(c);
    if (rig && !rig.clients().some(x => x.user.name === name)) rig.userLeft(name, false);
    else if (rig) rig.pushState();
    this.pushRadios();
  }
  send(c, obj) { if (c.ws.readyState === 1) c.ws.send(JSON.stringify(obj)); }
  broadcast(obj) { const s = JSON.stringify(obj); for (const c of this.clients) if (c.ws.readyState === 1) c.ws.send(s); }
  refreshUser(name) { const u = auth.getUser(name); this.links.refresh(name, u); for (const c of [...this.clients]) if (c.user.name === name) { if (!u) c.ws.close(); else { c.user = u; this.send(c, { t: 'me', me: u }); } } for (const r of this.rigs.values()) r.pushState(); }
  // ---------- Profile ----------
  // Rufzeichen/Locator nicht wechseln, solange der Benutzer sendet oder FT8/FT4 bedient
  profileBusy(name) {
    for (const r of this.rigs.values()) {
      if (r.tx && r.tx.user === name) return 'Während des Sendens nicht möglich';
      if (r.vp.cur && r.vp.cur.user === name) return 'Zuerst die CQ-Schleife beenden';
      if (r.ftx.on_ && r.ftx.ctl && r.ftx.ctl.user.name === name) return 'Zuerst FT8/FT4 beenden';
    }
    return '';
  }
  // Nach Wechsel oder Änderung: Browser des Benutzers auf den neuen Stand bringen
  profileChanged(name) {
    this.refreshUser(name);
    for (const c of this.clients) if (c.user.name === name) this.send(c, { t: 'spots', spots: this.cluster ? this.cluster.spots.slice(0, 150).map(s => this.decorate(s, name)) : [] });
    this.sendToUser(name, { t: 'logChanged' });
    this.enrichSpotsFor(auth.activeKey(name));
  }
  setTxEnabled(on, by) {
    this.txEnabled = !!on; cfgMod.writeJson('state.json', { txEnabled: this.txEnabled });
    if (!this.txEnabled) for (const r of this.rigs.values()) r.unkey('Senden vom Admin deaktiviert');
    this.log(`Senden ${this.txEnabled ? 'freigegeben' : 'gesperrt'} von ${by}`);
    for (const r of this.rigs.values()) r.pushState();
  }

  // ---------- Nachrichten ----------
  onMessage(c, m) {
    switch (m.t) {
      case 'select': return this.selectRadio(c, String(m.id || ''));
      case 'chat': {
        const text = String(m.text || '').slice(0, 500).trim(); if (!text) return;
        const msg = { from: c.user.name, call: c.user.call, text, ts: Date.now() };
        this.chat.push(msg); if (this.chat.length > 200) this.chat.shift();
        return this.broadcast({ t: 'chat', ...msg });
      }
      case 'rotor': {
        // Rotoren gehören keinem Radio: bedienen darf, wer an irgendeinem Radio die Kontrolle hat (oder Admin)
        if (!this.can(c, 'operator')) throw new Error('Keine Berechtigung für den Rotor');
        if (![...this.rigs.values()].some(r => r.controller === c.user.name) && !this.can(c, 'admin')) throw new Error('Rotor nur mit Kontrolle über ein Radio');
        const ro = this.rotors.get(m.id) || [...this.rotors.values()][0]; if (!ro) throw new Error('Kein Rotor eingerichtet');
        if (m.action === 'turn') ro.turn(m.deg); else if (m.action === 'stop') ro.stopMotion();
        return;
      }
      case 'stack': {
        // Stack-Umschaltung: wie Rotor – Kontrolle über ein Radio (oder Admin); nie während gesendet wird
        if (!this.can(c, 'operator')) throw new Error('Keine Berechtigung für die Antennenumschaltung');
        if (![...this.rigs.values()].some(r => r.controller === c.user.name) && !this.can(c, 'admin')) throw new Error('Umschalten nur mit Kontrolle über ein Radio');
        const busy = [...this.rigs.values()].find(r => r.tx);
        if (busy) throw new Error(`Umschalten gesperrt – ${busy.dev.name} sendet`);
        const ag = this.ags && this.ags.get(String(m.id)); if (!ag) throw new Error('Antenna Genius unbekannt');
        if (!ag.connected) throw new Error('Antenna Genius nicht verbunden');
        ag.select(+m.num).then(() => this.log(`Stack: ${ag.dev.name} Ausgang ${m.num} von ${c.user.name}`)).catch((e) => this.send(c, { t: 'notice', level: 'error', text: e.message }));
        return;
      }
      case 'admin':
        if (!this.can(c, 'admin')) throw new Error('Nur für Admins');
        if (m.action === 'txEnable') this.setTxEnabled(m.on, c.user.name);
        return;
      case 'pan': {   // Spektrum sichtbar? Tempo dieses Browsers
        c.pan = !!m.on; if ([50, 100, 200].includes(+m.tempo)) c.tempo = +m.tempo;
        const rig = this.rigOf(c); if (rig) rig.syncTempo(); return;
      }
      case 'auWatch': case 'auLevel': {   // Soundkarten-Pegel im Gerätedialog
        if (!this.can(c, 'admin')) throw new Error('Nur für Admins');
        const rig = this.rigs.get(String(m.radio || ''));
        if (m.t === 'auWatch') { c.auWatch = rig ? rig.id : null; if (rig) rig.auState(c); return; }
        if (!rig) throw new Error('Radio unbekannt');
        return rig.setAudioLevel(m);
      }
      case 'logcheck': {
        const call = String(m.call || '').toUpperCase();
        const key = auth.activeKey(c.user.name), res = logbook.forUser(key).check(call, m.band, m.mode);
        this.send(c, { t: 'logcheck', call, ...res });
        const wl = this.wlFor(key);
        if (wl) wl.lookup(call, m.band, lookupMode(m.mode)).then((v) => this.send(c, { t: 'logcheckWl', call, wl: v, error: v ? '' : wl.lastError }));
        return;
      }
      case 'ping': return this.send(c, { t: 'pong', ts: m.ts });
      case 'layout': return; // Ansicht wird über /api/me/layout gespeichert
    }
    const rig = this.rigOf(c);
    if (!rig) throw new Error('Kein Radio gewählt');
    return rig.onMessage(c, m);
  }
  can(c, rank) { return RANK[c.user.role] >= RANK[rank]; }
}

module.exports = Station;
