'use strict';
// Holt libft4222.so (FTDI, für das Scope des FT-710, enthält auch D2XX), falls sie fehlt. FTDIs Webseite sperrt Abrufe durch Programme,
// deshalb kommt sie aus dem PyPI-Paket ft4222 1.14.0. Paket und Datei sind über ihre SHA-256-Prüfsummen festgelegt:
// Stimmt eine nicht, wird nichts gespeichert.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const NAME = 'libft4222.so', ENTRY = 'ft4222/' + NAME, MAX = 5e6;
const PKG = {
  url: 'https://files.pythonhosted.org/packages/b9/4d/bdcf9330a7053a9508e31162d02594653b1d28e3e4283903ddbbfe8a62e1/ft4222-1.14.0-cp312-cp312-manylinux2014_aarch64.manylinux_2_17_aarch64.manylinux_2_28_aarch64.whl',
  sha: '9c254d781523c0a02cd26ff113a5a96d56c5b5991b433bfc4ca79820fccaa45f', dll: '85663df63f882b715971789bfee77450f182997bd59eab3af87f06c9b53c97d2'
};
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// Eine Datei aus einem ZIP-Archiv (ein Wheel ist ein ZIP) über das Inhaltsverzeichnis am Ende
function unzip(z, name) {
  const e = z.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6])); if (e < 0) throw new Error('Paket ist kein ZIP');
  let p = z.readUInt32LE(e + 16);
  for (let n = z.readUInt16LE(e + 10); n > 0; n--) {
    const nl = z.readUInt16LE(p + 28);
    if (z.toString('utf8', p + 46, p + 46 + nl) === name) {
      const o = z.readUInt32LE(p + 42), s = o + 30 + z.readUInt16LE(o + 26) + z.readUInt16LE(o + 28), d = z.subarray(s, s + z.readUInt32LE(p + 20));
      return z.readUInt16LE(p + 10) === 8 ? zlib.inflateRawSync(d, { maxOutputLength: MAX }) : d;
    }
    p += 46 + nl + z.readUInt16LE(p + 30) + z.readUInt16LE(p + 32);
  }
  throw new Error(name + ' nicht im Paket');
}

async function load(dir, pkg) {
  const r = await fetch(pkg.url, { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const z = Buffer.from(await r.arrayBuffer());
  if (sha(z) !== pkg.sha) throw new Error('Prüfsumme des Pakets stimmt nicht');
  const d = unzip(z, ENTRY);
  if (sha(d) !== pkg.dll) throw new Error('Prüfsumme der Datei stimmt nicht');
  const f = path.join(dir, NAME), t = f + '.neu';
  fs.writeFileSync(t, d);
  try { fs.renameSync(t, f); } catch (e) { try { fs.unlinkSync(t); } catch {} throw e; }
}

let busy = null;   // auch bei mehreren FT-710 nur ein Download zugleich
function fetchLib(dir, pkg = PKG) { return busy || (busy = load(dir, pkg).finally(() => { busy = null; })); }

module.exports = { fetchLib, NAME, PKG };
