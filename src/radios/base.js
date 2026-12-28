'use strict';
const EventEmitter = require('events');

// Gemeinsame Basis aller Radio-Treiber.
// Ereignisse: 'state' (Teilzustand), 'pan' (Uint8Array 0..255), 'audio' (Float32Array, 12 kHz mono), 'log' (Text)
class RadioBase extends EventEmitter {
  constructor(cfg) {
    super();
    this.cfg = cfg;
    this.state = {
      connected: false, model: '', status: '',
      slices: [], activeSlice: 0,
      pan: null,            // { center, bandwidth (Hz), minDbm, maxDbm }
      smeter: -127, tx: false, fwdW: 0, swr: 1, rfPower: 100, cwWpm: 22,
      modes: [], filters: {}, options: [], caps: { pan: false, cw: false, slices: false, voiceTx: true }
    };
  }
  set(patch) { Object.assign(this.state, patch); this.emit('state', patch); }
  setSlice(idx, patch) {
    let s = this.state.slices.find(x => x.idx === idx);
    if (!s) { s = { idx, freq: 0, mode: 'USB', filterLo: 100, filterHi: 2800 }; this.state.slices.push(s); this.state.slices.sort((a, b) => a.idx - b.idx); }
    Object.assign(s, patch);
    this.emit('state', { slices: this.state.slices });
  }
  removeSlice(idx) {
    this.state.slices = this.state.slices.filter(s => s.idx !== idx);
    if (this.state.activeSlice === idx && this.state.slices.length) this.state.activeSlice = this.state.slices[0].idx;
    this.emit('state', { slices: this.state.slices, activeSlice: this.state.activeSlice });
  }
  active() { return this.state.slices.find(s => s.idx === this.state.activeSlice) || this.state.slices[0]; }
  log(msg) { this.emit('log', msg); }

  // Zu überschreiben
  async start() {}
  async stop() {}
  tune(_hz, _slice) {}
  setMode(_mode, _slice) {}
  setFilter(_lo, _hi, _slice) {}
  setOption(_key, _val, _slice) {}
  setPan(_p) {}
  ptt(_on) {}
  txAudio(_f32) {}
  cwSend(_text) {}
  cwStop() {}
  cwSpeed(_wpm) {}
  setPower(_w) {}
  sliceCreate() {}
  // Split mit VFO B / Slice B: splitOn legt B auf hz im Mode von A und sendet dort, splitOff sendet wieder auf A
  async splitOn(_hz, _mode) { throw new Error('Split wird von diesem Radio nicht unterstützt'); }
  async splitOff() {}
  sliceRemove(_idx) {}
  setActiveSlice(idx) { if (this.state.slices.some(s => s.idx === idx)) this.set({ activeSlice: idx }); }
}

module.exports = RadioBase;
