/*
 * chorus.c — zoon's own "chorus2" (FX1/FX2) and master "chorus" for the simulator's OS chain, built to behave like
 * TE's `chorus2` (plug 13, "chorus-80") and `chorus` (plug 39, the master plug) (dev/docs/host.md "FX tracks",
 * "Master"): the same structure, delays, LFOs and parameter laws, our own code.
 *
 * chorus2: one line per input channel (L into A, R into B), each high-passed (784 Hz), x 1.4 and soft-clipped
 * (1.5v - 0.5v^3) on the way in, read with linear interpolation 33.87 ms x (1 +/- depth x tri) late (down to 0 at full
 * depth: the line's oldest sample), the two lines moving in opposite directions on one triangle LFO (P1: 0.041 ..
 * 0.657 Hz; P2: depth 0.05 .. 1). The outputs are cross-mixed and inverted: L = -(0.126 A + 0.874 B),
 * R = -(0.874 A + 0.126 B). Wet only, no feedback.
 *
 * chorus (master, in place): the high-passed (693 Hz) mono sum into a 46 ms line, four taps 1024 + 256 y_k samples
 * late on four sine LFOs (0.114, 0.159, 0.137, 0.183 Hz), mixed L = t0 - t1/2 + t3/2 - t2/4, R = t2 + t1/2 - t3/2 -
 * t0/4, then x <- (1 - P1/4) x + P1 wet. P1 0 leaves the mix untouched.
 */
#include <string.h>

#include "host.h"

static fract32 q(fract32 a, fract32 b) { return opz_mul_q31(a, b); }
static fract32 add(fract32 a, fract32 b) { return opz_add_q31(a, b); }
static fract32 sub(fract32 a, fract32 b) { return opz_sub_q31(a, b); }
static fract32 neg(fract32 a) { return opz_sub_q31(0, a); }

/* A line read at `pos` (1/1024 samples, in [0, len·1024)) with linear interpolation; len a power of two. */
static fract32 read_line(const fract32 *line, uint32_t len, uint32_t pos)
{
    uint32_t i = pos >> 10;
    fract32 f = (fract32)((pos & 0x3ffu) << 21);
    return add(q(line[i], sub(SIM_FULL, f)), q(line[(i + 1) & (len - 1)], f));
}

/* ---- chorus2 --------------------------------------------------------------------------------------------------- */

#define C2_D0      1529662          /* the base delay, 1493.81 samples (33.87 ms), in 1/1024 sample */
#define C2_HP      0x7271de6a       /* the input high-pass's pole and gain, 0.8941: -3 dB at 784 Hz */
#define C2_OWN     0x101d7dbf       /* 0.12591: each output's own line */
#define C2_CROSS   0x6fe28240       /* 0.87414: the other line */

void sim_chorus2_reset(SimChorus2 *s) { memset(s, 0, sizeof *s); }

/* Line `buf`'s output `D0 (1 + m)` samples before the write index w. Read before the write, as TE's: under one sample
 * (full depth, P2 near 255) it blends into line[w], the line's oldest sample (4096 samples old). */
static fract32 c2_read(const fract32 *buf, uint32_t w, fract32 m)
{
    uint32_t d = (uint32_t)add(C2_D0, q(C2_D0, m));
    return read_line(buf, SIM_CHORUS2_LEN, (w * 1024u + SIM_CHORUS2_LEN * 1024u - d) % (SIM_CHORUS2_LEN * 1024u));
}

void sim_chorus2_render(SimChorus2 *s, const uint32_t *params, const fract32 *in, fract32 *out, fract32 gain)
{
    fract32 p1 = (fract32)(params[OPZ_P_P1] & 0x7fffffffu), p2 = (fract32)(params[OPZ_P_P2] & 0x7fffffffu);
    fract32 pan = (fract32)(params[OPZ_P_PAN] & 0x7fffffffu), g = q(gain, (fract32)(params[OPZ_P_LEVEL] & 0x7fffffffu));
    fract32 inc[2] = { sub(q(g, opz_shl_q31(sub(SIM_FULL, pan), 1)), s->g[0]) >> 8,
                       sub(q(g, opz_shl_q31(pan, 1)), s->g[1]) >> 8 };
    fract32 depth = add(q(p2, 0x7999999a), 0x06666666);           /* 0.05 + 0.95 P2 */
    fract32 depth_inc = sub(depth, s->depth) >> 6;                /* glides there within the block */
    uint32_t rate = (uint32_t)q(p1, 60000) + 4000u;               /* 0.041 .. 0.657 Hz, a 2^32 phase per cycle */

    for (int n = 0; n < OPZ_BLOCK_FRAMES; n++) {
        /* a triangle, +1 at phase 0: 4 |phase - 1/2| - 1 */
        fract32 tri = opz_shl_q31(sub(opz_abs_q31(sub((fract32)(s->phase >> 1), 0x40000000)), 0x20000000), 2);
        s->phase += rate;
        fract32 m = q(s->depth, tri);
        fract32 a = c2_read(s->line[0], s->w, m), b = c2_read(s->line[1], s->w, neg(m));
        for (int ch = 0; ch < 2; ch++) {
            fract32 x = in[2 * n + ch];
            s->hp[ch] = q(C2_HP, sub(add(x, s->hp[ch]), s->x1[ch]));
            s->x1[ch] = x;
            fract32 v = add(s->hp[ch], q(s->hp[ch], 0x33333333));              /* x 1.4 */
            s->line[ch][s->w] = add(v, sub(v, q(v, q(v, v))) >> 1);         /* 1.5v - 0.5v^3 */
        }
        out[2 * n] = q(s->g[0], add(q(neg(a), C2_OWN), q(neg(b), C2_CROSS)));
        out[2 * n + 1] = q(s->g[1], add(q(neg(b), C2_OWN), q(neg(a), C2_CROSS)));
        s->g[0] = add(s->g[0], inc[0]);
        s->g[1] = add(s->g[1], inc[1]);
        s->depth = add(s->depth, depth_inc);
        s->w = (s->w + 1) & (SIM_CHORUS2_LEN - 1);
    }
}

/* ---- chorus (master) ------------------------------------------------------------------------------------------- */

/* The four LFOs' rates, 2 sin(pi f / fs) in Q31 (coupled-form sine oscillators): 0.1141, 0.1593, 0.1368, 0.1825 Hz. */
static const fract32 k_rate[4] = { 0x8864, 0xbe63, 0xa37c, 0xda1f };

void sim_chorus_reset(SimChorus *s)
{
    memset(s, 0, sizeof *s);
    for (int k = 0; k < 4; k++) s->x[k] = (fract32)0x80000000;   /* y = sin, from 0: each tap first moves longer */
}

void sim_chorus_render(SimChorus *s, const uint32_t *params, fract32 *mix)
{
    fract32 p1 = (fract32)(params[OPZ_P_P1] & 0x7fffffffu);
    fract32 c = sub(SIM_FULL, sim_klp_table()[64]);               /* the wet path's high-pass, 0.9058: 693 Hz */
    fract32 dry = sub(SIM_FULL, p1 >> 2);                         /* 1 - P1/4 */
    for (int n = 0; n < OPZ_BLOCK_FRAMES; n++) {
        fract32 hp[2];
        for (int ch = 0; ch < 2; ch++) {
            fract32 x = mix[2 * n + ch];
            hp[ch] = s->hp[ch] = q(c, sub(add(x, s->hp[ch]), s->x1[ch]));
            s->x1[ch] = x;
        }
        uint32_t w = s->w;
        s->line[w] = add(hp[0] >> 1, hp[1] >> 1);
        s->w = (w + 1) & (SIM_CHORUS_LEN - 1);
        fract32 t[4];
        for (int k = 0; k < 4; k++) {
            s->x[k] = add(s->x[k], q(k_rate[k], s->y[k]));
            s->y[k] = add(s->y[k], q(neg(k_rate[k]), s->x[k]));
            /* 1024 + 256 y samples before this sample's write (23.2 +/- 5.8 ms) */
            uint32_t pos = (w * 1024u - 0x100000u - (uint32_t)q(0x40000, s->y[k])) & (SIM_CHORUS_LEN * 1024u - 1);
            t[k] = read_line(s->line, SIM_CHORUS_LEN, pos);
        }
        if (!p1) continue;                                        /* bypass: the line and LFOs keep running */
        fract32 wet_l = sub(add(sub(t[0], t[1] >> 1), t[3] >> 1), t[2] >> 2);
        fract32 wet_r = sub(add(sub(t[2], t[3] >> 1), t[1] >> 1), t[0] >> 2);
        mix[2 * n] = add(q(dry, mix[2 * n]), q(p1, wet_l));
        mix[2 * n + 1] = add(q(dry, mix[2 * n + 1]), q(p1, wet_r));
    }
}
