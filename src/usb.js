'use strict';
// USB-Geräte unter Linux: serielle Ports, Soundkarten und SDR-Sticks aus /sys lesen und jede Änderung melden.
// Es wird nichts geöffnet und nichts gesendet. Feste Namen: Ports nach Seriennummer (by-id), sonst nach USB-Buchse (by-path), Soundkarten nach USB-Buchse.
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');

const ROOT = process.env.MLR_SYSROOT || '';   // nur für Tests
const P = (p) => ROOT + p;
const ls = (d) => { try { return fs.readdirSync(P(d)); } catch { return []; } };
const rd = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };
const real = (p) => { try { return fs.realpathSync(p); } catch { return ''; } };

// Nächster USB-Baustein oberhalb eines Geräts in /sys
function usbOf(dir) {
  let iface = -1;
  for (let d = dir; d && d !== '/' && d.length > ROOT.length; d = path.dirname(d)) {
    if (iface < 0 && fs.existsSync(d + '/bInterfaceNumber')) iface = parseInt(rd(d + '/bInterfaceNumber'), 16);
    if (fs.existsSync(d + '/idVendor')) return usbInfo(d, iface);
  }
  return null;
}
function usbInfo(d, iface) {
  const m = /^\d+-([\d.]+)$/.exec(path.basename(d)), port = m ? m[1] : '';
  // Anschluss am Controller statt Busnummer: Die Busnummer kann sich beim Neustart ändern
  const up = d.slice(0, d.search(/\/usb\d+(\/|$)/)).split('/'), ctrl = [...up].reverse().find(x => /\.usb$/.test(x)) || up[up.length - 1] || 'usb';
  return { dir: d, port, key: ctrl + ':' + port, hub: ctrl + ':' + port.replace(/\.?\d+$/, ''), iface, vid: rd(d + '/idVendor'), pid: rd(d + '/idProduct'), serial: rd(d + '/serial'), product: rd(d + '/product'), maker: rd(d + '/manufacturer') };
}
function links(dir) { const o = {}; for (const n of ls(dir).sort()) { const t = real(P(dir + '/' + n)); if (t) (o[t] = o[t] || []).push(dir + '/' + n); } return o; }

function serialPorts() {
  const id = links('/dev/serial/by-id'), pa = links('/dev/serial/by-path'), out = [];
  for (const n of ls('/sys/class/tty')) {
    if (!/^tty(USB|ACM)\d+$/.test(n)) continue;
    const node = P('/dev/' + n); if (!fs.existsSync(node)) continue;
    const u = usbOf(real(P(`/sys/class/tty/${n}/device`))); if (!u) continue;
    const rn = real(node) || node; out.push({ n, node: '/dev/' + n, u, byId: (id[rn] || [])[0] || '', byPath: (pa[rn] || []).find(x => !/usbv\d/.test(x)) || (pa[rn] || [])[0] || '' });
  }
  // Seriennummer nur verwenden, wenn sie eindeutig ist (billige Wandler haben keine oder alle dieselbe)
  const cnt = {}; for (const s of out) { const k = [s.u.vid, s.u.pid, s.u.serial, s.u.iface].join(); cnt[k] = (cnt[k] || 0) + 1; }
  for (const s of out) s.path = (s.u.serial && cnt[[s.u.vid, s.u.pid, s.u.serial, s.u.iface].join()] === 1 && s.byId) || s.byPath || s.byId || s.node;
  return out.sort((a, b) => a.n.localeCompare(b.n, 'en', { numeric: true }));
}
function soundCards() {
  const names = {}; for (const m of rd(P('/proc/asound/cards')).matchAll(/^\s*(\d+)\s+\[[^\]]*\]:\s*\S.*? - (.+)$/gm)) names[m[1]] = m[2].trim();
  const out = [];
  for (const n of ls('/sys/class/sound')) {
    const m = /^card(\d+)$/.exec(n); if (!m) continue;
    const u = usbOf(real(P(`/sys/class/sound/${n}/device`))); if (!u) continue;
    const pcm = ls(`/proc/asound/card${m[1]}`).map(x => /^pcm(\d+)([cp])$/.exec(x)).filter(Boolean), dev = (k) => pcm.filter(x => x[2] === k).map(x => +x[1]).sort((a, b) => a - b);
    const name = names[m[1]] || u.product || 'USB-Audio', id = (d) => `${name} [${u.key}${d ? '#' + d : ''}]`;
    out.push({ card: +m[1], name, u, ins: dev('c').map(d => ({ dev: d, id: id(d) })), outs: dev('p').map(d => ({ dev: d, id: id(d) })) });
  }
  return out.sort((a, b) => a.card - b.card);
}
const RTL = { '0bda': ['2832', '2838'] };
function usbDevices() { return ls('/sys/bus/usb/devices').filter(n => /^\d+-[\d.]+$/.test(n)).map(n => real(P('/sys/bus/usb/devices/' + n))).filter(Boolean).map(d => usbInfo(d, -1)).filter(u => u.vid); }

// Andere Programme, die einen Port auf der Befehlszeile führen (z. B. rigctld -r /dev/serial/…)
function cmdUsers() {
  const o = {};
  for (const p of ls('/proc')) {
    if (!/^\d+$/.test(p) || +p === process.pid) continue; let a; try { a = fs.readFileSync(P(`/proc/${p}/cmdline`), 'latin1').split('\0'); } catch { continue; }
    for (const x of a) { const m = /(\/dev\/(?:serial\/|tty(?:USB|ACM))\S*)/.exec(x); if (m) { const t = real(P(m[1])); if (t) o[t] = path.basename(a[0] || '?'); } }
  }
  return o;
}
const portUser = (p) => { const t = real(P(p)); return (t && cmdUsers()[t]) || ''; };
// Verständlicher Text für Fehler beim Öffnen; der Originaltext bleibt erhalten, weil andere Stellen ihn auswerten
function portError(p, e) {
  const m = String((e && e.message) || e);
  if (/cannot lock port|resource busy|EBUSY/i.test(m)) { const w = portUser(p); return `Port ist belegt${w ? ' durch ' + w : ' (anderes Programm, z. B. Node-RED)'}`; }
  if (/no such file/i.test(m)) return 'nicht angesteckt (no such file)';
  if (/permission denied/i.test(m)) return 'keine Berechtigung für den Port';
  return m;
}

function scan() {
  const ser = serialPorts(), snd = soundCards(), all = usbDevices(), busy = cmdUsers(), left = new Set(snd), groups = [];
  const by = new Map(); for (const s of ser) { if (!by.has(s.u.dir)) by.set(s.u.dir, []); by.get(s.u.dir).push(s); }
  const near = (u) => snd.filter(c => c.u.hub === u.hub);   // Soundkarte am selben (eingebauten) USB-Verteiler
  for (const l of by.values()) {
    l.sort((a, b) => a.u.iface - b.u.iface); const u = l[0].u, s = near(u), g = { key: u.key, where: u.port, ports: l.map(x => x.path) };
    const ic = /\bIC-?7300\b/i.test(u.serial + ' ' + u.product), f7 = u.vid === '10c4' && u.pid === 'ea70' && all.some(x => x.vid === '0403' && x.pid === '601c' && x.hub === u.hub);
    if (ic || f7) {
      Object.assign(g, { kind: ic ? 'ic7300' : 'ft710', label: ic ? 'Icom IC-7300' : 'Yaesu FT-710', port: l[0].path });
      if (f7 && l[1]) g.cwPort = l[1].path;
      if (s.length === 1) { g.audioIn = (s[0].ins[0] || {}).id || ''; g.audioOut = (s[0].outs[0] || {}).id || ''; g.audio = s[0].name; left.delete(s[0]); }
    } else Object.assign(g, { kind: 'serial', label: [u.maker, u.product].filter(Boolean).join(' ') || 'USB-Seriell', serial: u.serial, port: l[0].path });
    g.busy = [...new Set(l.map(x => busy[real(P(x.node))]).filter(Boolean))].join(', ');
    groups.push(g);
  }
  for (const c of left) groups.push({ key: c.u.key, where: c.u.port, kind: 'audio', label: c.name, audioIn: (c.ins[0] || {}).id || '', audioOut: (c.outs[0] || {}).id || '', ports: [] });
  for (const u of all) if ((RTL[u.vid] || []).includes(u.pid)) groups.push({ key: u.key, where: u.port, kind: 'sdr', label: [u.maker, u.product].filter(Boolean).join(' ') || 'RTL-SDR', serial: u.serial, ports: [] });
  const tag = (c) => `${c.name} · Buchse ${c.u.port}`;
  return {
    devs: groups,
    serial: ser.map(s => ({ path: s.path, node: s.node, name: `${[s.u.maker, s.u.product].filter(Boolean).join(' ') || 'USB-Seriell'}${s.u.serial ? ' (' + s.u.serial + ')' : ''}${by.get(s.u.dir).length > 1 ? ' · Port ' + (by.get(s.u.dir).indexOf(s) + 1) : ''} · Buchse ${s.u.port}`, busy: busy[real(P(s.node))] || '' })),
    audio: snd.flatMap(c => [...c.ins.map(d => ({ id: d.id, name: tag(c) + (c.ins.length > 1 ? ' · Eingang ' + d.dev : ''), in: 1, out: 0 })), ...c.outs.map(d => ({ id: d.id, name: tag(c) + (c.outs.length > 1 ? ' · Ausgang ' + d.dev : ''), in: 0, out: 1 }))])
  };
}

// Gewählte Soundkarte suchen: { card, dev, name } oder null. port = CAT-Port desselben Radios
function findAudio(wanted, dir, port) {
  const w = String(wanted || '').trim(); if (!w) return null;
  const L = soundCards().flatMap(c => (dir === 'in' ? c.ins : c.outs).map(d => ({ card: c.card, dev: d.dev, name: c.name, id: d.id, hub: c.u.hub })));
  const hit = L.find(x => x.id === w); if (hit) return hit;
  const m = /^(.*) \[([^\]#]+)(?:#(\d+))?\]$/.exec(w);
  if (m) {   // Buchse gewechselt: die Karte im selben Radio wie der CAT-Port
    const t = port && real(P(port)), s = t && serialPorts().find(x => (real(P(x.node)) || P(x.node)) === t);
    const c = s ? L.filter(x => x.hub === s.u.hub && x.name === m[1] && x.dev === +(m[3] || 0)) : []; return s && s.u.port.includes('.') && c.length === 1 ? c[0] : null;
  }
  const c = L.filter(x => x.name.toLowerCase().includes(w.toLowerCase())); if (c.length > 1) throw new Error(`„${w}“ gibt es mehrfach, bitte in den Geräteeinstellungen auswählen`);
  return c[0] || null;
}

class Usb extends EventEmitter {
  sig() { return JSON.stringify([ls('/sys/bus/usb/devices').length, ls('/sys/bus/usb/devices').filter(n => /^\d+-[\d.]+$/.test(n)), ls('/sys/class/tty').filter(n => /^tty(USB|ACM)/.test(n)), ls('/dev/serial/by-id'), ls('/dev/serial/by-path'), ls('/sys/class/sound').filter(n => /^(card|pcm)/.test(n))]); }
  start() { if (this.t) return; this.last = this.sig(); this.t = setInterval(() => { const s = this.sig(); if (s === this.last) return; this.last = s; this.emit('change'); }, 1000); this.t.unref(); }
  stop() { clearInterval(this.t); this.t = null; }
}
module.exports = Object.assign(new Usb(), { scan, findAudio, portError, portUser, serialPorts, soundCards });
