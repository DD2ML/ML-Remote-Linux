'use strict';
// Flex-Emulation – übernommen aus ML-Control (FlexEmu.cs, FlexEmu.Gui.cs, FlexEmu.Tx.cs):
//  • Discovery: VITA-49-Broadcast auf UDP 4992
//  • API: TCP 4992, "V…"/"H…" beim Verbinden, Befehle "C<n>|…", Antworten "R<n>|<code>|…", Status "S<h>|…"
//  • Zubehör (Power Genius XL): Slice 0 (bei SPLIT Slice 1 als TX), Senden als Interlock-Zustand
//  • Bedien-Clients (Maestro, AetherSDR, SmartSDR) – nur mit io.gui (K3S):
//      "client gui" macht den Client zum Besitzer von Slice 0/1 (VFO A/B), Panadapter 0x40000000 und Wasserfall 0x42000000;
//      Panadapter/Wasserfall aus dem SDR-Stick, Messwerte aus dem Radio, RX-Audio (Opus 24 kHz stereo, 10 ms oder float32);
//      Befehle werden in CAT-Befehle übersetzt; Senden: xmit → PTT, Mikrofon-Audio → Soundkarte, transmit tune → TUNE;
//      CW: Taste/Paddle (cw key/ptt, netcw) und CWX über den WinKeyer.
//    Sicherungen wie ML-Control: nur der Bedien-Client sendet, Rückfall auf Empfang bei Trennung/3 s ohne Ping/max. Sendezeit,
//    Taste nach 5 s gedrückt automatisch los.
const net = require('net');
const dgram = require('dgram');
const os = require('os');
const EventEmitter = require('events');
const { Decimator, Interpolator } = require('./dsp');

const GUI_HANDLE = 0x2C3D4E5F;
const WK_LAG = 50;   // ms Vorsprung der PTT vor der Tastung über den WinKeyer
const FALLBACK_VERSION = '4.3.19.0';
const PAN_ID = 0x40000000, WF_ID = 0x42000000, METER_STREAM = 0x00000700;
const OUI = 0x00001C2D, ICC = 0x534C;
const PCC_FFT = 0x8003, PCC_WF = 0x8004, PCC_METER = 0x8002, PCC_OPUS = 0x8005, PCC_IFAUDIO = 0x03E3;
const validSerial = (s) => /^\d{4}-\d{4}-\d{4}-\d{4}$/.test(s || '');
const makeSerial = (model) => { const m = String(model || '').match(/\d{4}/); return '2450-1213-' + (m ? m[0] : '6600') + '-0301'; };
const F = (hz) => (hz / 1e6).toFixed(6);
const H8 = (n) => (n >>> 0).toString(16).toUpperCase().padStart(8, '0');
// Betriebsarten von ML-Remote → Flex
const MODES = { LSB: 'LSB', USB: 'USB', CW: 'CW', 'CW-R': 'CW', DATA: 'DIGU', 'DATA-R': 'DIGL', 'PKT-U': 'DIGU', 'PKT-L': 'DIGL', 'PKT-FM': 'FM', 'RTTY-L': 'RTTY', 'RTTY-U': 'RTTY', RTTY: 'RTTY', 'RTTY-R': 'RTTY', AM: 'AM', FM: 'FM', 'FM-N': 'NFM' };
// Flex → ML-Remote (K3), wie ML-Control SliceSet "mode"
const MODE_IN = { LSB: 'LSB', USB: 'USB', CW: 'CW', FM: 'FM', NFM: 'FM', DFM: 'FM', AM: 'AM', SAM: 'AM', DIGU: 'DATA', RTTY: 'DATA', FDV: 'DATA', DIGL: 'DATA-R' };
const BANDS = ['160', '80', '60', '40', '30', '20', '17', '15', '12', '10', '6'];
const BAND_LO = [1800000, 3500000, 5250000, 7000000, 10100000, 14000000, 18068000, 21000000, 24890000, 28000000, 50000000];
// Messwerte: Kennung, Quelle, Nummer, Name, Einheit, min, max, Beschreibung, Rate.
// Quelle, Nummer, Bereich und Reihenfolge der Felder wie beim echten Flex (Metering protocol, smartsdr-api-docs)
const METERS = [
  [1, 'SLC', 0, 'LEVEL', 'dBm', -150, 20, 'Signal strength of signals in the filter passband', 10], [2, 'TX-', 1, 'FWDPWR', 'dBm', 0, 53, 'RF Power Forward', 20],
  [3, 'TX-', 2, 'REFPWR', 'dBm', 0, 53, 'RF Power Reflected', 20], [4, 'TX-', 3, 'SWR', 'SWR', 1, 999, 'RF SWR', 20],
  [5, 'TX-', 8, 'ALC', 'dBFS', -150, 20, 'Signal strength of signals after the ALC', 10], [6, 'COD-', 1, 'MICPEAK', 'dBFS', -150, 20, 'Signal strength of MIC output in CODEC', 40],
  [7, 'COD-', 2, 'MIC', 'dBFS', -150, 20, 'Average signal strength of MIC output in CODEC', 20], [8, 'TX-', 8, 'COMPPEAK', 'dBFS', -150, 20, 'Signal strength of signals after the CLIPPER (Compression)', 20],
  [9, 'TX-', 4, 'PATEMP', 'degC', 0, 100, 'PA Temperature', 0], [10, 'RAD', 208, '+13.8A', 'Volts', 10.5, 15, 'Main radio input voltage before fuse', 0]];
const AMP_UNITS = { DBM: 'dBm', DB: 'dB', AMPS: 'Amps', VOLTS: 'Volts', TEMP_C: 'degC', TEMP_F: 'degF', WATTS: 'Watts', RPM: 'RPM' };
const meterDef = (m) => [`src=${m[1]}`, `num=${m[2]}`, `nam=${m[3]}`, `low=${m[5].toFixed(1)}`, `hi=${m[6].toFixed(1)}`, `desc=${m[7]}`, `unit=${m[4]}`, `fps=${m[8]}`].map(kv => `${m[0]}.${kv}#`).join('');

function localIPv4() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) if (!name.startsWith('zt')) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a);
  return out;
}
const hr = () => Number(process.hrtime.bigint() / 1000n) / 1000; // ms

class FlexEmu extends EventEmitter {
  // src(): { freqA, freqB, split, mode, tx, rfPower, maxPower, ant, rxAnt, bw }
  // io (nur K3S, Bedien-Clients): siehe Rig.emuIo()
  constructor(opts, src, versionFn, io) {
    super();
    this.o = opts; this.src = src; this.versionFn = versionFn || (() => '');
    this.io = io || null;
    this.nick = String(opts.name || 'ML-Remote').replace(/\s+/g, '_').slice(0, 30);
    this.model = opts.model || 'FLEX-6600';
    this.serial = validSerial(opts.serial) ? opts.serial : makeSerial(this.model);
    this.call = String(opts.call || '').replace(/\s+/g, '') || 'NOCALL';
    this.clients = new Set(); this.amps = new Map(); this.nextAmp = 0x40000001; this.nextMeterId = 49; this.ampMeters = new Map(); this.nextIl = 1;
    this.running = false; this.error = ''; this.pkt = 0;
    // Bedien-Client-Zustand (ML-Control FlexEmu.Gui)
    this.xPixels = 1024; this.yPixels = 700; this.panFps = 25; this.wfLineMs = 100;
    this.minDbm = -140; this.maxDbm = -40;
    this.wfColorGain = 50; this.wfBlack = 15; this.wfGradient = 1; this.wfAutoBlack = true;
    this.panCenter = 0; this.panLastVfo = 0; this.clientTuneHz = 0; this.span = Math.max(5000, +opts.panSpan || 100000);
    this.lastPanCenter = 0; this.lastPanSpan = 0;
    this.slice1Open = false; this.activeSlice = 0; this.panRfGain = 0;
    this.tunePower = 10; this.tuneOn = false; this.tunePrevPower = -1; this.tuneStart = 0;
    this.audioLevel = 50; this.cwxIndex = 0;
    this.seqByStream = new Map(); this.fftFrame = 0; this.wfTimecode = 0; this.audioSamples = 0; this.wfBlackAvg = 0;
    this.micLevel = 50; this.micFlags = { boost: 0, bias: 0, acc: 0 }; this.micTx = null;   // Mikrofon des Bedien-Clients
    this.xmitClient = null; this.micPeakDb = -150; this.micAvgDb = -150; this.micSeen = 0;
    this.cwQueue = []; this.cwSeen = new Set(); this.cwSeenOrder = []; this.cwBase = null; this.cwLastT = -1; this.cwLastArrival = 0;
    this.cwKeyDown = false; this.cwPttOn = false; this.cwPttOwner = null; this.cwDownSince = 0; this.cwOwner = null; this.cwAuto = false; this.cwLastUp = 0; this.cwSendAt = 0;
    this.cwText = new (require('./cwdecode').PaddleText)(() => (this.src().gui || {}).wpm, (z) => this.cwLetter(z));
    this.cwDelay = Math.max(0, Math.min(500, +opts.cwDelay || 50));
  }
  log(m) { this.emit('log', m); }
  version() { const v = String(this.o.version || 'auto'); return /^auto$/i.test(v) || !v ? (this.versionFn() || FALLBACK_VERSION) : v; }
  pickIp() {
    const want = String(this.o.ip || '').trim(); const all = localIPv4();
    if (want) { const a = all.find(x => x.address === want); return { address: want, netmask: a ? a.netmask : '255.255.255.0', fixed: true }; }
    const a = all[0] || { address: '127.0.0.1', netmask: '255.0.0.0' };
    return { address: a.address, netmask: a.netmask, fixed: false };
  }
  status() { const o = this.owner(); return { running: this.running, error: this.error, ip: this.ip ? this.ip.address : '', clients: [...this.clients].map(c => (c.program ? c.program + '@' : '') + c.name), gui: o ? (o.program || 'Client') + '@' + o.name : '', serial: this.serial, nick: this.nick }; }
  changed() { this.emit('status', this.status()); }

  // ---------- Bedien-Client (Besitzer) ----------
  owner() { let o = null; for (const c of this.clients) if (c.isGui) o = c; return o; }
  ownerHandle() { const o = this.owner(); return o ? o.handle : GUI_HANDLE; }
  ownerH() { return '0x' + H8(this.ownerHandle()); }

  start() {
    this.stop();
    this.ip = this.pickIp();
    const srv = net.createServer((s) => this.onConn(s));
    srv.on('error', (e) => {
      this.error = `TCP 4992 auf ${this.ip.fixed ? this.ip.address : 'allen Adressen'} belegt – läuft ML-Control oder SmartSDR mit derselben Adresse? Jede Emulation braucht eine eigene IP: ${e.message}`;
      this.log('Flex-Emulation: ' + this.error); this.running = false; this.stopTimers(); this.changed();
    });
    srv.listen(4992, this.ip.fixed ? this.ip.address : '0.0.0.0', () => {
      this.running = true; this.error = ''; this.changed();
      this.log(`Flex-Emulation gestartet: ${this.model} „${this.nick}“ S/N ${this.serial} auf ${this.ip.address}, Version ${this.version()}` + (this.io ? ' – mit Bedien-Clients (Maestro/AetherSDR)' : ''));
    });
    this.srv = srv;
    const u = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    u.on('error', (e) => this.log('Flex-Emulation UDP: ' + e.message));
    u.bind(0, this.ip.address, () => { try { u.setBroadcast(true); } catch {} });
    this.udp = u;
    this.bcastT = setInterval(() => this.broadcast(), 1000);
    this.pushT = setInterval(() => this.push(), 20);
    if (this.io) this.startGui();
  }
  stopTimers() { clearInterval(this.bcastT); clearInterval(this.pushT); clearInterval(this.streamT); clearInterval(this.txT); clearTimeout(this.cwT); }
  stop() {
    if (this.io) this.stopGui();
    this.stopTimers();
    try { this.srv && this.srv.close(); } catch {}
    try { this.udp && this.udp.close(); } catch {}
    for (const c of this.clients) { try { c.sock.destroy(); } catch {} }
    this.clients.clear(); this.srv = null; this.udp = null;
    if (this.running) { this.running = false; this.log('Flex-Emulation beendet'); }
    this.changed();
  }

  // ---------- Discovery ----------
  discoveryPacket() {
    const n = this.clients.size, ip = this.ip.address;
    const payload = `discovery_protocol_version=3.0.0.2 model=${this.model} serial=${this.serial} version=${this.version()} nickname=${this.nick} callsign=${this.call} ip=${ip} port=4992 status=Available` +
      ` inuse_ip= inuse_host= max_licensed_version=v4 radio_license_id=00-1C-2D-00-00-00 requires_additional_license=0 fpc_mac= wan_connected=0 licensed_clients=2 available_clients=${Math.max(0, 2 - n)}` +
      ` max_panadapters=4 available_panadapters=4 max_slices=4 available_slices=4 gui_client_ips=${ip} gui_client_hosts=ML-Remote gui_client_programs=SmartSDR-Win gui_client_stations=${this.nick} gui_client_handles=0x${H8(GUI_HANDLE)}` +
      ' min_software_version=3.0.0.0 turf_region=EU';
    const pb = Buffer.from(payload, 'ascii'); const padded = (pb.length + 3) & ~3;
    const pkt = Buffer.alloc(28 + padded); const words = pkt.length / 4;
    const hdr = ((3 << 28) | (1 << 27) | (3 << 22) | (1 << 20) | ((this.pkt++ & 15) << 16) | words) >>> 0;
    pkt.writeUInt32BE(hdr, 0); pkt.writeUInt32BE(0x00000800, 4); pkt.writeUInt32BE(OUI, 8); pkt.writeUInt32BE(0x534CFFFF, 12);
    pb.copy(pkt, 28);
    return pkt;
  }
  broadcast() {
    if (!this.running || !this.udp) return;
    const pkt = this.discoveryPacket();
    const a = this.ip.address.split('.').map(Number), m = (this.ip.netmask || '255.255.255.0').split('.').map(Number);
    const bc = a.map((x, i) => (x | (~m[i] & 255)) & 255).join('.');
    for (const dst of new Set([bc, '255.255.255.255'])) { try { this.udp.send(pkt, 4992, dst); } catch {} }
  }

  // ---------- API ----------
  onConn(sock) {
    sock.setNoDelay(true);
    const ipAddr = sock.remoteAddress.replace(/^::ffff:/, '');
    const c = { sock, name: ipAddr, ip: ipAddr, handle: (0x10000000 + Math.floor(Math.random() * 0x6fffffff)) >>> 0, subs: new Set(), program: '', station: '', uuid: '', buf: '',
      isGui: false, udpPort: 0, rxStream: 0, txStream: 0, rxOpus: true, netcwStream: 0, lastSeen: Date.now(), micDec: null };
    this.clients.add(c); this.changed();
    this.log(`Flex-Emulation: verbunden ${c.name}`);
    this.send(c, 'V1.4.0.0'); this.send(c, 'H' + H8(c.handle));
    this.status1(c, this.guiClientStatus());
    sock.on('data', (d) => {
      c.buf += d.toString('latin1'); let i;
      while ((i = c.buf.search(/[\r\n]/)) >= 0) { const l = c.buf.slice(0, i).trim(); c.buf = c.buf.slice(i + 1); if (l) { c.lastSeen = Date.now(); this.handle(c, l); } }
      if (c.buf.length > 8192) c.buf = '';
    });
    const gone = () => {
      if (!this.clients.delete(c)) return;
      this.log(`Flex-Emulation: getrennt ${c.name}${c.program ? ' (' + c.program + ')' : ''}`);
      if (this.io) { this.txStopAll(c, 'Client getrennt'); this.guiClientGone(c); }
      if (this.io && c.ampHandle) this.ampGone(c.ampHandle);
      this.changed();
    };
    sock.on('close', gone); sock.on('error', gone);
  }
  send(c, line) { try { c.sock.write(line + '\n'); } catch {} }
  status1(c, body) { this.send(c, 'S' + H8(this.ownerHandle()) + '|' + body); }
  bcastStatus(topic, body) { for (const c of this.clients) if (c.subs.has(topic + ' all') || c.subs.has(topic)) this.status1(c, body); }
  // Bedien-Clients bekommen Statusmeldungen ihrer Objekte immer, andere (PGXL) nur bei Abo (ML-Control BroadcastAll)
  wants(c, topic) {
    const sub = c.subs.has(topic + ' all') || c.subs.has(topic) || (topic === 'pan' && c.subs.has('display all'));
    return sub || (c.isGui && (topic === 'slice' || topic === 'pan'));
  }
  bcastAll(topic, body) { for (const c of this.clients) if (this.wants(c, topic)) this.status1(c, body); }

  handle(c, line) {
    if (!/^c/i.test(line)) return;
    const bar = line.indexOf('|'); if (bar < 0) return;
    let seq = line.slice(1, bar); if (/^d/i.test(seq)) seq = seq.slice(1);
    const cmd = line.slice(bar + 1).trim(), low = cmd.toLowerCase();
    const r = { resp: '', code: 0 }; const after = [];
    if (this.io && this.handleGui(c, cmd, low, r, after)) { /* behandelt */ }
    else if (low.startsWith('sub ')) {
      const topic = low.slice(4).trim(); c.subs.add(topic); const t0 = topic.split(' ')[0];
      if (t0 === 'slice') after.push(...this.sliceStatus());
      else if (t0 === 'interlock') after.push(this.interlock());
      else if (t0 === 'radio') after.push(this.radioStatus());
      else if (t0 === 'tx' || t0 === 'transmit') after.push(this.transmit(), this.interlock());
      else if (t0 === 'client') after.push(...this.clientStatuses());
      else if (this.io && (t0 === 'pan' || t0 === 'display')) after.push(...this.panStatuses());
      else if (this.io && t0 === 'meter') after.push(this.meterDefs());
      else if (this.io && (t0 === 'audio_stream' || t0 === 'stream')) after.push(...this.streamStatuses());
      else if (t0 === 'amplifier' || t0 === 'amp') for (const a of this.amps.values()) after.push(a);
    } else if (low.startsWith('unsub ')) c.subs.delete(low.slice(6).trim());
    else if (low.startsWith('client program ')) { c.program = cmd.slice(15).trim(); this.changed(); }
    else if (low === 'info') r.resp = `model="${this.model}",chassis_serial="${this.serial}",name="${this.nick}",callsign="${this.call}",gps="Not Present",atu_present=0,num_scu=2,num_slice=4,num_tx=1,software_ver=${this.version()},ip=${this.ip.address},region="EU",options="None"`;
    else if (low === 'version') r.resp = `SmartSDR-MB=${this.version()}#PSoC-MBTRX=3.10.8#PSoC-MBPA100=2.0.17#FPGA-MB=3.10.0.0`;
    else if (low === 'ant list') r.resp = 'ANT1,ANT2,RX_A,RX_B,XVTA,XVTB';
    else if (low === 'slice list') r.resp = this.src().split || this.slice1Open ? '0 1' : '0';
    else if (/^(amplifier|amp) create/.test(low)) {
      const h = H8(this.nextAmp++);
      const rest = cmd.slice(cmd.toLowerCase().indexOf('create') + 6).trim();
      this.amps.set(h, `amplifier 0x${h} ${rest} state=IDLE`); c.ampHandle = h; r.resp = h; after.push('__amp:' + h);
      this.log(`Flex-Emulation: Endstufe angemeldet (${rest})`); this.emit('amp', rest);
    } else if (/^(amplifier|amp) set/.test(low)) {
      const p = cmd.split(/\s+/);
      if (p.length >= 3) {
        const h = p[2].replace(/^0x/i, '').toUpperCase().padStart(8, '0'); const kv = new Map();
        for (const t of (this.amps.get(h) || '').split(' ')) { const e = t.indexOf('='); if (e > 0) kv.set(t.slice(0, e), t.slice(e + 1)); }
        for (const t of p.slice(3)) { const e = t.indexOf('='); if (e > 0) kv.set(t.slice(0, e), t.slice(e + 1)); }
        this.amps.set(h, `amplifier 0x${h}` + [...[...kv.entries()].sort()].map(([k, v]) => ` ${k}=${v}`).join('')); after.push('__amp:' + h);
      }
    } else if (low.startsWith('meter create')) r.resp = String(this.ampMeterCreate(c, cmd));
    else if (low.startsWith('interlock create')) r.resp = String(this.nextIl++);
    else if (low === 'meter list') r.resp = '';
    this.send(c, `R${seq}|${r.code ? H8(r.code) : '0'}|${r.resp}`);
    for (const a of after) {
      if (a.startsWith('__amp:')) { const st = this.amps.get(a.slice(6)); if (st) { this.bcastStatus('amplifier', st); if (!c.subs.has('amplifier all')) this.status1(c, st); } }
      else this.status1(c, a);
    }
  }

  // ---------- Statusinhalte aus dem Radio ----------
  guiClientStatus() { return `client 0x${H8(GUI_HANDLE)} connected local_ptt=1 client_id=00000000-0000-0000-0000-00002C3D4E5F program=SmartSDR-Win station=${this.nick}`; }
  sliceLine(idx, hz, md, active, tx) {
    const s = this.src(), mode = MODES[md] || 'USB', bw = Math.max(50, s.bw || 2400);
    const lo = mode === 'CW' || mode === 'AM' || mode === 'FM' ? -Math.round(bw / 2) : (mode === 'LSB' || mode === 'DIGL') ? -(bw + 100) : 100;
    const hi = mode === 'CW' || mode === 'AM' || mode === 'FM' ? Math.round(bw / 2) : (mode === 'LSB' || mode === 'DIGL') ? -100 : bw + 100;
    const rxant = s.rxAnt ? 'RX_A' : (s.ant || 'ANT1'), txant = s.ant || 'ANT1';
    const g = s.gui || {};
    return `slice ${idx} in_use=1 sample_rate=24000 RF_frequency=${F(hz)} client_handle=${this.ownerH()} index_letter=${idx ? 'B' : 'A'}` +
      ` rit_on=${idx === 0 && g.ritOn ? 1 : 0} rit_freq=${idx === 0 ? (g.ritOffset || 0) : 0} xit_on=${idx === 0 && g.xitOn ? 1 : 0} xit_freq=${idx === 0 ? (g.ritOffset || 0) : 0}` +
      ` rxant=${rxant} mode=${mode} wide=0 filter_lo=${lo} filter_hi=${hi} step=10 step_list=1,10,50,100,500,1000,2000,3000 agc_mode=med agc_threshold=65 agc_off_level=10` +
      ` pan=0x40000000 txant=${txant} loopa=0 loopb=0 qsk=0 dax=0 dax_clients=0 lock=0 tx=${tx ? 1 : 0} active=${active ? 1 : 0}` +
      ` audio_level=${this.audioLevel} audio_pan=50 audio_mute=0 record=0 play=disabled record_time=0.0 nb=${g.nb ? 1 : 0} nr=${g.nr ? 1 : 0} anf=${g.notch ? 1 : 0} ant_list=ANT1,ANT2,RX_A,RX_B,XVTA,XVTB tx_ant_list=ANT1,ANT2,XVTA,XVTB` +
      ' mode_list=LSB,USB,AM,CW,DIGL,DIGU,SAM,FM,NFM,DFM,RTTY diversity=0 diversity_parent=0 diversity_child=0 diversity_index=0 detached=0';
  }
  sliceStatus() {
    const s = this.src(); const b = s.split || this.slice1Open;
    if (!b) this.activeSlice = 0;
    const l = [this.sliceLine(0, s.freqA, s.mode, this.activeSlice === 0, !s.split)];
    l.push(b ? this.sliceLine(1, s.freqB > 0 ? s.freqB : s.freqA, s.mode, this.activeSlice === 1, s.split) : 'slice 1 in_use=0');
    return l;
  }
  interlock(state) {
    state = state || (this.src().tx ? 'TRANSMITTING' : 'READY'); const tx = state !== 'READY';
    return 'interlock acc_txreq_enable=0 rca_txreq_enable=0 acc_tx_enabled=1 tx1_enabled=1 tx2_enabled=1 tx3_enabled=1 tx_delay=0 acc_tx_delay=0 tx1_delay=0 tx2_delay=0 tx3_delay=0' +
      ` acc_txreq_polarity=0 rca_txreq_polarity=0 timeout=0 state=${state} tx_allowed=1 source=${tx ? 'SW' : ''} reason= tx_client_handle=${tx ? this.ownerH() : '0x00000000'} amplifier=`;
  }
  transmit() {
    const s = this.src(), g = s.gui || {}, pct = Math.max(0, Math.min(100, Math.round((s.rfPower || 0) * 100 / Math.max(1, s.maxPower || 100))));
    return `transmit freq=${F(s.split && s.freqB > 0 ? s.freqB : s.freqA)} rfpower=${pct} tunepower=${this.tunePower} tune=${this.tuneOn ? 1 : 0} mox=${s.tx ? 1 : 0} max_power_level=100 hwalc_enabled=0 inhibit=0 met_in_rx=0 vox_enable=${g.vox ? 1 : 0}` +
      ` speech_processor_enable=${(g.cmp || 0) > 0 ? 1 : 0} speech_processor_level=${Math.max(0, g.cmp || 0)} mic_selection=PC mic_level=${this.micLevel} mic_boost=${this.micFlags.boost} mic_bias=${this.micFlags.bias} mic_acc=${this.micFlags.acc} mon=0 compander=0 dax=0 sb_monitor=0 cw_sync_cwx=1 break_in=${g.qsk ? 1 : 0}` +
      ` speed=${Math.max(5, g.wpm || 25)} pitch=${Math.max(300, g.pitch || 600)} tx_filter_low=100 tx_filter_high=2900 show_tx_in_waterfall=0`;
  }
  radioStatus() { const b = this.src().split || this.slice1Open; return `radio slices=${b ? 2 : 3} panadapters=${this.owner() ? 3 : 4} lineout_gain=50 lineout_mute=0 headphone_gain=50 headphone_mute=0 remote_on_enabled=0 nickname=${this.nick} callsign=${this.call} full_duplex_enabled=0 band_persistence_enabled=1 mf_enable=1 auto_save=1`; }

  // Änderungen verteilen (ML-Control PushLoop)
  push() {
    if (!this.running || !this.clients.size) return;
    const s = this.src(); if (!(s.freqA > 0)) return;
    const txChanged = s.tx !== this.lastTx;
    if (txChanged) {
      const was = this.lastTx; this.lastTx = s.tx;
      if (was !== undefined) { if (s.tx) this.bcastAll('interlock', this.interlock('PTT_REQUESTED')); this.bcastAll('interlock', this.interlock()); }
    }
    const sl = this.sliceStatus(), txt = sl.join('\n');
    // Wer gerade selbst dreht (slice tune), bekommt seine eigene Frequenz nicht zurück, sonst zittert die Anzeige. 500 ms nach dem letzten
    // Schritt kommt einmal der endgültige Stand. Andere Änderungen (Mode, Filter, Split …) und andere Clients: sofort.
    const now = Date.now(), noF = (x) => x.replace(/ (RF_frequency|freq)=\S+/g, ''), tr = this.transmit();
    const slNew = txt !== this.lastSlice || txChanged, trNew = tr !== this.lastTr || txChanged;
    const slAll = txChanged || noF(txt) !== noF(this.lastSlice || ''), trAll = txChanged || noF(tr) !== noF(this.lastTr || '');
    this.lastSlice = txt; this.lastTr = tr;
    for (const c of this.clients) {
      const busy = now < (c.tuneTill || 0);
      if (slNew || c.slDue) { if (busy && !slAll) c.slDue = true; else { c.slDue = false; if (this.wants(c, 'slice')) for (const l of sl) this.status1(c, l); } }
      if (trNew || c.trDue) { if (busy && !trAll) c.trDue = true; else { c.trDue = false; if (this.wants(c, 'tx')) this.status1(c, tr); if (this.wants(c, 'transmit')) this.status1(c, tr); } }
    }
  }

  // ===================================================================== Bedien-Clients (ML-Control FlexEmu.Gui)
  startGui() {
    // UDP 4991: Mikrofon-Audio und netcw vom Client
    const tu = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    tu.on('error', (e) => this.log('UDP 4991 (Senden vom Client) nicht verfügbar: ' + e.message));
    tu.on('message', (d, from) => this.txUdp(d, from));
    tu.bind(4991, this.ip.fixed ? this.ip.address : '0.0.0.0');
    this.txSock = tu;
    this.streamT = setInterval(() => this.streamTick(), 5);
    this.txT = setInterval(() => this.txTick(), 250);
    this.rxUp = new Interpolator(2); this.rxBuf = new Float32Array(0); this.micDown = new Decimator(2);
    this.unRx = this.io.onRxAudio((f12) => this.onRxAudio(f12));
    this.unSpec = this.io.onSpectrum((row, center, span) => { this.spec = { row, center, span }; });
  }
  stopGui() {
    this.txStopAll(null, 'Flex-Emulation beendet');
    try { this.txSock && this.txSock.close(); } catch {}
    this.txSock = null;
    if (this.unRx) { this.unRx(); this.unRx = null; }
    if (this.unSpec) { this.unSpec(); this.unSpec = null; }
    this.io.guiOwner(null);
  }

  handleGui(c, cmd, low, r, after) {
    const p = cmd.split(/\s+/).filter(Boolean);
    if (this.handleTx(c, cmd, low, p, r, after)) return true;
    const io = this.io;
    if (low.startsWith('client gui')) {
      c.isGui = true; c.uuid = p.length > 2 ? p[2] : require('crypto').randomUUID().toUpperCase();
      r.resp = c.uuid;
      this.log(`Bedien-Client: ${c.name} ${c.program} – übernimmt Slices und Panadapter`);
      io.guiOwner(`${c.program || 'Client'}@${c.name}`);
      this.bcastAll('client', this.clientLine(c));
      for (const l of this.sliceStatus()) this.bcastAll('slice', l);
      for (const l of this.panStatuses()) this.bcastAll('pan', l);
      this.changed();
      return true;
    }
    if (low.startsWith('client program ')) { c.program = cmd.slice(15).trim(); this.changed(); return true; }
    if (low.startsWith('client station ')) { c.station = cmd.slice(15).trim(); return true; }
    if (low.startsWith('client udpport ')) { const n = parseInt(p[2], 10); if (n > 0) { c.udpPort = n; this.log(`UDP-Port ${c.name}: ${n}`); } return true; }
    if (low === 'client ip') { r.resp = c.ip; return true; }
    if (low === 'mic list') { r.resp = 'MIC,BAL,LINE,ACC,PC'; return true; }
    // Mikrofonquelle: Ton kommt hier immer über das Netz (Quelle „PC“ im Flex-Protokoll, am Maestro M-MIC1/M-MIC2/M-LINE).
    // Erst wenn das Radio diese Quelle meldet, schickt der Client sein Mikrofon. Deshalb immer bestätigen.
    if (low.startsWith('mic ')) {
      const k = p[1].toLowerCase(), v = p[2] || ''; if (k in this.micFlags) this.micFlags[k] = v === '1' ? 1 : 0;
      this.log(`Mikrofon-Befehl von ${c.name}: ${cmd}`); after.push(this.transmit()); return true;
    }
    if (low.startsWith('display panafall create') || low.startsWith('panadapter create') || low.startsWith('display pan create')) {
      r.resp = low.startsWith('display pan create') ? '0x' + H8(PAN_ID) : 'pan=0x' + H8(PAN_ID);
      this.parsePanKv(p, 3); after.push(...this.panStatuses()); return true;
    }
    if (low.startsWith('display pan set ') || low.startsWith('display panafall set ')) {
      this.parsePanKv(p, 4);
      const g = this.panGeometry(); this.lastPanCenter = g.center; this.lastPanSpan = g.span;
      for (const l of this.panStatuses()) this.bcastAll('pan', l);
      return true;
    }
    if (low.startsWith('display waterfall set ')) {
      for (const t of p.slice(4)) {
        const e = t.indexOf('='); if (e <= 0) continue; const k = t.slice(0, e).toLowerCase(), v = t.slice(e + 1), n = parseInt(v, 10);
        if (k === 'line_duration' && !isNaN(n)) this.wfLineMs = Math.max(10, Math.min(1000, n));
        else if (k === 'color_gain' && !isNaN(n)) this.wfColorGain = n;
        else if (k === 'black_level' && !isNaN(n)) this.wfBlack = n;
        else if (k === 'auto_black') this.wfAutoBlack = v === '1';
        else if (k === 'gradient_index' && !isNaN(n)) this.wfGradient = n;
      }
      this.bcastAll('pan', this.waterfallLine()); return true;
    }
    if (low.startsWith('display pan rfgain_info')) { r.resp = '-8,32,8'; return true; }
    if (low.startsWith('display pan remove') || low.startsWith('display panafall remove')) return true;
    if (low.startsWith('slice create')) {
      if (this.slice1Open || this.src().split) { r.code = 0x50000003; r.resp = 'no more slices'; return true; }
      this.slice1Open = true; this.activeSlice = 1; r.resp = '1';
      this.log('Slice B (VFO B) geöffnet');
      for (const l of this.sliceStatus()) this.bcastAll('slice', l);
      return true;
    }
    if (low.startsWith('slice remove ') || low.startsWith('slice r ')) {
      if (p[2] === '1') { this.slice1Open = false; this.activeSlice = 0; if (this.src().split) io.cat('setSplit', false); this.bcastAll('slice', 'slice 1 in_use=0'); }
      return true;
    }
    if (low.startsWith('slice m ') || low.startsWith('slice move ')) {
      // Klick in Panadapter/Wasserfall: stimmt den VFO ab, der Ausschnitt bleibt
      const mhz = parseFloat(p[2]);
      if (mhz > 0.1) { const hz = Math.round(mhz * 1e6); if (this.activeSlice === 1 && (this.slice1Open || this.src().split)) io.cat('tuneB', hz); else { this.clientTuneHz = hz; io.cat('tune', hz); } }
      return true;
    }
    if (low.startsWith('slice tune ') || low.startsWith('slice t ')) {
      const idx = parseInt(p[2], 10), mhz = parseFloat(p[3]);
      if (!isNaN(idx) && mhz > 0.1) {
        const hz = Math.round(mhz * 1e6); c.tuneTill = Date.now() + 500;
        if (idx === 0) io.cat('tune', hz); else io.cat('tuneB', hz);
        if (idx === 0) { if (low.includes('autopan=1')) this.panCenter = hz; else this.clientTuneHz = hz; }
      }
      return true;
    }
    if (low.startsWith('slice set ') || low.startsWith('slice s ')) {
      const idx = parseInt(p[2], 10); if (isNaN(idx)) return true;
      for (const kv of p.slice(3)) this.sliceSet(idx, kv);
      return true;
    }
    if (low.startsWith('filt ') || low.startsWith('filter ')) {
      const lo = parseInt(p[2], 10), hi = parseInt(p[3], 10);
      if (!isNaN(lo) && !isNaN(hi)) io.cat('setFilterWidth', Math.abs(hi - lo));
      return true;
    }
    if (low.startsWith('transmit set ') || low.startsWith('transmit s ')) {
      for (const t of p.slice(2)) {
        const e = t.indexOf('='); if (e <= 0) continue; const k = t.slice(0, e).toLowerCase(), n = parseInt(t.slice(e + 1), 10); if (isNaN(n)) continue;
        switch (k) {
          case 'rfpower': io.cat('setPower', Math.max(0, Math.round(n * Math.max(1, this.src().maxPower || 100) / 100))); break;
          case 'tunepower': this.tunePower = n; break;
          case 'miclevel': case 'mic_level': this.micLevel = Math.max(0, Math.min(100, n)); break;   // Sprachverstärkung, nicht MIC GAIN am Radio
          case 'speech_processor_level': io.cat('setCmp', Math.max(0, Math.min(40, Math.round(n * 40 / 100)))); break;
          case 'vox_enable': io.cat('setVox', n !== 0); break;
          case 'speed': if (n >= 5) { io.cat('cwSpeed', Math.min(60, n)); io.cw.speed(Math.min(60, n)); } break;
        }
      }
      return true;
    }
    if (low.startsWith('stream create')) {
      if (low.includes('remote_audio_rx')) {
        c.rxStream = (0x04000008 + (c.handle & 0xF)) >>> 0; c.rxOpus = low.includes('compression=opus');
        r.resp = '0x' + H8(c.rxStream); after.push(this.rxStreamLine(c));
        this.log(`RX-Audio für ${c.ip}: ${c.rxOpus ? 'Opus' : 'unkomprimiert (float32)'}`);
      } else if (low.includes('remote_audio_tx')) {
        c.txStream = (0x84000000 + (c.handle & 0xF)) >>> 0;
        r.resp = '0x' + H8(c.txStream);
        after.push(`stream 0x${H8(c.txStream)} type=remote_audio_tx compression=OPUS client_handle=0x${H8(c.handle)} ip=${c.ip}`);
      } else { r.code = 0x50000016; r.resp = 'stream type not supported'; }
      return true;
    }
    if (low.startsWith('stream remove ')) {
      const id = parseInt(String(p[2] || '').replace(/^0x/i, ''), 16);
      if (!isNaN(id)) { if (id === c.rxStream) c.rxStream = 0; if (id === c.txStream) c.txStream = 0; after.push(`stream 0x${H8(id)} removed`); }
      return true;
    }
    if (low === 'meter list') { r.resp = this.meterDefs().slice(6); return true; }
    if (low.startsWith('cwx ')) { this.handleCwx(c, cmd, p, r, after); return true; }
    if (/^(radio set|radio filter_sharpness|profile |eq |apd |atu |cw |mixer |tnf |spot )/.test(low)) return true;   // angenommen, ohne Wirkung
    return false;
  }

  parsePanKv(p, from) {
    for (const t of p.slice(from)) {
      const e = t.indexOf('='); if (e <= 0) continue; const k = t.slice(0, e).toLowerCase(), v = t.slice(e + 1);
      const n = parseInt(v, 10), d = parseFloat(v);
      switch (k) {
        case 'x': case 'x_pixels': case 'xpixels': if (!isNaN(n)) this.xPixels = Math.max(50, Math.min(4096, n)); break;
        case 'y': case 'y_pixels': case 'ypixels': if (!isNaN(n)) this.yPixels = Math.max(50, Math.min(4096, n)); break;
        case 'fps': if (!isNaN(n)) this.panFps = Math.max(1, Math.min(30, n)); break;
        case 'min_dbm': if (!isNaN(d)) this.minDbm = Math.max(-180, d); break;
        case 'max_dbm': if (!isNaN(d)) this.maxDbm = Math.min(20, d); break;
        case 'center': if (d > 0.1) this.panCenter = Math.round(d * 1e6); break;   // Ziehen verschiebt nur den Ausschnitt
        case 'bandwidth': if (d > 0) this.span = Math.max(5000, Math.min(this.maxSpan(), Math.round(d * 1e6))); break;
        case 'rxant': this.io.cat('setRxAnt', v.toUpperCase().startsWith('RX')); break;
        case 'band': { const bn = BANDS.indexOf(v.trim()); if (bn >= 0) { this.io.cat('setBand', bn); this.log(`Band ${v} m → K3 BN${String(bn).padStart(2, '0')}`); } break; }
        case 'rfgain':
          // Panadapter-RF-Gain → Vorverstärker/Dämpfung (−8: ATT, 0: aus, ≥ 8: PRE)
          if (!isNaN(n)) {
            this.panRfGain = n;
            if (n < 0) { this.io.cat('setPreLevel', 0); this.io.cat('setAttLevel', 1); }
            else if (n === 0) { this.io.cat('setPreLevel', 0); this.io.cat('setAttLevel', 0); }
            else { this.io.cat('setAttLevel', 0); this.io.cat('setPreLevel', 1); }
          }
          break;
      }
    }
    if (this.minDbm >= this.maxDbm - 10) this.minDbm = this.maxDbm - 10;
  }
  sliceSet(idx, kv) {
    const e = kv.indexOf('='); if (e <= 0) return; const k = kv.slice(0, e).toLowerCase(), v = kv.slice(e + 1), n = parseInt(v, 10);
    const s = this.src(), g = s.gui || {}, io = this.io;
    switch (k) {
      case 'mode': { const m = MODE_IN[v.toUpperCase()]; if (m && m !== s.mode) io.cat('setMode', m); break; }
      case 'rxant': io.cat('setRxAnt', v.toUpperCase().startsWith('RX')); break;
      case 'txant': if (v.toUpperCase() === 'ANT2') io.cat('setAnt', 2); else if (v.toUpperCase() === 'ANT1') io.cat('setAnt', 1); break;
      case 'nb': io.cat('setNb', v === '1'); break;
      case 'nr': if ((v === '1') !== !!g.nr) io.cat('toggleNr'); break;
      case 'anf': if ((v === '1') !== !!g.notch) io.cat('toggleNotch'); break;
      case 'audio_level': if (!isNaN(n)) this.audioLevel = Math.max(0, Math.min(100, n)); break;   // Lautstärke des Remote-Audios
      case 'agc_mode': if (v === 'fast') io.cat('setAgcGt', 2); else if (v === 'slow' || v === 'med') io.cat('setAgcGt', 4); else if (v === 'off') io.cat('agcOffToggle'); break;
      case 'rit_on': io.cat('setRit', v === '1'); break;
      case 'xit_on': io.cat('setXit', v === '1'); break;
      case 'rit_freq': case 'xit_freq': if (!isNaN(n)) io.cat('setRitOffset', n); break;
      case 'tx': if (idx === 1 && v === '1') io.cat('setSplit', true); else if (idx === 0 && v === '1' && s.split) io.cat('setSplit', false); break;
      case 'active': if (v === '1' && (idx === 0 || this.slice1Open || s.split)) { this.activeSlice = idx === 1 ? 1 : 0; for (const l of this.sliceStatus()) this.bcastAll('slice', l); } break;
      case 'lock': io.cat('setLock', v === '1'); break;
    }
  }

  // ---------- CWX (Text-CW) über den WinKeyer ----------
  handleCwx(c, cmd, p, r, after) {
    const sub = (p[1] || '').toLowerCase(), io = this.io;
    if (sub === 'send') {
      const a = cmd.indexOf('"'), b = cmd.lastIndexOf('"');
      let text = a >= 0 && b > a ? cmd.slice(a + 1, b) : (p[2] || '');
      text = text.replace(/\u007f/g, ' ').replace(/\\u007f/g, ' ');
      const block = parseInt(p[p.length - 1], 10) || 0;
      const sent = io.cw.send(text);
      const first = this.cwxIndex; this.cwxIndex += text.length;
      r.resp = `${first},${block}`;   // FlexLib erwartet „<Index des ersten Zeichens>,<Block>“
      if (typeof sent === 'string') this.log('CWX abgelehnt: ' + sent);
      else if (sent) this.log(`CWX „${text}“ über ${io.cw.via ? io.cw.via() : 'WinKeyer'}`);
      else this.log('CWX: weder WinKeyer noch CW-Port eingestellt (Gerätedialog → Tastung → CW)');
      after.push(`cwx sent=${this.cwxIndex - 1}`);
    } else if (sub === 'wpm' && p.length > 2) {
      const w = parseInt(p[2], 10); if (!isNaN(w)) { io.cw.speed(w); io.cat('cwSpeed', w); after.push(`cwx wpm=${w}`); }
    } else if (sub === 'clear' || sub === 'erase') io.cw.stop();
    // „macro“: Makros verwaltet der Client selbst
  }

  // ---------- Statuszeilen ----------
  clientLine(c) {
    return `client 0x${H8(c.handle)} connected local_ptt=${c === this.owner() ? 1 : 0} client_id=${c.uuid} program=${c.program ? c.program.replace(/ /g, '_') : 'Client'} station=${c.station ? c.station.replace(/ /g, '_') : c.name}`;
  }
  clientStatuses() { const l = []; for (const c of this.clients) if (c.isGui) l.push(this.clientLine(c)); if (!l.length) l.push(this.guiClientStatus()); return l; }
  guiClientGone(c) {
    if (!c.isGui) return;
    c.isGui = false;
    this.log(`Bedien-Client getrennt: ${c.name}`);
    this.bcastAll('client', `client 0x${H8(c.handle)} disconnected forced=0 wan_validation_failed=0 duplicate_client_id=0`);
    this.slice1Open = false; this.activeSlice = 0;
    for (const l of this.sliceStatus()) this.bcastAll('slice', l);
    const o = this.owner(); this.io.guiOwner(o ? `${o.program || 'Client'}@${o.name}` : null);
  }
  maxSpan() { const rate = this.io.sdrRate ? this.io.sdrRate() : 0; return rate ? Math.round(rate * 4 / 5) : 1600000; }
  // Panadapter mit eigener Mitte/Spanne: die Mitte bleibt stehen, solange der VFO im Ausschnitt gedreht wird (ML-Control PanGeometry)
  panGeometry() {
    const span = Math.max(5000, Math.min(this.span, this.maxSpan()));
    const f = this.src().freqA; let c = this.panCenter;
    if (c <= 0 || (f !== this.panLastVfo && f !== this.clientTuneHz && Math.abs(f - c) > span * 0.45)) c = f;
    this.panLastVfo = f; this.panCenter = c;
    return { center: c, span };
  }
  bandName() { const f = this.src().freqA; for (let i = BAND_LO.length - 1; i >= 0; i--) if (f >= BAND_LO[i]) return BANDS[i]; return 'GEN'; }
  rxAntName() { const s = this.src(); return s.rxAnt ? 'RX_A' : s.ant === 'ANT2' ? 'ANT2' : 'ANT1'; }
  panRfGainNow() { const g = this.src().gui || {}; return g.att ? -8 : g.pre ? 8 : 0; }
  panLine() {
    const g = this.panGeometry();
    return `display pan 0x${H8(PAN_ID)} client_handle=${this.ownerH()} wide=0 x_pixels=${this.xPixels} y_pixels=${this.yPixels} center=${F(g.center)} bandwidth=${(g.span / 1e6).toFixed(6)}` +
      ` min_dbm=${this.minDbm.toFixed(2)} max_dbm=${this.maxDbm.toFixed(2)} fps=${this.panFps} average=0 weighted_average=0 rfgain=${this.panRfGainNow()} rxant=${this.rxAntName()} wnb=0 wnb_level=0 wnb_updating=0` +
      ` band_zoom=0 segment_zoom=0 daxiq_channel=0 waterfall=0x${H8(WF_ID)} min_bw=0.005000 max_bw=${(this.maxSpan() / 1e6).toFixed(6)}` +
      ` xvtr= pre= ant_list=ANT1,ANT2,RX_A loopa=0 loopb=0 band=${this.bandName()}`;
  }
  waterfallLine() {
    const g = this.panGeometry();
    return `display waterfall 0x${H8(WF_ID)} client_handle=${this.ownerH()} x_pixels=${this.xPixels} center=${F(g.center)} bandwidth=${(g.span / 1e6).toFixed(6)} band_zoom=0 segment_zoom=0` +
      ` line_duration=${this.wfLineMs} rfgain=0 rxant=${this.rxAntName()} wide=0 loopa=0 loopb=0 band=${this.bandName()} daxiq_channel=0 panadapter=0x${H8(PAN_ID)} color_gain=${this.wfColorGain}` +
      ` auto_black=${this.wfAutoBlack ? 1 : 0} black_level=${this.wfBlack} gradient_index=${this.wfGradient} xvtr=`;
  }
  rxStreamLine(c) { return `stream 0x${H8(c.rxStream)} type=remote_audio_rx compression=${c.rxOpus ? 'OPUS' : 'NONE'} client_handle=0x${H8(c.handle)} ip=${c.ip}`; }
  panStatuses() { return [this.panLine(), this.waterfallLine()]; }
  streamStatuses() {
    const l = [];
    for (const c of this.clients) {
      if (c.rxStream) l.push(this.rxStreamLine(c));
      if (c.txStream) l.push(`stream 0x${H8(c.txStream)} type=remote_audio_tx compression=OPUS client_handle=0x${H8(c.handle)} ip=${c.ip}`);
    }
    return l;
  }
  // Messwert der Endstufe anlegen (meter create name=FWD type=AMP min=30 max=63 units=DBM). Wie beim echten Radio sehen ihn
  // danach alle Bedien-Clients.
  ampMeterCreate(c, cmd) {
    const id = this.nextMeterId++, kv = {}; for (const t of cmd.split(/\s+/)) { const e = t.indexOf('='); if (e > 0) kv[t.slice(0, e).toLowerCase()] = t.slice(e + 1); }
    if (!this.io || !kv.name || String(kv.type || '').toUpperCase() !== 'AMP' || !c.ampHandle) return id;
    const name = kv.name.toUpperCase().replace(/[^A-Z0-9_+.\-]/g, '').slice(0, 16);
    for (const [i, m] of this.ampMeters) if (m.def[3] === name && m.def[2] === '0x' + c.ampHandle) { this.ampMeters.delete(i); this.bcastAll('meter', `meter ${i} removed`); }
    const def = [id, 'AMP', '0x' + c.ampHandle, name, AMP_UNITS[String(kv.units || '').toUpperCase()] || 'none', parseFloat(kv.min) || 0, parseFloat(kv.max) || 0, 'Amplifier ' + name, 0];
    this.ampMeters.set(id, { def, raw: null, at: 0 }); this.bcastAll('meter', 'meter ' + meterDef(def));
    return id;
  }
  // Endstufe getrennt: Eintrag und Messwerte entfernen, sonst zeigt der Bedien-Client nach einer Neuanmeldung die alte an
  ampGone(h) {
    for (const [i, m] of this.ampMeters) if (m.def[2] === '0x' + h) { this.ampMeters.delete(i); this.bcastAll('meter', `meter ${i} removed`); }
    if (this.amps.delete(h)) this.bcastStatus('amplifier', `amplifier 0x${h} removed`);
  }
  // Messwert-Paket der Endstufe (gleiches Format wie die des Radios)
  ampMeterPacket(d) {
    const end = Math.min(d.length, (d.readUInt16BE(2) || 0) * 4 || d.length), now = Date.now();
    for (let o = 28; o + 4 <= end; o += 4) { const m = this.ampMeters.get(d.readUInt16BE(o)); if (m) { m.raw = d.readInt16BE(o + 2); m.at = now; } }
  }
  // Werte für die Bedien-Clients: von der Endstufe selbst, sonst aus der direkten Verbindung (Port 9008)
  ampMeterValues(a) {
    const out = [], now = Date.now();
    for (const [id, m] of this.ampMeters) {
      if (m.raw !== null && now - m.at < 1000) { out.push([id, m.raw]); continue; }
      if (!a) continue;
      if (m.def[3] === 'FWD') out.push([id, (a.fwdW > 0 ? 10 * Math.log10(a.fwdW * 1000) : 0) * 128]);
      else if (m.def[3] === 'RL') { const s = a.swr > 1 ? a.swr : 1; out.push([id, (s > 1.002 ? Math.min(60, -20 * Math.log10((s - 1) / (s + 1))) : 60) * 128]); }   // Rückflussdämpfung in dB
    }
    return out;
  }
  meterDefs() {
    return 'meter ' + METERS.map(meterDef).join('') + [...this.ampMeters.values()].map(m => meterDef(m.def)).join('');
  }

  // ---------- Datenströme (VITA-49 per UDP an den Bedien-Client) ----------
  streamTick() {
    const o = this.owner();
    if (!o || o.udpPort <= 0 || !this.udp) return;
    const now = Date.now(), ep = { port: o.udpPort, address: o.ip };
    try {
      const g = this.panGeometry();
      if (g.center !== this.lastPanCenter || g.span !== this.lastPanSpan) {
        this.lastPanCenter = g.center; this.lastPanSpan = g.span;
        for (const l of this.panStatuses()) this.bcastAll('pan', l);
      }
      // SDR-Stick auf die Lage des Bedien-Clients stellen
      if (g.center !== this.sdrCenter || g.span !== this.sdrSpan) { this.sdrCenter = g.center; this.sdrSpan = g.span; this.io.setPanGeom(g.center, g.span); }
      if (now >= (this.nextFft || 0)) { this.nextFft = now + Math.floor(1000 / Math.max(1, this.panFps)); this.lastBins = this.buildBins(g); if (this.lastBins) this.sendFft(ep, this.lastBins); }
      if (now >= (this.nextWf || 0) && this.lastBins) { this.nextWf = now + Math.max(20, this.wfLineMs); this.sendWaterfall(ep, this.lastBins, g); }
      if (now >= (this.nextMeter || 0)) { this.nextMeter = now + 100; this.sendMeters(ep); }
      if (o.rxStream) this.sendAudio(ep, o.rxStream, o.rxOpus); else this.rxBuf = new Float32Array(0);
    } catch (e) { if (!this.streamErr) { this.streamErr = true; this.log('Flex-Emulation Datenstrom: ' + e.message); } }
  }
  // Ohne SDR: gleichmäßiges Grundrauschen, damit Slice, Frequenzmarke und Wasserfall normal erscheinen
  emptyBins() { const r = new Float32Array(this.xPixels); for (let i = 0; i < r.length; i++) r[i] = -127 + Math.random() * 2; return r; }
  // Spektrum in dBm auf x_pixels Punkte (Maximum je Punkt); null, solange der Stick noch nicht auf der neuen Lage ist
  buildBins(g) {
    if (!this.io.sdrActive()) return this.emptyBins();
    const sp = this.spec; if (!sp || !sp.row || !sp.row.length) return null;
    if (Math.abs(sp.span - g.span) > 1 || Math.abs(sp.center - g.center) > g.span / this.xPixels) return null;
    const n = this.xPixels, m = sp.row.length, r = new Float32Array(n);
    const specLo = sp.center - sp.span / 2, specHz = sp.span / m, lo = g.center - g.span / 2, pixHz = g.span / n;
    let floor = Infinity; for (let i = 0; i < m; i++) if (sp.row[i] < floor) floor = sp.row[i];
    for (let i = 0; i < n; i++) {
      const a = Math.floor((lo + i * pixHz - specLo) / specHz), b = Math.max(a + 1, Math.floor((lo + (i + 1) * pixHz - specLo) / specHz));
      let mx = -Infinity; for (let j = Math.max(0, a); j < b && j < m; j++) if (sp.row[j] > mx) mx = sp.row[j];
      r[i] = mx === -Infinity ? floor : mx;
    }
    return r;
  }
  vita(pcc, stream, payload, frac) {
    const total = 28 + payload.length, words = Math.ceil(total / 4), b = Buffer.alloc(words * 4);
    const seq = this.seqByStream.get(stream) || 0; this.seqByStream.set(stream, seq + 1);
    const ptype = pcc === PCC_IFAUDIO ? 1 : 3;   // Audio: IF-Daten mit Stream-ID, sonst Extension-Daten
    b.writeUInt32BE(((ptype << 28) | (1 << 27) | (3 << 22) | (1 << 20) | ((seq & 15) << 16) | words) >>> 0, 0);
    b.writeUInt32BE(stream >>> 0, 4); b.writeUInt32BE(OUI, 8); b.writeUInt32BE(((ICC << 16) | pcc) >>> 0, 12);
    b.writeUInt32BE(Math.floor(Date.now() / 1000) >>> 0, 16);
    b.writeBigUInt64BE(BigInt(frac || 0), 20);
    payload.copy(b, 28);
    // Opus in genauer Länge (wie ML-Control): Füllbytes am Ende verfälschen die Dekodierung
    return pcc === PCC_OPUS ? b.subarray(0, total) : b;
  }
  udpSend(buf, ep) { try { this.udp.send(buf, ep.port, ep.address); } catch {} }
  sendFft(ep, dbm) {
    const n = dbm.length, per = 680, rng = Math.max(1, this.maxDbm - this.minDbm); this.fftFrame = (this.fftFrame + 1) >>> 0;
    for (let start = 0; start < n; start += per) {
      const cnt = Math.min(per, n - start), pl = Buffer.alloc(12 + cnt * 2);
      pl.writeUInt16BE(start, 0); pl.writeUInt16BE(cnt, 2); pl.writeUInt16BE(2, 4); pl.writeUInt16BE(n, 6); pl.writeUInt32BE(this.fftFrame, 8);
      for (let i = 0; i < cnt; i++) { const y = (this.maxDbm - dbm[start + i]) / rng * (this.yPixels - 1); pl.writeUInt16BE(Math.max(0, Math.min(this.yPixels - 1, Math.round(y))), 12 + i * 2); }
      this.udpSend(this.vita(PCC_FFT, PAN_ID, pl), ep);
    }
  }
  sendWaterfall(ep, dbm, g) {
    const n = dbm.length, binHz = g.span / n, lowHz = g.center - g.span / 2, VF = 1048576;
    this.wfTimecode = (this.wfTimecode + 1) >>> 0;
    // Auto-Black: Rauschboden (unteres Quartil) im Rohformat, geglättet
    const srt = Float32Array.from(dbm).sort(); const nf = Math.max(0, Math.min(250, srt[n >> 2] + 220));
    this.wfBlackAvg = this.wfBlackAvg <= 0 ? nf : this.wfBlackAvg + (nf - this.wfBlackAvg) * 0.05;
    const autoBlack = Math.round(this.wfBlackAvg * 128);
    const vals = new Int16Array(n); for (let i = 0; i < n; i++) vals[i] = Math.round(Math.max(0, Math.min(250, dbm[i] + 220)) * 128);   // Rauschen ≈ 100 wie beim echten Radio
    const per = Math.floor((1460 - 28 - 36) / 2);
    for (let first = 0; first < n; first += per) {
      const w = Math.min(per, n - first), t = Buffer.alloc(36 + w * 2);
      t.writeBigInt64BE(BigInt(Math.round((lowHz + first * binHz) * VF)), 0); t.writeBigInt64BE(BigInt(Math.round(binHz * VF)), 8);
      t.writeUInt32BE(this.wfLineMs, 16); t.writeUInt16BE(w, 20); t.writeUInt16BE(1, 22); t.writeUInt32BE(this.wfTimecode, 24); t.writeUInt32BE(autoBlack, 28);
      t.writeUInt16BE(n, 32); t.writeUInt16BE(first, 34);
      for (let i = 0; i < w; i++) t.writeInt16BE(vals[first + i], 36 + i * 2);
      this.udpSend(this.vita(PCC_WF, WF_ID, t), ep);
    }
  }
  sendMeters(ep) {
    const s = this.src(), m = this.io.meters();
    const level = m.smeter ?? -127;
    const watts = s.tx ? (m.fwdW || 0) : 0, fwd = watts > 0.001 ? 10 * Math.log10(watts * 1000) : 0;
    const swr = s.tx && m.swr >= 1 ? m.swr : 1;
    const refl = watts > 0.001 ? 10 * Math.log10(watts * 1000 * ((swr - 1) / (swr + 1)) ** 2 + 1e-9) : 0;
    const alc = s.tx && m.alc != null ? -20 + (m.alc / 100 * 7) * 3 : -150;
    const vals = [[1, level * 128], [2, fwd * 128], [3, Math.max(0, refl) * 128], [4, swr * 128], [5, alc * 128], [6, this.micPeakDb * 128], [7, this.micAvgDb * 128], [9, 35 * 64], [10, 13.8 * 1024], ...this.ampMeterValues(m.amp)];
    const pl = Buffer.alloc(vals.length * 4);
    vals.forEach(([id, v], i) => { pl.writeUInt16BE(id, i * 4); pl.writeInt16BE(Math.max(-32768, Math.min(32767, Math.round(v))), i * 4 + 2); });
    this.udpSend(this.vita(PCC_METER, METER_STREAM, pl), ep);
  }
  // ---- RX-Audio: Soundkarte (12 kHz) → 24 kHz → Opus stereo 10 ms bzw. float32 stereo 5 ms
  onRxAudio(f12) {
    const o = this.owner(); if (!o || !o.rxStream) return;
    const up = this.rxUp.process(f12);
    const m = new Float32Array(this.rxBuf.length + up.length); m.set(this.rxBuf); m.set(up, this.rxBuf.length);
    this.rxBuf = m.length > 24000 ? m.subarray(m.length - 4800) : m;   // höchstens 200 ms vorhalten
  }
  audioGain() { const l = this.audioLevel / 50; return l * l; }   // 50 = unverändert, 100 = +12 dB, 0 = stumm
  sendAudio(ep, stream, opus) {
    const gain = this.audioGain(), frame = opus ? 240 : 120;
    while (this.rxBuf.length >= frame) {
      const f = this.rxBuf.subarray(0, frame); this.rxBuf = this.rxBuf.subarray(frame);
      if (opus) {
        if (!this.opusEnc) { try { const a = require('./native').nativeRequire('audify'); this.opusEnc = new a.OpusEncoder(24000, 2, 2049); try { this.opusEnc.bitrate = 64000; } catch {} } catch (e) { this.log('Opus: ' + e.message); return; } }
        const pcm = Buffer.alloc(frame * 4);
        for (let i = 0; i < frame; i++) { const v = Math.max(-32767, Math.min(32767, Math.round(f[i] * gain * 32767))); pcm.writeInt16LE(v, i * 4); pcm.writeInt16LE(v, i * 4 + 2); }
        const enc = this.opusEnc.encode(pcm, frame);
        this.audioSamples += frame;
        this.udpSend(this.vita(PCC_OPUS, stream, enc, this.audioSamples), ep);
      } else {
        const pl = Buffer.alloc(frame * 8);
        for (let i = 0; i < frame; i++) { const v = Math.max(-1, Math.min(1, f[i] * gain)); pl.writeFloatBE(v, i * 8); pl.writeFloatBE(v, i * 8 + 4); }
        this.audioSamples += frame;
        this.udpSend(this.vita(PCC_IFAUDIO, stream, pl, this.audioSamples), ep);
      }
    }
  }

  // ===================================================================== Senden (ML-Control FlexEmu.Tx)
  handleTx(c, cmd, low, p, r, after) {
    const io = this.io;
    if (low.startsWith('xmit ')) {
      const on = p[1] === '1';
      if (!on) { this.txRelease(c, 'xmit 0'); return true; }
      if (c !== this.owner()) { r.code = 0x50001000; r.resp = 'not the transmit client'; return true; }
      const why = io.ptt.press('voice');
      if (why) { r.code = 0x50001000; r.resp = 'transmit not available'; this.log('Senden abgelehnt: ' + why); return true; }
      if (this.xmitClient !== c) this.micTx = { t: Date.now(), n: 0, bad: 0, other: new Set(), peak: 0, said: false };
      this.xmitClient = c; this.log(`Senden EIN durch ${c.name}`);
      return true;
    }
    if (low.startsWith('transmit tune ') || low.startsWith('transmit t ')) {
      const on = p[2] === '1';
      if (on && c !== this.owner()) { r.code = 0x50001000; r.resp = 'not the transmit client'; return true; }
      this.setTune(on, on ? 'TUNE vom Client' : 'TUNE aus');
      return true;
    }
    if (low.startsWith('cw key ') || low.startsWith('cw ptt ')) { if (c === this.owner()) this.cwEvent(c, cmd); return true; }
    if (low.startsWith('cw wpm ') || low.startsWith('cw speed ')) {
      const w = parseInt(p[2], 10);
      if (w >= 5 && w <= 100) { io.cat('cwSpeed', Math.min(w, 60)); io.cw.speed(Math.min(w, 60)); after.push(this.transmit().replace(/speed=\d+/, 'speed=' + Math.min(w, 60))); }
      return true;
    }
    if (low.startsWith('cw break_in ')) { const on = p[2] === '1'; if (on !== !!(this.src().gui || {}).qsk) io.cat('sw', 'SWH10'); return true; }
    if (low.startsWith('stream create') && low.includes('netcw')) {
      c.netcwStream = (0x0B000003 + ((c.handle & 0xF) << 4)) >>> 0;
      r.resp = '0x' + H8(c.netcwStream);
      after.push(`stream 0x${H8(c.netcwStream)} type=netcw client_handle=0x${H8(c.handle)}`);
      return true;
    }
    return false;
  }
  txRelease(c, why) {
    const x = this.xmitClient;
    if (x && (!c || c === x)) { this.micReport(x, true); this.xmitClient = null; if (!(this.cwPttOn && this.cwPttOwner === x)) { this.io.ptt.release('voice', why); this.log(`Senden AUS (${why})`); } }
  }
  // Steht nach 1,5 s bzw. am Ende des Durchgangs im Log: kommt Mikrofonton vom Client an?
  micReport(c, end) {
    const m = this.micTx; if (!m || !/^(USB|LSB|AM|FM)/.test(this.src().mode || '')) return;
    if (m.n) { if (end) { this.log(`Mikrofon von ${c.name}: ${m.n} Pakete, Spitze ${m.peak > 0 ? Math.round(20 * Math.log10(m.peak)) : '−∞'} dB, automatisch ${this.io.micGainDb ? this.io.micGainDb() : 0} dB, Sprachverstärkung ${Math.round(this.micLevel / 5)} dB`); this.micTx = null; } return; }
    if (!m.said && (end || Date.now() - m.t > 1500)) {
      m.said = true;
      this.log(`Kein Mikrofonton von ${c.name}: ` + (m.bad ? `${m.bad} Pakete nicht lesbar` : !c.txStream ? 'der Client hat keinen Mikrofonstrom angemeldet' : `Mikrofonstrom 0x${H8(c.txStream)} angemeldet, aber kein Paket auf UDP 4991`) + (m.other.size ? `; fremde Ströme: ${[...m.other].join(', ')}` : ''));
    }
    if (end) this.micTx = null;
  }
  txStopAll(c, why) {
    this.txRelease(c, why);
    if (!c || c === this.owner() || c === this.cwOwner) { if (this.tuneOn) this.setTune(false, why); this.cwAllUp(why); }
  }
  setTune(on, why) {
    const s = this.src(), io = this.io;
    if (on && !this.tuneOn) {
      const w = Math.round(this.tunePower * Math.max(1, s.maxPower || 100) / 100);
      const err = io.ptt.press('tune', w);
      if (err) { this.log('TUNE abgelehnt: ' + err); return; }
      this.tuneOn = true; this.tuneStart = Date.now();
      this.log(`TUNE EIN (${w} W)`);
    } else if (!on && this.tuneOn) {
      this.tuneOn = false; io.ptt.release('tune', why);
      this.log(`TUNE AUS (${why})`);
    }
    this.bcastAll('tx', this.transmit());
  }
  // Keepalive, Watchdogs (alle 250 ms)
  txTick() {
    const now = Date.now(), x = this.xmitClient, o = this.owner();
    if (x) this.micReport(x, false);
    if (x) { if (now - x.lastSeen > 3000) this.txStopAll(x, 'keine Pings vom Client'); else if (!this.io.ptt.beat('voice')) { this.xmitClient = null; this.log('Senden beendet (Gateway)'); } }
    if (this.tuneOn) {
      if (!o || now - o.lastSeen > 3000) this.setTune(false, 'keine Pings vom Client');
      else if (!this.io.ptt.beat('tune')) { this.tuneOn = false; this.bcastAll('tx', this.transmit()); }
    }
    if (this.cwPttOn && o) this.io.ptt.beat('cw');
    // PTT ohne eigenes „cw ptt“ des Clients: 10 Punkte nach dem letzten Zeichen wieder los
    if (this.cwPttOn && this.cwAuto && !this.cwKeyDown && !this.cwQueue.length && hr() - this.cwLastUp > Math.max(400, 12000 / Math.max(5, (this.src().gui || {}).wpm || 25))) this.cwApply(false, true, this.cwOwner);
    if ((this.cwKeyDown || this.cwPttOn) && (!o || now - o.lastSeen > 3000)) this.cwAllUp('keine Pings vom Client');
    if (now - this.micSeen > 300) { this.micPeakDb = -150; this.micAvgDb = -150; }
    if (this.cwKeyDown && hr() - this.cwDownSince > 5000) { this.cwKey(false); this.log('CW: Taste länger als 5 s gedrückt – losgelassen'); }
  }

  // ---------- UDP vom Client: Mikrofon und netcw ----------
  txUdp(d, from) {
    if (d.length < 28) return;
    const stream = d.readUInt32BE(4), pcc = d.readUInt32BE(12) & 0xFFFF;
    if (pcc === PCC_METER) return this.ampMeterPacket(d);
    let c = null; for (const k of this.clients) if (k.isGui && (k.txStream === stream || k.netcwStream === stream)) { c = k; break; }
    if (!c) { const x = this.xmitClient, m = this.micTx; if (m && x && from && from.address === x.ip && m.other.size < 4) m.other.add(`0x${H8(stream)}/${pcc.toString(16)}`); return; }
    c.lastSeen = Date.now();
    if (stream === c.netcwStream && c.netcwStream) {
      let len = d.length - 28; while (len > 0 && d[28 + len - 1] === 0) len--;
      const text = d.toString('latin1', 28, 28 + len).trim();
      if (c === this.owner() && (text.startsWith('cw key ') || text.startsWith('cw ptt '))) this.cwEvent(c, text);
    } else if (stream === c.txStream) this.micPacket(c, pcc, d);
  }
  micPacket(c, pcc, d) {
    let mono24;
    if (pcc === PCC_OPUS) {
      try {
        if (!c.micDec) c.micDec = new (require('./native').nativeRequire('audify').OpusDecoder)(24000, 2);
        let pcm = null; for (const fs of [240, 480, 960]) { try { pcm = c.micDec.decode(d.subarray(28), fs); break; } catch {} }
        if (!pcm) { if (this.micTx) this.micTx.bad++; return; }
        const n = pcm.length >> 2; mono24 = new Float32Array(n);
        for (let i = 0; i < n; i++) mono24[i] = (pcm.readInt16LE(i * 4) + pcm.readInt16LE(i * 4 + 2)) / 65536;
      } catch (e) { if (this.micTx && !this.micTx.bad++) this.log('Mikrofon: ' + e.message); return; }
    } else if (pcc === PCC_IFAUDIO) {
      const n = (d.length - 28) >> 3; mono24 = new Float32Array(n);
      for (let i = 0; i < n; i++) mono24[i] = Math.max(-1, Math.min(1, d.readFloatBE(28 + i * 8)));
    } else { if (this.micTx) this.micTx.bad++; return; }
    let pk = 0, sum = 0; for (const v of mono24) { const a = Math.abs(v); if (a > pk) pk = a; sum += v * v; }
    this.micPeakDb = pk > 0 ? 20 * Math.log10(pk) : -150;
    this.micAvgDb = sum > 0 ? 10 * Math.log10(sum / mono24.length) : -150;
    this.micSeen = Date.now();
    // nur während der Client sendet zum Radio ausgeben
    const sending = (this.xmitClient === c) || (this.cwPttOn && this.cwPttOwner === c);
    if (!sending) return;
    if (this.micTx && this.xmitClient === c) { this.micTx.n++; if (pk > this.micTx.peak) this.micTx.peak = pk; }
    this.io.playMic(this.micDown.process(mono24), this.micLevel / 5);
  }

  // ---------- CW: Ereignisse kommen mehrfach (4× UDP + 1× TCP) mit laufender Nummer und 16-Bit-ms-Zeitstempel ----------
  cwEvent(c, text) {
    const p = text.split(/\s+/).filter(Boolean); if (p.length < 3) return;
    const isPtt = p[1] === 'ptt';
    if (p[2] === 'immediate') { if (p.length > 3) this.cwApply(p[3] === '1', false, c); return; }
    const down = p[2] === '1';
    let t = -1, idx = null;
    for (const x of p.slice(3)) { if (x.startsWith('time=0x')) t = parseInt(x.slice(7), 16); else if (x.startsWith('index=')) idx = parseInt(x.slice(6), 10); }
    const now = hr();
    if (idx !== null && !isNaN(idx)) {
      if (this.cwSeen.has(idx)) return;   // Kopie schon verarbeitet
      this.cwSeen.add(idx); this.cwSeenOrder.push(idx); while (this.cwSeenOrder.length > 256) this.cwSeen.delete(this.cwSeenOrder.shift());
    }
    let at;
    if (t < 0) at = now + this.cwDelay;
    else {
      // Uhr des Clients (16 Bit ms) auf unsere abbilden; nach Pause oder Sprung neu verankern
      let ext;
      if (this.cwBase === null || this.cwLastT < 0 || now - this.cwLastArrival > 3000) { this.cwBase = now; ext = t; this.cwBaseT = t; }
      else { let dt = (t - this.cwLastT) & 0xFFFF; if (dt > 0x8000) dt -= 0x10000; ext = this.cwLastExt + dt; }
      this.cwLastT = t; this.cwLastExt = ext;
      at = this.cwBase + (ext - this.cwBaseT) + this.cwDelay;
      if (at < now) { this.cwBase += now - at; at = now; }   // verspätet: Anker nachziehen
    }
    this.cwLastArrival = now;
    // Paddle direkt über den WinKeyer: PTT geht zuerst an, die Tastung folgt um eine feste Zeit später (gleicher Versatz für alle Flanken)
    if (this.io.cw.mode() === 'direct') {
      if (!isPtt && down && !this.cwPttOn && !this.cwQueue.some(e => e.isPtt && e.down)) this.cwQueue.push({ at, down: true, isPtt: true, auto: true, index: -1 });
      at += isPtt ? (down ? 0 : WK_LAG + 40) : WK_LAG;
    }
    this.cwQueue.push({ at, down, isPtt, index: idx || 0 });
    this.cwQueue.sort((a, b) => a.at !== b.at ? a.at - b.at : a.index - b.index);
    this.cwOwner = c;
    this.cwSchedule();
  }
  // nächste Flanke genau zur Zeit ausgeben (grob per Timer, die letzten ms per setImmediate)
  cwSchedule() {
    clearTimeout(this.cwT); if (this.cwImm) return;
    const step = () => {
      this.cwImm = false;
      const now = hr();
      while (this.cwQueue.length && this.cwQueue[0].at <= now + 0.3) { const e = this.cwQueue.shift(); this.cwApply(e.down, e.isPtt, this.cwOwner, e); }
      if (!this.cwQueue.length) return;
      const d = this.cwQueue[0].at - hr();
      if (d > 20) this.cwT = setTimeout(step, d - 18); else { this.cwImm = true; setImmediate(step); }
    };
    step();
  }
  cwApply(down, isPtt, c, e) {
    if (this.io.cw.mode() === 'text') { if (!isPtt) this.cwText.key(down, e ? e.at : hr()); return; }   // PTT macht der WinKeyer wie bei Makros
    if (isPtt) {
      if (down && this.cwPttOn && !(e && e.auto)) this.cwAuto = false;
      if (down && !this.cwPttOn) { const why = this.io.ptt.press('cw'); if (!why) { this.cwPttOn = true; this.cwPttOwner = c; this.cwAuto = !!(e && e.auto); this.cwLastUp = hr(); } else this.cwDenied(why); }
      else if (!down && this.cwPttOn) { this.cwPttOn = false; this.cwAuto = false; if (this.xmitClient !== this.cwPttOwner) this.io.ptt.release('cw', 'CW-PTT aus'); this.cwPttOwner = null; }
      return;
    }
    this.cwKey(down);
  }
  cwKey(down) {
    if (down === this.cwKeyDown) return;
    const ok = this.io.cw.key(down);
    if (!down) this.cwLastUp = hr();
    if (typeof ok === 'string') { this.cwDenied(ok); this.cwKeyDown = false; return; }
    if (!ok) {
      if (down && !this.cwWarned) { this.cwWarned = true; this.log('CW vom Client: weder WinKeyer noch CW-Port eingestellt oder bereit (Gerätedialog → Tastung → CW)'); }
      this.cwKeyDown = false; return;
    }
    this.cwKeyDown = down; if (down) this.cwDownSince = hr();
  }
  // Meldung höchstens alle 5 s, sonst käme sie bei jedem Punkt
  cwDenied(why) { const now = Date.now(); if (now - (this.cwDeniedAt || 0) > 5000) this.log('CW gesperrt: ' + why); this.cwDeniedAt = now; }
  // Paddle als Text: Zeichen an den WinKeyer. Frühestens 21 Punkte nach Zeichenbeginn (Länge der „0“ samt Erkennung), damit vor langen Zeichen keine Lücke entsteht
  cwLetter(z) {
    if (!z.text && !z.merge) { this.log(`CW: Zeichen ${z.els} nicht erkannt`); return; }
    const own = (this.src().gui || {}).wpm || 0, meas = 1200 / z.dot, wpm = own && Math.abs(meas - own) < own * 0.12 ? own : Math.round(meas);
    this.cwSendAt = Math.max(this.cwSendAt, z.start + 21 * z.dot, hr());
    const gen = this.cwGen || 0;
    setTimeout(() => { if (gen !== (this.cwGen || 0)) return; const r = this.io.cw.letter(z, wpm); if (typeof r === 'string') this.cwDenied(r); }, Math.max(0, this.cwSendAt - hr()));
  }
  cwAllUp(why) {
    this.cwGen = (this.cwGen || 0) + 1; this.cwText.reset(); this.cwAuto = false;
    this.cwQueue = []; clearTimeout(this.cwT);
    if (this.cwKeyDown) { this.cwKey(false); this.log(`CW: Taste los (${why})`); }
    if (this.cwPttOn) { this.cwPttOn = false; this.io.ptt.release('cw', why); this.cwPttOwner = null; }
  }
}

FlexEmu.makeSerial = makeSerial; FlexEmu.validSerial = validSerial;
module.exports = FlexEmu;
