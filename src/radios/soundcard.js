'use strict';
// Soundkarten-Audio für Radios ohne Netzwerk-Audio über RtAudio (ALSA).
const { execFile } = require('child_process');
const { nativeRequire } = require('../native');
const usb = require('../usb');
const { Decimator, Interpolator, Resampler } = require('../dsp');

const RATE = 48000, INNER = 12000;   // Abtastrate der Soundkarte ab Werk, interne Rate des Gateways

function audify() { return nativeRequire('audify'); }
// Jede RtAudio-Instanz nummeriert selbst: Gerät immer in der Instanz suchen, die es auch öffnet. Der Name endet auf [hw:Karte,Gerät] (angepasstes librtaudio)
function openDev(a, hit) { const r = new a.RtAudio(), d = r.getDevices().find(x => x.name.endsWith(`[hw:${hit.card},${hit.dev}]`)); if (!d) throw new Error('Soundkarte ist belegt'); return { r, id: d.id }; }

// Regler der Soundkarte auf einen festen Stand bringen: Ausgabe voll, Mithören des Eingangs aus, keine Automatik. Den Pegel stellt ML-Remote ein.
const mixed = new Map();
function mixer(card, key) {
  if (mixed.get(card) === key) return Promise.resolve();
  const run = (args) => new Promise((res) => execFile('amixer', ['-c', String(card), ...args], { timeout: 3000 }, (e, out) => res(e ? '' : String(out))));
  return run(['scontrols']).then(async (t) => {
    for (const m of t.matchAll(/'([^']+)',(\d+)/g)) {
      const c = `'${m[1]}',${m[2]}`;
      if (/^(PCM|Speaker|Headphone|Master)$/i.test(m[1])) await run(['sset', c, 'playback', '100%', 'unmute']);
      else if (/^(Mic|Line)$/i.test(m[1])) { await run(['sset', c, 'playback', 'mute']); await run(['sset', c, 'capture', 'cap']); }
      else if (/^Auto Gain Control$/i.test(m[1])) await run(['sset', c, 'off']);
    }
    mixed.set(card, key);
  });
}

class SoundcardIO {
  constructor(inName, outName, onAudio, log, port, rate = RATE) {
    this.inName = inName; this.outName = outName; this.onAudio = onAudio; this.log = log; this.port = port || '';
    this.rate = rate; this.frame = rate / 50;   // 20 ms
    if (rate === RATE) { this.dec = new Decimator(4); this.interp = new Interpolator(4); } else { this.dec = new Resampler(40, 147); this.interp = new Resampler(147, 40); }   // 44100 <-> 12000
    this.gRx = 1; this.gTx = 1; this.resetPeaks(); this.said = {};
  }
  // Pegel in dB: RX hinter dem Eingang, TX vor dem Ausgang der Soundkarte; wirkt ab dem nächsten Block
  setGain(rxDb, txDb) { this.gRx = 10 ** (rxDb / 20); this.gTx = 10 ** (txDb / 20); }
  resetPeaks() { this.pkIn = 0; this.pkRx = 0; this.pkTx = -1; }
  // Spitzenwerte seit der letzten Abfrage: in = am Eingang (vor dem Regler), rx = nach dem RX-Regler, tx = nach dem TX-Regler (-1 = nichts gesendet)
  peaks() { const p = { in: this.rin ? this.pkIn : -1, rx: this.rin ? this.pkRx : -1, tx: this.pkTx }; this.resetPeaks(); return p; }
  // Öffnen und offen halten: Wird die Karte abgezogen, sofort schließen, nach dem Anstecken wieder öffnen
  start() {
    if (this.alive || !(this.inName || this.outName)) return;
    try { this.a = audify(); } catch (e) { this.log('Audio-Modul nicht ladbar: ' + e.message); return; }
    this.alive = true; this.onUsb = () => this.check(); usb.on('change', this.onUsb);
    this.keep = setInterval(() => { if ((this.inName && !this.rin) || (this.outName && !this.rout)) this.check(); }, 3000);
    this.check();
  }
  say(k, m) { if (this.said[k] === m) return; this.said[k] = m; this.log(m); }
  async check() {
    if (this.checking) { this.again = true; return; } this.checking = true;
    try {
      do {
        this.again = false;
        for (const [dir, want, k, label] of [['in', this.inName, 'rin', 'Audio-Eingang'], ['out', this.outName, 'rout', 'Audio-Ausgang']]) {
          if (!want || !this.alive) continue;
          try {
            const hit = usb.findAudio(want, dir, this.port), at = hit ? hit.card + ',' + hit.dev + ',' + hit.id : '';
            if (this[k] && this[k + 'At'] !== at) { this.shut(k); this.say(dir, `${label}: Soundkarte abgezogen`); }
            if (!hit) { this.say(dir, `${label} „${want.replace(/ \[.*$/, '')}“ nicht angesteckt`); continue; }
            if (this[k]) continue;
            await mixer(hit.card, hit.id); if (!this.alive) return;
            if (dir === 'in') this.openIn(hit); else this.openOut(hit);
            this[k + 'At'] = at; this.say(dir, `${label}: ${hit.name}`);
          } catch (e) { this.shut(k); this.say(dir, `${label}: ${e.message}`); }
        }
      } while (this.again && this.alive);
    } finally { this.checking = false; }
  }
  openIn(hit) {
    const { r, id } = openDev(this.a, hit);
    r.openStream(null, { deviceId: id, nChannels: 1, firstChannel: 0 }, this.a.RtAudioFormat.RTAUDIO_SINT16, this.rate, this.frame, 'ML-Remote RX',
      (pcm) => {
        const n = pcm.length >> 1; this.count(n); const f = new Float32Array(n);
        for (let i = 0; i < n; i++) f[i] = pcm.readInt16LE(i * 2) / 32768;
        this.onAudio(this.rxLevel(f, this.dec.process(f)));
      });
    this.rin = r; r.start();
  }
  openOut(hit) {
    const { r, id } = openDev(this.a, hit);
    r.openStream({ deviceId: id, nChannels: 1, firstChannel: 0 }, null, this.a.RtAudioFormat.RTAUDIO_SINT16, this.rate, this.frame, 'ML-Remote TX', null, null);
    this.outBuf = new Float32Array(0); this.rout = r; r.start();
  }
  // Zählt die vom Radio gelieferten Werte: fehlen welche, gehen auf dem USB-Weg Pakete verloren
  count(n) { const c = this.cnt; if (!c) return; const t = Number(process.hrtime.bigint()) / 1e9; if (!c.t0) c.t0 = t; else c.n += n; c.t = t; }
  countStart() { this.cnt = { n: 0, t0: 0, t: 0 }; }
  countEnd() { const c = this.cnt; this.cnt = null; return c && c.t - c.t0 > 1 ? c.n / (c.t - c.t0) : null; }
  shut(k) { const r = this[k]; this[k] = null; this[k + 'At'] = ''; if (!r) return; try { r.stop(); } catch {} try { r.closeStream(); } catch {} }
  rxLevel(raw, f) {
    const g = this.gRx; let a = this.pkIn, b = this.pkRx;
    for (let i = 0; i < raw.length; i++) { const v = Math.abs(raw[i]); if (v > a) a = v; }
    for (let i = 0; i < f.length; i++) { let v = f[i] * g; const m = Math.abs(v); if (m > b) b = m; if (g !== 1) f[i] = v > 1 ? 1 : v < -1 ? -1 : v; }
    this.pkIn = a; this.pkRx = b; return f;
  }
  write(f12k) {
    if (!this.rout) return;
    const up = this.interp.process(f12k), g = this.gTx; let pk = this.pkTx < 0 ? 0 : this.pkTx;
    for (let i = 0; i < up.length; i++) { if (g !== 1) up[i] *= g; const m = Math.abs(up[i]); if (m > pk) pk = m; }
    this.pkTx = pk;
    const merged = new Float32Array(this.outBuf.length + up.length); merged.set(this.outBuf); merged.set(up, this.outBuf.length);
    let o = 0;
    while (merged.length - o >= this.frame) {
      const b = Buffer.alloc(this.frame * 2);
      for (let i = 0; i < this.frame; i++) { let s = Math.round(merged[o + i] * 32767); b.writeInt16LE(s > 32767 ? 32767 : s < -32768 ? -32768 : s, i * 2); }
      this.rout.write(b); o += this.frame;
    }
    this.outBuf = merged.slice(o);
  }
  // Rest des Puffers mit Stille auf einen vollen Block auffüllen und ausgeben
  flush() { if (this.rout && this.outBuf && this.outBuf.length) this.write(new Float32Array(Math.ceil((this.frame - this.outBuf.length) * INNER / this.rate) + 1)); }
  stop() {
    this.alive = false; clearInterval(this.keep); if (this.onUsb) usb.off('change', this.onUsb); this.onUsb = null;
    this.shut('rin'); this.shut('rout');
  }
}

module.exports = { SoundcardIO };
