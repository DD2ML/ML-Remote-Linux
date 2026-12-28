// AudioWorklet-Prozessoren: Wiedergabe mit Jitterpuffer (12 oder 48 kHz -> Kontextrate) und Mikrofon (-> 12 kHz).
// MLResampler kommt aus resample.js, MLLevel (Pegelautomatik, Begrenzer) aus level.js; beide werden vorher geladen.
class Player extends AudioWorkletProcessor {
  constructor() {
    super();
    this.q = []; this.cur = null; this.pos = 0; this.frac = 0; this.buffered = 0;
    this.playing = false; this.sec = 0.12; this.tick = 0; this.setRate(12000); this.underruns = 0;
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d.target) { this.sec = d.target; this.target = this.sec * this.rate; return; }
      if (d.rate) { if (d.rate !== this.rate) { this.q = []; this.cur = null; this.buffered = 0; this.playing = false; this.setRate(d.rate); } return; }
      if (d.flush) { this.q = []; this.cur = null; this.buffered = 0; this.playing = false; return; }
      this.q.push(d); this.buffered += d.length;
      if (this.buffered > this.target * 3 + this.rate / 2) { // zu viel Verzögerung: alte Blöcke verwerfen
        while (this.buffered > this.target * 1.3 && this.q.length > 1) this.buffered -= this.q.shift().length;
      }
    };
  }
  // Rate der ankommenden Blöcke: 12 kHz (ADPCM) oder die Ausgaberate des Opus-Decoders
  setRate(r) { this.rate = r; this.ratio = r / sampleRate; this.target = this.sec * r; this.rs = new MLResampler(r, sampleRate); this.frac = 0; }
  next() {
    if (this.cur && this.pos < this.cur.length) return this.cur[this.pos++];
    this.cur = this.q.shift(); this.pos = 0;
    if (!this.cur) return null;
    this.buffered -= this.cur.length; return this.cur[this.pos++];
  }
  process(_in, outputs) {
    const out = outputs[0][0];
    if (!this.playing && this.buffered >= this.target) this.playing = true;
    for (let i = 0; i < out.length; i++) {
      if (!this.playing) { out[i] = 0; continue; }
      this.frac += this.ratio;
      while (this.frac >= 1) {
        this.frac -= 1;
        const s = this.next();
        if (s === null) { this.playing = false; this.underruns++; break; }
        this.rs.push(s);
      }
      out[i] = this.playing ? this.rs.get(this.frac) : 0;
    }
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);
    if (++this.tick % 40 === 0) this.port.postMessage({ buffered: this.buffered / this.rate * 1000, underruns: this.underruns });
    return true;
  }
}

class Mic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / 12000; this.acc = 0; this.rs = new MLResampler(sampleRate, 12000); this.out = new Float32Array(240); this.n = 0; this.gain = 1; this.boost = 1; this.peak = 0;
    this.auto = false; this.active = false; this.agc = new MLLevel.Agc(1, 0.6); this.lim = new MLLevel.Limiter(0.6);
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d.gain !== undefined) this.gain = d.gain; if (d.boost) this.boost = d.boost; if (d.auto !== undefined) this.auto = d.auto; if (d.active !== undefined) this.active = d.active;
      if (d.agc) this.agc = new MLLevel.Agc(d.agc, this.lim.max); if (d.max) this.agc.max = this.lim.max = d.max;
    };
  }
  process(inputs) {
    const inp = inputs[0] && inputs[0][0]; if (!inp) return true;
    for (let i = 0; i < inp.length; i++) {
      this.rs.push(inp[i]); this.acc += 1;
      if (this.acc >= this.step) {
        this.acc -= this.step;
        let s = this.rs.get(1 - this.acc); s = this.lim.run((this.auto ? this.agc.run(s, this.active) : s * this.gain) * this.boost);   // Sprachverstärkung: Spitzen hält der Begrenzer
        this.out[this.n++] = s; const a = Math.abs(s); if (a > this.peak) this.peak = a;
        if (this.n === 240) { this.port.postMessage({ pcm: this.out.slice(0), peak: this.peak, gain: this.agc.g }); this.n = 0; this.peak = 0; }
      }
    }
    return true;
  }
}

registerProcessor('mlr-player', Player);
registerProcessor('mlr-mic', Mic);
