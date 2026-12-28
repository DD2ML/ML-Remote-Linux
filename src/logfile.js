'use strict';
// Schreibt alle Konsolenausgaben zusätzlich nach <Datenordner>\ml-remote.log (rotiert bei 2 MB).
const fs = require('fs');
const path = require('path');
const util = require('util');

function setup(dataDir) {
  let file;
  try { fs.mkdirSync(dataDir, { recursive: true }); file = path.join(dataDir, 'ml-remote.log'); } catch { return null; }
  try { if (fs.statSync(file).size > 2 * 1024 * 1024) fs.renameSync(file, file + '.1'); } catch {}
  const write = (lvl, args) => {
    const line = `${new Date().toISOString().replace('T', ' ').slice(0, 19)} ${lvl} ${util.format(...args)}\n`;
    try { fs.appendFileSync(file, line); } catch {}
  };
  const ol = console.log.bind(console), oe = console.error.bind(console);
  console.log = (...a) => { ol(...a); write('INFO ', a); };
  console.error = (...a) => { oe(...a); write('ERROR', a); };
  return file;
}

module.exports = { setup };
