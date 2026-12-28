// mlr-ftx: FT8/FT4-Dekoder und -Generator für ML-Remote.
// Basiert auf ft8_lib von Kārlis Goba (MIT-Lizenz, siehe LICENSE-ft8_lib.txt).
//
// Protokoll über stdin/stdout (ein Prozess bleibt offen, die Rufzeichen-Hashtabelle bleibt erhalten):
//   D ft8|ft4 <n> [durchgänge, Standard 3]\n  + n float32 (little endian, 12 kHz)   -> "M <snr> <dt> <freq> <text>\n" ... "E <anzahl>\n"
//   G ft8|ft4 <freq> <text>\n                              -> "S <n>\n" + n float32  oder "X <fehler>\n"
//   Q\n                                                     -> Ende
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#ifdef _WIN32
#include <io.h>
#include <fcntl.h>
#endif

#include <ft8/decode.h>
#include <ft8/encode.h>
#include <ft8/message.h>
#include <ft8/constants.h>
#include <common/monitor.h>

#define SAMPLE_RATE 12000
static const int kMin_score = 10;
static const int kMax_candidates = 140;
static const int kLDPC_iterations = 25;
#define MAX_DECODED 60

// ----- Rufzeichen-Hashtabelle (für <...>-Rufzeichen), wie im ft8_lib-Demo -----
#define HT_SIZE 256
static struct { char callsign[12]; uint32_t hash; } ht[HT_SIZE];

static void ht_cleanup(uint8_t max_age)
{
    for (int i = 0; i < HT_SIZE; ++i)
        if (ht[i].callsign[0]) {
            uint8_t age = (uint8_t)(ht[i].hash >> 24);
            if (age > max_age) { ht[i].callsign[0] = 0; ht[i].hash = 0; }
            else ht[i].hash = (((uint32_t)age + 1u) << 24) | (ht[i].hash & 0x3FFFFFu);
        }
}
static void ht_add(const char* callsign, uint32_t hash)
{
    uint16_t h10 = (hash >> 12) & 0x3FFu; int i = (h10 * 23) % HT_SIZE;
    for (int n = 0; n < HT_SIZE && ht[i].callsign[0]; ++n) {
        if ((ht[i].hash & 0x3FFFFFu) == hash && !strcmp(ht[i].callsign, callsign)) { ht[i].hash &= 0x3FFFFFu; return; }
        i = (i + 1) % HT_SIZE;
    }
    strncpy(ht[i].callsign, callsign, 11); ht[i].callsign[11] = 0; ht[i].hash = hash;
}
static bool ht_lookup(ftx_callsign_hash_type_t type, uint32_t hash, char* callsign)
{
    uint8_t sh = (type == FTX_CALLSIGN_HASH_10_BITS) ? 12 : (type == FTX_CALLSIGN_HASH_12_BITS ? 10 : 0);
    uint16_t h10 = (hash >> (12 - sh)) & 0x3FFu; int i = (h10 * 23) % HT_SIZE;
    for (int n = 0; n < HT_SIZE && ht[i].callsign[0]; ++n) {
        if (((ht[i].hash & 0x3FFFFFu) >> sh) == hash) { strcpy(callsign, ht[i].callsign); return true; }
        i = (i + 1) % HT_SIZE;
    }
    callsign[0] = 0; return false;
}
static ftx_callsign_hash_interface_t hash_if = { .lookup_hash = ht_lookup, .save_hash = ht_add };

// ----- SNR-Schätzung im Stil von WSJT-X (bezogen auf 2500 Hz) -----
// Signal: je Symbol der stärkste der 8 (FT4: 4) Töne; Rauschen: Median des Wasserfalls.
static float noise_db(const ftx_waterfall_t* wf)
{
    static unsigned hist[256]; memset(hist, 0, sizeof(hist));
    long n = (long)wf->num_blocks * wf->block_stride;
    for (long k = 0; k < n; ++k) hist[WF_ELEM_MAG_INT(wf->mag[k]) & 255]++;
    long half = n / 2, acc = 0;
    for (int v = 0; v < 256; ++v) { acc += hist[v]; if (acc >= half) return v * 0.5f - 120.0f; }
    return -120.0f;
}
static float estimate_snr(const ftx_waterfall_t* wf, const ftx_candidate_t* c, float noise, bool ft4)
{
    int ntones = ft4 ? 4 : 8, nsym = ft4 ? 103 : 79;
    double sum = 0; int cnt = 0;
    for (int k = 0; k < nsym; ++k) {
        int block = c->time_offset + k;
        if (block < 0 || block >= wf->num_blocks) continue;
        const WF_ELEM_T* p = wf->mag + (long)block * wf->block_stride + (c->time_sub * wf->freq_osr + c->freq_sub) * wf->num_bins + c->freq_offset;
        float best = -200;
        for (int t = 0; t < ntones; ++t) { if (c->freq_offset + t >= wf->num_bins) break; float db = WF_ELEM_MAG(p[t]); if (db > best) best = db; }
        sum += pow(10.0, best / 10.0); cnt++;
    }
    if (!cnt) return -30;
    double sig = 10.0 * log10(sum / cnt);
    // Leistung je Bin (6,25 bzw. 20,8 Hz) relativ zum Rauschen je Bin, umgerechnet auf 2500 Hz
    double bw = ft4 ? 1.0 / FT4_SYMBOL_PERIOD : 1.0 / FT8_SYMBOL_PERIOD;
    double snr = sig - noise - 10.0 * log10(2500.0 / bw);
    // Das Maximum über mehrere Bins hebt reines Rauschen etwas an
    if (snr < -28) snr = -28;
    if (snr > 30) snr = 30;
    return (float)snr;
}

static int read_full(void* buf, size_t len)
{
    size_t got = 0; char* p = (char*)buf;
    while (got < len) { size_t r = fread(p + got, 1, len - got, stdin); if (r == 0) return -1; got += r; }
    return 0;
}

// GFSK-Synthese wie im ft8_lib-Demo gen_ft8.c, hier als Phasenverlauf + Hüllkurve,
// damit sie für das Senden und für den Signalabzug gleichermaßen dient.
#define FT8_SYMBOL_BT 2.0f
#define FT4_SYMBOL_BT 1.0f
#define GFSK_CONST_K 5.336446f // pi * sqrt(2 / ln 2)
static void gfsk_pulse(int n_spsym, float bt, float* pulse)
{
    for (int i = 0; i < 3 * n_spsym; ++i) {
        float t = i / (float)n_spsym - 1.5f;
        pulse[i] = (erff(GFSK_CONST_K * bt * (t + 0.5f)) - erff(GFSK_CONST_K * bt * (t - 0.5f))) / 2;
    }
}
// phase[k], env[k] für k = 0..n_wave-1; Rückgabe n_wave
static int synth_phase(const uint8_t* symbols, int n_sym, double f0, float bt, float period, int rate, double* phase, float* env)
{
    int n_spsym = (int)(0.5f + rate * period), n_wave = n_sym * n_spsym;
    double dphi_peak = 2 * M_PI / n_spsym;
    double* dphi = (double*)malloc(sizeof(double) * (n_wave + 2 * n_spsym));
    for (int i = 0; i < n_wave + 2 * n_spsym; ++i) dphi[i] = 2 * M_PI * f0 / rate;
    float* pulse = (float*)malloc(sizeof(float) * 3 * n_spsym);
    gfsk_pulse(n_spsym, bt, pulse);
    for (int i = 0; i < n_sym; ++i) { int ib = i * n_spsym; for (int j = 0; j < 3 * n_spsym; ++j) dphi[j + ib] += dphi_peak * symbols[i] * pulse[j]; }
    for (int j = 0; j < 2 * n_spsym; ++j) { dphi[j] += dphi_peak * pulse[j + n_spsym] * symbols[0]; dphi[j + n_sym * n_spsym] += dphi_peak * pulse[j] * symbols[n_sym - 1]; }
    double phi = 0;
    for (int k = 0; k < n_wave; ++k) { phase[k] = phi; env[k] = 1.0f; phi = fmod(phi + dphi[k + n_spsym], 2 * M_PI); }
    int n_ramp = n_spsym / 8;
    for (int i = 0; i < n_ramp; ++i) { float e = (1 - cosf(2 * (float)M_PI * i / (2 * n_ramp))) / 2; env[i] = e; env[n_wave - 1 - i] = e; }
    free(dphi); free(pulse);
    return n_wave;
}
static void synth_gfsk(const uint8_t* symbols, int n_sym, float f0, float bt, float period, int rate, float* signal)
{
    int n_wave = n_sym * (int)(0.5f + rate * period);
    double* ph = (double*)malloc(sizeof(double) * n_wave); float* env = (float*)malloc(sizeof(float) * n_wave);
    synth_phase(symbols, n_sym, f0, bt, period, rate, ph, env);
    for (int k = 0; k < n_wave; ++k) signal[k] = env[k] * (float)sin(ph[k]);
    free(ph); free(env);
}

// ----- Signalabzug für weitere Dekodierdurchgänge -----
// 1. Empfangssignal um die Signalmitte ins Basisband mischen und auf 500 Hz dezimieren.
// 2. Zeit (±100 ms, 2-ms-Schritte) und Frequenz (±1,6 Hz, 0,2-Hz-Schritte) suchen, bei denen die
//    neu erzeugte Aussendung am besten passt (nicht kohärent über Abschnitte, robust gegen Drift).
// 3. In voller Rate die komplexe Amplitude gleitend (Fenster ±1 Symbol) schätzen und abziehen.
#define BB_RATE 500
static void subtract_signal(float* x, int n, bool ft4, const uint8_t* payload, float f_est, float t_est)
{
    uint8_t tones[FT4_NN]; int nt = ft4 ? FT4_NN : FT8_NN;
    if (ft4) ft4_encode(payload, tones); else ft8_encode(payload, tones);
    float period = ft4 ? FT4_SYMBOL_PERIOD : FT8_SYMBOL_PERIOD, bt = ft4 ? FT4_SYMBOL_BT : FT8_SYMBOL_BT;
    int ntone = ft4 ? 4 : 8; double spacing = 1.0 / period;
    double fc = f_est + (ntone - 1) * spacing / 2;
    int D = SAMPLE_RATE / BB_RATE;
    int nb = n / D;
    double* bre = (double*)calloc(nb, sizeof(double)); double* bim = (double*)calloc(nb, sizeof(double));
    double w = -2 * M_PI * fc / SAMPLE_RATE, cw = cos(w), sw = sin(w), pr = 1, pi_ = 0;
    for (int m = 0; m < nb; ++m) {
        double sr = 0, si = 0;
        for (int k = m * D; k < m * D + D; ++k) {
            sr += x[k] * pr; si += x[k] * pi_;
            double t = pr * cw - pi_ * sw; pi_ = pr * sw + pi_ * cw; pr = t;
        }
        double mag = sqrt(pr * pr + pi_ * pi_); pr /= mag; pi_ /= mag;
        bre[m] = sr / D; bim[m] = si / D;
    }
    int nsp_b = (int)(0.5f + BB_RATE * period), nw_b = nt * nsp_b;
    double* ph_b = (double*)malloc(sizeof(double) * nw_b); float* env_b = (float*)malloc(sizeof(float) * nw_b);
    synth_phase(tones, nt, f_est - fc, bt, period, BB_RATE, ph_b, env_b);
    double* rr0 = (double*)malloc(sizeof(double) * nw_b); double* ri0 = (double*)malloc(sizeof(double) * nw_b);
    double* rr = (double*)malloc(sizeof(double) * nw_b); double* ri = (double*)malloc(sizeof(double) * nw_b);
    for (int k = 0; k < nw_b; ++k) { rr0[k] = cos(ph_b[k]) * env_b[k]; ri0[k] = sin(ph_b[k]) * env_b[k]; }
    const double DT0 = ft4 ? 0.05 : 0.14;           // Zeitlage des Dekoders gegenüber dem Signalbeginn
    int s0 = (int)lround((t_est - DT0) * BB_RATE), srange = (int)(0.1 * BB_RATE);
    int seg = nsp_b * 8;
    double best = -1, best_df = 0; int best_s = s0;
    for (int dfi = -8; dfi <= 8; ++dfi) {
        double df = dfi * 0.2;
        for (int k = 0; k < nw_b; ++k) { double a = 2 * M_PI * df * k / BB_RATE, c = cos(a), s = sin(a); rr[k] = rr0[k] * c - ri0[k] * s; ri[k] = rr0[k] * s + ri0[k] * c; }
        for (int s = s0 - srange; s <= s0 + srange; ++s) {
            double metric = 0, cr = 0, ci = 0;
            for (int k = 0; k < nw_b; ++k) {
                int m = s + k;
                if (m >= 0 && m < nb) { cr += bre[m] * rr[k] + bim[m] * ri[k]; ci += bim[m] * rr[k] - bre[m] * ri[k]; }
                if (k % seg == seg - 1) { metric += sqrt(cr * cr + ci * ci); cr = ci = 0; }
            }
            metric += sqrt(cr * cr + ci * ci);
            if (metric > best) { best = metric; best_s = s; best_df = df; }
        }
    }
    free(bre); free(bim); free(ph_b); free(env_b); free(rr0); free(ri0); free(rr); free(ri);
    int start = best_s * D;
    int nsp = (int)(0.5f + SAMPLE_RATE * period), nw = nt * nsp;
    double* ph = (double*)malloc(sizeof(double) * nw); float* env = (float*)malloc(sizeof(float) * nw);
    synth_phase(tones, nt, f_est + best_df, bt, period, SAMPLE_RATE, ph, env);
    double* cre = (double*)calloc(nw + 1, sizeof(double)); double* cim = (double*)calloc(nw + 1, sizeof(double));
    double* ce = (double*)calloc(nw + 1, sizeof(double));
    for (int k = 0; k < nw; ++k) {
        int i = start + k; bool in = i >= 0 && i < n; double xv = in ? x[i] : 0, e = in ? env[k] : 0;
        cre[k + 1] = cre[k] + xv * e * cos(ph[k]); cim[k + 1] = cim[k] - xv * e * sin(ph[k]); ce[k + 1] = ce[k] + e * e;
    }
    int W = nsp;
    for (int k = 0; k < nw; ++k) {
        int i = start + k; if (i < 0 || i >= n) continue;
        int a = k - W < 0 ? 0 : k - W, b = k + W > nw ? nw : k + W;
        double en = ce[b] - ce[a]; if (en < 1e-9) continue;
        double ar = 2 * (cre[b] - cre[a]) / en, ai = 2 * (cim[b] - cim[a]) / en;   // A·e^{jφ}: Re = ar·cos − ai·sin
        x[i] -= (float)(env[k] * (ar * cos(ph[k]) - ai * sin(ph[k])));
    }
    free(ph); free(env); free(cre); free(cim); free(ce);
}

static void do_decode(bool ft4, int n, int passes)
{
    float* signal = (float*)malloc(sizeof(float) * (n > 0 ? n : 1));
    if (!signal || read_full(signal, sizeof(float) * n) < 0) { printf("E 0\n"); fflush(stdout); free(signal); return; }
    ftx_message_t decoded[MAX_DECODED]; ftx_message_t* table[MAX_DECODED];
    memset(table, 0, sizeof(table));
    int count = 0;
    for (int pass = 0; pass < passes; ++pass) {
        monitor_t mon;
        monitor_config_t cfg = { .f_min = 100, .f_max = 3200, .sample_rate = SAMPLE_RATE, .time_osr = 2, .freq_osr = 2,
                                 .protocol = ft4 ? FTX_PROTOCOL_FT4 : FTX_PROTOCOL_FT8 };
        monitor_init(&mon, &cfg);
        for (int pos = 0; pos + mon.block_size <= n; pos += mon.block_size) monitor_process(&mon, signal + pos);
        const ftx_waterfall_t* wf = &mon.wf;
        ftx_candidate_t cand[140];
        int nc = ftx_find_candidates(wf, kMax_candidates, cand, kMin_score);
        float noise = noise_db(wf);
        static uint8_t sub_payload[MAX_DECODED][FTX_PAYLOAD_LENGTH_BYTES]; float sub_f[MAX_DECODED], sub_t[MAX_DECODED]; int nsub = 0;
        for (int i = 0; i < nc && count < MAX_DECODED; ++i) {
            const ftx_candidate_t* c = &cand[i];
            ftx_message_t msg; ftx_decode_status_t st;
            if (!ftx_decode_candidate(wf, c, kLDPC_iterations, &msg, &st)) continue;
            int h = msg.hash % MAX_DECODED; bool dup = false;
            while (table[h]) {
                if (table[h]->hash == msg.hash && !memcmp(table[h]->payload, msg.payload, sizeof(msg.payload))) { dup = true; break; }
                h = (h + 1) % MAX_DECODED;
            }
            if (dup) continue;
            decoded[h] = msg; table[h] = &decoded[h]; count++;
            float freq = (mon.min_bin + c->freq_offset + (float)c->freq_sub / wf->freq_osr) / mon.symbol_period;
            float t = (c->time_offset + (float)c->time_sub / wf->time_osr) * mon.symbol_period;
            memcpy(sub_payload[nsub], msg.payload, FTX_PAYLOAD_LENGTH_BYTES); sub_f[nsub] = freq; sub_t[nsub] = t; nsub++;
            char text[FTX_MAX_MESSAGE_LENGTH]; ftx_message_offsets_t off;
            if (ftx_message_decode(&msg, &hash_if, text, &off) != FTX_MESSAGE_RC_OK) continue;
            printf("M %.0f %.2f %.0f %s\n", estimate_snr(wf, c, noise, ft4), t, freq, text);
        }
        monitor_free(&mon);
        if (!nsub || pass == passes - 1) break;
        for (int k = 0; k < nsub; ++k) subtract_signal(signal, n, ft4, sub_payload[k], sub_f[k], sub_t[k]);
    }
    free(signal);
    printf("E %d\n", count); fflush(stdout);
    ht_cleanup(10);
}

static void do_generate(bool ft4, float freq, const char* text)
{
    ftx_message_t msg;
    ftx_message_rc_t rc = ftx_message_encode(&msg, &hash_if, text);
    if (rc != FTX_MESSAGE_RC_OK) { printf("X %d\n", (int)rc); fflush(stdout); return; }
    int nt = ft4 ? FT4_NN : FT8_NN; uint8_t tones[FT4_NN];
    if (ft4) ft4_encode(msg.payload, tones); else ft8_encode(msg.payload, tones);
    float period = ft4 ? FT4_SYMBOL_PERIOD : FT8_SYMBOL_PERIOD, bt = ft4 ? FT4_SYMBOL_BT : FT8_SYMBOL_BT;
    int n = (int)(0.5f + nt * period * SAMPLE_RATE);
    float* sig = (float*)malloc(sizeof(float) * n);
    synth_gfsk(tones, nt, freq, bt, period, SAMPLE_RATE, sig);
    printf("S %d\n", n); fflush(stdout);
    fwrite(sig, sizeof(float), n, stdout); fflush(stdout);
    free(sig);
}

int main(void)
{
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY); _setmode(_fileno(stdout), _O_BINARY);
#endif
    memset(ht, 0, sizeof(ht));
    char line[256];
    while (1) {
        int len = 0, ch;
        while ((ch = fgetc(stdin)) != EOF && ch != '\n') if (len < (int)sizeof(line) - 1) line[len++] = (char)ch;
        if (ch == EOF) break;
        line[len] = 0;
        if (line[0] == 'Q') break;
        if (line[0] == 'D') { char m[8]; int n = 0, passes = 3; if (sscanf(line + 2, "%7s %d %d", m, &n, &passes) >= 2 && n > 0 && n <= 12000 * 20) do_decode(!strcmp(m, "ft4"), n, passes < 1 ? 1 : passes > 4 ? 4 : passes); else { printf("E 0\n"); fflush(stdout); } }
        else if (line[0] == 'G') {
            char m[8]; float f = 0; int off = 0;
            if (sscanf(line + 2, "%7s %f %n", m, &f, &off) >= 2 && off > 0) do_generate(!strcmp(m, "ft4"), f, line + 2 + off);
            else { printf("X -1\n"); fflush(stdout); }
        }
    }
    return 0;
}
