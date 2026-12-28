'use strict';
// FT8/FT4-Bereich: Dekodierliste (groß), Klick = QSO, CQ, Sendefreigabe, Zeitschlitze.

const FT = { st: null, slots: [] };

// Pegel wirkt schon beim Schieben, höchstens alle 80 ms ein Befehl, der letzte Wert kommt immer an
function ftxLevel(el) {
  const v = $('#ftxLvlV'); if (v) v.textContent = ' ' + el.value + ' %';
  if (!FT.lvlT) FT.lvlT = setTimeout(() => { FT.lvlT = null; ftCmd('set', { level: +el.value }); }, 80);
}
function ftxLvlEnd() { FT.drag = false; setTimeout(renderFtx, 150); }
function ftCmd(action, o) { wsSend({ t: 'ftx', action, ...(o || {}) }); }
function onFtxStatus(m) { FT.st = m; if (m.on) FT.sel = null; renderFtx(); Audio_.setMicGain(); }
function onFtxDecodes(m) {
  FT.slots.unshift({ slot: m.slot, time: m.time, mode: m.mode, list: m.decodes });
  if (FT.slots.length > 40) FT.slots.length = 40;
  renderFtxList();
}
function ftxSlotInfo() {
  const st = FT.st || { mode: 'FT8' };
  const len = st.mode === 'FT4' ? 7.5 : 15, now = gwNow() / 1000, idx = Math.floor(now / len);
  return { idx, within: now - idx * len, len };
}
const ftxVisible = () => typeof Layout === 'undefined' || !Layout.hidden('ftx');

function renderFtx() {
  renderVfoB();   // Split ist bei laufendem FT8/FT4 gesperrt
  const box = $('#b-ftx'); if (!box || !ftxVisible()) return;
  const st = FT.st || { on: false, mode: 'FT8', dial: {} };
  const mode = st.on ? st.mode : (FT.sel || st.mode), dial = (st.dials || {})[mode] || st.dial || {};   // bei gestopptem FT8 gilt der hier gewählte Modus
  const L = (de, en) => (LANG === 'de' ? de : en);
  const ctl = isCtl();
  const head = $('#ftxHead'), foot = $('#ftxFoot');
  if (RT.render()) return;   // RTTY gewählt oder aktiv
  if (FT.drag) return;   // Pegelregler wird gerade geschoben
  if ((head.contains(document.activeElement) || foot.contains(document.activeElement)) && document.activeElement.tagName === 'INPUT' && document.activeElement.type !== 'range' && document.activeElement.type !== 'checkbox') return;
  head.innerHTML = ''; foot.innerHTML = '';
  head.append(
    h('div', { class: 'row ftxtop' },
      h('b', { class: 'ftxtitle' }, 'FT8 / FT4'),
      ...['FT8', 'FT4', 'RTTY'].map(md => h('button', { class: 'btn' + (mode === md ? ' on' : ''), disabled: !ctl, onclick: () => ftxMode(md) }, md)),
      h('button', { class: 'btn ' + (st.on ? 'danger' : 'primary'), disabled: !ctl, onclick: () => ftCmd(st.on ? 'stop' : 'start', { mode }) }, st.on ? L('Stopp', 'Stop') : L('Start', 'Start')),
      h('span', { class: 'grow' }),
      st.on && st.audio ? h('span', { class: 'small clk ' + (st.audio.ok ? 'ok' : 'bad') }, st.audio.ok ? `RX ${st.audio.dbfs} dBFS` : '⚠ ' + st.audio.text) : '',
      (() => { const x = clockText(); return h('span', { class: 'small clk ' + x.cls, title: x.title || '' }, x.text); })(),
      h('span', { class: 'mono', id: 'ftxClock' })),
    h('div', { class: 'btnrow ftxbands' }, ...Object.entries(dial).map(([b, hz]) => {
      const a = act(); const on = a && Math.abs(a.freq - hz) < 500;
      return h('button', { class: 'btn' + (on ? ' on' : ''), disabled: !ctl, onclick: () => ftxBand(hz) }, b.replace(/m$/, ''));
    })),
    // Statuszeile (nächste Aussendung, TX, Halt, CQ) direkt unter den Bandtasten
    h('div', { class: 'row wrap ftxstat' },
      h('label', { class: 'nextlbl' }, h('span', { class: 'lbl2' }, L('Nächste', 'Next')),
        h('input', { class: 'grow mono nextin', id: 'ftxNext', value: st.next || '', placeholder: L('nächste Aussendung', 'next transmission'), autocapitalize: 'characters', onchange: (e) => ftCmd('set', { next: e.target.value }) })),
      h('button', { class: 'btn' + (st.txEnabled ? ' danger' : ''), style: 'font-weight:700', disabled: !ctl || !st.on, onclick: () => ftCmd('enable', { on: !st.txEnabled }) }, st.sending ? L('SENDET', 'TX') : st.txEnabled ? L('TX frei', 'TX on') : L('TX aus', 'TX off')),
      h('button', { class: 'btn haltbtn', disabled: !st.on, onclick: () => ftCmd('halt') }, L('Halt', 'Halt')),
      h('button', { class: 'btn' + (st.cqMode ? ' primary' : ''), title: L('CQ-Betrieb: ruft CQ, beantwortet Anrufer automatisch und ruft danach wieder CQ – bis zum Ausschalten', 'CQ mode: calls CQ, answers callers automatically, then CQ again – until switched off'), disabled: !ctl || !st.on, onclick: () => ftCmd('cq', { on: !st.cqMode }) }, st.cqMode ? L('CQ an', 'CQ on') : 'CQ'),
      h('button', { class: 'btn ghost', disabled: !ctl || !st.on, onclick: () => ftCmd('clearQso') }, L('QSO verwerfen', 'Clear QSO'))));
  foot.append(
    h('div', { class: 'row wrap small ftxopts' },
      h('span', {}, st.qso && st.qso.call ? h('span', {}, 'QSO ', h('b', {}, st.qso.call), `${st.qso.grid ? ' ' + st.qso.grid : ''} · ${st.qso.rptSent || '–'} / ${st.qso.rptRcvd || '–'} · ${L('Versuch', 'try')} ${st.tries}/${st.maxTries}`)
        : h('span', { class: 'muted' }, st.on ? L('Zeile anklicken = anrufen · Umschalt + Klick = nur RX', 'Click = call · Shift + click = RX only') : L('Start drücken, dann wird jeder Zeitschlitz dekodiert', 'Press Start to decode every slot'))),
      h('span', { class: 'grow' }),
      h('label', {}, 'TX ', h('input', { type: 'number', class: 'num', min: 200, max: 3000, value: st.txFreq ?? 1500, onchange: (e) => ftCmd('set', { txFreq: +e.target.value }) }), ' Hz'),
      h('span', {}, 'RX ' + (st.rxFreq ?? '')),
      h('button', { class: 'btn tiny', title: L('TX-Frequenz auf RX setzen', 'Set TX = RX'), onclick: () => ftCmd('set', { txFreq: st.rxFreq }) }, 'TX=RX'),
      h('button', { class: 'btn tiny' + (st.period === 0 ? ' on' : ''), onclick: () => ftCmd('set', { period: 0 }), title: L('Senden in geraden Schlitzen (00/30 s)', 'Transmit even slots') }, L('1.', '1st')),
      h('button', { class: 'btn tiny' + (st.period === 1 ? ' on' : ''), onclick: () => ftCmd('set', { period: 1 }), title: L('Senden in ungeraden Schlitzen (15/45 s)', 'Transmit odd slots') }, L('2.', '2nd')),
      h('label', {}, h('input', { type: 'checkbox', checked: st.auto !== false, onchange: (e) => ftCmd('set', { auto: e.target.checked }) }), ' Auto'),
      h('label', { class: 'lvl', title: L('Beim Flex folgt die Ausgangsleistung dem Pegel – auf ALC achten', 'Flex output follows this level – watch ALC') }, L('Pegel ', 'Level '),
        h('input', { type: 'range', min: 5, max: 100, value: st.level ?? 60, onpointerdown: () => { FT.drag = true; }, onpointerup: ftxLvlEnd, onpointercancel: ftxLvlEnd, oninput: (e) => ftxLevel(e.target), onchange: (e) => ftCmd('set', { level: +e.target.value }) }),
        h('span', { id: 'ftxLvlV' }, ' ' + (st.level ?? 60) + ' %')),
      h('button', { class: 'btn tiny' + (st.testing ? ' on danger' : ''), disabled: !ctl || st.sending, title: L('Prüfton 1500 Hz für 5 s senden', 'Send 1500 Hz test tone for 5 s'), onclick: () => st.testing ? ftCmd('halt') : ftCmd('test') }, st.testing ? L('Ton aus', 'Stop tone') : L('Prüfton', 'Test tone')),
      h('span', { class: 'muted' }, `${st.myCall || ''} ${st.myGrid || ''}`)));
  renderFtxList();
}
// FT8/FT4 umschalten und das Radio auf die Frequenz dieses Modus im aktuellen Band stellen
function ftxMode(md) {
  const st = FT.st || {}, a = act(), L = (de, en) => (LANG === 'de' ? de : en);
  // RTTY und FT8/FT4 schließen sich aus; lief eines, läuft das andere gleich weiter
  if (md === 'RTTY') { FT.sel = 'RTTY'; if (st.on) RT.cmd('start'); return renderFtx(); }
  if (RT.st && RT.st.on) { FT.sel = md; ftCmd('start', { mode: md }); } else
  if (st.on) ftCmd('set', { mode: md }); else { FT.sel = md; renderFtx(); }
  if (!a) return;
  const b = ANT_BANDS.find(([, lo, hi]) => a.freq / 1e6 >= lo && a.freq / 1e6 <= hi); if (!b) return;
  const hz = ((st.dials || {})[md] || {})[b[0]];
  if (!hz) return toast(L(`Für ${b[0]} keine ${md}-Frequenz hinterlegt`, `No ${md} frequency stored for ${b[0]}`));
  if (Math.abs(a.freq - hz) >= 500) ftxBand(hz);
}
function ftxBand(hz) {
  if (!radioCmd({ cmd: 'tune', hz })) return;
  if (S.radio.type !== 'flex') radioCmd({ cmd: 'digmode' });   // Mode für Digimodes aus dem Geräte-Setup + 3 kHz
  else { const mode = radioModeFor('dig', hz); const a = act(); if (mode && a && a.mode !== mode) radioCmd({ cmd: 'mode', mode }); }
  if (S.radio.caps.pan) radioCmd({ cmd: 'pan', center: hz + 1500, bandwidth: 20000 });
}
function renderFtxList() {
  const tb = $('#ftxTbl tbody'); if (!tb || !ftxVisible()) return;
  tb.innerHTML = '';
  const st = FT.st || {};
  for (const s of FT.slots) {
    tb.append(h('tr', { class: 'sep' }, h('td', { colspan: 5 }, `${s.time.slice(0, 2)}:${s.time.slice(2, 4)}:${s.time.slice(4)} · ${s.list.length} ${LANG === 'de' ? 'Dekodierungen' : 'decodes'}`)));
    for (const d of s.list) {
      const cls = [d.toMe ? 'tome' : '', d.cq ? 'cq' : '', d.newCtry ? 'newc' : d.newBand ? 'newb' : d.wkd ? 'wkd' : ''].join(' ');
      const tr = h('tr', { class: cls, title: d.from || '' },
        h('td', { class: 'mono r' }, (d.snr > 0 ? '+' : '') + d.snr), h('td', { class: 'mono r' }, d.dt.toFixed(1)), h('td', { class: 'mono r' }, d.freq), h('td', { class: 'mono msg' }, d.msg), h('td', { class: 'ctry' }, d.country || ''));
      // Klick oder Doppelklick = anrufen (zweiter Klick eines Doppelklicks zählt nicht), Umschalt + Klick = nur RX-Frequenz
      tr.onmousedown = (e) => { if (e.shiftKey || e.detail > 1) e.preventDefault(); };
      tr.onclick = (e) => {
        if (e.detail > 1) return;
        if (e.shiftKey) return ftCmd('set', { rxFreq: d.freq });
        if (!isCtl()) return toast(t('noControl'), 'warn');
        ftCmd('answer', { slot: s.slot, snr: d.snr, freq: d.freq, msg: d.msg });
      };
      tb.append(tr);
    }
  }
  if (!FT.slots.length) tb.append(h('tr', {}, h('td', { colspan: 5, class: 'muted small' }, st.on ? '…' : '')));
}
setInterval(() => {
  const el = $('#ftxClock'); if (!el) return;
  const s = ftxSlotInfo(); el.textContent = `${new Date(gwNow()).toISOString().slice(11, 19)} · ${s.idx % 2 ? '2.' : '1.'} ${s.within.toFixed(0).padStart(2, '0')}/${s.len}`;
  el.classList.toggle('tx', !!(FT.st && FT.st.sending));
}, 250);
