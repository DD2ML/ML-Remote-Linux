'use strict';
// Wavelog-Anbindung (API v1, ab Wavelog 1.8.6):
//  - QSO-Upload über api/qso (ADIF) mit Warteschlange und Wiederholung
//  - Worked-before / DXCC-Status über api/private_lookup (mit Zwischenspeicher)
//  - Verbindungstest über api/station_info
const EventEmitter = require('events');

const CACHE_MS = 10 * 60 * 1000;

class Wavelog extends EventEmitter {
  // getCfg() liefert { enabled, url, apiKey, stationProfileId, lookupOnlyStation } des jeweiligen Operators
  constructor(getCfg) {
    super(); this.getCfg = getCfg; this.cache = new Map(); this.inflight = new Map(); this.queue = []; this.active = 0;
    this.lastError = ''; this.lastOk = 0;
  }
  get c() { return this.getCfg() || {}; }
  enabled() { return !!(this.c.enabled && this.c.url && this.c.apiKey); }
  base() { return String(this.c.url || '').trim().replace(/\/+$/, '').replace(/\/index\.php$/i, '') + '/index.php/api/'; }

  async post(endpoint, body, timeout = 8000) {
    const res = await fetch(this.base() + endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ key: this.c.apiKey, ...body }), signal: AbortSignal.timeout(timeout)
    });
    const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch {}
    if (!res.ok) throw new Error(`HTTP ${res.status}${json && (json.reason || json.message) ? ': ' + (json.reason || json.message) : ''}`);
    return json ?? text;
  }

  // ---------- Verbindungstest ----------
  async test() {
    const res = await fetch(this.base() + 'station_info/' + encodeURIComponent(this.c.apiKey), { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    const text = await res.text(); let j; try { j = JSON.parse(text); } catch { throw new Error(`HTTP ${res.status}: keine gültige Antwort (URL prüfen)`); }
    if (!res.ok || !Array.isArray(j)) throw new Error(j && (j.reason || j.message) || `HTTP ${res.status}`);
    return j.map(s => ({ id: s.station_id, name: s.station_profile_name, call: s.station_callsign, grid: s.station_gridsquare, active: s.station_active === '1' || s.station_active === 1 }));
  }

  // ---------- QSO-Upload ----------
  async upload(adif) {
    const j = await this.post('qso', { station_profile_id: String(this.c.stationProfileId || ''), type: 'adif', string: adif }, 15000);
    if (j && typeof j === 'object' && /fail|error/i.test(String(j.status || ''))) throw new Error(j.reason || j.messages && JSON.stringify(j.messages) || 'abgelehnt');
    this.lastOk = Date.now(); this.lastError = '';
    return j;
  }

  // ---------- QSOs abholen (für DUPE/DXCC-Prüfung) ----------
  // api/get_contacts_adif: alle QSOs des Stationsprofils ab der internen Nummer fetchfromid (höchstens 20000 je Abruf)
  async contacts(fromId) {
    const j = await this.post('get_contacts_adif', { station_id: String(this.c.stationProfileId || ''), fetchfromid: +fromId || 0 }, 120000);
    if (!j || typeof j !== 'object') throw new Error('keine gültige Antwort von get_contacts_adif');
    if (/fail/i.test(String(j.status || ''))) throw new Error(j.reason || j.message || 'abgelehnt');
    return { n: +j.exported_qsos || 0, lastId: +j.lastfetchedid || +fromId || 0, adif: j.adif || '' };
  }

  // ---------- Lookup ----------
  // Ergebnis: { worked, workedBand, workedBandMode, dxcc, dxccConfirmed, dxccConfirmedBand, name, grid, qth, lotw } oder null
  lookup(call, band, mode) {
    if (!this.enabled() || !call) return Promise.resolve(null);
    const key = `${call}|${band || ''}|${mode || ''}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.ts < CACHE_MS) return Promise.resolve(hit.v);
    if (this.inflight.has(key)) return this.inflight.get(key);
    const p = new Promise((resolve) => { this.queue.push({ call, band, mode, key, resolve }); this.pump(); });
    this.inflight.set(key, p);
    return p;
  }
  pump() {
    // höchstens 3 gleichzeitige Anfragen, Warteschlange auf 60 begrenzt (älteste Spots fallen raus)
    while (this.queue.length > 60) { const x = this.queue.shift(); this.inflight.delete(x.key); x.resolve(null); }
    while (this.active < 3 && this.queue.length) {
      const job = this.queue.pop(); this.active++;
      const body = { callsign: job.call };
      if (job.band) body.band = job.band;
      if (job.mode) body.mode = job.mode;
      if (this.c.stationProfileId && this.c.lookupOnlyStation) body.station_ids = [String(this.c.stationProfileId)];
      this.post('private_lookup', body, 6000).then((j) => {
        const b = (x) => x === true || x === 1 || x === '1' || x === 'true';
        const v = j && typeof j === 'object' ? {
          worked: b(j.call_worked), workedBand: b(j.call_worked_band), workedBandMode: b(j.call_worked_band_mode),
          dxcc: j.dxcc || '', dxccConfirmed: b(j.dxcc_confirmed), dxccConfirmedBand: b(j.dxcc_confirmed_on_band), dxccConfirmedBandMode: b(j.dxcc_confirmed_on_band_mode),
          name: j.name || '', grid: j.gridsquare || '', qth: j.location || '', lotw: b(j.lotw_member)
        } : null;
        this.cache.set(job.key, { ts: Date.now(), v }); this.lastOk = Date.now(); this.lastError = '';
        job.resolve(v);
      }).catch((e) => { this.lastError = 'Lookup: ' + e.message; job.resolve(null); })
        .finally(() => { this.active--; this.inflight.delete(job.key); this.pump(); });
    }
    if (this.cache.size > 5000) { const cut = Date.now() - CACHE_MS; for (const [k, x] of this.cache) if (x.ts < cut) this.cache.delete(k); }
  }
  invalidate(call) { for (const k of this.cache.keys()) if (k.startsWith(call + '|')) this.cache.delete(k); }
  status() { return { enabled: this.enabled(), url: this.c.url || '', stationProfileId: this.c.stationProfileId || '', lastOk: this.lastOk, lastError: this.lastError }; }
}

// Modusbezeichnungen für Wavelog-Lookups
function lookupMode(m) {
  m = String(m || '').toUpperCase();
  if (['USB', 'LSB', 'SSB'].includes(m)) return 'SSB';
  if (m.startsWith('CW')) return 'CW';
  if (['AM', 'FM', 'RTTY', 'FT8', 'FT4', 'PSK31'].includes(m)) return m;
  if (m.startsWith('RTTY')) return 'RTTY';
  if (m === 'FREEDV') return 'DIGITALVOICE';
  return '';
}

module.exports = { Wavelog, lookupMode };
