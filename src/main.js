'use strict';
// ML-Remote Linux, Gateway – Einstiegspunkt
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');
const cfgMod = require('./config');
const auth = require('./auth');
const Station = require('./station');
const logbook = require('./logbook');
const cty = require('./cty');
const usb = require('./usb');
const update = require('./update');
const helper = require('./helper');

const voice = require('./voice');
// Eigene Versionsnummer der Linux-Ausgabe; BASE = Windows-Version, auf deren Quelltext sie beruht
const VERSION = '1.0.0', BASE = '1.9.49'; process.env.MLR_VERSION = 'Linux ' + VERSION;
const SERVICE = !!process.env.MLR_SERVICE;   // läuft als systemd-Dienst: Neustart über Endecode 3
const PUBLIC = path.join(__dirname, '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };

const LOGFILE = require('./logfile').setup(cfgMod.DATA_DIR);

// Startfehler (z.B. fehlende Schreibrechte im Datenordner) mit klarer Meldung beenden
function fatal(msg, code) {
  console.error('STARTFEHLER: ' + msg);
  console.error('Protokoll: ' + LOGFILE);
  setTimeout(() => process.exit(code || 1), 200);
}

let cfg, station;
try { cfg = cfgMod.load(); station = new Station(cfg); }
catch (e) { fatal(`Konfiguration/Datenordner ${cfgMod.DATA_DIR}: ${e.message}`); return; }

console.log(`ML-Remote Linux ${VERSION} (Basis: Windows ${BASE})`);
console.log(`Datenordner: ${cfgMod.DATA_DIR}`);
if (update.status().rollback) station.log(`Das letzte Update (${update.status().rollback}) ist nicht gestartet, die vorige Version läuft wieder`);

function socketIp(req) { return (req.socket.remoteAddress || '').replace(/^::ffff:/, ''); }
// Hinter einem Reverse-Proxy (z.B. Caddy) die echte Client-IP aus X-Forwarded-For nehmen – nur von vertrauten Proxys
function clientIp(req) {
  const ip = socketIp(req); const xff = req.headers['x-forwarded-for'];
  if (xff && (cfg.http.trustProxy || []).includes(ip)) return String(xff).split(',')[0].trim();
  return ip;
}
function isLoopback(ip) { return ip === '127.0.0.1' || ip === '::1'; }

function json(res, code, obj, headers) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(headers || {}) }); res.end(JSON.stringify(obj)); }
function readBody(req, limit = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('zu groß')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8'))); req.on('error', reject);
  });
}
async function readJsonBody(req, limit) {
  if (!String(req.headers['content-type'] || '').includes('application/json')) throw new Error('JSON erwartet');
  return JSON.parse(await readBody(req, limit) || '{}');
}
function sessionUser(req) { return auth.fromToken(auth.parseCookies(req.headers.cookie).mlr_session); }
function cookie(req, token, maxAge) {
  const secure = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
  return `mlr_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

function serveStatic(req, res) {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/' || p === '/desk' || p === '/admin' || p === '/profile') p = '/index.html';
  const f = path.normalize(path.join(PUBLIC, p));
  if (!f.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Nicht gefunden'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    res.end(data);
  });
}

const txBusy = () => [...station.rigs.values()].some(r => r.tx || (r.radio && r.radio.state && r.radio.state.tx));
async function api(req, res, url) {
  const ip = clientIp(req); const p = url.pathname; const m = req.method;
  const local = isLoopback(socketIp(req)) && !req.headers['x-forwarded-for'];
  if (p === '/api/status' && m === 'GET') return json(res, 200, { setupNeeded: !auth.hasUsers(), loopback: local, version: VERSION, base: BASE, platform: 'linux', station: cfg.station.callsign, ...(local ? { tx: txBusy() } : {}) });
  if (p === '/api/setup' && m === 'POST') {
    if (auth.hasUsers()) return json(res, 409, { error: 'Bereits eingerichtet' });
    if (!local) return json(res, 403, { error: 'Den ersten Admin bitte am Pi anlegen: sudo ml-remote password NAME' });
    const b = await readJsonBody(req);
    auth.createUser({ name: b.name, call: b.call, role: 'admin', tx: true, password: b.password });
    const r = auth.login(ip, b.name, b.password);
    return json(res, 200, { user: r.user }, { 'Set-Cookie': cookie(req, r.token, 30 * 86400) });
  }
  if (p === '/api/login' && m === 'POST') {
    const b = await readJsonBody(req); const r = auth.login(ip, b.name, b.password);
    if (r.error === 'locked') return json(res, 429, { error: 'locked', seconds: r.seconds });
    if (r.error) { station.log(`Fehlgeschlagene Anmeldung „${String(b.name).slice(0, 32)}“ von ${ip}`); return json(res, 401, { error: 'invalid' }); }
    station.log(`Anmeldung ${r.user.name} von ${ip}`);
    return json(res, 200, { user: r.user }, { 'Set-Cookie': cookie(req, r.token, 30 * 86400) });
  }
  if (p === '/api/logout' && m === 'POST') { auth.logout(auth.parseCookies(req.headers.cookie).mlr_session); return json(res, 200, {}, { 'Set-Cookie': cookie(req, '', 0) }); }

  const user = sessionUser(req);
  if (!user) return json(res, 401, { error: 'Nicht angemeldet' });
  const rank = { listener: 0, operator: 1, admin: 2 }[user.role];

  if (p === '/api/me') return json(res, 200, { user });
  if (p === '/api/password' && m === 'POST') { const b = await readJsonBody(req); auth.updateUser(user.name, { password: b.password }); return json(res, 200, {}, { 'Set-Cookie': cookie(req, '', 0) }); }

  // Persönlicher Wavelog-Zugang (nur Operatoren/Admins, nur für sich selbst)
  if (p.startsWith('/api/me/wavelog')) {
    if (rank < 1) return json(res, 403, { error: 'Nur für Operatoren' });
    const key = auth.profileKey(user.name, url.searchParams.get('profile') || ''), cur = auth.getWavelog(key) || {};
    if (p === '/api/me/wavelog' && m === 'GET') {
      const wl = station.wlFor(key);
      return json(res, 200, { enabled: !!cur.enabled, url: cur.url || '', stationProfileId: cur.stationProfileId || '', lookupOnlyStation: !!cur.lookupOnlyStation, hasKey: !!cur.apiKey,
        pending: logbook.forUser(key).all().filter(q => q.wl === 'pending' || q.wl === 'err').length, lastError: wl ? wl.lastError : '', lastOk: wl ? wl.lastOk : 0, sync: logbook.forUser(key).extInfo() });
    }
    if (p === '/api/me/wavelog' && m === 'PUT') {
      const b = await readJsonBody(req);
      const nw = { enabled: !!b.enabled, url: String(b.url || '').trim(), apiKey: b.apiKey ? String(b.apiKey).trim() : (cur.apiKey || ''), stationProfileId: String(b.stationProfileId || ''), lookupOnlyStation: !!b.lookupOnlyStation };
      if (b.removeKey) { nw.apiKey = ''; nw.enabled = false; }
      if (nw.enabled && (!nw.url || !nw.apiKey || !nw.stationProfileId)) throw new Error('URL, API-Key und Stationsprofil werden benötigt');
      auth.setWavelog(key, nw); station.wlReset(key); station.refreshUser(user.name);
      if (nw.enabled) station.wlRetry(key);
      station.log(`Wavelog-Zugang von ${key} ${nw.enabled ? 'aktiviert' : 'deaktiviert'}`);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/me/wavelog/test' && m === 'POST') {
      const b = await readJsonBody(req);
      const tmp = new (require('./wavelog').Wavelog)(() => ({ url: String(b.url || cur.url || '').trim(), apiKey: String(b.apiKey || cur.apiKey || '').trim() }));
      try { return json(res, 200, { ok: true, stations: await tmp.test() }); } catch (e) { return json(res, 200, { ok: false, error: e.message }); }
    }
    if (p === '/api/me/wavelog/retry' && m === 'POST') return json(res, 200, { sent: await station.wlRetry(key) });
    if (p === '/api/me/wavelog/sync' && m === 'POST') return json(res, 200, await station.wlSync(key));
  }

  // Profile (Rufzeichen, Locator, Operator, CW-Makros) des angemeldeten Benutzers
  if (p === '/api/me/profiles' || p.startsWith('/api/me/profiles/')) {
    if (rank < 1) return json(res, 403, { error: 'Nur für Operatoren' });
    const id = p.slice('/api/me/profiles/'.length), out = () => json(res, 200, { user: auth.getUser(user.name) });
    if (!id && m === 'GET') return json(res, 200, { user, counts: Object.fromEntries(user.profiles.map(x => [x.id, logbook.forUser(auth.profileKey(user.name, x.id)).all().length])) });
    if (!id && m === 'POST') { const np = auth.addProfile(user.name, await readJsonBody(req)); station.refreshUser(user.name); station.log(`Profil „${np.name}“ (${np.call}) von ${user.name} angelegt`); return json(res, 200, { id: np.id, user: auth.getUser(user.name) }); }
    const key = auth.profileKey(user.name, id);
    if (m === 'PUT') {
      const b = await readJsonBody(req), old = auth.getProfile(key);
      if (b.activate) {
        if (id === user.profile) return out();
        const why = station.profileBusy(user.name); if (why) return json(res, 409, { error: why });
        auth.setActiveProfile(user.name, id); station.profileChanged(user.name); station.log(`${user.name}: Profil „${old.name}“ aktiv (${old.call || cfg.station.callsign})`); return out();
      }
      const ident = ['call', 'locator', 'operator'].some(k => b[k] !== undefined && String(b[k]).trim().toUpperCase() !== (old[k] || ''));
      if (ident && id === user.profile) { const why = station.profileBusy(user.name); if (why) return json(res, 409, { error: why }); }
      auth.updateProfile(user.name, id, b); station.refreshUser(user.name); return out();
    }
    if (m === 'DELETE') {
      const old = auth.deleteProfile(user.name, id); station.wls.delete(key); const n = logbook.retire(key); voice.retire(key);
      station.refreshUser(user.name); station.log(`Profil „${old.name}“ von ${user.name} gelöscht` + (n ? ` (Log mit ${n} QSOs als Datei aufgehoben)` : '')); return out();
    }
  }

  // Sprachspeicher des Profils: Beschriftung, CQ-Schleife, Aufnahmen
  if (p === '/api/me/voice' || p.startsWith('/api/me/voice/')) {
    if (rank < 1) return json(res, 403, { error: 'Nur für Operatoren' });
    const key = auth.profileKey(user.name, url.searchParams.get('profile') || ''), i = p.slice('/api/me/voice/'.length), done = (r) => { station.sendToUser(user.name, { t: 'voiceChanged' }); return json(res, 200, r); };
    if (!i && m === 'GET') return json(res, 200, voice.meta(key));
    if (!i && m === 'PUT') return done(voice.setMeta(key, await readJsonBody(req)));
    if (i && m === 'GET') return json(res, 200, { data: voice.clip(key, i) });
    if (i && m === 'PUT') return done(voice.setClip(key, i, (await readJsonBody(req, 400000)).data));
    if (i && m === 'DELETE') return done(voice.delClip(key, i));
  }

  // Ansicht je Benutzer und Gerätetyp (Handy/Tablet bzw. PC), auf dem Gateway gespeichert
  if (p === '/api/me/layout') {
    const kind = url.searchParams.get('dev') === 'mobile' ? 'mobile' : 'desktop';
    const all = cfgMod.readJson('layouts.json', {});
    if (m === 'GET') return json(res, 200, { layout: (all[user.name] || {})[kind] || null });
    if (m === 'PUT') {
      const b = await readJsonBody(req); const txt = JSON.stringify(b.layout || null);
      if (txt.length > 8000) throw new Error('Ansicht zu groß');
      (all[user.name] = all[user.name] || {})[kind] = b.layout || null; cfgMod.writeJson('layouts.json', all);
      return json(res, 200, { ok: true });
    }
  }

  // Wasserfall/Spektrum je Benutzer und Radio
  if (p === '/api/me/waterfall') {
    const id = String(url.searchParams.get('radio') || ''); if (!(station.cfg.radios || []).some(r => r.id === id)) return json(res, 404, { error: 'Radio unbekannt' });
    const all = cfgMod.readJson('waterfall.json', {}), own = Object.hasOwn(all, user.name) ? all[user.name] : {};
    if (m === 'GET') return json(res, 200, { wf: Object.hasOwn(own, id) ? own[id] : null });
    if (m === 'PUT') {
      const b = await readJsonBody(req), num = (k, lo, hi, d) => Number.isFinite(+b[k]) ? Math.max(lo, Math.min(hi, +b[k])) : d;
      all[user.name] = { ...own, [id]: { gain: num('gain', 0, 100, 50), black: num('black', 0, 125, 15), off: num('off', 0, 100, 50), auto: !!b.auto, tempo: num('tempo', 50, 200, 100), avg: num('avg', 0, 2, 1) } };
      cfgMod.writeJson('waterfall.json', all);
      return json(res, 200, { ok: true });
    }
  }

  // PTT je Benutzer: Lock an/aus, angelernte Taste, Fußschalter verwenden
  if (p === '/api/me/ptt') {
    const all = cfgMod.readJson('ptt.json', {});
    if (m === 'GET') return json(res, 200, { ptt: Object.hasOwn(all, user.name) ? all[user.name] : null });
    if (m === 'PUT') {
      const b = await readJsonBody(req), k = b.key || {}, code = String(k.code || '').slice(0, 40);
      if (!code || code === 'Escape') throw new Error('Ungültige PTT-Taste');
      all[user.name] = { lock: !!b.lock, key: { code, label: String(k.label || code).slice(0, 40), free: !!k.free }, foot: !!b.foot };
      cfgMod.writeJson('ptt.json', all);
      return json(res, 200, { ok: true });
    }
  }

  // Bedienknöpfe (Icom RC-28, CTR2-MIDI) je Benutzer: an/aus, Drehrichtung, Belegung
  // Schwelle der RTTY-Rauschsperre (dB), je Benutzer
  if (p === '/api/me/rtty') {
    const all = cfgMod.readJson('rtty.json', {});
    if (m === 'GET') return json(res, 200, { rtty: Object.hasOwn(all, user.name) ? all[user.name] : null });
    if (m === 'PUT') { const b = await readJsonBody(req), v = +b.sq; all[user.name] = { sq: Number.isFinite(v) ? Math.max(0, Math.min(30, Math.round(v * 2) / 2)) : 9 }; cfgMod.writeJson('rtty.json', all); return json(res, 200, { rtty: all[user.name] }); }
  }
  // Mithörton für CW-Text, je Benutzer (der Ton selbst entsteht im Browser)
  if (p === '/api/me/sidetone') {
    const all = cfgMod.readJson('sidetone.json', {});
    if (m === 'GET') return json(res, 200, { sidetone: Object.hasOwn(all, user.name) ? all[user.name] : null });
    if (m === 'PUT') {
      const b = await readJsonBody(req), n = (v, lo, hi, d) => Number.isFinite(+v) ? Math.max(lo, Math.min(hi, Math.round(+v))) : d;
      all[user.name] = { on: !!b.on, hz: n(b.hz, 300, 1200, 600), vol: n(b.vol, 0, 100, 40) }; cfgMod.writeJson('sidetone.json', all);
      return json(res, 200, { sidetone: all[user.name] });
    }
  }
  if (p === '/api/me/knobs') {
    const all = cfgMod.readJson('knobs.json', {});
    if (m === 'GET') return json(res, 200, { knobs: Object.hasOwn(all, user.name) ? all[user.name] : null });
    if (m === 'PUT') {
      const b = await readJsonBody(req), ACT = /^(none|ptt|step|split|ab|mode|bandup|banddn|vol|m([1-9]|1[0-2]))$/, out = {};
      for (const [d, flags, keys] of [['rc28', ['on', 'rev'], ['tx', 'f1', 'f1l', 'f2', 'f2l']], ['ctr2', ['on', 'rev', 'ext'], ['push', 'jack', 'b1', 'b1l', 'b2', 'b2l', 'b3', 'b3l', 'b4', 'b4l', 'b5', 'b5l', 'b6', 'b6l']], ['fc', ['on', 'rev', 'accel'], ['x1s', 'x1c', 'x1l', 'x2s', 'x2c', 'x2l', 'x3s', 'x3c', 'x3l']]]) {
        const s = (b && b[d]) || {}; if (!b || !b[d]) { if (Object.hasOwn(all, user.name) && all[user.name][d]) out[d] = all[user.name][d]; continue; } out[d] = {};
        for (const k of flags) out[d][k] = !!s[k];
        for (const k of keys) if (ACT.test(String(s[k])) || (d === 'fc' && /^(target[AB]?|targetRit|atob|rit|ritclr|filter|nb|nr|rxant)$/.test(String(s[k])))) out[d][k] = String(s[k]);
      }
      all[user.name] = out; cfgMod.writeJson('knobs.json', all);
      return json(res, 200, { ok: true });
    }
  }

  // Logbuch – jeder Benutzer hat sein eigenes (Admins können fremde Logs ansehen)
  const logOwner = (rank >= 2 && url.searchParams.get('user')) ? String(url.searchParams.get('user')) : user.name;
  const logKey = auth.getUser(logOwner) ? auth.profileKey(logOwner, url.searchParams.get('profile') || '') : logOwner;   // ohne Angabe: aktives Profil
  const book = logbook.forUser(logKey), logProf = auth.getProfile(logKey) || {};
  const ownerCall = logProf.call || cfg.station.callsign;
  if (p === '/api/log' && m === 'GET') { const all = book.all(); const n = Math.min(+url.searchParams.get('n') || 200, 5000); return json(res, 200, { owner: logOwner, total: all.length, qsos: all.slice(-n).reverse(), nextSerial: book.nextSerial() }); }
  if (p === '/api/log' && m === 'POST') {
    if (rank < 1) return json(res, 403, { error: 'Nur Operatoren' });
    const rec = station.logQso(await readJsonBody(req), user); station.sendToUser(user.name, { t: 'logChanged', qso: rec }); return json(res, 200, { qso: rec });
  }
  if (p.startsWith('/api/log/') && m === 'DELETE') {
    if (rank < 1) return json(res, 403, { error: 'Nur Operatoren' });
    book.remove(p.slice(9)); station.sendToUser(logOwner, { t: 'logChanged' }); return json(res, 200, {});
  }
  if (p === '/api/adif' && m === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${ownerCall.replace(/[^A-Za-z0-9]/g, '_')}-log.adi"` });
    return res.end(book.toAdif(ownerCall));
  }
  if (p === '/api/adif' && m === 'POST') {
    if (rank < 1) return json(res, 403, { error: 'Nur Operatoren' });
    const n = book.fromAdif(await readBody(req), logProf.operator || ownerCall, ownerCall); station.sendToUser(logOwner, { t: 'logChanged' }); return json(res, 200, { imported: n });
  }

  // Admin
  if (p.startsWith('/api/admin/')) {
    if (rank < 2) return json(res, 403, { error: 'Nur Admins' });
    const sub = p.slice(11);
    if (sub === 'users' && m === 'GET') return json(res, 200, { users: auth.listUsers() });
    if (sub === 'users' && m === 'POST') { auth.createUser(await readJsonBody(req)); return json(res, 200, { users: auth.listUsers() }); }
    if (sub.startsWith('users/')) {
      const name = decodeURIComponent(sub.slice(6));
      if (m === 'PATCH') { auth.updateUser(name, await readJsonBody(req)); station.refreshUser(name); return json(res, 200, { users: auth.listUsers() }); }
      if (m === 'DELETE') { if (name === user.name) throw new Error('Eigenes Konto nicht löschbar'); auth.deleteUser(name); station.refreshUser(name); return json(res, 200, { users: auth.listUsers() }); }
    }
    if (sub === 'config' && m === 'GET') return json(res, 200, { config: cfg, dataDir: cfgMod.DATA_DIR });
    if (sub === 'config' && m === 'PUT') {
      const b = await readJsonBody(req); const merged = cfgMod.deepMerge(cfgMod.DEFAULTS, cfgMod.migrate(b.config || {}));
      // Geräte prüfen
      const RT = ['flex', 'k3s', 'ft2000', 'ic7300', 'ft710', 'demo'], OT = ['gs232-tcp', 'gs232-serial', 'prosistel', 'rotctld', 'nodered'];
      merged.radios = (merged.radios || []).filter(d => d && RT.includes(d.type)).map(d => ({ ...cfgMod.RADIO_DEFAULTS[d.type], ...d, id: d.id || cfgMod.newId('radio'), name: String(d.name || d.type).slice(0, 40) }));
      merged.ags = (merged.ags || []).filter(d => d && String(d.host || '').trim()).map(d => ({ id: d.id || cfgMod.newId('ag'), name: String(d.name || 'Antenna Genius').slice(0, 40), type: 'ag', host: String(d.host).trim().slice(0, 100), port: Math.max(1, Math.min(65535, +d.port || 9007)) }));
      merged.interlock = require('./interlock').clean(merged.interlock, merged.ags);
      merged.rotors = (merged.rotors || []).filter(d => d && OT.includes(d.type)).map(d => ({ ...cfgMod.ROTOR_DEFAULTS[d.type], ...d, id: d.id || cfgMod.newId('rotor'), name: String(d.name || 'Rotor').slice(0, 40), antennas: cfgMod.cleanAntennas(d.antennas) }));
      cfgMod.save(merged); const httpChanged = JSON.stringify(merged.http) !== JSON.stringify(cfg.http) || JSON.stringify(merged.https) !== JSON.stringify(cfg.https);
      const changed = (k) => JSON.stringify(merged[k]) !== JSON.stringify(cfg[k]);
      const auxCh = changed('rotors') || changed('cluster') || changed('station') || changed('ags');
      Object.keys(cfg).forEach(k => delete cfg[k]); Object.assign(cfg, merged);
      station.syncRigs();
      if (auxCh) await station.restartAux();
      station.pushUsb();   // „eingerichtet als …“ in der USB-Liste
      station.log(`Konfiguration geändert von ${user.name}`);
      return json(res, 200, { ok: true, restartNeeded: httpChanged });
    }
    if (sub === 'txlog' && m === 'GET') {
      let lines = []; try { lines = fs.readFileSync(path.join(cfgMod.DATA_DIR, 'txlog.jsonl'), 'utf8').trim().split('\n').slice(-500).reverse().map(l => JSON.parse(l)); } catch {}
      return json(res, 200, { entries: lines });
    }
    if (sub === 'nodered/rotors' && m === 'POST') {
      // Rotoren aus Node-RED abrufen (für den Einrichtungsdialog). Gespeichertes Passwort/Token
      // wird verwendet, wenn das Feld leer bleibt und ein vorhandener Rotor bearbeitet wird.
      const b = await readJsonBody(req); const old = (cfg.rotors || []).find(r => r.id === b.id) || {};
      const c = { url: b.url, user: b.user, token: b.token || old.token || '', pass: b.pass || old.pass || '' };
      try { const list = await require('./rotor').nrRequest(c, ''); return json(res, 200, { rotors: Array.isArray(list) ? list : [] }); }
      catch (e) { return json(res, 400, { error: e.message }); }
    }
    // Panadapter am S-Meter eichen: misst am laufenden Radio und liefert den Wert für den Gerätedialog
    if (sub === 'pancal' && m === 'POST') {
      const b = await readJsonBody(req), rig = station.rig(String(b.id || '')), r = rig && rig.running && rig.radio;
      if (!r) return json(res, 400, { error: 'Radio nicht verbunden. Bitte das Radio in der Hauptansicht auswählen' });
      if (!r.calibrate) return json(res, 400, { error: 'Für dieses Radio nicht vorgesehen' });
      try { const c = await r.calibrate(); rig.log(`Panadapter-Eichung (${user.name}): ${c.key} ${c.cal} dB, S-Meter ${c.smeter} dBm, Grundrauschen ${c.floor} dBm`); return json(res, 200, c); }
      catch (e) { return json(res, 400, { error: e.message }); }
    }
    if (sub === 'discover/flex' && m === 'GET') return json(res, 200, { radios: await require('./radios/flex').discoverAll() });
    if (sub === 'restart' && m === 'POST') {
      if (!SERVICE) return json(res, 400, { error: 'Neustart nur möglich, wenn ML-Remote als Dienst läuft' });
      json(res, 200, { ok: true }); station.log(`Neustart angefordert von ${user.name}`);
      setTimeout(() => shutdown('Neustart', 3), 300); return;
    }
    if (sub === 'backup' && m === 'GET') {
      station.log(`Sicherung heruntergeladen von ${user.name}`);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="ML-Remote-Sicherung-${new Date().toISOString().slice(0, 10)}.json"` });
      return res.end(JSON.stringify(require('./backup').create(VERSION)));
    }
    if (sub === 'backup' && m === 'POST') {
      const b = await readJsonBody(req, 200 * 1024 * 1024);
      if ([...station.rigs.values()].some(r => r.tx)) return json(res, 409, { error: 'Gerade wird gesendet – bitte danach erneut versuchen' });
      const r = require('./backup').restore(b, VERSION), svc = SERVICE;
      station.log(`Sicherung vom ${b.date || '?'} eingespielt von ${user.name} (${r.files} Dateien), bisheriger Stand: ${r.old}`);
      json(res, 200, { ok: true, files: r.files, restart: svc });
      if (svc) setTimeout(() => shutdown('Wiederherstellung', 3), 300);
      return;
    }
    // Update: Datei hochladen (geprüft, noch nichts geändert), dann einspielen
    if (sub === 'update' && m === 'GET') return json(res, 200, { ...update.status(), version: VERSION, base: BASE });
    if (sub === 'update/upload' && m === 'POST') {
      if (!String(req.headers['content-type'] || '').startsWith('application/octet-stream')) throw new Error('Datei erwartet');
      const st = await update.receive(req); station.log(`Update-Datei ${st.version} hochgeladen von ${user.name}`);
      return json(res, 200, { ...update.status(), version: VERSION, base: BASE });
    }
    if (sub === 'update/install' && m === 'POST') {
      const busy = txBusy;
      if (busy()) return json(res, 409, { error: 'Gerade wird gesendet – bitte danach erneut versuchen' });
      const v = await update.install(); station.log(`Update von ${VERSION} auf ${v} gestartet von ${user.name}`);
      json(res, 200, { ok: true, version: v });
      // Während des Entpackens begonnene Sendung noch zu Ende lassen (höchstens 3 min)
      const end = Date.now() + 180000, go = () => { if (busy() && Date.now() < end) return setTimeout(go, 500); shutdown('Update', 3); }; setTimeout(go, 300);
      return;
    }
    // Update von GitHub: suchen, dann holt und installiert es der Hilfsdienst
    if (sub === 'update/search' && m === 'POST') { await update.search(VERSION); return json(res, 200, { ...update.status(), version: VERSION, base: BASE }); }
    if (sub === 'update/online' && m === 'POST') {
      if (txBusy()) return json(res, 409, { error: 'Gerade wird gesendet – bitte danach erneut versuchen' });
      const v = await update.online(); station.log(`Update von GitHub: ${VERSION} auf ${v}, gestartet von ${user.name}`); return json(res, 200, { ok: true, version: v });
    }
    if (sub === 'zerotier' && m === 'GET') return json(res, 200, { ...await helper.ztStatus(), http: cfg.http.port, https: cfg.https.enabled ? cfg.https.port : 0 });
    if (sub === 'zerotier' && m === 'POST') { const id = String((await readJsonBody(req)).id || '').trim().toLowerCase(); await helper.ztJoin(id); station.log(`ZeroTier: Netz ${id} eingetragen von ${user.name}`); return json(res, 200, { ok: true }); }
    if (sub === 'zerotier' && m === 'DELETE') { await helper.ztLeave(); station.log(`ZeroTier: Netz getrennt von ${user.name}`); return json(res, 200, { ok: true }); }
    if (sub === 'syslog' && m === 'GET') return json(res, 200, { lines: station.logLines.slice().reverse() });
    if (sub === 'devices' && m === 'GET') {
      return json(res, 200, station.usbState());
    }
    if (sub === 'status' && m === 'GET') return json(res, 200, { radios: [...station.rigs.values()].map(r => ({ ...r.info(), status: r.state().status, model: r.state().model || '' })), rotors: station.rotorList(), service: SERVICE, cluster: station.cluster.status(), wavelogPending: auth.allKeys().reduce((n, k) => n + logbook.forUser(k).all().filter(q => q.wl === 'pending' || q.wl === 'err').length, 0), cty: cty.isLoaded(), logfile: LOGFILE, version: VERSION, uptime: Math.round(process.uptime()), clients: station.clients.size });
  }
  return json(res, 404, { error: 'Unbekannt' });
}

function handler(req, res) {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/api/')) {
    api(req, res, url).catch((e) => json(res, 400, { error: e.message }));
  } else serveStatic(req, res);
}

function attachWs(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  server.on('upgrade', (req, sock, head) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/ws') return sock.destroy();
    const origin = req.headers.origin;
    if (origin) { try { if (new URL(origin).host !== req.headers.host && !req.headers['x-forwarded-host']) return sock.destroy(); } catch { return sock.destroy(); } }
    const user = sessionUser(req);
    if (!user) { sock.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return sock.destroy(); }
    wss.handleUpgrade(req, sock, head, (ws) => url.searchParams.get('link') === '1' ? station.links.add(ws, user, clientIp(req)) : station.addClient(ws, user, clientIp(req)));
  });
}

function lanIps() { return Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address); }

async function tlsOptions() {
  const h = cfg.https;
  if (h.certFile && h.keyFile) return { cert: fs.readFileSync(h.certFile), key: fs.readFileSync(h.keyFile) };
  const cf = path.join(cfgMod.DATA_DIR, 'selfsigned-cert.pem'), kf = path.join(cfgMod.DATA_DIR, 'selfsigned-key.pem');
  if (!fs.existsSync(cf)) {
    const selfsigned = require('selfsigned');
    const alt = [{ type: 2, value: 'localhost' }, { type: 2, value: os.hostname() }, { type: 7, ip: '127.0.0.1' }, ...lanIps().map(ip => ({ type: 7, ip }))];
    const pems = await Promise.resolve(selfsigned.generate([{ name: 'commonName', value: 'ML-Remote ' + os.hostname() }], { days: 3650, keySize: 2048, algorithm: 'sha256', extensions: [{ name: 'subjectAltName', altNames: alt }] }));
    fs.writeFileSync(cf, pems.cert); fs.writeFileSync(kf, pems.private);
  }
  return { cert: fs.readFileSync(cf), key: fs.readFileSync(kf) };
}

async function main() {
  station.startAux(); usb.start();
  cty.init(cfg.ctyUrl, (m) => station.log(m));
  const srv = http.createServer(handler); attachWs(srv);
  srv.listen(cfg.http.port, cfg.http.bind, () => { setTimeout(() => { if (!shuttingDown) update.confirm((m) => station.log(m)); }, 10000); console.log(`HTTP:  http://localhost:${cfg.http.port}  (LAN: ${lanIps().map(i => `http://${i}:${cfg.http.port}`).join(', ')})`); });
  srv.on('error', (e) => { if (e.code === 'EADDRINUSE') fatal(`Port ${cfg.http.port} ist schon belegt. Läuft ML-Remote bereits, oder nutzt ein anderes Programm den Port? Anderen Port mit „sudo ml-remote port NUMMER“ eintragen.`, 2); else console.error('HTTP-Fehler:', e.message); });
  if (cfg.https.enabled) {
    try {
      const s2 = https.createServer(await tlsOptions(), handler); attachWs(s2);
      s2.listen(cfg.https.port, cfg.http.bind, () => console.log(`HTTPS: https://localhost:${cfg.https.port}  (für Mikrofon im Browser nötig, außer über localhost)`));
      s2.on('error', (e) => console.error('HTTPS-Fehler:', e.message));
    } catch (e) { console.error('HTTPS nicht gestartet:', e.message); }
  }
  if (!auth.hasUsers()) {
    console.log('Noch kein Admin angelegt: sudo ml-remote password NAME');
  }
}

let shuttingDown = false;
async function shutdown(sig, code) {
  if (shuttingDown) return; shuttingDown = true;
  console.log(`\n${sig}: Sender aus, Radio trennen …`);
  try { await Promise.race([station.stopAll(), new Promise(r => setTimeout(r, 2500))]); } catch {}
  process.exit(code || 0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGHUP', () => shutdown('SIGHUP'));
process.on('uncaughtException', (e) => { console.error('Unerwarteter Fehler:', e && e.stack || e); try { for (const r of station.rigs.values()) r.unkey('interner Fehler'); } catch {} });
process.on('unhandledRejection', (e) => { console.error('Unbehandelter Fehler:', e && e.stack || e); });

main().catch((e) => fatal(e && e.stack || String(e)));
