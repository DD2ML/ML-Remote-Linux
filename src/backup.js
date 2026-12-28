'use strict';
// Sicherung: Einstellungen, Benutzer, Ansichten, PTT-Belegung und Logs in einer JSON-Datei; Einspielen mit Prüfung.
const fs = require('fs');
const path = require('path');
const { DATA_DIR, freeze } = require('./config');

const TOP = ['config.json', 'users.json', 'layouts.json', 'ptt.json', 'knobs.json', 'sidetone.json', 'rtty.json', 'rade.json', 'freedvreporter.json', 'waterfall.json', 'audiolevels.json', 'eq.json', 'flexversion.json', 'state.json', 'selection.json', 'flexclients.json', 'flexstate.json', 'log.json', 'log-migriert.json', 'txlog.jsonl'];
// Aus Wavelog abgeholte QSOs (*.wavelog.json) bleiben draußen, sie werden neu geholt
const allowed = (n) => TOP.includes(n) || (/^logs\/[^\/\\:*?"<>|]+\.json$/.test(n) && !/\.wavelog\.json$/.test(n)) || /^voice\/[a-z0-9_.@-]+\.json$/.test(n);

function create(version) {
  const files = {};
  const add = (n) => { try { files[n] = fs.readFileSync(path.join(DATA_DIR, n), 'utf8'); } catch {} };
  TOP.forEach(add);
  let logs = []; try { logs = fs.readdirSync(path.join(DATA_DIR, 'logs')); } catch {}
  logs.map(f => 'logs/' + f).filter(allowed).forEach(add);
  let vs = []; try { vs = fs.readdirSync(path.join(DATA_DIR, 'voice')); } catch {}
  vs.map(f => 'voice/' + f).filter(allowed).forEach(add);
  return { app: 'ML-Remote', kind: 'backup', version, date: new Date().toISOString(), files };
}
function check(b) {
  if (!b || b.app !== 'ML-Remote' || b.kind !== 'backup' || !b.files || typeof b.files !== 'object') throw new Error('Das ist keine ML-Remote-Sicherung');
  for (const [n, txt] of Object.entries(b.files)) {
    if (!allowed(n) || typeof txt !== 'string') throw new Error('Unerwartete Datei in der Sicherung: ' + n);
    if (n.endsWith('.json')) { try { JSON.parse(txt); } catch { throw new Error('Beschädigte Datei in der Sicherung: ' + n); } }
  }
  const has = (n) => Object.hasOwn(b.files, n);
  if (!has('config.json') || !has('users.json')) throw new Error('Sicherung unvollständig (Einstellungen oder Benutzer fehlen)');
  const users = JSON.parse(b.files['users.json']);
  if (!Array.isArray(users) || !users.some(u => u && u.role === 'admin')) throw new Error('In der Sicherung gibt es keinen Admin');
}
// Spielt die Sicherung ein. Der bisherige Stand wird vorher in DATA_DIR/backup abgelegt.
function restore(b, version) {
  check(b);
  const dir = path.join(DATA_DIR, 'backup'); fs.mkdirSync(dir, { recursive: true });
  const old = path.join(dir, `vor-Wiederherstellung-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(old, JSON.stringify(create(version)));
  const names = Object.keys(b.files);
  for (const n of names) { const f = path.join(DATA_DIR, n); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.neu', b.files[n]); }
  for (const n of names) { const f = path.join(DATA_DIR, n); fs.renameSync(f + '.neu', f); }
  freeze();
  return { files: names.length, old };
}
module.exports = { create, restore };
