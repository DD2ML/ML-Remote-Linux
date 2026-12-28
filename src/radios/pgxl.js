'use strict';
// Direkte TCP-Verbindung zur 4O3A Power Genius XL (Port 9008) für die Messwerte.
// Protokoll (Zeilen): Begrüßung "V<version>[ AUTH]", Befehle "C<n>|<befehl>",
// Antworten "R<n>|<code>|<schlüssel=wert ...>", Statusmeldungen "S<n>|[WORT ]<schlüssel=wert ...>",
// Hinweise "M|<text>". Bei AUTH: "C1|auth code=<code>" -> "R1|0|Authorized".
// Werte: fwd = dBm, swr = Rückflussdämpfung in dB (negativ), temp = PA-Kühlkörper °C
// (manche Firmware "PA/HL"), hltemp, id = Drainstrom A, vdd = Drainspannung V, vac = Netzspannung V.
const net = require('net');
const EventEmitter = require('events');

class Pgxl extends EventEmitter {
  constructor(host, code, log) {
    super(); this.host = host; this.code = code || ''; this.log = log || (() => {});
    this.seq = 0; this.buf = ''; this.state = {}; this.connected = false; this.stopped = false;
  }
  start() { this.stopped = false; this.open(); }
  stop() { this.stopped = true; clearTimeout(this.retry); clearInterval(this.poll); try { this.sock && this.sock.destroy(); } catch {} this.sock = null; this.setConn(false); }
  setConn(v, why) { if (this.connected !== v || why) { this.connected = v; this.emit('status', { connected: v, error: why || '' }); } }
  open() {
    if (this.stopped || !this.host) return;
    const s = net.createConnection({ host: this.host, port: 9008 }); this.sock = s; this.buf = ''; this.greeted = false; this.authPending = false;
    s.setNoDelay(true); s.setTimeout(10000);
    s.on('data', (d) => { this.buf += d.toString('latin1'); let i; while ((i = this.buf.search(/\r?\n/)) >= 0) { const l = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1); if (l) this.onLine(l); } if (this.buf.length > 8192) this.buf = ''; });
    s.on('timeout', () => s.destroy(new Error('Zeitüberschreitung')));
    s.on('error', (e) => { if (!this.errLogged) { this.errLogged = true; this.log(`PGXL ${this.host}: ${e.code || e.message}`); } });
    s.on('close', () => { clearInterval(this.poll); if (this.sock === s) this.sock = null; this.setConn(false); if (!this.stopped && !this.authFailed) this.retry = setTimeout(() => this.open(), 5000); });
  }
  cmd(c) { if (!this.sock) return 0; const n = ++this.seq; this.sock.write(`C${n}|${c}\n`); return n; }
  onLine(l) {
    if (!this.greeted && l[0] === 'V') {
      this.greeted = true; this.version = l.slice(1).replace(/\s+AUTH$/, '');
      if (/\sAUTH$/.test(l)) {
        if (!this.code) { this.authFailed = true; this.log('PGXL verlangt einen Code (in den Radio-Einstellungen eintragen)'); this.setConn(false, 'Code nötig'); this.sock.destroy(); return; }
        this.authPending = true; this.sock.write(`C1|auth code=${this.code}\n`); this.seq = 1; return;
      }
      return this.ready();
    }
    if (this.authPending) {
      if (l === 'R1|0|Authorized') { this.authPending = false; return this.ready(); }
      if (l[0] === 'R') { this.authFailed = true; this.log('PGXL: Code abgelehnt'); this.setConn(false, 'Code abgelehnt'); this.sock.destroy(); }
      return;
    }
    if (l.startsWith('M|')) { this.state.alert = l.slice(2).trim(); this.emit('state', this.state); return; }
    let body = '';
    if (l[0] === 'R') { const p = l.split('|'); if (p.length < 3 || (p[1] && p[1] !== '0')) return; body = p.slice(2).join('|'); }
    else if (l[0] === 'S') { body = l.slice(l.indexOf('|') + 1); const eq = body.indexOf('='); if (eq < 0) return; const sp = body.lastIndexOf(' ', eq); if (sp >= 0) body = body.slice(sp + 1); }
    else return;
    const kv = {}; for (const part of body.split(' ')) { const e = part.indexOf('='); if (e > 0) kv[part.slice(0, e)] = part.slice(e + 1); }
    if (!Object.keys(kv).length) return;
    this.apply(kv);
  }
  ready() {
    this.errLogged = false; this.authFailed = false; this.setConn(true);
    this.log(`PGXL ${this.host} verbunden` + (this.version ? ` (Firmware ${this.version})` : ''));
    this.cmd('info'); this.cmd('status');
    clearInterval(this.poll); this.poll = setInterval(() => this.cmd('status'), 250);
  }
  apply(kv) {
    const s = this.state;
    if (kv.state) s.state = kv.state;
    if (kv.fwd !== undefined) { const dbm = parseFloat(kv.fwd); s.fwdW = dbm <= 30.05 ? 0 : Math.round(Math.pow(10, dbm / 10) / 1000); }
    if (kv.swr !== undefined) { const rl = Math.abs(parseFloat(kv.swr)); const r = Math.pow(10, -rl / 20); s.swr = r < 0.999 ? Math.round((1 + r) / (1 - r) * 100) / 100 : 99.9; }
    if (kv.temp !== undefined) { const [a, b] = String(kv.temp).split('/'); s.temp = Math.round(parseFloat(a)); if (b !== undefined) s.hlTemp = Math.round(parseFloat(b)); }
    if (kv.hltemp !== undefined) s.hlTemp = Math.round(parseFloat(kv.hltemp));
    else if (kv.tempb !== undefined) s.hlTemp = Math.round(parseFloat(kv.tempb));
    if (kv.id !== undefined) s.cur = Math.round(parseFloat(kv.id) * 10) / 10;
    if (kv.vdd !== undefined) s.vdd = Math.round(parseFloat(kv.vdd) * 10) / 10;
    if (kv.vac !== undefined) s.vac = Math.round(parseFloat(kv.vac));
    if (kv.bandA !== undefined) s.bandA = kv.bandA;
    if (kv.bandB !== undefined) s.bandB = kv.bandB;
    if (kv.meffa !== undefined) s.meffa = kv.meffa;
    if (kv.fanmode !== undefined) s.fan = kv.fanmode;
    this.emit('state', s);
  }
}

module.exports = { Pgxl };
