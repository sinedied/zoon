/*
 * stage — stereo width for the OP-Z's master track, without touching the mix's mono sum. Whatever stage adds goes to
 * the left channel and comes off the right, as a side signal: folded to mono, the output is the mix bit for bit.
 *
 *   P1     width   0 the mix as it is (a bit-exact bypass once settled). First half: the side signal the mix already
 *                  has, above the crossover, rises to `width`: clean and uncoloured, but it only widens what is
 *                  already stereo. Second half: Space, a diffuse copy of the mid signal above the crossover through
 *                  four allpass filters (1 .. 4 ms, 3 .. 11 ms at full `size`, prime lengths: like a small room's early
 *                  reflections), added up to `space`, so even a mono mix opens up: each channel gets a dense, tight
 *                  ripple instead of the regular notches a plain short delay makes; longer, it turns room-like
 *   P2     never read: on master it is the OS's drive, after the engine
 *
 * Below the crossover the widening and Space fade out, 12 dB per octave, so the bass stays centred. A mostly mono mix
 * barely changes over P1's first half: Space is what widens it. A mono speaker or output reveals none of it. A chorus
 * for Space (version 4) was dropped: its 23 ms taps doubled kicks' attacks.
 *
 * A block runs in three passes over its 64 frames, each a Blackfin loop (with a C reference that gives the same bits):
 * 1. the side and the mid above the crossover, into two buffers on the stack;
 * 2. the mid through the four allpass filters, each on a line exactly as long as its delay, in circular addressing;
 * 3. the side signal added to the mix at the gains P1 sets, ramping across the block, limited so that neither channel
 *    saturates. A block where P1 crosses its half runs in two pieces, one on each side.
 *
 * CPU (`opz cycles`, measured on version 6's code): 98 cycles per sample steady, 108 at the worst block (a full-scale
 * input and every tweak value included), 1.1 at P1 0: under TE's chorus's 116. Per block 256 reads and 256 writes to
 * its 8 KB of lines in the pool, about 33 distinct 32-byte lines at Size 35 %, the default (the chorus makes 576
 * accesses to about 45). Its products are 16 x 16 less the low halves', within a unit of the full product: at most
 * -140 dBFS from the first, 32 x 32 version (measured on version 1's code). In the lab, moving `size` restarts the
 * lines: Space drops out for up to 11 ms.
 */
#include "opz_dsp.h"
#include "opz_tweak.h"

#define LINE 512u
#define STAGES 4
#define DIFFUSION 0x4ccccccd /* 0.6 */
#define KNEE 0x40000000      /* half P1 */

typedef struct Pool {
    fract32 line[STAGES][LINE];
} Pool;

typedef struct State {
    Pool *pool;               /* +0 */
    fract32 *at[STAGES];      /* +4: each allpass's read and write point in its line */
    uint32_t bytes[STAGES];   /* +20: each line's length in bytes, its delay x 4 (bytes[0] 0: set them up again) */
    uint32_t stale[STAGES];   /* frames left that read silence: not written since the line started */
    uint32_t size;            /* the Size the lengths are for */
    fract32 amount, low[4];   /* low: the side's two one-pole states, then the mid's */
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "FX state too large");
_Static_assert(sizeof(Pool) <= 16 * 1024, "master effect pool too large");

/* Each allpass's delay at full Size, in frames (2.9, 4.8, 7.2 and 11 ms): primes, so their echoes never line up. */
static const uint32_t k_delay[STAGES] = { 127u, 211u, 317u, 487u };

/* Pass 1's arguments. */
typedef struct Split {
    const fract32 *x; /* +0: the mix, interleaved */
    fract32 *side;    /* +4 */
    fract32 *v;       /* +8 */
    fract32 *low;     /* +12 */
    fract32 a;        /* +16: the crossover's one-pole coefficient */
} Split;

/* Pass 3's arguments: n frames from x, side and v, the gains stepped before each frame. */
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
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, x += 2) {
        fract32 l = x[0] >> 1, r = x[1] >> 1;
        sp->side[i] = high(high(l - r, &low[0], a), &low[1], a);
        /* The diffuser runs at an eighth, for headroom. */
        sp->v[i] = high(high(l + r, &low[2], a), &low[3], a) >> 3;
    }
}

/* The allpass filters over the block, in place: w = in + g w[n - D], out = w[n - D] - g w, each on a line exactly D
 * long. */
static void diffuse_c(State *s, fract32 *v)
{
    for (int k = 0; k < STAGES; k++) {
        fract32 *line = s->pool->line[k], *end = line + s->bytes[k] / 4u, *p = s->at[k];
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
            fract32 old = *p;
            fract32 w = opz_add_q31(v[i], mul32(DIFFUSION, old));
            *p = w;
            v[i] = opz_sub_q31(old, mul32(DIFFUSION, w));
            if (++p == end) p = line;
        }
        s->at[k] = p;
    }
}

static void mix_c(const Mix *m)
{
    fract32 *x = m->x, gw = m->gw, gs = m->gs;
    for (int i = 0; i < m->n; i++, x += 2) {
        gw += m->dgw;
        gs += m->dgs;
        fract32 d = opz_add_q31(opz_shl_q31(mul32(gw, m->side[i]), 2), opz_shl_q31(mul32(gs, m->v[i]), 5));
        /* Limit d so neither channel saturates (d less what saturates the left, then less what saturates the right):
         * then L + R is exactly what came in. */
        fract32 l = x[0], r = x[1];
        fract32 right = opz_sub_q31(r, opz_add_q31(l, d) - l);
        x[0] = l + (r - right);
        x[1] = right;
    }
}

#if defined(__bfin__) && !defined(STAGE_NO_ASM)
_Static_assert(__builtin_offsetof(State, at) == 4 && __builtin_offsetof(State, bytes) == 20, "stage_diffuse's offsets");
_Static_assert(__builtin_offsetof(Mix, base) == 32, "stage_mix's offsets");
void stage_split(const Split *sp);
void stage_diffuse(State *s, fract32 *v);
void stage_mix(const Mix *m);
#define SPLIT stage_split
#define DIFFUSE stage_diffuse
#define MIX stage_mix

/* r = a x r0 (mul32): R3 holds a. */
#define STAGE_MUL(R0)                                                                                                  \
    "\tA1 += " R0 ".H * R3.L (M);\n"                                                                                   \
    "\tA1 = A1 >>> 15;\n"                                                                                              \
    "\t" R0 " = (A0 += A1);\n"

/* Pass 1, one frame: 32 instructions. R3 a, R4-R7 the side's and mid's one-pole states; I0 and I3 read the left and
 * right inputs (circular over the block, so the loads of the frame after the last read the first), I1 writes the side,
 * I2 v. Rotated: a frame starts with its second instruction and ends with the next one's first, which stores this
 * frame's v. */
__asm__(".section .text.stage_split,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _stage_split, STT_FUNC\n"
        "_stage_split:\n"
        "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R6;\n\t[--SP] = R7;\n"
        "\tP0 = R0;\n"
        "\tR0 = [P0 + 0];\n\tI0 = R0;\n\tB0 = R0;\n\tB3 = R0;\n\tR0 += 4;\n\tI3 = R0;\n"
        "\tR0 = 512 (X);\n\tL0 = R0;\n\tL3 = R0;\n"
        "\tR0 = [P0 + 4];\n\tI1 = R0;\n"
        "\tR0 = [P0 + 8];\n\tI2 = R0;\n"
        "\tP1 = [P0 + 12];\n"
        "\tR3 = [P0 + 16];\n"
        "\tR4 = [P1 + 0];\n\tR5 = [P1 + 4];\n\tR6 = [P1 + 8];\n\tR7 = [P1 + 12];\n"
        "\tM0 = 8 (X);\n"
        "\tMNOP || R0 = [I0 ++ M0] || R1 = [I3 ++ M0];\n"
        "\tR0 = R0 >>> 1;\n"
        "\tP2 = 64 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        "1:\tR1 = R1 >>> 1;\n"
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
        "\tR2 = R2 - R7 (S);\n"
        "\tR2 = R2 >>> 3 || R0 = [I0 ++ M0] || NOP;\n"
        "2:\tR0 = R0 >>> 1 || [I2 ++] = R2 || NOP;\n"
        "\t[P1 + 0] = R4;\n\t[P1 + 4] = R5;\n\t[P1 + 8] = R6;\n\t[P1 + 12] = R7;\n"
        "\tR0 = 0;\n\tL0 = R0;\n\tL3 = R0;\n"
        "\tR7 = [SP++];\n\tR6 = [SP++];\n\tR5 = [SP++];\n\tR4 = [SP++];\n"
        "\tRTS;\n"
        "\t.size _stage_split, . - _stage_split\n"
        "\t.text\n");

/* One allpass of pass 2: 10 instructions. R1 its input, then its output; OLD the line's value D frames back; R7 g.
 * Its line is written at the sixth, and its next frame's old value loaded (NEXT) in the first of the following stage. */
#define STAGE_ALLPASS(OLD, I, NEXT)                                                                                    \
    "\tA1 += " OLD ".H * R7.L (M)" NEXT ";\n"                                                                          \
    "\tA1 = A1 >>> 15;\n"                                                                                              \
    "\tR2 = (A0 += A1);\n"                                                                                             \
    "\tR2 = R1 + R2 (S);\n"                                                                                            \
    "\tA1 = R7.H * R2.L (M), A0 = R7.H * R2.H || [" I " ++] = R2 || NOP;\n"                                         \
    "\tA1 += R2.H * R7.L (M);\n"                                                                                       \
    "\tA1 = A1 >>> 15;\n"                                                                                              \
    "\tR3 = (A0 += A1);\n"                                                                                             \
    "\tR1 = " OLD " - R3 (S);\n"

/* Pass 2, one frame: 40 instructions. Lines in I0-I3 (circular, B their start, L their length), their old values in
 * R0, R4, R5, R6; P0 reads v, P1 writes it back. Rotated: a frame starts with its second instruction and ends with the
 * next one's first, which stores this frame's output and loads the last line's old value. */
__asm__(".section .text.stage_diffuse,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _stage_diffuse, STT_FUNC\n"
        "_stage_diffuse:\n"
        "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R6;\n\t[--SP] = R7;\n\t[--SP] = P3;\n"
        "\tP2 = R0;\n"
        "\tP0 = R1;\n\tP1 = R1;\n"
        "\tR2 = [P2 + 0];\n" /* the pool */
        "\tR1 = 2048 (X);\n"
        "\tB0 = R2;\n\tR0 = [P2 + 4];\n\tI0 = R0;\n\tR0 = [P2 + 20];\n\tL0 = R0;\n\tR2 = R2 + R1;\n"
        "\tB1 = R2;\n\tR0 = [P2 + 8];\n\tI1 = R0;\n\tR0 = [P2 + 24];\n\tL1 = R0;\n\tR2 = R2 + R1;\n"
        "\tB2 = R2;\n\tR0 = [P2 + 12];\n\tI2 = R0;\n\tR0 = [P2 + 28];\n\tL2 = R0;\n\tR2 = R2 + R1;\n"
        "\tB3 = R2;\n\tR0 = [P2 + 16];\n\tI3 = R0;\n\tR0 = [P2 + 32];\n\tL3 = R0;\n"
        "\tR7.H = 0x4ccc;\n\tR7.L = 0xcccd;\n"
        "\tMNOP || R0 = [I0] || R4 = [I1];\n"
        "\tR5 = [I2];\n"
        "\tA1 = R7.H * R0.L (M), A0 = R7.H * R0.H || R6 = [I3] || NOP;\n"
        "\tP3 = 64 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P3;\n"
        "1:\tA1 += R0.H * R7.L (M) || R1 = [P0 ++] || NOP;\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR2 = (A0 += A1);\n"
        "\tR2 = R1 + R2 (S);\n"
        "\tA1 = R7.H * R2.L (M), A0 = R7.H * R2.H || [I0 ++] = R2 || NOP;\n"
        "\tA1 += R2.H * R7.L (M);\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR3 = (A0 += A1);\n"
        "\tR1 = R0 - R3 (S);\n"
        "\tA1 = R7.H * R4.L (M), A0 = R7.H * R4.H || R0 = [I0] || NOP;\n"
        STAGE_ALLPASS("R4", "I1", "")
        "\tA1 = R7.H * R5.L (M), A0 = R7.H * R5.H || R4 = [I1] || NOP;\n"
        STAGE_ALLPASS("R5", "I2", "")
        "\tA1 = R7.H * R6.L (M), A0 = R7.H * R6.H || R5 = [I2] || NOP;\n"
        STAGE_ALLPASS("R6", "I3", "")
        "2:\tA1 = R7.H * R0.L (M), A0 = R7.H * R0.H || [P1 ++] = R1 || R6 = [I3];\n"
        "\tR0 = I0;\n\t[P2 + 4] = R0;\n\tR0 = I1;\n\t[P2 + 8] = R0;\n"
        "\tR0 = I2;\n\t[P2 + 12] = R0;\n\tR0 = I3;\n\t[P2 + 16] = R0;\n"
        "\tR0 = 0;\n\tL0 = R0;\n\tL1 = R0;\n\tL2 = R0;\n\tL3 = R0;\n"
        "\tP3 = [SP++];\n\tR7 = [SP++];\n\tR6 = [SP++];\n\tR5 = [SP++];\n\tR4 = [SP++];\n"
        "\tRTS;\n"
        "\t.size _stage_diffuse, . - _stage_diffuse\n"
        "\t.text\n");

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
        "\tR3 = R3 << 5 (S);\n"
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
#define DIFFUSE diffuse_c
#define MIX mix_c
#endif

/* After the loops that store to the pool (the stale lines' clear and the allpass filters' line writes, in external
 * memory) and before returning to the OS: CSYNC. A BF707 core can hang when an interrupt returns into a hardware loop
 * storing to external memory, a CSYNC after it cures that, a NOP doesn't (dev/docs/engines.md rule 12). The same bits.
 */
static inline void drain(void)
{
#if defined(__bfin__)
    __asm__ volatile("CSYNC;" ::: "memory");
#endif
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
    fract32 amount = s->amount, step = (target - amount) / OPZ_BLOCK_FRAMES;
    if (!target && !amount) {
        s->bytes[0] = 0;
        s->low[0] = s->low[1] = s->low[2] = s->low[3] = 0;
        return;
    }
    s->amount = target;

    fract32 crossover = opz_onepole_coef((uint32_t)opz_tweak(OPZ_TWEAK_CROSSOVER) * 97391u);
    /* Width - 1 at a quarter (100-400 %: 0-3), and Space at a quarter (0-400 %: pass 3 raises it 32 times, the 8 the
     * diffuser ran under included), both at full P1's share of them. */
    fract32 widen = (opz_tweak(OPZ_TWEAK_WIDTH) - 100) * (OPZ_ONE / 400);
    fract32 space = opz_tweak(OPZ_TWEAK_SPACE) * (OPZ_ONE / 400);
    uint32_t size = (uint32_t)opz_tweak(OPZ_TWEAK_SIZE);
    if (!s->bytes[0] || size != s->size) {
        /* Started (or Size moved): lines of the new lengths, silent until they have gone round once. */
        s->size = size;
        for (int k = 0; k < STAGES; k++) {
            uint32_t d = (k_delay[k] * size + 50u) / 100u;
            s->stale[k] = d;
            s->bytes[k] = d * 4u;
            s->at[k] = s->pool->line[k];
        }
    }

    fract32 side[OPZ_BLOCK_FRAMES], v[OPZ_BLOCK_FRAMES];
    Split sp = { x, side, v, s->low, crossover };
    SPLIT(&sp);

    /* Lines read as silence until written: clear what this block reads of a line that hasn't gone round once since it
     * started (it starts at 0 and is at least that long: no wrap). */
    for (int k = 0; k < STAGES; k++) {
        if (!s->stale[k]) continue;
        uint32_t n = s->stale[k] < OPZ_BLOCK_FRAMES ? s->stale[k] : OPZ_BLOCK_FRAMES;
        s->stale[k] -= n;
        fract32 *p = s->at[k];
        for (uint32_t i = 0; i < n; i++) p[i] = 0;
    }
    DIFFUSE(s, v);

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
    m.v0 = v;
    segment(&m, x, side, v, 0, n, amount, step, widen, space);
    segment(&m, x, side, v, n, OPZ_BLOCK_FRAMES - n, amount + n * step, step, widen, space);
    drain();
}

OPZ_EXPORTS_FX();
