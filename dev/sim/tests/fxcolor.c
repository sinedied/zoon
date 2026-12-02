/*
 * Self-tests of the chain's dist, crush and chorus2 models, the master chorus and the track filter (src/drive.c,
 * src/chorus.c, src/osdsp.c) against what TE's plugs and tables measure (dev/docs/host.md "FX tracks", "Master", "The
 * instrument track after the engine"): gain laws and tone of dist, the hold law, smoother and Nyquist resonance of
 * crush, the delays, LFO and stereo of chorus2, the bypass and widening of the master chorus, the track filter's
 * gain where it blends into its flat columns. Exit 1 on a failure.
 */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "host.h"

#define FS   44100
#define SEC  44100

static int s_failed;

/* callbacks.c's (sim_klp_table) and osdsp.c's host hooks. */
SimMixer g_mixer;
int g_verbose;
void sim_warning(const char *fmt, ...) { (void)fmt; }
void sim_info(const char *tag, const char *fmt, ...) { (void)tag, (void)fmt; }
void sim_error(const char *fmt, ...) { (void)fmt; }
volatile int g_call_note_on;
void host_tick(int tick, int64_t time) { (void)tick, (void)time; }

static uint32_t word(int b) { return (uint32_t)b * 0x808080u + ((uint32_t)b >> 1); }

static void check(int ok, const char *what, double got, double want)
{
    printf("%s %-58s got %9.3f, want %9.3f\n", ok ? "ok     " : "FAILED ", what, got, want);
    if (!ok) s_failed++;
}

static void near(const char *what, double got, double want, double tol) { check(fabs(got - want) <= tol, what, got, want); }

/* ---- a model under test: one of the four, on interleaved blocks ------------------------------------------------ */

enum { DIST, CRUSH, CHORUS2, CHORUS };
static SimDist s_dist;
static SimCrush s_crush;
static SimChorus2 s_chorus2;
static SimChorus s_chorus;

static void reset(int m)
{
    if (m == DIST) sim_dist_reset(&s_dist);
    if (m == CRUSH) sim_crush_reset(&s_crush);
    if (m == CHORUS2) sim_chorus2_reset(&s_chorus2);
    if (m == CHORUS) sim_chorus_reset(&s_chorus);
}

static void block(int m, const uint32_t *p, fract32 bend, const fract32 *in, fract32 *out)
{
    if (m == DIST) sim_dist_render(&s_dist, p, bend, in, out, SIM_FULL);
    if (m == CRUSH) sim_crush_render(&s_crush, p, bend, in, out, SIM_FULL);
    if (m == CHORUS2) sim_chorus2_render(&s_chorus2, p, in, out, SIM_FULL);
    if (m == CHORUS) {
        memcpy(out, in, sizeof(fract32) * SIM_BLOCK_VALUES);
        sim_chorus_render(&s_chorus, p, out);
    }
}

typedef double (*Signal)(int64_t n, int ch);

/* Renders `frames` (after `warm` frames, discarded) of the model with P1/P2 bytes; returns L and R. The FX pan and
 * level words are the ones the OS forces on FX1/FX2 (centre, full). */
static void run_fx(int m, int p1, int p2, double bend, Signal x, int64_t warm, int64_t frames, double *l, double *r)
{
    uint32_t p[OPZ_NUM_PARAMS] = { 0 };
    fract32 in[SIM_BLOCK_VALUES], out[SIM_BLOCK_VALUES];
    p[OPZ_P_P1] = word(p1);
    p[OPZ_P_P2] = word(p2);
    p[OPZ_P_PAN] = 0x3fffffff;
    p[OPZ_P_LEVEL] = 0x7fffffff;
    fract32 b = (fract32)(bend * 2147483647.0);
    reset(m);
    for (int64_t n0 = 0; n0 < warm + frames; n0 += OPZ_BLOCK_FRAMES) {
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++)
            for (int ch = 0; ch < 2; ch++) in[2 * i + ch] = (fract32)lrint(x(n0 + i, ch) * 2147483647.0);
        block(m, p, b, in, out);
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
            int64_t n = n0 + i - warm;
            if (n < 0 || n >= frames) continue;
            l[n] = out[2 * i] / 2147483648.0;
            r[n] = out[2 * i + 1] / 2147483648.0;
        }
    }
}

static double s_freq, s_amp;
static double sine(int64_t n, int ch) { (void)ch; return s_amp * sin(2 * M_PI * s_freq * (double)n / FS); }

static uint32_t s_seed;
static double s_noise[2][SEC + 8192];
static void make_noise(double rms)
{
    s_seed = 12345;
    for (int ch = 0; ch < 2; ch++)
        for (int i = 0; i < SEC + 8192; i++) {
            s_seed = s_seed * 1664525u + 1013904223u;
            s_noise[ch][i] = (double)(int32_t)s_seed / 2147483648.0 * rms * sqrt(3.0);
        }
}
static double noise_mono(int64_t n, int ch) { (void)ch; return s_noise[0][n % (SEC + 8192)]; }

static double rms_db(const double *x, int64_t n)
{
    double a = 0;
    for (int64_t i = 0; i < n; i++) a += x[i] * x[i];
    return 10 * log10(a / (double)n + 1e-300);
}

static double corr(const double *a, const double *b, int64_t n)
{
    double ab = 0, aa = 0, bb = 0;
    for (int64_t i = 0; i < n; i++) {
        ab += a[i] * b[i];
        aa += a[i] * a[i];
        bb += b[i] * b[i];
    }
    return ab / sqrt(aa * bb + 1e-300);
}

/* The fundamental's gain in dB: the output's amplitude at s_freq over a whole number of periods, re s_amp. */
static double fund_db(const double *x, int64_t n)
{
    double c = 0, s = 0;
    for (int64_t i = 0; i < n; i++) {
        c += x[i] * cos(2 * M_PI * s_freq * (double)i / FS);
        s += x[i] * sin(2 * M_PI * s_freq * (double)i / FS);
    }
    return 20 * log10(2 * sqrt(c * c + s * s) / (double)n / s_amp);
}

static double s_l[SEC], s_r[SEC];

/* Small-signal gain at f (Hz) in dB, a -40 dBFS sine. */
static double gain_at(int m, int p1, int p2, double f)
{
    s_freq = f;
    s_amp = 0.01;
    run_fx(m, p1, p2, 0, sine, 8192, SEC, s_l, s_r);
    return fund_db(s_l, SEC);
}

static void test_dist(void)
{
    near("dist small-signal 1 kHz, P1 0 P2 128 (dB)", gain_at(DIST, 0, 128, 1000), 0.1, 0.5);
    near("dist small-signal 1 kHz, P1 128 P2 128 (dB)", gain_at(DIST, 128, 128, 1000), 10.9, 0.5);
    near("dist small-signal 1 kHz, P1 255 P2 128 (dB)", gain_at(DIST, 255, 128, 1000), 16.7, 0.5);
    near("dist P2 0: 1 kHz cut by the 4-stage low-pass (dB)", gain_at(DIST, 0, 0, 1000), -47.5, 2.0);
    near("dist P2 64: 1 kHz (dB)", gain_at(DIST, 0, 64, 1000), -4.7, 1.0);
    near("dist P2 255: 50 Hz cut by the DC blockers (dB)", gain_at(DIST, 0, 255, 50), -34.2, 1.5);
    near("dist P2 192: 50 Hz (dB)", gain_at(DIST, 0, 192, 50), -18.6, 1.5);

    s_freq = 441;
    s_amp = 0.2512;   /* -12 dBFS */
    run_fx(DIST, 0, 128, 0, sine, 4096, SEC, s_l, s_r);
    near("dist P1 0: a -12 dBFS sine expands to (dBFS rms)", rms_db(s_l, SEC), -9.3, 0.4);
    check(!memcmp(s_l, s_r, sizeof s_l), "dist L = R in: L = R out", 1, 1);
    run_fx(DIST, 255, 128, 0, sine, 4096, SEC, s_l, s_r);
    near("dist P1 255: the trim brings it down (dBFS rms)", rms_db(s_l, SEC), -17.8, 0.6);
    run_fx(DIST, 128, 128, -1.0, sine, 4096, SEC, s_l, s_r);
    near("dist bend -1, L = R: the cross term cancels (dBFS rms)", rms_db(s_l, SEC), -41.3, 3.0);
}

/* A slow ramp with an offset, so the held value changes by a known step at every grab and |y| stays near 0.0078. */
static double ramp(int64_t n, int ch) { (void)ch; return (double)((1 << 24) + 64 * (n % 65536)) / 2147483648.0; }

static void test_crush(void)
{
    /* Impulse response at P1 0 / P2 128: one sample late, attack 3k, then decay 1 - k. */
    static double l[256], r[256];
    uint32_t p[OPZ_NUM_PARAMS] = { 0 };
    fract32 in[SIM_BLOCK_VALUES] = { 0 }, out[SIM_BLOCK_VALUES];
    p[OPZ_P_P1] = word(0);
    p[OPZ_P_P2] = word(128);
    p[OPZ_P_PAN] = 0x3fffffff;
    p[OPZ_P_LEVEL] = 0x7fffffff;
    sim_crush_reset(&s_crush);
    for (int b = 0; b < 64; b++) sim_crush_render(&s_crush, p, 0, in, out, SIM_FULL);
    in[0] = in[1] = 0x20000000;
    sim_crush_render(&s_crush, p, 0, in, out, SIM_FULL);
    for (int i = 0; i < 4; i++) l[i] = out[2 * i] / 2147483648.0;
    near("crush impulse 0.25: output 0 (one sample late)", l[0], 0, 1e-9);
    near("crush impulse 0.25: output 1 = 3k x 0.25", l[1], 0.1258, 0.001);
    near("crush impulse 0.25: output 2 (decay 1 - k)", l[2], 0.1047, 0.001);
    near("crush impulse 0.25: output 3", l[3], 0.0871, 0.001);
    (void)r;

    /* The hold law: count the grabs (steps of the held ramp) at P2 181, where the smoother is almost a plain hold. */
    int bytes[] = { 64, 128, 255 };
    for (int k = 0; k < 3; k++) {
        run_fx(CRUSH, bytes[k], 181, 0, ramp, 4096, SEC, s_l, s_r);
        int grabs = 0;
        for (int i = 1; i < SEC; i++) grabs += fabs(s_l[i] - s_l[i - 1]) > 32.0 / 2147483648.0;
        double p1 = word(bytes[k]) / 2147483648.0, mean_y = 0;
        for (int i = 0; i < SEC; i++) mean_y += fabs(s_l[i]) / SEC;
        double want = 1 + 128 * p1 * p1 + 64 * p1 * p1 * p1 * mean_y;
        char what[80];
        snprintf(what, sizeof what, "crush P1 %d: mean hold (samples)", bytes[k]);
        near(what, (double)SEC / grabs, want, want * 0.02);
    }

    s_freq = 441;
    s_amp = 0.2512;
    run_fx(CRUSH, 0, 128, 0, sine, 4096, SEC, s_l, s_r);
    near("crush P1 0 P2 128: unity rms gain (dBFS rms)", rms_db(s_l, SEC), -15.0, 0.3);
    run_fx(CRUSH, 128, 128, 0, sine, 4096, SEC, s_l, s_r);
    near("crush P1 128 P2 128: rms kept (dBFS rms)", rms_db(s_l, SEC), -15.4, 0.4);
    check(!memcmp(s_l, s_r, sizeof s_l), "crush L = R in: L = R out", 1, 1);
    near("crush P2 0: 1 kHz smoothed away (dB)", gain_at(CRUSH, 0, 0, 1000), -27.7, 1.5);
    near("crush P2 255: Nyquist resonance at 20 kHz (dB)", gain_at(CRUSH, 0, 255, 20000), 16.7, 2.5);
    near("crush P2 181: flat at 10 kHz (dB)", gain_at(CRUSH, 0, 181, 10000), 0, 0.3);
}

/* chorus2: the delay of line A (L in, R out) at sample n, from the model's laws. */
static double c2_delay(int p1, int p2, int64_t n)
{
    double rate = floor(word(p1) / 2147483648.0 * 60000) + 4000;   /* phase per sample, of 2^32 */
    double ph = fmod(rate * (double)n, 4294967296.0) / 4294967296.0;
    double s = 0.05 + 0.95 * word(p2) / 2147483648.0;
    return 1493.811 * (1 + s * (4 * fabs(ph - 0.5) - 1));
}

static int64_t s_click_at;
static double click_l(int64_t n, int ch) { return ch == 0 && n == s_click_at ? 0.1 : 0.0; }

static void test_chorus2(void)
{
    /* A click on L arrives on R (the cross path) inverted, D0 (1 + s tri) later; at several points of the LFO. */
    int64_t at[] = { 1000, 30000, 70000, 100000 };
    static double l[200000], r[200000];
    for (int k = 0; k < 4; k++) {
        s_click_at = at[k];
        run_fx(CHORUS2, 128, 128, 0, click_l, 0, 200000, l, r);
        int64_t best = 0;
        for (int64_t i = 0; i < 200000; i++)
            if (r[i] < r[best]) best = i;
        double want = 0;   /* the delay is read at the arrival: solve n - D(n) = click */
        for (int it = 0; it < 8; it++) want = c2_delay(128, 128, at[k] + (int64_t)want);
        char what[80];
        snprintf(what, sizeof what, "chorus2 click at %lld: delay on R (samples)", (long long)at[k]);
        near(what, (double)(best - at[k]), want, 1.0);
        if (k == 0) check(r[best] < -0.1, "chorus2: the cross output is inverted and x 1.84", r[best], -0.16);
    }
    make_noise(0.1);
    run_fx(CHORUS2, 128, 128, 0, noise_mono, 8192, SEC, s_l, s_r);
    near("chorus2 noise -20 dBFS: L/R correlation (mix matrix)", corr(s_l, s_r, SEC), 0.28, 0.04);
    near("chorus2 noise -20 dBFS: level (dBFS rms)", rms_db(s_l, SEC), -17.4, 0.7);
}

/* chorus2 at full depth reads down to zero delay: line B (R in, mostly L out) then blends into its oldest sample, so a
 * click on R comes back 4096 samples later at the bottom of B's sweep (P1 0: the LFO's phase wraps at sample
 * 1,073,742), as TE's read does. */
static void test_chorus2_zero(void)
{
    uint32_t p[OPZ_NUM_PARAMS] = { 0 };
    fract32 in[SIM_BLOCK_VALUES], out[SIM_BLOCK_VALUES];
    p[OPZ_P_P1] = word(0);
    p[OPZ_P_P2] = word(255);
    p[OPZ_P_PAN] = 0x3fffffff;
    p[OPZ_P_LEVEL] = 0x7fffffff;
    const int64_t wrap = 1073742, click = wrap - 4096;
    double back = 0, around = 0;
    reset(CHORUS2);
    for (int64_t n0 = 0; n0 < wrap + 512; n0 += OPZ_BLOCK_FRAMES) {
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
            in[2 * i] = 0;
            in[2 * i + 1] = n0 + i == click ? 214748365 : 0;   /* 0.1 */
        }
        block(CHORUS2, p, 0, in, out);
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
            int64_t n = n0 + i;
            double l = fabs(out[2 * i] / 2147483648.0);
            if (n >= wrap - 64 && n < wrap + 128) back = fmax(back, l);
            else if (n >= click + 4096 - 2048 && n < wrap + 512) around = fmax(around, l);
        }
    }
    check(back > 0.02 && around < 1e-6, "chorus2 P2 255: a click comes back from the line's oldest sample", back, 0.1);
}

static void test_chorus(void)
{
    make_noise(0.1);
    run_fx(CHORUS, 0, 0, 0, noise_mono, 0, SEC, s_l, s_r);
    int same = 1;
    for (int i = 0; i < SEC; i++) same &= s_l[i] == (double)(fract32)lrint(noise_mono(i, 0) * 2147483647.0) / 2147483648.0;
    check(same, "master chorus P1 0: the mix untouched", same, 1);

    run_fx(CHORUS, 255, 0, 0, noise_mono, 8192, SEC, s_l, s_r);
    near("master chorus P1 255, mono noise: L/R correlation", corr(s_l, s_r, SEC), 0.0, 0.1);
    near("master chorus P1 255, mono noise: level (dBFS rms)", rms_db(s_l, SEC), -18.4, 0.6);
    for (int i = 0; i < SEC; i++) {   /* the wet part alone: out - (1 - P1/4) x */
        double dry = 0.75 * noise_mono(i + 8192, 0);
        s_l[i] -= dry;
        s_r[i] -= dry;
    }
    near("master chorus: wet L/R correlation (the tap matrix)", corr(s_l, s_r, SEC), -0.64, 0.06);
}

/* The track filter's gain (dB) at f Hz for a filter byte, resonance 0: a sine through it, after a second. */
static double filter_db(int byte, double f)
{
    SimFilter fl;
    memset(&fl, 0, sizeof fl);
    fl.reset = 1;
    fract32 buf[SIM_BLOCK_VALUES];
    double in = 0, out = 0;
    for (int64_t n0 = 0; n0 < 2 * SEC; n0 += OPZ_BLOCK_FRAMES) {
        double x[OPZ_BLOCK_FRAMES];
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
            x[i] = 0.25 * sin(2 * M_PI * f * (double)(n0 + i) / FS);
            buf[2 * i] = buf[2 * i + 1] = (fract32)lrint(x[i] * 2147483647.0);
        }
        sim_filter_block(&fl, buf, word(byte), 0, 0);
        if (n0 < SEC) continue;
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
            in += x[i] * x[i];
            out += (buf[2 * i] / 2147483648.0) * (buf[2 * i] / 2147483648.0);
        }
    }
    return 10 * log10(out / in);
}

static void test_track_filter(void)
{
    /* TE's columns 30 and 34 are flat with cancelling poles and zeros, so bytes 116-119 and 136-139 (the blends
     * into the last low-pass and the first high-pass) differ from a plain flat column (dev/docs/host.md) */
    near("track filter byte 117 at 10 kHz (dB, TE -1.3)", filter_db(117, 10000), -1.3, 0.3);
    near("track filter byte 117 at 15 kHz (dB, TE -7.4)", filter_db(117, 15000), -7.4, 0.3);
    near("track filter byte 118 at 15 kHz (dB, TE -6.2)", filter_db(118, 15000), -6.2, 0.3);
    near("track filter byte 139 at 50 Hz (dB, TE -2.1)", filter_db(139, 50), -2.1, 0.3);
    near("track filter byte 139 at 200 Hz (dB, TE -1.8)", filter_db(139, 200), -1.8, 0.3);
    near("track filter byte 128: flat at 1 kHz (dB)", filter_db(128, 1000), 0, 0.01);
}

int main(void)
{
    static ModuleCallbackInterface cb;
    sim_callbacks_init(&cb);   /* the k_lp table */
    test_dist();
    test_crush();
    test_chorus2();
    test_chorus2_zero();
    test_chorus();
    test_track_filter();
    printf("%s\n", s_failed ? "fx colour models: FAILED" : "fx colour models: ok");
    return s_failed ? 1 : 0;
}
