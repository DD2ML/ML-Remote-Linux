'use strict';
// DX-Cluster per Telnet. Spots werden mit DXCC, Entfernung, Richtung und Log-Status angereichert.
const net = require('net');
const EventEmitter = require('events');
const cty = require('./cty');

const RX = /^DX de\s+([A-Z0-9\/\-#]+):?\s+(\d+(?:\.\d+)?)\s+([A-Z0-9\/]+)\s+(.*?)\s*(\d{4})Z/i;

class Cluster extends EventEmitter {
  constructor(cfg) { super(); this.cfg = cfg; this.c = cfg.cluster; this.spots = []; this.connected = false; this.buf = ''; }
  start() { if (!this.c.enabled) return; this.stopped = false; this.open(); }
  open() {
    const s = net.connect(+this.c.port, this.c.host); this.sock = s; this.loggedIn = false;
    s.on('connect', () => { this.connected = true; this.emit('status', this.status()); this.emit('log', 'Cluster verbunden: ' + this.c.host); });
    s.on('data', (d) => this.onData(d.toString('latin1')));
    const fail = () => { if (this.sock !== s) return; this.sock = null; this.connected = false; this.emit('status', this.status()); if (!this.stopped) setTimeout(() => this.open(), 15000); };
    s.on('error', fail); s.on('close', fail);
  }
  onData(d) {
    this.buf += d;
    if (!this.loggedIn && /login|call|enter/i.test(this.buf.slice(-200))) {
      this.sock.write((this.c.login || this.cfg.station.callsign) + '\r\n'); this.loggedIn = true;
    }
    const lines = this.buf.split(/\r?\n/); this.buf = lines.pop();
    for (const l of lines) { const m = l.match(RX); if (m) this.add({ spotter: m[1], freq: Math.round(parseFloat(m[2]) * 1000), call: m[3].toUpperCase(), comment: m[4].trim(), time: m[5] }); }
  }
  add(sp) {
    const e = cty.lookup(sp.call);
    if (e) {
      sp.country = e.name; sp.cont = e.cont; sp.prefix = e.prefix;
      const home = cty.locToLatLon(this.cfg.station.locator);
      if (home) Object.assign(sp, cty.distBearing(home, e));
    }
    sp.ts = Date.now();
    this.spots = this.spots.filter(x => !(x.call === sp.call && Math.abs(x.freq - sp.freq) < 1000));
    this.spots.unshift(sp);
    const cutoff = Date.now() - 45 * 60000;
    this.spots = this.spots.filter(x => x.ts > cutoff).slice(0, 300);
    this.emit('spot', sp);
  }
  status() { return { enabled: !!this.c.enabled, connected: this.connected, host: this.c.host }; }
  stop() { this.stopped = true; try { this.sock && this.sock.destroy(); } catch {} this.sock = null; }
}

module.exports = Cluster;
