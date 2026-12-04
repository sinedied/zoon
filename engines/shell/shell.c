/*
 * shell — modal percussion for the OP-Z's drum tracks (kick, snare, perc, sample): every key strikes an object (a
 * skin, a wooden block or bar, a metal bar, bell or plate, a glass bowl), heard as the modes it rings with.
 *
 *   keys     page 0: a 24-object kit (kicks, snare, cross-stick, toms, congas, bongo, triangles, tabla, bayan, frame
 *            and log drums, wood and temple blocks, claves, cowbell, agogos, bowl, gong); octave pages -2, -1, +1, +2:
 *            one instrument each, chromatic (timpani, marimba, steel pan, kalimba)
 *   P1       pitch in whole semitones as TE's drum sampler reads it (-32 .. +31, a centre detent), every mode and the
 *            noise together, read every block
 *   P2       material: 0 the object's own; up, its higher modes ring longer and its intervals stretch (wood -> metal
 *            -> glass)
 *   filter   strike position (plug flag 0x04: the OS filter is off): centre the object as voiced, left towards its
 *            middle (hollow, dark), right towards its edge (thin, bright); the loudness kept
 *   resonance  tension: a hit's pitch starts higher and falls (a bayan's, a talking drum's bend), on top of the key's
 *   attack   the exciter: 0 -> 128 the key's own strike to a soft felt mallet (longer contact, darker); 129 -> 255 a
 *            brush to a scrape (a noise burst 1 -> 80 ms that the modes swell with)
 *   decay    every mode's ring: 0 hand-muted (an eighth), 170 the natural ring, 255 eight times longer
 *   sustain  dynamics: how much velocity hardens (above 100) or softens (below) the strike
 *   release  0 clean; 1 -> 128 a compressor that raises the ring under the hit's peak (up to 24 dB); 129 -> 255 a drive
 *   portamento (hold track + red dial): humanize, each hit's pitch, level, position, hardness and ring a little off
 *   note style (play mode): retrig, mono one-shots; gate: the note-off mutes the object (a hand on it); loop: a
 *            held key rolls at the tempo (1/32), every stroke added to the ring
 *
 * The modes are sines with their own exponential decays (the impulse response of a struck object's modes), not
 * resonant filters: exact in fixed point at any pitch and length, and cheap. The contact time shapes the strike's
 * spectrum (each mode's weight x 1 / (1 + (2 f T)^2)) and its onset; the strike position weights mode n by
 * |sin(pi n p)| (the comb of a struck string or bar, used for every shape). Noise goes through one state-variable
 * filter: the key's own burst (a click, a slap, a snare's snap), wires that follow the body's ring, and the brush.
 *
 * The objects are data, in plug.json's tables (dev/sdk/README.md § Tables): "geo", each shape's mode intervals and
 * weights; "kit", one object per key; "pages", the chromatic pages' instruments. The numbers around them are tweaks.
 *
 * A hit is noted in onNoteOn and started in render (render can run while onNoteOn is half done). The voice ends
 * itself when its modes and noise fall under the silence threshold (or a closed triangle chokes an open one). Same
 * ground rules as every engine: integers only, no division in the sample loop, P1, P2 and the filter page read every
 * block, level, pan and velocity applied here (opz_voice_gains). The modes' loop is Blackfin asm with its C twin (the
 * same bits; SHELL_NO_ASM builds the C). Our own DSP.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_env.h"
#include "opz_tweak.h"

#define NM        8             /* modes per voice */
#define INC_MAX   0x70000000u   /* 19.3 kHz: a mode above it is left out */
#define ST(n)     ((n) * 256)   /* semitones, Q8 */
#define HALF      32896         /* a dial at byte 128 */
#define DETENT    260           /* the filter dial's centre: 32768 +- this plays the voiced position */
#define KIT_ROWS  24
#define ROWS      (KIT_ROWS + 4)
#define MAX_LEN   (30u * OPZ_SAMPLE_RATE)
#define TAU       1512767u      /* fall64's constant for a time constant (to 1/e) */
#define T60       10449715u     /* fall64's constant for a T60 (to -60 dB) */

#define COLD __attribute__((noinline, optimize("Os")))   /* per note or per block: for size */
#define HOT  __attribute__((always_inline)) static inline

#define FL_OPEN   0x01          /* cut by the track's closed keys */
#define FL_HP     0x02          /* the noise filter is a high-pass */
#define FL_NF     0x04          /* the noise filter's frequency is to be derived (P1 or the tuning moved) */
#define NOISE_ONCE 0x22000000u  /* ~5.86 kHz: the noise filter's highest frequency (stable at every resonance) */

#if defined(__bfin__) && !defined(SHELL_NO_ASM)
#define SHELL_ASM 1
#endif

_Static_assert(OPZ_TABLE_KIT_ROWS == KIT_ROWS, "the kit table has one row per key");
_Static_assert(OPZ_TABLE_PAGES_ROWS == 4, "pages: -2, -1, +1, +2");
_Static_assert(OPZ_TABLE_GEO_COLS == 2 * NM - 1, "geo: the intervals of modes 2..8, then the weights of modes 1..8");
_Static_assert(OPZ_TABLE_PAGES_COLS == OPZ_TABLE_KIT_COLS && OPZ_COL_PAGES_GEO == OPZ_COL_KIT_GEO &&
                   OPZ_COL_PAGES_HZ == OPZ_COL_KIT_HZ && OPZ_COL_PAGES_CHOKE == OPZ_COL_KIT_CHOKE &&
                   OPZ_COL_PAGES_WIRES == OPZ_COL_KIT_WIRES && OPZ_COL_PAGES_GLIDE == OPZ_COL_KIT_GLIDE,
               "pages has the kit's columns");

typedef struct State {
    uint32_t stop, end;  /* the voice ending itself: the drum envelope's fall from `stop` to `end` (frames); 0: held */
    OpzGains gains;      /* level, pan, ramped per block */
    uint32_t pos;        /* frames since the hit */
    uint32_t ph[NM];     /* each mode's phase */
    uint32_t inc[NM];    /* each mode's pitch without the bend (for ikey, P2's stretch for dkey) */
    fract32 env[NM];     /* each mode's amplitude before the strike position, Q31: at the hit their sum weighted by the
                          * voiced position is 1/4 */
    fract32 dk[NM];      /* each mode's fall over a block (for dkey) */
    uint32_t ikey;       /* P1's byte and the pitch the incs and the noise filter are for */
    uint32_t dkey;       /* P2's and the decay word's top bits and the mute the decays are for */
    uint32_t ibase;      /* mode 1 at the P1 and tuning of ikey */
    fract32 amp;         /* velocity x track gain x level tweak x the key's level x humanize */
    fract32 gle;         /* the bend's envelope, 1 at the hit */
    fract32 nenv;        /* the key's noise burst */
    fract32 body;        /* mode 1's fall since the hit: the wires follow it */
    fract32 nd;          /* the noise burst's fall over a block (for dkey) */
    fract32 benv;        /* the brush's swell and fall */
    fract32 lvl;         /* the modes' and noise's level sum at the last block's end (s_buf's scale) */
    fract32 peak;        /* the hit's highest level sum */
    fract32 gc;          /* the bend's fall over a block (for resonance's byte in gres) */
    OpzSvf svf;
    uint32_t seed;       /* the noise, and the roll's strokes' humanize */
    uint32_t roll;       /* the loop mode's next stroke, frames since the hit (0: not rolling) */
    uint16_t onset;      /* the strike's (or the brush's) onset, frames; 0: at once */
    int16_t pv;          /* the voiced strike position (humanized), Q16 of a half (32768: the middle) */
    int16_t hum_c;       /* humanize: pitch, Q8 semitones */
    int16_t hum_t;       /* humanize: ring, Q8 octaves */
    int16_t hum_h;       /* humanize: contact time, Q8 octaves */
    int16_t brush;       /* the brush, Q15 (0: a strike) */
    int16_t glide;       /* the key's bend, Q8 semitones, velocity scaled */
    int16_t lt60, lnt;   /* the key's T60 and noise burst, Q8 log2 of samples */
    int16_t lmute;       /* the mute's T60 (the tweak's), Q8 log2 of samples */
    int16_t isemi;       /* P1's semitones (+ the page's and humanize) in ibase, Q8 */
    int16_t nf, nq;      /* the noise filter's frequency and damping, Q15 (for ikey) */
    uint16_t dg;         /* the dynamics' gain at the last block's end, Q8 */
    uint8_t mr[NM];      /* each mode's response to the hit's mallet (1 / (1 + (2 f T)^2)), Q8: a roll's strokes */
    uint8_t gres;        /* resonance's byte gc is for */
    uint8_t ipend, irr;  /* a moving P2: blocks of incs still to refresh, two modes a block from mode 2 x irr */
    uint8_t dpend, drr;  /* the same for the decays */
    uint8_t row, key, chroma, nmodes, vel, track, flags, choke;
    uint8_t start;       /* 2 while onNoteOn sets the hit up (render leaves the voice alone), 1 its first block to come */
    uint8_t off, ending, muted, strokes, note, nlv, wlv;
} State;

_Static_assert(sizeof(State) <= OPZ_VOICE_STATE_BYTES, "the voice state must fit in OPZ_VOICE_STATE_BYTES");

static const ModuleCallbackInterface *s_cb;
static uint8_t s_choke[16];   /* per track: bumped by every closed key; an open one that sees it move ends */
static uint32_t s_rng = 0x6d2b79f5u;   /* onNoteOn's draws (humanize) */

/* The voice's mono signal over the block, at a quarter of full scale (a hit's modes sum to 1/4). Shared by every
 * voice: the OS renders voices one after the other and every call writes what it reads. */
static fract32 s_buf[OPZ_BLOCK_FRAMES];

/* Clear words; volatile keeps the compiler from making it a memset call (there is no libc). */
static inline void clear32(void *p, int n)
{
    volatile int32_t *w = (volatile int32_t *)p;
    for (int i = 0; i < n; i++) w[i] = 0;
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

/* The header's per-note maths as always-inline copies (-Os would make each a call), for the per-mode loops, and one
 * out-of-line copy each for the rest (inlined everywhere, they would fill the slot). */
HOT uint32_t mul_u16_in(uint32_t a, uint32_t b) { return (uint32_t)(uint16_t)a * (uint16_t)b; }
HOT uint32_t exp2_in(int32_t x)   /* opz_exp2_q16 */
{
    int32_t i = x >> 16;
    uint32_t f = (uint32_t)x & 0xffff, p = 5125;
    p = (mul_u16_in(p, f) >> 16) + 14824;
    p = (mul_u16_in(p, f) >> 16) + 45586;
    p = (mul_u16_in(p, f) >> 16) + 65536;
    if (i >= 15) return 0xffffffffu;
    return i >= 0 ? p << i : (i > -32 ? p >> -i : 0);
}
HOT uint32_t mulu_in(uint32_t a, uint32_t b)   /* opz_mul_u32_shr16 */
{
    uint32_t al = a & 0xffff, ah = a >> 16, bl = b & 0xffff, bh = b >> 16;
    return (mul_u16_in(ah, bh) << 16) + mul_u16_in(ah, bl) + mul_u16_in(al, bh) + (mul_u16_in(al, bl) >> 16);
}
HOT uint32_t mulsat_in(uint32_t a, uint32_t b)   /* opz_mul_u32_shr16_sat */
{
    uint32_t al = a & 0xffff, ah = a >> 16, bl = b & 0xffff, bh = b >> 16;
    uint32_t hh = mul_u16_in(ah, bh), mid = mul_u16_in(ah, bl), sm = mid + mul_u16_in(al, bh);
    if ((hh >> 15) || sm < mid) return 0x7fffffffu;
    uint32_t t = sm + (mul_u16_in(al, bl) >> 16);
    if (t < sm) return 0x7fffffffu;
    uint32_t r = (hh << 16) + t;
    return r < t || r > 0x7fffffffu ? 0x7fffffffu : r;
}
HOT uint32_t div_in(uint32_t n)   /* opz_div_one_by: 2^31 / n */
{
    if (n <= 1) return 0x7fffffffu;
    if (n > 0x7fffffffu) return 0;
    int k = opz_norm32((int32_t)n);
    int32_t m = (int32_t)(n << k);
    fract32 h = 884257973 + (OPZ_ONE - opz_mul_q31(2021161080, m));
    for (int i = 0; i < 3; i++) {
        int32_t e = (int32_t)(0x80000000u - ((uint32_t)opz_mul_q31(m, h) << 1));
        h = opz_add_q31(h, opz_mul_q31(h, e));
    }
    return (uint32_t)h >> (30 - k);
}
COLD static uint32_t exp2q(int32_t x) { return exp2_in(x); }
COLD static uint32_t mulsat(uint32_t a, uint32_t b) { return mulsat_in(a, b); }
COLD static uint32_t mulu(uint32_t a, uint32_t b) { return mulu_in(a, b); }
COLD static uint32_t div1(uint32_t n) { return div_in(n); }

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
 * (to -60 dB). Two exponentials, no division. fall64_in inline in the per-mode loops (no call each), fall64 for the
 * rest. */
HOT fract32 fall64_in(int32_t l, uint32_t k)
{
    uint32_t t = exp2_in((18 * 256 - clampi(l, 4 * 256, 5600)) << 8);   /* 2^(18 - log2 samples), Q16 */
    int32_t x = (int32_t)(mulu_in(t >> 8, k) >> 8);                       /* octaves of fall, Q16 */
    uint32_t c = exp2_in(-x);
    return c >= 0x10000u ? OPZ_ONE : (fract32)(c << 15);
}
COLD static fract32 fall64(int32_t l, uint32_t k) { return fall64_in(l, k); }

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

/* The voice's object: its kit row, or its page's, read through one pointer (the tables' generated arrays: int16_t on
 * the OP-Z, the lab's live int32_t). */
#ifdef OPZ_TWEAKS_LIVE
typedef int32_t Cell;
COLD static const Cell *obj_row(uint32_t row)
{
    return &opz_table_live[row < KIT_ROWS ? OPZ_TABLE_KIT_OFFSET + row * OPZ_TABLE_KIT_COLS
                                          : OPZ_TABLE_PAGES_OFFSET + ((row - KIT_ROWS) & 3u) * OPZ_TABLE_PAGES_COLS];
}
#else
typedef __typeof__(opz_table_KIT_[0]) Cell;
_Static_assert(sizeof(opz_table_KIT_[0]) == sizeof(opz_table_PAGES_[0]), "kit and pages have one cell type");
COLD static const Cell *obj_row(uint32_t row)
{
    return row < KIT_ROWS ? &opz_table_KIT_[row * OPZ_TABLE_KIT_COLS]
                          : &opz_table_PAGES_[((row - KIT_ROWS) & 3u) * OPZ_TABLE_PAGES_COLS];
}
#endif
#define OBJ(s, C) ((int32_t)obj_row((s)->row)[OPZ_COL_KIT_##C])
#define COL(o, C) ((int32_t)(o)[OPZ_COL_KIT_##C])

/* Mode i's interval above mode 1 in cents, its shape's stretched by st (per mille). */
HOT int32_t mode_cents(uint32_t geo, int i, int32_t st)
{
    if (!i) return 0;
    int32_t c = opz_table_at(GEO, geo, i - 1);
    return c + ((((c * st) >> 4) * 1049) >> 16);
}

/* A tweak in 1/100 octaves as Q8 octaves; dB as Q8 octaves of gain. */
static inline int32_t oct_q8(int32_t centi) { return (centi * 655) >> 8; }
static inline int32_t db_q8(int32_t db) { return (db * 10885) >> 8; }

/* A draw in -32768..32767 from a local LCG. */
static inline int32_t rnd16(uint32_t *r)
{
    *r = *r * 1664525u + 1013904223u;
    return (int32_t)*r >> 16;
}

/* The material from P2 (0..65535): the higher modes' damping (1/100) and the stretch (per mille). */
COLD static int32_t mat_damp(const Cell *o, int32_t m)
{
    int32_t d = COL(o, DAMP);
    return d + (((clampi(opz_tweak(OPZ_TWEAK_GLASS_DAMP), 0, 100) - d) * m) >> 16);
}
COLD static int32_t mat_stretch(const Cell *o, int32_t m)
{
    return COL(o, STRETCH) + ((clampi(opz_tweak(OPZ_TWEAK_MAT_STRETCH), 0, 200) * m) >> 16);
}

/* The strike position from the filter word, Q16 of a half (32768: the middle): the voiced one at the centre, the
 * centre tweak's at 0, the edge tweak's at 255. */
COLD static int32_t position(const State *s, uint32_t fw)
{
    int32_t pv = s->pv, f = dial(fw), p = pv;
    if (f < 32768 - DETENT) {
        int32_t c = clampi(opz_tweak(OPZ_TWEAK_CENTRE), 1, 50) * 655;
        p = pv + (((c - pv) * ((32768 - DETENT - f) * 2)) >> 16);
    } else if (f > 32768 + DETENT) {
        int32_t e = clampi(opz_tweak(OPZ_TWEAK_EDGE), 1, 50) * 655;
        p = pv + (((e - pv) * ((f - 32768 - DETENT) * 2)) >> 16);
    }
    return clampi(p, 328, 32768);
}

/* Mode i's weight at position p: |sin(pi (i + 1) p)|, Q15. */
HOT int32_t pos_weight(int i, int32_t p)
{
    fract32 v = s_cb->g_sine[(((uint32_t)(i + 1) * (uint32_t)p) << 15) >> 19];
    return opz_abs_q31(v) >> 16;
}

/* Move the drum envelope's end to now: the host fades the voice out in `frames` and frees it. */
COLD static void end_soon(State *s, uint32_t frames)
{
    s->stop = s->pos;
    s->end = s->pos + frames;
    s->ending = 1;
}

COLD static void setup_hit(State *s, const uint32_t *params, int key0, int page, int vel, int note, uint32_t r);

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

/* A hit: only notes what it is (and a closed key's choke); render starts it on its next block. The octave pages: 0 the
 * kit, -2, -1, +1, +2 the pages' instruments (beyond them, folded onto the last). */
__attribute__((optimize("Os"))) void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    State *s = state;
    s->start = 2;
    __asm__ volatile("" ::: "memory");
    int rel = (note < 0 ? 0 : note > 127 ? 127 : note) - OPZ_DRUM_FIRST_KEY, page = 0;
    while (rel < 0) { rel += 24; page--; }
    while (rel >= 24) { rel -= 24; page++; }
    page = clampi(page, -2, 2);
#ifdef SHELL_FORCE_KEY
    rel = SHELL_FORCE_KEY;   /* opz cycles --define SHELL_FORCE_KEY=n: time one key's object */
#endif
#ifdef SHELL_FORCE_PAGE
    page = SHELL_FORCE_PAGE;
#endif
    if (!page && opz_table(KIT, rel, CHOKE) == 1) s_choke[s->track & 15u]++;
    s_rng = s_rng * 1664525u + 1013904223u;
    if (!params) {   /* never on an instrument (an effect's re-sent note): keep the last hit */
        s->start = 0;
        return;
    }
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

/* The cache keys: the words' top bits (a smoothed word moving less than 1/32768 changes nothing heard). */
static inline uint32_t dkey_of(uint32_t p2, uint32_t dw, int muted)
{
    return ((p2 & 0x7fffffffu) >> 16) | (((dw & 0x7fffffffu) >> 16) << 15) | ((uint32_t)muted << 30);
}
static inline uint32_t ikey_of(uint32_t p1, uint32_t pitch) { return ((p1 >> 23) & 0xffu) | (pitch << 8); }

/* The decay dial's octaves around the natural ring (byte 170): the decay_lo tweak's at 0, decay_hi's at 255. */
COLD static int32_t decay_oct(uint32_t dw)
{
    int32_t d = dial(dw);
    return d < 43690 ? (oct_q8(clampi(opz_tweak(OPZ_TWEAK_DECAY_LO), -600, 0)) * (43690 - d) * 3) >> 17
                     : (oct_q8(clampi(opz_tweak(OPZ_TWEAK_DECAY_HI), 0, 600)) * (d - 43690) * 3) >> 16;
}

/* Velocity's share of a bend, Q15: 0.5 .. 1. */
static inline int32_t vel_share(const State *s) { return 16384 + ((s->vel > 127 ? 127 : s->vel) * 129); }

/* The decays of modes i0 .. i0 + n - 1 (and with mode 0 the noise's) for P2, the decay word and the mute: the key's
 * T60, the decay dial's octaves, P2's longer ring, humanize, less damp x the mode's octaves above mode 1. */
COLD static void derive_decays(State *s, uint32_t p2, uint32_t dw, int i0, int n)
{
    const Cell *o = obj_row(s->row);
    int32_t m = dial(p2);
    int32_t dec = decay_oct(dw), mute = s->lmute;
    int32_t base = s->lt60 + dec + s->hum_t + ((oct_q8(clampi(opz_tweak(OPZ_TWEAK_MAT_T60), 0, 400)) * m) >> 16);
    int32_t damp = mat_damp(o, m), st = mat_stretch(o, m);
    uint32_t geo = (uint32_t)clampi(COL(o, GEO), 0, OPZ_TABLE_GEO_ROWS - 1);
    for (int i = i0; i < i0 + n && i < s->nmodes && i < NM; i++) {
        int32_t l = base - ((damp * mode_cents(geo, i, st) * 559) >> 18);
        if (s->muted && l > mute) l = mute;
        s->dk[i] = fall64(l, T60);
    }
    if (i0) return;
    int32_t ln = s->lnt + dec;
    s->nd = fall64(s->muted && ln > mute ? mute : ln, T60);
}

/* P1's semitones and the host's tuning: mode 1's pitch (base) and the noise filter's, which runs once per sample and
 * so stops at NOISE_ONCE (~5.9 kHz, where the filter is stable at every resonance). */
COLD static uint32_t derive_base(State *s, uint32_t p1, uint32_t pitch)
{
    uint32_t tune6 = (pitch > 4 * OPZ_DRUM_UNITY_PITCH ? 4 * OPZ_DRUM_UNITY_PITCH : pitch) << 6;
    int32_t semis = ST(p1_semis(p1) + s->chroma) + s->hum_c;
    s->ikey = ikey_of(p1, pitch);
    s->isemi = (int16_t)semis;
    s->flags |= FL_NF;
    uint32_t hz10 = (uint32_t)clampi(OBJ(s, HZ), 200, 32000);   /* 0.1 Hz -> Q32 turns per sample */
    return shift_inc(hz10 * 9739u + ((hz10 * 39u) >> 8), semis, tune6);
}

/* The noise filter's frequency, for the base's P1 and tuning (only when noise sounds). */
COLD static void derive_nf(State *s, uint32_t pitch)
{
    uint32_t tune6 = (pitch > 4 * OPZ_DRUM_UNITY_PITCH ? 4 * OPZ_DRUM_UNITY_PITCH : pitch) << 6;
    uint32_t cut = shift_inc((uint32_t)clampi(OBJ(s, N_HZ), 50, 16000) * 97391u, s->isemi, tune6);
    /* sin(pi fc / fs) from the host's table */
    s->nf = (int16_t)clampi(s_cb->g_sine[(cut > NOISE_ONCE ? NOISE_ONCE : cut) >> 20] >> 15, 1, 32767);
    s->flags &= (uint8_t)~FL_NF;
}

/* The pitches without the bend of modes i0 .. i0 + n - 1 at ibase, P2's stretch. */
COLD static void derive_incs(State *s, uint32_t p2, int i0, int n)
{
    const Cell *o = obj_row(s->row);
    int32_t st = mat_stretch(o, dial(p2));
    uint32_t geo = (uint32_t)clampi(COL(o, GEO), 0, OPZ_TABLE_GEO_ROWS - 1);
    for (int i = i0; i < i0 + n && i < s->nmodes && i < NM; i++)
        s->inc[i] = mulsat(s->ibase, exp2q((mode_cents(geo, i, st) * 3495) >> 6));
}

/* The modes' amplitudes from the mallet's response: each mode's weight (its shape's) x its response, normalized so
 * that their sum at the voiced position is 1/4; a roll's stroke (acc, Q15, the alternating hands) adds to the ring,
 * capped at 1.5 x a stroke. */
COLD static void excite(State *s, int32_t acc, int roll)
{
    uint32_t geo = (uint32_t)clampi(OBJ(s, GEO), 0, OPZ_TABLE_GEO_ROWS - 1);
    int32_t w[NM], sum = 0;
    for (int i = 0; i < NM; i++) {
        w[i] = i < s->nmodes ? (clampi(opz_table_at(GEO, geo, NM - 1 + i), 0, 100) * 327 * s->mr[i]) >> 8 : 0;
        sum += (w[i] * pos_weight(i, s->pv)) >> 15;
    }
    uint32_t q = div1((uint32_t)(sum < 64 ? 64 : sum));
    for (int i = 0; i < NM; i++) {
        fract32 e = (fract32)mulsat((uint32_t)w[i] << 14, q);   /* w / sum / 4, Q31 */
        if (roll) {
            fract32 add = opz_mul_q31(e, (fract32)acc << 16), cap = opz_add_q31(e, e >> 1);
            fract32 v = opz_add_q31(s->env[i], add);
            s->env[i] = v > cap ? (s->env[i] > cap ? s->env[i] : cap) : v;
        } else {
            s->env[i] = e;
        }
    }
    s->benv = roll && s->brush ? OPZ_ONE : 0;   /* a roll's brush: a burst falling at once (the hit's swells) */
    s->nenv = s->nlv ? OPZ_ONE : 0;
}

/* The hit's stroke (in onNoteOn): the contact time from the key's mallet, attack (a felt mallet, or a brush), velocity
 * (sustain: how much) and humanize; each mode's response to it (the contact's spectrum) and the onset. The incs must
 * be derived. */
COLD static void strike(State *s, const uint32_t *params)
{
    const Cell *o = obj_row(s->row);
    int32_t att = dial(params[OPZ_P_ATTACK]), vel = s->vel;
    int32_t lt = ms_q8((uint32_t)clampi(COL(o, MALLET), 2, 1000)) - 6 * 256 - 164;   /* 1/100 ms: / 100 */
    int32_t brush = 0;
    uint32_t onset;
    if (att <= HALF) {
        int32_t felt = ms_q8((uint32_t)clampi(opz_tweak(OPZ_TWEAK_FELT), 2, 1000)) - 6 * 256 - 164;
        if (felt > lt) lt += ((felt - lt) * clampi(att, 0, 32768)) >> 15;
    } else {
        brush = clampi(att - HALF + 1, 1, 32767);
    }
    int32_t dyn = (oct_q8(clampi(opz_tweak(OPZ_TWEAK_DYN), 0, 400)) * dial(params[OPZ_P_SUSTAIN])) >> 16;
    lt += (dyn * (100 - vel)) >> 6;
    lt = clampi(lt + s->hum_h, -4 * 256, 10 * 256 + 200);   /* 1/16 .. ~1800 samples */
    uint32_t tq4 = exp2q((lt << 8) + (4 << 16)) >> 16;   /* the contact time, Q4 samples */
    if (brush) {
        int32_t b0 = ms_q8(1), b1 = ms_q8((uint32_t)clampi(opz_tweak(OPZ_TWEAK_BRUSH), 2, 500));
        onset = exp2q((b0 + (((b1 - b0) * brush) >> 15)) << 8) >> 16;
    } else {
        onset = tq4 >> 4;
        if (onset < 16) onset = 0;
    }
    for (int i = 0; i < NM; i++) {
        uint32_t x = ((s->inc[i] >> 16) * tq4) >> 4;           /* cycles in the contact, Q16 */
        uint32_t y = x >> 7 > 8192 ? 8192 : x >> 7;           /* 2 x, Q8 */
        uint32_t m = div1(65536u + y * y) >> 7;               /* 1 / (1 + (2 f T)^2), Q8 */
        s->mr[i] = (uint8_t)(m > 255 ? 255 : m);
    }
    s->onset = (uint16_t)(onset > 0xffffu ? 0xffffu : onset);
    s->brush = (int16_t)brush;
    excite(s, 32767, 0);
}

/* A roll's stroke (the loop mode, in render): the hit's mallet, the hands alternating (every other stroke at 0.8),
 * humanize up to 1/8 softer. */
COLD static void stroke(State *s, const uint32_t *params)
{
    uint32_t r = s->seed;
    int32_t acc = (s->strokes & 1) ? 26214 : 32767;
    acc -= (clampi(rnd16(&r) + 32768, 0, 65535) * dial(params[OPZ_P_PORTAMENTO])) >> 19;
    s->seed = r ? r : 1;
    s->strokes++;
    int32_t att = dial(params[OPZ_P_ATTACK]);
    s->brush = (int16_t)(att > HALF ? clampi(att - HALF + 1, 1, 32767) : 0);
    excite(s, acc, 1);
}

/* A hit's setup, in onNoteOn (render leaves the voice alone meanwhile): the object, the humanize draws, the pitches
 * (at unity tuning: render refreshes them for another), the decays and the stroke. The per-note states start in
 * render (begin_hit). */
COLD static void setup_hit(State *s, const uint32_t *params, int key0, int page, int vel, int note, uint32_t r)
{
    uint32_t key = key0 >= 0 && key0 < 24 ? (uint32_t)key0 : 0;
    s->row = (uint8_t)(page == 0 ? (int)key : KIT_ROWS + (page < 0 ? page + 2 : page + 1));
    const Cell *o = obj_row(s->row);
    s->key = (uint8_t)key;
    s->chroma = (uint8_t)(page ? key : 0);
    s->vel = (uint8_t)vel;
    s->note = (uint8_t)note;

    /* humanize (portamento): one draw per hit from onNoteOn's generator */
    int32_t h = dial(params[OPZ_P_PORTAMENTO]);
    int32_t hc = (oct_q8(clampi(opz_tweak(OPZ_TWEAK_HUMAN_C), 0, 200)) * rnd16(&r)) >> 15;   /* cents: Q8 st */
    int32_t hp = (clampi(opz_tweak(OPZ_TWEAK_HUMAN_POS), 0, 40) * 655 * rnd16(&r)) >> 15;
    int32_t hd = ((db_q8(clampi(opz_tweak(OPZ_TWEAK_HUMAN_DB), 0, 120)) * 6554 >> 16) * rnd16(&r)) >> 15;   /* / 10 */
    s->hum_c = (int16_t)((hc * h) >> 16);
    s->hum_t = (int16_t)((((38 * rnd16(&r)) >> 15) * h) >> 16);    /* ring +-0.15 octave */
    s->hum_h = (int16_t)((((128 * rnd16(&r)) >> 15) * h) >> 16);   /* contact time +-0.5 octave */
    s->pv = (int16_t)clampi(COL(o, POS) * 655 + ((hp * h) >> 16), 328, 32767);
    s->seed = 0x2545f491u + 7919u * s->row;   /* the same noise at every hit of a key, but humanized */
    if (h) s->seed ^= r;
    if (!s->seed) s->seed = 1;   /* xorshift's one stuck state */

    /* level: velocity x the track's gain x the level tweak (over 2, so x 2) x the key's dB x humanize */
    int32_t db = clampi(COL(o, LEVEL), -24, 6);
    uint32_t kg = exp2q((db_q8(db) + hd + 256) << 8);
    fract32 a = opz_mul_q31(opz_mul_q31(opz_velocity_q31(s->vel), opz_track_gain(s->track)), level_gain());
    s->amp = (fract32)mulsat((uint32_t)a, kg);

    s->nmodes = (uint8_t)clampi(COL(o, MODES), 1, NM);
    s->flags = (uint8_t)((COL(o, CHOKE) == 2 ? FL_OPEN : 0) | (COL(o, N_HP) ? FL_HP : 0));
    s->nlv = (uint8_t)clampi(COL(o, NOISE), 0, 255);
    s->wlv = (uint8_t)clampi(COL(o, WIRES), 0, 255);
    s->choke = s_choke[s->track & 15u];
    s->glide = (int16_t)((((clampi(COL(o, GLIDE), -2400, 2400) * 655) >> 8) * vel_share(s)) >> 15);
    s->lt60 = (int16_t)ms_q8((uint32_t)clampi(COL(o, T60), 5, 20000));
    s->lnt = (int16_t)ms_q8((uint32_t)clampi(COL(o, N_T), 1, 2000));
    s->lmute = (int16_t)ms_q8((uint32_t)clampi(opz_tweak(OPZ_TWEAK_MUTE), 10, 500));

    s->muted = 0;
    s->strokes = 0;
    s->ibase = derive_base(s, params[OPZ_P_P1], OPZ_DRUM_UNITY_PITCH);
    derive_nf(s, OPZ_DRUM_UNITY_PITCH);
    derive_incs(s, params[OPZ_P_P2], 0, NM);
    s->ipend = 0;
    /* the damping as opz_svf_coef's: half of 1/Q, 0.7 (Q 0.7) .. 0.031 (Q 16) */
    s->nq = (int16_t)clampi((0x5999999a - opz_mul_q31(clampi(COL(o, N_Q), 0, 255) << 23, 0x55999999)) >> 15, 1, 32767);
    derive_decays(s, params[OPZ_P_P2], params[OPZ_P_DECAY], 0, NM);
    s->dkey = dkey_of(params[OPZ_P_P2], params[OPZ_P_DECAY], 0);
    s->dpend = 0;
    strike(s, params);
    s->gres = 0xff;
    s->gc = 0;
}

/* The hit's first block: its per-note states start here, never in onNoteOn (render may have run the voice's last
 * hit meanwhile). */
COLD static void begin_hit(State *s)
{
    s->start = 0;
    clear32(s->ph, NM);
    s->gle = OPZ_ONE;
    s->body = OPZ_ONE;
    s->svf.low = s->svf.band = 0;
    s->pos = 0;
    s->roll = 0;
    s->off = 0;
    s->ending = 0;
    s->dg = 256;
    s->gains.started = 0;
    s->stop = s->end = 0;   /* the drum envelope held: the sound itself decides when it ends */
    s->peak = s->lvl = 0x20000000;
}

/* The loop mode's interval between strokes at the tempo, in frames. */
COLD static uint32_t roll_interval(void)
{
    static const uint8_t per_beat[5] = { 4, 6, 8, 12, 16 };
    int32_t bpm = s_cb->sequencerGetValue(OPZ_SEQ_TEMPO);
    if (bpm < 20 || bpm > 400) bpm = 120;
    uint32_t n = (uint32_t)bpm * per_beat[clampi(opz_tweak(OPZ_TWEAK_ROLL), 0, 4)];
    return mulu(2646000u, div1(n)) >> 15;   /* 44100 x 60 / n */
}

/* ---- the sample loops ---------------------------------------------------------------------------------------- */

/* One mode over the block, added into s_buf: a sine from the host's table (its top 16 bits) at an amplitude ramping
 * by da (and, while the bend moves, a pitch ramping by di). */
HOT void mode_c(uint32_t *php, uint32_t inc, int32_t di, int32_t a, int32_t da, int ramp)
{
    const fract32 *sn = s_cb->g_sine;
    uint32_t ph = *php;
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        s_buf[j] = opz_add_q31(s_buf[j], mul16(sn[ph >> 19] >> 16, a >> 16));
        a += da;
        ph += inc;
        if (ramp) inc += (uint32_t)di;
    }
    *php = ph;
}

#ifdef SHELL_ASM
/* The same in asm, two samples a step, software-pipelined: each sine's address is made a sample ahead (P1, P2 in
 * turn), so no load waits on a pointer just written. The phase register runs a sample ahead; the epilogue steps it
 * back. RAMP adds the pitch's ramp after each phase step. */
#define MODE_STEP(PN, PL, RAMP)                                                                                      \
    "R1 = %[ph] >> 19 || R2 = W[" PL " + 2] (X) || NOP;\n\t"                                                           \
    "" PN " = R1;\n\t"                                                                                                 \
    "%[ph] = %[ph] + %[inc];\n\t" RAMP                                                                                 \
    "R2 = R2.L * %[a].H || R0 = [%[o]] || NOP;\n\t"                                                                    \
    "" PN " = %[sn] + (" PN " << 2);\n\t"                                                                              \
    "R0 = R0 + R2 (S);\n\t"
#define MODE_ASM(RAMP, POST)                                                                                         \
    "R1 = %[ph] >> 19;\n\t"                                                                                            \
    "P1 = R1;\n\t"                                                                                                     \
    "%[ph] = %[ph] + %[inc];\n\t" RAMP                                                                                 \
    "P1 = %[sn] + (P1 << 2);\n\t"                                                                                      \
    "LSETUP (1f, 2f) LC0 = %[n];\n"                                                                                    \
    "1: " MODE_STEP("P2", "P1", RAMP)                                                                                  \
    "%[a] = %[a] + %[da] (NS) || [%[o]++] = R0 || NOP;\n\t"                                                            \
    MODE_STEP("P1", "P2", RAMP)                                                                                        \
    "2: %[a] = %[a] + %[da] (NS) || [%[o]++] = R0 || NOP;\n\t" POST
#endif

__attribute__((noinline)) static void mode_flat(uint32_t *php, uint32_t inc, int32_t a, int32_t da)
{
#ifdef SHELL_ASM
    uint32_t ph = *php;
    fract32 *o = s_buf;
    const fract32 *sn = s_cb->g_sine;
    __asm__ volatile(MODE_ASM("", "%[ph] = %[ph] - %[inc];\n\t")
                     : [ph] "+d"(ph), [a] "+d"(a), [o] "+a"(o)
                     : [inc] "d"(inc), [da] "d"(da), [sn] "a"(sn), [n] "a"(OPZ_BLOCK_FRAMES / 2)
                     : "R0", "R1", "R2", "P1", "P2", "LC0", "LT0", "LB0", "memory");
    *php = ph;
#else
    mode_c(php, inc, 0, a, da, 0);
#endif
}

__attribute__((noinline)) static void mode_ramp(uint32_t *php, uint32_t inc, int32_t di, int32_t a, int32_t da)
{
#ifdef SHELL_ASM
    uint32_t ph = *php;
    fract32 *o = s_buf;
    const fract32 *sn = s_cb->g_sine;
    __asm__ volatile(MODE_ASM("%[inc] = %[inc] + %[di];\n\t",
                              "%[inc] = %[inc] - %[di];\n\t%[ph] = %[ph] - %[inc];\n\t")
                     : [ph] "+d"(ph), [a] "+d"(a), [o] "+a"(o), [inc] "+d"(inc)
                     : [di] "d"(di), [da] "d"(da), [sn] "a"(sn), [n] "a"(OPZ_BLOCK_FRAMES / 2)
                     : "R0", "R1", "R2", "P1", "P2", "LC0", "LT0", "LB0", "memory");
    *php = ph;
#else
    mode_c(php, inc, di, a, da, 1);
#endif
}

/* A 16-bit pair: hi in the high half, lo in the low (gains, levels and their ramps, as the asm keeps them). */
static inline int32_t pair16(int32_t hi, int32_t lo) { return (int32_t)(((uint32_t)hi << 16) | ((uint32_t)lo & 0xffffu)); }
static inline int32_t sat16(int32_t x) { return x > 32767 ? 32767 : x < -32768 ? -32768 : x; }

/* White noise (xorshift32: no constants, so the asm keeps everything in registers) through the state-variable filter
 * (Chamberlin, once per sample; k: its frequency f in the high half, its damping d in the low, Q15), band-pass (unity
 * peak) or high-pass, times the level e ramping by de (ed: e high, de low, Q15, saturating), added into s_buf. */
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
    *seed_p = seed;
}

#ifdef SHELL_ASM
#define NOISE_HEAD                                                                                                   \
    "LSETUP (1f, 2f) LC0 = %[n];\n"                                                                                    \
    "1: R0 = %[seed] << 13;\n\t"                                                                                       \
    "%[seed] = %[seed] ^ R0;\n\t"                                                                                      \
    "R0 = %[seed] >> 17;\n\t"                                                                                          \
    "%[seed] = %[seed] ^ R0;\n\t"                                                                                      \
    "R0 = %[seed] << 5;\n\t"                                                                                           \
    "%[seed] = %[seed] ^ R0;\n\t"                                                                                      \
    "R3 = %[band].H * %[k].H, R2 = %[band].H * %[k].L;\n\t"                                                           \
    "%[low] = %[low] + R3 (S);\n\t"                                                                                    \
    "R0 = %[seed] >>> 1;\n\t"                                                                                          \
    "R0 = R0 - %[low] (S);\n\t"                                                                                        \
    "R0 = R0 - R2 (S);\n\t"                                                                                            \
    "R3 = %[k].H * R0.H;\n\t"                                                                                          \
    "%[band] = %[band] + R3 (S);\n\t"
#define NOISE_TAIL                                                                                                   \
    "R0 = R0.H * %[ed].H;\n\t"                                                                                         \
    "R2 = R2 + R0 (S);\n"                                                                                              \
    "2: %[ed].H = %[ed].H + %[ed].L (S) || [%[o]++] = R2 || NOP;\n\t"
#define NOISE_OPS                                                                                                    \
    : [seed] "+d"(seed), [low] "+d"(low), [band] "+d"(band), [ed] "+d"(ed), [o] "+a"(o)                              \
    : [k] "d"(k), [n] "a"(OPZ_BLOCK_FRAMES)                                                                           \
    : "R0", "R2", "R3", "A0", "A1", "LC0", "LT0", "LB0", "memory"
#endif

__attribute__((noinline)) static void noise_bp(OpzSvf *svf, uint32_t *seed_p, int32_t k, int32_t ed)
{
#ifdef SHELL_ASM
    fract32 low = svf->low, band = svf->band, *o = s_buf;
    uint32_t seed = *seed_p;
    __asm__ volatile(NOISE_HEAD "R0 = %[band].H * %[k].L || R2 = [%[o]] || NOP;\n\t" NOISE_TAIL NOISE_OPS);
    svf->low = low;
    svf->band = band;
    *seed_p = seed;
#else
    noise_c(svf, seed_p, k, ed, 0);
#endif
}

__attribute__((noinline)) static void noise_hp(OpzSvf *svf, uint32_t *seed_p, int32_t k, int32_t ed)
{
#ifdef SHELL_ASM
    fract32 low = svf->low, band = svf->band, *o = s_buf;
    uint32_t seed = *seed_p;
    __asm__ volatile(NOISE_HEAD "R2 = [%[o]];\n\t" NOISE_TAIL NOISE_OPS);
    svf->low = low;
    svf->band = band;
    *seed_p = seed;
#else
    noise_c(svf, seed_p, k, ed, 1);
#endif
}

/* s_buf << sh (a quarter of full scale x 4 x the compressor's gain), times the output gains g (left high, right low,
 * Q15) ramping by dg (the same pair, saturating), ADDED into out; with `clip`, first x the drive's mantissa (ms's high
 * half; sh its low), through the soft clip 1.5 x - 0.5 x^3 (saturating, so -1 stays -1). */
HOT void out_c(fract32 *out, int32_t ms, int clip, int32_t g, int32_t dg)
{
    int sh = (int16_t)ms;
    int32_t gl = g >> 16, gr = (int16_t)g, dl = dg >> 16, dr = (int16_t)dg;
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        fract32 x;
        if (clip) {
            x = opz_shl_q31(mul16(s_buf[j] >> 16, ms >> 16), sh);
            fract32 x3 = mul16(mul16(x >> 16, x >> 16) >> 16, x >> 16);
            x = opz_add_q31(opz_sub_q31(x, x3 >> 1), x >> 1);
        } else {
            x = opz_shl_q31(s_buf[j], sh);
        }
        out[2 * j] = opz_add_q31(out[2 * j], mul16(x >> 16, gl));   /* ADD into the interleaved stereo buffer */
        out[2 * j + 1] = opz_add_q31(out[2 * j + 1], mul16(x >> 16, gr));
        gl = sat16(gl + dl);
        gr = sat16(gr + dr);
    }
}

#ifdef SHELL_ASM
/* x (R0) times the gains, added into out (read through I0, written through I1), the gains' ramp; the next sample. */
#define OUT_TAIL                                                                                                     \
    "R3 = R0.H * %[g].H, R2 = R0.H * %[g].L || R4 = [I0++] || NOP;\n\t"                                               \
    "R1 = R1 + R3 (S);\n\t"                                                                                            \
    "R4 = R4 + R2 (S) || [I1++] = R1 || NOP;\n"                                                                        \
    "2: %[g] = %[g] +|+ %[dg] (S) || [I1++] = R4 || R0 = [%[s]++];\n\t"
#define OUT_OPS                                                                                                      \
    : [g] "+d"(g), [s] "+a"(sp)                                                                                       \
    : [dg] "d"(dg), [ms] "d"(ms), [out] "a"(out), [n] "a"(OPZ_BLOCK_FRAMES)                                           \
    : "R0", "R1", "R2", "R3", "R4", "I0", "I1", "A0", "A1", "LC0", "LT0", "LB0", "memory"
#endif

__attribute__((noinline)) static void out_plain(fract32 *out, int32_t ms, int32_t g, int32_t dg)
{
#ifdef SHELL_ASM
    const fract32 *sp = s_buf;
    __asm__ volatile("I0 = %[out];\n\t"
                     "I1 = %[out];\n\t"
                     "R0 = [%[s]++];\n\t"
                     "LSETUP (1f, 2f) LC0 = %[n];\n"
                     "1: R0 = ASHIFT R0 BY %[ms].L (S) || R1 = [I0++] || NOP;\n\t" OUT_TAIL OUT_OPS);
#else
    out_c(out, ms, 0, g, dg);
#endif
}

__attribute__((noinline)) static void out_drive(fract32 *out, int32_t ms, int32_t g, int32_t dg)
{
#ifdef SHELL_ASM
    const fract32 *sp = s_buf;
    __asm__ volatile("I0 = %[out];\n\t"
                     "I1 = %[out];\n\t"
                     "R0 = [%[s]++];\n\t"
                     "LSETUP (1f, 2f) LC0 = %[n];\n"
                     "1: R0 = R0.H * %[ms].H;\n\t"
                     "R0 = ASHIFT R0 BY %[ms].L (S) || R1 = [I0++] || NOP;\n\t"
                     "R3 = R0.H * R0.H;\n\t"
                     "R3 = R3.H * R0.H;\n\t"
                     "R3 = R3 >>> 1;\n\t"
                     "R2 = R0 >>> 1;\n\t"
                     "R0 = R0 - R3 (S);\n\t"
                     "R0 = R0 + R2 (S);\n\t" OUT_TAIL OUT_OPS);
#else
    out_c(out, ms, 1, g, dg);
#endif
}

/* ---- render -------------------------------------------------------------------------------------------------- */

__attribute__((optimize("Os"))) void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state,
                                            const uint32_t *params, ADSR *env)
{
    (void)pitchSlope;
    State *s = state;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
    if (s->start == 2) return;   /* onNoteOn is half done (it runs in a task, this in the interrupt): next block */
    if (s->start) begin_hit(s);
    if (s->row >= ROWS) s->row = 0;
    if (s->nmodes > NM) s->nmodes = NM;

    /* the play mode (the note style byte, zones of 64: retrig, mono (the OS's voicing), gate, loop) and the key held */
    int pm = dial(params[OPZ_P_NOTE_STYLE]) >> 14;
#ifdef SHELL_FORCE_MODE
    pm = SHELL_FORCE_MODE;   /* opz cycles --define SHELL_FORCE_MODE=0..3: time a play mode */
#endif
    int held = OPZ_ADSR_GATE(env) && !s->off;
    if (pm == 2 && !held && !s->muted) s->muted = 1;   /* the gate mode: the note-off mutes the object */
    if (pm == 3 && held && !s->ending) {               /* the loop mode: a roll at the tempo while held */
        uint32_t iv = roll_interval();
        if (!s->roll) s->roll = iv;
        if (s->pos >= s->roll) {
            stroke(s, params);
            s->roll += iv;
            if (s->roll <= s->pos) s->roll = s->pos + iv;
        }
    }

    /* the silence tweak in dB under full scale, at s_buf's quarter scale and under the dynamics' gain */
    int32_t qsh = 2 + (clampi(-opz_tweak(OPZ_TWEAK_SILENCE), 48, 120) * 100 + 301) / 602;
    int32_t gsh = (30 - opz_norm32((int32_t)s->dg | 1)) - 8;   /* the gain's octaves, rounded down */
    fract32 quiet = (fract32)(1u << clampi(31 - qsh - (gsh > 0 ? gsh : 0), 0, 30));
    if (!s->ending) {
        if ((s->flags & FL_OPEN) && s->choke != s_choke[s->track & 15u])
            end_soon(s, (uint32_t)(clampi(opz_tweak(OPZ_TWEAK_CHOKE), 5, 500) * 441 + 50) / 100);
        else if ((s->lvl < quiet && !s->brush) || s->pos > MAX_LEN)
            end_soon(s, OPZ_BLOCK_FRAMES);
    }
    if (s->ending) s_cb->updateParametersAHD(env, s->pos, s->stop, s->stop, s->end, OPZ_ONE, 0);
    else s_cb->updateParametersAHD(env, s->pos, 0, MAX_LEN, MAX_LEN + OPZ_BLOCK_FRAMES, OPZ_ONE, OPZ_ONE);
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) {
        s->pos += OPZ_BLOCK_FRAMES;   /* a render on a half-written note-on must not replay a spent first block */
        return;
    }

    uint32_t p1 = params[OPZ_P_P1], p2 = params[OPZ_P_P2], dw = params[OPZ_P_DECAY];
    /* the knobs' caches: P1 or the tuning moved, every pitch at once (semitone steps); P2 or decay moving, two modes a
     * block in turn until each has its new value (the decays' and stretch's glide over four blocks) */
    if (s->ikey != ikey_of(p1, pitch)) {   /* every mode moves by mode 1's ratio, then gets its exact pitch in turn */
        int32_t semis0 = s->isemi;
        uint32_t same = (s->ikey >> 8) == pitch, base = derive_base(s, p1, pitch);
        uint32_t r = same ? exp2q(((s->isemi - semis0) * 21845) >> 10)     /* new / old, Q16 */
                          : mulsat(base, div1(s->ibase | 1u)) << 1;
        for (int i = 0; i < s->nmodes; i++) s->inc[i] = mulsat(s->inc[i], r);
        s->ibase = base;
        s->ipend = NM / 2;
    }
    if (s->ipend) {
        derive_incs(s, p2, 2 * (s->irr & 3), 2);
        s->irr = (uint8_t)((s->irr + 1) & 3);
        s->ipend--;
    }
    uint32_t dkey = dkey_of(p2, dw, s->muted);
    if (s->dkey != dkey) {   /* P2 (the stretch too), decay or the mute */
        s->dkey = dkey;
        s->dpend = s->ipend = NM / 2;
    }
    if (s->dpend) {
        derive_decays(s, p2, dw, 2 * (s->drr & 3), 2);
        s->drr = (uint8_t)((s->drr + 1) & 3);
        s->dpend--;
    }

    /* the strike position (filter) and the loudness kept across positions: the modes' level at the voiced position
     * over theirs at this one */
    int32_t p = position(s, params[OPZ_P_FILTER]), pg[NM], norm = 32768;
    for (int i = 0; i < NM; i++) pg[i] = pos_weight(i, p);
    if (p != s->pv) {
        uint32_t sv = 0, sg = 0;
        for (int i = 0; i < s->nmodes; i++) {
            int32_t e = s->env[i] >> 16;
            sv += (uint32_t)((e * pos_weight(i, s->pv)) >> 15);
            sg += (uint32_t)((e * pg[i]) >> 15);
        }
        if (sg) norm = clampi((int32_t)mulsat(sv, div1(sg)), 4096, 131071);
    }

    /* the bend: the key's plus resonance's (tension), falling with its time constant (over once under a cent; a slow
     * one steps per block, a fast one ramps across it) */
    int32_t gs0 = 0, gs1 = 0, ramp = 0;
    if (s->gle) {
        uint32_t rw = params[OPZ_P_RESONANCE];
        int32_t res = dial(rw);
        if (s->gres != (uint8_t)(rw >> 23)) {
            int32_t gt0 = clampi(OBJ(s, GLIDE_T), 1, 2000), gt1 = clampi(opz_tweak(OPZ_TWEAK_TENSION_T), 1, 2000);
            s->gc = fall64(ms_q8((uint32_t)(gt0 + (((gt1 - gt0) * res) >> 16))), TAU);
            s->gres = (uint8_t)(rw >> 23);
        }
        int32_t tens = (oct_q8(clampi(opz_tweak(OPZ_TWEAK_TENSION), 0, 4800)) * res) >> 16;   /* cents: Q8 st */
        int32_t gs = clampi(s->glide + ((tens * vel_share(s)) >> 15), -ST(36), ST(36));
        fract32 gle0 = s->gle, gle1 = opz_mul_q31(gle0, s->gc);
        gs0 = (gs * (gle0 >> 16)) >> 15;
        gs1 = (gs * (gle1 >> 16)) >> 15;
        s->gle = gs0 > 2 || gs0 < -2 || gs1 > 2 || gs1 < -2 || (gle1 >> 16) > 2048 ? gle1 : 0;
        if (!s->gle) gs0 = gs1 = 0;
        ramp = gs1 - gs0 > 0 || gs0 - gs1 > 0;   /* under 1/256 semitone a block: steps */
        if (!ramp) gs0 = gs1;
    }
    fract32 gf0 = 1 << 27, gf1 = 1 << 27;   /* the bend as factors, Q27 (up to 16) */
    if (gs0 | gs1) {
        gf0 = (fract32)(exp2q((gs0 * 21845) >> 10) << 11);
        gf1 = ramp ? (fract32)(exp2q((gs1 * 21845) >> 10) << 11) : gf0;
    }

    /* the onset: a strike's contact time (or the brush's length), a ramp over the block's ends */
    int32_t o0 = 32767, o1 = 32767;
    if (s->onset && s->pos < s->onset) {
        uint32_t q = div1(s->onset);
        o0 = clampi((int32_t)mulsat(s->pos, q), 0, 32767);
        o1 = clampi((int32_t)mulsat(s->pos + OPZ_BLOCK_FRAMES, q), 0, 32767);
    }

    /* 1. the modes: each amplitude's fall over the block, x the position's weight x norm (Q28), x the onset */
    clear32(s_buf, OPZ_BLOCK_FRAMES);
    fract32 sum = 0;
    for (int i = 0; i < s->nmodes; i++) {
        fract32 e0 = s->env[i];
        if (!e0) continue;
        fract32 e1 = opz_mul_q31(e0, s->dk[i]);
        if (e1 < (quiet >> 3)) e1 = 0;   /* a mode under the silence is over: its ramp ends at 0 */
        s->env[i] = e1;
        fract32 w = (fract32)(((uint32_t)pg[i] * (uint32_t)norm) >> 2);
        fract32 a0 = opz_shl_q31(opz_mul_q31(e0, w), 3), a1 = opz_shl_q31(opz_mul_q31(e1, w), 3);
        uint32_t i0 = s->inc[i], i1 = i0;
        if (gf0 != 1 << 27) {
            i0 = (uint32_t)opz_shl_q31(opz_mul_q31((fract32)(i0 >> 1), gf0), 5);
            i1 = ramp ? (uint32_t)opz_shl_q31(opz_mul_q31((fract32)(i1 >> 1), gf1), 5) : i0;
        }
        if (i0 > INC_MAX || i1 > INC_MAX) continue;
        sum = opz_add_q31(sum, a1);
        if (o0 != 32767 || o1 != 32767) {
            a0 = (a0 >> 15) * o0;
            a1 = (a1 >> 15) * o1;
        }
        if (!(a0 | a1)) continue;
        if (ramp) mode_ramp(&s->ph[i], i0, (int32_t)(i1 - i0) >> 6, a0, (a1 - a0) >> 6);
        else mode_flat(&s->ph[i], i0, a0, (a1 - a0) >> 6);
    }

    /* 2. the noise: the key's burst, the wires following mode 1's ring, the brush's swell (a third of its length) and
     * fall, through the key's filter (moved with the pitch) */
    int32_t tn = clampi(opz_tweak(OPZ_TWEAK_NOISE), 0, 200);
    fract32 n0 = 0, n1 = 0;
    if (s->nenv) {
        fract32 nl = (fract32)(s->nlv * tn * 21053);   /* 255 at 100 %: 1/4 */
        fract32 e1 = opz_mul_q31(s->nenv, s->nd);
        n0 = opz_mul_q31(nl, s->nenv);
        n1 = opz_mul_q31(nl, e1);
        s->nenv = e1 > (quiet >> 2) ? e1 : 0;   /* over under the silence */
    }
    if (s->wlv && s->body) {
        fract32 wl = (fract32)(s->wlv * tn * 21053), b1 = opz_mul_q31(s->body, s->dk[0]);
        n0 = opz_add_q31(n0, opz_mul_q31(wl, s->body));
        n1 = opz_add_q31(n1, opz_mul_q31(wl, b1));
        s->body = b1 > (quiet >> 2) ? b1 : 0;
    }
    if (s->brush) {
        fract32 bl = (fract32)((8192 + ((s->brush * 3) >> 2)) * clampi(opz_tweak(OPZ_TWEAK_BRUSH_LVL), 0, 200) * 164);
        uint32_t third = (((uint32_t)s->onset * 21846u) >> 16) + 1u;   /* a third of the brush */
        fract32 b0 = s->benv, b1;
        if (s->pos + OPZ_BLOCK_FRAMES <= third) {
            b1 = (fract32)(mulsat(s->pos + OPZ_BLOCK_FRAMES, div1(third)) << 16);   /* the swell */
        } else {
            if (s->pos < third) b0 = OPZ_ONE;
            int32_t l = log2_q8(third), mute = s->lmute;
            b1 = opz_mul_q31(b0, fall64(s->muted && l > mute ? mute : l, TAU));
            if (b1 <= (quiet >> 2)) b1 = 0;
        }
        n0 = opz_add_q31(n0, opz_mul_q31(bl, b0));
        n1 = opz_add_q31(n1, opz_mul_q31(bl, b1));
        s->benv = b1;
        if (!b1) s->brush = 0;   /* the brush is over */
    }
    if (n0 | n1) {
        if (s->flags & FL_NF) derive_nf(s, pitch);
        int32_t k = pair16(s->nf, s->nq), ed = pair16(n0 >> 16, ((n1 >> 16) - (n0 >> 16)) >> 6);
        if (s->flags & FL_HP) noise_hp(&s->svf, &s->seed, k, ed);
        else noise_bp(&s->svf, &s->seed, k, ed);
        sum = opz_add_q31(sum, n1);
    }

    /* 3. the dynamics (release): 1 -> 128 a compressor that raises the ring under the hit's peak (by 3/4 of its fall
     * in dB, up to the comp_db tweak), its gain ramping across the block with the output's; 129 -> 255 a gain (up to
     * the drive_db tweak) into the soft clip. */
    int32_t rv = dial(params[OPZ_P_RELEASE]);
#ifdef SHELL_FORCE_DYN
    rv = SHELL_FORCE_DYN * 257;   /* opz cycles --define SHELL_FORCE_DYN=byte: time the compressor or the drive */
#endif
    if (sum > s->peak) s->peak = sum;
    uint32_t g1 = 0x10000u;
    int clip = rv > HALF;
    if (rv >= 128 && !clip) {
        int32_t l = log2_q8((uint32_t)s->peak >> 8) - log2_q8((uint32_t)sum >> 8);
        int32_t gq = (clampi(l, 0, 32 * 256) * 3) >> 2, mx = db_q8(clampi(opz_tweak(OPZ_TWEAK_COMP_DB), 0, 36));
        g1 = exp2q((((gq > mx ? mx : gq) * clampi(rv, 0, 32768)) >> 15) << 8);
    } else if (clip) {
        g1 = exp2q(((db_q8(clampi(opz_tweak(OPZ_TWEAK_DRIVE_DB), 0, 42)) * (rv - HALF)) >> 15) << 8);
    }
    if (g1 > 0xffff00u) g1 = 0xffff00u;
    uint32_t g0 = clip ? g1 : (uint32_t)s->dg << 8, gm = g0 > g1 ? g0 : g1;   /* the drive's gain steps per block */
    s->dg = (uint16_t)(g1 >> 8);
    int32_t e = clampi((30 - opz_norm32((int32_t)gm)) - 16, 0, 14);   /* 2^e <= the gain < 2^(e + 1) */

    /* 4. the drum envelope, level, pan and velocity (no key tracking on drum tracks), ADDED into out. The envelope
     * keeps its exact per-sample step: coef x level + step, with coef 1.0 but in the host's fade before it reuses the
     * voice; the output gain ramps linearly between the block's ends (the compressor's gain in it, over 2^e). */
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
    fract32 v0 = level, v1 = end;
    fract32 l0, r0, l1, r1;
    if (!clip) {
        /* the compressor's gain over 2^e (1 .. 2, as half of it in Q31), on the output gains (the level x pan x
         * velocity ones keep their headroom; the envelope, at full scale, would saturate it) */
        fract32 m0 = (fract32)(g0 << (14 - e)), m1 = (fract32)(g1 << (14 - e));
        l0 = opz_shl_q31(opz_mul_q31(opz_mul_q31(v0, gl), m0), 1);
        r0 = opz_shl_q31(opz_mul_q31(opz_mul_q31(v0, gr), m0), 1);
        l1 = opz_shl_q31(opz_mul_q31(opz_mul_q31(v1, gl1), m1), 1);
        r1 = opz_shl_q31(opz_mul_q31(opz_mul_q31(v1, gr1), m1), 1);
    } else {
        /* the drive's make-up: a hit peaking at the drive_ref tweak (of s_buf x 4) as loud driven as clean, ref /
         * clip(ref x gain), Q16 */
        uint32_t ref = (uint32_t)clampi(opz_tweak(OPZ_TWEAK_DRIVE_REF), 10, 100) * 655u, z = mulsat(ref, g1);
        uint32_t c = z >= 0x10000u ? 0x10000u : z + (z >> 1) - (mulu(mulu(z, z), z) >> 1);
        uint32_t mq = ref * div1(c);   /* ref / c, Q31: at most 1 (c >= ref) */
        fract32 mk = mq > 0x7fffffffu ? OPZ_ONE : (fract32)mq;
        v0 = opz_mul_q31(v0, mk);
        v1 = opz_mul_q31(v1, mk);
        l0 = opz_mul_q31(v0, gl);
        r0 = opz_mul_q31(v0, gr);
        l1 = opz_mul_q31(v1, gl1);
        r1 = opz_mul_q31(v1, gr1);
    }
    int32_t g = pair16(l0 >> 16, r0 >> 16), dg = pair16(((l1 >> 16) - (l0 >> 16)) >> 6, ((r1 >> 16) - (r0 >> 16)) >> 6);
    if (clip) out_drive(out, pair16((int32_t)(g1 << (14 - e)) >> 16, e + 3), g, dg);
    else out_plain(out, e + 2, g, dg);
    OPZ_ADSR_LEVEL(env) = end;
    s->gains.l = gl1;
    s->gains.r = gr1;
    s->lvl = sum;
    s->pos += OPZ_BLOCK_FRAMES;
}

OPZ_EXPORTS_INSTRUMENT();
