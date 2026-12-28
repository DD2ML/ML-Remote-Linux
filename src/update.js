'use strict';
// Update im Browser: Installationsdatei annehmen, prüfen, entpacken und umschalten. Läuft ohne Root-Rechte im Programmordner.
// Aufbau: MLR_HOME/versions/<Version>-<Zeit>, MLR_HOME/current zeigt auf die laufende. Bestätigt sich eine neue Version nicht, schaltet start.sh zurück.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const HOME = process.env.MLR_HOME || '', MAX = 400e6;
const F = (n) => path.join(HOME, n), PKG = () => F('upload.sh'), PROBE = () => F('probe');
const HEAD = /^#!\/bin\/bash\n#MLR v=(\d+\.\d+\.\d+) base=(\S+) arch=(\S+) sys=(\d+) off=(\d+) len=(\d+) sha=([0-9a-f]{64})\n/;
const REL = process.env.MLR_RELEASES || 'https://github.com/DD2ML/ML-Remote-Linux/releases', JOB = process.env.MLR_JOB || '/run/ml-remote/update';
let staged = null, busy = '', found = null;

const sysLevel = () => { try { return +fs.readFileSync(process.env.MLR_SYSFILE || '/usr/local/lib/ml-remote/system', 'utf8') || 0; } catch { return 0; } };
function head(file) {
  const fd = fs.openSync(file, 'r'), b = Buffer.alloc(1024); let n; try { n = fs.readSync(fd, b, 0, 1024, 0); } finally { fs.closeSync(fd); }
  const m = HEAD.exec(b.toString('latin1', 0, n)); if (!m) throw new Error('Das ist keine Installationsdatei von ML-Remote Linux');
  return { version: m[1], base: m[2], arch: m[3], sys: +m[4], off: +m[5], len: +m[6], sha: m[7] };
}
const shaOf = (file, start) => new Promise((res, rej) => { const h = crypto.createHash('sha256'); fs.createReadStream(file, { start }).on('data', d => h.update(d)).on('error', rej).on('end', () => res(h.digest('hex'))); });
const drop = (f) => { try { fs.rmSync(f, { recursive: true, force: true }); } catch {} };

function receive(req) {
  if (!HOME) return Promise.reject(new Error('Update ist nur bei installiertem Dienst möglich'));
  if (busy) return Promise.reject(new Error('Es läuft schon ein Upload oder Update'));
  busy = 'upload'; staged = null; const tmp = PKG() + '.neu';
  return new Promise((res, rej) => {
    let n = 0; const w = fs.createWriteStream(tmp), bad = (e) => { req.unpipe(w); w.destroy(); rej(e); };
    try { const s = fs.statfsSync(HOME); if (s.bavail * s.bsize < 700e6) return bad(new Error('Zu wenig freier Speicherplatz (700 MB nötig)')); } catch {}
    req.on('data', (d) => { n += d.length; if (n > MAX) bad(new Error('Datei zu groß')); });
    req.on('aborted', () => bad(new Error('Upload abgebrochen'))); req.on('error', bad); w.on('error', bad); w.on('finish', () => res(n)); req.pipe(w);
  }).then(async (n) => {
    const h = head(tmp);
    if (h.arch !== process.arch) throw new Error(`Die Datei ist für ${h.arch}, dieser Rechner ist ${process.arch}`);
    if (h.off + h.len !== n || await shaOf(tmp, h.off) !== h.sha) throw new Error('Die Datei ist unvollständig oder beschädigt');
    fs.renameSync(tmp, PKG()); staged = { version: h.version, base: h.base, size: n, sys: h.sys, needRoot: h.sys > sysLevel() }; return staged;
  }).catch((e) => { drop(tmp); throw e; }).finally(() => { busy = ''; });
}

// Entpacken und umschalten; danach muss das Gateway mit Code 3 enden, der Dienst startet die neue Version
async function install() {
  if (busy) throw new Error('Es läuft schon ein Upload oder Update');
  if (!staged) throw new Error('Zuerst eine Datei hochladen');
  if (staged.needRoot) throw new Error('Diese Version ändert Systemteile. Bitte „Nach Update suchen“ verwenden oder am Pi ausführen: sudo ml-remote update DATEI');
  busy = 'install'; const h = head(PKG()), dir = F(`versions/${h.version}-${Date.now().toString(36)}`);
  try {
    if (await shaOf(PKG(), h.off) !== h.sha) throw new Error('Die Datei ist unvollständig oder beschädigt');
    fs.mkdirSync(dir, { recursive: true });
    await new Promise((res, rej) => {
      const t = spawn('tar', ['xz', '--no-same-owner', '-C', dir], { stdio: ['pipe', 'ignore', 'pipe'] }); let err = '';
      t.stderr.on('data', d => { err += d; }); t.on('error', rej); t.stdin.on('error', () => {});
      t.on('close', (c) => (c ? rej(new Error('Entpacken fehlgeschlagen: ' + err.trim().slice(0, 200))) : res())); fs.createReadStream(PKG(), { start: h.off }).pipe(t.stdin);
    });
    for (const f of ['node/node', 'src/main.js', 'VERSION']) if (!fs.existsSync(path.join(dir, f))) throw new Error('Datei fehlt im Paket: ' + f);
    if (fs.readFileSync(path.join(dir, 'VERSION'), 'utf8').trim() !== h.version) throw new Error('Versionsangabe im Paket passt nicht');
    const old = fs.realpathSync(F('current')); drop(F('probe.n')); fs.writeFileSync(PROBE(), old + '\n');
    drop(F('current.neu')); fs.symlinkSync(dir, F('current.neu')); fs.renameSync(F('current.neu'), F('current'));
    drop(PKG()); staged = null; return h.version;
  } catch (e) { drop(dir); busy = ''; throw e; }
}

// Nach erfolgreichem Start: neue Version bestätigen und ältere außer der vorigen löschen
function confirm(log) {
  if (!HOME) return;
  let old = ''; try { old = fs.readFileSync(PROBE(), 'utf8').trim(); } catch { return; }
  drop(PROBE()); drop(F('probe.n')); drop(F('rollback')); let cur = ''; try { cur = fs.realpathSync(F('current')); } catch { return; }
  for (const n of fs.readdirSync(F('versions'))) { const d = path.join(fs.realpathSync(F('versions')), n); if (d !== cur && d !== old) drop(d); }
  log('Update bestätigt, die vorige Version bleibt als Rückfall erhalten');
}
// ----- Update von GitHub: suchen macht das Gateway, laden und einspielen der Hilfsdienst (linux/install.sh) -----
const num = (v) => String(v).split('.').reduce((a, n) => a * 1000 + (+n || 0), 0);
async function text(url) { let r; try { r = await fetch(url, { signal: AbortSignal.timeout(20000), redirect: 'follow' }); } catch { throw new Error('GitHub ist nicht erreichbar'); } if (r.status === 404) return null; if (!r.ok) throw new Error('GitHub antwortet mit Fehler ' + r.status); return (await r.text()).slice(0, 100000); }
async function search(current) {
  found = null; const v = await text(REL + '/latest/download/version.txt'); if (v === null) throw new Error('Auf GitHub gibt es noch keine Veröffentlichung');
  const f = Object.fromEntries([...v.matchAll(/^(\w+)=([\w.-]+)$/gm)].map(m => [m[1], m[2]])); if (!/^\d+\.\d+\.\d+$/.test(f.version || '')) throw new Error('Die Versionsangabe auf GitHub ist nicht lesbar');
  const newer = num(f.version) > num(current); if (newer && !f['sha256_' + process.arch]) throw new Error(`Version ${f.version} gibt es nicht für diesen Rechner (${process.arch})`);
  const notes = newer ? await text(`${REL}/download/v${f.version}/changes.txt`).catch(() => null) : null;
  return found = { version: f.version, base: f.base || '', size: +f['size_' + process.arch] || 0, newer, notes: (notes || '').trim() };
}
async function online() {
  if (busy) throw new Error('Es läuft schon ein Upload oder Update'); const j = job(); if (j && !/^(done|error)$/.test(j.step)) throw new Error('Es läuft schon ein Update');
  if (!found || !found.newer) throw new Error('Zuerst nach einem Update suchen'); await require('./helper').ask('update'); return found.version;
}
function job() { try { const st = fs.statSync(JOB), [step, ...x] = fs.readFileSync(JOB, 'utf8').trim().split(' '); if (Date.now() - st.mtimeMs > 3600000) return null; return { step, text: x.join(' ') }; } catch { return null; } }
const rollback = () => { try { return HOME ? fs.readFileSync(F('rollback'), 'utf8').trim() : ''; } catch { return ''; } };
const status = () => ({ supported: !!HOME, staged, busy, found, job: job(), rollback: rollback() });
module.exports = { receive, install, search, online, confirm, status, head };
