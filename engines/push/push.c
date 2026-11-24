/*
 * push — one-knob upward and downward multiband compression for the OP-Z's master track, after the "OTT" idea:
 * three bands, each squashed from above and lifted from below, so quiet detail comes up and peaks come down.
 *
 *   P1     amount  0 = bypass, bit for bit (the mix passes untouched, as through TE's chorus at 0); up to 255 every
 *                  band's gain (compression, lift and make-up, in dB) scales from none to full
 *   P2     never read: on master it is the OS's drive, applied after the engine
 *
 * On master the OS calls renderFX with out = NULL: the engine works in place on `in`, the main mix, after FX1 and FX2
 * and before the OS's master filter, compressor, level and drive. Master has one page (P1, P2, filter, resonance): no
 * pan, level, LFO or notes reach it, `gain` is always 1.0, its words are smoothed by the OS (~93 ms).
 *
 * Signal path, per channel, on the mix halved (6 dB of headroom):
 *   low  = two one-pole low-passes at the low crossover          (12 dB/oct)
 *   rest = x - low;  mid = one one-pole low-pass of rest at the high crossover;  high = rest - mid
 *   so low + mid + high = x exactly: with every gain at 1 the mix comes back as it went in.
 *   y = gL * low + gM * mid + gH * high, doubled back with saturation.
 * Per half block (32 frames, 0.73 ms), per band: the peak of both channels over this very half (a first pass splits
 * and measures, a second applies: a look-ahead of up to 32 frames), in log2 (dB); an envelope that rises at once and
 * holds a peak for at least one period of the bass (`hold`; every band, as the gentle crossovers leave some bass in
 * the mid and high bands) before it releases, so the gain doesn't ride each bass cycle (that modulation is
 * distortion); the gain from it (each band's own: down above `above_<band>` by `ratio_down_<band>` (100.0 = ∞:1),
 * up below `below_<band>` by `ratio_up_<band>`, a hard or soft (6 dB) knee at both, the lift capped at `boost` and
 * faded out under `floor` so silence and hiss stay down; plus `gain_<band>`, its make-up), times P1; a falling gain
 * moves by `attack_<band>` (on the gain in dB; 0 = at once). A rising gain ramps across the half from the last
 * one's. A falling one drops at once past ~2 dB above its target (an onset, which masks the step), then ramps the
 * rest as fast as the band's value at the half's edge allows without a click: at once on a quiet band, over 8 frames
 * or over the half on a loud one (versions 3 and 4 dropped at once: on a loud bass, ~20 clicks a second).
 * Two halves keep the band buffers at 512 bytes of stack. Last, on a half whose band peaks and gains can reach the
 * `clip` knee, a third pass rounds the overs off (a soft clip, flat at full scale): the OP-Z is fixed point, an over
 * push clips hard is lost and the master level after it only adds gain.
 *
 * CPU: TE's chorus costs ~116 cycles per sample on master in every block (dev/docs/cpu.md § Master): stay under it.
 * Integers only; per-track data in `state` (OPZ_FX_STATE_BYTES); no pool.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_tweak.h"

#define UNITY   0x08000000                  /* a band gain of 1.0, Q27 (the loop takes its top 16 bits: Q11) */
#define DB(x)   ((int32_t)(x) * 10885)      /* dB to log2 Q16 (65536 / 6.0206) */
#define LOG_MIN (-30 * 65536)               /* silence's level, log2 Q16 */
#define G_MAX   258000                      /* the highest gain, log2 Q16: 3.94 octaves = +23.7 dB (Q27 stays < 16) */
#define G_MIN   (-12 * 65536)               /* the lowest: -72 dB */
#define FADE    (2 * 65536)                 /* the lift fades out over 2 octaves (12 dB) above `floor` */
#define HALF    32                          /* frames per detection: a block is measured and gained in two halves */
#define KEEP    DB(1)                       /* a level within 1 dB of the envelope renews its hold */
#define CLICK_SHIFT 15                      /* a falling gain moves a band's output by at most 2^-11 of full scale
                                             * (-66 dB) a frame at the half's edge: a step on a quiet band, a ramp
                                             * of up to the whole half on a loud one */
#define KNEE    65536                       /* the soft knee's width, log2 Q16: 6 dB */
#define RATIO_INF 1000                      /* a ratio of 100.0 (in tenths) is infinite: a limiter */
#define PART_SHIFT 3
#define PART    (1 << PART_SHIFT)           /* the short ramp, 8 frames */

/* log2(1 + i/32) in Q16, i = 0..32. */
static const uint16_t k_log2[33] = {
    0,     2909,  5732,  8473,  11136, 13727, 16248, 18704, 21098, 23433, 25711,
    27936, 30109, 32234, 34312, 36346, 38336, 40286, 42196, 44068, 45904, 47705,
    49472, 51207, 52911, 54584, 56229, 57845, 59434, 60997, 62534, 64047, 65535,
};

typedef struct State {
    fract32 lp1[2], lp2[2], lph[2]; /* crossovers, left and right: the low split's two poles, the high split's one */
    int32_t env[3];                 /* each band's level, log2 Q16 re the halved full scale */
    int32_t gain[3];                /* the band gains the last block ended on, Q27 */
    int32_t lg[3];                  /* the same in log2 Q16, as `attack` smooths them */
    int32_t att[3];                 /* each band's gain attack per half block (0: at once), Q31 */
    int32_t rel[3];                 /* its envelope release per half block, Q31 */
    int32_t above[3], below[3];     /* each band's thresholds, log2 Q16 */
    int32_t slope_down[3];          /* its 1 - 1/ratio, Q31, above `above` */
    int32_t slope_up[3];            /* and below `below` */
    int32_t makeup[3];              /* its make-up, log2 Q16 */
    int32_t k;                      /* crossover coefficients, Q15: the low split's in the top half, the high's below */
    int32_t clip_t, clip_l, clip_k; /* the soft clip's knee and end (Q14, in both halves) and its curve (top half) */
    uint8_t hold;                   /* the envelopes' hold, in half blocks */
    uint8_t held[3];                /* the half blocks each band's envelope still holds */
    uint8_t fresh;                  /* the next block starts from the bypass: filters and envelopes start over */
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");

/* One channel's split for pass 1 (push_split): its samples, where low and mid go (stride 2: interleaved), the three
 * filter states, the two coefficients (low split's Q15 in the top half, high split's in the bottom) and the running
 * peaks (low and mid's top halves packed, high's whole). The asm reads and writes these offsets. */
typedef struct Split {
    const fract32 *x;   /* +0 */
    fract32 *low, *mid; /* +4, +8 */
    fract32 a, b, h;    /* +12, +16, +20 */
    int32_t k;          /* +24 */
    int32_t p01;        /* +28 */
    fract32 p2;         /* +32 */
} Split;

/* Pass 2 (push_apply), both channels: the mix, the low and mid bands, the three gains (Q27: g/16 as a Q31 fraction,
 * only the top halves multiply) and their steps per frame. */
typedef struct Apply {
    fract32 *x;                      /* +0 */
    const fract32 *low, *mid;        /* +4, +8 */
    int32_t g[3], d[3];              /* +12 .. +32 */
    int32_t n;                       /* +36: frames, 1..HALF */
    int32_t shift;                   /* +40: 5 (full scale 2^31), or 4 when the clip pass follows (2^30, 2x headroom) */
} Apply;

/* Pass 3 (push_clip), both channels, a half: the output (full scale 2^30), the knee T and its end L (Q14, in both
 * halves) and K = 2^26 / (1 - T) (Q14 units, in the top half). */
typedef struct Clip {
    fract32 *x;                      /* +0 */
    int32_t t, l, k;                 /* +4, +8, +12 */
} Clip;

/* d x the top half of c (c16 = c >> 16, a Q15 coefficient): a 32 x 16 fractional product, floor; the same bits as the
 * Blackfin's "A1 = c.H * d.L (M), A0 = c.H * d.H; A1 = A1 >>> 15; r = (A0 += A1)" (engines/rebound mul_c15). */
static inline fract32 mul_c15(int32_t c16, fract32 d)
{
    return opz_mul_q31((fract32)((uint32_t)c16 << 16), d);
}

/* |top half| of v, saturated, as the Blackfin's vector ABS gives it. */
static inline int32_t abs16(fract32 v)
{
    int32_t a = v >> 16;
    return a < 0 ? (a == -32768 ? 32767 : -a) : a;
}

/* Pass 1 in C: the reference the asm matches bit for bit (and the simulator's, the goldens' and PUSH_NO_ASM's). */
static void split_c(Split *sp)
{
    const fract32 *x = sp->x;
    fract32 *lp = sp->low, *mp = sp->mid;
    fract32 a = sp->a, b = sp->b, h = sp->h, p2 = sp->p2;
    int32_t kl = sp->k >> 16, kh = (int16_t)(sp->k & 0xffff);
    int32_t pl = sp->p01 >> 16, pm = (int16_t)(sp->p01 & 0xffff);
    for (int n = 0; n < HALF; n++, x += 2, lp += 2, mp += 2) {
        fract32 xi = *x >> 1;
        a += mul_c15(kl, opz_sub_q31(xi, a));
        b += mul_c15(kl, opz_sub_q31(a, b));
        fract32 rest = opz_sub_q31(xi, b);
        h += mul_c15(kh, opz_sub_q31(rest, h));
        fract32 hi = opz_abs_q31(opz_sub_q31(rest, h));
        *lp = b;
        *mp = h;
        p2 = hi > p2 ? hi : p2;
        int32_t ml = abs16(b), mm = abs16(h);
        pl = ml > pl ? ml : pl;
        pm = mm > pm ? mm : pm;
    }
    sp->a = a;
    sp->b = b;
    sp->h = h;
    sp->p01 = (int32_t)((uint32_t)pl << 16 | (uint32_t)(uint16_t)pm);
    sp->p2 = p2;
}

/* Pass 2 in C, bit for bit the asm: per value high = x/2 - low - mid, then the three products summed in the
 * accumulators (the bottom-half products floored once), saturated, times 32. */
static void apply_c(Apply *ap)
{
    fract32 *x = ap->x;
    const fract32 *lp = ap->low, *mp = ap->mid;
    int32_t g0 = ap->g[0], g1 = ap->g[1], g2 = ap->g[2];
    for (int i = 0; i < 2 * ap->n; i++) {
        if ((i & 1) == 0) {
            g0 += ap->d[0];
            g1 += ap->d[1];
            g2 += ap->d[2];
        }
        fract32 lo = lp[i], mi = mp[i];
        fract32 hi = opz_sub_q31(opz_sub_q31(x[i] >> 1, lo), mi);
        int64_t c0 = g0 >> 16, c1 = g1 >> 16, c2 = g2 >> 16;
        int64_t hh = 2 * (c0 * (lo >> 16) + c1 * (mi >> 16) + c2 * (hi >> 16));
        int64_t hl = c0 * (lo & 0xffff) + c1 * (mi & 0xffff) + c2 * (hi & 0xffff);
        x[i] = opz_shl_q31(opz_sat32(hh + (hl >> 15)), ap->shift);
    }
}

/* Pass 3 in C, bit for bit the asm: per value, on its top half v (full scale 2^14), u = min(max(|v|, T), L) - T and
 * the correction u^2 / 4(1 - T), toward 0: identity under T, then a parabola that reaches full scale, flat, at
 * L = 2 - T; past L the final doubling saturates. 16-bit products truncated, as "(T)". */
static void clip_c(const Clip *cp)
{
    fract32 *x = cp->x;
    int32_t t = (int16_t)cp->t, l = (int16_t)cp->l, k = cp->k >> 16;
    for (int i = 0; i < 2 * HALF; i++) {
        int32_t v = x[i] >> 16, sign = v >> 15;
        int32_t a = v < 0 ? (v == -32768 ? 32767 : -v) : v;
        a = a > t ? a : t;
        a = a < l ? a : l;
        int32_t u = a - t;
        int32_t m = (u * u * 2) >> 16;
        m = (m * k * 2) >> 16;
        m = (m << 2) & 0xffff;
        m = (m ^ sign) - sign;
        x[i] = opz_shl_q31(opz_sub_q31(x[i], (fract32)((uint32_t)m << 16)), 1);
    }
}

#if defined(__bfin__) && !defined(PUSH_NO_ASM)
void push_split(Split *sp);
void push_apply(Apply *ap);
#define SPLIT push_split
#define APPLY push_apply

/* Pass 1, one channel: 24 instructions a sample. R2 a, R3 b, R4 h, R5 the coefficients, R6 low/mid peaks, R7 high's. */
__asm__(".section .text.push_split,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _push_split, STT_FUNC\n"
        "_push_split:\n"
        "\t[--SP] = (R7:4);\n"
        "\tP0 = R0;\n"
        "\tR1 = [P0 + 0];\n\tI0 = R1;\n"
        "\tR1 = [P0 + 4];\n\tI1 = R1;\n"
        "\tR1 = [P0 + 8];\n\tI2 = R1;\n"
        "\tR2 = [P0 + 12];\n\tR3 = [P0 + 16];\n\tR4 = [P0 + 20];\n"
        "\tR5 = [P0 + 24];\n\tR6 = [P0 + 28];\n\tR7 = [P0 + 32];\n"
        "\tM0 = 8 (X);\n"
        "\tP1 = 32 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P1;\n"
        "1:\tR0 = [I0 ++ M0];\n"
        "\tR0 >>>= 1;\n"
        "\tR1 = R0 - R2 (S);\n"
        "\tA1 = R5.H * R1.L (M), A0 = R5.H * R1.H;\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR1 = (A0 += A1);\n"
        "\tR2 = R2 + R1;\n"
        "\tR1 = R2 - R3 (S);\n"
        "\tA1 = R5.H * R1.L (M), A0 = R5.H * R1.H;\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR1 = (A0 += A1);\n"
        "\tR3 = R3 + R1;\n"
        "\tR0 = R0 - R3 (S) || [I1 ++ M0] = R3 || NOP;\n"
        "\tR1 = R0 - R4 (S);\n"
        "\tA1 = R5.L * R1.L (M), A0 = R5.L * R1.H;\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR1 = (A0 += A1);\n"
        "\tR4 = R4 + R1;\n"
        "\tR0 = R0 - R4 (S) || [I2 ++ M0] = R4 || NOP;\n"
        "\tR0 = ABS R0;\n"
        "\tR7 = MAX (R7, R0);\n"
        "\tR1 = PACK (R3.H, R4.H);\n"
        "\tR1 = ABS R1 (V);\n"
        "2:\tR6 = MAX (R6, R1) (V);\n"
        "\t[P0 + 12] = R2;\n\t[P0 + 16] = R3;\n\t[P0 + 20] = R4;\n"
        "\t[P0 + 28] = R6;\n\t[P0 + 32] = R7;\n"
        "\t(R7:4) = [SP++];\n"
        "\tRTS;\n"
        "\t.size _push_split, . - _push_split\n"
        "\t.text\n");

/* Pass 2, both channels, `n` frames: 32 instructions a frame. R5-R7 the gains, M1-M3 their steps; the three products
 * of a value summed in A0/A1, scaled up by R4 (`shift`). */
__asm__(".section .text.push_apply,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _push_apply, STT_FUNC\n"
        "_push_apply:\n"
        "\t[--SP] = (R7:4);\n"
        "\tP0 = R0;\n"
        "\tR1 = [P0 + 0];\n\tI0 = R1;\n\tI3 = R1;\n"
        "\tR1 = [P0 + 4];\n\tI1 = R1;\n"
        "\tR1 = [P0 + 8];\n\tI2 = R1;\n"
        "\tR5 = [P0 + 12];\n\tR6 = [P0 + 16];\n\tR7 = [P0 + 20];\n"
        "\tR1 = [P0 + 24];\n\tM1 = R1;\n"
        "\tR1 = [P0 + 28];\n\tM2 = R1;\n"
        "\tR1 = [P0 + 32];\n\tM3 = R1;\n"
        "\tP1 = [P0 + 36];\n"
        "\tR4 = [P0 + 40];\n"
        "\tLSETUP(1f, 2f) LC0 = P1;\n"
        "1:\tR0 = M1;\n"
        "\tR5 = R5 + R0;\n"
        "\tR0 = M2;\n"
        "\tR6 = R6 + R0;\n"
        "\tR0 = M3;\n"
        "\tR7 = R7 + R0;\n"
        "\tMNOP || R0 = [I0 ++] || R1 = [I1 ++];\n"
        "\tR2 = [I2 ++];\n"
        "\tR0 >>>= 1;\n"
        "\tR0 = R0 - R1 (S);\n"
        "\tR0 = R0 - R2 (S);\n"
        "\tA1 = R5.H * R1.L (M), A0 = R5.H * R1.H;\n"
        "\tA1 += R6.H * R2.L (M), A0 += R6.H * R2.H;\n"
        "\tA1 += R7.H * R0.L (M), A0 += R7.H * R0.H;\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR0 = (A0 += A1);\n"
        "\tR0 = ASHIFT R0 BY R4.L (S);\n"
        "\t[I3 ++] = R0;\n"
        "\tMNOP || R0 = [I0 ++] || R1 = [I1 ++];\n"
        "\tR2 = [I2 ++];\n"
        "\tR0 >>>= 1;\n"
        "\tR0 = R0 - R1 (S);\n"
        "\tR0 = R0 - R2 (S);\n"
        "\tA1 = R5.H * R1.L (M), A0 = R5.H * R1.H;\n"
        "\tA1 += R6.H * R2.L (M), A0 += R6.H * R2.H;\n"
        "\tA1 += R7.H * R0.L (M), A0 += R7.H * R0.H;\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR0 = (A0 += A1);\n"
        "\tR0 = ASHIFT R0 BY R4.L (S);\n"
        "2:\t[I3 ++] = R0;\n"
        "\t(R7:4) = [SP++];\n"
        "\tRTS;\n"
        "\t.size _push_apply, . - _push_apply\n"
        "\t.text\n");

/* Pass 3, both channels of a frame at once in the halves of R2: 16 instructions a frame. R4 T, R5 L, R6 K (top), R3
 * the signs; the correction comes off each value's top half (|v - c| stays under 2^15: no saturation, no borrow). */
__asm__(".section .text.push_clip,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _push_clip, STT_FUNC\n"
        "_push_clip:\n"
        "\t[--SP] = (R7:4);\n"
        "\tP0 = R0;\n"
        "\tR1 = [P0 + 0];\n\tI0 = R1;\n\tI2 = R1;\n"
        "\tR1 += 4;\n\tI1 = R1;\n\tI3 = R1;\n"
        "\tR4 = [P0 + 4];\n\tR5 = [P0 + 8];\n\tR6 = [P0 + 12];\n"
        "\tR1 = 8;\n\tM0 = R1;\n"
        "\tP1 = 32 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P1;\n"
        "1:\tMNOP || R0 = [I0 ++ M0] || R1 = [I1 ++ M0];\n"
        "\tR2 = PACK (R1.H, R0.H);\n"
        "\tR3 = R2 >>> 15 (V);\n"
        "\tR2 = ABS R2 (V);\n"
        "\tR2 = MAX (R2, R4) (V);\n"
        "\tR2 = MIN (R2, R5) (V);\n"
        "\tR2 = R2 -|- R4 (S);\n"
        "\tR2.H = R2.H * R2.H, R2.L = R2.L * R2.L (T);\n"
        "\tR2.H = R2.H * R6.H, R2.L = R2.L * R6.H (T);\n"
        "\tR2 = R2 << 2 (V);\n"
        "\tR2 = R2 ^ R3;\n"
        "\tR2 = R2 -|- R3 (S);\n"
        "\tR0.H = R0.H - R2.L (S);\n"
        "\tR1.H = R1.H - R2.H (S);\n"
        "\tR0 = R0 << 1 (S);\n"
        "\tR1 = R1 << 1 (S) || [I2 ++ M0] = R0 || NOP;\n"
        "2:\t[I3 ++ M0] = R1;\n"
        "\t(R7:4) = [SP++];\n"
        "\tRTS;\n"
        "\t.size _push_clip, . - _push_clip\n"
        "\t.text\n");
void push_clip(const Clip *cp);
#define CLIP push_clip
#else
#define SPLIT split_c
#define APPLY apply_c
#define CLIP clip_c
#endif

/* log2(p / 2^30) in Q16 for a block peak p (0: LOG_MIN). Per block. */
static int32_t level(int32_t p)
{
    if (p <= 0) return LOG_MIN;
    int n = opz_norm32(p);                               /* p << n in [2^30, 2^31) */
    uint32_t m = (uint32_t)p << n;
    uint32_t i = (m >> 25) & 31, f = (m >> 15) & 1023;
    int32_t lo = k_log2[i], hi = k_log2[i + 1];
    return lo + (((hi - lo) * (int32_t)f) >> 10) - n * 65536;
}

/* 1 - e^(-w) in Q15 for a one-pole at `hz`: w = 2 pi hz / 44100 = hz * 13.4686 / 2^16 octaves of e^. */
static int32_t onepole(int32_t hz)
{
    uint32_t e = opz_exp2_q16(-((hz * 55167) >> 12));
    return (int32_t)((65536 - e) >> 1);
}

/* 1 - e^(-T/tau) per half block (T = 0.7256 ms) for tau in tenths of a millisecond, Q31. */
static int32_t smoothing(int32_t tenths)
{
    if (tenths < 1) tenths = 1;
    uint32_t e = opz_exp2_q16(-opz_mul_q31(686065, (fract32)opz_div_one_by((uint32_t)tenths)));
    if (e >= 65536) return 0;
    return e == 0 ? 0x7fffffff : (int32_t)((65536 - e) << 15);
}

/* 1 - 1/ratio, Q31, for the ratio in tenths (10 = 1:1, RATIO_INF = infinite). */
static int32_t slope(int32_t tenths)
{
    if (tenths <= 10) return 0;
    if (tenths >= RATIO_INF) return 0x7fffffff;
    return (int32_t)((uint32_t)(tenths - 10) * opz_div_one_by((uint32_t)tenths));
}

/* Each band's tweaks: low, mid, high. */
static const int8_t k_above[3] = { OPZ_TWEAK_ABOVE_LOW, OPZ_TWEAK_ABOVE_MID, OPZ_TWEAK_ABOVE_HIGH };
static const int8_t k_ratio_down[3] = { OPZ_TWEAK_RATIO_DOWN_LOW, OPZ_TWEAK_RATIO_DOWN_MID, OPZ_TWEAK_RATIO_DOWN_HIGH };
static const int8_t k_below[3] = { OPZ_TWEAK_BELOW_LOW, OPZ_TWEAK_BELOW_MID, OPZ_TWEAK_BELOW_HIGH };
static const int8_t k_ratio_up[3] = { OPZ_TWEAK_RATIO_UP_LOW, OPZ_TWEAK_RATIO_UP_MID, OPZ_TWEAK_RATIO_UP_HIGH };
static const int8_t k_attack[3] = { OPZ_TWEAK_ATTACK_LOW, OPZ_TWEAK_ATTACK_MID, OPZ_TWEAK_ATTACK_HIGH };
static const int8_t k_release[3] = { OPZ_TWEAK_RELEASE_LOW, OPZ_TWEAK_RELEASE_MID, OPZ_TWEAK_RELEASE_HIGH };
static const int8_t k_makeup[3] = { OPZ_TWEAK_GAIN_LOW, OPZ_TWEAK_GAIN_MID, OPZ_TWEAK_GAIN_HIGH };

/* The constants the tweaks give (on the OP-Z: once, in init; in the workbench: every block, as they move). */
static void constants(State *s)
{
    s->k = onepole(opz_tweak(OPZ_TWEAK_XLOW)) << 16 | onepole(opz_tweak(OPZ_TWEAK_XHIGH));
    /* hold, in half blocks (32 frames: 1378 a second), for every band: the gentle crossovers leave some bass in the
     * mid and high bands, which a faster detector would ride and lift */
    s->hold = (uint8_t)(1 + ((opz_tweak(OPZ_TWEAK_HOLD) * 1411) >> 10));
    for (int b = 0; b < 3; b++) {
        s->above[b] = DB(opz_tweak(k_above[b]));
        s->below[b] = DB(opz_tweak(k_below[b]));
        s->slope_down[b] = slope(opz_tweak(k_ratio_down[b]));
        s->slope_up[b] = slope(opz_tweak(k_ratio_up[b]));
        s->makeup[b] = DB(opz_tweak(k_makeup[b]));
        int32_t a = opz_tweak(k_attack[b]);
        s->att[b] = a > 0 ? smoothing(10 * a) | 1 : 0;
        s->rel[b] = smoothing(10 * opz_tweak(k_release[b]));
    }
    /* the soft clip: knee T (Q14), its end L = 2 - T, K = 2^26 / (1 - T) */
    int32_t t = (int32_t)(opz_exp2_q16(DB(opz_tweak(OPZ_TWEAK_CLIP))) >> 2), l = 32768 - t;
    s->clip_t = t << 16 | t;
    s->clip_l = l << 16 | l;
    s->clip_k = (int32_t)(opz_div_one_by((uint32_t)(16384 - t)) >> 5) << 16;   /* (2^31 / (1 - T)) >> 5 */
}

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version; (void)cb;
    *memRequest = 0;
    return 1;
}

/* When master switches to this plug (interrupts masked: keep it short). */
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)mem; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    for (int b = 0; b < 3; b++) s->gain[b] = UNITY;
    s->fresh = 1;
    constants(s);
}

/* Master gets no notes but the plug switch (OPZ_NOTE_PLUG_SWITCH); params can be NULL: never read it here. */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/* How far a level is past a threshold (log2 Q16) times a slope (Q31): 0 below it, a straight line above (hard
 * knee); with `knee` soft, a parabola across the 6 dB around the threshold that meets the line at its end. */
static int32_t curve(int32_t over, int32_t slope)
{
    if (opz_tweak(OPZ_TWEAK_KNEE)) {
        if (over <= -KNEE / 2) return 0;
        if (over < KNEE / 2) {
            uint32_t x = (uint32_t)(over + KNEE / 2) >> 1;
            over = (int32_t)((x * x) >> 15);                  /* (over + W/2)^2 / 2W */
        }
    } else if (over <= 0) {
        return 0;
    }
    return opz_mul_q31(over, slope);
}

/* A band's next gain, log2 Q16, from its level (log2 Q16) and the amount (Q31). Per half block. */
static int32_t band_gain(const State *s, int b, int32_t e, fract32 amount)
{
    int32_t g = s->makeup[b] - curve(e - s->above[b], s->slope_down[b]);
    int32_t up = curve(s->below[b] - e, s->slope_up[b]);
    if (up > 0) {
        int32_t t = e - DB(opz_tweak(OPZ_TWEAK_FLOOR));
        if (t <= 0) up = 0;
        else if (t < FADE) up = opz_mul_q31(up, t << 14);
        int32_t cap = DB(opz_tweak(OPZ_TWEAK_BOOST));
        g += up > cap ? cap : up;
    }
    g = opz_mul_q31(g, amount);
    if (g > G_MAX) g = G_MAX;
    if (g < G_MIN) g = G_MIN;
    return g;
}

/* The larger |value| of two, in Q15. */
static inline uint32_t larger(fract32 a, fract32 b)
{
    a = opz_abs_q31(a);
    b = opz_abs_q31(b);
    return (uint32_t)(a > b ? a : b) >> 16;
}

/* Half a block, 32 frames: split and measure (pass 1), this half's gains, then apply them (pass 2). The band buffers
 * live on the stack, 512 bytes. */
static __attribute__((noinline)) void half(State *s, fract32 *x, fract32 amount)
{
    /* ---- pass 1, per sample: the split, each band's peak over both channels (low and mid at 16 bits, enough for
     * their level), low and mid kept for pass 2 (high = x/2 - low - mid) ---- */
    fract32 low[2 * HALF], mid[2 * HALF];
    Split sp = { x, low, mid, s->lp1[0], s->lp2[0], s->lph[0], s->k, 0, 0 };
    SPLIT(&sp);
    s->lp1[0] = sp.a;
    s->lp2[0] = sp.b;
    s->lph[0] = sp.h;
    sp.x = x + 1;
    sp.low = low + 1;
    sp.mid = mid + 1;
    sp.a = s->lp1[1];
    sp.b = s->lp2[1];
    sp.h = s->lph[1];
    SPLIT(&sp);
    s->lp1[1] = sp.a;
    s->lp2[1] = sp.b;
    s->lph[1] = sp.h;

    /* ---- levels, envelopes (rise at once, hold, release), this half's gains (`attack`), ramped from the last
     * half's ---- */
    fract32 peak[3] = { (sp.p01 >> 16) << 16, (int32_t)((uint32_t)sp.p01 << 16), sp.p2 };
    Apply ap = { x, low, mid, { 0, 0, 0 }, { 0, 0, 0 }, 0, 5 };
    /* each band's largest |value| over both channels in the half's first frame, in Q15 */
    fract32 h0 = opz_sub_q31(opz_sub_q31(x[0] >> 1, low[0]), mid[0]);
    fract32 h1 = opz_sub_q31(opz_sub_q31(x[1] >> 1, low[1]), mid[1]);
    uint32_t edge[3] = { larger(low[0], low[1]), larger(mid[0], mid[1]), larger(h0, h1) };
    int part = 0;                                             /* the bands that fall over the first PART frames */
    for (int b = 0; b < 3; b++) {
        int32_t l = level(peak[b]), e = s->env[b];
        if (s->fresh || l > e) e = l;
        if (l >= e - KEEP) s->held[b] = s->hold;
        else if (s->held[b]) s->held[b]--;
        else e += opz_mul_q31(l - e, s->rel[b]);
        s->env[b] = e;
        /* the gain: down at once, or by `attack` (on the gain, so a burst after silence is caught as fast as after
         * a quiet passage); up as the envelope releases */
        int32_t lg = band_gain(s, b, e, amount);
        if (lg < s->lg[b] && s->att[b] && !s->fresh) lg = s->lg[b] + opz_mul_q31(lg - s->lg[b], s->att[b]);
        s->lg[b] = lg;
        int32_t g = s->gain[b], t = (int32_t)(opz_exp2_q16(lg) << 11);
        int32_t d = (t - g) >> 5;
        if (t < g) {
            /* a falling gain: past ~2 dB (a quarter) above its target at once (an onset, which masks the step; a
             * ramp from there would let it through), then as fast as the band's value at the half's edge allows
             * without a click (edge value x (g - t) / frames, in output units, under 2^-11 of full scale): at once,
             * over PART frames or over the half. From the bypass, at once */
            int32_t cap = opz_add_q31(t, t >> 2);
            g = g < cap ? g : cap;
            d = (t - g) >> 5;
            uint32_t need = edge[b] * (uint32_t)((g - t) >> 15) >> CLICK_SHIFT;
            if (need <= 1 || s->fresh) {
                g = t;
                d = 0;
            } else if (need <= PART) {
                d = (t - g) >> PART_SHIFT;
                part |= 1 << b;
            }
        }
        ap.g[b] = g;
        ap.d[b] = d;
        s->gain[b] = t;
    }
    s->fresh = 0;

    /* ---- the soft clip only if this half can reach its knee: |out| <= 2 sum(band peak x band gain), each gain the
     * larger of its ramp's ends (the low and mid peaks are top halves: one step more), with 1/64 of margin ---- */
    int32_t bound = 0;
    for (int b = 0; b < 3; b++) {
        fract32 pk = b < 2 ? opz_add_q31(peak[b], 0x10000) : peak[b];
        bound = opz_add_q31(bound, opz_mul_q31(pk, ap.g[b] > s->gain[b] ? ap.g[b] : s->gain[b]));
    }
    ap.shift = opz_add_q31(bound, bound >> 6) < (s->clip_t & 0xffff) << 12 ? 5 : 4;

    /* ---- pass 2, per sample: the three bands, each by its gain ramped from the last half's (a falling one over its
     * own length, then held), summed and scaled back up by 32 (the gains' 16 and the halving) ---- */
    ap.n = HALF;
    if (part) {
        ap.n = PART;
        APPLY(&ap);
        ap.x += 2 * PART;
        ap.low += 2 * PART;
        ap.mid += 2 * PART;
        for (int b = 0; b < 3; b++) {
            ap.g[b] = part & (1 << b) ? s->gain[b] : ap.g[b] + PART * ap.d[b];
            if (part & (1 << b)) ap.d[b] = 0;
        }
        ap.n = HALF - PART;
    }
    APPLY(&ap);
    if (ap.shift == 4) {
        Clip cp = { x, s->clip_t, s->clip_l, s->clip_k };
        CLIP(&cp);
    }
}

/* 64 frames of interleaved stereo. On master out is NULL: read and write `in`. Elsewhere (not offered there) write
 * all of out. */
void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend; (void)gain;
    State *s = state;
    fract32 *x = out ? out : (fract32 *)in;
    if (out)
        for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) out[i] = in[i];

    fract32 amount = opz_param_q31(params[OPZ_P_P1]);
    if (amount == 0 && s->gain[0] == UNITY && s->gain[1] == UNITY && s->gain[2] == UNITY) {
        s->fresh = 1;                                         /* P1 at 0: the mix passes as it is */
        return;
    }
#ifdef OPZ_TWEAKS_LIVE
    constants(s);
#endif
    if (s->fresh)
        for (int c = 0; c < 2; c++) s->lp1[c] = s->lp2[c] = s->lph[c] = 0;
    half(s, x, amount);
    half(s, x + 2 * HALF, amount);
}

OPZ_EXPORTS_FX();
