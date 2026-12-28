'use strict';
// Zeitbasis für FT8/FT4: eigener SNTP-Abgleich, unabhängig von der Systemzeit.
// Die Systemuhr wird nicht verstellt – die gemessene Abweichung wird nur eingerechnet.

const dgram = require('dgram');
const EventEmitter = require('events');

const NTP_EPOCH = 2208988800; // Sekunden 1900 → 1970
const INTERVAL = 5 * 60 * 1000, RETRY = 60 * 1000, TIMEOUT = 2500;

function query(host, port = 123) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    const pkt = Buffer.alloc(48); pkt[0] = 0x23; // LI 0, Version 4, Mode 3 (Client)
    let t1 = 0, done = false;
    const end = (err, val) => { if (done) return; done = true; clearTimeout(tm); try { sock.close(); } catch {} err ? reject(err) : resolve(val); };
    const tm = setTimeout(() => end(new Error('keine Antwort')), TIMEOUT);
    sock.on('error', (e) => end(e));
    sock.on('message', (msg) => {
      const t4 = Date.now();
      if (msg.length < 48) return end(new Error('ungültige Antwort'));
      const mode = msg[0] & 7, stratum = msg[1];
      if (mode !== 4 || stratum === 0 || stratum > 15) return end(new Error('Server nicht synchron (Stratum ' + stratum + ')'));
      const ts = (o) => (msg.readUInt32BE(o) - NTP_EPOCH) * 1000 + msg.readUInt32BE(o + 4) / 4294967.296;
      const t2 = ts(32), t3 = ts(40);
      end(null, { offset: ((t2 - t1) + (t3 - t4)) / 2, delay: (t4 - t1) - (t3 - t2), stratum });
    });
    sock.send(pkt, port, host, (err) => { if (err) end(err); });
    t1 = Date.now();
    // Sendezeit in den Transmit-Zeitstempel ist nicht nötig: der Server spiegelt ihn nur zurück
  });
}

class Clock extends EventEmitter {
  constructor() {
    super();
    this.offset = 0;           // ms, die zur Systemzeit addiert werden
    this.enabled = false; this.servers = [];
    this.src = ''; this.ok = false; this.error = ''; this.last = 0; this.delay = 0; this.stratum = 0;
    this.timer = null;
  }
  now() { return Date.now() + this.offset; }
  configure(st) {
    const enabled = st.ntp !== false;
    const servers = String(st.ntpServers || '').split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
    const same = enabled === this.enabled && servers.join() === this.servers.join();
    this.enabled = enabled; this.servers = servers;
    if (same && this.timer) return;
    clearTimeout(this.timer); this.timer = null;
    if (!enabled || !servers.length) { this.offset = 0; this.ok = false; this.src = ''; this.error = enabled ? 'kein Server eingetragen' : ''; this.emit('status', this.status()); return; }
    this.sync();
  }
  async sync() {
    clearTimeout(this.timer);
    let lastErr = '';
    for (const s of this.servers) {
      const [host, port] = s.split(':');
      try {
        // zwei Messungen, die mit der kürzeren Laufzeit zählt
        const a = await query(host, +port || 123);
        let b = null; try { b = await query(host, +port || 123); } catch {}
        const r = b && b.delay < a.delay ? b : a;
        const jump = Math.abs(r.offset - this.offset);
        this.offset = r.offset; this.delay = r.delay; this.stratum = r.stratum;
        this.src = host; this.ok = true; this.error = ''; this.last = Date.now();
        if (jump > 200) this.emit('log', `Zeit: ${host} – Abweichung der Systemuhr ${(r.offset / 1000).toFixed(2)} s (Laufzeit ${r.delay.toFixed(0)} ms)`);
        this.emit('status', this.status());
        this.timer = setTimeout(() => this.sync(), INTERVAL); this.timer.unref();
        return;
      } catch (e) { lastErr = `${host}: ${e.message}`; }
    }
    // Kein Server erreichbar: letzte Abweichung beibehalten, falls sie jünger als 1 h ist
    if (Date.now() - this.last > 3600e3) { this.offset = 0; this.src = ''; }
    const wasOk = this.ok; this.ok = false; this.error = lastErr;
    if (wasOk || !this.last) this.emit('log', `Zeit: kein NTP-Server erreichbar (${lastErr}) – ${this.src ? 'letzte Abweichung bleibt' : 'Systemzeit wird verwendet'}`);
    this.emit('status', this.status());
    this.timer = setTimeout(() => this.sync(), RETRY); this.timer.unref();
  }
  status() {
    return { t: 'clock', enabled: this.enabled, ok: this.ok, src: this.src, offset: Math.round(this.offset), delay: Math.round(this.delay), stratum: this.stratum, error: this.error, last: this.last, now: this.now() };
  }
  stop() { clearTimeout(this.timer); this.timer = null; }
}

module.exports = new Clock();
module.exports.query = query;
