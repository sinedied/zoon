/*
 * stripes — a side band filter for the OP-Z's master track: a comb of bands that turns the mix hollow, metallic and
 * pitched.
 *
 *   P1     spacing  0 clean (a bit-exact bypass once settled); 1 .. 255 the filter on, the band spacing swept from
 *                   `low` to `high` (about four octaves with the defaults; `high` below `low` sweeps down): fewer,
 *                   sparser bands. A switch between 0 and any other value acts in the next block (the engine reads
 *                   the knob's target through the OS's 93 ms glide) and crossfades with the dry mix over that block
 *                   (1.5 ms): no click, no wait. At 0 the filter and the auto level run on, unheard, at the last
 *                   spacing, so a step lock X, 0, X comes back as the always-on sound; at another spacing the lines
 *                   start again from silence (the old bands, read at a new delay, would circle the loop as clicks)
 *                   and the bands ring up; while they sound, the spacing follows the OS's glide
 *   P2     never read: on master it is the OS's drive, after the engine
 *
 * The structure published in JPH064076A and JP2003167579A (which names it "side band filter (SBF)"): a two-pole
 * state-variable filter whose one-sample delays are N-sample delay lines. Its response repeats around every multiple
 * of 44.1 kHz / N: the low-pass output, heard here, passes a band at each harmonic; one coefficient sets the width of
 * every band at once (`width`, `resonance`); the delays are whole samples, so the spacing steps between values as P1
 * turns. A hit becomes a train of clicks at the band spacing that swell and decay, not a single echo: a gritty,
 * robotic texture on drums. The 2001 patent's one-pole low-pass inside both feedback loops tames the upper bands: here
 * `darken`, which also pulls them slightly flat.
 *
 * `original` adds the dry mix back; the sum goes through the output's knee (4:1 above -6 dBFS), so a loud mix's peaks
 * bend instead of clipping. With `original` at 100 % and `wet` at 50 % the bands sit 6 dB under the dry mix: about
 * 1 dB louder than the bypass on a noisy mix, up to 3.5 dB where the mix's notes sit on the bands. The auto level
 * matches the dry mix's long-term level (about 0.4 s, -6 to +18 dB) and holds while the mix is quiet; the fixed one
 * (`level`) is a makeup from width and resonance, under which a wide spacing passes the kick's sub-bass through the
 * band at 0 Hz and gets louder.
 *
 * CPU (`opz cycles`, measured on version 6's code): 99 cycles per sample steady, 113 at the worst block (a switch
 * block, P1 moving), every tweak value and a full-scale input included; 74 at P1 0 (the filter and the detector run
 * on, the output pass not): under TE's chorus's 116. A block runs in passes, each a Blackfin loop with a C reference
 * that renders the same bits: the filter, one channel at a time, on its lines in circular addressing; the auto
 * level's detector, on every other frame (the first one alternating each block); the output (the filter plus
 * Original in the same accumulators, through the knee; during a switch, crossfaded from the dry mix at 16-bit gains).
 * The tweak-derived values are worked out in `init` (in the lab again when a tweak moves). Lines read as silence
 * until written, from 16 bytes of zeros: nothing is ever cleared. The filter takes 30 instructions a frame. Only the
 * switch's crossfade uses 16-bit gains: at Original 0 the output is at most -89 dBFS from the first, 32-bit version's
 * there, -96 or less elsewhere (measured on version 1's code).
 */
#include "opz_dsp.h"
#include "opz_tweak.h"

#define RING 1024u
#define MASK (RING - 1u)
#define P1_LOW 0x00808080 /* P1 byte 1: the sweep starts there */
#define P1_ON 0x00404040  /* half a byte: below, P1 is off */
#define GATE (1 << 21)     /* about -54 dBFS of the dry mix: quieter holds the auto level */

typedef struct State {
    int32_t (*line)[4]; /* per frame: low-pass L, R, band-pass L, R */
    uint32_t write, filled;
    fract32 mix, damp[4];     /* the filter's share (all or nothing; a switch crossfades over one block) */
    int32_t dry_avg, wet_avg; /* mean |x| >> 8 a block, smoothed over ~0.4 s */
    uint32_t makeup;          /* Q16, after the x8 input headroom */
    /* From the tweaks (constants on the OP-Z, worked out in init; in the lab again when one moves). */
    int32_t tweaks[5];        /* the Low, High, Width, Resonance and Darken they are for */
    fract32 f2, q, b;         /* the filter's 2f and q (at half scale), its one-poles' 1 - a */
    int32_t span;             /* log2(High / Low), Q16 */
    uint32_t longest, fixed;  /* Low's delay, Q16 frames; the fixed makeup, Q16 */
    fract32 word, dial;       /* the OS's last P1 word (-1: none yet); the P1 the spacing follows */
    fract32 p1;               /* the P1 the delay is for, and the delay */
    uint32_t steps;
    uint32_t phase;           /* the frames the detector reads this block: every other one, from this one */
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "FX state too large");

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version; (void)cb;
    *memRequest = RING * 4u * sizeof(int32_t);
    return 1;
}

static void tune(State *s);

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->line = mem;
    s->word = -1;
    tune(s);
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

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

/* log2(x) in Q16 for x >= 1, bit by bit from the normalised mantissa. */
static int32_t log2_q16(uint32_t x)
{
    int n = opz_norm32((int32_t)x); /* x << n in [2^30, 2^31) */
    uint32_t m = (x << n) >> 14;    /* [1, 2) in Q16 */
    int32_t y = (30 - n) << 16;
    for (int32_t bit = 1 << 15; bit; bit >>= 1) {
        m = opz_mul_u32_shr16(m, m);
        if (m >= 0x20000u) {
            m >>= 1;
            y += bit;
        }
    }
    return y;
}

/* ---- the Blackfin's arithmetic, in C ------------------------------------------------------------------------- */

/* g x s from three of the four 16 x 16 products (all but the low halves'), in the accumulators: within a unit of the
 * full product. g >= 0. */
static inline fract32 mul32(fract32 g, fract32 s)
{
    int32_t gh = g >> 16, sh = s >> 16;
    int64_t mid = (int64_t)(gh * (int32_t)(s & 0xffff)) + (int64_t)(sh * (int32_t)(g & 0xffff));
    return opz_sat32(2 * (int64_t)(gh * sh) + (mid >> 15));
}

/* g1 x s1 + g2 x s2, the same way. */
static inline fract32 mac2(fract32 g1, fract32 s1, fract32 g2, fract32 s2)
{
    int32_t g1h = g1 >> 16, s1h = s1 >> 16, g2h = g2 >> 16, s2h = s2 >> 16;
    int64_t mid = (int64_t)(g1h * (int32_t)(s1 & 0xffff)) + (int64_t)(s1h * (int32_t)(g1 & 0xffff)) +
                  (int64_t)(g2h * (int32_t)(s2 & 0xffff)) + (int64_t)(s2h * (int32_t)(g2 & 0xffff));
    return opz_sat32(2 * ((int64_t)(g1h * s1h) + (int64_t)(g2h * s2h)) + (mid >> 15));
}

/* g1 x s1 + g2 x s2 with 16-bit gains (their top halves): two of each one's four 16 x 16 products. g1, g2 >= 0. */
static inline fract32 mac2h(fract32 g1, fract32 s1, fract32 g2, fract32 s2)
{
    int32_t g1h = g1 >> 16, g2h = g2 >> 16;
    int64_t mid = (int64_t)(g1h * (int32_t)(s1 & 0xffff)) + (int64_t)(g2h * (int32_t)(s2 & 0xffff));
    return opz_sat32(2 * ((int64_t)(g1h * (s1 >> 16)) + (int64_t)(g2h * (s2 >> 16))) + (mid >> 15));
}

/* |v's top half|, saturated (the Blackfin's vector ABS). */
static inline int32_t abs16(fract32 v)
{
    int32_t a = v >> 16;
    return a < 0 ? (a == -32768 ? 32767 : -a) : a;
}

/* ---- the passes ------------------------------------------------------------------------------------------------ */

/* Pass 1's arguments, one channel. */
typedef struct Filter {
    const fract32 *x;  /* +0: the channel's first input (stride 2) */
    int32_t *taps;     /* +4: its low-pass column, `steps` frames back (circular over the ring, +8 its band-pass) */
    int32_t *writes;   /* +8: its low-pass column at the write position */
    fract32 *lp;       /* +12: out, the channel's low-pass (stride 2) */
    fract32 *damp;     /* +16: the channel's two one-poles (low-pass, band-pass; 8 bytes apart) */
    int32_t *ring;     /* +20: the ring's column 0 */
    fract32 f2, q;     /* +24, +28 */
    fract32 b;         /* +32: 1 - the one-pole's coefficient */
    int32_t silent;    /* +36: the first frames, whose taps read silence: older than anything written since the start */
    const int32_t *zeros; /* +40: 16 bytes of them */
} Filter;

static const int32_t k_silence[4] = { 0, 0, 0, 0 };

/* The two-pole state-variable filter on the delay lines, whose outputs pass the 2001 patent's one-pole low-pass in
 * both loops (it keeps the upper bands from ringing harshly): y = x - b (x - y), exact at b = 0 (Darken 0). */
static void filter_c(const Filter *p)
{
    const fract32 *x = p->x;
    int32_t *rd = p->taps, *wr = p->writes, *ring = p->ring;
    fract32 *out = p->lp, *damp = p->damp;
    fract32 dl = damp[0], db = damp[2];
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, x += 2, out += 2) {
        int32_t tl = i < p->silent ? 0 : rd[0], tb = i < p->silent ? 0 : rd[2];
        dl = opz_sub_q31(tl, mul32(p->b, opz_sub_q31(tl, dl)));
        db = opz_sub_q31(tb, mul32(p->b, opz_sub_q31(tb, db)));
        fract32 lp = opz_add_q31(dl, mul32(p->f2, db));
        fract32 hp = opz_sub_q31(opz_sub_q31(*x >> 3, lp), opz_shl_q31(mul32(p->q, db), 1));
        wr[0] = *out = lp;
        wr[2] = opz_add_q31(db, mul32(p->f2, hp));
        rd += 4;
        wr += 4;
        if (rd >= ring + RING * 4u) rd -= RING * 4u;
        if (wr >= ring + RING * 4u) wr -= RING * 4u;
    }
    damp[0] = dl;
    damp[2] = db;
}

/* Pass 2's arguments. */
typedef struct Detect {
    const fract32 *x;  /* +0 */
    const fract32 *lp; /* +4 */
    int32_t phase;     /* +8: the first frame read, 0 or 1 */
    int32_t dry, wet;  /* +12, +16: out, the sums */
} Detect;

/* Pass 2: the block's sums of |dry| and of |low-pass| in Q31 >> 8, from their top halves, in every other frame (x 2)
 * from `phase`. */
static void detect_c(Detect *p)
{
    int32_t d = 0, w = 0;
    for (int i = 2 * p->phase; i < 2 * OPZ_BLOCK_FRAMES; i += 4) {
        d += abs16(p->x[i]) + abs16(p->x[i + 1]);
        w += abs16(p->lp[i]) + abs16(p->lp[i + 1]);
    }
    p->dry = d << 9;
    p->wet = w << 9;
}

/* Pass 3's arguments. */
typedef struct Output {
    fract32 *x;        /* +0: in, the dry mix; out, the mix */
    const fract32 *lp; /* +4 */
    fract32 scale;     /* +8: the makeup, x 8 for the input headroom, / 128 before the knee */
    fract32 dry, dd;   /* +12, +16: the dry mix's gain, one step early, and its step */
    fract32 wet, dw;   /* +20, +24: the filter's */
    int32_t original;  /* +28: Original's gain (Q15) as gain / 128 in the low half and the rest x 256 in the top */
} Output;

/* The filter at its makeup plus Original (the dry mix x, both / 128), in the accumulators as mul32 with Original's
 * products added: its gain / 128 by x, the rest by x's top half (within a unit). Then the knee: above -6 dBFS (after
 * the x 128) at a quarter of the slope. */
static inline fract32 knee(const Output *p, fract32 lp, fract32 x)
{
    int32_t gh = p->scale >> 16, sh = lp >> 16, o = (int16_t)p->original, r = p->original >> 16, xh = x >> 16;
    int64_t mid = (int64_t)(gh * (int32_t)(lp & 0xffff)) + (int64_t)(sh * (int32_t)(p->scale & 0xffff)) +
                  (int64_t)(o * (int32_t)(x & 0xffff)) + 2 * (int64_t)(r * xh);
    fract32 y = opz_sat32(2 * (int64_t)(gh * sh) + 2 * (int64_t)(o * xh) + (mid >> 15));
    fract32 c = opz_shl_q31(y, 8) >> 8; /* y within +-2^23 */
    return opz_shl_q31(c + ((y - c) >> 2), 7);
}

/* Past P1's fade-in: the filter plus Original, through the knee. */
static void output_c(const Output *p)
{
    fract32 *x = p->x;
    for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++)
        x[i] = knee(p, p->lp[i], x[i]);
}

/* In it: the filter plus Original, through the knee, then crossfaded from the dry mix, at the gains' top halves
 * (rounded: they start 0x8000 up). */
static void fade_c(const Output *p)
{
    fract32 *x = p->x;
    fract32 dry = p->dry, wet = p->wet;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, x += 2) {
        dry += p->dd;
        wet += p->dw;
        for (int ch = 0; ch < 2; ch++) {
            x[ch] = mac2h(dry, x[ch], wet, knee(p, p->lp[2 * i + ch], x[ch]));
        }
    }
}

#define FILTER filter_c
#define OUTPUT output_c
#define FADE fade_c

#if defined(__bfin__) && !defined(STRIPES_NO_ASM)
_Static_assert(__builtin_offsetof(Filter, b) == 32 && __builtin_offsetof(Output, original) == 28, "offsets");
void stripes_filter(const Filter *p);
void stripes_detect(Detect *p);
void stripes_output(const Output *p);
void stripes_fade(const Output *p);
#undef FILTER
#undef OUTPUT
#undef FADE
#define FILTER stripes_filter
#define detect_c stripes_detect
#define OUTPUT stripes_output
#define FADE stripes_fade

/* r = g x s (mul32), the data in S, the gain G; 4 instructions. */
#define ST_MUL(R, G, S, X1, X2, X3)                                                                                 \
    "\tA1 = " G ".H * " S ".L (M), A0 = " G ".H * " S ".H" X1 ";\n"                                                 \
    "\tA1 += " S ".H * " G ".L (M)" X2 ";\n"                                                                          \
    "\tA1 = A1 >>> 15" X3 ";\n"                                                                                     \
    "\t" R " = (A0 += A1);\n"

/* Pass 1, one channel, one frame: 30 instructions. R2 the one-pole's 1 - a, R3 2f, R4 q; R5 and R6 the one-poles on
 * the low-pass and band-pass taps; R0 and R1 the taps, then the low-pass and band-pass; R7 the input, then the
 * high-pass. I0 reads the input (circular over the block: the last frame's load of the next one reads the first),
 * I1 the taps (circular over the ring, or over 16 bytes of silence), I3 writes the lines (circular over the ring),
 * I2 the low-pass; P1 the one-poles, stored as they change. A frame starts with its taps' first instruction done and
 * ends doing the next one's while it stores its band-pass. */
#define ST_FILTER(START, END)                                                                                         \
    START ":\n" ST_MUL("R5", "R2", "R5", " || R1 = [I1 ++ M0] || NOP", "", "")                                      \
    "\tR5 = R0 - R5 (S);\n"                                                                                           \
    "\tR6 = R1 - R6 (S) || [P1 + 0] = R5 || NOP;\n"                                                                   \
    ST_MUL("R6", "R2", "R6", "", "", "")                                                                              \
    "\tR6 = R1 - R6 (S);\n"                                                                                           \
    ST_MUL("R0", "R3", "R6", " || [P1 + 8] = R6 || NOP", "", "")                                                    \
    "\tR0 = R5 + R0 (S);\n"                                                                                           \
    ST_MUL("R1", "R4", "R6", " || [I3 ++ M0] = R0 || NOP", " || [I2 ++ M0] = R0 || NOP", "")                      \
    "\tR1 = R1 << 1 (S);\n"                                                                                           \
    "\tR7 = R7 >>> 3;\n"                                                                                              \
    "\tR7 = R7 - R0 (S);\n"                                                                                           \
    "\tR7 = R7 - R1 (S);\n"                                                                                           \
    ST_MUL("R1", "R3", "R7", " || R0 = [I1 ++ M0] || NOP", "", " || R7 = [I0 ++ M0] || NOP")                      \
    "\tR1 = R6 + R1 (S);\n"                                                                                           \
    END ":\tR5 = R0 - R5 (S) || [I3 ++ M0] = R1 || NOP;\n"
__asm__(".section .text.stripes_filter,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _stripes_filter, STT_FUNC\n"
        "_stripes_filter:\n"
        "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R6;\n\t[--SP] = R7;\n"
        "\tP0 = R0;\n"
        "\tR0 = [P0 + 0];\n\tI0 = R0;\n\tB0 = R0;\n\tR0 = 512 (X);\n\tL0 = R0;\n"
        "\tR1 = [P0 + 20];\n\tB3 = R1;\n\tR1 = 16384 (Z);\n\tL3 = R1;\n"
        "\tR0 = [P0 + 8];\n\tI3 = R0;\n"
        "\tR0 = [P0 + 12];\n\tI2 = R0;\n"
        "\tP1 = [P0 + 16];\n\tR5 = [P1 + 0];\n\tR6 = [P1 + 8];\n"
        "\tR2 = [P0 + 32];\n\tR3 = [P0 + 24];\n\tR4 = [P0 + 28];\n"
        "\tM0 = 8 (X);\n"
        "\tR7 = [I0 ++ M0];\n"
        "\tP2 = [P0 + 36];\n"
        "\tCC = P2 == 0;\n"
        "\tIF CC JUMP 5f (BP);\n"
        /* the silent frames: taps from 16 bytes of zeros */
        "\tR0 = [P0 + 40];\n\tI1 = R0;\n\tB1 = R0;\n\tR0 = 16 (X);\n\tL1 = R0;\n"
        "\tR0 = [I1 ++ M0];\n"
        "\tR5 = R0 - R5 (S);\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        ST_FILTER("1", "2")
        /* the rest from the ring, from the first frame not silent (its one-pole again: the last frame's ran on
         * silence) */
        "5:\tR0 = [P0 + 20];\n\tB1 = R0;\n\tR0 = 16384 (Z);\n\tL1 = R0;\n"
        "\tR0 = [P0 + 4];\n\tI1 = R0;\n"
        "\tR0 = P2;\n\tR0 <<= 4;\n\tM1 = R0;\n\tI1 += M1;\n"
        "\tR1 = P2;\n\tR0 = 64 (X);\n\tR1 = R0 - R1;\n\tP2 = R1;\n"
        "\tR0 = [I1 ++ M0];\n"
        "\tR5 = [P1 + 0];\n"
        "\tR5 = R0 - R5 (S);\n"
        "\tCC = P2 == 0;\n"
        "\tIF CC JUMP 6f;\n"
        "\tLSETUP(3f, 4f) LC0 = P2;\n"
        ST_FILTER("3", "4")
        "6:\tR0 = 0;\n\tL0 = R0;\n\tL1 = R0;\n\tL3 = R0;\n"
        "\tR7 = [SP++];\n\tR6 = [SP++];\n\tR5 = [SP++];\n\tR4 = [SP++];\n"
        "\tRTS;\n"
        "\t.size _stripes_filter, . - _stripes_filter\n"
        "\t.text\n");

/* Pass 2, every other frame: 6 instructions. Each channel's dry and low-pass top halves packed, made absolute and
 * added up in A1 (dry) and A0, as integers. I0 reads the mix, I1 the low-pass (both circular over the block: the start
 * is any of the first four frames). */
__asm__(".section .text.stripes_detect,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _stripes_detect, STT_FUNC\n"
        "_stripes_detect:\n"
        "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R7;\n"
        "\tP0 = R0;\n"
        "\tR0 = [P0 + 0];\n\tB0 = R0;\n\tR1 = [P0 + 4];\n\tB1 = R1;\n"
        "\tR2 = [P0 + 8];\n\tR2 <<= 3;\n\tR0 = R0 + R2;\n\tI0 = R0;\n\tR1 = R1 + R2;\n\tI1 = R1;\n"
        "\tR0 = 512 (X);\n\tL0 = R0;\n\tL1 = R0;\n"
        "\tM0 = 12 (X);\n"
        "\tR7 = 1;\n"
        "\tA1 = A0 = 0;\n"
        "\tMNOP || R0 = [I0 ++] || R1 = [I1 ++];\n"
        "\tMNOP || R3 = [I0 ++ M0] || R4 = [I1 ++ M0];\n"
        "\tP2 = 32 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        "1:\tR2 = PACK (R0.H, R1.H);\n"
        "\tR5 = PACK (R3.H, R4.H) || R0 = [I0 ++] || R1 = [I1 ++];\n"
        "\tR2 = ABS R2 (V) || R3 = [I0 ++ M0] || R4 = [I1 ++ M0];\n"
        "\tR5 = ABS R5 (V);\n"
        "\tA1 += R2.H * R7.L, A0 += R2.L * R7.L (IS);\n"
        "2:\tA1 += R5.H * R7.L, A0 += R5.L * R7.L (IS);\n"
        "\tR1 = A1;\n\tR1 <<= 9;\n\t[P0 + 12] = R1;\n"
        "\tR0 = A0;\n\tR0 <<= 9;\n\t[P0 + 16] = R0;\n"
        "\tR0 = 0;\n\tL0 = R0;\n\tL1 = R0;\n"
        "\tR7 = [SP++];\n\tR5 = [SP++];\n\tR4 = [SP++];\n"
        "\tRTS;\n"
        "\t.size _stripes_detect, . - _stripes_detect\n"
        "\t.text\n");

/* One value: the scale multiply's second instruction (R0 the low-pass, R2 the scale) and Original's products (G its
 * gain, R1 the dry mix), then the knee into R0, OUT the output: 11 instructions, R7 a temporary after Original's. */
#define ST_KNEE(G, OUT, X1, X3, X11)                                                                                  \
    "\tA1 += R0.H * R2.L (M)" X1 ";\n"                                                                                \
    "\tA1 += " G ".L * R1.L (M), A0 += " G ".L * R1.H;\n"                                                            \
    "\tA1 += " G ".H * R1.H" X3 ";\n"                                                                                 \
    "\tA1 = A1 >>> 15;\n"                                                                                             \
    "\tR0 = (A0 += A1);\n"                                                                                            \
    "\tR7 = R0 << 8 (S);\n"                                                                                           \
    "\tR7 = R7 >>> 8;\n"                                                                                              \
    "\tR0 = R0 - R7 (NS);\n"                                                                                          \
    "\tR0 = R0 >>> 2;\n"                                                                                              \
    "\tR0 = R7 + R0 (NS);\n"                                                                                          \
    "\t" OUT " = R0 << 7 (S)" X11 ";\n"
#define ST_SCALE(X) "\tA1 = R2.H * R0.L (M), A0 = R2.H * R0.H" X ";\n"
/* out = dry gain x R1 + wet gain x R0, into OUT: 6 instructions. */
#define ST_MIX(D, W, OUT, X3, X5)                                                                                    \
    "\tA1 = " D ".H * R1.L (M), A0 = " D ".H * R1.H;\n"                                                             \
    "\tA1 += R1.H * " D ".L (M);\n"                                                                                   \
    "\tA1 += " W ".H * R0.L (M), A0 += " W ".H * R0.H" X3 ";\n"                                                     \
    "\tA1 += R0.H * " W ".L (M);\n"                                                                                   \
    "\tA1 = A1 >>> 15" X5 ";\n"                                                                                     \
    "\t" OUT " = (A0 += A1);\n"

/* Pass 3 past the fade-in, one value: 12 instructions. R2 the scale, R3 Original's gain; R0 the low-pass, R1 the
 * dry mix, R5 the output. I0 reads the mix and I1 the low-pass (circular over the block: the last value's loads of the
 * next one read the first), I2 writes the mix. A value starts with its scale multiply begun and ends beginning the next
 * one's. */
__asm__(".section .text.stripes_output,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _stripes_output, STT_FUNC\n"
        "_stripes_output:\n"
        "\t[--SP] = R5;\n\t[--SP] = R7;\n"
        "\tP0 = R0;\n"
        "\tR0 = [P0 + 0];\n\tI0 = R0;\n\tB0 = R0;\n\tI2 = R0;\n"
        "\tR0 = [P0 + 4];\n\tI1 = R0;\n\tB1 = R0;\n"
        "\tR0 = 512 (X);\n\tL0 = R0;\n\tL1 = R0;\n"
        "\tR2 = [P0 + 8];\n\tR3 = [P0 + 28];\n"
        "\tMNOP || R0 = [I1 ++] || R1 = [I0 ++];\n"
        ST_SCALE("")
        "\tP2 = 128 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        "1:\n" ST_KNEE("R3", "R5", "", " || R1 = [I0 ++] || NOP", " || R0 = [I1 ++] || NOP")
        "2:" ST_SCALE(" || [I2 ++] = R5 || NOP")
        "\tR0 = 0;\n\tL0 = R0;\n\tL1 = R0;\n"
        "\tR7 = [SP++];\n\tR5 = [SP++];\n"
        "\tRTS;\n"
        "\t.size _stripes_output, . - _stripes_output\n"
        "\t.text\n");

/* Pass 3 in the fade-in, one value: 16 instructions, two a frame and the gains' 2 steps; the crossfade at the gains'
 * top halves. R2 the scale, R3 and R4 the dry and wet gains, R5 and R6 their steps; R1 the dry mix, then the output;
 * Original's gain loaded into R7. The right value stores the left one's output and loads its dry mix in its first two
 * instructions; the frame ends stepping the next one's gains while it stores its right output and loads the next dry
 * mix. */
#define ST_FADE(X1, X2, X16)                                                                                          \
    ST_SCALE(X1)                                                                                                      \
    ST_KNEE("R7", "R0", " || R7 = [P0 + 28]" X2, "", "")                                                              \
    "\tA1 = R3.H * R1.L (M), A0 = R3.H * R1.H;\n"                                                                    \
    "\tA1 += R4.H * R0.L (M), A0 += R4.H * R0.H;\n"                                                                  \
    "\tA1 = A1 >>> 15" X16 ";\n"                                                                                     \
    "\tR1 = (A0 += A1);\n"
__asm__(".section .text.stripes_fade,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _stripes_fade, STT_FUNC\n"
        "_stripes_fade:\n"
        "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R6;\n\t[--SP] = R7;\n"
        "\tP0 = R0;\n"
        "\tR0 = [P0 + 0];\n\tI0 = R0;\n\tB0 = R0;\n\tI2 = R0;\n"
        "\tR0 = [P0 + 4];\n\tI1 = R0;\n\tB1 = R0;\n"
        "\tR0 = 512 (X);\n\tL0 = R0;\n\tL1 = R0;\n"
        "\tR2 = [P0 + 8];\n\tR3 = [P0 + 12];\n\tR5 = [P0 + 16];\n\tR4 = [P0 + 20];\n\tR6 = [P0 + 24];\n"
        "\tMNOP || R0 = [I1 ++] || R1 = [I0 ++];\n"
        "\tR3 = R3 + R5 (NS);\n\tR4 = R4 + R6 (NS);\n"
        "\tP2 = 64 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        "1:\n" ST_FADE("", " || NOP", " || R0 = [I1 ++] || NOP")
        ST_FADE(" || [I2 ++] = R1 || NOP", " || R1 = [I0 ++]", " || R0 = [I1 ++] || NOP")
        "\tR3 = R3 + R5 (NS) || [I2 ++] = R1 || NOP;\n"
        "2:\tR4 = R4 + R6 (NS) || R1 = [I0 ++] || NOP;\n"
        "\tR0 = 0;\n\tL0 = R0;\n\tL1 = R0;\n"
        "\tR7 = [SP++];\n\tR6 = [SP++];\n\tR5 = [SP++];\n\tR4 = [SP++];\n"
        "\tRTS;\n"
        "\t.size _stripes_fade, . - _stripes_fade\n"
        "\t.text\n");
#endif

/* ---- per block -------------------------------------------------------------------------------------------------- */

/* The filter and the sweep from the tweaks. */
static void tune(State *s)
{
    int32_t low = opz_tweak(OPZ_TWEAK_LOW), high = opz_tweak(OPZ_TWEAK_HIGH);
    int32_t width = opz_tweak(OPZ_TWEAK_WIDTH), resonance = opz_tweak(OPZ_TWEAK_RESONANCE);
    s->tweaks[0] = low;
    s->tweaks[1] = high;
    s->tweaks[2] = width;
    s->tweaks[3] = resonance;
    s->tweaks[4] = opz_tweak(OPZ_TWEAK_DARKEN);
    /* f and q at half scale: f 0.9 (wide) .. 0.056 (narrow), q 1.41 (Butterworth) .. 0.2 (Q 5). */
    fract32 f = (fract32)opz_mul_u32_shr16(0x39999999u, opz_exp2_q16(-width * 2621));
    s->f2 = f << 1;
    s->q = 0x5a827999 - resonance * 13037000;
    /* The one-pole coefficient from 1 (off) to 0.2 (about 1.5 kHz): 1 less it. */
    s->b = s->tweaks[4] * 17179869;
    /* The sweep's span in octaves, and the fixed makeup for the share of white noise the bands pass, about f / 2q, at
     * most +12 dB. */
    s->span = log2_q16((uint32_t)high) - log2_q16((uint32_t)low);
    s->longest = (44100u << 16) / (uint32_t)low;
    uint32_t fixed = isqrt((uint32_t)s->q / ((uint32_t)f >> 17)) << 8;
    s->fixed = fixed > 0x40000u ? 0x40000u : fixed;
    s->p1 = -1;
}

/* After the loops that store to the pool (the filter's line writes, in external memory) and before returning to the
 * OS: CSYNC. A BF707 core can hang when an interrupt returns into a hardware loop storing to external memory, a CSYNC
 * after it cures that, a NOP doesn't (dev/docs/engines.md rule 12). The same bits. */
static inline void drain(void)
{
#if defined(__bfin__)
    __asm__ volatile("CSYNC;" ::: "memory");
#endif
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend; (void)out; (void)gain;
    State *s = state;
    fract32 *x = (fract32 *)in;
    /* The OS smooths P1 (w <- 63 (w >> 6) + (t >> 6) + (t >> 25) a block, about 93 ms): its target t from two words,
     * so a switch to or from 0 acts at once instead of when the glide gets there. */
    fract32 word = opz_param_q31(params[OPZ_P_P1]);
    int32_t step = s->word < 0 ? word >> 6 : word - 63 * (s->word >> 6);
    step = step < 0 ? 0 : step > 0x200003e ? 0x200003e : step; /* the law's range: 63 (w >> 6) + step never wraps */
    fract32 amount = s->word < 0 ? word : step >= 0x2000000 ? OPZ_ONE : step << 6;
    s->word = word;
    if (opz_tweak(OPZ_TWEAK_LOW) != s->tweaks[0] || opz_tweak(OPZ_TWEAK_HIGH) != s->tweaks[1] ||
        opz_tweak(OPZ_TWEAK_WIDTH) != s->tweaks[2] || opz_tweak(OPZ_TWEAK_RESONANCE) != s->tweaks[3] ||
        opz_tweak(OPZ_TWEAK_DARKEN) != s->tweaks[4])
        tune(s);
    int on = amount >= P1_ON;
    /* The spacing's P1: from fully off, the target at once; while sounding, the OS's glide (the same words); off, held.
     * Off, the filter and the auto level run on at it, unheard (the mix passes bit for bit): switched on at the same
     * spacing, the bands ring already, at their level, and only the fade is between. */
    int fresh = on && !s->mix;
    if (on) s->dial = fresh ? amount : 63 * (s->dial >> 6) + step;
    uint32_t held = s->steps;

    /* The band spacing at P1 1 (Low) and at full P1 (High): delays in Q16 frames. P1 goes from Low to High,
     * exponentially, in whole-sample delays as the published structure's delay lines. */
    uint32_t steps = s->steps;
    fract32 dial = s->dial;
    if (dial != s->p1) {
        uint32_t wanted = s->longest;
        if (dial > P1_LOW) {
            /* Q16 over bytes 1 to 255: (x / 32768) x 65536 / 65278, by a multiply */
            uint32_t travel = opz_mul_u32_shr16((uint32_t)(dial - P1_LOW) >> 15, 65795u);
            int32_t span = s->span;
            int32_t octaves = (int32_t)opz_mul_u32_shr16((uint32_t)(span < 0 ? -span : span), travel);
            wanted = opz_mul_u32_shr16(wanted, opz_exp2_q16(span < 0 ? octaves : -octaves));
        }
        steps = (wanted + 0x8000u) >> 16;
        if (steps < 2u) steps = 2u;
        if (steps > MASK) steps = MASK;
        s->p1 = dial;
        s->steps = steps;
    }
    if (fresh && steps != held) {
        /* switched on at another spacing: the lines hold the old one's bands, which a jump of the read point would
         * send round the loop as clicks; they start again from silence (read as silence until written) */
        s->filled = 0;
        s->damp[0] = s->damp[1] = s->damp[2] = s->damp[3] = 0;
    }

    int automatic = opz_tweak(OPZ_TWEAK_LEVEL);
    if (!automatic) s->makeup = s->fixed;
    uint32_t level = s->makeup; /* Q16 */
    if (level > 0xfffffu) level = 0xfffffu;
    /* Original's gain, Q15, for the accumulators: gain / 128 (rounded) and the rest x 256. */
    int32_t original = (opz_tweak(OPZ_TWEAK_ORIGINAL) * 32768 + 50) / 100, o8 = (original + 64) >> 7;
    int32_t dry_in = (int32_t)((uint32_t)((original - o8 * 128) * 256) << 16) | o8;

    /* The filter's share: all or nothing, crossfaded from the dry mix over the block of a switch (no click, no wait). */
    fract32 mix = s->mix, target = on ? OPZ_ONE : 0;
    s->mix = target;

    /* Lines read as silence until written: the block's first frames, while the delay reaches past what was written
     * since the start. */
    int32_t(*line)[4] = s->line;
    int32_t silent = steps > s->filled ? (int32_t)(steps - s->filled) : 0;
    if (silent > OPZ_BLOCK_FRAMES) silent = OPZ_BLOCK_FRAMES;
    fract32 lp[2 * OPZ_BLOCK_FRAMES];
    for (int ch = 0; ch < 2; ch++) {
        Filter fp = { x + ch, &line[(s->write - steps) & MASK][ch], &line[s->write][ch], lp + ch, &s->damp[ch],
                      &line[0][ch], s->f2, s->q, s->b, silent, k_silence };
        FILTER(&fp);
    }
    s->write = (s->write + OPZ_BLOCK_FRAMES) & MASK;
    s->filled = s->filled + OPZ_BLOCK_FRAMES < MASK ? s->filled + OPZ_BLOCK_FRAMES : MASK;

    /* The detector reads every other frame, from a frame that moves on each block: a steady tone at half the sample
     * rate still averages out. */
    s->phase ^= 1u;
    Detect dp = { x, lp, (int32_t)s->phase, 0, 0 };
    detect_c(&dp);

    /* Wet scales the makeup after the auto level, which matches the filter before it to the dry mix: a multiply by a
     * constant (a division would call the library, ~200 cycles a block). */
    fract32 scale = (fract32)(level << 11);
    int32_t wet_pc = opz_tweak(OPZ_TWEAK_WET);
    if (wet_pc < 100) scale = opz_mul_q31(scale, wet_pc * (OPZ_ONE / 100));
    if (!mix && !target) {
    } else if (mix == OPZ_ONE && target == OPZ_ONE) {
        Output op = { x, lp, scale, 0, 0, OPZ_ONE, 0, dry_in };
        OUTPUT(&op);
    } else {
        /* The on/off fade from the dry mix, its gains rounded to 16 bits (held under 0x7fff8000 so they don't wrap). */
        fract32 m0 = mix > 0x7fff7fff ? 0x7fff7fff : mix, m1 = target > 0x7fff7fff ? 0x7fff7fff : target;
        Output op = { x, lp, scale, 0x7fff7fff - m0 + 0x8000, (m0 - m1) / OPZ_BLOCK_FRAMES, m0 + 0x8000,
                      (m1 - m0) / OPZ_BLOCK_FRAMES, dry_in };
        FADE(&op);
    }

    /* Auto level: the filtered sound's long-term mean level matches the dry mix's, from -6 to +18 dB, held while the
     * mix is quiet so tails keep the last level. */
    s->dry_avg += (dp.dry - s->dry_avg) >> 8;
    s->wet_avg += (dp.wet - s->wet_avg) >> 8;
    uint32_t wet = (uint32_t)s->wet_avg >> 13;
    if (automatic && s->dry_avg > GATE && wet >= 16u) {
        uint32_t makeup = (uint32_t)s->dry_avg / wet; /* dry / (8 wet), Q16 */
        s->makeup = makeup < 0x8000u ? 0x8000u : makeup > 0x80000u ? 0x80000u : makeup;
    }
    drain();
}

OPZ_EXPORTS_FX();
