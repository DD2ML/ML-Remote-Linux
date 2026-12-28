'use strict';
// FreeDV Reporter (qso.freedv.org): zeigt die eigene Station, solange RADE läuft – mit Rufzeichen, Locator, Frequenz und Sendezustand.
// Protokoll: Socket.IO v4 direkt über WebSocket, Beschreibung in github.com/freedv/freedv-backend, docs/reporting-protocol.md.
// Nur Senden: Meldungen anderer Stationen werden nicht ausgewertet (Rolle report_wo). Ab Werk aus, Schalter je Benutzer.
const os = require('os');
const URL0 = 'wss://qso.freedv.org/socket.io/?EIO=4&transport=websocket';
const MODE = 'RADEV2', SETTLE = 1000, RETRY = [5000, 10000, 20000, 30000, 60000];
class FreedvReporter {
  // changed(): Zustand hat sich geändert; log(text)
  constructor(changed, log) { this.changed = changed; this.log = log; this.state = 'off'; this.why = ''; this.id = null; this.freq = 0; this.tx = false; }
  set(state, why) { if (state === this.state && (why || '') === this.why) return; this.state = state; this.why = why || ''; this.changed(); }
  // Station anmelden. Dieselben Angaben noch einmal: keine Wirkung
  start(call, grid) {
    const id = call + '|' + grid; if (this.id === id) return;
    this.stop(); this.id = id; this.call = call; this.grid = grid; this.tries = 0;
    if (!/^(?=.*\d)(?=.*[A-Z])[A-Z0-9/]{3,32}$/.test(call) || !/^[A-R]{2}\d{2}([A-X]{2}(\d{2})?)?$/.test(grid)) return this.set('data', '');
    this.open();
  }
  stop() { this.id = null; clearTimeout(this.reT); clearTimeout(this.frT); this.frT = null; this.drop(); this.tx = false; this.set('off'); }
  drop() { const w = this.ws; this.ws = null; this.ready = false; clearTimeout(this.dogT); if (w) { w.on('error', () => {}); try { if (w.readyState === 1) { w.send('41'); w.close(); setTimeout(() => w.terminate(), 2000).unref(); } else w.terminate(); } catch {} } }
  open() {
    this.set('connecting', this.state === 'error' ? this.why : '');
    const WS = require('ws'), w = this.ws = new WS(process.env.MLR_FREEDV_URL || URL0, { handshakeTimeout: 10000, maxPayload: 4 * 1024 * 1024 }); this.wait = 30000; this.dog();
    w.on('message', (d) => { if (this.ws === w) try { this.got(d.toString()); } catch (e) { this.lost(e.message); } });
    w.on('error', (e) => { if (this.ws === w) this.lost(e.message); }); w.on('close', () => { if (this.ws === w) this.lost('Verbindung getrennt'); });
  }
  dog() { clearTimeout(this.dogT); this.dogT = setTimeout(() => this.lost('keine Antwort'), this.wait); }
  lost(why) {
    this.drop(); if (!this.id) return; if (this.state !== 'error' || this.why !== why) this.log(`FreeDV Reporter: ${why}`);
    this.set('error', why); clearTimeout(this.reT); this.reT = setTimeout(() => this.open(), RETRY[Math.min(this.tries++, RETRY.length - 1)]);
  }
  refused(txt) { let m = ''; try { const j = JSON.parse(txt); m = typeof j === 'string' ? j : String(j.message || ''); } catch {} m = m.slice(0, 120); this.drop(); this.log('FreeDV Reporter hat die Anmeldung abgelehnt' + (m ? ': ' + m : '')); this.set('refused', m); }
  got(s) {
    this.dog();
    if (s[0] === '0') {
      const o = JSON.parse(s.slice(1)); this.wait = Math.max(10000, Math.min(300000, (+o.pingInterval || 25000) + (+o.pingTimeout || 20000))); this.dog();
      this.ws.send('40' + JSON.stringify({ role: 'report_wo', callsign: this.call, grid_square: this.grid, version: 'ML-Remote ' + (process.env.MLR_VERSION || ''), rx_only: false, os: os.version ? os.version() : os.type(), protocol_version: 2 })); return;
    }
    if (s[0] === '2') return this.ws.send('3' + s.slice(1));
    if (s[0] === '1') return this.lost('Verbindung vom Server beendet');
    if (s[0] !== '4') return;
    if (s[1] === '4' || (s[1] === '1' && s.length > 2)) return this.refused(s.slice(2));   // der Server lehnt mit „41{Grund}“ ab
    if (s[1] === '1') return this.lost('Verbindung vom Server beendet');
    if (s[1] === '2' && s.startsWith('42["connection_successful"')) { this.ready = true; this.tries = 0; this.log(`FreeDV Reporter: ${this.call} angemeldet`); this.sendFreq(); this.sendTx(); this.set('ok'); }
  }
  emit(name, data) { if (this.ready && this.ws && this.ws.readyState === 1) this.ws.send('42' + JSON.stringify([name, data])); }
  sendFreq() { clearTimeout(this.frT); this.frT = null; if (this.freq) this.emit('freq_change', { freq: this.freq, sideband: 'USB' }); }
  sendTx() { this.emit('tx_report', { mode: MODE, transmitting: this.tx }); }
  // Frequenz erst melden, wenn sie 1 s steht; beim Senden sofort
  update(freq, tx) {
    freq = Math.round(freq) || 0; if (freq && freq !== this.freq) { this.freq = freq; clearTimeout(this.frT); this.frT = setTimeout(() => this.sendFreq(), SETTLE); }
    if (tx !== this.tx) { this.tx = tx; if (tx && this.frT) this.sendFreq(); this.sendTx(); }
  }
}
module.exports = { FreedvReporter };
