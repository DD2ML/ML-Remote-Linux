'use strict';
const crypto = require('crypto');
const cfgMod = require('./config');

const ROLES = ['listener', 'operator', 'admin'];
const sessions = new Map();          // token -> { user, created, last }
const failures = new Map();          // ip -> { count, first, lockedUntil }
const SESSION_TTL = 30 * 24 * 3600 * 1000;

let usersCache = null;
function cached() { if (!usersCache) { usersCache = cfgMod.readJson('users.json', []); usersCache.forEach(normalize); } return usersCache; }   // nur lesen
function loadUsers() { return JSON.parse(JSON.stringify(cached())); }
// call/wavelog spiegeln das erste Profil, damit auch eine ältere Version die Datei noch lesen kann
function saveUsers(users) {
  for (const u of users) { normalize(u); const p = u.profiles.find(x => x.id === FIRST); if (p) { u.call = p.call; if (p.wavelog) u.wavelog = p.wavelog; else delete u.wavelog; } }
  cfgMod.writeJson('users.json', users); usersCache = null;
}

// ---------- Profile je Benutzer: { id, name, call, locator, operator, wavelog, macros } ----------
// Jedes Profil hat sein eigenes Log. Schlüssel für Log und Wavelog: erstes Profil = Benutzername (bisherige Dateien), sonst Name@Profil.
const FIRST = 'p1';
function normalize(u) {
  if (!Array.isArray(u.profiles) || !u.profiles.length) u.profiles = [{ id: FIRST, name: u.call || 'Standard', call: u.call || '', locator: '', operator: '', wavelog: u.wavelog || null, macros: null }];
  if (!u.profiles.some(p => p.id === u.profile)) u.profile = u.profiles[0].id;
  return u;
}
const activeOf = (u) => u.profiles.find(p => p.id === u.profile);
const keyOf = (name, id) => id === FIRST ? name : name + '@' + id;
function byKey(users, key) { const [name, id] = String(key).split('@'); const u = users.find(x => x.name === name); return { u, p: u && u.profiles.find(p => p.id === (id || FIRST)) }; }
function activeKey(name) { const u = cached().find(x => x.name === name); return u ? keyOf(name, u.profile) : name; }
// Schlüssel eines bestimmten Profils (ohne Angabe: des aktiven)
function profileKey(name, id) { const u = loadUsers().find(x => x.name === name); if (!u) throw new Error('Benutzer nicht gefunden'); if (!id) return keyOf(name, u.profile); if (!u.profiles.some(p => p.id === id)) throw new Error('Profil nicht gefunden'); return keyOf(name, id); }
const userOfKey = (key) => String(key).split('@')[0];
function allKeys() { return cached().flatMap(u => u.profiles.map(p => keyOf(u.name, p.id))); }
function getProfile(key) { return byKey(cached(), key).p || null; }
function profileView(u) { return u.profiles.map(p => { const w = p.wavelog || {}; return { id: p.id, name: p.name, call: p.call, locator: p.locator, operator: p.operator, active: p.id === u.profile, hasWavelog: !!(w.enabled && w.url && w.apiKey) }; }); }
function cleanProfile(b, cur) {
  const o = { ...cur }, S = (v) => String(v ?? '').trim();
  if (b.name !== undefined) { o.name = S(b.name).slice(0, 30); }
  if (b.call !== undefined) { o.call = S(b.call).toUpperCase(); if (o.call && !/^(?=.*\d)[A-Z0-9/]{3,15}$/.test(o.call)) throw new Error('Ungültiges Rufzeichen'); }
  if (b.locator !== undefined) { o.locator = S(b.locator).toUpperCase(); if (o.locator && !/^[A-R]{2}\d{2}([A-X]{2}(\d{2})?)?$/.test(o.locator)) throw new Error('Ungültiger Locator (z. B. JN58TD)'); }
  if (b.operator !== undefined) { o.operator = S(b.operator).toUpperCase(); if (o.operator && !/^(?=.*\d)[A-Z0-9/]{3,15}$/.test(o.operator)) throw new Error('Ungültiges Operator-Rufzeichen'); }
  if (!o.name) o.name = o.call || 'Standard';
  return o;
}
function addProfile(name, b) {
  const users = loadUsers(), u = users.find(x => x.name === name); if (!u) throw new Error('Benutzer nicht gefunden');
  if (u.profiles.length >= 20) throw new Error('Höchstens 20 Profile');
  if (!String(b.call || '').trim()) throw new Error('Rufzeichen fehlt');
  const p = cleanProfile(b, { id: 'p' + crypto.randomBytes(3).toString('hex'), name: '', call: '', locator: '', operator: '', wavelog: null, macros: null });
  if (u.profiles.some(x => x.name.toLowerCase() === p.name.toLowerCase())) throw new Error('Ein Profil mit diesem Namen gibt es schon');
  u.profiles.push(p); saveUsers(users); return p;
}
function updateProfile(name, id, b) {
  const users = loadUsers(), u = users.find(x => x.name === name), i = u ? u.profiles.findIndex(p => p.id === id) : -1; if (i < 0) throw new Error('Profil nicht gefunden');
  const p = cleanProfile(b, u.profiles[i]);
  if (u.profiles.some(x => x.id !== id && x.name.toLowerCase() === p.name.toLowerCase())) throw new Error('Ein Profil mit diesem Namen gibt es schon');
  // CW- und RTTY-Makros getrennt
  for (const k of ['macros', 'macrosRtty']) if (b[k] !== undefined) {
    if (b[k] !== null && !(Array.isArray(b[k]) && b[k].length === 12 && b[k].every(m => Array.isArray(m) && m.length === 2))) throw new Error('Ungültige Makros');
    p[k] = b[k] && b[k].map(([l, t]) => [String(l ?? '').slice(0, 12), String(t ?? '').slice(0, 120)]);
  }
  u.profiles[i] = p; saveUsers(users); return p;
}
function setActiveProfile(name, id) { const users = loadUsers(), u = users.find(x => x.name === name); if (!u || !u.profiles.some(p => p.id === id)) throw new Error('Profil nicht gefunden'); u.profile = id; saveUsers(users); }
function deleteProfile(name, id) {
  const users = loadUsers(), u = users.find(x => x.name === name), p = u && u.profiles.find(x => x.id === id); if (!p) throw new Error('Profil nicht gefunden');
  if (u.profile === id) throw new Error('Das aktive Profil kann nicht gelöscht werden');
  u.profiles = u.profiles.filter(x => x.id !== id); saveUsers(users); return p;
}

function hashPw(pw, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pw), salt, 64).toString('hex');
  return { salt, hash };
}
function checkPw(user, pw) {
  const { hash } = hashPw(pw, user.salt);
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(user.hash, 'hex'));
}

// call, locator, operator: immer vom aktiven Profil
function publicUser(u) { const p = activeOf(u), w = p.wavelog || {}; return { name: u.name, call: p.call || '', locator: p.locator || '', operator: p.operator || '', role: u.role, tx: !!u.tx, hasWavelog: !!(w.enabled && w.url && w.apiKey), profile: p.id, profiles: profileView(u), macros: p.macros || null, macrosRtty: p.macrosRtty || null }; }

function hasUsers() { return loadUsers().length > 0; }

function createUser({ name, call, role, tx, password }) {
  name = String(name || '').trim();
  if (!/^[A-Za-z0-9_.\-]{2,32}$/.test(name)) throw new Error('Ungültiger Benutzername');
  if (!ROLES.includes(role)) throw new Error('Ungültige Rolle');
  if (!password || String(password).length < 8) throw new Error('Passwort mindestens 8 Zeichen');
  const users = loadUsers();
  if (users.some(u => u.name.toLowerCase() === name.toLowerCase())) throw new Error('Benutzer existiert bereits');
  const { salt, hash } = hashPw(password);
  users.push({ name, call: String(call || '').toUpperCase(), role, tx: !!tx, salt, hash, created: Date.now() });
  saveUsers(users);
}

function updateUser(name, patch) {
  const users = loadUsers();
  const u = users.find(x => x.name === name);
  if (!u) throw new Error('Benutzer nicht gefunden');
  if (patch.role !== undefined) {
    if (!ROLES.includes(patch.role)) throw new Error('Ungültige Rolle');
    if (u.role === 'admin' && patch.role !== 'admin' && users.filter(x => x.role === 'admin').length === 1) throw new Error('Letzter Admin kann nicht herabgestuft werden');
    u.role = patch.role;
  }
  if (patch.tx !== undefined) u.tx = !!patch.tx;
  if (patch.call !== undefined) { const i = u.profiles.findIndex(p => p.id === u.profile); u.profiles[i] = cleanProfile({ call: patch.call }, u.profiles[i]); }   // Rufzeichen des aktiven Profils
  if (patch.password) {
    if (String(patch.password).length < 8) throw new Error('Passwort mindestens 8 Zeichen');
    Object.assign(u, hashPw(patch.password));
    for (const [t, s] of sessions) if (s.user === name) sessions.delete(t);
  }
  saveUsers(users);
  return publicUser(u);
}

function deleteUser(name) {
  const users = loadUsers();
  const u = users.find(x => x.name === name);
  if (!u) throw new Error('Benutzer nicht gefunden');
  if (u.role === 'admin' && users.filter(x => x.role === 'admin').length === 1) throw new Error('Letzter Admin kann nicht gelöscht werden');
  saveUsers(users.filter(x => x.name !== name));
  try { const f = cfgMod.readJson('freedvreporter.json', {}); if (Object.hasOwn(f, name)) { delete f[name]; cfgMod.writeJson('freedvreporter.json', f); } } catch {}   // gleicher Name später: wieder aus
  for (const [t, s] of sessions) if (s.user === name) sessions.delete(t);
}

function listUsers() { return loadUsers().map(publicUser).map(({ macros, macrosRtty, ...u }) => u); }
function getUser(name) { const u = loadUsers().find(x => x.name === name); return u ? publicUser(u) : null; }

function isLocked(ip) {
  const f = failures.get(ip);
  return f && f.lockedUntil && f.lockedUntil > Date.now() ? Math.ceil((f.lockedUntil - Date.now()) / 1000) : 0;
}

function login(ip, name, password) {
  const locked = isLocked(ip);
  if (locked) return { error: 'locked', seconds: locked };
  const u = loadUsers().find(x => x.name.toLowerCase() === String(name || '').toLowerCase());
  if (!u || !checkPw(u, password)) {
    const now = Date.now();
    let f = failures.get(ip);
    if (!f || now - f.first > 10 * 60000) f = { count: 0, first: now, lockedUntil: 0 };
    f.count++;
    if (f.count >= 5) { f.lockedUntil = now + 15 * 60000; f.count = 0; f.first = now; }
    failures.set(ip, f);
    return { error: 'invalid' };
  }
  failures.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { user: u.name, created: Date.now(), last: Date.now() });
  return { token, user: publicUser(u) };
}

function logout(token) { sessions.delete(token); }

function fromToken(token) {
  const s = token && sessions.get(token);
  if (!s) return null;
  if (Date.now() - s.created > SESSION_TTL) { sessions.delete(token); return null; }
  const u = getUser(s.user);
  if (!u) { sessions.delete(token); return null; }
  s.last = Date.now();
  return u;
}

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return out;
}

// Persönlicher Wavelog-Zugang je Profil (nur der Benutzer selbst sieht/ändert ihn)
function getWavelog(key) { const { p } = byKey(cached(), key); return p && p.wavelog ? p.wavelog : null; }
function setWavelog(key, w) {
  const users = loadUsers(), { p } = byKey(users, key); if (!p) throw new Error('Profil nicht gefunden');
  p.wavelog = w; saveUsers(users);
}

module.exports = { activeKey, profileKey, userOfKey, allKeys, getProfile, addProfile, updateProfile, setActiveProfile, deleteProfile, getWavelog, setWavelog, ROLES, hasUsers, createUser, updateUser, deleteUser, listUsers, getUser, login, logout, fromToken, parseCookies };
