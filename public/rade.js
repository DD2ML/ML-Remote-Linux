'use strict';
// Digitale Sprache RADE V2: Auswahl über die Betriebsart, Anzeige unter der Frequenz. Modem und Sprachcodec laufen auf dem Gateway.
const RD = {
  st: null, L: (de, en) => (LANG === 'de' ? de : en),
  on() { return !!(this.st && this.st.on); },
  onStatus(m) {
    const was = this.on(); this.st = m; this.render();
    if (was !== this.on()) { const a = act(); if (a) { $('#modeSel').value = m.on ? 'RADE' : a.mode; $('#qMode').value = m.on ? 'FREEDV' : logModeOf(a.mode); } Audio_.setMicGain(); updateQFreq(); renderVfoB(); }
  },
  render() {
    const m = this.st, L = this.L; $('#radeBar').classList.toggle('hidden', !this.on()); if (!this.on()) return;
    const s = $('#rdSync'); s.textContent = m.sending ? L('Senden', 'Transmitting') : m.sync ? L('Synchron', 'In sync') : L('kein Signal', 'no signal'); s.classList.toggle('good', !!m.sync && !m.sending); s.classList.toggle('tx', !!m.sending);
    const v = m.sync && !m.sending; $('#rdSnr').textContent = v ? `SNR ${m.snr} dB` : ''; $('#rdOff').textContent = v ? `${m.foff > 0 ? '+' : ''}${m.foff} Hz` : '';
    // Ton zu hoch = Empfänger steht zu tief (oberes Seitenband)
    $('#rdHint').textContent = m.sending || !m.mis ? '' : m.mis > 0 ? L('▲ höher abstimmen', '▲ tune up') : L('▼ tiefer abstimmen', '▼ tune down');
    $('#rdCall').textContent = m.call || ''; $('#rdCall').title = L('Rufzeichen der Gegenstation', 'Call sign of the other station');
    $('#rdQlbl').textContent = L('Ohne Signal', 'No signal'); const q = $('#rdQuiet'); q.options[0].textContent = L('Rauschen', 'noise'); q.options[1].textContent = L('Stille', 'silence'); if (document.activeElement !== q) q.value = m.quiet ? '1' : '0'; q.disabled = !isCtl();
    const p = m.rep || { state: 'off' }, st = { connecting: ['verbindet …', 'connecting …'], ok: ['sichtbar', 'visible'], refused: ['abgelehnt', 'refused'], error: ['keine Verbindung', 'no connection'], data: ['Rufzeichen oder Locator im Profil fehlt', 'callsign or locator missing in profile'] }[p.state];
    $('#rdRep').checked = !!p.on; $('#rdRep').disabled = !isCtl(); $('#rdRepL').textContent = 'FreeDV Reporter'; $('#rdRepL').parentNode.title = L('Zeigt Rufzeichen, Locator, Frequenz und Sendezustand öffentlich auf qso.freedv.org, solange RADE läuft', 'Shows callsign, locator, frequency and transmit state publicly on qso.freedv.org while RADE is running');
    const e = $('#rdRepS'); e.textContent = st ? L(...st) + (p.state === 'refused' && p.why ? ': ' + p.why : '') : ''; e.title = p.why || ''; e.classList.toggle('good', p.state === 'ok'); e.classList.toggle('bad', ['refused', 'error', 'data'].includes(p.state));
  },
  init() { $('#rdQuiet').onchange = (e) => { wsSend({ t: 'rade', action: 'set', quiet: e.target.value === '1' }); e.target.blur(); }; $('#rdRep').onchange = (e) => { wsSend({ t: 'rade', action: 'set', reporter: e.target.checked }); e.target.blur(); }; }
};
