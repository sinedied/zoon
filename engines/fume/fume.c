/*
 * fume — FM drums for the OP-Z's drum tracks (kick, snare, perc, sample): every key is an FM patch (a carrier, a
 * modulator with feedback, an optional second modulator, filtered noise), each with its own pitch sweep and its own
 * envelopes for the level, the index and the noise.
 *
 *   keys     page 0: a 24-key digital kit (kicks, snares, clap, rim, toms, hats, ride, cowbell, bell, blip, zap, laser,
 *            wood, metal, shaker, clicks, a growl); page +2: a glitch kit; pages -2, -1, +1: an FM tom, an FM boom and an
 *            FM bell, chromatic
 *   P1       pitch in whole semitones as TE's drum sampler reads it: -32 (0) .. -1 (123), 0 (124..132, a centre
 *            detent), +1 (133) .. +31 (255); every operator and the noise filter together, read every block
 *   P2       FM: 0 each key's own index; up, every index higher (up to 4 x at 255): brighter, harsher
 *   filter   ratio (the OS filter is off): the centre (127..128) the keys' own; left the modulators lower (rounder,
 *            sub-harmonic), right higher (brighter, inharmonic), continuously; read every block, so an LFO on it
 *            sweeps the ratio, the classic FM wobble
 *   resonance  feedback on top of the key's: sine -> saw -> noise
 *   attack   sweep: a deeper, longer pitch sweep on top of the key's (punch -> zap -> laser)
 *   decay    every length (level, index, noise): 0 an eighth, 170 as voiced, 255 eight times longer
 *   sustain  dynamics: how much velocity raises (above 100) or lowers (below) the index
 *   release  grit: 0 clean; 1 -> 128 a wavefolder; 129 -> 255 a bitcrusher (bits, then the sample rate)
 *   portamento (hold track + red dial): randomness, each hit's pitch, index, ratios and sweep a little (or a lot) off
 *   note style (play mode): retrig, mono one-shots; gate: the note-off ends the hit; loop: a held key repeats at the
 *            tempo (1/32), each repeat drawn anew (with portamento: stutters)
 *
 * The operators are sines from the host's table (phase modulation, as the DX7's FM): the modulators' outputs move the
 * carrier's phase (and, stacked, the first modulator's), the modulator's last two outputs averaged its own (feedback).
 * Noise goes through one state-variable filter and, as "noise FM", into the carrier's phase.
 *
 * The sounds are data, in plug.json's tables (dev/sdk/README.md § Tables): "kit", "glitch" (one sound per key) and
 * "pages". The numbers around them are tweaks.
 *
 * A hit is set up in onNoteOn (the voice marked busy meanwhile) and starts in render. The voice ends itself when its
 * carrier and noise fall under the silence threshold (or a closed hat chokes an open one). Same ground rules as every
 * engine: integers only, no division in the sample loop, P1, P2 and the filter page read every block, level, pan and
 * velocity applied here (opz_voice_gains): the FM kick at level 200, velocity 100, about -15 dBFS, as otoh and nioh.
 *
 * Not yet proven on hardware: the filter page on a drum track, the portamento byte, the play modes' bytes and
 * note-offs, octave pages +-2 (read from the OS's code). Each degrades safely: without them retrig plays, the hits
 * are the same, the pages fold.
 *
 * CPU (`opz cycles`, measured on version 2's code; per sample per voice): mean 73-136 by key (the ride, with two
 * modulators ringing 2.5 s, the costliest), worst block 161 (166 at a loop mode's repeat); target 150, sustained 167,
 * one block 188. `--define FUME_FORCE_KEY=n`, `FUME_FORCE_PAGE=n`, `FUME_FORCE_MODE=0..3` or `FUME_FORCE_GRIT=byte`
 * times one key, page, play mode or release value. All C, no asm: the loops keep their values in 16-bit pairs and
 * single-cycle multiplies. The voice state is 188 of its 280 bytes. A CSYNC at render's end (rule 12, drain()), the
 * same bits as version 1.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_env.h"
#include "opz_tweak.h"

#define INC_MAX    0x70000000u   /* 19.3 kHz: an operator's highest pitch */
#define NOISE_ONCE 0x22000000u   /* ~5.86 kHz: the noise filter's highest frequency (stable at every resonance) */
#define ST(n)      ((n) * 256)   /* semitones, Q8 */
#define HALF       32896         /* a dial at byte 128 */
#define DETENT     260           /* the filter dial's centre: 32768 +- this plays the keys' ratios */
#define MAX_LEN    (30u * OPZ_SAMPLE_RATE)
#define TAU        1512767u      /* fall64's constant for a time constant (to 1/e) */
#define T60        10449715u     /* fall64's constant for a T60 (to -60 dB) */
#define INC_440    42852260u     /* 440 Hz as a Q32 increment */
#define RAD        652           /* a radian in the operators' index units (1 / (2 pi 8), Q15), x 100 below */

#define COLD __attribute__((noinline, optimize("Os")))   /* per note or per block: for size */
#define HOT  __attribute__((always_inline)) static inline

#define FL_OPEN   0x01          /* cut by the track's closed keys */
#define FL_HP     0x02          /* the noise filter is a high-pass */
#define FL_NF     0x04          /* the noise filter's frequency is to be derived (P1 or the tuning moved) */
#define FL_THREE  0x08          /* the three-operator loop (a second modulator or noise FM) */
#define FL_STACK  0x10          /* the second modulator modulates the first (else the carrier) */

enum { KIT_ROWS = 24, GLITCH0 = 24, PAGES0 = 48, ROWS = 51 };

_Static_assert(OPZ_TABLE_KIT_ROWS == 24 && OPZ_TABLE_GLITCH_ROWS == 24, "kit and glitch: one row per key");
_Static_assert(OPZ_TABLE_PAGES_ROWS == 3, "pages: -2, -1, +1");
_Static_assert(OPZ_TABLE_GLITCH_COLS == OPZ_TABLE_KIT_COLS && OPZ_TABLE_PAGES_COLS == OPZ_TABLE_KIT_COLS &&
                   OPZ_COL_GLITCH_CHOKE == OPZ_COL_KIT_CHOKE && OPZ_COL_PAGES_CHOKE == OPZ_COL_KIT_CHOKE &&
                   OPZ_COL_GLITCH_NOTE == OPZ_COL_KIT_NOTE && OPZ_COL_PAGES_NFM == OPZ_COL_KIT_NFM,
               "glitch and pages have the kit's columns");

typedef struct State {
    uint32_t stop, end;  /* the voice ending itself: the drum envelope's fall from `stop` to `end` (frames) */
    uint32_t pos;        /* frames since the hit */
    uint32_t phc, phm, ph2;   /* the carrier's, the modulator's and the second modulator's phases */
    uint32_t ic;         /* the carrier's pitch at the last block's end (the sweep ramps from it) */
    uint32_t base;       /* the carrier's pitch without the sweep (for ikey) */
    uint32_t rm, rm2;    /* the modulators' ratios to the carrier, x the filter's factor, Q16 (for fkey) */
    uint32_t ikey, fkey, dkey;   /* P1's byte and the pitch; the filter's top bits; decay's and attack's */
    uint32_t pkey;       /* P2's top bits dmul is for */
    uint32_t dmul;       /* every index's factor (P2, velocity, randomness), Q16 */
    fract32 aenv, ienv, penv, nenv;   /* the carrier's level, the index, the sweep, the noise: 1 at the hit */
    fract32 ad, idf, pd, nd;          /* their falls over a block (for dkey) */
    fract32 lvl;         /* the carrier's and noise's level at the last block's end (s_buf's scale) */
    fract32 amp;         /* velocity x track gain x level tweak x the key's level */
    OpzGains gains;      /* level, pan, ramped per block */
    OpzSvf svf;
    uint32_t seed;       /* the noise (xorshift), and the repeats' draws */
    fract32 held;        /* the crusher's held sample */
    uint32_t roll;       /* the loop mode's next repeat, frames since the hit */
    uint32_t bpos;       /* the last burst's start */
    int32_t sw;          /* the sweep (with attack's and randomness), Q8 semitones (for dkey) */
    int16_t ma;          /* the modulator's last output (feedback) */
    int16_t lt60, li_t, ln_t, lsw;   /* the key's carrier, index, noise and sweep times, Q8 log2 of samples */
    int16_t rc, ri, rr, rs;          /* randomness: pitch (Q8 st), index, ratios (Q8 oct), sweep (Q15) */
    int16_t voct;        /* velocity's share of the index, Q8 octaves */
    int16_t isemi;       /* the carrier's semitones in base, Q8 */
    int16_t nf, nq;      /* the noise filter's frequency and damping, Q15 */
    uint32_t ngain;      /* the band-pass's level make-up (its bandwidth's), Q16 */
    uint8_t row, key, chroma, track, flags, choke, vel, note;
    uint8_t start;       /* 2 while onNoteOn sets the hit up (render leaves the voice alone), 1 its first block to come */
    uint8_t off, ending, bursts, hcnt, tone, nlv, nfm;
} State;

_Static_assert(sizeof(State) <= OPZ_VOICE_STATE_BYTES, "the voice state must fit in OPZ_VOICE_STATE_BYTES");

static const ModuleCallbackInterface *s_cb;
static uint8_t s_choke[16];   /* per track: bumped by every closed key; an open one that sees it move ends */
static uint32_t s_rng = 0x6d2b79f5u;   /* onNoteOn's draws (randomness) */

/* The voice's mono signal over the block: the carrier at most a quarter of full scale, the noise on top. Shared by every voice: the OS renders voices one
 * after the other and every call writes what it reads. */
static fract32 s_buf[OPZ_BLOCK_FRAMES];

/* CSYNC at render's end: its operators', noise's and output's hardware loops store to s_buf (a static: the slot,
 * external memory), and a BF707 core can hang when an interrupt returns into such a loop; a CSYNC after it cures that,
 * a NOP doesn't (dev/docs/engines.md rule 12). The same bits. */
static inline void drain(void)
{
#if defined(__bfin__)
    __asm__ volatile("CSYNC;" ::: "memory");
#endif
}

static inline int32_t clampi(int32_t x, int32_t lo, int32_t hi) { return x < lo ? lo : x > hi ? hi : x; }
static inline int32_t dial(uint32_t p) { return opz_param_u16(p); }

/* 16 x 16 -> 32 fractional multiply, one Blackfin instruction (-1 x -1 saturates), the same bits on the host. */
#if defined(__bfin__)
HOT fract32 mul16(int32_t a, int32_t b) { return __builtin_bfin_mult_fr1x32((fract16)a, (fract16)b); }
#else
HOT fract32 mul16(int32_t a, int32_t b)
{
    int32_t p = (int32_t)(fract16)a * (fract16)b;
    return p == 0x40000000 ? INT32_MAX : p * 2;
}
#endif

/* One out-of-line copy each of the header's per-note maths (inlined everywhere, they would fill the slot). */
COLD static uint32_t exp2q(int32_t x) { return opz_exp2_q16(x); }
COLD static uint32_t mulsat(uint32_t a, uint32_t b) { return opz_mul_u32_shr16_sat(a, b); }
COLD static uint32_t mulu(uint32_t a, uint32_t b) { return opz_mul_u32_shr16(a, b); }
COLD static uint32_t div1(uint32_t n) { return opz_div_one_by(n); }

/* log2(n) in Q8, n >= 1. */
COLD static int32_t log2_q8(uint32_t n)
{
    if (n < 1) n = 1;
    if (n > 0x7fffffffu) n = 0x7fffffffu;
    int k = opz_norm32((int32_t)n);                        /* n << k in [2^30, 2^31) */
    int32_t f = (int32_t)(((n << k) - 0x40000000u) >> 14); /* the mantissa's fraction, Q16 */
    int32_t c = (int32_t)(((uint32_t)f * (uint32_t)(65536 - f)) >> 16);
    return ((30 - k) << 8) + ((f + ((c * 22713) >> 16)) >> 8);   /* log2(1 + f) ~ f + 0.3466 f (1 - f) */
}

/* ms -> Q8 log2 of samples. */
COLD static int32_t ms_q8(uint32_t ms) { return log2_q8(ms * 44u + ((ms * 13u) >> 7)); }

/* A fall over one block for a time given as Q8 log2 of samples: k = TAU for a time constant (to 1/e), T60 for a T60
 * (to -60 dB). Two exponentials, no division. */
COLD static fract32 fall64(int32_t l, uint32_t k)
{
    uint32_t t = exp2q((18 * 256 - clampi(l, 4 * 256, 5600)) << 8);   /* 2^(18 - log2 samples), Q16 */
    int32_t x = (int32_t)(mulu(t >> 8, k) >> 8);                       /* octaves of fall, Q16 */
    uint32_t c = exp2q(-x);
    return c >= 0x10000u ? OPZ_ONE : (fract32)(c << 15);
}

/* 2^(octaves Q8) in Q16. */
COLD static uint32_t oct_gain(int32_t q8) { return exp2q(clampi(q8, -14 * 256, 14 * 256) << 8); }

/* inc moved by Q8 semitones and by the host's tuning (tune6 = pitch << 6: x pitch / 1024), saturated. */
COLD static uint32_t shift_inc(uint32_t inc, int32_t semis_q8, uint32_t tune6)
{
    int32_t x = (clampi(semis_q8, -ST(96), ST(96)) * 21845) >> 10;   /* / 12, in Q16 octaves */
    return mulsat(inc, mulu(exp2q(x), tune6));
}

/* P1 as TE's drum sampler reads it, in semitones: byte 0..123 -> -32..-1 (four bytes each), 124..132 -> 0 (the
 * centre detent), 133..255 -> +1..+31. */
COLD static int32_t p1_semis(uint32_t p1)
{
    int32_t b = (int32_t)((p1 >> 23) & 0xffu);
    if (b > 123) return b < 133 ? 0 : ((b - 133) >> 2) + 1;
    return ((b + 3) >> 2) - 32;
}

/* The voice's sound: its kit row, its glitch row or its page's, read through one pointer (the tables' generated arrays:
 * int16_t on the OP-Z, the lab's live int32_t). */
#ifdef OPZ_TWEAKS_LIVE
typedef int32_t Cell;
COLD static const Cell *obj_row(uint32_t row)
{
    return &opz_table_live[row < GLITCH0  ? OPZ_TABLE_KIT_OFFSET + row * OPZ_TABLE_KIT_COLS
                           : row < PAGES0 ? OPZ_TABLE_GLITCH_OFFSET + (row - GLITCH0) * OPZ_TABLE_GLITCH_COLS
                                          : OPZ_TABLE_PAGES_OFFSET + (row - PAGES0 > 2u ? 2u : row - PAGES0) * OPZ_TABLE_PAGES_COLS];
}
#else
typedef __typeof__(opz_table_KIT_[0]) Cell;
_Static_assert(sizeof(opz_table_KIT_[0]) == sizeof(opz_table_GLITCH_[0]) &&
                   sizeof(opz_table_KIT_[0]) == sizeof(opz_table_PAGES_[0]),
               "kit, glitch and pages have one cell type");
COLD static const Cell *obj_row(uint32_t row)
{
    return row < GLITCH0  ? &opz_table_KIT_[row * OPZ_TABLE_KIT_COLS]
           : row < PAGES0 ? &opz_table_GLITCH_[(row - GLITCH0) * OPZ_TABLE_GLITCH_COLS]
                          : &opz_table_PAGES_[(row - PAGES0 > 2u ? 2u : row - PAGES0) * OPZ_TABLE_PAGES_COLS];
}
#endif
#define OBJ(s, C) ((int32_t)obj_row((s)->row)[OPZ_COL_KIT_##C])
#define COL(o, C) ((int32_t)(o)[OPZ_COL_KIT_##C])

/* A tweak in 1/100 octaves as Q8 octaves; dB as Q8 octaves of gain. */
static inline int32_t oct_q8(int32_t centi) { return (centi * 655) >> 8; }
static inline int32_t db_q8(int32_t db) { return (db * 10885) >> 8; }

/* A draw in -32768..32767 from a local LCG. */
static inline int32_t rnd16(uint32_t *r)
{
    *r = *r * 1664525u + 1013904223u;
    return (int32_t)*r >> 16;
}

/* A ratio x 100 as Q16. */
static inline uint32_t ratio_q16(int32_t r100) { return (uint32_t)clampi(r100, 25, 1600) * 655u + (((uint32_t)r100 * 23u) >> 6); }

/* Move the drum envelope's end to now: the host fades the voice out in `frames` and frees it. */
COLD static void end_soon(State *s, uint32_t frames)
{
    s->stop = s->pos;
    s->end = s->pos + frames;
    s->ending = 1;
}

COLD static void setup_hit(State *s, const uint32_t *params, int key, int page, int vel, int note, uint32_t r);

__attribute__((optimize("Os"))) uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb,
                                                    uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = 0;
    return 1;
}

__attribute__((optimize("Os"))) void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2; (void)mem; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->track = (uint8_t)(track & 15u);
}

/* A hit: the voice marked busy (render leaves it alone), the hit set up, then started from render's next block. The
 * octave pages: 0 the kit, +2 the glitch kit, -2, -1, +1 the pages' instruments (beyond +-2, folded onto the last). */
__attribute__((optimize("Os"))) void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    State *s = state;
    s->start = 2;
    __asm__ volatile("" ::: "memory");
    int rel = (note < 0 ? 0 : note > 127 ? 127 : note) - OPZ_DRUM_FIRST_KEY, page = 0;
    while (rel < 0) { rel += 24; page--; }
    while (rel >= 24) { rel -= 24; page++; }
    page = clampi(page, -2, 2);
#ifdef FUME_FORCE_KEY
    rel = FUME_FORCE_KEY;   /* opz cycles --define FUME_FORCE_KEY=n: time one key's sound */
#endif
#ifdef FUME_FORCE_PAGE
    page = FUME_FORCE_PAGE;
#endif
    if (!params) {   /* never on an instrument (an effect's re-sent note): keep the last hit */
        s->start = 0;
        return;
    }
    s_rng = s_rng * 1664525u + 1013904223u;
    setup_hit(s, params, rel, page, velocity, note & 127, s_rng);
    __asm__ volatile("" ::: "memory");
    s->start = 1;   /* last: render starts the hit from its next block */
}

/* A note-off: the gate and loop play modes read it (the gate byte says it too). Short and idempotent. */
void onNoteOff(int note, void *state)
{
    State *s = state;
    if ((note & 127) == s->note) s->off = 1;
}

/* The level tweak (%) as a Q31 gain over 2. On the OP-Z the tweak is a constant and so is this. */
COLD static fract32 level_gain(void) { return (fract32)(clampi(opz_tweak(OPZ_TWEAK_LEVEL), 0, 200) * 10737418); }

/* The decay dial's octaves around the voiced lengths (byte 170): the decay_lo tweak's at 0, decay_hi's at 255. */
COLD static int32_t decay_oct(uint32_t dw)
{
    int32_t d = dial(dw);
    return d < 43690 ? (oct_q8(clampi(opz_tweak(OPZ_TWEAK_DECAY_LO), -600, 0)) * (43690 - d) * 3) >> 17
                     : (oct_q8(clampi(opz_tweak(OPZ_TWEAK_DECAY_HI), 0, 600)) * (d - 43690) * 3) >> 16;
}

/* The randomness of a hit (or a loop's repeat), portamento's share: pitch, index, ratios, sweep. */
COLD static void draw(State *s, uint32_t r, int32_t h)
{
    s->rc = (int16_t)((((oct_q8(clampi(opz_tweak(OPZ_TWEAK_RND_C), 0, 1200)) * rnd16(&r)) >> 15) * h) >> 16);
    s->ri = (int16_t)((((oct_q8(clampi(opz_tweak(OPZ_TWEAK_RND_IDX), 0, 300)) * rnd16(&r)) >> 15) * h) >> 16);
    s->rr = (int16_t)((((oct_q8(clampi(opz_tweak(OPZ_TWEAK_RND_RATIO), 0, 200)) * rnd16(&r)) >> 15) * h) >> 16);
    s->rs = (int16_t)((((clampi(opz_tweak(OPZ_TWEAK_RND_SWEEP), 0, 100) * 327 * rnd16(&r)) >> 15) * h) >> 16);
    s->ikey = s->fkey = s->pkey = s->dkey = 0xffffffffu;   /* every cache: derive again */
}

/* A hit's setup, in onNoteOn (render leaves the voice alone meanwhile): the sound, its levels and times, the
 * randomness. The per-note states start in render (begin_hit). */
COLD static void setup_hit(State *s, const uint32_t *params, int key0, int page, int vel, int note, uint32_t r)
{
    uint32_t key = key0 >= 0 && key0 < 24 ? (uint32_t)key0 : 0;
    s->row = (uint8_t)(page == 0 ? (int)key : page == 2 ? GLITCH0 + (int)key : PAGES0 + (page < 0 ? page + 2 : 2));
    s->key = (uint8_t)key;
    s->chroma = (uint8_t)(page && page != 2 ? key : 0);
    s->vel = (uint8_t)vel;
    s->note = (uint8_t)note;
    const Cell *o = obj_row(s->row);
    if (page != 1 && page > -1 && COL(o, CHOKE) == 1) s_choke[s->track & 15u]++;

    int32_t alg = clampi(COL(o, ALG), 0, 2);
    s->nfm = (uint8_t)clampi(COL(o, NFM), 0, 255);
    s->flags = (uint8_t)((COL(o, CHOKE) == 2 ? FL_OPEN : 0) | (COL(o, N_HP) ? FL_HP : 0) | FL_NF |
                         (alg || s->nfm ? FL_THREE : 0) | (alg == 1 ? FL_STACK : 0));
    s->tone = (uint8_t)clampi(COL(o, TONE), 0, 255);
    s->nlv = (uint8_t)clampi(COL(o, NOISE), 0, 255);
    s->choke = s_choke[s->track & 15u];
    s->lt60 = (int16_t)ms_q8((uint32_t)clampi(COL(o, T60), 5, 20000));
    s->li_t = (int16_t)ms_q8((uint32_t)clampi(COL(o, I_T), 1, 5000));
    s->ln_t = (int16_t)ms_q8((uint32_t)clampi(COL(o, N_T), 1, 2000));
    s->lsw = (int16_t)ms_q8((uint32_t)clampi(COL(o, SWEEP_T), 1, 2000));
    /* the damping as opz_svf_coef's: half of 1/Q, 0.7 (Q 0.7) .. 0.031 (Q 16) */
    s->nq = (int16_t)clampi((0x5999999a - opz_mul_q31(clampi(COL(o, N_Q), 0, 255) << 23, 0x55999999)) >> 15, 1, 32767);

    /* velocity's share of the index (sustain: how much), the randomness (portamento) */
    int32_t dyn = (oct_q8(clampi(opz_tweak(OPZ_TWEAK_DYN), 0, 300)) * dial(params[OPZ_P_SUSTAIN])) >> 16;
    s->voct = (int16_t)((dyn * (clampi(vel, 1, 127) - 100) * 2427) >> 16);   /* / 27 */
    draw(s, r, dial(params[OPZ_P_PORTAMENTO]));
    s->seed = 0x2545f491u + 7919u * s->row;   /* the same noise at every hit of a key, but with randomness */
    if (dial(params[OPZ_P_PORTAMENTO])) s->seed ^= r;
    if (!s->seed) s->seed = 1;   /* xorshift's one stuck state */

    /* level: velocity x the track's gain x the level tweak (over 2, so x 2) x the key's dB */
    uint32_t kg = oct_gain(db_q8(clampi(COL(o, LEVEL), -24, 6)) + 256);
    fract32 a = opz_mul_q31(opz_mul_q31(opz_velocity_q31(s->vel), opz_track_gain(s->track)), level_gain());
    s->amp = (fract32)mulsat((uint32_t)a, kg);
}

/* The hit's first block: its per-note states start here, never in onNoteOn (render may have run the voice's last
 * hit meanwhile). A loop's repeat restarts the envelopes only. */
COLD static void begin_hit(State *s, int repeat)
{
    s->start = 0;
    if (!repeat) {
        s->phc = s->phm = s->ph2 = 0;
        s->ma = 0;
        s->ic = 0;
        s->svf.low = s->svf.band = 0;
        s->pos = 0;
        s->roll = 0;
        s->off = 0;
        s->ending = 0;
        s->hcnt = 0;
        s->held = 0;
        s->gains.started = 0;
        s->stop = s->end = 0;
    }
    s->aenv = s->ienv = s->penv = OPZ_ONE;
    s->nenv = s->nlv ? OPZ_ONE : 0;
    s->bursts = (uint8_t)clampi(OBJ(s, BURSTS), 0, 4);
    s->bpos = s->pos;
    s->lvl = 0x20000000;
}

/* The loop mode's interval between repeats at the tempo, in frames. */
COLD static uint32_t roll_interval(void)
{
    static const uint8_t per_beat[5] = { 4, 6, 8, 12, 16 };
    int32_t bpm = s_cb->sequencerGetValue(OPZ_SEQ_TEMPO);
    if (bpm < 20 || bpm > 400) bpm = 120;
    uint32_t n = (uint32_t)bpm * per_beat[clampi(opz_tweak(OPZ_TWEAK_ROLL), 0, 4)];
    return mulu(2646000u, div1(n)) >> 15;   /* 44100 x 60 / n */
}

/* P1's semitones and the host's tuning: the carrier's pitch without the sweep. */
COLD static void derive_base(State *s, uint32_t p1, uint32_t pitch)
{
    uint32_t tune6 = (pitch > 4 * OPZ_DRUM_UNITY_PITCH ? 4 * OPZ_DRUM_UNITY_PITCH : pitch) << 6;
    int32_t semis = (((OBJ(s, NOTE) - 690) * 1638) >> 6) + ST(p1_semis(p1) + s->chroma) + s->rc;
    s->isemi = (int16_t)clampi(semis, -32767, 32767);
    s->base = shift_inc(INC_440, semis, tune6);
    s->ikey = ((p1 >> 23) & 0xffu) | (pitch << 8);
    s->flags |= FL_NF;
}

/* The noise filter's frequency, for the base's P1 and tuning (only when noise sounds): sin(pi fc / fs). */
COLD static void derive_nf(State *s, uint32_t pitch)
{
    uint32_t tune6 = (pitch > 4 * OPZ_DRUM_UNITY_PITCH ? 4 * OPZ_DRUM_UNITY_PITCH : pitch) << 6;
    uint32_t cut = shift_inc((uint32_t)clampi(OBJ(s, N_HZ), 50, 5800) * 97391u, s->isemi - (((OBJ(s, NOTE) - 690) * 1638) >> 6), tune6);
    s->nf = (int16_t)clampi(s_cb->g_sine[(cut > NOISE_ONCE ? NOISE_ONCE : cut) >> 20] >> 15, 1, 32767);
    s->flags &= (uint8_t)~FL_NF;
    /* white noise through a band-pass of unity peak keeps a power in proportion to its bandwidth (f x damping): its
     * level made up as loud as the high-pass's (2.15 x a 3 kHz band at resonance 40, 0.5 .. 4 x); a high-pass keeps
     * most of it, as it is */
    int32_t l = ((log2_q8(135500000u) - log2_q8((uint32_t)s->nf * (uint32_t)s->nq)) >> 1) + 283;   /* + log2 2.15 */
    s->ngain = s->flags & FL_HP ? 0x10000u : oct_gain(clampi(l, -256, 2 * 256));
}

/* The modulators' ratios: the keys', x the filter knob's factor (its centre: none) x randomness. */
COLD static void derive_ratios(State *s, uint32_t fw)
{
    int32_t f = dial(fw), oct = s->rr, ro = oct_q8(clampi(opz_tweak(OPZ_TWEAK_RATIO_OCT), 0, 400));
    if (f < 32768 - DETENT) oct -= (ro * (32768 - DETENT - f)) >> 15;
    else if (f > 32768 + DETENT) oct += (ro * (f - 32768 - DETENT)) >> 15;
    uint32_t k = oct_gain(oct);
    s->rm = mulsat(ratio_q16(OBJ(s, RATIO)), k);
    s->rm2 = mulsat(ratio_q16(OBJ(s, RATIO2)), k);
    s->fkey = (fw & 0x7fffffffu) >> 16;
}

/* Every index's factor: P2 (up to the p2_oct tweak's octaves), velocity's share, randomness. */
COLD static void derive_dmul(State *s, uint32_t p2)
{
    s->dmul = oct_gain(((oct_q8(clampi(opz_tweak(OPZ_TWEAK_P2_OCT), 0, 400)) * dial(p2)) >> 16) + s->voct + s->ri);
    s->pkey = (p2 & 0x7fffffffu) >> 16;
}

/* The falls (decay: every length; attack: the sweep's depth and length) and the sweep. */
COLD static void derive_falls(State *s, uint32_t dw, uint32_t aw)
{
    int32_t dec = decay_oct(dw), a = dial(aw);
    s->ad = fall64(s->lt60 + dec, T60);
    s->idf = fall64(s->li_t + dec, T60);
    s->nd = fall64(s->ln_t + dec, T60);
    int32_t mul = log2_q8((uint32_t)clampi(opz_tweak(OPZ_TWEAK_SWEEP_MUL), 100, 800)) - log2_q8(100);
    s->pd = fall64(s->lsw + ((mul * a) >> 16), TAU);
    int32_t sw = ST(clampi(OBJ(s, SWEEP), -48, 60)) + ((ST(clampi(opz_tweak(OPZ_TWEAK_SWEEP_ADD), 0, 60)) * a) >> 16);
    s->sw = sw + ((sw * s->rs) >> 15);
    s->dkey = ((dw & 0x7fffffffu) >> 16) | (((aw & 0x7fffffffu) >> 16) << 15);
}

/* ---- the sample loops ---------------------------------------------------------------------------------------- */

/* A 16-bit pair: hi in the high half, lo in the low (levels, indexes and their ramps, as the DSP keeps them). */
static inline int32_t pair16(int32_t hi, int32_t lo) { return (int32_t)(((uint32_t)hi << 16) | ((uint32_t)lo & 0xffffu)); }
static inline int32_t sat16(int32_t x) { return x > 32767 ? 32767 : x < -32768 ? -32768 : x; }

/* Two 16-bit halves added, each saturating: one Blackfin instruction, the same bits on the host. */
#if defined(__bfin__)
typedef short v2hi __attribute__((vector_size(4)));
HOT int32_t add2(int32_t a, int32_t b) { return (int32_t)__builtin_bfin_add_fr2x16((v2hi)a, (v2hi)b); }
#else
HOT int32_t add2(int32_t a, int32_t b) { return pair16(sat16((a >> 16) + (b >> 16)), sat16((int16_t)a + (int16_t)b)); }
#endif

/* The FM's per-block values: the operators' pitches (from, a step every 8 samples), the carrier's level and the
 * modulator's index (ai: a high, i low, Q15; dai their per-sample steps), the second modulator's index and the noise FM
 * (dn: d2 high, n low; ddn their steps), the feedback (Q15). Index units: a modulator's output (Q15) x its index
 * (1 / (2 pi 8) per radian, Q15) as a fractional product, << 4, is the phase it adds (Q32). */
typedef struct Fm {
    uint32_t ic, im, i2;
    int32_t dic, dim, di2;
    int32_t ai, dai, dn, ddn;
    int32_t fb;
} Fm;

/* The second modulator's and the noise FM's phase offsets over the block, into x (with `op2`, `nz`): the first pass of
 * a three-operator sound. */
HOT void aux_c(State *s, const Fm *b, int32_t *x, int op2, int nz)
{
    const fract32 *sn = s_cb->g_sine;
    uint32_t ph2 = s->ph2, i2 = b->i2, seed = s->seed;
    int32_t dn = b->dn, ddn = b->ddn;
    for (int k = 0; k < OPZ_BLOCK_FRAMES; k += 8) {
        for (int j = k; j < k + 8; j++) {
            int32_t v = 0;
            if (op2) {
                v = mul16(sn[ph2 >> 19] >> 16, dn >> 16) << 4;
                ph2 += i2;
            }
            if (nz) {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                v += mul16((int32_t)seed >> 16, (int16_t)dn) << 4;
            }
            x[j] = v;
            dn = add2(dn, ddn);
        }
        i2 += (uint32_t)b->di2;
    }
    s->ph2 = ph2;
    if (nz) s->seed = seed ? seed : 1;
}

__attribute__((noinline)) static void aux_op(State *s, const Fm *b, int32_t *x) { aux_c(s, b, x, 1, 0); }
__attribute__((noinline)) static void aux_nz(State *s, const Fm *b, int32_t *x) { aux_c(s, b, x, 0, 1); }
__attribute__((noinline)) static void aux_both(State *s, const Fm *b, int32_t *x) { aux_c(s, b, x, 1, 1); }

/* The FM over the block into s_buf: the modulator (its last output fed back), the carrier; x's offsets (the first
 * pass's) added into the modulator's phase (xm) or the carrier's (xc). */
HOT void fm_c(State *s, const Fm *b, const int32_t *x, int xm, int xc)
{
    const fract32 *sn = s_cb->g_sine;
    uint32_t phc = s->phc, phm = s->phm, ic = b->ic, im = b->im;
    int32_t ai = b->ai, dai = b->dai, fb = b->fb, ma = s->ma;
    fract32 *o = s_buf;
    for (int k = 0; k < OPZ_BLOCK_FRAMES; k += 8) {
        for (int j = 0; j < 8; j++) {
            uint32_t pm = phm + ((uint32_t)mul16(ma, fb) << 4);
            if (xm) pm += (uint32_t)x[j];
            ma = sn[pm >> 19] >> 16;
            uint32_t pc = phc + ((uint32_t)mul16(ma, (int16_t)ai) << 4);
            if (xc) pc += (uint32_t)x[j];
            o[j] = mul16(sn[pc >> 19] >> 16, ai >> 16);
            phm += im;
            phc += ic;
            ai = add2(ai, dai);
        }
        o += 8;
        if (xm | xc) x += 8;
        ic += (uint32_t)b->dic;
        im += (uint32_t)b->dim;
    }
    s->phc = phc;
    s->phm = phm;
    s->ma = (int16_t)ma;
}

__attribute__((noinline)) static void fm_two(State *s, const Fm *b) { fm_c(s, b, 0, 0, 0); }
__attribute__((noinline)) static void fm_xm(State *s, const Fm *b, const int32_t *x) { fm_c(s, b, x, 1, 0); }
__attribute__((noinline)) static void fm_xc(State *s, const Fm *b, const int32_t *x) { fm_c(s, b, x, 0, 1); }


/* White noise (xorshift32) through the state-variable filter (Chamberlin, once per sample; k: its frequency in the
 * high half, its damping in the low, Q15), band-pass (unity peak) or high-pass, times the level e ramping by de (ed: e
 * high, de low, Q15, saturating), added into s_buf. */
HOT void noise_c(OpzSvf *svf, uint32_t *seed_p, int32_t k, int32_t ed, int hp)
{
    fract32 low = svf->low, band = svf->band;
    uint32_t seed = *seed_p;
    int32_t f = k >> 16, d = (int16_t)k, e = ed >> 16, de = (int16_t)ed;
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        int32_t b16 = band >> 16;
        low = opz_add_q31(low, mul16(b16, f));
        fract32 y = opz_sub_q31(opz_sub_q31((fract32)seed >> 1, low), mul16(b16, d));   /* the high-pass */
        band = opz_add_q31(band, mul16(f, y >> 16));
        if (!hp) y = mul16(band >> 16, d);
        s_buf[j] = opz_add_q31(s_buf[j], mul16(y >> 16, e));
        e = sat16(e + de);
    }
    svf->low = low;
    svf->band = band;
    *seed_p = seed ? seed : 1;
}

__attribute__((noinline)) static void noise_bp(OpzSvf *svf, uint32_t *seed, int32_t k, int32_t ed)
{
    noise_c(svf, seed, k, ed, 0);
}

__attribute__((noinline)) static void noise_hp(OpzSvf *svf, uint32_t *seed, int32_t k, int32_t ed)
{
    noise_c(svf, seed, k, ed, 1);
}

/* s_buf x 2 (6 dB of headroom over the carrier's half scale) through the grit (mode 0 clean; 1 the wavefolder, sin(pi/2 x g), g = gk Q11; 2 the crusher: bits by the
 * mask gk, the sample held `hold` samples), times the output gains g (left high, right low, Q15) ramping by dg (the
 * same pair, saturating), ADDED into out. */
HOT void out_c(State *s, fract32 *out, int mode, int32_t gk, int hold, int32_t g, int32_t dg)
{
    const fract32 *sn = s_cb->g_sine;
    int32_t gl = g >> 16, gr = (int16_t)g, dl = dg >> 16, dr = (int16_t)dg, cnt = s->hcnt;
    fract32 held = s->held;
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        fract32 x = opz_shl_q31(s_buf[j], 1);
        if (mode == 1) {
            x = sn[((uint32_t)((x >> 16) * gk) << 4) >> 19];
        } else if (mode == 2) {
            if (++cnt >= hold) {
                cnt = 0;
                held = x & gk;
            }
            x = held;
        }
        out[2 * j] = opz_add_q31(out[2 * j], mul16(x >> 16, gl));   /* ADD into the interleaved stereo buffer */
        out[2 * j + 1] = opz_add_q31(out[2 * j + 1], mul16(x >> 16, gr));
        gl = sat16(gl + dl);
        gr = sat16(gr + dr);
    }
    s->hcnt = (uint8_t)cnt;
    s->held = held;
}

__attribute__((noinline)) static void out_plain(State *s, fract32 *out, int32_t g, int32_t dg)
{
    out_c(s, out, 0, 0, 1, g, dg);
}

__attribute__((noinline)) static void out_fold(State *s, fract32 *out, int32_t gk, int32_t g, int32_t dg)
{
    out_c(s, out, 1, gk, 1, g, dg);
}

__attribute__((noinline)) static void out_crush(State *s, fract32 *out, int32_t mask, int hold, int32_t g, int32_t dg)
{
    out_c(s, out, 2, mask, hold, g, dg);
}

/* ---- render -------------------------------------------------------------------------------------------------- */

/* An index (x 100 rad) in index units (Q15), x the factor dm (Q16) x an envelope (Q31), at most 50 rad. */
COLD static int32_t index_at(int32_t i100, uint32_t dm, fract32 e)
{
    uint32_t u = ((uint32_t)clampi(i100, 0, 2000) * 1669u) >> 8;   /* x RAD / 100: index units, Q15 */
    uint32_t v = (uint32_t)opz_mul_q31((fract32)mulsat(u << 8, dm), e) >> 8;   /* x dm x e */
    return (int32_t)(v > 32767u ? 32767u : v);
}

__attribute__((optimize("Os"))) void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state,
                                            const uint32_t *params, ADSR *env)
{
    (void)pitchSlope;
    State *s = state;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
    if (s->start == 2) return;   /* onNoteOn is half done (it runs in a task, this in the interrupt): next block */
    if (s->start) begin_hit(s, 0);
    if (s->row >= ROWS) s->row = 0;

    /* the play mode (the note style byte, zones of 64: retrig, mono (the OS's voicing), gate, loop) and the key held */
    int pm = dial(params[OPZ_P_NOTE_STYLE]) >> 14;
#ifdef FUME_FORCE_MODE
    pm = FUME_FORCE_MODE;   /* opz cycles --define FUME_FORCE_MODE=0..3: time a play mode */
#endif
    int held = OPZ_ADSR_GATE(env) && !s->off;
    if (pm == 3 && held && !s->ending) {   /* the loop mode: a repeat at the tempo while held, its randomness anew */
        uint32_t iv = roll_interval();
        if (!s->roll) s->roll = iv;
        if (s->pos >= s->roll) {
            uint32_t r = s->seed;
            draw(s, r * 1664525u + 1013904223u, dial(params[OPZ_P_PORTAMENTO]));
            begin_hit(s, 1);
            s->roll += iv;
            if (s->roll <= s->pos) s->roll = s->pos + iv;
        }
    }

    /* the silence tweak in dB under full scale, at s_buf's quarter scale */
    int32_t qsh = 2 + (clampi(-opz_tweak(OPZ_TWEAK_SILENCE), 48, 120) * 100 + 301) / 602;
    fract32 quiet = (fract32)(1u << clampi(31 - qsh, 0, 30));
    if (!s->ending) {
        if ((s->flags & FL_OPEN) && s->choke != s_choke[s->track & 15u])
            end_soon(s, (uint32_t)(clampi(opz_tweak(OPZ_TWEAK_CHOKE), 5, 500) * 441 + 50) / 100);
        else if (pm == 2 && !held)   /* the gate mode: the key's release ends the hit */
            end_soon(s, (uint32_t)(clampi(opz_tweak(OPZ_TWEAK_GATE), 5, 500) * 441 + 50) / 100);
        else if ((s->lvl < quiet && !s->bursts) || s->pos > MAX_LEN)
            end_soon(s, OPZ_BLOCK_FRAMES);
    }
    if (s->ending) s_cb->updateParametersAHD(env, s->pos, s->stop, s->stop, s->end, OPZ_ONE, 0);
    else s_cb->updateParametersAHD(env, s->pos, 0, MAX_LEN, MAX_LEN + OPZ_BLOCK_FRAMES, OPZ_ONE, OPZ_ONE);
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) {
        s->pos += OPZ_BLOCK_FRAMES;   /* a render on a half-written note-on must not replay a spent first block */
        return;
    }

    /* the knobs' caches */
    uint32_t p1 = params[OPZ_P_P1], p2 = params[OPZ_P_P2], fw = params[OPZ_P_FILTER];
    uint32_t dw = params[OPZ_P_DECAY], aw = params[OPZ_P_ATTACK];
    if (s->ikey != (((p1 >> 23) & 0xffu) | (pitch << 8))) derive_base(s, p1, pitch);
    if (s->fkey != (fw & 0x7fffffffu) >> 16) derive_ratios(s, fw);
    if (s->pkey != (p2 & 0x7fffffffu) >> 16) derive_dmul(s, p2);
    if (s->dkey != (((dw & 0x7fffffffu) >> 16) | (((aw & 0x7fffffffu) >> 16) << 15))) derive_falls(s, dw, aw);
    const Cell *o = obj_row(s->row);
    Fm b;

    /* 1. the sweep: an exponential per block (over once under 1/256 semitone), the pitch ramping inside it */
    uint32_t ic1 = s->base;
    if (s->penv) {
        fract32 pe = opz_mul_q31(s->penv, s->pd);
        int32_t st = (s->sw * (pe >> 16)) >> 15;
        if (st) ic1 = shift_inc(s->base, st, OPZ_DRUM_UNITY_PITCH << 6);
        s->penv = st ? pe : 0;
    }
    if (ic1 > INC_MAX) ic1 = INC_MAX;
    uint32_t ic0 = s->ic ? s->ic : ic1;
    if (!s->ic && s->sw) {   /* the hit's first block starts at the sweep's top */
        ic0 = shift_inc(s->base, s->sw, OPZ_DRUM_UNITY_PITCH << 6);
        if (ic0 > INC_MAX) ic0 = INC_MAX;
    }
    s->ic = ic1;
    b.ic = ic0;
    b.dic = (int32_t)(ic1 - ic0) >> 3;   /* the pitches step every 8 samples */
    uint32_t im0 = mulsat(ic0, s->rm), im1 = mulsat(ic1, s->rm);
    b.im = im0;
    b.dim = (int32_t)(im1 - im0) >> 3;

    /* 2. the indexes and the noise FM, their envelope falling, x P2, velocity and randomness; above the tame tweak a
     * modulator's index falls as 1/f */
    fract32 ie0 = s->ienv, ie1 = opz_mul_q31(ie0, s->idf);
    s->ienv = ie1;
    uint32_t tame = (uint32_t)clampi(opz_tweak(OPZ_TWEAK_TAME), 2000, 20000) * 97391u, dm = s->dmul;
    uint32_t dmm = im1 > tame ? mulu(dm, mulu(tame, div1(im1)) << 1) : dm;
    int32_t d0 = index_at(COL(o, INDEX), dmm, ie0), d1 = index_at(COL(o, INDEX), dmm, ie1);
    /* the feedback: the key's (255: 4 rad) and resonance's (up to the fb_max tweak's), in index units */
    b.fb = clampi(((COL(o, FB) * 2618) >> 8) + ((((clampi(opz_tweak(OPZ_TWEAK_FB_MAX), 0, 800) * 1669) >> 8) *
                                                  dial(params[OPZ_P_RESONANCE])) >> 16), 0, 32767);

    /* 3. the carrier's level: tone x its envelope, at a quarter of full scale */
    fract32 ae0 = s->aenv, ae1 = opz_mul_q31(ae0, s->ad);
    if (ae1 < (quiet >> 3)) ae1 = 0;
    s->aenv = ae1;
    fract32 tq = (fract32)(s->tone * 2105376);   /* 255: 1/4 */
    int32_t a0 = opz_mul_q31(tq, ae0) >> 16, a1 = opz_mul_q31(tq, ae1) >> 16;
    b.ai = pair16(a0, d0);
    b.dai = pair16((a1 - a0) >> 6, (d1 - d0) >> 6);
    fract32 sum = opz_mul_q31(tq, ae1);

    /* 4. the FM; with a second modulator or noise FM, their phase offsets first (into the first modulator's phase:
     * stacked, else the carrier's) */
    if (a0 | a1) {
        int32_t op2 = 0, nz = 0;
        if (s->flags & FL_THREE) {
            uint32_t i20 = mulsat(ic0, s->rm2), i21 = mulsat(ic1, s->rm2);
            uint32_t dm2 = i21 > tame ? mulu(dm, mulu(tame, div1(i21)) << 1) : dm;
            b.i2 = i20;
            b.di2 = (int32_t)(i21 - i20) >> 3;
            int32_t e0 = index_at(COL(o, INDEX2), dm2, ie0), e1 = index_at(COL(o, INDEX2), dm2, ie1);
            int32_t nfm = (s->nfm * 803) >> 8;   /* x 100 rad: 255 is 8 rad */
            int32_t n0 = index_at(nfm, dm, ie0), n1 = index_at(nfm, dm, ie1);
            b.dn = pair16(e0, n0);
            b.ddn = pair16((e1 - e0) >> 6, (n1 - n0) >> 6);
            op2 = e0 | e1;
            nz = n0 | n1;
        }
        if (op2 | nz) {
            int32_t x[OPZ_BLOCK_FRAMES];
            if (!nz) aux_op(s, &b, x);
            else if (!op2) aux_nz(s, &b, x);
            else aux_both(s, &b, x);
            if (s->flags & FL_STACK) fm_xm(s, &b, x);
            else fm_xc(s, &b, x);
        } else {
            fm_two(s, &b);
        }
    } else {
        volatile int32_t *w = s_buf;   /* volatile: no memset call (there is no libc) */
        for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) w[j] = 0;
    }

    /* 5. the noise: the bursts (a clap), then its tail, through the key's filter (moved with the pitch) */
    if (s->bursts && s->pos - s->bpos >= (uint32_t)clampi(opz_tweak(OPZ_TWEAK_BURST_SP), 20, 400) * 441u / 100u) {
        s->nenv = OPZ_ONE;
        s->bursts--;
        s->bpos = s->pos;
    }
    if (s->nenv) {
        fract32 n0 = s->nenv;
        fract32 nd = s->bursts ? fall64(ms_q8((uint32_t)clampi(opz_tweak(OPZ_TWEAK_BURST_T), 5, 500)) - 851, T60) : s->nd;
        fract32 n1 = opz_mul_q31(n0, nd);
        s->nenv = n1 > (quiet >> 2) ? n1 : 0;   /* over under the silence (a burst to come starts it again) */
        if (s->flags & FL_NF) derive_nf(s, pitch);
        fract32 nl = (fract32)(s->nlv * clampi(opz_tweak(OPZ_TWEAK_NOISE), 0, 200) * 21053);   /* 255 at 100 %: 1/4 */
        nl = (fract32)mulsat((uint32_t)nl, s->ngain);   /* at most 1 (Q31): the noise's level pair is Q15 */
        n0 = opz_mul_q31(nl, n0);
        n1 = opz_mul_q31(nl, n1);
        int32_t k = pair16(s->nf, s->nq), ed = pair16(n0 >> 16, ((n1 >> 16) - (n0 >> 16)) >> 6);
        if (s->flags & FL_HP) noise_hp(&s->svf, &s->seed, k, ed);
        else noise_bp(&s->svf, &s->seed, k, ed);
        sum = opz_add_q31(sum, n1);
    }

    /* 6. the grit (release): 1 -> 128 the wavefolder's gain from 2/pi (no fold) to the fold tweak's; 129 -> 192 the
     * crusher's bits from 16 to the bits tweak's, then to 255 its hold from 1 to the hold tweak's samples */
    int32_t rv = dial(params[OPZ_P_RELEASE]);
#ifdef FUME_FORCE_GRIT
    rv = FUME_FORCE_GRIT * 257;   /* opz cycles --define FUME_FORCE_GRIT=byte: time the wavefolder or the crusher */
#endif
    int mode = rv < 128 ? 0 : rv <= HALF ? 1 : 2, hold = 1;
    int32_t gk = 0;
    if (mode == 1) {
        int32_t g0 = 1304, g1 = clampi(opz_tweak(OPZ_TWEAK_FOLD), 100, 1600) * 2048 / 100;
        gk = g0 + (((g1 - g0) * clampi(rv, 0, 32768)) >> 15);
    } else if (mode == 2) {
        int32_t x = clampi((rv - HALF) << 1, 0, 65535), bits = clampi(opz_tweak(OPZ_TWEAK_BITS), 1, 12);   /* Q16 */
        int32_t bq = x < 32768 ? 16 - (((16 - bits) * x) >> 15) : bits;
        if (x > 32768) hold = 1 + (((clampi(opz_tweak(OPZ_TWEAK_HOLD), 2, 64) - 1) * (x - 32768)) >> 15);
        gk = (int32_t)~((1u << (32 - clampi(bq, 1, 16))) - 1u);
    }

    /* 7. the drum envelope, level, pan and velocity (no key tracking on drum tracks), ADDED into out. The envelope
     * keeps its exact per-sample step: coef x level + step, with coef 1.0 but in the host's fade before it reuses the
     * voice; the output gain ramps linearly between the block's ends. */
    fract32 dl, dr;
    opz_voice_gains(&s->gains, params, s->amp, OPZ_ONE, &dl, &dr);
    fract32 level = OPZ_ADSR_LEVEL(env), coef = OPZ_ADSR_COEF(env), step = OPZ_ADSR_STEP(env), end;
    if (coef == OPZ_ONE) {
        end = opz_add_q31(level, opz_shl_q31(step, 6));
    } else {
        end = level;
        for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) end = opz_ahd_tick(end, coef, step);
    }
    fract32 gl = s->gains.l, gr = s->gains.r, gl1 = gl + (dl << 6), gr1 = gr + (dr << 6);
    fract32 l0 = opz_mul_q31(level, gl), r0 = opz_mul_q31(level, gr);
    fract32 l1 = opz_mul_q31(end, gl1), r1 = opz_mul_q31(end, gr1);
    int32_t g = pair16(l0 >> 16, r0 >> 16), dg = pair16(((l1 >> 16) - (l0 >> 16)) >> 6, ((r1 >> 16) - (r0 >> 16)) >> 6);
    if (mode == 1) out_fold(s, out, gk, g, dg);
    else if (mode == 2) out_crush(s, out, gk, hold, g, dg);
    else out_plain(s, out, g, dg);
    OPZ_ADSR_LEVEL(env) = end;
    s->gains.l = gl1;
    s->gains.r = gr1;
    s->lvl = sum;
    s->pos += OPZ_BLOCK_FRAMES;
    drain();
}

OPZ_EXPORTS_INSTRUMENT();
