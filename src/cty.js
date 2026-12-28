'use strict';
// DXCC-Zuordnung über cty.dat (country-files.com) sowie Entfernung/Richtung vom eigenen Locator.
const fs = require('fs');
const path = require('path');
const https = require('https');
const { DATA_DIR } = require('./config');

let prefixes = new Map(), exact = new Map(), maxLen = 0, loaded = false;

function parse(text) {
  prefixes = new Map(); exact = new Map(); maxLen = 0;
  const recs = text.split(';');
  for (const r of recs) {
    const lines = r.trim(); if (!lines) continue;
    const head = lines.split(':'); if (head.length < 9) continue;
    const ent = { name: head[0].trim(), cq: +head[1], itu: +head[2], cont: head[3].trim(), lat: +head[4], lon: -(+head[5]), prefix: head[7].trim().replace(/^\*/, '') };
    for (let p of head.slice(8).join(':').split(',')) {
      p = p.trim().replace(/\(.*?\)|\[.*?\]|<.*?>|\{.*?\}|~.*?~/g, ''); if (!p) continue;
      if (p[0] === '=') exact.set(p.slice(1), ent); else { prefixes.set(p, ent); maxLen = Math.max(maxLen, p.length); }
    }
  }
  loaded = prefixes.size > 0;
}

function download(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) return download(res.headers.location).then(resolve, reject);
      if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode));
      let d = ''; res.setEncoding('latin1'); res.on('data', c => d += c); res.on('end', () => resolve(d));
    }).on('error', reject);
  });
}

async function init(url, log) {
  const f = path.join(DATA_DIR, 'cty.dat');
  try { if (fs.existsSync(f)) parse(fs.readFileSync(f, 'latin1')); } catch {}
  const age = fs.existsSync(f) ? Date.now() - fs.statSync(f).mtimeMs : Infinity;
  if (age > 7 * 86400000) {
    try { const t = await download(url); parse(t); if (loaded) fs.writeFileSync(f, t, 'latin1'); log && log('cty.dat aktualisiert'); }
    catch (e) { log && log('cty.dat nicht ladbar: ' + e.message); }
  }
}

function lookup(call) {
  if (!loaded || !call) return null;
  let c = String(call).toUpperCase().trim();
  if (exact.has(c)) return exact.get(c);
  const parts = c.split('/');
  if (parts.length > 1) {
    const suff = parts[parts.length - 1];
    if (['P', 'M', 'MM', 'AM', 'QRP', 'A', 'B'].includes(suff) || /^\d$/.test(suff)) c = parts[0];
    else c = parts.reduce((a, b) => (b.length < a.length ? b : a)); // kürzerer Teil = Präfix
  }
  for (let l = Math.min(maxLen, c.length); l > 0; l--) { const e = prefixes.get(c.slice(0, l)); if (e) return e; }
  return null;
}

function locToLatLon(loc) {
  loc = String(loc || '').toUpperCase(); if (!/^[A-R]{2}\d{2}([A-X]{2})?/.test(loc)) return null;
  let lon = (loc.charCodeAt(0) - 65) * 20 - 180 + (+loc[2]) * 2;
  let lat = (loc.charCodeAt(1) - 65) * 10 - 90 + (+loc[3]);
  if (loc.length >= 6) { lon += (loc.charCodeAt(4) - 65) / 12 + 1 / 24; lat += (loc.charCodeAt(5) - 65) / 24 + 1 / 48; } else { lon += 1; lat += 0.5; }
  return { lat, lon };
}

function distBearing(a, b) {
  const R = 6371, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  const dist = 2 * R * Math.asin(Math.sqrt(h));
  const y = Math.sin(dLon) * Math.cos(b.lat * r);
  const x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos(dLon);
  const brg = (Math.atan2(y, x) / r + 360) % 360;
  return { km: Math.round(dist), deg: Math.round(brg) };
}

module.exports = { init, lookup, locToLatLon, distBearing, isLoaded: () => loaded };
