'use strict';
// RTTY im FT8-Fenster: dekodierter Text, Abstimmanzeige, Rauschsperre, Grab-Fenster (EINFG) und Senden über die RTTY-Makros. Der Decoder läuft auf dem Gateway.
const RT = {
  st: null, sq: 9, run: false, runHz: 0, calls: [], word: '', last: null, drag: false,
  L: (de, en) => (LANG === 'de' ? de : en),
  // RTTY läuft und das Radio steht in dessen Mode
  active() { const a = act(); return !!(this.st && this.st.on && a && a.mode === this.st.mode); },
  // RTTY-Mode, aber Decoder noch nicht gestartet: F-Tasten senden dort nichts
  idle() { const a = act(); return !!a && /^RTTY/.test(a.mode) && !this.active(); },
  markHz(hz) { return this.st && this.st.off ? hz - this.st.off : hz; },
  cmd(action, o) { wsSend({ t: 'rtty', action, ...(o || {}) }); },
  shown() { return !!(this.st && this.st.on) || (FT.sel === 'RTTY' && !(FT.st && FT.st.on)); },
  onStatus(m) { const was = this.active(); this.st = m; if (m.on) FT.sel = null; else if (was) FT.sel = 'RTTY'; if (!m.on) this.setRun(false); this.sync(); renderFtx(); },
  // Mode-abhängige Stellen nachziehen: Makros, Logmodus, RST
  sync() { const k = this.active(); if (k === this.wasActive) return; this.wasActive = k; const a = act(); renderMacros(); if (a) $('#qMode').value = k ? 'RTTY' : logModeOf(a.mode); rstDefault(); updateQFreq(); },
  onRadio() { this.sync(); const a = act(); if (this.run && a && Math.abs(a.freq - this.runHz) > 100) this.setRun(false); },
  onRadioChange() { this.st = null; this.calls = []; this.word = ''; this.setRun(false); const o = $('#rtText'); if (o) o.replaceChildren(); this.renderGrab(); },
  setRun(on) { const a = act(); this.run = !!on; this.runHz = a ? a.freq : 0; $$('#rtRun button').forEach(b => b.classList.toggle('on', (b.dataset.v === '1') === this.run)); },

  // ---------- Empfang ----------
  // Rufzeichen: Landeskenner, Ziffer(n), Endung mit Buchstaben, wahlweise mit Vor- oder Nachsatz
  isCall(w) { return /^(?:[A-Z0-9]{1,4}\/)?(?:[A-Z]{1,2}|[A-Z]\d|\d[A-Z]{1,2})\d{1,4}[A-Z]{1,4}(?:\/[A-Z0-9]{1,4})?$/.test(w); },
  own(w) { const me = [S.me && S.me.call, S.stationCfg.callsign].filter(Boolean).map(x => x.toUpperCase()); return me.includes(w) || w.split('/').some(p => me.includes(p)); },
  // Pegel unter der Rauschsperre: Zeichen fällt weg (und trennt Wörter)
  onRx(m) { let s = ''; for (let i = 0; i < m.s.length; i++) s += m.l[i] >= this.sq ? m.s[i] : '\0'; for (const ch of s) this.put(ch); this.trim(); },
  put(ch) {
    const o = $('#rtText'); if (!o) return;
    if (ch === '\0') return this.endWord();
    if (/[A-Z0-9\/]/.test(ch)) { this.word += ch; if (!this.span) { this.span = h('span', {}); o.append(this.span); } this.span.textContent = this.word; return; }
    this.endWord(); if (ch === '\r') return; if (ch === '\n') { if (!/\n$/.test(o.textContent)) o.append('\n'); return; } o.append(ch);
  },
  endWord() {
    const w = this.word, sp = this.span; this.word = ''; this.span = null; if (!w || !this.isCall(w) || this.own(w)) return;
    sp.className = 'rtcall'; sp.title = this.L('Klick: übernehmen (in CQ auch F5 + F2 senden)', 'Click: take over (in CQ also send F5 + F2)'); sp.onclick = () => this.pick(w, this.run);
    this.calls = [w, ...this.calls.filter(x => x !== w)].slice(0, 12); this.renderGrab();
  },
  onTx(m) { this.endWord(); const o = $('#rtText'); if (!o) return; if (o.textContent && !/\n$/.test(o.textContent)) o.append('\n'); o.append(h('span', { class: 'rttx' }, m.s), '\n'); this.trim(); },
  trim() { const o = $('#rtText'); if (!o) return; const bottom = o.scrollHeight - o.scrollTop - o.clientHeight < 60; while (o.childNodes.length > 1500) o.firstChild.remove(); if (bottom || !this.hold) o.scrollTop = o.scrollHeight; },
  renderGrab() {
    const g = $('#rtGrab'); if (!g) return;
    g.replaceChildren(...(this.calls.length ? this.calls.map((c, i) => h('button', { class: 'btn' + (i ? '' : ' first'), onclick: () => this.pick(c, this.run) }, c)) : [h('div', { class: 'muted small' }, '–')]));
  },

  // ---------- Rufzeichen übernehmen und antworten ----------
  pick(call, send) {
    if (send && !isCtl()) return toast(t('noControl'), 'warn');
    if (send && S.st.tx) return;
    $('#qCall').value = call; checkCall(); if ($('#p-logp').classList.contains('hidden') || !$('#p-logp').offsetParent) showTab('logp');
    if (send) { const s = callSeq(); if (s) { say(s); esmCall = call; } $('#qRstR').focus(); $('#qRstR').select(); }
  },
  // EINFG: neuestes Rufzeichen aus dem Grab-Fenster, immer mit F5 + F2
  grab() { if (this.calls.length) this.pick(this.calls[0], true); },

  // ---------- Anzeige ----------
  onLevel(m) {
    if (!ftxVisible() || !$('#rtFill')) return;
    $('#rtFill').style.width = Math.max(0, Math.min(100, m.db / 30 * 100)) + '%'; $('#rtFill').classList.toggle('open', m.db >= this.sq);
    $('#rtDb').textContent = m.quiet ? this.L('kein Audio', 'no audio') : m.db.toFixed(0) + ' dB';
    // schneller Anstieg, langsamer Abfall: ruhige Linie, kurze Signale bleiben sichtbar. Ohne Audio leer
    const n = m.sp.length, lv = this.lv && this.lv.length === n ? this.lv : (this.lv = new Float32Array(n));
    for (let i = 0; i < n; i++) { const v = m.quiet ? 0 : (m.sp.charCodeAt(i) - 35) / 2; lv[i] = v > lv[i] ? lv[i] * 0.45 + v * 0.55 : lv[i] * 0.82 + v * 0.18; }
    this.drawSpec();
  },
  // Spektrumlinie ±310 Hz um die Mitte der Töne; Mark und Space liegen je 85 Hz daneben
  drawSpec() {
    const c = $('#rtSpec'), dpr = devicePixelRatio || 1, W = Math.round(c.clientWidth * dpr), H = Math.round(c.clientHeight * dpr); if (!W || !H) return;
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const g = c.getContext('2d'), lv = this.lv, n = lv.length, inv = this.st && this.st.inv, y = (i) => H - 2 * dpr - Math.min(1, lv[i] / 38) * (H - 6 * dpr);
    g.clearRect(0, 0, W, H); g.lineWidth = dpr; g.strokeStyle = '#1d2834';
    for (let k = 1; k < 4; k++) { const q = Math.round(H * k / 4) + 0.5; g.beginPath(); g.moveTo(0, q); g.lineTo(W, q); g.stroke(); }
    const path = () => { for (let i = 0; i < n; i++) g.lineTo(i / (n - 1) * W, y(i)); };
    g.beginPath(); g.moveTo(0, H); path(); g.lineTo(W, H); g.fillStyle = 'rgba(62,220,130,.16)'; g.fill();
    g.beginPath(); path(); g.strokeStyle = '#4be08a'; g.lineWidth = 1.6 * dpr; g.lineJoin = 'round'; g.stroke();
    g.strokeStyle = g.fillStyle = '#ffd166'; g.lineWidth = dpr; g.font = `${11 * dpr}px system-ui`; g.textAlign = 'left';
    for (const [f, s] of [[-85, inv ? 'S' : 'M'], [85, inv ? 'M' : 'S']]) { const q = Math.round((f + 310) / 620 * W) + 0.5; g.beginPath(); g.moveTo(q, 0); g.lineTo(q, H); g.stroke(); g.fillText(s, q + 4 * dpr, 11 * dpr); }
  },
  render() {
    const box = $('#rttyBox'), on = this.shown(), L = this.L; if (!box) return on;
    $('#ftxHead').classList.toggle('hidden', on); $('.ftxwrap').classList.toggle('hidden', on); $('#ftxFoot').classList.toggle('hidden', on); box.classList.toggle('hidden', !on);
    if (!on) return false;
    const st = this.st || {}, ctl = isCtl();
    $('#rtTop').replaceChildren(h('b', { class: 'ftxtitle' }, 'RTTY'),
      ...['FT8', 'FT4', 'RTTY'].map(md => h('button', { class: 'btn' + (md === 'RTTY' ? ' on' : ''), disabled: !ctl, onclick: () => ftxMode(md) }, md)),
      h('button', { class: 'btn ' + (st.on ? 'danger' : 'primary'), disabled: !ctl, onclick: () => this.cmd(st.on ? 'stop' : 'start') }, st.on ? L('Stopp', 'Stop') : L('Start', 'Start')),
      h('span', { class: 'small muted' }, `${st.name || ''} · ${st.fsk ? 'FSK' : 'AFSK'} · Mark ${st.mark || ''} Hz`), st.fsk && st.err ? h('span', { class: 'small', style: 'color:var(--bad)' }, '⚠ ' + st.err) : '',
      h('span', { class: 'grow' }), h('span', { class: 'small', style: 'color:var(--bad);font-weight:700' }, st.sending ? L('SENDET', 'TX') : st.on && !this.active() ? L(`Radio steht nicht auf ${st.name}`, `Radio is not in ${st.name}`) : ''));
    $('#rtInv').checked = !!st.inv; $('#rtInv').disabled = !ctl; if (!this.drag) $('#rtLvl').value = st.level ?? 60; $('#rtLvl').disabled = !ctl; $('#rtLvlV').textContent = $('#rtLvl').value + ' %'; $('#rtLvlBox').classList.toggle('hidden', !!st.fsk);
    $('#rtSend').disabled = !ctl || !st.on; $('#rtHalt').disabled = !st.sending; $('#rtSq').value = this.sq;
    const mb = $('#rtMacros'); mb.replaceChildren(...macrosFor('rtty').map(([l, x], i) => h('button', { class: 'btn', title: x, disabled: !ctl || !this.active(), onclick: () => sendMacro(i) }, h('b', {}, 'F' + (i + 1)), l)));
    return true;
  },
  async load() { try { const r = await api('/api/me/rtty'); if (r.rtty) this.sq = r.rtty.sq; } catch {} $('#rtSq').value = this.sq; },
  init() {
    const send = () => { const v = $('#rtIn').value.trim(); if (v) { this.cmd('send', { text: expand(v) }); $('#rtIn').value = ''; } };
    $('#rtSend').onclick = send; $('#rtIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } });
    $('#rtHalt').onclick = () => this.cmd('halt'); $('#rtClear').onclick = () => { $('#rtText').replaceChildren(); this.word = ''; this.span = null; this.calls = []; this.renderGrab(); };
    $('#rtInv').onchange = () => this.cmd('set', { inv: $('#rtInv').checked });
    $('#rtSq').oninput = () => { this.sq = +$('#rtSq').value; }; $('#rtSq').onchange = () => api('/api/me/rtty', { method: 'PUT', body: { sq: this.sq } }).catch(e => toast(e.message, 'error'));
    $('#rtLvl').onpointerdown = () => { this.drag = true; }; $('#rtLvl').oninput = () => { $('#rtLvlV').textContent = $('#rtLvl').value + ' %'; }; $('#rtLvl').onchange = () => { this.drag = false; this.cmd('set', { level: +$('#rtLvl').value }); };
    $$('#rtRun button').forEach(b => { b.onclick = () => this.setRun(b.dataset.v === '1'); });
    $('#rtMacEdit').onclick = () => openMacros('rtty');
    const o = $('#rtText'); o.addEventListener('scroll', () => { this.hold = o.scrollHeight - o.scrollTop - o.clientHeight > 60; });
    window.addEventListener('keydown', (e) => { if (e.key !== 'Insert' || e.ctrlKey || e.shiftKey || e.altKey || S.view === 'admin' || !this.active() || pttCode(e) === PTT.key.code || document.querySelector('dialog[open]')) return; e.preventDefault(); if (!e.repeat) this.grab(); });
    this.setRun(false); this.renderGrab();
  }
};
