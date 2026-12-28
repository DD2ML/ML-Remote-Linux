'use strict';
// Test zu lines.c: DTR/RTS dürfen nach dem Öffnen nicht anstehen, CW muss trotzdem tasten, am Ende ist alles aus. Aufruf: node lines.js PAKETORDNER
const fs = require('fs'), path = require('path'), cp = require('child_process');
if (!process.env.LINES_KID) {
  const mode = process.env.LINES_TEST, r = cp.spawnSync(process.execPath, [__filename, process.argv[2]], { env: { ...process.env, LINES_KID: '1' }, encoding: 'utf8', timeout: 20000 });
  const all = r.stderr.split('\n'), L = all.filter(l => l.startsWith('L ')).map(l => l.split(' ')), say = all.filter(l => l.startsWith('LOG ')), st = all.filter(l => l.startsWith('ST ')), bad = [];
  const cw = all.indexOf('-- CW'), end = all.indexOf('-- ENDE'), on = (l) => /^L \S+ (1 \d|\d 1)$/.test(l), pre = all.slice(0, cw), opened = L.filter(x => x[1] === 'auf').length;
  if (opened !== 1) bad.push(`Port ${opened}-mal geöffnet`);
  if (mode === 'defekt') { if (!/geschlossen/.test(say.join())) bad.push('keine Meldung'); if (!L.some(x => x[1] === 'zu')) bad.push('Port nicht geschlossen'); if (!/geschlossen/.test(st.join())) bad.push('kein Fehler im Status'); if (all.slice(cw).some(on)) bad.push('Tastung trotz Fehler'); }
  else {
    if (pre.filter(on).length !== 1 || !/^L aus 0 0$/.test(pre[pre.findIndex(on) + 1])) bad.push('DTR/RTS nach dem Öffnen nicht sofort aus');
    if (all.slice(cw, end).filter(l => l === 'L set 1 0').length !== 1) bad.push('CW-Punkt nicht getastet'); if (say.length) bad.push('unerwartete Meldung');
  }
  const last = L[L.length - 1]; if (!last || last[1] !== 'zu' || last[2] !== '0' || last[3] !== '0') bad.push('am Ende nicht aus');
  if (bad.length) { console.log(r.stderr); console.log('FEHLER DTR/RTS (' + mode + '): ' + bad.join(', ')); process.exit(1); }
  console.log(`DTR/RTS in Ordnung (${mode})`); process.exit(0);
}
const { Keying } = require(path.join(path.resolve(process.argv[2]), 'src', 'keying.js')), out = (t) => fs.writeSync(2, t + '\n');
const k = new Keying({ cwMode: 'com', cwPort: '/dev/lines-test', cwLine: 'DTR', pttMode: 'cat' }, (m) => out('LOG ' + m)); k.on('status', () => out('ST ' + k.status().error)); k.start();
setTimeout(() => { out('-- CW'); k.cwSend('E', 25); }, 4000); setTimeout(() => { out('-- ENDE'); k.stop(); }, 4700); setTimeout(() => process.exit(), 5300);
