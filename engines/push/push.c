/*
 * push — one-knob upward and downward multiband compression for the OP-Z's master track: three bands, each squashed
 * from above and lifted from below, so quiet detail comes up and peaks come down.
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
 * Two halves keep the band buffers at 512 bytes of stack (752 in all). Last, on a half whose band peaks and gains can
 * reach the `clip` knee, a third pass rounds the overs off (a soft clip, flat at full scale): the OP-Z is fixed point,
 * an over push clips hard is lost and the master level after it only adds gain.
 *
 * Measured: the hold spans a bass period because a gain riding each cycle distorts it (1.6 % THD on a 40 Hz tone at a
 * 1 ms hold, none measurable at 30 ms; 0.16 % at P1 255 with version 14's 4 ms hold and attacks); a hit after a quiet
 * stretch passes at most ~2 dB over its level, for under 0.73 ms. The soft clip keeps 6 dB of headroom in pass 2 and
 * brings each value over the knee T down by (|v| - T)^2 / 4 (1 - T): untouched under T, a parabola reaching full
 * scale, flat, at 2 - T (+2.2 dB over at -3 dBFS); a 0 dBFS sine comes out at -0.67 dBFS, and on a busy bounce at P1
 * 255 about 14 % of halves ran it (version 7's values). P1 0 returns before touching the mix once every gain is back
 * at 1 (two halves after P1 reaches 0): the mix bit for bit, at almost no cost.
 *
 * Tuned for the level push gets on an OP-Z: a unit's USB recording at master level 0, which is what push gets (peaks
 * -3.4 dBFS, -18.6 dBFS RMS; band peaks per half low -29, mid -19, high -37 dBFS at the median), push's model on it
 * within ~1.5 dB per band of a recording through push. At P1 255 version 14's values bring that mix 0.9 dB up (-17.7
 * dBFS RMS), its quietest passages 2 dB and its loudest 0.4 dB, the high band ~3.4 dB, its peaks to full scale (5
 * samples on the soft clip's flat top; 0.3 % of the samples past it after the master level's x1.75, where the OS
 * clips). Faster releases (60, 80, 80 ms) lift quiet passages ~4 dB but put 0.6 % past full scale.
 *
 * CPU: TE's chorus costs ~116 cycles per sample on master in every block (dev/docs/cpu.md § Master): every block
 * stays under it (`opz cycles`, measured on version 14's code: 96.4 steady, 103.7 at most in a block of the corners,
 * 111.7 in the worst block, a full-scale input with the plug selected again while playing, 1.7 at P1 0; per sample the
 * split ~49, the apply ~17, ~33 with the soft clip). The three passes are Blackfin assembly with C twins that give the
 * same bits; the band code has no branch (a branch costs 5 to 9 cycles). Integers only; per-track data in `state`
 * (OPZ_FX_STATE_BYTES); no pool.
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

/* One band: its envelope and gain, and the constants its tweaks give. */
typedef struct Band {
    int32_t env;                    /* level, log2 Q16 re the halved full scale */
    int32_t gain;                   /* the gain the last half ended on, Q27 */
    int32_t lg;                     /* the same in log2 Q16, as `attack` smooths it */
    int32_t held;                   /* the half blocks the envelope still holds */
    int32_t att;                    /* gain attack per half block (0: at once), Q31 */
    int32_t rel;                    /* envelope release per half block, Q31 */
    int32_t above, below;           /* thresholds, log2 Q16 */
    int32_t slope_down;             /* 1 - 1/ratio, Q31, above `above` */
    int32_t slope_up;               /* and below `below` */
    int32_t makeup;                 /* make-up, log2 Q16 */
} Band;

typedef struct State {
    fract32 lp1[2], lp2[2], lph[2]; /* crossovers, left and right: the low split's two poles, the high split's one */
    Band band[3];                   /* low, mid, high */
    int32_t k;                      /* crossover coefficients, Q15: the low split's in the top half, the high's below */
    int32_t clip_t, clip_l, clip_k; /* the soft clip's knee and end (Q14, in both halves) and its curve (top half) */
    int32_t floor, boost;           /* `floor` and `boost`, log2 Q16 */
    int32_t hold;                   /* the envelopes' hold, in half blocks */
    int32_t fresh;                  /* the next block starts from the bypass: filters and envelopes start over */
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");

/* One half's split for pass 1 (push_split), both channels: the mix (interleaved; each value becomes its high band),
 * where low goes (mid at low + 2 * HALF, both interleaved), the filter states (State's lp1, lp2, lph: two channels
 * each), the two coefficients (low split's Q15 in the top half, high split's in the bottom) and the peaks it returns
 * (low and mid's top halves packed, high's whole). The asm reads and writes these offsets. */
typedef struct Split {
    fract32 *x;         /* +0 */
    fract32 *low;       /* +4 */
    fract32 *f;         /* +8: a[2], b[2], h[2] */
    int32_t k;          /* +12 */
    int32_t p01;        /* +16 */
    fract32 p2;         /* +20 */
} Split;

/* A run of frames whose gains step alike: its length, its first frame's three gains (Q27: g/16 as a Q31 fraction,
 * only the top halves multiply) and their steps per frame. */
typedef struct Run {
    int32_t n;          /* +0 */
    int32_t g[3];       /* +4 .. +12 */
    int32_t d[3];       /* +16 .. +24 */
} Run;

/* Pass 2 and 3 (push_apply), both channels: high (in x, which the output overwrites) and low (mid at low + 2 * HALF),
 * one or two runs (32 frames in all), whether the soft clip follows (then the output is scaled to 2^30 for it) and its
 * knee T and end L (Q14, in both halves) and K = 2^26 / (1 - T) (Q14 units, in the top half). */
typedef struct Apply {
    fract32 *x;         /* +0 */
    const fract32 *low; /* +4 */
    int32_t runs;       /* +8: 1 or 2 */
    int32_t clip;       /* +12 */
    Run run[2];         /* +16, +44 */
    int32_t t, l, k;    /* +72, +76, +80 */
} Apply;

#if defined(__bfin__)
_Static_assert(__builtin_offsetof(State, lp2) == 8 && __builtin_offsetof(State, lph) == 16, "push_split's offsets");
_Static_assert(__builtin_offsetof(Apply, run) == 16 && sizeof(Run) == 28 && __builtin_offsetof(Apply, t) == 72,
               "push_apply's offsets");
#endif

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
    int32_t kl = sp->k >> 16, kh = (int16_t)(sp->k & 0xffff);
    int32_t pl = 0, pm = 0;
    fract32 p2 = 0;
    for (int c = 0; c < 2; c++) {
        fract32 *x = sp->x + c, *lp = sp->low + c, *mp = sp->low + 2 * HALF + c;
        fract32 a = sp->f[c], b = sp->f[2 + c], h = sp->f[4 + c];
        for (int n = 0; n < HALF; n++, x += 2, lp += 2, mp += 2) {
            fract32 xi = *x >> 1;
            a += mul_c15(kl, opz_sub_q31(xi, a));
            b += mul_c15(kl, opz_sub_q31(a, b));
            fract32 rest = opz_sub_q31(xi, b);
            h += mul_c15(kh, opz_sub_q31(rest, h));
            fract32 high = opz_sub_q31(rest, h), hi = opz_abs_q31(high);
            *x = high;
            *lp = b;
            *mp = h;
            p2 = hi > p2 ? hi : p2;
            int32_t ml = abs16(b), mm = abs16(h);
            pl = ml > pl ? ml : pl;
            pm = mm > pm ? mm : pm;
        }
        sp->f[c] = a;
        sp->f[2 + c] = b;
        sp->f[4 + c] = h;
    }
    sp->p01 = (int32_t)((uint32_t)pl << 16 | (uint32_t)(uint16_t)pm);
    sp->p2 = p2;
}

/* Pass 3 in C, bit for bit the asm: per value, on its top half v (full scale 2^14), u = min(max(|v|, T), L) - T and
 * the correction u^2 / 4(1 - T), toward 0: identity under T, then a parabola that reaches full scale, flat, at
 * L = 2 - T; past L the final doubling saturates. 16-bit products truncated, as "(T)". */
static void clip_c(const Apply *ap)
{
    fract32 *x = ap->x;
    int32_t t = (int16_t)ap->t, l = (int16_t)ap->l, k = ap->k >> 16;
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

/* Pass 2 in C, bit for bit the asm: per value the three products (low, mid, high) summed in the accumulators
 * (the bottom-half products floored once), saturated, times 32 (16 before the soft clip); each frame's gains, then
 * the step. Then pass 3 if asked. */
static void apply_c(const Apply *ap)
{
    fract32 *x = ap->x;
    const fract32 *lp = ap->low, *mp = ap->low + 2 * HALF;
    int shift = ap->clip ? 4 : 5;
    for (int r = 0; r < ap->runs; r++) {
        const Run *ru = &ap->run[r];
        uint32_t g0 = (uint32_t)ru->g[0], g1 = (uint32_t)ru->g[1], g2 = (uint32_t)ru->g[2];
        for (int j = 0; j < ru->n; j++) {
            int64_t c0 = (int32_t)g0 >> 16, c1 = (int32_t)g1 >> 16, c2 = (int32_t)g2 >> 16;
            for (int c = 0; c < 2; c++, x++, lp++, mp++) {
                fract32 lo = *lp, mi = *mp, hi = *x;
                int64_t hh = 2 * (c0 * (lo >> 16) + c1 * (mi >> 16) + c2 * (hi >> 16));
                int64_t hl = c0 * (lo & 0xffff) + c1 * (mi & 0xffff) + c2 * (hi & 0xffff);
                *x = opz_shl_q31(opz_sat32(hh + (hl >> 15)), shift);
            }
            g0 += (uint32_t)ru->d[0];
            g1 += (uint32_t)ru->d[1];
            g2 += (uint32_t)ru->d[2];
        }
    }
    if (ap->clip) clip_c(ap);
}

#if defined(__bfin__) && !defined(PUSH_NO_ASM)
void push_split(Split *sp);
void push_apply(const Apply *ap);
#define SPLIT push_split
#define APPLY push_apply

/* Pass 1: 23 instructions a sample, the next sample's load in a free slot (the last sample of each channel apart, so
 * nothing past the half is read). Per channel R2 a, R3 b, R4 h; R5 the coefficients, R6 low/mid peaks, R7 high's.
 * No instruction stores a register its 32-bit part writes (the store would take the new value). */
#define PUSH_SPLIT_STEP(LOAD)                                                                                         \
    "\tR0 >>>= 1;\n"                                                                                                  \
    "\tR1 = R0 - R2 (S);\n"                                                                                           \
    "\tA1 = R5.H * R1.L (M), A0 = R5.H * R1.H;\n"                                                                    \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\tR1 = (A0 += A1);\n"                                                                                            \
    "\tR2 = R2 + R1;\n"                                                                                               \
    "\tR1 = R2 - R3 (S);\n"                                                                                           \
    "\tA1 = R5.H * R1.L (M), A0 = R5.H * R1.H;\n"                                                                    \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\tR1 = (A0 += A1);\n"                                                                                            \
    "\tR3 = R3 + R1;\n"                                                                                               \
    "\tR0 = R0 - R3 (S) || [I1 ++ M0] = R3 || NOP;\n"                                                                 \
    "\tR1 = R0 - R4 (S);\n"                                                                                           \
    "\tA1 = R5.L * R1.L (M), A0 = R5.L * R1.H;\n"                                                                    \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\tR1 = (A0 += A1);\n"                                                                                            \
    "\tR4 = R4 + R1;\n"                                                                                               \
    "\tR0 = R0 - R4 (S) || [I2 ++ M0] = R4 || NOP;\n"                                                                 \
    "\tR1 = ABS R0 || [I3 ++ M0] = R0 || NOP;\n"                                                                      \
    "\tR7 = MAX (R7, R1)" LOAD ";\n"                                                                                  \
    "\tR1 = PACK (R3.H, R4.H);\n"                                                                                     \
    "\tR1 = ABS R1 (V);\n"
__asm__(".section .text.push_split,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _push_split, STT_FUNC\n"
        "_push_split:\n"
        "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R6;\n\t[--SP] = R7;\n"
        "\tP0 = R0;\n"
        "\tR0 = [P0 + 0];\n\tI0 = R0;\n\tI3 = R0;\n"
        "\tR0 = [P0 + 4];\n\tI1 = R0;\n"
        "\tR1 = 256 (X);\n\tR0 = R0 + R1;\n\tI2 = R0;\n"
        "\tP1 = [P0 + 8];\n"
        "\tR5 = [P0 + 12];\n"
        "\tR6 = 0;\n\tR7 = 0;\n"
        "\tM0 = 8 (X);\n"
        "\tM1 = -252 (X);\n"
        "\tP2 = 2 (X);\n"
        "\tLSETUP(3f, 4f) LC1 = P2;\n"
        "3:\tR2 = [P1 + 0];\n\tR3 = [P1 + 8];\n\tR4 = [P1 + 16];\n"
        "\tR0 = [I0 ++ M0];\n"
        "\tP2 = 31 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        "1:\n" PUSH_SPLIT_STEP(" || R0 = [I0 ++ M0] || NOP")
        "2:\tR6 = MAX (R6, R1) (V);\n"
        PUSH_SPLIT_STEP("")
        "\tR6 = MAX (R6, R1) (V);\n"
        "\t[P1 + 0] = R2;\n\t[P1 + 8] = R3;\n\t[P1 + 16] = R4;\n"
        "\tP1 += 4;\n"
        "\tI0 += M1;\n\tI1 += M1;\n\tI2 += M1;\n"
        "4:\tI3 += M1;\n"
        "\t[P0 + 16] = R6;\n\t[P0 + 20] = R7;\n"
        "\tR7 = [SP++];\n\tR6 = [SP++];\n\tR5 = [SP++];\n\tR4 = [SP++];\n"
        "\tRTS;\n"
        "\t.size _push_split, . - _push_split\n"
        "\t.text\n");

/* Pass 2, one frame (both channels): 15 instructions. R5-R7 the gains, R3 and R4 the low and mid steps, the high's
 * loaded from the run ([P1 + 24]); R0 high, then the output; R1 low, R2 mid. The loop is rotated: a frame starts with
 * its left values loaded and its gains stepped, and ends loading the next frame's and stepping the gains. */
#define PUSH_FRAME(S)                                                                                                 \
    "\tA1 = R5.H * R1.L (M), A0 = R5.H * R1.H || R1 = [I1 ++] || NOP;\n"                                             \
    "\tA1 += R6.H * R2.L (M), A0 += R6.H * R2.H || R2 = [I2 ++] || NOP;\n"                                           \
    "\tA1 += R7.H * R0.L (M), A0 += R7.H * R0.H;\n"                                                                  \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\tR0 = (A0 += A1);\n"                                                                                            \
    "\tR0 = R0 << " S " (S);\n"                                                                                       \
    "\tA1 = R5.H * R1.L (M), A0 = R5.H * R1.H || [I3 ++] = R0 || R0 = [I0 ++];\n"
#define PUSH_STEP(S, END)                                                                                             \
    PUSH_FRAME(S)                                                                                                     \
    "\tA1 += R6.H * R2.L (M), A0 += R6.H * R2.H || R1 = [P1 + 24] || NOP;\n"                                         \
    "\tA1 += R7.H * R0.L (M), A0 += R7.H * R0.H || R2 = [I2 ++] || NOP;\n"                                           \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\tR0 = (A0 += A1);\n"                                                                                            \
    "\tR0 = R0 << " S " (S);\n"                                                                                       \
    "\tR7 = R7 + R1 (NS) || R1 = [I1 ++] || NOP;\n"                                                                   \
    "\tR5 = R5 + R3 (NS) || [I3 ++] = R0 || R0 = [I0 ++];\n"                                                          \
    END "\tR6 = R6 + R4 (NS);\n"
#define PUSH_LAST(S)                                                                                                  \
    PUSH_FRAME(S)                                                                                                     \
    "\tA1 += R6.H * R2.L (M), A0 += R6.H * R2.H;\n"                                                                  \
    "\tA1 += R7.H * R0.L (M), A0 += R7.H * R0.H;\n"                                                                  \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\tR0 = (A0 += A1);\n"                                                                                            \
    "\tR0 = R0 << " S " (S);\n"                                                                                       \
    "\t[I3 ++] = R0;\n"
/* A run's gains and steps, from P1. */
#define PUSH_RUN                                                                                                      \
    "\tR5 = [P1 + 4];\n\tR6 = [P1 + 8];\n\tR7 = [P1 + 12];\n\tR3 = [P1 + 16];\n\tR4 = [P1 + 20];\n"                   \
    "\tP2 = [P1 + 0];\n"
/* Every run, the output scaled by 2^S: a first run of whole frames when there are two, then the last run less its
 * last frame, which loads nothing past the half. */
#define PUSH_RUNS(S)                                                                                                  \
    "\tMNOP || R1 = [I1 ++] || R2 = [I2 ++];\n"                                                                       \
    "\tR0 = [I0 ++];\n"                                                                                               \
    "\tR3 = [P0 + 8];\n"                                                                                              \
    "\tCC = R3 == 1;\n"                                                                                               \
    "\tIF CC JUMP 3f;\n" PUSH_RUN                                                                                     \
    "\tLSETUP(1f, 2f) LC0 = P2;\n"                                                                                    \
    "1:\n" PUSH_STEP(S, "2:")                                                                                  \
    "\tP1 += 28;\n"                                                                                                   \
    "3:\n" PUSH_RUN                                                                                                   \
    "\tP2 += -1;\n"                                                                                                   \
    "\tLSETUP(4f, 5f) LC0 = P2;\n"                                                                                    \
    "4:\n" PUSH_STEP(S, "5:") PUSH_LAST(S)

/* Pass 3, one frame, both channels at once in the halves of R2: 16 instructions. R4 T, R5 L, R6 K (top), R3 the signs
 * then the left output, R7 the right; the correction comes off each value's top half (|v - c| stays under 2^15: no
 * saturation, no borrow). Rotated: a frame starts with its values loaded, packed and signed, and ends loading,
 * packing and signing the next while it stores its outputs. */
#define PUSH_CLIP(NEXT)                                                                                               \
    "\tR2 = ABS R2 (V);\n"                                                                                            \
    "\tR2 = MAX (R2, R4) (V);\n"                                                                                      \
    "\tR2 = MIN (R2, R5) (V);\n"                                                                                      \
    "\tR2 = R2 -|- R4 (S);\n"                                                                                         \
    "\tR2.H = R2.H * R2.H, R2.L = R2.L * R2.L (T);\n"                                                                 \
    "\tR2.H = R2.H * R6.H, R2.L = R2.L * R6.H (T);\n"                                                                 \
    "\tR2 = R2 << 2 (V);\n"                                                                                           \
    "\tR2 = R2 ^ R3;\n"                                                                                               \
    "\tR2 = R2 -|- R3 (S);\n"                                                                                         \
    "\tR0.H = R0.H - R2.L (S);\n"                                                                                     \
    "\tR1.H = R1.H - R2.H (S);\n"                                                                                     \
    "\tR3 = R0 << 1 (S);\n" NEXT
__asm__(".section .text.push_apply,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _push_apply, STT_FUNC\n"
        "_push_apply:\n"
        "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R6;\n\t[--SP] = R7;\n"
        "\tP0 = R0;\n"
        "\tR0 = [P0 + 0];\n\tI0 = R0;\n\tI3 = R0;\n"
        "\tR0 = [P0 + 4];\n\tI1 = R0;\n"
        "\tR1 = 256 (X);\n\tR0 = R0 + R1;\n\tI2 = R0;\n"
        "\tP1 = P0;\n\tP1 += 16;\n"
        "\tR0 = [P0 + 12];\n"
        "\tCC = R0 == 0;\n"
        "\tIF !CC JUMP 6f;\n"
        PUSH_RUNS("5")
        "\tR7 = [SP++];\n\tR6 = [SP++];\n\tR5 = [SP++];\n\tR4 = [SP++];\n"
        "\tRTS;\n"
        "6:\n" PUSH_RUNS("4")
        "\tR0 = [P0 + 0];\n\tI0 = R0;\n\tI2 = R0;\n"
        "\tR0 += 4;\n\tI1 = R0;\n\tI3 = R0;\n"
        "\tR4 = [P0 + 72];\n\tR5 = [P0 + 76];\n\tR6 = [P0 + 80];\n"
        "\tM0 = 8 (X);\n"
        "\tMNOP || R0 = [I0 ++ M0] || R1 = [I1 ++ M0];\n"
        "\tR2 = PACK (R1.H, R0.H);\n"
        "\tR3 = R2 >>> 15 (V);\n"
        "\tP2 = 31 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        "1:\n" PUSH_CLIP("\tR7 = R1 << 1 (S) || R0 = [I0 ++ M0] || R1 = [I1 ++ M0];\n"
                         "\tR2 = PACK (R1.H, R0.H) || [I2 ++ M0] = R3 || NOP;\n")
        "2:\tR3 = R2 >>> 15 (V) || [I3 ++ M0] = R7 || NOP;\n"
        PUSH_CLIP("\tR7 = R1 << 1 (S) || [I2 ++ M0] = R3 || NOP;\n"
                  "\t[I3 ++ M0] = R7;\n")
        "\tR7 = [SP++];\n\tR6 = [SP++];\n\tR5 = [SP++];\n\tR4 = [SP++];\n"
        "\tRTS;\n"
        "\t.size _push_apply, . - _push_apply\n"
        "\t.text\n");
#else
#define SPLIT split_c
#define APPLY apply_c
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

/* The constants the tweaks give (on the OP-Z: once, in init; in the lab: every block, as they move). */
static void constants(State *s)
{
    s->k = onepole(opz_tweak(OPZ_TWEAK_XLOW)) << 16 | onepole(opz_tweak(OPZ_TWEAK_XHIGH));
    /* hold, in half blocks (32 frames: 1378 a second), for every band: the gentle crossovers leave some bass in the
     * mid and high bands, which a faster detector would ride and lift */
    s->hold = 1 + ((opz_tweak(OPZ_TWEAK_HOLD) * 1411) >> 10);
    s->floor = DB(opz_tweak(OPZ_TWEAK_FLOOR));
    s->boost = DB(opz_tweak(OPZ_TWEAK_BOOST));
    for (int b = 0; b < 3; b++) {
        Band *bd = &s->band[b];
        bd->above = DB(opz_tweak(k_above[b]));
        bd->below = DB(opz_tweak(k_below[b]));
        bd->slope_down = slope(opz_tweak(k_ratio_down[b]));
        bd->slope_up = slope(opz_tweak(k_ratio_up[b]));
        bd->makeup = DB(opz_tweak(k_makeup[b]));
        int32_t a = opz_tweak(k_attack[b]);
        bd->att = a > 0 ? smoothing(10 * a) | 1 : 0;
        bd->rel = smoothing(10 * opz_tweak(k_release[b]));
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
    for (int b = 0; b < 3; b++) s->band[b].gain = UNITY;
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

/* The band code is branch-free (a branch costs 5 to 9 cycles): every path's value is computed and the result picked
 * (on the Blackfin by a compare and a conditional move, as GCC branches on most ternaries), the same values as the
 * plain ifs. */
static inline int32_t max32(int32_t a, int32_t b) { return a > b ? a : b; }
static inline int32_t min32(int32_t a, int32_t b) { return a < b ? a : b; }
#if defined(__bfin__)
#define PICK(TEST, x, y, a, b)                                                                                        \
    __asm__("CC = %1 " TEST ";\n\tIF CC %0 = %3;" : "+d"(b) : "d"(x), "d"(y), "d"(a) : "CC", "cc")
/* x < y ? a : b */
static inline int32_t pick_lt(int32_t x, int32_t y, int32_t a, int32_t b) { PICK("< %2", x, y, a, b); return b; }
/* x <= y (unsigned) ? a : b */
static inline int32_t pick_leu(uint32_t x, uint32_t y, int32_t a, int32_t b)
{
    PICK("<= %2 (IU)", x, y, a, b);
    return b;
}
/* c != 0 ? a : b */
static inline int32_t pick_nz(int32_t c, int32_t a, int32_t b)
{
    __asm__("CC = %1 == 0;\n\tIF !CC %0 = %2;" : "+d"(b) : "d"(c), "d"(a) : "CC", "cc");
    return b;
}
#else
static inline int32_t pick_lt(int32_t x, int32_t y, int32_t a, int32_t b) { return x < y ? a : b; }
static inline int32_t pick_leu(uint32_t x, uint32_t y, int32_t a, int32_t b) { return x <= y ? a : b; }
static inline int32_t pick_nz(int32_t c, int32_t a, int32_t b) { return c ? a : b; }
#endif

/* How far a level is past a threshold (log2 Q16) times a slope (Q31): 0 below it, a straight line above (hard
 * knee); with `knee` soft, a parabola across the 6 dB around the threshold that meets the line at its end. */
static inline int32_t curve(int32_t over, int32_t slope)
{
    if (opz_tweak(OPZ_TWEAK_KNEE)) {
        uint32_t x = (uint32_t)min32(max32(over + KNEE / 2, 0), KNEE) >> 1;
        int32_t bent = (int32_t)((x * x) >> 15);              /* (over + W/2)^2 / 2W, 0 under the knee */
        return opz_mul_q31(pick_lt(over, KNEE / 2, bent, over), slope);
    }
    return opz_mul_q31(max32(over, 0), slope);
}

/* A band's next gain, log2 Q16, from its level (log2 Q16) and the amount (Q31). Per half block. */
static inline int32_t band_gain(const State *s, const Band *bd, int32_t e, fract32 amount)
{
    int32_t g = bd->makeup - curve(e - bd->above, bd->slope_down);
    int32_t up = curve(bd->below - e, bd->slope_up);
    int32_t t = e - s->floor;
    int32_t faded = opz_mul_q31(up, max32(t, 0) << 14);       /* 0 at the floor and under it */
    g += min32(pick_lt(t, FADE, faded, up), s->boost);
    g = opz_mul_q31(g, amount);
    return max32(min32(g, G_MAX), G_MIN);
}

/* 2^(x/65536) << 11 for x in G_MIN..G_MAX (-12..3 octaves): opz_exp2_q16's bits, its shift without a branch. */
static inline int32_t gain_q27(int32_t x)
{
    int32_t i = x >> 16;
    uint32_t f = (uint32_t)x & 0xffff;
    uint32_t p = 5125;
    p = (opz_mul_u16(p, f) >> 16) + 14824;
    p = (opz_mul_u16(p, f) >> 16) + 45586;
    p = (opz_mul_u16(p, f) >> 16) + 65536;
    return (int32_t)(((p << (i + 12)) >> 12) << 11);
}

/* The larger |value| of two, in Q15. */
static inline uint32_t larger(fract32 a, fract32 b)
{
    a = opz_abs_q31(a);
    b = opz_abs_q31(b);
    return (uint32_t)(a > b ? a : b) >> 16;
}

/* A block, as two halves of 32 frames: split and measure (pass 1), the half's gains, then apply them (pass 2) and round
 * the overs (pass 3). The band buffers live on the stack, 512 bytes. */
static __attribute__((noinline)) void halves(State *s, fract32 *x, fract32 amount)
{
    for (int h = 0; h < 2; h++, x += 2 * HALF) {
    /* ---- pass 1, per sample: the split, each band's peak over both channels (low and mid at 16 bits, enough for
     * their level), low and mid kept for pass 2, x becoming the high band ---- */
    fract32 band[4 * HALF];
    const fract32 *low = band, *mid = band + 2 * HALF;
    Split sp = { x, band, s->lp1, s->k, 0, 0 };
    SPLIT(&sp);

    /* ---- levels, envelopes (rise at once, hold, release), this half's gains (`attack`), ramped from the last
     * half's ---- */
    fract32 peak[3] = { (sp.p01 >> 16) << 16, (int32_t)((uint32_t)sp.p01 << 16), sp.p2 };
    int32_t g0[3], d0[3];                                     /* each band's ramp: from, step */
    /* each band's largest |value| over both channels in the half's first frame, in Q15 */
    uint32_t edge[3] = { larger(low[0], low[1]), larger(mid[0], mid[1]), larger(x[0], x[1]) };
    int part = 0;                                             /* the bands that fall over the first PART frames */
    int fresh = s->fresh;
    for (int b = 0; b < 3; b++) {
        Band *bd = &s->band[b];
        int32_t l = level(peak[b]), e = bd->env;
        e = pick_nz(fresh, l, max32(l, e));
        /* a level within KEEP of the envelope renews the hold; past it the envelope releases */
        int32_t renew = l >= e - KEEP, held = bd->held;
        int32_t released = e + opz_mul_q31(l - e, bd->rel);
        e = pick_nz(renew | held, e, released);
        bd->held = pick_nz(renew, s->hold, max32(held - 1, 0));
        bd->env = e;
        /* the gain: down at once, or by `attack` (on the gain, so a burst after silence is caught as fast as after
         * a quiet passage); up as the envelope releases */
        int32_t lg = band_gain(s, bd, e, amount), prev = bd->lg, att = pick_nz(fresh, 0, bd->att);
        int32_t eased = prev + opz_mul_q31(lg - prev, att);
        lg = pick_nz(att, pick_lt(lg, prev, eased, lg), lg);
        bd->lg = lg;
        int32_t g = bd->gain, t = gain_q27(lg);
        /* a falling gain: past ~2 dB (a quarter) above its target at once (an onset, which masks the step; a ramp
         * from there would let it through), then as fast as the band's value at the half's edge allows without a
         * click (edge value x (g - t) / frames, in output units, under 2^-11 of full scale): at once, over PART
         * frames or over the half. From the bypass, at once. (A rising gain is under t's cap already.) */
        g = min32(g, opz_add_q31(t, t >> 2));
        uint32_t need = edge[b] * (uint32_t)((g - t) >> 15) >> CLICK_SHIFT;
        int32_t falling = t < g, d = (t - g) >> 5, ds = (t - g) >> PART_SHIFT;
        int32_t now = falling & pick_leu(need, 1, 1, fresh);
        int32_t soon = falling & pick_nz(now, 0, pick_leu(need, PART, 1, 0));
        g0[b] = pick_nz(now, t, g);
        d0[b] = pick_nz(now, 0, pick_nz(soon, ds, d));
        part |= soon << b;
        bd->gain = t;
    }
    s->fresh = 0;

    /* ---- pass 2, per sample: the three bands, each by its gain ramped from the last half's (a falling one over its
     * own length, then held), summed and scaled back up by 32 (the gains' 16 and the halving): one run, or two when
     * a band ramps over the first PART frames only. Each run starts on its first frame's gains ---- */
    Apply ap;
    ap.x = x;
    ap.low = band;
    ap.runs = pick_nz(part, 2, 1);
    ap.run[0].n = pick_nz(part, PART, HALF);
    ap.run[1].n = HALF - PART;
    ap.t = s->clip_t;
    ap.l = s->clip_l;
    ap.k = s->clip_k;
    /* the soft clip only if this half can reach its knee: |out| <= 2 sum(band peak x band gain), each gain the
     * larger of its ramp's ends; on top halves rounded up, so 2^-31 x 2 sum(...) <= 2^-30 x sum, with 1/64 of margin
     * (the clip leaves a half under its knee bit for bit as it is: a margin costs time, never sound) */
    uint32_t bound = 0;
    for (int b = 0; b < 3; b++) {
        int32_t d = d0[b];
        ap.run[0].g[b] = (int32_t)((uint32_t)g0[b] + (uint32_t)d);
        ap.run[0].d[b] = d;
        /* the second run (read only if there is one): a band that ramped over PART frames holds its target */
        int32_t t = s->band[b].gain, mine = (part >> b) & 1;
        int32_t g = pick_nz(mine, t, (int32_t)((uint32_t)g0[b] + (uint32_t)(PART * d)));
        d = pick_nz(mine, 0, d);
        ap.run[1].g[b] = (int32_t)((uint32_t)g + (uint32_t)d);
        ap.run[1].d[b] = d;
        bound += opz_mul_u16((uint32_t)(peak[b] >> 16) + 1, (uint32_t)(max32(g0[b], t) >> 16) + 1);
    }
    ap.clip = bound >= 0x80000000u || (bound << 1) + (bound >> 5) >= (uint32_t)(s->clip_t & 0xffff) << 12;
    APPLY(&ap);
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
    if (amount == 0 && s->band[0].gain == UNITY && s->band[1].gain == UNITY && s->band[2].gain == UNITY) {
        s->fresh = 1;                                         /* P1 at 0: the mix passes as it is */
        return;
    }
#ifdef OPZ_TWEAKS_LIVE
    constants(s);
#endif
    if (s->fresh)
        for (int c = 0; c < 2; c++) s->lp1[c] = s->lp2[c] = s->lph[c] = 0;
    halves(s, x, amount);
}

OPZ_EXPORTS_FX();
