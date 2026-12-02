/*
 * Self-tests of the chain's fdn reverb (src/fdn.c) against what TE's fdnreverb measures (dev/docs/host.md "FX
 * tracks"): the impulse response's onset, the decay time against P1 and P2, the stereo correlation of the tail and the
 * level of a steady input through its gain control; and of the delay and reverb (src/fxmodel.c): what bend does to
 * them as TE's code reads it. Exit 1 on a failure.
 */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "host.h"

static int s_failed;

/* callbacks.c's (sim_klp_table, g_seq) host hooks. */
int g_verbose;
void sim_warning(const char *fmt, ...) { (void)fmt; }
void sim_info(const char *tag, const char *fmt, ...) { (void)tag, (void)fmt; }
void sim_error(const char *fmt, ...) { (void)fmt; }
volatile int g_call_note_on;
void host_tick(int tick, int64_t time) { (void)tick, (void)time; }

static uint32_t word(int b) { return (uint32_t)b * 0x808080u + ((uint32_t)b >> 1); }

static void params(uint32_t *p, int p1, int p2)
{
    memset(p, 0, sizeof(uint32_t) * OPZ_NUM_PARAMS);
    p[OPZ_P_P1] = word(p1);
    p[OPZ_P_P2] = word(p2);
    p[OPZ_P_PAN] = word(128);
    p[OPZ_P_LEVEL] = word(255);
}

static void check(int ok, const char *fmt, double a, double b)
{
    printf("%s ", ok ? "ok     " : "FAILED ");
    printf(fmt, a, b);
    printf("\n");
    if (!ok) s_failed++;
}

/* Renders `frames` of the response to `in_fn` after 64 silent blocks (the output gains settle); returns L and R. */
static void fdn_render(int p1, int p2, int timing, int64_t frames, double (*in_fn)(int64_t), double *l, double *r)
{
    static SimFdn fdn;
    uint32_t p[OPZ_NUM_PARAMS];
    fract32 in[SIM_BLOCK_VALUES], out[SIM_BLOCK_VALUES];
    params(p, p1, p2);
    sim_fdn_reset(&fdn);
    memset(in, 0, sizeof in);
    for (int b = 0; b < 64; b++) sim_fdn_render(&fdn, p, timing, in, out, SIM_FULL);
    for (int64_t n0 = 0; n0 < frames; n0 += OPZ_BLOCK_FRAMES) {
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) in[2 * i] = in[2 * i + 1] = (fract32)(in_fn(n0 + i) * 2147483647.0);
        sim_fdn_render(&fdn, p, timing, in, out, SIM_FULL);
        for (int i = 0; i < OPZ_BLOCK_FRAMES && n0 + i < frames; i++) {
            l[n0 + i] = out[2 * i] / 2147483648.0;
            r[n0 + i] = out[2 * i + 1] / 2147483648.0;
        }
    }
}

static double impulse(int64_t n) { return n == 0 ? 0.5 : 0.0; }

static uint32_t s_noise = 1;
static double noise_20(int64_t n)
{
    (void)n;   /* uniform noise at -20 dBFS rms */
    s_noise = s_noise * 1664525u + 1013904223u;
    return ((double)(int32_t)s_noise / 2147483648.0) * 0.1 * sqrt(3.0);
}

static int64_t first_nonzero(const double *x, int64_t n)
{
    for (int64_t i = 0; i < n; i++)
        if (x[i] != 0) return i;
    return -1;
}

/* T60 from the Schroeder curve of L^2 + R^2: a line fit between -5 and -35 dB, times 2. */
static double t60(const double *l, const double *r, int64_t n)
{
    double *edc = malloc(sizeof(double) * (size_t)n), acc = 0;
    for (int64_t i = n - 1; i >= 0; i--) edc[i] = acc += l[i] * l[i] + r[i] * r[i];
    double sx = 0, sy = 0, sxx = 0, sxy = 0, m = 0;
    for (int64_t i = 0; i < n; i++) {
        double db = 10 * log10(edc[i] / edc[0] + 1e-300);
        if (db > -5 || db < -35) continue;
        double t = (double)i / OPZ_SAMPLE_RATE;
        sx += t, sy += db, sxx += t * t, sxy += t * db, m++;
    }
    free(edc);
    double slope = (m * sxy - sx * sy) / (m * sxx - sx * sx);
    return -60 / slope;
}

static double correlation(const double *a, const double *b, int64_t from, int64_t to)
{
    double ab = 0, aa = 0, bb = 0;
    for (int64_t i = from; i < to; i++) ab += a[i] * b[i], aa += a[i] * a[i], bb += b[i] * b[i];
    return ab / sqrt(aa * bb);
}

static double rms_db(const double *x, int64_t from, int64_t to)
{
    double e = 0;
    for (int64_t i = from; i < to; i++) e += x[i] * x[i];
    return 10 * log10(e / (double)(to - from));
}

/* The delay (P1 0: one echo; P2 255: flat) or the reverb (P1 179, P2 0) on an impulse at sample 0 after 64 silent
 * blocks, with a bend (-1..1); returns L. */
static void fxmodel_render(int delay, double bend, int64_t frames, double *l)
{
    static SimDelay d;
    static SimReverb rv;
    uint32_t p[OPZ_NUM_PARAMS];
    fract32 in[SIM_BLOCK_VALUES], out[SIM_BLOCK_VALUES], b = (fract32)(bend * 2147483647.0);
    params(p, delay ? 0 : 179, delay ? 255 : 0);
    sim_delay_reset(&d);
    sim_reverb_reset(&rv);
    memset(in, 0, sizeof in);
    for (int64_t n0 = -64 * OPZ_BLOCK_FRAMES; n0 < frames; n0 += OPZ_BLOCK_FRAMES) {
        in[0] = in[1] = n0 == 0 ? 0x40000000 : 0;
        if (delay) sim_delay_render(&d, p, 5, b, in, out, SIM_FULL);
        else sim_reverb_render(&rv, p, b, in, out, SIM_FULL);
        for (int i = 0; i < OPZ_BLOCK_FRAMES && n0 >= 0 && n0 + i < frames; i++) l[n0 + i] = out[2 * i] / 2147483648.0;
    }
}

/* The level of a signal's first difference against its own (dB): its brightness. */
static double brightness_db(const double *x, int64_t from, int64_t to)
{
    double e = 0, d = 0;
    for (int64_t i = from + 1; i < to; i++) e += x[i] * x[i], d += (x[i] - x[i - 1]) * (x[i] - x[i - 1]);
    return 10 * log10(d / e);
}

static void test_bend(double *l)
{
    /* delay: bend moves the tempo by bend >> 25 BPM (-64..+63): 3/16 at 120 BPM is 16537 samples, at 183 10844, at 56
     * 35437 */
    static const struct { double bend; int64_t want; } k_delay[] = { { 0, 16537 }, { 1, 10844 }, { -1, 35437 } };
    for (int i = 0; i < 3; i++) {
        fxmodel_render(1, k_delay[i].bend, 40000, l);
        char what[96];
        snprintf(what, sizeof what, "delay bend %+.0f: first echo at sample %%.0f (want %%.0f)", k_delay[i].bend);
        int64_t at = first_nonzero(l, 40000);
        check(at == k_delay[i].want, what, (double)at, (double)k_delay[i].want);
    }
    /* reverb: bend down darkens the combs' damping (6 kHz to 0.94 kHz at full bend) */
    fxmodel_render(0, 0, OPZ_SAMPLE_RATE, l);
    double flat = brightness_db(l, 4410, OPZ_SAMPLE_RATE);
    fxmodel_render(0, -1, OPZ_SAMPLE_RATE, l);
    double dark = brightness_db(l, 4410, OPZ_SAMPLE_RATE);
    check(dark < flat - 6, "reverb bend -1: the tail %.1f dB less bright (want more than %.0f)", flat - dark, 6);
}

int main(void)
{
    static ModuleCallbackInterface cb;
    sim_callbacks_init(&cb);   /* the k_lp table */
    const int64_t max = 40 * OPZ_SAMPLE_RATE;
    double *l = calloc((size_t)max, sizeof(double)), *r = calloc((size_t)max, sizeof(double));

    /* onset: the pre-delay (FX timing 5: 1440 samples, 0: none) plus the first line (1370) */
    fdn_render(0, 0, 5, 4096, impulse, l, r);
    check(first_nonzero(l, 4096) == 2810 && first_nonzero(r, 4096) == 2810,
          "fdn onset at FX timing 5: sample %.0f (want %.0f)", (double)first_nonzero(l, 4096), 2810);
    fdn_render(0, 0, 0, 4096, impulse, l, r);
    check(first_nonzero(l, 4096) == 1370, "fdn onset at FX timing 0: sample %.0f (want %.0f)",
          (double)first_nonzero(l, 4096), 1370);
    fdn_render(0, 0, 40, 32768, impulse, l, r);
    check(first_nonzero(l, 32768) == 19872 + 1370, "fdn FX timing 40 clamps to 23: onset %.0f (want %.0f)",
          (double)first_nonzero(l, 32768), 19872 + 1370);

    /* decay against P1 and P2: TE's fdnreverb measures 0.89, 2.27 and 23.1 s (P2 255: 0.705 s / -ln g) */
    static const struct { int p1, p2; double seconds, want; } k_rt[] = {
        { 0, 0, 6, 0.890 }, { 0, 255, 6, 1.410 }, { 128, 0, 6, 2.081 }, { 128, 128, 6, 2.267 },
        { 192, 128, 14, 4.256 }, { 255, 255, 40, 23.11 },
    };
    double prev = 0;
    for (size_t i = 0; i < sizeof k_rt / sizeof k_rt[0]; i++) {
        int64_t n = (int64_t)(k_rt[i].seconds * OPZ_SAMPLE_RATE);
        fdn_render(k_rt[i].p1, k_rt[i].p2, 0, n, impulse, l, r);
        double t = t60(l, r, n);
        char what[96];
        snprintf(what, sizeof what, "fdn T60 at P1 %d, P2 %d: %%.3f s (TE %%.3f s, within 3 %%%%)", k_rt[i].p1, k_rt[i].p2);
        check(fabs(t - k_rt[i].want) <= 0.03 * k_rt[i].want, what, t, k_rt[i].want);
        if (k_rt[i].p2 == 128 || (k_rt[i].p1 == 0 && k_rt[i].p2 == 0)) {
            check(t > prev, "fdn T60 grows with P1: %.3f s after %.3f s", t, prev);
            prev = t;
        }
    }

    /* stereo: L = S - y4, R = S - y5 share four of five lines: correlation 0.8 */
    fdn_render(128, 128, 5, OPZ_SAMPLE_RATE, impulse, l, r);
    double c = correlation(l, r, OPZ_SAMPLE_RATE / 20, OPZ_SAMPLE_RATE);
    check(fabs(c - 0.80) <= 0.03, "fdn L/R correlation of the tail: %.3f (TE %.2f)", c, 0.80);

    /* level: -20 dBFS noise comes out near -30 dBFS (the gain control); TE: -29.2 at 0/0, -29.9 at 128/128 */
    s_noise = 1;
    fdn_render(0, 0, 5, 3 * OPZ_SAMPLE_RATE, noise_20, l, r);
    double lv = rms_db(l, 2 * OPZ_SAMPLE_RATE, 3 * OPZ_SAMPLE_RATE);
    check(fabs(lv - -29.2) <= 1.0, "fdn -20 dBFS noise at P1/P2 0: %.1f dBFS out (TE %.1f)", lv, -29.2);
    s_noise = 1;
    fdn_render(128, 128, 5, 3 * OPZ_SAMPLE_RATE, noise_20, l, r);
    lv = rms_db(l, 2 * OPZ_SAMPLE_RATE, 3 * OPZ_SAMPLE_RATE);
    check(fabs(lv - -29.9) <= 1.0, "fdn -20 dBFS noise at P1/P2 128: %.1f dBFS out (TE %.1f)", lv, -29.9);

    /* reset: silence in, silence out */
    fdn_render(128, 128, 5, 8192, impulse, l, r);
    static SimFdn fdn;
    uint32_t p[OPZ_NUM_PARAMS];
    fract32 in[SIM_BLOCK_VALUES] = { 0 }, out[SIM_BLOCK_VALUES];
    params(p, 128, 128);
    sim_fdn_reset(&fdn);
    double peak = 0;
    for (int b = 0; b < 200; b++) {
        sim_fdn_render(&fdn, p, 5, in, out, SIM_FULL);
        for (int i = 0; i < SIM_BLOCK_VALUES; i++) peak = fmax(peak, fabs(out[i] / 2147483648.0));
    }
    check(peak == 0, "fdn silent after a reset: peak %g (want %g)", peak, 0);

    test_bend(l);

    free(l);
    free(r);
    printf("fx models: %s\n", s_failed ? "FAILED" : "ok");
    return s_failed ? 1 : 0;
}
