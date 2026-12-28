'use strict';
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.MLR_DATA || path.join(require('os').homedir(), '.ml-remote');

const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

const DEFAULTS = {
  station: { callsign: '', locator: '', name: 'ML-Remote', ntp: true, ntpServers: 'ptbtime1.ptb.de, pool.ntp.org' },
  ags: [],
  interlock: { enabled: false, opti: {} },   // Optibeam 12/17 m gegen 10/15/20 m, opti: AG-Id -> Ausgangsnummern mit Optibeam
  http: { port: 8080, bind: '0.0.0.0', trustProxy: ['127.0.0.1', '::1'] },   // vertraute Reverse-Proxys; ab Werk der eigene Rechner (Caddy auf demselben Pi)
  https: { enabled: true, port: 8443, certFile: '', keyFile: '' },
  radios: [],                 // Geräteliste, siehe RADIO_DEFAULTS
  activeRadio: '',
  rotors: [],                 // Geräteliste, siehe ROTOR_DEFAULTS
  tx: { maxSeconds: 180, heartbeatMs: 1500, swrProtect: true, swrMax: 3, swrSeconds: 2 },
  // IARU Region 1 / DL, in MHz. Senden außerhalb dieser Bereiche wird verweigert.
  txBands: [[1.81, 2.0], [3.5, 3.8], [5.3515, 5.3665], [7.0, 7.2], [10.1, 10.15], [14.0, 14.35], [18.068, 18.168], [21.0, 21.45], [24.89, 24.99], [28.0, 29.7], [50.03, 51.0], [70.15, 70.2], [144.0, 146.0], [430.0, 440.0]],
  wavelog: { enabled: false, url: '', apiKey: '', stationProfileId: '', lookupOnlyStation: false },
  cluster: { enabled: false, host: 'dxc.nc7j.com', port: 7373, login: '' },
  ctyUrl: 'https://www.country-files.com/cty/cty.dat'
};

// Standardwerte je Gerätetyp
const RADIO_DEFAULTS = {
  flex: { ip: '', udpPort: 4993, panWidth: 1024, panHeight: 256, startFreq: 14.2, startMode: 'USB', station: 'ML-Remote', rttyMode: 'RTTY', rttyBw: 500, rttyMark: 2125, rttyTail: 300, pgxlEnabled: true, pgxlHost: '', pgxlCode: '', pgxlInput: 'A', pgxlMaxW: 15, omEnabled: false, omUrl: '', omToken: '', omUser: '', omPass: '', omMaxW: 30, antLock: false, antTx: 'ANT1', antRx: 'RX_A' },
  k3s: { digMode: 'DATA', rttyMode: 'AFSK A', rttyBw: 500, rttyMark: 2125, rttyTail: 300, fskPort: '', port: '', baud: 38400, audioIn: '', audioOut: '', pgxlEnabled: false, pgxlHost: '', pgxlCode: '', pgxlInput: 'B', pgxlMaxW: 15, omEnabled: false, omUrl: '', omToken: '', omUser: '', omPass: '', omMaxW: 30,
    antLock: false, antTx: 'ANT1', antRx: 'RXANT', maxPower: 100,
    pttMode: 'cat', pttPort: '', pttLine: 'RTS', pttInvert: false, cwMode: 'cat', wkPort: '', wkPaddle: 'direct', cwPort: '', cwLine: 'DTR', cwInvert: false, cwPttLead: 20, cwPttTail: 150,
    sdrEnabled: false, sdrExe: '', sdrAutoStart: true, sdrHost: '127.0.0.1', sdrPort: 1234, sdrDevice: 0, sdrRate: 2048000, sdrPpm: 0, sdrGain: -1, sdrDirect: true, sdrInvert: false, sdrSpan: 100000, sdrRef: -30, sdrRange: 80, panCal: '', panCalHi: '',
    fxEnabled: false, fxName: 'ML-Remote', fxSerial: '2450-1213-6600-0301', fxModel: 'FLEX-6600', fxVersion: 'auto', fxIp: '',
    rlEnabled: false, rlIp: '', rlCommunity: 'private', rlOid: '.1.3.6.1.4.1.19865.1.2.1.33.0', rlMap: '1,2,0,3,0,4,0,5,0,6,0', rlUnassignedOff: false, rlWatchdog: 10, rlOffOnExit: true },
  ft2000: { digMode: 'PKT-U', rttyMode: 'PKT-L', rttyBw: 500, rttyMark: 2125, rttyTail: 300, fskPort: '', port: '', baud: 4800, audioIn: '', audioOut: '', pgxlEnabled: false, pgxlHost: '', pgxlCode: '', pgxlInput: 'B', pgxlMaxW: 15, omEnabled: false, omUrl: '', omToken: '', omUser: '', omPass: '', omMaxW: 30,
    antLock: false, antTx: 'ANT1', antRx: 'RXANT', maxPower: 100,
    pttMode: 'cat', pttPort: '', pttLine: 'RTS', pttInvert: false, cwMode: 'cat', wkPort: '', wkPaddle: 'direct', cwPort: '', cwLine: 'DTR', cwInvert: false, cwPttLead: 20, cwPttTail: 150,
    sdrEnabled: false, sdrExe: '', sdrAutoStart: true, sdrHost: '127.0.0.1', sdrPort: 1234, sdrDevice: 0, sdrRate: 2048000, sdrPpm: 0, sdrGain: -1, sdrDirect: true, sdrInvert: false, sdrSpan: 100000, sdrRef: -30, sdrRange: 80, panCal: '', panCalHi: '',
    fxEnabled: false, fxName: 'ML-Remote', fxSerial: '2450-1213-6600-0301', fxModel: 'FLEX-6600', fxVersion: 'auto', fxIp: '',
    rlEnabled: false, rlIp: '', rlCommunity: 'private', rlOid: '.1.3.6.1.4.1.19865.1.2.1.33.0', rlMap: '1,2,0,3,0,4,0,5,0,6,0', rlUnassignedOff: false, rlWatchdog: 10, rlOffOnExit: true },
  // Icom IC-7300: CI-V über USB (115200 Bd, „CI-V USB Port: Unlink from [REMOTE]“), Spektrum aus dem Scope; nur eine Antenne
  ic7300: { digMode: 'DATA', rttyMode: 'DATA-R', rttyBw: 500, rttyMark: 1415, rttyTail: 300, port: '', baud: 115200, civAddr: '94', audioIn: '', audioOut: '', pgxlEnabled: false, pgxlHost: '', pgxlCode: '', pgxlInput: 'B', pgxlMaxW: 15, omEnabled: false, omUrl: '', omToken: '', omUser: '', omPass: '', omMaxW: 30,
    maxPower: 100, scopeEnabled: true, sdrSpan: 100000, panCal: '',
    pttMode: 'cat', pttPort: '', pttLine: 'RTS', pttInvert: false, cwMode: 'cat', wkPort: '', wkPaddle: 'direct', cwPort: '', cwLine: 'DTR', cwInvert: false, cwPttLead: 20, cwPttTail: 150,
    fxEnabled: false, fxName: 'ML-Remote', fxSerial: '2450-1213-6600-0301', fxModel: 'FLEX-6600', fxVersion: 'auto', fxIp: '',
    rlEnabled: false, rlIp: '', rlCommunity: 'private', rlOid: '.1.3.6.1.4.1.19865.1.2.1.33.0', rlMap: '1,2,0,3,0,4,0,5,0,6,0', rlUnassignedOff: false, rlWatchdog: 10, rlOffOnExit: true },
  // Yaesu FT-710: CAT über den „Enhanced COM Port“ (ab Werk 38400 Bd), CW über DTR am „Standard COM Port“, Spektrum aus dem Scope; nur eine Antenne
  ft710: { digMode: 'DATA', rttyMode: 'DATA-R', rttyBw: 500, rttyMark: 1415, rttyTail: 300, port: '', baud: 38400, audioIn: '', audioOut: '', pgxlEnabled: false, pgxlHost: '', pgxlCode: '', pgxlInput: 'B', pgxlMaxW: 15, omEnabled: false, omUrl: '', omToken: '', omUser: '', omPass: '', omMaxW: 30,
    maxPower: 100, scopeEnabled: true, sdrSpan: 100000, panCal: '',
    pttMode: 'cat', pttPort: '', pttLine: 'RTS', pttInvert: false, cwMode: 'com', wkPort: '', wkPaddle: 'direct', cwPort: '', cwLine: 'DTR', cwInvert: false, cwPttLead: 20, cwPttTail: 150,
    fxEnabled: false, fxName: 'ML-Remote', fxSerial: '2450-1213-6600-0301', fxModel: 'FLEX-6600', fxVersion: 'auto', fxIp: '',
    rlEnabled: false, rlIp: '', rlCommunity: 'private', rlOid: '.1.3.6.1.4.1.19865.1.2.1.33.0', rlMap: '1,2,0,3,0,4,0,5,0,6,0', rlUnassignedOff: false, rlWatchdog: 10, rlOffOnExit: true },
  demo: {}
};
const ROTOR_DEFAULTS = {
  'gs232-tcp': { host: '', port: 4533 },
  'gs232-serial': { serial: '', baud: 9600 },
  prosistel: { serial: '', baud: 9600 },
  rotctld: { host: '127.0.0.1', port: 4533 },
  nodered: { url: 'http://127.0.0.1:1880', token: '', user: '', pass: '', remoteId: '' }
};
// Bänder, die einer Antenne zugeordnet werden können
const ANT_BANDS = ['160m', '80m', '60m', '40m', '30m', '20m', '17m', '15m', '12m', '10m', '6m', '4m', '2m', '70cm', '23cm'];
function cleanAntennas(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 8).map(a => ({
    name: String(a && a.name || '').trim().slice(0, 30) || 'Antenne',
    offset: ((Math.round(+(a && a.offset) || 0) % 360) + 360) % 360,
    bands: Array.isArray(a && a.bands) ? [...new Set(a.bands.filter(b => ANT_BANDS.includes(b)))] : []
  }));
}
const PRESETS = [0, 45, 90, 135, 180, 225, 270, 315];

function newId(prefix) { return prefix + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }

// Konfiguration aus Version 1.0/1.1 (radio/rotor) in Gerätelisten übernehmen
function migrate(c) {
  if (c.radio && !c.radios) {
    const t = c.radio.type || 'demo';
    const names = { flex: 'FlexRadio', k3s: 'Elecraft K3S', ft2000: 'Yaesu FT-2000', ic7300: 'Icom IC-7300', ft710: 'Yaesu FT-710', demo: 'Demo-Radio' };
    const dev = { id: newId('radio'), name: names[t] || t, type: t, rotorId: '', ...RADIO_DEFAULTS[t], ...(c.radio[t] || {}) };
    c.radios = [dev]; c.activeRadio = dev.id;
  }
  delete c.radio;
  if (c.rotor && !c.rotors) {
    c.rotors = c.rotor.type && c.rotor.type !== 'none' ? [{ id: newId('rotor'), name: 'Rotor', ...c.rotor }] : [];
    if (c.rotors[0] && c.radios && c.radios[0]) c.radios[0].rotorId = c.rotors[0].id;
  }
  delete c.rotor;
  return c;
}

function deepMerge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over === undefined ? base : over;
  const out = { ...base };
  for (const k of Object.keys(over || {})) out[k] = (k in base) ? deepMerge(base[k], over[k]) : over[k];
  return out;
}

function ensureDir() { fs.mkdirSync(DATA_DIR, { recursive: true }); }

function load() {
  ensureDir();
  let user = {};
  if (fs.existsSync(CONFIG_FILE)) {
    try { user = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); }
    catch (e) { console.error('config.json fehlerhaft, nutze Standardwerte:', e.message); }
  }
  const hadOld = !!(user.radio || user.rotor);
  const cfg = deepMerge(DEFAULTS, migrate(user));
  if (!fs.existsSync(CONFIG_FILE) || hadOld) save(cfg);
  return cfg;
}

// Nach dem Einspielen einer Sicherung bis zum Neustart nichts mehr schreiben
let frozen = false;
function freeze() { frozen = true; }
function save(cfg) {
  if (frozen) return;
  ensureDir();
  const tmp = CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
  fs.renameSync(tmp, CONFIG_FILE);
}

function readJson(name, def) {
  const f = path.join(DATA_DIR, name);
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return def; }
}
function writeJson(name, obj) {
  if (frozen) return;
  ensureDir();
  const f = path.join(DATA_DIR, name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f + '.tmp', JSON.stringify(obj, null, 2));
  fs.renameSync(f + '.tmp', f);
}
function appendLine(name, obj) {
  if (frozen) return;
  ensureDir();
  fs.appendFileSync(path.join(DATA_DIR, name), JSON.stringify(obj) + '\n');
}

module.exports = { freeze, ANT_BANDS, cleanAntennas, RADIO_DEFAULTS, ROTOR_DEFAULTS, PRESETS, newId, migrate, DATA_DIR, CONFIG_FILE, DEFAULTS, load, save, readJson, writeJson, appendLine, deepMerge };
