'use strict';
const fs = require('fs');
const path = require('path');
// Logbuch je Benutzer (logs/<name>.json) mit Worked-before/Dupe-Prüfung und ADIF-Import/-Export.
// Es gibt kein Stationslog: eine Clubstation ist ein eigener Benutzer mit Club-Rufzeichen.
const cfgMod = require('./config');
const cty = require('./cty');

const BANDS = [[1.8, 2, '160m'], [3.5, 4, '80m'], [5.3, 5.5, '60m'], [7, 7.3, '40m'], [10.1, 10.15, '30m'], [14, 14.35, '20m'], [18.068, 18.168, '17m'], [21, 21.45, '15m'], [24.89, 24.99, '12m'], [28, 29.7, '10m'], [50, 54, '6m'], [70, 71, '4m'], [144, 148, '2m'], [430, 440, '70cm']];
function bandOf(hz) { const m = hz / 1e6; const b = BANDS.find(([a, z]) => m >= a && m <= z); return b ? b[2] : ''; }

function normMode(m) { m = String(m || '').toUpperCase(); if (['USB', 'LSB'].includes(m)) return 'SSB'; if (m.startsWith('CW')) return 'CW'; if (m.startsWith('DIG') || m.startsWith('PKT') || m.startsWith('DATA')) return 'DATA'; return m; }

// Radiomodus -> Logmodus (SSB/CW/AM/FM/RTTY/FT8/...)
function logMode(m) {
  m = String(m || '').toUpperCase();
  if (['USB', 'LSB'].includes(m)) return 'SSB';
  if (m.startsWith('CW')) return 'CW';
  if (m.startsWith('RTTY')) return 'RTTY';
  if (['NFM', 'FM-N', 'PKT-FM'].includes(m)) return 'FM';
  if (['SAM'].includes(m)) return 'AM';
  if (/^(DIG|PKT|DATA)/.test(m)) return 'FT8';
  return m;
}
// Logmodus -> ADIF MODE/SUBMODE
function adifMode(q) {
  const m = String(q.mode || '').toUpperCase();
  if (m === 'SSB' || m === 'USB' || m === 'LSB') return { mode: 'SSB', sub: m === 'SSB' ? (q.freq && q.freq < 10e6 ? 'LSB' : 'USB') : m };
  if (m === 'FT4') return { mode: 'MFSK', sub: 'FT4' };
  if (m === 'FREEDV') return { mode: 'DIGITALVOICE', sub: 'FREEDV' };   // RADE
  if (m === 'PSK31') return { mode: 'PSK', sub: 'PSK31' };
  return { mode: logMode(m), sub: '' };
}

function f(tag, v) { v = String(v ?? ''); return v ? `<${tag}:${Buffer.byteLength(v, 'utf8')}>${v} ` : ''; }
function adifRecord(q, station) {
  const am = adifMode(q);
  return f('CALL', q.call) + f('QSO_DATE', q.date) + f('TIME_ON', q.time) + f('BAND', q.band) + f('FREQ', q.freq ? (q.freq / 1e6).toFixed(6) : '') +
    f('MODE', am.mode) + f('SUBMODE', am.sub) + f('RST_SENT', q.rstS) + f('RST_RCVD', q.rstR) + f('NAME', q.name) + f('QTH', q.qth) + f('GRIDSQUARE', q.grid) +
    f('COMMENT', q.comment) + f('STX_STRING', q.stx) + f('SRX_STRING', q.srx) + f('OPERATOR', q.operator) + f('STATION_CALLSIGN', q.station || station) + f('MY_GRIDSQUARE', q.myGrid) + '<EOR>';
}
const safe = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9_.@-]/g, '_').slice(0, 40) || '_';
class Book {
  constructor(name) { this.name = name; this.file = 'logs/' + safe(name) + '.json'; this.qsos = null; this.extFile = 'logs/' + safe(name) + '.wavelog.json'; this.ext = null; this.idx = null; }
  // ---------- aus Wavelog abgeholte QSOs (nur für die Prüfungen; getrennt vom eigenen Log) ----------
  // Datei: { stationId, lastId, ts, err, qsos: [[call, band, mode], ...] }; das Land ermittelt index() über cty.dat
  extData() { if (!this.ext) this.ext = cfgMod.readJson(this.extFile, null) || { stationId: '', lastId: 0, ts: 0, err: '', qsos: [] }; return this.ext; }
  extInfo() { const e = this.extData(); return { stationId: e.stationId, n: e.qsos.length, ts: e.ts, err: e.err || '' }; }
  extEnsure(stationId) { const e = this.extData(); if (String(e.stationId) !== String(stationId)) { this.ext = { stationId: String(stationId), lastId: 0, ts: 0, err: '', qsos: [] }; this.idx = null; } return this.ext; }
  extAdd(adif) {
    const e = this.extData(); let n = 0;
    for (const recTxt of String(adif).split(/<eoh>/i).pop().split(/<eor>/i)) {
      const r = {}; const re = /<(\w+):(\d+)(?::\w)?>/g; let m;
      while ((m = re.exec(recTxt))) { const k = m[1].toUpperCase(); if (k === 'CALL' || k === 'BAND' || k === 'MODE' || k === 'SUBMODE') r[k] = recTxt.substr(m.index + m[0].length, +m[2]); }
      const call = String(r.CALL || '').toUpperCase().trim(); if (!call) continue;
      const mode = String(r.MODE || '').toUpperCase() === 'MFSK' && r.SUBMODE || String(r.SUBMODE || '').toUpperCase() === 'FREEDV' ? r.SUBMODE : (r.MODE || '');
      e.qsos.push([call, String(r.BAND || '').toLowerCase(), normMode(mode)]); n++;
    }
    this.idx = null; return n;
  }
  extSave(patch) { Object.assign(this.extData(), patch); cfgMod.writeJson(this.extFile, this.ext); }
  index() {
    const ok = cty.isLoaded();
    if (this.idx && (this.idx.cty || !ok)) return this.idx;   // neu aufbauen, sobald cty.dat geladen ist
    const calls = new Map(), ctry = new Set(), ctryBand = new Set();
    for (const [call, band, mode] of this.extData().qsos) {
      let a = calls.get(call); if (!a) { calls.set(call, a = []); a.c = ok ? cty.lookup(call) : null; }
      a.push([band, mode]);
      if (a.c) { ctry.add(a.c.name); ctryBand.add(a.c.name + '|' + band); }
    }
    return (this.idx = { calls, ctry, ctryBand, cty: ok });
  }
  all() { if (!this.qsos) this.qsos = cfgMod.readJson(this.file, []); return this.qsos; }
  persist() { cfgMod.writeJson(this.file, this.qsos); }
  add(q, operator, noSave) {
  const call = String(q.call || '').toUpperCase().trim();
  if (!/^[A-Z0-9\/]{3,15}$/.test(call)) throw new Error('Ungültiges Rufzeichen');
  const freq = Math.round(+q.freq || 0);
  const now = new Date();
  const rec = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    call, freq, band: q.band || bandOf(freq), mode: logMode(q.mode),
    date: q.date || now.toISOString().slice(0, 10).replace(/-/g, ''),
    time: q.time || now.toISOString().slice(11, 16).replace(':', ''),
    rstS: q.rstS || '', rstR: q.rstR || '', name: q.name || '', qth: q.qth || '', grid: (q.grid || '').toUpperCase(), comment: q.comment || '',
    stx: q.stx || '', srx: q.srx || '', operator: operator || '', station: q.station || '', myGrid: q.myGrid || ''
  };
  const e = cty.lookup(call); if (e) { rec.country = e.name; rec.cont = e.cont; }
  this.all().push(rec); if (!noSave) this.persist(); return rec;
}

  remove(id) { const l = this.all(); const i = l.findIndex(x => x.id === id); if (i >= 0) { l.splice(i, 1); this.persist(); return true; } return false; }

  check(call, band, mode) {
  call = String(call || '').toUpperCase(); const l = this.all();
  const prev = l.filter(x => x.call === call);
  const e = cty.lookup(call);
  const country = e ? e.name : null;
  // zusätzlich die aus Wavelog abgeholten QSOs
  const ix = this.index(), ext = ix.calls.get(call) || [], nm = normMode(mode);
  const ctryWorked = country ? (ix.ctry.has(country) || l.some(x => x.country === country)) : false;
  const ctryBand = country && band ? (ix.ctryBand.has(country + '|' + band) || l.some(x => x.country === country && x.band === band)) : false;
  return {
    worked: prev.length + ext.length, dupe: prev.some(x => x.band === band && normMode(x.mode) === nm) || ext.some(([b, m]) => b === band && m === nm),
    last: prev.length ? prev[prev.length - 1] : null, country, cont: e ? e.cont : null,
    newCountry: country ? !ctryWorked : false, newBand: country ? !ctryBand : false
  };
}

  nextSerial() { return String(this.all().length + 1).padStart(3, '0'); }

  toAdif(station) {
  let out = `ML-Remote ADIF Export\n<ADIF_VER:5>3.1.4 <PROGRAMID:9>ML-Remote <EOH>\n`;
  for (const q of this.all()) out += adifRecord(q, station) + '\n';
  return out;
}
  setField(id, patch) { const q = this.all().find(x => x.id === id); if (!q) return null; Object.assign(q, patch); this.persist(); return q; }

  fromAdif(text, operator, station) {
  const body = text.split(/<eoh>/i).pop(); let n = 0;
  for (const recTxt of body.split(/<eor>/i)) {
    const r = {}; const re = /<(\w+):(\d+)(?::\w)?>/g; let m;
    while ((m = re.exec(recTxt))) { r[m[1].toUpperCase()] = recTxt.substr(m.index + m[0].length, +m[2]); }
    if (!r.CALL) continue;
    try {
      this.add({ call: r.CALL, freq: r.FREQ ? parseFloat(r.FREQ) * 1e6 : 0, band: (r.BAND || '').toLowerCase(), mode: r.MODE, date: r.QSO_DATE, time: (r.TIME_ON || '').slice(0, 4), rstS: r.RST_SENT, rstR: r.RST_RCVD, name: r.NAME, qth: r.QTH, grid: r.GRIDSQUARE, comment: r.COMMENT, stx: r.STX_STRING, srx: r.SRX_STRING, station: String(r.STATION_CALLSIGN || station || '').toUpperCase(), myGrid: String(r.MY_GRIDSQUARE || '').toUpperCase() }, r.OPERATOR || operator, true);
      n++;
    } catch {}
  }
  if (n) this.persist();
  return n;
}

}
const books = new Map();
function forUser(name) { let b = books.get(name); if (!b) { b = new Book(name); books.set(name, b); } return b; }

// Bisheriges Stationslog (log.json) auf die Benutzer verteilen: nach Wavelog-Benutzer, sonst nach Rufzeichen, sonst erster Admin
function migrate(users) {
  const old = cfgMod.readJson('log.json', null);
  if (!Array.isArray(old) || !old.length) return 0;
  const admin = users.find(u => u.role === 'admin') || users[0]; if (!admin) return 0;
  const byCall = new Map(users.filter(u => u.call).map(u => [u.call.toUpperCase(), u.name]));
  for (const q of old) {
    const name = (q.wlUser && users.some(u => u.name === q.wlUser)) ? q.wlUser : byCall.get(String(q.operator || '').toUpperCase()) || admin.name;
    forUser(name).all().push(q);
  }
  for (const b of books.values()) b.persist();
  cfgMod.writeJson('log-migriert.json', old); cfgMod.writeJson('log.json', []);
  return old.length;
}

// Einmalig: bisherigen QSOs das Stationsrufzeichen fest mitgeben (bisher wurde beim Export immer das aktuelle eingesetzt)
function stampStation(name, station) {
  const b = forUser(name); let n = 0;
  for (const q of b.all()) if (!q.station) { q.station = station; n++; }
  if (n) b.persist(); return n;
}
// Log eines gelöschten Profils: Datei bleibt umbenannt auf dem Gateway
function retire(name) {
  const b = forUser(name), n = b.all().length; books.delete(name);
  const dir = cfgMod.DATA_DIR, ts = new Date().toISOString().slice(0, 19).replace(/[:T-]/g, '');
  try { if (n) fs.renameSync(path.join(dir, b.file), path.join(dir, b.file.replace(/\.json$/, `.geloescht-${ts}.json`))); else fs.rmSync(path.join(dir, b.file), { force: true }); } catch {}
  try { fs.rmSync(path.join(dir, b.extFile), { force: true }); } catch {}
  return n;
}

module.exports = { stampStation, retire, forUser, migrate, bandOf, adifRecord, logMode, adifMode };
