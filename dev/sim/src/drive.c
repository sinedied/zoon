/*
 * drive.c — op-zoo's own "dist" and "crush" for the simulator's OS chain, built to behave like TE's `dist` (plug 99)
 * and `crush` (plug 109) on FX1/FX2 (dev/docs/host.md "FX tracks"): the same structure, parameter laws, bend and
 * output convention (wet only, pan = left/right balance, level x gain), our own code.
 *
 * dist: each input sample is used twice (88.2 kHz), through four identical stages in series, and the first of the
 * two results is kept. A stage: an asymmetric shaper x + d|x|min(1, 1 - x) (d = P1^2/2), a one-pole low-pass (P2 up
 * to 128), the gain 1 + P1 plus the bend terms, the odd clipper v + v|v| - v^3 and a DC blocker whose pole drops
 * above P2 128. The output is trimmed by 1 - 0.75 P1.
 *
 * crush: a sample-and-hold with a fractional hold of 1 + 128 P1^2 samples, longer for a louder output (64 P1^3 |y|)
 * and for bend, then a one-pole smoother whose coefficient 3k (k = 0.658 P2^2 + 0.002) passes 1 at P2 181 (flat)
 * and rings at Nyquist above it. No bit-depth reduction; the output is one sample late.
 */
#include <string.h>

#include "host.h"

static fract32 q(fract32 a, fract32 b) { return opz_mul_q31(a, b); }
static fract32 add(fract32 a, fract32 b) { return opz_add_q31(a, b); }
static fract32 sub(fract32 a, fract32 b) { return opz_sub_q31(a, b); }
static fract32 neg(fract32 a) { return opz_sub_q31(0, a); }

#define HALF 0x40000000

/* TE's output stage: left G min(2(1-p), 1), right G min(2p, 1), each gain moving a quarter of the way per block. */
static void balance(fract32 g, const uint32_t *params, const fract32 cur[2], fract32 inc[2])
{
    fract32 pan = (fract32)(params[OPZ_P_PAN] & 0x7fffffffu);
    inc[0] = sub(q(g, opz_shl_q31(sub(SIM_FULL, pan), 1)), cur[0]) >> 8;
    inc[1] = sub(q(g, opz_shl_q31(pan, 1)), cur[1]) >> 8;
}

/* ---- dist ------------------------------------------------------------------------------------------------------ */

void sim_dist_reset(SimDist *s) { memset(s, 0, sizeof *s); }

void sim_dist_render(SimDist *s, const uint32_t *params, fract32 bend, const fract32 *in, fract32 *out, fract32 gain)
{
    fract32 p1 = (fract32)(params[OPZ_P_P1] & 0x7fffffffu), p2 = (fract32)(params[OPZ_P_P2] & 0x7fffffffu);
    fract32 up = bend > 0 ? bend : 0, down = bend < 0 ? neg(bend) : 0;
    uint32_t idx = ((uint32_t)p2 >> 24) + 36;
    fract32 k = sim_klp_table()[idx > 100 ? 100 : idx];          /* P2 0..128: 170 Hz .. 7.6 kHz over 4 stages */
    fract32 d = q(p1, p1) >> 1;                                   /* the shaper's asymmetry, P1^2/2 */
    fract32 over = sub(p2, HALF);                                 /* P2 above 128: the DC blocker's pole drops */
    fract32 c = sub(0x7fdfffff, q(over > 0 ? over : 0, 0x02000000));   /* 1 - 2^-10 - (P2 - 1/2)/64 */
    fract32 trim = sub(sub(SIM_FULL, p1 >> 1), p1 >> 2);          /* 1 - 0.75 P1 */
    fract32 inc[2];
    balance(q(gain, q(trim, (fract32)(params[OPZ_P_LEVEL] & 0x7fffffffu))), params, s->g, inc);

    for (int n = 0; n < OPZ_BLOCK_FRAMES; n++) {
        fract32 y[2] = { 0, 0 };
        for (int sub_sample = 0; sub_sample < 2; sub_sample++) {
            fract32 x[2] = { in[2 * n], in[2 * n + 1] };
            for (int st = 0; st < 4; st++) {
                fract32 sh[2];
                for (int ch = 0; ch < 2; ch++)   /* positive half x (1 + d(1 - x)), negative half x (1 - d) */
                    sh[ch] = add(x[ch], q(d, q(opz_abs_q31(x[ch]), sub(SIM_FULL, x[ch]))));
                for (int ch = 0; ch < 2; ch++) {
                    fract32 *lp = &s->lp[ch][st];
                    *lp = add(add(*lp, q(k, sh[ch])), q(k, neg(*lp)));
                    /* gain 1 + P1; bend up adds this channel's shaped signal, bend down takes the other's away */
                    fract32 v = sub(add(add(*lp, q(p1, *lp)), q(up, sh[ch])), q(down, sh[ch ^ 1]));
                    fract32 u = add(v, sub(q(v, opz_abs_q31(v)), q(v, q(v, v))));   /* v + v|v| - v^3 */
                    s->y[ch][st] = q(c, sub(add(u, s->y[ch][st]), s->u1[ch][st]));
                    s->u1[ch][st] = u;
                    x[ch] = s->y[ch][st];
                }
            }
            if (sub_sample == 0) {
                y[0] = x[0];
                y[1] = x[1];
            }
        }
        out[2 * n] = q(s->g[0], y[0]);
        out[2 * n + 1] = q(s->g[1], y[1]);
        s->g[0] = add(s->g[0], inc[0]);
        s->g[1] = add(s->g[1], inc[1]);
    }
}

/* ---- crush ----------------------------------------------------------------------------------------------------- */

void sim_crush_reset(SimCrush *s) { memset(s, 0, sizeof *s); }

void sim_crush_render(SimCrush *s, const uint32_t *params, fract32 bend, const fract32 *in, fract32 *out, fract32 gain)
{
    fract32 p1 = (fract32)(params[OPZ_P_P1] & 0x7fffffffu), p2 = (fract32)(params[OPZ_P_P2] & 0x7fffffffu);
    fract32 up = bend > 0 ? bend : 0, down = bend < 0 ? neg(bend) : 0;
    fract32 sq1 = q(p1, p1), sq2 = q(p2, p2);
    int32_t base = (sq1 >> 8) + 0x10000;                          /* 1 + 128 P1^2 samples, 16.16 */
    int32_t step[2] = { base + (down >> 10), base + (up >> 10) }; /* + 32 |bend|: down lengthens L, up R */
    fract32 jitter = q(p1, sq1) >> 9;                             /* + 64 P1^3 samples per unit of |y| */
    fract32 toward_half = sub(HALF, sq2);
    fract32 k[2];                                                 /* 0.658 (P2^2 + |bend| (1/2 - P2^2)) + 2^-9 */
    k[0] = add(q(add(sq2, q(down, toward_half)), 0x543ca163), 0x00400000);
    k[1] = add(q(add(sq2, q(up, toward_half)), 0x543ca163), 0x00400000);
    fract32 inc[2];
    balance(q(gain, (fract32)(params[OPZ_P_LEVEL] & 0x7fffffffu)), params, s->g, inc);

    for (int n = 0; n < OPZ_BLOCK_FRAMES; n++) {
        int32_t t = (n + 1) << 16;
        for (int ch = 0; ch < 2; ch++) {
            int32_t next = s->phase[ch] + step[ch] + q(jitter, opz_abs_q31(s->y[ch]));
            if (s->phase[ch] < t) {                               /* grab the current sample */
                s->h[ch] = in[2 * n + ch];
                s->phase[ch] = next;
            }
        }
        out[2 * n] = q(s->g[0], sub(s->y[0], q(up, s->y[1])));    /* the previous sample's y: one sample late */
        out[2 * n + 1] = q(s->g[1], sub(s->y[1], q(down, s->y[0])));
        for (int ch = 0; ch < 2; ch++) {
            /* y += a (h - y), a = 3k while |h| >= 2^-16, falling to k on (near) silence */
            fract32 e = q(k[ch], sub(s->h[ch], s->y[ch]));
            fract32 m = q(opz_abs_q31(opz_shl_q31(s->h[ch], 15)), e);
            s->y[ch] = add(s->y[ch], add(m, add(e, m)));
        }
        s->g[0] = add(s->g[0], inc[0]);
        s->g[1] = add(s->g[1], inc[1]);
    }
    s->phase[0] -= OPZ_BLOCK_FRAMES << 16;
    s->phase[1] -= OPZ_BLOCK_FRAMES << 16;
}
