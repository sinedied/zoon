#include "opz_dsp.h"
#include "opz_tweak.h"

/*
 * A worn record on the whole mix. Wear (P1): its first half compresses and darkens the mix; its third quarter adds
 * wow and flutter (the turntable's speed drift); its last quarter adds surface crackle while the sequencer plays.
 *
 * A block runs in passes, each a Blackfin loop with a C reference that renders the same bits:
 * 1. the record: the mix into the delay line, read back at wow and flutter's delay, through the tone filter (one loop
 *    per kind of read: none, within the last frame, from the line, held while the line fills);
 * 2. the auto makeup's loudness detector;
 * 3. the crackle: its pops and grit through a pickup response;
 * 4. the mix out: the record at the compressor's gain and the makeup, plus the crackle.
 */

#define RING 256u
#define UNITY 0x10000000  /* an auto makeup of 1, stored at an eighth */
#define GATE 2048         /* the detector's energy for about -54 dBFS: quieter holds the auto makeup */
#define C_TONE 0x46e2e4af /* the tone's one-pole, 6 kHz */
#define T_TONE 0x391d1b50 /* 1 - C_TONE */
#define DET_HP2 921       /* the detector's 100 Hz high-pass's one-pole over two frames (Q15) */
#define DET_SHELF 6308    /* its shelf's one-pole, about 1.5 kHz */
#define DET_GAIN 15479    /* its +4 dB above it (0.584), times 1 - the shelf's one-pole */
#define LCG_A 1664525u    /* opz_noise's */
#define LCG_C 1013904223u

typedef struct State {
    int32_t *line; /* per frame, both channels' top halves (R << 16 | L), RING frames, then the same again */
    uint32_t write, filled, wow, flutter, events, rng;
    fract32 envelope, gain, low[2];
    fract32 tone, wow_depth, flutter_depth, crackle, worn;
    fract32 pop, decay, surface, rumble;
    int32_t det_low[2];       /* the detector's high-pass (its low-pass, 16.16): the dry mix, the record */
    int32_t det_shelf;        /* its shelf's low-pass, 16 bits each: the record in the top half */
    int32_t dry_avg, wet_avg; /* their mean energy a block, smoothed over ~0.37 s */
    fract32 makeup, goal;     /* the auto makeup now and at the end of this block */
    uint32_t delay;           /* wow and flutter's delay at the block's last frame, Q16 frames, even */
    int32_t wear;             /* the Wear the three values below are for, -1 none */
    fract32 character, warp, worn_to;
    uint8_t active;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "FX state too large");

static const ModuleCallbackInterface *s_cb;

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = (2 * RING + OPZ_BLOCK_FRAMES + 1) * sizeof(int32_t); /* the line, then the crackle's block */
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->line = mem;
    s->events = 0x60b1ed29u;
    s->rng = 0xa39e27c5u;
    s->gain = 0x40000000;
    s->makeup = s->goal = UNITY;
    s->wear = -1;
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

static inline int32_t pack(int32_t h, int32_t l)
{
    return (int32_t)(((uint32_t)h << 16) | ((uint32_t)l & 0xffffu));
}

static inline int32_t sat16(int32_t v)
{
    return v > 32767 ? 32767 : v < -32768 ? -32768 : v;
}

/* k x e (Q31) from three 16 x 16 products, the low halves halved: within 2 LSB. k >= 0. 5 instructions for two. */
static inline fract32 mulk(fract32 k, fract32 e)
{
    int32_t kh = k >> 16, eh = e >> 16;
    int32_t a = kh * (int32_t)(((uint32_t)e & 0xffffu) >> 1) + eh * (int32_t)(((uint32_t)k & 0xffffu) >> 1);
    return opz_add_q31(a >> 14, 2 * kh * eh);
}

/* x x x (Q31) from three 16 x 16 products: within a unit of the full product. x >= 0. */
static inline fract32 square(fract32 x)
{
    int32_t h = x >> 16;
    return opz_add_q31((int32_t)((2u * (uint32_t)h * ((uint32_t)x & 0xffffu)) >> 15), 2 * h * h);
}

/* Each 16-bit half of a and b, an operation on them, saturated. */
#define LANES(a, b, op) pack(sat16((int32_t)((a) >> 16) op (int32_t)((b) >> 16)), sat16((int16_t)(a) op (int16_t)(b)))

static inline int32_t lanes_mul(int32_t a, int32_t c) /* each half x c (Q15), truncated */
{
    return pack(((a >> 16) * c) >> 15, ((int16_t)a * c) >> 15);
}

/* ---- pass 1: the record ------------------------------------------------------------------------------------- */

/* The kinds of read: within the last frame, from the line, held while the line fills, at no delay (a start's first
 * frame: none written before). AGE0 and START share a loop (the delay 0 for START), NORMAL and CLAMP another (the read
 * point still for CLAMP). */
enum { AGE0, NORMAL, CLAMP, START };

typedef struct Run {
    int32_t line;      /* 0: AGE0, START; 1: NORMAL, CLAMP */
    int32_t n;         /* frames */
    uint32_t at, step; /* AGE0 the delay (Q16 frames, even), NORMAL the read point (Q16 frames), one step early; its step */
} Run;

typedef struct Record {
    const fract32 *x; /* +0: the mix */
    fract32 *out;     /* +4: per frame, the record (left, right) */
    int32_t *line;    /* +8 */
    int32_t w;        /* +12: the block's first frame's slot */
    fract32 low[2];   /* +16: the tone's one-poles */
    uint32_t step;    /* +24: the run's step (I1 reads step, kx, dt, c) */
    uint32_t kx;      /* +28: 0x8000 (top half), EXTRACT's field for the read point's frame (bottom half) */
    fract32 dt;       /* +32: the tone's step */
    int32_t c;        /* +36: C_TONE, its low half halved */
    fract32 t;        /* +40: the tone's blend x (1 - C), one step early */
    const Run *runs;  /* +44 */
    int32_t nruns;    /* +48 */
    int32_t prev;     /* +52: AGE0: the frame before */
    fract32 peak;     /* +56: out, the block's peak: its largest |top half| (in the top half) */
} Record;

/* The tone (a one-pole low-pass blended in, as h - t (h - low), t = blend x (1 - C)) and the record out. */
static inline void tone(Record *p, fract32 *out, fract32 hl, fract32 hr, fract32 t)
{
    fract32 el = opz_sub_q31(hl, p->low[0]), er = opz_sub_q31(hr, p->low[1]);
    out[0] = opz_sub_q31(hl, mulk(t, el));
    out[1] = opz_sub_q31(hr, mulk(t, er));
    p->low[0] = opz_add_q31(p->low[0], mulk(C_TONE, el));
    p->low[1] = opz_add_q31(p->low[1], mulk(C_TONE, er));
}

/* Each frame into the line, the frame read back (by run), through the tone. */
static void record_c(Record *p)
{
    const fract32 *x = p->x;
    fract32 *out = p->out;
    int32_t *line = p->line, w = p->w;
    for (const Run *run = p->runs; run < p->runs + p->nruns; run++) {
        uint32_t at = run->at;
        p->prev = line[(w - 1) & (int32_t)(RING - 1u)];
        for (int i = 0; i < run->n; i++, x += 2, out += 2) {
            int32_t word = pack(x[1] >> 16, x[0] >> 16);
            line[w] = line[w + (int32_t)RING] = word;
            w = (w + 1) & (int32_t)(RING - 1u);
            at += run->step;
            p->t += p->dt;
            fract32 h[2];
            for (int ch = 0; ch < 2; ch++) {
                if (!run->line) {
                    /* The mix (in 32 bits) towards the frame before by the delay, f = delay / 2: the mix x (32768 - f)
                     * / 65536 (its top half now, then its low half) + before x f. */
                    int32_t f = (int32_t)((at & 0xffffu) >> 1), before = ch ? p->prev >> 16 : (int16_t)p->prev;
                    int32_t now = ch ? word >> 16 : (int16_t)word;
                    uint32_t low = (uint32_t)x[ch] & 0xffffu;
                    h[ch] = (int32_t)((low * (uint32_t)(32768 - f)) >> 16) + now * (32768 - f) + before * f;
                } else {
                    /* Frame k and the one after, at the weight v / 32768 of the later. */
                    const int32_t *k = line + ((at >> 16) & (RING - 1u));
                    int32_t v = (int32_t)((at & 0xffffu) >> 1);
                    int32_t f0 = ch ? k[0] >> 16 : (int16_t)k[0], f1 = ch ? k[1] >> 16 : (int16_t)k[1];
                    h[ch] = f0 * (32768 - v) + f1 * v;
                }
            }
            p->prev = word;
            tone(p, out, h[0], h[1], p->t);
        }
    }
    int32_t peak = 0;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        int32_t word = line[(p->w + i) & (int32_t)(RING - 1u)];
        for (int ch = 0; ch < 2; ch++) {
            int32_t v = ch ? word >> 16 : (int16_t)word;
            v = v < 0 ? (v == -32768 ? 32767 : -v) : v;
            if (v > peak) peak = v;
        }
    }
    p->peak = peak << 16;
}

#define RECORD record_c

/* The first frame where a + i b (a line over the block) changes sign (between > 0 and <= 0), or the block's end. */
__attribute__((noinline)) static int flip(int32_t a, int32_t b)
{
    int up = a > 0;
    if (up == (a + (OPZ_BLOCK_FRAMES - 1) * b > 0)) return OPZ_BLOCK_FRAMES;
    /* The first frame past a / |b| (up: at or past it), a quotient under 64: six steps of a division. */
    uint32_t n = up ? (uint32_t)a - 1u : (uint32_t)-a, d = up ? (uint32_t)-b : (uint32_t)b;
    int q = 1;
    for (int k = 5; k >= 0; k--) {
        uint32_t t = d << k, under = (uint32_t)((int32_t)(n - t) >> 31); /* all ones when n < t */
        n -= t & ~under;
        q += (1 << k) & (int)~under;
    }
    return q;
}

/* ---- pass 2: the loudness detector ---------------------------------------------------------------------------- */

typedef struct Detect {
    const int32_t *line; /* +0: the dry mix's top halves */
    const fract32 *rec;  /* +4: the record */
    int32_t at;          /* +8: the block's first frame's place in the line, in bytes */
    int32_t k[3];        /* +12: the high-pass's one-pole over two frames, (gain, shelf) twice, Q15 */
    int32_t low[2];      /* +24: the high-pass's low-pass (16.16): the dry mix, the record */
    int32_t shelf;       /* +32: the shelf's low-pass (16 bits each, the record in the top half) */
    int32_t dry, wet;    /* +36: out, the block's mean energies */
    int32_t n;           /* +44: frames, even */
} Detect;

/* The loudness of the dry mix and of the record: their mid signal (/ 4, 16 bits) through a rough K-weighting (a
 * 100 Hz high-pass, its low-pass at 16.16 bits moving every other frame, then a +4 dB shelf above 1.5 kHz in 16),
 * squared. */
static void detect_c(Detect *p)
{
    int32_t lo_d = p->low[0], lo_w = p->low[1], shelf = p->shelf;
    int32_t a = p->k[0] & 0xffff, c = p->k[1] & 0xffff, g = p->k[1] >> 16;
    int64_t ed = 0, ew = 0;
    for (int i = 0; i < p->n; i++) {
        int32_t d = p->line[((p->at >> 2) + i) & (int32_t)(RING - 1u)];
        int32_t t = pack(p->rec[2 * i] >> 16, d), u = pack(p->rec[2 * i + 1] >> 16, d >> 16);
        int32_t m = pack(((t >> 16) + (u >> 16)) >> 2, ((int16_t)t + (int16_t)u) >> 2);
        int32_t hp = LANES(m, pack(lo_w >> 16, lo_d >> 16), -);
        if (!(i & 1)) {
            lo_w = opz_add_q31(lo_w, 2 * (hp >> 16) * a);
            lo_d = opz_add_q31(lo_d, 2 * (int16_t)hp * a);
        }
        int32_t d2 = LANES(hp, shelf, -);
        shelf = LANES(shelf, lanes_mul(d2, c), +);
        int32_t v = LANES(hp, lanes_mul(d2, g), +);
        ew += (v >> 16) * (v >> 16);
        ed += (int16_t)v * (int16_t)v;
    }
    p->low[0] = lo_d;
    p->low[1] = lo_w;
    p->shelf = shelf;
    p->dry = opz_sat32(ed >> 5);
    p->wet = opz_sat32(ew >> 5);
}

#define DETECT detect_c

/* ---- pass 3: the crackle ------------------------------------------------------------------------------------------ */

typedef struct Pops {
    fract32 *out;       /* +0: per frame, the crackle (one ahead: out[-1] is written first) */
    uint32_t lcg[2];    /* +4: opz_noise's */
    uint32_t dthr;      /* +12: the dust events' threshold's step */
    int32_t k;          /* +16: the pickup's one-poles, Q15: rumble (top half), body */
    fract32 decay;      /* +20: the pop's decay a frame (its bottom half 0) */
    fract32 pop;        /* +24 */
    uint32_t events;    /* +28 */
    uint32_t rng;       /* +32 */
    fract32 surface;    /* +36 */
    fract32 rumble;     /* +40 */
    uint32_t thr;       /* +44: the threshold (x 2), one step early: an event a frame when the events' value is under */
    fract32 c, dc, ddc; /* +48: the crackle's level, one step early, its steps */
    int32_t n;          /* +60: frames */
    int32_t ev[3];      /* +64: a dust event's smallest pop, its decay's least, EXTRACT's field for its decay */
} Pops;

/* A dust event: more small ticks than loud pops; each has its own polarity and decay. Rare. */
static void dust_event(Pops *p)
{
    p->rng = p->rng * LCG_A + LCG_C;
    uint32_t shape = p->rng;
    fract32 strength = 0x01800000 + (square((fract32)(shape >> 1)) >> 2);
    if (strength > opz_abs_q31(p->pop)) {
        p->pop = shape & 1u ? strength : -strength;
        p->decay = 0x76800000 + (fract32)(((shape >> 8) & 63u) << 21);
    }
}

/* Each frame: the pop decays, a dust event may start one; the pop and its grit through a band-limited pickup response
 * (not a raw digital impulse), at the crackle's level. */
static void pops_c(Pops *p)
{
    for (int i = 0; i < p->n; i++) {
        p->pop = opz_mul_q31(p->pop, p->decay);
        p->events = p->events * LCG_A + LCG_C;
        p->thr += p->dthr;
        if (p->events < p->thr) dust_event(p);
        p->rng = p->rng * LCG_A + LCG_C;
        fract32 grit = (2 * (opz_abs_q31(p->pop) >> 16) * ((int32_t)p->rng >> 16)) >> 2;
        fract32 d = opz_sub_q31(p->pop + grit, p->surface);
        p->surface = opz_add_q31(p->surface, 2 * (d >> 16) * (p->k & 0xffff));
        d = opz_sub_q31(p->surface, p->rumble);
        p->rumble = opz_add_q31(p->rumble, 2 * (d >> 16) * (p->k >> 16));
        fract32 pickup = p->surface - p->rumble;
        p->c += p->dc;
        p->dc += p->ddc;
        p->out[i] = 2 * (p->c >> 16) * (pickup >> 16);
    }
}

#define POPS pops_c

/* ---- pass 4: the output -------------------------------------------------------------------------------------- */

typedef struct Output {
    fract32 *x;          /* +0: out, the mix */
    const fract32 *rec;  /* +4 */
    const fract32 *dust; /* +8: 0, no crackle */
    fract32 g, dg, ddg;  /* +12: the record's gain (the compressor's x the makeup, / 32), one step early, its steps */
} Output;

/* The record at its gain, plus the crackle, a little lower on the right. */
static void output_c(const Output *p)
{
    fract32 *x = p->x, g = p->g, dg = p->dg;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, x += 2) {
        g += dg;
        dg += p->ddg;
        fract32 l = opz_shl_q31(mulk(g, p->rec[2 * i]), 5), r = opz_shl_q31(mulk(g, p->rec[2 * i + 1]), 5);
        if (p->dust) {
            fract32 dust = p->dust[i];
            l = opz_add_q31(l, dust);
            r = opz_add_q31(r, dust - (dust >> 2));
        }
        x[0] = l;
        x[1] = r;
    }
}

#define OUTPUT output_c

#if defined(__bfin__) && !defined(VINYL_NO_ASM)
_Static_assert(__builtin_offsetof(Record, peak) == 56 && __builtin_offsetof(Detect, n) == 44 &&
                   __builtin_offsetof(Pops, ev) == 64 && __builtin_offsetof(Output, ddg) == 20,
               "offsets");
void vinyl_record(Record *p);
void vinyl_detect(Detect *p);
void vinyl_pops(Pops *p);
void vinyl_output(const Output *p);
#undef RECORD
#undef DETECT
#undef POPS
#undef OUTPUT
#define RECORD vinyl_record
#define DETECT vinyl_detect
#define POPS vinyl_pops
#define OUTPUT vinyl_output

#define VI_FN(NAME) ".section .text." NAME ",\"ax\",@progbits\n\t.align 4\n\t.type _" NAME ", STT_FUNC\n_" NAME ":\n"
#define VI_END(NAME) "\t.size _" NAME ", . - _" NAME "\n\t.text\n"

/* Pass 1's tone, a frame's last 20 instructions: R0, R1 the frame read (left, right); R5 the left one-pole, LR the right
 * one; R6 the blend. The record out through P4, the one-poles stored at P2 + 16 (the right one by the next frame's
 * first instruction, from R3); the next frame's mix loaded into R5 (left) and R4. CL loads C_TONE. */
#define VI_TONE(X1, LR, CL, END)                                                                                      \
    "\tR5 = R0 - R5 (S)" X1 ";\n"                                                                                     \
    "\tR2 = R1 - " LR " (S);\n"                                                                                       \
    "\tR4 = PACK (R2.H, R5.H);\n"                                                                                     \
    "\tR5 = PACK (R2.L, R5.L);\n"                                                                                     \
    "\tR5 = R5 >> 1 (V);\n"                                                                                           \
    "\tR2.L = R6.L >> 1;\n"                                                                                           \
    "\tA1 = R6.H * R5.H, A0 = R6.H * R5.L (IS);\n"                                                                    \
    "\tA1 += R4.H * R2.L, A0 += R4.L * R2.L (IS);\n"                                                                  \
    "\tA1 = A1 >>> 14;\n"                                                                                             \
    "\tA0 = A0 >>> 14;\n"                                                                                             \
    "\tR3 = (A1 += R6.H * R4.H), R2 = (A0 += R6.H * R4.L);\n"                                                         \
    "\tR2 = R0 - R2 (S);\n"                                                                                           \
    "\tR3 = R1 - R3 (S) || [P4 ++] = R2 || R0 = " CL ";\n"                                                            \
    "\tA1 = R0.H * R5.H, A0 = R0.H * R5.L (IS) || [P4 ++] = R3 || NOP;\n"                                             \
    "\tA1 += R4.H * R0.L, A0 += R4.L * R0.L (IS) || R2 = [P2 + 16] || R5 = [I0 ++];\n"                                \
    "\tA1 = A1 >>> 14 || R3 = [P2 + 20] || NOP;\n"                                                                    \
    "\tA0 = A0 >>> 14;\n"                                                                                             \
    "\tR1 = (A1 += R0.H * R4.H), R0 = (A0 += R0.H * R4.L);\n"                                                         \
    "\tR2 = R2 + R0 (S) || R4 = [I0 ++] || NOP;\n" END ":\tR3 = R3 + R1 (S) || [P2 + 16] = R2 || NOP;\n"

/* Pass 1, its runs (Record's runs) in turn. A frame starts with the mix in R5 (left) and R4, packed into the line
 * through I2 and I3 (its copy, RING frames on). R7 the delay or the read point, R6 the blend; I1 reads Record's step,
 * kx, dt, c (circular); P3 the runs. */
__asm__(VI_FN("vinyl_record")
        "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R6;\n\t[--SP] = R7;\n\t[--SP] = P3;\n\t[--SP] = P4;\n\t[--SP] = P5;\n"
        "\tP2 = R0;\n"
        "\tR0 = [P2 + 0];\n\tB0 = R0;\n\tI0 = R0;\n\tR0 = 512 (X);\n\tL0 = R0;\n"
        "\tP4 = [P2 + 4];\n\tP5 = [P2 + 8];\n"
        "\tR0 = P5;\n\tB2 = R0;\n\tR2 = 1024 (X);\n\tL2 = R2;\n\tL3 = R2;\n\tR2 = R0 + R2;\n\tB3 = R2;\n"
        "\tR3 = [P2 + 12];\n\tR3 <<= 2;\n\tR0 = R0 + R3;\n\tI2 = R0;\n\tR2 = R2 + R3;\n\tI3 = R2;\n"
        "\tR0 = P2;\n\tR0 += 24;\n\tB1 = R0;\n\tR0 = 16 (X);\n\tL1 = R0;\n"
        "\tR6 = [P2 + 40];\n\tR3 = [P2 + 20];\n"
        "\tR5 = [I0 ++];\n\tR4 = [I0 ++];\n"
        "\tP3 = [P2 + 44];\n"
        "1:\tR7 = [P3 + 8];\n"
        "\tR0 = [P3 + 12];\n\t[P2 + 24] = R0;\n"
        "\tI1 = B1;\n"
        "\tP1 = [P3 + 4];\n"
        "\tR0 = [P3 + 0];\n"
        "\tP3 += 16;\n"
        "\tCC = R0 == 0;\n\tIF CC JUMP 3f;\n"
        /* NORMAL, CLAMP: frame k (EXTRACT) and the one after, at the weight v (the read point's fraction / 2) of the
         * later */
        "\tLSETUP(4f, 2f) LC0 = P1;\n"
        "4:\tR2 = PACK (R4.H, R5.H) || [P2 + 20] = R3 || R0 = [I1 ++];\n"
        "\tR7 = R7 + R0 (NS) || [I2 ++] = R2 || R3 = [I1 ++];\n"
        "\tR1 = EXTRACT (R7, R3.L) (Z) || [I3 ++] = R2 || R0 = [I1 ++];\n"
        "\tP1 = R1;\n"
        "\tP0 = P5 + (P1 << 2);\n"
        "\tR6 = R6 + R0 (NS) || R4 = [P0 ++] || NOP;\n"
        "\tR2.L = R7.L >> 1 || R5 = [P0] || NOP;\n"
        "\tA1 = R5.H * R2.L, A0 = R5.L * R2.L (IS);\n"
        "\tA1 -= R4.H * R2.L, A0 -= R4.L * R2.L (IS) || R5 = [P2 + 16] || NOP;\n"
        "\tR1 = (A1 -= R4.H * R3.H), R0 = (A0 -= R4.L * R3.H) (IS) || R2 = [P2 + 20] || NOP;\n"
        VI_TONE("", "R2", "[I1 ++]", "2")
        "7:\tR0 = [P2 + 48];\n\tR0 += -1;\n\t[P2 + 48] = R0;\n\tCC = R0 == 0;\n\tIF !CC JUMP 1b;\n"
        "\t[P2 + 20] = R3;\n\t[P2 + 40] = R6;\n"
        /* the block's peak: the largest |top half| of its frames in the line, two at a time */
        "\tR0 = P5;\n\tB0 = R0;\n\tR1 = [P2 + 12];\n\tR1 <<= 2;\n\tR0 = R0 + R1;\n\tI0 = R0;\n\tR0 = 1024 (X);\n\tL0 = R0;\n"
        "\tR2 = 0;\n\tR0 = [I0 ++];\n\tP1 = 64 (X);\n"
        "\tLSETUP(5f, 6f) LC0 = P1;\n"
        "5:\tR1 = ABS R0 (V) || R0 = [I0 ++] || NOP;\n"
        "6:\tR2 = MAX (R2, R1) (V);\n"
        "\tR1 = R2 >> 16;\n\tR2 = R2.L (Z);\n\tR2 = MAX (R2, R1);\n\tR2 <<= 16;\n\t[P2 + 56] = R2;\n"
        "\tR0 = 0;\n\tL0 = R0;\n\tL1 = R0;\n\tL2 = R0;\n\tL3 = R0;\n"
        "\tP5 = [SP ++];\n\tP4 = [SP ++];\n\tP3 = [SP ++];\n\tR7 = [SP ++];\n\tR6 = [SP ++];\n\tR5 = [SP ++];\n\tR4 = [SP ++];\n"
        "\tRTS;\n"
        /* AGE0, START: the mix x (32768 - f) / 65536 (its low half first) + before x f, f the delay / 2; the frame
         * before from the line's copy */
        "3:\tR0 = I3;\n\tR0 += -4;\n\tP0 = R0;\n\tR0 = [P0];\n\t[P2 + 52] = R0;\n"
        "\tLSETUP(5f, 2f) LC0 = P1;\n"
        "5:\tR2 = PACK (R4.H, R5.H) || [P2 + 20] = R3 || R0 = [I1 ++];\n"
        "\tR3 = PACK (R4.L, R5.L) || [I2 ++] = R2 || R1 = [I1 ++];\n"
        "\tR7 = R7 + R0 (NS) || [I3 ++] = R2 || R5 = [I1 ++];\n"
        "\tR0.L = R7.L >> 1 || R4 = [P2 + 52] || NOP;\n"
        "\tR6 = R6 + R5 (NS) || [P2 + 52] = R2 || NOP;\n"
        "\tR5.L = R1.H - R0.L (NS);\n"
        "\tA1 = R3.H * R5.L, A0 = R3.L * R5.L (FU);\n"
        "\tA1 = A1 >>> 16 || R5 = [P2 + 16] || NOP;\n"
        "\tA0 = A0 >>> 16;\n"
        "\tA1 += R4.H * R0.L, A0 += R4.L * R0.L (IS);\n"
        "\tA1 -= R2.H * R0.L, A0 -= R2.L * R0.L (IS) || R3 = [P2 + 20] || NOP;\n"
        "\tR1 = (A1 -= R2.H * R1.H), R0 = (A0 -= R2.L * R1.H) (IS);\n"
        VI_TONE("", "R3", "[I1 ++]", "2")
        "\tJUMP 7b;\n"
        VI_END("vinyl_record"));

/* Pass 2, two frames: 15 and 12 instructions (the high-pass's low-pass moves on the first). R0 the line's frame, R1
 * and R2 the record (left, right); R6 and R5 the high-pass's low-passes (dry, record), R7 the shelf's; I2 reads the
 * coefficients (circular) into R4. The energies add up in A0 (dry) and A1. */
__asm__(VI_FN("vinyl_detect")
        "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R6;\n\t[--SP] = R7;\n"
        "\tP2 = R0;\n"
        "\tR0 = [P2 + 0];\n\tB0 = R0;\n\tR1 = [P2 + 8];\n\tR0 = R0 + R1;\n\tI0 = R0;\n\tR0 = 1024 (X);\n\tL0 = R0;\n"
        "\tR0 = [P2 + 4];\n\tI1 = R0;\n\tR0 += 4;\n\tI3 = R0;\n"
        "\tR0 = P2;\n\tR0 += 12;\n\tB2 = R0;\n\tI2 = R0;\n\tR0 = 12 (X);\n\tL2 = R0;\n\tR0 = 8 (X);\n\tM1 = R0;\n"
        "\tR6 = [P2 + 24];\n\tR5 = [P2 + 28];\n\tR7 = [P2 + 32];\n"
        "\tA1 = A0 = 0;\n"
        "\tR0 = [I0 ++];\n\tR1 = [I1 ++ M1];\n\tR2 = [I3 ++ M1];\n"
        "\tP1 = [P2 + 44];\n\tP1 = P1 >> 1;\n"
        "\tLSETUP(1f, 2f) LC0 = P1;\n"
        "1:\tR2 = PACK (R2.H, R0.H);\n"
        "\tR0 = PACK (R1.H, R0.L);\n"
        "\tR0 = R0 +|+ R2, R1 = R0 -|- R2 (ASR);\n"
        "\tR0 = R0 >>> 1 (V) || R4 = [I2 ++] || NOP;\n"
        "\tR1 = PACK (R5.H, R6.H);\n"
        "\tR1 = R0 -|- R1 (S);\n"
        "\tR3 = R1.H * R4.L, R2 = R1.L * R4.L;\n"
        "\tR5 = R5 + R3 (S);\n"
        "\tR6 = R6 + R2 (S);\n"
        "\tR2 = R1 -|- R7 (S) || R4 = [I2 ++] || NOP;\n"
        "\tR3.H = R2.H * R4.L, R3.L = R2.L * R4.L (T);\n"
        "\tR7 = R7 +|+ R3 (S);\n"
        "\tR3.H = R2.H * R4.H, R3.L = R2.L * R4.H (T) || R0 = [I0 ++] || NOP;\n"
        "\tR3 = R1 +|+ R3 (S) || R2 = [I3 ++ M1] || NOP;\n"
        "\tA1 += R3.H * R3.H, A0 += R3.L * R3.L (IS) || R1 = [I1 ++ M1] || NOP;\n"
        "\tR2 = PACK (R2.H, R0.H);\n"
        "\tR0 = PACK (R1.H, R0.L);\n"
        "\tR0 = R0 +|+ R2, R1 = R0 -|- R2 (ASR);\n"
        "\tR0 = R0 >>> 1 (V);\n"
        "\tR1 = PACK (R5.H, R6.H);\n"
        "\tR1 = R0 -|- R1 (S) || R4 = [I2 ++] || NOP;\n"
        "\tR2 = R1 -|- R7 (S);\n"
        "\tR3.H = R2.H * R4.L, R3.L = R2.L * R4.L (T);\n"
        "\tR7 = R7 +|+ R3 (S);\n"
        "\tR3.H = R2.H * R4.H, R3.L = R2.L * R4.H (T) || R0 = [I0 ++] || NOP;\n"
        "\tR3 = R1 +|+ R3 (S) || R2 = [I3 ++ M1] || NOP;\n"
        "2:\tA1 += R3.H * R3.H, A0 += R3.L * R3.L (IS) || R1 = [I1 ++ M1] || NOP;\n"
        "\tA0 = A0 >>> 5;\n\tA1 = A1 >>> 5;\n"
        "\tR0 = A0;\n\tR1 = A1;\n\t[P2 + 36] = R0;\n\t[P2 + 40] = R1;\n"
        "\t[P2 + 24] = R6;\n\t[P2 + 28] = R5;\n\t[P2 + 32] = R7;\n"
        "\tR0 = 0;\n\tL0 = R0;\n\tL2 = R0;\n"
        "\tR7 = [SP ++];\n\tR6 = [SP ++];\n\tR5 = [SP ++];\n\tR4 = [SP ++];\n"
        "\tRTS;\n" VI_END("vinyl_detect"));

/* Pass 3, a frame: 24 instructions and the two 32-bit multiplies' extra cycles. R7 the pop, R6 the events' value,
 * R5 the grit's noise; I0 reads Pops' lcg, dthr, k, decay (circular); the crackle out through P1, a frame late (from
 * R4). A dust event (label 7) runs between the event's threshold and the grit, then comes back (label 3). */
__asm__(VI_FN("vinyl_pops")
        "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R6;\n\t[--SP] = R7;\n"
        "\tP2 = R0;\n"
        "\tR0 = P2;\n\tR0 += 4;\n\tB0 = R0;\n\tI0 = R0;\n\tR0 = 20 (X);\n\tL0 = R0;\n"
        "\tP1 = [P2 + 0];\n\tP1 += -4;\n"
        "\tR7 = [P2 + 24];\n\tR6 = [P2 + 28];\n\tR5 = [P2 + 32];\n"
        "\tR2 = [P2 + 20];\n"
        "\tP0 = [P2 + 60];\n"
        "\tLSETUP(1f, 2f) LC0 = P0;\n"
        "1:\tA1 = R2.H * R7.L (M), A0 = R2.H * R7.H || [P1 ++] = R4 || R1 = [I0 ++];\n"
        "\tA1 = A1 >>> 15 || R2 = [I0 ++] || NOP;\n"
        "\tR7 = (A0 += A1) || R3 = [I0 ++] || NOP;\n"
        "\tR6 *= R1;\n"
        "\tR6 = R6 + R2 (NS) || R4 = [P2 + 44] || NOP;\n"
        "\tR4 = R4 + R3 (NS) || R0 = [I0 ++] || NOP;\n"
        "\tCC = R6 < R4 (IU);\n"
        "\tIF CC JUMP 7f;\n"
        "3:\tR5 *= R1;\n"
        "\tR5 = R5 + R2 (NS) || [P2 + 44] = R4 || NOP;\n"
        "\tR1 = ABS R7 || R3 = [P2 + 36] || NOP;\n"
        "\tR1 = R1.H * R5.H || R2 = [P2 + 40] || NOP;\n"
        "\tR1 >>>= 2;\n"
        "\tR1 = R7 + R1 (NS) || R4 = [P2 + 48] || NOP;\n"
        "\tR1 = R1 - R3 (S);\n"
        "\tR1 = R1.H * R0.L;\n"
        "\tR3 = R3 + R1 (S);\n"
        "\tR1 = R3 - R2 (S) || [P2 + 36] = R3 || NOP;\n"
        "\tR1 = R1.H * R0.H;\n"
        "\tR2 = R2 + R1 (S) || R0 = [P2 + 52] || NOP;\n"
        "\tR3 = R3 - R2 (NS) || [P2 + 40] = R2 || NOP;\n"
        "\tR4 = R4 + R0 (NS) || R1 = [P2 + 56] || NOP;\n"
        "\tR0 = R0 + R1 (NS) || [P2 + 48] = R4 || NOP;\n"
        "2:\tR4 = R4.H * R3.H || [P2 + 52] = R0 || R2 = [I0 ++];\n"
        "\t[P1] = R4;\n"
        "\t[P2 + 24] = R7;\n\t[P2 + 28] = R6;\n\t[P2 + 32] = R5;\n"
        "\tR0 = 0;\n\tL0 = R0;\n"
        "\tR7 = [SP ++];\n\tR6 = [SP ++];\n\tR5 = [SP ++];\n\tR4 = [SP ++];\n"
        "\tRTS;\n"
        /* a dust event: the shape (R5), its strength (R3) over the pop's, its polarity and decay */
        "7:\tR5 *= R1;\n"
        "\tR5 = R5 + R2;\n"
        "\tR3 = R5 >> 1;\n"
        "\tA1 = R3.H * R3.L (M), A0 = R3.H * R3.H;\n"
        "\tA1 += R3.H * R3.L (M);\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR3 = (A0 += A1);\n"
        "\tR3 >>>= 2;\n"
        "\tR0 = [P2 + 64];\n"
        "\tR3 = R3 + R0;\n"
        "\tR0 = ABS R7;\n"
        "\tCC = R0 < R3;\n"
        "\tIF !CC JUMP 6f;\n"
        "\tR7 = -R3;\n"
        "\tCC = BITTST (R5, 0);\n"
        "\tIF CC R7 = R3;\n"
        "\tR0 = [P2 + 72];\n"
        "\tR3 = EXTRACT (R5, R0.L) (Z);\n"
        "\tR3 <<= 21;\n"
        "\tR0 = [P2 + 68];\n"
        "\tR3 = R3 + R0;\n"
        "\t[P2 + 20] = R3;\n"
        "6:\tR0 = [P2 + 16];\n"
        "\tJUMP 3b;\n" VI_END("vinyl_pops"));

/* Pass 4, a frame: 13 instructions (17 with the crackle). R7 the gain, R6 its step, R5 the step's step (with the
 * crackle: loaded by I0, R5 the crackle); I1 reads the record into R0, R1 a frame ahead; I2 writes the mix (circular,
 * from the block's last value: the right one goes out with the next frame's first instruction). */
#define VI_GAIN(X1, X2)                                                                                               \
    "\tR3 = PACK (R1.L, R0.L)" X1 ";\n"                                                                               \
    "\tR3 = R3 >> 1 (V);\n"                                                                                           \
    "\tR7 = R7 + R6 (NS);\n"                                                                                          \
    "\tR6 = R6 + " X2 " (NS);\n"                                                                                      \
    "\tR4.L = R7.L >> 1;\n"                                                                                           \
    "\tA1 = R7.H * R3.H, A0 = R7.H * R3.L (IS) || R0 = [I1 ++] || NOP;\n"                                             \
    "\tA1 += R2.H * R4.L, A0 += R2.L * R4.L (IS) || R1 = [I1 ++] || NOP;\n"                                           \
    "\tA1 = A1 >>> 14;\n"                                                                                             \
    "\tA0 = A0 >>> 14;\n"                                                                                             \
    "\tR3 = (A1 += R7.H * R2.H), R2 = (A0 += R7.H * R2.L);\n"                                                         \
    "\tR2 = R2 << 5 (S);\n"
__asm__(VI_FN("vinyl_output")
        "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R6;\n\t[--SP] = R7;\n"
        "\tP2 = R0;\n"
        "\tR0 = [P2 + 0];\n\tB2 = R0;\n\tR1 = 508 (X);\n\tR0 = R0 + R1;\n\tI2 = R0;\n\tR0 = 512 (X);\n\tL2 = R0;\n"
        "\tR0 = [P2 + 4];\n\tI1 = R0;\n"
        "\tR7 = [P2 + 12];\n\tR6 = [P2 + 16];\n\tR5 = [P2 + 20];\n"
        "\tR0 = [I1 ++];\n\tR1 = [I1 ++];\n"
        "\tP1 = 64 (X);\n"
        "\tR2 = [P2 + 8];\n\tCC = R2 == 0;\n\tIF !CC JUMP 3f;\n"
        "\tLSETUP(1f, 2f) LC0 = P1;\n"
        "1:\tR2 = PACK (R1.H, R0.H) || [I2 ++] = R3 || NOP;\n"
        VI_GAIN("", "R5")
        "2:\tR3 = R3 << 5 (S) || [I2 ++] = R2 || NOP;\n"
        "\tJUMP 9f;\n"
        "3:\tI3 = R2;\n"
        "\tR4 = P2;\n\tR4 += 20;\n\tI0 = R4;\n"
        "\tLSETUP(4f, 5f) LC0 = P1;\n"
        "4:\tR2 = PACK (R1.H, R0.H) || [I2 ++] = R3 || R5 = [I3 ++];\n"
        VI_GAIN(" || R4 = [I0] || NOP", "R4")
        "\tR3 = R3 << 5 (S);\n"
        "\tR2 = R2 + R5 (S);\n"
        "\tR4 = R5 >>> 2;\n"
        "\tR4 = R5 - R4 (NS) || [I2 ++] = R2 || NOP;\n"
        "5:\tR3 = R3 + R4 (S);\n"
        "9:\t[I2 ++] = R3;\n"
        "\tR0 = 0;\n\tL2 = R0;\n"
        "\tR7 = [SP ++];\n\tR6 = [SP ++];\n\tR5 = [SP ++];\n\tR4 = [SP ++];\n"
        "\tRTS;\n" VI_END("vinyl_output"));
#endif

/* ---- per block -------------------------------------------------------------------------------------------------- */

static uint32_t db_gain(int32_t tenths)
{
    return opz_exp2_q16(tenths * 108853 / 100); /* log2(10) * 2^16 / 200, result Q16 */
}

static fract32 comp_rate(int32_t tenths)
{
    /* 1 - exp(-block duration / time constant), in tenths of a millisecond. */
    uint32_t e = tenths ? opz_exp2_q16(-1372132 / tenths) : 0;
    return e ? (fract32)((65536u - e) << 15) : OPZ_ONE;
}

/* 2^31 / n for 1 <= n < 2^31: opz_div_one_by with two Newton steps, within 2^-16. */
static uint32_t reciprocal(uint32_t n)
{
    if (n <= 1) return 0x7fffffffu;
    int k = opz_norm32((int32_t)n);
    int32_t m = (int32_t)(n << k);
    fract32 h = 884257973 + (OPZ_ONE - opz_mul_q31(2021161080, m)); /* 24/17 - 32/17 m/2 */
    for (int i = 0; i < 2; i++) {
        int32_t e = (int32_t)(0x80000000u - ((uint32_t)opz_mul_q31(m, h) << 1)); /* 1 - 2 m h */
        h = opz_add_q31(h, opz_mul_q31(h, e));
    }
    return (uint32_t)h >> (30 - k);
}

static fract32 comp_curve(fract32 makeup, fract32 threshold, fract32 env, uint32_t ratio)
{
    if (env <= threshold || ratio == 100) return makeup;

    /* Blend a limiter with the uncompressed signal. Its slope just above threshold is 1/ratio. */
    uint32_t gain = (uint32_t)makeup;
    /* Split gain * 100 / ratio so the numerator fits in 32 bits. */
    fract32 floor = (fract32)((gain / ratio) * 100u + ((gain % ratio) * 100u) / ratio);
    fract32 hold = (fract32)((uint32_t)(threshold >> 16) * reciprocal((uint32_t)env >> 16));
    return floor + opz_mul_q31(hold, makeup - floor);
}

static fract32 comp_gain(State *s, fract32 peak)
{
    int32_t threshold_db = opz_tweak(OPZ_TWEAK_THRESHOLD);
    uint32_t ratio = (uint32_t)opz_tweak(OPZ_TWEAK_RATIO);
    int32_t attack_tenths = opz_tweak(OPZ_TWEAK_ATTACK), release_tenths = opz_tweak(OPZ_TWEAK_RELEASE);
    /* Keep the original coefficients at the displayed defaults, which round to one decimal place. */
    fract32 threshold = threshold_db == 0 ? OPZ_ONE :
                        threshold_db == -209 ? 0x0b800000 : (fract32)(db_gain(threshold_db) << 15);
    fract32 attack = attack_tenths == 67 ? 0x19000000 : comp_rate(attack_tenths);
    fract32 release = release_tenths == 1644 ? 0x01200000 : comp_rate(release_tenths);
    fract32 env = opz_onepole(&s->envelope, peak, peak > s->envelope ? attack : release);

    fract32 makeup = 0x40000000; /* half scale; auto makes up after the whole chain, in renderFX */
    if (!opz_tweak(OPZ_TWEAK_MAKEUP_MODE)) {
        int32_t makeup_db = opz_tweak(OPZ_TWEAK_MAKEUP);
        makeup = makeup_db == 39 ? 0x64000000 : (fract32)(db_gain(makeup_db) << 14);
    }
    return comp_curve(makeup, threshold, env, ratio);
}

static fract32 percent(int value)
{
    return value == 100 ? OPZ_ONE : value * (OPZ_ONE / 100);
}

/* Wear's three ramps (Q31, 0 to 1), up to byte 128 (0x8080), from it to byte 192 (0xc0c0), from it to the end: each
 * ((x << 16) / span) << 15, as an exact multiply (x < span). */
static void wear_ramps(State *s, uint32_t wear)
{
    s->wear = (int32_t)wear;
    s->character = wear >= 0x8080u ? OPZ_ONE : (fract32)((opz_mul_u32_shr16(wear, 0x1fe01ffu) >> 8) << 15);
    s->warp = wear <= 0x8080u ? 0 :
              wear >= 0xc0c0u ? OPZ_ONE : (fract32)((opz_mul_u32_shr16(wear - 0x8080u, 0x1fe01ffu) >> 7) << 15);
    s->worn_to = wear <= 0xc0c0u ? 0 :
                 wear >= 0xffffu ? OPZ_ONE : (fract32)((opz_mul_u32_shr16(wear - 0xc0c0u, 0x818699fu) >> 9) << 15);
}

/* A change over the block, a frame's share (d / 64, rounded towards 0). */
static inline fract32 per_frame(fract32 d)
{
    return (d + ((d >> 31) & (OPZ_BLOCK_FRAMES - 1))) >> 6;
}

/* log2(x / 2^30) in Q16 for x > 0, from a 33-point table. */
static const uint16_t k_log2[33] = {
    0,     2909,  5732,  8473,  11136, 13727, 16248, 18704, 21098, 23433, 25711,
    27936, 30109, 32234, 34312, 36346, 38336, 40286, 42196, 44068, 45904, 47705,
    49472, 51207, 52911, 54584, 56229, 57845, 59434, 60997, 62534, 64047, 65535,
};

static int32_t log2_q16(int32_t x)
{
    int n = opz_norm32(x); /* x << n in [2^30, 2^31) */
    uint32_t m = (uint32_t)x << n;
    uint32_t i = (m >> 25) & 31, f = (m >> 15) & 1023;
    int32_t lo = k_log2[i], hi = k_log2[i + 1];
    return lo + (((hi - lo) * (int32_t)f) >> 10) - n * 65536;
}

/* The makeup (Q31, at an eighth) that brings the output's loudness `wet` to the dry mix's `dry`, from -6 to +18 dB:
 * the square root of their ratio, in log2; `held` through silence. Per block. */
static fract32 match(int32_t dry, int32_t wet, fract32 held)
{
    if (dry < GATE || wet < GATE) return held;
    int32_t half = (log2_q16(dry) - log2_q16(wet)) >> 1; /* log2 of the amplitude ratio, Q16 */
    if (half > 3 << 16) half = 3 << 16;                  /* x 8, past the +18 dB limit below */
    uint32_t g = opz_exp2_q16(half) >> 4;                /* Q12 */
    if (g < 2048u) g = 2048u;
    if (g > 32525u) g = 32525u;
    return (fract32)(g << 16);
}

/* The delay at the block's frame i: wow and flutter, each a depth plus that depth times a sine. Q16 frames. */
static uint32_t wobble(const State *s, fract32 wow, fract32 flutter, int32_t i)
{
    return (uint32_t)(wow + flutter + opz_mul_q31(opz_sine(s->wow + (uint32_t)(i + 1) * 54106u), wow) +
                      opz_mul_q31(opz_sine(s->flutter + (uint32_t)(i + 1) * 700000u), flutter));
}

/* The quadratic steps of a x b over the block, a and b each a line from (a0, b0) by (da, db) a frame: the value a
 * frame early, the first step and the step's step (rounded towards 0, usually 0), landing on the exact last value. */
__attribute__((noinline)) static void product(fract32 a0, fract32 da, fract32 b0, fract32 db, fract32 *v, fract32 *d, fract32 *dd)
{
    fract32 ab = opz_mul_q31(da, db);
    ab -= ab >> 31;
    *v = opz_mul_q31(a0, b0);
    fract32 end = opz_mul_q31(a0 + OPZ_BLOCK_FRAMES * da, b0 + OPZ_BLOCK_FRAMES * db);
    *d = (end - *v - 2 * ab * (OPZ_BLOCK_FRAMES * (OPZ_BLOCK_FRAMES - 1) / 2)) >> 6;
    *dd = 2 * ab;
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend; (void)out; (void)gain;
    State *s = state;
    fract32 *x = (fract32 *)in;
    /* Q16 bins keep bytes 128 and 192 on the same boundary despite host smoothing's rounding. */
    uint32_t wear = (uint32_t)opz_param_u16(params[OPZ_P_P1]);
    if (!wear && !s->active) return;
    int starting = !s->active;
    s->active = wear != 0;
    if ((int32_t)wear != s->wear) wear_ramps(s, wear);
    fract32 character = s->character, warp = s->warp;

    fract32 tone = s->tone, wow = s->wow_depth, flutter = s->flutter_depth, crackle = s->crackle, worn = s->worn;
    s->tone = opz_mul_q31(character, opz_mul_q31(0x68000000, percent(opz_tweak(OPZ_TWEAK_TONE))));
    s->wow_depth = opz_mul_q31(warp, opz_tweak(OPZ_TWEAK_WOW) * (82 << 16) / 100);
    s->flutter_depth = opz_mul_q31(warp, opz_tweak(OPZ_TWEAK_FLUTTER) * (10 << 16) / 100);
    s->crackle = percent(opz_tweak(OPZ_TWEAK_CRACKLE));
    s->worn = s->worn_to;
    fract32 dtone = per_frame(s->tone - tone), dwow = per_frame(s->wow_depth - wow);
    fract32 dflutter = per_frame(s->flutter_depth - flutter), dcrackle = per_frame(s->crackle - crackle);
    fract32 dworn = per_frame(s->worn - worn);
    int playing = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_PLAYING, 0)) > 0;
    int crackling = playing && (worn || s->worn);
    if (!crackling) s->pop = s->surface = s->rumble = 0;

    /* Pass 1. Wow and flutter's delay is exact at the block's edges (to an even step) and a line between. */
    uint32_t from = s->delay, to = wobble(s, wow + 64 * dwow, flutter + 64 * dflutter, 63);
    s->wow += 64u * 54106u; /* one turn at 33 1/3 RPM */
    s->flutter += 64u * 700000u;
    int32_t step = (int32_t)to - (int32_t)from;
    step = ((step + ((step >> 31) & 127)) >> 7) * 2; /* / 64, even, rounded towards 0 */
    s->delay = from + (uint32_t)(OPZ_BLOCK_FRAMES * step);
    fract32 rec[2 * OPZ_BLOCK_FRAMES + 2];
    uint32_t w = s->write, filled = s->filled, d0 = from + (uint32_t)step;
    /* Each kind of read is one run of frames, at most four: where the delay crosses a frame, where it stops passing
     * the frames written (in the first blocks of a start: filled <= 184, the deepest delay), after a start's first. */
    Run runs[4];
    int32_t nruns = 0;
    /* The delay at frame i is d0 + i step; past the frames written (filled before this block, one more each frame)
     * it holds the oldest. Each of these two flips at most once in the block. */
    int clamp = 0, under = d0 < 0x10000u, ready = OPZ_BLOCK_FRAMES, at1 = OPZ_BLOCK_FRAMES;
    if (filled <= 184u) {
        int32_t a = (int32_t)(d0 - (filled << 16));
        clamp = a > 0;
        ready = flip(a, step - 0x10000);
    }
    if (under != (d0 + (OPZ_BLOCK_FRAMES - 1) * (uint32_t)step < 0x10000u)) at1 = flip((int32_t)(0x10000u - d0), -step);
    for (int i = 0, end; i < OPZ_BLOCK_FRAMES; i = end) {
        int kind = clamp ^ (i >= ready) ? (filled + (uint32_t)i ? CLAMP : START) : under ^ (i >= at1) ? AGE0 : NORMAL;
        end = kind == START ? 1 : OPZ_BLOCK_FRAMES;
        if (at1 > i && at1 < end) end = at1;
        if (ready > i && ready < end) end = ready;
        uint32_t before = from + (uint32_t)(i * step); /* the delay a frame before */
        Run *r = &runs[nruns++];
        r->line = kind == NORMAL || kind == CLAMP;
        r->n = end - i;
        r->at = kind == AGE0   ? before :
                kind == NORMAL ? ((w + (uint32_t)i + RING - 1u) << 16) - before :
                kind == CLAMP  ? ((w - filled) & (RING - 1u)) << 16 : 0;
        r->step = kind == AGE0 ? (uint32_t)step : kind == NORMAL ? 0x10000u - (uint32_t)step : 0;
    }
    Record rp = { x, rec, s->line, (int32_t)w, { s->low[0], s->low[1] }, 0, 0x80001008u, opz_mul_q31(dtone, T_TONE),
                  (C_TONE & (int32_t)0xffff0000) | ((C_TONE & 0xffff) >> 1), opz_mul_q31(tone, T_TONE), runs, nruns, 0, 0 };
    RECORD(&rp);
    /* The compressor, on the block's peak. */
    fract32 peak = rp.peak;
    fract32 strength = opz_mul_q31(character, percent(opz_tweak(OPZ_TWEAK_COMPRESSION)));
    fract32 level = s->gain, wanted = opz_lerp(0x40000000, comp_gain(s, peak), strength);
    fract32 dlevel = (wanted - level) / OPZ_BLOCK_FRAMES;
    s->gain = wanted;

    s->low[0] = rp.low[0];
    s->low[1] = rp.low[1];
    s->write = (w + OPZ_BLOCK_FRAMES) & (RING - 1u);
    s->filled = filled + OPZ_BLOCK_FRAMES < RING - 1u ? filled + OPZ_BLOCK_FRAMES : RING - 1u;

    /* Pass 2, not on a start's first block (its makeup is the reset one; the loudness averages, from 0, follow over
     * 0.37 s) nor at Wear 0 (a stop: nothing to follow). */
    int automatic = opz_tweak(OPZ_TWEAK_MAKEUP_MODE), measuring = automatic && !starting && wear;
    if (!automatic) s->makeup = s->goal = UNITY;
    Detect dp = { s->line, rec, (int32_t)(w << 2), { DET_HP2, DET_GAIN << 16 | DET_SHELF, DET_GAIN << 16 | DET_SHELF },
                  { s->det_low[0], s->det_low[1] }, s->det_shelf, 0, 0, OPZ_BLOCK_FRAMES };
    if (measuring) {
        DETECT(&dp);
        s->det_low[0] = dp.low[0];
        s->det_low[1] = dp.low[1];
        s->det_shelf = dp.shelf;
    }

    /* Pass 3. Worn falling to 0 exactly on the last frame: no crackle there (and no random numbers drawn). */
    fract32 *dust = s->line + 2 * RING; /* in the pool: the stack stays within 1 KB */
    int32_t n = OPZ_BLOCK_FRAMES - !(worn + OPZ_BLOCK_FRAMES * dworn);
    if (crackling) {
        fract32 density = opz_tweak(OPZ_TWEAK_DENSITY) * (0x80000000u / 44100u);
        uint32_t thr0 = (uint32_t)opz_mul_q31(worn, density), thr1 = (uint32_t)opz_mul_q31(s->worn, density);
        Pops pp = { dust + 1, { LCG_A, LCG_C }, 2 * (uint32_t)(((int32_t)thr1 - (int32_t)thr0) / OPZ_BLOCK_FRAMES),
                    0x06801800, s->decay, s->pop, s->events, s->rng, s->surface, s->rumble, 2 * thr0, 0, 0, 0, n,
                    { 0x01800000, 0x76800000, 0x0806 } };
        product(worn, dworn, crackle, dcrackle, &pp.c, &pp.dc, &pp.ddc);
        POPS(&pp);
        s->decay = pp.decay;
        s->pop = pp.pop;
        s->events = pp.events;
        s->rng = pp.rng;
        s->surface = pp.surface;
        s->rumble = pp.rumble;
        if (n < OPZ_BLOCK_FRAMES) {
            dust[OPZ_BLOCK_FRAMES] = 0;
            s->pop = s->surface = s->rumble = 0;
        }
    }

    /* Pass 4. The record's gain: the compressor's, times (auto) the makeup, eased in over the first sixteenth of Wear
     * so its return to zero always meets the dry mix. */
    fract32 g = UNITY, dg = 0;
    if (automatic) {
        fract32 ease = opz_shl_q31(character, 3), makeup = s->makeup, dmakeup = (s->goal - makeup) / OPZ_BLOCK_FRAMES;
        g = UNITY + opz_mul_q31(makeup - UNITY, ease);
        dg = opz_mul_q31(dmakeup, ease);
    }
    Output op = { x, rec, crackling ? dust + 1 : 0, 0, 0, 0 };
    product(level, dlevel, g, dg, &op.g, &op.dg, &op.ddg);
    OUTPUT(&op);

    if (measuring) {
        /* Auto makeup: Vinyl's output (compression and tone together, not the crackle) keeps the dry mix's loudness,
         * followed over 0.37 s and held through silence. The detector heard the record before its gain: add the
         * block's (its middle, x 4). */
        fract32 mid = level + (wanted - level) / 2;
        int32_t wet = opz_shl_q31(opz_mul_q31(opz_mul_q31(dp.wet, mid), mid), 4);
        s->dry_avg += (dp.dry - s->dry_avg) >> 8;
        s->wet_avg += (wet - s->wet_avg) >> 8;
        s->makeup = s->goal;
        s->goal = match(s->dry_avg, s->wet_avg, s->goal);
    }

    if (!wear) {
        s->filled = 0;
        s->delay = 0;
        s->envelope = s->low[0] = s->low[1] = 0;
        s->gain = 0x40000000;
        s->det_low[0] = s->det_low[1] = s->det_shelf = 0;
        s->dry_avg = s->wet_avg = 0;
        s->makeup = s->goal = UNITY;
    }
}

OPZ_EXPORTS_FX();
