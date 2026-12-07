/*
 * stryk — modal percussion for the OP-Z's drum tracks (kick, snare, perc, sample): every key strikes a body (a skin, a
 * wooden block or bar, a metal bar, bell or plate, a glass bowl), heard as the modes it rings with.
 *
 *   keys     page 0: 14 bodies on the white keys (kick, snare, tom, claves, conga, tabla, wood block, log drum, cowbell,
 *            triangle, bowl, gong, plate, steel drum), a second stroke of the body on their left on the black keys
 *            (dead kick, rimshot, muted tom, conga slap, tin, second tongue, muted cowbell and triangle, gong and plate
 *            edges); octave page -1: hand drums, djembe on keys 1-12 and darbuka on 13-24, one stroke a key (flams
 *            and rolls included); pages -2, +1, +2: one instrument each, chromatic (timpani, marimba, kalimba)
 *   P1       pitch in whole semitones (-32 .. +31, a centre detent), every mode and the noise together, read every
 *            block
 *   P2       material: 0 the body's own; up, its higher modes ring longer (towards glass), its intervals stretch
 *            (inharmonic, +25 %) and its ring grows (8 x)
 *   filter   strike position (the engine's: the OS filter is off): 128 the stroke as voiced; down to its middle at
 *            64, then a hand resting on it (damped) at 0; up to its edge at 192, then the rim (a click, the high modes
 *            up) at 255; the loudness kept
 *   resonance  tension: a hit's pitch starts higher and falls (up to +24 semitones, slower as it rises), on top of the
 *            stroke's own bend; harder hits bend more
 *   attack   the exciter: 0 -> 128 the stroke's own strike to a soft felt mallet (longer contact, darker); 129 -> 255 a
 *            brush to a scrape (a noise burst 1 -> 80 ms that the modes swell with)
 *   decay    0 -> 128 the ring: 0 hand-muted (an eighth), 64 natural, 128 eight times longer; 129 -> 255 reversed: the
 *            hit swells into its strike (each mode at its own rate, the bend and noise backwards) over 1 -> 16 steps
 *            at the tempo, so the strike lands on a step
 *   sustain  dynamics: how much velocity hardens (above 100) or softens (below) the strike, a shorter or longer
 *            contact; 0: velocity sets the level only
 *   release  otoh's and nioh's dynamics: 0 clean; 1 -> 128 a compressor (threshold 0 -> -24 dB under each hit's peak,
 *            ratio 1 -> 5); 129 -> 191 a warm clip, 192 -> 255 a crunch with the lows kept clean; velocity drives it
 *   portamento (hold track + red dial): humanize, each hit's pitch, level, position, hardness and ring a little off.
 *            Dead on an OP-Z: the OS keeps the byte at 0 on a drum track (dev/docs/host.md)
 *   note style (play mode): retrig, mono one-shots; gate: the note-off mutes the body (a hand on it); loop: a held key
 *            rolls at the tempo, every stroke added to the ring
 *   level, pan  applied here (opz_voice_gains, the stroke's level): the main strokes about -22 K-weighted (their
 *            loudest 100 ms at velocity 127, level 255), every peak under -7 dBFS
 *
 * The modes are sines with their own exponential decays (the impulse response of a struck body's modes), not resonant
 * filters: exact in fixed point at any pitch and length, and cheap. The contact time shapes the strike's spectrum (each
 * mode's weight x 1 / (1 + (2 f T)^2)) and its onset; the strike position weights mode n by |sin(pi n p)| (the comb of
 * a struck string or bar, used for every shape). Noise goes through one state-variable filter: the stroke's own burst
 * (a click, a slap, a snare's snap), wires that follow the body's ring, and the brush.
 *
 * The sounds are data, in plug.json's tables (dev/sdk/README.md § Tables): "geo", each shape's mode intervals and
 * weights; "obj", the bodies; "kit" and "hands" (its last three rows the pages'), the strokes each key plays on them.
 * The numbers around them are tweaks. Every knob is laid out for the OS's fallback bytes too (a drum track picking
 * stryk without its preset): the kit as voiced, hand-muted, full dynamics, clean.
 *
 * A hit is noted in onNoteOn and started in render (render can run while onNoteOn is half done). The voice ends itself
 * when its modes and noise fall under the silence threshold (or a closed key chokes an open one, or a reversed hit
 * reaches its strike, or after 30 s). Same ground rules as every engine: integers only, no division in the sample
 * loop, P1, P2 and the filter page read every block, level, pan and velocity applied here (opz_voice_gains). The
 * modes', noise's and dynamics' loops are Blackfin asm with their C twins (the same bits; STRYK_NO_ASM builds the C).
 * The dynamics are nioh's.
 *
 * Parked: it works and passes its checks (11 scenarios, crashcheck, a soak of a million blocks, the CPU budget in
 * every case), but its sound needs a voicing pass: the bodies and strokes against each other (the slaps and teks sit
 * quiet next to the main strokes), the hand page against real djembe and darbuka strokes, and nioh's dynamics against
 * the modal bodies (the compressor lifts a kick's low body more than nioh's; the warm half barely colours them). Its
 * 10 KB slot is full (16 bytes left): more voicing needs a bigger one. Never heard on an OP-Z: the filter page on a
 * drum track, the play modes' bytes and note-offs and octave pages +-2, each degrading safely (retrig plays, the pages
 * fold); humanize needs another route (otoh's is an octave page).
 *
 * CPU, measured on version 1's code (opz cycles, release 255: the drive at its most), within the budget (150, 167
 * sustained, 188 in one block) in every case: per voice on average over the cases (the highest case's average, the
 * worst block) the kick 110 (126, 172), the snare (8 modes, noise and wires) 145 (161, 173), the gong 137 (153, 178),
 * a djembe roll 131 (150, 178), the tom/timpani page 121 (145, 177), a reversed gong 147 (164, 175), the loop mode's
 * roll on the snare 146 (161, 177), the compressor 141 (157, 166); P1 and P2 sweeping every block the heaviest. A soak
 * of a million blocks (every knob, mode and steal at random) ran clean, its costliest render 293 (a note set up inside
 * a stolen voice's, the brush, the reversal and the crunch on). STRYK_FORCE_KEY, _PAGE, _MODE, _DYN and _DECAY (opz
 * cycles --define) time one case. State: 272 of the 280 bytes per voice.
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
#define ROWS      (2 * KIT_ROWS + 3)   /* the strokes: kit, hands, pages */
#define MAX_LEN   (30u * OPZ_SAMPLE_RATE)
#define TAU       1512767u      /* oct_in's constant for a time constant (to 1/e) */
#define T60       10449715u     /* oct_in's constant for a T60 (to -60 dB) */
#define A4_INC    42852282u     /* MIDI note 69 (440 Hz) as a Q32 increment per sample */
#define FADE      128           /* a reversed hit's fade into its strike, frames */

#define COLD __attribute__((noinline, optimize("Os")))   /* per note or per block: for size */
#define HOT  __attribute__((always_inline)) static inline

#define FL_OPEN   0x01          /* cut by the track's closed keys */
#define FL_HP     0x02          /* the noise filter is a high-pass */
#define FL_REV    0x08          /* a reversed hit */
#define FL_NORM   0x20          /* norm holds the loudness kept at the position of fkey */
#define NOISE_ONCE 0x22000000u  /* ~5.86 kHz: the noise filter's highest frequency (stable at every resonance) */
#define NF_TOP    26553         /* the filter's coefficient there: sin(pi 5.86 kHz / fs), Q16 */

#if defined(__bfin__) && !defined(STRYK_NO_ASM)
#define STRYK_ASM 1
#endif

_Static_assert(OPZ_TABLE_KIT_ROWS == KIT_ROWS && OPZ_TABLE_HANDS_ROWS == KIT_ROWS + 3,
               "kit: one row per key; hands: one per key, then the pages -2, +1, +2");
_Static_assert(OPZ_TABLE_GEO_COLS == 2 * NM - 1, "geo: the intervals of modes 2..8, then the weights of modes 1..8");
_Static_assert(OPZ_TABLE_HANDS_COLS == OPZ_TABLE_KIT_COLS && OPZ_COL_HANDS_OBJ == OPZ_COL_KIT_OBJ &&
                   OPZ_COL_HANDS_FLAM == OPZ_COL_KIT_FLAM,
               "hands has the kit's columns");

typedef struct State {
    uint32_t stop, end;  /* the voice ending itself: the drum envelope's fall from `stop` to `end` (frames); 0: held */
    OpzGains gains;      /* level, pan, ramped per block */
    uint32_t pos;        /* frames since the hit */
    uint32_t ph[NM];     /* each mode's phase */
    uint32_t inc[NM];    /* each mode's pitch without the bend (for ikey, P2's stretch for dkey) */
    fract32 env[NM];     /* each mode's amplitude before the strike position, Q31 (at the hit their sum weighted by the
                          * voiced position is 1/2); reversed: at the strike */
    int32_t dk[NM];      /* each mode's fall over a block (for dkey), Q31; reversed: fall_x's pair */
    uint32_t ikey;       /* P1's byte and the pitch the incs and the noise filter are for */
    uint32_t dkey;       /* P2's, the decay's and the hand's top bits and the mute the decays are for */
    uint32_t ibase;      /* mode 1 at the P1 and tuning of ikey */
    fract32 amp;         /* the track's gain x the level tweak x the key's level x humanize (velocity: per block) */
    fract32 gle;         /* the bend's envelope, 1 at the hit (0: over) */
    fract32 nenv;        /* the noise's envelope (the stroke's burst or the brush); reversed: 1 (at the strike) */
    int32_t nd;          /* its fall over a block, Q31; reversed: fall_x's pair */
    int32_t gc;          /* the bend's fall over a block (for gres), Q31; reversed: fall_x's pair */
    fract32 lvl;         /* the modes' and noise's level sum at the last block's end (s_buf's scale) */
    OpzSvf svf;
    uint32_t seed;       /* the noise, and the strokes' humanize */
    uint32_t roll;       /* the next stroke (a flam's, a roll's or the loop mode's), frames since the hit; 0: none */
    uint32_t rlen;       /* a reversed hit's length to its strike, frames (whole blocks) */
    int32_t cg;          /* the compressor's gain, Q12 (4096: 1) */
    int16_t ce, cp, cl;  /* its detector, the hit's peak, the blocks' held peak (Q15 of s_buf) */
    int16_t dlp;         /* the drive's split (its lows' one-pole) */
    uint16_t onset;      /* the strike's (or the brush's) onset, frames; 0: at once */
    uint16_t norm;       /* the loudness kept across positions, Q12 (for fkey) */
    uint16_t fkey;       /* the filter dial norm is for */
    int16_t pv;          /* the voiced strike position (humanized), Q16 of a half (32768: the middle) */
    int16_t hum_c;       /* humanize: pitch, Q8 semitones */
    int16_t hum_t;       /* humanize: ring, Q8 octaves */
    int16_t glide;       /* the stroke's bend, Q8 semitones, velocity scaled */
    int16_t lt60, lnt;   /* the stroke's T60 and noise burst, Q8 log2 of samples */
    int16_t isemi;       /* P1's semitones (+ the page's and humanize) in ibase, Q8 */
    int16_t nf, nq;      /* the noise filter's frequency and damping, Q15 (for ikey) */
    uint8_t e0[NM];      /* each mode's amplitude at a full stroke (env's top 8 bits): a flam's or roll's strokes */
    uint8_t gres;        /* resonance's byte gc is for */
    uint8_t pend, rr;    /* a moving P1, P2, decay or hand: blocks still to re-derive, one mode a block (rr) */
    uint8_t row, obj, chroma, nmodes, vel, track, flags, choke;
    uint8_t start;       /* 2 while onNoteOn sets the hit up (render leaves the voice alone), 1 its first block to come */
    uint8_t off, ending, muted, strokes, left, note, nlv, wlv;
} State;

_Static_assert(sizeof(State) <= OPZ_VOICE_STATE_BYTES, "the voice state must fit in OPZ_VOICE_STATE_BYTES");

static const ModuleCallbackInterface *s_cb;
static uint8_t s_choke[16];   /* per track: bumped by every closed key; an open one that sees it move ends */
static uint32_t s_rng = 0x6d2b79f5u;   /* onNoteOn's draws (humanize) */
static int32_t s_bpm = 120;   /* the tempo, as render last read it (onNoteOn may not call the OS) */

/* The voice's mono signal over the block, at half of full scale (a hit's modes sum to 1/2), as nioh's dynamics take
 * it. Shared by every voice: the OS renders voices one after the other and every call writes what it reads. */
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

/* fract16 arithmetic (Q15, saturating; M16's product truncates): one instruction each on the Blackfin (nioh's). */
#if defined(__bfin__)
#define M16(a, b) __builtin_bfin_mult_fr1x16((fract16)(a), (fract16)(b))
#define A16(a, b) __builtin_bfin_add_fr1x16((fract16)(a), (fract16)(b))
#define S16(a, b) __builtin_bfin_sub_fr1x16((fract16)(a), (fract16)(b))
#define SHL16(a, n) __builtin_bfin_shl_fr1x16((fract16)(a), (n))
#else
static inline int32_t sat16s(int32_t x) { return x > 32767 ? 32767 : x < -32768 ? -32768 : x; }
#define M16(a, b) sat16s(((int32_t)(int16_t)(a) * (int16_t)(b)) >> 15)
#define A16(a, b) sat16s((int32_t)(int16_t)(a) + (int16_t)(b))
#define S16(a, b) sat16s((int32_t)(int16_t)(a) - (int16_t)(b))
#define SHL16(a, n) sat16s((int32_t)(int16_t)(a) << (n))
#endif

#define CLIP_K 24576   /* 0.75, Q15 */
/* The soft clip 1.5 x - 0.5 x^3 halved (x Q15, fract16; flat at +-1): x (0.75 - x^2 / 4). */
#define CLIP2(x, out) ((out) = M16((x), S16(CLIP_K, M16((x), (x)) >> 2)))

/* opz_mul_q31 out of line, for per-block maths (inline it is six instructions: it filled the slot). */
__attribute__((noinline)) static fract32 mulq(fract32 a, fract32 b) { return opz_mul_q31(a, b); }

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
COLD static uint32_t exp2q(int32_t x) { return exp2_in(x); }
COLD static uint32_t mulsat(uint32_t a, uint32_t b) { return mulsat_in(a, b); }
COLD static uint32_t mulu(uint32_t a, uint32_t b) { return mulu_in(a, b); }

/* opz_div_one_by: 2^31 / n (Newton's iterations on the reciprocal), per note or per block. */
COLD static uint32_t div1(uint32_t n)
{
    if (n <= 1) return 0x7fffffffu;
    if (n > 0x7fffffffu) return 0;
    int k = opz_norm32((int32_t)n);
    int32_t m = (int32_t)(n << k);
    fract32 h = 884257973 + (OPZ_ONE - mulq(2021161080, m));
    for (int i = 0; i < 3; i++) h = opz_add_q31(h, mulq(h, (int32_t)(0x80000000u - ((uint32_t)mulq(m, h) << 1))));
    return (uint32_t)h >> (30 - k);
}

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

/* ms -> Q8 log2 of samples; a table's log2(ms) x 10 -> the same (+ log2(44.1)). */
COLD static int32_t ms_q8(uint32_t ms) { return log2_q8(ms * 44u + ((ms * 13u) >> 7)); }
static inline int32_t lt_q8(int32_t c) { return ((c * 6554) >> 8) + 1398; }

/* A table's tenths (of an octave, a semitone) as Q8. */
static inline int32_t tenths_q8(int32_t c) { return (c * 6554) >> 8; }

/* 2^-x (x Q16 octaves) as a Q31 factor. */
COLD static fract32 fall_q31(int32_t x)
{
    uint32_t c = exp2q(-x);
    return c >= 0x10000u ? OPZ_ONE : (fract32)(c << 15);
}

/* The fall over one block of an exponential whose time is l (Q8 log2 of samples): k = TAU for a time constant (to
 * 1/e), T60 for a T60 (to -60 dB). As a factor (Q31); for a reversed hit (rev) as its octaves a block (Q12, at most
 * 15) in the low half and that fall (Q15) in the high half. */
COLD static int32_t fall_x(int32_t l, uint32_t k, int rev)
{
    uint32_t t = exp2q((18 * 256 - clampi(l, 4 * 256, 5600)) << 8);   /* 2^(18 - log2 samples), Q16 */
    int32_t x = (int32_t)(mulu(t >> 8, k) >> 8);                        /* octaves of fall, Q16 */
    if (!rev) return fall_q31(x);
    x = x > (15 << 16) ? 15 << 16 : x;
    return (int32_t)(((uint32_t)fall_q31(x) >> 16 << 16) | (uint32_t)(x >> 4));
}
static inline fract32 fall64(int32_t l, uint32_t k) { return fall_x(l, k, 0); }

/* A reversed envelope rem blocks before its strike: v 2^(-x rem) (fx: fall_x's reversed pair). */
COLD static fract32 rev_amp(fract32 v, int32_t fx, uint32_t rem)
{
    uint32_t p = (uint32_t)(fx & 0xffff) * rem;
    return p >= (31u << 12) ? 0 : mulq(v, fall_q31((int32_t)(p << 4)));
}

/* inc moved by Q8 semitones and by the host's tuning (tune6 = pitch << 6: x pitch / 1024), saturated. */
COLD static uint32_t shift_inc(uint32_t inc, int32_t semis_q8, uint32_t tune6)
{
    int32_t x = (clampi(semis_q8, -ST(96), ST(96)) * 21845) >> 10;   /* / 12, in Q16 octaves */
    return mulsat(inc, mulu(exp2q(x), tune6));
}

/* P1 in semitones: byte 0..123 -> -32..-1 (four bytes each), 124..132 -> 0 (the centre detent), 133..255 ->
 * +1..+31. */
COLD static int32_t p1_semis(uint32_t p1)
{
    int32_t b = (int32_t)((p1 >> 23) & 0xffu);
    if (b > 123) return b < 133 ? 0 : ((b - 133) >> 2) + 1;
    return ((b + 3) >> 2) - 32;
}

/* The voice's stroke (its kit, hands or page row) and body, read through pointers (the tables' generated arrays:
 * int8_t on the OP-Z, the lab's live int32_t). */
#ifdef OPZ_TWEAKS_LIVE
typedef int32_t Cell;
COLD static const Cell *key_row(uint32_t row)
{
    return &opz_table_live[row < KIT_ROWS ? OPZ_TABLE_KIT_OFFSET + row * OPZ_TABLE_KIT_COLS
                                          : OPZ_TABLE_HANDS_OFFSET + (row - KIT_ROWS) * OPZ_TABLE_KIT_COLS];
}
COLD static const Cell *obj_of(uint32_t o) { return &opz_table_live[OPZ_TABLE_OBJ_OFFSET + o * OPZ_TABLE_OBJ_COLS]; }
#else
typedef __typeof__(opz_table_KIT_[0]) Cell;
_Static_assert(sizeof(opz_table_HANDS_[0]) == sizeof(Cell) && sizeof(opz_table_OBJ_[0]) == sizeof(Cell),
               "the strokes and bodies have one cell type");
COLD static const Cell *key_row(uint32_t row)
{
    return row < KIT_ROWS ? &opz_table_KIT_[row * OPZ_TABLE_KIT_COLS]
                          : &opz_table_HANDS_[(row - KIT_ROWS) * OPZ_TABLE_KIT_COLS];
}
COLD static const Cell *obj_of(uint32_t o) { return &opz_table_OBJ_[o * OPZ_TABLE_OBJ_COLS]; }
#endif
#define KEY(k, C) ((int32_t)(k)[OPZ_COL_KIT_##C])
#define OBJ(o, C) ((int32_t)(o)[OPZ_COL_OBJ_##C])

static inline uint32_t geo_of(const Cell *o) { return (uint32_t)clampi(OBJ(o, GEO), 0, OPZ_TABLE_GEO_ROWS - 1); }

/* Mode i's interval above mode 1 in cents (the table's quarter tones), its shape's stretched by st (per mille). */
HOT int32_t mode_cents(uint32_t geo, int i, int32_t st)
{
    if (!i) return 0;
    int32_t c = opz_table_at(GEO, geo, i - 1) * 50;
    return c + ((((c * st) >> 4) * 1049) >> 16);
}

/* A tweak in 1/100 octaves as Q8 octaves; dB as Q8 octaves of gain. */
static inline int32_t oct_q8(int32_t centi) { return (centi * 655) >> 8; }
static inline int32_t db_q8(int32_t db) { return (db * 10885) >> 8; }

/* A draw in -32768..32767 from a local LCG. */
__attribute__((noinline)) static int32_t rnd16(uint32_t *r)
{
    *r = *r * 1664525u + 1013904223u;
    return (int32_t)*r >> 16;
}

/* The material from P2 (0..65535): the higher modes' damping (1/100) and the stretch (per mille). */
COLD static int32_t mat_damp(const Cell *o, int32_t m)
{
    int32_t d = OBJ(o, DAMP) * 10;
    return d + (((clampi(opz_tweak(OPZ_TWEAK_GLASS_DAMP), 0, 100) - d) * m) >> 16);
}
COLD static int32_t mat_stretch(const Cell *o, int32_t m)
{
    return OBJ(o, STRETCH) + ((clampi(opz_tweak(OPZ_TWEAK_MAT_STRETCH), 0, 300) * m) >> 16);
}

/* The strike position from the filter dial f, Q16 of a half (32768: the middle): the middle at 64 and under, the
 * voiced one at the centre, the edge tweak's at 192, the rim (1 %) at 255; straight lines between. */
COLD static int32_t position(const State *s, int32_t f)
{
    int32_t a = s->pv, b = a, x = 0;
    if (f < 32768 - DETENT) {
        a = 32768;
        x = f - 16384;
    } else if (f > 32768 + DETENT) {
        b = clampi(opz_tweak(OPZ_TWEAK_EDGE), 1, 50) * 655;
        x = f - 32768 - DETENT;
        if (f >= 49152) {
            a = b;
            b = 655;
            x = f - 49152;
        }
    }
    return clampi(a + (((b - a) * clampi(x, 0, 16383)) >> 14), 655, 32768);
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

COLD static void setup_hit(State *s, const uint32_t *params, uint32_t row, int chroma, int vel, int note, uint32_t r);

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
 * kit, -1 the hand drums, -2, +1, +2 the pages' instruments (beyond them, folded onto the last). */
__attribute__((optimize("Os"))) void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    State *s = state;
    s->start = 2;
    __asm__ volatile("" ::: "memory");
    int x = (note & 127) + 72 - OPZ_DRUM_FIRST_KEY, q = (x * 2731) >> 16;   /* x / 24 (exact up to 175) */
    int rel = x - 24 * q, page = clampi(q - 3, -2, 2);
#ifdef STRYK_FORCE_KEY
    rel = STRYK_FORCE_KEY;   /* opz cycles --define STRYK_FORCE_KEY=n: time one key's stroke */
#endif
#ifdef STRYK_FORCE_PAGE
    page = STRYK_FORCE_PAGE;
#endif
    uint32_t row = page == 0 ? (uint32_t)rel : page == -1 ? KIT_ROWS + (uint32_t)rel : 2 * KIT_ROWS + (page < 0 ? 0 : page);
    if (KEY(key_row(row), CHOKE) & 1) s_choke[s->track & 15u]++;
    s_rng = s_rng * 1664525u + 1013904223u;
    if (!params) {   /* never on an instrument (an effect's re-sent note): keep the last hit */
        s->start = 0;
        return;
    }
    setup_hit(s, params, row, page == 0 || page == -1 ? 0 : rel, velocity, note & 127, s_rng);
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
static inline fract32 level_gain(void) { return (fract32)(clampi(opz_tweak(OPZ_TWEAK_LEVEL), 0, 200) * 10737418); }

/* The cache keys: the words' top bits (a smoothed word moving less than 1/1024 changes nothing heard), the hand's (the
 * filter under 64), the mute. */
static inline uint32_t dkey_of(uint32_t p2, uint32_t dw, int32_t f, int muted)
{
    return ((p2 & 0x7fffffffu) >> 21) | (((dw & 0x7fffffffu) >> 21) << 10) |
           ((uint32_t)(f < 16384 ? (16384 - f) >> 7 : 0) << 20) | ((uint32_t)muted << 28);
}
static inline uint32_t ikey_of(uint32_t p1, uint32_t pitch) { return ((p1 >> 23) & 0xffu) | (pitch << 8); }

/* The decay dial's octaves around the natural ring (byte 64): the decay_oct tweak's less at 0, more at 128 (the
 * reversed half's own lengths come from the tempo). */
COLD static int32_t decay_oct(uint32_t dw)
{
    return (oct_q8(clampi(opz_tweak(OPZ_TWEAK_DECAY_OCT), 0, 600)) * (clampi(dial(dw), 0, HALF) - 16448)) >> 14;
}

/* Velocity's share of a bend, Q15: 0.5 .. 1. */
static inline int32_t vel_share(const State *s) { return 16384 + ((s->vel > 127 ? 127 : s->vel) * 129); }

/* The host's tuning word (pitch / 1024) as tune6 = pitch << 6, capped at 4 x. */
static inline uint32_t tune6_of(uint32_t pitch) { return (pitch > 4 * OPZ_DRUM_UNITY_PITCH ? 4 * OPZ_DRUM_UNITY_PITCH : pitch) << 6; }

/* P1's semitones (+ the page's and humanize) for P1 and the tuning (pitch): isemi and ikey; returns the change, Q8. */
COLD static int32_t new_semis(State *s, uint32_t p1, uint32_t pitch)
{
    int32_t d = ST(p1_semis(p1) + s->chroma) + s->hum_c - s->isemi;
    s->isemi = (int16_t)(s->isemi + d);
    s->ikey = ikey_of(p1, pitch);
    return d;
}

/* Mode 1's pitch (base) at P1 and the host's tuning. */
COLD static uint32_t derive_base(State *s, uint32_t p1, uint32_t pitch)
{
    new_semis(s, p1, pitch);
    return shift_inc(A4_INC, s->isemi + ST(OBJ(obj_of(s->obj), NOTE) - 69), tune6_of(pitch));
}

/* Modes i0 .. i0 + n - 1 (and with mode 0 the noise's decay and filter frequency, which runs once per sample and so
 * stops at NOISE_ONCE: ~5.9 kHz, where the filter is stable at every resonance): their pitches without the bend at
 * ibase, P2's stretch;
 * their decays for P2, the decay word, the hand (filter) and the mute: the stroke's T60, the decay dial's octaves
 * (reversed: mode 1 rings the hit's length), P2's longer ring, humanize, less damp x the mode's octaves above mode 1. */
COLD static void derive(State *s, const uint32_t *params, int i0, int n)
{
    const Cell *o = obj_of(s->obj);
    int32_t m = dial(params[OPZ_P_P2]), f = dial(params[OPZ_P_FILTER]), rev = s->flags & FL_REV;
    int32_t dec = rev ? log2_q8(s->rlen) - s->lt60 : decay_oct(params[OPZ_P_DECAY]), mute = ms_q8(
        (uint32_t)clampi(opz_tweak(OPZ_TWEAK_MUTE), 10, 500));
    if (f < 16384) dec -= (oct_q8(clampi(opz_tweak(OPZ_TWEAK_HAND), 0, 600)) * (16384 - f)) >> 14;
    int32_t base = s->lt60 + dec + s->hum_t + ((oct_q8(clampi(opz_tweak(OPZ_TWEAK_MAT_T60), 0, 400)) * m) >> 16);
    int32_t damp = mat_damp(o, m), st = mat_stretch(o, m);
    uint32_t geo = geo_of(o);
    for (int i = i0; i < i0 + n && i < s->nmodes && i < NM; i++) {
        int32_t c = mode_cents(geo, i, st);
        s->inc[i] = mulsat(s->ibase, exp2q((c * 3495) >> 6));
        int32_t l = base - ((damp * c * 140) >> 16);
        if (s->muted && l > mute) l = mute;
        s->dk[i] = fall_x(l, T60, rev);
    }
    if (i0) return;
    int32_t ln = s->lnt + dec;
    if (s->muted && ln > mute) ln = mute;
    s->nd = fall_x(ln, T60, rev);
    uint32_t cut = shift_inc(A4_INC, s->isemi + ST(KEY(key_row(s->row), N_NOTE) - 69), tune6_of(s->ikey >> 8));
    s->nf = (int16_t)clampi(s_cb->g_sine[(cut > NOISE_ONCE ? NOISE_ONCE : cut) >> 20] >> 15, 1, 32767);   /* sin */
}

/* The loop mode's and the roll keys' interval between strokes at the tempo, in frames. */
COLD static uint32_t roll_interval(void)
{
    static const uint8_t per_beat[5] = { 4, 6, 8, 12, 16 };
    uint32_t n = (uint32_t)s_bpm * per_beat[clampi(opz_tweak(OPZ_TWEAK_ROLL), 0, 4)];
    return mulu(2646000u, div1(n)) >> 15;   /* 44100 x 60 / n */
}

/* The hit's stroke (in onNoteOn): the contact time from the stroke's mallet, attack (a felt mallet, or a brush: the
 * modes and its noise swell over its length, the noise ringing on), velocity (sustain: how much) and humanize (hh);
 * each mode's response to it (the contact's spectrum), its weight and the onset; the modes' amplitudes normalized so
 * that their sum at the voiced position is 1/2, x acc (Q15: a grace stroke's). The incs must be derived. */
COLD static void strike(State *s, const uint32_t *params, int32_t hh, int32_t acc)
{
    const Cell *k = key_row(s->row);
    int32_t att = dial(params[OPZ_P_ATTACK]), vel = s->vel;
    int32_t lt = lt_q8(KEY(k, MALLET)) - 1700;   /* 1/100 ms: x 0.441 samples */
    int32_t brush = 0;
    uint32_t onset;
    if (att <= HALF || (s->flags & FL_REV)) {
        int32_t felt = ms_q8((uint32_t)clampi(opz_tweak(OPZ_TWEAK_FELT), 2, 1000)) - 6 * 256 - 164;
        if (felt > lt) lt += ((felt - lt) * clampi(att, 0, 32768)) >> 15;
    } else {
        brush = clampi(att - HALF + 1, 1, 32767);
    }
    int32_t dyn = (oct_q8(clampi(opz_tweak(OPZ_TWEAK_DYN), 0, 400)) * dial(params[OPZ_P_SUSTAIN])) >> 16;
    lt += (dyn * (100 - vel)) >> 6;
    lt = clampi(lt + hh, -4 * 256, 10 * 256 + 200);   /* 1/16 .. ~1800 samples */
    uint32_t tq4 = exp2q((lt << 8) + (4 << 16)) >> 16;   /* the contact time, Q4 samples */
    if (brush) {
        int32_t b0 = 1396, b1 = ms_q8((uint32_t)clampi(opz_tweak(OPZ_TWEAK_BRUSH), 2, 500));   /* 1 ms .. */
        int32_t lb = b0 + (((b1 - b0) * brush) >> 15);   /* its length, Q8 log2 samples */
        onset = exp2q(lb << 8) >> 16;
        s->lnt = (int16_t)(lb + 512);                     /* its noise rings to -60 dB in 4 lengths */
        s->nlv = (uint8_t)((((8192 + ((brush * 3) >> 2)) >> 8) * clampi(opz_tweak(OPZ_TWEAK_BRUSH_LVL), 0, 200) * 41) >> 12);
    } else {
        onset = (s->flags & FL_REV) || tq4 < 256 ? 0 : tq4 >> 4;
    }
    uint32_t geo = geo_of(obj_of(s->obj));
    int32_t w[NM], sum = 0;
    for (int i = 0; i < NM; i++) {
        w[i] = 0;
        if (i < s->nmodes) {
            uint32_t x = ((s->inc[i] >> 16) * tq4) >> 4;           /* cycles in the contact, Q16 */
            uint32_t y = x >> 7 > 8192 ? 8192 : x >> 7;           /* 2 x, Q8 */
            uint32_t mr = div1(65536u + y * y) >> 7;              /* 1 / (1 + (2 f T)^2), Q8 */
            w[i] = (opz_table_at(GEO, geo, NM - 1 + i) * 327 * (int32_t)(mr > 255 ? 255 : mr)) >> 8;
        }
        sum += (w[i] * pos_weight(i, s->pv)) >> 15;
    }
    uint32_t q = div1((uint32_t)(sum < 64 ? 64 : sum));
    for (int i = 0; i < NM; i++) {
        fract32 e = (fract32)mulsat((uint32_t)w[i] << 15, q);   /* w / sum / 2, Q31 */
        s->e0[i] = (uint8_t)(e >> 23);
        s->env[i] = mulq(e, acc << 16);
    }
    s->onset = (uint16_t)(onset > 0xffffu ? 0xffffu : onset);
    s->nenv = s->nlv ? OPZ_ONE : 0;
}

/* A flam's, a roll's or the loop mode's stroke (in render): the hit's mallet, acc (Q15) humanized up to 1/8 softer,
 * added to the ring, capped at 1.5 x a stroke; the noise again. */
COLD static void stroke(State *s, const uint32_t *params, int32_t acc)
{
    uint32_t r = s->seed;
    acc -= (clampi(rnd16(&r) + 32768, 0, 65535) * dial(params[OPZ_P_PORTAMENTO])) >> 19;
    s->seed = r ? r : 1;
    s->strokes++;
    for (int i = 0; i < NM; i++) {
        fract32 e = (fract32)((uint32_t)s->e0[i] << 23), cap = opz_add_q31(e, e >> 1);
        fract32 v = opz_add_q31(s->env[i], mulq(e, acc << 16));
        s->env[i] = v > cap ? (s->env[i] > cap ? s->env[i] : cap) : v;
    }
    if (s->nlv) s->nenv = OPZ_ONE;
}

/* A hit's setup, in onNoteOn (render leaves the voice alone meanwhile): the stroke and body, the humanize draws, the
 * pitches (at unity tuning: render refreshes them for another), the stroke, the decays, the flam or roll, the bend's
 * time. The per-note states start in render (begin_hit). */
COLD static void setup_hit(State *s, const uint32_t *params, uint32_t row, int chroma, int vel, int note, uint32_t r)
{
    s->row = (uint8_t)(row < ROWS ? row : 0);
    const Cell *k = key_row(s->row);
    s->obj = (uint8_t)clampi(KEY(k, OBJ), 0, OPZ_TABLE_OBJ_ROWS - 1);
    const Cell *o = obj_of(s->obj);
    s->chroma = (uint8_t)chroma;
    s->vel = (uint8_t)vel;
    s->note = (uint8_t)note;

    /* humanize (portamento): one draw per hit from onNoteOn's generator */
    int32_t h = dial(params[OPZ_P_PORTAMENTO]);
    int32_t hc = (oct_q8(clampi(opz_tweak(OPZ_TWEAK_HUMAN_C), 0, 200)) * rnd16(&r)) >> 15;   /* cents: Q8 st */
    int32_t hp = (clampi(opz_tweak(OPZ_TWEAK_HUMAN_POS), 0, 40) * 655 * rnd16(&r)) >> 15;
    int32_t hd = ((db_q8(clampi(opz_tweak(OPZ_TWEAK_HUMAN_DB), 0, 120)) * 6554 >> 16) * rnd16(&r)) >> 15;   /* / 10 */
    s->hum_c = (int16_t)((hc * h) >> 16);
    s->hum_t = (int16_t)((((38 * rnd16(&r)) >> 15) * h) >> 16);   /* ring +-0.15 octave */
    int32_t hh = (((128 * rnd16(&r)) >> 15) * h) >> 16;          /* contact time +-0.5 octave */
    s->pv = (int16_t)clampi(KEY(k, POS) * 655 + ((hp * h) >> 16), 328, 32767);
    s->seed = 0x2545f491u + 7919u * s->row;   /* the same noise at every hit of a key, but humanized */
    if (h) s->seed ^= r;
    if (!s->seed) s->seed = 1;   /* xorshift's one stuck state */

    /* level: the track's gain x the level tweak (over 2, so x 2) x the key's dB x humanize */
    uint32_t kg = exp2q((db_q8(KEY(k, LEVEL)) + hd + 256) << 8);
    s->amp = (fract32)mulsat((uint32_t)mulq(opz_track_gain(s->track), level_gain()), kg);

    /* decay's upper half: reversed, 1 .. 16 steps at the tempo */
    int32_t dw = dial(params[OPZ_P_DECAY]), ck = KEY(k, CHOKE);
#ifdef STRYK_FORCE_DECAY
    dw = STRYK_FORCE_DECAY * 257;   /* opz cycles --define STRYK_FORCE_DECAY=byte: time the regular or reversed half */
#endif
    s->rlen = 0;
    if (dw > HALF) {
        uint32_t steps = 1u + ((uint32_t)(dw - HALF - 1) >> 11);
        uint32_t len = mulsat(steps * 661500u, div1((uint32_t)clampi(s_bpm, 40, 200)) >> 4) >> 11;   /* x 15 s / bpm */
        s->rlen = (len + 32u) & ~63u;
    }
    s->nmodes = (uint8_t)clampi(OBJ(o, MODES), 1, NM);
    s->flags = (uint8_t)((ck & 2 ? FL_OPEN : 0) | (OBJ(o, N_HP) ? FL_HP : 0) | (s->rlen ? FL_REV : 0));
    int32_t f = dial(params[OPZ_P_FILTER]), nl = KEY(k, NOISE);
    if (f > 49152) nl += (clampi(opz_tweak(OPZ_TWEAK_RIM_NOISE), 0, 127) * (f - 49152)) >> 14;   /* the rim's click */
    s->nlv = (uint8_t)clampi(nl, 0, 127);
    s->wlv = (uint8_t)OBJ(o, WIRES);
    s->choke = s_choke[s->track & 15u];
    s->glide = (int16_t)((tenths_q8(KEY(k, GLIDE)) * vel_share(s)) >> 15);
    s->lt60 = (int16_t)(lt_q8(OBJ(o, T60)) + tenths_q8(KEY(k, RING)));
    s->lnt = (int16_t)lt_q8(KEY(k, N_T));

    s->muted = 0;
    s->strokes = 0;
    s->ibase = derive_base(s, params[OPZ_P_P1], OPZ_DRUM_UNITY_PITCH);
    derive(s, params, 0, NM);   /* the pitches (the strike's response needs them) and decays */
    /* the damping as opz_svf_coef's: half of 1/Q, 0.7 (Q 0.7) .. 0.031 (Q 16) */
    s->nq = (int16_t)((0x5999999a - mulq(OBJ(o, N_Q) << 24, 0x55999999)) >> 15);

    /* a flam or drag: grace strokes first, the flam tweak apart; a roll: strokes at the tempo */
    int32_t fl = s->rlen ? 0 : KEY(k, FLAM);
    s->left = (uint8_t)fl;
    s->roll = !fl ? 0 : fl > 2 ? roll_interval() : (uint32_t)clampi(opz_tweak(OPZ_TWEAK_FLAM), 5, 120) * 441u / 10u;
    strike(s, params, hh, fl && fl <= 2 ? clampi(opz_tweak(OPZ_TWEAK_GRACE), 0, 100) * 327 : 32767);
    derive(s, params, 0, 0);   /* the noise's decay again: a brush's own */
    s->dkey = dkey_of(params[OPZ_P_P2], params[OPZ_P_DECAY], f, 0);
    s->pend = 0;

    /* the bend's time: the stroke's at resonance 0, the tension_t tweak's at 255 */
    uint32_t rw = params[OPZ_P_RESONANCE];
    int32_t gt0 = lt_q8(KEY(k, GLIDE_T)), gt1 = ms_q8((uint32_t)clampi(opz_tweak(OPZ_TWEAK_TENSION_T), 1, 2000));
    s->gc = fall_x(gt0 + (((gt1 - gt0) * dial(rw)) >> 16), TAU, s->rlen != 0);
    s->gres = (uint8_t)(rw >> 23);
}

/* The hit's first block: its per-note states start here, never in onNoteOn (render may have run the voice's last
 * hit meanwhile). */
COLD static void begin_hit(State *s)
{
    s->start = 0;
    clear32(s->ph, NM);
    s->gle = OPZ_ONE;
    s->svf.low = s->svf.band = 0;
    s->pos = 0;
    s->off = 0;
    s->ending = 0;
    s->gains.started = 0;
    s->stop = s->end = 0;   /* the drum envelope held: the sound itself decides when it ends */
    s->lvl = 0x20000000;
    s->ce = s->cp = s->cl = s->dlp = 0;
    s->cg = 4096;
}

/* ---- the sample loops ---------------------------------------------------------------------------------------- */

/* One mode over the block, added into s_buf: a sine from the host's table (its top 16 bits) at an amplitude ramping
 * by da. */
HOT void mode_c(uint32_t *php, uint32_t inc, int32_t a, int32_t da)
{
    const fract32 *sn = s_cb->g_sine;
    uint32_t ph = *php;
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        s_buf[j] = opz_add_q31(s_buf[j], mul16(sn[ph >> 19] >> 16, a >> 16));
        a += da;
        ph += inc;
    }
    *php = ph;
}

#ifdef STRYK_ASM
/* The same in asm, two samples a step, software-pipelined: each sine's address is made a sample ahead (P1, P2 in
 * turn), so no load waits on a pointer just written. The phase register runs a sample ahead; the epilogue steps it
 * back. */
#define MODE_STEP(PN, PL)                                                                                            \
    "R1 = %[ph] >> 19 || R2 = W[" PL " + 2] (X) || NOP;\n\t"                                                           \
    "" PN " = R1;\n\t"                                                                                                 \
    "%[ph] = %[ph] + %[inc];\n\t"                                                                                      \
    "R2 = R2.L * %[a].H || R0 = [%[o]] || NOP;\n\t"                                                                    \
    "" PN " = %[sn] + (" PN " << 2);\n\t"                                                                              \
    "R0 = R0 + R2 (S);\n\t"
#define MODE_ASM                                                                                                     \
    "R1 = %[ph] >> 19;\n\t"                                                                                            \
    "P1 = R1;\n\t"                                                                                                     \
    "%[ph] = %[ph] + %[inc];\n\t"                                                                                      \
    "P1 = %[sn] + (P1 << 2);\n\t"                                                                                      \
    "LSETUP (1f, 2f) LC0 = %[n];\n"                                                                                    \
    "1: " MODE_STEP("P2", "P1")                                                                                        \
    "%[a] = %[a] + %[da] (NS) || [%[o]++] = R0 || NOP;\n\t"                                                            \
    MODE_STEP("P1", "P2")                                                                                              \
    "2: %[a] = %[a] + %[da] (NS) || [%[o]++] = R0 || NOP;\n\t"                                                         \
    "%[ph] = %[ph] - %[inc];\n\t"
#endif

__attribute__((noinline)) static void mode_flat(uint32_t *php, uint32_t inc, int32_t a, int32_t da)
{
#ifdef STRYK_ASM
    uint32_t ph = *php;
    fract32 *o = s_buf;
    const fract32 *sn = s_cb->g_sine;
    __asm__ volatile(MODE_ASM
                     : [ph] "+d"(ph), [a] "+d"(a), [o] "+a"(o)
                     : [inc] "d"(inc), [da] "d"(da), [sn] "a"(sn), [n] "a"(OPZ_BLOCK_FRAMES / 2)
                     : "R0", "R1", "R2", "P1", "P2", "LC0", "LT0", "LB0", "memory");
    *php = ph;
#else
    mode_c(php, inc, a, da);
#endif
}

/* A 16-bit pair: hi in the high half, lo in the low (as the asm keeps them). */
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

#ifdef STRYK_ASM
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
#ifdef STRYK_ASM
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
#ifdef STRYK_ASM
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

/* ---- the dynamics (release) and the output: nioh's (and otoh's) -----------------------------------------------
 * 0: clean. 1 .. 128: a compressor that holds the hit's peak and raises what is under it, fatter and flatter: the knob
 * sweeps its threshold under the peak from 0 to -24 dB and its ratio from 1 to 5, the make-up keeping the peak where it
 * was; its detector is the block's peak, a block late, rising in 12 ms and falling in 100 ms. Leaving it mid-hit, its
 * gain glides to 1. 129 .. 255: a drive after velocity (it drives it harder), warm then crunchy: an asymmetric soft
 * clip (even harmonics) of the signal raised up to +12 dB at 191, then the lows (under 160 Hz) taken out of the clip
 * and kept clean while the rest is raised on to +72 dB at 255, a Tube Screamer's split; make-up tables (by the raise,
 * per body) hold the loudness. nioh's tweaks' defaults, baked (6 dB an octave of gain). */

#define DYN_CLEAN 256u     /* the dynamics dial (release) up to here: clean */

/* The make-up (-dB x 2) per make-up row (the obj table's mk) by the raise (every 1.75 octaves: 10.5 dB, up to 84),
 * warm (the whole signal into the clip, its bias at 0.25) and crunchy (half the lows round it, split at 160 Hz):
 * measured as nioh's (K-weighted, velocity 100, the hit's loudest 100 ms, decay 64, each hit alone), each row the
 * middle of its bodies' curves, so that along the release dial every body's hit keeps its clean loudness within
 * 1.3 dB; the tails come out louder, as a drive's do. Interpolated in the raise, then by the square of how far into
 * the crunch half the dial is (the loudness follows the lows' share late). */
#define MK_ROWS 4
#define MK_PTS  9

static const uint8_t s_drv_mk[MK_ROWS][2][MK_PTS] = {
    { { 6, 22, 31, 34, 36, 36, 36, 36, 36 }, { 4, 17, 28, 33, 35, 36, 36, 36, 36 } },   /* kick, toms, log drums ... */
    { { 7, 23, 32, 36, 40, 42, 43, 44, 44 }, { 6, 22, 31, 36, 39, 41, 42, 42, 42 } },   /* claves, wood block, djembe */
    { { 6, 18, 23, 25, 25, 25, 26, 26, 26 }, { 4, 17, 23, 25, 25, 26, 26, 26, 26 } },   /* snare, gong, plate ... */
    { { 5, 14, 16, 17, 17, 17, 17, 17, 17 }, { 5, 14, 16, 17, 17, 17, 17, 17, 17 } },   /* bowl, marimba, kalimba */
};

typedef struct Drive {
    int32_t dial;          /* the dynamics dial these are for (0: none yet) */
    int32_t lpk;           /* the split's one-pole (xover), Q15 */
    int32_t g, sh;         /* the raise before the clip: g / 2^(15 - sh) (g Q15 < 1) */
    int32_t be, cb;        /* the clip's bias and its output at the bias (/ 2), Q15 */
    int32_t m;             /* how much of the lows goes round the clip, Q15 */
    int32_t at, c;         /* the make-up's place: in the tables (Q12 steps) and between them (the crunch, 0 .. 65535) */
} Drive;

static Drive s_drv;   /* one shared entry: tracks with other drives just recompute */
static fract32 s_drv_mkc[MK_ROWS];   /* each row's make-up at s_drv (0: not made yet) */

/* The drive at a dynamics dial dv (32897 .. 65535). */
COLD static void drive_at(int32_t dv)
{
    int32_t ts = 12, td = 72;   /* the sat and drive, dB */
    int32_t d = clampi((int32_t)((((uint32_t)dv - HALF) * 131589u) >> 16), 0, 65535);   /* x 65535 / 32639 */
    int32_t warm = d < 32768 ? d << 1 : 65535, crunch = d < 32768 ? 0 : (d - 32768) << 1;   /* 0 .. 65535 each */
    /* the raise: x1 .. sat warm, then on to drive crunchy (octaves Q11: 6 dB each); 2 x it (from half scale) */
    int32_t sq = (ts << 10) / 3, dq = (td << 10) / 3;   /* constants on the OP-Z */
    int32_t oct = ((warm * sq) >> 16) + ((crunch * (dq - sq)) >> 16);
    uint32_t x = exp2q(oct << 5);   /* 2 x 2^oct, Q15 */
    int32_t sh = clampi(16 - opz_norm32((int32_t)x), 6, 15);   /* x >> sh < 2^15; 15: past it every sample clips */
    s_drv.g = (int32_t)(x >> sh > 32767u ? 32767u : x >> sh);
    s_drv.sh = sh;
    s_drv.lpk = 738;   /* opz_onepole_coef at 160 Hz, Q15 */
    s_drv.be = clampi(oct, 0, 4096) << 1;                /* the bias: 0 .. 0.25 over the first 12 dB of raise */
    CLIP2(s_drv.be, s_drv.cb);
    s_drv.m = crunch >> 1;
    s_drv.at = clampi((oct * 18725) >> 13, 0, 16 << 12);   /* oct / 0.875 octave, Q12 */
    s_drv.c = crunch;
    s_drv.dial = dv;
    for (int i = 0; i < MK_ROWS; i++) s_drv_mkc[i] = 0;
}

/* A make-up row's gain at the drive, Q31 (<= 0 dB), made once per row and drive setting. */
COLD static fract32 drive_mk(uint32_t row)
{
    row = row < MK_ROWS ? row : 0;
    if (s_drv_mkc[row]) return s_drv_mkc[row];
    const uint8_t(*t)[MK_PTS] = s_drv_mk[row];
    int32_t i = s_drv.at >> 13, f = (s_drv.at >> 1) & 4095;   /* every two of the raise's 0.875-octave steps */
    if (i >= MK_PTS - 1) {
        i = MK_PTS - 2;
        f = 4096;
    }
    int32_t w = (t[0][i] << 12) + (t[0][i + 1] - t[0][i]) * f, c = (t[1][i] << 12) + (t[1][i + 1] - t[1][i]) * f;
    int32_t q = ((s_drv.c >> 1) * (s_drv.c >> 1)) >> 18;          /* the crunch squared, Q12: it louds late */
    int32_t db2 = w + ((((c - w) >> 4) * q) >> 8);                /* -dB x 2, Q12 */
    s_drv_mkc[row] = (fract32)(exp2q(-(((db2 >> 4) * 10885) >> 9)) << 15);
    return s_drv_mkc[row];
}

/* The compressor for a dynamics dial (257 .. 32896): its threshold (Q8 octaves under the peak), slope k (1 - 1 / ratio,
 * Q15) and make-up (Q8 octaves). Its detector rises and falls by these a block (Q15): 12 ms and 100 ms. */
#define CMP_ATT 3742    /* 32768 (1 - e^(-64 / 12 ms)) */
#define CMP_REL 32294   /* 32768 e^(-64 / 100 ms) */

typedef struct Comp {
    int32_t dial, thr, k, mk;
} Comp;

static Comp s_cmp;

/* A Q12 gain over 2^sh as Q31 (saturated below 1). */
static fract32 q12_sh(int32_t g, int32_t sh)
{
    uint32_t v = (uint32_t)g << (19 - sh);
    return v >= 0x80000000u ? OPZ_ONE : (fract32)v;
}

/* The compressor's gain (Q12, 1 .. 256) for the detector's level e under the hit's peak p (both Q15). With an attack,
 * the detector lags the fronts, which then pass at the make-up's gain: capped so the blocks' held peak l comes out at
 * most 6 dB over p (punch, not a hard clip). */
COLD static int32_t comp_gain(int32_t dv, int32_t e, int32_t p, int32_t l)
{
    int32_t tt = 24, tr = 50;   /* the threshold (dB) and ratio (x 10) at 128 */
    if (dv != s_cmp.dial) {
        int32_t a = clampi((int32_t)((((uint32_t)dv - DYN_CLEAN) * 65791u) >> 16), 0, 32767);   /* 0 .. 1, Q15 */
        int32_t rq = ((tr - 10) << 8) / 10;   /* ratio - 1, Q8 */
        int32_t c = (rq * a) >> 8;            /* (ratio - 1) a: the ratio at this dial is 1 + c */
        s_cmp.thr = -((a * ((tt * 10885) >> 8)) >> 15);                                    /* -thr a, Q8 octaves */
        s_cmp.k = (int32_t)mulsat((uint32_t)c, div1((uint32_t)(32768 + c)));              /* c / (1 + c), Q15 */
        s_cmp.mk = (-s_cmp.thr * s_cmp.k) >> 15;
        s_cmp.dial = dv;
    }
    if (p <= 0 || e <= 0) return 4096;
    int32_t lp = log2_q8((uint32_t)p), over = log2_q8((uint32_t)e) - lp - s_cmp.thr;
    int32_t g = s_cmp.mk - ((over > 0 ? over * s_cmp.k : 0) >> 15);
    if (l > 0) {
        int32_t cap = 256 + lp - log2_q8((uint32_t)l);
        g = g < cap ? g : cap;
    }
    return clampi((int32_t)(exp2q(g << 8) >> 4), 4096, 4096 << 8);
}

/* The output: s_buf (the voice at half scale; y its high half) times the gains ramping from gl to gl + 64 dgl (Q15),
 * ADDED into out twice, saturating (x 2: s_buf is at half scale). On the Blackfin, asm with the gains as one 2 x 16
 * vector (the same bits: compare the outHash with STRYK_NO_ASM). */
__attribute__((noinline)) static void out_clean(fract32 *out, int32_t gl, int32_t dgl, int32_t gr, int32_t dgr)
{
#ifdef STRYK_ASM
    uint32_t g = ((uint32_t)gr << 16) | (uint16_t)gl, dg = ((uint32_t)dgr << 16) | (uint16_t)dgl;
    __asm__ volatile(
        "I0 = %[in];\n\t"
        "I1 = %[out];\n\t"
        "I2 = %[out];\n\t"
        "P2 = 64 (X);\n\t"
        "R0 = [I0++];\n\t"
        "LSETUP (1f, 2f) LC0 = P2;\n"
        "1: R3 = (A1 = R0.H * %[g].H), R2 = (A0 = R0.H * %[g].L) || R1 = [I1++] || R0 = [I0++];\n\t"
        "R1 = R1 + R2 (S) || R4 = [I1++] || NOP;\n\t"
        "R1 = R1 + R2 (S);\n\t"
        "R4 = R4 + R3 (S) || [I2++] = R1 || NOP;\n\t"
        "R4 = R4 + R3 (S);\n"
        "2: %[g] = %[g] +|+ %[dg] (S) || [I2++] = R4 || NOP;\n\t"
        : [g] "+d"(g)
        : [in] "a"(s_buf), [out] "a"(out), [dg] "d"(dg)
        : "R0", "R1", "R2", "R3", "R4", "P2", "I0", "I1", "I2", "A0", "A1", "LC0", "LT0", "LB0", "memory");
#else
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        int32_t y = s_buf[j] >> 16;
        fract32 pl = mul16(y, gl), pr = mul16(y, gr);
        out[2 * j] = opz_add_q31(opz_add_q31(out[2 * j], pl), pl);
        out[2 * j + 1] = opz_add_q31(opz_add_q31(out[2 * j + 1], pr), pr);
        gl = clampi(gl + dgl, -32768, 32767);   /* as the saturating vector add */
        gr = clampi(gr + dgr, -32768, 32767);
    }
#endif
}

/* The dynamics run in place on s_buf before out_clean, which reads each value's high half. */

/* The compressor: s_buf raised by 2^sh (saturating; the gains carry the rest). Returns the block's peak before it
 * (|s_buf| >> 16, Q15), the detector's input. */
__attribute__((noinline)) static int32_t dyn_comp(int32_t sh)
{
#ifdef STRYK_ASM
    int32_t pk;
    __asm__ volatile(
        "I0 = %[buf];\n\t"
        "I1 = %[buf];\n\t"
        "P2 = 64 (X);\n\t"
        "%[pk] = 0;\n\t"
        "LSETUP (1f, 2f) LC0 = P2;\n"
        "1: R0 = [I0++];\n\t"
        "R1 = ABS R0;\n\t"
        "%[pk] = MAX (%[pk], R1);\n\t"
        "R0 = ASHIFT R0 BY %[sh].L (S);\n"
        "2: [I1++] = R0;\n\t"
        : [pk] "=&d"(pk)
        : [buf] "a"(s_buf), [sh] "d"(sh)
        : "R0", "R1", "P2", "I0", "I1", "LC0", "LT0", "LB0", "memory");
    return pk >> 16;
#else
    fract32 pk = 0;
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        fract32 v = s_buf[j], a = opz_abs_q31(v);
        pk = a > pk ? a : pk;
        s_buf[j] = opz_shl_q31(v, sh);
    }
    return pk >> 16;
#endif
}

/* The drive: warm (m = 0: the whole signal into the clip) or crunchy (the lows' share m round it, clean, at the
 * velocity's level va: the raise gz x 2^sh carries them too). */
__attribute__((noinline)) static void dyn_drive(int16_t *lpp, int32_t gz, int32_t va)
{
    int32_t be = s_drv.be, cb = s_drv.cb, m = s_drv.m, mva = M16(m, va), lp = *lpp, sh = s_drv.sh;
#ifdef STRYK_ASM
    /* Two samples at a time as 2 x 16 vectors (y1 | y0: the C's operations on each half), the lows' one-pole run
     * between them (its share m 0: the warm half's whole signal into the clip); s_buf read a pair ahead, its two words written through two pointers (c0 << 16, then c1 over c0:
     * out_clean reads the high halves only). */
#define V2(x) (((uint32_t)(x) << 16) | (uint16_t)(x))
    {
        /* (nioh's crunch loop: with m = 0 its warm loop's bits, without that loop's bytes) the constants a pair needs, read in the loads' free slots (I3 back to their start once a pair) */
        int32_t cst[5] = { (int32_t)(((uint32_t)m << 16) | (uint16_t)mva), (int32_t)V2(be), sh, (int32_t)V2(CLIP_K),
                           (int32_t)V2(cb) };
        uint32_t kk = ((uint32_t)gz << 16) | (uint16_t)s_drv.lpk, lv = (uint32_t)lp << 16;
        __asm__ volatile(
            "I0 = %[buf];\n\t"
            "I1 = %[buf];\n\t"
            "I2 = %[buf];\n\t"
            "I2 += 4;\n\t"
            "M2 = 8 (X);\n\t"
            "I3 = %[cst];\n\t"
            "M3 = 20 (X);\n\t"
            "P2 = 32 (X);\n\t"
            "R0 = [I0++];\n\t"
            "R1 = [I0++];\n\t"
            "R2 = PACK (R1.H, R0.H);\n\t"
            "LSETUP (1f, 2f) LC0 = P2;\n"
            "1: R3.L = R2.L - %[lv].H (S) || R5 = [I3++] || NOP;\n\t"
            "R3.L = R3.L * %[kk].L (T);\n\t"
            "%[lv].L = %[lv].H + R3.L (S);\n\t"
            "R3.L = R2.H - %[lv].L (S);\n\t"
            "R3.L = R3.L * %[kk].L (T);\n\t"
            "%[lv].H = %[lv].L + R3.L (S);\n\t"
            "R3.H = %[lv].H * R5.H, R3.L = %[lv].L * R5.H (T);\n\t"
            "R4.H = %[lv].H * R5.L, R4.L = %[lv].L * R5.L (T);\n\t"
            "R2 = R2 -|- R3 (S) || R5 = [I3++] || NOP;\n\t"
            "R2.H = R2.H * %[kk].H, R2.L = R2.L * %[kk].H (T) || R3 = [I3++] || NOP;\n\t"
            "R2 = ASHIFT R2 BY R3.L (V, S);\n\t"
            "R2 = R2 +|+ R5 (S) || R0 = [I0++] || NOP;\n\t"
            "R3.H = R2.H * R2.H, R3.L = R2.L * R2.L (T) || R5 = [I3++] || NOP;\n\t"
            "R3 = R3 >>> 2 (V) || R1 = [I0++] || NOP;\n\t"
            "R3 = R5 -|- R3 (S);\n\t"
            "R2.H = R2.H * R3.H, R2.L = R2.L * R3.L (T) || R5 = [I3++] || NOP;\n\t"
            "R2 = R2 -|- R5 (S) || I3 -= M3 || NOP;\n\t"
            "R2 = R2 +|+ R4 (S);\n\t"
            "R3 = R2 << 16 || [I2 ++ M2] = R2 || NOP;\n"
            "2: R2 = PACK (R1.H, R0.H) || [I1 ++ M2] = R3 || NOP;\n\t"
            : [lv] "+d"(lv)
            : [buf] "a"(s_buf), [kk] "d"(kk), [cst] "a"(cst)
            : "R0", "R1", "R2", "R3", "R4", "R5", "P2", "I0", "I1", "I2", "I3", "M2", "M3", "LC0", "LT0", "LB0", "memory");
        lp = (int16_t)(lv >> 16);
    }
#undef V2
#else
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        int32_t y = s_buf[j] >> 16, z, c, ml = 0;
        if (m) {
            lp = A16(lp, M16(S16(y, lp), s_drv.lpk));
            ml = M16(lp, mva);
            z = M16(S16(y, M16(lp, m)), gz);
        } else {
            z = M16(y, gz);
        }
        z = A16(SHL16(z, sh), be);
        CLIP2(z, c);
        c = A16(S16(c, cb), ml);
        s_buf[j] = (fract32)((uint32_t)c << 16);
    }
#endif
    *lpp = (int16_t)lp;
}

/* ---- render -------------------------------------------------------------------------------------------------- */

/* The strokes: a flam's or drag's grace ones, then its main one; a roll key's; the loop mode's while held (loop). */
COLD static void strokes(State *s, const uint32_t *params, int loop)
{
    if (!s->left && !loop) return;
    if (!s->roll) s->roll = roll_interval();
    if (s->pos < s->roll) return;
    int32_t fl = KEY(key_row(s->row), FLAM), acc = (s->strokes & 1) ? 26214 : 32767;   /* the hands alternate */
    uint32_t iv = roll_interval();
    if (s->left && fl <= 2) {
        if (s->left > 1) acc = clampi(opz_tweak(OPZ_TWEAK_GRACE), 0, 100) * 327;
        iv = (uint32_t)clampi(opz_tweak(OPZ_TWEAK_FLAM), 5, 120) * 441u / 10u;
    }
    if (s->left) s->left--;
    stroke(s, params, acc);
    s->roll += iv;
    if (s->roll <= s->pos) s->roll = s->pos + iv;
}

/* The knobs' caches: P1 or the tuning moved, every pitch at once (semitone steps); P2, decay or the hand moving, one
 * mode a block in turn until each has its new pitch and decay (their glide over eight blocks). */
COLD static void knobs(State *s, const uint32_t *params, uint32_t pitch, int32_t f)
{
    uint32_t p1 = params[OPZ_P_P1], p2 = params[OPZ_P_P2];
    if (s->ikey != ikey_of(p1, pitch)) {
        if ((s->ikey >> 8) != pitch) {   /* the host's tuning (rare): every pitch again at once */
            s->ibase = derive_base(s, p1, pitch);
            derive(s, params, 0, NM);
        } else {   /* P1: every pitch and the noise filter move by its semitones, then each gets its exact one in turn */
            fract32 r = (fract32)(exp2q((clampi(new_semis(s, p1, pitch), -ST(47), ST(47)) * 21845) >> 10) << 11);   /* Q27 */
            s->ibase = (uint32_t)opz_shl_q31(mulq((fract32)(s->ibase >> 1), r), 5);
            for (int i = 0; i < s->nmodes; i++)
                s->inc[i] = (uint32_t)opz_shl_q31(opz_mul_q31((fract32)(s->inc[i] >> 1), r), 5);
            s->nf = (int16_t)clampi((s->nf * (r >> 16)) >> 11, 1, NF_TOP);
        }
        s->pend = NM;
    }
    uint32_t dkey = dkey_of(p2, params[OPZ_P_DECAY], f, s->muted);
    if (s->dkey != dkey) {   /* P2 (the stretch too), decay, the hand or the mute */
        s->dkey = dkey;
        s->pend = NM;
    }
    if (!s->pend) return;
    derive(s, params, s->rr & (NM - 1), 1);
    s->pend--;
    s->rr = (uint8_t)((s->rr + 1) & (NM - 1));
}

/* The strike position (filter dial f): each mode's weight there (pg, Q15), and the loudness kept across positions,
 * the stroke's level at the voiced position (1/2 by the strike's normalization: 16384 in e0 x pg units) over its level
 * at this one (norm, for fkey). */
COLD static void place(State *s, int32_t f, int32_t *pg)
{
    int32_t p = position(s, f);
    for (int i = 0; i < NM; i++) pg[i] = pos_weight(i, p);
    if ((s->flags & FL_NORM) && s->fkey == (uint16_t)f) return;
    uint32_t sg = 0;
    for (int i = 0; i < s->nmodes; i++) sg += (uint32_t)((s->e0[i] * pg[i]) >> 8);
    s->norm = (uint16_t)(p == s->pv || !sg ? 4096 : clampi((int32_t)(mulsat(16384, div1(sg)) >> 3), 512, 65535));
    s->fkey = (uint16_t)f;
    s->flags |= FL_NORM;
}

/* The bend over the block as a factor (Q27, up to 16; 1 << 27: none), at its middle (the pitch steps once a block, its
 * phase continuous): the stroke's plus resonance's (tension), falling with its time constant (over once under a
 * cent); reversed, rising to it at the strike (rem0, rem1 blocks away). */
COLD static fract32 bend(State *s, const uint32_t *params, uint32_t rem0, uint32_t rem1)
{
    if (!s->gle) return 1 << 27;
    int rev = s->flags & FL_REV;
    uint32_t rw = params[OPZ_P_RESONANCE];
    int32_t res = dial(rw);
    if (s->gres != (uint8_t)(rw >> 23)) {
        int32_t gt0 = lt_q8(KEY(key_row(s->row), GLIDE_T));
        int32_t gt1 = ms_q8((uint32_t)clampi(opz_tweak(OPZ_TWEAK_TENSION_T), 1, 2000));
        s->gc = fall_x(gt0 + (((gt1 - gt0) * res) >> 16), TAU, rev);
        s->gres = (uint8_t)(rw >> 23);
    }
    int32_t tens = (oct_q8(clampi(opz_tweak(OPZ_TWEAK_TENSION), 0, 4800)) * res) >> 16;   /* cents: Q8 st */
    int32_t gs = clampi(s->glide + ((tens * vel_share(s)) >> 15), -ST(36), ST(36));
    fract32 gle0 = s->gle, gle1;
    if (rev) {
        gle1 = rev_amp(OPZ_ONE, s->gc, rem1);
        gle0 = rev_amp(OPZ_ONE, s->gc, rem0);
    } else {
        gle1 = mulq(gle0, s->gc);
    }
    int32_t gs0 = (gs * (gle0 >> 16)) >> 15, gs1 = (gs * (gle1 >> 16)) >> 15;
    if (!rev) {
        s->gle = gs0 > 2 || gs0 < -2 || gs1 > 2 || gs1 < -2 || (gle1 >> 16) > 2048 ? gle1 : 0;
        if (!s->gle) return 1 << 27;
    }
    int32_t gm = (gs0 + gs1) >> 1;
    return gm ? (fract32)(exp2q((gm * 21845) >> 10) << 11) : 1 << 27;
}

/* The noise over the block, into s_buf: the stroke's burst or the brush (reversed: its rise), the wires following mode
 * 1's ring (m0, m1: its amplitude at the block's ends), x the onset (o0, o1), through the stroke's filter (moved with
 * the pitch). Returns its level at the block's end. */
COLD static fract32 noise_block(State *s, fract32 quiet, fract32 m0, fract32 m1, uint32_t rem0, uint32_t rem1,
                                int32_t o0, int32_t o1)
{
    int rev = s->flags & FL_REV;
    int32_t tn = clampi(opz_tweak(OPZ_TWEAK_NOISE), 0, 200);
    fract32 n0 = 0, n1 = 0;
    if (s->nenv) {
        fract32 b0 = s->nenv, b1, nl = (fract32)(s->nlv * tn * 84544);   /* 127 at 100 %: 1/2 */
        if (rev) {
            b1 = rev_amp(b0, s->nd, rem1);
            b0 = rev_amp(b0, s->nd, rem0);
        } else {
            b1 = mulq(b0, s->nd);
            s->nenv = b1 > (quiet >> 2) ? b1 : 0;   /* over under the silence */
        }
        n0 = mulq(nl, b0);
        n1 = mulq(nl, b1);
    }
    if (s->wlv) {
        fract32 wl = (fract32)(s->wlv * tn * 84544);
        n0 = opz_add_q31(n0, opz_shl_q31(mulq(wl, m0), 3));
        n1 = opz_add_q31(n1, opz_shl_q31(mulq(wl, m1), 3));
    }
    if (o0 != 32767 || o1 != 32767) {
        n0 = (n0 >> 15) * o0;
        n1 = (n1 >> 15) * o1;
    }
    if (!(n0 | n1)) return 0;
    int32_t kq = pair16(s->nf, s->nq), ed = pair16(n0 >> 16, ((n1 >> 16) - (n0 >> 16)) >> 6);
    if (s->flags & FL_HP) noise_hp(&s->svf, &s->seed, kq, ed);
    else noise_bp(&s->svf, &s->seed, kq, ed);
    return n1;
}

/* The output, ADDED into out: velocity and the level (the drive's make-up instead of velocity: velocity drives it),
 * the drum envelope (no key tracking on drum tracks), level, pan, then the dynamics (mode 1 the compressor, 2 the
 * drive; sv the dial). The envelope keeps its exact per-sample step: coef x level + step, with coef 1.0 but in the
 * host's fade before it reuses the voice; the levels at the block's ends, x the compressor's gain (Q12, from the last
 * blocks' detector) over 2^sh. */
COLD static void output(State *s, fract32 *out, const uint32_t *params, ADSR *env, int32_t mode, int32_t sv)
{
    fract32 va = opz_velocity_q31(s->vel);
    fract32 amp = mulq(s->amp, mode == 2 ? drive_mk((uint32_t)OBJ(obj_of(s->obj), MK)) : va);
    fract32 dl, dr;
    opz_voice_gains(&s->gains, params, amp, OPZ_ONE, &dl, &dr);
    fract32 level = OPZ_ADSR_LEVEL(env), coef = OPZ_ADSR_COEF(env), step = OPZ_ADSR_STEP(env), end;
    if (coef == OPZ_ONE) {
        end = opz_add_q31(level, opz_shl_q31(step, 6));
    } else {
        end = level;
        for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) end = opz_add_q31(mulq(coef, end), step);
    }
    fract32 a0 = level, a1 = end;
    int32_t cg = 4096, sh = 0, ex = 0;
    if (mode == 1) {
        /* the cap's held peak is this block's level when higher (the modes' and noise's sum, known before the
         * output): stryk's hits swell in and their modes beat, and a block-late peak let their crests through */
        int32_t lv = s->lvl >> 16;
        cg = comp_gain(sv, s->ce, s->cp, s->cl > lv ? s->cl : lv);
    } else if (s->cg > 4160 && s->pos >= 4u * OPZ_BLOCK_FRAMES) {   /* out of the compressor mid-hit: its gain glides
                                                                      * to 1 (x 0.875 a block, ~11 ms) */
        int32_t x = s->cg - 4096;
        cg = 4096 + x - (x >> 3);
    }
    if (mode == 1 || s->cg != 4096) {
        int32_t gm = cg > s->cg ? cg : s->cg;
        while (sh < 8 && (4096 << sh) < gm) sh++;
        a0 = mulq(a0, q12_sh(s->cg, sh));
        a1 = mulq(a1, q12_sh(cg, sh));
        /* s_buf's shift (the gain's octaves, rounded up) raises the held peak at most to full scale: past it the
         * saturating shift would clip the crests; the octaves it leaves out (ex) ride on the output's gains */
        if (mode == 1)
            while (sh > 0 && (s->cl << sh) > 32767) {
                sh--;
                ex++;
            }
    }
    s->cg = cg;
    fract32 gl = s->gains.l, gr = s->gains.r, gl1 = gl + (dl << 6), gr1 = gr + (dr << 6);
    int32_t l0 = opz_shl_q31(mulq(a0, gl), ex) >> 16, r0 = opz_shl_q31(mulq(a0, gr), ex) >> 16;
    int32_t l1 = opz_shl_q31(mulq(a1, gl1), ex) >> 16, r1 = opz_shl_q31(mulq(a1, gr1), ex) >> 16;
    if (mode == 1) {
        int32_t pk = dyn_comp(sh), e = (s->ce * CMP_REL) >> 15;
        if (pk > e) e += ((pk - e) * CMP_ATT) >> 15;
        s->ce = (int16_t)e;
        e = (s->cl * 31831) >> 15;   /* the held peak: up at once, down with a 50 ms time constant */
        s->cl = (int16_t)(pk > e ? pk : e);
        if (pk > s->cp) s->cp = (int16_t)pk;
    } else {
        if (sh) dyn_comp(sh);   /* a gliding gain's octaves at 32 bits, into the drive: its 16-bit rounding not raised */
        if (mode == 2) dyn_drive(&s->dlp, mul16(s_drv.g, va >> 16) >> 16, va >> 16);
    }
    out_clean(out, l0, (l1 - l0) / 64, r0, (r1 - r0) / 64);
    OPZ_ADSR_LEVEL(env) = end;
    s->gains.l = gl1;
    s->gains.r = gr1;
}

__attribute__((optimize("Os"))) void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state,
                                            const uint32_t *params, ADSR *env)
{
    (void)pitchSlope;
    State *s = state;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
    int32_t bpm = s_cb->sequencerGetValue(OPZ_SEQ_TEMPO);   /* for onNoteOn's reversed hits and rolls */
    if (bpm >= 40 && bpm <= 200) s_bpm = bpm;
    if (s->start == 2) return;   /* onNoteOn is half done (it runs in a task, this in the interrupt): next block */
    if (s->start) begin_hit(s);
    if (s->row >= ROWS) s->row = 0;
    if (s->obj >= OPZ_TABLE_OBJ_ROWS) s->obj = 0;
    if (s->nmodes > NM) s->nmodes = NM;
    int rev = s->flags & FL_REV;

    /* the play mode (the note style byte, zones of 64: retrig, mono (the OS's voicing), gate, loop) and the key held */
    int pm = dial(params[OPZ_P_NOTE_STYLE]) >> 14;
#ifdef STRYK_FORCE_MODE
    pm = STRYK_FORCE_MODE;   /* opz cycles --define STRYK_FORCE_MODE=0..3: time a play mode */
#endif
    int held = OPZ_ADSR_GATE(env) && !s->off;
    if (pm == 2 && !held && !s->muted) s->muted = 1;   /* the gate mode: the note-off mutes the body */
    if (!rev && !s->ending) strokes(s, params, pm == 3 && held);

    /* the dynamics' mode: 0 clean, 1 the compressor, 2 the drive (set up here: its raise lowers the silence) */
    int32_t sv = dial(params[OPZ_P_RELEASE]);
#ifdef STRYK_FORCE_DYN
    sv = STRYK_FORCE_DYN * 257;   /* opz cycles --define STRYK_FORCE_DYN=byte: time the compressor or a drive */
#endif
    int32_t mode = sv <= (int32_t)DYN_CLEAN ? 0 : sv <= HALF ? 1 : 2;
    if (mode == 2 && sv != s_drv.dial) drive_at(sv);

    /* the silence tweak in dB under full scale, at s_buf's half scale and under the dynamics' raise */
    int32_t qsh = 1 + (clampi(-opz_tweak(OPZ_TWEAK_SILENCE), 48, 120) * 100 + 301) / 602;
    int32_t gsh = s->cg > 4096 ? (30 - opz_norm32(s->cg)) - 12 : 0;   /* the compressor's octaves, rounded down */
    if (mode == 2) gsh += s_drv.at > (4 << 12) ? 4 : (s_drv.at * 7) >> 15;   /* the drive's, at most 24 dB: its
                                                                            * tails don't live on raised to full */
    fract32 quiet = (fract32)(1u << clampi(31 - qsh - gsh, 0, 30));
    if (!s->ending) {
        if ((s->flags & FL_OPEN) && s->choke != s_choke[s->track & 15u])
            end_soon(s, (uint32_t)(clampi(opz_tweak(OPZ_TWEAK_CHOKE), 5, 500) * 441 + 50) / 100);
        else if (rev && s->muted)
            end_soon(s, (uint32_t)clampi(opz_tweak(OPZ_TWEAK_MUTE), 10, 500) * 44u);
        else if (rev && s->pos + FADE >= s->rlen)   /* a reversed hit fades into its strike, on the step */
            end_soon(s, s->rlen > s->pos ? s->rlen - s->pos : OPZ_BLOCK_FRAMES);
        else if ((!rev && s->lvl < quiet) || s->pos > MAX_LEN)
            end_soon(s, OPZ_BLOCK_FRAMES);
    }
    if (s->ending) s_cb->updateParametersAHD(env, s->pos, s->stop, s->stop, s->end, OPZ_ONE, 0);
    else s_cb->updateParametersAHD(env, s->pos, 0, MAX_LEN, MAX_LEN + OPZ_BLOCK_FRAMES, OPZ_ONE, OPZ_ONE);
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) {
        s->pos += OPZ_BLOCK_FRAMES;   /* a render on a half-written note-on must not replay a spent first block */
        return;
    }

    int32_t f = dial(params[OPZ_P_FILTER]), pg[NM];
    knobs(s, params, pitch, f);
    place(s, f, pg);
    /* a reversed hit's blocks to its strike, at the block's two ends */
    uint32_t rem0 = rev && s->pos < s->rlen ? (s->rlen - s->pos) >> 6 : 0, rem1 = rem0 ? rem0 - 1 : 0;
    fract32 gf = bend(s, params, rem0, rem1);

    /* the onset: a strike's contact time (or the brush's length), a ramp over the block's ends */
    int32_t o0 = 32767, o1 = 32767;
    if (s->onset && s->pos < s->onset) {
        uint32_t q = div1(s->onset);
        o0 = clampi((int32_t)mulsat(s->pos, q), 0, 32767);
        o1 = clampi((int32_t)mulsat(s->pos + OPZ_BLOCK_FRAMES, q), 0, 32767);
    }

    /* the modes: each amplitude's fall over the block (reversed: its rise), x the position's weight x norm (Q27), x
     * the onset, into s_buf */
    clear32(s_buf, OPZ_BLOCK_FRAMES);
    fract32 sum = 0, m0 = 0, m1 = 0;
    for (int i = 0; i < s->nmodes; i++) {
        fract32 e0 = s->env[i], e1;
        if (!e0) continue;
        if (rev) {
            e1 = rev_amp(e0, s->dk[i], rem1);
            e0 = opz_mul_q31(e1, (fract32)((uint32_t)s->dk[i] >> 16 << 16));   /* a block before: x its fall */
        } else {
            e1 = opz_mul_q31(e0, s->dk[i]);
            if (e1 < (quiet >> 3)) e1 = 0;   /* a mode under the silence is over: its ramp ends at 0 */
            s->env[i] = e1;
        }
        if (!i) {
            m0 = e0;
            m1 = e1;
        }
        fract32 w = (fract32)((uint32_t)pg[i] * s->norm);
        fract32 a0 = opz_shl_q31(opz_mul_q31(e0, w), 4), a1 = opz_shl_q31(opz_mul_q31(e1, w), 4);
        uint32_t inc = s->inc[i];
        if (gf != 1 << 27) inc = (uint32_t)opz_shl_q31(opz_mul_q31((fract32)(inc >> 1), gf), 5);
        if (inc > INC_MAX) continue;
        sum = opz_add_q31(sum, a1);
        if (o0 != 32767 || o1 != 32767) {
            a0 = (a0 >> 15) * o0;
            a1 = (a1 >> 15) * o1;
        }
        if (!(a0 | a1)) continue;
        mode_flat(&s->ph[i], inc, a0, (a1 - a0) >> 6);
    }
    s->lvl = opz_add_q31(sum, noise_block(s, quiet, m0, m1, rem0, rem1, o0, o1));
    output(s, out, params, env, mode, sv);
    s->pos += OPZ_BLOCK_FRAMES;
}

OPZ_EXPORTS_INSTRUMENT();
