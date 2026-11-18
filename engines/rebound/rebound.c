/*
 * rebound — a stereo ping pong delay for the OP-Z's FX1 and FX2 tracks: the echoes bounce from one side to the other,
 * timed by the track's FX timing like TE's delay.
 *
 *   P1     feedback  one echo (0) .. long trails (255): each echo is the previous one x 0.92 P1, through the loop's
 *                    soft clip (the saturation tweak) and the tone filter, so it never runs away
 *   P2     tone      the repeats' one-pole low-pass, as TE's delay: 117 Hz (dark) at 0 .. flat (bright) at 255
 *   time   the FX timing (sequencer key 2: 1/128 .. 4 bars, 1-10 sixteenths; notes 53-76 on the FX track set it) at
 *          the tempo (key 4; pitch bend shifts it by up to 64 BPM); changes glide over ~0.37 s, as TE's delay
 *   pan    the echoes' left/right balance, as TE's effects (opz_balance): left = min(2(1 - p), 1), right = min(2p, 1)
 *   level  output level, times the FX track's mixer gain and mute (`gain`); pan and level ramp a quarter per block
 *
 * Tweaks (plug.json): spread (how far the echoes swing), start (the first echo's side), offset (the second side's
 * delay against the first: a dotted or swung feel), saturation (soft clipping in the loop), low cut (a high-pass in
 * the loop: the repeats lose their low end instead of piling up mud) and wow (tape-like drift).
 *
 * Wet only, like TE's effects: the OS adds each sending track's dry signal by the FX track's byte 12 (dry level).
 *
 * Two mono lines in the effect's pool (memRequest 2 MB: 11.88 s per line on FX1; FX2's pool is 256 KB, so 1.48 s
 * there: the time clamps to what fits). The input (L + R) / 2 plus B's echo x feedback, low cut and soft clipped, goes
 * into line A; A's echo plays on the start side and, x feedback, goes into line B; B's echo plays on the other side. The lines
 * are interleaved (A and B side by side in each frame), written backwards and followed by a guard frame (a copy of
 * frame 0) so a read never wraps between its two frames. The pool still holds the previous plug's bytes and is never cleared: until a line is full, a tap reads
 * silence wherever it would reach past what was written since init.
 *
 * Integers only: Q15 audio (int16 in the lines) with 16 x 16 multiplies, the tone filters' states in Q30; no division
 * per sample, per-track data in `state`.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_shape.h"
#include "opz_tweak.h"

#define MEM_BYTES    OPZ_FX1_POOL_BYTES          /* 2 MB: FX1's whole pool */
#define FRAC         12                          /* fraction bits of the delays and read positions */
#define FB_MAX       0x75c28f5c                  /* 0.92 */
#define PCT          21474836                    /* 1 % in Q31 */
#define WOW_FRAMES   96                          /* the wow's swing at 100 %, frames (2.2 ms) */
#define WOW_INC      3428183u                    /* 0.55 Hz, per block */
#define FLUTTER_INC  40514000u                   /* 6.5 Hz, per block */
#define START_TIMING 5                           /* 3/16: the default FX timing of every project */
#define MIN_FRAMES   (2 + WOW_FRAMES)            /* the shortest delay: reads stay behind the write head */

/* FX timing index -> frames at 1 BPM: 44100 * 60 * 4 * (the note as a fraction of a whole note); divided by the
 * tempo per block. White keys 1/128 .. 4 bars, black keys 1..10 sixteenths (dev/docs/host.md "FX tracks"). */
static const int32_t k_frames_1bpm[24] = {
    82688,   661500,   110250,  1323000, 165375,  1984500, 220500,   330750,
    2646000, 441000,   3307500, 882000,  1764000, 3969000, 3528000,  4630500,
    5292000, 5292000,  10584000, 21168000, 5953500, 31752000, 6615000, 42336000,
};

typedef struct State {
    int16_t *line;      /* the two lines interleaved: A (fed by the input), B (fed by A); NULL on master */
    int32_t frames;     /* frames per line (a multiple of 64), followed by a guard frame: a copy of frame 0 */
    int32_t write;      /* the frame written first in the next block: the lines are written backwards */
    int32_t filled;     /* frames written since init (up to `frames`): older frames are another plug's */
    int32_t delay[2];   /* the lines' delays, frames << FRAC, gliding to their targets */
    int32_t tone[2];    /* the one-pole low-pass on each line's echo, Q30 */
    int32_t low;        /* the low cut's low-pass (subtracted from A's input), Q30 */
    int32_t gain[2];    /* the output gains, left and right, Q15, ramped */
    uint32_t wow, flutter;   /* the drift's phases */
    int32_t drift;      /* the drift at the end of the last block, frames << FRAC */
    int32_t timing, bpm, offset;   /* what the delays below were computed for (bpm 0: not yet) */
    int32_t frames_a, frames_b;   /* the delays' targets, frames */
    int32_t track;
    uint8_t started;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");

static const ModuleCallbackInterface *s_cb;

static int32_t clampi(int32_t v, int32_t lo, int32_t hi) { return v < lo ? lo : v > hi ? hi : v; }

/* Once at boot: FX1's whole pool (FX2's is 256 KB: init sizes the lines by the track). */
uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = MEM_BYTES;
    return 1;
}

/* When an FX track switches to this plug. Interrupts are masked: only the state and the two guard frames are
 * cleared here. */
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->track = (int32_t)track;
    if (track == OPZ_TRACK_MASTER || !mem) return;
    int32_t frames = (int32_t)((track == OPZ_TRACK_FX2 ? OPZ_FX2_POOL_BYTES : MEM_BYTES) / 4);   /* two int16 */
    s->frames = frames - OPZ_BLOCK_FRAMES;                   /* a block's room for the guard frame */
    s->write = s->frames - 1;
    s->line = (int16_t *)mem;
    s->line[2 * s->frames] = 0;                              /* the guard frame reads as silence until frame 0 */
    s->line[2 * s->frames + 1] = 0;
}

/* Notes on an FX track set its timing, as TE's delay does (keys 3 and 2 of the track). params may be NULL. */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)velocity; (void)params;
    State *s = state;
    if (note < 53 || note > 76) return;
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_HAS_FX_TIMING, s->track), 1);
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_FX_TIMING, s->track), note - 53);
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/* d x c's top half (a Q15 coefficient in a Q31 word): a 32 x 16 fractional product, three instructions on the Blackfin
 * instead of opz_mul_q31's six; the same bits as opz_mul_q31(c & 0xffff0000, d). */
static inline fract32 mul_c15(fract32 c, fract32 d)
{
#if defined(__bfin__)
    fract32 r;
    __asm__("A1 = %1.H * %2.L (M), A0 = %1.H * %2.H;\n\tA1 = A1 >>> 15;\n\t%0 = (A0 += A1);"
            : "=d"(r) : "d"(c), "d"(d) : "A0", "A1");
    return r;
#else
    return opz_mul_q31((fract32)((uint32_t)c & 0xffff0000u), d);
#endif
}

/* Fractional 16 x 16 products of chosen halves (L: bits 0-15, H: 16-31), Q31, saturated like opz_mul16: one
 * instruction each on the Blackfin, where reaching a high half otherwise costs a shift. */
#if defined(__bfin__)
static inline fract32 mul_ll(int32_t a, int32_t b) { fract32 r; __asm__("%0 = %1.L * %2.L;" : "=d"(r) : "d"(a), "d"(b)); return r; }
static inline fract32 mul_lh(int32_t a, int32_t b) { fract32 r; __asm__("%0 = %1.L * %2.H;" : "=d"(r) : "d"(a), "d"(b)); return r; }
static inline fract32 mul_hh(int32_t a, int32_t b) { fract32 r; __asm__("%0 = %1.H * %2.H;" : "=d"(r) : "d"(a), "d"(b)); return r; }
/* Two 16-bit lanes added apart (the gains never leave 0..32767: no carry, no saturation). */
static inline int32_t add2x16(int32_t a, int32_t b) { int32_t r; __asm__("%0 = %1 +|+ %2;" : "=d"(r) : "d"(a), "d"(b)); return r; }
#else
static inline fract32 mul_ll(int32_t a, int32_t b) { return opz_mul16(a, b); }
static inline fract32 mul_lh(int32_t a, int32_t b) { return opz_mul16(a, b >> 16); }
static inline fract32 mul_hh(int32_t a, int32_t b) { return opz_mul16(a >> 16, b >> 16); }
static inline int32_t add2x16(int32_t a, int32_t b)
{
    return (int32_t)(((uint32_t)a & 0xffff0000u) + ((uint32_t)b & 0xffff0000u)) | ((a + b) & 0xffff);
}
#endif

/* Line `lane` (0: A, 1: B) at read position r (frames << FRAC; the lines run backwards, so the next frame is one frame
 * older, the guard frame after the last), linearly interpolated with one 16 x 16 multiply, Q15. */
static inline int32_t tap(const int16_t *lines, uint32_t r, const int lane)
{
    const int16_t *p = lines + 2 * (r >> FRAC);
    int32_t a = p[lane], b = p[lane + 2];
    return a * 32768 + mul_lh((b - a) >> 1, (int32_t)((r << (32 - FRAC)) >> 1));   /* the fraction, Q15, high half */
}

/* Soft clip in the loop, on u's high half (Q15): u - k u^3 (k = d / 3: unity slope at 0, so the feedback's gain stays
 * P1's), Q31. */
static inline fract32 saturate(fract32 u, int32_t k)
{
    if (!k) return u;
    return u - mul_lh(k, mul_hh(mul_hh(u, u), u));
}

/* A glide's step per sample: 1/256 of the way per block, at least 64 units per block, landing exactly. */
static int32_t glide(int32_t *delay, int32_t target)
{
    int32_t diff = target - *delay, step = diff >= 0 ? diff >> 14 : -((-diff) >> 14);
    if (step) return step;
    if (diff >= 64 || diff <= -64) return diff > 0 ? 1 : -1;
    *delay = target;
    return 0;
}

/* A gain's step per frame towards its target (Q15): a quarter of the way per block, never past it; the last 255
 * steps in one jump (0.8 % at most). */
static int32_t ramp(int32_t *g, int32_t target)
{
    int32_t diff = target - *g;
    if (diff < 256 && diff > -256) {
        *g = target;
        return 0;
    }
    return diff >= 0 ? diff >> 8 : -((-diff) >> 8);
}

/* How many of v, v + inc, v + 2 inc, ... (n at most) lie in [lo, hi) before the first that doesn't: a straight line
 * leaves the range once at most, so a bisection finds it. */
static int32_t inside(int32_t v, int32_t inc, int32_t lo, int32_t hi, int32_t n)
{
    if (v < lo || v >= hi) return 0;
    int32_t last = v + (n - 1) * inc;
    if (last >= lo && last < hi) return n;
    int32_t ok = 1, out = n;                                 /* the first ok values are inside, the out-th isn't */
    while (out - ok > 1) {
        int32_t mid = (ok + out) >> 1, x = v + (mid - 1) * inc;
        if (x >= lo && x < hi) ok = mid;
        else out = mid;
    }
    return ok;
}

/* How many of x, x + inc, x + 2 inc, ... (n at most) are on the same side of fq as x: a straight line crosses once
 * at most. Unsigned: the positions stay in [0, 2 fq), below 2^32. */
static int32_t same_side(uint32_t x, int32_t inc, uint32_t fq, int32_t n)
{
    int above = x >= fq;
    if ((x + (uint32_t)((n - 1) * inc) >= fq) == above) return n;
    int32_t ok = 1, out = n;
    while (out - ok > 1) {
        int32_t mid = (ok + out) >> 1;
        if ((x + (uint32_t)((mid - 1) * inc) >= fq) == above) ok = mid;
        else out = mid;
    }
    return ok;
}

/* One tap through a block: where it reads its line (from `on` to `off`; silence elsewhere), its first read position
 * (unwrapped: below 2 fq) and step, and where the position wraps round the line. */
typedef struct Tap {
    uint32_t first;
    int32_t inc, on, off, wrap;
} Tap;

static void plan_tap(Tap *t, int32_t w, int32_t back, int32_t inc, int32_t frames, int32_t filled)
{
    uint32_t fq = (uint32_t)frames << FRAC;
    int32_t v = back + inc + (1 << FRAC);                    /* the first read's distance behind the write head */
    t->inc = inc;
    t->first = ((uint32_t)w << FRAC) + (uint32_t)v;          /* frame w - i reads at first + i inc, minus fq above */
    t->on = 0;
    t->off = OPZ_BLOCK_FRAMES;
    t->wrap = OPZ_BLOCK_FRAMES;
    if (filled < frames) {          /* frame i reads age v_i >> FRAC: written if <= filled + i (the next is the guard) */
        int32_t lim = (filled + 1) << FRAC;
        if (v < lim) t->off = inside(v, inc, INT32_MIN, lim, OPZ_BLOCK_FRAMES);
        else t->on = inside(v, inc, lim, INT32_MAX, OPZ_BLOCK_FRAMES);
        return;                     /* reading only what was written, it never wraps before the line is full */
    }
    t->wrap = same_side(t->first, inc, fq, OPZ_BLOCK_FRAMES);
}

/* The tap's read position (before the first step) and step for a segment starting at frame i. Where its line holds
 * another plug's audio (only before the line is full) it reads the guard frame, still silent then, without moving. */
static void seg_tap(const Tap *t, int32_t i, uint32_t fq, uint32_t *r, int32_t *inc)
{
    if (i < t->on || i >= t->off) {
        *r = fq;
        *inc = 0;
        return;
    }
    uint32_t x = t->first + (uint32_t)(i * t->inc);
    if (x >= fq) x -= fq;
    *r = x - (uint32_t)t->inc;
    *inc = t->inc;
}

typedef struct Run {
    const fract32 *in;
    fract32 *out;
    int16_t *wp;                /* the frame written next, walking down */
    uint32_t ra, rb;            /* read positions, frames << FRAC */
    int32_t ia, ib;             /* their steps per frame */
    int32_t ya, yb;             /* the tone filters, Q30 */
    int32_t yl;                 /* the low cut's low-pass, Q30 */
    int32_t g, gs;              /* the output gains, Q15: A's echo in the high half, B's in the low; their steps */
} Run;

/* Two Q15 constants in one register: hi in the high half (for mul_c15, mul_lh), lo in the low half (mul_ll): the
 * sample loop holds fewer registers and keeps its hardware loop. */
static inline int32_t pack(int32_t hi, int32_t lo) { return (int32_t)(((uint32_t)hi << 16) | ((uint32_t)lo & 0xffffu)); }

/* n frames of the ping pong; A's echo on channel ca, B's on cb; the low cut when `cut`, a constant on the device.
 * Packed constants: tf = tone | fb, lf = low cut | -fb, mc = cross | main. Inlined once: one loop for every segment.
 * The echoes round to nearest, B's feedback rounds up and A's down: whatever is left of a sound dies within a round
 * trip instead of circling at -1 LSB. */
static inline __attribute__((always_inline)) void run(Run *u, int32_t n, const int16_t *lines, int32_t tf, int32_t lf,
                                                      int32_t k, int32_t mc, const int cross, const int cut,
                                                      const int ca, const int cb)
{
    const fract32 *in = u->in;
    fract32 *out = u->out;
    int16_t *wp = u->wp;
    uint32_t ra = u->ra, rb = u->rb;
    int32_t ia = u->ia, ib = u->ib, ya = u->ya, yb = u->yb, yl = u->yl, g = u->g, gs = u->gs;
    for (int32_t i = 0; i < n; i++) {
        g = add2x16(g, gs);
        ra += (uint32_t)ia;
        ya += mul_c15(tf, tap(lines, ra, 0) - ya);
        int32_t ea = (ya + (1 << 14)) >> 15;                 /* A's echo, Q15 */
        wp[1] = (int16_t)-(mul_ll(ea, lf) >> 16);
        if (!cross) out[ca] = mul_lh(ea, g);                 /* the wet signal only */
        rb += (uint32_t)ib;
        yb += mul_c15(tf, tap(lines, rb, 1) - yb);
        int32_t eb = (yb + (1 << 14)) >> 15;                 /* B's echo */
        fract32 x = (in[0] >> 1) + (in[1] >> 1);
        fract32 v = opz_add_q31(x, mul_ll(eb, tf));          /* the add clamps */
        if (cut) {                                           /* v minus its low-pass: a one-pole high-pass */
            int32_t h = (v >> 1) - yl;
            yl += mul_c15(lf, h);
            v = opz_shl_q31(h, 1);
        }
        wp[0] = (int16_t)(saturate(v, k) >> 16);
        wp -= 2;
        if (cross) {
            out[ca] = mul_lh((mul_ll(ea, mc) + mul_lh(eb, mc)) >> 16, g);
            out[cb] = mul_ll((mul_ll(eb, mc) + mul_lh(ea, mc)) >> 16, g);
        } else {
            out[cb] = mul_ll(eb, g);
        }
        in += 2;
        out += 2;
    }
    u->in = in;
    u->out = out;
    u->wp = wp;
    u->ra = ra;
    u->rb = rb;
    u->ya = ya;
    u->yb = yb;
    u->yl = yl;
    u->g = g;
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    State *s = state;
    fract32 *dst = out ? out : (fract32 *)in;
    if (!s->line) {                                          /* master (in place): the mix stays as it is */
        if (out)
            for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) dst[i] = in[i];
        return;
    }
    int32_t frames = s->frames;
    uint32_t fq = (uint32_t)frames << FRAC;

    /* ---- per block: the delays from the FX timing and the tempo (bend: +-64 BPM) ---- */
    int32_t timing = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_FX_TIMING, s->track));
    if (timing < 0 || timing > 23) timing = START_TIMING;
    int32_t bpm = clampi(s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TEMPO, 0)), 20, 400);
    bpm = clampi(bpm + (pitchBend >> 25), 20, 400);
    int32_t offset = clampi(opz_tweak(OPZ_TWEAK_OFFSET), 25, 200);
    if (timing != s->timing || bpm != s->bpm || offset != s->offset) {   /* a reciprocal: only when they move */
        int32_t longest = frames - 4 - WOW_FRAMES;           /* room for the drift and the interpolation */
        int32_t fa = opz_mul_q31(k_frames_1bpm[timing], (fract32)opz_div_one_by((uint32_t)bpm));
        s->frames_a = clampi(fa, MIN_FRAMES, longest);
        s->frames_b = clampi(opz_mul_q31(s->frames_a * offset, PCT), MIN_FRAMES, longest);
        s->timing = timing;
        s->bpm = bpm;
        s->offset = offset;
    }
    int32_t a = s->frames_a, b = s->frames_b;
    if (!s->started) {
        s->delay[0] = a << FRAC;
        s->delay[1] = b << FRAC;
        s->started = 1;
    }
    int32_t sa = glide(&s->delay[0], a << FRAC), sb = glide(&s->delay[1], b << FRAC);
    int32_t da = s->delay[0], db = s->delay[1];

    /* the drift: a slow wow and a little flutter, stepped across the block */
    int32_t wow = clampi(opz_tweak(OPZ_TWEAK_WOW), 0, 100), drift = 0;
    if (wow) {                                               /* a constant on the device: none at 0 */
        s->wow += WOW_INC;
        s->flutter += FLUTTER_INC;
        int32_t swing = opz_mul_q31(wow * PCT, WOW_FRAMES << FRAC);
        drift = opz_mul_q31(swing, opz_add_q31(opz_mul_q31(opz_sine(s->wow), 0x6ccccccd),
                                               opz_mul_q31(opz_sine(s->flutter), 0x13333333)));
    }
    int32_t dr = s->drift, ds = (drift - dr) >> 6;

    /* the taps through the block: where they read, wrap, and read the lines at all (else another plug's audio) */
    int32_t w = s->write, filled = s->filled;
    Tap ta, tb;
    plan_tap(&ta, w, da + dr, sa + ds - (1 << FRAC), frames, filled);
    plan_tap(&tb, w, db + dr, sb + ds - (1 << FRAC), frames, filled);

    /* the knobs and tweaks */
    int32_t fb = opz_mul_q31(opz_param_q31(params[OPZ_P_P1]), FB_MAX) >> 16;                       /* Q15 */
    uint32_t p2 = params[OPZ_P_P2] & 0x7fffffffu;
    fract32 tone = s_cb->k_lp_table[34 + (p2 >> 25) + (p2 >> 26)];
    int32_t k = (clampi(opz_tweak(OPZ_TWEAK_SATURATION), 0, 100) * 7158279) >> 16;   /* d / 3, Q15: a constant */
    int32_t cross = clampi((100 - clampi(opz_tweak(OPZ_TWEAK_SPREAD), 0, 100)) * 164, 0, 16384);   /* Q15 */
    int32_t main = 32767 - cross;
    int right_first = opz_tweak(OPZ_TWEAK_START) != 0;
    int32_t lowcut = clampi(opz_tweak(OPZ_TWEAK_LOWCUT), 0, 500);                                  /* Hz */
    fract32 lc = lowcut ? opz_onepole_coef((uint32_t)lowcut * 97391u) : 0;
    int32_t tf = pack(tone >> 16, fb), lf = pack(lc >> 16, -fb), mc = pack(cross, main);

    /* the output: TE's balance x level x gain, a quarter of the way per block; A's echo on the start side */
    fract32 out_gain = opz_mul_q31(opz_param_q31(params[OPZ_P_LEVEL]), gain), bl, br;
    opz_balance(params[OPZ_P_PAN], &bl, &br);
    int32_t ga = s->gain[right_first], gb = s->gain[right_first ^ 1];
    int32_t sga = ramp(&ga, opz_mul_q31(out_gain, right_first ? br : bl) >> 16);
    int32_t sgb = ramp(&gb, opz_mul_q31(out_gain, right_first ? bl : br) >> 16);

    Run u;
    u.in = in;
    u.out = dst;
    u.wp = s->line + 2 * w;                                  /* a block never wraps: 64 frames down from w */
    u.ya = s->tone[0];
    u.yb = s->tone[1];
    u.yl = s->low;
    u.g = ga * 65536 + gb;
    u.gs = (int32_t)(((uint32_t)sga << 16) | ((uint32_t)sgb & 0xffff));

    /* ---- per sample, in segments where nothing changes: usually the whole block ---- */
    int32_t cut[6] = { ta.on, ta.off, ta.wrap, tb.on, tb.off, tb.wrap }, from = 0;
    while (from < OPZ_BLOCK_FRAMES) {
        int32_t to = OPZ_BLOCK_FRAMES;
        for (int c = 0; c < 6; c++)
            if (cut[c] > from && cut[c] < to) to = cut[c];
        seg_tap(&ta, from, fq, &u.ra, &u.ia);
        seg_tap(&tb, from, fq, &u.rb, &u.ib);
        if (right_first) run(&u, to - from, s->line, tf, lf, k, mc, cross != 0, lowcut != 0, 1, 0);
        else run(&u, to - from, s->line, tf, lf, k, mc, cross != 0, lowcut != 0, 0, 1);
        from = to;
    }

    if (w == OPZ_BLOCK_FRAMES - 1) {                         /* frame 0 written: its copy after the last frame */
        s->line[2 * frames] = s->line[0];
        s->line[2 * frames + 1] = s->line[1];
    }
    w -= OPZ_BLOCK_FRAMES;
    s->write = w < 0 ? w + frames : w;
    s->filled = filled + OPZ_BLOCK_FRAMES < frames ? filled + OPZ_BLOCK_FRAMES : frames;
    s->delay[0] = da + sa * OPZ_BLOCK_FRAMES;
    s->delay[1] = db + sb * OPZ_BLOCK_FRAMES;
    s->drift = dr + ds * OPZ_BLOCK_FRAMES;
    s->tone[0] = u.ya;
    s->tone[1] = u.yb;
    s->low = u.yl;
    s->gain[right_first] = u.g >> 16;
    s->gain[right_first ^ 1] = u.g & 0xffff;
}

OPZ_EXPORTS_FX();
