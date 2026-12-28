'use strict';
// ML-Remote Link: Verbindung zum Windows-Programm für Logprogramme (CAT, PTT, WinKeyer, UDP-Logging).
// Link folgt dem Radio, das der Benutzer im Browser gewählt hat. Es zählt nicht als anwesend: Es hält weder Radio noch Kontrolle.
// Der Zustand geht in einheitlicher Form an Link (Betriebsarten wie beim Flex), die Zuordnung je Radio steht hier.
const { bandOf, adifRecord } = require('./logbook');
const crypto = require('crypto');
const { decode } = require('../public/adpcm');

const FLEXLIKE = { LSB: 'LSB', USB: 'USB', CW: 'CW', 'CW-R': 'CW', AM: 'AM', SAM: 'AM', FM: 'FM', NFM: 'FM', 'FM-N': 'FM', 'PKT-FM': 'FM', DIGU: 'DIGU', DATA: 'DIGU', 'PKT-U': 'DIGU', DIGL: 'DIGL', 'DATA-R': 'DIGL', 'PKT-L': 'DIGL', RTTY: 'RTTY', 'RTTY-R': 'RTTY', 'RTTY-L': 'RTTY', 'RTTY-U': 'RTTY' };
const WANT = { LSB: ['LSB'], USB: ['USB'], CW: ['CW'], AM: ['AM'], FM: ['FM'], DIGU: ['DIGU', 'DATA', 'PKT-U'], DIGL: ['DIGL', 'DATA-R', 'PKT-L'], RTTY: ['RTTY', 'RTTY-L', 'DATA'] };
const modeOut = (m) => FLEXLIKE[m] || 'USB';
const modeIn = (m, list) => (WANT[m] || []).find(x => (list || []).includes(x)) || '';
const PHONE = /^(LSB|USB|AM|FM)$/;

class LinkHub {
  constructor(st) { this.st = st; this.links = new Set(); this.timer = null; }
  // ----- Verbindung -----
  add(ws, user, ip) {
    const l = { ws, user, ip, link: true, rigId: null, last: '', id: 'link' + Math.random().toString(36).slice(2) };
    this.links.add(l); this.st.log(`ML-Remote Link: ${user.name} verbunden (${ip})`);
    if (!this.timer) this.timer = setInterval(() => this.tick(), 50);
    ws.on('message', (d, bin) => { if (bin) return this.audio(l, d); try { const p = this.on(l, JSON.parse(d.toString())); if (p && p.catch) p.catch(e => this.err(l, e)); } catch (e) { this.err(l, e); } });
    ws.on('close', () => this.drop(l)); ws.on('error', () => {});
    this.push(l);
  }
  drop(l) {
    if (!this.links.delete(l)) return;
    for (const r of this.st.rigs.values()) if (r.tx && r.tx.link === l) r.unkey('ML-Remote Link getrennt');
    this.st.log(`ML-Remote Link: ${l.user.name} getrennt`);
    if (!this.links.size) { clearInterval(this.timer); this.timer = null; }
  }
  err(l, e) { this.st.send(l, { t: 'notice', level: 'error', text: e.message }); }
  stop() { clearInterval(this.timer); this.timer = null; for (const l of this.links) l.ws.close(); }
  refresh(name, u) { for (const l of [...this.links]) if (l.user.name === name) { if (!u) l.ws.close(); else l.user = u; } }

  // ----- Zustand -----
  rig(l) {
    const c = [...this.st.clients].find(x => x.user.name === l.user.name && x.rigId), r = c ? this.st.rigs.get(c.rigId) : null;
    l.rigId = r ? r.id : null; return r;
  }
  snap(l) {
    const rig = this.rig(l); if (!rig) return { t: 'link', on: false, radio: '', ctl: false };
    const st = rig.state(), r = rig.radio, a = rig.running && r && st.connected && !rig.off ? r.active() : null;
    if (!a || !a.freq) return { t: 'link', on: false, radio: rig.dev.name, ctl: rig.isController(l) };
    const own = 'ritOffset' in st || typeof r.setRitOffset === 'function', tx = rig.tx;
    return { t: 'link', on: true, radio: rig.dev.name, ctl: rig.isController(l), a: Math.round(a.freq), b: Math.round(rig.freqB() || 0), ownB: typeof r.setSplit === 'function',
      mode: modeOut(a.mode), split: !!st.split, tx: !!(tx || st.tx), mine: !!(tx && tx.link === l && tx.kind === 'voice'), cw: !!(tx && tx.kind === 'cw' && !tx.idle), wpm: Math.round(st.cwWpm || 0),
      rit: own ? !!st.ritOn : !!a.rit, xit: own ? !!st.xitOn : !!a.xit, ritHz: Math.round((own ? st.ritOffset : a.ritFreq) || 0), xitHz: Math.round((own ? st.ritOffset : a.xitFreq) || 0) };
  }
  push(l) { const s = JSON.stringify(this.snap(l)); if (s !== l.last && l.ws.readyState === 1) { l.last = s; l.ws.send(s); } }
  tick() { for (const l of this.links) { try { this.push(l); } catch (e) { if (l.why !== e.message) { l.why = e.message; this.st.log('ML-Remote Link: ' + e.message); } } } }

  // ----- Befehle -----
  on(l, m) {
    if (m.t === 'ping') return this.st.send(l, { t: 'pong' });
    const rig = this.rig(l); if (!rig) throw new Error('Kein Radio gewählt – ML-Remote im Browser öffnen');
    const r = rig.radio;
    if (m.t === 'ptt') return this.ptt(l, rig, !!m.on, !!m.hb, !!m.audio);
    rig.requireControl(l); if (!r || !rig.running || !r.state.connected) throw new Error('Radio nicht verbunden');
    const a = r.active() || {}, own = typeof r.setRitOffset === 'function', sending = () => { if (rig.tx || r.state.tx) throw new Error('Nicht während des Sendens'); };
    switch (m.t) {
      case 'a': return rig.onRadio(l, { cmd: 'tune', hz: m.v });
      case 'b': l.b = +m.v; return rig.onRadio(l, { cmd: 'tuneB', hz: m.v });
      case 'mode': { const x = modeIn(String(m.v), r.state.modes); if (!x) throw new Error(`${rig.dev.name}: ${m.v} gibt es bei diesem Radio nicht`); if (modeOut(a.mode) === m.v) return; return rig.onRadio(l, { cmd: 'mode', mode: x }); }
      case 'split': return this.split(l, rig, !!m.on, +m.b || 0);
      case 'rit': if (own) return r.setRit(!!m.on); return rig.onRadio(l, { cmd: 'option', key: 'rit', val: !!m.on });
      case 'xit': sending(); if (own) return r.setXit(!!m.on); if (!r.flexSet) throw new Error('XIT gibt es bei diesem Radio nicht'); return r.flexSet('xit', !!m.on);
      case 'ritHz': case 'xitHz': {
        const hz = Math.max(-9999, Math.min(9999, Math.round(+m.v) || 0)); if (m.t === 'xitHz' || (own && r.state.xitOn)) sending();
        if (own) return r.setRitOffset(hz); if (m.t === 'ritHz') return rig.onRadio(l, { cmd: 'option', key: 'ritFreq', val: hz });
        if (!r.flexSet) throw new Error('XIT gibt es bei diesem Radio nicht'); return r.flexSet('xitFreq', hz);
      }
      case 'wpm': return rig.onRadio(l, { cmd: 'cwSpeed', wpm: Math.max(5, Math.min(60, +m.v || 0)) });
      case 'muteB': if (!r.flexSet || r.state.splitIdx == null) return; return r.flexSet('mute', !!m.on, r.state.splitIdx);
      case 'cw': rig.onMessage(l, { t: 'cw', text: m.text }); if (rig.tx && rig.tx.kind === 'cw' && !rig.tx.link) rig.tx.link = l; return;
      case 'cwstop': if (rig.tx && rig.tx.kind === 'cw') return rig.onMessage(l, { t: 'cwstop' }); return;
    }
  }
  // Split mit der Frequenz, die das Logprogramm für VFO B gesetzt hat. Liegt sie in einem anderen Band, gilt der Abstand wie beim Split-Knopf.
  async split(l, rig, on, b) {
    const r = rig.radio, st = r.state; if (on === !!st.split) return;
    if (!on || !b || !rig.inTxBand(b) || bandOf(b) !== bandOf(r.active().freq)) return rig.quickSplit(on);
    if (rig.tx || st.tx) throw new Error('Split nicht während des Sendens umschalten');
    if (rig.ftx.on_) throw new Error('In FT8/FT4 gibt es kein Split'); if (rig.rade.on_) throw new Error('In RADE gibt es kein Split');
    l.b = b; await r.splitOn(b, r.active().mode);
    if (l.b !== b && rig.radio === r && r.state.split) r.tuneB(l.b);     // inzwischen weitergedreht
  }
  // Lebenszeichen verlängern nur, sie starten nie. Nur wer mit Link gesendet hat, beendet mit Link.
  // Ton aus dem Logprogramm: gleiche Blöcke wie vom Browser-Mikrofon, nur während Link damit sendet
  audio(l, d) {
    for (const r of this.st.rigs.values()) if (r.tx && r.tx.link === l) { if (r.tx.la && r.tx.kind === 'voice' && d[0] === 3 && d.length > 5 && d.length <= 1024) try { r.radio.txAudio(decode(d, 1)); } catch (e) { this.err(l, e); } return; }
  }
  ptt(l, rig, on, hb, audio) {
    const mine = rig.tx && rig.tx.link === l && rig.tx.kind === 'voice';
    if (mine && !hb && rig.tx.rade && rig.tx.rade.ending) { rig.tx.rade.again = on ? () => this.ptt(l, rig, true, false, audio) : false; return; }   // Schlussblock läuft noch: danach neu beginnen
    if (!on) { if (mine) rig.release(); return; }
    if (hb) { if (mine) rig.tx.lastBeat = Date.now(); return; }
    if (mine) return;
    if (rig.tx && !rig.cwDone()) { this.st.send(l, { t: 'pttNo' }); throw new Error('Es wird bereits gesendet'); }
    if (rig.txBlock === l.user.name) rig.txBlock = '';
    if (audio && rig.rade.on_) { this.st.send(l, { t: 'pttNo' }); throw new Error('Ton aus dem Logprogramm ist in RADE nicht möglich'); }
    if (!rig.key(l, 'voice')) return this.st.send(l, { t: 'pttNo' });
    rig.tx.link = l; rig.tx.la = audio; if (audio) return;
    // In SSB/AM/FM kommt der Ton vom Mikrofon im Browser: von der Sitzung, die zuhört, sonst von der zuletzt geöffneten
    if (rig.rade.on_ || PHONE.test(modeOut((r => r ? r.mode : '')(rig.txSlice())))) {
      const c = rig.clients().filter(x => x.user.name === l.user.name && x.ws.readyState === 1), x = c.filter(y => y.audio).pop() || c.pop();
      if (x) { rig.tx.mic = x; this.st.send(x, { t: 'mic', on: true }); }
    }
  }

  // ----- UDP-Logging: ein Paket je neuem QSO, fertig verpackt; gesendet wird es von Link auf dem PC des Benutzers -----
  qso(name, rec, prof) { const m = [...this.links].filter(l => l.user.name === name); if (!m.length) return; const p = { t: 'qso', call: rec.call, n1mm: n1mm(rec, prof), wsjtx: wsjtx(rec, prof).map(b => b.toString('base64')) }; for (const l of m) this.st.send(l, p); }
}

// ----- N1MM Logger+: contactinfo -----
const esc = (s) => String(s == null ? '' : s).replace(/[\x00-\x1f]/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const MHZ = { '160m': '1.8', '80m': '3.5', '60m': '5', '40m': '7', '30m': '10', '20m': '14', '17m': '18', '15m': '21', '12m': '24', '10m': '28', '6m': '50', '4m': '70', '2m': '144', '70cm': '420', '23cm': '1240' };
const when = (q) => { const d = String(q.date || '').padEnd(8, '0'), t = String(q.time || '').padEnd(6, '0'); return { d, t, iso: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)} ${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}` }; };
function n1mm(q, prof) {
  const w = when(q), f = Math.round((q.freq || 0) / 10), id = crypto.createHash('md5').update(String(q.id || q.call + w.iso)).digest('hex');
  const v = { app: 'ML-Remote', contestname: 'DX', contestnr: 0, timestamp: w.iso, mycall: q.station || prof.call, band: MHZ[q.band] || '', rxfreq: f, txfreq: f, operator: q.operator || prof.call, mode: q.mode, call: q.call,
    countryprefix: '', wpxprefix: '', stationprefix: q.station || prof.call, continent: q.cont || '', snt: q.rstS, sntnr: /^\d+$/.test(q.stx) ? +q.stx : 0, rcv: q.rstR, rcvnr: /^\d+$/.test(q.srx) ? +q.srx : 0,
    gridsquare: q.grid, exchange1: q.srx, section: '', comment: q.comment, qth: q.qth, name: q.name, power: '', misctext: '', zone: 0, prec: '', ck: 0, ismultiplier1: 0, ismultiplier2: 0, ismultiplier3: 0, points: 0,
    radionr: 1, run1run2: 1, RoverLocation: '', RadioInterfaced: 1, NetworkedCompNr: 0, IsOriginal: 'True', NetBiosName: 'ML-REMOTE', IsRunQSO: 0, StationName: 'ML-REMOTE', ID: id, IsClaimedQso: 1, oldtimestamp: w.iso, oldcall: q.call, SentExchange: q.stx };
  return '<?xml version="1.0" encoding="utf-8"?>\r\n<contactinfo>\r\n' + Object.entries(v).map(([k, x]) => `\t<${k}>${esc(x)}</${k}>\r\n`).join('') + '</contactinfo>';
}
// ----- WSJT-X: QSO Logged (5) und Logged ADIF (12), Schema 2 -----
function wsjtx(q, prof) {
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; }, s = (x) => { const b = Buffer.from(String(x == null ? '' : x), 'utf8'); return Buffer.concat([u32(b.length), b]); };
  const w = when(q), ms = Date.UTC(+w.d.slice(0, 4), +w.d.slice(4, 6) - 1, +w.d.slice(6, 8)), t = ((+w.t.slice(0, 2) * 60 + +w.t.slice(2, 4)) * 60 + +w.t.slice(4, 6)) * 1000;
  const dt = Buffer.alloc(13); dt.writeBigInt64BE(BigInt(Math.floor(ms / 86400000) + 2440588)); dt.writeUInt32BE(t, 8); dt[12] = 1;
  const hd = (type) => [u32(0xadbccbda), u32(2), u32(type), s('ML-Remote')], fr = Buffer.alloc(8); fr.writeBigUInt64BE(BigInt(Math.round(q.freq || 0)));
  const my = q.station || prof.call || '';
  return [Buffer.concat([...hd(5), dt, s(q.call), s(q.grid), fr, s(q.mode), s(q.rstS), s(q.rstR), s(''), s(q.comment), s(q.name), dt, s(q.operator), s(my), s(q.myGrid), s(q.stx), s(q.srx)]),
    Buffer.concat([...hd(12), s('\n<adif_ver:5>3.1.0\n<programid:9>ML-Remote\n<EOH>\n' + adifRecord(q, my))])];
}
module.exports = { LinkHub, modeOut, modeIn, n1mm, wsjtx };
