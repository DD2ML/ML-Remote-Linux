'use strict';
// Elecraft K3/K3S: CAT seriell (K3-Befehlssatz) + Audio über Soundkarte.
const CatSerialRadio = require('./catserial');

const SWR_WIN = 3000;
const MODE_OUT = { 1: 'LSB', 2: 'USB', 3: 'CW', 4: 'FM', 5: 'AM', 6: 'DATA', 7: 'CW-R', 9: 'DATA-R' };
const MODE_IN = { LSB: 1, USB: 2, CW: 3, FM: 4, AM: 5, DATA: 6, 'CW-R': 7, 'DATA-R': 9 };
const FILTERS = { LSB: [1800, 2400, 2700, 3000], USB: [1800, 2400, 2700, 3000], CW: [100, 250, 400, 600, 1000], 'CW-R': [100, 250, 400, 600, 1000], DATA: [500, 1000, 2000, 3000], 'DATA-R': [500, 1000, 2000, 3000], AM: [3000, 4000, 6000], FM: [] };

class K3S extends CatSerialRadio {
  constructor(cfg, dev) {
    super(cfg, dev);
    this.state.model = dev.name || 'Elecraft K3S';
    this.state.modes = Object.keys(MODE_IN); this.state.filters = FILTERS;
    this.state.options = ['nb', 'nr', 'agc', 'rit', 'audio', 'rfgain'];
    this.state.agcModes = ['fast', 'slow'];
    this.state.caps = { pan: false, cw: true, slices: false, voiceTx: true };
    this.state.slices = [{ idx: 0, freq: 14000000, mode: 'USB', filterLo: 0, filterHi: 2700 }];
    this.n = 0;
  }
  // Beim Senden: Leistung (Balkenanzeige BG, gilt bei Meter PWR) und SWR; TM = Meter-Art (0 SWR/RF, 1 CMP/ALC)
  // K31 = erweiterte K3-Antworten: S-Meter 0–21 mit S9 = 9 (ohne K31 nur 0–15 mit S9 = 6), NR/Notch in DS
  pollCmds() { const n = this.n++; if (this.state.tx) return (n % 8 === 0) ? 'FA;TQ;BG;SW;TM;PC;' : 'FA;TQ;BG;SW;'; return (n % 8 === 0) ? 'K31;FA;MD;BW;SM;TQ;KS;PC;NB;NR;GT;RT;AG;RG;FB;IF;AN;AR;PA;RA;DS;IC;CW;MG;CP;VX;LK;TM;' : (n % 4 === 0) ? 'FA;MD;BW;SM;TQ;FB;IF;AN;AR;' : 'FA;MD;BW;SM;TQ;'; }
  calPoll() { this.write('SMH;'); }
  unkeyCmd() { return 'RX;'; }
  openPort() { this.mLogDone = false; this.mLog = null; super.openPort(); }
  // Leistungsskala wie am K3: bis 12 W eingestellt = 12 W Endausschlag (1 W je Balken), ab 13 W = 120 W (10 W je Balken)
  pwrScale() { const w = this.state.rfPower; return w != null && w <= 12 ? 12 : 120; }
  driven() { return Date.now() - (this.barAt || 0) < 1000; }
  // Einmal je Verbindung: Rohantworten des ersten Sendens protokollieren
  meterLog(r) {
    if (this.mLogDone || !this.state.tx) return;
    if (!this.mLog) { this.mLog = []; this.mLogAt = Date.now(); }
    this.mLog.push(`${Date.now() - this.mLogAt}ms ${r}`);
    if (this.mLog.length >= 16) this.meterLogEnd();
  }
  meterLogEnd() { if (!this.mLog || this.mLogDone) return; this.mLogDone = true; this.log(`K3 Meter beim ersten Senden (PC ${this.state.rfPower ?? '?'} W, TM ${this.txMeter ?? '?'}): ${this.mLog.join(' · ')}`); this.mLog = null; }
  // Bei zu wenig Leistung (Silbenpausen in SSB, Anfang eines FT8-Durchgangs) meldet der K3S ein falsches, hohes SWR, meist genau 20.9.
  // Darum gilt der niedrigste Wert der letzten 3 s. Gezählt wird nur Zeit mit Leistung (BG wird direkt vor SW abgefragt).
  // Kamen in dieser Sendung noch keine 3 s zusammen und war bisher alles über 3,0, ist das SWR unbekannt (null = „–“).
  swrIn(s) {
    const now = Date.now(), q = this.swrQ || (this.swrQ = []);
    this.swrT = (this.swrT || 0) + (this.swrAt ? Math.min(400, now - this.swrAt) : 0); this.swrAt = now;
    q.push([this.swrT, s]); while (q[0][0] < this.swrT - SWR_WIN) q.shift();
    const min = Math.min(...q.map(x => x[1]));
    this.meter({ swr: min > 3 && this.swrT < SWR_WIN ? null : min });
  }
  onReply(r) {
    const c = r.slice(0, 2), v = r.slice(2);
    if ((c === 'BG' || c === 'SW') && /^\d/.test(v)) this.meterLog(r);
    switch (c) {
      case 'FA': if (/^\d{11}$/.test(v) && !this.held('A')) this.upd({ freq: +v }); break;
      case 'MD': if (MODE_OUT[v]) this.upd({ mode: MODE_OUT[v] }); break;
      case 'DT': if (/^\d$/.test(v) && this.rttyDt && this.dtPrev === undefined) this.dtPrev = +v; break;
      case 'BW': if (/^\d+$/.test(v)) { const bw = +v * 10; this.upd({ filterLo: 0, filterHi: bw }); } break;
      // SMH = feine S-Meter-Auflösung, nur beim Eichen abgefragt: S1 = 5, S9 = 40, S9+60 = 100
      case 'SM': if (/^H\d+$/.test(v)) { const h = +v.slice(1); if (this.calRun) this.calRun.fine.push(h <= 40 ? -73 + (h - 40) * 48 / 35 : -73 + (h - 40)); break; }
        if (/^\d+$/.test(v)) { const s = +v; const dbm = s <= 9 ? -127 + 6 * s : -73 + (s - 9) * 5; this.meter({ smeter: dbm }); } break;
      case 'TQ': { const tx = v === '1'; if (!tx && this.state.tx) this.meterLogEnd(); if (tx && !this.state.tx) { this.barAt = 0; this.bars = 0; this.swrQ = []; this.swrT = 0; this.swrAt = 0; this.state.swr = null; } if (!tx && this.state.tx) this.meter({ fwdW: 0, swr: null, mx: { ...(this.state.mx || {}), alc: null } }); this.chg({ tx }); break; }
      case 'TM': if (v === '0' || v === '1') this.txMeter = +v; break;
      case 'BG': {
        // BGnnT: Senden, 00–12 Balken Leistung bzw. 00–07 ALC (je nach Meter-Einstellung). BGnnR ist das S-Meter und zählt beim Senden nicht.
        const m = v.match(/^(\d{2})T/); if (!m || !this.state.tx) break;
        const bars = this.bars = +m[1];
        if (bars > 0) this.barAt = Date.now();
        if (this.txMeter === 1) this.meter({ fwdW: null, mx: { ...(this.state.mx || {}), alc: Math.round(Math.min(7, bars) / 7 * 100) } });
        else this.meter({ fwdW: Math.min(12, bars) * this.pwrScale() / 12, mx: { ...(this.state.mx || {}), alc: null } });
        if (!this.driven() && this.state.swr != null) this.meter({ swr: null });
        break;
      }
      case 'SW': if (/^\d{3}$/.test(v) && this.state.tx && this.bars > 0 && +v >= 10) this.swrIn(Math.min(99.9, +v / 10)); break;
      case 'KS': if (/^\d+$/.test(v)) this.chg({ cwWpm: +v }); break;
      case 'PC': if (/^\d+/.test(v)) this.chg({ rfPower: parseInt(v, 10) }); break;
      case 'NB': this.upd({ nb: v[0] === '1' }); break;
      case 'NR': this.upd({ nr: v[0] === '1' }); break;
      case 'GT': this.upd({ agc: v === '002' ? 'fast' : 'slow' }); break;
      case 'RT': this.upd({ rit: v === '1' }); break;
      case 'AG': if (/^\d+$/.test(v)) this.upd({ audio: Math.round(+v / 2.55) }); break;
      case 'RG': if (/^\d+$/.test(v)) this.upd({ rfgain: +v }); break;
      case 'FB': if (/^\d{11}$/.test(v) && !this.held('B')) this.chg({ freqB: +v }); break;
      case 'IF': if (v.length >= 31) { const ro = parseInt(v.slice(16, 21), 10); this.chg({ split: v[30] === '1', ritOffset: isNaN(ro) ? 0 : ro, ritOn: v[21] === '1', xitOn: v[22] === '1' }); } break;
      // weitere Werte für die Flex-Emulation (wie ML-Control K3Cat)
      case 'PA': this.chg({ pre: (parseInt(v, 10) || 0) > 0 }); break;
      case 'RA': this.chg({ att: (parseInt(v, 10) || 0) > 0 }); break;
      case 'DS': if (v.length >= 10) { const f = r.charCodeAt(11); this.chg({ nrOn: (f & 0x04) !== 0, notch: (f & 0x02) !== 0 }); } break;
      case 'IC': if (v.length >= 5) this.chg({ qsk: (v.charCodeAt(2) & 0x40) !== 0 }); break;
      case 'CW': if (/^\d+$/.test(v)) this.chg({ pitch: +v * 10 }); break;
      case 'MG': if (/^\d+$/.test(v)) this.chg({ mic: +v }); break;
      case 'CP': if (/^\d+$/.test(v)) this.chg({ cmp: +v }); break;
      case 'VX': this.chg({ vox: v[0] === '1' }); break;
      case 'LK': this.chg({ lock: v[0] === '1' }); break;
      case 'AN': if (v === '1' || v === '2') this.chg({ ant: 'ANT' + v }); break;
      case 'AR': if (v === '0' || v === '1') this.chg({ rxAnt: v === '1' }); break;
    }
  }
  upd(patch) { patch = this.passband(patch); const s = this.state.slices[0]; let ch = false; for (const k in patch) if (s[k] !== patch[k]) { ch = true; break; } if (ch) this.setSlice(0, patch); }
  chg(patch) { let ch = false; for (const k in patch) if (this.state[k] !== patch[k]) { ch = true; break; } if (ch) this.set(patch); }
  meter(p) { Object.assign(this.state, p); this.emit('meter', p); }

  get freqDigits() { return 11; }
  setMode(m) { if (MODE_IN[m]) this.write(`MD${MODE_IN[m]};MD;BW;`); }
  // RTTY: DATA mit Untermode AFSK A (DT1) oder FSK D (DT2). Der bisherige Untermode wird gemerkt und am Ende zurückgestellt
  setRtty(dt, bw) {
    clearTimeout(this.dtT); if (!this.rttyDt) this.dtPrev = undefined; this.rttyDt = dt; this.write('MD6;MD;DT;');
    this.dtT = setTimeout(() => { if (this.rttyDt && !this.stopped) { this.write(`DT${dt};`); this.setFilterWidth(bw); this.write('DT;'); } }, 300);
  }
  endRtty() { clearTimeout(this.dtT); const back = this.dtPrev; if (this.rttyDt && back !== undefined && (this.active() || {}).mode === 'DATA') this.write(`DT${back};BW;`); this.rttyDt = 0; this.dtPrev = undefined; }
  setFilterWidth(w) { this.write(`BW${String(Math.round(w / 10)).padStart(4, '0')};BW;`); }
  setOption(key, val) {
    switch (key) {
      case 'nb': return this.write(`NB${val ? 1 : 0};NB;`);
      case 'nr': return this.write(`NR${val ? 1 : 0};NR;`);
      case 'agc': return this.write(`GT${val === 'fast' ? '002' : '004'};GT;`);
      case 'rit': return this.write(`RT${val ? 1 : 0};RT;`);
      case 'ritClear': return this.write('RC;');
      case 'audio': return this.write(`AG${String(Math.round(Math.max(0, Math.min(100, +val)) * 2.55)).padStart(3, '0')};AG;`);
      case 'rfgain': return this.write(`RG${String(Math.max(0, Math.min(250, Math.round(+val)))).padStart(3, '0')};RG;`);
    }
  }
  ptt(on) { this.write(on ? 'TX;' : 'RX;'); }
  cwSend(text) {
    const t = String(text).toUpperCase().replace(/;/g, '');
    for (let i = 0; i < t.length; i += 24) this.write(`KY ${t.slice(i, i + 24)};`);
  }
  cwStop() { this.write('RX;'); }
  cwSpeed(w) { this.write(`KS${String(Math.max(8, Math.min(50, Math.round(w)))).padStart(3, '0')};KS;`); }
  // VFO B, Split, A/B, RIT, Band (für FlexControl und die Flex-Emulation)
  // wie im Elecraft-Handbuch („SPLIT+2“): A>B zweimal kopiert auch Mode und Filter, dann Frequenz B und TX auf B
  async splitOn(hz, mode) { this.vfoFlush(); this.write('SWT13;SWT13;'); this.setModeB(mode); this.tuneB(hz); this.setSplit(true); }
  async splitOff() { this.setSplit(false); }
  setModeB(m) { if (MODE_IN[m]) this.write(`MD$${MODE_IN[m]};`); }
  setSplit(on) { this.write(on ? 'FT1;IF;' : 'FR0;IF;'); }
  swapAB() { this.vfoFree(); this.write('SWT11;FA;FB;'); }
  copyAB() { this.vfoFree(); this.write('SWT13;FA;FB;'); }
  setRitOffset(hz) { const v = Math.max(-9999, Math.min(9999, Math.round(hz))); this.write(`RO${v < 0 ? '-' : '+'}${String(Math.abs(v)).padStart(4, '0')};IF;`); }
  setBand(n) { this.vfoFree(); this.write(`BN${String(Math.max(0, Math.min(10, n))).padStart(2, '0')};FA;MD;`); }
  // Antennen: TX = ANT1/ANT2, RX = 'TX' (gleiche Antenne) oder 'RXANT' (RX-ANT-Eingang)
  antInfo() { return { tx: ['ANT1', 'ANT2'], rx: ['TX', 'RXANT'], cur: this.state.ant && this.state.rxAnt !== undefined ? [{ tx: this.state.ant, rx: this.state.rxAnt ? 'RXANT' : 'TX' }] : null }; }
  applyAnt(tx, rx) { this.write(`AN${tx === 'ANT2' ? 2 : 1};AR${rx === 'RXANT' ? 1 : 0};AN;AR;`); }
  // Befehle für die Flex-Emulation (wie ML-Control K3Cat)
  setPreLevel(l) { this.write(`PA${l > 0 ? 1 : 0};PA;`); }
  setAttLevel(l) { this.write(`RA0${l > 0 ? 1 : 0};RA;`); }
  setRxAnt(on) { this.write(`AR${on ? 1 : 0};AR;`); }
  setAnt(a) { this.write(`AN${a === 2 ? 2 : 1};AN;`); }
  setNb(on) { this.write(`NB${on ? 1 : 0};NB;`); }
  toggleNr() { this.write('SWT34;DS;'); }
  toggleNotch() { this.write('SWT32;DS;'); }
  setAgcGt(gt) { this.write(`GT${String(gt).padStart(3, '0')};GT;`); }
  agcOffToggle() { this.write('SWH27;GT;'); }
  setRit(on) { this.write(`RT${on ? 1 : 0};IF;`); }
  setXit(on) { this.write(`XT${on ? 1 : 0};IF;`); }
  setMic(v) { this.write(`MG${String(Math.max(0, Math.min(60, Math.round(v)))).padStart(3, '0')};MG;`); }
  setCmp(v) { this.write(`CP${String(Math.max(0, Math.min(40, Math.round(v)))).padStart(3, '0')};CP;`); }
  setVox(on) { this.write(`VX${on ? 1 : 0};VX;`); }
  setLock(on) { this.write(`LK${on ? 1 : 0};LK;`); }
  sw(code) { if (code === 'SWT11' || code === 'SWT13') this.vfoFree(); this.write(code + ';'); }
  setPower(w) { this.write(`PC${String(Math.max(0, Math.min(110, Math.round(w)))).padStart(3, '0')};PC;`); }
}

module.exports = K3S;
