'use strict';
// Anpassbare Hauptansicht: Bereiche ein-/ausblenden und sortieren, Spektrumhöhe und FT8/Bedienung-Aufteilung ziehen,
// Schriftgröße, Vorlagen. Gespeichert pro Benutzer auf dem Gateway, getrennt für Handy/Tablet und PC.

const BLOCKS = ['top', 'amp', 'spec', 'ftx', 'ctl', 'rot'];
const BLOCK_NAMES = {
  de: { top: 'Frequenz & Leistung', amp: 'Endstufe (PGXL / OM2500A)', spec: 'Spektrum', ftx: 'FT8 / FT4 / RTTY', ctl: 'Bedienung', rot: 'Rotoren & Stacks' },
  en: { top: 'Frequency & power', amp: 'Amplifier (PGXL / OM2500A)', spec: 'Spectrum', ftx: 'FT8 / FT4 / RTTY', ctl: 'Controls', rot: 'Rotators & stacks' }
};
const PRESETS = {
  standard: { name: { de: 'Standard', en: 'Standard' }, order: ['top', 'amp', 'spec', 'ftx', 'ctl', 'rot'], hidden: [], specH: 230, split: 62, font: 100 },
  ft8: { name: { de: 'FT8', en: 'FT8' }, order: ['top', 'amp', 'spec', 'ftx', 'ctl', 'rot'], hidden: [], specH: 150, split: 70, font: 100 },
  ssb: { name: { de: 'SSB/CW', en: 'SSB/CW' }, order: ['top', 'amp', 'spec', 'ctl', 'rot', 'ftx'], hidden: ['ftx'], specH: 380, split: 62, font: 100 },
  compact: { name: { de: 'Kompakt (Handy)', en: 'Compact (phone)' }, order: ['top', 'spec', 'ctl', 'ftx', 'amp', 'rot'], hidden: ['amp'], specH: 150, split: 62, font: 100 }
};

const Layout = {
  cur: null, editing: false, saveT: null,
  dev() { return (matchMedia('(pointer: coarse)').matches || innerWidth < 760) ? 'mobile' : 'desktop'; },
  defaults() { return JSON.parse(JSON.stringify(PRESETS[this.dev() === 'mobile' ? 'compact' : 'standard'])); },
  normalize(l) {
    const d = this.defaults(); l = l && typeof l === 'object' ? l : {};
    const order = (Array.isArray(l.order) ? l.order : d.order).filter(b => BLOCKS.includes(b));
    for (const b of BLOCKS) if (!order.includes(b)) order.push(b);
    return {
      order: [...new Set(order)], hidden: (Array.isArray(l.hidden) ? l.hidden : d.hidden).filter(b => BLOCKS.includes(b)),
      specH: Math.max(80, Math.min(900, +l.specH || d.specH)), split: Math.max(25, Math.min(80, +l.split || d.split)),
      font: Math.max(90, Math.min(150, +l.font || d.font)), preset: l.preset || ''
    };
  },
  hidden(b) { return !this.cur || this.cur.hidden.includes(b); },
  async init() {
    this.cur = this.normalize(null);
    this.decorate(); this.initResize(); this.initBar(); this.apply();
    try { const r = await api('/api/me/layout?dev=' + this.dev()); if (r.layout) { this.cur = this.normalize(r.layout); this.apply(); } } catch {}
    $('#layoutBtn').onclick = () => this.setEdit(!this.editing);
    let lastDev = this.dev();
    addEventListener('resize', () => { const d = this.dev(); if (d !== lastDev) { lastDev = d; api('/api/me/layout?dev=' + d).then(r => { this.cur = this.normalize(r.layout); this.apply(); }).catch(() => {}); } else this.apply(); });
  },
  save() {
    clearTimeout(this.saveT);
    this.saveT = setTimeout(() => api('/api/me/layout?dev=' + this.dev(), { method: 'PUT', body: { layout: this.cur } }).catch(e => toast(e.message, 'error')), 500);
  },
  change(fn) { fn(this.cur); this.cur.preset = ''; this.apply(); this.save(); },
  // Bereiche anordnen, Größen setzen
  apply() {
    const l = this.cur; if (!l) return;
    const box = $('#blocks'); if (!box) return;
    const mobile = innerWidth < 760;
    const vis = (b) => !l.hidden.includes(b) && !(b === 'amp' && $('#b-amp').classList.contains('noamp') && !this.editing) && !(b === 'rot' && $('#b-rot').classList.contains('norot') && !this.editing);
    l.order.forEach((b, i) => {
      const el = $('#b-' + b); el.style.order = String(i * 2);
      el.classList.toggle('hidden', !this.editing && !vis(b));
      el.classList.toggle('blkoff', this.editing && l.hidden.includes(b));
      el.classList.remove('half', 'rest');
    });
    // FT8 und Bedienung nebeneinander, wenn sie direkt aufeinander folgen
    const fi = l.order.indexOf('ftx'), ci = l.order.indexOf('ctl'), sr = $('#splitResize');
    const pair = !mobile && Math.abs(fi - ci) === 1 && (this.editing || (vis('ftx') && vis('ctl')));
    sr.classList.toggle('hidden', !pair);
    if (pair) {
      const first = fi < ci ? 'ftx' : 'ctl', second = first === 'ftx' ? 'ctl' : 'ftx';
      const w = first === 'ftx' ? l.split : 100 - l.split;
      $('#b-' + first).classList.add('half'); $('#b-' + first).style.flexBasis = `calc(${w}% - 10px)`;
      $('#b-' + second).classList.add('rest'); $('#b-' + second).style.flexBasis = '0';
      sr.style.order = String(Math.min(fi, ci) * 2 + 1);
    }
    $('#specArea').style.height = l.specH + 'px';
    box.style.zoom = l.font / 100;
    $('#fontSl').value = l.font; $('#fontVal').textContent = l.font + ' %';
    const ps = $('#presetSel'); if (ps.dataset.lang !== LANG) { ps.dataset.lang = LANG; ps.innerHTML = ''; ps.append(h('option', { value: '' }, '–')); for (const [k, p] of Object.entries(PRESETS)) ps.append(h('option', { value: k }, p.name[LANG] || p.name.de)); }
    ps.value = l.preset || '';
    $('#layoutDev').textContent = this.dev() === 'mobile' ? (LANG === 'de' ? 'gilt für Handy/Tablet' : 'applies to phone/tablet') : (LANG === 'de' ? 'gilt für PC' : 'applies to PC');
    for (const b of BLOCKS) { const t = $('#b-' + b + ' > .blkbar .bn'); if (t) t.textContent = (BLOCK_NAMES[LANG] || BLOCK_NAMES.de)[b]; const eye = $('#b-' + b + ' > .blkbar .eye'); if (eye) eye.textContent = l.hidden.includes(b) ? '◌' : '👁'; }
    requestAnimationFrame(() => { if (typeof resizeCanvases === 'function') { resizeCanvases(); drawPan(); } });
  },
  // Werkzeugleiste je Bereich (nur im Bearbeitungsmodus sichtbar)
  decorate() {
    for (const b of BLOCKS) {
      const el = $('#b-' + b);
      const bar = h('div', { class: 'blkbar' },
        h('span', { class: 'bn' }),
        h('button', { class: 'btn tiny', title: '▲', onclick: () => this.move(b, -1) }, '▲'),
        h('button', { class: 'btn tiny', title: '▼', onclick: () => this.move(b, 1) }, '▼'),
        h('button', { class: 'btn tiny eye', onclick: () => this.change(l => { l.hidden = l.hidden.includes(b) ? l.hidden.filter(x => x !== b) : [...l.hidden, b]; }) }, '👁'));
      el.prepend(bar);
    }
  },
  move(b, d) { this.change(l => { const i = l.order.indexOf(b), j = i + d; if (j < 0 || j >= l.order.length) return; [l.order[i], l.order[j]] = [l.order[j], l.order[i]]; }); },
  setEdit(on) {
    this.editing = on; document.body.classList.toggle('editing', on);
    $('#editBar').classList.toggle('hidden', !on); $('#layoutBtn').classList.toggle('on', on);
    this.apply();
  },
  initBar() {
    $('#fontSl').oninput = (e) => this.change(l => { l.font = +e.target.value; });
    $('#presetSel').onchange = (e) => { const p = PRESETS[e.target.value]; if (!p) return; this.cur = this.normalize(JSON.parse(JSON.stringify(p))); this.cur.preset = e.target.value; this.apply(); this.save(); };
    $('#layoutReset').onclick = () => { this.cur = this.defaults(); this.cur.preset = this.dev() === 'mobile' ? 'compact' : 'standard'; this.apply(); this.save(); };
    $('#layoutDone').onclick = () => this.setEdit(false);
  },
  // Ziehen: Spektrumhöhe (unterer Rand) und Breite FT8/Bedienung
  initResize() {
    const drag = (el, onMove) => {
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault(); el.setPointerCapture(e.pointerId); el.classList.add('drag');
        const start = { x: e.clientX, y: e.clientY, l: JSON.parse(JSON.stringify(this.cur)) };
        const mv = (ev) => { onMove(ev, start); this.cur.preset = ''; this.apply(); };
        const up = () => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); el.classList.remove('drag'); this.save(); };
        el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
      });
    };
    const z = () => (this.cur.font || 100) / 100;
    drag($('#specResize'), (e, s) => { this.cur.specH = Math.max(80, Math.min(900, Math.round(s.l.specH + (e.clientY - s.y) / z()))); });
    drag($('#splitResize'), (e, s) => {
      const w = $('#blocks').getBoundingClientRect().width || 1;
      const fi = this.cur.order.indexOf('ftx'), ci = this.cur.order.indexOf('ctl'), sign = fi < ci ? 1 : -1;
      this.cur.split = Math.max(25, Math.min(80, Math.round(s.l.split + sign * (e.clientX - s.x) / w * 100)));
    });
  }
};
