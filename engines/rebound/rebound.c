/*
 * rebound — a stereo ping pong delay for the OP-Z's FX1 and FX2 tracks: the echoes bounce from one side to the other,
 * timed by the track's FX timing like TE's delay.
 *
 *   keys   the FX timing (sequencer key 2: 1/128 .. 4 bars, 1-10 sixteenths; notes 53-76 on the FX track set it) at
 *          the tempo (key 4; pitch bend shifts it by up to 64 BPM); changes glide over ~0.37 s, as TE's delay
 *   P1     feedback  one echo (0) .. 0.96 per echo (253); 254 runaway: unity, the input still feeding in, the loop's
 *                    low cut, low-pass and soft clip (at least x - x^3/3) shaping a dub build-up; 255 hold: the input
 *                    fades out and the loop repeats unchanged
 *   P2     bipolar (the centre LED cue): left of the centre the stereo depth, both echoes in the middle at 0 to hard
 *          left and right at the centre; right of it the modulation, a tape flutter on both taps and each side's own
 *          chorus drift, both rising to the top (the repeats waver and detune against each other)
 *   filter the OS's track filter on the echoes (it always runs on FX tracks), and the loop's filters: left of its flat
 *          centre the loop's low-pass (flat at the centre and right of it) sits where the OS low-pass is really 3 dB
 *          down (at resonance 0 about 2.3 octaves below its label), no lower than the floor tweak (each repeat
 *          darker than the last); right of it the loop's low cut sits at the OS high-pass's label (thinner repeats)
 *   resonance  the OS's
 *   LFO    P1, P2, filter (the loop's filters too), resonance, level; on pan it moves the time by up to the lfo_time
 *          tweak, both ways (a ping pong needs no balance), so it wobbles the echoes' pitch: on FX1/FX2 the OS pins pan
 *          to its centre whatever the pattern holds, so the depth works up and down everywhere. Attack only moves from
 *          its byte (0 in most patterns: nothing to move down), and the LFO's pitch word only reaches instrument voices
 *   pan    held at the centre by the OS on FX tracks: only the LFO moves it (the time, above); the echoes stay centred
 *   level  output level, times the FX track's mixer gain and mute (`gain`), ramped a quarter per block
 *
 * Tweaks (plug.json): start (the first echo's side), offset (the second side's delay against the first: a dotted or
 * swung feel), saturation (soft clipping in the loop), lowcut (a high-pass in the loop: the repeats lose their low end
 * instead of piling up mud), floor (the lowest the loop's low-pass goes), flutter, chorus and chorus_rate (P2's modulation at its top) and lfo_time (the LFO on
 * attack).
 *
 * Wet only, like TE's effects: the OS adds each sending track's dry signal by the FX track's byte 12 (dry level).
 *
 * Two mono lines in the effect's pool (memRequest 2 MB: 11.88 s per line on FX1; FX2's pool is 256 KB, so 1.48 s
 * there: the time clamps to what fits). The input (L + R) / 2 plus B's echo x feedback, low cut and soft clipped, goes
 * into line A; A's echo plays on the start side and, x feedback, goes into line B; B's echo plays on the other side.
 * The lines are interleaved (A and B side by side in each frame), written backwards and followed by a guard frame (a
 * copy of frame 0) so a read never wraps between its two frames. The pool still holds the previous plug's bytes and is
 * never cleared: until a line is full, a tap reads silence wherever it would reach past what was written since init.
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
#define FB_K         0x7bd9f444                  /* P1's word x this: 0.96 at byte 253 */
#define UNITY_WORD   0x7f3f3f3e                  /* P1 254 and up (its smoothed word): unity feedback */
#define HOLD_WORD    0x7fbfbfbf                  /* P1 255: hold */
#define K_UNITY      10922                       /* at unity the soft clip is at least x - x^3/3 (Q15): smooth at 1 */
#define PCT          21474836                    /* 1 % in Q31 */
#define TENTH_MS     18063                       /* 0.1 ms, frames << FRAC */
#define HUNDREDTH_MS 1806                        /* 0.01 ms, frames << FRAC */
#define DRIFT_ROOM   2048                        /* frames kept at the long end for the drift (40 ms at most) */
#define FLUTTER_INC  40514000u                   /* 6.5 Hz, per block */
#define CHORUS_INC   62331                       /* 0.01 Hz, per block */
#define SIDE_RATIO   0x27ae147b                  /* B's chorus runs 1.31 times A's: the sides drift apart */
#define PAN_CENTRE   0x3fffffffu                 /* where the OS pins FX1/FX2's pan */
#define START_TIMING 5                           /* 3/16: the default FX timing of every project */
#define MIN_FRAMES   98                          /* the shortest delay, frames (2.2 ms) */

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
    int32_t drift[2];   /* each tap's drift at the end of the last block (flutter, chorus, the LFO's push), frames << FRAC */
    int32_t tone[2];    /* the one-pole low-pass on each line's echo, Q30 */
    int32_t low;        /* the low cut's low-pass (subtracted from A's input), Q30 */
    int32_t gain[2];    /* the output gains, left and right, Q15, ramped */
    int32_t in_gain;    /* the input's gain at the end of the last block, Q15: 0 while holding */
    uint32_t flutter, chorus[2];   /* the drifts' phases */
    int32_t timing, bpm, offset;   /* what the delays below were computed for (bpm 0: not yet) */
    int32_t frames_a, frames_b;   /* the delays' targets, frames */
    int32_t track;
    uint8_t started;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");

static const ModuleCallbackInterface *s_cb;

static int32_t clampi(int32_t v, int32_t lo, int32_t hi) { return v < lo ? lo : v > hi ? hi : v; }
static int32_t mini(int32_t a, int32_t b) { return a < b ? a : b; }

/* The loop's filters against the OS track filter's columns (dev/docs/host.md: RBJ biquads at the ISO third octaves
 * 25 Hz .. 20 kHz), as one-pole coefficients (y += a(x - y), Q15) for 44.1 kHz. k_loop_lp: 3 dB down where each
 * low-pass column really is 3 dB down (from its coefficients: at resonance 0, Q 0.2, about 2.3 octaves below its
 * label) for each resonance row (Q 0.2, 0.4, 0.6, 0.8, 1, 4, 8, 16), then the flat column; k_loop_hp: v - LP(v)
 * 3 dB down at each high-pass column's label. */
static const int16_t k_loop_lp[8][31] = {
    {   24,   31,   39,   49,   61,   78,   97,  121,  155,  194,  242,  305,  387,  483,  607,  770,  960, 1196, 1526, 1900, 2366, 2968, 3756, 4688, 5922, 7601, 9731,12767,18097,25396,32767 },
    {   55,   69,   88,  110,  139,  176,  220,  275,  351,  439,  547,  688,  871, 1086, 1362, 1720, 2137, 2650, 3356, 4145, 5106, 6318, 7842, 9557,11675,14276,17121,20352,24128,26771,32767 },
    {   96,  121,  154,  193,  242,  307,  384,  479,  612,  763,  951, 1194, 1509, 1875, 2344, 2947, 3641, 4484, 5623, 6865, 8334,10109,12220,14424,16886,19519,21921,24098,26011,27022,32767 },
    {  130,  164,  207,  259,  326,  414,  516,  644,  822, 1024, 1275, 1599, 2016, 2500, 3117, 3904, 4801, 5880, 7311, 8842,10604,12659,14987,17268,19628,21919,23791,25307,26499,27077,32767 },
    {  148,  187,  237,  296,  372,  472,  589,  734,  937, 1166, 1451, 1818, 2290, 2836, 3531, 4413, 5414, 6609, 8181, 9841,11724,13876,16248,18500,20742,22819,24438,25694,26644,27093,32767 },
    {  179,  225,  286,  357,  449,  569,  710,  885, 1128, 1404, 1745, 2182, 2745, 3393, 4212, 5246, 6407, 7780, 9557,11393,13423,15668,18038,20169,22171,23909,25183,26120,26798,27110,32767 },
    {  180,  227,  288,  360,  453,  574,  715,  892, 1137, 1415, 1759, 2200, 2767, 3420, 4245, 5285, 6455, 7835, 9621,11466,13501,15749,18116,20240,22229,23952,25212,26135,26804,27110,32767 },
    {  181,  228,  289,  361,  454,  575,  717,  894, 1140, 1418, 1763, 2204, 2772, 3426, 4253, 5295, 6467, 7848, 9637,11484,13521,15770,18134,20258,22243,23964,25219,26139,26805,27110,32767 },
};
static const int16_t k_loop_hp[30] = {  116,  146,  185,  231,  290,  367,  457,  568,  722,  895, 1108, 1377, 1720, 2107, 2589, 3184, 3836, 4586, 5531, 6480, 7505, 8619, 9789,10856,11889,12835,13575,14157,14605,14821 };

/* a + (b - a) f, f in Q16 (0 .. 65536) */
static int32_t lerp16(int32_t a, int32_t b, int32_t f) { return a + (((b - a) * f) >> 16); }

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
    s->in_gain = 32767;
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

/* Soft clip in the loop, on u's high half (Q15): u - k u^3 (k = d / 3 in k's low half: unity slope at 0, so the
 * feedback's gain stays P1's), Q31. */
static inline fract32 saturate(fract32 u, int32_t k)
{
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
 * another plug's audio (only before the line is full) it reads the guard frame, still silent then, without moving.
 * Not inlined: inside the segment loop it crowds renderFX's registers until the sample loops lose their hardware loop
 * (version 7: 120 cycles per sample instead of 113). */
static __attribute__((noinline)) void seg_tap(const Tap *t, int32_t i, uint32_t fq, uint32_t *r, int32_t *inc)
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
    int32_t gi, gis;            /* while the input fades (into or out of a hold): its gain in the high half, the step */
} Run;

/* Two Q15 constants in one register: hi in the high half (for mul_c15, mul_lh), lo in the low half (mul_ll): the
 * sample loop holds fewer registers and keeps its hardware loop. */
static inline int32_t pack(int32_t hi, int32_t lo) { return (int32_t)(((uint32_t)hi << 16) | ((uint32_t)lo & 0xffffu)); }

/* n frames of the ping pong; A's echo on channel ca, B's on cb. Packed constants: tf = tone | fb, lf = low cut | the
 * soft clip's k; mc's high half: twice the cross-mix. `hold`: each line gets the other's tap as it is (no input,
 * feedback, filter or clip: the loop repeats unchanged; the echoes still play through the tone); else the low cut when
 * `cut`, and the input through its fade when `fade`. Inlined with constant flags: one loop per variant, every segment.
 * The echoes round to nearest, B's feedback rounds up and A's down: whatever is left of a sound dies within a round
 * trip instead of circling at -1 LSB. */
static inline __attribute__((always_inline)) void run(Run *u, int32_t n, const int16_t *lines, int32_t tf, int32_t lf,
                                                      int32_t mc, const int hold, const int cross, const int cut,
                                                      const int fade, const int ca, const int cb)
{
    const fract32 *in = u->in;
    fract32 *out = u->out;
    int16_t *wp = u->wp;
    uint32_t ra = u->ra, rb = u->rb;
    int32_t ia = u->ia, ib = u->ib, ya = u->ya, yb = u->yb, yl = u->yl, g = u->g, gs = u->gs, gi = u->gi, gis = u->gis;
    for (int32_t i = 0; i < n; i++) {
        g = add2x16(g, gs);
        ra += (uint32_t)ia;
        int32_t ta = tap(lines, ra, 0);
        ya += mul_c15(tf, ta - ya);
        int32_t ea = (ya + (1 << 14)) >> 15;                 /* A's echo, Q15 */
        if (hold) wp[1] = (int16_t)((ta + (1 << 14)) >> 15);
        else wp[1] = (int16_t)-((-mul_ll(ea, tf)) >> 16);
        if (!cross) out[ca] = mul_lh(ea, g);                 /* the wet signal only */
        rb += (uint32_t)ib;
        int32_t tb = tap(lines, rb, 1);
        yb += mul_c15(tf, tb - yb);
        int32_t eb = (yb + (1 << 14)) >> 15;                 /* B's echo */
        if (hold) {
            wp[0] = (int16_t)((tb + (1 << 14)) >> 15);
        } else {
            fract32 x = (in[0] >> 1) + (in[1] >> 1);
            if (fade) {
                gi += gis;
                x = mul_c15(gi, x);
            }
            fract32 v = opz_add_q31(x, mul_ll(eb, tf));      /* the add clamps */
            if (cut) {                                       /* v minus its low-pass: a one-pole high-pass */
                int32_t h = (v >> 1) - yl;
                yl += mul_c15(lf, h);
                v = opz_shl_q31(h, 1);
            }
            wp[0] = (int16_t)(saturate(v, lf) >> 16);
        }
        wp -= 2;
        if (cross) {                                         /* each side moves towards the other by the cross-mix */
            int32_t d = mul_lh((ea - eb) >> 1, mc) >> 16;
            out[ca] = mul_lh(ea - d, g);
            out[cb] = mul_ll(eb + d, g);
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
    u->gi = gi;
}

/* One segment through the variant for this block: hold, the cross-mix (P2 left of its centre), the input's fade, the
 * low cut, the start side. The last two are constants on the device: six loops there. */
static inline __attribute__((always_inline)) void segment(Run *u, int32_t n, const int16_t *lines, int32_t tf,
                                                          int32_t lf, int32_t mc, int hold, int cross, int fade,
                                                          int cut, int rf)
{
#define RUN(H, X, C, F) \
    (rf ? run(u, n, lines, tf, lf, mc, H, X, C, F, 1, 0) : run(u, n, lines, tf, lf, mc, H, X, C, F, 0, 1))
#define CUT(X, F) (cut ? RUN(0, X, 1, F) : RUN(0, X, 0, F))
    if (hold) {
        if (cross) RUN(1, 1, 0, 0);
        else RUN(1, 0, 0, 0);
    } else if (fade) {
        if (cross) CUT(1, 1);
        else CUT(0, 1);
    } else {
        if (cross) CUT(1, 0);
        else CUT(0, 0);
    }
#undef CUT
#undef RUN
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
        int32_t longest = frames - 4 - DRIFT_ROOM;           /* room for the drift and the interpolation */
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

    /* ---- P2, bipolar: left of the centre the stereo depth, right of it the modulation ---- */
    fract32 bp = opz_param_bipolar(params[OPZ_P_P2]);
    int32_t cross = bp < 0 ? opz_abs_q31(bp) >> 17 : 0;      /* Q15: 0.5 at 0, both echoes in the middle */
    if (cross < 96) cross = 0;                               /* the centre (the smoothed word's last steps) */
    fract32 m = bp > 0x00800000 ? bp : 0;

    /* the LFO on pan (the OS pins it to PAN_CENTRE on FX1/FX2: only the LFO moves it, both ways) moves both taps: later
     * one way, earlier the other; in whole frames while holding, so that the copy stays exact */
    uint32_t p1 = params[OPZ_P_P1] & 0x7fffffffu;
    int hold = p1 >= HOLD_WORD, unity = p1 >= UNITY_WORD;
    fract32 lb = opz_shl_q31((fract32)((params[OPZ_P_PAN] & 0x7fffffffu) - PAN_CENTRE), 1);   /* -1 .. 1, saturated */
    int32_t push = 0;
    if (lb > 0x01000000 || lb < -0x01000000)                 /* past the centre's dead zone (a note's latched byte) */
        push = opz_mul_q31(lb, clampi(opz_tweak(OPZ_TWEAK_LFO_TIME), 0, 200) * TENTH_MS);
    if (hold) push = (push + (1 << (FRAC - 1))) & -(1 << FRAC);

    /* the drift of each tap: from P2's centre up, a flutter on both and each side's own chorus; the push earlier, then
     * the swing both ways fit what the shortest delay this block leaves */
    int32_t to[2] = { 0, 0 }, flutter = 0, chorus = 0;
    if (m || push < 0) {
        int32_t room = mini(mini(da, a << FRAC), mini(db, b << FRAC)) - (4 << FRAC);
        if (push < -room) push = -(room & -(1 << FRAC));
        if (push < 0) room += push;
        flutter = clampi(opz_mul_q31(m, clampi(opz_tweak(OPZ_TWEAK_FLUTTER), 0, 100) * HUNDREDTH_MS), 0, room);
        chorus = clampi(opz_mul_q31(m, clampi(opz_tweak(OPZ_TWEAK_CHORUS), 0, 100) * TENTH_MS), 0, room - flutter);
    }
    if (flutter) {
        s->flutter += FLUTTER_INC;
        to[0] = to[1] = opz_mul_q31(flutter, opz_sine(s->flutter));
    }
    if (chorus) {
        uint32_t inc = (uint32_t)clampi(opz_tweak(OPZ_TWEAK_CHORUS_RATE), 1, 500) * CHORUS_INC;
        s->chorus[0] += inc;
        s->chorus[1] += inc + (uint32_t)opz_mul_q31((fract32)inc, SIDE_RATIO);
        to[0] += opz_mul_q31(chorus, opz_sine(s->chorus[0]));
        to[1] += opz_mul_q31(chorus, opz_sine(s->chorus[1]));
    }
    to[0] += push;
    to[1] += push;
    int32_t dr0 = s->drift[0], dr1 = s->drift[1];
    int32_t ds0 = (to[0] - dr0) >> 6, ds1 = (to[1] - dr1) >> 6;

    /* the taps through the block: where they read, wrap, and read the lines at all (else another plug's audio) */
    int32_t w = s->write, filled = s->filled;
    Tap ta, tb;
    plan_tap(&ta, w, da + dr0, sa + ds0 - (1 << FRAC), frames, filled);
    plan_tap(&tb, w, db + dr1, sb + ds1 - (1 << FRAC), frames, filled);

    /* ---- P1: feedback up to 0.96 at 253; 254 unity (runaway); 255 hold: the input fades out, then the loop copies ---- */
    int32_t fb = unity ? 32767 : opz_mul_q31((fract32)p1, FB_K) >> 16;                           /* Q15 */
    int32_t k = (clampi(opz_tweak(OPZ_TWEAK_SATURATION), 0, 100) * 7158279) >> 16;   /* d / 3, Q15 */
    if (unity && k < K_UNITY) k = K_UNITY;
    int32_t ig = s->in_gain, ig_to = hold ? 0 : 32767;
    int frozen = hold && ig == 0, fade = ig != ig_to;        /* the input fades over a block into or out of a hold */
    s->in_gain = ig_to;

    /* the tweaks: the low cut, the first echo's side */
    fract32 tone = OPZ_ONE;                                  /* the loop's low-pass: flat but left of the filter's centre */
    int right_first = opz_tweak(OPZ_TWEAK_START) != 0;
    int32_t lowcut = clampi(opz_tweak(OPZ_TWEAK_LOWCUT), 0, 500);                                  /* Hz */
    fract32 lc = lowcut ? opz_onepole_coef((uint32_t)lowcut * 97391u) : 0;

    /* the filter knob steers the loop too (the OS filter still runs on the return): left of its flat centre the loop's
     * low-pass sits where the OS low-pass really is 3 dB down (its column and resonance row, interpolated between both
     * as the OS interpolates its coefficients: towards flat over the column before the centre), no lower than `floor`,
     * so each repeat is darker than the last; right of it the loop's low cut sits at the OS high-pass's label */
    int32_t colq = (int32_t)((params[OPZ_P_FILTER] & 0x7fffffffu) >> 9);   /* the OS filter's column, Q16 */
    int32_t col = colq >> 16, cf = colq & 0xffff;
    fract32 lc_f = 0;
    if (col < 30) {                                          /* columns 0-29: a low-pass, 25 Hz .. 20 kHz */
        uint32_t res = params[OPZ_P_RESONANCE] & 0x7fffffffu;
        int32_t row = (int32_t)(res >> 27), rf = (int32_t)(res >> 11) & 0xffff;
        const int16_t *r0 = k_loop_lp[row < 7 ? row : 7], *r1 = k_loop_lp[row < 7 ? row + 1 : 7];
        tone = lerp16(lerp16(r0[col], r0[col + 1], cf), lerp16(r1[col], r1[col + 1], cf), rf) << 16;
        fract32 lo = opz_onepole_coef((uint32_t)clampi(opz_tweak(OPZ_TWEAK_FLOOR), 100, 2000) * 97391u);
        if (tone < lo) tone = lo;
    } else if (col >= 35) {                                  /* 35-64: a high-pass, 25 Hz .. 20 kHz */
        col -= 35;                                           /* 28 at most */
        lc_f = lerp16(k_loop_hp[col], k_loop_hp[col + 1], cf) << 16;
        if (lc_f > lc) lc = lc_f;
    }
    int low_on = lowcut != 0 || lc_f != 0;                   /* a constant on the device unless lowcut is 0 */
    if (!low_on) s->low = 0;                                 /* so the low cut starts from silence when it comes in */
    int32_t tf = pack(tone >> 16, fb), lf = pack(lc >> 16, k), mc = pack(2 * cross, 0);

    /* the output: level x gain, a quarter of the way per block (pan moves the time, not the balance); A's echo on the
     * start side */
    int32_t out_gain = opz_mul_q31(opz_param_q31(params[OPZ_P_LEVEL]), gain) >> 16;
    int32_t ga = s->gain[right_first], gb = s->gain[right_first ^ 1];
    int32_t sga = ramp(&ga, out_gain), sgb = ramp(&gb, out_gain);

    Run u;
    u.in = in;
    u.out = dst;
    u.wp = s->line + 2 * w;                                  /* a block never wraps: 64 frames down from w */
    u.ya = s->tone[0];
    u.yb = s->tone[1];
    u.yl = s->low;
    u.g = ga * 65536 + gb;
    u.gs = (int32_t)(((uint32_t)sga << 16) | ((uint32_t)sgb & 0xffff));
    u.gi = ig * 65536;                                       /* lands on ig_to * 65536 at the block's last frame */
    u.gis = (ig_to - ig) * 1024;

    /* ---- per sample, in segments where nothing changes: usually the whole block ---- */
    int32_t cut[6] = { ta.on, ta.off, ta.wrap, tb.on, tb.off, tb.wrap }, from = 0;
    while (from < OPZ_BLOCK_FRAMES) {
        int32_t to_i = OPZ_BLOCK_FRAMES;
        for (int c = 0; c < 6; c++)
            if (cut[c] > from && cut[c] < to_i) to_i = cut[c];
        seg_tap(&ta, from, fq, &u.ra, &u.ia);
        seg_tap(&tb, from, fq, &u.rb, &u.ib);
        segment(&u, to_i - from, s->line, tf, lf, mc, frozen, cross != 0, fade, low_on, right_first);
        from = to_i;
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
    s->drift[0] = ds0 ? dr0 + ds0 * OPZ_BLOCK_FRAMES : to[0];   /* the last step (under 1/64 frame) lands exactly */
    s->drift[1] = ds1 ? dr1 + ds1 * OPZ_BLOCK_FRAMES : to[1];
    s->tone[0] = u.ya;
    s->tone[1] = u.yb;
    s->low = u.yl;
    s->gain[right_first] = u.g >> 16;
    s->gain[right_first ^ 1] = u.g & 0xffff;
}

OPZ_EXPORTS_FX();
