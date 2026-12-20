/*
 * helix — a DNA synth: every OP-Z grows its own instrument from a genome, 32 bytes the install writes into the engine
 * (dev/sdk/include/opz_genome.h), a hash of the unit's serial number. The same code, a different creature per unit.
 *
 * The voice: a carrier sine phase-modulated by a modulator with feedback (the nucleus), a shaper that adds even
 * harmonics, then a "throat" of two resonant formants at fixed frequencies mixed with the dry sound. The host's
 * ADSR, level, pan and velocity as TE's engines (opz_voice_gains), velocity also opening the index.
 *
 * The genes (byte: what it sets, the range it maps to):
 *   0      species: the modulator's ratio, by rarity: 1 and 2 (22 % each), 3 (19 %), 4 (11 %), 5 (9 %), 7 (5 %), and
 *          the inharmonic bells: sqrt 2 (5 %), e (5 %), pi (2 %). The higher and the inharmonic ones get less index
 *   1      shimmer: the modulator detuned by up to +-0.3 % (its beating with the carrier, 0 to ~2 Hz on a C4); a
 *          quarter of it on ratios 1 and 2, whose folded sidebands beat on the fundamental itself
 *   2      feedback: the modulator's own, 0..1.2 rad (towards a saw)
 *   3, 4   the index at P1 0 (0.1..1.5 rad) and at P1 255 (1.9..5.6 rad), scaled by the species
 *   5      the shaper's 2nd Chebyshev harmonic (even: warmth, asymmetry) at P1 255, 0..0.6
 *   6      how much P1 adds to the feedback, 0..0.6 rad at P1 255
 *   7, 8   the throat's formants F1 (250..1000 Hz) and F2 (800..3200 Hz), on octaves
 *   9      their bandwidth, 80..320 Hz
 *   10, 11 the throat's strength at P1 0 and at P1 255, 0.1..0.85 (it may close as P1 rises): the formants are
 *          added to the dry sound (up to +9 dB at F1 or F2), the dry sound lowered by up to 1 dB
 *   12     F1's share of the throat, 0.25..0.75
 *   13, 14 breath: the index at a note's start (0.25..2.25 times its own: a bloom or a pluck) and the time it takes
 *          to settle (15 ms..1.5 s)
 *   15, 16 metabolism: a slow motion of each voice (0.08..5 Hz) and its depth
 *   17     its weight on the index (low nibble, up to +-50 %) and on the throat (high nibble, up to +-25 %)
 *   18, 19 key cards: each key's own tuning (up to +-8 cents, mostly much less) and brightness (up to +-25 %)
 *   20     where P2 switches to the mutant's species, 0.3..0.7 of the knob
 *   21     the metabolism on pitch, up to +-5 cents
 *   22..31 the mutant's seed
 *
 * The knobs:
 *   P1   express: from the genome's quiet pole (its low index, no shaping, the throat's first strength) to its loud one
 *        (its high index, the shaper and feedback it adds, the throat's second strength)
 *   P2   mutate: every gene glides from the unit's genome to its mutant sibling's (each gene moved up to +-80 of 255,
 *        from the seed); the species switches at gene 20's point, at the next note
 *
 * The signal, per voice and block: the nucleus (a parabola modulator a sample ahead, its feedback the mean of its last
 * two outputs; a carrier from a 512-point sine table, interpolated), the shaper as one polynomial with the nucleus's
 * gain in it, the DC taken off (over ~90 ms); the throat at half rate ([1 3 3 1] / 8 decimator, two resonators with
 * 16-bit states, linear interpolation back); the dry nucleus and the formants mixed, then the host's envelope and the
 * gains at 16 bits (as supasaw's). Integer ratios fold sidebands onto the fundamental (ratio 1 at J0 - J2, ratio 2 at
 * J0 + J1): a gain brings the nucleus's power to a half-scale sine's, from its power over ~70 ms (log2 domain, the
 * gain's own log taken off), so species and indexes play within ~1.5 dB of each other.
 *
 * Loudness (K-weighted, lead, level 128, velocity 100, a 2 s line of sixteenths, 40 random genomes): median -28.6
 * (TE's lead median -28.1, supasaw -28.9), -30.2..-26.9. Over 60 genomes held notes spread 0.8 dB (standard
 * deviation), 3.8 dB in all: the throat's strength and the brightness (K-weighting) make the rest.
 *
 * CPU (`opz cycles`, measured on version 1's code): 160-162 cycles per sample per voice, worst block 175 (budget:
 * target 150, sustained 167, one block 188), the same for every genome (`opz cycles --genomes 4`: within 0.1). The
 * soak's costliest render 187 (200,000 blocks, a random genome). About 80 of it is the nucleus, 44 the throat, 29 the
 * envelope and gains, 11 the block's set-up. Over the 150 target: the nucleus's loop in Blackfin assembly is the way
 * down before a release. Built with -mspecld-anomaly and -mcsync-anomaly (dev/docs/engines.md rule 10).
 *
 * Every genome costs the same (the genes are coefficients, never code paths) and keeps the note's fundamental. The
 * mapping is a promise to every unit's owner: once released, never change what a genome sounds like (opz_genome.h,
 * the specimens' goldens: bell, drift, pluck).
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_env.h"
#include "opz_shape.h"

/* The reference genome: the specimen the simulator, the goldens and the catalog's build play, and an OP-Z that
 * doesn't say its serial number. Species 2, a vowel near "aw", a slow bloom. */
#define OPZ_GENOME_REFERENCE                                                                                          \
    0x50, 0xa0, 0x58, 0x60, 0x70, 0x30, 0x40, 0xa8, 0x60, 0x70, 0x50, 0x90, 0x88, 0xa0, 0x90, 0x60, 0x50, 0x53,     \
    0x40, 0x50, 0x80, 0x30, 0x1f, 0x8b, 0x27, 0xd4, 0x5e, 0x03, 0xb9, 0x6c, 0x41, 0xf2
#include "opz_genome.h"

/* GCC (the device build) unrolls the nucleus's loop: its chains then overlap (about 6 cycles a sample) */
#if defined(__GNUC__) && !defined(__clang__)
#define UNROLL __attribute__((optimize("unroll-loops")))
#else
#define UNROLL
#endif

#define ONE    OPZ_ONE
#define ONE28  0x10000000          /* 1.0 in Q28 (the bloom) */
#define CENT   1240794             /* 2^(1/1200) - 1, Q31 */
#define HZ     97392u              /* Q32 increment of 1 Hz at 44.1 kHz */
#define PI_FS  152982              /* pi / 44100, Q31 per Hz (a resonator's 1 - r per Hz of bandwidth) */
#define OUT_GAIN 0x0ad13c62         /* the voice's loudness, x 4 (Q31 0.25 = 1.0): TE's median at level 128 */

/* ---- the phenotype: what a genome grows into, set once in initModule ---------------------------------------------- */
typedef struct Pheno {
    uint32_t ratio;      /* the modulator's ratio, Q16 */
    fract32 shimmer;     /* its detune, signed fraction, Q31 */
    fract32 fb;          /* feedback, turns, Q31 */
    fract32 idx_lo, idx_hi; /* the index at P1 0 and 255, turns, Q31 */
    fract32 even;        /* the shaper's 2nd harmonic at P1 255, Q31 */
    fract32 fb_up;       /* the feedback P1 adds at 255, turns, Q31 */
    fract32 f1, f2;      /* the formants, Q32 increments (< 2^31) */
    fract32 bw;          /* 1 - r of the formants' poles, Q31 */
    fract32 tm_lo, tm_hi; /* the throat's share at P1 0 and 255, Q31 */
    fract32 fbal;        /* F1's share of the throat, Q31 */
    fract32 bloom0;      /* the index at a note's start, relative, Q28 */
    fract32 bloom_k;     /* its approach to 1 per block, Q31 */
    fract32 lfo_inc;     /* the metabolism's phase per block, Q32 turns (< 2^31) */
    fract32 lfo_idx, lfo_fmt, lfo_pitch; /* its depths on the index, the formants (fractions) and pitch, Q31 */
    fract32 card_det, card_bright;       /* the key cards' spreads, Q31 */
    fract32 thr;         /* P2's species switch, Q31 */
} Pheno;

static Pheno s_self, s_mut;
static uint32_t s_seed;    /* the key cards' hash seed */
static const ModuleCallbackInterface *s_cb;

/* ---- per-voice state: the host does not clear it between notes, init() does --------------------------------------- */
typedef struct State {
    uint32_t cp, mp;            /* the carrier's phase (of the next sample) and the modulator's (of mn) */
    int32_t m1, mn;             /* the modulator's last output and the next one (at the phase mp), Q15 */
    int32_t dc;                 /* the shaped nucleus's DC (1:1 ratios and the even shaper make some), Q14 */
    int32_t d1, d2;             /* the decimator's last two inputs, Q14 */
    int32_t x1, x2;             /* the throat's (half-rate) input, last two, Q14 */
    int32_t fp;                 /* the formants' last half-rate output, Q14 */
    int32_t y1a, y2a, y1b, y2b; /* the formants' outputs, last two each, Q14 */
    int32_t lpy;                /* log2 of the shaped nucleus's power before its gain, smoothed (Q16) */
    int32_t lg;                 /* log2 of that gain (Q16) */
    fract32 idx;                /* the index (Q31 turns), at the end of the last block: ramped across the next */
    int32_t bloom;              /* breath, Q28 */
    uint32_t lfo;               /* metabolism phase */
    uint32_t ratio;             /* the species of this note, Q16 */
    fract32 det, bright, vel;   /* this key's card and the note's velocity, Q31 */
    fract32 track_gain, amp;
    OpzGains gains;
    uint8_t fresh;              /* onNoteOn's last store: render starts the note */
} State;

_Static_assert(sizeof(State) <= OPZ_VOICE_STATE_BYTES, "the voice state must fit in OPZ_VOICE_STATE_BYTES");

/* ---- growing a genome ------------------------------------------------------------------------------------------- */

/* A gene byte as Q31 0..1. */
static inline fract32 u(uint32_t b) { return (fract32)(b * 0x00808080u); }
/* lo + (hi - lo) x b/255 */
static inline fract32 span(uint32_t b, fract32 lo, fract32 hi) { return lo + opz_mul_q31(u(b), hi - lo); }
/* a frequency lo_hz x 2^(octaves x b/255), as a Q32 increment */
static inline fract32 octaves(uint32_t b, uint32_t lo_hz, int32_t oct)
{
    return (fract32)opz_mul_u32_shr16(lo_hz * HZ, opz_exp2_q16(opz_mul_q31(u(b), oct << 16)));
}

/* Gene 0 -> the ratio (Q16) and the index's scale for it (Q31), by rarity. */
static uint32_t species(uint32_t b, fract32 *scale)
{
    uint32_t ratio;
    fract32 k;
    if (b < 56) ratio = 65536u, k = ONE;                     /* 1 */
    else if (b < 112) ratio = 131072u, k = 0x73333333;       /* 2: 0.9 */
    else if (b < 160) ratio = 196608u, k = 0x66666666;       /* 3: 0.8 */
    else if (b < 188) ratio = 262144u, k = 0x59999999;       /* 4: 0.7 */
    else if (b < 212) ratio = 327680u, k = 0x4ccccccc;       /* 5: 0.6 */
    else if (b < 224) ratio = 458752u, k = 0x40000000;       /* 7: 0.5 */
    else if (b < 238) ratio = 92682u, k = 0x46666666;        /* sqrt 2: 0.55 */
    else if (b < 250) ratio = 178145u, k = 0x40000000;       /* e: 0.5 */
    else ratio = 205887u, k = 0x39999999;                    /* pi: 0.45 */
    *scale = k;
    return ratio;
}

/* Written out gene by gene: no loop over the genome's bytes with a multiply (dev/docs/engines.md rule 11). */
static void grow(Pheno *p, const uint8_t *g)
{
    fract32 scale;
    p->ratio = species(g[0], &scale);
    fract32 sh = (fract32)(((int32_t)g[1] - 128) << 24);                      /* -1..1, its square kept signed */
    p->shimmer = opz_mul_q31(opz_mul_q31(sh, opz_abs_q31(sh)), 6442451);       /* +-0.3 % */
    if (p->ratio == 65536u || p->ratio == 131072u) p->shimmer >>= 2;
    p->fb = span(g[2], 0, 0x1999999a);                                         /* 0..0.2 turn */
    p->idx_lo = opz_mul_q31(span(g[3], 0x0346dc5d, 0x3d70a3d7), scale);        /* 0.0256..0.24 turn */
    p->idx_hi = opz_mul_q31(span(g[4], 0x26666666, 0x73333333), scale);        /* 0.3..0.9 turn */
    p->even = span(g[5], 0, 0x4ccccccd);                                       /* 0..0.6 */
    p->fb_up = span(g[6], 0, 0x0ccccccd);                                      /* 0..0.1 turn */
    p->f1 = octaves(g[7], 250, 2);
    p->f2 = octaves(g[8], 800, 2);
    p->bw = span(g[9], 80 * PI_FS, 320 * PI_FS);
    p->tm_lo = span(g[10], 0x0ccccccd, 0x6ccccccd);                            /* 0.1..0.85 */
    p->tm_hi = span(g[11], 0x0ccccccd, 0x6ccccccd);
    p->fbal = span(g[12], 0x20000000, 0x60000000);                             /* 0.25..0.75 */
    p->bloom0 = span(g[13], ONE28 >> 2, ONE28 * 2 + (ONE28 >> 2));            /* 0.25..2.25 */
    /* settling in 15 ms..1.5 s (2 decades): 1 / blocks */
    uint32_t blocks = (10u * opz_exp2_q16(opz_mul_q31(u(g[14]), 435159))) >> 16;   /* 10..1000 blocks */
    p->bloom_k = (fract32)opz_div_one_by(blocks + 1);
    /* 0.08..5.1 Hz (6 octaves), per block of 64 samples: 0.08 Hz is 498645 */
    p->lfo_inc = (fract32)opz_mul_u32_shr16(498645u, opz_exp2_q16(opz_mul_q31(u(g[15]), 6 << 16)));
    fract32 depth = u(g[16]);
    p->lfo_idx = opz_mul_q31(depth, (fract32)((g[17] & 15u) * 0x04444444u));  /* 0..0.5 */
    p->lfo_fmt = opz_mul_q31(depth, (fract32)((g[17] >> 4) * 0x02222222u));   /* 0..0.25 */
    p->lfo_pitch = opz_mul_q31(depth, (fract32)(g[21] * (5u * CENT / 255u)));
    fract32 c = u(g[18]);
    p->card_det = opz_mul_q31(opz_mul_q31(c, c), 8 * CENT);
    p->card_bright = span(g[19], 0, 0x20000000);                               /* 0..0.25 */
    p->thr = span(g[20], 0x26666666, 0x5999999a);                              /* 0.3..0.7 */
}

static inline uint32_t xorshift(uint32_t x)
{
    x ^= x << 13;
    x ^= x >> 17;
    return x ^ (x << 5);
}

/* Once, when the OP-Z loads the engine (or the simulator, after writing a specimen into opz_genome). */
uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = 0;
    uint8_t g[OPZ_GENOME_BYTES], m[OPZ_GENOME_BYTES];
    for (int i = 0; i < OPZ_GENOME_BYTES; i++) g[i] = opz_genome.bytes[i];
    uint32_t x = ((uint32_t)g[22] << 24 | (uint32_t)g[23] << 16 | (uint32_t)g[24] << 8 | g[25]) ^ 0x9e3779b9u;
    if (!x) x = 1;
    /* the mutant: each gene moved by up to +-80 of 255 (0.625 x a random -128..127), no multiply */
    for (int i = 0; i < OPZ_GENOME_BYTES; i++) {
        x = xorshift(x);
        int32_t d = (int32_t)(x >> 24) - 128;
        int32_t v = (int32_t)g[i] + (d >> 1) + (d >> 3);
        m[i] = (uint8_t)(v < 0 ? 0 : v > 255 ? 255 : v);
    }
    grow(&s_self, g);
    grow(&s_mut, m);
    s_seed = ((uint32_t)g[26] << 24 | (uint32_t)g[27] << 16 | (uint32_t)g[28] << 8 | g[29]) | 1u;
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

/* This key's card: its tuning and brightness offsets and the metabolism's phase, from the genome's seed. P2 picks the
 * note's species. render() starts the note (fresh, stored last). */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    State *s = state;
    uint32_t h = xorshift(xorshift(s_seed ^ ((uint32_t)note * 0x9e3779b1u)));
    fract32 w = params ? opz_param_q31(params[OPZ_P_P2]) : 0;
    s->ratio = w < s_self.thr ? s_self.ratio : s_mut.ratio;
    s->det = (fract32)(((int32_t)(h & 0xffffu) - 32768) << 16);       /* -1..1, times the spread in render */
    s->bright = (fract32)(((int32_t)(h >> 16) - 32768) << 16);
    s->lfo = h * 0x2545f491u;
    s->vel = opz_velocity_q31(velocity);
    s->amp = opz_shl_q31(opz_mul_q31(opz_mul_q31(s->vel, s->track_gain), OUT_GAIN), 2);
    s->gains.started = 0;
    __asm__ volatile("" ::: "memory");
    s->fresh = 1;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/* 1 below `from`, falling to 0 at twice `from` (an increment, from = 2^k): what a high note keeps. */
static inline fract32 fade_above(uint32_t inc, int k)
{
    uint32_t from = 1u << k;
    if (inc <= from) return ONE;
    if (inc >= from << 1) return 0;
    return (fract32)(((from << 1) - inc) << (31 - k));
}

static inline fract32 mix(fract32 a, fract32 b, fract32 w) { return opz_add_q31(a, opz_mul_q31(w, opz_sub_q31(b, a))); }

/* The genes at P2 = w: the unit's, mutated (each continuous gene on the line to its mutant's). Written out gene by
 * gene (dev/docs/engines.md rule 11). */
static void mutate(Pheno *p, fract32 w)
{
    const Pheno *a = &s_self, *z = &s_mut;
    p->shimmer = mix(a->shimmer, z->shimmer, w);
    p->fb = mix(a->fb, z->fb, w);
    p->fb_up = mix(a->fb_up, z->fb_up, w);
    p->idx_lo = mix(a->idx_lo, z->idx_lo, w);
    p->idx_hi = mix(a->idx_hi, z->idx_hi, w);
    p->even = mix(a->even, z->even, w);
    p->f1 = mix(a->f1, z->f1, w);
    p->f2 = mix(a->f2, z->f2, w);
    p->bw = mix(a->bw, z->bw, w);
    p->tm_lo = mix(a->tm_lo, z->tm_lo, w);
    p->tm_hi = mix(a->tm_hi, z->tm_hi, w);
    p->fbal = mix(a->fbal, z->fbal, w);
    p->bloom0 = mix(a->bloom0, z->bloom0, w);
    p->bloom_k = mix(a->bloom_k, z->bloom_k, w);
    p->lfo_inc = mix(a->lfo_inc, z->lfo_inc, w);
    p->lfo_idx = mix(a->lfo_idx, z->lfo_idx, w);
    p->lfo_fmt = mix(a->lfo_fmt, z->lfo_fmt, w);
    p->lfo_pitch = mix(a->lfo_pitch, z->lfo_pitch, w);
    p->card_det = mix(a->card_det, z->card_det, w);
    p->card_bright = mix(a->card_bright, z->card_bright, w);
}


/* Every product below is opz_mul16: 16 x 16 bits, doubled (fractional), one Blackfin instruction. */

/* The parabola 4 x (1 - |x|): a sine within 6 % (its third harmonic at -28 dB), the modulator's. Q15. */
static inline int32_t parabola15(uint32_t phase)
{
    int32_t x = (int32_t)phase >> 16;
    return opz_mul16(x, 32767 - (x ^ (x >> 31))) >> 14;
}

/* One sine cycle, 512 points and a guard (Q15): the carrier, interpolated. */
static const int16_t k_sine[513] = {
    0, 402, 804, 1206, 1608, 2009, 2410, 2811, 3212, 3612, 4011, 4410, 4808, 5205, 5602, 5998,
    6393, 6786, 7179, 7571, 7962, 8351, 8739, 9126, 9512, 9896, 10278, 10659, 11039, 11417, 11793, 12167,
    12539, 12910, 13279, 13645, 14010, 14372, 14732, 15090, 15446, 15800, 16151, 16499, 16846, 17189, 17530, 17869,
    18204, 18537, 18868, 19195, 19519, 19841, 20159, 20475, 20787, 21096, 21403, 21705, 22005, 22301, 22594, 22884,
    23170, 23452, 23731, 24007, 24279, 24547, 24811, 25072, 25329, 25582, 25832, 26077, 26319, 26556, 26790, 27019,
    27245, 27466, 27683, 27896, 28105, 28310, 28510, 28706, 28898, 29085, 29268, 29447, 29621, 29791, 29956, 30117,
    30273, 30424, 30571, 30714, 30852, 30985, 31113, 31237, 31356, 31470, 31580, 31685, 31785, 31880, 31971, 32057,
    32137, 32213, 32285, 32351, 32412, 32469, 32521, 32567, 32609, 32646, 32678, 32705, 32728, 32745, 32757, 32765,
    32767, 32765, 32757, 32745, 32728, 32705, 32678, 32646, 32609, 32567, 32521, 32469, 32412, 32351, 32285, 32213,
    32137, 32057, 31971, 31880, 31785, 31685, 31580, 31470, 31356, 31237, 31113, 30985, 30852, 30714, 30571, 30424,
    30273, 30117, 29956, 29791, 29621, 29447, 29268, 29085, 28898, 28706, 28510, 28310, 28105, 27896, 27683, 27466,
    27245, 27019, 26790, 26556, 26319, 26077, 25832, 25582, 25329, 25072, 24811, 24547, 24279, 24007, 23731, 23452,
    23170, 22884, 22594, 22301, 22005, 21705, 21403, 21096, 20787, 20475, 20159, 19841, 19519, 19195, 18868, 18537,
    18204, 17869, 17530, 17189, 16846, 16499, 16151, 15800, 15446, 15090, 14732, 14372, 14010, 13645, 13279, 12910,
    12539, 12167, 11793, 11417, 11039, 10659, 10278, 9896, 9512, 9126, 8739, 8351, 7962, 7571, 7179, 6786,
    6393, 5998, 5602, 5205, 4808, 4410, 4011, 3612, 3212, 2811, 2410, 2009, 1608, 1206, 804, 402,
    0, -402, -804, -1206, -1608, -2009, -2410, -2811, -3212, -3612, -4011, -4410, -4808, -5205, -5602, -5998,
    -6393, -6786, -7179, -7571, -7962, -8351, -8739, -9126, -9512, -9896, -10278, -10659, -11039, -11417, -11793, -12167,
    -12539, -12910, -13279, -13645, -14010, -14372, -14732, -15090, -15446, -15800, -16151, -16499, -16846, -17189, -17530, -17869,
    -18204, -18537, -18868, -19195, -19519, -19841, -20159, -20475, -20787, -21096, -21403, -21705, -22005, -22301, -22594, -22884,
    -23170, -23452, -23731, -24007, -24279, -24547, -24811, -25072, -25329, -25582, -25832, -26077, -26319, -26556, -26790, -27019,
    -27245, -27466, -27683, -27896, -28105, -28310, -28510, -28706, -28898, -29085, -29268, -29447, -29621, -29791, -29956, -30117,
    -30273, -30424, -30571, -30714, -30852, -30985, -31113, -31237, -31356, -31470, -31580, -31685, -31785, -31880, -31971, -32057,
    -32137, -32213, -32285, -32351, -32412, -32469, -32521, -32567, -32609, -32646, -32678, -32705, -32728, -32745, -32757, -32765,
    -32767, -32765, -32757, -32745, -32728, -32705, -32678, -32646, -32609, -32567, -32521, -32469, -32412, -32351, -32285, -32213,
    -32137, -32057, -31971, -31880, -31785, -31685, -31580, -31470, -31356, -31237, -31113, -30985, -30852, -30714, -30571, -30424,
    -30273, -30117, -29956, -29791, -29621, -29447, -29268, -29085, -28898, -28706, -28510, -28310, -28105, -27896, -27683, -27466,
    -27245, -27019, -26790, -26556, -26319, -26077, -25832, -25582, -25329, -25072, -24811, -24547, -24279, -24007, -23731, -23452,
    -23170, -22884, -22594, -22301, -22005, -21705, -21403, -21096, -20787, -20475, -20159, -19841, -19519, -19195, -18868, -18537,
    -18204, -17869, -17530, -17189, -16846, -16499, -16151, -15800, -15446, -15090, -14732, -14372, -14010, -13645, -13279, -12910,
    -12539, -12167, -11793, -11417, -11039, -10659, -10278, -9896, -9512, -9126, -8739, -8351, -7962, -7571, -7179, -6786,
    -6393, -5998, -5602, -5205, -4808, -4410, -4011, -3612, -3212, -2811, -2410, -2009, -1608, -1206, -804, -402,
    0,
};

/* sin(2 pi phase) in Q15 from k_sine, linearly interpolated (within 2e-5). */
static inline int32_t sine15(uint32_t phase)
{
    uint32_t i = phase >> 23;
    int32_t a = k_sine[i], b = k_sine[i + 1];
    return a + (opz_mul16(b - a, (int32_t)((phase >> 8) & 0x7fffu)) >> 16);
}

/* The throat's two resonators: poles r e^(+-jw), zeros at DC and Nyquist, unity gain at the peak. 16-bit states (Q14)
 * whose three products are summed at 32 bits and rounded once: the rounding noise, raised ~16 dB by the narrowest
 * formant, stays ~70 dB under the sound. Per block: a1 = 2 r cos w (Q14), r^2 and (1 - r^2) / 2 (Q15). */
typedef struct Formant {
    int32_t a1, r2, g;
} Formant;

/* inc and bw at the resonators' half rate (twice the full rate's). */
static inline Formant formant(fract32 inc, fract32 bw)
{
    Formant f;
    fract32 r = ONE - bw, r2 = opz_mul_q31(r, r);
    f.r2 = r2 >> 16;
    f.a1 = opz_mul_q31(r, opz_sine((uint32_t)inc + 0x40000000u)) >> 16;
    f.g = (ONE - r2) >> 17;
    return f;
}

/* One sample of a resonator, Q14 in and out: (g (x - x2) + a1 y1 - r2 y2), the products at Q29. */
static inline int32_t resonate(const Formant *f, int32_t x, int32_t x2, int32_t y1, int32_t y2)
{
    int32_t acc = ((opz_mul16(f->g, x) - opz_mul16(f->g, x2)) >> 1) + opz_mul16(f->a1, y1) - (opz_mul16(f->r2, y2) >> 1);
    return (acc + 0x4000) >> 15;
}

typedef struct Block {
    uint32_t inc, minc;
    fract32 idx, didx;              /* the index, Q31 turns, and its step per sample */
    int32_t fb, dc;                 /* feedback (Q15 turns), the DC (Q14) */
    int32_t k0, k1, k2;             /* the shaper's polynomial with the gain in it, Q13 */
    int32_t wd, w1, w2;             /* the mix: dry and the formants, Q13 */
    Formant fa, fb2;
} Block;

static int16_t s_x[OPZ_BLOCK_FRAMES];   /* the nucleus of one voice's block, Q14 */

/*
 * Pass 1a: the nucleus (the modulator with its feedback, the last two samples' mean; the carrier modulated by it) and
 * the shaper (k2 c^2 + k1 c + k0 by Horner, its gain in it: folded sidebands make integer ratios louder or quieter),
 * its DC taken off, into s_x (Q14).
 */
UNROLL static void nucleus_block(State *s, const Block *b)
{
    uint32_t cp = s->cp, mp = s->mp;
    const uint32_t inc = b->inc, minc = b->minc;
    int32_t m1 = s->m1, mn = s->mn;
    fract32 idx = b->idx;
    const fract32 didx = b->didx;
    const int32_t fb = b->fb, dc = b->dc, k0 = b->k0, k1 = b->k1, k2 = b->k2;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        /* the modulator runs a sample ahead, so its chain and the carrier's interleave */
        int32_t m = mn;
        mp += minc;
        mn = parabola15(mp + ((uint32_t)opz_mul16((m + m1) >> 1, fb) << 1));
        m1 = m;
        int32_t c = sine15(cp + ((uint32_t)opz_mul16(m, idx >> 16) << 1));
        int32_t p = k1 + (opz_mul16(k2, c) >> 16);
        s_x[i] = (int16_t)((((opz_mul16(p, c) >> 16) + k0) << 1) - dc);
        cp += inc;
        idx += didx;
    }
    s->cp = cp;
    s->mp = mp;
    s->m1 = m1;
    s->mn = mn;
}

/* The throat runs at half rate (its formants stay under 4.1 kHz): s_x decimated through [1 3 3 1] / 8 (-33 dB at
 * 18 kHz, what would fold onto a formant), the two resonators at 22.05 kHz, their sum interpolated back. */
#define HALF (OPZ_BLOCK_FRAMES / 2)
static int16_t s_h[HALF];   /* s_x decimated, Q14 */
static int16_t s_f[HALF];   /* the formants' weighted sum at half rate, Q14 */

/* Pass 1b: s_x decimated into s_h. Returns the nucleus's power over the block (the mean square of every other
 * sample, Q28) and adds its mean (Q14) into s->dc over ~90 ms. */
static int32_t decimate(State *s)
{
    int32_t p1 = s->d1, p2 = s->d2, power = 0, sum = 0;   /* the last two full-rate inputs */
    for (int i = 0; i < HALF; i++) {
        int32_t a = s_x[2 * i], b = s_x[2 * i + 1];
        s_h[i] = (int16_t)((p2 + 3 * p1 + 3 * a + b) >> 3);
        power += opz_mul16(a, a) >> 6;
        sum += a + b;
        p2 = a;
        p1 = b;
    }
    s->d1 = p1;
    s->d2 = p2;
    s->dc += sum >> 12;
    return power;
}

/* Pass 1c: F1 and F2 on s_h, weighted (Q13), into s_f. */
static void formants(State *s, const Formant *fa, const Formant *fb, int32_t w1, int32_t w2)
{
    int32_t x1 = s->x1, x2 = s->x2, a1 = s->y1a, a2 = s->y2a, b1 = s->y1b, b2 = s->y2b;
    for (int i = 0; i < HALF; i++) {
        int32_t x = s_h[i], ya = resonate(fa, x, x2, a1, a2), yb = resonate(fb, x, x2, b1, b2);
        x2 = x1;
        x1 = x;
        a2 = a1;
        a1 = ya;
        b2 = b1;
        b1 = yb;
        s_f[i] = (int16_t)((opz_mul16(w1, ya) + opz_mul16(w2, yb)) >> 14);
    }
    s->x1 = x1;
    s->x2 = x2;
    s->y1a = a1;
    s->y2a = a2;
    s->y1b = b1;
    s->y2b = b2;
}

static fract32 s_buf[OPZ_BLOCK_FRAMES];   /* one voice's block before the envelope, half scale */

/* Pass 1d: the dry nucleus (Q13 weight) and the formants interpolated back to full rate into s_buf. */
static void mix_block(State *s, int32_t wd)
{
    int32_t f0 = s->fp;
    for (int i = 0; i < HALF; i++) {
        int32_t f = s_f[i];
        s_buf[2 * i] = opz_shl_q31(opz_mul16(wd, s_x[2 * i]) + ((f0 + f) << 13), 3);
        s_buf[2 * i + 1] = opz_shl_q31(opz_mul16(wd, s_x[2 * i + 1]) + (f << 14), 3);
        f0 = f;
    }
    s->fp = f0;
}

/*
 * Pass 2: the envelope and the output gains (level x velocity x track x key, balanced by pan: opz_voice_gains, ramped
 * per sample), ADDED into the track's buffer at 16 bits (s_buf is at half scale: each product doubled). The level
 * keeps the host's step (opz_env.h): `full` is 0 for decay and release (step 0), 2 for attack and fade (coef 1.0),
 * 3 for sustain (the same step as 2, its (1 - r^3) x step taken once per block: `coef` is then that increment), 1
 * anything else. As supasaw's.
 */
static inline fract32 env_block(fract32 *out, fract32 level, fract32 coef, fract32 step, OpzGains *gains, fract32 dl,
                                fract32 dr, int full)
{
    fract32 gl = gains->l, gr = gains->r;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        int32_t y = opz_mul16(s_buf[i] >> 16, level >> 16) >> 16;
        out[2 * i] = opz_add_q31(out[2 * i], opz_shl_q31(opz_mul16(y, gl >> 16), 1));
        out[2 * i + 1] = opz_add_q31(out[2 * i + 1], opz_shl_q31(opz_mul16(y, gr >> 16), 1));
        gl = opz_add_q31(gl, dl);
        gr = opz_add_q31(gr, dr);
        if (full == 3) {
            level = opz_add_q31(level, coef);
        } else if (full == 2) {
            fract32 rr = level - (level > 0);
            int32_t r16 = rr >> 16;
            level = opz_add_q31(rr, opz_mul_q31(ONE - opz_mul16(opz_mul16(r16, r16) >> 16, r16), step));
        } else {
            level = full ? opz_env_tick(level, coef, step) : opz_env_tick0(level, coef);
        }
    }
    gains->l = gl;
    gains->r = gr;
    return level;
}

/* log2(v) in Q16 for v >= 1: the exponent, the mantissa's fraction by x + 0.3466 x (1 - x) (within 0.01 octave). */
static int32_t log2_q16(int32_t v)
{
    if (v < 1) v = 1;
    int n = opz_norm32(v);
    uint32_t x = (uint32_t)((v << n) - 0x40000000) >> 14;
    return ((30 - n) << 16) + (int32_t)(x + ((((x * (65536u - x)) >> 16) * 22713u) >> 16));
}

/* A ramp's per-sample step from the last block's end to this block's target. */
#define RAMP(field, target, d)                                                                                        \
    do {                                                                                                              \
        if (fresh) s->field = (target);                                                                               \
        b.field = s->field;                                                                                           \
        b.d = (opz_sub_q31((target), s->field)) >> 6;                                                                 \
        s->field = b.field + b.d * OPZ_BLOCK_FRAMES;                                                                  \
    } while (0)

void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    State *s = state;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
    s_cb->updateParametersADSR(env, params[OPZ_P_ATTACK], params[OPZ_P_DECAY], params[OPZ_P_SUSTAIN],
                               params[OPZ_P_RELEASE]);

    /* the genes of this block: the unit's genome, mutated by P2; P1 expresses them */
    fract32 w = opz_param_q31(params[OPZ_P_P2]), t = opz_param_q31(params[OPZ_P_P1]);
    Pheno now;
    mutate(&now, w);
    const Pheno *g = &now;
    fract32 shimmer = g->shimmer, fb = g->fb, idx_lo = g->idx_lo, idx_hi = g->idx_hi, even = g->even;
    fract32 fb_up = g->fb_up, f1 = g->f1, f2 = g->f2, bw = g->bw, tm_lo = g->tm_lo, tm_hi = g->tm_hi, fbal = g->fbal;
    fract32 bloom_k = g->bloom_k, lfo_inc = g->lfo_inc, lfo_idx = g->lfo_idx, lfo_fmt = g->lfo_fmt;
    fract32 lfo_pitch = g->lfo_pitch, card_det = g->card_det, card_bright = g->card_bright;

    int fresh = s->fresh;
    if (fresh) {
        s->cp = s->mp = 0;
        s->m1 = s->mn = s->dc = s->d1 = s->d2 = s->x1 = s->x2 = s->fp = 0;
        s->y1a = s->y2a = s->y1b = s->y2b = 0;
        s->bloom = g->bloom0;
        s->lpy = -162152;                                                     /* log2 0.18: a sine through the shaper's 0.6 */
        s->lg = -17228;                                                       /* to a half-scale sine's power (0.125) */
        s->fresh = 0;
    }

    /* metabolism: this voice's slow motion */
    s->lfo += (uint32_t)lfo_inc;
    fract32 lv = opz_sine(s->lfo);

    /* pitch at the middle of the block, this key's tuning and the metabolism on it, held below Nyquist */
    int32_t half = pitchSlope * (OPZ_BLOCK_FRAMES / 2);
    uint32_t inc = pitch + (uint32_t)half;
    if (half < 0 ? inc > pitch : inc < pitch) inc = pitch;
    if (inc > 0x7fffffffu) inc = 0x7fffffffu;
    fract32 det = opz_add_q31(opz_mul_q31(s->det, card_det), opz_mul_q31(lv, lfo_pitch));
    inc += (uint32_t)opz_mul_q31((fract32)inc, det);
    if (inc > 0x7fffffffu) inc = 0x7fffffffu;

    Block b;
    b.inc = inc;
    uint32_t minc = opz_mul_u32_shr16_sat(inc, s->ratio);
    minc += (uint32_t)opz_mul_q31((fract32)minc, shimmer);
    b.minc = minc;
    fract32 keep_m = fade_above(minc, 28), keep_c = fade_above(inc, 27);
    b.fb = opz_mul_q31(opz_add_q31(fb, opz_mul_q31(fb_up, t)), keep_m) >> 16;
    b.dc = s->dc;

    /* the index: P1, breath, velocity, the key's brightness, the metabolism, faded at the top */
    fract32 idx = mix(idx_lo, idx_hi, t);
    idx = opz_shl_q31(opz_mul_q31(idx, s->bloom), 3);
    idx = opz_mul_q31(idx, 0x39999999 + opz_mul_q31(s->vel, 0x46666666));     /* 0.45 + 0.55 velocity */
    idx = opz_add_q31(idx, opz_mul_q31(idx, opz_add_q31(opz_mul_q31(s->bright, card_bright), opz_mul_q31(lv, lfo_idx))));
    idx = opz_mul_q31(idx, keep_m);
    if (idx > 0x60000000) idx = 0x60000000;                                   /* 0.75 turn: the product stays in 32 bits */
    s->bloom += opz_mul_q31(ONE28 - s->bloom, bloom_k);
    RAMP(idx, idx, didx);

    /* the shaper: g n (c + e T2), n = 0.6 / (1 + e) (headroom for the DC), g the gain that brings it to a half-scale
     * sine's power (0.125) from its power before it, smoothed over ~70 ms (a low note's cycle), 0.25..1.9: the
     * polynomial 2eng c^2 + ng c - eng, Q13 */
    fract32 e = opz_mul_q31(opz_mul_q31(even, t), keep_c);
    fract32 n = opz_mul_q31(opz_recip_q31(0x40000000 + (e >> 1)), 0x4ccccccd);
    int32_t lg = (-(3 << 16) - s->lpy) >> 1;
    lg = lg < -(2 << 16) ? -(2 << 16) : lg > 60686 ? 60686 : lg;
    s->lg = lg;
    int32_t gain = (int32_t)(opz_exp2_q16(lg) >> 2);                            /* Q14 */
    int32_t ng = opz_mul16(n >> 16, gain) >> 15, eng = opz_mul16(opz_mul_q31(e, n) >> 16, gain) >> 15;   /* Q14 */
    b.k2 = eng;
    b.k1 = ng >> 1;
    b.k0 = -(eng >> 1);

    /* the throat, its formants moved by the metabolism */
    fract32 tm = mix(tm_lo, tm_hi, t), lf = opz_mul_q31(lv, lfo_fmt);
    b.fa = formant(opz_add_q31(f1, opz_mul_q31(f1, lf)) << 1, bw << 1);
    b.fb2 = formant(opz_add_q31(f2, opz_mul_q31(f2, lf)) << 1, bw << 1);
    /* the mix, Q13: dry 1 - 0.15 tm, the formants 1.5 tm shared by F1's balance */
    fract32 tf = opz_mul_q31(tm, 0x60000000);                                   /* 1.5 tm, Q30 */
    b.wd = (ONE - opz_mul_q31(tm, 0x13333333)) >> 18;
    b.w1 = opz_mul_q31(tf, fbal) >> 17;
    b.w2 = opz_mul_q31(tf, ONE - fbal) >> 17;

    fract32 dl, dr;
    opz_voice_gains(&s->gains, params, s->amp, opz_key_gain(inc), &dl, &dr);

    /* the nucleus, the throat; then the nucleus's power before its gain (log2 of the mean square: Q28, less the
     * gain's), smoothed 1/47 a block */
    nucleus_block(s, &b);
    int32_t p = decimate(s);
    formants(s, &b.fa, &b.fb2, b.w1, b.w2);
    s->lpy += opz_mul_q31(log2_q16(p) - (28 << 16) - (lg << 1) - s->lpy, 0x02bb2fec);

    mix_block(s, b.wd);
    fract32 level = OPZ_ADSR_LEVEL(env), coef = OPZ_ADSR_COEF(env), step = OPZ_ADSR_STEP(env);
    if (!step) {
        level = env_block(out, level, coef, 0, &s->gains, dl, dr, 0);
    } else if (coef == ONE && OPZ_ADSR_STAGE(env) == OPZ_STAGE_SUSTAIN) {
        int32_t r16 = (level - (level > 0)) >> 16;
        fract32 d = opz_mul_q31(ONE - opz_mul16(opz_mul16(r16, r16) >> 16, r16), step) - (level > 0);
        level = env_block(out, level, d, step, &s->gains, dl, dr, 3);
        if (level < 0) level = 0;
    } else if (coef == ONE) {
        level = env_block(out, level, coef, step, &s->gains, dl, dr, 2);
    } else {
        level = env_block(out, level, coef, step, &s->gains, dl, dr, 1);
    }
    OPZ_ADSR_LEVEL(env) = level;
}

OPZ_EXPORTS_INSTRUMENT();
