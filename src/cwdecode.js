'use strict';
// Paddle als Text: macht aus Tastflanken Zeichen für den Textpuffer des WinKeyers.
// Tempo: Vorgabe des Bedien-Clients, an die gemessenen Punkte/Striche angepasst.
const { MORSE } = require('./morse');
const TAB = new Map(Object.entries(MORSE).map(([c, p]) => [p, c]));

// Punkt-Strich-Folge → { text } oder { merge: 'SK' } (zwei Zeichen ohne Pause, WinKeyer-Befehl 1B) oder null
function lookup(els) {
  if (TAB.has(els)) return { text: TAB.get(els) };
  for (let i = els.length - 1; i > 0; i--) {
    const a = TAB.get(els.slice(0, i)), b = TAB.get(els.slice(i));
    if (a && b && /[A-Z0-9]/.test(a) && /[A-Z0-9]/.test(b)) return { merge: a + b };
  }
  return null;
}

class PaddleText {
  constructor(wpm, out) { this.wpm = wpm; this.out = out; this.reset(); }
  reset() { clearTimeout(this.t); this.els = ''; this.dn = null; this.up = null; this.start = 0; this.space = false; this.dot = 0; }
  key(down, at) {
    clearTimeout(this.t);
    if (down) {
      if (this.dn !== null) return;
      const gap = this.up === null ? Infinity : at - this.up;
      if (!this.dot || gap > 3000) this.dot = 1200 / Math.max(5, Math.min(60, this.wpm() || 25));
      if (this.els && gap >= 2 * this.dot) this.flush();      // Zeichen war schon zu Ende, Zeitgeber kam nur zu spät
      if (!this.els) { this.start = at; this.space = gap >= 5 * this.dot && gap < 25 * this.dot; }
      this.dn = at; return;
    }
    if (this.dn === null) return;
    const d = at - this.dn, dit = d < 2 * this.dot; this.dn = null; this.up = at;
    this.dot = Math.max(20, Math.min(240, this.dot * 0.7 + (dit ? d : d / 3) * 0.3));
    this.els += dit ? '.' : '-';
    this.t = setTimeout(() => this.flush(), 2 * this.dot);
  }
  flush() {
    clearTimeout(this.t); const els = this.els; this.els = ''; if (!els) return;
    this.out({ els, ...(lookup(els) || {}), space: this.space, start: this.start, dot: this.dot });
  }
}
module.exports = { PaddleText, lookup };
