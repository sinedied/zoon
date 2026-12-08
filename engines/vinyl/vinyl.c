/*
 * vinyl — one-knob record wear for the OP-Z's master track, the FX returns included.
 *
 *   P1     wear    0 the mix as it is (a bit-exact bypass once settled); 1 .. 128 the squash and the band-limit come
 *                  in (the top rolled off, the bass in mono); 129 .. 192 wow and flutter (the turntable's speed
 *                  drift: wow at 33 1/3 RPM, flutter faster), the squash and band at their set maximums; 193 .. 255
 *                  surface crackle while the sequencer plays, the rest at its maximums even when stopped
 *   P2     never read: on master it is the OS's drive, after the engine
 *
 * The squash pulls the loud parts down and lifts the quiet ones into one dense block, the level swelling back over
 * most of a bar. It follows the mix's loudness (a rough K-weighting each block), not its peaks, so a kick keeps its
 * weight, and `parallel` leaves part of the record uncompressed under it (at 0 % a low threshold can squash more than
 * the auto makeup's +18 dB restores). The band narrows at the top and the bass goes mono, as a record is cut, so the
 * middle sits forward. The auto makeup keeps the output `loudness` dB over the dry mix (K-weighted over ~0.4 s, the
 * crackle left out, -6 to +18 dB), covers the squash and the band together, holds through silence and eases in with
 * Wear, so Wear's return to 0 meets the dry mix. The crackle is a bed of tiny ticks, different in each channel, with
 * rarer, louder pops: each a short burst of noise through a pickup's band-pass, most ticks quiet and a few loud, in
 * dusty patches; each pop its own balance and a low thump. A synthetic record surface.
 *
 * Measured on the lab's loop at Wear 128: the crest factor 10.9 -> 10.4 dB (denser), yet the hits stand out from
 * their body a little more than dry (6.4 dB against 5.9); the gain moves ~3.5 dB on each hit and swells back between
 * them; the mix 2.3 dB louder, the mids (0.5 .. 2 kHz) ~1.3 dB forward, the low end -0.5 dB, 8 kHz -1.1 dB. A
 * high-pass at the bottom was tried and left out: even at 20 Hz its phase shift raised the kick's peak and made the
 * mix less dense.
 *
 * A block runs in passes, each a Blackfin loop with a C reference that renders the same bits:
 * 1. the record: the mix into the delay line (both channels' top halves in one word), read back at wow and flutter's
 *    delay (exact at the block's edges, a line between), through the top's low-pass (its coefficient moving a step
 *    each frame) and the mono bass (a one-pole on the side signal at 16.16 bits); one loop per kind of read: none,
 *    within the last frame, from the line, held while the line fills;
 * 2. the loudness detector, on the mid signal in 16-bit lanes, for the squash (per block, in C: a log2 table, the knee
 *    and ratio in log2 of energy, back through opz_exp2_q16) and the auto makeup; it skips a start's first block and
 *    blocks at Wear 0;
 * 3. the crackle: stereo ticks and pops (noise bursts) through a band-pass pickup, both channels in 16-bit lanes, a
 *    step every two frames (the frame between their mean); a pop jumps out of the loop, its thump a parabola a block;
 * 4. the mix out: the record at the squash's gain and the makeup, plus the crackle.
 *
 * CPU (`opz cycles`, measured on version 4's code): 101 cycles per sample steady, 116 at the worst block (Wear
 * jumping), 117 at the costliest tweak values (Wow at 1 %, Flutter at 0, or the crackle's extremes), a full-scale
 * input included; 1.2 at P1 0. Up to 1 over TE's chorus's 116: within the 120 agreed for vinyl. The per-block C is
 * built for size (Os, an out-of-line multiply) so the engine fits its 5 KB slot. 880 bytes of stack. The pool holds
 * the 2 KB line and the crackle's 264-byte block: 321 accesses to 19 distinct 32-byte lines a block, 449 to 31 at most.
 * Passes 1 and 3 store to the pool with nothing else in the instruction and end with a CSYNC, as renderFX does
 * (dev/docs/open-questions.md, Q-buffer): 10 cycles each in the simulator, won back in pass 3 (a load moved into a
 * free slot), so only a block without the crackle costs more than version 3's, 0.3 a sample.
 */
#include "opz_dsp.h"
#include "opz_tweak.h"

#define RING 256u
#define UNITY 0x10000000  /* an auto makeup of 1, stored at an eighth */
#define GATE 2048         /* the detector's energy for about -54 dBFS: quieter holds the auto makeup */
#define DET_HP2 921       /* the detector's 100 Hz high-pass's one-pole over two frames (Q15) */
#define DET_SHELF 6308    /* its shelf's one-pole, about 1.5 kHz */
#define DET_GAIN 15479    /* its +4 dB above it (0.584), times 1 - the shelf's one-pole */
#define LCG_A 1664525u    /* opz_noise's */
#define LCG_C 1013904223u

/* The crackle, both channels in 16-bit lanes (R << 16 | L), in the state. */
typedef struct Crackle {
    int32_t env, penv; /* +0: the ticks' and the pops' envelopes */
    int32_t pdecay;    /* +8: the pops' decay a step (bottom half, Q15) */
    uint32_t pthr;     /* +12: a pop when e ^ g is under it, one step early */
    int32_t hp, lp;    /* +16: the pickup's one-poles */
    fract32 t, dt;     /* +24: the thump, its step */
    fract32 c;         /* +32: the level (top half, Q15), one step early */
    int32_t prev;      /* +36: the last step */
    uint32_t e, g;     /* +40: the two random numbers */
    fract32 push;      /* +48: the pops' thumps over the block */
} Crackle;

/* Pass 3's constants, the first eight read in turn: opz_noise's LCG; a tick in a lane when its random (signed) is
 * under thr (both halves); the high-pass's one-pole (top half) and the ticks' decay a step (Q15); the pops'
 * threshold's step; the stereo width (top half) and the low-pass's one-pole; the thump's step's step; the level's
 * step. Then the pops against the loudest tick (Q12), their balance spread (Q15), a thump against its pop (Q15). */
enum { K_A, K_C, K_THR, K_KT, K_DPTHR, K_KL, K_DDT, K_DC, K_POP, K_WS, K_THUMP, K_COUNT };

typedef struct State {
    int32_t *line; /* per frame, both channels' top halves (R << 16 | L), RING frames, then the same again */
    uint32_t write, filled, wow, flutter;
    fract32 envelope, gain, low[2]; /* the squash's gain reduction (log2 of energy, Q16), its gain; the top's poles */
    fract32 wow_depth, flutter_depth, crackle, worn;
    Crackle dust;
    /* The thump (Q31, a complex number turning and decaying); the dust patches' level, its target and the blocks to
     * the next */
    fract32 thump[2];
    int32_t burst, btarget, bcount;
    int32_t det_low[2];       /* the detector's high-pass (its low-pass, 16.16): the dry mix, the record */
    int32_t det_shelf;        /* its shelf's low-pass, 16 bits each: the record in the top half */
    int32_t dry_avg, wet_avg; /* their mean energy a block, smoothed over ~0.37 s */
    fract32 makeup, goal;     /* the auto makeup now and at the end of this block */
    uint32_t delay;           /* wow and flutter's delay at the block's last frame, Q16 frames, even */
    int32_t wear;             /* the Wear the three values below are for, -1 none */
    fract32 character, warp, worn_to;
    fract32 shut, mono; /* the top's low-pass coefficient below 1 (0: open); the mono bass's one-pole (16.16) */
    uint8_t active;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "FX state too large");

static const ModuleCallbackInterface *s_cb;

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = (2 * RING + 2 + OPZ_BLOCK_FRAMES) * sizeof(int32_t); /* the line, then the crackle's block */
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->line = mem;
    s->dust.e = 0x60b1ed29u;
    s->dust.g = 0xa39e27c5u;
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
    fract32 low[2];   /* +16: the top's one-poles */
    uint32_t step;    /* +24: the run's step (I1 reads step, kx, dk, mk) */
    uint32_t kx;      /* +28: 0x8000 (top half), EXTRACT's field for the read point's frame (bottom half) */
    fract32 dk;       /* +32: the top's coefficient's step */
    int32_t mk;       /* +36: the mono bass: its cut (top half, Q15), its one-pole (Q15) */
    fract32 k;        /* +40: the top's coefficient, one step early */
    const Run *runs;  /* +44 */
    int32_t nruns;    /* +48 */
    int32_t prev;     /* +52: AGE0: the frame before */
    fract32 mono;     /* +56: the mono bass's one-pole, on the side (left - right, 16.16) */
} Record;

/* The top (a one-pole low-pass, coefficient k) and the mono bass (the side's lows, at its cut, out of the top halves),
 * the record out. */
static inline void tone(Record *p, fract32 *out, fract32 hl, fract32 hr, fract32 k)
{
    fract32 l = opz_add_q31(p->low[0], mulk(k, opz_sub_q31(hl, p->low[0])));
    fract32 r = opz_add_q31(p->low[1], mulk(k, opz_sub_q31(hr, p->low[1])));
    p->low[0] = l;
    p->low[1] = r;
    int32_t d = sat16(sat16((l >> 16) - (r >> 16)) - (p->mono >> 16));
    p->mono = opz_add_q31(p->mono, 2 * d * (int16_t)p->mk);
    d = ((p->mono >> 16) * (p->mk >> 16)) >> 15;
    out[0] = pack(sat16((l >> 16) - d), l);
    out[1] = pack(sat16((r >> 16) + d), r);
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
            p->k += p->dk;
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
            tone(p, out, h[0], h[1], p->k);
        }
    }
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

/* ---- pass 3: the crackle ---------------------------------------------------------------------------------------- */



static inline int32_t lanes_mul2(int32_t a, int32_t b) /* each half x b's (Q15), truncated, saturated */
{
    return pack(sat16(((a >> 16) * (b >> 16)) >> 15), sat16(((int16_t)a * (int16_t)b) >> 15));
}

static inline int32_t lanes_max(int32_t a, int32_t b)
{
    int32_t h = a >> 16 > b >> 16 ? a >> 16 : b >> 16, l = (int16_t)a > (int16_t)b ? (int16_t)a : (int16_t)b;
    return pack(h, l);
}

/* A pop: a noisy burst at its own balance (from e), its decay, and a low thump. */
static void pop_event(Crackle *p, const int32_t *k, uint32_t e)
{
    uint32_t g = p->g * LCG_A + LCG_C;
    p->g = g;
    int32_t u = (int32_t)(g >> 17);
    int32_t strength = 1536 + ((((u * u) >> 15) * 31232) >> 15); /* Q15: many small, a few loud */
    int32_t w = ((int32_t)(int16_t)e * k[K_WS]) >> 15;
    int32_t gain = (strength * k[K_POP]) >> 14; /* the loudest tick is a quarter */
    int32_t pl = gain + ((gain * (w < 0 ? w : 0)) >> 15), pr = gain + ((gain * (w > 0 ? -w : 0)) >> 15);
    p->penv = lanes_max(p->penv, pack(pr, pl));
    int32_t d = 0x7680 + (int32_t)(((g >> 8) & 63u) << 5); /* a frame */
    p->pdecay = (d * d) >> 15;
    int32_t t = (gain * k[K_THUMP]) >> 15;
    p->push = opz_add_q31(p->push, (g & 1u ? t : -t) << 16);
}

/* Steps of two frames, both channels at once: a tick now and then in each (the other lane's random as its noise), the
 * pops, a band-pass pickup, the stereo width, the thump, the level. The frame between two steps is their mean. */
static void crackle_c(Crackle *p, int32_t *out, const int32_t *k)
{
    for (int i = 0; i < OPZ_BLOCK_FRAMES / 2; i++) {
        uint32_t e = p->e * LCG_A + LCG_C, g = p->g * LCG_A + LCG_C;
        p->e = e;
        p->g = g;
        int32_t mask = LANES(pack((int32_t)g >> 16, (int32_t)e >> 16), k[K_THR], -);
        mask = pack(mask >> 31, (int16_t)mask >> 15);
        int32_t amp = sat16(((int32_t)(int16_t)e * (int16_t)g) >> 15);
        amp = (amp < 0 ? sat16(-amp) : amp) >> 2;
        p->env = lanes_max(lanes_mul(p->env, k[K_KT] & 0xffff), pack(amp, amp) & mask);
        p->penv = lanes_mul(p->penv, p->pdecay & 0xffff);
        p->pthr += (uint32_t)k[K_DPTHR];
        if ((e ^ g) < p->pthr) pop_event(p, k, e);
        int32_t x = lanes_mul2(LANES(p->env, p->penv, +), pack((int32_t)e >> 16, (int32_t)p->g >> 16));
        int32_t d = LANES(x, p->hp, -), kh = lanes_mul(d, k[K_KT] >> 16);
        p->hp = LANES(p->hp, kh, +);
        d = LANES(LANES(d, kh, -), p->lp, -);
        p->lp = LANES(p->lp, lanes_mul(d, k[K_KL] & 0xffff), +);
        int32_t lp = p->lp, sw = pack((int16_t)lp, lp >> 16);
        int32_t m = pack(((lp >> 16) + (sw >> 16)) >> 1, ((int16_t)lp + (int16_t)sw) >> 1);
        int32_t side = pack(((lp >> 16) - (sw >> 16)) >> 1, ((int16_t)lp - (int16_t)sw) >> 1);
        int32_t o = LANES(m, lanes_mul(side, k[K_KL] >> 16), +);
        o = LANES(o, pack(p->t >> 16, p->t >> 16), +);
        p->t += p->dt;
        p->dt += k[K_DDT];
        p->c += k[K_DC];
        o = lanes_mul(o, p->c >> 16);
        int32_t prev = p->prev;
        out[2 * i] = pack(((prev >> 16) + (o >> 16)) >> 1, ((int16_t)prev + (int16_t)o) >> 1);
        out[2 * i + 1] = p->prev = o;
    }
}

#define CRACKLE crackle_c

/* ---- pass 4: the output -------------------------------------------------------------------------------------- */

typedef struct Output {
    fract32 *x;          /* +0: out, the mix */
    const fract32 *rec;  /* +4 */
    const int32_t *dust; /* +8: the crackle (R << 16 | L), 0 none */
    fract32 g, dg, ddg;  /* +12: the record's gain (the compressor's x the makeup, / 32), one step early, its steps */
} Output;

/* The record at its gain, plus the crackle. */
static void output_c(const Output *p)
{
    fract32 *x = p->x, g = p->g, dg = p->dg;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, x += 2) {
        g += dg;
        dg += p->ddg;
        fract32 l = opz_shl_q31(mulk(g, p->rec[2 * i]), 5), r = opz_shl_q31(mulk(g, p->rec[2 * i + 1]), 5);
        if (p->dust) {
            int32_t dust = p->dust[i];
            l = opz_add_q31(l, (int32_t)((uint32_t)dust << 16));
            r = opz_add_q31(r, (int32_t)((uint32_t)dust & 0xffff0000u));
        }
        x[0] = l;
        x[1] = r;
    }
}

#define OUTPUT output_c

#if defined(__bfin__) && !defined(VINYL_NO_ASM)
_Static_assert(__builtin_offsetof(Record, mono) == 56 && __builtin_offsetof(Detect, n) == 44 &&
                   __builtin_offsetof(Output, ddg) == 20 && __builtin_offsetof(Crackle, push) == 48,
               "offsets");
void vinyl_record(Record *p);
void vinyl_detect(Detect *p);
void vinyl_crackle(Crackle *p, int32_t *out, const int32_t *k);
void vinyl_output(const Output *p);
#undef RECORD
#undef DETECT
#undef OUTPUT
#undef CRACKLE
#define CRACKLE vinyl_crackle
#define RECORD vinyl_record
#define DETECT vinyl_detect
#define OUTPUT vinyl_output

#define VI_FN(NAME) ".section .text." NAME ",\"ax\",@progbits\n\t.align 4\n\t.type _" NAME ", STT_FUNC\n_" NAME ":\n"
#define VI_END(NAME) "\t.size _" NAME ", . - _" NAME "\n\t.text\n"

/* Pass 1's top and mono bass, a frame's last 20 instructions: R0, R1 the frame read (left, right); R5 the left
 * one-pole, LR the right one; R6 the top's coefficient. The one-poles reloaded and stored at P2 + 16, the mono bass's
 * at P2 + 56; its cut and one-pole (CL) into R3. The left record out through P4, the right by the next frame's first
 * instruction (from R1); the next frame's mix loaded into R5 (left) and R4, its step and kx (I1) into R2 and R3. */
#define VI_TONE(X1, LR, CL, END)                                                                                      \
    "\tR5 = R0 - R5 (S)" X1 ";\n"                                                                                     \
    "\tR2 = R1 - " LR " (S);\n"                                                                                       \
    "\tR4 = PACK (R2.H, R5.H) || R0 = [P2 + 16] || NOP;\n"                                                            \
    "\tR5 = PACK (R2.L, R5.L) || R1 = [P2 + 20] || NOP;\n"                                                            \
    "\tR5 = R5 >> 1 (V) || R3 = " CL " || NOP;\n"                                                                    \
    "\tR2.L = R6.L >> 1;\n"                                                                                           \
    "\tA1 = R6.H * R5.H, A0 = R6.H * R5.L (IS);\n"                                                                    \
    "\tA1 += R4.H * R2.L, A0 += R4.L * R2.L (IS);\n"                                                                  \
    "\tA1 = A1 >>> 14 || R2 = [P2 + 56] || NOP;\n"                                                                    \
    "\tA0 = A0 >>> 14;\n"                                                                                             \
    "\tR5 = (A1 += R6.H * R4.H), R4 = (A0 += R6.H * R4.L);\n"                                                         \
    "\tR0 = R0 + R4 (S);\n"                                                                                           \
    "\tR1 = R1 + R5 (S) || [P2 + 16] = R0 || NOP;\n"                                                                  \
    "\tR4.L = R0.H - R1.H (S) || [P2 + 20] = R1 || NOP;\n"                                                            \
    "\tR4.L = R4.L - R2.H (S);\n"                                                                                     \
    "\tR5 = R4.L * R3.L;\n"                                                                                           \
    "\tR2 = R2 + R5 (S);\n"                                                                                           \
    "\tR3.L = R2.H * R3.H (T) || [P2 + 56] = R2 || R5 = [I0 ++];\n"                                                   \
    "\tR0.H = R0.H - R3.L (S) || R4 = [I0 ++] || R2 = [I1 ++];\n"                                                     \
    END ":\tR1.H = R1.H + R3.L (S) || [P4 ++] = R0 || R3 = [I1 ++];\n"

/* Pass 1, its runs (Record's runs) in turn. A frame starts with the mix in R5 (left) and R4, packed into the line
 * through I2 and I3 (its copy, RING frames on), and stores the frame before's right record (P4 starts a word before
 * out). R7 the delay or the read point, R6 the top's coefficient; I1 reads Record's dk, mk, then the next frame's step
 * and kx into R2 and R3 (circular, from dk: a run's first step set before it, kx loaded once); P3 the runs. The line is
 * in the pool (DDR): no other memory access shares an instruction with its stores (a store to DDR beside one can hang
 * the core), and a CSYNC follows the loops (dev/docs/open-questions.md, Q-buffer). */
__asm__(VI_FN("vinyl_record")
        "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R6;\n\t[--SP] = R7;\n\t[--SP] = P3;\n\t[--SP] = P4;\n\t[--SP] = P5;\n"
        "\tP2 = R0;\n"
        "\tR0 = [P2 + 0];\n\tB0 = R0;\n\tI0 = R0;\n\tR0 = 512 (X);\n\tL0 = R0;\n"
        "\tP4 = [P2 + 4];\n\tP4 += -4;\n\tP5 = [P2 + 8];\n"
        "\tR0 = P5;\n\tB2 = R0;\n\tR2 = 1024 (X);\n\tL2 = R2;\n\tL3 = R2;\n\tR2 = R0 + R2;\n\tB3 = R2;\n"
        "\tR3 = [P2 + 12];\n\tR3 <<= 2;\n\tR0 = R0 + R3;\n\tI2 = R0;\n\tR2 = R2 + R3;\n\tI3 = R2;\n"
        "\tR0 = P2;\n\tR0 += 24;\n\tB1 = R0;\n\tR0 += 8;\n\tI1 = R0;\n\tR0 = 16 (X);\n\tL1 = R0;\n"
        "\tR6 = [P2 + 40];\n\tR3 = [P2 + 28];\n"
        "\tR5 = [I0 ++];\n\tR4 = [I0 ++];\n"
        "\tP3 = [P2 + 44];\n"
        "1:\tR7 = [P3 + 8];\n"
        "\tR2 = [P3 + 12];\n\t[P2 + 24] = R2;\n"
        "\tP1 = [P3 + 4];\n"
        "\tR0 = [P3 + 0];\n"
        "\tP3 += 16;\n"
        "\tCC = R0 == 0;\n\tIF CC JUMP 3f;\n"
        /* NORMAL, CLAMP: frame k (EXTRACT) and the one after, at the weight v (the read point's fraction / 2) of the
         * later */
        "\tLSETUP(4f, 2f) LC0 = P1;\n"
        "4:\tR0 = PACK (R4.H, R5.H) || [P4 ++] = R1 || R5 = [I1 ++];\n"
        "\tR7 = R7 + R2 (NS) || [I2 ++] = R0 || NOP;\n"
        "\tR1 = EXTRACT (R7, R3.L) (Z) || [I3 ++] = R0 || NOP;\n"
        "\tP1 = R1;\n"
        "\tP0 = P5 + (P1 << 2);\n"
        "\tR6 = R6 + R5 (NS) || R4 = [P0 ++] || NOP;\n"
        "\tR2.L = R7.L >> 1 || R5 = [P0] || NOP;\n"
        "\tA1 = R5.H * R2.L, A0 = R5.L * R2.L (IS);\n"
        "\tA1 -= R4.H * R2.L, A0 -= R4.L * R2.L (IS) || R5 = [P2 + 16] || NOP;\n"
        "\tR1 = (A1 -= R4.H * R3.H), R0 = (A0 -= R4.L * R3.H) (IS) || R2 = [P2 + 20] || NOP;\n"
        VI_TONE("", "R2", "[I1 ++]", "2")
        "7:\tR0 = [P2 + 48];\n\tR0 += -1;\n\t[P2 + 48] = R0;\n\tCC = R0 == 0;\n\tIF !CC JUMP 1b;\n"
        "\t[P4] = R1;\n\t[P2 + 40] = R6;\n"
        "\tR0 = 0;\n\tL0 = R0;\n\tL1 = R0;\n\tL2 = R0;\n\tL3 = R0;\n"
        "\tP5 = [SP ++];\n\tP4 = [SP ++];\n\tP3 = [SP ++];\n\tR7 = [SP ++];\n\tR6 = [SP ++];\n\tR5 = [SP ++];\n\tR4 = [SP ++];\n"
        "\tCSYNC;\n\tRTS;\n"
        /* AGE0, START: the mix x (32768 - f) / 65536 (its low half first) + before x f, f the delay / 2; the frame
         * before from the line's copy */
        "3:\tR0 = I3;\n\tR0 += -4;\n\tP0 = R0;\n\tR0 = [P0];\n\t[P2 + 52] = R0;\n"
        "\tLSETUP(5f, 2f) LC0 = P1;\n"
        "5:\tR0 = PACK (R4.H, R5.H) || [P4 ++] = R1 || NOP;\n"
        "\tR1 = PACK (R4.L, R5.L) || [I2 ++] = R0 || NOP;\n"
        "\tR7 = R7 + R2 (NS) || [I3 ++] = R0 || NOP;\n"
        "\tR2.L = R7.L >> 1 || R4 = [P2 + 52] || R5 = [I1 ++];\n"
        "\tR6 = R6 + R5 (NS) || [P2 + 52] = R0 || NOP;\n"
        "\tR5.L = R3.H - R2.L (NS);\n"
        "\tA1 = R1.H * R5.L, A0 = R1.L * R5.L (FU);\n"
        "\tA1 = A1 >>> 16 || R5 = [P2 + 16] || NOP;\n"
        "\tA0 = A0 >>> 16;\n"
        "\tA1 += R4.H * R2.L, A0 += R4.L * R2.L (IS);\n"
        "\tA1 -= R0.H * R2.L, A0 -= R0.L * R2.L (IS) || R4 = [P2 + 20] || NOP;\n"
        "\tR1 = (A1 -= R0.H * R3.H), R0 = (A0 -= R0.L * R3.H) (IS);\n"
        VI_TONE("", "R4", "[I1 ++]", "2")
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

/* Pass 3, a step (two frames): 38 instructions and the two random numbers' multiplies' extra cycles. R6 and R5 the
 * random numbers (e, g); P2 the states (+0..36, reloaded and stored each step), the pops' threshold read through I1;
 * I0 reads the constants in turn (circular); P1 writes the step's two frames at the next step's start (from two words
 * before out), into the pool (DDR): no other memory access beside those stores (a store to DDR beside one can hang the
 * core), and a CSYNC after the loop (dev/docs/open-questions.md, Q-buffer). A pop (label 7) runs between its threshold
 * and the sum, then comes back (label 3). */
__asm__(VI_FN("vinyl_crackle")
        "\t[--SP] = R4;\n\t[--SP] = R5;\n\t[--SP] = R6;\n\t[--SP] = R7;\n"
        "\tP2 = R0;\n\tR0 += 12;\n\tI1 = R0;\n"
        "\tB0 = R2;\n\tI0 = R2;\n\tR0 = 32 (X);\n\tL0 = R0;\n"
        "\tP1 = R1;\n\tP1 += -8;\n"
        "\tR6 = [P2 + 40];\n\tR5 = [P2 + 44];\n"
        "\tR1 = [I0 ++];\n\tR2 = [I0 ++];\n"
        "\tP0 = 32 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P0;\n"
        "1:\tR6 *= R1;\n"
        "\tR6 = R6 + R2 (NS) || [P1 ++] = R0 || NOP;\n"
        "\tR5 *= R1;\n"
        "\tR5 = R5 + R2 (NS) || [P1 ++] = R3 || NOP;\n"
        "\tR4 = PACK (R5.H, R6.H) || R0 = [P2 + 0] || R7 = [I0 ++];\n"
        "\tR4 = R4 -|- R7 (S) || R1 = [P2 + 4] || R7 = [I0 ++];\n"
        "\tR4 = R4 >>> 15 (V) || R2 = [P2 + 8] || NOP;\n"
        "\tR3.H = R6.L * R5.L, R3.L = R6.L * R5.L (T);\n"
        "\tR3 = ABS R3 (V);\n"
        "\tR3 = R3 >>> 2 (V);\n"
        "\tR3 = R3 & R4;\n"
        "\tR0.H = R0.H * R7.L, R0.L = R0.L * R7.L (T);\n"
        "\tR0 = MAX (R0, R3) (V) || R4 = [I0 ++] || NOP;\n"
        "\tR1.H = R1.H * R2.L, R1.L = R1.L * R2.L (T) || [P2 + 0] = R0 || R2 = [I1];\n"
        "\tR3 = R6 ^ R5;\n"
        "\tR2 = R2 + R4 (NS);\n"
        "\tCC = R3 < R2 (IU);\n"
        "\tIF CC JUMP 7f;\n"
        "3:\tR3 = R0 +|+ R1 (S) || [P2 + 12] = R2 || NOP;\n"
        "\tR4 = PACK (R6.H, R5.H) || [P2 + 4] = R1 || NOP;\n"
        "\tR3.H = R3.H * R4.H, R3.L = R3.L * R4.L (T) || R0 = [P2 + 16] || NOP;\n"
        "\tR4 = R3 -|- R0 (S) || R2 = [P2 + 20] || NOP;\n"
        "\tR1.H = R4.H * R7.H, R1.L = R4.L * R7.H (T) || R7 = [I0 ++] || NOP;\n"
        "\tR0 = R0 +|+ R1 (S);\n"
        "\tR4 = R4 -|- R1 (S) || [P2 + 16] = R0 || NOP;\n"
        "\tR4 = R4 -|- R2 (S);\n"
        "\tR4.H = R4.H * R7.L, R4.L = R4.L * R7.L (T);\n"
        "\tR2 = R2 +|+ R4 (S);\n"
        "\tR3 = PACK (R2.L, R2.H) || [P2 + 20] = R2 || NOP;\n"
        "\tR3 = R2 +|+ R3, R4 = R2 -|- R3 (ASR) || R0 = [P2 + 24] || NOP;\n"
        "\tR4.H = R4.H * R7.H, R4.L = R4.L * R7.H (T) || R1 = [P2 + 28] || NOP;\n"
        "\tR3 = R3 +|+ R4 (S) || R2 = [I0 ++] || NOP;\n"
        "\tR4 = PACK (R0.H, R0.H) || R7 = [P2 + 36] || NOP;\n"
        "\tR3 = R3 +|+ R4 (S) || R4 = [P2 + 32] || NOP;\n"
        "\tR0 = R0 + R1 (NS);\n"
        "\tR1 = R1 + R2 (NS) || [P2 + 24] = R0 || R2 = [I0 ++];\n"
        "\tR4 = R4 + R2 (NS) || [P2 + 28] = R1 || NOP;\n"
        "\tR3.H = R3.H * R4.H, R3.L = R3.L * R4.H (T) || [P2 + 32] = R4 || R1 = [I0 ++];\n"
        "2:\tR0 = R7 +|+ R3, R7 = R7 -|- R3 (ASR) || [P2 + 36] = R3 || R2 = [I0 ++];\n"
        "\t[P1 ++] = R0;\n\t[P1] = R3;\n"
        "\t[P2 + 40] = R6;\n\t[P2 + 44] = R5;\n"
        "\tR0 = 0;\n\tL0 = R0;\n"
        "\tR7 = [SP ++];\n\tR6 = [SP ++];\n\tR5 = [SP ++];\n\tR4 = [SP ++];\n"
        "\tCSYNC;\n\tRTS;\n"
        /* a pop: g steps again; its strength (R3), the gain, the balance from e (R2), both lanes into the pops'
         * envelope, its decay, its thump */
        "7:\t[P2 + 12] = R2;\n\t[P2 + 4] = R1;\n"
        "\tP0 = B0;\n"
        "\tR2 = [P0 + 0];\n\tR5 *= R2;\n\tR2 = [P0 + 4];\n\tR5 = R5 + R2;\n"
        "\tR3 = R5 >> 17;\n\tR3 *= R3;\n\tR3 >>= 15;\n"
        "\tR2 = 31232 (X);\n\tR3 *= R2;\n\tR3 >>= 15;\n\tR2 = 1536 (X);\n\tR3 = R3 + R2;\n"
        "\tR2 = [P0 + 32];\n\tR3 *= R2;\n\tR3 >>= 14;\n"
        "\tR2 = R6.L (X);\n\tR4 = [P0 + 36];\n\tR2 *= R4;\n\tR2 >>>= 15;\n"
        "\tR0 = 0;\n"
        "\tR4 = MIN (R2, R0);\n\tR4 *= R3;\n\tR4 >>>= 15;\n\tR4 = R4 + R3;\n"
        "\tR2 = -R2;\n"
        "\tR7 = MIN (R2, R0);\n\tR7 *= R3;\n\tR7 >>>= 15;\n\tR7 = R7 + R3;\n"
        "\tR4 = PACK (R7.L, R4.L);\n"
        "\tR1 = [P2 + 4];\n\tR1 = MAX (R1, R4) (V);\n"
        "\tR2 = R5 >> 8;\n\tR4 = 63 (X);\n\tR2 = R2 & R4;\n\tR2 <<= 5;\n\tR4 = 0x7680 (X);\n\tR2 = R2 + R4;\n"
        "\tR2 *= R2;\n\tR2 >>= 15;\n\t[P2 + 8] = R2;\n"
        "\tR2 = [P0 + 40];\n\tR3 *= R2;\n\tR3 >>= 15;\n\tR3 <<= 16;\n"
        "\tR2 = -R3;\n\tCC = BITTST (R5, 0);\n\tIF !CC R3 = R2;\n"
        "\tR2 = [P2 + 48];\n\tR2 = R2 + R3 (S);\n\t[P2 + 48] = R2;\n"
        "\tR0 = [P2 + 0];\n\tR7 = [P0 + 12];\n\tR2 = [P2 + 12];\n"
        "\tJUMP 3b;\n" VI_END("vinyl_crackle"));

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
        "\tR4 = R5 << 16;\n"
        "\tR2 = R2 + R4 (S);\n"
        "\tR5 = PACK (R5.H, R4.L) || [I2 ++] = R2 || NOP;\n"
        "5:\tR3 = R3 + R5 (S);\n"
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

static inline fract32 comp_rate(int32_t tenths)
{
    /* 1 - exp(-block duration / time constant), in tenths of a millisecond. */
    uint32_t e = tenths ? opz_exp2_q16(-1372132 / tenths) : 0;
    return e ? (fract32)((65536u - e) << 15) : OPZ_ONE;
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

/* opz_mul_q31 out of line, for the per-block maths: fewer bytes in the 5 KB slot. */
__attribute__((noinline)) static fract32 mul(fract32 a, fract32 b)
{
    return opz_mul_q31(a, b);
}

/* The thump turning and decaying (70 Hz, 20 ms) over 16 and 32 steps (Q31). */
static const fract32 k_turn[2][2] = { { 0x7534bdf6, 0x26bad22a }, { 0x5f9a838c, 0x46ed72f4 } };

/* z x k, complex (Q31). */
__attribute__((noinline)) static void turn(const fract32 *z, const fract32 *k, fract32 *r)
{
    r[0] = opz_sub_q31(opz_mul_q31(z[0], k[0]), opz_mul_q31(z[1], k[1]));
    r[1] = opz_add_q31(opz_mul_q31(z[0], k[1]), opz_mul_q31(z[1], k[0]));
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

/* The squash: the block's gain (Q16) from its loudness (pass 2's K-weighted dry energy), in log2 of energy (Q16, a
 * unit 3.01 dB; 28 a full-scale sine): over the threshold at 1 - 1 / ratio through a soft knee; the gain reduction
 * smoothed by attack and release, scaled by strength; part of the signal (Parallel) left as it is. */
static uint32_t squash(State *s, int32_t energy, fract32 strength)
{
    int32_t knee = opz_tweak(OPZ_TWEAK_KNEE) * 2177; /* tenths of dB to log2 of energy, Q16 */
    int32_t gr = 0;
    if (energy >= GATE) {
        int32_t o = log2_q16(energy) + (2 << 16) - opz_tweak(OPZ_TWEAK_THRESHOLD) * 2177; /* log2_q16: log2 - 30 */
        if (2 * o >= knee)
            gr = o;
        else if (2 * o > -knee) {
            int32_t t = (o + knee / 2) >> 8, inverse = knee ? 0x7fffffff / knee : 0; /* (o + knee / 2)^2 / (2 knee) */
            gr = t * ((t * inverse) >> 16);
        }
        gr = opz_mul_q31(gr, (32768 - 3276800 / opz_tweak(OPZ_TWEAK_RATIO)) << 16);
    }
    fract32 k = gr > s->envelope ? comp_rate(opz_tweak(OPZ_TWEAK_ATTACK)) : comp_rate(opz_tweak(OPZ_TWEAK_RELEASE));
    s->envelope += opz_mul_q31(k, gr - s->envelope);
    uint32_t g = opz_exp2_q16(-(opz_mul_q31(s->envelope, strength) >> 1));
    uint32_t dry = (uint32_t)opz_tweak(OPZ_TWEAK_PARALLEL) * 65536u / 100u;
    return dry + (((g >> 1) * (65536u - dry)) >> 15);
}

/* A one-pole's coefficient for a cutoff in Hz (Q31): 1 - e^(-2 pi f / 44100). Per block. */
static inline fract32 pole(int32_t hz)
{
    return (fract32)((65536u - opz_exp2_q16(-(hz * 13471) / 1000)) << 15);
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

/* Optimised for size: the slot is 5 KB, and this runs once a block. */
__attribute__((optimize("Os"))) void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in,
                                                fract32 *out, fract32 gain)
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

    fract32 wow = s->wow_depth, flutter = s->flutter_depth, crackle = s->crackle, worn = s->worn;
    s->wow_depth = mul(warp, opz_tweak(OPZ_TWEAK_WOW) * (82 << 16) / 100);
    s->flutter_depth = mul(warp, opz_tweak(OPZ_TWEAK_FLUTTER) * (10 << 16) / 100);
    s->crackle = percent(opz_tweak(OPZ_TWEAK_CRACKLE));
    s->worn = s->worn_to;
    fract32 dwow = per_frame(s->wow_depth - wow);
    fract32 dflutter = per_frame(s->flutter_depth - flutter);
    int playing = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_PLAYING, 0)) > 0;
    int crackling = playing && (worn || s->worn);
    if (!crackling) {
        s->dust.env = s->dust.penv = s->dust.hp = s->dust.lp = s->dust.prev = 0;
        s->thump[0] = s->thump[1] = 0;
    }

    /* Pass 1. Wow and flutter's delay is exact at the block's edges (to an even step) and a line between. */
    uint32_t from = s->delay, to = wobble(s, wow + 64 * dwow, flutter + 64 * dflutter, 63);
    s->wow += 64u * 54106u; /* one turn at 33 1/3 RPM */
    s->flutter += 64u * 700000u;
    int32_t step = (int32_t)to - (int32_t)from;
    step = ((step + ((step >> 31) & 127)) >> 7) * 2; /* / 64, even, rounded towards 0 */
    s->delay = from + (uint32_t)(OPZ_BLOCK_FRAMES * step);
    fract32 frames[2 * OPZ_BLOCK_FRAMES + 3], *rec = frames + 1; /* a word before (pass 1), a frame after */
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
    /* The top closes from open to its cutoff and the mono bass comes in over Wear's first half. */
    fract32 shut = mul(character, OPZ_ONE - pole(opz_tweak(OPZ_TWEAK_TOP)));
    int32_t mono = opz_tweak(OPZ_TWEAK_MONO);
    Record rp = { x, rec, s->line, (int32_t)w, { s->low[0], s->low[1] }, 0, 0x80001008u, per_frame(s->shut - shut),
                  pack(character >> 17, mono ? pole(mono) >> 16 : 0), OPZ_ONE - s->shut, runs, nruns, 0, s->mono };
    RECORD(&rp);
    s->shut = shut;
    s->low[0] = rp.low[0];
    s->low[1] = rp.low[1];
    s->mono = rp.mono;

    s->write = (w + OPZ_BLOCK_FRAMES) & (RING - 1u);
    s->filled = filled + OPZ_BLOCK_FRAMES < RING - 1u ? filled + OPZ_BLOCK_FRAMES : RING - 1u;

    /* Pass 2, not on a start's first block (the loudness averages, from 0, follow over 0.37 s) nor at Wear 0 (a stop:
     * nothing to follow). */
    int automatic = opz_tweak(OPZ_TWEAK_MAKEUP_MODE), detecting = !starting && wear, measuring = automatic && detecting;
    if (!automatic) s->makeup = s->goal = UNITY;
    Detect dp = { s->line, rec, (int32_t)(w << 2), { DET_HP2, DET_GAIN << 16 | DET_SHELF, DET_GAIN << 16 | DET_SHELF },
                  { s->det_low[0], s->det_low[1] }, s->det_shelf, 0, 0, OPZ_BLOCK_FRAMES };
    if (detecting) {
        DETECT(&dp);
        s->det_low[0] = dp.low[0];
        s->det_low[1] = dp.low[1];
        s->det_shelf = dp.shelf;
    }

    /* The squash, on the dry mix's loudness; a manual makeup scaled with it. */
    fract32 strength = mul(character, percent(opz_tweak(OPZ_TWEAK_COMPRESSION)));
    fract32 makeup = 0x40000000; /* half scale; auto makes up after the whole chain, below */
    if (!automatic) makeup = opz_lerp(makeup, (fract32)(db_gain(opz_tweak(OPZ_TWEAK_MAKEUP)) << 14), strength);
    fract32 level = s->gain, wanted = (fract32)opz_mul_u32_shr16((uint32_t)makeup, squash(s, dp.dry, strength));
    fract32 dlevel = (wanted - level) / OPZ_BLOCK_FRAMES;
    s->gain = wanted;

    /* Pass 3: the crackle, into the pool after the line and two spare words (the stack stays within 1 KB). */
    int32_t *crk = s->line + 2 * RING + 2;
    if (crackling) {
        /* Dust patches: the ticks' rate follows a level that moves to a new random target every 50 to 240 ms. */
        Crackle *cp = &s->dust;
        if (--s->bcount <= 0) {
            cp->g = cp->g * LCG_A + LCG_C;
            s->btarget = (int32_t)(cp->g >> 17);
            s->bcount = 34 + (int32_t)((cp->g >> 7) & 127u);
        }
        s->burst += (s->btarget - s->burst) >> 3;
        int32_t bursts = opz_tweak(OPZ_TWEAK_BURSTS) * 327, l2 = (s->burst * s->burst) >> 15;
        int32_t rate = ((32768 - bursts) >> 3) + (((bursts >> 3) * 3 * l2) >> 15); /* x the mean rate, Q12 */
        uint32_t chance = ((uint32_t)opz_tweak(OPZ_TWEAK_TICKS) * 194783u) >> 16;   /* a step's, x 65536 */
        chance = (uint32_t)mul((fract32)(((chance * (uint32_t)rate) >> 12) << 15), s->worn) >> 15;
        int32_t thr = (int32_t)chance - 32768;
        fract32 density = opz_tweak(OPZ_TWEAK_DENSITY) * (0x80000000u / 44100u);
        uint32_t pthr = 4u * (uint32_t)mul(worn, density), pthr1 = 4u * (uint32_t)mul(s->worn, density);
        fract32 c = mul(worn, crackle) >> 1, c1 = mul(s->worn, s->crackle) >> 1;
        /* The thump over the block: a parabola through its value now, in 16 steps and in 32. */
        fract32 z[2], v0 = s->thump[1];
        turn(s->thump, k_turn[0], z);
        fract32 v1 = z[1];
        turn(s->thump, k_turn[1], z);
        fract32 v2 = z[1];
        fract32 bend = ((v0 >> 2) - (v1 >> 1) + (v2 >> 2)) >> 7, slope = ((((v1 >> 1) - (v0 >> 1)) >> 3)) - 16 * bend;
        int32_t stereo = opz_tweak(OPZ_TWEAK_STEREO) * 327;
        const int32_t k[K_COUNT] = {
            LCG_A,
            LCG_C,
            pack(thr, thr),
            pack((int32_t)(65536u - opz_exp2_q16(-(opz_tweak(OPZ_TWEAK_LOW_CUT) * 26942) / 1000)) >> 1,
                 (int32_t)(opz_exp2_q16(-428797 / opz_tweak(OPZ_TWEAK_TICK_LENGTH)) >> 1)),
            ((int32_t)pthr1 - (int32_t)pthr) >> 5,
            pack(stereo, (int32_t)(65536u - opz_exp2_q16(-(opz_tweak(OPZ_TWEAK_HIGH_CUT) * 26942) / 1000)) >> 1),
            2 * bend,
            (c1 - c) >> 5,
            (int32_t)(opz_exp2_q16(opz_tweak(OPZ_TWEAK_POPS) * 10885) >> 4),
            (26214 * stereo) >> 15,
            opz_tweak(OPZ_TWEAK_THUMP) * 327,
        };
        cp->pthr = pthr;
        cp->t = v0;
        cp->dt = slope + bend;
        cp->c = c;
        cp->push = 0;
        CRACKLE(cp, crk, k);
        s->thump[0] = opz_add_q31(z[0], cp->push);
        s->thump[1] = v2;
    }

    /* Pass 4. The record's gain: the compressor's, times (auto) the makeup, eased in over the first sixteenth of Wear
     * so its return to zero always meets the dry mix. */
    fract32 g = UNITY, dg = 0;
    if (automatic) {
        fract32 ease = opz_shl_q31(character, 3), makeup = s->makeup, dmakeup = (s->goal - makeup) / OPZ_BLOCK_FRAMES;
        g = UNITY + mul(makeup - UNITY, ease);
        dg = mul(dmakeup, ease);
    }
    Output op = { x, rec, crackling ? crk : 0, 0, 0, 0 };
    product(level, dlevel, g, dg, &op.g, &op.dg, &op.ddg);
    OUTPUT(&op);

    if (measuring) {
        /* Auto makeup: Vinyl's output (compression and tone together, not the crackle) keeps the dry mix's loudness,
         * followed over 0.37 s and held through silence. The detector heard the record before its gain: add the
         * block's (its middle, x 4). */
        fract32 mid = level + (wanted - level) / 2;
        int32_t wet = opz_shl_q31(mul(mul(dp.wet, mid), mid), 4);
        s->dry_avg += (dp.dry - s->dry_avg) >> 8;
        s->wet_avg += (wet - s->wet_avg) >> 8;
        s->makeup = s->goal;
        /* Louder than the dry mix by Loudness, in with Wear's first half. */
        uint32_t lift = 65536u + opz_mul_u32_shr16(opz_exp2_q16(opz_tweak(OPZ_TWEAK_LOUDNESS) * 2177) - 65536u,
                                                   (uint32_t)character >> 15);
        uint32_t dry = opz_mul_u32_shr16((uint32_t)s->dry_avg, lift);
        s->goal = match(dry > 0x7fffffffu ? 0x7fffffff : (int32_t)dry, s->wet_avg, s->goal);
    }

    if (!wear) {
        s->filled = 0;
        s->delay = 0;
        s->envelope = s->low[0] = s->low[1] = 0;
        s->shut = s->mono = 0;
        s->gain = 0x40000000;
        s->det_low[0] = s->det_low[1] = s->det_shelf = 0;
        s->dry_avg = s->wet_avg = 0;
        s->makeup = s->goal = UNITY;
    }
#if defined(__bfin__)
    /* Passes 1 and 3 wrote the pool (DDR): CSYNC before the OS runs on (dev/docs/open-questions.md, Q-buffer). */
    __asm__ volatile("CSYNC;" ::: "memory");
#endif
}

OPZ_EXPORTS_FX();
