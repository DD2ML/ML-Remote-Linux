// IMA-ADPCM, 4 bit/Sample. Jeder Block trägt seinen Startzustand (Prädiktor + Index),
// damit ein verlorenes Paket den Decoder nicht aus dem Tritt bringt.
// Wird identisch im Gateway (Node) und im Browser verwendet.
(function (root) {
  const IDX = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
  const STEP = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];

  class Encoder {
    constructor() { this.pred = 0; this.idx = 0; }
    // f32: Float32Array (-1..1), Länge gerade. Ergebnis: Uint8Array mit 4-Byte-Kopf.
    encode(f32, headerBytes) {
      const hb = headerBytes || 0;
      const n = f32.length & ~1;
      const out = new Uint8Array(hb + 4 + n / 2);
      out[hb] = this.pred & 0xff; out[hb + 1] = (this.pred >> 8) & 0xff; out[hb + 2] = this.idx; out[hb + 3] = 0;
      let pred = this.pred, idx = this.idx, o = hb + 4;
      for (let i = 0; i < n; i++) {
        let s = Math.round(f32[i] * 32767); if (s > 32767) s = 32767; else if (s < -32768) s = -32768;
        const step = STEP[idx]; let diff = s - pred; let code = 0;
        if (diff < 0) { code = 8; diff = -diff; }
        let delta = step >> 3;
        if (diff >= step) { code |= 4; diff -= step; delta += step; }
        if (diff >= step >> 1) { code |= 2; diff -= step >> 1; delta += step >> 1; }
        if (diff >= step >> 2) { code |= 1; delta += step >> 2; }
        pred += (code & 8) ? -delta : delta;
        if (pred > 32767) pred = 32767; else if (pred < -32768) pred = -32768;
        idx += IDX[code]; if (idx < 0) idx = 0; else if (idx > 88) idx = 88;
        if (i & 1) out[o++] |= code << 4; else out[o] = code;
      }
      this.pred = pred; this.idx = idx;
      return out;
    }
  }

  // bytes: Uint8Array ab Kopf (4 Byte Kopf + Daten). Ergebnis: Float32Array
  function decode(bytes, offset) {
    const off = offset || 0;
    let pred = (bytes[off] | (bytes[off + 1] << 8)); if (pred & 0x8000) pred -= 0x10000;
    let idx = bytes[off + 2]; if (idx > 88) idx = 88;
    const nb = bytes.length - off - 4;
    const out = new Float32Array(nb * 2);
    let o = 0;
    for (let b = 0; b < nb; b++) {
      const byte = bytes[off + 4 + b];
      for (let h = 0; h < 2; h++) {
        const code = h ? (byte >> 4) : (byte & 15);
        const step = STEP[idx];
        let delta = step >> 3;
        if (code & 4) delta += step; if (code & 2) delta += step >> 1; if (code & 1) delta += step >> 2;
        pred += (code & 8) ? -delta : delta;
        if (pred > 32767) pred = 32767; else if (pred < -32768) pred = -32768;
        idx += IDX[code]; if (idx < 0) idx = 0; else if (idx > 88) idx = 88;
        out[o++] = pred / 32768;
      }
    }
    return out;
  }

  const api = { Encoder, decode };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ADPCM = api;
})(typeof self !== 'undefined' ? self : this);
