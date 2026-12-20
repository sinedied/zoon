/*
 * helix — a DNA synth: every OP-Z grows its own instrument from a genome, 32 bytes the install writes into the engine
 * (dev/sdk/include/opz_genome.h), a hash of the unit's serial number. The same code, a different creature per unit.
 *
 * The voice, a double helix: a sine root at the note, under two strands of folded waves. Strand A is a triangle at the
 * note (odd harmonics), strand B one at twice the note (even ones), both a quarter turn from the root, so they never
 * cancel it: every setting plays at about the same loudness. Each strand's triangle is folded k times, a sine fold,
 * and shaped by one of four effects: a bend (rounder or pinched), a mirror (the fold sharpened through a triangle
 * fold), a wrap (sawtooth) or a crush (33 to 3 levels).
 * Unison detunes the strands apart, A up and B down, against the root, and spreads them, A left and B right (the
 * root in the middle). The host's ADSR, level, pan and velocity as TE's engines (opz_voice_gains), velocity also on
 * the folds.
 *
 * The genes (byte: what it sets, the range it maps to):
 *   0       strand A's folds at P1 0, 0.5..1.2
 *   1..4    their rises to P1 64, 128, 192 and 255, 0.6..3.4 each (2.9..14.8 folds at 255)
 *   5..9    strand B's folds at the same five points, 0.4..6 each, in any order
 *   10      the bend each strand reaches in the shape knob's first zone, A (low nibble) and B, +-0.4..1 (+ rounder)
 *   11      the splice's curve: the balance at P2's middle, 0.2..0.8 of the way to strand B
 *   12      the sweep: its time (low nibble, 12 ms..2.2 s) and its depth (high nibble: bright, 2..7.6 folds added at a
 *           note's start, or a swell, the folds scaled down by 0.35..0.99 and opening)
 *   13      mutation's spread on coil, splice, shape and detune (2 bits each, low first: none to +-0.4 of P1, +-0.5 of
 *           P2, +-a quarter of the shape knob, +-30 cents)
 *   14      unison's widest detune (low nibble, 4..34 cents), the sweep's twist (bit 4: strand B swept the other way)
 *           and the rhythm's polarity (bit 5: on the beat the folds scaled down, by up to 0.9, instead of added to)
 *   15      velocity on the folds, 0..0.8 (neutral at 100)
 *   16..23  the rhythm: 16 steps of 0..15 (low nibble first)
 *   24      its rate (bits 0..2: 1/16, 1/16, 1/8, 1/16 triplets, 1/8, 1/4, 1/8 triplets, 1/32), the strands it moves
 *           (bits 3..4: A, B, both, both) and each step's shape when it steps (bits 5..6: decaying, decaying fast,
 *           held, rising)
 *   25..28  mutation's seed
 *   29..31  unused (reserved)
 *
 * The knobs:
 *   P1       coil: each strand's folds along the genome's five points
 *   P2       splice: strand A (odd) to strand B (even), equal power (within 0.3 dB)
 *   attack   0..127 the amp's attack, 1 ms..4 s. 128..255 the sweep: an instant attack, the folds swept at each note's
 *            start (the genome's direction and time), 0 to the genome's depth
 *   decay    0..127 pluck: decays while held and after (sustain 0, the release as long), 41 ms..5.6 s. 128..255 hold:
 *            full sustain, the knob sets the release, 5 ms..8 s
 *   sustain  shape, four zones, each effect alone on the sine fold, 0 to full across its zone: bend (0..63, to the
 *            genome's), mirror (64..127, sharpened through the triangle fold to mirror_end), wrap (128..191), crush
 *            (192..255, none then 33, 17, 9, 5, 3 levels). A new zone fades the strands out and in (about 6 ms)
 *   release  life, still at 0, then three zones, each effect alone, 0 to full across its zone: unison (1..85, the
 *            detune to the genome's widest, the strands spread in stereo, narrower as splice favours one), mutation (86..170, each note a variant of coil, splice, shape and detune
 *            drawn from the genome's seed, the note and the step while the sequencer plays: a pattern repeats), rhythm
 *            (the genome's 16 steps on the folds, on the sequencer's bar, on its own clock when stopped: 171..212
 *            stepping, each step's shape the genome's, 213..255 gliding, a smoothstep from each step's level to the
 *            next one's)
 *
 * The signal, per voice and block: the genes and knobs set each strand's folds (ramped per sample), shape and gain.
 * Two strand loops serve both strands (A on the note, B on twice it, each detuned by unison) into a block buffer each:
 * one loop for bend, mirror and crush, one for the wrap. Then the root (a parabola), the strands spread by unison's
 * width (mid and side) and the host's envelope and gains in one pass: the envelope's level at the block's end (its decay as coef^64, an attack or fade as 64 steps from the
 * start), ramped with the gains. Above 700 Hz a strand's folds fall toward one, above 1.5 kHz the mirror and the wrap
 * toward the sine fold. The wrap and crush alias by design (a floor near -80 dB under a held C5).
 *
 * Loudness (K-weighted, level 128, velocity 100, each side's power averaged): a 2 s line of sixteenths on lead, 30
 * random genomes, median -27.1 (TE's lead median -28.1), -27.6..-26.2. Held notes over 122 settings of every knob's
 * zones and the sweep, 4 genomes: medians -28.1..-21.8 (the sharpest mirror 2 dB under the sine fold, 3 crush levels 1
 * dB over it, full stereo unison 1.6 dB over still: its side adds to each channel, not to their sum), a standard
 * deviation of 1.4 dB: the strands never cancel the root, no gain control. The presets: -1.8..+3.4 dB from TE's
 * medians on their tracks.
 *
 * CPU (`opz cycles`): mono 122..132 cycles per sample per voice by shape zone (wrap the cheapest), worst block 143;
 * stereo unison 135..146, worst block 158 (budget: target 150, sustained 167, one block 188), the same for every
 * genome (`--genomes 4`: within 0.4). In the rhythm zone 141, worst block 152: the bench's tick callback divides (the
 * OP-Z's likely costs less), read once a block and the step only when the tick wraps. The soak's costliest render 158
 * (200,000 blocks, a random genome). render's per-block setup is built for size, its sample loops apart at -O2.
 * Built with -mspecld-anomaly and -mcsync-anomaly (dev/docs/engines.md rule 10).
 *
 * Tweaks (plug.json, live in the lab, constants on the device): unison's detune range, strand B's share of it and its
 * stereo width, the rhythm's folds, scale-down and smoothing, mutation's four spreads, the sweep's and the swell's
 * depths, the mirror's end. Their defaults are the numbers above. Any value baked into plug.json fits the slot (the
 * split and the smoothing add code only away from 100 and 0: 88 bytes free with both).
 *
 * Every genome costs the same (the genes set coefficients and per-block choices, never the per-sample path) and keeps
 * the note's fundamental. The mapping is a promise to every unit's owner: once released, never change what a genome
 * sounds like (opz_genome.h, the specimens' goldens: spark, swell, triplet).
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_shape.h"
#include "opz_tweak.h"

/* The reference genome: the specimen the simulator, the goldens and the catalog's build play, and an OP-Z that
 * doesn't say its serial number. Mid-range genes: strand A rounder and B pinched, a short bright sweep, a sixteenth
 * rhythm on both strands. */
#define OPZ_GENOME_REFERENCE                                                                                          \
    0x60, 0x50, 0x90, 0x40, 0xa0, 0x30, 0x80, 0x50, 0xc0, 0x70, 0xa3, 0x80, 0xb7, 0x66, 0x16, 0x70, 0x3f, 0x28,     \
    0x4c, 0x19, 0x2e, 0x37, 0x5b, 0x6a, 0x10, 0x1f, 0x8b, 0x27, 0xd4, 0x5e, 0x03, 0xb9
#include "opz_genome.h"

/* Code that runs once per note or at boot, and render's per-block setup: small rather than fast. The sample loops apart,
 * fast (GCC, the device build) */
#if defined(__GNUC__) && !defined(__clang__)
#define COLD  __attribute__((noinline, cold, optimize("Os")))
#define SETUP __attribute__((optimize("Os")))
#define HOT   __attribute__((noinline, optimize("O2")))
#else
#define COLD  __attribute__((noinline))
#define SETUP
#define HOT   __attribute__((noinline))
#endif

#define ONE      OPZ_ONE
#define Q15      32767
#define FOLD     2048                /* one fold: k is folds / 16 in Q15 */
#define CENT     1240794             /* 2^(1/1200) - 1, Q31 */
#define F_FOLD   68174400u           /* 700 Hz: above it a strand's folds fall toward one */
#define F_WRAP   146088000u          /* 1.5 kHz: above it the wrap falls back to the mirror */
#define ROOT     8487                /* the root's amplitude, Q15 (0.259) */
#define STRANDS  0x3eb851ec          /* the strands' together, Q31 (0.49): the sum peaks below 0.95 */
#define OUT_GAIN 0x26d3651c          /* the voice's loudness, x 4 (Q31 0.25 = 1.0): TE's median at level 128 */
#define SWEEP    32896               /* attack's byte 128 as opz_param_u16: the sweep from there */
#define ZONE1    21845               /* the life knob's byte 85 (opz_param_u16): unison up to it */
#define ZONE2    43690               /* its byte 170: mutation up to it, then rhythm's steps */
#define ZONE3    54612               /* between its bytes 212 and 213: rhythm's steps up to it, then the glide */

static uint8_t s_g[OPZ_GENOME_BYTES];     /* the genome, copied at boot */
static uint32_t s_seed;                   /* mutation's seed */
static int32_t s_tick, s_clock;           /* the last tick seen, the rhythm's position in ticks (0..383, one bar) */
static const ModuleCallbackInterface *s_cb;

/* ---- per-voice state: the host does not clear it between notes, init() does --------------------------------------- */
typedef struct State {
    uint32_t cp, up;       /* the root's phase and unison's, of the next sample */
    int32_t ka, kb;        /* the strands' folds at the end of the last block, Q31 / 16 */
    int32_t exc;           /* the sweep, Q15: 1 at a note's start, then falling */
    int32_t rs;            /* the rhythm's value, smoothed (rhythm_smooth), Q15: -1 at a note's start */
    uint32_t bp;           /* strand B's phase when unison_split isn't 100 */
    int32_t shape[6];      /* the shape playing (bend A, bend B, c, m, mask, h), kept while a new zone waits */
    uint8_t zone;          /* its zone */
    uint8_t dip;           /* the declick's blocks left: 4, 3 fading out under the kept shape, 2, 1 opening */
    int16_t mut[4];        /* this note's mutation draw on coil, splice, shape and detune, -1..1 Q15 */
    int32_t accent;        /* velocity on the folds, Q14 */
    fract32 track_gain, amp;
    OpzGains gains;
    uint8_t note;
    uint8_t fresh;         /* onNoteOn's last store: render starts the note */
} State;

_Static_assert(sizeof(State) <= OPZ_VOICE_STATE_BYTES, "the voice state must fit in OPZ_VOICE_STATE_BYTES");

/* A Q15 product (16 x 16 bits, one Blackfin instruction). */
#define M(a, b) (opz_mul16((a), (b)) >> 16)

static inline int32_t clamp(int32_t x, int32_t lo, int32_t hi) { return x < lo ? lo : x > hi ? hi : x; }

/* Tweaks (plug.json, live in the lab, constants on the device) in the engine's units: a mutation spread per unit of
 * its gene (a percent of the knob over 3 units, opz_param_u16), folds (tenths) as k, a percent as Q15. */
#define SPREAD(T) ((opz_tweak(OPZ_TWEAK_##T) * 65536 + 150) / 300)
#define FOLDS(T)  (opz_tweak(OPZ_TWEAK_##T) * FOLD / 10)
#define PCT(T)    ((opz_tweak(OPZ_TWEAK_##T) * 32768 + 50) / 100)

/* Once, when the OP-Z loads the engine (or the simulator, after writing a specimen into opz_genome): the genome
 * copied (the strands' fold points are read per block from it). */
static COLD void grow(void)
{
    uint8_t *g = s_g;
    for (int i = 0; i < OPZ_GENOME_BYTES; i++) g[i] = opz_genome.bytes[i];
    s_seed = ((uint32_t)g[25] << 24 | (uint32_t)g[26] << 16 | (uint32_t)g[27] << 8 | g[28]) | 1u;
}

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = 0;
    grow();
    return 1;
}

/* A voice plays its first note on this plug: clear the state (it holds the previous plug's bytes). */
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2; (void)mem; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->track_gain = opz_track_gain(track);
}

/* The note's velocity, on the level and the folds. render() starts the note (fresh, stored last). */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)params;
    State *s = state;
    int32_t v = velocity > 127 ? 127 : velocity;
    s->note = (uint8_t)note;
    s->accent = 16384 + ((s_g[15] * 103 * (v - 100)) >> 8);
    s->amp = opz_shl_q31(opz_mul_q31(opz_mul_q31(opz_velocity_q31(velocity), s->track_gain), OUT_GAIN), 2);
    s->gains.started = 0;
    __asm__ volatile("" ::: "memory");
    s->fresh = 1;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/* The rhythm's position in ticks within a bar (0..383): a clock of its own fed by the ticks (they run whether the
 * sequencer plays or not), put back on the sequencer's step and tick while it plays, at each step and when `sync`. Every
 * voice reads it each block: the first one moves it. */
static SETUP int32_t clock_pos(int sync)
{
    int32_t tk = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TICK, 0));
    if (tk < 0 || tk > 23) tk = 0;
    if (tk == s_tick && !sync) return s_clock;
    if ((sync || tk < s_tick) && s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_PLAYING, 0)) > 0)
        s_clock = (s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_STEP, 0)) & 15) * 24 + tk;
    else
        s_clock += tk >= s_tick ? tk - s_tick : 24 - s_tick + tk;
    s_tick = tk;
    if (s_clock >= 384) s_clock -= 384;
    return s_clock;
}

/* A note's first block: the phases from zero, the sweep at its start, and its mutation drawn from the genome's
 * seed, the note and where the bar is: the sequencer's step while it plays (a pattern plays the same variants every
 * time), the rhythm's own clock while it's stopped. */
static COLD void start(State *s)
{
    uint32_t h = ((uint32_t)clock_pos(1) << 8) ^ s->note;
    h = (h ^ s_seed) * 0x9e3779b1u;
    h = (h ^ (h >> 15)) * 0x85ebca6bu;
    h ^= h >> 13;
    s->mut[0] = (int16_t)h;
    s->mut[1] = (int16_t)(h >> 16);
    h *= 0xc2b2ae35u;
    h ^= h >> 16;
    s->mut[2] = (int16_t)h;
    s->mut[3] = (int16_t)(h >> 16);
    s->cp = s->up = s->bp = 0;
    s->exc = Q15;
    s->rs = -1;
    s->dip = 0;
    s->shape[2] = 16384;
    s->shape[4] = -1;
    s->ka = s->kb = INT32_MIN;
    s->fresh = 0;
}

/* A rhythm step's level, Q15 0..1 (gene 16..23, low nibble first). */
static inline int32_t level(int32_t n) { return ((s_g[16 + (n >> 1)] >> ((n & 1) << 2)) & 15) * 2184; }

/* The rhythm's value now, Q15 0..1: its step's level times the step's shape (gene 24 bits 5..6), or with `glide` on
 * a smoothstep (3f^2 - 2f^3) from it to the next step's, reached on that step. A step of 3 x 2^n or 2^n ticks (bits
 * 0..2 of gene 24), divided without a division. */
static SETUP int32_t rhythm(uint32_t rc, int glide)
{
    static const uint8_t k_rate[8] = { 0x0b, 0x0b, 0x0c, 0x04, 0x0c, 0x0d, 0x05, 0x0a };   /* shift | three << 3 */
    int32_t p = clock_pos(0);
    int32_t r = k_rate[rc & 7], sh = r & 7, mult = r & 8 ? 21846 : 65536;
    int32_t n = ((p >> sh) * mult) >> 16;
    int32_t fr = ((p - n * ((r & 8 ? 3 : 1) << sh)) * mult) >> (sh + 1);
    n &= 15;
    int32_t v = level(n), f = Q15 - fr;
    if (glide) {
        int32_t f2 = M(fr, fr), ss = 3 * f2 - 2 * M(f2, fr);
        return v + M(level((n + 1) & 15) - v, ss > Q15 ? Q15 : ss);
    }
    switch ((rc >> 5) & 3) {
    case 0: return M(v, f);
    case 1: return M(v, M(f, f));
    case 2: return v;
    default: return M(v, fr);
    }
}

/* min(1, from / inc) in Q15: how much of its folds a strand at inc keeps. A 32 / 16-bit division of 15 bits of each:
 * Blackfin's divide primitive (DIVS, then DIVQ for each quotient bit), elsewhere the same restoring division in C:
 * the same quotient, truncated (51,367 pairs checked in the GNU Blackfin simulator, and the device's renders). */
static SETUP int32_t keep(uint32_t inc, uint32_t from)
{
    int32_t d = (int32_t)(inc >> 17), q = (int32_t)(from >> 17);
    if (d <= q) return Q15;
#if defined(__bfin__) && !defined(HELIX_C_KEEP)
    q <<= 16;   /* the signed primitive's first bit is the sign: one more place */
    __asm__("DIVS (%0, %1);\n\t"
            "DIVQ (%0, %1); DIVQ (%0, %1); DIVQ (%0, %1); DIVQ (%0, %1); DIVQ (%0, %1);\n\t"
            "DIVQ (%0, %1); DIVQ (%0, %1); DIVQ (%0, %1); DIVQ (%0, %1); DIVQ (%0, %1);\n\t"
            "DIVQ (%0, %1); DIVQ (%0, %1); DIVQ (%0, %1); DIVQ (%0, %1); DIVQ (%0, %1);"
            : "+d"(q)
            : "d"(d)
            : "ASTAT");
    return q & 0x7fff;
#else
    int32_t r = q, k = 0;
    for (int i = 0; i < 15; i++) {
        r <<= 1;
        k <<= 1;
        if (r >= d) {
            r -= d;
            k |= 1;
        }
    }
    return k;
#endif
}

/* The envelope on attack and decay only, as fuse plays it: decay below 128 plucks (sustain 0, the release as long as
 * the decay), from 128 it holds (full sustain) and sets the release. Attack below 128 sets the attack, from 128 it's
 * instant (the knob is the sweep's). Squared halves, indexes into the host's tables (dev/docs/host.md "Envelope"):
 * attack 1 ms..4 s, a pluck 41 ms..5.6 s, a release 5 ms..8 s (T60). */
static SETUP void envelope(ADSR *env, const uint32_t *params)
{
    uint32_t a = (params[OPZ_P_ATTACK] & 0x7fffffffu) >> 23, d = (params[OPZ_P_DECAY] & 0x7fffffffu) >> 23;
    uint32_t ia = a < 128 ? (a * a * 72) >> 14 : 0, dw, sw, rw;
    if (d < 128) {
        dw = rw = (1 + ((d * d * 90) >> 14)) << 24;
        sw = 0;
    } else {
        d -= 128;
        dw = 0;
        sw = 0x7fffffff;
        rw = ((d * d * 100) >> 14) << 24;
    }
    s_cb->updateParametersADSR(env, ia << 24, dw, sw, rw);
}

/* A strand's gain at a splice position t (Q15, 0..1): (3t - t^3) / 2, the sine's quarter within 3 % (equal power
 * within 0.3 dB), times the strands' together. */
static SETUP __attribute__((noinline)) int32_t gain(int32_t t) { return M(t + (M(t, Q15 - M(t, t)) >> 1), STRANDS >> 16); }

/* The triangle of a phase in Q15: 0 at 0, +1 at a quarter turn (the saturating abs keeps the peak). */
static inline int32_t tri15(uint32_t p) { return (opz_abs_q31((int32_t)(p + 0x40000000u)) - 0x40000000) >> 15; }

/* One strand's block, weighted, into its buffer (Q15): its triangle bent (z = t + bend t (1 - |t|)), folded (k folds: a quarter
 * turn of the fold's phase per unit of z k) and shaped. Loop A (shape zones bend, mirror and crush): the fold
 * T + c T (1 - T^2) (c 0.5 a sine fold, 0 a triangle fold, below it sharper), crushed (mid-tread: (y + h) & mask, 0
 * stays 0). Loop B (wrap): the sine fold toward the wrap by m. Both strands share it (not inlined: one copy). */
typedef struct Strand {
    uint32_t p, dp;            /* the strand's phase (a quarter turn from the root's) and its increment */
    int32_t k, dk;             /* its folds (Q31 / 16) and their step per sample */
    int32_t bend, c, m, mask, h, g;
    int16_t *buf;              /* where its block goes */
} Strand;

static int16_t s_a[OPZ_BLOCK_FRAMES], s_b[OPZ_BLOCK_FRAMES];   /* one voice's strands A and B, weighted, Q15 */

static HOT void strand(const Strand *st)
{
    uint32_t p = st->p, dp = st->dp;
    int32_t k = st->k, dk = st->dk, g = st->g;
    int16_t *b = st->buf;
    if (!st->m) {
        int32_t bend = st->bend, c = st->c, mask = st->mask, h = st->h;
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
            int32_t t = tri15(p);
            int32_t z = t + M(bend, M(t, Q15 - (t ^ (t >> 31))));
            int32_t T = tri15((uint32_t)opz_mul16(z, k >> 16) << 3);
            int32_t y = (T + M(c, M(T, Q15 - M(T, T))) + h) & mask;
            b[i] = (int16_t)(opz_mul16(y > Q15 ? Q15 : y, g) >> 16);
            p += dp;
            k += dk;
        }
    } else {
        int32_t m = st->m;
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
            uint32_t u = (uint32_t)opz_mul16(tri15(p), k >> 16) << 3;
            int32_t T = tri15(u), W = (int32_t)(u << 1) >> 16;
            int32_t S = T + (M(T, Q15 - M(T, T)) >> 1);
            b[i] = (int16_t)(opz_mul16(S + (opz_mul16(m, (W - S) >> 1) >> 15), g) >> 16);
            p += dp;
            k += dk;
        }
    }
}

/* A 16-bit sum and difference, saturated (one Blackfin instruction each). */
#if defined(__bfin__)
static inline int32_t add16(int32_t a, int32_t b) { return __builtin_bfin_add_fr1x16((int16_t)a, (int16_t)b); }
static inline int32_t sub16(int32_t a, int32_t b) { return __builtin_bfin_sub_fr1x16((int16_t)a, (int16_t)b); }
#else
static inline int32_t sat16(int32_t x) { return x > 32767 ? 32767 : x < -32768 ? -32768 : x; }
static inline int32_t add16(int32_t a, int32_t b) { return sat16(a + b); }
static inline int32_t sub16(int32_t a, int32_t b) { return sat16(a - b); }
#endif

/* The root and the strands, then the envelope and the gains, added into the track's buffer: left = right = root + A
 * + B. Returns the root's phase after the block. */
static HOT uint32_t mono_out(fract32 *out, uint32_t cp, uint32_t inc, fract32 gl, fract32 gr, fract32 dgl, fract32 dgr)
{
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        int32_t xr = (int32_t)cp >> 16;
        int32_t root = opz_mul16(xr, Q15 - (xr ^ (xr >> 31))) >> 14;
        int32_t v = (opz_mul16(root, ROOT) >> 16) + s_a[i] + s_b[i];
        out[2 * i] = opz_add_q31(out[2 * i], opz_mul16(v, gl >> 16));
        out[2 * i + 1] = opz_add_q31(out[2 * i + 1], opz_mul16(v, gr >> 16));
        gl += dgl;
        gr += dgr;
        cp += inc;
    }
    return cp;
}

/* The same with the strands spread (unison): A to the left and B to the right by w (mid root + A + B, side w (A - B):
 * left and right add up to the mono voice), each side saturated to 16 bits (a wide side can peak past full scale). */
static HOT uint32_t stereo_out(fract32 *out, uint32_t cp, uint32_t inc, fract32 gl, fract32 gr, fract32 dgl,
                               fract32 dgr, int32_t w)
{
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        int32_t xr = (int32_t)cp >> 16;
        int32_t root = opz_mul16(xr, Q15 - (xr ^ (xr >> 31))) >> 14;
        int32_t a = s_a[i], b = s_b[i], mid = (opz_mul16(root, ROOT) >> 16) + a + b, side = M(a - b, w);
        out[2 * i] = opz_add_q31(out[2 * i], opz_mul16(add16(mid, side), gl >> 16));
        out[2 * i + 1] = opz_add_q31(out[2 * i + 1], opz_mul16(sub16(mid, side), gr >> 16));
        gl += dgl;
        gr += dgr;
        cp += inc;
    }
    return cp;
}

/* Per block: the passes' parameters from the knobs, the genes, the tweaks and the state, built small rather than fast
 * (spread over 64 samples, about 4 cycles a sample): the passes are apart, at full speed. Room for any tweak baked. */
SETUP void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    State *s = state;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
    envelope(env, params);
    if (s->fresh) start(s);
    const uint8_t *g = s_g;

    /* the sweep's depth (attack's second half) and the life knob's zones (release: 0 still, then unison, mutation and
     * rhythm, each alone, 0..1 in its third), Q15 */
    int32_t ed = clamp(opz_param_u16(params[OPZ_P_ATTACK]) - SWEEP, 0, Q15);
    int32_t y = opz_param_u16(params[OPZ_P_RELEASE]), ud = 0, md = 0, rd = 0, glide = 0;
    if (y <= ZONE1) ud = y + (y >> 1);
    else if (y <= ZONE2) md = (y - ZONE1) + ((y - ZONE1) >> 1);
    else if (y <= ZONE3) rd = (y - ZONE2) * 3;
    else {
        rd = clamp((y - ZONE3) * 3, 0, Q15);
        glide = 1;
    }
    uint32_t sp = g[13] ? g[13] : 0x27;                  /* mutation's spreads: something always mutates */
    int32_t mc = M(s->mut[0], md), ms = M(s->mut[1], md), mx = M(s->mut[2], md), mt = M(s->mut[3], md);

    /* pitch at the middle of the block, held below Nyquist */
    int32_t half = pitchSlope * (OPZ_BLOCK_FRAMES / 2);
    uint32_t inc = pitch + (uint32_t)half;
    if (half < 0 ? inc > pitch : inc < pitch) inc = pitch;
    if (inc > 0x7fffffffu) inc = 0x7fffffffu;

    /* unison: strand A detuned up, B down (the genome's widest by the knob, mutation's), A gliding back onto the
     * root's alignment without it (a quarter turn from the root: they never cancel) */
    int32_t umin = opz_tweak(OPZ_TWEAK_UNISON_MIN), umax = opz_tweak(OPZ_TWEAK_UNISON_MAX);
    fract32 det = opz_mul_q31(ud << 16, (umin + (g[14] & 15) * (umax - umin) / 15) * CENT);
    det = opz_add_q31(det, opz_mul_q31(mt << 16, (int32_t)((sp >> 6) & 3) * (opz_tweak(OPZ_TWEAK_MUT_CENTS) * CENT / 3)));
    uint32_t uinc = inc + (uint32_t)opz_mul_q31((fract32)inc, det);
    if (!det) s->up += (uint32_t)((int32_t)(s->cp - s->up) >> 4);

    /* coil: each strand's folds at P1 (mutated) between the genome's points */
    int32_t t1 = clamp(opz_param_u16(params[OPZ_P_P1]) + ((mc * (int32_t)(sp & 3) * SPREAD(MUT_COIL)) >> 15), 0, 65535);
    int32_t seg = t1 >> 14, fr = (t1 & 0x3fff) << 1;
    int32_t ka = 1024 + ((g[0] * 1434) >> 8);   /* strand A at P1 0, then its rises up to the segment, in a register */
    for (int i = 1; i <= seg; i++) ka += 1229 + ((g[i] * 5734) >> 8);
    ka += M(fr, 1229 + ((g[seg + 1] * 5734) >> 8));
    int32_t kb0 = 819 + ((g[5 + seg] * 11469) >> 8), kb = kb0 + M(fr, 819 + ((g[6 + seg] * 11469) >> 8) - kb0);

    /* the sweep at a note's start, falling: folds added (bright), or the folds scaled down (a swell toward the coil's);
     * the twist sweeps strand B the other way */
    int32_t n12 = g[12] >> 4, ee = M(s->exc, ed);
    int32_t e = M(ee, FOLDS(SWEEP_MIN) + (n12 & 7) * ((FOLDS(SWEEP_MAX) - FOLDS(SWEEP_MIN)) / 7));
    if (n12 & 8) {
        ka += e;
        kb += g[14] & 0x10 ? -e : e;
    } else {
        int32_t lo = PCT(SWELL_MIN) > Q15 ? Q15 : PCT(SWELL_MIN);
        int32_t f = Q15 - M(ee, lo + (n12 & 7) * ((PCT(SWELL_MAX) - lo) / 7));
        ka = M(ka, f);
        if (g[14] & 0x10) kb += e;
        else kb = M(kb, f);
    }
    n12 = g[12] & 15;
    s->exc -= M(s->exc, (n12 & 1 ? 23170 : Q15) >> (3 + (n12 >> 1)));

    /* rhythm: the genome's steps on the strands it moves, folds added on the beat or the folds scaled down by it */
    if (rd) {
        uint32_t rc = g[24], tg = (rc >> 3) & 3;
        int32_t r = rhythm(rc, glide);
        if (opz_tweak(OPZ_TWEAK_RHYTHM_SMOOTH) > 0) {
            int32_t a = 475545 / opz_tweak(OPZ_TWEAK_RHYTHM_SMOOTH);   /* 1 / its time in blocks, Q15 */
            if (s->rs < 0) s->rs = r;
            s->rs += M(r - s->rs, a > Q15 ? Q15 : a);
            r = s->rs;
        }
        r = M(r, rd);
        if (g[14] & 0x20) {
            int32_t f = Q15 - M(r, PCT(RHYTHM_CUT) > Q15 ? Q15 : PCT(RHYTHM_CUT));
            if (tg != 1) ka = M(clamp(ka, 0, Q15), f);
            if (tg) kb = M(clamp(kb, 0, Q15), f);
        } else {
            r = M(r, FOLDS(RHYTHM_FOLDS));
            if (tg != 1) ka += r;
            if (tg) kb += r;
        }
    }

    /* velocity, then what a strand keeps of its folds up high */
    ka = clamp((ka * s->accent) >> 14, 0, Q15);
    kb = clamp((kb * s->accent) >> 14, 0, Q15);
    ka = (FOLD + M(ka - FOLD, keep(inc, F_FOLD))) << 16;
    kb = (FOLD + M(kb - FOLD, keep(inc << 1, F_FOLD))) << 16;

    /* shape (mutated): four zones, each alone from the sine fold, 0 to full: bend (the genome's), mirror (the sine fold
     * sharpened through the triangle fold to mirror_end), wrap, crush (33, 17, 9, 5 then 3 levels). The mirror and the
     * wrap fall back above 1.5 kHz */
    int32_t x = clamp(opz_param_u16(params[OPZ_P_SUSTAIN]) + ((mx * (int32_t)((sp >> 4) & 3) * SPREAD(MUT_SHAPE)) >> 15),
                      0, 65535);
    int32_t zone = x >> 14, z = (x & 0x3fff) << 1, lv = zone == 3 ? (z * 6) >> 15 : 0;
    /* the declick: a new zone waits, the folds going to 0 (silent) over two blocks under the old shape kept in the
     * voice, then opening over two more under the new one (a crush level steps as it is: its own edges hide it) */
    if (s->ka == INT32_MIN) {
        s->ka = ka;
        s->kb = kb;
        s->zone = (uint8_t)zone;
    }
    if (zone != s->zone) {
        s->zone = (uint8_t)zone;
        if (s->dip < 3) s->dip = 4;
    }
    int32_t spare[6], *sh = s->dip > 2 ? spare : s->shape;   /* bend A, bend B, c, m, mask, h */
    sh[0] = sh[1] = sh[3] = sh[5] = 0;
    sh[2] = 16384;
    sh[4] = -1;
    if (zone == 0) {
        int32_t n10 = g[10] & 15, bd = 13107 + (n10 & 7) * 2809;
        sh[0] = M(n10 & 8 ? -bd : bd, z);
        n10 = g[10] >> 4;
        bd = 13107 + (n10 & 7) * 2809;
        sh[1] = M(n10 & 8 ? -bd : bd, z);
    } else if (zone == 1) {
        int32_t span = 16384 - opz_tweak(OPZ_TWEAK_MIRROR_END) * 16384 / 100;
        sh[2] = 16384 - M(M(z, keep(inc, F_WRAP)), span > Q15 ? Q15 : span);
    } else if (zone == 2) {
        sh[3] = M(z, keep(inc, F_WRAP));
    } else if (lv) {
        sh[4] = -(1 << (10 + lv));
        sh[5] = 1 << (9 + lv);
    }
    if (s->dip) {
        int d = s->dip--;
        if (d == 3) ka = kb = 0;
        else if (d != 1) {
            ka >>= 1;
            kb >>= 1;
        }
    }
    int32_t dka = (ka - s->ka) >> 6, dkb = (kb - s->kb) >> 6;

    /* splice (mutated): the genome's curve, equal power */
    int32_t t2 = clamp(opz_param_u16(params[OPZ_P_P2]) + ((ms * (int32_t)((sp >> 2) & 3) * SPREAD(MUT_SPLICE)) >> 15),
                       0, 65535);
    int32_t mid = 6554 + g[11] * 77, th;
    th = t2 < 32768 ? M(t2, mid) : mid + M(t2 - 32768, Q15 - mid);
    int32_t ga = gain(Q15 - th), gb = gain(th);

    /* stereo unison: strand A left, B right, wider with unison's depth (unison_width at full), narrower as splice
     * favours one strand (full at its middle, none at its ends) */
    int32_t uw = PCT(UNISON_WIDTH), even = (th << 1) - Q15;
    int32_t w = M(M(ud, uw > Q15 ? Q15 : uw), Q15 - (even ^ (even >> 31)));

    /* the envelope's level at the block's end (its decay as coef^64, its attack or fade as 64 steps from the start),
     * times the gains: one ramp each side */
    fract32 dl, dr;
    opz_voice_gains(&s->gains, params, s->amp, opz_key_gain(inc), &dl, &dr);
    fract32 level = OPZ_ADSR_LEVEL(env), coef = OPZ_ADSR_COEF(env), step = OPZ_ADSR_STEP(env);
    for (int i = 0; i < 6; i++) coef = opz_mul_q31(coef, coef);   /* coef^64 */
    fract32 l3 = opz_mul_q31(opz_mul_q31(level, level), level);
    fract32 end = opz_add_q31(opz_mul_q31(level, coef), opz_shl_q31(opz_mul_q31(ONE - l3, step), 6));
    if (end < 0) end = 0;
    fract32 gl = opz_mul_q31(level, s->gains.l), gr = opz_mul_q31(level, s->gains.r);
    s->gains.l += dl << 6;
    s->gains.r += dr << 6;
    fract32 dgl = (opz_mul_q31(end, s->gains.l) - gl) >> 6, dgr = (opz_mul_q31(end, s->gains.r) - gr) >> 6;
    OPZ_ADSR_LEVEL(env) = end;

    /* strand A on the note detuned up, B on twice it detuned down, a quarter turn ahead of the root (tri15 of p + 1/4:
     * a cosine's alignment) */
    uint32_t cp = s->cp, up = s->up;
    Strand st;
    st.p = up + 0x40000000u;
    st.dp = uinc;
    st.k = s->ka;
    st.dk = dka;
    st.bend = s->shape[0];
    st.c = s->shape[2];
    st.m = s->shape[3];
    st.mask = s->shape[4];
    st.h = s->shape[5];
    st.g = ga;
    st.buf = s_a;
    strand(&st);
    int32_t split = opz_tweak(OPZ_TWEAK_UNISON_SPLIT);
    if (split == 100) {
        st.p = (cp << 2) - (up << 1) + 0x40000000u;
        st.dp = (inc << 2) - (uinc << 1);
    } else {
        /* B's own phase (its detune a share of A's), gliding back onto twice the root's like A */
        if (!det) s->bp += (uint32_t)((int32_t)((cp << 1) - s->bp) >> 4);
        st.p = s->bp + 0x40000000u;
        st.dp = (inc << 1) - ((uint32_t)opz_mul_q31((int32_t)(uinc - inc), split * 21474836) << 1);
        s->bp += st.dp * OPZ_BLOCK_FRAMES;
    }
    st.k = s->kb;
    st.dk = dkb;
    st.bend = s->shape[1];
    st.g = gb;
    st.buf = s_b;
    strand(&st);

    s->cp = w ? stereo_out(out, cp, inc, gl, gr, dgl, dgr, w) : mono_out(out, cp, inc, gl, gr, dgl, dgr);
    s->up = up + uinc * OPZ_BLOCK_FRAMES;
    s->ka = ka;
    s->kb = kb;
}

OPZ_EXPORTS_INSTRUMENT();
