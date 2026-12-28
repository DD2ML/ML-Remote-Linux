'use strict';
// Endstufe über Node-RED (HTTP, Tab "ML-Remote Endstufen-API"): OM2500A. Eine Abfrage je Node-RED-Adresse, von mehreren Radios genutzt.
const EventEmitter = require('events');
const Rotor = require('./rotor');

const API = { path: '/mlremote/amps', tab: 'ML-Remote Endstufen-API' };
const POLL = 200;   // ms

class NrAmp extends EventEmitter {
  constructor(c, log) { super(); this.c = c; this.log = log; this.connected = false; this.state = {}; this.lastError = ''; this.waiters = new Set(); }
  start() { this.stopped = false; this.poll(); this.t = setInterval(() => this.poll(), POLL); }
  stop() { this.stopped = true; clearInterval(this.t); for (const f of this.waiters) f(); }
  req(path, body) { return Rotor.nrRequest(this.c, '/om2500a' + path, body, API); }
  async poll() {
    if (this.busy || this.stopped) return; this.busy = true;
    try {
      const j = await this.req(''); if (this.stopped) return;
      // Nach einem Neustart von Node-RED ist der Status dort leer, bis die PA sich meldet: so lange gilt der letzte Stand
      const s = j.state ? j : { ...j, state: this.state.state || '', on: !!this.state.on, operate: !!this.state.operate };
      this.state = s; this.connected = !!j.online; this.err(j.online ? '' : 'OM2500A nicht erreichbar');
    } catch (e) { if (this.stopped) return; this.connected = false; this.err(e.message); }
    finally { this.busy = false; }
    this.emit('state'); for (const f of this.waiters) f();
  }
  err(m) { if (this.lastError !== m) { this.lastError = m; this.log(m || 'verbunden'); } }
  // Befehl senden und auf die Rückmeldung der PA warten; true = bestätigt
  async cmd(action, ok, ms = 3000) {
    await this.req('/' + action, {}); if (!ok) return true;
    return new Promise((res) => {
      const done = (v) => { clearTimeout(t); this.waiters.delete(f); res(v); };
      const f = () => { if (this.stopped) done(false); else if (this.connected && ok(this.state)) done(true); };
      const t = setTimeout(() => done(false), ms); this.waiters.add(f);
    });
  }
}
module.exports = { NrAmp };
