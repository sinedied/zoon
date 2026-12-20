/*
 * finalizer — one-knob mastering for the OP-Z's master track, after the chain of TC Electronic's Finalizer 96K: a
 * mastering tone, mono bass and a little width, a loudness leveler, a 2-band glue compressor, then a look-ahead
 * brickwall limiter and a soft clip under a ceiling.
 *
 *   P1     amount  0 = bypass, bit for bit (the mix passes untouched, as through TE's chorus at 0). 1 .. 255 from
 *                  gentle to hard: the loudness target and the compressor's ratio rise with it, the tone and width
 *                  are full from 128, and from 171 the limiter lets peaks over the ceiling for the soft clip to round
 *   P2     never read: on master it is the OS's drive, applied after the engine
 *
 * On master the OS calls renderFX with out = NULL: the engine works in place on `in`, the main mix, after FX1 and FX2
 * and before the OS's master filter, DC blocker, the bounce tap, its compressor, level and drive. Master has one page
 * (P1, P2, filter, resonance): no pan, level, LFO or notes reach it, `gain` is always 1.0, its words are smoothed by
 * the OS (~93 ms). The ceiling holds at the bounce tap: the OS's master level after it raises the output (x1.75 at
 * 128) into its own clip, so the mixer's master level is best at 0 with this engine.
 *
 * Signal path, per frame, in mid and side (M = (L + R) / 2, S = (L - R) / 2):
 *   M: low = two one-poles at the crossover (12 dB/oct), rest = M - low, mid = a one-pole of rest at the air edge,
 *      air = rest - mid (low + mid + air = M exactly: equal gains give the input back, 0 dB and 0 degrees at every
 *      frequency, the shelves are minimum phase, under 7 degrees at the defaults). S: its one-pole at the crossover
 *      taken off (mono bass)
 *   M' = gLow * low + gMid * mid + gAir * air, S' = gSide * S_high, back to L and R at 1/16 (pass 1)
 *   every gain in dB folded into those four, ramped across the block: the leveler (all four), the low band's
 *   compressor (gLow), the upper band's (the other three), the tone (gLow, gAir) and the width (gSide)
 * then a block later (the look-ahead), the limiter's gain, a soft clip in the hard zone and back to full scale
 * (pass 3), the incoming block taking the waiting one's place in the pool.
 *
 * Leveler: loudness from the bands' energies, the low band weighted -1.5 dB as BS.1770's K curve roughly does, over
 * ~400 ms (every other block, on two blocks' energies). The loud parts' loudness is learned from it, up over
 * `lev_time`, down only at `lev_fall` dB a second, and not at all under `gate` or `gate_rel` under what it learned:
 * silence, tails and breakdowns teach it nothing, so a breakdown stays a breakdown. Its gain moves toward the target
 * at most `lev_rate` dB a second up, twice that down (for the first second after a start 8 times, the learning both
 * ways at once), within -`lev_down` .. +`lev_up`, and no further than the limiting P1 allows (`budget_lo` ..
 * `budget_hi`) on the input's peak (held, 3 dB a second down). P1's target moves at once: the leveler learns the mix,
 * P1 says where to put it.
 *
 * Compressor: each band's energy over ~5 ms (every other block), its level followed by two envelopes, one with
 * `glue_attack` and `glue_release`, one 8 times slower to rise and releasing over `glue_slow`. The larger wins, so a
 * burst releases fast and a long loud passage slowly. Threshold from the target, ratio from P1, a soft knee, at most
 * `glue_max`.
 *
 * Limiter: per 16 frames, the processed block's peak (its top halves, rounded up) and the gain that keeps it under
 * the threshold. One block ahead, a gain knot at each 16 frames is the lowest of each coming limit's linear ramp from
 * 1, 4 knots (the whole look-ahead) before it, down to it. A knot moves no higher than the release (after `lim_hold`,
 * toward 1 by `lim_release`, by `lim_slow` while it keeps limiting). The gain between knots is linear and both ends
 * are under the limit of the 16 frames between them: no output peak passes it. Threshold: the ceiling (less 0.05 dB),
 * up to `clip_drive` over it in the hard zone, where a soft clip, untouched under 2C - T, a parabola reaching the
 * ceiling C flat at the threshold T, rounds them under the ceiling.
 *
 * Bypass: P1 0 returns before touching the mix once the crossfade is done. Out of it the first block primes the
 * look-ahead (the mix passes as it is), then 8 blocks crossfade the mix into the processed one (1.45 ms late) along a
 * smoothstep. Back to P1 0, 8 blocks crossfade out and the next block starts over.
 *
 * Measured on version 1's code (the native harness on a synthesized 124 BPM track at the OP-Z's level, -17.5 LUFS,
 * peaks -4.5 dBFS, a breakdown 5.3 dB quieter): P1 40 -16.2 LUFS (crest 14.2 -> 14.0 dB), 128 -12.8 (13.6), 200 -10.6
 * (11.4), 255 -8.9 (9.7), every output peak at or under the ceiling once engaged (-0.20 dBFS). The breakdown stays 4.5
 * dB under the groove at 128 (4.0 at 255), the groove after it as loud as before it. At 128 against the mids: low +0.6
 * dB, air (over 9 kHz) +2.0 dB, side +0.9 dB above the crossover. The tone alone at 255: +1.2 dB at 30 Hz (the full
 * gain toward DC), 0 at 120 Hz and 1 kHz, +1.7 dB at 9 kHz, +2.3 at 16 kHz, +2.4 at 20 kHz. A sustained full-scale 40
 * Hz sine at the ceiling: no measurable THD at 128 (the 25 ms hold spans its period, 0.37 % with no hold), 3.5 % at
 * 255, the soft clip's own (1.4 % at 100 Hz). A clip drive of 1.5 dB buys +0.9 LU at 255, 3 dB only +1.2. The band
 * gains are multiplied at 32 bits (the cross products of their low halves too): a 16-bit gain's 1/2048 steps showed as
 * the leveler eased.
 *
 * CPU (`opz cycles`, measured on version 1's code): 88 per sample on average over the cases, ~92-95 steady under
 * the hard zone, 105 at P1 255 (the clip), 106.5 in the worst block (the plug selected again while playing, the knobs
 * moving: a crossfade's blocks), 1.6 at P1 0. The soak's costliest block 110.3 (P1 latched from 0 to 192 by a note
 * on master, past the OS's smoothing: a crossfade's block with the dry mix kept), under TE's chorus's 116 in every
 * block. Per frame: the split 28 instructions, the gains 16.5 (a step every two frames), the detection 5.5, the output
 * 9 (26 with the clip, 22 crossfading, plus 4 a sample keeping the dry mix). The per-block C 25.6 steady, 29.7 at
 * most (FIN_NO_PASSES times it alone): the leveler and the compressor's envelopes step on alternate blocks. The
 * passes are Blackfin assembly with C twins that render the same bits (FIN_NO_ASM builds the C, `opz cycles --json`
 * hashes match on every case). Integers only, per-track data in `state` (OPZ_FX_STATE_BYTES), 828 bytes of stack.
 * The pool (1 KB) holds the waiting block, then a crossfade's dry mix: 128 accesses to 16 32-byte lines a block, each
 * store alone in its instruction and a CSYNC at the render's end. The other stores that share an instruction go to
 * `in` or the stack.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_tweak.h"

#define TW(NAME) opz_tweak(OPZ_TWEAK_##NAME)

/* Rare per-block code, built for size on the OP-Z (clang, for the simulator and the lab, has no `optimize`). */
#if defined(__bfin__)
#define COLD __attribute__((noinline, optimize("Os")))
#else
#define COLD __attribute__((noinline))
#endif

#define ONE     0x7fffffff
#define DB(x)   ((int32_t)(x) * 10885)            /* dB to log2 Q16 (65536 / 6.0206) */
#define DB10(x) (((int32_t)(x) * 2177) >> 1)      /* tenths of a dB to log2 Q16 */
#define LOG_MIN (-30 * 65536)                     /* silence's level, log2 Q16 */
#define G_MAX   258000                            /* the highest band gain, log2 Q16: +23.7 dB (Q27 stays < 16) */
#define G_MIN   (-12 * 65536)                     /* the lowest: -72 dB */
#define HALF    32                                /* frames per pass 1 call: its band buffers stay at 512 bytes */
#define SUB     16                                /* frames per limiter knot */
#define NSUB    (OPZ_BLOCK_FRAMES / SUB)
#define XF      8                                 /* blocks of crossfade at the bypass's edges (11.6 ms) */
#define SETTLE  345                               /* leveler steps of fast levelling after a start (1 s) */
#define MARGIN  544                               /* the limiter aims 0.05 dB under its threshold, log2 Q16 */
#define PK_FALL 95                                /* the input's held peak falls 3 dB a second, log2 Q16 a step */
#define RATE(t) (((int32_t)(t) * 3235) >> 10)     /* tenths of a dB a second to log2 Q16 a step (two blocks) */
#define STEP    128                               /* frames per leveler or compressor step (every other block) */
#define LINE    (2 * OPZ_BLOCK_FRAMES)            /* the pool: the waiting block, then the dry mix of a crossfade */

/* 2^31 / (2^13 (1 + i/32)) rounded up, i = 0..32: the soft clip's curve without a division (a chord above the
 * curve: never less correction than exact). */
static const uint32_t k_recip[33] = {
    262144, 254201, 246724, 239675, 233017, 226720, 220753, 215093, 209716, 204601, 199729, 195084, 190651, 186414,
    182362, 178482, 174763, 171197, 167773, 164483, 161320, 158276, 155345, 152521, 149797, 147169, 144632, 142180,
    139811, 137519, 135301, 133153, 131072,
};

/* log2(1 + i/32) in Q16, i = 0..32. */
static const uint16_t k_log2[33] = {
    0,     2909,  5732,  8473,  11136, 13727, 16248, 18704, 21098, 23433, 25711,
    27936, 30109, 32234, 34312, 36346, 38336, 40286, 42196, 44068, 45904, 47705,
    49472, 51207, 52911, 54584, 56229, 57845, 59434, 60997, 62534, 64047, 65535,
};

/* The crossfade's weight after each of its blocks, Q31: a smoothstep (3x^2 - 2x^3), so it starts and ends with no
 * corner. */
static const int32_t k_fade[XF + 1] = {
    0, 92274688, 335544320, 679477248, 1073741824, 1468006400, 1811939328, 2055208960, 0x7fffffff,
};

typedef struct State {
    fract32 *line;                /* the pool: the processed block waiting for the limiter, then a crossfade's dry */
    fract32 f[4];                 /* the mid's low split (two poles), its air split, the side's low pole */
    int32_t g[4];                 /* band gains where the last ramp ended, Q27: low, mid, air, side */
    int32_t lev;                  /* the leveler's gain this block, log2 Q16 */
    int32_t lm;                   /* momentary loudness (~400 ms), energy / 4 */
    int32_t ls;                   /* learned loudness, log2 Q16 */
    int32_t lauto;                /* the leveler's own gain, log2 Q16 (the target added on top) */
    int32_t pk;                   /* the input's peak, held, log2 Q16 */
    int32_t det[2];               /* the compressor's detectors, low and upper: energy / 4 */
    uint32_t ep[2];               /* the last block's energies (low, upper): each step reads two blocks */
    int32_t tp;                   /* the last block's output peak (Q15 at 1/16) */
    int32_t fast[2], slow[2];     /* their envelopes, log2 Q16 */
    uint16_t lt[NSUB];            /* the waiting block's limits, Q15 */
    int32_t knot;                 /* the limiter's gain where the last block ended, Q31 */
    int32_t hold;                 /* knots it still holds */
    int32_t avg;                  /* its reduction averaged over ~0.5 s, Q31 */
    int16_t settle;               /* blocks of fast levelling left */
    uint8_t xf;                   /* the crossfade from the bypass, 0 .. XF blocks */
    uint8_t fresh;                /* the next block starts from the bypass */
    uint8_t valid;                /* 1: a block was measured, 2: the leveler has learned, 4: it has stepped, 8: the
                                   * envelopes have */
    uint8_t odd;                  /* the leveler steps on odd blocks, the compressor's envelopes on even ones */
    /* constants, from the tweaks: once in init on the OP-Z, every block in the lab */
    int32_t k;                    /* one-poles, Q15: the crossover's in the top half, the air edge's below */
    int32_t a_det, a_att, a_rel, a_slow_att, a_slow_rel, a_lm, a_ls; /* per step (two blocks), Q31 */
    int32_t a_avg;                /* per block, Q31 */
    int32_t r_fast, r_slow;       /* the limiter's release per knot, Q31 */
    int32_t kw;                   /* the knee: 2^34 / its width (log2 Q16), 0 for a hard one */
    int32_t slope_lo, slope_hi;   /* the compressor's 1 - 1/ratio at P1 0 and 255, Q31 */
    int32_t c14;                  /* the ceiling, its top half at half scale (full scale 2^14) */
    int32_t air;                  /* the air band's gain at full tone, log2 Q16: the shelf reaches `air_shelf` */
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");

/* Pass 1a (split): a half's mix (interleaved) into its four bands, interleaved by frame (low, mid, air, side). The asm
 * reads these offsets. */
typedef struct Split {
    const fract32 *x;             /* +0 */
    fract32 *band;                /* +4 */
    fract32 *f;                   /* +8: State's f, the four poles */
    int32_t k;                    /* +12 */
} Split;

/* Pass 1b (apply): the bands at their gains back to left and right at 1/16, into x. The gains (Q27) step every two
 * frames (the staircase this leaves is at 22.05 kHz, half the rate: no sound). */
typedef struct Apply {
    fract32 *x;                   /* +0 */
    const fract32 *band;          /* +4 */
    int32_t g[4];                 /* +8: low, mid, air, side */
    int32_t d[4];                 /* +24 */
} Apply;

/* Detection: a half's energies (low, and mid + air + side: the top halves squared over its even frames, / 32, added
 * in) and its two output peaks (Q15 at 1/16, rounded up). */
typedef struct Detect {
    const fract32 *x;             /* +0 */
    const fract32 *band;          /* +4 */
    uint32_t e[2];                /* +8 */
    int32_t *pk;                  /* +16 */
} Detect;

/* Pass 3: the waiting block at the limiter's gain into x, this one into the pool. */
typedef struct Out {
    fract32 *x;                   /* +0: this block at 1/16 in, the output out */
    fract32 *line;                /* +4: the pool: the waiting block out, this one in, the dry mix after it */
    int32_t kn[NSUB + 1];         /* +8: the limiter's knots, Q31 */
    int32_t t, l;                 /* +28, +32: the soft clip's knee and end, top halves at half scale in both halves */
    int32_t k, sh;                /* +36: its curve (top half) and shift (bottom), +40: the shift alone (C) */
    int32_t w, dw;                /* +44, +48: the crossfade's weight (Q31) before the first frame, its step */
    int32_t dk[NSUB];             /* +52: the gain's step per frame in each knot's 16 frames */
} Out;

/* d x the top half of c (c16 = c >> 16, a Q15 coefficient): a 32 x 16 fractional product, floor, the same bits as the
 * Blackfin's "A1 = c.H * d.L (M), A0 = c.H * d.H", "A1 = A1 >>> 15", "r = (A0 += A1)" (engines/push). */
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

static inline int32_t max32(int32_t a, int32_t b) { return a > b ? a : b; }
static inline int32_t min32(int32_t a, int32_t b) { return a < b ? a : b; }

/* A store to the pool (external memory) alone in its instruction: none beside another access in a loop. */
#if defined(__bfin__)
static inline void pool_store(fract32 *at, fract32 v) { __asm__ volatile("[%1] = %2;" : "=m"(*at) : "a"(at), "d"(v)); }
#else
static inline void pool_store(fract32 *at, fract32 v) { *at = v; }
#endif

/* ---- the passes in C: the reference the asm matches bit for bit (the simulator's, goldens' and FIN_NO_ASM's) ---- */

static void split_c(const Split *sp)
{
    int32_t kx = sp->k >> 16, ka = (int16_t)(sp->k & 0xffff);
    const fract32 *x = sp->x;
    fract32 *bd = sp->band;
    fract32 a = sp->f[0], b = sp->f[1], h = sp->f[2], q = sp->f[3];
    for (int n = 0; n < HALF; n++, x += 2) {
        fract32 l = x[0] >> 1, r = x[1] >> 1;
        fract32 mid = l + r, side = l - r;
        a += mul_c15(kx, opz_sub_q31(mid, a));
        b += mul_c15(kx, opz_sub_q31(a, b));
        fract32 rest = opz_sub_q31(mid, b);
        h += mul_c15(ka, opz_sub_q31(rest, h));
        q += mul_c15(kx, opz_sub_q31(side, q));
        bd[4 * n] = b;
        bd[4 * n + 1] = h;
        bd[4 * n + 2] = opz_sub_q31(rest, h);
        bd[4 * n + 3] = opz_sub_q31(side, q);
    }
    sp->f[0] = a;
    sp->f[1] = b;
    sp->f[2] = h;
    sp->f[3] = q;
}

/* g x b at 1/16 (g Q27) as the asm's accumulators make it: A0 the high halves' product (fractional: doubled), A1 both
 * cross products (mixed: the signed high half by the unsigned low one), its sum shifted down by 15 into A0. Only the
 * two low halves' product is left out (under 2^-31). A gain moving by less than its high half's step moves the sound
 * smoothly: no 1/2048 steps as the leveler eases. */
static inline int64_t hh(int32_t g, fract32 b) { return 2 * (int64_t)(g >> 16) * (b >> 16); }
static inline int64_t hl(int32_t g, fract32 b)
{
    return (int64_t)(g >> 16) * (b & 0xffff) + (int64_t)(b >> 16) * (g & 0xffff);
}

static void apply_c(Apply *ap)
{
    fract32 *x = ap->x;
    const fract32 *bd = ap->band;
    for (int n = 0; n < HALF; n++, x += 2) {
        fract32 lo = bd[4 * n], mi = bd[4 * n + 1], ai = bd[4 * n + 2], si = bd[4 * n + 3];
        int64_t h0 = hh(ap->g[0], lo) + hh(ap->g[1], mi) + hh(ap->g[2], ai);
        int64_t l0 = hl(ap->g[0], lo) + hl(ap->g[1], mi) + hl(ap->g[2], ai);
        fract32 mo = opz_sat32(h0 + (l0 >> 15));
        fract32 so = opz_sat32(hh(ap->g[3], si) + (hl(ap->g[3], si) >> 15));
        x[0] = opz_add_q31(mo, so);
        x[1] = opz_sub_q31(mo, so);
        if (n & 1)
            for (int i = 0; i < 4; i++) ap->g[i] = (int32_t)((uint32_t)ap->g[i] + (uint32_t)ap->d[i]);
    }
}

static void detect_c(Detect *dt)
{
    const fract32 *x = dt->x, *bd = dt->band;
    int64_t a0 = 0, a1 = 0;
    for (int n = 0; n < HALF; n += 2) {
        int64_t lo = bd[4 * n] >> 16, mi = bd[4 * n + 1] >> 16, ai = bd[4 * n + 2] >> 16, si = bd[4 * n + 3] >> 16;
        a0 += lo * lo;
        a1 += mi * mi + ai * ai + si * si;
    }
    dt->e[0] += (uint32_t)(a0 >> 5);
    dt->e[1] += (uint32_t)(a1 >> 5);
    for (int j = 0; j < HALF / SUB; j++) {
        int32_t pk = 0;
        for (int n = 0; n < SUB; n++, x += 2) pk = max32(pk, max32(abs16(x[0]), abs16(x[1])));
        dt->pk[j] = pk + 1;
    }
}

/* The soft clip on a value at half scale, as the asm's vector steps do it on its top half: u = min(max(|v|, t), l) - t
 * shifted up by sh, squared, times k (16-bit products, truncated), off |v|, then back to full scale. */
static inline fract32 clip_c(fract32 h, const Out *o)
{
    int32_t v = h >> 16, sign = v >> 15;
    int32_t a = abs16(h);
    a = min32(max32(a, o->t & 0xffff), o->l & 0xffff);
    int32_t u = (a - (o->t & 0xffff)) << o->sh;
    int32_t m = (u * u * 2) >> 16;
    m = (m * (o->k >> 16) * 2) >> 16;
    m = (m ^ sign) - sign;
    return opz_shl_q31(opz_sub_q31(h, (fract32)((uint32_t)m << 16)), 1);
}

static inline __attribute__((always_inline)) void out_c(const Out *o, const int clip, const int fade)
{
    fract32 *x = o->x, *ln = o->line;
    const fract32 *dry = o->line + LINE;
    int32_t w = o->w;
    for (int j = 0; j < NSUB; j++) {
        int32_t g = o->kn[j], d = o->dk[j];
        for (int f = 0; f < SUB; f++, x += 2, ln += 2, dry += 2) {
            int32_t g16 = g >> 16;
            fract32 dl = ln[0], dr = ln[1];
            pool_store(ln, x[0]);
            pool_store(ln + 1, x[1]);
            fract32 vl = mul_c15(g16, dl), vr = mul_c15(g16, dr);
            if (clip) {
                vl = clip_c(opz_shl_q31(vl, 3), o);
                vr = clip_c(opz_shl_q31(vr, 3), o);
            } else {
                vl = opz_shl_q31(vl, 4);
                vr = opz_shl_q31(vr, 4);
            }
            if (fade) {
                w += o->dw;
                int32_t w16 = w >> 16;
                vl = opz_add_q31(dry[0], mul_c15(w16, opz_sub_q31(vl, dry[0])));
                vr = opz_add_q31(dry[1], mul_c15(w16, opz_sub_q31(vr, dry[1])));
            }
            x[0] = vl;
            x[1] = vr;
            g += d;
        }
    }
}

#if defined(__bfin__) && !defined(FIN_NO_ASM)
void fin_split(const Split *sp);
void fin_apply(Apply *ap);
void fin_detect(Detect *dt);
void fin_out_plain(const Out *o);
void fin_out_clip(const Out *o);
void fin_out_fade(const Out *o);
void fin_keep(const fract32 *x, fract32 *dry);
#define KEEP(x, dry) fin_keep(x, dry)
#define SPLIT     fin_split
#define APPLY     fin_apply
#define DETECT    fin_detect
#define OUT_PLAIN fin_out_plain
#define OUT_CLIP  fin_out_clip
#define OUT_FADE  fin_out_fade

_Static_assert(__builtin_offsetof(Apply, g) == 8 && __builtin_offsetof(Apply, d) == 24, "fin_apply's offsets");
_Static_assert(__builtin_offsetof(Detect, e) == 8 && __builtin_offsetof(Detect, pk) == 16, "fin_detect's offsets");
_Static_assert(__builtin_offsetof(Out, kn) == 8 && __builtin_offsetof(Out, t) == 28 &&
               __builtin_offsetof(Out, w) == 44 && __builtin_offsetof(Out, dk) == 52, "fin_out's offsets");

#define FIN_PUSH "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R6;\n\t[--SP] = R7;\n"
#define FIN_POP  "\tR7 = [SP++];\n\tR6 = [SP++];\n\tR5 = [SP++];\n\tR4 = [SP++];\n\tRTS;\n"
#define FIN_FUNC(NAME)                                                                                                \
    ".section .text." #NAME ",\"ax\",@progbits\n\t.align 4\n\t.type _" #NAME ", STT_FUNC\n_" #NAME ":\n"
#define FIN_END(NAME)  "\t.size _" #NAME ", . - _" #NAME "\n\t.text\n"

/* Pass 1a, one frame: 28 instructions. R0 left then the mid, R1 right then the side, R2 a, R3 b (low), R4 h (mid),
 * R5 q, R6 the coefficients (crossover's top, air's bottom), R7 each step's difference and product. The bands stored
 * as they come (low, mid, air, side), the next frame's left and right loaded once their registers are free. */
#define FIN_SPLIT_FRAME(LOADL, LOADR, END)                                                                            \
    "\tR0 >>>= 1;\n"                                                                                                  \
    "\tR1 >>>= 1;\n"                                                                                                  \
    "\tR0 = R0 + R1, R1 = R0 - R1;\n"                                                                                 \
    "\tR7 = R0 - R2 (S);\n"                                                                                           \
    "\tA1 = R6.H * R7.L (M), A0 = R6.H * R7.H;\n"                                                                    \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\tR7 = (A0 += A1);\n"                                                                                            \
    "\tR2 = R2 + R7;\n"                                                                                               \
    "\tR7 = R2 - R3 (S);\n"                                                                                           \
    "\tA1 = R6.H * R7.L (M), A0 = R6.H * R7.H;\n"                                                                    \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\tR7 = (A0 += A1);\n"                                                                                            \
    "\tR3 = R3 + R7;\n"                                                                                               \
    "\tR0 = R0 - R3 (S) || [I1 ++] = R3 || NOP;\n"                                                                    \
    "\tR7 = R0 - R4 (S);\n"                                                                                           \
    "\tA1 = R6.L * R7.L (M), A0 = R6.L * R7.H;\n"                                                                    \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\tR7 = (A0 += A1);\n"                                                                                            \
    "\tR4 = R4 + R7;\n"                                                                                               \
    "\tR0 = R0 - R4 (S) || [I1 ++] = R4 || NOP;\n"                                                                    \
    "\tR7 = R1 - R5 (S) || [I1 ++] = R0 || NOP;\n"                                                                    \
    "\tA1 = R6.H * R7.L (M), A0 = R6.H * R7.H" LOADL ";\n"                                                           \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\tR7 = (A0 += A1);\n"                                                                                            \
    "\tR5 = R5 + R7;\n"                                                                                               \
    "\tR7 = R1 - R5 (S)" LOADR ";\n"                                                                                 \
    END "\t[I1 ++] = R7;\n"
__asm__(FIN_FUNC(fin_split)
        FIN_PUSH
        "\tP0 = R0;\n"
        "\tR0 = [P0 + 0];\n\tI0 = R0;\n"
        "\tR0 = [P0 + 4];\n\tI1 = R0;\n"
        "\tP1 = [P0 + 8];\n"
        "\tR6 = [P0 + 12];\n"
        "\tR2 = [P1 + 0];\n\tR3 = [P1 + 4];\n\tR4 = [P1 + 8];\n\tR5 = [P1 + 12];\n"
        "\tR0 = [I0 ++];\n\tR1 = [I0 ++];\n"
        "\tP2 = 31 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        "1:\n" FIN_SPLIT_FRAME(" || R0 = [I0 ++] || NOP", " || R1 = [I0 ++] || NOP", "2:")
        FIN_SPLIT_FRAME("", "", "")
        "\t[P1 + 0] = R2;\n\t[P1 + 4] = R3;\n\t[P1 + 8] = R4;\n\t[P1 + 12] = R5;\n"
        FIN_POP
        FIN_END(fin_split));

/* Pass 1b, two frames (A, B) at one set of gains: 33 instructions. R4-R7 the gains (low, mid, air, side), R0-R3 a
 * frame's bands, then mid and side sums, then the steps (I2 walks the four, the last load stepping back to the
 * first). Each band: A0 its gain's high half by its high half, A1 the two cross products (mixed). B's bands load as
 * A's outputs store. */
#define FIN_APPLY_MO                                                                                                  \
    "\tA1 = R4.H * R0.L (M), A0 = R4.H * R0.H;\n"
#define FIN_APPLY_PAIR(NEXT)                                                                                          \
    FIN_APPLY_MO                                                                                                      \
    "\tA1 += R0.H * R4.L (M);\n"                                                                                      \
    "\tA1 += R5.H * R1.L (M), A0 += R5.H * R1.H;\n"                                                                  \
    "\tA1 += R1.H * R5.L (M);\n"                                                                                      \
    "\tA1 += R6.H * R2.L (M), A0 += R6.H * R2.H;\n"                                                                  \
    "\tA1 += R2.H * R6.L (M);\n"                                                                                      \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\tR0 = (A0 += A1);\n"                                                                                            \
    "\tA1 = R7.H * R3.L (M), A0 = R7.H * R3.H;\n"                                                                    \
    "\tA1 += R3.H * R7.L (M);\n"                                                                                      \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\tR1 = (A0 += A1);\n"                                                                                            \
    "\tR2 = R0 + R1, R3 = R0 - R1 (S) || R0 = [I0 ++] || NOP;\n"                                                     \
    "\tA1 = R4.H * R0.L (M), A0 = R4.H * R0.H || [I1 ++] = R2 || R1 = [I0 ++];\n"                                    \
    "\tA1 += R0.H * R4.L (M) || [I1 ++] = R3 || R2 = [I0 ++];\n"                                                      \
    "\tA1 += R5.H * R1.L (M), A0 += R5.H * R1.H || R3 = [I0 ++] || NOP;\n"                                           \
    "\tA1 += R1.H * R5.L (M);\n"                                                                                      \
    "\tA1 += R6.H * R2.L (M), A0 += R6.H * R2.H;\n"                                                                  \
    "\tA1 += R2.H * R6.L (M) || R1 = [I2 ++] || NOP;\n"                                                               \
    "\tA1 = A1 >>> 15 || R2 = [I2 ++] || NOP;\n"                                                                      \
    "\tR0 = (A0 += A1);\n"                                                                                            \
    "\tA1 = R7.H * R3.L (M), A0 = R7.H * R3.H;\n"                                                                    \
    "\tA1 += R3.H * R7.L (M) || R3 = [I2 ++] || NOP;\n"                                                               \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\tR4 = R4 + R1 (NS) || R1 = [I2 ++ M2] || NOP;\n"                                                                 \
    "\tR5 = R5 + R2;\n"                                                                                               \
    "\tR6 = R6 + R3;\n"                                                                                               \
    "\tR7 = R7 + R1;\n"                                                                                               \
    "\tR1 = (A0 += A1);\n"                                                                                            \
    NEXT
#define FIN_APPLY_NEXT(END)                                                                                           \
    "\tR2 = R0 + R1, R3 = R0 - R1 (S) || R0 = [I0 ++] || NOP;\n"                                                     \
    "\tMNOP || [I1 ++] = R2 || R1 = [I0 ++];\n"                                                                       \
    "\tMNOP || [I1 ++] = R3 || R2 = [I0 ++];\n"                                                                       \
    END "\tR3 = [I0 ++];\n"
#define FIN_APPLY_LAST                                                                                                \
    "\tR2 = R0 + R1, R3 = R0 - R1 (S);\n"                                                                             \
    "\t[I1 ++] = R2;\n"                                                                                               \
    "\t[I1 ++] = R3;\n"
__asm__(FIN_FUNC(fin_apply)
        FIN_PUSH
        "\tP0 = R0;\n"
        "\tR0 = [P0 + 0];\n\tI1 = R0;\n"
        "\tR0 = [P0 + 4];\n\tI0 = R0;\n"
        "\tR0 = P0;\n\tR0 += 24;\n\tI2 = R0;\n\tM2 = -12 (X);\n"
        "\tR4 = [P0 + 8];\n\tR5 = [P0 + 12];\n\tR6 = [P0 + 16];\n\tR7 = [P0 + 20];\n"
        "\tR0 = [I0 ++];\n\tR1 = [I0 ++];\n\tR2 = [I0 ++];\n\tR3 = [I0 ++];\n"
        "\tP2 = 15 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        "1:\n" FIN_APPLY_PAIR(FIN_APPLY_NEXT("2:"))
        FIN_APPLY_PAIR(FIN_APPLY_LAST)
        "\t[P0 + 8] = R4;\n\t[P0 + 12] = R5;\n\t[P0 + 16] = R6;\n\t[P0 + 20] = R7;\n"
        FIN_POP
        FIN_END(fin_apply));

/* Detection, two frames: 11 instructions. The even frame's four bands squared into A0 (low) and A1 (the rest), both
 * frames' outputs into R7's packed peak. The next pair's low and mid load as this pair's outputs are read. The last
 * pair of the half loads nothing past it. */
#define FIN_DETECT_PAIR(NEXT, NEXT1, END)                                                                              \
    "\tR4 = PACK (R0.H, R1.H) || R2 = [I1 ++] || NOP;\n"                                                              \
    "\tA1 += R4.L * R4.L, A0 += R4.H * R4.H (IS) || R3 = [I1 ++ M1] || NOP;\n"                                       \
    "\tR4 = PACK (R2.H, R3.H) || R0 = [I0 ++] || NOP;\n"                                                              \
    "\tA1 += R4.H * R4.H (IS) || R1 = [I0 ++] || NOP;\n"                                                              \
    "\tA1 += R4.L * R4.L (IS) || R2 = [I0 ++] || NOP;\n"                                                              \
    "\tR4 = PACK (R1.H, R0.H) || R3 = [I0 ++] || NOP;\n"                                                              \
    "\tR4 = ABS R4 (V)" NEXT ";\n"                                                                                     \
    "\tR7 = MAX (R7, R4) (V);\n"                                                                                      \
    "\tR4 = PACK (R3.H, R2.H);\n"                                                                                     \
    "\tR4 = ABS R4 (V)" NEXT1 ";\n"                                                                                    \
    END "\tR7 = MAX (R7, R4) (V);\n"
#define FIN_DETECT_PEAK                                                                                               \
    "\tR6 = R7 >> 16;\n"                                                                                              \
    "\tR7 = R7.L (Z);\n"                                                                                              \
    "\tR7 = MAX (R7, R6);\n"                                                                                          \
    "\tR7 += 1;\n"
__asm__(FIN_FUNC(fin_detect)
        FIN_PUSH
        "\tP0 = R0;\n"
        "\tR0 = [P0 + 0];\n\tI0 = R0;\n"
        "\tR0 = [P0 + 4];\n\tI1 = R0;\n"
        "\tM1 = 20 (X);\n"
        "\tP1 = [P0 + 16];\n"
        "\tA1 = A0 = 0;\n"
        "\tR0 = [I1 ++];\n\tR1 = [I1 ++];\n"
        "\tR7 = 0;\n"
        "\tP2 = 8 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        "1:\n" FIN_DETECT_PAIR(" || R0 = [I1 ++] || NOP", " || R1 = [I1 ++] || NOP", "2:")
        FIN_DETECT_PEAK
        "\t[P1 ++] = R7;\n"
        "\tR7 = 0;\n"
        "\tP2 = 7 (X);\n"
        "\tLSETUP(3f, 4f) LC0 = P2;\n"
        "3:\n" FIN_DETECT_PAIR(" || R0 = [I1 ++] || NOP", " || R1 = [I1 ++] || NOP", "4:")
        FIN_DETECT_PAIR("", "", "")
        FIN_DETECT_PEAK
        "\t[P1 ++] = R7;\n"
        "\tA0 = A0 >>> 5;\n\tA1 = A1 >>> 5;\n"
        "\tR0 = A0.W;\n\tR1 = A1.W;\n"
        "\tR2 = [P0 + 8];\n\tR0 = R0 + R2;\n\t[P0 + 8] = R0;\n"
        "\tR2 = [P0 + 12];\n\tR1 = R1 + R2;\n\t[P0 + 12] = R1;\n"
        FIN_POP
        FIN_END(fin_detect));

/* A crossfade's dry mix into the pool: each store alone in its instruction (external memory), 2 cycles a value. */
__asm__(FIN_FUNC(fin_keep)
        "\tP0 = R0;\n"
        "\tI1 = R1;\n"
        "\tR0 = [P0 ++];\n"
        "\tP2 = 127 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        "1:\t[I1 ++] = R0;\n"
        "2:\tR0 = [P0 ++];\n"
        "\t[I1 ++] = R0;\n"
        "\tRTS;\n"
        FIN_END(fin_keep));

/* Pass 3: per knot's 16 frames the gain R7 (Q31) and its step. I0 this block's values (x), I3 the output (x), I2 the
 * pool's waiting values, I1 the pool's stores (each alone in its instruction: external memory). Three knots of 16
 * frames, then a fourth whose last frame loads nothing past the block. */
#define FIN_OUT(FRAME_NEXT, FRAME_LAST, KNOT, NEXT_KNOT, PC)                                                         \
    PC " = 3 (X);\n"                                                                                                  \
    "\tLSETUP(3f, 4f) LC1 = " PC ";\n"                                                                                \
    "3:\tR7 = [P1 ++];\n" KNOT                                                                                        \
    PC " = 16 (X);\n"                                                                                                 \
    "\tLSETUP(1f, 2f) LC0 = " PC ";\n"                                                                                \
    "1:\n" FRAME_NEXT("2:")                                                                                           \
    "4:\t" NEXT_KNOT ";\n"                                                                                            \
    "\tR7 = [P1 ++];\n" KNOT                                                                                          \
    PC " = 15 (X);\n"                                                                                                 \
    "\tLSETUP(5f, 6f) LC0 = " PC ";\n"                                                                                \
    "5:\n" FRAME_NEXT("6:")                                                                                           \
    FRAME_LAST

/* Plain, one frame: 9 instructions. R4/R5 the waiting left and right, R2/R3 this block's, R0/R1 the output, R6 the
 * gain's step. */
#define FIN_PLAIN(L1, L2, END)                                                                                        \
    "\tA1 = R7.H * R4.L (M), A0 = R7.H * R4.H || [I1 ++] = R2 || NOP;\n"                                             \
    "\tA1 = A1 >>> 15" L1 ";\n"                                                                                       \
    "\tR0 = (A0 += A1);\n"                                                                                            \
    "\tA1 = R7.H * R5.L (M), A0 = R7.H * R5.H || [I1 ++] = R3 || NOP;\n"                                             \
    "\tA1 = A1 >>> 15" L2 ";\n"                                                                                       \
    "\tR1 = (A0 += A1);\n"                                                                                            \
    "\tR0 = R0 << 4 (S);\n"                                                                                           \
    "\tR1 = R1 << 4 (S) || [I3 ++] = R0 || NOP;\n"                                                                    \
    END "\tR7 = R7 + R6 (NS) || [I3 ++] = R1 || NOP;\n"
#define FIN_PLAIN_NEXT(END) FIN_PLAIN(" || R2 = [I0 ++] || R4 = [I2 ++]", " || R3 = [I0 ++] || R5 = [I2 ++]", END)
#define FIN_PLAIN_LAST FIN_PLAIN("", "", "")
#define FIN_OUT_SETUP                                                                                                 \
    "\tP0 = R0;\n"                                                                                                    \
    "\tR0 = [P0 + 0];\n\tI0 = R0;\n\tI3 = R0;\n"                                                                      \
    "\tR0 = [P0 + 4];\n\tI1 = R0;\n\tI2 = R0;\n"                                                                      \
    "\tP1 = P0;\n\tP1 += 8;\n"
__asm__(FIN_FUNC(fin_out_plain)
        FIN_PUSH
        FIN_OUT_SETUP
        "\tR4 = [I2 ++];\n\tR5 = [I2 ++];\n"
        "\tR2 = [I0 ++];\n\tR3 = [I0 ++];\n"
        "\tP0 += 52;\n"
        FIN_OUT(FIN_PLAIN_NEXT, FIN_PLAIN_LAST, "\tR6 = [P0 ++];\n", "NOP", "\tP2")
        FIN_POP
        FIN_END(fin_out_plain));

/* Clip, one frame: 26 instructions. R0/R1 the waiting left and right then the output, R2/R3 this block's then the
 * clip's work (both channels' top halves packed: push's pass 3, the curve's shift and scale apart), R4 the knee, R5
 * the end, R6 the curve (top) and shift (bottom), the gain's step in the Out's scratch. */
#define FIN_CLIP(LOADS, END)                                                                                          \
    "\tA1 = R7.H * R0.L (M), A0 = R7.H * R0.H || [I1 ++] = R2 || NOP;\n"                                             \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\tR0 = (A0 += A1);\n"                                                                                            \
    "\tA1 = R7.H * R1.L (M), A0 = R7.H * R1.H || [I1 ++] = R3 || NOP;\n"                                             \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\tR1 = (A0 += A1);\n"                                                                                            \
    "\tR0 = R0 << 3 (S);\n"                                                                                           \
    "\tR1 = R1 << 3 (S);\n"                                                                                           \
    "\tR2 = PACK (R1.H, R0.H);\n"                                                                                     \
    "\tR3 = R2 >>> 15 (V);\n"                                                                                         \
    "\tR2 = ABS R2 (V);\n"                                                                                            \
    "\tR2 = MAX (R2, R4) (V);\n"                                                                                      \
    "\tR2 = MIN (R2, R5) (V);\n"                                                                                      \
    "\tR2 = R2 -|- R4 (S);\n"                                                                                         \
    "\tR2 = ASHIFT R2 BY R6.L (V);\n"                                                                                 \
    "\tR2.H = R2.H * R2.H, R2.L = R2.L * R2.L (T);\n"                                                                 \
    "\tR2.H = R2.H * R6.H, R2.L = R2.L * R6.H (T);\n"                                                                 \
    "\tR2 = R2 ^ R3;\n"                                                                                               \
    "\tR2 = R2 -|- R3 (S) || R3 = [P0] || NOP;\n"                                                                \
    "\tR0.H = R0.H - R2.L (S);\n"                                                                                     \
    "\tR1.H = R1.H - R2.H (S);\n"                                                                                     \
    "\tR0 = R0 << 1 (S);\n"                                                                                           \
    "\tR1 = R1 << 1 (S) || [I3 ++] = R0 || NOP;\n"                                                                    \
    LOADS(END)
#define FIN_CLIP_LOADS(END)                                                                                           \
    "\tR7 = R7 + R3 (NS) || [I3 ++] = R1 || R2 = [I0 ++];\n"                                                           \
    "\tMNOP || R3 = [I0 ++] || R0 = [I2 ++];\n"                                                                       \
    END "\tR1 = [I2 ++];\n"
#define FIN_CLIP_NONE(END) END "\tR7 = R7 + R3 (NS) || [I3 ++] = R1 || NOP;\n"
#define FIN_CLIP_NEXT(END) FIN_CLIP(FIN_CLIP_LOADS, END)
#define FIN_CLIP_LAST FIN_CLIP(FIN_CLIP_NONE, "")
__asm__(FIN_FUNC(fin_out_clip)
        FIN_PUSH
        FIN_OUT_SETUP
        "\tR4 = [P0 + 28];\n\tR5 = [P0 + 32];\n\tR6 = [P0 + 36];\n"
        "\tR0 = [I2 ++];\n\tR1 = [I2 ++];\n"
        "\tR2 = [I0 ++];\n\tR3 = [I0 ++];\n"
        "\tP0 += 52;\n"
        FIN_OUT(FIN_CLIP_NEXT, FIN_CLIP_LAST, "", "P0 += 4", "\tP2")
        FIN_POP
        FIN_END(fin_out_clip));

/* Fade, one frame: 22 instructions. As plain, then toward the dry mix kept in the pool (P2): R4 the weight, R5 its
 * step, R6 the gain's step. */
#define FIN_FADE(LOADS, END)                                                                                          \
    "\tA1 = R7.H * R0.L (M), A0 = R7.H * R0.H || [I1 ++] = R2 || NOP;\n"                                             \
    "\tA1 = A1 >>> 15 || R2 = [P2 ++] || NOP;\n"                                                                      \
    "\tR0 = (A0 += A1);\n"                                                                                            \
    "\tA1 = R7.H * R1.L (M), A0 = R7.H * R1.H || [I1 ++] = R3 || NOP;\n"                                             \
    "\tA1 = A1 >>> 15 || R3 = [P2 ++] || NOP;\n"                                                                      \
    "\tR1 = (A0 += A1);\n"                                                                                            \
    "\tR0 = R0 << 4 (S);\n"                                                                                           \
    "\tR1 = R1 << 4 (S);\n"                                                                                           \
    "\tR4 = R4 + R5;\n"                                                                                               \
    "\tR0 = R0 - R2 (S);\n"                                                                                           \
    "\tA1 = R4.H * R0.L (M), A0 = R4.H * R0.H;\n"                                                                    \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\tR0 = (A0 += A1);\n"                                                                                            \
    "\tR0 = R0 + R2 (S);\n"                                                                                           \
    "\tR1 = R1 - R3 (S);\n"                                                                                           \
    "\tA1 = R4.H * R1.L (M), A0 = R4.H * R1.H;\n"                                                                    \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\tR1 = (A0 += A1);\n"                                                                                            \
    LOADS(END)
#define FIN_FADE_LOADS(END)                                                                                           \
    "\tR1 = R1 + R3 (S) || [I3 ++] = R0 || R2 = [I0 ++];\n"                                                           \
    "\tR7 = R7 + R6 (NS) || [I3 ++] = R1 || R3 = [I0 ++];\n"                                                          \
    "\tR0 = [I2 ++];\n"                                                                                               \
    END "\tR1 = [I2 ++];\n"
#define FIN_FADE_NONE(END)                                                                                            \
    "\tR1 = R1 + R3 (S) || [I3 ++] = R0 || NOP;\n"                                                                    \
    END "\tR7 = R7 + R6 (NS) || [I3 ++] = R1 || NOP;\n"
#define FIN_FADE_NEXT(END) FIN_FADE(FIN_FADE_LOADS, END)
#define FIN_FADE_LAST FIN_FADE(FIN_FADE_NONE, "")
__asm__(FIN_FUNC(fin_out_fade)
        FIN_PUSH
        "\t[--SP] = P3;\n"
        FIN_OUT_SETUP
        "\tR4 = [P0 + 44];\n\tR5 = [P0 + 48];\n"
        "\tR0 = I1;\n\tR1 = 512 (X);\n\tR0 = R0 + R1;\n\tP2 = R0;\n"
        "\tR0 = [I2 ++];\n\tR1 = [I2 ++];\n"
        "\tR2 = [I0 ++];\n\tR3 = [I0 ++];\n"
        "\tP0 += 52;\n"
        FIN_OUT(FIN_FADE_NEXT, FIN_FADE_LAST, "\tR6 = [P0 ++];\n", "NOP", "\tP3")
        "\tP3 = [SP++];\n"
        FIN_POP
        FIN_END(fin_out_fade));
#else
static void out_plain_c(const Out *o) { out_c(o, 0, 0); }
static void out_clip_c(const Out *o) { out_c(o, 1, 0); }
/* A crossfade's blocks (a few at the bypass's edges): out of line. */
static __attribute__((noinline)) void out_fade_c(const Out *o) { out_c(o, 0, 1); }
#define SPLIT     split_c
#define APPLY     apply_c
#define DETECT    detect_c
#define OUT_PLAIN out_plain_c
#define OUT_CLIP  out_clip_c
#define OUT_FADE  out_fade_c
#define KEEP(x, dry)                                                                                                  \
    do {                                                                                                              \
        for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) pool_store((dry) + i, (x)[i]);                                 \
    } while (0)
#endif

/* ---- per block ---- */

/* log2(v) in Q16 (v >= 1). */
static inline int32_t lg2(uint32_t v)
{
    int32_t e = 0;
    if (v & 0x80000000u) {
        v >>= 1;
        e = 65536;
    }
    if (v == 0) return LOG_MIN;
    int n = opz_norm32((int32_t)v);                     /* v << n in [2^30, 2^31) */
    uint32_t m = v << n;
    uint32_t i = (m >> 25) & 31, f = (m >> 15) & 1023;
    int32_t lo = k_log2[i], hi = k_log2[i + 1];
    return e + ((30 - n) << 16) + lo + (((hi - lo) * (int32_t)f) >> 10);
}

/* The level (log2 Q16 re full scale, as an amplitude) of an energy / 4: a full-scale sine reads -3 dB. */
static inline int32_t elevel(int32_t e4)
{
    return e4 > 0 ? (lg2((uint32_t)e4) - 28 * 65536) >> 1 : LOG_MIN;
}

/* 2^(x/65536) << 11 for x in G_MIN..G_MAX (-12..3.94 octaves), Q27: opz_exp2_q16's bits, its shift without a branch. */
static inline int32_t gain_q27(int32_t x)
{
    x = max32(min32(x, G_MAX), G_MIN);
    int32_t i = x >> 16;
    uint32_t f = (uint32_t)x & 0xffff;
    uint32_t p = 5125;
    p = (opz_mul_u16(p, f) >> 16) + 14824;
    p = (opz_mul_u16(p, f) >> 16) + 45586;
    p = (opz_mul_u16(p, f) >> 16) + 65536;
    return (int32_t)(((p << (i + 12)) >> 12) << 11);
}

/* 1 - e^(-w) in Q15 for a one-pole at `hz`: w = 2 pi hz / 44100 = hz * 13.4686 / 2^16 octaves of e^. */
static int32_t onepole(int32_t hz)
{
    uint32_t e = opz_exp2_q16(-((hz * 55167) >> 12));
    return (int32_t)((65536 - e) >> 1);
}

/* 1 - e^(-T/tau) in Q31 for tau in ms and T `frames` frames (a block, 64, or a knot, 16). */
static int32_t coef(int32_t ms, int32_t frames)
{
    if (ms < 1) ms = 1;
    int32_t x = opz_mul_q31(frames * 2144, (fract32)opz_div_one_by((uint32_t)ms)); /* T / (tau ln 2), Q16 */
    uint32_t e = opz_exp2_q16(-x);
    return e >= 65536 ? 1 : (int32_t)((65536 - e) << 15);
}

/* 1 - 1/ratio, Q31, for the ratio in tenths. */
static int32_t slope(int32_t tenths)
{
    return tenths <= 10 ? 0 : (int32_t)((uint32_t)(tenths - 10) * opz_div_one_by((uint32_t)tenths));
}

/* The constants the tweaks give (on the OP-Z once, in init, in the lab every block, as they move). */
static COLD void constants(State *s)
{
    s->k = onepole(TW(XOVER)) << 16 | onepole(TW(AIR));
    s->a_det = coef(5, STEP);
    s->a_att = coef(TW(GLUE_ATTACK), STEP);
    s->a_rel = coef(TW(GLUE_RELEASE), STEP);
    s->a_slow_att = coef(8 * TW(GLUE_ATTACK), STEP);
    s->a_slow_rel = coef(TW(GLUE_SLOW), STEP);
    s->a_lm = coef(400, STEP);
    s->a_ls = coef(TW(LEV_TIME), STEP);
    s->a_avg = coef(500, OPZ_BLOCK_FRAMES);
    s->r_fast = coef(TW(LIM_RELEASE), SUB);
    s->r_slow = coef(TW(LIM_SLOW), SUB);
    s->kw = TW(GLUE_KNEE) > 0 ? (int32_t)(opz_div_one_by((uint32_t)DB(TW(GLUE_KNEE))) << 3) : 0;
    s->slope_lo = slope(TW(RATIO_LO));
    s->slope_hi = slope(TW(RATIO_HI));
    s->c14 = (int32_t)(opz_exp2_q16(DB10(TW(CEILING))) >> 2);
    /* A one-pole low-pass passes m = k / (2 - k) at Nyquist, so its complement, the air band, never reaches 1: at
     * Nyquist the shelf is m + r (1 - m) for a band gain r. Set r so that it is `air_shelf` there (Q16), at least
     * 1/64: as a shelf with a zero at Nyquist would (within 0.2 dB over 12 kHz at the defaults). */
    int32_t k = onepole(TW(AIR));
    int32_t m = (int32_t)(((uint32_t)k * opz_div_one_by((uint32_t)(65536 - k))) >> 15);
    int32_t want = (int32_t)opz_exp2_q16(DB10(TW(AIR_SHELF))) - m;
    uint32_t r = opz_mul_u32_shr16((uint32_t)max32(want, 0), opz_div_one_by((uint32_t)(65536 - m))) << 1;
    s->air = lg2(r > 1024 ? r : 1024) - 16 * 65536;
}

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version; (void)cb;
    *memRequest = 2 * LINE * sizeof(fract32);
    return 1;
}

/* When master switches to this plug (interrupts masked: keep it short). */
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->line = mem;
    s->fresh = 1;
    constants(s);
}

/* Master gets no notes but the plug switch (OPZ_NOTE_PLUG_SWITCH). params can be NULL: never read it here. */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/* From the bypass: filters, detectors and the limiter start over, the leveler at unity. Rare: out of line. */
static COLD void start(State *s, int32_t target)
{
    for (int i = 0; i < 4; i++) s->f[i] = 0;
    s->lm = s->ls = s->lev = 0;
    s->lauto = -target;
    s->pk = LOG_MIN;
    s->det[0] = s->det[1] = 0;
    s->fast[0] = s->fast[1] = s->slow[0] = s->slow[1] = LOG_MIN;
    for (int j = 0; j < NSUB; j++) s->lt[j] = 0x7fff;
    s->knot = ONE;
    s->hold = 0;
    s->avg = 0;
    s->settle = SETTLE;
    s->xf = 0;
    s->valid = 0;
}

/* The compressor's reduction (log2 Q16, >= 0) for a level `over` its threshold: (1 - 1/ratio) of it above, a
 * parabola across the knee's width w around it (kw = 2^34 / w, 0 for a hard knee). */
static inline int32_t reduce(int32_t over, int32_t sl, int32_t w, int32_t kw)
{
    int32_t u = over + (w >> 1), y = max32(over, 0);
    if (kw && u > 0 && u < w) {
        uint32_t q = (uint32_t)u >> 2;
        y = opz_mul_q31((int32_t)(q * q), kw);            /* u^2 / 2w */
    }
    return opz_mul_q31(y, sl);
}

/* A compressor band's detector and envelopes, from its energy / 4 (two blocks'). */
static inline void envelope(const State *s, int b, int32_t e4, int first)
{
    int32_t det = first ? e4 : s->det[b] + opz_mul_q31(e4 - s->det[b], s->a_det);
    int32_t l = elevel(det), fast = s->fast[b], slow = s->slow[b];
    fast += opz_mul_q31(l - fast, l > fast ? s->a_att : s->a_rel);
    slow += opz_mul_q31(l - slow, l > slow ? s->a_slow_att : s->a_slow_rel);
    ((State *)s)->det[b] = det;
    ((State *)s)->fast[b] = first ? l : fast;
    ((State *)s)->slow[b] = first ? l : slow;
}

/* The limiter's limit for a 16 frames' peak q (Q15 at 1/16, rounded up): 1 up to `free`, else the gain that brings it
 * to th (log2 Q16), Q31. */
static inline int32_t limit(int32_t q, int32_t free, int32_t th)
{
    if (q <= free) return ONE;
    uint32_t e = opz_exp2_q16(th - (lg2((uint32_t)q) - 11 * 65536));
    return e >= 65536 ? ONE : (int32_t)(e << 15);       /* just over `free`, the two approximations can disagree */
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

    fract32 a = opz_param_q31(params[OPZ_P_P1]);
    if (a == 0 && s->xf == 0) {
        s->fresh = 1;                                     /* P1 at 0: the mix passes as it is */
        return;
    }
#ifdef OPZ_TWEAKS_LIVE
    constants(s);
#endif
    int fresh = s->fresh;
    int xf0 = fresh ? 0 : s->xf, xf1 = fresh ? 0 : a > 0 ? min32(xf0 + 1, XF) : xf0 - 1;

    /* ---- per block: what P1 sets ---- */
    int32_t target = DB(TW(TARGET_LO)) + opz_mul_q31(DB(TW(TARGET_HI) - TW(TARGET_LO)), a);
    int32_t sl = s->slope_lo + opz_mul_q31(s->slope_hi - s->slope_lo, a);
    fract32 tone = a > 0x3fffffff ? ONE : a << 1;         /* the tone and width: full from 128 */
    int32_t low = opz_mul_q31(DB10(TW(LOW_SHELF)), tone);
    int32_t air = opz_mul_q31(s->air, tone);
    int32_t side = opz_mul_q31(DB10(TW(WIDTH)), tone);
    int32_t z = a - 0x55555555;                           /* the hard zone, from 171: the clip's drive */
    fract32 hard = z <= 0 || xf0 != XF || xf1 != XF ? 0 : z > 0x2aaaaaaa ? ONE : z * 3;
    int32_t ceil = DB10(TW(CEILING)), th = ceil + opz_mul_q31(DB10(TW(CLIP_DRIVE)), hard);
    int32_t budget = DB(TW(BUDGET_LO)) + opz_mul_q31(DB(TW(BUDGET_HI) - TW(BUDGET_LO)), a);
    if (fresh) start(s, target);

    /* ---- the leveler's gain and the compressor's reductions, from what the last block measured ---- */
    int32_t lev = 0, cl = 0, cu = 0;
    if (s->valid & 1) {
        lev = max32(min32(s->lauto + target, DB(TW(LEV_UP))), -DB(TW(LEV_DOWN)));
        lev = min32(lev, th + budget - s->pk);            /* no further than the limiting P1 allows */
        int32_t w = DB(TW(GLUE_KNEE)), most = DB(TW(GLUE_MAX));
        int32_t ol = max32(s->fast[0], s->slow[0]) + lev + low - target - DB(TW(GLUE_LOW));
        int32_t ou = max32(s->fast[1], s->slow[1]) + lev - target - DB(TW(GLUE_THRESH));
        cl = min32(reduce(ol, sl, w, s->kw), most);
        cu = min32(reduce(ou, sl, w, s->kw), most);
    }
    s->lev = lev;

    /* ---- the band gains, ramped across the block from where the last ramp ended (from the bypass: at once) ---- */
    Apply ap;
    int32_t lg[4] = { lev + low - cl, lev - cu, lev + air - cu, lev + side - cu };
    for (int i = 0; i < 4; i++) {
        int32_t t = gain_q27(lg[i]), g = fresh ? t : s->g[i], step = (t - g) >> 5;   /* a step per two frames */
        ap.g[i] = g;
        ap.d[i] = step;
        s->g[i] = g + (int32_t)((uint32_t)step << 5);
    }

    /* ---- a crossfade keeps the dry mix in the pool for pass 3 ---- */
    Out o;
    o.x = x;
    o.line = s->line;
    o.w = k_fade[xf0];
    o.dw = (k_fade[xf1] - o.w) >> 6;                      /* the last frame lands on the next weight */
    int fade = o.w != ONE || o.dw != 0;
    if (fade) KEEP(x, s->line + LINE);

    /* ---- pass 1, per frame, in two halves: the split, the gains (x becomes the block at 1/16), the measures ---- */
    fract32 band[4 * HALF];
    int32_t pk[NSUB];
    Split sp = { 0, band, s->f, s->k };
    Detect dt = { 0, band, { 0, 0 }, pk };
    for (int h = 0; h < 2; h++) {
#ifdef FIN_NO_PASSES /* a diagnostic build: the per-block code alone (opz cycles --define FIN_NO_PASSES) */
        dt.e[0] += 1u << 24;
        dt.e[1] += 1u << 26;
        pk[2 * h] = pk[2 * h + 1] = 20000 + h;
        continue;
#endif
        sp.x = x + 2 * HALF * h;
        SPLIT(&sp);
        ap.x = x + 2 * HALF * h;
        ap.band = band;
        APPLY(&ap);
        dt.x = x + 2 * HALF * h;
        dt.pk = pk + h * (HALF / SUB);
        DETECT(&dt);
    }

    /* ---- the leveler (odd blocks) and the compressor's envelopes (even ones) learn the last two blocks ---- */
    int first = !(s->valid & 1);
    s->valid |= 1;
    s->odd ^= 1;
    int32_t top = max32(max32(pk[0], pk[1]), max32(pk[2], pk[3]));
    uint32_t e0 = first ? dt.e[0] : (dt.e[0] >> 1) + (s->ep[0] >> 1);
    uint32_t e1 = first ? dt.e[1] : (dt.e[1] >> 1) + (s->ep[1] >> 1);
    int32_t tp = first ? top : max32(top, s->tp);
    s->ep[0] = dt.e[0];
    s->ep[1] = dt.e[1];
    s->tp = top;
    if (s->odd) {
        int lfirst = !(s->valid & 4);
        s->valid |= 4;
        /* loudness: the low band at x0.7 (as the K curve roughly weighs it), / 4 */
        int32_t ek = (int32_t)((opz_mul_u32_shr16(e0, 45875) >> 2) + (e1 >> 2));
        s->lm = lfirst ? ek : s->lm + opz_mul_q31(ek - s->lm, s->a_lm);
        int32_t lm = elevel(s->lm);
        int learned = s->valid & 2;
        if (lm >= DB(TW(GATE)) && (!learned || lm >= s->ls - DB(TW(GATE_REL)))) {
            /* the loud parts' loudness: up over `lev_time`, down at `lev_fall` (both at once the first second) */
            int32_t ls = s->ls + opz_mul_q31(lm - s->ls, s->settle ? s->a_lm : s->a_ls);
            if (lm < s->ls && !s->settle) ls = max32(lm, s->ls - RATE(TW(LEV_FALL)));
            s->ls = learned ? ls : lm;
            s->valid |= 2;
            int32_t up = RATE(TW(LEV_RATE)) << (s->settle ? 3 : 0), dl = -s->ls - s->lauto;
            s->lauto += max32(min32(dl, up), -2 * up);
        }
        if (s->settle) s->settle--;
        /* the input's peak for the leveler: the output's less the leveler's gain, held */
        int32_t pin = lg2((uint32_t)tp) - 11 * 65536 - lev;
        s->pk = lfirst ? pin : max32(pin, s->pk - PK_FALL);
    } else {
        int efirst = !(s->valid & 8);
        s->valid |= 8;
        envelope(s, 0, (int32_t)(e0 >> 2), efirst);
        envelope(s, 1, (int32_t)(e1 >> 2), efirst);
    }

    /* ---- the limiter: this block's limits, the waiting block's knots (its release slower while it keeps
     * limiting) ---- */
    int32_t thm = th - MARGIN;
    int32_t free = (int32_t)(opz_exp2_q16(thm + 11 * 65536) >> 16) - 1;  /* the largest peak needing no limit */
    int32_t lim[2 * NSUB];
    for (int j = 0; j < NSUB; j++) lim[j] = (int32_t)s->lt[j] << 16 | 0xffff;
    lim[NSUB] = limit(pk[0], free, thm);
    lim[NSUB + 1] = limit(pk[1], free, thm);
    lim[NSUB + 2] = limit(pk[2], free, thm);
    lim[NSUB + 3] = limit(pk[3], free, thm);
    for (int j = 0; j < NSUB; j++) s->lt[j] = (uint16_t)(lim[NSUB + j] >> 16);
    int32_t sf = s->avg > 0x2aaaaaaa ? ONE : s->avg * 3;
    int32_t rel = s->r_fast + opz_mul_q31(s->r_slow - s->r_fast, sf);
    int32_t k = s->knot, hold = s->hold, hold_n = (TW(LIM_HOLD) * 2822) >> 10;
    o.kn[0] = k;
    for (int n = 1; n <= NSUB; n++) {
        const int32_t *l = lim + n;
        /* the limits of the 16 frames each side of this knot, and the ramps down to the next three */
        int32_t c = min32(l[-1], l[0]);
        c = min32(c, l[1] + ((ONE - l[1]) >> 2));
        c = min32(c, l[2] + ((ONE - l[2]) >> 1));
        c = min32(c, l[3] + ((ONE - l[3]) >> 1) + ((ONE - l[3]) >> 2));
        /* released toward 1 unless holding, a limit within 1 dB of the gain renewing the hold (branch-free masks) */
        int32_t up = k + (opz_mul_q31(ONE - k, rel) & ((hold - 1) >> 31));
        int32_t renew = ((c - ONE) & ((c >> 1) - (up >> 1) - (up >> 4))) >> 31;
        k = min32(up, c);
        hold = (hold_n & renew) | (max32(hold - 1, 0) & ~renew);
        o.kn[n] = k;
    }
    s->knot = k;
    s->hold = hold;
    for (int j = 0; j < NSUB; j++) o.dk[j] = (o.kn[j + 1] - o.kn[j]) >> 4;
    int32_t least = min32(min32(o.kn[1], o.kn[2]), min32(o.kn[3], o.kn[4]));
    s->avg += opz_mul_q31((ONE - least) - s->avg, s->a_avg);

    /* ---- the soft clip: from 2C - T up, flat at the ceiling C at the threshold T (top halves at half scale) ---- */
    int32_t l14 = (int32_t)(opz_exp2_q16(th) >> 2), dc = l14 - s->c14;
    int clip = hard > 0 && dc > 0;
    if (clip) {
        int sh = opz_norm32(dc) - 17;                     /* 2 dc << sh in [2^14, 2^15) */
        int32_t t = 2 * s->c14 - l14;
        o.t = t << 16 | t;
        o.l = l14 << 16 | l14;
        o.sh = sh;
        uint32_t d = (uint32_t)(dc << sh), i = (d >> 8) - 32, f = d & 255;   /* 2^31 / d from k_recip */
        uint32_t r = k_recip[i] - (((k_recip[i] - k_recip[i + 1]) * f) >> 8);
        o.k = (int32_t)(r >> (3 + sh)) << 16 | sh;
    }
    s->xf = (uint8_t)xf1;
    s->fresh = 0;

    /* ---- pass 3, per frame ---- */
#ifdef FIN_NO_PASSES
    if (o.x) return;
#endif
    if (fade)
        OUT_FADE(&o);
    else if (clip)
        OUT_CLIP(&o);
    else
        OUT_PLAIN(&o);
#if defined(__bfin__)
    /* pass 3 wrote the pool (DDR): CSYNC before the OS runs on (dev/docs/open-questions.md, Q-buffer) */
    __asm__ volatile("CSYNC;" ::: "memory");
#endif
}

OPZ_EXPORTS_FX();
