/*
 * rebound — a stereo ping pong delay for the OP-Z's FX1 and FX2 tracks, timed by the track's FX timing like TE's
 * delay.
 *
 *   keys       FX timing (sequencer key 2: 1/128 .. 4 bars, 1-10 sixteenths; notes 53-76 set it, every note relights
 *              the key) at the tempo (key 4; pitch bend shifts by up to +-64 BPM); changes glide 1/256 per block
 *              (~0.37 s) and land exactly. Clamped to what the track's pool holds (11.88 s on FX1, 1.48 s on FX2)
 *   P1         0 .. 253: feedback 0 .. 0.96 per echo; 254: unity with the input still feeding in (loop low cut,
 *              low-pass and soft clip >= x - x^3/3 bound the build-up); 255: hold, input fades out over one block
 *              (1.5 ms) and the lines copy each other bit for bit on whole frames while the echoes still play through
 *              the tone filter
 *   P2         split at 128: left narrows stereo depth (0 mono to 128 hard L/R via a - c (a - b)); right ramps tape
 *              flutter (6.5 Hz on both taps) and stereo chorus drift (the second side 1.31 x faster) to their top
 *              depths. Drift (push earlier first, then flutter and chorus) clamps to what the shortest delay leaves
 *   filter     the OS track filter runs on the return, and the loop's filters follow its column (25 Hz .. 20 kHz,
 *              flat at columns 30-34, bytes 118-139): left, one-pole low-pass at the OS low-pass's real -3 dB by
 *              resonance row (at Q 0.2: 6.4 kHz at byte 112, 1.4 kHz at 96, 540 Hz at 80; at Q 1: 7.9 kHz at 96,
 *              1.3 kHz at 64), clamped at `floor`; right, one-pole low cut at the OS high-pass label (150 Hz at 170,
 *              520 Hz at 192, 1.8 kHz at 213, 8.4 kHz at 240) once above `lowcut`
 *   resonance  the OS filter's (and selects the loop low-pass's resonance row)
 *   pan        pinned to centre (0x3FFFFFFF) on FX1/FX2: only the LFO moves it, pushing both taps' delay time both
 *              ways by up to `lfo_time` (rounded to whole frames while holding so copies stay exact); echoes stay
 *              centred
 *   level      output level x FX track mixer gain/mute (`gain`, clamped >= 0), ramped 1/4 per block
 *
 * The flow, wet only (the OS adds dry by the FX track's byte 12):
 *   input (L + R) / 2 + B echo x fb -> low cut (v - LP(v)) -> soft clip (u - k u^3) -> line A
 *   line A tap -> loop low-pass -> out[start], and x fb -> line B
 *   line B tap -> loop low-pass -> out[other]
 *
 * Two mono int16 lines interleaved in the effect's pool (memRequest 2 MB on FX1; FX2's 256 KB pool sized in init),
 * written backwards with one guard frame after the last (copy of frame 0, refreshed once per block) so reads never
 * wrap between frames. The pool is never cleared in init: until a line is full, any tap reaching past `filled` reads
 * the silent guard frame. Each block splits into segments only on the rare block that crosses a wrap or `filled`.
 * Echoes round to nearest, B's feedback rounds up and A's down, so decaying tails die instead of circling at -1 LSB.
 *
 * Integers only: Q15 audio with 16 x 16 half-register multiplies, filter states in Q30 (32 x 16), reciprocal only
 * when timing/tempo/offset change, drift folded into each tap's per-sample step. On Blackfin, ten standalone leaf
 * assembly loops (`same`, `adj` for offset 100 % full line where frames_b == frames_a - 1, `dual`, `fade`, `hold` x
 * plain/cross-mix, tail-called through `segment()` with 0 stack bytes, bit-identical to `run_c()` used in the
 * simulator and WASM) run zero-overhead LSETUP loops with zero stack spills, zero I += M arithmetic, paired
 * loads/stores, dual-MAC interpolation, and packed [P2--] writes (12 LSETUP in the listing: 10 loops plus init and
 * the start == right stereo swap). Cold per-block helpers stay out of line so renderFX keeps a single-segment fast
 * path (~200 B stack typical, 312 B worst case).
 *
 * CPU (`opz cycles`, measured on version 15's code, 44 cases): steady / max 72 / 75 at P2 128 (78 full line),
 * 78 / 102 at P2 255 (87 full line), 83 / 86 at P2 0 (89 full line); 64-74 holding, 104 in a hold fade block;
 * filter LP/HP adds 2-3 (worst real steady 90-94); worst block across all 24 FX keys and OS streams 122 (key 11,
 * knobs moving), mean 81 (budget target 150, max 200). Pool traffic: 384 accesses to 17 distinct 32-byte lines
 * (0.5 KB) per block at key 11; 0.3 KB written per block at most, 0 KB in init.
 */
#include <stddef.h>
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
    int32_t gain;       /* the output gain, Q15 (0..32767), ramped */
    int32_t in_gain;    /* the input's gain at the end of the last block, Q15: 0 while holding */
    uint32_t flutter, chorus[2];   /* the drifts' phases */
    int32_t timing, bpm, offset;   /* what the delays below were computed for (bpm 0: not yet) */
    int32_t frames_a, frames_b;   /* the delays' targets, frames */
    int32_t lc_hz, fl_hz;         /* cached lowcut and floor tweak values (-1: not yet) */
    fract32 lc_coef, fl_coef;     /* their one-pole coefficients, Q31 */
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
    s->lc_hz = -1;
    s->fl_hz = -1;
    if (track == OPZ_TRACK_MASTER || !mem) return;
    int32_t frames = (int32_t)((track == OPZ_TRACK_FX2 ? OPZ_FX2_POOL_BYTES : MEM_BYTES) / 4);   /* two int16 */
    s->frames = frames - OPZ_BLOCK_FRAMES;                   /* a block's room for the guard frame */
    s->write = s->frames - 1;
    int16_t *line = (int16_t *)mem;
    line[2 * s->frames] = 0;                                 /* the guard frame reads as silence until frame 0 */
    line[2 * s->frames + 1] = 0;
    s->line = line;                                          /* published last */
}

/* Notes on an FX track set its timing, as TE's delay does (keys 3 and 2 of the track). The flag that lights the
 * timing's key goes up on every note, the plug switch's 255 included, as TE's delay and fdnreverb do: the sequencer's
 * resets clear it. params may be NULL. */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)velocity; (void)params;
    State *s = state;
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_HAS_FX_TIMING, s->track), 1);
    if (note < 53 || note > 76) return;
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
#else
static inline fract32 mul_ll(int32_t a, int32_t b) { return opz_mul16(a, b); }
static inline fract32 mul_lh(int32_t a, int32_t b) { return opz_mul16(a, b >> 16); }
static inline fract32 mul_hh(int32_t a, int32_t b) { return opz_mul16(a >> 16, b >> 16); }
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
static __attribute__((noinline)) int32_t glide(int32_t *delay, int32_t target)
{
    int32_t diff = target - *delay, step = diff >= 0 ? diff >> 14 : -((-diff) >> 14);
    if (step) return step;
    if (diff >= 64 || diff <= -64) return diff > 0 ? 1 : -1;
    *delay = target;
    return 0;
}

/* A gain's step per frame towards its target (Q15): a quarter of the way per block, never past it; the last 255
 * steps in one jump (0.8 % at most). */
static inline int32_t ramp(int32_t *g, int32_t target)
{
    int32_t diff = target - *g;
    if (diff < 256 && diff > -256) {
        *g = target;
        return 0;
    }
    return diff >= 0 ? diff >> 8 : -((-diff) >> 8);
}

/* How many of v, v + inc, v + 2 inc, ... (n at most) lie in [lo, hi) before the first that doesn't: a straight line
 * leaves the range once at most, so a bisection finds it. Called only from run_split. */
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
 * at most. Unsigned: the positions stay in [0, 2 fq), below 2^32. Called only from run_split. */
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

static void plan_tap(Tap *t, int32_t w, int32_t back, int32_t inc, int32_t frames, int32_t filled, uint32_t fq)
{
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

/* Fast single-segment check: returns 1 and fills r/inc when the tap neither wraps nor crosses the filled boundary. */
static inline int fast_tap(int32_t w, int32_t back, int32_t inc, int32_t frames, int32_t filled, uint32_t fq,
                           uint32_t *r, int32_t *out_inc)
{
    int32_t v = back + inc + (1 << FRAC);
    uint32_t first = ((uint32_t)w << FRAC) + (uint32_t)v;
    int32_t span = (OPZ_BLOCK_FRAMES - 1) * inc;
    if (filled < frames) {
        int32_t lim = (filled + 1) << FRAC, last = v + span;
        if (v >= lim && last >= lim) {
            *r = fq;
            *out_inc = 0;
            return 1;
        }
        if (v < lim && last < lim) {
            uint32_t x = first >= fq ? first - fq : first;
            *r = x - (uint32_t)inc;
            *out_inc = inc;
            return 1;
        }
        return 0;
    }
    if ((first >= fq) != (first + (uint32_t)span >= fq)) return 0;
    uint32_t x = first >= fq ? first - fq : first;
    *r = x - (uint32_t)inc;
    *out_inc = inc;
    return 1;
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
    const fract32 *in;          /* +0  */
    fract32 *out;               /* +4  */
    int16_t *wp;                /* +8  the frame written next, walking down */
    uint32_t ra, rb;            /* +12, +16 read positions, frames << FRAC */
    int32_t ia, ib;             /* +20, +24 their steps per frame */
    int32_t ya, yb;             /* +28, +32 the tone filters, Q30 */
    int32_t yl;                 /* +36 the low cut's low-pass, Q30 */
    int32_t g, gs;              /* +40, +44 the output gain, Q15 (0..32767), and its step */
    int32_t gi, gis;            /* +48, +52 while the input fades: its gain in the high half, the step */
    int32_t tf, lf, mc;         /* +56, +60, +64 packed constants: tone|fb, lc|k, 2*cross|0 */
    const int16_t *line;        /* +68 the interleaved delay lines (read by segment() / run_split()) */
} Run;

#if defined(__bfin__)
_Static_assert(offsetof(Run, in) == 0 && offsetof(Run, out) == 4 && offsetof(Run, wp) == 8 &&
                   offsetof(Run, ra) == 12 && offsetof(Run, rb) == 16 && offsetof(Run, ia) == 20 &&
                   offsetof(Run, ib) == 24 && offsetof(Run, ya) == 28 && offsetof(Run, yb) == 32 &&
                   offsetof(Run, yl) == 36 && offsetof(Run, g) == 40 && offsetof(Run, gs) == 44 &&
                   offsetof(Run, gi) == 48 && offsetof(Run, gis) == 52 && offsetof(Run, tf) == 56 &&
                   offsetof(Run, lf) == 60 && offsetof(Run, mc) == 64,
               "Run layout must match the Blackfin asm offsets");
#endif

/* Two Q15 constants in one register: hi in the high half (for mul_c15, mul_lh), lo in the low half (mul_ll). */
static inline int32_t pack(int32_t hi, int32_t lo) { return (int32_t)(((uint32_t)hi << 16) | ((uint32_t)lo & 0xffffu)); }

/* n frames of the ping pong; A's echo on out[0], B's on out[1] (swapped after the block when start == right).
 * Packed constants in u: tf = tone | fb, lf = low cut | the soft clip's k; mc's high half: twice the cross-mix.
 * `hold`: each line gets the other's tap as it is (no input, feedback, filter or clip: the loop repeats unchanged; the
 * echoes still play through the tone); else the low cut when `cut`, and the input through its fade when `fade`.
 * The echoes round to nearest, B's feedback rounds up and A's down: whatever is left of a sound dies within a round
 * trip instead of circling at -1 LSB. */
#if defined(__bfin__)
static __attribute__((noinline)) void run_c(Run *u, int32_t n, const int16_t *lines, const int hold, const int cross,
                                            const int cut, const int fade)
#else
static inline void run_c(Run *u, int32_t n, const int16_t *lines, const int hold, const int cross, const int cut,
                         const int fade)
#endif
{
    const fract32 *in = u->in;
    fract32 *out = u->out;
    int16_t *wp = u->wp;
    uint32_t ra = u->ra, rb = u->rb;
    int32_t ia = u->ia, ib = u->ib, ya = u->ya, yb = u->yb, yl = u->yl, g = u->g, gs = u->gs, gi = u->gi, gis = u->gis;
    int32_t tf = u->tf, lf = u->lf, mc = u->mc;
    for (int32_t i = 0; i < n; i++) {
        g += gs;
        ra += (uint32_t)ia;
        int32_t ta = tap(lines, ra, 0);
        ya += mul_c15(tf, ta - ya);
        int32_t ea = (ya + (1 << 14)) >> 15;                 /* A's echo, Q15 */
        if (hold) wp[1] = (int16_t)((ta + (1 << 14)) >> 15);
        else wp[1] = (int16_t)-((-mul_ll(ea, tf)) >> 16);
        if (!cross) out[0] = mul_ll(ea, g);                  /* the wet signal only */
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
            out[0] = mul_ll(ea - d, g);
            out[1] = mul_ll(eb + d, g);
        } else {
            out[1] = mul_ll(eb, g);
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

#if defined(__bfin__)
/* Standalone Blackfin leaf loops: zero stack spills, zero I+=M, paired loads/stores, 32-bit packed line writes.
 * Bit-identical to run_c() below (verified 0 LSB diff in bfin-elf-run across every variant and corner). */
void rebound_same(Run *u, int32_t n, const int16_t *lines);
void rebound_same_x(Run *u, int32_t n, const int16_t *lines);
void rebound_adj(Run *u, int32_t n, const int16_t *lines);
void rebound_adj_x(Run *u, int32_t n, const int16_t *lines);
void rebound_dual(Run *u, int32_t n, const int16_t *lines);
void rebound_dual_x(Run *u, int32_t n, const int16_t *lines);
void rebound_fade(Run *u, int32_t n, const int16_t *lines);
void rebound_fade_x(Run *u, int32_t n, const int16_t *lines);
void rebound_hold(Run *u, int32_t n, const int16_t *lines);
void rebound_hold_x(Run *u, int32_t n, const int16_t *lines);

#define RB_PROLOGUE(NAME)                                                                                              \
    ".section .text." NAME ",\"ax\",@progbits\n"                                                                       \
    "\t.align 4\n"                                                                                                     \
    "\t.type _" NAME ", STT_FUNC\n"                                                                                    \
    "_" NAME ":\n"                                                                                                     \
    "\tCC = R1 <= 0;\n"                                                                                                \
    "\tIF CC JUMP 9f;\n"                                                                                               \
    "\t[--SP] = (R7:4, P5:3);\n"                                                                                       \
    "\t[--SP] = FP;\n"                                                                                                 \
    "\t[--SP] = R0;\n"                                                                                                 \
    "\tP5 = R0;\n"                                                                                                     \
    "\tP4 = R2;\n"                                                                                                     \
    "\tP0 = [P5 + 0];\n"  /* in */                                                                                     \
    "\tP1 = [P5 + 4];\n"  /* out */                                                                                    \
    "\tP2 = [P5 + 8];\n"  /* wp */                                                                                     \
    "\tR3 = [P5 + 12];\n" /* ra */                                                                                     \
    "\tR4 = [P5 + 56];\n" /* tf */                                                                                     \
    "\tR5 = [P5 + 28];\n" /* ya */                                                                                     \
    "\tR6 = [P5 + 32];\n" /* yb */                                                                                     \
    "\tR7 = [P5 + 36];\n" /* yl */                                                                                     \
    "\tR0 = [P5 + 20];\n\tI0 = R0;\n" /* ia */                                                                         \
    "\tR0 = [P5 + 60];\n\tI1 = R0;\n" /* lf */                                                                         \
    "\tR0 = 0x4000 (X);\n\tI2 = R0;\n"                                                                                 \
    "\tR0 = [P5 + 64];\n\tI3 = R0;\n" /* mc */                                                                         \
    "\tFP = [P5 + 44];\n" /* gs */                                                                                     \
    "\tP5 = [P5 + 40];\n" /* g */

#define RB_OUT_TAIL_0                                                                                                  \
    "\tR2 = P5;\n"                                                                                                     \
    "\tR2 = R0.L * R2.L;\n" /* out[1] = eb * g */                                                                      \
    "\tR1 >>>= 1;\n"                                                                                                   \
    "\tR1 = R1 - R7;\n"                                                                                                \
    "\tR0 = I1;\n"                                                                                                     \
    "\tA1 = R0.H * R1.L (M), A0 = R0.H * R1.H || [P1++] = R2 || NOP;\n"                                                \
    "\tA1 = A1 >>> 15;\n"                                                                                              \
    "\tR2 = (A0 += A1);\n"                                                                                             \
    "\tR7 = R7 + R2;\n"                                                                                                \
    "\tR1 = R1 << 1 (S);\n"                                                                                            \
    "\tR2 = R1.H * R1.H;\n"                                                                                            \
    "\tR2 = R2.H * R1.H;\n"                                                                                            \
    "\tR2 = R0.L * R2.H;\n"                                                                                            \
    "\tR1 = R1 - R2;\n"                                                                                                \
    "\tR1 >>>= 16;\n"                                                                                                  \
    "\tR2 = B2;\n"                                                                                                     \
    "\tR1 = PACK(R2.L, R1.L);\n"                                                                                       \
    "2:\t[P2--] = R1;\n"

#define RB_OUT_TAIL_1                                                                                                  \
    "\tM2 = R0;\n" /* save eb */                                                                                       \
    "\tR1 >>>= 1;\n"                                                                                                   \
    "\tR1 = R1 - R7;\n"                                                                                                \
    "\tR0 = I1;\n"                                                                                                     \
    "\tA1 = R0.H * R1.L (M), A0 = R0.H * R1.H;\n"                                                                      \
    "\tA1 = A1 >>> 15;\n"                                                                                              \
    "\tR2 = (A0 += A1);\n"                                                                                             \
    "\tR7 = R7 + R2;\n"                                                                                                \
    "\tR1 = R1 << 1 (S);\n"                                                                                            \
    "\tR2 = R1.H * R1.H;\n"                                                                                            \
    "\tR2 = R2.H * R1.H;\n"                                                                                            \
    "\tR2 = R0.L * R2.H;\n"                                                                                            \
    "\tR1 = R1 - R2;\n"                                                                                                \
    "\tR1 >>>= 16;\n"                                                                                                  \
    "\tR2 = B2;\n"                                                                                                     \
    "\tR1 = PACK(R2.L, R1.L);\n"                                                                                       \
    "\tR0 = B3;\n" /* ea */                                                                                            \
    "\tR2 = M2;\n" /* eb */                                                                                            \
    "\tR0 = R0 - R2 (NS) || [P2--] = R1 || NOP;\n"                                                                     \
    "\tR0 >>>= 1;\n"                                                                                                   \
    "\tR1 = I3;\n" /* mc */                                                                                            \
    "\tR0 = R0.L * R1.H;\n"                                                                                            \
    "\tR0 >>>= 16;\n" /* d */                                                                                          \
    "\tR1 = B3;\n"                                                                                                     \
    "\tR1 = R1 - R0;\n" /* ea - d */                                                                                   \
    "\tR0 = R2 + R0;\n" /* eb + d */                                                                                   \
    "\tR2 = P5;\n"                                                                                                     \
    "\tR1 = R1.L * R2.L;\n"                                                                                            \
    "\tR0 = R0.L * R2.L || [P1++] = R1 || NOP;\n"                                                                      \
    "2:\t[P1++] = R0;\n"

#define RB_INTERP_SAME                                                                                                 \
    "\tP3 = P4 + (P3 << 2);\n"                                                                                         \
    "\tR2 = R3 << 20 || R0 = [P3++] || NOP;\n"                                                                         \
    "\tR2 >>= 1;\n"                                                                                                    \
    "\tR2.L = 0x4000;\n"                                                                                               \
    "\tA1 = R0.H * R2.L, A0 = R0.L * R2.L || R1 = [P3] || NOP;\n"                                                      \
    "\tR0 = R1 +|+ R0, R1 = R1 -|- R0 (ASR);\n"                                                                        \
    "\tR1 = (A1 += R1.H * R2.H), R0 = (A0 += R1.L * R2.H);\n"

/* rb == ra - (1 << FRAC): tap B reads frame r - 1 and r, tap A reads frame r and r + 1 (offset 100 % full line). */
#define RB_INTERP_ADJ                                                                                                  \
    "\tP3 = P4 + (P3 << 2);\n"                                                                                         \
    "\tP3 += -4;\n"                                                                                                    \
    "\tR1 = [P3++];\n"                                                                                                 \
    "\tR0 = [P3++];\n"                                                                                                 \
    "\tR1 = PACK(R1.H, R0.L) || R2 = [P3] || NOP;\n" /* R1 = a_B | a_A, R2 = frame r+1 */                              \
    "\tR0 = PACK(R0.H, R2.L);\n"                     /* R0 = b_B | b_A */                                              \
    "\tR2 = R3 << 20;\n"                                                                                               \
    "\tR2 >>= 1;\n"                                                                                                    \
    "\tR2.L = 0x4000;\n"                                                                                               \
    "\tA1 = R1.H * R2.L, A0 = R1.L * R2.L;\n"                                                                          \
    "\tR1 = R0 +|+ R1, R0 = R0 -|- R1 (ASR);\n"                                                                        \
    "\tR1 = (A1 += R0.H * R2.H), R0 = (A0 += R0.L * R2.H);\n"

#define RB_SAVE_RB_SAME "\t[P5 + 16] = R3;\n"
#define RB_SAVE_RB_ADJ  "\tR1 = 0x1000 (X);\n\tR1 = R3 - R1;\n\t[P5 + 16] = R1;\n"

#define RB_SAME_ASM(NAME, INTERP_AB, CROSS_A, TONEB_MAC, TAIL, SAVE_RB)                                                \
    RB_PROLOGUE(NAME)                                                                                                  \
    "\tP3 = R1;\n"                                                                                                     \
    "\tLSETUP(1f, 2f) LC0 = P3;\n"                                                                                     \
    "1:\tR0 = I0;\n"                                                                                                   \
    "\tR3 = R3 + R0;\n"                                                                                                \
    "\tR0 = R3 >> 12;\n"                                                                                               \
    "\tP3 = R0;\n"                                                                                                     \
    "\tP5 = P5 + FP;\n"                                                                                                \
    INTERP_AB                                                                                                          \
    "\tB0 = R1;\n"                                                                                                     \
    "\tR0 = R0 - R5;\n"                                                                                                \
    "\tA1 = R4.H * R0.L (M), A0 = R4.H * R0.H;\n"                                                                      \
    "\tA1 = A1 >>> 15;\n"                                                                                              \
    "\tR0 = (A0 += A1);\n"                                                                                             \
    "\tR5 = R5 + R0;\n"                                                                                                \
    "\tR1 = I2;\n"                                                                                                     \
    "\tR0 = R5 + R1;\n"                                                                                                \
    "\tR0 >>>= 15;\n"                                                                                                  \
    "\tR1 = R0.L * R4.L;\n"                                                                                            \
    "\tR1 = -R1;\n"                                                                                                    \
    "\tR1 >>>= 16;\n"                                                                                                  \
    "\tR1 = -R1;\n"                                                                                                    \
    "\tB2 = R1;\n"                                                                                                     \
    CROSS_A                                                                                                            \
    "\tR0 = B0;\n"                                                                                                     \
    "\tR0 = R0 - R6;\n"                                                                                                \
    TONEB_MAC                                                                                                          \
    "\tA1 = A1 >>> 15 || R1 = [P0++] || NOP;\n"                                                                        \
    "\tR0 = (A0 += A1) || R2 = [P0++] || NOP;\n"                                                                       \
    "\tR6 = R6 + R0;\n"                                                                                                \
    "\tR1 >>>= 1;\n"                                                                                                   \
    "\tR2 >>>= 1;\n"                                                                                                   \
    "\tR1 = R1 + R2;\n"                                                                                                \
    "\tR2 = I2;\n"                                                                                                     \
    "\tR0 = R6 + R2;\n"                                                                                                \
    "\tR0 >>>= 15;\n"                                                                                                  \
    "\tR2 = R0.L * R4.L;\n"                                                                                            \
    "\tR1 = R1 + R2 (S);\n"                                                                                            \
    TAIL                                                                                                               \
    "\tR0 = P5;\n" /* g */                                                                                             \
    "\tP5 = [SP++];\n"                                                                                                 \
    "\t[P5 + 0] = P0;\n\t[P5 + 4] = P1;\n\t[P5 + 8] = P2;\n"                                                           \
    "\t[P5 + 12] = R3;\n"                                                                                              \
    SAVE_RB                                                                                                            \
    "\t[P5 + 28] = R5;\n\t[P5 + 32] = R6;\n\t[P5 + 36] = R7;\n"                                                        \
    "\t[P5 + 40] = R0;\n"                                                                                              \
    "\tFP = [SP++];\n"                                                                                                 \
    "\t(R7:4, P5:3) = [SP++];\n"                                                                                       \
    "9:\tRTS;\n"                                                                                                       \
    "\t.size _" NAME ", . - _" NAME "\n"                                                                               \
    "\t.text\n"

#define RB_DUAL_ASM(NAME, CROSS_A, RB_ADD, FADE_INIT, FADE_STEP, FADE_SAVE, TAIL)                                      \
    RB_PROLOGUE(NAME)                                                                                                  \
    "\tP3 = [SP];\n"                                                                                                   \
    "\tR0 = [P3 + 16];\n\tB0 = R0;\n" /* rb */                                                                         \
    "\tR0 = [P3 + 24];\n\tB1 = R0;\n" /* ib */                                                                         \
    FADE_INIT                                                                                                          \
    "\tP3 = R1;\n"                                                                                                     \
    "\tLSETUP(1f, 2f) LC0 = P3;\n"                                                                                     \
    "1:\tR0 = I0;\n"                                                                                                   \
    "\tR3 = R3 + R0;\n"                                                                                                \
    "\tR0 = R3 >> 12;\n"                                                                                               \
    "\tP3 = R0;\n"                                                                                                     \
    "\tP3 = P4 + (P3 << 2);\n"                                                                                         \
    "\tR2 = R3 << 20 || R0 = [P3++] || NOP;\n"                                                                         \
    "\tR2 >>= 1;\n"                                                                                                    \
    "\tR2.L = 0x4000;\n"                                                                                               \
    "\tA0 = R0.L * R2.L || R1 = [P3] || NOP;\n"                                                                        \
    "\tR0 = R1 +|+ R0, R1 = R1 -|- R0 (ASR);\n"                                                                        \
    "\tR0 = (A0 += R1.L * R2.H);\n"                                                                                    \
    "\tR0 = R0 - R5;\n"                                                                                                \
    "\tA1 = R4.H * R0.L (M), A0 = R4.H * R0.H;\n"                                                                      \
    "\tA1 = A1 >>> 15;\n"                                                                                              \
    "\tR0 = (A0 += A1);\n"                                                                                             \
    "\tR5 = R5 + R0;\n"                                                                                                \
    "\tR1 = I2;\n"                                                                                                     \
    "\tR0 = R5 + R1;\n"                                                                                                \
    "\tR0 >>>= 15;\n"                                                                                                  \
    "\tP5 = P5 + FP;\n"                                                                                                \
    "\tR1 = R0.L * R4.L;\n"                                                                                            \
    "\tR1 = -R1;\n"                                                                                                    \
    "\tR1 >>>= 16;\n"                                                                                                  \
    "\tR1 = -R1;\n"                                                                                                    \
    "\tB2 = R1;\n"                                                                                                     \
    CROSS_A                                                                                                            \
    "\tR0 = B0;\n"                                                                                                     \
    "\tR1 = B1;\n"                                                                                                     \
    RB_ADD                                                                                                             \
    "\tB0 = R0;\n"                                                                                                     \
    "\tR1 = R0 >> 12;\n"                                                                                               \
    "\tP3 = R1;\n"                                                                                                     \
    "\tR2 = R0 << 20;\n"                                                                                               \
    "\tP3 = P4 + (P3 << 2);\n"                                                                                         \
    "\tR2 = R2 >> 1 || R0 = [P3++] || NOP;\n"                                                                          \
    "\tR2.L = 0x4000;\n"                                                                                               \
    "\tA0 = R0.H * R2.L || R1 = [P3] || NOP;\n"                                                                        \
    "\tR0 = R1 +|+ R0, R1 = R1 -|- R0 (ASR);\n"                                                                        \
    "\tR0 = (A0 += R1.H * R2.H);\n"                                                                                    \
    "\tR0 = R0 - R6;\n"                                                                                                \
    "\tA1 = R4.H * R0.L (M), A0 = R4.H * R0.H;\n"                                                                      \
    "\tA1 = A1 >>> 15 || R1 = [P0++] || NOP;\n"                                                                        \
    "\tR0 = (A0 += A1) || R2 = [P0++] || NOP;\n"                                                                       \
    "\tR6 = R6 + R0;\n"                                                                                                \
    "\tR1 >>>= 1;\n"                                                                                                   \
    "\tR2 >>>= 1;\n"                                                                                                   \
    "\tR1 = R1 + R2;\n"                                                                                                \
    FADE_STEP                                                                                                          \
    "\tR2 = I2;\n"                                                                                                     \
    "\tR0 = R6 + R2;\n"                                                                                                \
    "\tR0 >>>= 15;\n"                                                                                                  \
    "\tR2 = R0.L * R4.L;\n"                                                                                            \
    "\tR1 = R1 + R2 (S);\n"                                                                                            \
    TAIL                                                                                                               \
    "\tR0 = P5;\n"                                                                                                     \
    "\tP5 = [SP++];\n"                                                                                                 \
    "\t[P5 + 0] = P0;\n\t[P5 + 4] = P1;\n\t[P5 + 8] = P2;\n"                                                           \
    "\t[P5 + 12] = R3;\n"                                                                                              \
    "\tR1 = B0;\n\t[P5 + 16] = R1;\n"                                                                                  \
    "\t[P5 + 28] = R5;\n\t[P5 + 32] = R6;\n\t[P5 + 36] = R7;\n"                                                        \
    "\t[P5 + 40] = R0;\n"                                                                                              \
    FADE_SAVE                                                                                                          \
    "\tFP = [SP++];\n"                                                                                                 \
    "\t(R7:4, P5:3) = [SP++];\n"                                                                                       \
    "9:\tRTS;\n"                                                                                                       \
    "\t.size _" NAME ", . - _" NAME "\n"                                                                               \
    "\t.text\n"

#define RB_HOLD_ASM(NAME, CROSS_A, RB_ADD, HOLD_TAIL)                                                                  \
    ".section .text." NAME ",\"ax\",@progbits\n"                                                                       \
    "\t.align 4\n"                                                                                                     \
    "\t.type _" NAME ", STT_FUNC\n"                                                                                    \
    "_" NAME ":\n"                                                                                                     \
    "\tCC = R1 <= 0;\n"                                                                                                \
    "\tIF CC JUMP 9f;\n"                                                                                               \
    "\t[--SP] = (R7:4, P5:3);\n"                                                                                       \
    "\t[--SP] = FP;\n"                                                                                                 \
    "\t[--SP] = R0;\n"                                                                                                 \
    "\tP5 = R0;\n"                                                                                                     \
    "\tP4 = R2;\n"                                                                                                     \
    "\tP0 = [P5 + 0];\n"  /* in (advanced by 8*n at end) */                                                            \
    "\tR0 = R1 << 3;\n\tP3 = R0;\n\tP0 = P0 + P3;\n\t[P5 + 0] = P0;\n"                                                 \
    "\tP1 = [P5 + 4];\n"  /* out */                                                                                    \
    "\tP2 = [P5 + 8];\n"  /* wp */                                                                                     \
    "\tR3 = [P5 + 12];\n" /* ra */                                                                                     \
    "\tR7 = [P5 + 16];\n" /* rb */                                                                                     \
    "\tR4 = [P5 + 56];\n" /* tf */                                                                                     \
    "\tR5 = [P5 + 28];\n" /* ya */                                                                                     \
    "\tR6 = [P5 + 32];\n" /* yb */                                                                                     \
    "\tR0 = [P5 + 20];\n\tI0 = R0;\n" /* ia */                                                                         \
    "\tR0 = [P5 + 24];\n\tI1 = R0;\n" /* ib */                                                                         \
    "\tR0 = 0x4000 (X);\n\tI2 = R0;\n"                                                                                 \
    "\tR0 = [P5 + 64];\n\tI3 = R0;\n" /* mc */                                                                         \
    "\tFP = [P5 + 44];\n" /* gs */                                                                                     \
    "\tP5 = [P5 + 40];\n" /* g */                                                                                      \
    "\tP3 = R1;\n"                                                                                                     \
    "\tLSETUP(1f, 2f) LC0 = P3;\n"                                                                                     \
    "1:\tR0 = I0;\n"                                                                                                   \
    "\tR3 = R3 + R0;\n"                                                                                                \
    "\tR0 = R3 >> 12;\n"                                                                                               \
    "\tP3 = R0;\n"                                                                                                     \
    "\tP3 = P4 + (P3 << 2);\n"                                                                                         \
    "\tR2 = R3 << 20 || R0 = [P3++] || NOP;\n"                                                                         \
    "\tR2 >>= 1;\n"                                                                                                    \
    "\tR2.L = 0x4000;\n"                                                                                               \
    "\tA0 = R0.L * R2.L || R1 = [P3] || NOP;\n"                                                                        \
    "\tR0 = R1 +|+ R0, R1 = R1 -|- R0 (ASR);\n"                                                                        \
    "\tR0 = (A0 += R1.L * R2.H);\n" /* ta */                                                                           \
    "\tR1 = I2;\n"                                                                                                     \
    "\tR2 = R0 + R1;\n"                                                                                                \
    "\tR2 >>>= 15;\n"                                                                                                  \
    "\tB2 = R2;\n" /* wp[1] = (ta + 0x4000) >> 15 */                                                                   \
    "\tR0 = R0 - R5;\n"                                                                                                \
    "\tA1 = R4.H * R0.L (M), A0 = R4.H * R0.H;\n"                                                                      \
    "\tA1 = A1 >>> 15;\n"                                                                                              \
    "\tR0 = (A0 += A1);\n"                                                                                             \
    "\tR5 = R5 + R0;\n"                                                                                                \
    "\tR0 = R5 + R1;\n"                                                                                                \
    "\tR0 >>>= 15;\n" /* ea */                                                                                         \
    "\tP5 = P5 + FP;\n"                                                                                                \
    CROSS_A                                                                                                            \
    "\tR1 = I1;\n"                                                                                                     \
    RB_ADD                                                                                                             \
    "\tR0 = R7 >> 12;\n"                                                                                               \
    "\tP3 = R0;\n"                                                                                                     \
    "\tP3 = P4 + (P3 << 2);\n"                                                                                         \
    "\tR2 = R7 << 20 || R0 = [P3++] || NOP;\n"                                                                         \
    "\tR2 >>= 1;\n"                                                                                                    \
    "\tR2.L = 0x4000;\n"                                                                                               \
    "\tA0 = R0.H * R2.L || R1 = [P3] || NOP;\n"                                                                        \
    "\tR0 = R1 +|+ R0, R1 = R1 -|- R0 (ASR);\n"                                                                        \
    "\tR0 = (A0 += R1.H * R2.H);\n" /* tb */                                                                           \
    "\tR1 = I2;\n"                                                                                                     \
    "\tR2 = R0 + R1;\n"                                                                                                \
    "\tR2 >>>= 15;\n"                                                                                                  \
    "\tR1 = B2;\n"                                                                                                     \
    "\tR1 = PACK(R1.L, R2.L);\n" /* wp[1] | wp[0] */                                                                   \
    "\tR0 = R0 - R6;\n"                                                                                                \
    "\tA1 = R4.H * R0.L (M), A0 = R4.H * R0.H || [P2--] = R1 || NOP;\n"                                                \
    "\tA1 = A1 >>> 15;\n"                                                                                              \
    "\tR0 = (A0 += A1);\n"                                                                                             \
    "\tR6 = R6 + R0;\n"                                                                                                \
    "\tR1 = I2;\n"                                                                                                     \
    "\tR0 = R6 + R1;\n"                                                                                                \
    "\tR0 >>>= 15;\n" /* eb */                                                                                         \
    HOLD_TAIL                                                                                                          \
    "\tR0 = P5;\n"                                                                                                     \
    "\tP5 = [SP++];\n"                                                                                                 \
    "\t[P5 + 4] = P1;\n\t[P5 + 8] = P2;\n"                                                                             \
    "\t[P5 + 12] = R3;\n\t[P5 + 16] = R7;\n"                                                                           \
    "\t[P5 + 28] = R5;\n\t[P5 + 32] = R6;\n"                                                                           \
    "\t[P5 + 40] = R0;\n"                                                                                              \
    "\tFP = [SP++];\n"                                                                                                 \
    "\t(R7:4, P5:3) = [SP++];\n"                                                                                       \
    "9:\tRTS;\n"                                                                                                       \
    "\t.size _" NAME ", . - _" NAME "\n"                                                                               \
    "\t.text\n"

#define RB_CA_0 "\tR2 = P5;\n\tR2 = R0.L * R2.L;\n"
#define RB_CA_1 "\tB3 = R0;\n"
#define RB_FADE_INIT "\tR0 = [P3 + 48];\n\tM0 = R0;\n\tR0 = [P3 + 52];\n\tM1 = R0;\n"
#define RB_FADE_STEP                                                                                                   \
    "\tR0 = M0;\n\tR2 = M1;\n\tR0 = R0 + R2;\n\tM0 = R0;\n"                                                            \
    "\tA1 = R0.H * R1.L (M), A0 = R0.H * R1.H;\n\tA1 = A1 >>> 15;\n\tR1 = (A0 += A1);\n"
#define RB_FADE_SAVE "\tR1 = M0;\n\t[P5 + 48] = R1;\n"
#define RB_HOLD_TAIL_0 "\tR2 = P5;\n\tR0 = R0.L * R2.L;\n2:\t[P1++] = R0;\n"
#define RB_HOLD_TAIL_1                                                                                                 \
    "\tR2 = R0;\n\tR0 = B3;\n\tR0 = R0 - R2;\n\tR0 >>>= 1;\n\tR1 = I3;\n\tR0 = R0.L * R1.H;\n\tR0 >>>= 16;\n"          \
    "\tR1 = B3;\n\tR1 = R1 - R0;\n\tR0 = R2 + R0;\n\tR2 = P5;\n"                                                       \
    "\tR1 = R1.L * R2.L;\n\tR0 = R0.L * R2.L || [P1++] = R1 || NOP;\n2:\t[P1++] = R0;\n"

__asm__(
    RB_SAME_ASM("rebound_same", RB_INTERP_SAME, RB_CA_0,
                "\tA1 = R4.H * R0.L (M), A0 = R4.H * R0.H || [P1++] = R2 || NOP;\n", RB_OUT_TAIL_0, RB_SAVE_RB_SAME)
    RB_SAME_ASM("rebound_same_x", RB_INTERP_SAME, RB_CA_1, "\tA1 = R4.H * R0.L (M), A0 = R4.H * R0.H;\n", RB_OUT_TAIL_1,
                RB_SAVE_RB_SAME)
    RB_SAME_ASM("rebound_adj", RB_INTERP_ADJ, RB_CA_0,
                "\tA1 = R4.H * R0.L (M), A0 = R4.H * R0.H || [P1++] = R2 || NOP;\n", RB_OUT_TAIL_0, RB_SAVE_RB_ADJ)
    RB_SAME_ASM("rebound_adj_x", RB_INTERP_ADJ, RB_CA_1, "\tA1 = R4.H * R0.L (M), A0 = R4.H * R0.H;\n", RB_OUT_TAIL_1,
                RB_SAVE_RB_ADJ)
    RB_DUAL_ASM("rebound_dual", RB_CA_0, "\tR0 = R0 + R1 (NS) || [P1++] = R2 || NOP;\n", "", "", "", RB_OUT_TAIL_0)
    RB_DUAL_ASM("rebound_dual_x", RB_CA_1, "\tR0 = R0 + R1;\n", "", "", "", RB_OUT_TAIL_1)
    RB_DUAL_ASM("rebound_fade", RB_CA_0, "\tR0 = R0 + R1 (NS) || [P1++] = R2 || NOP;\n", RB_FADE_INIT, RB_FADE_STEP,
                RB_FADE_SAVE, RB_OUT_TAIL_0)
    RB_DUAL_ASM("rebound_fade_x", RB_CA_1, "\tR0 = R0 + R1;\n", RB_FADE_INIT, RB_FADE_STEP, RB_FADE_SAVE,
                RB_OUT_TAIL_1)
    RB_HOLD_ASM("rebound_hold", RB_CA_0, "\tR7 = R7 + R1 (NS) || [P1++] = R2 || NOP;\n", RB_HOLD_TAIL_0)
    RB_HOLD_ASM("rebound_hold_x", RB_CA_1, "\tR7 = R7 + R1;\n", RB_HOLD_TAIL_1));

#undef RB_SAVE_RB_ADJ
#undef RB_SAVE_RB_SAME
#undef RB_INTERP_ADJ
#undef RB_INTERP_SAME
#undef RB_HOLD_TAIL_1
#undef RB_HOLD_TAIL_0
#undef RB_FADE_SAVE
#undef RB_FADE_STEP
#undef RB_FADE_INIT
#undef RB_CA_1
#undef RB_CA_0
#undef RB_HOLD_ASM
#undef RB_DUAL_ASM
#undef RB_SAME_ASM
#undef RB_OUT_TAIL_1
#undef RB_OUT_TAIL_0
#undef RB_PROLOGUE
#endif

#define SEG_HOLD  1
#define SEG_CROSS 2
#define SEG_FADE  4
#define SEG_CUT   8

/* Three register args (R0..R2) so every dispatch tail-calls its leaf asm loop with 0 bytes of stack. */
static __attribute__((noinline)) void segment(Run *u, int32_t n, int32_t flags)
{
    const int16_t *lines = u->line;
    int cross = (flags & SEG_CROSS) != 0;
#if defined(__bfin__)
    if (flags & SEG_HOLD) {
        if (cross) rebound_hold_x(u, n, lines);
        else rebound_hold(u, n, lines);
        return;
    }
    if (flags & SEG_CUT) {
        if (flags & SEG_FADE) {
            if (cross) rebound_fade_x(u, n, lines);
            else rebound_fade(u, n, lines);
        } else if (u->ia == u->ib && u->ra == u->rb) {
            if (cross) rebound_same_x(u, n, lines);
            else rebound_same(u, n, lines);
        } else if (u->ia == u->ib && u->rb == u->ra - (1u << FRAC) && u->ia != 0) {
            if (cross) rebound_adj_x(u, n, lines);
            else rebound_adj(u, n, lines);
        } else {
            if (cross) rebound_dual_x(u, n, lines);
            else rebound_dual(u, n, lines);
        }
        return;
    }
    run_c(u, n, lines, 0, cross, 0, (flags & SEG_FADE) != 0);
#else
    int cut = (flags & SEG_CUT) != 0, fade = (flags & SEG_FADE) != 0;
#define CUT(X, F) (cut ? run_c(u, n, lines, 0, X, 1, F) : run_c(u, n, lines, 0, X, 0, F))
    if (flags & SEG_HOLD) {
        if (cross) run_c(u, n, lines, 1, 1, 0, 0);
        else run_c(u, n, lines, 1, 0, 0, 0);
    } else if (fade) {
        if (cross) CUT(1, 1);
        else CUT(0, 1);
    } else {
        if (cross) CUT(1, 0);
        else CUT(0, 0);
    }
#undef CUT
#endif
}

/* Cold per-block helpers (<= 3 register args each) kept out of line so renderFX stays small and shallow on the stack. */
static __attribute__((noinline)) void recompute_delays(State *s, int32_t timing, int32_t bpm)
{
    int32_t offset = clampi(opz_tweak(OPZ_TWEAK_OFFSET), 25, 200);
    int32_t longest = s->frames - 4 - DRIFT_ROOM;            /* room for the drift and the interpolation */
    int32_t fa = opz_mul_q31(k_frames_1bpm[timing], (fract32)opz_div_one_by((uint32_t)bpm));
    s->frames_a = clampi(fa, MIN_FRAMES, longest);
    s->frames_b = clampi(opz_mul_q31(s->frames_a * offset, PCT), MIN_FRAMES, longest);
    s->timing = timing;
    s->bpm = bpm;
    s->offset = offset;
}

static __attribute__((noinline)) fract32 onepole_hz(int32_t hz) { return opz_onepole_coef((uint32_t)hz * 97391u); }

static __attribute__((noinline)) void mod_drift(State *s, fract32 m, int32_t *to)
{
    int32_t push = to[0];
    to[0] = 0;
    to[1] = 0;
    int32_t room = mini(mini(s->delay[0], s->frames_a << FRAC), mini(s->delay[1], s->frames_b << FRAC)) - (4 << FRAC);
    if (push < -room) push = -(int32_t)((uint32_t)room & ~((1u << FRAC) - 1u));
    if (push < 0) room += push;
    int32_t flutter = clampi(opz_mul_q31(m, clampi(opz_tweak(OPZ_TWEAK_FLUTTER), 0, 100) * HUNDREDTH_MS), 0, room);
    int32_t chorus = clampi(opz_mul_q31(m, clampi(opz_tweak(OPZ_TWEAK_CHORUS), 0, 100) * TENTH_MS), 0, room - flutter);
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
}

static __attribute__((noinline)) fract32 loop_filter(State *s, const uint32_t *params, fract32 *tone_lc)
{
    int32_t colq = (int32_t)((params[OPZ_P_FILTER] & 0x7fffffffu) >> 9);   /* the OS filter's column, Q16 */
    int32_t col = colq >> 16, cf = colq & 0xffff;
    if (col < 30) {                                          /* columns 0-29: a low-pass, 25 Hz .. 20 kHz */
        uint32_t res = params[OPZ_P_RESONANCE] & 0x7fffffffu;
        int32_t row = (int32_t)(res >> 27), rf = (int32_t)(res >> 11) & 0xffff;
        const int16_t *r0 = k_loop_lp[row < 7 ? row : 7], *r1 = k_loop_lp[row < 7 ? row + 1 : 7];
        fract32 t = lerp16(lerp16(r0[col], r0[col + 1], cf), lerp16(r1[col], r1[col + 1], cf), rf) << 16;
        int32_t fl_hz = clampi(opz_tweak(OPZ_TWEAK_FLOOR), 100, 2000);
        if (fl_hz != s->fl_hz) {
            s->fl_hz = fl_hz;
            s->fl_coef = onepole_hz(fl_hz);
        }
        tone_lc[0] = t < s->fl_coef ? s->fl_coef : t;
        return 0;
    }
    col -= 35;                                               /* 35-64: a high-pass, 25 Hz .. 20 kHz (28 at most) */
    fract32 lc_f = lerp16(k_loop_hp[col], k_loop_hp[col + 1], cf) << 16;
    if (lc_f > tone_lc[1]) tone_lc[1] = lc_f;
    return lc_f;
}

static int32_t next_cut(const Tap *t, int32_t from, int32_t to_i)
{
    if (t->on > from && t->on < to_i) to_i = t->on;
    if (t->off > from && t->off < to_i) to_i = t->off;
    if (t->wrap > from && t->wrap < to_i) to_i = t->wrap;
    return to_i;
}

/* Rare split block (tap wraps or crosses the filled boundary): u->ra/rb carry ba/bb, u->ia/ib carry ia/ib on entry. */
static __attribute__((noinline)) void run_split(Run *u, const State *s, int32_t flags)
{
    int32_t frames = s->frames, w = s->write, filled = s->filled;
    uint32_t fq = (uint32_t)frames << FRAC;
    Tap ta, tb;
    plan_tap(&ta, w, (int32_t)u->ra, u->ia, frames, filled, fq);
    plan_tap(&tb, w, (int32_t)u->rb, u->ib, frames, filled, fq);
    int32_t from = 0;
    while (from < OPZ_BLOCK_FRAMES) {
        int32_t to_i = next_cut(&tb, from, next_cut(&ta, from, OPZ_BLOCK_FRAMES));
        seg_tap(&ta, from, fq, &u->ra, &u->ia);
        seg_tap(&tb, from, fq, &u->rb, &u->ib);
        segment(u, to_i - from, flags);
        from = to_i;
    }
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

    /* ---- per block: the delays from the FX timing and the tempo (bend: +-64 BPM) ---- */
    int32_t timing = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_FX_TIMING, s->track));
    if (timing < 0 || timing > 23) timing = START_TIMING;
    int32_t bpm = clampi(s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TEMPO, 0)), 20, 400);
    bpm = clampi(bpm + (pitchBend >> 25), 20, 400);
    int32_t offset = clampi(opz_tweak(OPZ_TWEAK_OFFSET), 25, 200);
    if (timing != s->timing || bpm != s->bpm || offset != s->offset)   /* a reciprocal: only when they move */
        recompute_delays(s, timing, bpm);
    int32_t ta_t = s->frames_a << FRAC, tb_t = s->frames_b << FRAC;
    if (!s->started) {
        s->delay[0] = ta_t;
        s->delay[1] = tb_t;
        s->started = 1;
    }
    int32_t sa = s->delay[0] == ta_t ? 0 : glide(&s->delay[0], ta_t);
    int32_t sb = s->delay[1] == tb_t ? 0 : glide(&s->delay[1], tb_t);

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
    if (hold) push = (int32_t)((uint32_t)(push + (1 << (FRAC - 1))) & ~((1u << FRAC) - 1u));

    /* the drift of each tap: from P2's centre up, a flutter on both and each side's own chorus; the push earlier, then
     * the swing both ways fit what the shortest delay this block leaves */
    int32_t to[2] = { push, push };
    if (m || push < 0) mod_drift(s, m, to);
    int32_t da = s->delay[0], db = s->delay[1], dr0 = s->drift[0], dr1 = s->drift[1];
    int32_t ds0 = (to[0] - dr0) >> 6, ds1 = (to[1] - dr1) >> 6;
    int32_t ba = da + dr0, bb = db + dr1;
    int32_t ia = sa + ds0 - (1 << FRAC), ib = sb + ds1 - (1 << FRAC);
    s->delay[0] = da + sa * OPZ_BLOCK_FRAMES;                /* store now: frees 10 live vars across the loop call */
    s->delay[1] = db + sb * OPZ_BLOCK_FRAMES;
    s->drift[0] = ds0 ? dr0 + ds0 * OPZ_BLOCK_FRAMES : to[0];
    s->drift[1] = ds1 ? dr1 + ds1 * OPZ_BLOCK_FRAMES : to[1];

    /* ---- P1: feedback up to 0.96 at 253; 254 unity (runaway); 255 hold: the input fades out, then the loop copies ---- */
    int32_t fb = unity ? 32767 : opz_mul_q31((fract32)p1, FB_K) >> 16;                           /* Q15 */
    int32_t k = (clampi(opz_tweak(OPZ_TWEAK_SATURATION), 0, 100) * 7158279) >> 16;   /* d / 3, Q15 */
    if (unity && k < K_UNITY) k = K_UNITY;
    int32_t ig = s->in_gain, ig_to = hold ? 0 : 32767;
    int frozen = hold && ig == 0, fade = ig != ig_to;        /* the input fades over a block into or out of a hold */
    s->in_gain = ig_to;

    /* the tweaks: the low cut (cached: opz_onepole_coef isn't folded on Blackfin), the first echo's side */
    int right_first = opz_tweak(OPZ_TWEAK_START) != 0;
    int32_t lowcut = clampi(opz_tweak(OPZ_TWEAK_LOWCUT), 0, 500);                                  /* Hz */
    if (lowcut != s->lc_hz) {
        s->lc_hz = lowcut;
        s->lc_coef = lowcut ? onepole_hz(lowcut) : 0;
    }

    /* the filter knob steers the loop too (the OS filter still runs on the return): flat at columns 30-34 */
    fract32 tone_lc[2] = { OPZ_ONE, s->lc_coef };
    int32_t col = (int32_t)((params[OPZ_P_FILTER] & 0x7fffffffu) >> 25);
    fract32 lc_f = (col < 30 || col >= 35) ? loop_filter(s, params, tone_lc) : 0;
    int low_on = lowcut != 0 || lc_f != 0;                   /* a constant on the device unless lowcut is 0 */
    if (!low_on) s->low = 0;                                 /* so the low cut starts from silence when it comes in */

    /* the output: level x gain, a quarter of the way per block (pan moves the time, not the balance); A's echo on the
     * start side */
    fract32 g_in = gain < 0 ? 0 : gain;
    int32_t out_gain = opz_mul_q31(opz_param_q31(params[OPZ_P_LEVEL]), g_in) >> 16;
    int32_t g = s->gain;
    int32_t sg = ramp(&g, out_gain);

    int32_t frames = s->frames, w = s->write, filled = s->filled;
    uint32_t fq = (uint32_t)frames << FRAC;

    Run u;
    u.in = in;
    u.out = dst;
    u.wp = s->line + 2 * w;                                  /* a block never wraps: 64 frames down from w */
    u.ya = s->tone[0];
    u.yb = s->tone[1];
    u.yl = s->low;
    u.g = g;
    u.gs = sg;
    u.gi = ig * 65536;                                       /* lands on ig_to * 65536 at the block's last frame */
    u.gis = (ig_to - ig) * 1024;
    u.tf = pack(tone_lc[0] >> 16, fb);
    u.lf = pack(tone_lc[1] >> 16, k);
    u.mc = pack(2 * cross, 0);
    u.line = s->line;

    int32_t flags = (frozen ? SEG_HOLD : 0) | (cross ? SEG_CROSS : 0) | (fade ? SEG_FADE : 0) | (low_on ? SEG_CUT : 0);

    /* ---- per sample: one call when nothing changes inside the block (99.9 % of blocks), else segmented ---- */
    if (fast_tap(w, ba, ia, frames, filled, fq, &u.ra, &u.ia) &&
        fast_tap(w, bb, ib, frames, filled, fq, &u.rb, &u.ib)) {
        segment(&u, OPZ_BLOCK_FRAMES, flags);
    } else {
        u.ra = (uint32_t)ba;
        u.ia = ia;
        u.rb = (uint32_t)bb;
        u.ib = ib;
        run_split(&u, s, flags);
    }
    if (right_first) {                                       /* A's echo on the right: eliminated when start == left */
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
            fract32 t = dst[2 * i];
            dst[2 * i] = dst[2 * i + 1];
            dst[2 * i + 1] = t;
        }
    }

    frames = s->frames;
    w = s->write;
    filled = s->filled;
    if (w == OPZ_BLOCK_FRAMES - 1) {                         /* frame 0 written: its copy after the last frame */
        s->line[2 * frames] = s->line[0];
        s->line[2 * frames + 1] = s->line[1];
    }
    w -= OPZ_BLOCK_FRAMES;
    s->write = w < 0 ? w + frames : w;
    s->filled = filled + OPZ_BLOCK_FRAMES < frames ? filled + OPZ_BLOCK_FRAMES : frames;
    s->tone[0] = u.ya;
    s->tone[1] = u.yb;
    s->low = u.yl;
    s->gain = u.g;
}

OPZ_EXPORTS_FX();
