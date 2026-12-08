/*
 * overdone — a hard, slightly asymmetric overdrive for the OP-Z's master track, for kick-heavy mixes.
 *
 *   P1     bite    0 clean (a bit-exact bypass once settled) .. a little grit .. hard, slightly asymmetric clipping:
 *                  the top end pushes a kick into a sustained rasp rather than just louder. Its first quarter
 *                  crossfades from the dry mix to the drive; the drive's built-in trim pulls it down further as P1 rises
 *   P2     never read: on master it is the OS's drive, after the engine (stack it on overdone)
 *
 * An original fixed-point waveshaper: a one-pole high shelf (660 Hz, up to +6 dB at full) pushes the mids and highs
 * into a quadratic gain ramp up to `boost_range` dB (at its top even very quiet signals clip: a boost into the clip,
 * not output gain), a hard clip with its negative half held at -0.78, then a little cubic soft clipping.
 *
 * Auto level: the drive is levelled to the dry mix's perceived loudness (a rough K-weighting over ~0.2 s), at most
 * `loudness` dB louder and down to -30 dB. It only turns the drive down, never up, and fades out with P1, so P1's
 * return to 0 meets the dry mix; while P1 or the boost moves, a 12 ms detector also cuts in whenever it asks for less
 * gain, so a quick turn doesn't blast. Without it the trim alone would be up to +13 LU on the lab loop at a 32 dB
 * boost, +19 LU at 72 dB. Clipping lifts the quiet parts between hits, so short passages can still sound louder than
 * the average.
 *
 * CPU (`opz cycles`, measured on version 3's code): 101 cycles per sample steady, 102 at the worst block (every tweak
 * value and a full-scale input included), 1.0 at P1 0: under TE's chorus's 116. Three Blackfin assembly passes, each
 * with a C reference that renders the same bits: the tilt, drive and clipper; the loudness detector (a 32-bit
 * high-pass, then a 16-bit shelf on both signals at once); the mix. P1's gains are exact every 8 frames, a straight
 * line between (the knob is smoothed: exact to a unit or two; only the first block after the engine loads, when P1
 * jumps from 0, follows the line instead of the curve). No pool. 904 bytes of stack. At a fixed level the output is
 * within -97 dBFS of the first version's (all C, 346 cycles), the auto level within 0.08 dB (measured on version 1's
 * code).
 */
#include "opz_dsp.h"
#include "opz_tweak.h"

#define UNITY 0x20000000 /* a gain of 1, stored at a quarter */
#define GATE 2048        /* the detector's energy for about -54 dBFS: quieter holds the auto level */
#ifndef SEGMENTS
#define SEGMENTS 8       /* P1's gains are exact every 8 frames, a straight line between */
#endif
#define C_TILT 0x0b80    /* the tilt's one-pole, about 660 Hz (Q15) */
#define C_HP 0x01d0      /* the detector's 100 Hz one-pole (Q15) */
#define C_SHELF 0x18a4   /* its shelf's one-pole, about 1.5 kHz */
#define C_GAIN 0x4ae1    /* +4 dB above it: 1 + 0.584 */
#define FLOOR (-0x64000000)

typedef struct State {
    fract32 amount, low[2];
    fract32 det_low[2];         /* the detector's high-pass (its low-pass): the dry mix, the drive */
    int32_t det_shelf;          /* its shelf's low-pass, 16 bits each: the drive in the top half, the dry mix below */
    int32_t dry_avg, wet_avg;   /* their mean energy a block, smoothed over ~0.19 s */
    int32_t dry_fast, wet_fast; /* and over 12 ms */
    fract32 gain, goal;         /* the auto level now and at the end of this block */
    uint32_t boost;             /* the boost the last block used */
    int32_t moving;             /* blocks left of the fast detector, after P1 or the boost moved */
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "FX state too large");

/* A gain's line across a segment: its value before the segment's first frame and its step a frame. */
typedef struct Ramp {
    fract32 v, d;
} Ramp;

/* A segment's gains: the drive on the mix and on its tilt above 660 Hz (pass 1); the dry mix's and the drive's in the
 * output (pass 3). */
typedef struct Segment {
    Ramp drive, tilt, dry, wet;
} Segment;

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version; (void)cb;
    *memRequest = 0;
    return 1;
}

static void rest(State *s)
{
    s->low[0] = s->low[1] = 0;
    s->det_low[0] = s->det_low[1] = s->det_shelf = 0;
    s->dry_avg = s->wet_avg = s->dry_fast = s->wet_fast = 0;
    s->gain = s->goal = UNITY;
    s->moving = 0;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)mem; (void)scratch;
    opz_clear(state, sizeof(State));
    rest(state);
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/* ---- the Blackfin's arithmetic, in C ------------------------------------------------------------------------- */

/* d x c16 (Q15), floor: "A1 = c.H * d.L (M), A0 = c.H * d.H; A1 = A1 >>> 15; r = (A0 += A1)". */
static inline fract32 mul_c15(int32_t c16, fract32 d)
{
    return opz_mul_q31((fract32)((uint32_t)c16 << 16), d);
}

/* g1 x s1 + g2 x s2 from three of each one's four 16 x 16 products (all but the low halves'), in the accumulators:
 * within a unit or two of the exact sum. g1, g2 >= 0. */
static inline fract32 mac2(fract32 g1, fract32 s1, fract32 g2, fract32 s2)
{
    int32_t g1h = g1 >> 16, s1h = s1 >> 16, g2h = g2 >> 16, s2h = s2 >> 16;
    int64_t mid = (int64_t)(g1h * (int32_t)(s1 & 0xffff)) + (int64_t)(s1h * (int32_t)(g1 & 0xffff)) +
                  (int64_t)(g2h * (int32_t)(s2 & 0xffff)) + (int64_t)(s2h * (int32_t)(g2 & 0xffff));
    return opz_sat32(2 * ((int64_t)(g1h * s1h) + (int64_t)(g2h * s2h)) + (mid >> 15));
}

/* a.H x b.H, a 32-bit fractional product ("r = a.H * b.H"). */
static inline int32_t mul_hh(int32_t a, int32_t b)
{
    return opz_sat32(2 * (int64_t)((a >> 16) * (b >> 16)));
}

static inline int32_t sat16(int32_t v)
{
    return v > 32767 ? 32767 : v < -32768 ? -32768 : v;
}

/* a x b in Q15, truncated ("(T)"). */
static inline int32_t mul16t(int32_t a, int32_t b)
{
    int64_t p = 2 * (int64_t)a * b;
    return p > 0x7fffffff ? 32767 : (int32_t)(p >> 16);
}

/* ---- the passes ------------------------------------------------------------------------------------------------ */

/* Pass 1's arguments. */
typedef struct Shape {
    const fract32 *x;   /* +0: the mix */
    fract32 *shaped;    /* +4: the drive out of the clipper, before its level */
    const Segment *seg; /* +8 */
    fract32 *low;       /* +12: the tilt's one-pole states */
    int32_t shift;      /* +16: the drive's scale */
    int32_t floor;      /* +20: FLOOR */
} Shape;

/* The clipper: 1.125 x - 0.125 x^3, with x^3 from x's top half. */
static inline fract32 cubic(fract32 x)
{
    int32_t x3 = mul_hh(mul_hh(x, x), x);
    return opz_add_q31(x, opz_sub_q31(x, x3) >> 3);
}

/* Per channel: the mix at a quarter, its part above 660 Hz (the tilt), both at the drive (P1 tilts the drive's tone,
 * up to +6 dB above 660 Hz at full), scaled up, its negative half held at -0.78, through the clipper. */
static void shape_c(const Shape *p)
{
    const fract32 *x = p->x;
    fract32 *out = p->shaped, *low = p->low;
    for (int k = 0; k < SEGMENTS; k++) {
        const Segment *g = &p->seg[k];
        fract32 drive = g->drive.v, tilt = g->tilt.v;
        for (int j = 0; j < OPZ_BLOCK_FRAMES / SEGMENTS; j++, x += 2, out += 2) {
            drive = (fract32)((uint32_t)drive + (uint32_t)g->drive.d);
            tilt = (fract32)((uint32_t)tilt + (uint32_t)g->tilt.d);
            for (int ch = 0; ch < 2; ch++) {
                fract32 base = x[ch] >> 2;
                low[ch] = opz_add_q31(low[ch], mul_c15(C_TILT, opz_sub_q31(base, low[ch])));
                fract32 clip = opz_shl_q31(mac2(drive, base, tilt, opz_sub_q31(base, low[ch])), p->shift);
                out[ch] = cubic(clip < FLOOR ? FLOOR : clip);
            }
        }
    }
}

/* Pass 2's arguments. */
typedef struct Detect {
    const fract32 *x;      /* +0 */
    const fract32 *shaped; /* +4 */
    State *s;              /* +8 */
    int32_t dry, wet;      /* +12, +16: out, the block's mean energies */
} Detect;

/* The loudness of the dry mix and of the drive: their mid signal through a rough K-weighting (a 100 Hz high-pass in 32
 * bits, then a +4 dB shelf above 1.5 kHz in 16), squared. */
static void detect_c(Detect *p)
{
    const fract32 *x = p->x, *y = p->shaped;
    State *s = p->s;
    fract32 lo_d = s->det_low[0], lo_w = s->det_low[1];
    int32_t sh_d = (int16_t)s->det_shelf, sh_w = s->det_shelf >> 16;
    int64_t e_d = 0, e_w = 0;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, x += 2, y += 2) {
        /* The drive at an eighth: before its trim it can be 3.5 times louder than the trim lets it out. */
        fract32 m_d = (x[0] >> 2) + (x[1] >> 2), m_w = (y[0] >> 3) + (y[1] >> 3);
        lo_d = opz_add_q31(lo_d, mul_hh(opz_sub_q31(m_d, lo_d), C_HP << 16));
        lo_w = opz_add_q31(lo_w, mul_hh(opz_sub_q31(m_w, lo_w), C_HP << 16));
        int32_t h[2] = { opz_sub_q31(m_d, lo_d) >> 16, opz_sub_q31(m_w, lo_w) >> 16 };
        int32_t *sh[2] = { &sh_d, &sh_w };
        for (int c = 0; c < 2; c++) {
            *sh[c] = sat16(*sh[c] + mul16t(sat16(h[c] - *sh[c]), C_SHELF));
            int32_t v = sat16(h[c] + mul16t(sat16(h[c] - *sh[c]), C_GAIN));
            int64_t e = 2 * (int64_t)v * v;
            *(c ? &e_w : &e_d) += e > 0x7fffffff ? 0x7fffffff : e;
        }
    }
    s->det_low[0] = lo_d;
    s->det_low[1] = lo_w;
    s->det_shelf = (int32_t)((uint32_t)sh_w << 16 | ((uint32_t)sh_d & 0xffffu));
    p->dry = opz_sat32(e_d >> 6);
    p->wet = opz_sat32(e_w >> 4);
}

/* Pass 3's arguments. */
typedef struct Mix {
    fract32 *x;            /* +0: in, the dry mix; out, the mix */
    const fract32 *shaped; /* +4 */
    const Segment *seg;    /* +8 */
} Mix;

static void mix_c(const Mix *p)
{
    fract32 *x = p->x;
    const fract32 *y = p->shaped;
    for (int k = 0; k < SEGMENTS; k++) {
        const Segment *g = &p->seg[k];
        fract32 dry = g->dry.v, wet = g->wet.v;
        for (int j = 0; j < OPZ_BLOCK_FRAMES / SEGMENTS; j++, x += 2, y += 2) {
            dry = (fract32)((uint32_t)dry + (uint32_t)g->dry.d);
            wet = (fract32)((uint32_t)wet + (uint32_t)g->wet.d);
            x[0] = mac2(dry, x[0], wet, y[0]);
            x[1] = mac2(dry, x[1], wet, y[1]);
        }
    }
}

#define SHAPE shape_c
#define DETECT detect_c
#define MIX mix_c

#if defined(__bfin__) && !defined(OVERDONE_NO_ASM)
_Static_assert(__builtin_offsetof(State, det_low) == 12 && __builtin_offsetof(State, det_shelf) == 20, "offsets");
_Static_assert(sizeof(Segment) == 32 && __builtin_offsetof(Shape, floor) == 20, "overdone_shape's offsets");
_Static_assert(__builtin_offsetof(Detect, dry) == 12, "overdone_detect's offsets");
void overdone_shape(const Shape *p);
void overdone_detect(Detect *p);
void overdone_mix(const Mix *p);
#undef SHAPE
#undef DETECT
#undef MIX
#define SHAPE overdone_shape
#define DETECT overdone_detect
#define MIX overdone_mix

/* A one-pole step of the tilt and the drive on one channel, from its base (x / 4) in B: 13 instructions, the clip in
 * B, T a temporary; LOW the channel's one-pole. R2 and R3 the drive and tilt gains, R4.H the one-pole's coefficient. */
#define OD_DRIVE(B, T, LOW, X2, X3, X4)                                                                              \
    "\t" T " = " B " - " LOW " (S)" X2 ";\n"                                                                          \
    "\tA1 = R4.H * " T ".L (M), A0 = R4.H * " T ".H;\n" X3                                                           \
    "\tA1 = A1 >>> 15" X4 ";\n"                                                                                     \
    "\t" T " = (A0 += A1);\n"
/* The rest of a channel: 7 + 7 instructions, its base in B, T its high part then free, R7 FLOOR then a temporary. */
#define OD_CLIP(B, T, LOW, X6, X14)                                                                                   \
    "\t" LOW " = " LOW " + " T " (S)" X6 ";\n"                                                                        \
    "\t" T " = " B " - " LOW " (S);\n"                                                                                \
    "\tA1 = R2.H * " B ".L (M), A0 = R2.H * " B ".H;\n"                                                             \
    "\tA1 += " B ".H * R2.L (M);\n"                                                                                   \
    "\tA1 += R3.H * " T ".L (M), A0 += R3.H * " T ".H;\n"                                                           \
    "\tA1 += " T ".H * R3.L (M);\n"                                                                                   \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\t" B " = (A0 += A1);\n"                                                                                         \
    "\t" B " = ASHIFT " B " BY R4.L (S)" X14 ";\n"                                                                    \
    "\t" B " = MAX (" B ", R7);\n"                                                                                    \
    "\tR7 = " B ".H * " B ".H;\n"                                                                                     \
    "\tR7 = R7.H * " B ".H;\n"                                                                                        \
    "\tR7 = " B " - R7 (S);\n"                                                                                        \
    "\tR7 = R7 >>> 3;\n"                                                                                              \
    "\t" B " = " B " + R7 (S);\n"

/* Pass 1, one frame: 42 instructions. R0 the left channel, R1 the right; R5 and R6 their one-poles; R4.L the drive's
 * shift; R7 the gains' steps and FLOOR in turn. I0 reads the mix (circular over the block: the last frame's load of
 * the next one reads the first), I1 writes the shaped drive; P1 the segment. A frame starts with its left base taken
 * and ends taking the next one's while it stores its right output. */
__asm__(".section .text.overdone_shape,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _overdone_shape, STT_FUNC\n"
        "_overdone_shape:\n"
        "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R6;\n\t[--SP] = R7;\n"
        "\tP0 = R0;\n"
        "\tR0 = [P0 + 0];\n\tI0 = R0;\n\tB0 = R0;\n\tR0 = 512 (X);\n\tL0 = R0;\n"
        "\tR0 = [P0 + 4];\n\tI1 = R0;\n"
        "\tP1 = [P0 + 8];\n"
        "\tP2 = [P0 + 12];\n\tR5 = [P2 + 0];\n\tR6 = [P2 + 4];\n"
        "\tR4 = [P0 + 16];\n\tR4.H = 0x0b80;\n"
        "\tR0 = [I0 ++];\n"
        "\tR0 = R0 >>> 2;\n"
        "\tP2 = 8 (X);\n"
        "\tLSETUP(3f, 4f) LC1 = P2;\n"
        "3:\tR2 = [P1 + 0];\n\tR3 = [P1 + 8];\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        "1:\n"
        OD_DRIVE("R0", "R1", "R5", " || R7 = [P1 + 4] || NOP", "\tR2 = R2 + R7 (NS);\n", " || R7 = [P1 + 12] || NOP")
        "\tR3 = R3 + R7 (NS);\n"
        OD_CLIP("R0", "R1", "R5", " || R7 = [P0 + 20] || NOP", " || R1 = [I0 ++] || NOP")
        "\tR1 = R1 >>> 2 || [I1 ++] = R0 || R7 = [P0 + 20];\n"
        OD_DRIVE("R1", "R0", "R6", "", "", "")
        OD_CLIP("R1", "R0", "R6", "", " || R0 = [I0 ++] || NOP")
        "2:\tR0 = R0 >>> 2 || [I1 ++] = R1 || NOP;\n"
        "4:\tP1 += 32;\n"
        "\tP2 = [P0 + 12];\n\t[P2 + 0] = R5;\n\t[P2 + 4] = R6;\n"
        "\tR0 = 0;\n\tL0 = R0;\n"
        "\tR7 = [SP++];\n\tR6 = [SP++];\n\tR5 = [SP++];\n\tR4 = [SP++];\n"
        "\tRTS;\n"
        "\t.size _overdone_shape, . - _overdone_shape\n"
        "\t.text\n");

/* Pass 2, one frame: 22 instructions. R2 and R3 the dry and drive high-passes' states, R4 the shelf's (drive in the
 * top half), R5 its coefficient (low) and the shelf's gain (high), R6.L the high-pass's; the energies add up in A0
 * (dry) and A1. I0 reads the mix (circular over the block), I1 the drive. A frame starts with its left and right
 * inputs in R7 and R1, loaded at the end of the one before. */
__asm__(".section .text.overdone_detect,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _overdone_detect, STT_FUNC\n"
        "_overdone_detect:\n"
        "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R6;\n\t[--SP] = R7;\n"
        "\tP0 = R0;\n"
        "\tR0 = [P0 + 0];\n\tI0 = R0;\n\tB0 = R0;\n\tR0 = 512 (X);\n\tL0 = R0;\n"
        "\tR0 = [P0 + 4];\n\tI1 = R0;\n"
        "\tP1 = [P0 + 8];\n"
        "\tR2 = [P1 + 12];\n\tR3 = [P1 + 16];\n\tR4 = [P1 + 20];\n"
        "\tR5.H = 0x4ae1;\n\tR5.L = 0x18a4;\n\tR6.L = 0x01d0;\n"
        "\tA1 = A0 = 0;\n"
        "\tR7 = [I0 ++];\n\tR1 = [I0 ++];\n"
        "\tP2 = 64 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        "1:\tR7 = R7 >>> 2;\n"
        "\tR1 = R1 >>> 2;\n"
        "\tR0 = R7 + R1 (NS);\n"
        "\tR1 = R0 - R2 (S) || R7 = [I1 ++] || NOP;\n"
        "\tR1 = R1.H * R6.L;\n"
        "\tR2 = R2 + R1 (S);\n"
        "\tR0 = R0 - R2 (S) || R1 = [I1 ++] || NOP;\n"
        "\tR7 = R7 >>> 3;\n"
        "\tR1 = R1 >>> 3;\n"
        "\tR7 = R7 + R1 (NS);\n"
        "\tR1 = R7 - R3 (S);\n"
        "\tR1 = R1.H * R6.L;\n"
        "\tR3 = R3 + R1 (S);\n"
        "\tR7 = R7 - R3 (S);\n"
        "\tR0 = PACK (R7.H, R0.H);\n"
        "\tR1 = R0 -|- R4 (S);\n"
        "\tR1.H = R1.H * R5.L, R1.L = R1.L * R5.L (T);\n"
        "\tR4 = R4 +|+ R1 (S);\n"
        "\tR1 = R0 -|- R4 (S);\n"
        "\tR1.H = R1.H * R5.H, R1.L = R1.L * R5.H (T) || R7 = [I0 ++] || NOP;\n"
        "\tR0 = R0 +|+ R1 (S);\n"
        "2:\tA1 += R0.H * R0.H, A0 += R0.L * R0.L || R1 = [I0 ++] || NOP;\n"
        "\t[P1 + 12] = R2;\n\t[P1 + 16] = R3;\n\t[P1 + 20] = R4;\n"
        "\tA0 = A0 >>> 6;\n\tR0 = A0;\n\t[P0 + 12] = R0;\n"
        "\tA1 = A1 >>> 4;\n\tR1 = A1;\n\t[P0 + 16] = R1;\n"
        "\tR0 = 0;\n\tL0 = R0;\n"
        "\tR7 = [SP++];\n\tR6 = [SP++];\n\tR5 = [SP++];\n\tR4 = [SP++];\n"
        "\tRTS;\n"
        "\t.size _overdone_detect, . - _overdone_detect\n"
        "\t.text\n");

/* One channel's output, mac2: 6 instructions. */
#define OD_MIX(X, Y, OUT, X1, X2)                                                                                    \
    "\tA1 = R4.H * " X ".L (M), A0 = R4.H * " X ".H" X1 ";\n"                                                       \
    "\tA1 += " X ".H * R4.L (M)" X2 ";\n"                                                                             \
    "\tA1 += R5.H * " Y ".L (M), A0 += R5.H * " Y ".H;\n"                                                           \
    "\tA1 += " Y ".H * R5.L (M);\n"                                                                                   \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\t" OUT " = (A0 += A1);\n"

/* Pass 3, one frame: 14 instructions. R4 and R5 the dry mix's and the drive's gains, R6 and R7 their steps; R0 and
 * R1 the left dry and drive, R2 and R3 the right. I0 reads the mix and I1 the drive (both circular over the block:
 * the last frame's loads of the next one read the first), I2 writes the mix. A frame starts with its left inputs
 * loaded and its dry gain stepped, and ends stepping the next one's while it stores its right output. */
__asm__(".section .text.overdone_mix,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _overdone_mix, STT_FUNC\n"
        "_overdone_mix:\n"
        "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R6;\n\t[--SP] = R7;\n"
        "\tP0 = R0;\n"
        "\tR0 = [P0 + 0];\n\tI0 = R0;\n\tB0 = R0;\n\tI2 = R0;\n"
        "\tR0 = [P0 + 4];\n\tI1 = R0;\n\tB1 = R0;\n"
        "\tR0 = 512 (X);\n\tL0 = R0;\n\tL1 = R0;\n"
        "\tP1 = [P0 + 8];\n"
        "\tMNOP || R0 = [I0 ++] || R1 = [I1 ++];\n"
        "\tP2 = 8 (X);\n"
        "\tLSETUP(3f, 4f) LC1 = P2;\n"
        "3:\tR4 = [P1 + 16];\n\tR6 = [P1 + 20];\n\tR5 = [P1 + 24];\n\tR7 = [P1 + 28];\n"
        "\tR4 = R4 + R6 (NS);\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        "1:\tR5 = R5 + R7 (NS) || R2 = [I0 ++] || R3 = [I1 ++];\n"
        OD_MIX("R0", "R1", "R0", "", "")
        OD_MIX("R2", "R3", "R2", " || [I2 ++] = R0 || NOP", " || R0 = [I0 ++] || R1 = [I1 ++]")
        "2:\tR4 = R4 + R6 (NS) || [I2 ++] = R2 || NOP;\n"
        "4:\tP1 += 32;\n"
        "\tR0 = 0;\n\tL0 = R0;\n\tL1 = R0;\n"
        "\tR7 = [SP++];\n\tR6 = [SP++];\n\tR5 = [SP++];\n\tR4 = [SP++];\n"
        "\tRTS;\n"
        "\t.size _overdone_mix, . - _overdone_mix\n"
        "\t.text\n");
#endif

/* ---- per block -------------------------------------------------------------------------------------------------- */

static uint32_t isqrt(uint32_t v)
{
    uint32_t root = 0, bit = 1u << 30;
    while (bit > v) bit >>= 2;
    while (bit) {
        if (v >= root + bit) {
            v -= root + bit;
            root = (root >> 1) + bit;
        } else {
            root >>= 1;
        }
        bit >>= 2;
    }
    return root;
}

/* The gain (Q31, at a quarter) that brings the drive's loudness `wet` to the dry mix's `dry` times `allow` (Q16),
 * between `lowest` and `highest` (Q13); `held` through silence. */
static fract32 match(int32_t dry, int32_t wet, fract32 held, uint32_t allow, uint32_t lowest, uint32_t highest)
{
    if (dry < GATE || wet < GATE) return held;
    uint32_t d = (uint32_t)dry, w = (uint32_t)wet;
    int k = opz_norm32((int32_t)(d > w ? d : w));
    d <<= k;
    w <<= k;
    uint32_t q = w >> 12 ? d / (w >> 12) : 65536u; /* energy ratio, Q12 */
    if (q > 65536u) q = 65536u;
    uint32_t g = opz_mul_u32_shr16(isqrt(q << 14), allow); /* amplitude, Q13 */
    if (g < lowest) g = lowest;
    if (g > highest) g = highest;
    return (fract32)(g << 16);
}

/* The gains at P1 `a` and the auto level `level`. */
typedef struct Knot {
    fract32 drive, tilt, dry, wet, trim;
} Knot;

static Knot knot(fract32 a, fract32 level, fract32 start, fract32 range)
{
    Knot k;
    k.drive = start + opz_mul_q31(opz_mul_q31(a, a), range);
    k.tilt = opz_mul_q31(k.drive, a) >> 1;
    /* The drive's built-in trim, then its level. */
    k.trim = 0x78000000 - opz_mul_q31(a, 0x54000000) - (opz_mul_q31(a, OPZ_ONE - a) >> 2);
    fract32 wet = opz_shl_q31(opz_mul_q31(k.trim, level), 2);
    /* P1's first quarter crossfades from the dry mix to the drive. */
    fract32 mix = opz_shl_q31(a, 2);
    k.dry = OPZ_ONE - mix;
    k.wet = opz_mul_q31(wet, mix);
    return k;
}

static Ramp ramp(fract32 from, fract32 to)
{
    Ramp r = { from, (to - from) / (OPZ_BLOCK_FRAMES / SEGMENTS) };
    return r;
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend; (void)out; (void)gain;
    State *s = state;
    fract32 *x = (fract32 *)in;
    fract32 target = opz_param_q31(params[OPZ_P_P1]);
    fract32 amount = s->amount, step = (target - amount) / OPZ_BLOCK_FRAMES;
    if (!target && !amount) return;
    s->amount = target;
    uint32_t max_gain = opz_exp2_q16(opz_tweak(OPZ_TWEAK_BOOST_RANGE) * 10885 / 10);
    /* A common scale for both gains: keep the original Q26 precision until the boost needs more headroom. */
    int scale = opz_norm32((int32_t)max_gain);
    if (scale > 10) scale = 10;
    fract32 start = 0x16000 << scale; /* 1.375 in Q16 + scale */
    fract32 range = (fract32)(max_gain << scale) - start;
    fract32 level = s->gain, dlevel = (s->goal - level) / OPZ_BLOCK_FRAMES;

    /* The gains every 8 frames: exact there, a line between. */
    Segment seg[SEGMENTS];
    const int n = OPZ_BLOCK_FRAMES / SEGMENTS;
    Knot k0 = knot(amount, level, start, range), k1 = k0;
    for (int k = 0; k < SEGMENTS; k++) {
        k1 = knot(amount + (k + 1) * n * step, level + (k + 1) * n * dlevel, start, range);
        seg[k].drive = ramp(k0.drive, k1.drive);
        seg[k].tilt = ramp(k0.tilt, k1.tilt);
        seg[k].dry = ramp(k0.dry, k1.dry);
        seg[k].wet = ramp(k0.wet, k1.wet);
        k0 = k1;
    }

    fract32 shaped[2 * OPZ_BLOCK_FRAMES];
    Shape sp = { x, shaped, seg, s->low, 17 - scale, FLOOR };
    SHAPE(&sp);
    Detect dp = { x, shaped, s, 0, 0 };
    DETECT(&dp);
    Mix mp = { x, shaped, seg };
    MIX(&mp);

    if (!target) {
        rest(s);
    } else {
        /* Auto level: the drive may make the mix up to Loudness louder than the dry mix, never more, down to -30 dB.
         * It follows 0.19 s of the mix; while P1 or the boost moves, also 12 ms whenever that gives less gain, so a
         * turn never blasts. (The fast one alone would let every clipped kick through louder.) The detector heard
         * the drive before its trim: add it now. */
        int32_t wet_sum = opz_mul_q31(opz_mul_q31(dp.wet, k1.trim), k1.trim);
        fract32 moved = step * OPZ_BLOCK_FRAMES;
        if (moved > 0x00100000 || moved < -0x00100000 || max_gain != s->boost) s->moving = 64;
        s->boost = max_gain;
        s->dry_avg += (dp.dry - s->dry_avg) >> 7;
        s->wet_avg += (wet_sum - s->wet_avg) >> 7;
        s->dry_fast += (dp.dry - s->dry_fast) >> 3;
        s->wet_fast += (wet_sum - s->wet_fast) >> 3;
        uint32_t allow = opz_exp2_q16(opz_tweak(OPZ_TWEAK_LOUDNESS) * 10885 / 10);
        s->gain = s->goal;
        fract32 goal = match(s->dry_avg, s->wet_avg, s->goal, allow, 259u, 8192u);
        if (s->moving > 0) {
            fract32 quick = match(s->dry_fast, s->wet_fast, goal, allow, 259u, 8192u);
            if (quick < goal) goal = quick;
            s->moving--;
        }
        s->goal = goal;
    }
}

OPZ_EXPORTS_FX();
