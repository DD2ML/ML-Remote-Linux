'use strict';
// Flex-Einstellungen (Reiter „Flex“): Antennen, Empfang, Senden, CW, Panadapter, Endstufe.
// Abschnitte lassen sich auf- und zuklappen; der Zustand bleibt im Browser gespeichert.

const FX = { open: JSON.parse(localStorage.getItem('mlr_fx_open') || '{"ant":true,"rx":true}'), busy: false, pend: false };

function fxCmd(key, val, slice) { return radioCmd({ cmd: 'flex', key, val, slice }); }
function fxSec(id, title, ...kids) {
  const d = h('details', { class: 'fxsec', 'data-id': id }, h('summary', {}, title), h('div', { class: 'fxbody' }, ...kids));
  if (FX.open[id]) d.open = true;
  d.addEventListener('toggle', () => { FX.open[id] = d.open; localStorage.setItem('mlr_fx_open', JSON.stringify(FX.open)); });
  return d;
}
function fxTog(label, on, fn, title) { return h('button', { class: 'btn small tog' + (on ? ' on' : ''), title: title || '', onclick: () => fn(!on) }, label); }
function fxSl(label, val, min, max, step, fn, fmt) {
  const out = h('span', { class: 'mono small fxval' }, val == null ? '–' : fmt ? fmt(val) : String(val));
  const inp = h('input', { type: 'range', min, max, step: step || 1, value: val ?? min });
  let t = null;
  inp.addEventListener('pointerdown', () => { FX.busy = true; });
  inp.addEventListener('input', () => { out.textContent = fmt ? fmt(+inp.value) : inp.value; clearTimeout(t); t = setTimeout(() => fn(+inp.value), 120); });
  inp.addEventListener('change', () => { clearTimeout(t); fn(+inp.value); FX.busy = false; if (FX.pend) { FX.pend = false; renderFlex(); } });
  return h('div', { class: 'row' }, h('span', { class: 'lbl' }, label), inp, out);
}
function fxSel(label, val, opts, fn) {
  const s = h('select', { onchange: (e) => fn(e.target.value) }, ...opts.map(o => h('option', { value: o.v ?? o, selected: String(o.v ?? o) === String(val) }, o.l ?? o)));
  return h('div', { class: 'row' }, h('span', { class: 'lbl' }, label), s);
}
function fxRow(label, ...kids) { return h('div', { class: 'row' }, h('span', { class: 'lbl' }, label), h('div', { class: 'btnrow' }, ...kids)); }
function fxMeter(label, val, unit, max, warn) {
  const pct = Math.max(0, Math.min(100, (val || 0) / max * 100));
  return h('div', { class: 'row fxmeter' }, h('span', { class: 'lbl' }, label), h('div', { class: 'bar' }, h('i', { style: `width:${pct}%`, class: warn && val > warn ? 'warn' : '' })), h('span', { class: 'mono small fxval' }, val == null ? '–' : val + (unit || '')));
}

function renderFlex() {
  const r = S.radio, box = $('#p-flex'); if (!box) return;
  $('#tabFlex').classList.toggle('hidden', !(r.caps && r.caps.flex));
  if (!(r.caps && r.caps.flex) || S.tab !== 'flex') return;
  if (FX.busy || (document.activeElement && box.contains(document.activeElement) && document.activeElement.tagName !== 'BUTTON' && document.activeElement.tagName !== 'SUMMARY')) { FX.pend = true; return; }
  const a = act() || {}, fx = r.flex || {}, tx = fx.tx || {}, pan = r.pan || {}, mx = r.mx || {};
  const i = a.idx, sc = (k) => (v) => fxCmd(k, v, i);
  const L = (de, en) => (LANG === 'de' ? de : en);
  box.innerHTML = '';
  if (!a.freq) { box.append(h('div', { class: 'muted' }, t('notConnected'))); return; }
  const sliceName = String.fromCharCode(65 + (a.idx || 0));

  // Antennen
  const ants = a.antList || [], txAnts = a.txAntList || ants;
  if (S.antLock && S.antLock.enabled) box.append(fxSec('ant', L('Antennen', 'Antennas') + ' · Slice ' + sliceName,
    h('div', { class: 'antro' }, '🔒 TX ' + S.antLock.tx + ' · RX ' + S.antLock.rx + (S.antLock.ok ? ' ✓' : ' ⚠')), h('div', { class: 'small muted' }, L('Vom Admin fest eingestellt (Geräteeinstellungen)', 'Fixed by the admin (device settings)'))));
  else box.append(fxSec('ant', L('Antennen', 'Antennas') + ' · Slice ' + sliceName,
    ants.length ? fxSel('RX', a.rxant, ants, sc('rxant')) : h('div', { class: 'muted small' }, L('Radio meldet keine Antennenliste', 'No antenna list from radio')),
    txAnts.length ? fxSel('TX', a.txant, txAnts, sc('txant')) : '',
    fxRow('Diversity', fxTog('DIV', a.diversity, sc('diversity'), L('nur mit zwei SCUs (6600/6700)', 'needs two SCUs (6600/6700)')))));

  // Empfang
  const g = fx.gain; const gains = []; if (g) for (let v = g.low; v <= g.high; v += g.step || 1) gains.push(v);
  box.append(fxSec('rx', L('Empfang', 'Receive'),
    gains.length ? fxSel(L('Preamp', 'Preamp'), pan.rfgain, gains.map(v => ({ v, l: v + ' dB' })), (v) => fxCmd('rfgain', +v)) : '',
    (pan.rfgain !== undefined || pan.pre) ? h('div', { class: 'small muted' }, L('Radio meldet: ', 'Radio reports: ') + (pan.rfgain !== undefined ? pan.rfgain + ' dB' : '') + (pan.pre ? ' · ' + pan.pre : '')) : '',
    pan.diag ? h('div', { class: 'small ' + (pan.diagOk ? 'muted' : 'bad') }, L('Panadapter: ', 'Panadapter: ') + pan.diag) : '',
    fxRow('AGC', ...['off', 'slow', 'med', 'fast'].map(m => h('button', { class: 'btn small' + (a.agc === m ? ' on' : ''), onclick: () => radioCmd({ cmd: 'option', key: 'agc', val: m }) }, m))),
    fxSl(L('AGC-Schwelle', 'AGC threshold'), a.agcThreshold, 0, 100, 1, sc('agcThreshold')),
    fxRow('NB', fxTog('NB', a.nb, (v) => radioCmd({ cmd: 'option', key: 'nb', val: v, slice: i }))), fxSl('', a.nbLevel, 0, 100, 1, sc('nbLevel')),
    fxRow('NR', fxTog('NR', a.nr, (v) => radioCmd({ cmd: 'option', key: 'nr', val: v, slice: i }))), fxSl('', a.nrLevel, 0, 100, 1, sc('nrLevel')),
    fxRow('ANF', fxTog('ANF', a.anf, (v) => radioCmd({ cmd: 'option', key: 'anf', val: v, slice: i }))), fxSl('', a.anfLevel, 0, 100, 1, sc('anfLevel')),
    fxRow('WNB', fxTog('WNB', pan.wnb, (v) => fxCmd('wnb', v))), fxSl('', pan.wnbLevel, 0, 100, 1, (v) => fxCmd('wnbLevel', v)),
    /CW/.test(a.mode) ? h('div', {}, fxRow('APF', fxTog('APF', a.apf, (v) => radioCmd({ cmd: 'option', key: 'apf', val: v, slice: i }))), fxSl('', a.apfLevel, 0, 100, 1, sc('apfLevel'))) : '',
    fxRow('Squelch', fxTog('SQL', a.squelch, sc('squelch'))), fxSl('', a.squelchLevel, 0, 100, 1, sc('squelchLevel')),
    fxRow(L('Stumm', 'Mute'), fxTog(L('Slice stumm', 'Mute slice'), a.mute, sc('mute')))));

  // Senden
  const atu = fx.atu || {}; const procLbl = ['NOR', 'DX', 'DX+'];
  const tuneOn = !!tx.tune || (S.st.tx && S.st.tx.kind === 'tune');
  box.append(fxSec('tx', L('Senden', 'Transmit'),
    fxSl(L('Leistung', 'Power'), r.rfPower, 0, 100, 1, (v) => radioCmd({ cmd: 'power', w: v }), (v) => v + ' W'),
    fxSl(L('Tune-Leistung', 'Tune power'), tx.tunePower, 0, (S.amp && S.amp.limit) || 100, 1, (v) => fxCmd('tunePower', v), (v) => v + ' W'),
    fxRow('Tune', h('button', { class: 'btn small tog' + (tuneOn ? ' on danger' : ''), onclick: () => fxCmd('tune', !tuneOn) }, tuneOn ? 'TUNE ■' : 'TUNE'),
      h('button', { class: 'btn small', onclick: () => fxCmd('atuStart', 1) }, 'ATU'),
      h('button', { class: 'btn small', onclick: () => fxCmd('atuBypass', 1) }, 'Bypass'),
      h('span', { class: 'muted small' }, atu.status ? atu.status.replace(/^TUNE_/, '').replace(/_/g, ' ').toLowerCase() : '')),
    fxRow(L('ATU-Speicher', 'ATU memories'), fxTog(L('Speicher', 'Memories'), atu.memories, (v) => fxCmd('atuMemories', v))),
    fxSl(L('Mikrofon', 'Mic level'), tx.micLevel, 0, 100, 1, (v) => fxCmd('micLevel', v)),
    fxRow('PROC', fxTog('PROC', tx.proc, (v) => fxCmd('proc', v)), ...procLbl.map((l, k) => h('button', { class: 'btn small' + (tx.procLevel === k ? ' on' : ''), onclick: () => fxCmd('procLevel', k) }, l))),
    fxRow('MON', fxTog('MON', tx.mon, (v) => fxCmd('mon', v))), fxSl('', tx.monGainSb, 0, 100, 1, (v) => fxCmd('monGainSb', v)),
    fxRow('VOX', fxTog('VOX', tx.vox, (v) => fxCmd('vox', v))), fxSl(L('VOX-Pegel', 'VOX level'), tx.voxLevel, 0, 100, 1, (v) => fxCmd('voxLevel', v)),
    fxSl(L('VOX-Haltezeit', 'VOX delay'), tx.voxDelay, 0, 100, 1, (v) => fxCmd('voxDelay', v)),
    fxRow('XIT', fxTog('XIT', a.xit, sc('xit'))), fxSl('', a.xitFreq, -2000, 2000, 10, sc('xitFreq'), (v) => (v > 0 ? '+' : '') + v + ' Hz'),
    fxMeter('ALC', mx.alc, '', 100), fxMeter(L('PA-Temp.', 'PA temp'), mx.paTemp, ' °C', 90, 70)));

  // CW
  box.append(fxSec('cw', 'CW',
    fxSl(L('Tempo', 'Speed'), tx.speed ?? r.cwWpm, 5, 60, 1, (v) => radioCmd({ cmd: 'cwSpeed', wpm: v }), (v) => v + ' WpM'),
    fxSl('Pitch', tx.pitch, 300, 1000, 10, (v) => fxCmd('pitch', v), (v) => v + ' Hz'),
    fxRow('Break-in', fxTog('QSK', tx.breakIn, (v) => fxCmd('breakIn', v))), fxSl(L('Verzögerung', 'Delay'), tx.breakInDelay, 0, 1000, 10, (v) => fxCmd('breakInDelay', v), (v) => v + ' ms'),
    fxRow('Iambic', fxTog('Iambic', tx.iambic, (v) => fxCmd('iambic', v)), h('button', { class: 'btn small' + (!tx.iambicMode ? ' on' : ''), onclick: () => fxCmd('iambicMode', 0) }, 'A'), h('button', { class: 'btn small' + (tx.iambicMode ? ' on' : ''), onclick: () => fxCmd('iambicMode', 1) }, 'B')),
    fxRow(L('Mithörton', 'Sidetone'), fxTog(L('Ein', 'On'), tx.sidetone, (v) => fxCmd('sidetone', v))), fxSl('', tx.monGainCw, 0, 100, 1, (v) => fxCmd('monGainCw', v))));

  // Panadapter / Slices
  box.append(fxSec('pan', L('Panadapter & Slices', 'Panadapter & slices'),
    fxSl(L('Pegel oben', 'Top level'), pan.maxDbm, -100, 0, 5, (v) => fxCmd('maxDbm', v), (v) => v + ' dBm'),
    fxSl(L('Pegel unten', 'Bottom level'), pan.minDbm, -160, -60, 5, (v) => fxCmd('minDbm', v), (v) => v + ' dBm'),
    fxSl(L('Mittelung', 'Average'), pan.average, 0, 100, 1, (v) => fxCmd('average', v)),
    fxSl('FPS', pan.fps, 1, 30, 1, (v) => fxCmd('fps', v)),
    fxRow('Slices', h('button', { class: 'btn small', onclick: () => radioCmd({ cmd: 'sliceCreate' }) }, '+ Slice'),
      h('button', { class: 'btn small', onclick: () => radioCmd({ cmd: 'option', key: 'txSlice', val: 1 }) }, L('TX auf ', 'TX on ') + sliceName)),
    h('div', { class: 'small muted' }, r.slices.map(s => String.fromCharCode(65 + s.idx) + ' ' + fmtFreq(s.freq).slice(0, -4) + ' ' + s.mode + (s.tx ? ' TX' : '') + (s.rxant ? ' ' + s.rxant : '')).join(' · '))));

  // Endstufe: eigene Zeile über dem Spektrum; hier nur der Tuner
  const tun = fx.tuner;
  if (tun) box.append(fxSec('amp', 'Tuner', h('div', { class: 'small muted' }, (tun.model || 'TGXL') + ' · ' + (tun.state || '').toLowerCase())));
  const il = fx.interlock || {};
  if (il.reason) box.append(h('div', { class: 'small muted' }, 'Interlock: ' + (il.state || '') + ' · ' + il.reason));
}
