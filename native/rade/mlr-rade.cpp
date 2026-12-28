// Hilfsprogramm von ML-Remote für RADE V2 (FreeDV). Verwendet librade mit Opus und den Rufzeichen-Codec aus freedv-backend (alle BSD, siehe LICENSE-*.txt).
// Nachrichten in beide Richtungen: Art (1 Byte), Länge (uint32 LE), Daten. Ton immer 12 kHz, mono, int16 LE.
//  hinein: 'R' Empfangston, 'Z' Empfänger neu beginnen, 'B' Durchgang beginnt (Daten: Rufzeichen), 'T' Mikrofon, 'E' Durchgang zu Ende, 'Q' Ende
//  heraus: 'S' Sprache, 'M' Sendesignal (halber Pegel, damit einzelne Spitzen über 1,0 nicht abgeschnitten werden), 'F' Sendesignal vollständig, 'I' Status (Text), 'C' Rufzeichen der Gegenstation, 'V' bereit
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>
#include "rade_api.h"
#include "rade_speech.h"
#include "text/rade_text.h"
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

static void out(char k, const void *d, uint32_t n) {
  uint8_t h[5] = { (uint8_t)k, (uint8_t)n, (uint8_t)(n >> 8), (uint8_t)(n >> 16), (uint8_t)(n >> 24) };
  fwrite(h, 1, 5, stdout); if (n) fwrite(d, 1, n, stdout); fflush(stdout);
}
static void outPcm(char k, const std::vector<float> &v) {
  if (v.empty()) return; std::vector<int16_t> s(v.size());
  for (size_t i = 0; i < v.size(); i++) { float x = std::round(v[i] * 32767.0f); s[i] = (int16_t)(x > 32767 ? 32767 : x < -32768 ? -32768 : x); }
  out(k, s.data(), (uint32_t)(s.size() * 2));
}
// Rate im Verhältnis L/M ändern (gefenstertes sinc, 24 Nulldurchgänge je Seite)
class Resamp {
  int L, M, N, ph = 0; std::vector<float> h, x;
public:
  Resamp(int l, int m, int half = 24) : L(l), M(m) {
    int big = L > M ? L : M; double fc = 0.47 / big; N = 2 * half * big / L; if (N < 2 * half) N = 2 * half; int n = N * L; h.resize(n); double mid = (n - 1) / 2.0;
    for (int i = 0; i < n; i++) { double t = i - mid, w = 0.42 + 0.5 * std::cos(M_PI * t / (n / 2.0)) + 0.08 * std::cos(2 * M_PI * t / (n / 2.0)); h[i] = (float)(L * (std::fabs(t) < 1e-9 ? 2 * fc : std::sin(2 * M_PI * fc * t) / (M_PI * t)) * w); }
    x.assign(N, 0.0f);
  }
  void reset() { x.assign(N, 0.0f); ph = 0; }
  void run(const float *in, int n, std::vector<float> &o) {
    for (int i = 0; i < n; i++) {
      memmove(&x[0], &x[1], (N - 1) * sizeof(float)); x[N - 1] = in[i];
      for (; ph < L; ph += M) { float s = 0; for (int k = 0; k < N; k++) s += h[ph + k * L] * x[N - 1 - k]; o.push_back(s); }
      ph -= L;
    }
  }
};
static std::string heard;
static void onText(rade_text_t, const char *t, int n, void *) { heard.assign(t, n); }
static bool rd(void *p, size_t n) { return fread(p, 1, n, stdin) == n; }

int main() {
#ifdef _WIN32
  _setmode(_fileno(stdin), _O_BINARY); _setmode(_fileno(stdout), _O_BINARY);
#endif
  rade_initialize();
  char none[1] = "";
  struct rade *r = rade_open(none, RADE_MODE_V2 | RADE_VERBOSE_0);
  rade_speech_enc *enc = rade_speech_enc_open(); rade_speech_dec *dec = rade_speech_dec_open(); rade_text_t rxt = rade_text_create(), txt = rade_text_create();
  if (!r || !enc || !dec) return 2;
  for (rade_text_t t : { rxt, txt }) rade_text_enable_stats_output(t, 0);
  rade_text_enable_rx_combine_confirm(rxt, 1); rade_text_set_rx_callback(rxt, onText, nullptr);
  const int NF = rade_n_features_in_out(r), F = RADE_SPEECH_NB_FEATURES, FS = RADE_SPEECH_FRAME_SAMPLES;
  std::vector<RADE_COMP> rxb(rade_nin_max(r)), txb(rade_n_tx_out(r)), eoo(rade_n_tx_eoo_out(r));
  std::vector<float> feat(NF), txf, modem, mic; Resamp dn(2, 3), sp(3, 4), up(4, 3), mo(3, 2);
  float gain = 1, lvl = 0; int far = 0, since = 0; bool was = false, over = false;
  auto status = [&]() {
    char b[96]; int s = rade_sync(r); int n = snprintf(b, sizeof b, "%d %.1f %.1f %d", s ? 1 : 0, s ? rade_snrdB_3k_est(r) : 0.0f, s ? rade_freq_offset(r) : 0.0f, rade_mistune(r)); out('I', b, (uint32_t)n);
  };
  auto rxReset = [&]() { modem.clear(); dn.reset(); rade_text_rx_reset(rxt); };
  // ganze Sendeblöcke aus dem Mikrofonton (16 kHz) erzeugen
  auto txRun = [&](std::vector<float> &o) {
    size_t p = 0; std::vector<float> m;
    for (; mic.size() - p >= (size_t)FS; p += FS) {
      int16_t pcm[RADE_SPEECH_FRAME_SAMPLES]; for (int i = 0; i < FS; i++) { float v = mic[p + i] * 32767.0f; pcm[i] = (int16_t)(v > 32767 ? 32767 : v < -32767 ? -32767 : v); }
      size_t q = txf.size(); txf.resize(q + F); rade_speech_enc_frame(enc, pcm, &txf[q]);
      if ((int)txf.size() >= NF) { rade_tx_set_data_symbol(r, rade_text_tx_next_symbol(txt)); int n = rade_tx(r, txb.data(), txf.data()); for (int i = 0; i < n; i++) m.push_back(0.5f * txb[i].real); txf.erase(txf.begin(), txf.begin() + NF); }
    }
    mic.erase(mic.begin(), mic.begin() + p); mo.run(m.data(), (int)m.size(), o);
  };
  out('V', nullptr, 0);
  uint8_t h[5]; std::vector<uint8_t> d;
  while (rd(h, 5)) {
    uint32_t n = h[1] | h[2] << 8 | h[3] << 16 | (uint32_t)h[4] << 24; if (n > 1000000) return 3;
    d.resize(n); if (n && !rd(d.data(), n)) break;
    std::vector<float> f; if (h[0] == 'R' || h[0] == 'T') { f.resize(n / 2); for (size_t i = 0; i < f.size(); i++) f[i] = (int16_t)(d[2 * i] | d[2 * i + 1] << 8) / 32768.0f; }
    switch (h[0]) {
      case 'Q': return 0;
      case 'Z': rxReset(); break;
      case 'R': {
        dn.run(f.data(), (int)f.size(), modem); std::vector<float> speech; size_t p = 0;
        for (;;) {
          int nin = rade_nin(r); if (modem.size() - p < (size_t)nin) break;
          float e = 0; for (int i = 0; i < nin; i++) e += modem[p + i] * modem[p + i]; e /= nin; lvl += 0.05f * (e - lvl);
          // Grobe Anpassung an den Pegel des Radios: librade gleicht selbst ±20 dB aus. Nur ohne Synchronisation nachstellen
          bool sync = rade_sync(r) != 0; float rms = std::sqrt(lvl) * gain; if (!sync && lvl > 1e-10f && (rms < 0.18f || rms > 1.4f)) { if (++far > 10) { gain = std::min(3000.0f, 0.5f / std::sqrt(lvl)); far = 0; } } else far = 0;
          for (int i = 0; i < nin; i++) { rxb[i].real = modem[p + i] * gain; rxb[i].imag = 0; } p += nin; since += nin;
          int end = 0, k = rade_rx(r, feat.data(), &end, nullptr, rxb.data());
          if (k > 0) { heard.clear(); rade_text_rx_symbol(rxt, rade_rx_get_data_symbol(r)); if (!heard.empty()) out('C', heard.data(), (uint32_t)heard.size()); }
          if (k > 0 && !end) for (int i = 0; i + F <= k; i += F) { float pcm[RADE_SPEECH_FRAME_SAMPLES]; rade_speech_dec_frame(dec, &feat[i], pcm); speech.insert(speech.end(), pcm, pcm + FS); }
          sync = rade_sync(r) != 0; if (was && !sync) rade_text_rx_reset(rxt); if (!was && sync) rade_speech_dec_reset(dec);
          if (sync != was || since >= 1200) { since = 0; status(); } was = sync;
        }
        modem.erase(modem.begin(), modem.begin() + p); std::vector<float> o; sp.run(speech.data(), (int)speech.size(), o); outPcm('S', o); break;
      }
      case 'B': over = true; mic.clear(); txf.clear(); up.reset(); mo.reset(); rade_speech_enc_reset(enc); rade_text_generate_tx_string(txt, (const char *)d.data(), (int)n); break;
      case 'T': if (over) { up.run(f.data(), (int)f.size(), mic); std::vector<float> o; txRun(o); outPcm('M', o); } break;
      case 'E': if (over) {
        over = false; std::vector<float> o; int left = (int)(txf.size() / F * FS + mic.size()), need = NF / F * FS; if (left) { mic.resize(mic.size() + (need - left % need) % need, 0.0f); txRun(o); }
        int k = rade_tx_eoo(r, eoo.data()); std::vector<float> m; for (int i = 0; i < k; i++) m.push_back(0.5f * eoo[i].real); m.resize(m.size() + 60, 0.0f); mo.run(m.data(), (int)m.size(), o); outPcm('M', o); out('F', nullptr, 0);
      } break;
    }
  }
  return 0;
}
