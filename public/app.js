'use strict';
/* ML-Remote Web-Client */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const k in attrs || {}) { const v = attrs[k]; if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v); }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(c));
  return e;
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function toast(text, level) { const el = h('div', { class: 'toast ' + (level || '') }, text); $('#toasts').append(el); setTimeout(() => el.remove(), level === 'error' ? 6000 : 4000); }
function fmtFreq(hz) { if (!hz) return '--.---.---'; const s = String(Math.round(hz)); const mhz = s.slice(0, -6) || '0', khz = s.slice(-6, -3).padStart(3, '0'), r = s.slice(-3).padStart(3, '0'); return `${mhz}.${khz}.${r}`; }
async function api(path, opts) {
  opts = opts || {}; const o = { method: opts.method || 'GET', headers: {}, credentials: 'same-origin' };
  if (opts.body !== undefined) { if (typeof opts.body === 'string') { o.body = opts.body; o.headers['Content-Type'] = 'text/plain'; } else { o.body = JSON.stringify(opts.body); o.headers['Content-Type'] = 'application/json'; } }
  const r = await fetch(path, o); let j = {}; try { j = await r.json(); } catch {}
  if (!r.ok) { const e = new Error(j.error || r.statusText); e.status = r.status; e.data = j; throw e; }
  return j;
}

// ---------------- Zustand ----------------
const S = {
  me: null, station: {}, stationCfg: {}, radio: { slices: [], modes: [], filters: {}, options: [], caps: {} }, st: { users: [], queue: [] },
  bins: null, spots: [], rotor: null, cluster: null, txBands: [], selSpot: null, chat: [], view: 'main', ws: null, wsOk: false,
  step: +localStorage.getItem('mlr_step') || 100, rtt: 0, playBuf: 0, rotors: new Map(), radios: { list: [] }, radioId: null, amp: null
};
const isCtl = () => S.me && S.st.controller === S.me.name;
const rank = () => ({ listener: 0, operator: 1, admin: 2 })[S.me?.role] ?? 0;
const act = () => S.radio.slices.find(s => s.idx === S.radio.activeSlice) || S.radio.slices[0];
const txSlice = () => S.radio.slices.find(s => s.tx) || act();

// ---------------- Bänder ----------------
const BANDS = [
  ['160', 1810, 2000, [1810, 1838], [1838, 1843], [1843, 2000], 1820, 1840, 1850],
  ['80', 3500, 3800, [3500, 3570], [3570, 3600], [3600, 3800], 3520, 3573, 3700],
  ['60', 5351, 5367, [5351, 5354], [5354, 5367], [5354, 5367], 5352, 5357, 5363],
  ['40', 7000, 7200, [7000, 7040], [7040, 7080], [7060, 7200], 7020, 7074, 7150],
  ['30', 10100, 10150, [10100, 10130], [10130, 10150], [10130, 10150], 10120, 10136, 10140],
  ['20', 14000, 14350, [14000, 14070], [14070, 14100], [14100, 14350], 14025, 14074, 14200],
  ['17', 18068, 18168, [18068, 18095], [18095, 18111], [18111, 18168], 18080, 18100, 18130],
  ['15', 21000, 21450, [21000, 21070], [21070, 21150], [21150, 21450], 21025, 21074, 21250],
  ['12', 24890, 24990, [24890, 24915], [24915, 24931], [24931, 24990], 24900, 24915, 24950],
  ['10', 28000, 29700, [28000, 28070], [28070, 28190], [28300, 29000], 28025, 28074, 28450],
  ['6', 50000, 52000, [50000, 50100], [50300, 50400], [50100, 50300], 50090, 50313, 50150]
];
const seg = (mode) => /^CW/.test(mode) ? 0 : /^(DIG|PKT|DATA|RTTY)/.test(mode) ? 1 : 2;
const ANT_BANDS = [['160m', 1.8, 2.0], ['80m', 3.5, 4.0], ['60m', 5.25, 5.45], ['40m', 7.0, 7.3], ['30m', 10.1, 10.15], ['20m', 14.0, 14.35], ['17m', 18.068, 18.168], ['15m', 21.0, 21.45], ['12m', 24.89, 24.99], ['10m', 28.0, 29.7], ['6m', 50.0, 54.0], ['4m', 70.0, 70.5], ['2m', 144.0, 148.0], ['70cm', 430.0, 440.0], ['23cm', 1240.0, 1300.0]];
const bandName = (hz) => { const m = hz / 1e6; const b = ANT_BANDS.find(x => m >= x[1] - 0.005 && m <= x[2] + 0.005); return b ? b[0] : ''; };
const bandOf = (hz) => BANDS.find(b => hz / 1000 >= b[1] - 1 && hz / 1000 <= b[2] + 1);

// ---------------- Start ----------------
async function boot() {
  applyI18n(); setLangButtons();
  let st = {}; try { st = await api('/api/status'); } catch {}
  $('#authStation').textContent = st.station || '';
  let r; try { r = await api('/api/me'); } catch { showAuth(st); return; }
  S.me = r.user; startApp();
}
function setLangButtons() { $$('.langBtn').forEach(b => { b.textContent = t('lang'); b.onclick = () => { LANG = LANG === 'de' ? 'en' : 'de'; localStorage.setItem('mlr_lang', LANG); applyI18n(); setLangButtons(); PTT.show(); Knob.show(); if (S.me && S.view === 'profile') profileLoad(); renderAll(); }; }); }

function showAuth(st) {
  $('#auth').classList.remove('hidden'); $('#app').classList.add('hidden');
  const setup = st.setupNeeded;
  $('#authTitle').textContent = setup ? t('setupTitle') : t('login');
  $('#authBtn').textContent = setup ? t('create') : t('login');
  $('#lCallRow').classList.toggle('hidden', !setup);
  $('#lPw').autocomplete = setup ? 'new-password' : 'current-password';
  $('#authText').textContent = setup ? (st.loopback ? t('setupText') : t('setupRemote')) : '';
  $('#loginForm').onsubmit = async (e) => {
    e.preventDefault(); $('#authErr').textContent = '';
    try {
      const body = { name: $('#lName').value.trim(), password: $('#lPw').value, call: $('#lCall').value.trim() };
      const r = await api(setup ? '/api/setup' : '/api/login', { method: 'POST', body });
      S.me = r.user; $('#lPw').value = ''; startApp();
    } catch (err) {
      $('#authErr').textContent = err.data?.error === 'locked' ? t('locked', { s: err.data.seconds }) : err.data?.error === 'invalid' ? t('wrongLogin') : err.message;
    }
  };
}

function startApp() {
  $('#auth').classList.add('hidden'); $('#app').classList.remove('hidden');
  $('#navAdmin').classList.toggle('hidden', rank() < 2);
  $$('.adminOnly').forEach(e => e.classList.toggle('hidden', rank() < 2));
  route(); connectWs(); initUi(); loadLog();
}

function route() {
  const p = location.pathname;
  S.view = p.startsWith('/admin') && rank() >= 2 ? 'admin' : p.startsWith('/profile') ? 'profile' : p.startsWith('/desk') ? 'desk' : 'main';
  document.body.classList.toggle('desk', S.view === 'desk');
  $('#viewMain').classList.toggle('hidden', S.view === 'admin' || S.view === 'profile');
  $('#viewProfile').classList.toggle('hidden', S.view !== 'profile');
  $('#viewAdmin').classList.toggle('hidden', S.view !== 'admin');
  $('#pttFab').classList.toggle('hidden', S.view !== 'main'); $('.fablock').classList.toggle('hidden', S.view !== 'main');
  $$('.nav a').forEach(a => a.classList.toggle('act', a.dataset.view === S.view));
  if (S.view === 'admin') { showAdminTab((location.hash || '#devices').slice(1)); adminLoad(); }
  if (S.view === 'profile') { profileLoad(); Knob.show(); }
  requestAnimationFrame(() => { resizeCanvases(); drawPan(); });
}

// ---------------- WebSocket ----------------
function connectWs() {
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
  ws.binaryType = 'arraybuffer'; S.ws = ws;
  ws.onopen = () => { S.wsOk = true; panSent = ''; banner(''); if (Audio_.on) Audio_.tell(); if (AuLvl.id) AuLvl.watch(AuLvl.id); };
  ws.onclose = (e) => {
    S.wsOk = false; if (S.ws !== ws) return;
    if (PTT.active) PTT.up(true); Audio_.extMic(false); Side.stop(); Side.was = false;
    api('/api/me').then(() => { banner(t('reconnecting')); setTimeout(connectWs, 2000); }).catch((err) => { if (err.status === 401) location.reload(); else { banner(t('reconnecting')); setTimeout(connectWs, 3000); } });
    void e;
  };
  ws.onmessage = (e) => {
    if (typeof e.data !== 'string') return onBinary(new Uint8Array(e.data));
    const m = JSON.parse(e.data); onMsg(m);
  };
}
function wsSend(o) { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(o)); }
function radioCmd(o) { if (!isCtl()) { toast(S.st.controller ? t('controlBy', { u: S.st.controller }) : t('noControl'), 'warn'); return false; } wsSend({ t: 'radio', ...o }); return true; }
function banner(text) { $('#banner').textContent = text; $('#banner').classList.toggle('hidden', !text); }

function onMsg(m) {
  switch (m.t) {
    case 'welcome':
      S.me = m.me; S.stationCfg = m.station; S.txBands = m.txBands || []; S.maxTx = m.maxTx; S.chat = m.chat || [];  S.cluster = m.cluster; S.spots = m.spots || []; S.radios = m.radios || { list: [] }; S.stacks = m.stacks || []; S.rotors = new Map((m.rotors || []).map(r => [r.id, r])); if (m.clock) onClock(m.clock); 
      $('#stCall').textContent = m.station.callsign; document.title = 'ML-Remote ' + m.station.callsign;
      renderAll(); Voice.load(); Side.load(); RT.load(); break;
    case 'me': { const old = S.me; S.me = m.me; renderAll(); Prof.changed(old); break; }
    case 'spots': S.spots = m.spots || []; renderSpots(); S.newFrame = true; break;
    case 'radio':
      if (m.full) S.radio = m.full; else Object.assign(S.radio, m.patch);
      if (m.full || 'slices' in m.patch) Knob.onSlices(!!m.full); if (m.full || 'slices' in m.patch || 'freqB' in m.patch) Knob.onB(!!m.full); Knob.leds();
      if (m.full || 'power' in m.patch) renderStation(); renderRadio(); renderFlex(); if (m.full || 'keying' in m.patch) renderStInfo(); if (S.view === 'admin' && S.cfg && (m.full || 'connected' in m.patch || 'status' in m.patch)) renderDeviceCards(); break;
    case 'eq': Eq.show(m); break;
    case 'auLevel': AuLvl.meter(m); break;
    case 'auState': AuLvl.state(m); break;
    case 'clock': onClock(m); break;
    case 'usb': onUsb(m); break;
    case 'ftx': onFtxStatus(m); Prof.head(); break;
    case 'ftxDecodes': onFtxDecodes(m); break;
    case 'rtty': RT.onStatus(m); break;
    case 'rade': RD.onStatus(m); break;
    case 'rttyRx': RT.onRx(m); break;
    case 'rttyTx': RT.onTx(m); break;
    case 'rttyLvl': RT.onLevel(m); break;
    case 'meter': Object.assign(S.radio, { smeter: m.smeter, fwdW: m.fwdW, swr: m.swr }); if (m.mx) { S.radio.mx = m.mx; if (S.tab === 'flex' && (!S.fxMeterT || performance.now() - S.fxMeterT > 500)) { S.fxMeterT = performance.now(); renderFlex(); } } break;
    case 'station': {
      const wasCtl = isCtl(); S.st = m; renderStation();
      if (wasCtl && !isCtl() && PTT.active) PTT.up(true);
      PTT.onStation(); Knob.leds(); Prof.head(); Voice.onStation(); Side.onStation();
      break;
    }
    case 'chat': S.chat.push(m); renderChat(); if (m.from !== S.me.name) toast(h('span', {}, h('b', {}, '💬 ' + m.from + (m.call && m.call !== m.from ? ' (' + m.call + ')' : '') + ': '), m.text), 'error'); break;
    case 'notice': toast(m.text, m.level); break;
    case 'rotor': S.rotors.set(m.id, m); renderRotor(); if (S.view === 'admin') renderDeviceCards(); break;
    case 'rotors': S.rotors = new Map(m.list.map(r => [r.id, r])); renderRotor(); if (S.view === 'admin') renderDeviceCards(); break;
    case 'radios': S.radios = m; renderRadioSel(); if (S.view === 'admin' && S.cfg) renderDeviceCards(); break;
    case 'selected':
      if (S.radioId !== m.radio) { S.radioId = m.radio; S.bins = null; S.binsMeta = null; wfClear(); FT.slots = []; RT.onRadioChange(); RD.st = null; RD.render(); S.amp = null; S.st = { users: [], queue: [] }; renderFtx(); renderAmp(); wfLoad(); }
      renderRadioSel(); break;
    case 'amp': S.amp = m.amp; renderAmp(); break;
    case 'antlock': S.antLock = m.lock; renderStInfo(); if (S.tab === 'flex') renderFlex(); break;
    case 'extras': S.extras = m.extras; renderStInfo(); break;
    case 'stacks': S.stacks = m.list || []; renderStacks(true); if (S.view === 'admin' && S.cfg) renderDeviceCards(); break;
    case 'cluster': S.cluster = m; renderSpots(); break;
    case 'spot': S.spots = S.spots.filter(s => !(s.call === m.spot.call && Math.abs(s.freq - m.spot.freq) < 1000)); S.spots.unshift(m.spot); if (S.spots.length > 300) S.spots.pop(); renderSpotsSoon(); break;
    case 'logcheck': renderQInfo(m); break;
    case 'logcheckWl': renderWlInfo(m); break;
    case 'spotUpdate': for (const sp of S.spots) if (sp.call === m.call && Math.abs(sp.freq - m.freq) < 1000) sp.wl = m.wl; renderSpotsSoon(); S.newFrame = true; break;
    case 'logChanged': loadLog(); break;
    case 'voiceChanged': Voice.load(); break;
    case 'mic': Audio_.extMic(m.on); break;   // Logprogramm sendet über ML-Remote Link: Ton von diesem Mikrofon
    case 'pong': S.rtt = performance.now() - m.ts; break;
  }
}
function onBinary(b) {
  if (b[0] === 1 || b[0] === 9) { Audio_.push(b); }
  else if (b[0] === 2) { S.bins = b.subarray(1); S.newFrame = true; S.binsMeta = null; }
  else if (b[0] === 4) {
    const dv = new DataView(b.buffer, b.byteOffset, 17); const meta = { center: dv.getFloat64(1, true), bandwidth: dv.getFloat64(9, true) };
    S.binsMeta = meta; S.binsRaw = b.subarray(17); S.bins = avgBins(S.binsRaw, meta); S.newFrame = true;
  }
  else if (b[0] === 5) {
    const dv = new DataView(b.buffer, b.byteOffset, 25);
    S.binsMeta = { center: dv.getFloat64(1, true), bandwidth: dv.getFloat64(9, true), minDbm: dv.getFloat32(17, true), maxDbm: dv.getFloat32(21, true) };
    S.binsRaw = b.subarray(25); S.bins = avgBins(S.binsRaw, S.binsMeta); S.newFrame = true;
  }
  else if (b[0] === 7) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), base = dv.getFloat32(17, true) * 128, step = dv.getFloat32(21, true) * 128;
    const n = b.byteLength - 25, row = new Int16Array(n); for (let i = 0; i < n; i++) row[i] = base + b[25 + i] * step;
    if (!Layout.hidden('spec') && S.view === 'main') wfTileRow(row, dv.getFloat64(1, true), dv.getFloat64(9, true));
  }
}
setInterval(() => { if (S.wsOk) wsSend({ t: 'ping', ts: performance.now() }); }, 2000);

// ---------------- Rendering ----------------
function renderAll() { renderStation(); renderRadio(); renderFlex(); renderFtx(); renderAmp(); renderChat(); renderRotor(); renderSpots(); renderMacros(); applyI18n(); }

function renderStation() {
  const st = S.st, me = S.me; if (!me) return;
  const btn = $('#ctlBtn'); const txt = $('#ctlText'); btn.classList.remove('primary', 'danger');
  btn.classList.toggle('hidden', rank() < 1);
  if (isCtl()) { txt.textContent = t('youControl'); btn.textContent = t('release'); btn.onclick = () => wsSend({ t: 'control', action: 'release' }); }
  else if (!st.controller) { txt.textContent = t('noControl'); btn.textContent = t('takeControl'); btn.classList.add('primary'); btn.onclick = () => wsSend({ t: 'control', action: 'take' }); }
  else if (st.queue.includes(me.name)) { txt.textContent = t('controlBy', { u: st.controller }) + ' · ' + t('queuePos', { n: st.queue.indexOf(me.name) + 1 }); btn.textContent = t('cancelReq'); btn.onclick = () => wsSend({ t: 'control', action: 'cancel' }); }
  else { txt.textContent = t('controlBy', { u: st.controller }); btn.textContent = rank() >= 2 ? t('takeControl') : t('request'); btn.onclick = () => { if (rank() >= 2) { if (confirm(t('takeControl') + '?')) wsSend({ t: 'control', action: 'take' }); } else wsSend({ t: 'control', action: 'request' }); }; }
  const tb = $('#txBadge');
  tb.classList.toggle('hidden', !st.tx); tb.classList.toggle('active', !!st.tx); tb.textContent = st.tx ? `TX · ${st.tx.user}` : '';
  const ctl = isCtl();
  $$('#p-radio button, #p-radio input, #p-radio select, #bands button, #p-txp button, #p-txp input, #modeSel, #filterSel, #pwrSl').forEach(e => { if (!e.closest('.keep')) e.disabled = !ctl; });
  $('#volSl').disabled = false; $('#micAuto').disabled = false; $('#micSl').disabled = Audio_.micAuto(); $('#micBoost').disabled = RD.on();
  const canTx = ctl && me.tx && !trxOff();
  $('#pttBtn').disabled = !canTx; $('#pttFab').disabled = !canTx;
  $('#stopTx').disabled = !(st.tx && (rank() >= 1));
  renderTrx(); renderUsers(); renderRadioSel(); renderAmp(); renderFtx(); renderVfoB();
  $('#tuneBtn').classList.toggle('on', !!(st.tx && st.tx.kind === 'tune'));
}

// Radio ein/aus (nur Radios, die es per Befehl können): grün = an, rot = aus
const trxOff = () => /^(off|wait)$/.test((S.radio && S.radio.power) || '');
function renderTrx() {
  const b = $('#trxBtn'), p = S.radio && S.radio.power; b.classList.toggle('hidden', !p); if (!p) return;
  b.classList.toggle('on', p === 'on'); b.classList.toggle('off', p === 'off'); b.textContent = t(p === 'on' ? 'trxOn' : p === 'off' ? 'trxOff' : 'trxWait');
  b.disabled = p === 'wait'; b.classList.toggle('noctl', p !== 'wait' && !isCtl()); b.title = isCtl() ? t(p === 'on' ? 'trxDo0' : 'trxDo1') : t('trxCtl');
  b.onclick = () => { if (!isCtl()) return toast(t('trxCtl') + ' · ' + (S.st.controller ? t('controlBy', { u: S.st.controller }) : t('noControl')), 'warn'); const on = S.radio.power !== 'on'; if (on || confirm(t('trxAsk', { n: $('#radioName').textContent }))) wsSend({ t: 'radio', cmd: 'trx', on }); };
}

// Equalizer für die gesendete Sprache: Werte je Benutzer und Radio, gerechnet wird im Gateway
const Eq = {
  v: null,
  show(m) {
    this.v = { on: m.on, g: m.g.slice() }; const box = $('#eqBands');
    if (box.children.length !== m.bands.length) {
      box.innerHTML = '';
      m.bands.forEach((f, i) => box.append(h('div', { class: 'row eqrow' }, h('span', {}, f + ' Hz'), h('input', { type: 'range', min: -m.max, max: m.max, step: 1, 'aria-label': f + ' Hz', oninput: (e) => { this.v.g[i] = +e.target.value; this.send(); } }), h('span', { class: 'mono' }))));
      $('#eqOn').onchange = (e) => { this.v.on = e.target.checked; this.send(); }; $('#eqReset').onclick = () => { this.v.g = this.v.g.map(() => 0); this.send(); };
    }
    this.draw();
  },
  draw() {
    $('#eqOn').checked = this.v.on; $('#eqSt').textContent = t(this.v.on ? 'eqStOn' : 'eqStOff');
    [...$('#eqBands').children].forEach((r, i) => { const g = this.v.g[i]; r.children[1].value = g; r.children[2].textContent = (g > 0 ? '+' : g < 0 ? '−' : '') + Math.abs(g) + ' dB'; });
  },
  send() { wsSend({ t: 'eq', ...this.v }); this.draw(); }
};

// VFO B / Slice B und die Tasten Split, A ⇄ B
function hzB() { const r = S.radio; if (r.split && r.splitIdx != null) { const b = r.slices.find(s => s.idx === r.splitIdx); return b ? b.freq : 0; } return r.caps.slices ? 0 : (r.freqB || 0); }
function renderVfoB() {
  const r = S.radio, a = act(), f = hzB(), on = !!r.split, idx = r.splitIdx != null ? r.splitIdx : 1;
  const el = $('#freqB'); el.textContent = f ? fmtFreq(f) : '–'; el.classList.toggle('tx', !!r.tx && on);
  $('#boxB').classList.toggle('off', !on);
  const d = f && a ? f - a.freq : 0, de = LANG === 'de', k = (Math.abs(d) / 1000).toFixed(Math.abs(d) % 100 ? 2 : 1);
  $('#vfoLblB').replaceChildren((r.caps.slices ? 'Slice ' : 'VFO ') + String.fromCharCode(65 + idx), on ? h('span', { class: 't' }, 'TX') : '', on && f ? h('span', { class: 'd' }, (d < 0 ? '−' : '+') + (de ? k.replace('.', ',') : k) + ' kHz') : '');
  const ctl = isCtl(), ft = !!(FT.st && FT.st.on), sp = $('#splitBtn'), sw = $('#swapBtn');
  sp.classList.toggle('on', on); sp.disabled = !ctl || !!r.tx || ((ft || RD.on()) && !on);
  sp.title = ft ? (de ? 'In FT8/FT4 gibt es kein Split' : 'No split in FT8/FT4') : on ? (de ? 'Split beenden, TX wieder auf A' : 'End split, TX back on A') : (de ? 'Quick Split: B = A + 5 kHz (SSB) / + 1 kHz (CW), TX auf B' : 'Quick split: B = A + 5 kHz (SSB) / + 1 kHz (CW), TX on B');
  sw.disabled = !ctl || !!r.tx || !f; sw.title = de ? 'Frequenzen von A und B tauschen' : 'Swap A and B';
}

// Pegel zwischen Soundkarte (microHAM) und ML-Remote: Regler und Anzeigen im Gerätedialog (Admin), je Radio auf dem Gateway gespeichert
const AuLvl = {
  id: '', sentAt: {}, timer: {}, clipAt: {},
  fmt: (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v) + ' dB',
  row(k, id, label) {
    return h('div', { class: 'aulvl', id }, h('div', { class: 'row' }, h('span', { class: 'lbl' }, label),
      h('input', { type: 'range', id: id + 'Sl', min: -30, max: 20, step: 1, disabled: true, oninput: () => this.slide(k, '#' + id), onchange: (e) => e.target.blur() }), h('span', { id: id + 'Val', class: 'mono small auval' }, '–')),
    h('div', { class: 'micbar' }, h('i', { id: id + 'Bar' })), h('div', { class: 'auwarn small', id: id + 'W' }));
  },
  section(id) {
    this.watch(id);
    return h('div', { class: 'wide ausec' }, h('div', {}, t('auTitle')), this.row('rx', 'auRx', t('auRx')), this.row('tx', 'auTx', t('auTx')), h('div', { class: 'muted small' }, t('auHint')), h('div', { class: 'small auoff hidden', id: 'auOff' }, t('auOff')));
  },
  watch(id) { this.id = id || ''; this.clipAt = {}; this.sentAt = {}; for (const k in this.timer) clearTimeout(this.timer[k]); this.timer = {}; wsSend({ t: 'auWatch', radio: this.id }); },
  state(m) {
    if (m.radio !== this.id || !$('#auRx')) return;
    $('#auOff').classList.toggle('hidden', m.running);
    if (!m.running) { $('#auRxBar').style.width = $('#auTxBar').style.width = 0; $('#auRxW').textContent = $('#auTxW').textContent = ''; }
    for (const [k, id] of [['rx', '#auRx'], ['tx', '#auTx']]) {
      $(id + 'Sl').disabled = false; if (this.timer[k] || Date.now() - (this.sentAt[k] || 0) < 600) continue;   // während des Schiebens nicht zurückspringen
      $(id + 'Sl').value = m[k]; $(id + 'Val').textContent = this.fmt(m[k]);
    }
  },
  // sofort wirksam, höchstens alle 80 ms ein Befehl, der letzte Wert kommt immer an
  slide(k, id) {
    const radio = this.id; $(id + 'Val').textContent = this.fmt(+$(id + 'Sl').value); if (this.timer[k]) return;
    this.timer[k] = setTimeout(() => { this.timer[k] = null; const s = $(id + 'Sl'); if (!s || radio !== this.id) return; this.sentAt[k] = Date.now(); wsSend({ t: 'auLevel', radio, [k]: +s.value }); }, Math.max(0, 80 - (Date.now() - (this.sentAt[k] || 0))));
  },
  meter(m) {
    if (m.radio !== this.id || !$('#auRx')) return;
    const w = (db) => (db == null ? 0 : Math.max(0, Math.min(100, (db + 60) / 60 * 100))) + '%', now = Date.now(), c = this.clipAt;
    $('#auRxBar').style.width = w(m.in); $('#auTxBar').style.width = w(m.tx);
    if (m.in != null && m.in >= -0.1) c.in = now; if (m.rx != null && m.rx > 0) c.rx = now; if (m.tx != null && m.tx > 0) c.tx = now;
    const on = (k) => now - (c[k] || 0) < 1500;   // Warnung 1,5 s halten
    $('#auRxW').textContent = on('in') ? t('auClipIn') : on('rx') ? t('auClipSl') : '';
    $('#auTxW').textContent = on('tx') ? t('auClipSl') : '';
  }
};
function renderRadio() {
  if (bandName(curHz()) !== S.antBand && S.rotors && S.rotors.size) setTimeout(renderRotor, 0);
  const r = S.radio, a = act();
  renderRadioSel();
  $('#noRadio').classList.toggle('hidden', !r.noRadio); $('#pan').classList.toggle('hidden', !!r.noRadio); $('#wf').classList.toggle('hidden', !!r.noRadio);
  // Slices
  const tabs = $('#sliceTabs'); tabs.innerHTML = '';
  const own = r.slices.filter(s => !(r.split && s.idx === r.splitIdx));   // Slice B des Split steht neben Slice A
  if (own.length > 1) for (const s of own) {
    const tab = h('span', { class: 'slicetab' + (s.idx === r.activeSlice ? ' act' : ''), onclick: () => radioCmd({ cmd: 'activeSlice', idx: s.idx }) }, String.fromCharCode(65 + s.idx), s.tx ? h('span', { class: 'tx' }, 'TX') : '',
      ' ', h('span', { class: 'muted' }, fmtFreq(s.freq).slice(0, -4)));
    tab.append(h('span', { class: 'x', onclick: (e) => { e.stopPropagation(); radioCmd({ cmd: 'sliceRemove', idx: s.idx }); } }, '×'));
    tabs.append(tab);
  }
  $('#sliceCtl').classList.toggle('hidden', !r.caps.slices);
  $('#rdQuiet').disabled = $('#rdRep').disabled = !isCtl();
  if (!a) { $('#freq').textContent = fmtFreq(0); renderVfoB(); return; }
  $('#freq').textContent = fmtFreq(a.freq); $('#freq').classList.toggle('tx', !!r.tx && !r.split);
  const word = r.caps.slices ? 'Slice ' : 'VFO ';
  $('#vfoLbl').replaceChildren(word + String.fromCharCode(65 + (a.idx || 0)), !r.split && (a.tx || r.slices.length < 2) ? h('span', { class: 't' }, 'TX') : '');
  renderVfoB();
  // Modus und Filter als Auswahl direkt neben der Frequenz
  const ms = $('#modeSel'); if (ms.dataset.k !== r.modes.join()) { ms.dataset.k = r.modes.join(); ms.innerHTML = ''; for (const m of r.modes) ms.append(h('option', { value: m }, m)); if (r.modes.includes('USB')) ms.append(h('option', { value: 'RADE' }, 'RADE')); }
  if (document.activeElement !== ms || RD.on()) ms.value = RD.on() ? 'RADE' : a.mode;
  const fl = r.filters[a.mode] || [], bw = Math.abs(a.filterHi - a.filterLo);
  const fs = $('#filterSel'); const fk = a.mode + fl.join() + '|' + bw;
  if (fs.dataset.k !== fk) {
    fs.dataset.k = fk; fs.innerHTML = '';
    const fmtW = (w) => w >= 1000 ? (w / 1000).toFixed(w % 100 ? 2 : 1) + ' kHz' : w + ' Hz';
    const near = fl.find(w => Math.abs(w - bw) < 30);
    if (!near && bw) fs.append(h('option', { value: bw }, fmtW(bw)));
    for (const w of fl) fs.append(h('option', { value: w }, fmtW(w)));
    fs.value = near || bw;
  }
  fs.closest('label').classList.toggle('hidden', !fl.length && !bw);
  // DSP
  const db = $('#dspBtns'); db.innerHTML = '';
  for (const k of ['nb', 'nr', 'anf', 'apf']) if (r.options.includes(k)) db.append(h('button', { class: 'btn small tog' + (a[k] ? ' on' : ''), onclick: () => radioCmd({ cmd: 'option', key: k, val: !a[k] }) }, k.toUpperCase()));
  $('#agcRow').classList.toggle('hidden', !r.options.includes('agc'));
  const ab = $('#agcBtns'); ab.innerHTML = '';
  for (const g of (r.agcModes || ['off', 'slow', 'med', 'fast'])) ab.append(h('button', { class: 'btn small' + (a.agc === g ? ' on' : ''), onclick: () => radioCmd({ cmd: 'option', key: 'agc', val: g }) }, g));
  $('#ritRow').classList.toggle('hidden', !r.options.includes('rit'));
  $('#ritBtn').classList.toggle('on', !!a.rit);
  const hasRitF = a.ritFreq !== undefined; $('#ritSl').classList.toggle('hidden', !hasRitF); $('#ritVal').textContent = hasRitF ? (a.ritFreq > 0 ? '+' : '') + a.ritFreq + ' Hz' : '';
  if (hasRitF && document.activeElement !== $('#ritSl')) $('#ritSl').value = a.ritFreq;
  $('#afRow').classList.toggle('hidden', !r.options.includes('audio'));
  if (document.activeElement !== $('#afSl') && a.audio !== undefined) $('#afSl').value = a.audio;
  $('#rfRow').classList.toggle('hidden', !r.options.includes('rfgain'));
  const rfg = r.pan?.rfgain ?? a.rfgain; if (rfg !== undefined) { $('#rfVal').textContent = rfg; if (document.activeElement !== $('#rfSl')) $('#rfSl').value = rfg; }
  if (r.model && /K3/.test(r.model)) { $('#rfSl').min = 0; $('#rfSl').max = 250; $('#rfSl').step = 5; }
  if (document.activeElement !== $('#pwrSl')) $('#pwrSl').value = r.rfPower; $('#pwrVal').textContent = (r.rfPower ?? '–') + ' W';
  $('#tuneBtn').classList.toggle('hidden', !r.caps.flex); $('#tuneBtn').classList.toggle('on', !!(S.st.tx && S.st.tx.kind === 'tune'));
  if (document.activeElement !== $('#wpm')) $('#wpm').value = r.cwWpm;
  const ph = phoneMode(); $('#cwBox').classList.toggle('hidden', !r.caps.cw || ph); $('#noCw').classList.toggle('hidden', !!r.caps.cw || ph); $('#voiceBox').classList.toggle('hidden', !ph || !r.caps.voiceTx);
  $('#zoomIn').classList.toggle('hidden', !r.caps.pan); $('#zoomOut').classList.toggle('hidden', !r.caps.pan);
  renderBands(); updateQFreq(); renderStacks(); renderSdrCtl();
}

function renderRadioSel() {
  const l = (S.radios && S.radios.list) || [], cur = l.find(x => x.id === S.radioId), r = S.radio;
  const off = !!(cur && cur.off); $('#radioBtn .dot').className = 'dot' + (r.connected && !off ? ' ok' : '');
  $('#radioName').textContent = cur ? cur.name : (r.model || 'Radio');
  const sub = off ? t('radioOff') : !r.connected ? (r.status || t('notConnected')) : isCtl() ? t('youControl') : S.st.controller ? t('controlBy', { u: S.st.controller }) : t('noControl');
  $('#radioSub').textContent = ' · ' + sub; $('#radioBtn').title = r.status || '';
  const pop = $('#radioPop'); if (pop.classList.contains('hidden')) return;
  pop.innerHTML = '';
  pop.append(h('div', { class: 'small muted pophead' }, t('pickRadio')));
  for (const x of l) {
    const mine = x.id === S.radioId;
    const busy = x.controller && x.controller !== S.me.name;
    const badge = x.off ? h('span', { class: 'badge', title: t('radioOffT') }, t('radioOff')) : busy ? h('span', { class: 'badge warn' }, `${t('busyBy')} ${x.controller}${x.controllerCall ? ' · ' + x.controllerCall : ''}`)
      : x.controller ? h('span', { class: 'badge acc' }, t('youControl')) : h('span', { class: 'badge ok' }, t('free'));
    const info = [x.off ? t('radioOffT') : x.connected ? (x.freq ? fmtFreq(x.freq).slice(0, -4) + ' ' + x.mode : t('connected')) : x.on ? t('radioOn') : t('notConnected'), x.users ? x.users + ' 👤' : '', x.tx ? 'TX' : '', x.ftx ? x.ftx : ''].filter(Boolean).join(' · ');
    // Flex: andere verbundene Clients (SmartSDR, Maestro, …) aus dem Discovery
    const others = (x.others || []).map(o => o.program + (o.station ? ' (' + o.station + ')' : '')).join(', ');
    pop.append(h('button', { class: 'radioitem' + (mine ? ' act' : ''), role: 'option', onclick: () => { pop.classList.add('hidden'); if (!mine) wsSend({ t: 'select', id: x.id }); } },
      h('i', { class: 'dot' + ((x.connected || x.on) && !x.off ? ' ok' : '') }), h('span', { class: 'ri' }, h('b', {}, x.name), h('span', { class: 'small muted' }, info),
        others ? h('span', { class: 'small warn' }, (LANG === 'de' ? 'verbunden: ' : 'connected: ') + others) : ''), badge));
  }
  if (!l.length) pop.append(h('div', { class: 'muted small' }, t('noRadioT')));
  pop.append(h('div', { class: 'small muted pophead' }, t('pickHint')));
}
function renderBands() {
  const box = $('#bands'); const a = act();
  if (!box.childElementCount) for (const b of BANDS) {
    const btn = h('button', { class: 'btn small', 'data-b': b[0] }, b[0]);
    btn.onclick = () => gotoBand(b);
    box.append(btn);
  }
  const cur = a && bandOf(a.freq);
  $$('button', box).forEach(btn => btn.classList.toggle('on', cur && btn.dataset.b === cur[0]));
}
// Bandwechsel: zuletzt benutzte Frequenz/Betriebsart des Zielbandes; auf dem gleichen Band keine Funktion.
// Den Panadapter führt das Radio selbst nach (Flex: autopan, SDR-Stick folgt dem VFO), die Zoomstufe bleibt.
function gotoBand(b) {
  const a = act(); if (!a) return;
  const cur = bandOf(a.freq);
  if (cur && cur[0] === b[0]) return;
  if (cur) localStorage.setItem('mlr_band_' + cur[0], JSON.stringify({ f: a.freq, m: a.mode }));
  const saved = JSON.parse(localStorage.getItem('mlr_band_' + b[0]) || 'null');
  const sg = seg(saved ? saved.m : a.mode);
  const f = saved ? saved.f : b[6 + sg] * 1000;
  if (!radioCmd({ cmd: 'tune', hz: f })) return;
  let mode = saved ? saved.m : null;
  if (!mode && sg === 2) mode = f < 10e6 ? 'LSB' : 'USB';
  if (mode && mode !== a.mode && S.radio.modes.includes(mode)) radioCmd({ cmd: 'mode', mode });
}

function renderUsers() {
  const ul = $('#userList'); if (!ul) return; ul.innerHTML = '';
  for (const u of S.st.users || []) {
    const li = h('li', {}, S.st.controller === u.name ? '★' : (S.st.queue.includes(u.name) ? '#' + (S.st.queue.indexOf(u.name) + 1) : '·'),
      h('b', {}, u.name), u.call ? h('span', { class: 'muted' }, u.call) : '', h('span', { class: 'badge' }, t('role_' + u.role)), u.listening ? h('span', { title: t('listening') }, '🔊') : '', h('span', { class: 'grow' }));
    if ((isCtl() || rank() >= 2) && u.name !== S.st.controller && u.role !== 'listener') li.append(h('button', { class: 'btn tiny', onclick: () => wsSend({ t: 'control', action: 'give', to: u.name }) }, t('giveControl')));
    ul.append(li);
  }
}
function renderChat() {
  const box = $('#chatLog'); box.innerHTML = '';
  for (const m of S.chat.slice(-100)) box.append(h('div', {}, h('time', {}, new Date(m.ts).toLocaleTimeString().slice(0, 5)), h('b', {}, m.from + (m.call ? ' ' + m.call : '')), ': ', m.text));
  box.scrollTop = box.scrollHeight;
}

// ---------------- Anzeigen (LED-Balken) ----------------
function led(el, frac, warn) { el.style.width = Math.max(0, Math.min(1, frac || 0)) * 100 + '%'; el.className = warn ? 'warn' : ''; }
// Spitzenwert-Haltung (wie PEP-Meter): Spitze 1 s halten, dann langsam abfallen
const PK = {};
function peak(key, v, active) {
  const now = performance.now(), p = PK[key] || (PK[key] = { v: 0, t: 0, l: now });
  if (!active) { p.v = v || 0; p.t = 0; p.l = now; return v; }
  const dt = Math.min(1, (now - p.l) / 1000); p.l = now;
  if ((v || 0) >= p.v) { p.v = v || 0; p.t = now; }
  else if (now - p.t > 1000) p.v = Math.max(v || 0, p.v * Math.pow(0.35, dt));
  return p.v;
}
function drawSmeter() {
  const r = S.radio, mx = r.mx || {};
  if (r.tx) {
    if (!S.wasTx) { delete PK.rpwr; }   // Spitzenwert beginnt bei jedem Senden neu
    const max = r.type === 'k3s' ? ((r.rfPower ?? 100) <= 12 ? 12 : 120) : Math.max(10, r.rfPower || 100);   // K3: Skala 12 W bzw. 120 W
    const pw = peak('rpwr', r.fwdW || 0, true);
    $('#ledL1').textContent = 'PWR'; led($('#led1'), pw / max); $('#ledV1').textContent = r.fwdW == null ? '– W' : Math.round(pw) + ' W';
  } else {
    const dbm = r.smeter ?? -127;
    S.smAvg = S.smAvg == null ? dbm : S.smAvg * 0.6 + dbm * 0.4;
    const pos = (d) => d <= -73 ? Math.max(0, (d + 127) / 54) * 0.6 : 0.6 + Math.min(1, (d + 73) / 60) * 0.4;
    $('#ledL1').textContent = 'S'; led($('#led1'), pos(S.smAvg));
    $('#ledV1').textContent = dbm <= -73 ? 'S' + Math.max(0, Math.round((dbm + 127) / 6)) : 'S9+' + Math.round(dbm + 73);
  }
  S.wasTx = !!r.tx;
  const swr = r.tx && r.swr != null ? r.swr : 1; led($('#led2'), (swr - 1) / 2, swr > 2); $('#ledV2').textContent = r.tx && r.swr != null ? swr.toFixed(2) : '–';
  const alc = mx.alc; led($('#led3'), alc != null ? alc / 100 : 0, alc > 60); $('#ledV3').textContent = alc != null ? alc : '–';
}

// ---------------- Endstufe (PGXL) ----------------
// Die Spitzenwert-Anzeige der Leistung fällt auch ohne neue Werte ab
setInterval(() => { if (S.amp && (S.amp.transmit || S.amp.fwdW > 0) && S.view !== 'admin') renderAmp(); }, 200);
// PGXL auf Operate: Leistungsregler endet bei der Grenze aus dem Gerätedialog
function pwrRange() {
  const L = S.amp && S.amp.limit || 0, sl = $('#pwrSl'); if (+sl.max === (L || 100)) return;
  sl.max = L || 100; sl.title = L ? t('pwrLimit', { n: L, a: S.amp.om ? 'OM2500A' : 'PGXL' }) : ''; $('#pwrVal').title = sl.title;
  if (S.radio && S.radio.rfPower != null) sl.value = S.radio.rfPower;
}
function renderAmp() {
  const a = S.amp, box = $('#b-amp');
  if (box.classList.contains('noamp') !== !a) { box.classList.toggle('noamp', !a); Layout.apply(); }
  if (!a) return pwrRange();
  $('#ampModel').textContent = /PowerGenius|PGXL/i.test(a.model || '') ? 'PGXL' : (a.model || 'PGXL');
  const op = $('#ampOp'), sb = $('#ampSb'), can = a.canOperate && isCtl();
  op.classList.toggle('ok', !!a.operate); sb.classList.toggle('on', !a.operate && !!a.state);
  op.disabled = sb.disabled = !can;
  const why = a.canOperate ? (isCtl() ? '' : t('noControl')) : a.om ? (a.state ? t('ampOff') : t('notConnected')) : t('ampDisplayOnly');
  op.title = sb.title = why; pwrRange();
  // OM2500A: RESET, PA EIN/AUS (nur Admin); SWR und Ansteuerung meldet sie nicht
  const rs = $('#ampRst'), pa = $('#ampPa'); rs.classList.toggle('hidden', !a.om); pa.classList.toggle('hidden', !a.om || rank() < 2); $('#ampSwr').classList.toggle('hidden', !!a.om);
  // OM2500A: ein Schalter für Operate/Standby, der zugleich den Status zeigt
  sb.classList.toggle('hidden', !!a.om); $('#ampState').classList.toggle('hidden', !!a.om); op.classList.toggle('omsw', !!a.om);
  op.classList.toggle('tx', !!a.om && !!a.transmit); op.classList.toggle('bad', !!a.om && /FAULT|NOT READY/.test(a.state));
  op.textContent = !a.om ? 'OPERATE' : !a.direct ? '–' : a.operate ? (a.transmit ? 'TRANSMIT' : 'OPERATE') : /^(OFF|WARM-UP|NOT READY|FATAL FAULT)$/.test(a.state) ? a.state : 'STANDBY';
  if (a.om) { rs.disabled = !can; rs.title = why; pa.textContent = t(a.on ? 'paOff' : 'paOn'); pa.disabled = !a.direct; pa.title = a.direct ? '' : t('notConnected'); }
  const st = a.state || (a.direct ? '' : (a.error || t('notConnected')));
  const chip = $('#ampState'); chip.textContent = (st || '–').replace(/_/g, ' ') + (a.band ? ' · ' + a.band : '');
  chip.className = (a.om ? 'hidden ' : '') + 'chip mono ' + (a.transmit ? 'tx' : a.operate ? 'ok' : a.alert || /FAULT|ERR/.test(st) ? 'bad' : '');
  const pw = peak('apwr', a.fwdW || 0, !!a.transmit || (a.fwdW || 0) > 0);
  led($('#ampLedP'), pw / (a.om ? 3000 : 1500)); $('#ampP').textContent = Math.round(pw) + ' W';
  const swr = a.swr || 1; led($('#ampLedS'), (swr - 1) / 2, swr > 2); $('#ampS').textContent = swr.toFixed(2);
  const f = (v, u, d) => v == null || v === '' ? null : (+v).toFixed(d || 0) + u;
  if (a.om) return void ($('#ampInfo').textContent = !a.direct ? a.error || t('notConnected') : a.alert && a.alert !== a.state ? a.alert : '');
  $('#ampInfo').textContent = [f(a.drvW, ' W', 0) ? 'DRV ' + f(a.drvW, ' W', 0) : 'DRV — W', f(a.temp, ' °C') && 'PA ' + f(a.temp, ' °C'), f(a.hlTemp, ' °C') && 'HL ' + f(a.hlTemp, ' °C'), f(a.cur, ' A', 1), f(a.vdd, ' V', 1), f(a.vac, ' V'), a.input ? 'In ' + a.input : '', a.alert || ''].filter(Boolean).join(' · ');
}

// ---------------- Spektrum ----------------
// Farbschema „Default“ von AetherSDR (ThemeSeedGenerated.cpp: color.waterfall.colormap.default), linear interpoliert
const LUT = (() => { const st = [[0, 0, 0, 0], [0.15, 0, 0, 0x80], [0.3, 0, 0x40, 0xff], [0.45, 0, 0xc8, 0xff], [0.6, 0, 0xdc, 0], [0.8, 0xff, 0xff, 0], [1, 0xff, 0, 0]]; const l = new Uint8ClampedArray(256 * 3); for (let i = 0; i < 256; i++) { const x = i / 255; let k = 0; while (k < st.length - 2 && st[k + 1][0] < x) k++; const [x0, ...a] = st[k], [x1, ...b] = st[k + 1]; const f = Math.max(0, Math.min(1, (x - x0) / (x1 - x0))); for (let c = 0; c < 3; c++) l[i * 3 + c] = a[c] + (b[c] - a[c]) * f; } return l; })();
function panMeta() {
  if (S.radio.caps.pan && S.radio.pan) return { ...S.radio.pan, ...(S.binsMeta || {}), audio: false };
  return { center: 2000, bandwidth: 4000, minDbm: -110, maxDbm: -20, audio: true };
}
function resizeCanvases() {
  const dpr = devicePixelRatio || 1;
  for (const c of [$('#pan')]) { const w = Math.round(c.clientWidth * dpr), hh = Math.round(c.clientHeight * dpr); if (w && (c.width !== w || c.height !== hh)) { c.width = w; c.height = hh; } }
}
window.addEventListener('resize', () => { resizeCanvases(); drawPan(); });

function audioBins() {
  const an = Audio_.analyser; if (!an) return null;
  if (!S.fftBuf || S.fftBuf.length !== an.frequencyBinCount) S.fftBuf = new Uint8Array(an.frequencyBinCount);
  an.getByteFrequencyData(S.fftBuf);
  const n = Math.floor(4000 / (Audio_.ctx.sampleRate / 2) * an.frequencyBinCount);
  return S.fftBuf.slice(0, n);
}

function drawPan() {
  const c = $('#pan'); if (!c.width) return; const g = c.getContext('2d'); const W = c.width, H = c.height, dpr = devicePixelRatio || 1;
  const m = panMeta(); const bins = S.bins;
  g.fillStyle = '#070a0e'; g.fillRect(0, 0, W, H);
  const f0 = m.center - m.bandwidth / 2; const x = (f) => (f - f0) / m.bandwidth * W;
  // Bandgrenzen (außerhalb TX-Bänder abdunkeln)
  if (!m.audio) { g.fillStyle = '#16100d'; g.fillRect(0, 0, W, H); g.fillStyle = '#070a0e'; for (const [a, b] of S.txBands) { const xa = x(a * 1e6), xb = x(b * 1e6); if (xb > 0 && xa < W) g.fillRect(Math.max(0, xa), 0, Math.min(W, xb) - Math.max(0, xa), H); } }
  // Raster
  g.strokeStyle = '#1a222c'; g.lineWidth = 1; g.fillStyle = '#5d6977'; g.font = `${10 * dpr}px system-ui`;
  const span = m.maxDbm - m.minDbm;
  const dStep = H < 160 * dpr ? 20 : 10;
  for (let d = Math.ceil(m.minDbm / dStep) * dStep; d < m.maxDbm; d += dStep) { const y = H - (d - m.minDbm) / span * H; g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); if (!m.audio && y > 12 * dpr && y < H - 16 * dpr) g.fillText(d, 3, y - 2); }
  const steps = [100, 250, 500, 1000, 2000, 5000, 10000, 20000, 25000, 50000, 100000, 200000, 500000, 1e6]; const st = steps.find(s => m.bandwidth / s <= 10) || 1e6;
  g.textAlign = 'center';
  for (let f = Math.ceil(f0 / st) * st; f < f0 + m.bandwidth; f += st) { const xx = x(f); g.beginPath(); g.moveTo(xx, 0); g.lineTo(xx, H); g.stroke(); }
  // Filter / Slices
  if (!m.audio) for (const s of S.radio.slices) {
    const isAct = s.idx === S.radio.activeSlice;
    const lo = Math.min(s.filterLo, s.filterHi), hi = Math.max(s.filterLo, s.filterHi);
    g.fillStyle = isAct ? 'rgba(62,166,255,.18)' : 'rgba(140,150,160,.10)'; g.fillRect(x(s.freq + lo), 0, Math.max(1, x(s.freq + hi) - x(s.freq + lo)), H);
    g.fillStyle = s.tx && S.radio.tx ? '#ff3b30' : isAct ? '#ffcc00' : '#8b97a6'; g.fillRect(x(s.freq) - dpr / 2, 0, dpr, H);
    g.font = `bold ${11 * dpr}px system-ui`; g.fillText(String.fromCharCode(65 + s.idx) + (s.tx ? ' TX' : ''), x(s.freq), 12 * dpr);
  }
  if (!m.audio && S.radio.split && S.radio.splitIdx == null && S.radio.freqB) {   // VFO B bei Split
    const fx = x(S.radio.freqB); g.fillStyle = S.radio.tx ? '#ff3b30' : '#8b97a6'; g.fillRect(fx - dpr / 2, 0, dpr, H); g.font = `bold ${11 * dpr}px system-ui`; g.fillText('B TX', fx, 12 * dpr);
  }
  if (m.audio) {
    const a = act(); if (a && a.filterHi !== a.filterLo) { const lo = Math.abs(a.filterLo), hi = Math.abs(a.filterHi); g.fillStyle = 'rgba(62,166,255,.12)'; const l = /CW/.test(a.mode) ? 600 - (hi + lo) / 2 : Math.min(lo, hi), r = /CW/.test(a.mode) ? 600 + (hi + lo) / 2 : Math.max(lo, hi); g.fillRect(x(l), 0, x(r) - x(l), H); }
    g.fillStyle = '#8b97a6'; g.textAlign = 'left'; g.fillText(t('audioSpectrum'), 4 * dpr, 12 * dpr);
  }
  // Spektrumlinie
  const data = m.audio ? S.audioBins : bins;
  if (data && data.length) {
    const n = data.length; g.beginPath(); g.moveTo(0, H);
    for (let i = 0; i < W; i++) {
      const fa = i / W * n, fb = (i + 1) / W * n; let v;
      if (fb - fa >= 1) { v = 0; for (let k = Math.floor(fa); k < Math.min(n, Math.ceil(fb)); k++) if (data[k] > v) v = data[k]; }
      else { const fc = (fa + fb) / 2 - 0.5, i0 = Math.max(0, Math.min(n - 1, Math.floor(fc))), i1 = Math.min(n - 1, i0 + 1), t = Math.max(0, Math.min(1, fc - i0)); v = data[i0] * (1 - t) + data[i1] * t; }
      g.lineTo(i, H - v / 255 * H);
    }
    g.lineTo(W, H); g.closePath();
    const grd = g.createLinearGradient(0, 0, 0, H); grd.addColorStop(0, 'rgba(90,180,255,.45)'); grd.addColorStop(0.6, 'rgba(40,120,220,.18)'); grd.addColorStop(1, 'rgba(20,60,140,.04)'); g.fillStyle = grd; g.fill();
    g.strokeStyle = '#9fd3ff'; g.lineWidth = dpr; g.stroke();
  }
  // Frequenzskala über Filter und Spektrum, in der Farbe der Bandwahltasten
  g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--fg').trim() || '#e6edf3'; g.font = `${10 * dpr}px system-ui`; g.textAlign = 'center';
  for (let f = Math.ceil(f0 / st) * st; f < f0 + m.bandwidth; f += st) g.fillText(m.audio ? (f / 1000).toFixed(1) + 'k' : (f / 1e6).toFixed(st >= 1e5 ? 1 : st >= 1e4 ? 2 : 3), x(f), H - 3 * dpr);
  // Spots
  if (!m.audio) {
    g.font = `${10 * dpr}px system-ui`; g.textAlign = 'left'; const rows = [];
    for (const sp of S.spots) {
      const xx = x(sp.freq); if (xx < 0 || xx > W) continue;
      const tw = g.measureText(sp.call).width + 6; let row = 0; while (rows[row] !== undefined && rows[row] > xx - 2) row++; rows[row] = xx + tw; if (row > 5) continue;
      const y = 26 * dpr + row * 13 * dpr;
      const sc = spotClass(sp); g.fillStyle = sc === 'newc' ? '#ff8f8a' : sc === 'newb' ? '#ffc46b' : sc === 'wkd' ? '#6e7b8a' : '#e6edf3';
      g.fillRect(xx, y - 9 * dpr, dpr, 11 * dpr); g.fillText(sp.call, xx + 3 * dpr, y);
    }
  }
  $('#specInfo').textContent = m.audio ? '' : `${(m.center / 1e6).toFixed(4)} MHz · ±${(m.bandwidth / 2000).toFixed(1)} kHz`;
}

const WF = { hist: [], img: null, thrT: 145, thrD: null };
function wfClear() { const c = $('#wf'); if (c && c.width) { const g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height); } WF.hist = []; WF.geom = null; WF.thrT = 145; WF.thrD = null; S.wfTiles = false; }
// Einstellungen wie AetherSDR: Color Gain 0–100 (50), Black Level 0–125 (15), Auto Black (an), Auto-Black-Versatz 0–100 (50 = neutral)
const WFL = { gain: +(localStorage.getItem('mlr_wf_gain') ?? 50), black: +(localStorage.getItem('mlr_wf_black') ?? 15), off: +(localStorage.getItem('mlr_wf_off') ?? 50), auto: (localStorage.getItem('mlr_wf_auto') ?? '1') === '1', tempo: [50, 100, 200].includes(+localStorage.getItem('mlr_wf_tempo')) ? +localStorage.getItem('mlr_wf_tempo') : 100, avg: +(localStorage.getItem('mlr_spec_avg') ?? 1) };
// Kleine Statuszeile in der Kopfzeile des Spektrums: feste Antennen, Relais, FlexControl
function renderStInfo() {
  const box = $('#stInfo'); if (!box) return; const parts = [];
  const a = S.antLock, x = S.extras || {};
  const nice = (v) => v === 'RXANT' ? 'RX ANT' : v === 'TX' ? (LANG === 'de' ? 'wie TX' : 'as TX') : v.replace('_', ' ');
  if (a && a.enabled) parts.push(h('span', { class: 'chip small ' + (a.ok ? 'ok' : 'bad'), title: t('antLockHint') }, '🔒 TX ' + nice(a.tx) + ' · RX: ' + nice(a.rx) + (a.ok ? '' : ' ⚠')));
  if (x.relay) parts.push(h('span', { class: 'chip small ' + (x.relay.error ? 'bad' : x.relay.active > 0 ? 'ok' : ''), title: x.relay.error || '' }, (LANG === 'de' ? 'Relais ' : 'Relay ') + (x.relay.active > 0 ? 'R' + x.relay.active : x.relay.active === 0 ? (LANG === 'de' ? 'aus' : 'off') : '?') + (x.relay.pendingTx ? ' ⏳' : '') + (x.relay.watchdogOff ? ' WD' : '')));
  if (Knob.cfg.fc.on) { const s = Knob.st.fc; parts.push(h('span', { class: 'chip small ' + (s === 'ready' ? 'ok' : s === 'busy' || s === 'unsup' ? 'bad' : ''), title: 'FlexControl' }, 'FC ' + (s === 'ready' ? ['A', 'B', 'RIT'][Knob.target] + ' ' + (n => n >= 1000 ? n / 1000 + 'k' : n)(Knob.target === 2 ? Math.min(S.step, FC_RIT_MAX) : S.step) : '–'))); }
  box.innerHTML = ''; box.append(...parts);
}
function renderSdrCtl() {
  const er = $('#scopeErr'); if (er) { er.textContent = S.radio.scopeErr || ''; er.classList.toggle('hidden', !S.radio.scopeErr); }
  if (S.radio.scopeErr && S.bins) { S.bins = null; S.binsMeta = null; }   // kein Bild vom vorherigen Radio stehen lassen
  const sd = S.radio.sdr, box = $('#sdrCtl'); if (!box) return;
  box.classList.toggle('hidden', !sd);
  if (!sd) return;
  const g = $('#sdrGain');
  if (!g.options.length) { g.append(h('option', { value: -1 }, t('sdrAuto'))); for (const x of sd.gains || []) g.append(h('option', { value: Math.round(x * 10) }, x.toFixed(1) + ' dB')); }
  if (document.activeElement !== g) g.value = String(sd.gain);
  $('#sdrDs').textContent = (sd.direct ? ' Direct Sampling' : '') + (sd.link !== 'connected' ? ' · ' + (sd.error || sd.link) : '');
  g.disabled = !isCtl();
}
// Wasserfall-Einstellungen je Benutzer und Radio auf dem Gateway. Ohne gespeicherte Werte gelten die bisherigen dieses Browsers.
const WFL0 = { ...WFL };
function wfSave() { const id = S.radioId, body = { ...WFL }; if (!id) return; clearTimeout(S.wfSaveT); S.wfSaveT = setTimeout(() => api('/api/me/waterfall?radio=' + encodeURIComponent(id), { method: 'PUT', body }).catch(e => toast(e.message, 'error')), 400); }
async function wfLoad() {
  const id = S.radioId; if (!id) return; let w = null;
  try { w = (await api('/api/me/waterfall?radio=' + encodeURIComponent(id))).wf; } catch {}
  if (id !== S.radioId) return;
  Object.assign(WFL, w || WFL0); wfShow(); panSend(); S.binsAvg = null; WF.dirty = true;
}
// Spektrum und Wasserfall nur anfordern, solange man sie sieht, und im eigenen Tempo
let panSent = '';
function panSend() {
  if (!S.wsOk || !S.radioId) return;
  const on = document.visibilityState === 'visible' && S.view === 'main' && !Layout.hidden('spec'), k = on + '|' + WFL.tempo;
  if (k !== panSent) { panSent = k; wsSend({ t: 'pan', on, tempo: WFL.tempo }); }
}
document.addEventListener('visibilitychange', panSend); setInterval(panSend, 500);
function wfShow() {
  const el = $('#wfFloor'); el.min = 0; el.max = WFL.auto ? 100 : 125; el.value = WFL.auto ? WFL.off : WFL.black; el.title = WFL.auto ? 'Auto Black: Versatz (50 = neutral)' : 'Black Level';
  $('#wfRange').min = 0; $('#wfRange').max = 100; $('#wfRange').value = WFL.gain; $('#wfAuto').checked = WFL.auto; $('#wfTempo').value = WFL.tempo; $('#specAvg').value = WFL.avg;
}
function initWfCtl() {
  $('#sdrGain').onchange = (e) => radioCmd({ cmd: 'sdr', gain: +e.target.value });
  wfShow();
  $('#wfAuto').onchange = (e) => { WFL.auto = e.target.checked; wfShow(); wfSave(); WF.dirty = true; };
  $('#wfTempo').onchange = (e) => { WFL.tempo = +e.target.value; wfSave(); panSend(); };
  $('#specAvg').onchange = (e) => { WFL.avg = +e.target.value; wfSave(); S.binsAvg = null; };
  $('#wfBtn').onclick = () => $('#wfCtl').classList.toggle('hidden');
  $('#wfFloor').oninput = (e) => { if (WFL.auto) WFL.off = +e.target.value; else WFL.black = +e.target.value; wfSave(); WF.dirty = true; };
  $('#wfRange').oninput = (e) => { WFL.gain = +e.target.value; wfSave(); WF.dirty = true; };
}
// ===== Wasserfall nach AetherSDR (SpectrumWidget::updateWaterfallRow, WaterfallLevelMap::level) =====
// Jede Zeile wird mit ihrer eigenen Frequenzlage im Verlauf gespeichert. Für jeden Bildpunkt wird aus Mitte/Breite
// des Panadapters die Frequenz bestimmt und der passende Bin der Zeile linear interpoliert. Ändert sich die Lage
// (Zoom, Verschieben), die Fenstergröße oder eine Einstellung, wird das Bild aus dem Verlauf neu gezeichnet.
// Zeilenarten: 't' = Flex-Wasserfallzeile (int16, Einheit/128, KW-Rauschen ~96–120), 'd' = 8-Bit-Spektrum über min..max dBm.
function wfGeom() {
  if (S.radio.caps.pan && S.radio.pan && S.radio.pan.center && S.radio.pan.bandwidth) return { center: S.radio.pan.center, bw: S.radio.pan.bandwidth };
  const m = panMeta(); return { center: m.center, bw: m.bandwidth };
}
function wfCanvas() {
  const c = $('#wf'), dpr = devicePixelRatio || 1;
  const w = Math.max(64, Math.round(c.clientWidth * dpr)), hh = Math.max(16, Math.round(c.clientHeight * dpr));
  if (c.width !== w || c.height !== hh) { c.width = w; c.height = hh; WF.img = null; WF.dirty = true; }
  return c;
}
const gainRange = (gain) => Math.max(1, 120 - gain * 0.91);
// Schwarzpunkt und Bereich je Zeilenart (WaterfallLevelMap::level, client-seitiges Auto Black)
function wfParams(kind) {
  const range = gainRange(WFL.gain);
  if (WFL.auto) { const thr = kind === 't' ? WF.thrT : (WF.thrD ?? -120); return { black: thr + (50 - WFL.off) * 0.5, range }; }
  return { black: (kind === 't' ? 160 : -60) - WFL.black, range };
}
// Wert eines Bins in der Einheit der Zeile (Flex: /128, Spektrum: dBm)
function wfVal(r, i) { return r.kind === 't' ? r.data[i] / 128 : r.min + r.data[i] / 255 * (r.max - r.min); }
function wfPaintRow(px, W, r, g) {
  const p = wfParams(r.kind), n = r.data.length, start = g.center - g.bw / 2;
  for (let x = 0; x < W; x++) {
    const freq = start + (x / W) * g.bw, binF = (freq - r.lo) / r.binBw, bi = Math.floor(binF);
    let R = 0, G = 0, B = 0;
    if (bi >= 0 && bi < n) {
      const v0 = wfVal(r, bi), v1 = bi + 1 < n ? wfVal(r, bi + 1) : v0, v = v0 + (binF - bi) * (v1 - v0);
      const lv = (v - p.black) / p.range, q = lv <= 0 ? 0 : lv >= 1 ? 255 : Math.round(lv * 255);
      R = LUT[q * 3]; G = LUT[q * 3 + 1]; B = LUT[q * 3 + 2];
    }
    const o = x * 4; px[o] = R; px[o + 1] = G; px[o + 2] = B; px[o + 3] = 255;
  }
}
function wfRebuild(c, g) {
  const ctx = c.getContext('2d'), W = c.width, H = c.height;
  const img = ctx.createImageData(W, H);
  const rowBuf = new Uint8ClampedArray(W * 4);
  for (let y = 0; y < H && y < WF.hist.length; y++) { wfPaintRow(rowBuf, W, WF.hist[y], g); img.data.set(rowBuf, y * W * 4); }
  ctx.putImageData(img, 0, 0);
  WF.geom = g; WF.dirty = false;
}
// Auto Black (AetherSDR): Mittelwert der Bins unter dem Zeilen-Mittelwert (jeder 8. Bin), geglättet 0,95/0,05; beim Senden eingefroren
function wfTrackBlack(r) {
  if (!WFL.auto || S.radio.tx) return;
  let sum = 0, cnt = 0; for (let i = 0; i < r.data.length; i += 8) { sum += wfVal(r, i); cnt++; }
  if (!cnt) return; const mean = sum / cnt; let ns = 0, nc = 0;
  for (let i = 0; i < r.data.length; i += 8) { const v = wfVal(r, i); if (v <= mean) { ns += v; nc++; } }
  const floor = nc ? ns / nc : mean;
  if (r.kind === 't') WF.thrT = 0.95 * WF.thrT + 0.05 * floor; else WF.thrD = WF.thrD == null ? floor : 0.95 * WF.thrD + 0.05 * floor;
}
function wfPush(r) {
  // nach dem Senden 400 ms keine Zeilen (AGC des Empfängers, wie AetherSDR kPostTxAgcSettleMs)
  if (S.radio.tx) { WF.txEnd = 0; } else if (WF.txEnd === 0) WF.txEnd = performance.now();
  if (WF.txEnd && performance.now() - WF.txEnd < 400) return;
  wfTrackBlack(r);
  const c = wfCanvas(), g = wfGeom(), H = c.height, W = c.width;
  WF.hist.unshift(r); if (WF.hist.length > H) WF.hist.length = H;
  if (WF.dirty || !WF.geom || WF.geom.center !== g.center || WF.geom.bw !== g.bw) { wfRebuild(c, g); return; }
  const ctx = c.getContext('2d');
  ctx.drawImage(c, 0, 0, W, H - 1, 0, 1, W, H - 1);
  if (!WF.img || WF.img.width !== W) WF.img = ctx.createImageData(W, 1);
  wfPaintRow(WF.img.data, W, r, g); ctx.putImageData(WF.img, 0, 0);
}
// Zeile aus dem Spektrum (SDR-Stick, Audio; Flex nur bis die Wasserfall-Zeilen kommen). Tempo: höchstens eine Zeile je Intervall.
function wfLine(data) {
  if (!data || !data.length || S.wfTiles) return;
  const now = performance.now(); if (now - (WF.lastD || 0) < WFL.tempo * 0.7) return; WF.lastD = now;
  const m = panMeta();
  wfPush({ kind: 'd', data: Uint8Array.from(data), lo: m.center - m.bandwidth / 2, binBw: m.bandwidth / data.length, min: m.minDbm, max: m.maxDbm });
}
// Wasserfall-Zeile des Flex (Typ 6)
function wfTileRow(row, lo, binBw) { S.wfTiles = true; wfPush({ kind: 't', data: row, lo, binBw }); }
// Neu zeichnen, wenn sich Lage/Größe/Einstellungen geändert haben, auch ohne neue Zeile
function wfCheck() { const c = $('#wf'); if (!c || !WF.hist.length) return; const cc = wfCanvas(), g = wfGeom(); if (WF.dirty || !WF.geom || WF.geom.center !== g.center || WF.geom.bw !== g.bw) wfRebuild(cc, g); }

// Spektrum-Mittelung (aus / leicht / stark)
function avgBins(b, meta) {
  const a = WFL.avg === 2 ? 0.25 : WFL.avg === 1 ? 0.5 : 1;
  const key = meta ? meta.center + '|' + meta.bandwidth : '';
  if (a >= 1 || !S.binsAvg || S.binsAvg.length !== b.length || S.binsAvgKey !== key) { S.binsAvg = Float32Array.from(b); S.binsAvgKey = key; return b; }
  const o = new Uint8Array(b.length), s = S.binsAvg;
  for (let i = 0; i < b.length; i++) { s[i] += (b[i] - s[i]) * a; o[i] = s[i]; }
  return o;
}

let lastAudioFft = 0;
function frame(ts) {
  requestAnimationFrame(frame);
  if (S.view !== 'main') return;
  drawSmeter();
  if (Layout.hidden('spec')) return;
  if (!S.radio.caps.pan && Audio_.analyser && ts - lastAudioFft > 66) { lastAudioFft = ts; S.audioBins = audioBins(); if (S.audioBins) { wfLine(S.audioBins); S.newFrame = true; } }
  if (S.newFrame) { S.newFrame = false; if (S.radio.caps.pan && S.binsRaw) wfLine(S.binsRaw); resizeCanvases(); drawPan(); }
  wfCheck();
}
requestAnimationFrame(frame);

// Zero-Beat: im Umkreis von ±150 Hz (mind. 3 Punkte) die stärkste Stelle suchen und fein interpolieren
function zeroBeat(f) {
  const m = panMeta(), bins = S.bins; if (!bins || !bins.length || m.audio) return null;
  const n = bins.length, hzPerBin = m.bandwidth / n, f0 = m.center - m.bandwidth / 2;
  const c = Math.round((f - f0) / hzPerBin - 0.5), w = Math.max(3, Math.round(150 / hzPerBin));
  let best = -1, bi = -1; for (let i = Math.max(1, c - w); i <= Math.min(n - 2, c + w); i++) if (bins[i] > best) { best = bins[i]; bi = i; }
  if (bi < 0) return null;
  // Spitze muss sich vom Umfeld abheben, sonst normal abstimmen
  let sum = 0, k = 0; for (let i = Math.max(0, c - 3 * w); i <= Math.min(n - 1, c + 3 * w); i++) { sum += bins[i]; k++; }
  if (best < sum / k + 20) return null;
  const y0 = bins[bi - 1], y1 = bins[bi], y2 = bins[bi + 1], d = y0 - 2 * y1 + y2;
  const off = d ? 0.5 * (y0 - y2) / d : 0;
  return Math.round(f0 + (bi + 0.5 + off) * hzPerBin);
}
// Interaktion Panadapter/Wasserfall
function initSpectrum() {
  const pts = new Map(); let drag = null;
  const fAt = (el, clientX) => { const r = el.getBoundingClientRect(), m = panMeta(); return m.center - m.bandwidth / 2 + (clientX - r.left) / r.width * m.bandwidth; };
  for (const el of [$('#pan'), $('#wf')]) {
    el.addEventListener('pointerdown', (e) => {
      if (!S.radio.caps.pan) return;
      el.setPointerCapture(e.pointerId); pts.set(e.pointerId, e.clientX);
      const m = panMeta(); const a = act(); const r = el.getBoundingClientRect();
      if (pts.size === 2) { const xs = [...pts.values()]; drag = { pinch: true, d0: Math.abs(xs[0] - xs[1]), bw0: m.bandwidth }; return; }
      const nearSlice = a && Math.abs((a.freq - (m.center - m.bandwidth / 2)) / m.bandwidth * r.width - (e.clientX - r.left)) < 10;
      drag = { x0: e.clientX, c0: m.center, moved: false, slice: nearSlice && el.id === 'pan', el };
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag || !pts.has(e.pointerId)) return; pts.set(e.pointerId, e.clientX);
      const r = el.getBoundingClientRect(), m = panMeta();
      if (drag.pinch && pts.size === 2) { const xs = [...pts.values()]; const d = Math.abs(xs[0] - xs[1]); if (d > 20) { drag.bw = Math.max(5000, Math.min(14e6, drag.bw0 * drag.d0 / d)); throttle('zoom', () => radioCmd({ cmd: 'pan', bandwidth: drag.bw })); } return; }
      if (Math.abs(e.clientX - drag.x0) > 5) drag.moved = true;
      if (!drag.moved) return;
      if (drag.slice) throttle('tune', () => radioCmd({ cmd: 'tune', hz: snap(fAt(el, e.clientX)) }), 60);
      else { const c = drag.c0 - (e.clientX - drag.x0) / r.width * m.bandwidth; throttle('pan', () => radioCmd({ cmd: 'pan', center: c }), 100); }
    });
    const end = (e) => {
      if (!pts.has(e.pointerId)) return; pts.delete(e.pointerId);
      if (drag && !drag.pinch && !drag.moved && pts.size === 0) {
        let f = fAt(el, e.clientX); const r = el.getBoundingClientRect(), m = panMeta();
        const sp = S.spots.find(s => Math.abs((s.freq - f) / m.bandwidth * r.width) < 5);
        if (sp && el.id === 'pan') gotoSpot(sp);
        else { const a = act(); const z = a && /CW/.test(a.mode) ? zeroBeat(f) : null; radioCmd({ cmd: 'tune', hz: z || snap(f) }); }
      }
      if (pts.size === 0) drag = null;
    };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    el.addEventListener('wheel', (e) => {
      e.preventDefault(); if (!isCtl()) return;
      if (e.ctrlKey && S.radio.caps.pan) { const m = panMeta(); radioCmd({ cmd: 'pan', bandwidth: Math.max(5000, Math.min(14e6, m.bandwidth * (e.deltaY > 0 ? 1.25 : 0.8))) }); return; }
      tuneSteps(e.deltaY > 0 ? -1 : 1);
    }, { passive: false });
  }
  // Zoom: Breite halbieren/verdoppeln innerhalb der Grenzen, die das Radio meldet (Flex: min_bw/max_bw); Zoom + zentriert auf den aktiven Slice
  const zoomLim = () => { const p = S.radio.pan || {}; return [p.minBw || 5000, p.maxBw || 14e6]; };
  $('#zoomIn').onclick = () => { const g = wfGeom(), a = act(), [lo] = zoomLim(); radioCmd({ cmd: 'pan', bandwidth: Math.max(lo, g.bw / 2), center: a ? a.freq : g.center }); };
  $('#zoomOut').onclick = () => { const g = wfGeom(), [, hi] = zoomLim(); radioCmd({ cmd: 'pan', bandwidth: Math.min(hi, g.bw * 2) }); };
}
const thr = {};
function throttle(k, fn, ms) { const now = performance.now(); if (!thr[k] || now - thr[k] > (ms || 80)) { thr[k] = now; fn(); } }
function snap(f) { const a = act(); const s = a && /CW/.test(a.mode) ? 10 : 100; return Math.round(f / s) * s; }
function tuneSteps(n) { const a = act(); if (!a) return; const f = Math.round((a.freq + n * S.step) / S.step) * S.step; a.freq = f; $('#freq').textContent = fmtFreq(f); throttle('tune', () => radioCmd({ cmd: 'tune', hz: f }), 40); clearTimeout(S.tuneT); S.tuneT = setTimeout(() => radioCmd({ cmd: 'tune', hz: f }), 120); }

// VFO-Bedienung
function initVfo() {
  const steps = [1, 10, 50, 100, 500, 1000, 2500, 5000, 10000];
  const sel = $('#stepSel'); for (const s of steps) sel.append(h('option', { value: s }, s >= 1000 ? s / 1000 + ' kHz' : s + ' Hz')); sel.value = S.step;
  sel.onchange = () => { S.step = +sel.value; localStorage.setItem('mlr_step', S.step); renderStInfo(); };
  vfoInput($('#freq'), tuneSteps, () => (act() || {}).freq, 'tune');
  vfoInput($('#freqB'), tuneStepsB, hzB, 'tuneB');
  $('#splitBtn').onclick = () => radioCmd({ cmd: 'split', on: !S.radio.split });
  $('#swapBtn').onclick = () => radioCmd({ cmd: 'swapAB' });
}
function tuneStepsB(n) {
  const f0 = hzB(); if (!f0) return; const f = Math.round((f0 + n * S.step) / S.step) * S.step, r = S.radio;
  if (r.split && r.splitIdx != null) r.slices.find(s => s.idx === r.splitIdx).freq = f; else r.freqB = f;
  renderVfoB(); throttle('tuneB', () => radioCmd({ cmd: 'tuneB', hz: f }), 40); clearTimeout(S.tuneTB); S.tuneTB = setTimeout(() => radioCmd({ cmd: 'tuneB', hz: f }), 120);
}
// Mausrad, Wischen und Klick (Eingabe) auf einer Frequenzanzeige
function vfoInput(fr, steps, get, cmd) {
  let d = null;
  fr.addEventListener('wheel', (e) => { e.preventDefault(); if (isCtl()) steps(e.deltaY > 0 ? -1 : 1); }, { passive: false });
  fr.addEventListener('pointerdown', (e) => { fr.setPointerCapture(e.pointerId); d = { x: e.clientX, acc: 0, moved: false }; });
  fr.addEventListener('pointermove', (e) => { if (!d) return; const dx = e.clientX - d.x; if (Math.abs(dx) > 4) d.moved = true; const st = Math.trunc(dx / 8); if (st && isCtl()) { steps(-st); d.x += st * 8; } });
  fr.addEventListener('pointerup', () => {
    const f = get();
    if (d && !d.moved && isCtl() && (f || cmd === 'tune')) { const v = prompt(t('freqPrompt'), f ? (f / 1000).toFixed(3) : ''); if (v) { const k = parseFloat(v.replace(',', '.')); if (k > 100) radioCmd({ cmd, hz: Math.round(k * 1000) }); } }
    d = null;
  });
}

// ---------------- Audio ----------------
// Wiedergabe ohne AudioWorklet (unverschlüsseltes http:// im LAN): gleicher Jitterpuffer im Hauptthread
class JsPlayer {
  constructor(rate) { this.out = rate; this.q = []; this.cur = null; this.pos = 0; this.buffered = 0; this.playing = false; this.setRate(12000); }
  setRate(r) { if (r === this.rate) return; this.flush(); this.rate = r; this.ratio = r / this.out; this.target = 0.15 * r; this.rs = new MLResampler(r, this.out); this.frac = 0; }
  push(f) { this.q.push(f); this.buffered += f.length; if (this.buffered > this.target * 3 + this.rate / 2) while (this.buffered > this.target * 1.3 && this.q.length > 1) this.buffered -= this.q.shift().length; }
  flush() { this.q = []; this.cur = null; this.buffered = 0; this.playing = false; }
  next() { if (this.cur && this.pos < this.cur.length) return this.cur[this.pos++]; this.cur = this.q.shift(); this.pos = 0; if (!this.cur) return null; this.buffered -= this.cur.length; return this.cur[this.pos++]; }
  fill(outL, outR) {
    if (!this.playing && this.buffered >= this.target) this.playing = true;
    for (let i = 0; i < outL.length; i++) {
      if (!this.playing) { outL[i] = 0; continue; }
      this.frac += this.ratio;
      while (this.frac >= 1) { this.frac -= 1; const s = this.next(); if (s === null) { this.playing = false; break; } this.rs.push(s); }
      outL[i] = this.playing ? this.rs.get(this.frac) : 0;
    }
    if (outR) outR.set(outL);
    S.playBuf = this.buffered / this.rate * 1000;
  }
}

// Opus-Empfang über den Decoder des Browsers. Ohne ihn (ältere Browser, http mit IP-Adresse) oder nach einem Fehler bleibt es bei ADPCM.
const OpusRx = {
  ok: false, dec: null, ts: 0,
  async probe() {
    if (this.ok || this.bad || !window.AudioDecoder) return;
    try { this.ok = !!(await AudioDecoder.isConfigSupported(this.cfg)).supported; } catch { this.ok = false; }
  },
  cfg: { codec: 'opus', sampleRate: 48000, numberOfChannels: 1 },
  open() {
    this.dec = new AudioDecoder({ output: (a) => this.got(a), error: (e) => this.fail(e) }); this.dec.configure(this.cfg); this.ts = 0;
  },
  push(b) {
    try { if (!this.dec) this.open(); this.dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: this.ts, data: b.subarray(3) })); this.ts += 20000; }
    catch (e) { this.fail(e); }
  },
  got(a) {
    try {
      const n = a.numberOfFrames, r = a.sampleRate; let f = new Float32Array(n);
      if (/^f32/.test(a.format)) { const c = a.format === 'f32' ? a.numberOfChannels : 1, t = c > 1 ? new Float32Array(n * c) : f; a.copyTo(t, { planeIndex: 0 }); if (c > 1) for (let i = 0; i < n; i++) f[i] = t[i * c]; }
      else if (/^s16/.test(a.format)) { const c = a.format === 's16' ? a.numberOfChannels : 1, t = new Int16Array(n * c); a.copyTo(t, { planeIndex: 0 }); for (let i = 0; i < n; i++) f[i] = t[i * c] / 32768; }
      else throw new Error('Format ' + a.format);
      if (Audio_.on && Audio_.feed) { Audio_.setRate(r); Audio_.feed(f); }
    } catch (e) { this.fail(e); } finally { a.close(); }
  },
  close() { const d = this.dec; this.dec = null; if (d && d.state !== 'closed') try { d.close(); } catch {} },
  fail(e) { if (this.bad) return; console.warn('Opus: ' + (e && e.message || e)); this.bad = true; this.ok = false; this.close(); if (Audio_.on) Audio_.tell(); }
};

const Audio_ = {
  on: false, ctx: null, node: null, gain: null, analyser: null, micNode: null, micStream: null, enc: null, js: null,
  async start() {
    if (!this.ctx) {
      // AudioContext im Klick anlegen und sofort fortsetzen (iOS/Safari verlangen das innerhalb der Geste)
      this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
      setAudioSession(canTx() ? 'play-and-record' : 'playback'); // iOS: Stummschalter ignorieren; mit Sendeberechtigung auch Aufnahme erlauben
      const resumed = this.ctx.resume();
      this.gain = this.ctx.createGain(); this.analyser = this.ctx.createAnalyser(); this.analyser.fftSize = 4096; this.analyser.smoothingTimeConstant = 0.5; this.analyser.minDecibels = -105; this.analyser.maxDecibels = -25;
      let src;
      if (this.ctx.audioWorklet && window.isSecureContext) {
        await this.ctx.audioWorklet.addModule('/resample.js'); await this.ctx.audioWorklet.addModule('/level.js'); await this.ctx.audioWorklet.addModule('/worklet.js');
        this.node = new AudioWorkletNode(this.ctx, 'mlr-player', { outputChannelCount: [2] });
        this.node.port.onmessage = (e) => { S.playBuf = e.data.buffered; };
        this.feed = (f) => this.node.port.postMessage(f); this.flushPlayer = () => this.node.port.postMessage({ flush: true }); this.rateTo = (r) => this.node.port.postMessage({ rate: r });
        src = this.node;
      } else {
        this.js = new JsPlayer(this.ctx.sampleRate);
        const sp = this.ctx.createScriptProcessor(2048, 1, 2);
        sp.onaudioprocess = (e) => this.js.fill(e.outputBuffer.getChannelData(0), e.outputBuffer.getChannelData(1));
        this.node = sp; this.feed = (f) => this.js.push(f); this.flushPlayer = () => this.js.flush(); this.rateTo = (r) => this.js.setRate(r);
        src = sp;
      }
      src.connect(this.analyser); src.connect(this.gain); this.gain.connect(this.ctx.destination);
      this.setVol();
      await resumed;
    }
    await this.ctx.resume(); await OpusRx.probe(); this.on = true; this.tell();
    if ('mediaSession' in navigator) { try { navigator.mediaSession.metadata = new MediaMetadata({ title: 'ML-Remote ' + (S.stationCfg.callsign || '') }); navigator.mediaSession.setActionHandler('pause', () => this.stop()); navigator.mediaSession.setActionHandler('play', () => this.start()); } catch {} }
    renderListen();
  },
  stop() { this.on = false; wsSend({ t: 'audio', on: false }); OpusRx.close(); this.flushPlayer && this.flushPlayer(); renderListen(); },
  tell() { wsSend({ t: 'audio', on: true, opus: OpusRx.ok }); },
  setRate(r) { if (r !== this.rate) { this.rate = r; this.rateTo(r); } },
  // Typ 1 = ADPCM, Typ 9 = Opus
  push(b) { if (!this.on || !this.feed) return; if (b[0] === 9) return OpusRx.push(b); this.setRate(12000); this.feed(ADPCM.decode(b, 3)); },
  setVol() { if (this.gain) this.gain.gain.value = PTT.active || this.ext || this.rec ? 0 : (+$('#volSl').value / 100) ** 1.6; },
  async startMic() {
    if (this.micNode) return true;
    if (!window.isSecureContext || !navigator.mediaDevices) { toast(t('micNeedsHttps'), 'error'); return false; }
    if (!this.ctx) await this.start();
    try { this.micStream = await getMic(); }
    catch (e) { micError(e); return false; }
    micOk(this.micStream);
    const src = this.ctx.createMediaStreamSource(this.micStream);
    this.micNode = new AudioWorkletNode(this.ctx, 'mlr-mic'); this.enc = new ADPCM.Encoder();
    this.act = false; this.micNode.port.postMessage({ agc: Math.max(0.1, Math.min(100, +localStorage.getItem('mlr_micGain') || 1)) });
    this.micNode.port.onmessage = (e) => {
      // Die Automatik regelt nur beim Senden und Aufnehmen; die gefundene Verstärkung merkt sich der Browser für das nächste Mal
      const act = !!(this.rec || this.ext || PTT.active); if (act !== this.act) { this.act = act; this.micNode.port.postMessage({ active: act }); if (!act && this.micAuto()) try { localStorage.setItem('mlr_micGain', e.data.gain.toFixed(3)); } catch {} }
      $('#micLvl').style.width = Math.min(100, e.data.peak * 100) + '%';
      if (this.rec) { $('#vmLvl').style.width = Math.min(100, e.data.peak * 100) + '%'; this.rec(this.enc.encode(e.data.pcm, 0)); return; }
      if (!PTT.active && !this.ext) return;
      const b = this.enc.encode(e.data.pcm, 1); b[0] = 3; if (S.ws && S.ws.readyState === 1) S.ws.send(b);
    };
    src.connect(this.micNode); this.setMicGain();
    return true;
  },
  async extMic(on) {
    this.ext = !!on; if (on && !PTT.active) this.enc = new ADPCM.Encoder(); this.setVol();
    if (on && !this.micNode && !await this.startMic()) { this.ext = false; this.setVol(); }
  },
  // Sprachverstärkung in dB, je Browser gemerkt
  micBoost() { const v = localStorage.getItem('mlr_micBoost'), n = v === null ? 10 : +v; return Number.isFinite(n) ? Math.max(0, Math.min(20, n)) : 10; },
  micAuto() { return localStorage.getItem('mlr_micAuto') !== '0'; },
  // Höchstwert der Sprache = Höhe des Prüftons (Sendepegel im FT8-Fenster)
  setMicGain() {
    const max = RD.on() ? 0.7 : Math.max(0.05, Math.min(1, ((FT.st && FT.st.level) || 60) / 100)), auto = this.micAuto(), db = +$('#micSl').value, boost = this.micBoost(), rade = RD.on();   // RADE: fester Pegel zum Sprachcodec, ohne Sprachverstärkung
    $('#micBoost').value = boost; $('#micBoostV').textContent = rade ? '–' : boost + ' dB'; $('#micBoost').disabled = rade;
    $('#micAuto').checked = auto; $('#micSl').disabled = auto; $$('.micbar b').forEach(b => { b.style.left = max * 100 + '%'; });
    if (this.micNode) this.micNode.port.postMessage({ gain: db <= -20 ? 0 : 10 ** (db / 20), boost: rade ? 1 : 10 ** (boost / 20), auto, max });
  }
};
function renderListen() { const b = $('#listenBtn'); b.classList.toggle('primary', !Audio_.on); b.textContent = Audio_.on ? '🔊 ' + t('mute') : t('listen'); }
setInterval(() => { $('#delay').textContent = Audio_.on ? `Δ ${Math.round(S.rtt / 2 + S.playBuf)} ms` : ''; }, 1000);

// ---------------- Mikrofon: Anfrage, Fehlergrund, Hinweise ----------------
// iOS/Safari: Audio-Modus der Seite. 'playback' verbietet die Aufnahme, 'play-and-record' erlaubt Wiedergabe und Mikrofon.
function setAudioSession(type) { try { if (navigator.audioSession && navigator.audioSession.type !== type) navigator.audioSession.type = type; } catch {} }
function canTx() { return !!(S.me && S.me.tx) && rank() >= 1; }
async function getMic() {
  setAudioSession('play-and-record');
  try { return await getMic2(); }
  catch (e) {
    // Modus noch nicht übernommen (z. B. Wiedergabe lief schon) – umstellen und sofort noch einmal versuchen
    if (e && e.name === 'InvalidStateError') { setAudioSession('play-and-record'); await new Promise(r => setTimeout(r, 300)); return await getMic2(); }
    throw e;
  }
}
async function getMic2() {
  const want = { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } };
  try { return await navigator.mediaDevices.getUserMedia(want); }
  catch (e) {
    // manche Geräte/Browser lehnen die genauen Vorgaben ab – dann ohne Vorgaben noch einmal
    if (e && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError' || e.name === 'TypeError')) return await navigator.mediaDevices.getUserMedia({ audio: true });
    throw e;
  }
}
function clientEnv() {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return { ios, android: /Android/.test(ua), mac: !ios && /Mac/.test(ua), win: /Windows/.test(ua),
    browser: /Edg\//.test(ua) ? 'edge' : /Firefox\//.test(ua) ? 'firefox' : /Chrome\//.test(ua) && !/Edg\//.test(ua) ? 'chrome' : /Safari\//.test(ua) ? 'safari' : 'other' };
}
async function micError(e) {
  const name = (e && e.name) || 'Error', env = clientEnv();
  let perm = '';
  try { perm = (await navigator.permissions.query({ name: 'microphone' })).state; } catch {}
  let kind;
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') kind = perm === 'denied' ? 'site' : 'system';
  else if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') kind = 'none';
  else if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') kind = 'busy';
  else if (name === 'InvalidStateError') kind = 'session';
  else kind = 'other';
  const steps = [];
  if (kind === 'site' || kind === 'system') {
    if (env.ios) steps.push(t('micFixIos'));
    else if (env.browser === 'safari') steps.push(t('micFixSafari'));
    else if (env.browser === 'firefox') steps.push(t('micFixFirefox'));
    else steps.push(t('micFixChrome'));
    if (kind === 'system' || perm !== 'denied') { if (env.win) steps.push(t('micFixWin')); else if (env.mac) steps.push(t('micFixMac')); else if (env.android) steps.push(t('micFixAndroid')); }
    if (window.top !== window) steps.push(t('micFixFrame'));
  } else if (kind === 'none') steps.push(t('micFixNone'));
  else if (kind === 'busy') steps.push(t('micFixBusy'));
  else if (kind === 'session') steps.push(t('micFixSession'));
  const msg = t('micErr_' + kind);
  toast(msg, 'error');
  const box = $('#micInfo'); box.className = 'micinfo bad';
  box.innerHTML = '';
  box.append(h('b', {}, msg), h('ul', {}, ...steps.map(x => h('li', {}, x))), h('div', { class: 'small muted' }, `${t('micDetail')}: ${name}${e && e.message ? ' – ' + e.message : ''}${perm ? ' · permission=' + perm : ''}`));
}
function micOk(stream) {
  const tr = stream.getAudioTracks()[0]; const box = $('#micInfo');
  box.className = 'micinfo ok'; box.textContent = '✓ ' + t('micReady') + (tr && tr.label ? ': ' + tr.label : '');
}
async function micTest() {
  if (!window.isSecureContext || !navigator.mediaDevices) { toast(t('micNeedsHttps'), 'error'); return; }
  if (await Audio_.startMic()) toast(t('micSpeak'));
}
// Beim Öffnen des Reiters „Senden“ das Mikrofon schon holen (Klick = Nutzergeste), damit PTT nicht erst fragen muss
async function micPrefetch(gesture) {
  if (Audio_.micNode || !window.isSecureContext || !navigator.mediaDevices || rank() < 1 || !(S.me && S.me.tx)) return;
  let perm = 'prompt'; try { perm = (await navigator.permissions.query({ name: 'microphone' })).state; } catch {}
  if (perm === 'granted' || (gesture && perm === 'prompt')) Audio_.startMic();
}

// ---------------- PTT ----------------
const PTT_SPACE = { code: 'Space', label: '', free: false };
// Zeitgeber in einem eigenen Thread (public/pttworker.js): Lebenszeichen, Nachlauf und Fußschalter laufen auch im Hintergrund weiter
const PTT_TAIL = 80;   // ms, die nach dem Loslassen noch gesendet wird, damit das Wortende mitkommt
const PttClock = {
  w: null, id: 0, cb: null, iv: null,
  init() {
    if (this.w || this.failed) return;
    try { this.w = new Worker('pttworker.js'); } catch { this.failed = true; return; }
    this.w.onmessage = (e) => { const d = e.data; if (d.beat) { if (PTT.active) PTT.beat(); } else if (d.after) { if (d.after === this.id && this.cb) { const f = this.cb; this.cb = null; f(); } } else if (d.foot) Foot.on(d); };
    this.w.onerror = () => { this.w = null; this.failed = true; PTT.up(true); Foot.on({ foot: 'state', state: 'unsupported' }); };
  },
  beat(ms) { if (this.w) return this.w.postMessage({ beat: ms }); clearInterval(this.iv); if (ms) this.iv = setInterval(() => PTT.beat(), ms); },
  after(ms, f) { this.cb = f; const id = ++this.id; if (this.w) this.w.postMessage({ after: ms, id }); else setTimeout(() => { if (id === this.id && this.cb) { this.cb = null; f(); } }, ms); },
  cancel() { this.id++; this.cb = null; }
};
// Fußschalter an einem USB-Seriell-Adapter: Kontakt zwischen RTS (Stift 7) und CTS (Stift 8). An/aus je Benutzer, COM-Port je Browser.
const Foot = {
  use: false, state: 'off', down: false,
  ok() { return window.isSecureContext && 'serial' in navigator; },
  apply() { if (!this.use) { if (PttClock.w) PttClock.w.postMessage({ foot: 'off' }); this.show(); return; } if (this.ok() && PttClock.w) PttClock.w.postMessage({ foot: 'on' }); else this.state = 'unsupported'; this.show(); },
  on(d) {
    if (d.foot === 'state') this.state = d.state;
    else if (d.foot === 'down') { this.down = true; Held.add('foot'); if (!$('#pttDlg').open) PTT.footDown(); }   // im Einstellfenster nur Anzeige
    else { this.down = false; Held.delete('foot'); if (!Held.size) PTT.footUp(d.lost); }
    this.show();
  },
  async choose() {
    if (!this.ok()) return;
    let p; try { p = await navigator.serial.requestPort(); } catch (e) { if (e.name !== 'NotFoundError') toast(e.message, 'error'); return; }
    if (isFcPort(p)) return toast(t('footIsFc'), 'warn');
    for (const q of await navigator.serial.getPorts()) if (q !== p && !isFcPort(q) && q.forget) { try { await q.forget(); } catch {} }   // nur ein Port, sonst wäre die Wahl nicht eindeutig
    if (PttClock.w) PttClock.w.postMessage({ foot: 'reopen' });
  },
  text() { return this.down ? t('footDown') : t({ ready: 'footReady', closed: 'footClosed', busy: 'footBusy', unsupported: 'footUnsup' }[this.state] || 'footNoPort'); },
  show() {
    const cls = this.down ? 'down' : this.state === 'ready' ? 'ok' : 'warn';
    const a = $('#footSt'); a.classList.toggle('hidden', !this.use); a.className = 'footst small ' + cls + (this.use ? '' : ' hidden'); a.textContent = '👣 ' + this.text();
    $('#footUse').checked = this.use; $('#footBox').classList.toggle('hidden', !this.use); $('#footPort').disabled = !this.ok();
    const b = $('#footDlgSt'); b.className = 'ptthint ' + (this.down || this.state === 'ready' ? 'ok' : 'warn'); b.textContent = this.text();
  }
};
const PTT = {
  active: false, held: false, lock: false, key: PTT_SPACE, latched: false, foot: false, tail: false, seen: false, since: 0,
  async down(foot) {
    if (Audio_.rec) return; if (this.held) return; this.held = true;
    if (this.active && this.tail) { this.tail = false; PttClock.cancel(); this.foot = !!foot; this.latched = this.lock && !foot; this.label(); return; }   // im Nachlauf wieder gedrückt: weitersenden
    if (!isCtl()) { toast(t('noControl'), 'warn'); return; }
    if (!await Audio_.startMic()) { this.held = false; return; }
    if (!this.held || this.active) return; // während Mikrofon-Abfrage losgelassen
    this.active = true; this.tail = false; this.foot = !!foot; this.latched = this.lock && !foot; this.seen = false; this.since = Date.now(); Audio_.setVol(); Audio_.enc = new ADPCM.Encoder();
    wsSend({ t: 'ptt', on: true }); PttClock.beat(300);
    $$('.ptt').forEach(b => b.classList.add('active')); this.label();
  },
  // Loslassen: 80 ms Nachlauf. now = sofort aus (Verbindung weg, STOP TX, Fußschalter abgezogen)
  up(now, tail = PTT_TAIL) {
    this.held = false; if (!this.active) return;
    if (!now) { if (!this.tail) { this.tail = true; PttClock.after(tail, () => { if (this.tail) this.up(true); }); } return; }
    PttClock.cancel(); this.tail = false; this.foot = false;
    this.active = false; this.latched = false; PttClock.beat(0); wsSend({ t: 'ptt', on: false }); Audio_.setVol();
    $$('.ptt').forEach(b => b.classList.remove('active')); this.label();
  },
  // Drücken/Loslassen von Knopf oder Taste; mit Lock schaltet jedes Drücken um
  async press() {
    if (this.foot && this.active && !this.tail) return;   // der Fußschalter sendet schon
    if (!this.lock) return this.down();
    if (this.held) return this.up();
    await this.down(); if (!this.active) this.held = false;
  },
  release() {
    if (this.foot || this.lock) return;
    if (Held.size && this.active) { this.foot = true; return; }   // Taste los, Fußschalter/RC-28/CTR2 noch gedrückt: weitersenden
    this.up();
  },
  // Fußschalter: treten = senden, loslassen = Ende, unabhängig von Lock
  footDown() { if (this.active && !this.tail) return; return this.down(true).then(() => { if (!this.active) this.held = false; }); },
  // Die 30 ms Entprellung sind beim Loslassen schon vergangen und zählen zum Nachlauf
  footUp(lost, tail = PTT_TAIL - 30) { if (this.foot) this.up(lost, tail); else if (!this.active) this.held = false; },
  beat() {
    if (!this.latched) return wsSend({ t: 'ptt', on: true, hb: true });
    if (!this.seen && Date.now() - this.since > 3000) return this.up();   // Gateway hat das Senden nicht angenommen
    wsSend({ t: 'ptt', on: true, hb: true, lock: true }); this.label();
  },
  // Beendet das Gateway die Sendung, auch hier beenden (ohne Lock nur bei Zeitlimit, SWR-Schutz und STOP TX)
  onStation() {
    if (!this.active) return;
    if (S.st.txBlock === S.me.name && this.seen) return this.up(true);   // Zeitlimit, SWR-Schutz, STOP TX: erst neu drücken
    const x = S.st.tx, mine = !!x && x.user === S.me.name && x.kind === 'voice';
    if (mine) this.seen = true; else if (this.seen && this.latched) this.up(true);
  },
  label() {
    const s = Math.floor((Date.now() - this.since) / 1000);
    $$('.ptt').forEach(b => { b.textContent = this.latched ? `TX LOCK\n${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : t('ptt'); });
  },
  // ----- Einstellungen je Benutzer (auf dem Gateway gespeichert) -----
  keyLabel() { return this.key.code === 'Space' ? t('kSpace') : this.key.label; },
  show() {
    $$('.pttlock').forEach(b => { b.classList.toggle('on', this.lock); b.setAttribute('aria-pressed', this.lock); b.textContent = (this.lock ? '🔒 ' : '🔓 ') + 'Lock'; });
    $('#pttKeyHint').textContent = this.keyLabel() + ' = PTT'; Foot.show();
  },
  async load() { try { const r = await api('/api/me/ptt'); if (r.ptt) { this.lock = !!r.ptt.lock; this.key = r.ptt.key; Foot.use = !!r.ptt.foot; } } catch {} this.show(); Foot.apply(); },
  save() { this.show(); api('/api/me/ptt', { method: 'PUT', body: { lock: this.lock, key: this.key, foot: Foot.use } }).catch(e => toast(e.message, 'error')); },
  setLock(on) { this.up(); this.lock = on; this.save(); }
};

// ---------------- PTT-Taste anlernen ----------------
const pttCode = (e) => e.code || (e.key && e.key !== 'Unidentified' ? 'key:' + e.key : '');
const PTT_NAMES = { ControlRight: 'kCtrlR', ControlLeft: 'kCtrlL', ShiftLeft: 'kShiftL', ShiftRight: 'kShiftR', AltLeft: 'kAlt', AltRight: 'kAltGr', Pause: 'kPause', ScrollLock: 'kScroll', Insert: 'kIns', PageUp: 'kPgUp', PageDown: 'kPgDn',
  Enter: 'kEnter', Tab: 'kTab', Backspace: 'kBack', Delete: 'kDel', Home: 'kHome', End: 'kEnd', CapsLock: 'kCaps', ArrowUp: 'kUp', ArrowDown: 'kDown', ArrowLeft: 'kLeft', ArrowRight: 'kRight' };
// free = Taste schreibt nichts und wird beim Tippen nicht gebraucht → PTT auch in Textfeldern
function pttKeyInfo(e) {
  const code = pttCode(e), one = (e.key || '').length === 1;
  const num = /^Numpad/.test(code), typed = one || num || e.key === 'Dead' || /^(Key|Digit)/.test(code) || code === 'Space';
  const edit = /^(Shift|Alt|ControlLeft|Meta|OS|Enter|Tab|Arrow|Delete|Backspace|Home|End|CapsLock|NumLock)/.test(code);
  const label = code === 'Space' ? t('kSpace') : PTT_NAMES[code] ? t(PTT_NAMES[code]) : num ? t('kNum') + ' ' + (one ? e.key : code.slice(6)) : one ? e.key.toUpperCase() : code.replace(/^key:/, '');
  return { code, label, free: !typed && !edit, typed };
}
function openPttLearn() {
  PTT.up(true);
  const dlg = $('#pttDlg'), box = $('#pttDlgKey'), hint = $('#pttDlgHint'), ok = $('#pttDlgOk'); let pick = null;
  const show = (k) => {
    pick = k; ok.disabled = !k; box.classList.toggle('wait', !k); box.textContent = k ? k.label : t('pttPress');
    let txt = t('pttTip'), cls = '';
    if (k) {
      cls = k.free ? 'ok' : 'warn'; txt = k.free ? t('pttFree') : k.code === 'Space' ? t('pttSpaceHint') : k.typed ? t('pttTyped') : t('pttEdit');
      const f = /^F([1-9]|1[0-2])$/.test(k.code); if (f) { cls = 'warn'; txt += ' ' + t('pttMacro', { k: k.code }); }
    }
    hint.className = 'ptthint ' + cls; hint.textContent = txt;
  };
  const onKey = (e) => {
    if (e.key !== 'Escape' && document.activeElement && document.activeElement.closest('#footSec') && /^(Tab|Space|Enter)$/.test(e.code)) return;   // Bedienung des Fußschalter-Teils per Tastatur
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.type !== 'keydown' || e.repeat) return;
    if (e.key === 'Escape') return dlg.close();
    const k = pttKeyInfo(e);
    if (!k.code) { show(null); hint.className = 'ptthint warn'; hint.textContent = t('pttUnknown'); return; }
    show(k);
  };
  window.addEventListener('keydown', onKey, true); window.addEventListener('keyup', onKey, true);
  dlg.onclose = () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('keyup', onKey, true); $('#pttLearn').blur(); };
  ok.onclick = () => { if (!pick) return; PTT.key = { code: pick.code, label: pick.label, free: pick.free }; PTT.save(); dlg.close(); };
  $('#pttDlgReset').onclick = () => { PTT.key = PTT_SPACE; PTT.save(); dlg.close(); };
  $('#pttDlgCancel').onclick = () => dlg.close();
  Foot.show(); show(null); dlg.showModal();
}
function initPtt() {
  for (const b of [$('#pttBtn'), $('#pttFab')]) {
    b.addEventListener('pointerdown', (e) => { e.preventDefault(); b.setPointerCapture(e.pointerId); PTT.press(); });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(ev, () => PTT.release());
    b.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  const typing = () => /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
  window.addEventListener('keydown', (e) => {
    if (pttCode(e) === PTT.key.code && S.view === 'main' && (PTT.key.free || !typing())) { e.preventDefault(); if (!e.repeat) PTT.press(); }
    else if (e.key === 'Escape') { if (PTT.active) PTT.up(true); Side.stop(); wsSend({ t: 'cwstop' }); }
    else if (/^F([1-9]|1[0-2])$/.test(e.key) && pttCode(e) !== PTT.key.code && S.view !== 'admin' && isCtl()) { e.preventDefault(); if (e.repeat && phoneMode()) return; fKey(+e.key.slice(1) - 1); }
  });
  window.addEventListener('keyup', (e) => { if (pttCode(e) === PTT.key.code) PTT.release(); });
  window.addEventListener('blur', () => { if (!PTT.latched && !PTT.foot) PTT.up(); });   // mit Lock weitersenden, solange ML-Remote sichtbar ist
  document.addEventListener('visibilitychange', () => { if (document.hidden && !PTT.foot) PTT.up(); });   // der Fußschalter sendet auch im Hintergrund
  $('#stopTx').onclick = () => { PTT.up(true); wsSend({ t: 'stoptx' }); };
  $$('.pttlock').forEach(b => { b.onclick = () => { PTT.setLock(!PTT.lock); b.blur(); }; });
  $('#pttLearn').onclick = () => openPttLearn();
  PttClock.init(); PTT.load(); Knob.init();
  $('#footUse').onchange = () => { Foot.use = $('#footUse').checked; Foot.apply(); PTT.save(); };
  $('#footPort').onclick = () => Foot.choose();
  window.addEventListener('pagehide', () => PTT.up(true));
  $('#micTest').onclick = () => micTest();
  if (!window.isSecureContext) { const hint = h('div', { class: 'httpsHint small' }, t('micNeedsHttps') + ' ', h('a', { href: `https://${location.hostname}:8443${location.pathname}` }, `https://${location.hostname}:8443`)); $('#p-txp').prepend(hint); }
}

// ---------------- Sprachspeicher (SSB, AM, FM) ----------------
function phoneMode() { const a = act(); return !!a && /^(LSB|USB|AM|SAM|FM|NFM|FM-N)$/.test(a.mode); }
function fKey(i) { if (phoneMode() && S.radio.caps.voiceTx) Voice.play(i); else sendMacro(i); }
const Voice = {
  m: null, rec: -1, prof: '', src: null,
  url(i) { return '/api/me/voice' + (i === undefined ? '' : '/' + i) + '?profile=' + encodeURIComponent($('#voiceDlg').open ? this.prof : (S.me && S.me.profile) || ''); },
  async load() { if (rank() < 1 || !S.me) return; try { this.m = await api('/api/me/voice?profile=' + encodeURIComponent(S.me.profile || '')); } catch {} this.render(); if ($('#voiceDlg').open) this.edit(); },
  mine() { const v = S.st.voice; return v && S.me && v.user === S.me.name ? v : null; },
  play(i) {
    if (this.rec >= 0 || $('#voiceDlg').open) return; if (!isCtl()) { toast(t('noControl'), 'warn'); return; }
    if (!(this.m && this.m.sec[i] > 0) && !this.mine()) { toast(t('vmNone', { k: 'F' + (i + 1) }), 'warn'); return; }
    wsSend({ t: 'voice', i });
  },
  typed() { const v = this.mine(); if (v && v.loop) wsSend({ t: 'voicestop', loop: true }); },   // Rufzeichen getippt: Schleife aus, laufender Ruf zu Ende
  render() {
    const box = $('#vmacros'); box.innerHTML = ''; const v = S.st.voice, m = this.m || { labels: [], sec: [] };
    for (let i = 0; i < 12; i++) box.append(h('button', { class: 'btn' + (v && v.i === i ? ' on' : '') + (m.sec[i] > 0 ? '' : ' empty'), title: m.sec[i] > 0 ? m.sec[i].toFixed(1) + ' s' : t('vmEmpty'), onclick: () => this.play(i) }, h('b', {}, 'F' + (i + 1)), (m.labels[i] || '') + (i === 0 && m.loop && m.loop.on ? ' ↻' : '')));
    if (!isCtl()) $$('button', box).forEach(b => b.disabled = true); this.onStation();
  },
  onStation() {
    const v = S.st.voice; $$('#vmacros button').forEach((b, i) => { b.classList.toggle('on', !!v && v.i === i); b.disabled = !isCtl(); });
    this.until = v && v.wait ? performance.now() + v.wait : 0; this.tick();
  },
  tick() { const v = S.st.voice; $('#vmState').textContent = !v ? '' : this.until ? t('vmNext', { s: Math.max(0, Math.ceil((this.until - performance.now()) / 1000)) }) : `F${v.i + 1} ${t('vmPlays')}`; },
  // ----- Bearbeiten -----
  async open() { this.prof = S.me.profile || ''; $('#voiceDlg').showModal(); this.m = null; await this.load(); if (this.m) { $('#vmLoop').checked = this.m.loop.on; $('#vmPause').value = this.m.loop.pause; } },
  close() { this.stopRec(true); this.stopPlay(); $('#voiceDlg').close(); },
  edit() {
    if (!this.m) return; const box = $('#voiceEdit'), old = $$('input', box).map(x => x.value); box.innerHTML = '';
    for (let i = 0; i < 12; i++) box.append(h('b', {}, 'F' + (i + 1)), h('input', { value: old.length ? old[i] : this.m.labels[i], maxlength: 12 }), h('span', { class: 'mono small', id: 'vmS' + i }, this.m.sec[i] > 0 ? this.m.sec[i].toFixed(1) + ' s' : '–'),
      h('button', { class: 'btn small' + (this.rec === i ? ' rec' : ''), title: t('vmRec'), onclick: () => this.rec === i ? this.stopRec() : this.startRec(i) }, this.rec === i ? '■' : '●'),
      h('button', { class: 'btn small', title: t('vmListen'), disabled: this.m.sec[i] > 0 ? undefined : '', onclick: () => this.listen(i) }, '▶'),
      h('button', { class: 'btn small ghost', title: t('vmDel'), disabled: this.m.sec[i] > 0 ? undefined : '', onclick: async () => { if (confirm(t('vmDelAsk', { k: 'F' + (i + 1) }))) try { this.m = await api(this.url(i), { method: 'DELETE' }); this.edit(); this.render(); } catch (e) { toast(e.message, 'error'); } } }, '✕'));
  },
  async startRec(i) {
    if (this.busy) return; this.busy = true;
    try {
      this.stopRec(true); this.stopPlay(); if (PTT.active || (S.st.tx && S.st.tx.user === S.me.name)) { toast(t('vmTx'), 'warn'); return; }
      if (!await Audio_.startMic()) return; if (!$('#voiceDlg').open) return;
      this.rec = i; Audio_.enc = new ADPCM.Encoder(); this.blk = []; Audio_.rec = (b) => { this.blk.push(b); const n = this.blk.length; if (n % 5 === 0) $('#vmS' + i).textContent = (n * 0.02).toFixed(1) + ' s'; if (n >= 1000) this.stopRec(); }; Audio_.setVol(); this.edit();
    } finally { this.busy = false; }
  },
  async stopRec(drop) {
    if (this.rec < 0) return; const i = this.rec, l = this.blk; this.rec = -1; this.blk = []; Audio_.rec = null; Audio_.setVol(); $('#vmLvl').style.width = 0; if (drop || l.length < 10) return this.edit();
    let s = ''; for (const b of l) for (const x of b) s += String.fromCharCode(x);
    try { this.m = await api(this.url(i), { method: 'PUT', body: { data: btoa(s) } }); } catch (e) { toast(e.message, 'error'); } this.edit(); this.render();
  },
  stopPlay() { if (this.src) { try { this.src.stop(); } catch {} this.src = null; } },
  // Anhören im Browser, ohne zu senden
  async listen(i) {
    if (this.rec >= 0) return; if (this.src) return this.stopPlay();
    try {
      const s = atob((await api(this.url(i))).data), n = Math.floor(s.length / 124); if (!n) return; if (!Audio_.ctx) await Audio_.start(); await Audio_.ctx.resume();
      const buf = Audio_.ctx.createBuffer(1, n * 240, 12000), ch = buf.getChannelData(0), b = new Uint8Array(124);
      for (let k = 0; k < n; k++) { for (let j = 0; j < 124; j++) b[j] = s.charCodeAt(k * 124 + j); ch.set(ADPCM.decode(b, 0), k * 240); }
      const src = this.src = Audio_.ctx.createBufferSource(); src.buffer = buf; src.connect(Audio_.ctx.destination); src.onended = () => { if (this.src === src) this.src = null; }; src.start();
    } catch (e) { toast(e.message, 'error'); }
  },
  async save() {
    try { this.m = await api(this.url(), { method: 'PUT', body: { labels: $$('#voiceEdit input').map(x => x.value), loop: { on: $('#vmLoop').checked, pause: +$('#vmPause').value || 3 } } }); this.close(); this.render(); } catch (e) { toast(e.message, 'error'); }
  },
  init() {
    $('#editVoice').onclick = () => this.open(); $('#vmClose').onclick = () => this.close(); $('#vmSave').onclick = async () => { if (this.rec >= 0) await this.stopRec(); this.save(); };
    $('#voiceDlg').addEventListener('cancel', (e) => { e.preventDefault(); this.close(); }); setInterval(() => { if (this.until) this.tick(); }, 250);
  }
};

// ---------------- Mithörton für CW-Text ----------------
// Entsteht hier im Browser: Tempo des Radios, Beginn sobald das Gateway den Sender einschaltet. Nur für Text, den dieses Fenster sendet.
function cwSay(text) { Side.queue(text); wsSend({ t: 'cw', text }); }
const Side = {
  M: { A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---', K: '-.-', L: '.-..', M: '--', N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-', U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..',
    0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.', '?': '..--..', '/': '-..-.', '.': '.-.-.-', ',': '--..--', '=': '-...-', '+': '.-.-.', '-': '-....-', '@': '.--.-.' },
  on: true, hz: 600, vol: 40, ctx: null, out: null, osc: [], end: 0, pend: '', pendAt: 0, last: '', lastAt: 0, was: false,
  mine() { const x = S.st.tx; return !!x && x.kind === 'cw' && !!S.me && x.user === S.me.name; },
  queue(text) {
    const s = String(text).toUpperCase().replace(/[^A-Z0-9 ?\/.,=+\-@]/g, '').slice(0, 200); if (!this.on || !s.trim() || !isCtl()) return;
    // im Tastendruck anlegen, sonst sperrt der Browser den Ton; läuft der Empfangston, wird dessen Ausgabe benutzt
    try { const c = Audio_.ctx || this.ctx || (this.ctx = new (window.AudioContext || window.webkitAudioContext)()); if (c.state !== 'running') c.resume(); } catch { return; }
    this.pend = performance.now() - this.pendAt < 2000 ? this.pend + s : s; this.pendAt = performance.now(); if (this.mine()) this.play();
  },
  level() { return (this.vol / 100) ** 1.6 * 0.6; },
  play() {
    const s = this.pend; this.pend = ''; if (!s || performance.now() - this.pendAt > 2000) return;
    const c = Audio_.ctx || this.ctx, dot = 1.2 / Math.max(5, S.radio.cwWpm || 25), R = Math.min(0.005, dot / 5); if (!c) return;
    if (!this.out || this.out.context !== c) { this.out = c.createGain(); this.out.connect(c.destination); this.end = 0; }
    this.out.gain.cancelScheduledValues(0); this.out.gain.value = this.level();
    const o = c.createOscillator(), g = c.createGain(); o.frequency.value = this.hz; g.gain.value = 0; o.connect(g); g.connect(this.out);
    let t = Math.max(c.currentTime + 0.03, this.end); o.start(t);
    for (const ch of s) {
      if (ch === ' ') { t += 4 * dot; continue; }
      for (const e of this.M[ch] || '') { const d = (e === '-' ? 3 : 1) * dot; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(1, t + R); g.gain.setValueAtTime(1, t + d - R); g.gain.linearRampToValueAtTime(0, t + d); t += d + dot; }
      t += 2 * dot;
    }
    this.end = t; o.stop(t); this.osc.push(o); o.onended = () => { this.osc = this.osc.filter(x => x !== o); g.disconnect(); }; this.last = s; this.lastAt = performance.now();
  },
  stop() { this.pend = ''; this.end = 0; for (const o of this.osc) try { o.stop(); } catch {} this.osc = []; },
  onStation() {
    const m = this.mine();
    if (m && this.pend) this.play();
    else if (!m && this.was) { const again = this.osc.length && performance.now() - this.lastAt < 400 ? this.last : ''; this.stop(); if (again) { this.pend = again; this.pendAt = performance.now(); } }   // Text kam genau beim Abschalten an: beim nächsten Einschalten
    this.was = m;
  },
  show() { $('#stOn').checked = this.on; $('#stHz').value = this.hz; $('#stVol').value = this.vol; },
  async load() { try { const r = await api('/api/me/sidetone'); if (r.sidetone) Object.assign(this, r.sidetone); } catch {} this.show(); },
  init() {
    const save = async () => { try { Object.assign(this, (await api('/api/me/sidetone', { method: 'PUT', body: { on: $('#stOn').checked, hz: +$('#stHz').value || 600, vol: +$('#stVol').value } })).sidetone); this.show(); } catch (e) { toast(e.message, 'error'); } };
    $('#stOn').onchange = () => { this.on = $('#stOn').checked; if (!this.on) this.stop(); save(); }; $('#stHz').onchange = save; $('#stVol').onchange = save;
    $('#stVol').oninput = () => { this.vol = +$('#stVol').value; if (this.out) this.out.gain.value = this.level(); }; this.show();
  }
};

// ---------------- CW ----------------
const DEF_MACROS = [['CQ', 'CQ CQ DE {MYCALL} {MYCALL} K'], ['Exch', '5NN'], ['TU', 'TU {MYCALL}'], ['MyCall', '{MYCALL}'], ['HisCall', '{CALL}'], ['?', '?'], ['AGN', 'AGN'], ['QRZ', 'QRZ?'], ['Call+RST', '{CALL} UR {RST} {RST} BK'], ['73', 'TU 73 {CALL} DE {MYCALL} SK'], ['QSL', 'QSL TU'], ['CQ Test', 'CQ TEST {MYCALL} {MYCALL} TEST']];
const DEF_RTTY = [['CQ', 'CQ CQ DE {MYCALL} {MYCALL} CQ'], ['Exch', '599'], ['TU', 'TU {MYCALL}'], ['MyCall', '{MYCALL}'], ['HisCall', '{CALL}'], ['?', '?'], ['AGN', 'AGN AGN'], ['QRZ', 'QRZ? {MYCALL}'], ['Call+RST', '{CALL} UR {RST} {RST} BK'], ['73', 'TU 73 {CALL} DE {MYCALL} SK'], ['QSL', 'QSL TU'], ['CQ Test', 'CQ TEST {MYCALL} {MYCALL} CQ']];
// Makros des aktiven Profils (auf dem Gateway gespeichert), CW und RTTY getrennt; es gelten die des laufenden Modes
function macrosFor(k) { const m = S.me && (k === 'rtty' ? S.me.macrosRtty : S.me.macros); return Array.isArray(m) && m.length === 12 ? m : k === 'rtty' ? DEF_RTTY : DEF_MACROS; }
function macros() { return macrosFor(RT.active() || RT.idle() ? 'rtty' : 'cw'); }
// Text im laufenden Mode senden: RTTY über den RTTY-Sender, sonst CW
function say(txt) { if (RT.active()) RT.cmd('send', { text: txt }); else if (RT.idle()) toast(LANG === 'de' ? 'Zuerst RTTY im FT8-Fenster starten' : 'Start RTTY in the FT8 window first', 'warn'); else cwSay(txt); }
// Antwort an einen Anrufer: Makro F5, Leerzeichen, Makro F2
function callSeq() { const m = macros(); return [m[4], m[1]].map(x => expand(x[1]).trim()).filter(Boolean).join(' '); }
function expand(txt) {
  const a = act(); const cw = a && /CW|RTTY|DIG|DATA|PKT/.test(a.mode);
  return txt.replace(/\{MYCALL\}/g, (S.me && S.me.call) || S.stationCfg.callsign || '').replace(/\{CALL\}/g, $('#qCall').value.toUpperCase().trim())
    .replace(/\{RST\}/g, ($('#qRstS').value || (cw ? '599' : '59')).replace(/9/g, cw && $('#contestMode').checked ? 'N' : '9')).replace(/\{NR\}/g, S.nextSerial || '001').replace(/\{NAME\}/g, $('#qName').value);
}
function sendMacro(i) { const m = macros()[i]; if (!m) return; const txt = expand(m[1]).trim(); if (txt) { say(txt); if (i === 0 && RT.active() && isCtl()) RT.setRun(true); } }
function renderMacros() {
  const box = $('#macros'); box.innerHTML = '';
  macros().forEach(([lbl, txt], i) => box.append(h('button', { class: 'btn', title: txt, onclick: () => sendMacro(i) }, h('b', {}, 'F' + (i + 1)), lbl)));
  if (!isCtl()) $$('button', box).forEach(b => b.disabled = true);
}
let openMacros = () => {};
function initCw() {
  $('#cwSend').onclick = () => { const v = $('#cwText').value.trim(); if (v) { say(expand(v)); $('#cwText').value = ''; } };
  $('#cwText').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#cwSend').click(); } });
  $('#wpm').onchange = () => radioCmd({ cmd: 'cwSpeed', wpm: +$('#wpm').value });
  $('#editMacros').onclick = () => openMacros(macros() === macrosFor('rtty') ? 'rtty' : 'cw');
  // Editor mit beiden Sätzen; beim Umschalten bleiben die Eingaben erhalten, gespeichert wird nur, was geändert wurde
  const grab = () => { const d = Prof.mac, m = d[d.k].map(x => [...x]); $$('#macroEdit input').forEach(inp => { m[+inp.dataset.i][inp.dataset.k === 'l' ? 0 : 1] = inp.value; }); d[d.k] = m; };
  const show = () => {
    const box = $('#macroEdit'), d = Prof.mac; box.innerHTML = ''; $('#macCw').classList.toggle('on', d.k === 'cw'); $('#macRtty').classList.toggle('on', d.k === 'rtty');
    d[d.k].forEach(([l, tx], i) => box.append(h('b', {}, 'F' + (i + 1)), h('input', { value: l, 'data-i': i, 'data-k': 'l', maxlength: 12 }), h('input', { value: tx, 'data-i': i, 'data-k': 't', maxlength: 120 })));
  };
  openMacros = (k) => { Prof.dlgId = S.me.profile; Prof.mac = { k, cw: macrosFor('cw'), rtty: macrosFor('rtty'), was: { cw: JSON.stringify(macrosFor('cw')), rtty: JSON.stringify(macrosFor('rtty')) } }; show(); $('#macroDlg').showModal(); };
  for (const [id, k] of [['#macCw', 'cw'], ['#macRtty', 'rtty']]) $(id).onclick = () => { grab(); Prof.mac.k = k; show(); };
  Voice.init(); Side.init(); RT.init();
  $('#macroClose').onclick = () => $('#macroDlg').close();
  $('#macroSave').onclick = () => { grab(); const d = Prof.mac, b = {}; if (JSON.stringify(d.cw) !== d.was.cw) b.macros = d.cw; if (JSON.stringify(d.rtty) !== d.was.rtty) b.macrosRtty = d.rtty; Prof.put(Prof.dlgId, b).then(() => $('#macroDlg').close()).catch(e => toast(e.message, 'error')); };
}

// ---------------- Spots ----------------
// Mit Wavelog: rot = DXCC unbestätigt, orange = auf diesem Band unbestätigt, grau = Rufzeichen auf dem Band schon gearbeitet
function spotClass(sp) {
  if (sp.wl) return !sp.wl.dxccConfirmed ? 'newc' : !sp.wl.dxccConfirmedBand ? 'newb' : sp.wl.workedBand ? 'wkd' : '';
  return sp.newCountry ? 'newc' : sp.newBand ? 'newb' : sp.worked ? 'wkd' : '';
}
let spotT = null;
function renderSpotsSoon() { if (!spotT) spotT = setTimeout(() => { spotT = null; renderSpots(); }, 500); }
function renderSpots() {
  const info = $('#clusterInfo');
  info.textContent = !S.cluster || !S.cluster.enabled ? t('clusterOff') : `${S.cluster.host} · ${S.cluster.connected ? t('connected') : '…'}`;
  const cont = $('#contSel').value, only = $('#bandOnly').checked, a = act(), b = a && bandOf(a.freq);
  const tb = $('#spotTbl tbody'); tb.innerHTML = '';
  for (const sp of S.spots) {
    if (cont && sp.cont !== cont) continue;
    if (only && b && bandOf(sp.freq) !== b) continue;
    const tr = h('tr', { class: spotClass(sp), title: `${sp.comment || ''} · de ${sp.spotter}` },
      h('td', {}, sp.time), h('td', { class: 'mono' }, (sp.freq / 1000).toFixed(1)), h('td', {}, h('b', {}, sp.call)), h('td', {}, sp.country || ''), h('td', {}, sp.km ?? ''), h('td', {}, sp.deg ?? ''));
    tr.onclick = () => gotoSpot(sp);
    tb.append(tr);
    if (tb.childElementCount >= 150) break;
  }
}
// Mode für einen Spot: Hinweis im Kommentar, sonst Bandplan (CW-, Digital-, SSB-Bereich)
function spotModeKind(sp) {
  const c = String(sp.comment || '').toUpperCase();
  if (/\b(FT8|FT4|JT65|JT9|PSK\d*|MSK144|Q65|JS8)\b/.test(c)) return 'dig';
  if (/\bRTTY\b/.test(c)) return 'rtty';
  if (/\bCW\b|\bWPM\b/.test(c)) return 'cw';
  if (/\b(SSB|USB|LSB)\b/.test(c)) return 'ssb';
  const b = bandOf(sp.freq); if (!b) return null;
  const k = sp.freq / 1000, inR = (r) => k >= r[0] && k <= r[1];
  if (inR(b[3])) return 'cw';
  if (inR(b[4])) return 'dig';
  if (b[0] === '30') return 'cw';
  return 'ssb';
}
function radioModeFor(kind, hz) {
  const has = (m) => S.radio.modes.includes(m), first = (...l) => l.find(has);
  if (kind === 'cw') return first('CW');
  if (kind === 'ssb') return hz < 10e6 && !(hz > 5.3e6 && hz < 5.5e6) ? first('LSB') : first('USB');
  if (kind === 'rtty') return first('RTTY', 'RTTY-L', 'DIGU', 'DATA', 'PKT-U');
  if (kind === 'dig') return first('DIGU', 'DATA', 'PKT-U');
  return null;
}
function gotoSpot(sp) {
  selectSpot(sp);
  if (!isCtl()) { toast(S.st.controller ? t('controlBy', { u: S.st.controller }) : t('noControl'), 'warn'); return; }
  const a = act(), kind = spotModeKind(sp), mode = radioModeFor(kind, sp.freq);
  // RTTY-Spot: Mode und Bandbreite aus dem Geräte-Setup, Mark auf die Spotfrequenz
  if (kind === 'rtty' && RT.st) { RT.cmd('mode'); radioCmd({ cmd: 'tune', hz: sp.freq + RT.st.off }); if (S.radio.caps.pan && S.radio.pan && Math.abs(sp.freq - S.radio.pan.center) > S.radio.pan.bandwidth * 0.4) radioCmd({ cmd: 'pan', center: sp.freq }); return; }
  if (kind === 'dig' && S.radio.type !== 'flex') radioCmd({ cmd: 'digmode' });   // Mode für Digimodes aus dem Geräte-Setup + 3 kHz
  else if (mode && a && a.mode !== mode) radioCmd({ cmd: 'mode', mode });
  radioCmd({ cmd: 'tune', hz: sp.freq });
  if (S.radio.caps.pan && S.radio.pan) { const p = S.radio.pan; if (Math.abs(sp.freq - p.center) > p.bandwidth * 0.4) radioCmd({ cmd: 'pan', center: sp.freq }); }
}
function selectSpot(sp) {
  S.selSpot = sp; $('#qCall').value = sp.call; checkCall();
  $('#azSpotInfo').textContent = sp.deg != null ? `${sp.call}: ${sp.deg}° / LP ${(sp.deg + 180) % 360}°` : sp.call;
}

// ---------------- Rotor ----------------
// Ein Rotor (Mast) kann mehrere Antennen tragen, jede mit Versatz zur Hauptrichtung.
// Anzeige und Eingaben beziehen sich auf die gewählte Antenne; gedreht wird der Mast (Richtung − Versatz).
const norm = (d) => ((Math.round(d) % 360) + 360) % 360;
S.antSel = {}; S.antBand = '';
function curRotor() {
  if (!S.rotors || !S.rotors.size) return null;
  if (S.rotorSel && S.rotors.has(S.rotorSel)) return S.rotors.get(S.rotorSel);
  return [...S.rotors.values()][0];
}
function curAnt(r) {
  const ants = (r && r.antennas) || []; if (!ants.length) return null;
  return ants.find(a => a.name === S.antSel[r.id]) || ants.find(a => !a.offset) || ants[0];
}
// Passenden Rotor + Antenne zum Band suchen: erst angezeigter Rotor, dann der des Radios, dann alle
function rotorForBand(band) {
  if (!band) return null;
  const order = [curRotor(), ...S.rotors.values()].filter(Boolean);
  for (const r of order) { const a = (r.antennas || []).find(x => (x.bands || []).includes(band)); if (a) return { r, a }; }
  return null;
}
function curHz() { const a = act(); return a ? a.freq : 0; }
function autoAntenna() {
  const b = bandName(curHz()); if (!b || b === S.antBand) return; S.antBand = b;
  const r = curRotor(); if (!r) return; const a = (r.antennas || []).find(x => (x.bands || []).includes(b));
  if (a) S.antSel[r.id] = a.name;
}
function renderRotor() {
  autoAntenna(); renderRotBar(); renderStacks();
  if (!$('#rotDlg').open) return;
  const r = curRotor(); const none = !r;
  const sel = $('#rotorSel'); const list = [...(S.rotors || new Map()).values()];
  sel.classList.toggle('hidden', list.length < 2);
  if (sel.dataset.k !== list.map(x => x.id + x.name).join()) { sel.dataset.k = list.map(x => x.id + x.name).join(); sel.innerHTML = ''; for (const x of list) sel.append(h('option', { value: x.id }, x.name)); }
  if (r) sel.value = r.id;
  $('#rotPresets').dataset.k !== (r ? r.id + r.presets.join() : '') && ($('#rotPresets').innerHTML = '', $('#rotPresets').dataset.k = r ? r.id + r.presets.join() : '');
  $('#rotorNone').classList.toggle('hidden', !none); $('#rotorBox').classList.toggle('hidden', none);
  if (none) return;
  const ant = curAnt(r), off = ant ? ant.offset || 0 : 0;
  // Antennenwahl
  const as = $('#antSel'), ants = r.antennas || [];
  const ak = r.id + ants.map(a => a.name).join() + (ant ? ant.name : '');
  if (as.dataset.k !== ak) {
    as.dataset.k = ak; as.innerHTML = '';
    if (ants.length > 1) for (const a of ants) as.append(h('button', { class: 'btn small' + (ant && a.name === ant.name ? ' on' : ''), title: (a.bands || []).join(' '), onclick: () => { S.antSel[r.id] = a.name; renderRotor(); } }, a.name));
  }
  const svg = $('#compass');
  if (!svg.dataset.init) {
    svg.dataset.init = 1; let s = '<circle r="100" fill="#0a0e13" stroke="#2a3441"/>';
    for (let d = 0; d < 360; d += 10) { const a = d * Math.PI / 180, l = d % 30 ? 92 : 86; s += `<line x1="${Math.sin(a) * l}" y1="${-Math.cos(a) * l}" x2="${Math.sin(a) * 99}" y2="${-Math.cos(a) * 99}" stroke="#3a4554" stroke-width="${d % 90 ? 1 : 2}"/>`; }
    for (const [lbl, d] of [['N', 0], ['E', 90], ['S', 180], ['W', 270]]) { const a = d * Math.PI / 180; s += `<text x="${Math.sin(a) * 74}" y="${-Math.cos(a) * 74 + 5}" fill="#8b97a6" font-size="14" text-anchor="middle" font-weight="700">${lbl}</text>`; }
    s += '<line id="cTarget" x1="0" y1="0" x2="0" y2="-90" stroke="#d29922" stroke-width="2" stroke-dasharray="5 4" visibility="hidden"/><line id="cSpot" x1="0" y1="0" x2="0" y2="-95" stroke="#ff8f8a" stroke-width="1.5" visibility="hidden"/><g id="cAnts"></g><polygon id="cNeedle" points="0,-88 6,0 -6,0" fill="#3ea6ff"/><circle r="6" fill="#e6edf3"/>';
    svg.innerHTML = s;
    svg.addEventListener('click', (e) => { const rc = svg.getBoundingClientRect(); const x = e.clientX - rc.left - rc.width / 2, y = e.clientY - rc.top - rc.height / 2; const deg = Math.round((Math.atan2(x, -y) * 180 / Math.PI + 360) % 360); turnRotor(deg); });
  }
  const az = r.az, ok = r.connected && az != null;
  $('#azVal').textContent = az == null ? '---°' : norm(az + off) + '°';
  // Hauptzeiger = Antennen ohne Versatz; weitere Antennen als eigene Zeiger mit Namen
  const mainSel = !ant || !off;
  $('#cNeedle').setAttribute('transform', `rotate(${az || 0})`); $('#cNeedle').style.opacity = ok ? (mainSel ? 1 : 0.45) : 0.3;
  let g = '';
  for (const a of ants) {
    if (!a.offset) continue;
    const d = norm((az || 0) + a.offset), isSel = ant && a.name === ant.name, rad = d * Math.PI / 180;
    const col = isSel ? '#3ea6ff' : '#a371f7', op = ok ? 1 : 0.3;
    g += `<g opacity="${op}"><polygon points="0,-80 4,0 -4,0" fill="${col}" opacity="${isSel ? 1 : 0.8}" transform="rotate(${d})"/><text x="${Math.sin(rad) * 52}" y="${-Math.cos(rad) * 52 + 4}" fill="${col}" font-size="10" text-anchor="middle" font-weight="700" paint-order="stroke" stroke="#0a0e13" stroke-width="3">${esc(a.name)}</text></g>`;
  }
  $('#cAnts').innerHTML = g;
  const tg = $('#cTarget'); tg.setAttribute('visibility', r.target != null ? 'visible' : 'hidden'); tg.setAttribute('transform', `rotate(${norm((r.target || 0) + off)})`);
  $('#azTarget').textContent = r.target != null ? '→ ' + norm(r.target + off) + '°' + (r.moving ? ' · ' + t('turning') : '') : (r.connected ? (r.moving ? t('turning') : '') : 'offline');
  $('#rotInfo').textContent = r.info || '';
  const sp = $('#cSpot'); if (S.selSpot && S.selSpot.deg != null) { sp.setAttribute('visibility', 'visible'); sp.setAttribute('transform', `rotate(${S.selSpot.deg})`); } else sp.setAttribute('visibility', 'hidden');
  const pb = $('#rotPresets'); if (!pb.childElementCount) for (const p of r.presets) pb.append(h('button', { class: 'btn small', onclick: () => turnRotor(p) }, p + '°'));
}
// deg = gewünschte Richtung der gewählten Antenne
function turnRotor(deg, r, ant) {
  r = r || curRotor(); if (!r) return; ant = ant || curAnt(r);
  wsSend({ t: 'rotor', action: 'turn', deg: norm(deg - (ant ? ant.offset || 0 : 0)), id: r.id });
}
function turnToSpot(lp) {
  const sp = S.selSpot; if (!sp || sp.deg == null) return;
  const deg = lp ? (sp.deg + 180) % 360 : sp.deg, band = bandName(sp.freq);
  const m = rotorForBand(band);
  if (m) { S.antSel[m.r.id] = m.a.name; renderRotor(); turnRotor(deg, m.r, m.a); }
  else { const r = curRotor(); if (r && (r.antennas || []).length && band) toast(t('noAntBand', { b: band }), 'warn'); turnRotor(deg); }
}
// Leiste mit allen Rotoren; Klick öffnet die Drehsteuerung
function renderRotBar() {
  const box = $('#rotBtns'); const list = [...(S.rotors || new Map()).values()];
  if (box.dataset.k !== list.map(x => x.id).join()) {
    box.dataset.k = list.map(x => x.id).join(); box.innerHTML = '';
    for (const r of list) box.append(h('button', { class: 'btn rotbtn', 'data-id': r.id, onclick: () => openRotor(r.id) }));
  }
  const none = !list.length && !(S.stacks || []).length;
  if ($('#b-rot').classList.contains('norot') !== none) { $('#b-rot').classList.toggle('norot', none); Layout.apply(); }
  $('#rotHint').classList.toggle('hidden', !list.length);
  for (const r of list) {
    const b = $(`.rotbtn[data-id="${r.id}"]`, box); if (!b) continue;
    const ant = curAnt(r), ok = r.connected && r.az != null, az = r.az || 0;
    const needles = (r.antennas || []).filter(a => a.offset).slice(0, 2).map(a => `<polygon points="0,-34 4,0 -4,0" fill="${ant && a.name === ant.name ? '#3ea6ff' : '#a371f7'}" transform="rotate(${norm(az + a.offset)})"/>`).join('');
    b.innerHTML = `<svg width="52" height="52" viewBox="-50 -50 100 100" aria-hidden="true"><circle r="46" fill="#0b0f14" stroke="#2a3646" stroke-width="3"/><text y="-30" text-anchor="middle" fill="#8b97a6" font-size="14">N</text><g opacity="${ok ? 1 : 0.35}"><polygon points="0,-40 6,0 -6,0" fill="#3ea6ff" transform="rotate(${az})"/>${needles}</g><circle r="5" fill="#e6edf3"/></svg>`
      + `<span class="rotlbl"><span class="rn">${esc(r.name)}</span><span class="mono raz">${ok ? norm(az + (ant ? ant.offset || 0 : 0)) + '°' : '---°'}${r.moving ? ' ↻' : ''}</span><span class="small muted">${esc(ant ? ant.name : (r.connected ? '' : 'offline'))}</span></span>`;
  }
}
// Stack Match (Antenna Genius): alle Gruppen dauerhaft anzeigen
function renderStacks(force) {
  const box = $('#stackBox'); if (!box) return;
  const list = S.stacks || [];
  const key = JSON.stringify(list.map(ag => [ag.id, ag.connected, ag.groups]));
  if (!force && box.dataset.k === key) return; box.dataset.k = key; box.innerHTML = '';
  for (const ag of list) {
    if (!ag.connected) { box.append(h('div', { class: 'stackgrp off', title: ag.error || '' }, h('b', {}, ag.name), h('span', { class: 'small muted' }, 'offline'))); continue; }
    if (!ag.groups.length) { box.append(h('div', { class: 'stackgrp off' }, h('b', {}, ag.name), h('span', { class: 'small muted' }, t('noStack')))); continue; }
    for (const g of ag.groups) box.append(h('div', { class: 'stackgrp' }, h('b', {}, g.name),
      h('div', { class: 'stackbtns' }, ...g.outputs.map(o => h('button', { class: 'btn small' + (o.active ? ' stackon' : ''), onclick: () => wsSend({ t: 'stack', id: ag.id, num: o.num }) }, o.name)))));
  }
}
function openRotor(id) { S.rotorSel = id; const r = S.rotors.get(id); $('#rotDlgT').textContent = r ? r.name : ''; $('#rotDlg').showModal(); renderRotor(); }
function initRotor() {
  $('#rotDlgX').onclick = () => $('#rotDlg').close();
  $('#rotDlg').addEventListener('click', (e) => { if (e.target === $('#rotDlg')) $('#rotDlg').close(); });
  $('#azGo').onclick = () => { const v = +$('#azIn').value; if ($('#azIn').value !== '' && v >= 0 && v < 360) turnRotor(v); };
  $('#azStop').onclick = () => { const r = curRotor(); if (r) wsSend({ t: 'rotor', action: 'stop', id: r.id }); };
  $('#rotorSel').onchange = (e) => { S.rotorSel = e.target.value; $('#rotDlgT').textContent = (S.rotors.get(S.rotorSel) || {}).name || ''; renderRotor(); };
  $('#azSpot').onclick = () => turnToSpot(false);
  $('#azLp').onclick = () => turnToSpot(true);
}

// ---------------- Log ----------------
async function loadLog() {
  try {
    const r = await api('/api/log?n=200'); S.nextSerial = r.nextSerial;
    $('#logCount').textContent = `${r.total} ${t('qsos')}`;
    const tb = $('#logTbl tbody'); tb.innerHTML = '';
    for (const q of r.qsos) {
      const tr = h('tr', { title: [q.name, q.grid, q.comment, q.operator].filter(Boolean).join(' · ') }, h('td', { class: 'mono' }, q.date.slice(4, 6) + '-' + q.date.slice(6) + ' ' + q.time), h('td', {}, q.band), h('td', {}, q.mode), h('td', {}, h('b', {}, q.call)), h('td', {}, `${q.rstS}/${q.rstR}`), h('td', {}, q.country || ''), h('td', { class: 'wlst ' + (q.wl === 'ok' ? 'ok' : q.wl === 'err' ? 'bad' : ''), title: q.wlErr || '' }, q.wl === 'ok' ? '✓' : q.wl === 'err' ? '✗' : q.wl === 'pending' ? '…' : ''),
        h('td', {}, rank() >= 1 ? h('button', { class: 'btn tiny', onclick: async (e) => { e.stopPropagation(); if (confirm(t('confirmDel'))) { await api('/api/log/' + q.id, { method: 'DELETE' }); } } }, '×') : ''));
      tb.append(tr);
    }
    if ($('#contestMode').checked && !$('#qStx').value) $('#qStx').value = S.nextSerial;
  } catch {}
}
let checkT;
function checkCall() { clearTimeout(checkT); checkT = setTimeout(() => { const c = $('#qCall').value.trim().toUpperCase(); const a = act(); if (c.length >= 3) wsSend({ t: 'logcheck', call: c, band: a ? (bandOf(a.freq) || [''])[0] + 'm' : '', mode: a ? a.mode : '' }); else $('#qInfo').innerHTML = ''; }, 200); }
function renderQInfo(m) {
  if (m.call !== $('#qCall').value.trim().toUpperCase()) return;
  const tags = [];
  if (m.country) tags.push(`<span class="tag">${esc(m.country)} · ${esc(m.cont)}</span>`);
  if (m.dupe) tags.push(`<span class="tag bad loc">${t('dupe')}</span>`);
  else if (m.worked) tags.push(`<span class="tag loc">${t('workedN', { n: m.worked })}</span>`);
  else tags.push(`<span class="tag good loc">${t('newCall')}</span>`);
  if (m.newCountry) tags.push(`<span class="tag good loc">${t('newCountry')}</span>`); else if (m.newBand) tags.push(`<span class="tag good loc">${t('newBand')}</span>`);
  if (m.last) tags.push(`<span class="muted">${esc(m.last.date)} ${esc(m.last.band)} ${esc(m.last.mode)} ${esc(m.last.name || '')}</span>`);
  const wl = $('#qInfo .wl'); $('#qInfo').innerHTML = tags.join(''); if (wl) { $('#qInfo').append(wl); $$('#qInfo .loc').forEach(e => e.remove()); }
  if (m.last && !$('#qName').value) $('#qName').value = m.last.name || '';
}
function logModeOf(m) { m = String(m || '').toUpperCase(); if (m === 'USB' || m === 'LSB') return 'SSB'; if (m.startsWith('CW')) return 'CW'; if (m.startsWith('RTTY')) return 'RTTY'; if (/^(NFM|FM)/.test(m) || m === 'PKT-FM') return 'FM'; if (m === 'SAM' || m === 'AM') return 'AM'; if (/^(DIG|PKT|DATA)/.test(m)) return 'FT8'; return 'SSB'; }
function renderWlInfo(m) {
  if (m.call !== $('#qCall').value.trim().toUpperCase()) return;
  $('#qInfo .wl')?.remove();
  const box = h('div', { class: 'wl' });
  if (!m.wl) { box.append(h('span', { class: 'muted' }, t('wlOffline') + (m.error ? ' (' + m.error + ')' : ''))); $('#qInfo').append(box); return; }
  const w = m.wl; $$('#qInfo .loc').forEach(e => e.remove());
  if (w.workedBandMode) box.innerHTML += `<span class="tag bad">${t('dupe')} (Wavelog)</span>`;
  else if (w.worked) box.innerHTML += `<span class="tag">${esc(t('wlWorked', { n: t('wkd') }))}${w.workedBand ? ' · ' + t('wlBand') : ''}</span>`;
  else box.innerHTML += `<span class="tag good">${t('wlNotWorked')}</span>`;
  box.innerHTML += !w.dxccConfirmed ? `<span class="tag good">${t('wlDxccNo')}</span>` : !w.dxccConfirmedBand ? `<span class="tag good">${t('wlDxccBandNo')}</span>` : `<span class="tag">${t('wlDxccConf')}</span>`;
  if (w.lotw) box.innerHTML += '<span class="tag">LoTW</span>';
  $('#qInfo').append(box);
  if (w.name && !$('#qName').value) $('#qName').value = w.name;
  if (w.grid && !$('#qGrid').value) $('#qGrid').value = w.grid.toUpperCase();
  if (w.qth && !$('#qQth').value) $('#qQth').value = w.qth;
}
function updateQFreq() {
  const a = act(), ry = RT.active(); $('#qFreq').textContent = a ? `${((ry ? RT.markHz(a.freq) : a.freq) / 1000).toFixed(1)} kHz ${ry ? 'RTTY' : RD.on() ? 'RADE' : a.mode}` : '';
  RT.onRadio();
  if (a && S.lastRadioMode !== a.mode) { S.lastRadioMode = a.mode; $('#qMode').value = ry ? 'RTTY' : RD.on() ? 'FREEDV' : logModeOf(a.mode); rstDefault(); }
}
function initLog() {
  $('#qCall').addEventListener('input', () => { $('#qCall').value = $('#qCall').value.toUpperCase(); checkCall(); Voice.typed(); });
  $('#contestMode').onchange = () => { $$('.ct').forEach(e => e.classList.toggle('hidden', !$('#contestMode').checked)); if ($('#contestMode').checked) $('#qStx').value = S.nextSerial || '001'; };
  $('#qClear').onclick = clearQso;
  $('#logForm').onsubmit = (e) => { e.preventDefault(); logQso(); };
  // ESM (Enter sends message) in CW und RTTY. Enter im Rufzeichenfeld: leer = Makro F1 (CQ), sonst Makro F5 + F2 und
  // weiter zu RST empf.; Enter dort = loggen und Makro F3 (TU). In allen anderen Fällen loggt Enter wie bisher.
  try { $('#esm').checked = localStorage.getItem('mlr_esm') === '1'; } catch {}
  $('#esm').onchange = () => { try { localStorage.setItem('mlr_esm', $('#esm').checked ? '1' : '0'); } catch {} };
  for (const id of ['#qCall', '#qRstR']) $(id).addEventListener('keydown', (e) => {
    // Leertaste springt zwischen Rufzeichen und RST empf. (wie N1MM), außer sie ist als PTT auch in Textfeldern eingestellt
    if (e.key === ' ' && !e.isComposing && !e.ctrlKey && !e.altKey && !e.metaKey && !(PTT.key.free && pttCode(e) === PTT.key.code)) {
      e.preventDefault(); if (e.repeat) return;
      const c = $('#qCall'), q = $('#qRstR'); if (id === '#qCall') { q.focus(); q.select(); } else { c.focus(); c.setSelectionRange(c.value.length, c.value.length); }
      return;
    }
    if (e.key !== 'Enter' || e.isComposing || !$('#esm').checked || !(cwMode() || RT.active()) || (PTT.key.free && pttCode(e) === PTT.key.code)) return;
    e.preventDefault(); if (e.repeat) return;
    const call = $('#qCall').value.trim();
    if (id === '#qRstR' && call) {
      // Rufzeichen nach F5 + F2 geändert (verhört): das neue vor dem TU bestätigen, außer das Makro enthält es schon
      const m = macros()[2][1], fix = esmCall && esmCall !== call && !m.includes('{CALL}'), tu = ((fix ? call + ' ' : '') + expand(m)).trim();
      logQso().then(ok => { if (ok && tu && isCtl()) say(tu); }); return;
    }
    if (!isCtl()) { toast(S.st.controller ? t('controlBy', { u: S.st.controller }) : t('noControl'), 'warn'); return; }
    if (!call) { sendMacro(0); $('#qCall').focus(); return; }
    const s = callSeq(); if (s) say(s);
    esmCall = call; $('#qRstR').focus(); $('#qRstR').select();
  });
  $('#adifIn').onchange = async (e) => { const f = e.target.files[0]; if (!f) return; try { const r = await api('/api/adif', { method: 'POST', body: await f.text() }); toast(`${r.imported} ${t('qsos')} ✓`); } catch (err) { toast(err.message, 'error'); } e.target.value = ''; };
}
let logBusy = false, esmCall = '';   // esmCall = zuletzt mit F5 + F2 gesendetes Rufzeichen dieses QSOs
async function logQso() {
  const a = act(); if (!a || logBusy) return false; logBusy = true;
  const cw = $('#qMode').value !== 'SSB' && $('#qMode').value !== 'AM' && $('#qMode').value !== 'FM';
  const body = { call: $('#qCall').value.trim(), freq: RT.active() ? RT.markHz(a.freq) : a.freq, mode: $('#qMode').value, qth: $('#qQth').value, rstS: $('#qRstS').value || (cw ? '599' : '59'), rstR: $('#qRstR').value || (cw ? '599' : '59'), name: $('#qName').value, grid: $('#qGrid').value, comment: $('#qComment').value, stx: $('#contestMode').checked ? $('#qStx').value : '', srx: $('#contestMode').checked ? $('#qSrx').value : '' };
  try { await api('/api/log', { method: 'POST', body }); toast(`${body.call} ✓`); clearQso(); return true; } catch (err) { toast(err.message, 'error'); return false; } finally { logBusy = false; }
}
const cwMode = () => { const a = act(); return !!a && /^CW/.test(a.mode); };
// In CW und RTTY sind beide RST-Felder mit 599 vorbelegt, eigene Eingaben bleiben stehen
function rstDefault() { for (const id of ['#qRstS', '#qRstR']) { const e = $(id); if (!e.value || e.value === '599') e.value = cwMode() || RT.active() ? '599' : ''; } }
function clearQso() { for (const id of ['qCall', 'qRstS', 'qRstR', 'qName', 'qQth', 'qGrid', 'qComment', 'qSrx']) $('#' + id).value = ''; $('#qInfo').innerHTML = ''; $('#qStx').value = ''; esmCall = ''; rstDefault(); $('#qCall').focus(); }

// ---------------- Admin / Einstellungen ----------------
const IARU_R1 = [[1.81, 2.0], [3.5, 3.8], [5.3515, 5.3665], [7.0, 7.2], [10.1, 10.15], [14.0, 14.35], [18.068, 18.168], [21.0, 21.45], [24.89, 24.99], [28.0, 29.7], [50.03, 51.0], [70.15, 70.2], [144.0, 146.0], [430.0, 440.0]];
const CLUSTERS = [['VE7CC', 'dxc.ve7cc.net', 23], ['NC7J', 'dxc.nc7j.com', 7373], ['RBN CW/RTTY', 'telnet.reversebeacon.net', 7000], ['RBN FT8/FT4', 'telnet.reversebeacon.net', 7001]];
const RADIO_TYPES = {
  flex: { label: 'FlexRadio', sub: '6000 / 8000 / Aurora', icon: '▦', def: 'Flex 6600' },
  k3s: { label: 'Elecraft K3 / K3S', sub: 'CAT + Soundkarte', icon: 'K3', def: 'K3S' },
  ft2000: { label: 'Yaesu FT-2000', sub: 'CAT + Soundkarte', icon: 'FT', def: 'FT-2000' },
  ic7300: { label: 'Icom IC-7300', sub: 'CI-V über USB + Soundkarte, Scope', icon: 'IC', def: 'IC-7300' },
  ft710: { label: 'Yaesu FT-710', sub: 'CAT über USB + Soundkarte, Scope', icon: 'FT', def: 'FT-710' },
  demo: { label: 'Demo-Radio', sub: 'Simulation zum Ausprobieren', icon: '◎', def: 'Demo' }
};
const ROTOR_TYPES = {
  'gs232-tcp': { label: 'GS-232 über Netzwerk', sub: 'z. B. microHAM ARCO', icon: '⟲' },
  'gs232-serial': { label: 'GS-232 über USB/RS232', sub: 'Yaesu GS-232A/B, kompatible', icon: '⟳' },
  prosistel: { label: 'Pro.Sis.Tel', sub: 'D/CBOX, RS232 über USB-Wandler', icon: 'PST' },
  rotctld: { label: 'Hamlib rotctld', sub: 'TCP', icon: 'H' },
  nodered: { label: 'Node-RED', sub: 'Tab „ML-Remote Rotor-API“', icon: 'NR' }
};
const AG_TYPES = { ag: { label: '4O3A Antenna Genius', sub: 'Stack Match / Output-Modul, TCP 9007', icon: 'AG', def: 'Antenna Genius' } };
const A = { devs: null };
const SER_TYPES = [['radio', 'k3s'], ['radio', 'ft2000'], ['rotor', 'gs232-serial'], ['rotor', 'prosistel']];   // Geräte hinter einem USB-Seriell-Wandler

async function adminLoad() {
  try {
    const [st, us, cf, tl, sl] = await Promise.all([api('/api/admin/status'), api('/api/admin/users'), api('/api/admin/config'), api('/api/admin/txlog'), api('/api/admin/syslog')]); await loadHw(true); renderUsb(); Upd.load();
    S.cfg = cf.config; S.adminStatus = st;
    renderDeviceCards(); fillStation(); fillCluster(); fillWavelogOverview(us.users, st); fillNetwork(); renderAdminUsers(us.users);
    $('#aStatus').innerHTML = `ML-Remote Linux ${esc(st.version || '')} · ${t('upBase')} ${esc(st.base || '')} · ${esc(cf.dataDir)}<br>${(st.radios || []).map(r => esc(r.name) + ': ' + (r.running ? esc(r.status) + (r.controller ? ' · ' + esc(r.controller) : '') : t('idleOff'))).join('<br>')}<br>${t('rotors')}: ${st.rotors.map(r => esc(r.name) + (r.connected ? ' ✓' : ' –')).join(', ') || '–'} · Cluster: ${st.cluster.enabled ? (st.cluster.connected ? '✓ ' : '… ') + esc(st.cluster.host) : '–'} · cty.dat: ${st.cty ? '✓' : '–'}<br>Clients: ${st.clients} · Uptime: ${Math.round(st.uptime / 60)} min<br>${esc(st.logfile || '')}`;
    const tb = $('#aTxlog tbody'); tb.innerHTML = '';
    for (const e of tl.entries) tb.append(h('tr', {}, h('td', { class: 'mono' }, e.ts.replace('T', ' ').slice(0, 19)), h('td', {}, e.radio || ''), h('td', {}, e.user), h('td', {}, e.kind), h('td', { class: 'mono' }, (e.freq / 1000).toFixed(1)), h('td', {}, e.mode), h('td', {}, e.sec + ' s'), h('td', {}, e.end)));
    $('#aSyslog').textContent = sl.lines.join('\n');
  } catch (e) { toast(e.message, 'error'); }
}
// ----- ZeroTier (Admin → Netzwerk) -----
const Zt = {
  async load() {
    clearTimeout(this.tm); if ($('#a-network').classList.contains('hidden') || S.view !== 'admin') return;
    if (!this.busy) { try { this.show(await api('/api/admin/zerotier')); } catch (e) { $('#ztForm').classList.add('hidden'); $('#ztInfo').classList.add('hidden'); $('#ztMsg').textContent = e.message; } }
    this.tm = setTimeout(() => this.load(), 4000);
  },
  show(z) {
    const on = !!z.net; $('#ztForm').classList.toggle('hidden', on); $('#ztInfo').classList.toggle('hidden', !on); if (!on) { if (!this.err) $('#ztMsg').textContent = ''; return; }
    this.off = z.online ? 0 : this.off || Date.now();   // kurz nach dem Start ist ZeroTier immer erst einige Sekunden offline
    const st = z.state === 'OK' && !z.ips.length ? 'NOIP' : z.state === 'REQUESTING_CONFIGURATION' && this.off && Date.now() - this.off > 25000 ? 'OFFLINE' : z.state, txt = t('zt_' + st), row = (a, ...b) => [h('dt', {}, a), h('dd', {}, ...b)], a = (u, x) => h('a', { href: u, target: '_blank', rel: 'noopener' }, x || u);
    const L = $('#ztList'); const key = JSON.stringify(z) + st + LANG; if (key === this.key) return; this.key = key; L.innerHTML = '';
    L.append(...row(t('ztNet'), (z.name ? z.name + ' · ' : '') + z.net), ...row(t('ztState'), h('b', { class: st === 'OK' ? 'okc' : 'warnc' }, txt === 'zt_' + st ? st : txt)), ...row(t('ztDev'), h('span', { class: 'mono' }, z.device || '–'), ...(st === 'ACCESS_DENIED' ? [' · ', a('https://my.zerotier.com/network/' + z.net, t('ztCentral'))] : [])));
    if (st === 'OK') for (const ip of z.ips) L.append(...row(t('ztAddr'), a(`http://${ip}:${z.http}`), ...(z.https ? [h('br'), a(`https://${ip}:${z.https}`), ` (${t('ztMic')})`] : [])));
    $('#ztMsg').textContent = '';
  },
  async act(opt, msg) { this.busy = true; this.err = false; $('#ztGo').disabled = $('#ztOff').disabled = true; $('#ztMsg').textContent = msg; try { await api('/api/admin/zerotier', opt); $('#ztMsg').textContent = ''; } catch (e) { this.err = true; $('#ztMsg').textContent = e.message; } this.busy = false; $('#ztGo').disabled = $('#ztOff').disabled = false; this.load(); },
  init() {
    $('#ztForm').onsubmit = (e) => { e.preventDefault(); this.act({ method: 'POST', body: { id: $('#ztId').value } }, t('ztNow')); };
    $('#ztOff').onclick = () => { if (confirm(t('ztLeave', { n: $('#ztList dd').textContent }))) this.act({ method: 'DELETE' }, ''); };
  }
};
function showAdminTab(id) {
  if (!$('#a-' + id)) id = 'devices';
  $$('#aTabs button').forEach(b => b.classList.toggle('act', b.dataset.a === id));
  $$('.apane').forEach(p => p.classList.toggle('hidden', p.id !== 'a-' + id));
  if (location.hash !== '#' + id) history.replaceState({}, '', '/admin#' + id);
  if (id === 'network') Zt.load();
}
async function saveCfg(mut, okText) {
  const c = JSON.parse(JSON.stringify(S.cfg)); mut(c);
  const r = await api('/api/admin/config', { method: 'PUT', body: { config: c } });
  S.cfg = (await api('/api/admin/config')).config;
  if (okText !== false) toast(okText || t('wlSaved'));
  return r;
}

// ----- Geräte-Karten -----
function devSummary(d) {
  if (d.type === 'flex') return d.ip ? 'IP ' + d.ip : t('autoFind');
  if (d.type === 'k3s' || d.type === 'ft2000' || d.type === 'ic7300' || d.type === 'ft710') return [hwName('serial', d.port) || t('noPort'), d.baud + ' Bd', d.audioIn ? '🎙 ' + hwName('in', d.audioIn) : ''].filter(Boolean).join(' · ');
  if (d.type === 'gs232-serial' || d.type === 'prosistel') return (hwName('serial', d.serial) || t('noPort')) + ' · ' + (d.baud || 9600) + ' Bd';
  if (d.type === 'gs232-tcp' || d.type === 'rotctld') return (d.host || '?') + ':' + d.port;
  if (d.type === 'nodered') return (d.url || '?').replace(/^https?:\/\//, '') + ' · ' + (d.remoteId || '?');
  return '';
}
function renderDeviceCards() {
  if (!S.cfg) return;
  const rc = $('#radioCards'); rc.innerHTML = '';
  for (const d of S.cfg.radios) {
    const live = (S.radios.list || []).find(x => x.id === d.id) || {}, ty = RADIO_TYPES[d.type] || {};
    const isAct = d.id === S.radioId, rot = null;
    const st = live.off ? `<span class="badge" title="${t('radioOffT')}">${t('radioOff')}</span>` : live.connected ? `<span class="badge ok">● ${t('connected')}${live.controller ? ' · ' + esc(live.controller) : ''}</span>` : live.on ? `<span class="badge ok">${t('radioOn')}</span>` : `<span class="badge">${t('idleOff')}</span>`;
    const card = h('div', { class: 'devcard' + (isAct ? ' act' : '') },
      h('div', { class: 'devicon' }, ty.icon || '?'),
      h('div', { class: 'devbody' }, h('b', {}, d.name), h('div', { class: 'muted small' }, ty.label || d.type), h('div', { class: 'small mono' }, devSummary(d)), rot ? h('div', { class: 'small muted' }, '⟲ ' + rot.name) : '', h('div', { class: 'small' }, isAct ? h('span', { class: 'badge acc' }, t('yourRadio')) : '', ' ', d.pgxlEnabled || (d.pgxlEnabled === undefined && d.type === 'flex') ? h('span', { class: 'badge' }, 'PGXL') : '')),
      h('div', { class: 'devbtns' },
        isAct ? '' : h('button', { class: 'btn small primary', onclick: () => wsSend({ t: 'select', id: d.id }) }, t('useRadio')),
        h('button', { class: 'btn small', onclick: () => openDevDlg('radio', d) }, t('edit')),
        h('button', { class: 'btn small ghost', onclick: () => delDev('radios', d) }, t('del'))));
    if (st) $('.devbody div:last-child', card).insertAdjacentHTML('beforeend', st);
    rc.append(card);
  }
  rc.append(h('button', { class: 'devcard add', onclick: () => openDevDlg('radio', null) }, h('span', { class: 'plus' }, '+'), t('addRadio').replace('+ ', '')));
  const oc = $('#rotorCards'); oc.innerHTML = '';
  for (const d of S.cfg.rotors) {
    const ty = ROTOR_TYPES[d.type] || {}; const live = S.rotors.get(d.id);
    oc.append(h('div', { class: 'devcard' }, h('div', { class: 'devicon' }, ty.icon || '⟲'),
      h('div', { class: 'devbody' }, h('b', {}, d.name), h('div', { class: 'muted small' }, ty.label || d.type), h('div', { class: 'small mono' }, devSummary(d)),
        (d.antennas || []).length ? h('div', { class: 'small muted' }, d.antennas.map(a => a.name + (a.offset ? ' (+' + a.offset + '°)' : '')).join(' · ')) : '',
        h('div', { class: 'small' }, live && live.connected ? h('span', { class: 'badge ok' }, `● ${t('connected')} · ${live.az ?? '?'}°`) : h('span', { class: 'badge warn' }, '● offline'))),
      h('div', { class: 'devbtns' }, h('button', { class: 'btn small', onclick: () => openDevDlg('rotor', d) }, t('edit')), h('button', { class: 'btn small ghost', onclick: () => delDev('rotors', d) }, t('del')))));
  }
  oc.append(h('button', { class: 'devcard add', onclick: () => openDevDlg('rotor', null) }, h('span', { class: 'plus' }, '+'), t('addRotor')));
  const gc = $('#agCards'); gc.innerHTML = '';
  for (const d of S.cfg.ags || []) {
    const live = (S.stacks || []).find(x => x.id === d.id);
    gc.append(h('div', { class: 'devcard' }, h('div', { class: 'devicon' }, 'AG'),
      h('div', { class: 'devbody' }, h('b', {}, d.name), h('div', { class: 'small mono' }, d.host + ':' + d.port),
        live && live.connected ? h('div', { class: 'small muted' }, live.groups.map(g => g.name).join(' · ') || t('noStack')) : '',
        h('div', { class: 'small' }, live && live.connected ? h('span', { class: 'badge ok' }, '● ' + t('connected')) : h('span', { class: 'badge warn', title: live ? live.error : '' }, '● ' + (live && live.error ? live.error : 'offline')))),
      h('div', { class: 'devbtns' }, h('button', { class: 'btn small', onclick: () => openDevDlg('ag', d) }, t('edit')), h('button', { class: 'btn small ghost', onclick: () => delDev('ags', d) }, t('del')))));
  }
  gc.append(h('button', { class: 'devcard add', onclick: () => openDevDlg('ag', null) }, h('span', { class: 'plus' }, '+'), t('addAg')));
  renderIlk();
}
// Interlock Optibeam: an/aus und Stack-Tasten auf 10/15/20 m, an denen der Optibeam beteiligt ist
function renderIlk() {
  const box = $('#ilkBox'), c = S.cfg.interlock || { enabled: false, opti: {} }; box.innerHTML = ''; if (!(S.cfg.ags || []).length) return box.append(h('p', { class: 'muted small' }, t('ilkNoAg')));
  const save = (mut) => saveCfg(x => { x.interlock = x.interlock || { enabled: false, opti: {} }; x.interlock.opti = x.interlock.opti || {}; mut(x.interlock); }).then(renderIlk).catch(e => { toast(e.message, 'error'); renderIlk(); });
  box.append(h('label', { class: 'chk' }, h('input', { type: 'checkbox', id: 'ilkOn', checked: c.enabled ? '' : null, onchange: (e) => save(i => { i.enabled = e.target.checked; }) }), ' ', t('ilkOn')));
  for (const d of S.cfg.ags) {
    const live = (S.stacks || []).find(x => x.id === d.id), marks = (c.opti || {})[d.id] || [], ok = live && live.groups.length;
    if (!ok) { box.append(h('p', { class: 'muted small' }, d.name + ': ' + t('ilkOffline'))); continue; }
    const gs = live.groups.filter(g => g.bands.some(i => { const b = live.bands.find(x => x.idx === i); return b && [14.2e6, 21.2e6, 28.5e6].some(f => f >= b.lo && f <= b.hi); }));
    if (!gs.length) box.append(h('p', { class: 'muted small' }, d.name + ': ' + t('noStack')));
    for (const g of gs) box.append(h('div', { class: 'ilkgrp' }, h('b', {}, g.name), ...g.outputs.map(o => h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: marks.includes(o.num) ? '' : null, onchange: (e) => save(i => { const l = new Set(i.opti[d.id] || []); e.target.checked ? l.add(o.num) : l.delete(o.num); i.opti[d.id] = [...l]; }) }), ' ', o.name))));
  }
}
async function delDev(list, d) {
  if (!confirm(t('confirmDel') + ' ' + d.name)) return;
  try { await saveCfg(c => { c[list] = c[list].filter(x => x.id !== d.id); }); renderDeviceCards(); } catch (e) { toast(e.message, 'error'); }
}

// ----- Angesteckte USB-Geräte: Liste kommt beim Laden und bei jeder Änderung vom Gateway -----
function onUsb(m) {
  A.devs = { devs: m.devs || [], serial: m.serial || [], audio: m.audio || [] };
  if (S.view === 'admin') { renderUsb(); if (S.cfg) renderDeviceCards(); }
  if ($('#devDlg').open) $$('#devFields select[data-hw]').forEach(fillHw);   // offener Dialog: Auswahllisten sofort nachführen
}
function renderUsb() {
  const box = $('#usbCards'), l = (A.devs && A.devs.devs) || []; if (!box) return; box.innerHTML = '';
  if (!l.length) return box.append(h('p', { class: 'muted small' }, t('usbNone')));
  const ICON = { ic7300: 'IC', ft710: 'FT', serial: '232', audio: '🔊', sdr: 'SDR' };
  for (const g of l) {
    const known = !!RADIO_TYPES[g.kind], used = (g.usedBy || []).join(', ');
    box.append(h('div', { class: 'devcard usb' }, h('div', { class: 'devicon' }, ICON[g.kind] || 'USB'),
      h('div', { class: 'devbody' }, h('b', {}, g.label), h('div', { class: 'muted small' }, [g.serial, t('usbSocket') + ' ' + g.where].filter(Boolean).join(' · ')),
        g.kind === 'audio' ? h('div', { class: 'small muted' }, t('usbSound')) : g.kind === 'sdr' ? h('div', { class: 'small muted' }, t('usbSdr')) : '',
        h('div', { class: 'small' }, used ? h('span', { class: 'badge ok' }, t('usbUsed', { n: used })) : g.busy ? h('span', { class: 'badge warn' }, t('usbBusy', { n: g.busy })) : h('span', { class: 'badge' }, t('usbFree')))),
      h('div', { class: 'devbtns' }, !used && (known || g.kind === 'serial') ? h('button', { class: 'btn small primary', onclick: () => setupUsb(g) }, t('usbSetup')) : '')));
  }
}
// Neues Gerät aus der USB-Liste anlegen: Ports und Soundkarte sind schon ausgewählt
function setupUsb(g) {
  const start = (kind, type) => {
    openDevDlg(kind, null); $('#devTypes').innerHTML = ''; $('#devSave').classList.remove('hidden');
    const pre = kind === 'rotor' ? { serial: g.port } : { port: g.port, cwPort: g.cwPort, audioIn: g.audioIn, audioOut: g.audioOut }; for (const k of Object.keys(pre)) if (!pre[k]) delete pre[k];
    buildDevFields(kind, type, pre);
  };
  if (g.kind !== 'serial') return start('radio', g.kind);
  openDevDlg('radio', null); $('#devTitle').textContent = t('usbPick'); $('#devTypes').innerHTML = '';
  for (const [kind, k] of SER_TYPES) { const ty = (kind === 'radio' ? RADIO_TYPES : ROTOR_TYPES)[k]; $('#devTypes').append(h('button', { type: 'button', class: 'typetile', onclick: () => start(kind, k) }, h('span', { class: 'devicon' }, ty.icon), h('b', {}, ty.label), h('span', { class: 'muted small' }, ty.sub))); }
}
// Auswahlliste für Port oder Soundkarte (kind: serial, in, out); ein eingetragenes, gerade nicht angestecktes Gerät bleibt erhalten
function hwItems(kind) { const d = A.devs || {}; return kind === 'serial' ? (d.serial || []).map(x => [x.path, x.name + (x.busy ? ' · ' + t('usbBusy', { n: x.busy }) : '')]) : (d.audio || []).filter(x => x[kind]).map(x => [x.id, x.name]); }
function hwName(kind, v) { if (!v) return ''; const x = hwItems(kind).find(i => i[0] === v); return x ? x[1] : t('hwGone', { n: kind === 'serial' ? v.replace(/^.*\//, '') : v.replace(/ \[[^\]]*\]$/, '') }); }
function fillHw(s) {
  const k = s.dataset.hw, cur = s.dataset.v || '', items = hwItems(k), o = (v, l) => h('option', { value: v, selected: v === cur }, l);
  s.replaceChildren(o('', t(s.required ? 'hwNone' : 'hwOff')), ...items.map(([v, l]) => o(v, l)), ...(cur && !items.some(i => i[0] === cur) ? [o(cur, hwName(k, cur))] : []), ...(k === 'serial' ? [h('option', { value: '__own' }, t('hwOwn'))] : []));
  s.value = cur;
}
function hwSel(name, kind, cur, req) {
  const s = h('select', { name, 'data-hw': kind }); s.required = !!req; s.dataset.v = cur || ''; fillHw(s);
  s.onchange = () => { if (s.value === '__own') { const p = (prompt(t('hwOwnQ'), s.dataset.v || '/dev/') || '').trim(); s.dataset.v = /^\/dev\/\S+$/.test(p) ? p : s.dataset.v; fillHw(s); } else s.dataset.v = s.value; };
  return s;
}

// ----- Update -----
const Upd = {
  st: null,
  async load() { try { this.show(await api('/api/admin/update')); } catch (e) { $('#upMsg').textContent = e.message; } },
  show(st) {
    this.st = st; const x = st.staged, v = (s) => s.split('.').reduce((a, n) => a * 1000 + +n, 0);
    this.online(st); $('#upNow').textContent = `${t('upNow')}: ML-Remote Linux ${st.version} (${t('upBase')} ${st.base})`;
    $('#upPick').classList.toggle('hidden', !st.supported); $('#upBtn').classList.toggle('hidden', !st.supported); $('#upBtn').disabled = !x || x.needRoot;
    $('#upFileCard').classList.toggle('hidden', !st.supported); if (!st.supported) return void ($('#upOnMsg').textContent = t('upOff'));
    const p = x && { o: st.version, n: x.version, s: Math.round(x.size / 1e6) };
    $('#upMsg').textContent = x ? (x.needRoot ? t('upRoot') : t(v(x.version) === v(st.version) ? 'upSame' : v(x.version) < v(st.version) ? 'upOlder' : 'upNew', p)) : st.rollback ? t('upBack', { n: st.rollback }) : '';
  },
  // Update von GitHub
  online(st) {
    const f = st.found, j = st.job, run = j && !/^(done|error)$/.test(j.step), msg = $('#upOnMsg'), n = $('#upNotes');
    $('#upSearch').classList.toggle('hidden', !st.supported); $('#upSearch').disabled = !!run; $('#upGo').classList.toggle('hidden', !(f && f.newer) || !!run); $('#upOnBar').classList.toggle('hidden', !(run && j.step === 'download'));
    if (f && f.newer && f.notes) { n.textContent = f.notes; n.classList.remove('hidden'); } else n.classList.add('hidden');
    if (run) { const p = +j.text || 0; $('#upOnBar').value = p; msg.textContent = j.step === 'download' ? t('upDl', { p }) : t(j.step === 'wait' ? 'upWait' : 'upInst'); if (!this.watching) this.watch(); }
    else msg.textContent = this.oErr ? this.oErr : f ? t(f.newer ? 'upAvail' : 'upNone', { n: f.version, s: Math.round(f.size / 1e6) }) : j && j.step === 'error' ? t('upErr', { e: j.text }) : '';
  },
  async search() {
    $('#upSearch').disabled = true; this.oErr = ''; $('#upOnMsg').textContent = t('upSearching');
    try { this.show(await api('/api/admin/update/search', { method: 'POST' })); } catch (e) { $('#upOnMsg').textContent = e.message; } $('#upSearch').disabled = false;
  },
  async go() {
    if (!confirm(t('upAsk', { n: this.st.found.version }))) return; $('#upGo').classList.add('hidden'); $('#upSearch').disabled = true; this.oErr = ''; $('#upOnMsg').textContent = t('upDl', { p: 0 });
    try { await api('/api/admin/update/online', { method: 'POST' }); } catch (e) { this.oErr = e.message; return this.load(); } this.watch();
  },
  // Fortschritt verfolgen; antwortet das Gateway zwischendurch nicht, läuft danach die neue (oder wieder die alte) Version: neu laden
  watch() {
    if (this.watching) return; this.watching = true; let down = false; const t0 = Date.now(), poll = async () => {
      let r = null; try { r = await fetch('/api/admin/update', { cache: 'no-store' }); } catch {}
      if (!r || r.status >= 500) down = true;
      else if (down || r.status === 401) return location.reload();
      else if (r.ok) { const st = await r.json(); if (!st.job || /^(done|error)$/.test(st.job.step)) { this.watching = false; if (st.job && st.job.step === 'error') this.oErr = t('upErr', { e: st.job.text }); return this.show(st); } this.show(st); }
      if (down && Date.now() - t0 > 600000) $('#upOnMsg').textContent = t('upSlow'); setTimeout(poll, 1000);
    }; setTimeout(poll, 1000);
  },
  send(f) {
    const bar = $('#upBar'), msg = $('#upMsg'), x = new XMLHttpRequest(); $('#upBtn').disabled = true; $('#upFile').disabled = true; bar.classList.remove('hidden'); bar.value = 0;
    const end = (err) => { bar.classList.add('hidden'); $('#upFile').disabled = false; if (err) { msg.textContent = err; if (this.st) this.st.staged = null; } };
    x.upload.onprogress = (e) => { const p = e.lengthComputable ? Math.round(e.loaded / e.total * 100) : 0; bar.value = p; msg.textContent = p < 100 ? t('upSend', { p }) : t('upCheck'); };
    x.onerror = () => end(t('upSlow')); x.onload = () => { let r = {}; try { r = JSON.parse(x.responseText); } catch {} if (x.status === 200) { end(); this.show(r); } else end(r.error || 'HTTP ' + x.status); };
    x.open('POST', '/api/admin/update/upload'); x.setRequestHeader('Content-Type', 'application/octet-stream'); x.send(f);
  },
  async run() {
    const n = this.st.staged.version; if (!confirm(t('upAsk', { n }))) return;
    $('#upBtn').disabled = true; $('#upFile').disabled = true; $('#upMsg').textContent = t('upRun');
    try { await api('/api/admin/update/install', { method: 'POST' }); } catch (e) { $('#upMsg').textContent = e.message; $('#upFile').disabled = false; return; }
    // Warten, bis das Gateway weg war und wieder antwortet; dann neu laden (danach neu anmelden)
    let down = false; const t0 = Date.now(), poll = async () => {
      let ok = false; try { const r = await fetch('/api/status', { cache: 'no-store' }); ok = r.ok; } catch {}
      if (!ok) down = true; else if (down || Date.now() - t0 > 30000) return location.reload();
      if (Date.now() - t0 > 240000) $('#upMsg').textContent = t('upSlow'); setTimeout(poll, 1000);
    }; setTimeout(poll, 800);
  },
  init() { $('#upSearch').onclick = () => this.search(); $('#upGo').onclick = () => this.go(); $('#upFile').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) this.send(f); }; $('#upBtn').onclick = () => this.run(); }
};

// ----- Dialog: Gerät anlegen / bearbeiten -----
async function loadHw(force) {
  if (A.devs && !force) return A.devs;
  try { A.devs = await api('/api/admin/devices'); } catch { A.devs = { devs: [], audio: [], serial: [] }; }
  return A.devs;
}
function fld(name, label, input, cls) { return h('label', { class: cls || '' }, h('span', {}, label), input); }
function dl(id, values) { return h('datalist', { id }, ...values.map(v => h('option', { value: v.value ?? v }, v.label ?? ''))); }

function openDevDlg(kind, dev) {
  const types = kind === 'radio' ? RADIO_TYPES : kind === 'ag' ? AG_TYPES : ROTOR_TYPES;
  $('#devErr').textContent = ''; $('#devExtra').innerHTML = '';
  const dlg = $('#devDlg'); dlg.dataset.kind = kind; dlg.dataset.id = dev ? dev.id : ''; if (AuLvl.id) AuLvl.watch('');
  if (dev) { $('#devTitle').textContent = t('edit') + ': ' + dev.name; $('#devTypes').innerHTML = ''; buildDevFields(kind, dev.type, dev); $('#devSave').classList.remove('hidden'); }
  else {
    $('#devTitle').textContent = kind === 'radio' ? t('newRadio') : t('newRotor'); $('#devFields').innerHTML = ''; $('#devSave').classList.add('hidden');
    $('#devTypes').innerHTML = '';
    for (const [k, ty] of Object.entries(types)) $('#devTypes').append(h('button', { type: 'button', class: 'typetile', onclick: () => { $('#devTypes').innerHTML = ''; buildDevFields(kind, k, null); $('#devSave').classList.remove('hidden'); } }, h('span', { class: 'devicon' }, ty.icon), h('b', {}, ty.label), h('span', { class: 'muted small' }, ty.sub)));
  }
  dlg.showModal();
}

// Abschnitt mit Ein/Aus-Schalter (Felder bleiben erhalten, auch wenn ausgeschaltet)
function devSection(name, title, on, hint, ...fields) {
  const body = h('div', { class: 'fgrid' + (on ? '' : ' hidden') }, ...fields.filter(Boolean), hint ? h('div', { class: 'small muted wide' }, hint) : '');
  return h('div', { class: 'wide devsec' }, h('label', { class: 'switch' }, h('input', { type: 'checkbox', name, checked: !!on, onchange: (e) => body.classList.toggle('hidden', !e.target.checked) }), ' ' + title), body);
}
const sel = (name, cur, opts) => h('select', { name }, ...opts.map(o => { const [val, lbl] = Array.isArray(o) ? o : [o, o]; return h('option', { value: val, selected: String(cur) === String(val) }, lbl); }));
const chk = (name, on, label) => h('label', { class: 'switch small' }, h('input', { type: 'checkbox', name, checked: !!on }), ' ' + label);
const R820 = [0.0, 0.9, 1.4, 2.7, 3.7, 7.7, 8.7, 12.5, 14.4, 15.7, 16.6, 19.7, 20.7, 22.9, 25.4, 28.0, 29.7, 32.8, 33.8, 36.4, 37.2, 38.6, 40.2, 42.1, 43.4, 43.9, 44.5, 48.0, 49.6];
// Flex: abweichende Antennenanschlüsse pro Band (z. B. 2 m → XVTA); leer = allgemeine Einstellung
function antBandEditor(cur, txOpts, rxOpts, L) {
  const dflt = ['', L('— allgemein —', '— general —')];
  const rows = ANT_BANDS.map(([b]) => {
    const e = cur[b] || {};
    const s = (k, opts) => { const el = sel('', e[k] || '', [dflt, ...opts]); el.removeAttribute('name'); el.dataset.ab = b; el.dataset.k = k; return el; };
    return h('div', { class: 'abrow' }, h('b', {}, b), s('tx', txOpts), s('rx', rxOpts));
  });
  const n = Object.keys(cur).length;
  return h('details', { class: 'wide devsec', id: 'antBandEd', open: n > 0 },
    h('summary', {}, L('Antennen abweichend pro Band', 'Antenna ports per band') + (n ? ` (${n})` : '')),
    h('div', { class: 'small muted' }, L('Wechselt ein Slice auf ein Band mit Eintrag, schaltet ML-Remote dessen Anschlüsse um; andere Bänder nutzen TX/RX von oben. Ist „Feste Antennenanschlüsse“ an, wird gegen den Anschluss des jeweiligen Bandes geprüft. RX gilt für alle Slices und richtet sich nach dem Band des Sende-Slice.',
      'When a slice moves to a band listed here, ML-Remote switches its ports; other bands use TX/RX above. With "Fixed antenna ports" on, the band\'s ports are enforced. RX applies to all slices and follows the band of the TX slice.')),
    h('div', { class: 'abrow abhead small muted' }, h('span', {}, L('Band', 'Band')), h('span', {}, 'TX'), h('span', {}, 'RX')), ...rows);
}
function antBandCollect() {
  const o = {};
  $$('#antBandEd select[data-ab]').forEach(el => { if (!el.value) return; (o[el.dataset.ab] = o[el.dataset.ab] || {})[el.dataset.k] = el.value; });
  return o;
}
// Eichung des Panadapters: Werte von Hand oder per Messung am S-Meter (nur bei gespeicherten, verbundenen Geräten)
function panCalFields(stick, v, L) {
  const num = (name) => h('input', { name, type: 'number', min: -150, max: 150, step: 0.1, value: v(name, '') ?? '', placeholder: L('nicht geeicht', 'not calibrated') });
  const id = $('#devDlg').dataset.id, out = h('span', { class: 'small', id: 'panCalMsg' });
  const btn = h('button', { type: 'button', class: 'btn small', id: 'panCalBtn', disabled: !id, onclick: async () => {
    btn.disabled = true; out.className = 'small muted'; out.textContent = t('panCalRun');
    try { const r = await api('/api/admin/pancal', { method: 'POST', body: { id } }); $(`#devFields [name=${r.key}]`).value = r.cal; out.className = 'small ok'; out.textContent = t('panCalOk', { s: r.smeter, f: r.floor }); }
    catch (e) { out.className = 'small auwarn'; out.textContent = e.message; }
    btn.disabled = false;
  } }, L('Panadapter eichen', 'Calibrate panadapter'));
  return [fld('panCal', stick ? L('Eichwert Direct Sampling (dB)', 'Calibration direct sampling (dB)') : L('Eichwert (dB)', 'Calibration (dB)'), num('panCal')),
    stick ? fld('panCalHi', L('Eichwert Tuner, bei 0 dB Verstärkung (dB)', 'Calibration tuner, at 0 dB gain (dB)'), num('panCalHi')) : null,
    h('div', { class: 'wide row' }, btn, out), h('div', { class: 'small muted wide' }, t(stick ? 'panCalHint' : 'panCalHintScope'))];
}
function extraSections(type, v) {
  const L = (de, en) => (LANG === 'de' ? de : en), out = [];
  const ic = type === 'ic7300', f7 = type === 'ft710', scp = ic || f7, cat = type === 'k3s' || type === 'ft2000' || scp, fullEmu = cat;   // scp: eigenes Scope, nur eine Antenne
  // Feste Antennenanschlüsse (nur hier änderbar)
  const txOpts = cat ? ['ANT1', 'ANT2'] : ['ANT1', 'ANT2', 'XVTA', 'XVTB'];
  const rxOpts = cat ? [['TX', L('wie TX-Antenne', 'same as TX antenna')], ['RXANT', L('RX-ANT-Eingang', 'RX ANT input')]] : ['ANT1', 'ANT2', 'RX_A', 'RX_B', 'XVTA', 'XVTB'];
  if (!scp) out.push(devSection('antLock', L('Feste Antennenanschlüsse', 'Fixed antenna ports'), v('antLock', false), t('antLockHint'),
    fld('antTx', 'TX', sel('antTx', v('antTx', 'ANT1'), txOpts)),
    fld('antRx', 'RX', sel('antRx', v('antRx', cat ? 'RXANT' : 'RX_A'), rxOpts))));
  if (type === 'flex') out.push(antBandEditor(v('antBands', {}) || {}, txOpts, rxOpts, L));
  if (!cat) return out;
  out.push(fld('maxPower', L('Maximale Leistung (W)', 'Max. power (W)'), h('input', { name: 'maxPower', type: 'number', min: 5, max: 200, value: v('maxPower', 100) })));
  // Tastung über eigene COM-Ports (microHAM)
  const com = (name) => hwSel(name, 'serial', v(name, ''));
  const kBody = h('div', { class: 'fgrid' },
    fld('pttMode', 'PTT', sel('pttMode', v('pttMode', 'cat'), [['cat', ic ? L('CI-V-Befehl', 'CI-V command') : L('CAT-Befehl (TX;)', 'CAT command (TX;)')], ['com', L('USB-Port (RTS/DTR)', 'USB port (RTS/DTR)')]])),
    fld('pttPort', L('PTT-Port', 'PTT port'), com('pttPort')),
    fld('pttLine', L('PTT-Leitung', 'PTT line'), sel('pttLine', v('pttLine', 'RTS'), ['RTS', 'DTR'])),
    chk('pttInvert', v('pttInvert', false), L('PTT invertiert', 'PTT inverted')),
    fld('cwMode', 'CW', sel('cwMode', v('cwMode', f7 ? 'com' : 'cat'), [['cat', type === 'k3s' ? L('CAT (KY)', 'CAT (KY)') : ic ? L('CI-V (CW-Text)', 'CI-V (CW text)') : L('aus (kein CW-Text)', 'off (no CW text)')], ['winkey', 'WinKeyer'], ['com', L('CW-Port (Tastleitung)', 'CW port (keying line)')]])),
    fld('wkPort', L('WinKeyer-Port', 'WinKeyer port'), com('wkPort')),
    fld('wkPaddle', L('Paddle am Maestro', 'Paddle at the Maestro'), sel('wkPaddle', v('wkPaddle', 'direct'), [['direct', L('direkt', 'direct')], ['text', L('als Text (verzögert)', 'as text (delayed)')]])),
    fld('cwPort', f7 ? L('CW-Port („Standard COM Port“)', 'CW port (“Standard COM Port”)') : L('CW-Port', 'CW port'), com('cwPort')),
    fld('cwLine', L('CW-Leitung', 'CW line'), sel('cwLine', v('cwLine', 'DTR'), ['DTR', 'RTS'])),
    chk('cwInvert', v('cwInvert', false), L('CW invertiert', 'CW inverted')),
    fld('cwPttLead', L('PTT-Vorlauf CW-Port (ms)', 'PTT lead CW port (ms)'), h('input', { name: 'cwPttLead', type: 'number', min: 0, max: 500, value: v('cwPttLead', 20) })),
    fld('cwPttTail', L('PTT-Nachlauf CW-Port (ms)', 'PTT tail CW port (ms)'), h('input', { name: 'cwPttTail', type: 'number', min: 0, max: 2000, value: v('cwPttTail', 150) })),
    h('div', { class: 'small muted wide' }, t(f7 ? 'keyingHint710' : 'keyingHint')));
  const kShow = () => {
    const pm = $('[name=pttMode]', kBody).value, cm = $('[name=cwMode]', kBody).value;
    const vis = (n, on) => { const el = $(`[name=${n}]`, kBody); (el.closest('label.fld, .fld, label') || el).classList.toggle('hidden', !on); };
    for (const n of ['pttPort', 'pttLine', 'pttInvert']) vis(n, pm === 'com');
    vis('wkPort', cm === 'winkey'); vis('wkPaddle', cm === 'winkey');
    for (const n of ['cwPort', 'cwLine', 'cwInvert', 'cwPttLead', 'cwPttTail']) vis(n, cm === 'com');
  };
  $('[name=pttMode]', kBody).onchange = kShow; $('[name=cwMode]', kBody).onchange = kShow; setTimeout(kShow);
  out.push(h('div', { class: 'wide devsec' }, h('b', {}, L('Tastung (PTT / CW)', 'Keying (PTT / CW)')), kBody));
  // IC-7300 und FT-710: Spektrum und Wasserfall aus dem Scope des Geräts (statt SDR-Stick)
  if (scp) out.push(devSection('scopeEnabled', L('Spektrum/Wasserfall aus dem Scope des ', 'Spectrum/waterfall from the scope of the ') + (f7 ? 'FT-710' : 'IC-7300'), v('scopeEnabled', true), t(f7 ? 'scopeHint710' : 'scopeHint'),
    fld('sdrSpan', L('Spanne beim Start (Hz)', 'Initial span (Hz)'), h('input', { name: 'sdrSpan', type: 'number', min: 5000, max: 1000000, step: 1000, value: v('sdrSpan', 100000) })),
    ...panCalFields(false, v, L)));
  // SDR-Stick
  const gains = [[-1, L('automatisch', 'automatic')], ...R820.map(g => [Math.round(g * 10), g.toFixed(1) + ' dB'])];
  if (!scp) out.push(devSection('sdrEnabled', L('SDR-Stick als Panadapter (rtl_tcp)', 'SDR stick as panadapter (rtl_tcp)'), v('sdrEnabled', false), t('sdrHint'),
    chk('sdrAutoStart', v('sdrAutoStart', true), L('rtl_tcp automatisch starten', 'start rtl_tcp automatically')),
    fld('sdrDevice', L('Stick-Nummer', 'Device index'), h('input', { name: 'sdrDevice', type: 'number', min: 0, max: 9, value: v('sdrDevice', 0) })),
    fld('sdrHost', 'rtl_tcp Host', h('input', { name: 'sdrHost', value: v('sdrHost', '127.0.0.1') })),
    fld('sdrPort', 'Port', h('input', { name: 'sdrPort', type: 'number', min: 1, max: 65535, value: v('sdrPort', 1234) })),
    fld('sdrGain', L('Tuner-Verstärkung', 'Tuner gain'), sel('sdrGain', v('sdrGain', -1), gains)),
    chk('sdrDirect', v('sdrDirect', true), L('unter 24 MHz Direct Sampling (Q-Zweig)', 'direct sampling below 24 MHz (Q branch)')),
    chk('sdrInvert', v('sdrInvert', false), L('Spektrum spiegeln', 'mirror spectrum')),
    fld('sdrPpm', 'ppm', h('input', { name: 'sdrPpm', type: 'number', min: -200, max: 200, value: v('sdrPpm', 0) })),
    fld('sdrRate', L('Abtastrate', 'Sample rate'), sel('sdrRate', v('sdrRate', 2048000), [[1024000, '1,024 MS/s'], [2048000, '2,048 MS/s'], [2400000, '2,4 MS/s']])),
    fld('sdrSpan', L('Spanne beim Start (Hz)', 'Initial span (Hz)'), h('input', { name: 'sdrSpan', type: 'number', min: 5000, max: 1700000, step: 1000, value: v('sdrSpan', 100000) })),
    fld('sdrRef', L('Referenz oben (dBFS)', 'Top reference (dBFS)'), h('input', { name: 'sdrRef', type: 'number', min: -120, max: 20, value: v('sdrRef', -30) })),
    fld('sdrRange', L('Bereich (dB)', 'Range (dB)'), h('input', { name: 'sdrRange', type: 'number', min: 20, max: 150, value: v('sdrRange', 80) })),
    ...panCalFields(true, v, L)));
  // Flex-Emulation für die PGXL
  out.push(devSection('fxEnabled', fullEmu ? L('Flex-Emulation (PGXL, Maestro/AetherSDR)', 'Flex emulation (PGXL, Maestro/AetherSDR)') : L('Flex-Emulation für die PGXL', 'Flex emulation for the PGXL'), v('fxEnabled', false), type === 'k3s' ? t('fxHintK3') : ic ? t('fxHintIc') : f7 ? t('fxHint710') : type === 'ft2000' ? t('fxHintFt') : t('fxHint'),
    fld('fxName', L('Name (Nickname)', 'Nickname'), h('input', { name: 'fxName', value: v('fxName', 'ML-Remote'), maxlength: 30 })),
    fld('fxSerial', L('Seriennummer', 'Serial number'), h('input', { name: 'fxSerial', value: v('fxSerial', '2450-1213-6600-0301'), pattern: '^\\d{4}-\\d{4}-\\d{4}-\\d{4}$' })),
    fld('fxModel', L('Modell', 'Model'), sel('fxModel', v('fxModel', 'FLEX-6600'), ['FLEX-6400', 'FLEX-6600', 'FLEX-6700', 'FLEX-8400', 'FLEX-8600'])),
    fld('fxVersion', 'Version', h('input', { name: 'fxVersion', value: v('fxVersion', 'auto') })),
    fld('fxIp', L('Eigene IP-Adresse (leer = automatisch)', 'Own IP address (empty = auto)'), h('input', { name: 'fxIp', value: v('fxIp', ''), placeholder: '192.168.1.60', pattern: '^$|^[0-9.]+$' }))));
  // Denkovi-Relaiskarte
  const map = String(v('rlMap', '1,2,0,3,0,4,0,5,0,6,0')).split(',').map(x => parseInt(x, 10) || 0);
  const bands = ['160m', '80m', '60m', '40m', '30m', '20m', '17m', '15m', '12m', '10m', '6m'];
  const mapIn = h('input', { type: 'hidden', name: 'rlMap', value: map.join(',') });
  const upd = () => { mapIn.value = [...document.querySelectorAll('.rlmap select')].map(x => x.value).join(','); };
  const grid = h('div', { class: 'rlmap wide' }, ...bands.map((b, i) => h('label', { class: 'small' }, h('span', {}, b), h('select', { onchange: upd }, ...[0, 1, 2, 3, 4, 5, 6, 7, 8].map(r => h('option', { value: r, selected: map[i] === r }, r ? 'R' + r : '–'))))));
  out.push(devSection('rlEnabled', L('Bandumschaltung Denkovi (SNMP)', 'Band switching Denkovi (SNMP)'), v('rlEnabled', false), t('rlHint'),
    fld('rlIp', L('IP-Adresse', 'IP address'), h('input', { name: 'rlIp', value: v('rlIp', ''), placeholder: '192.168.1.70' })),
    fld('rlCommunity', 'Community', h('input', { name: 'rlCommunity', value: v('rlCommunity', 'private') })),
    fld('rlOid', 'OID', h('input', { name: 'rlOid', value: v('rlOid', '.1.3.6.1.4.1.19865.1.2.1.33.0') }), 'wide'),
    grid, mapIn,
    chk('rlUnassignedOff', v('rlUnassignedOff', false), L('Bänder ohne Relais: alle aus', 'bands without relay: all off')),
    chk('rlOffOnExit', v('rlOffOnExit', true), L('beim Trennen alle Relais aus', 'all relays off on disconnect')),
    fld('rlWatchdog', L('Watchdog ohne CAT (s)', 'Watchdog without CAT (s)'), h('input', { name: 'rlWatchdog', type: 'number', min: 3, max: 120, value: v('rlWatchdog', 10) }))));
  return out;
}
async function buildDevFields(kind, type, dev) {
  const F = $('#devFields'); F.innerHTML = ''; F.dataset.type = type;
  const v = (k, def) => dev && dev[k] !== undefined && dev[k] !== '' ? dev[k] : def;
  const ty = (kind === 'radio' ? RADIO_TYPES : kind === 'ag' ? AG_TYPES : ROTOR_TYPES)[type];
  $('#devTitle').textContent = ($('#devDlg').dataset.id ? t('edit') + ': ' : '') + ty.label;
  F.append(fld('name', t('devName'), h('input', { name: 'name', required: true, maxlength: 40, value: v('name', ty.def || ty.label) }), 'wide'));
  if (type === 'flex') {
    F.append(fld('ip', t('ipAddr'), h('input', { name: 'ip', value: v('ip', ''), placeholder: '192.168.1.50', pattern: '^$|^[0-9.]+$|^[A-Za-z0-9.\\-]+$' }), 'wide'));
    const box = h('div', { class: 'wide findbox' }, h('button', { type: 'button', class: 'btn small', onclick: findFlex }, '🔍 ' + t('findFlex')), h('span', { class: 'muted small', id: 'findInfo' }, t('findHint')), h('div', { id: 'findList', class: 'findlist' }));
    F.append(box);
    F.append(h('details', { class: 'wide' }, h('summary', { class: 'small muted' }, t('advanced')), h('div', { class: 'fgrid' },
      fld('udpPort', t('udpPort'), h('input', { name: 'udpPort', type: 'number', min: 0, max: 65535, value: v('udpPort', 4993) })),
      fld('startFreq', t('startFreq'), h('input', { name: 'startFreq', type: 'number', step: '0.001', value: v('startFreq', 14.2) })),
      fld('station', t('flexStation'), h('input', { name: 'station', value: v('station', 'ML-Remote'), maxlength: 30, pattern: '^[A-Za-z0-9_\\-]*$' })))));
  }
  if (type === 'k3s' || type === 'ft2000' || type === 'ic7300' || type === 'ft710' || type === 'gs232-serial' || type === 'prosistel') {
    const isRot = kind === 'rotor';
    F.append(h('div', { class: 'muted small wide', id: 'hwLoading' }, t('loadingHw')));
    const hw = await loadHw();
    $('#hwLoading')?.remove();
    F.append(fld('port', t('comPort'), hwSel(isRot ? 'serial' : 'port', 'serial', v(isRot ? 'serial' : 'port', ''), true), 'wide'));
    if (type === 'prosistel') F.append(h('div', { class: 'muted small wide' }, t('psHint')));
    const bauds = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200];
    const defB = type === 'k3s' || type === 'ft710' ? 38400 : type === 'ft2000' ? 4800 : type === 'ic7300' ? 115200 : 9600;
    if (type !== 'prosistel') F.append(fld('baud', t('baud'), h('select', { name: 'baud' }, ...bauds.map(b => h('option', { value: b, selected: +v('baud', defB) === b }, b)))));
    const DIGM = { k3s: [['DATA', 'DATA'], ['DATA-R', 'DATA-R'], ['USB', 'USB'], ['LSB', 'LSB']], ft2000: [['PKT-U', 'PKT-U'], ['PKT-L', 'PKT-L'], ['USB', 'USB'], ['LSB', 'LSB']],
      ic7300: [['DATA', 'DATA (USB-D)'], ['DATA-R', 'DATA-R (LSB-D)'], ['USB', 'USB'], ['LSB', 'LSB']],
      ft710: [['DATA', 'DATA (DATA-U)'], ['DATA-R', 'DATA-R (DATA-L)'], ['USB', 'USB'], ['LSB', 'LSB']] }[type];
    if (DIGM) F.append(fld('digMode', LANG === 'de' ? 'Mode für Digimodes (Bandbreite 3 kHz)' : 'Mode for digital modes (3 kHz bandwidth)', sel('digMode', v('digMode', DIGM[0][0]), DIGM)),
      type === 'ft2000' ? h('div', { class: 'muted small wide' }, LANG === 'de' ? 'FT-2000: in PKT-U/PKT-L höchstens 2,4 kHz, in USB/LSB 3 kHz.' : 'FT-2000: max. 2.4 kHz in PKT-U/PKT-L, 3 kHz in USB/LSB.') : '');
    if (type === 'ic7300') F.append(fld('civAddr', LANG === 'de' ? 'CI-V-Adresse (hex)' : 'CI-V address (hex)', h('input', { name: 'civAddr', value: v('civAddr', '94'), pattern: '^[0-9A-Fa-f]{2}$', maxlength: 2 })), h('div', { class: 'muted small wide' }, t('icHint')));
    if (type === 'ft710') F.append(h('div', { class: 'muted small wide' }, t('ft710Hint')));
    if (!isRot) {
      F.append(fld('audioIn', t('audioInL'), hwSel('audioIn', 'in', v('audioIn', '')), 'wide'), fld('audioOut', t('audioOutL'), hwSel('audioOut', 'out', v('audioOut', '')), 'wide'));
      if (!hw.audio.length) F.append(h('div', { class: 'muted small wide' }, t('noAudioFound')));
      const did = $('#devDlg').dataset.id;   // nur bei gespeicherten Geräten
      if (did && (S.cfg.radios || []).some(x => x.id === did && x.type === type)) F.append(AuLvl.section(did));
    }
    F.append(h('div', { class: 'wide' }, h('button', { type: 'button', class: 'btn tiny ghost', onclick: async () => { await loadHw(true); buildDevFields(kind, type, collectDev() ) } }, '↻ ' + t('reload'))));
  }
  if (type === 'ag') {
    F.append(fld('host', t('hostIp'), h('input', { name: 'host', required: true, value: v('host', ''), placeholder: '192.168.1.58' })));
    F.append(fld('port', 'Port', h('input', { name: 'port', type: 'number', min: 1, max: 65535, required: true, value: v('port', 9007) })));
  }
  if (type === 'gs232-tcp' || type === 'rotctld') {
    F.append(fld('host', t('hostIp'), h('input', { name: 'host', required: true, value: v('host', type === 'rotctld' ? '127.0.0.1' : ''), placeholder: '192.168.1.60' })));
    F.append(fld('port', 'Port', h('input', { name: 'port', type: 'number', min: 1, max: 65535, required: true, value: v('port', 4533) })));
  }
  if (type === 'nodered') {
    F.append(fld('url', t('nrUrl'), h('input', { name: 'url', required: true, value: v('url', 'http://'), placeholder: 'http://192.168.1.10:1880', pattern: '^https?://.+' }), 'wide'));
    F.append(fld('token', t('nrToken'), h('input', { name: 'token', type: 'password', required: true, value: v('token', ''), autocomplete: 'new-password' }), 'wide'));
    F.append(h('details', { class: 'wide' }, h('summary', { class: 'small muted' }, t('advanced')), h('div', { class: 'fgrid' },
      fld('user', t('nrUser'), h('input', { name: 'user', value: v('user', ''), autocomplete: 'off' })),
      fld('pass', t('nrPass'), h('input', { name: 'pass', type: 'password', value: v('pass', ''), autocomplete: 'new-password' })))));
    F.append(h('input', { type: 'hidden', name: 'remoteId', value: v('remoteId', '') }));
    F.append(h('div', { class: 'wide findbox' },
      h('button', { type: 'button', class: 'btn small', onclick: () => fetchNodeRed(dev) }, '⟲ ' + t('nrFetch')),
      h('span', { class: 'muted small', id: 'nrInfo' }, dev && dev.remoteId ? t('nrPick') + ': ' + dev.remoteId : t('nrHint')),
      h('div', { id: 'nrList', class: 'nrlist' })));
  }
  // RTTY: Mode, Bandbreite und Töne je Radio, FSK-Port für Geräte mit FSK
  if (kind === 'radio' && type !== 'demo') {
    const L = (de, en) => (LANG === 'de' ? de : en), M = { flex: [['RTTY', 'RTTY (AFSK)'], ['DIGL', 'DIGL (AFSK)']], k3s: [['AFSK A', L('AFSK A (Senden per Audio)', 'AFSK A (transmit by audio)')]],
      ft2000: [['PKT-L', L('PKT-L (Senden per Audio)', 'PKT-L (transmit by audio)')]], ic7300: [['DATA-R', 'DATA-R (LSB-D, AFSK)'], ['LSB', 'LSB (AFSK)']],
      ft710: [['DATA-R', 'DATA-R (DATA-L, AFSK)'], ['LSB', 'LSB (AFSK)']] }[type] || [];
    const md = sel('rttyMode', v('rttyMode', M[0][0]), M);
    F.append(h('div', { class: 'wide' }, h('b', {}, 'RTTY'), h('div', { class: 'fgrid' }, fld('rttyMode', 'Mode', md),
      fld('rttyBw', t('rttyBw'), h('input', { name: 'rttyBw', type: 'number', min: 200, max: 3000, step: 50, required: true, value: v('rttyBw', 500) })),
      fld('rttyMark', t('rttyMark'), h('input', { name: 'rttyMark', type: 'number', min: 500, max: 2700, step: 5, required: true, value: v('rttyMark', type === 'ic7300' || type === 'ft710' ? 1415 : 2125) })),
      fld('rttyTail', t('rttyTail'), h('input', { name: 'rttyTail', type: 'number', min: 0, max: 1000, step: 10, required: true, value: v('rttyTail', 300) })),
      h('div', { class: 'small muted wide' }, t('rttyHint_' + type) + ' ' + t('rttyTailHint')))));
  }
  if (kind === 'radio' && type !== 'demo') {
    // Endstufe je TRX wählbar: keine, PGXL (kann auch am K3S hängen) oder OM2500A über Node-RED
    const om = !!v('omEnabled', false), on = om ? false : dev ? (dev.pgxlEnabled === undefined ? type === 'flex' : !!dev.pgxlEnabled) : type === 'flex';
    const body = h('div', { class: 'fgrid' + (on ? '' : ' hidden'), id: 'pgxlBox' },
      fld('pgxlHost', type === 'flex' ? t('pgxlHostFlex') : t('pgxlHost'), h('input', { name: 'pgxlHost', value: v('pgxlHost', ''), placeholder: '192.168.1.60', pattern: '^$|^[A-Za-z0-9.\\-]+$' })),
      fld('pgxlCode', t('pgxlCode'), h('input', { name: 'pgxlCode', type: 'password', value: v('pgxlCode', ''), autocomplete: 'new-password' })),
      fld('pgxlInput', t('pgxlInput'), h('select', { name: 'pgxlInput' }, ...['A', 'B'].map(x => h('option', { value: x, selected: v('pgxlInput', type === 'flex' ? 'A' : 'B') === x }, (LANG === 'de' ? 'Eingang ' : 'Input ') + x)))),
      fld('pgxlMaxW', t('pgxlMaxW'), h('input', { name: 'pgxlMaxW', type: 'number', min: 1, max: 100, step: 1, required: true, value: v('pgxlMaxW', 15) })),
      type === 'flex' ? '' : h('div', { class: 'small muted wide' }, t('pgxlK3Hint')));
    const nr = (S.cfg.rotors || []).find(x => x.type === 'nodered') || {};   // Zugang wie bei den Rotoren vorbelegen
    const omBody = h('div', { class: 'fgrid' + (om ? '' : ' hidden'), id: 'omBox' },
      fld('omUrl', t('nrUrl'), h('input', { name: 'omUrl', value: v('omUrl', nr.url || ''), placeholder: 'http://192.168.1.10:1880', pattern: '^$|^https?://.+' }), 'wide'),
      fld('omToken', t('nrToken'), h('input', { name: 'omToken', type: 'password', value: v('omToken', nr.token || ''), autocomplete: 'new-password' })),
      fld('omMaxW', t('omMaxW'), h('input', { name: 'omMaxW', type: 'number', min: 1, max: 100, step: 1, required: true, value: v('omMaxW', 30) })),
      h('details', { class: 'wide' }, h('summary', { class: 'small muted' }, t('advanced')), h('div', { class: 'fgrid' },
        fld('omUser', t('nrUser'), h('input', { name: 'omUser', value: v('omUser', nr.user || ''), autocomplete: 'off' })),
        fld('omPass', t('nrPass'), h('input', { name: 'omPass', type: 'password', value: v('omPass', nr.pass || ''), autocomplete: 'new-password' })))),
      h('div', { class: 'small muted wide' }, t('omHint')));
    const pick = sel('ampSel', om ? 'om' : on ? 'pgxl' : '', [['', t('ampNone')], ['pgxl', 'Power Genius XL'], ['om', 'OM2500A (Node-RED)']]);
    pick.onchange = () => { body.classList.toggle('hidden', pick.value !== 'pgxl'); omBody.classList.toggle('hidden', pick.value !== 'om'); };
    F.append(h('div', { class: 'wide' }, fld('ampSel', t('ampSel'), pick), body, omBody));
  }
  if (kind === 'radio' && type !== 'demo') F.append(...extraSections(type, v));
  if (kind === 'rotor') F.append(antEditor(v('antennas', [])));
  if (kind === 'rotor') F.append(fld('presets', t('presets'), h('input', { name: 'presets', value: (v('presets', [0, 45, 90, 135, 180, 225, 270, 315])).join(', '), placeholder: '0, 45, 90 …' }), 'wide'));
}

// ----- Antennen-Editor -----
const BAND_CHIPS = ANT_BANDS.map(b => b[0]);
function antRow(a) {
  a = a || { name: '', offset: 0, bands: [] };
  const bands = h('div', { class: 'bands' }, ...BAND_CHIPS.map(b => h('button', { type: 'button', class: (a.bands || []).includes(b) ? 'on' : '', 'data-b': b, onclick: (e) => e.target.classList.toggle('on') }, b)));
  const row = h('div', { class: 'antrow' },
    h('input', { class: 'aName', value: a.name || '', placeholder: t('antName'), maxlength: 30 }),
    h('input', { class: 'aOff', type: 'number', min: -359, max: 359, value: a.offset || 0, title: t('antOffset') }),
    h('button', { type: 'button', class: 'btn tiny ghost', onclick: () => row.remove() }, '✕'), bands);
  return row;
}
function antEditor(list) {
  const box = h('div', { class: 'anted', id: 'antEd' }, ...(list || []).map(antRow));
  return h('div', { class: 'wide' }, h('span', {}, t('antennas')), h('div', { class: 'muted small' }, t('antHint')), box,
    h('button', { type: 'button', class: 'btn tiny', onclick: () => box.append(antRow()) }, t('addAnt')));
}
function antCollect() {
  return $$('#antEd .antrow').map(r => ({ name: $('.aName', r).value.trim(), offset: ((+$('.aOff', r).value || 0) % 360 + 360) % 360, bands: $$('.bands .on', r).map(b => b.dataset.b) })).filter(a => a.name);
}
function setAntEditor(list) { const box = $('#antEd'); box.innerHTML = ''; for (const a of list || []) box.append(antRow(a)); }

// ----- Node-RED: Rotoren abrufen -----
async function fetchNodeRed(dev) {
  const o = collectDev(); $('#nrInfo').textContent = t('searching'); $('#nrList').innerHTML = '';
  try {
    const r = await api('/api/admin/nodered/rotors', { method: 'POST', body: { url: o.url, token: o.token, user: o.user, pass: o.pass, id: dev ? dev.id : '' } });
    if (!r.rotors.length) { $('#nrInfo').textContent = t('nrNone'); return; }
    $('#nrInfo').textContent = t('nrPick') + ':';
    const have = (id) => S.cfg.rotors.some(x => x.type === 'nodered' && x.remoteId === id && x.url === o.url && (!dev || x.id !== dev.id));
    const pick = (x) => {
      $('#devFields [name=remoteId]').value = x.id;
      const n = $('#devFields [name=name]'); if (!n.dataset.touched) n.value = x.name;
      if (!antCollect().length && x.antennas) setAntEditor(x.antennas);
      $$('#nrList button').forEach(b => b.classList.toggle('primary', b.dataset.id === x.id));
    };
    for (const x of r.rotors) $('#nrList').append(h('button', { type: 'button', class: 'btn small' + (o.remoteId === x.id ? ' primary' : ''), 'data-id': x.id, onclick: () => pick(x) }, `${x.name} · ${x.az ?? '?'}°` + (x.online ? '' : ' · offline') + (have(x.id) ? ' · ' + t('nrExists') : '')));
    const fresh = r.rotors.filter(x => !have(x.id));
    if (!dev && fresh.length > 1) $('#nrList').append(h('button', { type: 'button', class: 'btn small primary', onclick: async () => {
      try {
        await saveCfg(c => { for (const x of fresh) c.rotors.push({ id: 'rotor-' + Date.now().toString(36) + x.id, type: 'nodered', name: x.name, url: o.url, token: o.token, user: o.user, pass: o.pass, remoteId: x.id, antennas: x.antennas || [], presets: [0, 45, 90, 135, 180, 225, 270, 315] }); });
        $('#devDlg').close(); renderDeviceCards(); toast(t('nrAdded', { n: fresh.length }), 'ok');
      } catch (e) { $('#devErr').textContent = e.message; }
    } }, '✓ ' + t('nrAll')));
  } catch (e) { $('#nrInfo').textContent = e.message; }
}

async function findFlex() {
  $('#findInfo').textContent = t('searching'); $('#findList').innerHTML = '';
  try {
    const r = await api('/api/admin/discover/flex');
    $('#findInfo').textContent = r.radios.length ? t('foundN', { n: r.radios.length }) : t('foundNone');
    for (const x of r.radios) $('#findList').append(h('button', { type: 'button', class: 'btn small', onclick: () => { $('#devFields [name=ip]').value = x.ip; const n = $('#devFields [name=name]'); if (!n.dataset.touched) n.value = (x.nickname || x.model); } }, `${x.model} ${x.nickname} · ${x.ip}${x.inUse ? ' · ' + x.inUse : ''}`));
  } catch (e) { $('#findInfo').textContent = e.message; }
}
function collectDev() {
  const o = {}; $$('#devFields [name]').forEach(el => { o[el.name] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? (el.value === '' ? undefined : +el.value) : el.value.trim(); });
  if (o.baud) o.baud = +o.baud;
  if (o.presets !== undefined) o.presets = o.presets.split(/[,;\s]+/).map(Number).filter(n => n >= 0 && n < 360);
  if (o.ampSel !== undefined) { o.pgxlEnabled = o.ampSel === 'pgxl'; o.omEnabled = o.ampSel === 'om'; delete o.ampSel; }
  if ($('#antEd')) o.antennas = antCollect();
  if ($('#antBandEd')) o.antBands = antBandCollect();
  o.type = $('#devFields').dataset.type; return o;
}
function initDevDlg() {
  $('#devCancel').onclick = () => $('#devDlg').close();
  $('#devDlg').addEventListener('close', () => { if (AuLvl.id && !$('#devDlg').open) AuLvl.watch(''); });   // „close“ kommt verzögert, der Dialog kann schon wieder offen sein
  $('#devFields').addEventListener('input', (e) => { if (e.target.name === 'name') e.target.dataset.touched = 1; });
  $('#devForm').onsubmit = async (e) => {
    e.preventDefault(); if (!$('#devForm').reportValidity()) return;
    const dlg = $('#devDlg'), kind = dlg.dataset.kind, id = dlg.dataset.id, list = kind === 'radio' ? 'radios' : kind === 'ag' ? 'ags' : 'rotors';
    const d = collectDev();
    if (d.type === 'nodered' && !d.remoteId) { $('#devErr').textContent = t('nrHint'); return; }
    if (d.omEnabled && !(d.omUrl && d.omToken)) { $('#devErr').textContent = t('omNeed'); return; }
    try {
      await saveCfg(c => {
        c[list] = c[list] || [];
        if (id) { const i = c[list].findIndex(x => x.id === id); c[list][i] = { ...c[list][i], ...d }; }
        else { d.id = kind + '-' + Date.now().toString(36); c[list].push(d); if (kind === 'radio' && !c.activeRadio) c.activeRadio = d.id; }
      });
      dlg.close(); renderDeviceCards();
    } catch (err) { $('#devErr').textContent = err.message; }
  };
}

// ----- Zeitbasis des Gateways (NTP) -----
// Der Countdown im Browser rechnet mit der Gateway-Zeit, nicht mit der Uhr des Endgeräts.
S.clockDelta = 0;
function onClock(m) {
  S.clock = m;
  if (typeof m.now === 'number') S.clockDelta = m.now - Date.now();
  renderClockState(); if (typeof renderFtx === 'function') renderFtx();
}
const gwNow = () => Date.now() + (S.clockDelta || 0);
function clockText() {
  const c = S.clock; const L = (de, en) => (LANG === 'de' ? de : en);
  if (!c) return { text: '', cls: '' };
  const off = (c.offset / 1000).toFixed(2).replace('.', LANG === 'de' ? ',' : '.');
  if (!c.enabled) return { text: L('Zeit: Systemuhr (NTP aus)', 'Time: system clock (NTP off)'), cls: '' };
  if (c.ok) return { text: `NTP ${c.src}: ${c.offset > 0 ? '+' : ''}${off} s`, cls: Math.abs(c.offset) >= 500 ? 'warn' : 'ok', title: L(`Abweichung der Systemuhr, wird eingerechnet · Laufzeit ${c.delay} ms · Stratum ${c.stratum}`, `System clock deviation, compensated · delay ${c.delay} ms · stratum ${c.stratum}`) };
  return { text: L('NTP nicht erreichbar', 'NTP unreachable') + (c.src ? ` (${L('letzter Wert', 'last value')} ${off} s)` : ` – ${L('Systemuhr', 'system clock')}`), cls: 'bad', title: c.error };
}
function renderClockState() {
  const el = $('#ntpState'); if (!el) return;
  const x = clockText(); el.textContent = x.text; el.className = 'small clk ' + x.cls; el.title = x.title || '';
}

// ----- Station & Senden -----
function fillStation() {
  const f = $('#stForm'), c = S.cfg;
  f.callsign.value = c.station.callsign; f.locator.value = c.station.locator; f.maxSeconds.value = c.tx.maxSeconds;
  f.swrProtect.checked = c.tx.swrProtect !== false; f.swrMax.value = c.tx.swrMax ?? 3; f.swrSeconds.value = c.tx.swrSeconds ?? 2;
  f.ntp.checked = c.station.ntp !== false; f.ntpServers.value = c.station.ntpServers || ''; renderClockState();
  renderBandRows(c.txBands);
}
function renderBandRows(bands) {
  const box = $('#bandRows'); box.innerHTML = '';
  for (const [a, b] of bands) box.append(h('div', { class: 'bandrow' }, h('input', { type: 'number', step: '0.0001', value: a, class: 'bf' }), h('span', {}, '–'), h('input', { type: 'number', step: '0.0001', value: b, class: 'bt' }), h('span', { class: 'muted small' }, 'MHz'), h('button', { type: 'button', class: 'btn tiny ghost', onclick: (e) => e.target.closest('.bandrow').remove() }, '×')));
}
function initStation() {
  $('#bandAdd').onclick = () => { const rows = collectBands(); rows.push([0, 0]); renderBandRows(rows); };
  $('#bandReset').onclick = () => renderBandRows(IARU_R1);
  $('#stForm').onsubmit = async (e) => {
    e.preventDefault(); const f = e.target;
    const bands = collectBands().filter(([a, b]) => a > 0 && b > a);
    try { await saveCfg(c => { c.station.callsign = f.callsign.value.trim().toUpperCase(); c.station.locator = f.locator.value.trim().toUpperCase(); c.station.ntp = f.ntp.checked; c.station.ntpServers = f.ntpServers.value.trim(); c.tx.maxSeconds = +f.maxSeconds.value || 180; c.tx.swrProtect = f.swrProtect.checked; c.tx.swrMax = +f.swrMax.value || 3; c.tx.swrSeconds = +f.swrSeconds.value || 2; c.txBands = bands; }); fillStation(); } catch (err) { toast(err.message, 'error'); }
  };
}
function collectBands() { return $$('#bandRows .bandrow').map(r => [parseFloat($('.bf', r).value) || 0, parseFloat($('.bt', r).value) || 0]); }

// ----- DX-Cluster -----
function fillCluster() {
  const f = $('#clForm'), c = S.cfg.cluster;
  f.enabled.checked = !!c.enabled; f.host.value = c.host; f.port.value = c.port; f.login.value = c.login || '';
  const sel = $('#clPreset'); sel.innerHTML = '';
  CLUSTERS.forEach(([n, hst, pt], i) => sel.append(h('option', { value: i }, `${n} (${hst}:${pt})`)));
  sel.append(h('option', { value: 'own' }, t('ownServer')));
  const i = CLUSTERS.findIndex(x => x[1] === c.host && x[2] === +c.port); sel.value = i >= 0 ? i : 'own';
  const cs = S.adminStatus && S.adminStatus.cluster; $('#clStatus').textContent = cs && cs.enabled ? (cs.connected ? '● ' + t('connected') : '● …') : '';
}
function initCluster() {
  $('#clPreset').onchange = (e) => { const x = CLUSTERS[e.target.value]; if (x) { $('#clForm').host.value = x[1]; $('#clForm').port.value = x[2]; } };
  $('#clForm').onsubmit = async (e) => { e.preventDefault(); const f = e.target; try { await saveCfg(c => { c.cluster = { enabled: f.enabled.checked, host: f.host.value.trim(), port: +f.port.value, login: f.login.value.trim().toUpperCase() }; }); setTimeout(adminLoad, 1500); } catch (err) { toast(err.message, 'error'); } };
}

// ----- Wavelog (Admin: nur Übersicht) -----
function fillWavelogOverview(users, st) {
  const tb = $('#aWlUsers tbody'); tb.innerHTML = '';
  for (const u of users.filter(x => x.role !== 'listener')) tb.append(h('tr', {}, h('td', {}, h('b', {}, u.name)), h('td', {}, u.profiles.map(p => p.call || p.name).join(', ')), h('td', { class: u.profiles.some(p => p.hasWavelog) ? 'ok' : 'muted' }, u.profiles.some(p => p.hasWavelog) ? '✓ ' + t('wlActive') + (u.profiles.length > 1 ? ': ' + u.profiles.filter(p => p.hasWavelog).map(p => p.name).join(', ') : '') : t('wlNone'))));
  $('#aWlPending').textContent = st.wavelogPending ? t('wlPending', { n: st.wavelogPending }) : '';
}

// ----- Mein Profil: Profile (Rufzeichen, Locator, Operator, Log, Wavelog, CW-Makros) -----
const Prof = {
  wlId: null, dlgId: null, counts: {},
  cur() { const l = (S.me && S.me.profiles) || []; return l.find(p => p.id === S.me.profile) || { id: '', name: '', call: '' }; },
  put(id, body) { return api('/api/me/profiles/' + id, { method: 'PUT', body }); },
  busy() { const x = S.st.tx; return !!(x && x.user === S.me.name) || !!(FT.st && FT.st.on && FT.st.user === S.me.name); },
  async activate(id) { try { await this.put(id, { activate: true }); } catch (e) { toast(e.message, 'error'); this.head(); } },
  // Kopfzeile: aktives Profil mit Umschalter, während Senden und FT8/FT4 gesperrt
  head() {
    const s = $('#profSel'), l = (S.me && S.me.profiles) || []; s.classList.toggle('hidden', rank() < 1 || !l.length);
    const c = this.cur(); $('#stCall').classList.toggle('hidden', rank() >= 1 && !!l.length && (c.call || S.stationCfg.callsign) === S.stationCfg.callsign);   // Stationscall nur zeigen, wenn es vom Profil abweicht
    if (rank() < 1 || !l.length) return;
    const key = JSON.stringify(l.map(p => [p.id, p.name, p.call])); if (s.dataset.key !== key) { s.dataset.key = key; s.replaceChildren(...l.map(p => h('option', { value: p.id }, p.name === p.call || !p.call ? p.name : `${p.call} · ${p.name}`))); }
    if (document.activeElement !== s || s.value !== S.me.profile) s.value = S.me.profile;
    const b = this.busy(); s.disabled = b || l.length < 2; s.title = b ? t('pfBusy') : t('pfSwitch');
  },
  // Nachricht „me“: Profil gewechselt oder geändert
  changed(old) {
    this.head(); renderMacros(); Knob.show();
    if (old && old.profile !== S.me.profile) { if ($('#macroDlg').open) $('#macroDlg').close(); if ($('#voiceDlg').open) Voice.close(); Voice.load(); toast(t('pfActive', { n: this.cur().name, c: S.me.call || S.stationCfg.callsign })); $('#qInfo').innerHTML = ''; $('#qStx').value = ''; checkCall(); if (S.view === 'profile') profileLoad(); }
    else if (S.view === 'profile') this.show();
    this.takeMacros();
  },
  // Bisher lagen die Makros nur im Browser: einmalig ins erste Profil übernehmen, wenn dort noch keine stehen
  async takeMacros() {
    if (rank() < 1 || !S.me || S.me.profile !== 'p1' || S.me.macros || this.taking) return;
    let m = null; try { m = JSON.parse(localStorage.getItem('mlr_macros')); } catch {}
    if (!Array.isArray(m) || m.length !== 12) return;
    this.taking = true; try { await this.put('p1', { macros: m }); localStorage.removeItem('mlr_macros'); } catch {} this.taking = false;
  },
  async show() {
    this.head(); if (rank() < 1) return; const box = $('#pfList'), b = this.busy();
    const draw = () => box.replaceChildren(...S.me.profiles.map(p => h('div', { class: 'pfrow' + (p.active ? ' on' : '') },
      h('div', { class: 'grow' }, h('b', {}, p.name), p.active ? h('span', { class: 'chip ok small' }, t('pfOn')) : '', h('div', { class: 'small muted' }, [p.call || S.stationCfg.callsign, p.locator || S.stationCfg.locator, p.operator && 'OP ' + p.operator, this.counts[p.id] != null && this.counts[p.id] + ' ' + t('qsos'), p.hasWavelog && 'Wavelog'].filter(Boolean).join(' · '))),
      p.active ? '' : h('button', { type: 'button', class: 'btn tiny primary', disabled: b, title: b ? t('pfBusy') : '', onclick: () => this.activate(p.id) }, t('pfUse')),
      h('a', { class: 'btn tiny ghost', href: '/api/adif?profile=' + p.id }, 'ADIF'),
      h('button', { type: 'button', class: 'btn tiny', onclick: () => this.edit(p) }, t('edit')),
      p.active ? '' : h('button', { type: 'button', class: 'btn tiny danger', onclick: () => this.del(p) }, t('del')))));
    draw(); try { this.counts = (await api('/api/me/profiles')).counts; draw(); } catch {}
  },
  edit(p) {
    const f = $('#pfForm'); this.editId = p ? p.id : ''; $('#pfDlgT').textContent = p ? p.name : t('pfNew'); $('#pfErr').textContent = '';
    for (const k of ['name', 'call', 'locator', 'operator']) f[k].value = p ? p[k] || '' : ''; f.elements.name.value = p ? p.name : '';
    f.call.placeholder = p && p.id === 'p1' ? S.stationCfg.callsign : ''; f.locator.placeholder = S.stationCfg.locator || ''; $('#pfDlg').showModal();
  },
  async del(p) {
    const n = this.counts[p.id] || 0; if (!confirm(t('pfDel', { n: p.name }) + (n ? '\n' + t('pfDelLog', { n }) : ''))) return;
    try { await api('/api/me/profiles/' + p.id, { method: 'DELETE' }); } catch (e) { toast(e.message, 'error'); }
  },
  init() {
    $('#profSel').onchange = (e) => { this.activate(e.target.value); e.target.blur(); };
    $('#pfNew').onclick = () => this.edit(null); $('#pfCancel').onclick = () => $('#pfDlg').close();
    $('#pfForm').onsubmit = async (e) => {
      e.preventDefault(); const f = e.target, body = { name: f.elements.name.value, call: f.call.value, locator: f.locator.value, operator: f.operator.value };
      try { if (this.editId) await this.put(this.editId, body); else await api('/api/me/profiles', { method: 'POST', body }); $('#pfDlg').close(); } catch (err) { $('#pfErr').textContent = err.message; }
    };
    this.head(); this.takeMacros();
  }
};

// ----- Mein Profil: persönlicher Wavelog-Zugang -----
async function profileLoad() {
  $('#pwlForm').classList.toggle('hidden', rank() < 1); $('#pfCard').classList.toggle('hidden', rank() < 1); Prof.show();
  if (rank() < 1) return;
  try {
    const pid = S.me.profile, w = await api('/api/me/wavelog?profile=' + pid); if (pid !== S.me.profile) return;
    if (Prof.wlId !== pid) { Prof.wlId = pid; $('#pwlStation').replaceChildren(h('option', { value: '' }, '–')); }
    $('#pwlProf').textContent = '· ' + Prof.cur().name;
    $('#pwlEnabled').checked = w.enabled; $('#pwlUrl').value = w.url; $('#pwlKey').value = '';
    $('#pwlKey').placeholder = w.hasKey ? t('pwlKeySet') : ''; $('#pwlOnlyStation').checked = w.lookupOnlyStation;
    const sel = $('#pwlStation'); if (w.stationProfileId && ![...sel.options].some(o => o.value === w.stationProfileId)) sel.append(h('option', { value: w.stationProfileId }, '#' + w.stationProfileId)); sel.value = w.stationProfileId || '';
    $('#pwlRemove').classList.toggle('hidden', !w.hasKey);
    $('#pwlMsg').innerHTML = w.enabled ? `${w.pending ? esc(t('wlPending', { n: w.pending })) + ' · ' : ''}${w.lastError ? '<span class="bad">' + esc(t('wlLast')) + ': ' + esc(w.lastError) + '</span>' : '<span class="ok">' + t('wlActive') + '</span>'}<br>${wlSyncText(w.sync)}` : '<span class="muted">' + t('pwlLocalOnly') + '</span>';
    $('#pwlSync').classList.toggle('hidden', !w.enabled);
  } catch (e) { toast(e.message, 'error'); }
}
// Stand des Wavelog-Abgleichs (QSOs für DUPE/DXCC-Prüfung)
function wlSyncText(s) {
  if (!s) return '';
  const when = s.ts ? new Date(s.ts).toLocaleString(LANG === 'de' ? 'de-DE' : 'en-GB', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '–';
  return esc(t('wlSyncInfo', { n: s.n, t: when })) + (s.err ? ' · <span class="bad">' + esc(s.err) + '</span>' : '');
}
function initProfile() {
  $('#pwlTest').onclick = async () => {
    $('#pwlMsg').textContent = '…';
    try {
      const r = await api('/api/me/wavelog/test?profile=' + Prof.wlId, { method: 'POST', body: { url: $('#pwlUrl').value.trim(), apiKey: $('#pwlKey').value.trim() } });
      if (!r.ok) { $('#pwlMsg').innerHTML = '<span class="bad">' + esc(r.error) + '</span>'; return; }
      const sel = $('#pwlStation'); const cur = sel.value; sel.innerHTML = '';
      for (const st of r.stations) sel.append(h('option', { value: st.id }, `${st.call} – ${st.name} (#${st.id})${st.active ? ' ★' : ''}`));
      sel.value = cur && r.stations.some(x => String(x.id) === cur) ? cur : String((r.stations.find(x => x.active) || r.stations[0] || {}).id || '');
      $('#pwlMsg').innerHTML = '<span class="ok">' + esc(t('wlOk', { n: r.stations.length })) + '</span>';
    } catch (e) { $('#pwlMsg').innerHTML = '<span class="bad">' + esc(e.message) + '</span>'; }
  };
  $('#pwlForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/me/wavelog?profile=' + Prof.wlId, { method: 'PUT', body: { enabled: $('#pwlEnabled').checked, url: $('#pwlUrl').value.trim(), apiKey: $('#pwlKey').value.trim(), stationProfileId: $('#pwlStation').value, lookupOnlyStation: $('#pwlOnlyStation').checked } });
      toast(t('wlSaved')); profileLoad();
    } catch (err) { $('#pwlMsg').innerHTML = '<span class="bad">' + esc(err.message) + '</span>'; }
  };
  $('#pwlSync').onclick = async () => { $('#pwlSync').disabled = true; try { await api('/api/me/wavelog/sync?profile=' + Prof.wlId, { method: 'POST' }); profileLoad(); } catch (e) { toast(e.message, 'error'); } $('#pwlSync').disabled = false; };
  $('#pwlRetry').onclick = async () => { try { const r = await api('/api/me/wavelog/retry?profile=' + Prof.wlId, { method: 'POST' }); toast(`${r.sent} QSOs`); profileLoad(); } catch (e) { toast(e.message, 'error'); } };
  $('#pwlRemove').onclick = async () => { if (!confirm(t('pwlRemove') + '?')) return; try { await api('/api/me/wavelog?profile=' + Prof.wlId, { method: 'PUT', body: { removeKey: true, url: $('#pwlUrl').value.trim() } }); profileLoad(); } catch (e) { toast(e.message, 'error'); } };
  $('#pwForm').onsubmit = async (e) => { e.preventDefault(); try { await api('/api/password', { method: 'POST', body: { password: $('#newPw').value } }); location.reload(); } catch (err) { toast(err.message, 'error'); } };
}

// ----- Netzwerk -----
function fillNetwork() {
  const f = $('#netForm'), c = S.cfg;
  f.httpPort.value = c.http.port; f.httpsEnabled.checked = !!c.https.enabled; f.httpsPort.value = c.https.port;
  f.certFile.value = c.https.certFile || ''; f.keyFile.value = c.https.keyFile || ''; f.trustProxy.value = (c.http.trustProxy || []).join(', ');
}
function initNetwork() {
  $('#netForm').onsubmit = async (e) => {
    e.preventDefault(); const f = e.target;
    try {
      const r = await saveCfg(c => {
        c.http.port = +f.httpPort.value; c.https.enabled = f.httpsEnabled.checked; c.https.port = +f.httpsPort.value || 8443;
        c.https.certFile = f.certFile.value.trim(); c.https.keyFile = f.keyFile.value.trim();
        c.http.trustProxy = f.trustProxy.value.split(/[,;\s]+/).map(x => x.trim()).filter(Boolean);
      });
      if (r.restartNeeded) { $('#netMsg').textContent = t('cfgRestart'); $('#restartBtn').classList.toggle('hidden', !(S.adminStatus && S.adminStatus.service)); }
    } catch (err) { toast(err.message, 'error'); }
  };
  $('#restartBtn').onclick = async () => {
    const port = S.cfg.http.port;
    try { await api('/api/admin/restart', { method: 'POST' }); } catch (e) { toast(e.message, 'error'); return; }
    $('#netMsg').textContent = t('restarting');
    const target = location.protocol === 'http:' && location.hostname && +location.port !== port ? `${location.protocol}//${location.hostname}:${port}/admin#network` : location.href;
    for (let i = 0; i < 40; i++) { await new Promise(r => setTimeout(r, 1000)); try { const r = await fetch(target.replace(/\/admin.*$/, '/api/status'), { cache: 'no-store' }); if (r.ok) { location.href = target; location.reload(); return; } } catch {} }
    $('#netMsg').textContent = t('restartManual', { url: target });
  };
}

// ----- Benutzer -----
function renderAdminUsers(users) {
  const tb = $('#aUsers tbody'); tb.innerHTML = '';
  for (const u of users) {
    const role = h('select', {}, ...['listener', 'operator', 'admin'].map(r => h('option', { value: r, selected: u.role === r }, t('role_' + r))));
    role.onchange = () => patchUser(u.name, { role: role.value });
    const tx = h('input', { type: 'checkbox', checked: u.tx }); tx.onchange = () => patchUser(u.name, { tx: tx.checked });
    const call = h('input', { value: u.call, style: 'width:90px' }); call.onchange = () => patchUser(u.name, { call: call.value });
    tb.append(h('tr', {}, h('td', {}, h('b', {}, u.name)), h('td', {}, call, u.profiles.length > 1 ? h('div', { class: 'small muted' }, u.profiles.map(p => p.call || p.name).join(', ')) : ''), h('td', {}, role), h('td', {}, tx),
      h('td', {}, h('button', { class: 'btn tiny', onclick: () => { const p = prompt(t('setPw') + ' (' + t('pwMin') + ')'); if (p) patchUser(u.name, { password: p }); } }, t('setPw')), ' ',
        u.name !== S.me.name ? h('button', { class: 'btn tiny danger', onclick: async () => { if (confirm(t('confirmDel') + ' ' + u.name)) { try { renderAdminUsers((await api('/api/admin/users/' + encodeURIComponent(u.name), { method: 'DELETE' })).users); } catch (e) { toast(e.message, 'error'); } } } }, t('del')) : '')));
  }
}
async function patchUser(name, patch) { try { renderAdminUsers((await api('/api/admin/users/' + encodeURIComponent(name), { method: 'PATCH', body: patch })).users); toast('✓'); } catch (e) { toast(e.message, 'error'); adminLoad(); } }

function initAdmin() {
  $$('#aTabs button').forEach(b => b.onclick = () => showAdminTab(b.dataset.a));
  $('#bkSave').onclick = () => { location.href = '/api/admin/backup'; };
  $('#bkLoad').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    let b; try { b = JSON.parse(await f.text()); } catch { return toast(t('bkBad'), 'error'); }
    if (!confirm(t('bkConfirm', { d: b && b.date ? new Date(b.date).toLocaleString(LANG === 'de' ? 'de-DE' : 'en-GB') : '?' }))) return;
    let r; try { r = await api('/api/admin/backup', { method: 'POST', body: b }); } catch (err) { return toast(err.message, 'error'); }
    $('#bkMsg').textContent = r.restart ? t('bkRestart') : t('bkManual');
    if (r.restart) { const poll = () => fetch('/api/status').then(x => { if (!x.ok) throw 0; location.reload(); }).catch(() => setTimeout(poll, 1500)); setTimeout(poll, 5000); }
  };
  showAdminTab((location.hash || '#devices').slice(1));
  $('#aReload').onclick = adminLoad;
  $('#aNewUser').onsubmit = async (e) => { e.preventDefault(); const f = e.target; try { renderAdminUsers((await api('/api/admin/users', { method: 'POST', body: { name: f.name.value, call: f.call.value, role: f.role.value, tx: f.tx.checked, password: f.password.value } })).users); f.reset(); toast('✓'); } catch (err) { toast(err.message, 'error'); } };
  initDevDlg(); initStation(); initCluster(); initNetwork(); Zt.init(); Upd.init(); initProfile(); Prof.init();
}

// ---------------- UI-Init ----------------
let uiInit = false;
function initUi() {
  if (uiInit) return; uiInit = true;
  $$('#tabs button').forEach(b => b.onclick = () => { gestureTab = true; showTab(b.dataset.tab); gestureTab = false; });
  const lt = localStorage.getItem('mlr_tab'); showTab(lt && $('#p-' + lt) ? lt : 'radio');
  $('#listenBtn').onclick = () => Audio_.on ? Audio_.stop() : Audio_.start().catch(e => toast(e.message, 'error'));
  $('#volSl').oninput = () => Audio_.setVol(); $('#micSl').oninput = () => Audio_.setMicGain();
  $('#micBoost').oninput = (e) => { try { localStorage.setItem('mlr_micBoost', e.target.value); } catch {} Audio_.setMicGain(); };
  $('#micAuto').onchange = () => { try { localStorage.setItem('mlr_micAuto', $('#micAuto').checked ? '1' : '0'); } catch {} Audio_.setMicGain(); }; Audio_.setMicGain();
  $('#logoutBtn').onclick = async () => { await api('/api/logout', { method: 'POST' }).catch(() => {}); location.href = '/'; };
  $$('.nav a').forEach(a => a.onclick = (e) => { e.preventDefault(); history.pushState({}, '', a.getAttribute('href')); route(); });
  window.addEventListener('popstate', route);
  $('.top .brand').onclick = () => document.body.classList.toggle('menu');
  $('#ritBtn').onclick = () => { const a = act(); radioCmd({ cmd: 'option', key: 'rit', val: !(a && a.rit) }); };
  $('#ritSl').onchange = () => radioCmd({ cmd: 'option', key: 'ritFreq', val: +$('#ritSl').value });
  $('#afSl').onchange = () => radioCmd({ cmd: 'option', key: 'audio', val: +$('#afSl').value });
  $('#rfSl').onchange = () => radioCmd({ cmd: 'option', key: 'rfgain', val: +$('#rfSl').value });
  $('#pwrSl').oninput = () => { $('#pwrVal').textContent = $('#pwrSl').value + ' W'; };
  $('#pwrSl').onchange = () => radioCmd({ cmd: 'power', w: +$('#pwrSl').value });
  $('#modeSel').onchange = (e) => { const v = e.target.value; e.target.blur(); if (v === 'RADE') wsSend({ t: 'rade', action: 'start' }); else radioCmd({ cmd: 'mode', mode: v }); }; RD.init();
  $('#filterSel').onchange = (e) => radioCmd({ cmd: 'filter', width: +e.target.value });
  $('#tuneBtn').onclick = () => radioCmd({ cmd: 'flex', key: 'tune', val: !(S.st.tx && S.st.tx.kind === 'tune') });
  $('#ampOp').onclick = () => wsSend({ t: 'amp', operate: S.amp && S.amp.om ? !S.amp.operate : true });
  $('#ampSb').onclick = () => wsSend({ t: 'amp', operate: false });
  $('#ampRst').onclick = () => wsSend({ t: 'amp', action: 'reset' });
  $('#ampPa').onclick = () => { const on = !(S.amp && S.amp.on); if (on || confirm(t('paOffAsk'))) wsSend({ t: 'amp', action: on ? 'on' : 'off' }); };
  $('#radioBtn').onclick = (e) => { e.stopPropagation(); $('#radioPop').classList.toggle('hidden'); renderRadioSel(); };
  document.addEventListener('click', (e) => { if (!e.target.closest('.radiopick')) $('#radioPop').classList.add('hidden'); });
  $('#addSlice').onclick = () => radioCmd({ cmd: 'sliceCreate' });
  $('#txSliceBtn').onclick = () => radioCmd({ cmd: 'option', key: 'txSlice', val: true });
  $('#chatForm').onsubmit = (e) => { e.preventDefault(); const v = $('#chatIn').value.trim(); if (v) wsSend({ t: 'chat', text: v }); $('#chatIn').value = ''; };
  $('#contSel').onchange = renderSpots; $('#bandOnly').onchange = renderSpots;
  initWfCtl(); initSpectrum(); initVfo(); initPtt(); initCw(); initRotor(); initLog(); initAdmin(); Layout.init();
  renderListen();
}
let gestureTab = false;
function showTab(id) {
  S.tab = id; localStorage.setItem('mlr_tab', id);
  $$('#tabs button').forEach(b => b.classList.toggle('act', b.dataset.tab === id));
  $$('.right .panel').forEach(p => p.classList.toggle('hidden', p.id !== 'p-' + id));
  if (id === 'chat') renderChat();
  if (id === 'flex') renderFlex();
  if (id === 'txp') micPrefetch(gestureTab);
}

boot();
