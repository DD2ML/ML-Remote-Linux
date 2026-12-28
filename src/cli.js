'use strict';
// Hilfsbefehle für das Skript „ml-remote“ (laufen als Benutzer ml-remote, das Gateway ist dabei angehalten)
const cfgMod = require('./config'), auth = require('./auth');
const [cmd, arg] = process.argv.slice(2);
const stdin = () => require('fs').readFileSync(0, 'utf8').replace(/\r?\n$/, '');
try {
  if (cmd === 'password') {
    const pw = stdin(), u = auth.getUser(arg);
    if (u) { if (pw.length < 8) throw new Error('Passwort mindestens 8 Zeichen'); auth.updateUser(arg, { password: pw }); console.log(`Passwort von ${arg} geändert.`); }
    else if (!auth.hasUsers()) { auth.createUser({ name: arg, call: '', role: 'admin', tx: true, password: pw }); console.log(`Admin ${arg} angelegt.`); }
    else throw new Error(`Benutzer ${arg} gibt es nicht. Vorhanden: ${auth.listUsers().map(x => x.name).join(', ')}`);
  } else if (cmd === 'port') {
    const p = +arg, c = cfgMod.load(); if (!Number.isInteger(p) || p < 1024 || p > 65535) throw new Error('Port zwischen 1024 und 65535 angeben');
    if (c.https.enabled && c.https.port === p) throw new Error(`Port ${p} ist schon für HTTPS eingetragen`);
    c.http.port = p; cfgMod.save(c); console.log(`Port ${p} eingetragen.`);
  } else if (cmd === 'show') { const c = cfgMod.load(); console.log(`${c.http.port} ${c.https.enabled ? c.https.port : 0} ${auth.hasUsers() ? 1 : 0}`); }
  else throw new Error('Unbekannter Befehl');
} catch (e) { console.error(e.message); process.exit(1); }
