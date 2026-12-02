/*
 * fxmodel.c — zoon's own FX1 delay and FX2 reverb for the simulator's OS chain, built to behave like TE's `delay`
 * and `reverb` plugs (dev/docs/host.md "FX tracks"): the same knobs, ranges, tempo sync and output convention (wet
 * only, pan = left/right balance, level x gain), our own code and delay-line layout.
 */
#include <string.h>

#include "host.h"

static fract32 q(fract32 a, fract32 b) { return opz_mul_q31(a, b); }
static fract32 add(fract32 a, fract32 b) { return opz_add_q31(a, b); }
static fract32 sub(fract32 a, fract32 b) { return opz_sub_q31(a, b); }

/* The output stage every TE effect shares: G = gain x level, left min(2(1-p), 1), right min(2p, 1), each gain moving
 * a quarter of the way per block. */
static void balance_targets(const uint32_t *params, fract32 gain, fract32 cur[2], fract32 inc[2])
{
    fract32 g = q(gain, (fract32)params[OPZ_P_LEVEL]), pan = (fract32)params[OPZ_P_PAN];
    fract32 tl = q(g, opz_shl_q31(sub(SIM_FULL, pan), 1)), tr = q(g, opz_shl_q31(pan, 1));
    inc[0] = sub(tl, cur[0]) >> 8;
    inc[1] = sub(tr, cur[1]) >> 8;
}

/* ---- FX1: tempo-synced mono delay ----------------------------------------------------------------------------- */

#define DELAY_LEN  0x80000u      /* 11.9 s: the 2 MB FX1 pool */
#define DELAY_MASK (DELAY_LEN - 1)
static fract32 s_delay_line[DELAY_LEN];

/* FX timing (sequencer key 2, the note pressed on the FX track minus 53) as a fraction of a whole note: white keys
 * from 1/128 to 4 bars, black keys 1 to 10 sixteenths. */
static const uint16_t k_timing[24][2] = {
    { 1, 128 }, { 1, 16 }, { 1, 96 }, { 2, 16 }, { 1, 64 }, { 3, 16 }, { 1, 48 }, { 1, 32 },
    { 4, 16 },  { 1, 24 }, { 5, 16 }, { 1, 12 }, { 1, 6 },  { 6, 16 }, { 1, 3 },  { 7, 16 },
    { 1, 2 },   { 8, 16 }, { 1, 1 },  { 2, 1 },  { 9, 16 }, { 3, 1 },  { 10, 16 }, { 4, 1 },
};

void sim_delay_reset(SimDelay *s)
{
    memset(s, 0, sizeof *s);
    memset(s_delay_line, 0, sizeof s_delay_line);
}

static uint32_t delay_target(int timing, int bpm)
{
    if (timing < 0 || timing > 23) timing = 5;
    if (bpm < 40) bpm = 40;
    if (bpm > 220) bpm = 220;
    uint64_t n = (uint64_t)k_timing[timing][0] * 10584000u / ((uint64_t)bpm * k_timing[timing][1]);
    return n > DELAY_LEN ? DELAY_LEN : (uint32_t)n;
}

void sim_delay_render(SimDelay *s, const uint32_t *params, int timing, fract32 bend, const fract32 *in, fract32 *out,
                      fract32 gain)
{
    const fract32 *klp = sim_klp_table();
    uint32_t p2 = params[OPZ_P_P2] & 0x7fffffffu;
    fract32 fb = q((fract32)params[OPZ_P_P1], 0x40000000);   /* P1 / 2; the write's soft clip makes repeats 0.75 P1 */
    fract32 c = klp[34 + (p2 >> 25) + (p2 >> 26)];          /* P2: echo tone, 117 Hz .. flat */
    uint32_t target = delay_target(timing, (int)(g_seq.bpm + 0.5) + (bend >> 25));   /* bend: -64..+63 BPM */
    if (!s->started) {
        s->d = (int32_t)(target << 8);
        s->started = 1;
    }
    int32_t step = ((int32_t)(target << 8) - s->d) / 16384;  /* 1/256 of the way per block: a glide */
    fract32 inc[2];
    balance_targets(params, gain, s->g, inc);
    for (int n = 0; n < OPZ_BLOCK_FRAMES; n++) {
        fract32 r = s_delay_line[(s->pos - ((uint32_t)s->d >> 8)) & DELAY_MASK];
        s->d += step;
        fract32 x = add(in[2 * n] >> 1, in[2 * n + 1] >> 1);
        s->lp = add(s->lp, q(c, sub(r, s->lp)));
        out[2 * n] = q(s->g[0], s->lp);
        out[2 * n + 1] = q(s->g[1], s->lp);
        fract32 y = add(x, q(fb, s->lp));
        s_delay_line[s->pos] = add(y, sub(y, q(y, q(y, y))) >> 1);
        s->pos = (s->pos + 1) & DELAY_MASK;
        s->g[0] = add(s->g[0], inc[0]);
        s->g[1] = add(s->g[1], inc[1]);
    }
}

/* ---- FX2: feedback-comb reverb -------------------------------------------------------------------------------- */

/* Nine recirculating lines in three groups, each read at a near tap (x0.8) and at its end (x0.8 x 0.25 or 0.225),
 * damped by a one-pole and fed back x P1^2. Lengths are zoon's own (mutually prime, 9..155 ms). */
#define REV_LINES 9
static const uint16_t k_rev_len[REV_LINES] = { 401, 1259, 5297, 3359, 1871, 5839, 617, 3463, 6829 };
static const uint16_t k_rev_tap[REV_LINES] = { 97, 241, 1609, 953, 1163, 1511, 211, 541, 2213 };
static const fract32 k_rev_far[REV_LINES] = { 0x20000000, 0x20000000, 0x1ccccccd, 0x20000000, 0x1ccccccd,
                                              0x1ccccccd, 0x1ccccccd, 0x20000000, 0x20000000 };
/* the late stereo image: +1, -1 or 0 per line and channel */
static const int8_t k_rev_l[REV_LINES] = { 0, -1, 1, 1, 1, 0, 1, 1, 0 };
static const int8_t k_rev_r[REV_LINES] = { 1, 1, 0, -1, 0, 1, -1, 0, 1 };
void sim_reverb_reset(SimReverb *s) { memset(s, 0, sizeof *s); }

void sim_reverb_render(SimReverb *s, const uint32_t *params, fract32 bend, const fract32 *in, fract32 *out,
                       fract32 gain)
{
    const fract32 *klp = sim_klp_table();
    uint32_t p1 = params[OPZ_P_P1] & 0x7fffffffu, p2 = params[OPZ_P_P2] & 0x7fffffffu;
    fract32 fb = q((fract32)p1, (fract32)p1);                 /* P1^2: decay */
    fract32 hp_pole = sub(SIM_FULL, klp[p2 >> 25]);          /* P2: input high-pass 16 Hz .. 720 Hz */
    /* ~6 kHz damping, ~28 Hz low-frequency cancel; bend down darkens the damping (to 0.94 kHz), bend up raises the
     * cancel (to 1.2 kHz) */
    int down = bend >> 26, up = bend >> 25;
    fract32 damp = klp[101 + (down < -1 ? down : -1)], slow = klp[10 + (up > 0 ? up : 0)];
    fract32 inc[2];
    balance_targets(params, gain, s->g, inc);
    for (int n = 0; n < OPZ_BLOCK_FRAMES; n++) {
        s->lf = add(s->lf, q(slow, sub(q(0x0ccccccd, s->total), s->lf)));
        fract32 x = sub(add(in[2 * n] >> 1, in[2 * n + 1] >> 1), s->lf);
        s->hp = q(hp_pole, sub(add(x, s->hp), s->x1));
        s->x1 = x;
        fract32 gin[3], acc[3] = { 0, 0, 0 }, l = 0, r = 0;
        for (int g = 0; g < 3; g++) {
            s->glf[g] = add(s->glf[g], q(slow, sub(q(0x0ccccccd, s->acc[g]), s->glf[g])));
            gin[g] = sub(s->hp, s->glf[g]);
        }
        for (int k = 0; k < REV_LINES; k++) {
            uint32_t len = k_rev_len[k], i = s->idx[k];
            fract32 far = s->line[k][i], near = s->line[k][(i + len - k_rev_tap[k]) % len];
            fract32 sum = q(0x66666666, add(q(k_rev_far[k], far), near));
            s->lp[k] = add(s->lp[k], q(damp, sub(sum, s->lp[k])));
            fract32 f = q(fb, s->lp[k]);
            s->line[k][i] = add(gin[k / 3], f);
            s->idx[k] = i + 1 == len ? 0 : i + 1;
            acc[k / 3] = add(acc[k / 3], sum);
            l = k_rev_l[k] > 0 ? add(l, f) : k_rev_l[k] < 0 ? sub(l, f) : l;
            r = k_rev_r[k] > 0 ? add(r, f) : k_rev_r[k] < 0 ? sub(r, f) : r;
        }
        for (int g = 0; g < 3; g++) s->acc[g] = acc[g];
        s->total = add(add(acc[0], acc[1]), acc[2]);
        fract32 early = q((fract32)p2, s->total);              /* P2: the mono early-tap cluster */
        out[2 * n] = q(s->g[0], add(l, early));
        out[2 * n + 1] = q(s->g[1], add(r, early));
        s->g[0] = add(s->g[0], inc[0]);
        s->g[1] = add(s->g[1], inc[1]);
    }
}
