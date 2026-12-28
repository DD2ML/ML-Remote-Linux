'use strict';
// VITA-49-Pakete, wie FlexRadio sie verwendet.

const FLEX_OUI = 0x001C2D;
const PCC = { METER: 0x8002, FFT: 0x8003, WATERFALL: 0x8004, OPUS: 0x8005, AUDIO_F32: 0x03E3, AUDIO_I16: 0x0123, DISCOVERY: 0xFFFF };

function parse(buf) {
  if (buf.length < 8) return null;
  const w0 = buf.readUInt32BE(0);
  const type = w0 >>> 28;
  const hasClass = (w0 >>> 27) & 1;
  const hasTrailer = (w0 >>> 26) & 1;
  const tsi = (w0 >>> 22) & 3;
  const tsf = (w0 >>> 20) & 3;
  const count = (w0 >>> 16) & 15;
  const sizeWords = w0 & 0xffff;
  let o = 4;
  let streamId = 0;
  if (type === 1 || type === 3) { streamId = buf.readUInt32BE(o); o += 4; }
  let oui = 0, icc = 0, pcc = 0;
  if (hasClass) { oui = buf.readUInt32BE(o) & 0xffffff; icc = buf.readUInt16BE(o + 4); pcc = buf.readUInt16BE(o + 6); o += 8; }
  if (tsi) o += 4;
  if (tsf) o += 8;
  let end = Math.min(buf.length, sizeWords * 4 || buf.length);
  if (hasTrailer) end -= 4;
  if (end < o) return null;
  return { type, streamId, oui, icc, pcc, count, payload: buf.subarray(o, end) };
}

// Baut ein IF-Datenpaket mit Stream-ID (für DAX-TX-Audio)
function buildAudio(streamId, count, f32stereoBE /* Buffer */, pcc) {
  const words = 7 + f32stereoBE.length / 4;
  const b = Buffer.alloc(28 + f32stereoBE.length);
  const w0 = (1 << 28) | (1 << 27) | (0 << 26) | (3 << 22) | (1 << 20) | ((count & 15) << 16) | (words & 0xffff);
  b.writeUInt32BE(w0 >>> 0, 0);
  b.writeUInt32BE(streamId >>> 0, 4);
  b.writeUInt32BE(FLEX_OUI, 8);
  b.writeUInt16BE(0x534C, 12);
  b.writeUInt16BE(pcc || PCC.AUDIO_F32, 14);
  // Zeitstempel (integer + fractional) bleiben 0
  f32stereoBE.copy(b, 28);
  return b;
}

module.exports = { parse, buildAudio, PCC, FLEX_OUI };
