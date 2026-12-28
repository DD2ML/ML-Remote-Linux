'use strict';
// Ein Radio im Betrieb: Verbindung, Kontrolle/Warteschlange, Senden mit Sicherheitsregeln, FT8,
// Audio/Panadapter an die Benutzer, die dieses Radio gewählt haben, letzter Flex-Stand je Operator, PGXL.
// Mehrere Rigs laufen gleichzeitig; ein Radio ist nur verbunden, solange es jemand gewählt hat.
const cfgMod = require('./config');
const auth = require('./auth');
const { Encoder, decode } = require('../public/adpcm');
const { Limiter, Agc } = require('../public/level');
const eq = require('./eq');
const RX_RATE = 12000;
const voice = require('./voice');
const { Ftx } = require('./ftx');
const { Rtty, DONE: RTTY_DONE } = require('./rtty');
const { Rade, DONE: RADE_DONE } = require('./rade');
const RadioBase = require('./radios/base');

const DRIVERS = { demo: () => require('./radios/demo'), flex: () => require('./radios/flex'), k3s: () => require('./radios/k3s'), ft2000: () => require('./radios/ft2000'), ic7300: () => require('./radios/ic7300'), ft710: () => require('./radios/ft710') };
const RANK = { listener: 0, operator: 1, admin: 2 };
const IDLE_MS = 10000;
const PAN_MS = { flex: { 50: 66, 100: 100, 200: 166 }, cat: { 50: 66, 100: 100, 200: 200 } };   // ms je Spektrumbild und Tempo; ohne Flex entsteht daraus auch der Wasserfall
const auDb = (v) => Math.max(-30, Math.min(20, Math.round(+v || 0)));   // Soundkarten-Pegel in dB

// Bandgrenzen für Antennen pro Band (MHz)
const ANT_BAND_RANGES = { '160m': [1.8, 2.0], '80m': [3.5, 4.0], '60m': [5.25, 5.45], '40m': [7.0, 7.3], '30m': [10.1, 10.15], '20m': [14.0, 14.35], '17m': [18.068, 18.168], '15m': [21.0, 21.45], '12m': [24.89, 24.99], '10m': [28.0, 29.7], '6m': [50.0, 54.0], '4m': [70.0, 70.5], '2m': [144.0, 148.0], '70cm': [430.0, 440.0], '23cm': [1240.0, 1300.0] };
const antBandOf = (hz) => { const m = (+hz || 0) / 1e6; for (const [b, [lo, hi]] of Object.entries(ANT_BAND_RANGES)) if (m >= lo - 0.005 && m <= hi + 0.005) return b; return ''; };

const AMP_LOST = 10000;   // ms: so lange gilt nach einem Verbindungsverlust zur PGXL der letzte Zustand
class Rig {
  constructor(st, dev) {
    this.st = st; this.dev = dev; this.id = dev.id;
    this.controller = null; this.queue = []; this.releaseTimer = null;
    this.tx = null; this.radio = null; this.running = false;
    this.enc = new Encoder(); this.audioSeq = 0; this.audioBuf = new Float32Array(0);
    this.lastMeter = 0; this.ampState = null; this.omSub = null; this.omKey = '';
    this.ftx = new Ftx(this); this.rtty = new Rtty(this); this.rade = new Rade(this); this.vp = new voice.Player(this);
  }
  get cfg() { return this.st.cfg; }
  log(msg) { this.st.log(`[${this.dev.name}] ${msg}`); }
  pushRadios() { this.st.pushRadios(); }
  clients() { return [...this.st.clients].filter(c => c.rigId === this.id); }
  broadcast(obj) { const s = JSON.stringify(obj); for (const c of this.clients()) if (c.ws.readyState === 1) c.ws.send(s); }
  send(c, obj) { this.st.send(c, obj); }
  sendToUser(name, obj) { for (const c of this.clients()) if (c.user.name === name) this.send(c, obj); }

  // ---------- Verbindung ----------
  ensureRunning() {
    clearTimeout(this.idleTimer); this.idleTimer = null;
    if (this.running) return;
    this.running = true;
    const dev = this.dev;
    let r;
    if (DRIVERS[dev.type]) r = new (DRIVERS[dev.type]())(this.cfg, dev);
    else { r = new RadioBase(this.cfg); r.state.status = 'Unbekannter Radiotyp'; }
    if (dev.type !== 'demo') r.state.rfPower = null;   // unbekannt, bis das Radio den Wert meldet
    this.radio = r; r.state.type = dev.type;   // der Browser unterscheidet damit Flex und Nicht-Flex
    r.on('state', (patch) => {
      if (patch.connected === false && dev.type !== 'demo') { r.state.rfPower = null; patch = { ...patch, rfPower: null }; const f = r.state.flex; if (f && f.tx) delete f.tx.tunePower; }
      this.broadcast({ t: 'radio', patch }); if (('slices' in patch || 'pan' in patch || 'activeSlice' in patch) && r.snapshot) this.scheduleSave(); if ('flex' in patch) this.syncAmp(); if ('rfPower' in patch || 'connected' in patch) this.enforcePwr(); if ('connected' in patch) this.st.pushRadios(); });
    r.on('ready', () => { if (r === this.radio) this.restoreState(); if (r === this.radio) { this.ftx.reconnected(); this.rtty.reconnected(); this.rade.reconnected(); } if (r === this.radio) this.syncTempo(); });
    r.on('meter', (p) => { const now = Date.now(); if (p && p.swr != null) this.swrMeasAt = now; else if (p && p.swr === null) this.lastMeter = 0; if (now - this.lastMeter > 100) { this.lastMeter = now; this.broadcast({ t: 'meter', smeter: r.state.smeter, fwdW: r.state.fwdW, swr: r.state.swr, mx: r.state.mx || null }); } });
    r.on('pan', (bins, meta) => this.sendPan(bins, meta));
    r.on('wfrow', (row, meta) => this.sendWf(row, meta));
    r.on('audio', (f) => this.onRadioAudio(this.rade.on_ ? this.rade.mix(f) : f));
    r.on('log', (m) => this.log(m));
    r.on('ampip', () => this.syncAmp());
    this.initAudioLevels(r);
    r.start().catch((e) => this.log('Start: ' + e.message));
    this.startAmp();
    this.startExtras();
    this.log(`verbunden (${dev.type})`);
    this.broadcast({ t: 'radio', full: r.state });
    this.st.pushRadios();
  }
  async stopRadio(reason) {
    clearTimeout(this.idleTimer); this.idleTimer = null;
    if (!this.running) return;
    this.unkey(reason || 'Radio getrennt'); this.ftx.stop(reason || 'Radio getrennt'); this.rtty.stop(reason || 'Radio getrennt'); this.rade.stop(reason || 'Radio getrennt');
    this.running = false;
    clearInterval(this.auT);
    const r = this.radio;
    try { await Promise.race([r.stop(), new Promise(res => setTimeout(res, 1500))]); } catch {}
    this.stopExtras(); this.auState();
    r.removeAllListeners();
    if (this.pgxlSub) { this.pgxlSub(); this.pgxlSub = null; } if (this.omSub) { this.omSub(); this.omSub = null; }
    clearTimeout(this.pwrT); clearTimeout(this.ampLostT); this.ampOn = false; this.ampLost = this.ampWant = 0;
    this.log('getrennt' + (reason ? ` (${reason})` : ''));
    this.st.pushRadios();
  }
  async restart(dev) { if (dev) this.dev = dev; const was = this.running; await this.stopRadio('neu gestartet'); if (was || this.clients().length || this.permanent()) this.ensureRunning(); }
  // Ohne Benutzer, ohne Senden und ohne laufendes FT8 nach 10 s trennen.
  // Läuft FT8 ohne Benutzer weiter, wird es nach 5 Minuten beendet (außer mitten in einer Aussendung).
  checkIdle() {
    if (!this.running) return;
    if (this.permanent()) return;   // Flex-Emulation oder Interlock: dauerhaft verbunden
    if (this.clients().length) { this.aloneSince = 0; clearTimeout(this.idleTimer); this.idleTimer = null; return; }
    if (!this.aloneSince) this.aloneSince = Date.now();
    if (this.ftx.on_ && !this.tx && !this.ftx.sending && Date.now() - this.aloneSince > 5 * 60000) this.ftx.stop('niemand hat das Radio gewählt');
    if (this.tx || this.ftx.on_) { clearTimeout(this.idleTimer); this.idleTimer = null; return; }
    if (this.idleTimer) return;
    this.idleTimer = setTimeout(() => { this.idleTimer = null; if (!this.clients().length && !this.tx && !this.ftx.on_) this.stopRadio('niemand hat es gewählt'); }, IDLE_MS);
  }
  // Nicht-Flex: Mode für Digimodes aus dem Geräte-Setup einstellen, Bandbreite 3 kHz
  applyDigMode() {
    const r = this.radio, t = this.dev.type; if (!r || t === 'flex' || !r.state || !(r.state.modes || []).length) return;
    const def = { k3s: 'DATA', ft2000: 'PKT-U', ic7300: 'DATA', ft710: 'DATA' }[t] || 'USB';
    const mode = (r.state.modes.includes(this.dev.digMode) ? this.dev.digMode : '') || (r.state.modes.includes(def) ? def : '');
    if (!mode) return;
    r.setMode(mode);
    if (!r.setFilterWidth) return;
    const got = r.setFilterWidth(3000, mode);
    if (typeof got === 'number' && got < 3000 && !this.digWarned) { this.digWarned = true; this.broadcast({ t: 'notice', level: 'warn', text: `${this.dev.name}: in ${mode} höchstens ${(got / 1000).toFixed(1).replace('.', ',')} kHz Bandbreite` }); }
  }
  permanent() { return this.dev.type !== 'flex' && !!(this.dev.fxEnabled || (this.dev.type !== 'demo' && this.st.ilk.on)); }   // Flex-Emulation oder Interlock (Frequenz muss bekannt sein)
  state() { return this.radio && this.running ? this.radio.state : { connected: false, status: 'nicht verbunden (nicht gewählt)', model: this.radio ? this.radio.state.model : '', slices: [], caps: {} }; }

  // ---------- Letzter Stand des Flex (je Radio, nicht je Benutzer) ----------
  // Geladen wird er nur nach einem neuen Verbindungsaufbau. Beim Übernehmen der Kontrolle bleibt das Radio, wo es ist.
  states() { return this.st.radioStates(); }
  scheduleSave() {
    if (!this.controller || Date.now() < (this.restoreUntil || 0)) return;
    const user = this.controller, r = this.radio, id = this.id;
    clearTimeout(this.saveT);
    this.saveT = setTimeout(() => {
      if (r !== this.radio || this.controller !== user || Date.now() < (this.restoreUntil || 0)) return;
      const snap = r.snapshot(); if (!snap) return;
      const all = this.states(); const e = all[id] = all[id] || { users: {} };
      e.state = { ...snap, saved: new Date().toISOString() }; e.last = user;
      try { cfgMod.writeJson('flexstate.json', all); } catch (err) { this.log('Stand speichern: ' + err.message); }
    }, 1500);
  }
  restoreState() {
    const r = this.radio;
    if (!r || !r.restore || !r.state.connected) return;
    const e = this.states()[this.id] || {}, snap = e.state || (e.users || {})[e.last];   // bis 1.9.17 je Benutzer gespeichert
    if (!snap) return;
    this.restoreUntil = Date.now() + 2500; clearTimeout(this.saveT);
    r.restore(snap).catch((err) => this.log('Stand wiederherstellen: ' + err.message));
    this.log('letzter Stand des Radios geladen');
  }

  // ---------- Power Genius XL (je Radio schaltbar, Verbindung je Adresse geteilt) ----------
  pgxlCfg() { const d = this.dev; return { name: 'PGXL', enabled: d.omEnabled ? false : d.pgxlEnabled === undefined ? d.type === 'flex' : !!d.pgxlEnabled, host: String(d.pgxlHost || '').trim(), code: d.pgxlCode || '', input: d.pgxlInput === 'B' ? 'B' : 'A', maxW: Math.max(1, Math.min(100, Math.round(+d.pgxlMaxW) || 15)) }; }
  // OM2500A über Node-RED (je Radio wählbar statt der PGXL)
  omCfg() { const d = this.dev; return { name: 'OM2500A', enabled: !!d.omEnabled && d.type !== 'demo', url: String(d.omUrl || '').trim(), token: d.omToken || '', user: d.omUser || '', pass: d.omPass || '', maxW: Math.max(1, Math.min(100, Math.round(+d.omMaxW) || 30)) }; }
  ampCfg() { const o = this.omCfg(); return o.enabled ? o : this.pgxlCfg(); }
  // gleiche Endstufe? (mehrere Radios können an derselben hängen)
  ampKey() { return this.omCfg().enabled ? 'om ' + this.omKey : this.pgxlCfg().enabled && this.pgxlHost ? 'pgxl ' + this.pgxlHost : ''; }
  startAmp() {
    if (this.omSub) { this.omSub(); this.omSub = null; } this.omKey = '';
    const o = this.omCfg(), kind = o.enabled ? 'om' : this.pgxlCfg().enabled ? 'pgxl' : '';
    // andere Endstufe eingestellt: alte Anzeige und alten Zustand verwerfen
    if (kind !== this.ampKind) { this.ampKind = kind; if (this.ampState) { this.ampState = null; this.ampLast = ''; this.broadcast({ t: 'amp', amp: null }); } }
    if (!o.enabled) return this.startPgxl();
    this.omKey = [o.url.replace(/\/+$/, ''), o.user, o.pass, o.token].join('\n');
    this.omSub = this.st.omSubscribe(this.omKey, o, () => this.syncAmp()); this.syncAmp();
  }
  syncOm() {
    const a = this.omKey && this.st.omGet(this.omKey); if (!a) return;
    const s = a.connected ? a.state : {}, tx = s.fwdW > 20;
    this.ampSeen(s.state || '', s.state === 'OPERATE');
    this.sendAmp({
      limit: this.pwrLimit(), model: 'OM2500A', om: true, state: tx && s.state === 'OPERATE' ? 'TRANSMIT' : s.state || '', operate: !!s.operate, on: !!s.on,
      transmit: tx, canOperate: a.connected && (s.on || !s.state), direct: a.connected, error: a.lastError, fwdW: s.fwdW || 0, alert: s.fault || ''
    });
  }
  startPgxl() {
    if (this.pgxlSub) { this.pgxlSub(); this.pgxlSub = null; }
    const pc = this.pgxlCfg(); if (!pc.enabled) { this.ampState = null; return; }
    const host = pc.host || (this.radio && this.radio.ampIp && this.radio.ampIp()) || '';
    if (!host) return;
    this.pgxlSub = this.st.pgxlSubscribe(host, pc.code, () => this.syncAmp());
    this.pgxlHost = host;
  }
  syncAmp() {
    if (this.omCfg().enabled) return this.syncOm();
    const pc = this.pgxlCfg(); if (!pc.enabled) { if (this.ampState) { this.ampState = null; this.ampLast = ''; this.broadcast({ t: 'amp', amp: null }); } return; }
    const r = this.radio; const viaRadio = r && r.state.flex ? r.state.flex.amp : null;
    const want = pc.host || (r && r.ampIp && r.ampIp()) || '';
    if (want && want !== this.pgxlHost) this.startPgxl();
    const p = this.pgxlHost ? this.st.pgxlGet(this.pgxlHost) : null;
    const d = p ? p.state : {}; const direct = !!(p && p.connected);
    const mx = (r && r.state.mx) || {};
    const stateWord = (direct && d.state) || (viaRadio && viaRadio.state) || '';
    this.ampSeen(stateWord, ['IDLE', 'OPERATE'].includes(stateWord) || /^TRANSMIT/.test(stateWord));
    if (!viaRadio && !p) { if (this.ampState) { this.ampState = null; this.ampLast = ''; this.broadcast({ t: 'amp', amp: null }); } return; }
    const amp = {
      limit: this.pwrLimit(), model: (viaRadio && viaRadio.model) || 'PGXL', state: stateWord,
      operate: ['IDLE', 'OPERATE'].includes(stateWord) || /^TRANSMIT/.test(stateWord),
      transmit: /^TRANSMIT/.test(stateWord), canOperate: direct || !!(viaRadio && viaRadio.handle && r && r.flexSet),
      direct, error: p ? (p.lastError || '') : '', ip: this.pgxlHost || '',
      fwdW: direct ? d.fwdW : mx.ampFwdW, swr: direct ? d.swr : mx.ampSwr, drvW: mx.ampDrvW,
      temp: direct ? d.temp : mx.ampTemp, hlTemp: d.hlTemp, cur: direct ? d.cur : mx.ampCur, vdd: d.vdd, vac: d.vac,
      input: pc.input, band: (pc.input === 'B' ? d.bandB : d.bandA) || '', bandA: d.bandA || '', bandB: d.bandB || '', meffa: d.meffa || '', fan: d.fan || '', alert: d.alert || ''
    };
    this.sendAmp(amp);
  }
  // gemeldeter Zustand der Endstufe (leer = keine Verbindung), Grundlage der Leistungsgrenze
  ampSeen(state, on) {
    if (state) { this.ampOn = on; this.ampLost = 0; if (this.ampOn) this.ampWant = 0; }
    else if (this.ampOn && !this.ampLost) { this.ampLost = Date.now(); clearTimeout(this.ampLostT); this.ampLostT = setTimeout(() => { if (this.running) this.syncAmp(); }, AMP_LOST + 100); }
    this.enforcePwr();
  }
  sendAmp(amp) {
    this.ampState = amp;
    // feste Taktung: höchstens alle 200 ms senden; ein bereits geplanter Versand wird nicht verschoben
    const now = Date.now(), wait = 200 - (now - (this.ampSent || 0));
    if (wait > 0) { if (!this.ampT) this.ampT = setTimeout(() => { this.ampT = null; this.syncAmp(); }, wait); return; }
    clearTimeout(this.ampT); this.ampT = null;
    // nur bei Änderung senden; neu dazukommende Browser bekommen den Stand beim Auswählen des Radios
    const js = JSON.stringify(amp); if (js === this.ampLast) return;
    this.ampLast = js; this.ampSent = now; this.broadcast({ t: 'amp', amp });
  }
  // ---------- Leistungsgrenze, solange die Endstufe auf Operate steht (Gerätedialog, voreingestellt PGXL 15 W, OM2500A 30 W) ----------
  // 0 = keine Grenze. ampWant: Operate ist angefordert, aber noch nicht gemeldet. Bei Verbindungsverlust gilt der letzte Stand noch 10 s.
  pwrLimit() {
    const pc = this.ampCfg(); if (!pc.enabled) return 0;
    const now = Date.now();
    return now < (this.ampWant || 0) || (this.ampOn && (!this.ampLost || now - this.ampLost < AMP_LOST)) ? pc.maxW : 0;
  }
  // Rundung der Leistungsstufen (0–255) bei FT-2000 und IC-7300
  pwrOver(w, L) { return w != null && w > L + (/^(ft2000|ic7300)$/.test(this.dev.type) ? 1 : 0); }
  pwrTune() { const f = this.radio && this.radio.state.flex; return this.dev.type === 'flex' && f && f.tx ? f.tx.tunePower : null; }
  enforcePwr() {
    const L = this.pwrLimit(), r = this.radio; if (!L || !this.running || !r || !r.state.connected) return;
    const p = this.pwrOver(r.state.rfPower, L), t = this.pwrOver(this.pwrTune(), L); if (!p && !t) return;
    const now = Date.now();
    if (now - (this.pwrAt || 0) >= 300) {
      this.pwrAt = now;
      if (p) r.setPower(L); if (t) r.flexSet('tunePower', L);
      if (now - (this.pwrMsg || 0) > 5000) {
        this.pwrMsg = now; const txt = p ? `Leistung von ${r.state.rfPower} W auf ${L} W reduziert` : `Tune-Leistung auf ${L} W reduziert`;
        const A = this.ampCfg().name; this.log(A + ' auf Operate: ' + txt); this.broadcast({ t: 'notice', level: 'warn', text: `${this.dev.name}: ${A} auf Operate – ${txt}` });
      }
    }
    clearTimeout(this.pwrT); this.pwrT = setTimeout(() => this.enforcePwr(), 320);   // nachprüfen, bis das Radio den Wert meldet
  }
  // Grund, warum gerade nicht gesendet werden darf
  pwrWhy(tune) {
    const L = this.pwrLimit(); if (!L) return '';
    if (this.radio.state.rfPower == null) return this.ampCfg().name + ' auf Operate: Radio hat seine Leistung noch nicht gemeldet – Senden gesperrt';
    if (!this.pwrOver(this.radio.state.rfPower, L) && !(tune && this.pwrOver(this.pwrTune(), L))) return '';
    this.enforcePwr(); return `${this.ampCfg().name} auf Operate: Radio meldet noch mehr als ${L} W – Senden gesperrt, bis die Leistung reduziert ist`;
  }
  // alle laufenden Radios an derselben Endstufe
  ampRigs() { const k = this.ampKey(); return [...new Set([this, ...[...this.st.rigs.values()].filter(x => k && x.running && x.ampKey() === k && x.radio && x.radio.state.connected)])]; }
  // OM2500A ein/aus (nur Admin) und Fehler zurücksetzen (mit Kontrolle); an einer PGXL gibt es das nicht
  async ampAction(c, action) {
    const a = this.omCfg().enabled && this.st.omGet(this.omKey); if (!a || !['on', 'off', 'reset'].includes(action)) return;
    if (action === 'reset') this.requireControl(c); else if (!this.can(c, 'admin')) throw new Error('Nur ein Admin darf die OM2500A ein- und ausschalten');
    const busy = this.ampRigs().find(x => x.tx || x.radio.state.tx); if (busy) throw new Error('Nicht während des Sendens');
    if (!a.connected) throw new Error(a.lastError || 'OM2500A nicht erreichbar');
    if (action === 'reset' && a.state.state && !a.state.on) throw new Error('OM2500A ist ausgeschaltet');
    this.log(`OM2500A ${{ on: 'EIN', off: 'AUS', reset: 'RESET' }[action]} (${c.user.name})`);
    if (!await a.cmd(action, action === 'reset' ? null : (s) => !!s.on === (action === 'on'))) throw new Error(`OM2500A hat ${action === 'on' ? 'EIN' : 'AUS'} nicht bestätigt`);
  }
  async ampOperate(c, on) {
    this.requireControl(c);
    if (this.tx) throw new Error('Nicht während des Sendens');
    const om = this.omCfg().enabled ? this.st.omGet(this.omKey) : null;
    if (om) {
      if (!om.connected) throw new Error(om.lastError || 'OM2500A nicht erreichbar');
      const why = { OFF: 'ist ausgeschaltet', 'WARM-UP': 'heizt noch vor', 'NOT READY': 'meldet: Operate nicht möglich' }[om.state.state];
      if (why && (on || !om.state.on)) throw new Error('OM2500A ' + why);
    }
    if (on) {   // erst alle Radios an dieser Endstufe auf die Grenze stellen, dann einschalten
      const rigs = this.ampRigs();
      const busy = rigs.find(x => x.tx || x.radio.state.tx); if (busy) throw new Error(`${busy.dev.name} sendet gerade`);
      const until = Date.now() + 3000; for (const x of rigs) { x.ampWant = until + 3000; x.enforcePwr(); }
      const over = () => rigs.find(x => x.pwrWhy(true));
      while (over() && Date.now() < until) await new Promise(res => setTimeout(res, 50));
      const bad = over(); if (bad) { for (const x of rigs) x.ampWant = 0; throw new Error(`${bad.dev.name}: Leistung ließ sich nicht auf ${bad.ampCfg().maxW} W reduzieren – ${this.ampCfg().name} bleibt auf Standby`); }
      if (!this.isController(c) || rigs.some(x => x.tx)) { for (const x of rigs) x.ampWant = 0; throw new Error('Operate abgebrochen'); }
    } else this.ampWant = 0;
    if (om) {
      this.log(`OM2500A ${on ? 'OPERATE' : 'STANDBY'} (${c.user.name})`);
      let ok = false; try { ok = await om.cmd(on ? 'operate' : 'standby', (s) => !!s.operate === on); } finally { if (on && !ok) for (const x of this.ampRigs()) x.ampWant = 0; }
      if (!ok) throw new Error(`OM2500A hat ${on ? 'OPERATE' : 'STANDBY'} nicht bestätigt` + (om.state.fault ? ` (${om.state.fault})` : ''));
      return;
    }
    const r = this.radio; const a = r && r.state.flex && r.state.flex.amp;
    // direkt an der PGXL (Befehl operate=1/0, wie im PGXL Utility) – geht an jedem Radio
    const p = this.pgxlHost ? this.st.pgxlGet(this.pgxlHost) : null;
    if (p && p.connected) { p.cmd(on ? 'operate=1' : 'operate=0'); setTimeout(() => p.cmd('status'), 150); return; }
    if (a && a.handle && r.flexSet) return r.flexSet('ampOperate', !!on);
    throw new Error('PGXL nicht erreichbar');
  }

  // ---------- Pegel der Soundkarte (K3S, FT-2000, IC-7300), je Radio in audiolevels.json ----------
  // Einstellen und Anzeigen nur im Gerätedialog (Admin). Messwerte bekommen nur die Admins, die ihn gerade offen haben.
  audioLevels() {
    if (!this.au) { const all = cfgMod.readJson('audiolevels.json', {}), v = Object.hasOwn(all, this.id) ? all[this.id] : {}; this.au = { rx: auDb(v.rx), tx: auDb(v.tx), tone: Math.max(5, Math.min(100, Math.round(+v.tone) || 60)) }; }
    return this.au;
  }
  // Sendepegel für FT8 und Prüfton (%), zugleich Höchstwert der Sprache. Wird je Radio gemerkt.
  saveTone(v) {
    if (v === this.audioLevels().tone) return; this.au = { ...this.audioLevels(), tone: v }; clearTimeout(this.toneT);
    this.toneT = setTimeout(() => { try { const all = cfgMod.readJson('audiolevels.json', {}); all[this.id] = this.au; cfgMod.writeJson('audiolevels.json', all); } catch (e) { this.log('Pegel speichern: ' + e.message); } }, 500);
  }
  // Sprache auf dem Weg ins Radio: nie höher als der Prüfton (0,5 dB Reserve für die Umrechnung auf die Rate der Soundkarte)
  voiceOut(f) { const m = this.ftx.level / 100 * 0.94, l = this.vlim || (this.vlim = new Limiter(m)); l.max = m;
    const now = Date.now(); if (now - (this.vlimAt || 0) > 250) l.reset(); this.vlimAt = now;   // neuer Durchgang: kein Rest vom vorigen
    return l.process(f);
  }
  // ---------- Equalizer für gesendete Sprache (Browser und Sprachspeicher), je Benutzer und Radio in eq.json ----------
  eqAll() { return this.st.eqs || (this.st.eqs = cfgMod.readJson('eq.json', {})); }
  eqOf(user) { return eq.clean(this.eqAll()[user + '|' + this.id]); }
  eqMsg(user) { return { t: 'eq', radio: this.id, bands: eq.BANDS, max: eq.MAX, ...this.eqOf(user) }; }
  eqSet(user, m, from) {
    this.eqAll()[user + '|' + this.id] = eq.clean(m);
    for (const x of this.clients()) if (x !== from && x.user.name === user) this.send(x, this.eqMsg(user));
    clearTimeout(this.st.eqT); this.st.eqT = setTimeout(() => { try { cfgMod.writeJson('eq.json', this.eqAll()); } catch (e) { this.log('Equalizer speichern: ' + e.message); } }, 400);
  }
  speechOut(f, user) {
    const q = this.eqf || (this.eqf = new eq.Equalizer()), now = Date.now(); if (now - (this.eqAt || 0) > 250) q.reset(); this.eqAt = now;   // neuer Durchgang: kein Rest vom vorigen
    q.set(this.eqOf(user)); return this.voiceOut(q.process(f));
  }
  auClients() { return [...this.st.clients].filter(c => c.auWatch === this.id); }
  auState(c) { const m = { t: 'auState', radio: this.id, ...this.audioLevels(), running: !!this.running }; for (const x of c ? [c] : this.auClients()) this.send(x, m); }
  initAudioLevels(r) {
    clearInterval(this.auT); if (!r.setAudioLevels) return;
    const v = this.audioLevels(); r.setAudioLevels(v.rx, v.tx); this.auState();
    const db = (x) => x < 0 ? null : Math.max(-60, Math.round(200 * Math.log10(x + 1e-9)) / 10);
    this.auT = setInterval(() => {
      const p = r.audioPeaks(), l = this.auClients(); if (!p || !l.length) return;
      for (const c of l) this.send(c, { t: 'auLevel', radio: this.id, in: db(p.in), rx: db(p.rx), tx: db(p.tx) });
    }, 200);
  }
  setAudioLevel(m) {
    if (!['k3s', 'ft2000', 'ic7300', 'ft710'].includes(this.dev.type)) throw new Error('Dieses Radio hat keine Soundkarten-Pegel');
    const v = this.au = { ...this.audioLevels() }; for (const k of ['rx', 'tx']) if (m[k] !== undefined && Number.isFinite(+m[k])) v[k] = auDb(m[k]);
    if (this.running && this.radio.setAudioLevels) this.radio.setAudioLevels(v.rx, v.tx);
    this.auState();
    clearTimeout(this.auSaveT);
    this.auSaveT = setTimeout(() => {
      try { const all = cfgMod.readJson('audiolevels.json', {}); all[this.id] = this.au; cfgMod.writeJson('audiolevels.json', all); } catch (e) { this.log('Pegel speichern: ' + e.message); }
      this.log(`Audio-Pegel: RX ${this.au.rx} dB, TX ${this.au.tx} dB`);
    }, 500);
  }

  // ---------- Audio / Panadapter ----------
  // Empfangston als Opus (Typ 9, 20 ms, 32 kbit/s) für Browser, die es können; alle anderen bekommen ADPCM (Typ 1)
  opusBlk(f, s) {
    if (this.opusBad) return null;
    try {
      if (!this.opus) { const a = require('./native').nativeRequire('audify'); this.opus = new a.OpusEncoder(RX_RATE, 1, 2049); this.opus.bitrate = 32000; this.opusPcm = Buffer.alloc(480); }
      const b = this.opusPcm; for (let i = 0; i < 240; i++) { const v = Math.round(f[i] * 32767); b.writeInt16LE(v > 32767 ? 32767 : v < -32768 ? -32768 : v, i * 2); }
      const e = this.opus.encode(b, 240), out = Buffer.allocUnsafe(e.length + 3); out[0] = 9; out[1] = s & 255; out[2] = (s >> 8) & 255; e.copy(out, 3); return out;
    } catch (e) { this.opusBad = true; this.log('Opus nicht verfügbar, Ton läuft als ADPCM: ' + e.message); return null; }
  }
  onRadioAudio(f) {
    const m = new Float32Array(this.audioBuf.length + f.length); m.set(this.audioBuf); m.set(f, this.audioBuf.length);
    let o = 0; const list = this.clients().filter(c => c.audio && c.ws.readyState === 1);
    while (m.length - o >= 240) {
      const p = m.subarray(o, o + 240), s = this.audioSeq++; o += 240;
      const op = list.some(c => c.opus) ? this.opusBlk(p, s) : null; let blk = null;
      for (const c of list) {
        if (c.ws.bufferedAmount >= 256 * 1024) continue;
        if (op && c.opus) { c.ws.send(op); continue; }
        if (!blk) { blk = this.enc.encode(p, 3); blk[0] = 1; blk[1] = s & 255; blk[2] = (s >> 8) & 255; }
        c.ws.send(blk);
      }
    }
    this.audioBuf = m.slice(o);
  }
  sendPan(bins, meta) {
    let b; const fu = this.radio && this.radio.fpsUser;
    if (meta && meta.center && meta.bandwidth && meta.minDbm !== undefined && meta.maxDbm !== undefined) {
      // Typ 5: Mitte, Breite (f64), Pegelbereich min/max dBm (f32) – gehören fest zu diesem Bild
      b = new Uint8Array(bins.length + 25); b[0] = 5; const dv = new DataView(b.buffer);
      dv.setFloat64(1, meta.center, true); dv.setFloat64(9, meta.bandwidth, true); dv.setFloat32(17, meta.minDbm, true); dv.setFloat32(21, meta.maxDbm, true); b.set(bins, 25);
    } else if (meta && meta.center && meta.bandwidth) {
      b = new Uint8Array(bins.length + 17); b[0] = 4; const dv = new DataView(b.buffer);
      dv.setFloat64(1, meta.center, true); dv.setFloat64(9, meta.bandwidth, true); b.set(bins, 17);
    } else { b = new Uint8Array(bins.length + 1); b[0] = 2; b.set(bins, 1); }
    for (const c of this.panClients()) if (this.panDue(c, 'panAt', fu ? 1000 / fu : PAN_MS[this.dev.type === 'flex' ? 'flex' : 'cat'][c.tempo || 100])) c.ws.send(b);
  }
  // Nur Browser, die das Spektrum gerade sehen (Nachricht „pan“)
  panClients() { return this.clients().filter(c => c.ws.readyState === 1 && c.ws.bufferedAmount < 128 * 1024 && c.pan !== false); }
  // Eigenes Tempo je Browser: überzählige Bilder und Zeilen auslassen (20 % Toleranz für Schwankungen der Quelle)
  panDue(c, k, ms) { const now = Date.now(), due = c[k] || 0; if (now < due - ms * 0.2) return false; c[k] = Math.max(due + ms, now - ms * 0.5); if (c[k] > now + ms) c[k] = now + ms; return true; }
  // Der Flex liefert so schnell, wie es der schnellste Zuschauer braucht
  syncTempo() {
    const r = this.radio; if (!this.running || !r || !r.setWfLine || !r.state.connected) return;
    const l = this.clients().filter(c => c.pan !== false).map(c => c.tempo || 100), want = l.length ? Math.min(...l) : 200;
    if (want !== r.wfLineMs) r.setWfLine(want);
  }
  // Typ 7: Wasserfall-Zeile des Flex: Frequenz des ersten Bins (f64), Bin-Breite (f64), Grundwert und Schrittweite (f32, Einheit des Radios),
  // dann ein Byte je Punkt. Schrittweite 0,5, bei mehr als 127 Einheiten Umfang entsprechend größer.
  sendWf(row, meta) {
    const l = this.panClients().filter(c => this.panDue(c, 'wfAt', c.tempo || 100)); if (!l.length) return;
    let lo = 32767, hi = -32768; for (let i = 0; i < row.length; i++) { const v = row[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
    const step = Math.max(64, (hi - lo) / 255), b = new Uint8Array(25 + row.length); b[0] = 7; const dv = new DataView(b.buffer);
    dv.setFloat64(1, meta.low, true); dv.setFloat64(9, meta.binBw, true); dv.setFloat32(17, lo / 128, true); dv.setFloat32(21, step / 128, true);
    for (let i = 0; i < row.length; i++) b[25 + i] = Math.min(255, Math.round((row[i] - lo) / step));
    for (const c of l) c.ws.send(b);
  }
  onBinary(c, data) {
    if (data[0] !== 3) return;
    if (!this.tx || this.tx.user !== c.user.name || this.tx.kind !== 'voice' || this.tx.la || this.tx.play) return;   // la/play: Ton kommt aus dem Logprogramm bzw. Sprachspeicher
    if (this.tx.rade) return this.rade.mic(decode(data, 1));
    this.radio.txAudio(this.speechOut(decode(data, 1), c.user.name));
  }

  // ---------- Rechte ----------
  can(c, rank) { return RANK[c.user.role] >= RANK[rank]; }
  isController(c) { return !!c && this.controller === c.user.name && c.rigId === this.id; }
  requireControl(c) { if (!this.isController(c)) throw new Error('Du hast keine Kontrolle über dieses Radio'); }
  // Slice, auf dem gesendet wird. Ohne Slices (K3S, FT-2000, IC-7300) bei Split mit der Frequenz von VFO B
  txSlice() {
    const r = this.radio; if (!r) return null; const s = r.state.slices || [];
    const x = s.find(q => q.tx) || r.active();
    return x && r.state.split && r.state.splitIdx == null ? { ...x, freq: r.state.freqB || 0 } : x;
  }
  freqB() { const st = this.radio ? this.radio.state : {}; if (st.splitIdx != null) { const b = st.slices.find(x => x.idx === st.splitIdx); return b ? b.freq : 0; } return st.freqB || 0; }
  // ---------- Split ----------
  // Quick Split: B = A + 5 kHz (SSB), + 1 kHz (CW), sonst gleiche Frequenz; Mode wie A, Senden auf B
  async quickSplit(on) {
    const r = this.radio, a = r && r.active();
    if (!r || !a || !r.state.connected) throw new Error('Radio nicht verbunden');
    if (this.tx || r.state.tx) throw new Error('Split nicht während des Sendens umschalten');
    if (!on) return r.splitOff();
    if (this.ftx.on_) throw new Error('In FT8/FT4 gibt es kein Split'); if (this.rade.on_) throw new Error('In RADE gibt es kein Split');
    return r.splitOn(a.freq + (/^(LSB|USB)$/.test(a.mode) ? 5000 : /^CW/.test(a.mode) ? 1000 : 0), a.mode);
  }
  // Split beenden (FT8/FT4, Bandwechsel); why = Text für den Hinweis
  async endSplit(why) {
    const r = this.radio; if (!r || !r.state.split || this.tx || r.state.tx) return;
    try { await r.splitOff(); } catch (e) { this.log('Split beenden: ' + e.message); return; }
    this.log('Split beendet: ' + why); this.broadcast({ t: 'notice', level: 'info', text: `${this.dev.name}: Split beendet – ${why}` });
  }
  bandOf(hz) { return antBandOf(hz); }
  inTxBand(hz) { const mhz = hz / 1e6; return this.cfg.txBands.some(([a, b]) => mhz >= a && mhz <= b); }
  txAllowed(c) {
    if (!this.isController(c)) return 'Nur wer die Kontrolle hat, darf senden';
    if (!this.can(c, 'operator') || !c.user.tx) return 'Keine Sendeberechtigung';
    if (!this.radio || !this.radio.state.connected) return 'Radio nicht verbunden'; if (this.trxOff()) return 'Das Radio ist ausgeschaltet';
    const s = this.txSlice(); if (!s || !this.inTxBand(s.freq)) return 'Sendefrequenz außerhalb der freigegebenen Bänder';
    if (this.antCfg().enabled && !this.antOk) return 'Antennenanschlüsse entsprechen nicht der Vorgabe – Senden gesperrt, bis sie stimmen';
    return this.st.ilk.check(this, s.freq) || this.pwrWhy() || null;
  }

  // ---------- Senden ----------
  key(c, kind) {
    const why = this.txAllowed(c) || (kind === 'tune' && this.pwrWhy(true)); if (why) { this.send(c, { t: 'notice', level: 'error', text: why }); return false; }
    if (kind !== 'cw' && this.cwDone()) this.unkey('CW fertig');
    if (this.tx) { if (this.tx.user === c.user.name) { this.tx.lastBeat = Date.now(); return true; } return false; }
    const s = this.txSlice();
    this.tx = { user: c.user.name, kind, since: Date.now(), lastBeat: Date.now(), freq: s.freq, mode: s.mode };
    if (kind === 'voice' || kind === 'ftx' || (kind === 'rtty' && !this.rtty.cfg().fsk)) this.radio.ptt(true);   // RTTY mit FSK: nur über den FSK-Port, ohne PTT
    else if (kind === 'tune' && this.radio.tuneTx) this.radio.tuneTx(true);
    if (kind === 'voice' && this.rade.on_) this.rade.begin(c);
    this.pushState(); this.st.pushRadios(); return true;
  }
  // PTT losgelassen. In RADE folgen noch der Rest der Sprache und der Schlussblock
  release() { if (this.tx && this.tx.rade) this.rade.finish(); else this.unkey('losgelassen'); }
  // CW-Text ist fertig gesendet, nur die kurze Nachlaufzeit der Sperre läuft noch
  cwDone() { return !!(this.tx && this.tx.kind === 'cw' && this.tx.heard && this.tx.idle); }
  keyFtx(c) { if (this.tx && this.tx.kind !== 'ftx') return false; return this.key(c, 'ftx'); }
  unkey(reason) {
    if (!this.tx) return;
    const t = this.tx; this.tx = null; this.swrHigh = 0; if (t.mic) this.send(t.mic, { t: 'mic', on: false }); if (t.play) this.vp.ended(t.play, reason); if (t.rtty) this.rtty.ended(t.rtty, reason); if (t.rade) this.rade.ended(t.rade);
    if (t.kind === 'voice' && !t.emu && /^(Zeitlimit|SWR|STOP TX|Gesperrt)/.test(reason)) this.txBlock = t.user;
    if (t.kind === 'ftx' && /^SWR/.test(reason)) this.ftx.cqMode = false;   // CQ darf nach dem SWR-Schutz nicht von selbst weiterlaufen
    const r = this.radio;
    try {
      if (t.kind === 'rtty') { if (!t.rtty || !t.rtty.fsk) r.ptt(false); }
      else if (t.kind === 'voice' || t.kind === 'ftx' || t.kind === 'emucw') r.ptt(false);
      else if (t.kind === 'emutune') { if (r.sw) r.sw('RX'); if (this.emuPrevPower > 0 && r.setPower) r.setPower(this.pwrLimit() ? Math.min(this.pwrLimit(), this.emuPrevPower) : this.emuPrevPower); }
      else if (t.kind === 'tune') { if (r.tuneTx) r.tuneTx(false); }
      else if (reason !== 'CW fertig') { r.cwStop(); r.ptt(false); }
    } catch {}
    if (t.kind === 'ftx' && this.ftx.sending && reason !== 'FT8 fertig') this.ftx.haltTx();
    const dur = Math.round((Date.now() - t.since) / 100) / 10;
    if (t.kind === 'emucw' && r && r.keying) r.keying.paddle(false);
    // Senden vom Bedien-Client wurde abgebrochen: Taste los und gesperrt, bis 1 s lang nicht gegeben wurde
    if (t.emu && /^(Zeitlimit|SWR|STOP TX|Antennen|Heartbeat|Admin|Gesperrt)/.test(reason)) { this.emuBlock = reason; this.emuTry = Date.now(); if (this.emu) this.emu.cwAllUp(reason); }
    cfgMod.appendLine('txlog.jsonl', { ts: new Date(t.since).toISOString(), radio: this.dev.name, user: t.user, kind: t.kind, freq: t.freq, mode: t.mode, sec: dur, end: reason });
    this.log(`TX Ende (${t.user}, ${t.kind}, ${dur}s): ${reason}`);
    if (!['losgelassen', 'CW fertig', 'FT8 fertig', 'Tune aus', voice.DONE, RTTY_DONE, RADE_DONE].includes(reason)) this.broadcast({ t: 'notice', level: 'warn', text: `${this.dev.name}: Senden beendet – ${reason}` });
    this.pushState(); this.st.pushRadios(); this.checkIdle();
  }
  // SWR-Schutz: Senden beenden, wenn das SWR zusammen swrSeconds lang über swrMax gemessen wurde (nicht beim Abstimmen).
  // Es zählt nur die Zeit mit Leistung und frischem Messwert dieser Sendung. Pausen zählen nicht, ein guter Wert setzt auf null.
  checkSwr(now) {
    const c = this.cfg.tx, st = this.radio && this.radio.state, dt = Math.min(300, now - (this.swrChk || now)); this.swrChk = now;
    if (!c.swrProtect || !st || !this.tx || this.tx.kind === 'tune' || this.tx.kind === 'emutune') { this.swrHigh = 0; return; }
    const lim = Math.max(1.2, +c.swrMax || 3), swr = st.swr, power = st.tx && (st.fwdW == null ? !!(st.mx && st.mx.alc > 0) : st.fwdW >= 1);
    if (!power || swr == null || !(this.swrMeasAt >= this.tx.since) || now - this.swrMeasAt > 600) return;
    if (swr <= lim) { this.swrHigh = 0; return; }
    this.swrHigh = (this.swrHigh || 0) + dt;
    if (this.swrHigh >= Math.max(0.5, +c.swrSeconds || 2) * 1000) this.unkey(`SWR ${swr.toFixed(1)} über ${lim.toFixed(1)}`);
  }
  checkTx() {
    if (!this.tx) return;
    const now = Date.now(), r = this.radio;
    if ((this.tx.kind === 'voice' || this.tx.kind === 'emucw' || this.tx.kind === 'emutune') && now - this.tx.lastBeat > this.cfg.tx.heartbeatMs) return this.unkey('Heartbeat fehlt');
    if (now - this.tx.since > this.cfg.tx.maxSeconds * 1000) return this.unkey('Zeitlimit erreicht');
    this.checkSwr(now); if (!this.tx) return;
    if (this.tx.kind === 'tune' && now - this.tx.since > 20000) return this.unkey('Tune nach 20 s beendet');
    if (this.tx.kind === 'cw') {
      // Ende: mit eigener Tastung (WinKeyer/CW-Port) meldet cwBusy es genau, über CAT zählt der Sendezustand des Radios (Wortpausen bei QSK)
      if (r.state.tx || (r.cwBusy && r.cwBusy())) { this.tx.idle = 0; this.tx.heard = true; }
      else if (!this.tx.idle) this.tx.idle = now;
      else if (now - this.tx.idle > (!this.tx.heard ? 2500 : r.cwBusy ? 150 : 700)) return this.unkey('CW fertig');
    }
  }

  // ---------- Kontrolle ----------
  pushState() {
    if (this.ftx.ctl && this.ftx.ctl.user.name !== this.controller && (this.ftx.txEnabled || this.ftx.sending)) this.ftx.haltTx('Kontrolle gewechselt');
    const users = new Map();
    for (const c of this.clients()) { const u = users.get(c.user.name) || { name: c.user.name, call: c.user.call, role: c.user.role, listening: false, sessions: 0 }; u.listening = u.listening || c.audio; u.sessions++; users.set(c.user.name, u); }
    this.broadcast({ t: 'station', radio: this.id, controller: this.controller, queue: this.queue, users: [...users.values()], tx: this.tx ? { user: this.tx.user, kind: this.tx.kind, since: this.tx.since } : null, txBlock: this.txBlock || '', voice: this.vp.state() });
  }
  passControl() {
    const here = new Set(this.clients().map(c => c.user.name));
    this.queue = this.queue.filter(n => here.has(n));
    this.controller = this.queue.shift() || null;
    if (this.controller) this.broadcast({ t: 'notice', level: 'info', text: `Kontrolle über ${this.dev.name} an ${this.controller}` });
    this.pushState(); this.st.pushRadios();
  }
  // Benutzer verlässt dieses Radio (anderes gewählt oder alle Verbindungen weg)
  userLeft(name, immediate) {
    if (this.tx && this.tx.user === name) this.unkey(immediate ? 'Radio gewechselt' : 'Verbindung verloren');
    if (this.ftx.ctl && this.ftx.ctl.user.name === name) this.ftx.haltTx(immediate ? 'Radio gewechselt' : 'Verbindung verloren');
    this.queue = this.queue.filter(q => q !== name);
    if (this.controller === name) {
      clearTimeout(this.releaseTimer);
      if (immediate) { this.releaseTimer = null; this.passControl(); }
      else this.releaseTimer = setTimeout(() => { this.releaseTimer = null; if (this.controller === name && !this.clients().some(x => x.user.name === name)) this.passControl(); }, 30000);
    }
    this.pushState(); this.checkIdle();
  }
  userJoined(name) { if (this.controller === name && this.releaseTimer) { clearTimeout(this.releaseTimer); this.releaseTimer = null; } this.ensureRunning(); this.pushState(); }

  onControl(c, m) {
    const me = c.user.name;
    if (this.emuOwner && ['take', 'request', 'give'].includes(m.action)) throw new Error(`${this.dev.name} ist in Benutzung durch ${this.emuOwner}`);
    switch (m.action) {
      case 'take':
        if (!this.can(c, 'operator')) throw new Error('Hörer können keine Kontrolle übernehmen');
        if (this.controller && this.controller !== me) {
          if (!this.can(c, 'admin')) throw new Error(`${this.controller} hat die Kontrolle – stell dich in die Warteschlange`);
          if (this.tx) this.unkey('Admin übernimmt');
          this.broadcast({ t: 'notice', level: 'warn', text: `${me} (Admin) übernimmt ${this.dev.name} von ${this.controller}` });
        }
        this.controller = me; this.queue = this.queue.filter(q => q !== me); break;
      case 'release':
        if (this.controller !== me) return;
        if (this.tx) this.unkey('Kontrolle abgegeben');
        this.passControl(); return;
      case 'request':
        if (!this.can(c, 'operator')) throw new Error('Hörer können keine Kontrolle anfordern');
        if (!this.controller) { this.controller = me; break; }
        if (this.controller !== me && !this.queue.includes(me)) this.queue.push(me); break;
      case 'cancel': this.queue = this.queue.filter(q => q !== me); break;
      case 'give': {
        if (this.controller !== me && !this.can(c, 'admin')) return;
        const u = auth.getUser(m.to); if (!u || RANK[u.role] < 1) throw new Error('Empfänger hat keine Operator-Rechte');
        if (!this.clients().some(x => x.user.name === u.name)) throw new Error('Empfänger hat dieses Radio nicht gewählt');
        if (this.tx) this.unkey('Kontrolle übergeben');
        this.controller = u.name; this.queue = this.queue.filter(q => q !== u.name);
        this.broadcast({ t: 'notice', level: 'info', text: `Kontrolle über ${this.dev.name} an ${u.name}` }); break;
      }
    }
    this.pushState(); this.st.pushRadios();
  }

  // ---------- Nachrichten, die dieses Radio betreffen ----------
  onMessage(c, m) {
    const r = this.radio;
    switch (m.t) {
      case 'eq': return this.eqSet(c.user.name, m, c);
      case 'audio': c.audio = !!m.on; c.opus = !!m.opus; this.pushState(); return;
      case 'control': return this.onControl(c, m);
      case 'radio': return this.onRadio(c, m);
      case 'amp': return (m.action ? this.ampAction(c, String(m.action)) : this.ampOperate(c, !!m.operate)).catch((e) => this.send(c, { t: 'notice', level: 'error', text: e.message }));
      case 'ftx':
        if (!this.can(c, 'operator')) throw new Error('Keine Berechtigung');
        this.ftx.command(c, m).catch((e) => this.send(c, { t: 'notice', level: 'error', text: e.message }));
        return;
      case 'rtty':
        if (!this.can(c, 'operator')) throw new Error('Keine Berechtigung');
        this.rtty.command(c, m).catch((e) => this.send(c, { t: 'notice', level: 'error', text: e.message }));
        return;
      case 'rade':
        if (!this.can(c, 'operator')) throw new Error('Keine Berechtigung');
        this.rade.command(c, m).catch((e) => this.send(c, { t: 'notice', level: 'error', text: e.message }));
        return;
      case 'ptt':
        // Lebenszeichen (hb) verlängern eine laufende Sendung. Nach Zeitlimit, SWR-Schutz oder STOP TX (txBlock) und mit PTT-Lock
        // starten sie nie neu – dafür muss PTT losgelassen und neu gedrückt werden.
        if (!m.hb && this.txBlock === c.user.name) this.txBlock = '';
        if (m.on && m.hb && !(this.tx && this.tx.user === c.user.name && this.tx.kind === 'voice') && (m.lock || this.txBlock === c.user.name)) return;
        if (m.on && !m.hb && this.vp.cur && this.isController(c)) this.vp.cancel(true);   // PTT übernimmt vom Sprachspeicher
        if (!m.hb && this.tx && this.tx.rade && this.tx.rade.ending && this.tx.user === c.user.name) { this.tx.rade.again = !!m.on; return; }   // Schlussblock läuft noch: danach neu beginnen
        if (m.on) this.key(c, 'voice');
        else if (this.tx && this.tx.user === c.user.name && this.tx.kind === 'voice') this.release();
        return;
      case 'stoptx':
        if (!this.can(c, 'operator') && !this.isController(c)) return;
        this.unkey('STOP TX von ' + c.user.name); this.vp.cancel(); try { r.cwStop(); r.ptt(false); } catch {}
        return;
      case 'cw': {
        if (!r.state.caps.cw) throw new Error('CW-Text wird bei diesem Radio nicht unterstützt');
        const text = String(m.text || '').toUpperCase().replace(/[^A-Z0-9 ?\/.,=+\-@]/g, '').slice(0, 200); if (!text.trim()) return;
        if (this.tx && /^(voice|rtty)$/.test(this.tx.kind)) return;
        if (!this.tx && !this.key(c, 'cw')) return;
        if (this.tx.user !== c.user.name) return;
        this.tx.idle = 0; r.cwSend(text); if (r.cwBusy && r.cwBusy()) this.tx.heard = true; return;
      }
      case 'voice': return this.vp.start(c, m.i, auth.activeKey(c.user.name));
      case 'voicestop': if (this.isController(c)) { if (m.loop) this.vp.endLoop(); else this.vp.cancel(); } return;
      case 'cwstop': if (this.isController(c)) { this.vp.cancel(); if (this.tx && this.tx.kind === 'rtty') { this.unkey('RTTY abgebrochen'); return; } r.cwStop(); if (this.tx && this.tx.kind === 'cw') this.unkey('CW abgebrochen'); } return;
    }
  }
  trxOff() { const p = this.radio && this.radio.state.power; return p === 'off' || p === 'wait'; }
  onRadio(c, m) {
    this.requireControl(c);
    const r = this.radio, s = m.slice;
    if (!r || !this.running) throw new Error('Radio nicht verbunden');
    if (m.cmd === 'trx') {   // Radio ein- oder ausschalten
      if (!r.canPower) throw new Error('Dieses Radio lässt sich nicht per Befehl schalten');
      if (this.tx || r.state.tx) throw new Error('Nicht während des Sendens'); if (!m.on) { this.rade.stop(''); this.ftx.haltTx('Radio ausgeschaltet'); }
      this.log(`TRX ${m.on ? 'ein' : 'aus'}geschaltet von ${c.user.name}`);
      return void r.setTrx(!!m.on).catch((e) => { this.log(e.message); this.send(c, { t: 'notice', level: 'error', text: e.message }); });
    }
    if (this.trxOff()) throw new Error('Das Radio ist ausgeschaltet');
    switch (m.cmd) {
      case 'tune': {
        const hz = Math.round(+m.hz); if (!(hz > 100000 && hz < 1.5e9)) return;
        if (this.tx) {
          const ts = this.txSlice();
          if ((s === undefined || s === ts.idx) && !this.inTxBand(hz)) throw new Error('Abstimmen außerhalb des Bandes während des Sendens verweigert');
        }
        // Split endet, wenn A das Band wechselt – sonst würde weiter auf dem alten Band gesendet
        if (r.state.split && (s === undefined || s !== r.state.splitIdx) && antBandOf(hz) !== antBandOf(this.freqB())) {
          if (this.tx || r.state.tx) throw new Error('Bandwechsel während des Sendens verweigert');
          return this.endSplit('Bandwechsel').then(() => r.tune(hz, s));
        }
        return r.tune(hz, s);
      }
      case 'tuneB': {
        const hz = Math.round(+m.hz); if (!(hz > 100000 && hz < 1.5e9) || !r.tuneB) return;
        if (this.tx && r.state.split && (!this.inTxBand(hz) || antBandOf(hz) !== antBandOf(this.freqB()))) throw new Error('Abstimmen außerhalb des Bandes während des Sendens verweigert');
        return r.tuneB(hz);
      }
      case 'split': return this.quickSplit(!!m.on).catch((e) => this.send(c, { t: 'notice', level: 'error', text: e.message }));
      case 'swapAB': if (this.tx || r.state.tx) throw new Error('Nicht während des Sendens'); return r.swapAB && r.swapAB();
      // FlexControl: A → B, RIT-Ablage, RX ANT
      case 'copyAB': {
        if (this.tx || r.state.tx) throw new Error('Nicht während des Sendens'); if (r.copyAB) return r.copyAB();
        const x = r.active(); if (!x || r.state.splitIdx == null || !r.tuneB) throw new Error('Kein zweiter Slice – zuerst Split einschalten'); r.tuneB(x.freq); return r.setModeB && r.setModeB(x.mode);
      }
      case 'ritHz': {
        const hz = Math.max(-9999, Math.min(9999, Math.round(+m.hz) || 0)); if (!r.setRitOffset) return r.setOption('ritFreq', hz, s);
        if (r.state.xitOn && (this.tx || r.state.tx)) throw new Error('Nicht während des Sendens'); return r.setRitOffset(hz);
      }
      case 'rxAnt': if (this.tx || r.state.tx) throw new Error('Nicht während des Sendens'); if (this.antCfg().enabled) throw new Error('Die Antennenanschlüsse sind vom Admin fest eingestellt'); if (!r.applyAnt || r.state.rxAnt === undefined) throw new Error('Dieses Radio hat keinen RX-ANT-Umschalter'); return r.applyAnt(r.state.ant || 'ANT1', m.on ? 'RXANT' : 'TX');
      case 'mode': this.rade.stop(''); if (r.state.split && s === undefined && r.setModeB && (r.state.modes || []).includes(String(m.mode))) { r.setMode(String(m.mode)); return r.setModeB(String(m.mode)); } return r.setMode(String(m.mode), s);
      case 'filter': return r.setFilterWidth ? r.setFilterWidth(+m.width, s) : null;
      case 'digmode': this.rade.stop(''); return this.applyDigMode();
      case 'option': return r.setOption(String(m.key), m.val, s);
      case 'pan': return r.setPan({ center: +m.center || 0, bandwidth: +m.bandwidth || 0 });
      case 'sliceCreate': return r.sliceCreate();
      case 'sliceRemove': return r.sliceRemove(+m.idx);
      case 'activeSlice': return r.setActiveSlice(+m.idx);
      case 'power': { const L = this.pwrLimit(); return r.setPower(L ? Math.min(L, +m.w) : +m.w); }
      case 'cwSpeed': return r.cwSpeed(+m.wpm);
      case 'sdr': if (!r.sdrSet) throw new Error('Kein SDR-Stick'); return r.sdrSet(m.gain === undefined ? undefined : +m.gain);
      case 'flex': {
        if (!r.flexSet) throw new Error('Nur beim FlexRadio');
        const key = String(m.key || '');
        if (key === 'tune') {
          if (m.val) { if (this.tx && this.tx.kind !== 'tune') throw new Error('Es wird bereits gesendet'); this.key(c, 'tune'); }
          else if (this.tx && this.tx.kind === 'tune') this.unkey('Tune aus');
          return;
        }
        if (key === 'atuStart') { const why = this.txAllowed(c); if (why) throw new Error(why); }
        if ((key === 'rxant' || key === 'txant') && this.antCfg().enabled) throw new Error('Die Antennenanschlüsse sind vom Admin fest eingestellt');
        if (key === 'tunePower' && this.pwrLimit()) return r.flexSet(key, Math.min(this.pwrLimit(), +m.val || 0), s);
        return r.flexSet(key, m.val, s);
      }
    }
  }

  // ---------- für FT8 ----------
  logQso(q, c) { return this.st.logQso(q, c.user); }
  // Dekodes je Benutzer mit dessen Log markieren
  broadcastDecodes(msg) {
    const cty = require('./cty');
    for (const d of msg.decodes) if (d.from && !d.country) { const e = cty.lookup(d.from); if (e) d.country = e.name; }
    for (const c of this.clients()) {
      const list = msg.decodes.map(d => d.from ? { ...d, ...(this.st.logcheckFor(c.user.name, d.from, this.radio) || {}) } : d);
      this.send(c, { ...msg, decodes: list });
    }
  }
  // ---------- feste Antennenanschlüsse ----------
  antCfg() { const d = this.dev; return { enabled: !!d.antLock && !!d.antTx && !!d.antRx, tx: d.antTx || '', rx: d.antRx || '' }; }
  antView() { const c = this.antCfg(), e = this.antBandMap() && this.antEff; return { ...c, ...(e ? { tx: e.tx, rx: e.rx } : {}), ok: !!this.antOk, cur: this.antCur || null }; }
  // Antennen pro Band (nur Flex): { '2m': { tx: 'XVTA', rx: 'XVTA' } }; Bänder ohne Eintrag nutzen antTx/antRx
  antBandMap() {
    const m = this.dev.antBands; if (this.dev.type !== 'flex' || !m || typeof m !== 'object') return null;
    const clean = (v) => String(v || '').replace(/[^A-Za-z0-9_]/g, ''), o = {};
    for (const [b, v] of Object.entries(m)) if (ANT_BAND_RANGES[b] && v && (clean(v.tx) || clean(v.rx))) o[b] = { tx: clean(v.tx), rx: clean(v.rx) };
    return Object.keys(o).length ? o : null;
  }
  antTarget(map, freq) {
    const band = antBandOf(freq), e = map[band] || {};
    return { band, tx: e.tx || this.dev.antTx || 'ANT1', rx: e.rx || this.dev.antRx || 'RX_A' };
  }
  checkAntBands(map) {
    const r = this.radio, lock = !!this.dev.antLock;
    if (!r || !this.running || !r.state.connected || !r.antInfo || !r.applyAntSlice) { if (lock) this.antOk = false; return; }
    const info = r.antInfo(), cur = info.cur || []; this.antCur = info.cur;
    if (!cur.length) { if (lock) { this.antOk = false; this.pushAnt(); } return; }
    // Der 6400/6600 hat je Empfangszweig nur einen RX-Anschluss: RX richtet sich nach dem Band des Sende-Slice
    const txs = cur.find(x => x.txOn) || cur[0], rxT = this.antTarget(map, txs.freq);
    this.antEff = { tx: rxT.tx, rx: rxT.rx };
    const want = cur.map(x => { const t = this.antTarget(map, x.freq); return { x, band: t.band, tx: t.tx, rx: rxT.rx }; });
    const bad = want.find(w => (w.x.txList.length && !w.x.txList.includes(w.tx)) || (w.x.rxList.length && !w.x.rxList.includes(w.rx)));
    if (bad) {
      const k = bad.band + bad.tx + bad.rx;
      if (this.antBadCfg !== k) { this.antBadCfg = k; this.log(`Antennenvorgabe ${bad.tx}/${bad.rx} (${bad.band || 'Band ?'}) meldet das Radio nicht (TX: ${bad.x.txList.join(',')} · RX: ${bad.x.rxList.join(',')})`); this.broadcast({ t: 'notice', level: 'error', text: `${this.dev.name}: Antennenvorgabe ${bad.tx}/${bad.rx} für ${bad.band || '?'} gibt es am Radio nicht` }); }
      if (lock) { this.antOk = false; this.pushAnt(); }
      return;
    }
    this.antBadCfg = false; this.antBandSeen = this.antBandSeen || {};
    if (!lock) {
      // ohne Sperre: nur beim Bandwechsel eines Slice umschalten
      for (const w of want) if (this.antBandSeen[w.x.slice] !== w.band) { this.antBandSeen[w.x.slice] = w.band; if (w.x.tx !== w.tx || w.x.rx !== w.rx) { this.log(`Slice ${w.x.slice} auf ${w.band || '?'}: Antenne ${w.tx}/${w.rx}`); try { r.applyAntSlice(w.x.slice, w.tx, w.rx); } catch (e) { this.log('Antennen setzen: ' + e.message); } } }
      this.antOk = true; this.pushAnt(); return;
    }
    const off = want.filter(w => w.x.tx !== w.tx || w.x.rx !== w.rx);
    const bandChg = off.some(w => this.antBandSeen[w.x.slice] !== w.band);
    for (const w of want) this.antBandSeen[w.x.slice] = w.band;
    if (!off.length) { if (!this.antOk) { this.antOk = true; this.antFirst = true; } this.pushAnt(); return; }
    if (this.antOk && !bandChg) {
      this.log(`Antennen verstellt (${off.map(w => w.x.tx + '/' + w.x.rx).join(', ')}) – zurück auf Vorgabe`);
      this.broadcast({ t: 'notice', level: 'warn', text: `${this.dev.name}: Antennenanschluss wurde verstellt – zurückgestellt` });
    }
    if (this.tx) this.unkey('Antennenanschluss passt nicht');
    this.antOk = false; this.pushAnt();
    const now = Date.now();
    if (now - (this.antApplied || 0) > 800) { this.antApplied = now; for (const w of off) { try { r.applyAntSlice(w.x.slice, w.tx, w.rx); } catch (e) { this.log('Antennen setzen: ' + e.message); } } }
  }
  checkAnt() {
    const map = this.antBandMap(); if (map) return this.checkAntBands(map);
    const cfg = this.antCfg(), r = this.radio;
    if (!cfg.enabled) { if (!this.antOk) { this.antOk = true; this.pushAnt(); } return; }
    if (!r || !this.running || !r.state.connected || !r.antInfo) { this.antOk = false; return; }
    const info = r.antInfo(); this.antCur = info.cur;
    if (info.tx.length && !info.tx.includes(cfg.tx) || info.rx.length && !info.rx.includes(cfg.rx)) {
      if (!this.antBadCfg) { this.antBadCfg = true; this.log(`Antennenvorgabe ${cfg.tx}/${cfg.rx} gibt es an diesem Gerät nicht`); this.broadcast({ t: 'notice', level: 'error', text: `${this.dev.name}: Antennenvorgabe passt nicht zum Gerät – bitte in den Geräteeinstellungen prüfen` }); }
      this.antOk = false; this.pushAnt(); return;
    }
    this.antBadCfg = false;
    const ok = !!info.cur && info.cur.every(x => x.tx === cfg.tx && x.rx === cfg.rx);
    if (ok) { if (!this.antOk) { this.antOk = true; this.antFirst = true; this.pushAnt(); } return; }
    // Abweichung: sofort zurückstellen, Senden sperren
    if (this.antOk && info.cur) {
      this.log(`Antennen verstellt (${info.cur.map(x => x.tx + '/' + x.rx).join(', ')}) – zurück auf ${cfg.tx}/${cfg.rx}`);
      this.broadcast({ t: 'notice', level: 'warn', text: `${this.dev.name}: Antennenanschluss wurde verstellt – zurückgestellt` });
      if (this.tx) this.unkey('Antennenanschluss verstellt');
    }
    this.antOk = false; this.pushAnt();
    const now = Date.now();
    if (now - (this.antApplied || 0) > 800) { this.antApplied = now; try { r.applyAnt(cfg.tx, cfg.rx); } catch (e) { this.log('Antennen setzen: ' + e.message); } }
  }
  pushAnt() { const v = JSON.stringify(this.antView()); if (v === this.antLast) return; this.antLast = v; this.broadcast({ t: 'antlock', lock: this.antView() }); }

  // ---------- Zusatzfunktionen aus ML-Control: Flex-Emulation (PGXL), Denkovi ----------
  // ---------- Flex-Emulation: Anbindung an Radio, Senden und Sperre (Bedien-Client wie Maestro) ----------
  emuIo() {
    const r = () => this.radio;
    return {
      cat: (fn, ...a) => { const x = r(); if (fn === 'setPower' && this.pwrLimit()) a[0] = Math.min(this.pwrLimit(), a[0]); if (x && typeof x[fn] === 'function') { try { x[fn](...a); } catch (e) { this.log('Flex-Emulation: ' + e.message); } } },
      onRxAudio: (cb) => { const x = r(); x.on('audio', cb); return () => { try { x.off('audio', cb); } catch {} }; },
      onSpectrum: (cb) => { const x = r(); x.on('sdrrow', cb); return () => { try { x.off('sdrrow', cb); } catch {} }; },
      sdrActive: () => !!(r() && r().sdr),
      sdrRate: () => /^(ic7300|ft710)$/.test(this.dev.type) ? 1250000 : (+this.dev.sdrRate || 2048000),   // Scope von IC-7300 und FT-710: höchstens 1 MHz
      setPanGeom: (c, sp) => { const x = r(); if (x && x.sdr) { x.emuPan = true; x.setPan({ center: c, bandwidth: sp }); } },
      meters: () => { const st = r().state; return { smeter: st.smeter, fwdW: st.fwdW, swr: st.swr, alc: st.mx ? st.mx.alc : null, amp: this.ampState && this.ampState.direct && !this.ampState.om ? this.ampState : null }; },
      // Mikrofon des Bedien-Clients (Maestro): wie im Browser automatischer Pegel, Sprachverstärkung (dB) und Begrenzung auf den Prüfton
      playMic: (f, boostDb) => {
        const x = r(); if (!x || !x.txAudio) return;
        const max = this.ftx.level / 100 * 0.94, g = this.emuAgc || (this.emuAgc = new Agc(1, max)), b = 10 ** (boostDb / 20); g.max = max;
        const o = new Float32Array(f.length); for (let i = 0; i < f.length; i++) o[i] = g.run(f[i], true) * b;
        x.txAudio(this.voiceOut(o));
      },
      micGainDb: () => this.emuAgc ? Math.round(20 * Math.log10(this.emuAgc.g)) : 0,
      ptt: { press: (kind, w) => this.emuKey(kind, w), release: (kind, why) => this.emuUnkey(kind, why), beat: (kind) => this.emuBeat(kind) },
      cw: {
        // Taste/Paddle aus Maestro: 'line' = Tastleitung DTR/RTS (wie ML-Control), 'direct' = jede Flanke an den WinKeyer
        // (Key Immediate, PTT hält ML-Remote), 'text' = Zeichen erkennen und wie ein Makro senden
        mode: () => { const k = r() && r().keying; return !k || !k.hasWinkey ? 'line' : this.dev.wkPaddle === 'text' ? 'text' : 'direct'; },
        // true = getastet, false = keine Tastung eingerichtet, Text = nicht erlaubt. Loslassen geht immer.
        key: (down) => {
          const k = r() && r().keying; if (!k || !(k.hasWinkey || (k.cwMode === 'com' && k.cwP))) return false;
          if (down) { const why = this.emuCwAllowed(); if (why) return why; }
          if (k.hasWinkey) return k.keyImmediate(down); k.key(down); return true;
        },
        letter: (z, wpm) => {
          const k = r() && r().keying; if (!k || !k.hasWinkey) return false;
          const idle = !k.cwBusy(), why = this.emuKey('cwtext'); if (why) return why;
          if (z.space && !idle) k.wkSend(' ', wpm);
          if (z.merge) k.wkMerge(z.merge, wpm); else k.wkSend(z.text, wpm);
          this.tx.idle = 0; this.tx.heard = true; return true;
        },
        send: (t) => {
          const k = r() && r().keying; if (!k || !(k.hasWinkey || (k.cwMode === 'com' && k.cwP))) return false;
          const why = this.emuKey('cwtext'); if (why) return why;
          k.cwSend(t, r().state.cwWpm || 25); if (this.tx && this.tx.kind === 'cw') { this.tx.idle = 0; this.tx.heard = true; } return true;
        },
        via: () => { const k = r() && r().keying; return !k ? '' : k.hasWinkey ? 'WinKeyer' : (k.cwMode === 'com' && k.cwP) ? 'CW-Port ' + (k.dev.cwPort || '') + ' ' + String(k.cwLine || '').toUpperCase() : ''; },
        stop: () => { const k = r() && r().keying; if (k) k.abort(); },
        speed: (w) => { const k = r() && r().keying; if (k && k.hasWinkey) k.wkSpeed(w); }
      },
      guiOwner: (name) => this.setEmuOwner(name)
    };
  }
  // Bedien-Client verbunden: das Radio ist für Browser-Benutzer gesperrt
  setEmuOwner(name) {
    if (name === (this.emuOwner || null)) return;
    if (name) {
      if (this.controller && this.controller !== name) {
        if (this.tx && !this.tx.emu) this.unkey('Bedienung durch ' + name);
        this.broadcast({ t: 'notice', level: 'warn', text: `${this.dev.name} wird jetzt von ${name} bedient – für Browser-Benutzer gesperrt` });
      }
      this.rade.stop('Bedienung durch ' + name); this.emuOwner = name; this.controller = name; this.queue = [];
      this.log(`gesperrt: Bedienung durch ${name}`);
    } else {
      if (this.tx && this.tx.emu) this.unkey('Bedien-Client getrennt');
      if (this.controller === this.emuOwner) this.controller = null;
      this.log(`freigegeben (${this.emuOwner} getrennt)`);
      this.emuOwner = null;
      if (this.radio) { this.radio.emuPan = false; if (this.radio.followVfo) this.radio.followVfo(); }
    }
    this.pushState(); this.st.pushRadios();
  }
  // Senden vom Bedien-Client – dieselben Sperren wie im Browser (Admin-Freigabe, Bänder, Antennen, Zeitlimit)
  emuTxAllowed() {
    if (!this.radio || !this.radio.state.connected) return 'Radio nicht verbunden'; if (this.trxOff()) return 'Das Radio ist ausgeschaltet';
    const s = this.txSlice(); if (!s || !this.inTxBand(s.freq)) return 'Sendefrequenz außerhalb der freigegebenen Bänder';
    if (this.antCfg().enabled && !this.antOk) return 'Antennenanschlüsse entsprechen nicht der Vorgabe – Senden gesperrt, bis sie stimmen';
    return this.st.ilk.check(this, s.freq) || this.pwrWhy() || null;
  }
  // CW-Taste: nur, solange Senden erlaubt ist; nach einem Abbruch erst wieder nach 1 s Pause
  emuCwAllowed() {
    const now = Date.now();
    if (this.emuBlock) { if (now - this.emuTry > 1000) this.emuBlock = ''; else { this.emuTry = now; return `${this.emuBlock} – Taste erst nach 1 s Pause wieder frei`; } }
    return this.emuTxAllowed();
  }
  emuKey(kind, w) {
    const why = /^cw/.test(kind) ? this.emuCwAllowed() : this.emuTxAllowed(); if (why) return why;
    if (kind !== 'cwtext' && this.tx && this.tx.emu && this.tx.kind === 'cw') { if (!this.cwDone()) return 'CW-Text wird noch gesendet'; this.unkey('CW fertig'); }
    if (this.tx) { if (this.tx.emu) { this.tx.lastBeat = Date.now(); return null; } return 'Sender belegt'; }
    const s = this.txSlice(), r = this.radio, user = this.emuOwner || 'Flex-Client';
    const k = kind === 'tune' ? 'emutune' : kind === 'cw' ? 'emucw' : kind === 'cwtext' ? 'cw' : 'voice';
    this.tx = { user, kind: k, since: Date.now(), lastBeat: Date.now(), freq: s.freq, mode: s.mode, emu: true };
    if (k === 'emutune') { if (this.pwrLimit()) w = Math.min(w, this.pwrLimit()); this.emuPrevPower = r.state.rfPower; if (w > 0 && r.setPower) r.setPower(w); if (r.sw) r.sw('SWH16'); }
    else if (k !== 'cw') { if (k === 'emucw' && r.keying && r.keying.hasWinkey) r.keying.paddle(true); r.ptt(true); }
    this.pushState(); this.st.pushRadios(); return null;
  }
  emuUnkey(kind, why) { if (this.tx && this.tx.emu) this.unkey(why || 'losgelassen'); }
  emuBeat() { if (!this.tx || !this.tx.emu) return false; this.tx.lastBeat = Date.now(); return true; }
  radioSrc() {
    const r = this.radio, st = r ? r.state : {}, a = (st.slices || [])[0] || {};
    return { freqA: a.freq || 0, freqB: st.freqB || 0, split: !!st.split, mode: a.mode || 'USB', tx: !!st.tx, rfPower: st.rfPower ?? 100, maxPower: +this.dev.maxPower || 100, ant: st.ant, rxAnt: !!st.rxAnt, bw: Math.abs((a.filterHi || 0) - (a.filterLo || 0)),
      gui: { ritOn: !!st.ritOn, xitOn: !!st.xitOn, ritOffset: st.ritOffset || 0, nb: !!a.nb, nr: !!a.nr, notch: !!st.notch, vox: !!st.vox, cmp: st.cmp || 0, mic: st.mic || 0, qsk: !!st.qsk, wpm: st.cwWpm || 0, pitch: st.pitch || 0, pre: !!st.pre, att: !!st.att } };
  }
  startExtras() {
    const d = this.dev, r = this.radio;
    this.antOk = !this.antCfg().enabled; this.antApplied = 0; this.antLast = '';
    clearInterval(this.antT); this.antT = setInterval(() => this.checkAnt(), 1000);
    r.on('state', (p) => { if ('slices' in p || 'ant' in p || 'rxAnt' in p || 'connected' in p) { clearTimeout(this.antDeb); this.antDeb = setTimeout(() => this.checkAnt(), 150); } });
    r.on('state', (p) => { if (p.split && this.ftx.on_) this.endSplit('in FT8/FT4 gibt es kein Split'); });
    if (d.fxEnabled && d.type !== 'flex') {
      const FlexEmu = require('./flexemu');
      const verFn = () => this.st.flexVersion();   // Version des echten Flex im Netz
      // K3S, IC-7300, FT-2000 und FT-710: vollständige Emulation mit Bedien-Clients (Maestro/AetherSDR) wie ML-Control
      this.emu = new FlexEmu({ name: d.fxName || d.name, serial: d.fxSerial, model: d.fxModel, version: d.fxVersion, ip: d.fxIp, call: this.cfg.station.callsign, panSpan: d.sdrSpan }, () => this.radioSrc(), verFn, (d.type === 'k3s' || d.type === 'ic7300' || d.type === 'ft2000' || d.type === 'ft710') ? this.emuIo() : null);
      this.emu.on('log', (m) => this.log(m));
      this.emu.on('status', (st) => { this.extra = { ...(this.extra || {}), emu: st }; this.pushExtra(); });
      this.emu.start();
    }
    if (d.rlEnabled) {
      const Denkovi = require('./denkovi');
      const map = String(d.rlMap || Denkovi.DEFAULT_MAP.join(',')).split(',').map(x => parseInt(x, 10) || 0);
      this.relay = new Denkovi({ ip: d.rlIp, community: d.rlCommunity, oid: d.rlOid, map, unassignedOff: !!d.rlUnassignedOff, watchdog: +d.rlWatchdog || 10 });
      this.relay.on('status', (st) => { this.extra = { ...(this.extra || {}), relay: st }; this.pushExtra(); if (st.error && st.error !== this.relayErr) this.log('Denkovi: ' + st.error); this.relayErr = st.error; });
      this.relayT = setInterval(() => {
        const rr = this.radio; if (!rr) return;
        const silent = rr.lastRx ? (Date.now() - rr.lastRx) / 1000 : 999;
        this.relay.tick(this.radioSrc().freqA, !!rr.state.tx || !!this.tx, !!rr.state.connected && silent < 2, silent);
      }, 100);
    }
  }
  stopExtras() {
    clearInterval(this.antT); clearTimeout(this.antDeb);
    if (this.emu) { this.emu.stop(); this.emu = null; }
    if (this.relay) { clearInterval(this.relayT); const rl = this.relay; this.relay = null; if (this.dev.rlOffOnExit !== false) rl.allOff().then(() => this.log('Denkovi: alle Relais aus')); }
    this.extra = null; this.pushExtra();
  }
  pushExtra() { clearTimeout(this.exT); this.exT = setTimeout(() => this.broadcast({ t: 'extras', extras: this.extra || null }), 100); }

  // K3S, FT-2000, IC-7300, FT-710: ausgeschaltet = COM-Port offen, aber seit 5 s keine Antwort auf CAT. Beim IC-7300 und FT-710 (USB) verschwindet mit dem
  // Radio auch der COM-Port. Ohne Verbindung (nicht gewählt) ist der Zustand nicht bekannt.
  catOff() {
    const r = this.radio; if (!this.running || !r || !('lastRx' in r || r.port)) return false;
    if (/^Öffne /.test(r.state.status || '')) return !!this.off;
    if (!r.state.connected) return /^(ic7300|ft710)$/.test(this.dev.type) && /not found|no such file|cannot find|Schnittstelle geschlossen/i.test(r.state.status || '');
    if (r.canPower) return r.state.power === 'wait' ? !!this.off : r.state.power === 'off';
    return Date.now() - (r.lastRx || 0) > 5000;
  }
  info() {
    const st = this.state();
    return { id: this.id, name: this.dev.name, type: this.dev.type, off: !!this.off, connected: !!(this.running && st.connected), running: this.running,
      controller: this.controller, controllerCall: this.controller ? ((auth.getUser(this.controller) || {}).call || '') : '',
      users: [...new Set(this.clients().map(c => c.user.name))].length, tx: !!this.tx, ftx: this.ftx.on_ ? this.ftx.mode : this.rtty.on_ ? 'RTTY' : this.rade.on_ ? 'RADE' : '',
      freq: (() => { try { const a = this.radio && this.radio.active(); return a ? a.freq : 0; } catch { return 0; } })(), mode: (() => { try { const a = this.radio && this.radio.active(); return a ? a.mode : ''; } catch { return ''; } })() };
  }
}

module.exports = Rig;
