'use strict';
// Verbindung zum Hilfsdienst mit Root-Rechten (linux/system/helper): eine Zeile hin, eine Zeile JSON zurück
const net = require('net');
const SOCK = process.env.MLR_SOCK || '/run/ml-remote/helper.sock';
function ask(cmd, ms = 20000) {
  return new Promise((res, rej) => {
    let b = ''; const s = net.connect(SOCK), t = setTimeout(() => { s.destroy(); rej(new Error('Der Hilfsdienst antwortet nicht')); }, ms), end = (e, v) => { clearTimeout(t); s.destroy(); e ? rej(e) : res(v); };
    s.on('connect', () => s.write(cmd + '\n')); s.on('data', (d) => { b += d; if (b.length > 1e6) end(new Error('Antwort des Hilfsdienstes zu lang')); });
    s.on('error', (e) => end(new Error(/ENOENT|ECONNREFUSED/.test(e.code) ? 'Der Hilfsdienst läuft nicht. Bitte am Pi ausführen: sudo ml-remote update' : e.code === 'EACCES' ? 'Kein Zugriff auf den Hilfsdienst' : e.message)));
    s.on('end', () => { let j; try { j = JSON.parse(b); } catch { return end(new Error('Der Hilfsdienst hat nicht verständlich geantwortet')); } j && j.error ? end(new Error(j.error)) : end(null, j); });
  });
}
// ZeroTier: nur das über ML-Remote eingetragene Netz zeigen
async function ztStatus() {
  const j = await ask('zt-status'), n = (j.networks || []).find(x => (x.nwid || x.id) === j.net);
  return { installed: !!j.installed, net: j.net || '', device: (j.info && j.info.address) || '', online: !!(j.info && j.info.online), name: (n && n.name) || '', state: !j.net ? '' : (n && n.status) || 'STARTING', ips: n ? (n.assignedAddresses || []).map(a => a.split('/')[0]).filter(a => /^\d+(\.\d+){3}$/.test(a)) : [] };
}
function ztJoin(id) {
  id = String(id || '').trim().toLowerCase(); if (!/^[0-9a-f]{16}$/.test(id)) return Promise.reject(new Error('Die Network-ID hat 16 Zeichen (0-9, a-f)'));
  return ask('zt-join ' + id, 300000);
}
module.exports = { ask, ztStatus, ztJoin, ztLeave: () => ask('zt-leave', 40000) };
