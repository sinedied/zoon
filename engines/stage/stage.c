#include "opz_dsp.h"
#include "opz_tweak.h"

/*
 * Stereo width for the whole mix, without touching its mono sum. Whatever Stage adds goes to the left channel and
 * comes off the right, as a side signal:
 * - first half of P1: the existing side signal above the crossover, raised up to Width;
 * - second half: Space, the side part of TE's master chorus made from the mid signal above the crossover: four taps
 *   23 ms late swept by slow sine LFOs, mixed as TE's chorus mixes them, less the part that would change the mono sum.
 *
 * A block runs in three passes over its 64 frames, each a Blackfin loop (with a C reference that gives the same bits):
 * 1. the side and the mid above the crossover: the side into a buffer on the stack, the mid into the chorus's line;
 * 2. the chorus, two taps at a time, each read with linear interpolation from a line of 16-bit pairs (one load per tap
 *    and frame); the LFOs and the taps' delays are worked out once a block, ramped across it;
 * 3. the side signal added to the mix at the gains P1 sets, ramping across the block, limited so that neither channel
 *    saturates. A block where P1 crosses its half runs in two pieces, one on each side.
 */

#define LINE 2048u           /* the chorus's line, in frames: a power of two */
#define TAPS 4
#define CENTRE (1024 << 16)  /* the taps' delay at the LFOs' centre, 16.16 frames (23.2 ms) */
#define DEPTH_UNIT 167772    /* 1 % of TE's sweep, +/- 256 frames, in 16.16 frames */
#define READY 1411u          /* frames the line must hold before the taps play: the longest delay, 1408 + 1 */
#define KNEE 0x40000000      /* half P1 */

/* Word n of the line holds frame n in its low half and frame n + 1 in its high half (both the mid's top 16 bits): a
 * tap reads both points it interpolates between in one load. */
typedef struct Pool {
    int32_t line[LINE];
} Pool;

typedef struct State {
    Pool *pool;
    uint32_t n;               /* the next frame's index in the line */
    uint32_t filled;          /* frames written since the line started, up to LINE (0: start it again) */
    uint32_t phase[TAPS];     /* the LFOs */
    int32_t delay[TAPS];      /* each tap's delay at the block's first frame, 16.16 frames */
    fract32 amount, low[4];   /* low: the side's two one-pole states, then the mid's */
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "FX state too large");
_Static_assert(sizeof(Pool) <= 16 * 1024, "master effect pool too large");

/* Each LFO's phase step per block at 100 % Rate: TE's chorus's 0.1141, 0.1593, 0.1368 and 0.1825 Hz. */
static const uint32_t k_rate[TAPS] = { 711192u, 992926u, 852682u, 1137533u };
/* Their phases at init, spread so the chorus is wide from the start (TE's all start at 0). */
static const uint32_t k_phase[TAPS] = { 0x40000000u, 0u, 0xc0000000u, 0x80000000u };

/* Pass 1's arguments. */
typedef struct Split {
    const fract32 *x; /* +0: the mix, interleaved */
    fract32 *side;    /* +4 */
    int16_t *w;       /* +8: where the block's first frame goes into the line: word n - 1's high half */
    fract32 *low;     /* +12 */
    fract32 a;        /* +16: the crossover's one-pole coefficient */
    int16_t *line;    /* +20: the line, where the writes wrap round */
} Split;

/* A run of pass 2: n frames, then each tap's word pointer moved (bytes, -4 included: a run ends having loaded the next
 * frame's word) and its weights changed, where its delay crossed a whole frame. */
typedef struct Run {
    int32_t n;      /* +0: 1 .. 64 */
    int32_t ma, mb; /* +4, +8 */
    int32_t ga, gb; /* +12, +16 */
} Run;

/* Pass 2's arguments: a block of two taps, a less b, into wet (or added to it), in up to three runs. */
typedef struct Pair {
    const int32_t *a, *b; /* +0, +4: each tap's word at the first frame */
    int32_t wa, wb;       /* +8, +12: their weights, (1 - f) g in the high half and f g in the low */
    int32_t sa, sb;       /* +16, +20: the weights' steps per frame, -s in the high half and +s in the low */
    fract32 *wet;         /* +24: the block's */
    const int32_t *line;  /* +28: the line, where the reads wrap round */
    int32_t runs;         /* +32: 1 .. 3 */
    Run run[3];           /* +36 */
} Pair;

/* Pass 3's arguments: n frames from x, side and v (the chorus), the gains stepped before each frame. */
typedef struct Mix {
    fract32 *x;            /* +0: the frame to start at, interleaved */
    const fract32 *side;   /* +4 */
    const fract32 *v;      /* +8 */
    int32_t n;             /* +12: 1 .. 64 */
    fract32 gw, dgw;       /* +16, +20: the side's gain (one step early) and its step */
    fract32 gs, dgs;       /* +24, +28: Space's */
    const fract32 *base;   /* +32, +36, +40: the block's x, side and v, where the reads wrap round */
    const fract32 *side0;
    const fract32 *v0;
} Mix;

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version; (void)cb;
    *memRequest = sizeof(Pool);
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->pool = mem;
    for (int k = 0; k < TAPS; k++) s->phase[k] = k_phase[k];
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/* g x s, floor, from three of the four 16 x 16 products (all but the low halves'), as the Blackfin's accumulators give
 * them in four instructions: within a unit of the full product. g is never -1. */
static inline fract32 mul32(fract32 g, fract32 s)
{
    int32_t gh = g >> 16, sh = s >> 16;
    int64_t mid = (int64_t)(gh * (int32_t)(s & 0xffff)) + (int64_t)(sh * (int32_t)(g & 0xffff));
    return opz_sat32(2 * (int64_t)(gh * sh) + (mid >> 15));
}

/* A one-pole high-pass: x less its low-pass z, z += a (x - z). */
static inline fract32 high(fract32 x, fract32 *z, fract32 a)
{
    *z = opz_add_q31(*z, mul32(a, opz_sub_q31(x, *z)));
    return opz_sub_q31(x, *z);
}

static void split_c(const Split *sp)
{
    const fract32 *x = sp->x;
    fract32 *low = sp->low, a = sp->a;
    int16_t *w = sp->w, *end = sp->line + 2 * LINE;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, x += 2) {
        fract32 l = x[0] >> 1, r = x[1] >> 1;
        sp->side[i] = high(high(l - r, &low[0], a), &low[1], a);
        int16_t v = (int16_t)(high(high(l + r, &low[2], a), &low[3], a) >> 16);
        /* The frame goes into the previous word's high half and its own word's low half. */
        *w = v;
        if (++w == end) w = sp->line;
        *w = v;
        if (++w == end) w = sp->line;
    }
}

/* Two halves' products (Q15 x Q15, fractional: x 2), summed, as the Blackfin's two MACs give them. */
static inline int64_t mac2(int32_t t, int32_t w)
{
    return 2 * ((int64_t)(int16_t)(t >> 16) * (int16_t)(w >> 16) + (int64_t)(int16_t)t * (int16_t)w);
}

/* Two packed halves stepped, each wrapping at 16 bits (they never reach it). */
static inline int32_t step2(int32_t w, int32_t s)
{
    return (int32_t)(((uint32_t)(w & 0xffff0000) + (uint32_t)(s & 0xffff0000)) |
                     (((uint32_t)w + (uint32_t)s) & 0xffffu));
}

static void pair_c(const Pair *p, int add)
{
    const int32_t *line = p->line, *a = p->a, *b = p->b, *end = line + LINE;
    int32_t wa = p->wa, wb = p->wb;
    fract32 *wet = p->wet;
    for (int r = 0; r < p->runs; r++) {
        const Run *u = &p->run[r];
        for (int i = 0; i < u->n; i++, wet++) {
            fract32 t = opz_sat32(mac2(*a, wa) - mac2(*b, wb));
            *wet = add ? opz_add_q31(*wet, t) : t;
            wa = step2(wa, p->sa);
            wb = step2(wb, p->sb);
            if (++a == end) a = line;
            if (++b == end) b = line;
        }
        a = line + ((uint32_t)(a - line + ((u->ma + 4) >> 2)) & (LINE - 1));
        b = line + ((uint32_t)(b - line + ((u->mb + 4) >> 2)) & (LINE - 1));
        wa = step2(wa, u->ga);
        wb = step2(wb, u->gb);
    }
}

static void pair_set_c(const Pair *p) { pair_c(p, 0); }
static void pair_add_c(const Pair *p) { pair_c(p, 1); }

static void mix_c(const Mix *m)
{
    fract32 *x = m->x, gw = m->gw, gs = m->gs;
    for (int i = 0; i < m->n; i++, x += 2) {
        gw += m->dgw;
        gs += m->dgs;
        fract32 d = opz_add_q31(opz_shl_q31(mul32(gw, m->side[i]), 2), opz_shl_q31(mul32(gs, m->v[i]), 3));
        /* Limit d so neither channel saturates (d less what saturates the left, then less what saturates the right):
         * then L + R is exactly what came in. */
        fract32 l = x[0], r = x[1];
        fract32 right = opz_sub_q31(r, opz_add_q31(l, d) - l);
        x[0] = l + (r - right);
        x[1] = right;
    }
}

#if defined(__bfin__) && !defined(STAGE_NO_ASM)
_Static_assert(__builtin_offsetof(Split, line) == 20, "stage_split's offsets");
_Static_assert(__builtin_offsetof(Pair, run) == 36 && sizeof(Run) == 20, "stage_pair's offsets");
_Static_assert(__builtin_offsetof(Mix, base) == 32, "stage_mix's offsets");
void stage_split(const Split *sp);
void stage_pair_set(const Pair *p);
void stage_pair_add(const Pair *p);
void stage_mix(const Mix *m);
#define SPLIT stage_split
#define PAIR_SET stage_pair_set
#define PAIR_ADD stage_pair_add
#define MIX stage_mix

/* r = a x r0 (mul32): R3 holds a. */
#define STAGE_MUL(R0)                                                                                                  \
    "\tA1 += " R0 ".H * R3.L (M);\n"                                                                                   \
    "\tA1 = A1 >>> 15;\n"                                                                                              \
    "\t" R0 " = (A0 += A1);\n"

/* Pass 1, one frame: 31 instructions. R3 a, R4-R7 the side's and mid's one-pole states; I0 and I3 read the left and
 * right inputs (circular over the block, so the loads of the frame after the last read the first), I1 writes the side,
 * I2 the mid's top half into the line, twice (circular over the line). Rotated: a frame starts with its second
 * instruction and ends with the next one's first, which stores the mid's second half (the first frame's stores the
 * half before the block back where it was). */
__asm__(".section .text.stage_split,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _stage_split, STT_FUNC\n"
        "_stage_split:\n"
        "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R6;\n\t[--SP] = R7;\n"
        "\tP0 = R0;\n"
        "\tR0 = [P0 + 0];\n\tI0 = R0;\n\tB0 = R0;\n\tB3 = R0;\n\tR0 += 4;\n\tI3 = R0;\n"
        "\tR0 = 512 (X);\n\tL0 = R0;\n\tL3 = R0;\n"
        "\tR0 = [P0 + 4];\n\tI1 = R0;\n"
        "\tR0 = [P0 + 20];\n\tB2 = R0;\n\tR0 = 8192 (X);\n\tL2 = R0;\n"
        "\tR0 = [P0 + 8];\n\tI2 = R0;\n\tI2 -= 2;\n\tR2.H = W[I2];\n"
        "\tP1 = [P0 + 12];\n"
        "\tR3 = [P0 + 16];\n"
        "\tR4 = [P1 + 0];\n\tR5 = [P1 + 4];\n\tR6 = [P1 + 8];\n\tR7 = [P1 + 12];\n"
        "\tM0 = 8 (X);\n"
        "\tMNOP || R0 = [I0 ++ M0] || R1 = [I3 ++ M0];\n"
        "\tR0 = R0 >>> 1;\n"
        "\tP2 = 64 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        "1:\tR1 = R1 >>> 1 || W[I2 ++] = R2.H || NOP;\n"
        "\tR2 = R0 + R1, R1 = R0 - R1;\n"
        "\tR0 = R1 - R4 (S);\n"
        "\tA1 = R3.H * R0.L (M), A0 = R3.H * R0.H;\n" STAGE_MUL("R0")
        "\tR4 = R4 + R0 (S);\n"
        "\tR1 = R1 - R4 (S);\n"
        "\tR0 = R1 - R5 (S);\n"
        "\tA1 = R3.H * R0.L (M), A0 = R3.H * R0.H;\n" STAGE_MUL("R0")
        "\tR5 = R5 + R0 (S);\n"
        "\tR1 = R1 - R5 (S);\n"
        "\tR0 = R2 - R6 (S) || [I1 ++] = R1 || NOP;\n"
        "\tA1 = R3.H * R0.L (M), A0 = R3.H * R0.H || R1 = [I3 ++ M0] || NOP;\n" STAGE_MUL("R0")
        "\tR6 = R6 + R0 (S);\n"
        "\tR2 = R2 - R6 (S);\n"
        "\tR0 = R2 - R7 (S);\n"
        "\tA1 = R3.H * R0.L (M), A0 = R3.H * R0.H;\n" STAGE_MUL("R0")
        "\tR7 = R7 + R0 (S);\n"
        "\tR2 = R2 - R7 (S) || R0 = [I0 ++ M0] || NOP;\n"
        "2:\tR0 = R0 >>> 1 || W[I2 ++] = R2.H || NOP;\n"
        "\tW[I2 ++] = R2.H;\n"
        "\t[P1 + 0] = R4;\n\t[P1 + 4] = R5;\n\t[P1 + 8] = R6;\n\t[P1 + 12] = R7;\n"
        "\tR0 = 0;\n\tL0 = R0;\n\tL2 = R0;\n\tL3 = R0;\n"
        "\tR7 = [SP++];\n\tR6 = [SP++];\n\tR5 = [SP++];\n\tR4 = [SP++];\n"
        "\tRTS;\n"
        "\t.size _stage_split, . - _stage_split\n"
        "\t.text\n");

/* Pass 2: I0 and I1 the taps' words (circular over the line), R4 and R5 their weights, R6 and R7 the weights' steps,
 * P0 writes wet, P2 reads the runs, LC1 counts them. A frame of two taps, a less b, is 5 instructions (6 adding to wet,
 * which I2 reads, circular over the block): each tap's word is one load, its two halves times their weights in the
 * two MACs. After each run, each tap's pointer and weights move and its next word is loaded again. */
#define STAGE_PAIR(NAME, SETUP, ADD, RESET)                                                                            \
    ".section .text." NAME ",\"ax\",@progbits\n"                                                                      \
    "\t.align 4\n"                                                                                                     \
    "\t.type _" NAME ", STT_FUNC\n"                                                                                    \
    "_" NAME ":\n"                                                                                                      \
    "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R6;\n\t[--SP] = R7;\n"                                                \
    "\tP2 = R0;\n"                                                                                                     \
    "\tR0 = [P2 + 28];\n\tB0 = R0;\n\tB1 = R0;\n\tR0 = 8192 (X);\n\tL0 = R0;\n\tL1 = R0;\n"                              \
    "\tR0 = [P2 + 0];\n\tI0 = R0;\n\tR0 = [P2 + 4];\n\tI1 = R0;\n"                                                       \
    "\tR4 = [P2 + 8];\n\tR5 = [P2 + 12];\n\tR6 = [P2 + 16];\n\tR7 = [P2 + 20];\n"                                         \
    "\tP0 = [P2 + 24];\n\tP1 = [P2 + 32];\n" SETUP                                                                     \
    "\tP2 += 36;\n"                                                                                                    \
    "\tMNOP || R0 = [I0 ++] || R1 = [I1 ++];\n"                                                                        \
    "\tLSETUP(3f, 4f) LC1 = P1;\n"                                                                                    \
    "3:\tP1 = [P2 ++];\n"                                                                                              \
    "\tLSETUP(1f, 2f) LC0 = P1;\n"                                                                                    \
    "1:\tA1 = R0.H * R4.H, A0 = R0.L * R4.L || R0 = [I0 ++] || NOP;\n"                                                  \
    "\tA1 -= R1.H * R5.H, A0 -= R1.L * R5.L || R1 = [I1 ++] || NOP;\n"                                                  \
    "\tR2 = (A0 += A1);\n" ADD                                                                                         \
    "\tR4 = R4 +|+ R6 || [P0 ++] = R2 || NOP;\n"                                                                        \
    "2:\tR5 = R5 +|+ R7;\n"                                                                                            \
    "\tR2 = [P2 ++];\n\tM0 = R2;\n\tR2 = [P2 ++];\n\tM1 = R2;\n"                                                         \
    "\tI0 += M0;\n\tI1 += M1;\n"                                                                                       \
    "\tMNOP || R0 = [I0 ++] || R1 = [I1 ++];\n"                                                                        \
    "\tR2 = [P2 ++];\n\tR4 = R4 +|+ R2;\n\tR2 = [P2 ++];\n"                                                               \
    "4:\tR5 = R5 +|+ R2;\n"                                                                                            \
    "\tR0 = 0;\n\tL0 = R0;\n\tL1 = R0;\n" RESET                                                                        \
    "\tR7 = [SP++];\n\tR6 = [SP++];\n\tR5 = [SP++];\n\tR4 = [SP++];\n"                                                \
    "\tRTS;\n"                                                                                                         \
    "\t.size _" NAME ", . - _" NAME "\n"                                                                               \
    "\t.text\n"

__asm__(STAGE_PAIR("stage_pair_set", "", "", ""));
__asm__(STAGE_PAIR("stage_pair_add", "\tR3 = [P2 + 24];\n\tB2 = R3;\n\tI2 = R3;\n\tR3 = 256 (X);\n\tL2 = R3;\n\tR3 = [I2 ++];\n",
                   "\tR2 = R2 + R3 (S) || R3 = [I2 ++] || NOP;\n", "\tL2 = R0;\n"));

/* Pass 3, one frame: 18 instructions. R6 and R7 the side's and Space's gains, R4 and R5 their steps; R0 left, R1 right,
 * R2 the side, R3 v. I0 reads the mix, I2 the side, I3 v (circular over the block, so the loads after the block's last
 * frame read its first); I1 writes the mix, right then left. A frame ends stepping the gains and loading the next. */
__asm__(".section .text.stage_mix,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _stage_mix, STT_FUNC\n"
        "_stage_mix:\n"
        "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R6;\n\t[--SP] = R7;\n"
        "\tP2 = R0;\n"
        "\tR0 = [P2 + 32];\n\tB0 = R0;\n\tR0 = 512 (X);\n\tL0 = R0;\n"
        "\tR0 = [P2 + 36];\n\tB2 = R0;\n\tR0 = [P2 + 40];\n\tB3 = R0;\n\tR0 = 256 (X);\n\tL2 = R0;\n\tL3 = R0;\n"
        "\tR0 = [P2 + 0];\n\tI0 = R0;\n\tR0 += 4;\n\tI1 = R0;\n"
        "\tR0 = [P2 + 4];\n\tI2 = R0;\n"
        "\tR0 = [P2 + 8];\n\tI3 = R0;\n"
        "\tM1 = -4 (X);\n\tM2 = 12 (X);\n"
        "\tP1 = [P2 + 12];\n"
        "\tR6 = [P2 + 16];\n\tR4 = [P2 + 20];\n\tR7 = [P2 + 24];\n\tR5 = [P2 + 28];\n"
        "\tMNOP || R2 = [I2 ++] || R3 = [I3 ++];\n"
        "\tR6 = R6 + R4 (NS) || R0 = [I0 ++] || NOP;\n"
        "\tR7 = R7 + R5 (NS);\n"
        "\tLSETUP(1f, 2f) LC0 = P1;\n"
        "1:\tA1 = R6.H * R2.L (M), A0 = R6.H * R2.H || R1 = [I0 ++] || NOP;\n"
        "\tA1 += R2.H * R6.L (M);\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR2 = (A0 += A1);\n"
        "\tR2 = R2 << 2 (S);\n"
        "\tA1 = R7.H * R3.L (M), A0 = R7.H * R3.H;\n"
        "\tA1 += R3.H * R7.L (M);\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR3 = (A0 += A1);\n"
        "\tR3 = R3 << 3 (S);\n"
        "\tR2 = R2 + R3 (S);\n"             /* d */
        "\tR3 = R0 + R2 (S);\n"
        "\tR3 = R3 - R0 (NS);\n"            /* d, less what saturates the left */
        "\tR2 = R1 - R3 (S);\n"             /* the right output */
        "\tR3 = R1 - R2 (NS) || [I1 ++ M1] = R2 || NOP;\n"
        "\tR0 = R0 + R3 (NS) || R2 = [I2 ++] || NOP;\n"
        "\tR6 = R6 + R4 (NS) || [I1 ++ M2] = R0 || R3 = [I3 ++];\n"
        "2:\tR7 = R7 + R5 (NS) || R0 = [I0 ++] || NOP;\n"
        "\tR0 = 0;\n\tL0 = R0;\n\tL2 = R0;\n\tL3 = R0;\n"
        "\tR7 = [SP++];\n\tR6 = [SP++];\n\tR5 = [SP++];\n\tR4 = [SP++];\n"
        "\tRTS;\n"
        "\t.size _stage_mix, . - _stage_mix\n"
        "\t.text\n");
#else
#define SPLIT split_c
#define PAIR_SET pair_set_c
#define PAIR_ADD pair_add_c
#define MIX mix_c
#endif

/* A tap's read point at the block's first frame: its word j, the fraction f of its delay (Q16: f of the way from word
 * j's high half towards its low half) and f's step per frame (the delay's, 16.16). */
typedef struct Tap {
    uint32_t j;
    int32_t f, d;
} Tap;

/* The frames from now on, rem at most, for which f + i d stays within one frame. */
static int run(int32_t f, int32_t d, int rem)
{
    if ((uint32_t)(f + (rem - 1) * d) < 0x10000u) return rem;
    int k = 1;
    for (int b = 32; b; b >>= 1)
        if (k + b <= rem && (uint32_t)(f + (k + b - 1) * d) < 0x10000u) k += b;
    return k;
}

/* A tap's weights at gain g (Q15): (1 - f) g in the high half, f g in the low; and their steps per frame. */
static int32_t weights(int32_t f, int32_t g)
{
    int32_t lo = (f * g + 0x8000) >> 16;
    return (int32_t)(((uint32_t)(g - lo) << 16) | (uint32_t)lo);
}

static int32_t steps(int32_t d, int32_t g)
{
    int32_t s = (d * g + 0x8000) >> 16;
    return (int32_t)(((uint32_t)-s << 16) | ((uint32_t)s & 0xffffu));
}

/* Where a tap's delay crosses a whole frame: its pointer stays put that frame (a longer delay) or skips a word, its
 * weights move by a whole g. */
static void cross(const Tap *t, int32_t g, int32_t *m, int32_t *w)
{
    if (t->d > 0) {
        *m = -8;
        *w = (int32_t)(((uint32_t)g << 16) | ((uint32_t)-g & 0xffffu));
    } else {
        *m = 0;
        *w = (int32_t)(((uint32_t)-g << 16) | (uint32_t)g);
    }
}

/* Two taps over the block at gain g, a less b, into wet (or added to it): in runs split where a delay crosses a whole
 * frame, three at most (a delay moves less than a frame a block). */
static void chorus(const State *s, const Tap *a, const Tap *b, int32_t g, fract32 *wet, int add)
{
    Pair p;
    p.line = s->pool->line;
    p.a = p.line + a->j;
    p.b = p.line + b->j;
    p.wa = weights(a->f, g);
    p.wb = weights(b->f, g);
    p.sa = steps(a->d, g);
    p.sb = steps(b->d, g);
    p.wet = wet;
    int ka = run(a->f, a->d, OPZ_BLOCK_FRAMES), kb = run(b->f, b->d, OPZ_BLOCK_FRAMES), at = 0, r = 0;
    while (at < OPZ_BLOCK_FRAMES) {
        int next = ka < kb ? ka : kb;
        Run *u = &p.run[r++];
        u->n = next - at;
        u->ma = u->mb = -4;
        u->ga = u->gb = 0;
        if (ka == next && next < OPZ_BLOCK_FRAMES) {
            cross(a, g, &u->ma, &u->ga);
            ka = OPZ_BLOCK_FRAMES;
        }
        if (kb == next && next < OPZ_BLOCK_FRAMES) {
            cross(b, g, &u->mb, &u->gb);
            kb = OPZ_BLOCK_FRAMES;
        }
        at = next;
    }
    p.runs = r;
    if (add)
        PAIR_ADD(&p);
    else
        PAIR_SET(&p);
}

/* Frames i0 .. i0 + n - 1 of P1's ramp, all on one side of the knee: P1 at frame i is a + (i - i0 + 1) step. Below
 * it the side's gain follows P1; above, Space's does. */
static void segment(Mix *m, fract32 *x, const fract32 *side, const fract32 *v, int i0, int n, fract32 a, fract32 step,
                    fract32 widen, fract32 space)
{
    if (n <= 0) return;
    if (a + step < KNEE) {
        m->dgw = opz_mul_q31(widen, step << 1);
        m->gw = opz_mul_q31(widen, (a + step) << 1) - m->dgw;
        m->gs = m->dgs = 0;
    } else {
        m->gw = opz_mul_q31(widen, OPZ_ONE);
        m->dgw = 0;
        m->dgs = opz_mul_q31(space, step << 1);
        m->gs = opz_mul_q31(space, (a + step - KNEE) << 1) - m->dgs;
    }
    m->x = x + 2 * i0;
    m->side = side + i0;
    m->v = v + i0;
    m->n = n;
    MIX(m);
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend; (void)out; (void)gain;
    State *s = state;
    fract32 *x = (fract32 *)in;
    fract32 target = opz_param_q31(params[OPZ_P_P1]);
    fract32 amount = s->amount;
    if (!target && !amount) {
        s->filled = 0;
        s->low[0] = s->low[1] = s->low[2] = s->low[3] = 0;
        return;
    }
    /* Space waits for the line to hold the longest delay (the OS's glide on P1 takes longer to reach the knee). */
    if (s->filled < READY && target > KNEE) target = KNEE;
    fract32 step = (target - amount) / OPZ_BLOCK_FRAMES;
    s->amount = target;

    fract32 crossover = opz_onepole_coef((uint32_t)opz_tweak(OPZ_TWEAK_CROSSOVER) * 97391u);
    /* Width - 1 at a quarter (100-400 %: 0-3), and Space at a quarter too (0-200 %: the chorus comes at half, and
     * pass 3 raises it 8 times), both at full P1's share of them. */
    fract32 widen = (opz_tweak(OPZ_TWEAK_WIDTH) - 100) * (OPZ_ONE / 400);
    fract32 space = opz_tweak(OPZ_TWEAK_SPACE) * (OPZ_ONE / 400);
    int32_t depth = opz_tweak(OPZ_TWEAK_DEPTH) * DEPTH_UNIT;
    fract32 rate = opz_tweak(OPZ_TWEAK_RATE) * (OPZ_ONE / 200);
    if (!s->filled)
        for (int k = 0; k < TAPS; k++) s->delay[k] = CENTRE + opz_mul_q31(depth, opz_sine(s->phase[k]));

    fract32 side[OPZ_BLOCK_FRAMES], wet[OPZ_BLOCK_FRAMES];
    int16_t *line = (int16_t *)s->pool->line;
    uint32_t n0 = s->n;
    Split sp = { x, side, line + ((2u * n0 - 1u) & (2u * LINE - 1u)), s->low, crossover, line };
    SPLIT(&sp);
    s->n = (n0 + OPZ_BLOCK_FRAMES) & (LINE - 1);

    /* The LFOs a block on; each tap's delay ramps there across the block, less than a frame (slower when Depth moves).
     */
    Tap t[TAPS];
    for (int k = 0; k < TAPS; k++) {
        s->phase[k] += (uint32_t)opz_mul_q31((fract32)k_rate[k], rate) << 1;
        int32_t d = (CENTRE + opz_mul_q31(depth, opz_sine(s->phase[k])) - s->delay[k]) >> 6;
        if (d > 1023) d = 1023;
        if (d < -1023) d = -1023;
        t[k].j = (n0 - (uint32_t)(s->delay[k] >> 16) - 1u) & (LINE - 1);
        t[k].f = s->delay[k] & 0xffff;
        t[k].d = d;
        s->delay[k] += d * OPZ_BLOCK_FRAMES;
    }
    if (s->filled >= READY) {
        /* TE's chorus's side, at half: 5/8 (t0 - t2) + 1/2 (t3 - t1). */
        chorus(s, &t[0], &t[2], 0x2800, wet, 0);
        chorus(s, &t[3], &t[1], 0x2000, wet, 1);
    } else {
        opz_clear(wet, sizeof wet);
        s->filled += OPZ_BLOCK_FRAMES;
    }

    /* Pass 3, in two pieces when P1 crosses the knee in this block: n frames on amount's side of it (the most whose P1,
     * amount + n step, stays there), then the rest. */
    int n = OPZ_BLOCK_FRAMES;
    if (step > 0 && amount < KNEE && amount + OPZ_BLOCK_FRAMES * step >= KNEE) {
        n = 0;
        for (int b = 32; b; b >>= 1)
            if (amount + (n + b) * step < KNEE) n += b;
    } else if (step < 0 && amount >= KNEE && amount + OPZ_BLOCK_FRAMES * step < KNEE) {
        n = 0;
        for (int b = 32; b; b >>= 1)
            if (amount + (n + b) * step >= KNEE) n += b;
    }
    Mix m;
    m.base = x;
    m.side0 = side;
    m.v0 = wet;
    segment(&m, x, side, wet, 0, n, amount, step, widen, space);
    segment(&m, x, side, wet, n, OPZ_BLOCK_FRAMES - n, amount + n * step, step, widen, space);
}

OPZ_EXPORTS_FX();
