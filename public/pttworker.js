'use strict';
// Zeitgeber der PTT und Abfrage des Fußschalters (Web Serial). Läuft getrennt von der Seite, weil Browser
// Zeitgeber einer Seite im Hintergrund auf 1 s und mehr strecken.
let beatT = null;
const POLL = 10, OPEN_MS = 30, DEAD_MS = 400;   // Abfrage, Entprellung beim Loslassen, längste Wartezeit auf eine Antwort
let want = false, port = null, gen = 0, retryT = null, down = false, armed = false, lastOk = 0, openSince = 0, state = '';

const now = () => performance.now();
const set = (s) => { if (s !== state) { state = s; postMessage({ foot: 'state', state }); } };
function release(lost) { if (down) { down = false; postMessage({ foot: 'up', lost: !!lost }); } }

async function closePort(p) { try { await p.setSignals({ requestToSend: false }); } catch {} try { await p.close(); } catch {} }
function drop(s) {   // Verbindung verloren oder beendet: PTT sofort aus
  gen++; release(true); armed = false; const p = port; port = null;
  if (p) closePort(p);
  set(s); clearTimeout(retryT); if (want) retryT = setTimeout(connect, 2000);
}
async function connect() {
  clearTimeout(retryT); if (!want || port) return;
  if (!self.navigator.serial) return set('unsupported');
  const my = ++gen; let p;
  try { p = (await navigator.serial.getPorts()).find(x => { const i = x.getInfo ? x.getInfo() : {}; return !(i.usbVendorId === 0x2192 && i.usbProductId === 0x0010); }); } catch { p = null; }
  if (my !== gen) return;
  if (!p) { set('noport'); retryT = setTimeout(connect, 2000); return; }
  try { await p.open({ baudRate: 9600 }); await p.setSignals({ requestToSend: true }); }
  catch { closePort(p); if (my === gen) { set('busy'); retryT = setTimeout(connect, 2000); } return; }
  if (my !== gen) return closePort(p);
  port = p; armed = false; down = false; openSince = 0; lastOk = now();
  p.addEventListener('disconnect', () => { if (port === p) drop('noport'); });
  poll(p, my);
}
async function poll(p, my) {
  while (my === gen) {
    let s; try { s = await p.getSignals(); } catch { if (my === gen) drop('noport'); return; }
    if (my !== gen) return;
    const t = lastOk = now();
    if (s.clearToSend) {
      openSince = 0;
      if (armed && !down) { down = true; postMessage({ foot: 'down' }); }   // erster Kontakt zählt sofort
    } else {
      if (!openSince) openSince = t;
      if (t - openSince >= OPEN_MS) { armed = true; release(false); }        // offen erst nach 30 ms ohne Kontakt
    }
    set(armed ? 'ready' : 'closed');   // closed = beim Verbinden schon geschlossen, erst loslassen
    await new Promise(r => setTimeout(r, POLL));
  }
}
setInterval(() => { if (port && now() - lastOk > DEAD_MS) drop('noport'); }, 100);
if (self.navigator.serial) navigator.serial.addEventListener('connect', () => { if (want && !port) connect(); });

onmessage = (e) => {
  const m = e.data;
  if (m.beat !== undefined) { clearInterval(beatT); beatT = m.beat ? setInterval(() => postMessage({ beat: 1 }), m.beat) : null; }
  if (m.after) setTimeout(() => postMessage({ after: m.id }), m.after);
  if (m.foot === 'on') { want = true; if (port) set(armed ? 'ready' : 'closed'); else connect(); }
  if (m.foot === 'off') { want = false; clearTimeout(retryT); drop('off'); }
  if (m.foot === 'reopen') { want = true; drop('noport'); clearTimeout(retryT); retryT = setTimeout(connect, 300); }
};
