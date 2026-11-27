/*
 * otoh — a TR-808 kit for the OP-Z's drum tracks (kick, snare, perc, sample): the 808's sixteen sounds on three
 * octave pages, laid out as nioh lays out the 909: the sounds on the white keys in the panel's order, their accented
 * hits on the black keys, a pitched 808 boom and two reversed kicks.
 *
 *   page 0   F3 BD, G3 SD, A3 LT, B3 MT, C4 HT, D4 RS, E4 CP, F4 CB, G4 CY, A4 OH, B4 CH; each black key plays the
 *            white key on its left fully accented (C#5 the clap, D#5 the closed hat); C5 the boom (an 808 kick
 *            pitched in semitones), D5 the boom reversed, E5 the BD reversed (its click on a step)
 *   page +1  the 808's switches flipped: LT, MT, HT, RS and CP play LC, MC, HC, CL and MA; the rest as on page 0
 *   page -1  the boom, chromatic: the 24 keys play it at their MIDI pitch, F1 .. E3
 *   (pages +2 and -2 fold onto +1 and -1)
 *   P1       tune: BD's pitch, SD's resonators, the toms' and congas' TUNING, the others' pitch (extras); the boom in
 *            semitones
 *   P2       the 808's TONE (BD, SD, CY); a tone on the others (extras); the boom's sweep
 *   attack   0 .. 128 a fade-in (0 .. 100 ms); 129 .. 255 the cowbell, cymbal and hats swell in reversed into their
 *            hit, the others get a noise transient (1 ms at -12 dB to the tr_len tweak at full level)
 *   decay    the 808's DECAY (BD, CY, OH: past the 808's range on to a modded long ring), SNAPPY on the snare, a decay
 *            on the others (extras); the reversed kicks' length, 1 .. 16 steps at the tempo
 *   sustain  0 the clean 808; 1 .. 128 a compressor that keeps each hit's peak; 129 .. 255 a drive, warm then crunchy
 *   release  the 808's ACCENT (AC LEVEL): how hard an accented hit triggers its voice (level and timbre)
 *
 * Velocity is the accent: up to 100 (the OP-Z's step default) a plain hit, quieter below; 100 .. 127 a growing
 * accent; the black keys a full one. The dials are absolute and track-wide, as the 808's.
 *
 * Every sound is synthesized (our own fixed-point DSP, after measurements of TR-808 models): no samples. The cymbal,
 * hats and cowbell play six square oscillators that run free between hits, as the 808's do. A BD or boom hit on a
 * track where a BD or boom is still ringing rings on: the resonator takes the new hit on its swing (its level
 * wanders, as an 808's long kick does) and the older voice glides to the new one's pitch. A closed hat chokes the open
 * hats ringing on its track.
 *
 * The drum play modes (the note style byte): retrig and mono play one-shots; gate ends each hit at its note-off;
 * loop rolls a held sound at its own length (a reversed kick on the steps) and holds a held metal sound's tail.
 *
 * Same ground rules as every engine: integers only, no division in the sample loop, P1, P2 and the green page read
 * every block, level, pan and velocity applied here (opz_voice_gains). The hot loops are Blackfin asm, each with its C
 * twin (the same bits: compare the outHash with OTOH_NO_ASM); the C renders the goldens.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_env.h"
#include "opz_tweak.h"

/* The sounds (the kit table's `sound` and `alt` columns). BOOMR, BDR: the boom and BD reversed. */
enum { BD, SD, LT, MT, HT, LC, MC, HC, RS, CL, CP, MA, CB, CY, OH, CH, BOOM, BOOMR, BDR, SOUNDS };
enum { CHOKE_NONE, CHOKE_CLOSED, CHOKE_OPEN };

_Static_assert(OPZ_TABLE_KIT_ROWS == 24, "the kit table has one row per key");

/* ---- helpers ------------------------------------------------------------------------------------------------- */

/* ---- helpers ------------------------------------------------------------------------------------------------- */

static inline int32_t clampi(int32_t x, int32_t lo, int32_t hi) { return x < lo ? lo : x > hi ? hi : x; }

/* 16 x 16 -> 32 fractional multiply, one Blackfin instruction (-1 x -1 saturates), the same bits on the host. */
#if defined(__bfin__)
static inline fract32 mul16(int32_t a, int32_t b) { return __builtin_bfin_mult_fr1x32((fract16)a, (fract16)b); }
#else
static inline fract32 mul16(int32_t a, int32_t b)
{
    int32_t p = (int32_t)(fract16)a * (fract16)b;
    return p == 0x40000000 ? INT32_MAX : p * 2;
}
#endif

/* fract16 arithmetic (Q15, saturating; M16's product truncates, MR16's rounds): one instruction each on the Blackfin. */
#if defined(__bfin__)
#define M16(a, b) __builtin_bfin_mult_fr1x16((fract16)(a), (fract16)(b))
#define MR16(a, b) __builtin_bfin_multr_fr1x16((fract16)(a), (fract16)(b))
#define A16(a, b) __builtin_bfin_add_fr1x16((fract16)(a), (fract16)(b))
#define S16(a, b) __builtin_bfin_sub_fr1x16((fract16)(a), (fract16)(b))
#define SHL16(a, n) __builtin_bfin_shl_fr1x16((fract16)(a), (n))
#else
static inline int32_t sat16(int32_t x) { return x > 32767 ? 32767 : x < -32768 ? -32768 : x; }
#define M16(a, b) sat16(((int32_t)(int16_t)(a) * (int16_t)(b)) >> 15)
#define MR16(a, b) sat16(((int32_t)(int16_t)(a) * (int16_t)(b) + 0x4000) >> 15)
#define A16(a, b) sat16((int32_t)(int16_t)(a) + (int16_t)(b))
#define S16(a, b) sat16((int32_t)(int16_t)(a) - (int16_t)(b))
#define SHL16(a, n) sat16((int32_t)(int16_t)(a) << (n))
#endif

/* Per-block arithmetic, out of line: the SDK's inline versions repeated in every model cost kilobytes. */
__attribute__((noinline)) static uint32_t mulsat(uint32_t a, uint32_t b) { return opz_mul_u32_shr16_sat(a, b); }
__attribute__((noinline)) static uint32_t exp2q(int32_t x) { return opz_exp2_q16(x); }
__attribute__((noinline)) static fract32 mulq(fract32 a, fract32 b) { return opz_mul_q31(a, b); }
__attribute__((noinline)) static fract32 recipq(int32_t m) { return opz_recip_q31(m); }
/* opz_div_one_by on recipq: the reciprocal's code once in the slot, not twice. */
__attribute__((noinline)) __attribute__((optimize("Os"))) static uint32_t div1(uint32_t n)
{
    if (n <= 1) return 0x7fffffffu;
    if (n > 0x7fffffffu) return 0;
    int k = opz_norm32((int32_t)n);
    return (uint32_t)recipq((int32_t)(n << k)) >> (30 - k);
}
__attribute__((noinline)) static fract32 onepole(uint32_t inc) { return opz_onepole_coef(inc); }
__attribute__((noinline)) static fract32 sine(uint32_t ph) { return opz_sine(ph); }

/* A dial (a parameter word) as 0 .. 65535. */
static inline int32_t dial(uint32_t p) { return opz_param_u16(p); }

/* log2(n) in Q8, n >= 1. Per block. */
__attribute__((noinline)) static int32_t log2_q8(uint32_t n)
{
    if (n < 1) n = 1;
    if (n > 0x7fffffffu) n = 0x7fffffffu;
    int k = opz_norm32((int32_t)n);
    int32_t f = (int32_t)(((n << k) - 0x40000000u) >> 14);
    int32_t c = (int32_t)(((uint32_t)f * (uint32_t)(65536 - f)) >> 16);
    return ((30 - k) << 8) + ((f + ((c * 22713) >> 16)) >> 8);
}

/* A time in 0.1 ms as Q8 log2 of samples. */
static int32_t time_q8(uint32_t dms) { return log2_q8((dms * 4516u) >> 10); }

/* Per-block factor of an exponential decay, e^-u for u = 64 / tau (samples) in Q24 (precise for the slowest): its
 * series under 0.25 (within 0.5 %), else one exp2. decay64(l): for a time constant of 2^(l / 256) samples. Per block. */
static inline __attribute__((always_inline)) fract32 decay_u_in(uint32_t u)
{
    if (u < (1u << 22)) {   /* x exact, its powers in 16 bits (they matter only where x does) */
        fract32 x = (fract32)(u << 7);
        int32_t x1 = x >> 16, x2 = M16(x1, x1), x3 = M16(x2, x1);
        return OPZ_ONE - x + ((x2 - M16(x3, 10923) + M16(M16(x2, x2), 2731)) << 15);   /* x^2 / 2 - x^3 / 6 + x^4 / 24 */
    }
    uint32_t c = exp2q(-(int32_t)opz_mul_u32_shr16(u >> 8, 94548u));   /* e^-u = 2^(-u log2 e) */
    return c >= 0x10000u ? OPZ_ONE : (fract32)(c << 15);
}

__attribute__((noinline)) __attribute__((optimize("Os"))) static fract32 decay_u(uint32_t u) { return decay_u_in(u); }

/* u = 64 / tau for a time constant of 2^(l / 256) samples, Q24. */
__attribute__((optimize("Os"))) static uint32_t decay_l2u(int32_t l) { return exp2q((14 * 256 - clampi(l, 4 * 256, 4600)) << 8); }

__attribute__((noinline)) static fract32 decay64(int32_t l) { return decay_u(decay_l2u(l)); }


/* Semitones (Q8) as a Q16 frequency factor. */
__attribute__((noinline)) static uint32_t semis_q16(int32_t st_q8) { return exp2q((clampi(st_q8, -96 * 256, 96 * 256) * 21845) >> 10); }

#define CLIP_K    24576    /* 0.75, Q15 */

/* The soft clip 1.5 x - 0.5 x^3 halved (x Q15, fract16; flat at +-1): x (0.75 - x^2 / 4). */
#define CLIP2(x, out) ((out) = M16((x), S16(CLIP_K, M16((x), (x)) >> 2)))

/* ---- shared synthesis pieces ---------------------------------------------------------------------------------- */

/* tanh(3 v) for v (Q15, -1 .. 1: x / 3, saturated at 3) in Q15, an int32: an odd polynomial in v (slope 0.993 at 0,
 * within 1.6 % of tanh, |y| <= 32752 for every v; coefficients / 16), Horner in fract16. */
#define TANHV(v, out)                                                                                                \
    do {                                                                                                             \
        fract16 tv_ = (fract16)(v), tw_ = M16(tv_, tv_), ta_ = A16(-28722, M16(10606, tw_));                         \
        ta_ = A16(29624, M16(ta_, tw_));                                                                             \
        ta_ = A16(-15574, M16(ta_, tw_));                                                                            \
        ta_ = A16(6114, M16(ta_, tw_));                                                                              \
        (out) = mul16(ta_, tv_) >> 12;                                                                               \
    } while (0)

/* 16 x 16 -> 32 integer multiply: one fractional multiply and a shift on the Blackfin (GCC makes a plain 16 x 16
 * product a 32-bit multiply), the same bits on the host (-32768 x -32768 saturates to 0x3fffffff on both). */
#if defined(__bfin__)
static inline int32_t imul(int32_t a, int32_t b) { return __builtin_bfin_mult_fr1x32((fract16)a, (fract16)b) >> 1; }
#else
static inline int32_t imul(int32_t a, int32_t b)
{
    int32_t p = (int32_t)(int16_t)a * (int16_t)b;
    return p == 0x40000000 ? 0x3fffffff : p;
}
#endif

/* sin of a Q32 phase from the host's table, Q15. */
#define SIN15(sn, ph) (((const int16_t *)(sn))[(((uint32_t)(ph) >> 18) | 1u)])   /* the Q31 entry's high half */

/* A Chamberlin state-variable filter's coefficients for a cutoff in Hz: f = 2 sin(pi fc / fs), Q15. */
__attribute__((noinline)) static int32_t svf_f(uint32_t hz) { return sine(hz * 97391u >> 1) >> 15; }

/* Hz in Q4 as a Q32 increment per sample, times a Q16 factor (the tuning). */
__attribute__((noinline)) static uint32_t hz4_inc(int32_t hz4, uint32_t k16)
{
    return mulsat((uint32_t)(hz4 < 0 ? 0 : hz4) * 6087u, k16);   /* 2^32 / 44100 / 16 */
}

/* The three-point calibration (low, centre, high) at x (0 .. 65535 across the tune dial). */
__attribute__((noinline)) static int32_t three(const int16_t *v, int32_t x)
{
    return x < 32768 ? v[0] + (((v[1] - v[0]) * x) >> 15) : v[1] + (((v[2] - v[1]) * (x - 32768)) >> 15);
}

/* ---- the voices' states -------------------------------------------------------------------------------------- */

typedef struct Kick {
    int32_t c, s;        /* the resonator: its swing x (cos, sin) of its phase, Q31 of s_buf */
    int32_t zq;          /* its last quarter-rate value (Q15) */
    fract32 gl;          /* the time glide: the ratio's excess, Q24, decaying */
    int32_t grow;        /* the swing's scale for the decay, eased in a quarter sample (Q30; 0: none) */
    uint32_t len, step;  /* the reversed kicks: the forward length (samples), the steps' */
    uint32_t stamp;      /* the sequencer's place at this voice's last block under the OS's fade */
    int16_t a0, h2, h3;  /* the swing at the hit (Q15), the harmonics over it (Q12) */
    int16_t wa, la;      /* the attack's accent (Q15); the reversed kicks' swell (Q8 log2 samples) */
    uint16_t seq, rseen; /* this hit's number on the track; the track record's count last seen */
    uint8_t stale, faded;
} Kick;


typedef struct Snare {
    int16_t ar, ai, br, bi;     /* the low and high resonators: (re, im) of their complex swing, Q13 x 2^ea (2^eb): the
                                 * trig's front swings them by 1 */
    int16_t ea, eb;             /* their exponents: each block scales a decayed swing back up */
    int16_t c[4], rho;          /* their rotation a quarter step (low re, im, high re, im), the offset's decay (Q15) */
    int16_t w[5];               /* the low's weights on its (im, re), the high's, the offset's level (Q15 of s_buf) */
    int16_t sv;                 /* the tone's offset, decaying (Q15) */
    uint16_t kp1, kp2, kacc;    /* the P1, P2 and accent (0 .. 65535) the rotations and weights were made for */
    uint32_t k16;               /* and the host's tuning */
    int32_t zq;                 /* the tone's last quarter-rate value (Q15 of s_buf) */
    int32_t ne;                 /* the noise's gain at the last block's end (Q16; x the filter's output >> 13: Q15) */
    uint32_t rng;               /* the noise generator (xorshift32) */
    int32_t u1, u2, v1, v2;     /* the noise filter's two sections: their states (as the accumulators hold them) */
} Snare;

typedef struct Tom {
    int32_t c, s;            /* the resonator (a quarter rate): its swing x (cos, sin) of its phase, Q31 of s_buf */
    fract32 y1, y2, y3, ya;  /* the toms' noise envelope: the plateau's pair, the slow tail, the attack still to come */
    int32_t g1, g2;          /* the noise's plateau and tail levels at this accent (Q15 of its scale) */
    int32_t ne;              /* its level at the block's start (Q15 of its scale) */
    uint32_t nz;             /* its generator; the congas' slap's place in the transient's table (Q23) */
    int16_t nq;              /* its last quarter-rate value (Q15 of s_buf) */
    int16_t l1, b1, l2, b2;  /* its two band-passes (Q15) */
    int16_t xt;              /* the attack's tail (Q15 of s_buf), decaying a sample by s_tom_tr */
    int16_t a0;              /* the swing the hit sets (Q15) */
    uint16_t th;             /* its phase (Q16 turns) */
    int16_t sc;              /* the attack's scale at this mark and accent (Q14) */
    int16_t se;              /* the congas' slap (P2 above noon): its level, decaying (Q15 of s_buf) */
} Tom;

/* ---- the rim shot's and claves' state (32_rs.c) ---- */

/* RS's coefficients, made when the pitch, P2 or Decay move. */
typedef struct RsK {
    uint32_t key0, key1, key2; /* P1 and Decay, the host's tuning, P2: what these are for */
    int32_t w1, w2;           /* the resonators' rotations, r e^(i th) (Q15 pairs: r cos low, r sin high) */
    int16_t b1, b2;           /* their inputs' gains, G (1 - r^2) / (2 r sin th): Q10, Q9 */
    int16_t hx, ha, hb;       /* the 541 Hz high-pass: its gain (1 + 2 r cos + r^2) / 4 x the level, 2 r cos, r^2 */
    int16_t ao;               /* the 255 Hz high-pass' e^-w (Q15) */
    int16_t kd;               /* C24's discharge a sample (Q16) */
    int16_t g1, g2, kc;       /* the resonators into Q62's base (Q17; IC20a's x 2); C120's charge a sample (Q18) */
} RsK;

/* CL's, likewise. */
typedef struct ClK {
    uint32_t key0, key1, key2; /* P1 and Decay, P2, the host's tuning: what these are for */
    uint32_t kp;              /* the pitch factor (Q16) */
    int32_t w[3];             /* the tone's and the partials' rotations */
    uint32_t tm;              /* the mute's time, samples after the hit */
    int16_t g2, g3, ia;       /* the partials' levels (Q15), the attack's step a sample */
} ClK;

typedef struct Rim {
    int32_t z[3];             /* the resonators' phasors (Q15 pairs: real low, imaginary high): RS IC21 (Q9 volts)
                               * and IC20a (Q8); CL the tone and its two wooden partials (Q15 of s_buf) */
    union {
        struct {
            RsK k;
            int32_t c, E;             /* C120's charge (Q29 volts); C24 less D63's drop (Q27 volts) */
            int32_t e, vp;            /* Q62's collector (Q10, low half); its base's last drive (Q11) */
            int32_t hh, yy, rr;       /* the 541 Hz high-pass: its last two inputs (a Q9 pair), its last and second
                                       * last outputs (Q14 of s_buf, high) with their remainders (Q28, low) */
            int32_t y1, z1;           /* the 255 Hz one's last input and output (Q10) */
            int16_t vt, x1, u1, u2;   /* the trig, its edge on C111, IC21's last two inputs (Q11 volts) */
            int16_t wm[2];            /* the base's lowest drive under C120, last two blocks (Q11) */
            int16_t eb[6];            /* the decimator's last sub-samples (2x, Q10) */
        } r;
        struct {
            ClK k;
            int16_t a, gf, gs, ga;    /* the tone's swing (Q15 of s_buf); the mute's fast and slow parts, the
                                       * attack's gain (Q15) */
        } c;
    } v;
} Rim;
/* The hand clap and the maracas (cp_block): one noise through a state-variable filter, then per path a few one-poles
 * (16-bit values) and a gain ramped between knots every 16 samples (Q31 of the path's largest gain). */
typedef struct Clap {
    int32_t gb, gr;        /* the bursts' (the maracas') and the room's gains at the last knot */
    int32_t th;            /* the thump at the last block's end, Q31 of s_buf */
    int32_t tb, tr;        /* the model clocks (Q8 samples): the bursts' tables (the maracas' swell), the room's */
    uint32_t key;          /* the P1 dial and tuning the coefficients were made for */
    int16_t lp, bp;        /* the state-variable filter (the clap's band-pass, the maracas' high-pass) */
    int16_t hl, bl;        /* after the bursts' VCA (in its block exponent's units): its high-pass (its low-pass)
                            * and low-pass; the maracas' high-pass: hl */
    int16_t r1, r2, rl;    /* the room's two low-passes and its high-pass (its low-pass) */
    int16_t f, ah, al, ar, arh;   /* the coefficients (Q15; the maracas' f: half of it) */
    int16_t e;             /* the bursts' block exponent: their gain x 2^e */
} Clap;
/* The cowbell, cymbal and hats (34_metal.c): the six squares' phases, the envelope's terms, the filters' states. */
typedef struct Metal {
    uint32_t ph[6];      /* the squares' phases (Q32): free-running, from the frame clock at the hit */
    int32_t e[5];        /* the envelope's exponential terms (Q31; what each is: per sound) */
    int32_t at;          /* the attack still to come, e^(-t / ta) (Q31; 0: none) */
    int32_t f[10];       /* 32-bit filter states (transposed direct form 2: two a biquad; per sound) */
    uint32_t t;          /* the forward time (samples): stands still while held */
    uint32_t ls, lt;     /* the reversed swell: its length (samples, whole blocks; 0: none), the tail it plays back */
    int32_t aw;          /* the accent's place on the trig (0 plain .. 32768 ACCENT 0.5 .. 65536 ACCENT 1) */
    uint32_t kp;         /* the squares' pitch factor (Q16) the next two were made for (0: none yet) */
    int32_t rk;          /* 1 / kp, x 2^24 */
    int32_t fac[3];      /* the envelope's factors a block, for the decay dial dk (per sound) */
    int16_t g[4];        /* 16-bit filter states (per sound) */
    int16_t r0, r1;      /* the BLEP residuals that fall on the next block's first sample (CB: one per square) */
    int16_t eh, el;      /* the envelopes at the block's start (Q15): the high and the low path's (CY) */
    int16_t dk;          /* the decay dial (/ 2) the factors are for (-1: none yet) */
    int16_t spare;       /* CY: the TONE dial (/ 2) its parts' levels (f[8 .. 9]) are for (-1: none yet) */
} Metal;

_Static_assert(sizeof(Metal) <= 156, "the metal voice's state must fit the State union's 156 bytes");

/* ---- the voice ----------------------------------------------------------------------------------------------- */

typedef struct State {
    OpzAhd ahd;          /* the drum envelope's landmarks; its end moves to now when the voice ends itself */
    OpzGains gains;      /* level, pan, ramped per block */
    uint32_t pos;        /* frames since the hit */
    fract32 track_gain;  /* TE's gain for this track, from init */
    fract32 vel;         /* the hit's level from its velocity (accents not included), Q31 */
    fract32 accent;      /* how accented the hit is, 0 .. 1 (Q31); the release dial scales it */
    fract32 acc;         /* this block's accent: accent x the accent dial (release), Q31: the trig's swing */
    uint32_t k16, kpitch; /* the tuning factor (Q16) and the host pitch it was made for */
    uint32_t seed;
    int16_t shift;       /* the boom page's pitch, Q8 semitones over the 808's kick */
    int16_t up;          /* the attack dial's upper half at the hit (0: none, .. 32767) */
    uint16_t tlen;       /* its transient's length (samples, from 1.45 ms in; set at its first block) */
    int16_t te, tf;      /* the transient's envelope and its factor a sample, Q15 */
    int16_t ce, cp, cl;  /* the compressor: its detector, the hit's peak and the blocks' held peak (Q15 of s_buf) */
    int16_t dlp;         /* the drive's split low-pass, Q15 */
    int32_t cg;          /* the compressor's gain at the last block's end (Q12) */
    uint8_t sound, key, track, choke, ending, start;
    uint8_t p_sound, p_key, p_vel;   /* the next hit, from onNoteOn; start is stored last */
    int8_t p_page;
    uint8_t note, p_note;   /* the hit's note and the next one's (onNoteOff names the note it ends) */
    uint8_t off;            /* onNoteOff came for this hit */
    int16_t hp;             /* the hit's block peak so far (Q15 of s_buf): the loop mode's roll restarts under -40 dB */
    int16_t fl0;            /* the level an end's fade started from (Q15; 0: none): its S-curve's start */
    int16_t rlag;           /* a reversed kick rolling in the loop mode: how late its hit starts after its step */
    uint16_t flen;          /* its length, samples */
    uint32_t fpos;          /* where it started */
    uint32_t clock, p_clock; /* s_clock at the hit (from onNoteOn): the metal's free-running squares' phases */
    union {
        Kick bd;
        Snare sd;
        Tom tom;
        Rim rs;
        Clap cp;
        Metal mt;
    } u;
} State;

_Static_assert(sizeof(State) <= OPZ_VOICE_STATE_BYTES, "the voice state must fit in OPZ_VOICE_STATE_BYTES");

static const ModuleCallbackInterface *s_cb;
static uint8_t s_choke[16];   /* per track: bumped by every closed hat; an open hat that sees it move ends */
static uint32_t s_clock;      /* frames rendered (+64 every render call): onNoteOn notes it for its hit */

/* Scratch for one render call: the voice's mono signal at half scale, shared by every voice (the OS renders voices
 * one after the other, and each call writes what it reads). */
static fract32 s_buf[OPZ_BLOCK_FRAMES];
static fract32 s_tmp[OPZ_BLOCK_FRAMES];

/* The tables made once at load; for size (they run once). */
static void tr_init(void);
static void metal_init(void);

__attribute__((optimize("Os"))) uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = 0;
    tr_init();
    metal_init();
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2; (void)mem; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->track_gain = opz_track_gain(track);
    s->track = (uint8_t)(track & 15u);
}

/* A hit: only notes what it is; render starts it on its next block (render can run while this is half done). The
 * octave pages: 0 the kit, +1 its switched sounds, -1 the boom chromatic (+-2 fold onto +-1). */
__attribute__((optimize("Os"))) void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)params;
    State *s = state;
    int rel = (note < 0 ? 0 : note > 127 ? 127 : note) - OPZ_DRUM_FIRST_KEY, page = 0;
    while (rel < 0) { rel += 24; page--; }
    while (rel >= 24) { rel -= 24; page++; }
#ifdef OTOH_FORCE_KEY
    rel = OTOH_FORCE_KEY;   /* opz cycles --define OTOH_FORCE_KEY=n: time one key's sound */
#endif
#ifdef OTOH_FORCE_PAGE
    page = OTOH_FORCE_PAGE;
#endif
    page = page < 0 ? -1 : page > 0 ? 1 : 0;
    int32_t sound = page ? opz_table(KIT, rel, ALT) : opz_table(KIT, rel, SOUND);
    sound = page < 0 ? BOOM : clampi(sound, 0, SOUNDS - 1);
    if (page >= 0 && opz_table(KIT, rel, CHOKE) == CHOKE_CLOSED) s_choke[s->track & 15u]++;
    s->p_sound = (uint8_t)sound;
    s->p_key = (uint8_t)rel;
    s->p_vel = velocity;
    s->p_page = (int8_t)page;
    s->p_note = (uint8_t)(note & 127);
    s->p_clock = s_clock;
    s->start = 1;
}

/* A note-off: the gate and loop play modes end the hit (render reads it; the gate byte says it too). Short and
 * idempotent: it only notes it, for the hit it names. */
void onNoteOff(int note, void *state)
{
    State *s = state;
    if ((note & 127) == s->note) s->off = 1;
}

/* Move the drum envelope's end to now: the host fades the voice out in `frames` and frees it. */
__attribute__((optimize("Os"))) static void end_soon(State *s, uint32_t frames)
{
    s->ahd.attack_end = s->pos;
    s->ahd.hold_end = s->pos;
    s->ahd.decay_end = s->pos + frames;
    s->ahd.coef = OPZ_ONE;
    s->ahd.shape = 0;
    s->ending = frames > OPZ_BLOCK_FRAMES ? 2 : 1;   /* 2: a choke or the gate, faded as an S-curve */
}

#define ATT_HALF 32896u   /* a dial at 128 */

/* The sequencer's place (step x 24 + tick: 0 .. 383, the 16 steps wrap), or 0x7fffffff when it doesn't play: a
 * stolen voice's last block and its next hit are within a few ticks; a voice cut by a pattern change and reused later
 * is not. */
__attribute__((noinline)) __attribute__((optimize("Os"))) static uint32_t seq_stamp(void)
{
    if (s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_PLAYING, 0)) <= 0) return 0x7fffffffu;
    return (uint32_t)s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_STEP, 0)) * 24u +
           (uint32_t)(s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TICK, 0)) & 31);
}

/* The tweak in dB (negative) as a Q31 level: a power of two, -6.02 dB each. */
static fract32 silence_level(void) { return 1 << (31 - (clampi(-opz_tweak(OPZ_TWEAK_SILENCE), 48, 120) * 100 + 301) / 602); }

/* ---- the attack's transient (its upper half, on the synthesized sounds) ----------------------------------------
 * A burst of noise band-passed around 4-5 kHz (two state-variable band-passes, then a soft clip that packs 4 dB more
 * energy under the same peak: crest 5 dB; s_tr_tab, made once, its centroid at 5.4 kHz; 512 samples, which a transient
 * at the kit's colours (up to 5 kHz, 30 ms) never comes round to),
 * read at the key's colour over that (the kit table's `transient`), from 1 ms and -12 dB (the dial just above 128) to
 * the tr_len tweak (30 ms, 40 at most: the snare's cost) and full level (255), at the key's tr_level (-12 .. +12 dB;
 * the clap +6: its own noise masks it): decaying e^(-4 n / length),
 * sharp from its first sample, added to the sound before the dynamics (velocity and the drive see it). */

#define TR_LEN 512
static int8_t s_tr_tab[TR_LEN];

__attribute__((optimize("Os"))) static void tr_init(void)
{
    uint32_t x = 0x9e3779b9u;
    int32_t l1 = 0, b1 = 0, l2 = 0, b2 = 0;
    for (int i = -256; i < TR_LEN; i++) {   /* the filters settle first */
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        int32_t v = (int32_t)x >> 20, h;
        l1 += M16(18422, b1);   /* f = 2 sin(pi 4 kHz / fs), 1 / Q = 0.7 */
        h = v - l1 - M16(22938, b1);
        b1 += M16(18422, h);
        l2 += M16(18422, b2);
        h = b1 - l2 - M16(22938, b2);
        b2 += M16(18422, h);
        if (i >= 0) {   /* x at RMS 0.45, then 1.5 x - 0.5 x^3: RMS 71 of 127 */
            int32_t c, z = clampi(b2 * 15, -32767, 32767);
            CLIP2(z, c);
            s_tr_tab[i] = (int8_t)((c * 127) >> 14);
        }
    }
}

/* The transient into s_buf (added), from the hit's second block (1.45 ms in: within every attack, and the first block
 * is a hit's costliest): up 1 .. 32767 (the dial's upper half), colour in 0.1 kHz, level in dB. Its length, level and factor are
 * made at its first block, its envelope carried in the state (Q15 of x 4: +12 dB, saturating). */
__attribute__((noinline)) static void tr_block(State *s, int32_t colour, int32_t db)
{
    uint32_t n0 = s->pos - OPZ_BLOCK_FRAMES;
    if (n0 >= s->tlen) {   /* over: no more calls (tlen 0) */
        s->tlen = 0;
        return;
    }
    if (!n0) {
        int32_t up = s->up;
        int32_t l2 = log2_q8((uint32_t)clampi(opz_tweak(OPZ_TWEAK_TR_LEN), 2, 40));
        uint32_t len = mulsat(44u, exp2q((up * l2) >> 7));    /* 44 x tr_len^up samples: 1 ms .. tr_len */
        uint32_t k = ((div1(len) >> 15) * 378197u) >> 16;    /* 4 log2(e) / len, Q16 octaves a sample */
        s->tlen = (uint16_t)(len + (len >> 1));               /* -52 dB */
        uint32_t g = exp2q((clampi(db, -12, 12) - 12) * 10885) >> 1;   /* 2^((dB - 12) / 6.02), Q15 */
        s->te = (int16_t)(((8192 + ((up * 24575) >> 15)) * g) >> 15);  /* 0.25 .. 1 x the level, Q15 of x 4 */
        s->tf = (int16_t)(exp2q(-(int32_t)k) >> 1);           /* a sample's factor, Q15 */
    }
    int32_t e = s->te, f = s->tf;
    uint32_t inc = (uint32_t)clampi(colour, 5, 80) * 38836u, ph = n0 * inc;   /* colour / 5.4 kHz, Q23: wraps */
    int32_t v = s_tr_tab[ph >> 23];
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {   /* each value read a sample ahead (the address is ready) */
        ph += inc;
        int32_t vn = s_tr_tab[ph >> 23];
        s_buf[j] = opz_add_q31(s_buf[j], opz_shl_q31(mul16(v, e), 9));
        e = M16(e, f);
        v = vn;
    }
    s->te = (int16_t)e;
    if (!e) s->tlen = 0;   /* over (its last steps fall linearly to 0): no more calls */
}


/* ---- bass drum, boom and the reversed kicks -------------------------------------------------------------------
 * The 808's kick is a bridged-T resonator rung by the trig: here a resonator (a magic circle, a (cos, sin) of its
 * phase) at a quarter rate (11.025 kHz, interpolated), which a hit sets swinging and a later hit on the same track
 * swings again (ring-on). Its pitch follows its amplitude: 49.4 Hz under a threshold, rising steeply above it (59 Hz
 * at a full accent's swing), plus a time part (the retrigger pulse: +7 .. 12 Hz, 26 ms); its damping scales with the
 * pitch (a constant Q). 2nd and 3rd harmonics follow the swing (relative to the hit's: x a / a0, x (a / a0)^2). The
 * attack (the trig's plateau and the attack step's fast half cycle, 17 ms) is a table, measured at TONE 0 and 10,
 * plain and fully accented: read bilinearly at the tone and the accent (TONE only shapes the attack; the body is
 * under its low-pass). Times: Q8 log2 of samples; levels: Q15 of s_buf unless noted. */

#include "otoh_bd_tables.h"

#define BD_RATIO_ONE 16384      /* s_bd_ratio's 1 (49.4 Hz) */
#define BD_F_Q8      12646      /* 49.4 Hz, Q8 */
#define BD_TAUG      2032109194 /* the time glide's factor a block (26.3 ms) */
#define BD_SPIKE     20         /* the reversed kicks: the plateau's front lands on a step */

/* Per accent (plain, ACCENT 0.5, ACCENT 1): the swing (Q15 of s_buf) and phase (Q32) the hit sets the resonator to,
 * the time glide (ratio excess, Q24), the harmonics at the hit's start (Q15, 2nd at 1.4 rad, 3rd at 0). */
static const int32_t s_bd_acc[3][5] = {
    { 5054, (int32_t)3266758452u, 3955891, 4122, -2159 },
    { 8135, (int32_t)2912671639u, 3346613, 5521, -2592 },
    { 11436, (int32_t)2792364151u, 2493149, 6190, -2543 },
};
/* The reversed kicks' closed form (the glide as an exponential): per accent, the end frequency (Q32 a sample), the
 * glide's phase (turns, Q16) and time constant (Q8 log2 samples), the swing and phase. */
static const int32_t s_bd_rev[3][5] = {
    { 4799066, 37475, 2630, 4637, (int32_t)3041181911u },
    { 4767901, 56389, 2856, 7504, (int32_t)2894898942u },
    { 4700311, 87243, 3042, 10576, (int32_t)2838846589u },
};
/* DECAY at its 0, 2.5, 5, 7.5 and 10 marks: the time constant (Q8 log2 samples) and the swing's scale (Q12). */
static const int16_t s_bd_tau[5] = { 2377, 2784, 3170, 3447, 3606 };
static const int16_t s_bd_arel[5] = { 7094, 4690, 4096, 3826, 3690 };
/* TONE at its marks: the attack's place between its tone 0 and tone 10 tables (Q15). */
static const int16_t s_bd_tone[5] = { 0, 7864, 25559, 29491, 32767 };

/* Per track: the newest BD or boom hit (its number), its resonator's coefficient, bumped every block it renders: an
 * older voice still ringing there follows it (ring-on across voices; the same key rings on in its own voice). */
typedef struct BdRec {
    uint16_t seq, cnt;
    int32_t fq;
} BdRec;
static BdRec s_bdrec[16];

/* A value of a five-mark table at a dial d (0 .. 65535). */
__attribute__((noinline)) static int32_t marks5(const int16_t *t, int32_t d)
{
    int32_t u = clampi(d, 0, 65535) >> 2, i = u >> 12;
    return i >= 4 ? t[4] : t[i] + (((t[i + 1] - t[i]) * (u & 4095)) >> 12);
}

/* A three-point accent row's column at acc (Q31, 0 .. 1): plain .. ACCENT 0.5 .. ACCENT 1. Per hit. */
__attribute__((noinline)) static int32_t acc3(const int32_t (*t)[5], int col, fract32 acc)
{
    int32_t a = clampi(acc >> 15, 0, 65535), i = a >= 32768 ? 1 : 0, f = (a - (i << 15)) << 16;   /* Q31 in the half */
    return t[i][col] + opz_mul_q31(t[i + 1][col] - t[i][col], f);
}

/* sqrt(c^2 + s^2), the resonator's swing (Q31 of s_buf), per block. */
__attribute__((noinline)) static int32_t bd_amp(int32_t c, int32_t s)
{
    int32_t c16 = c >> 16, s16 = s >> 16;
    uint32_t e = (uint32_t)(imul(c16, c16) + imul(s16, s16));   /* Q30 */
    if (!e) return 0;
    return (int32_t)(exp2q((log2_q8(e) - 30 * 256) << 7) << 15);   /* 2^(log2(e) / 2), Q31 */
}

/* The resonator's coefficient for f (Hz, Q8): 2 sin(pi f / 11025), Q31. */
__attribute__((noinline)) static int32_t bd_fq(int32_t f8)
{
    int32_t x = clampi(f8, 0, 1 << 17) * 2390;   /* pi f / 11025, Q31 */
    int32_t x3 = opz_mul_q31(opz_mul_q31(x, x), x);
    return (x << 1) - opz_mul_q31(x3, 715827883);   /* 2 x - x^3 / 3 */
}

/* The ring's tracking ratio at swing a (Q31 of s_buf): s_bd_ratio, Q14. */
__attribute__((noinline)) static int32_t bd_ratio(int32_t a)
{
    int32_t u = a >> 15, i = u >> 10;   /* a x 64, Q10 */
    if (i >= 64) return s_bd_ratio[64];
    return s_bd_ratio[i] + (((s_bd_ratio[i + 1] - s_bd_ratio[i]) * (u & 1023)) >> 10);
}

/* The time constant (Q8 log2 samples) the decay dial sets: the 808's range over 0 .. 80 % of it (BD) or 0 .. noon
 * (boom), then beyond to 1.5 s (1.8 s). */
static int32_t bd_tau(int32_t dd, int boom)
{
    if (boom) return dd <= 32768 ? marks5(s_bd_tau, dd << 1) : s_bd_tau[4] + (((dd - 32768) * (4167 - 3606)) >> 15);
    if (dd <= 52428) return marks5(s_bd_tau, (dd * 5) >> 2);
    return s_bd_tau[4] + (((dd - 52428) * 2465) >> 16);   /* x (4099 - 3606) / 13107 */
}

/* The swing's scale at the decay dial (Q12): the 808's at its marks, 1 past them. */
static int32_t bd_arel(int32_t dd, int boom)
{
    return marks5(s_bd_arel, boom ? dd << 1 : (dd * 5) >> 2);
}

/* The kick's value (Q15) from its resonator's sin s16 and squares (Q15): the fundamental, then a^2 sin(2 th + 1.4) x h2
 * and a^3 sin(3 th) x h3 (Q12). */
#define BD_VAL(s16, cc, ss, cs, h2, h3)                                                                              \
    clampi((s16) + (((((cs) * 11142 + ((cc) - (ss)) * 32276) >> 15) * (h2)) >> 12) +                                 \
               (((((s16) * ((3 * (cc) - (ss)) >> 2)) >> 13) * (h3)) >> 12), -32767, 32767)

/* The value of the resonator's state now (Q15). */
__attribute__((noinline)) static int32_t bd_val(const Kick *b)
{
    int32_t c16 = b->c >> 16, s16 = b->s >> 16;
    int32_t cc = imul(c16, c16) >> 15, ss = imul(s16, s16) >> 15, cs = imul(c16, s16) >> 15;
    return BD_VAL(s16, cc, ss, cs, b->h2, b->h3);
}

/* The sequencer's place now within 3 ticks after `old` (the 16 steps wrap; both stopped also counts). */
static int stamp_near(uint32_t old)
{
    uint32_t now = seq_stamp();
    if (now == old) return 1;
    if (now >= 384u || old >= 384u) return 0;
    int32_t d = (int32_t)(now - old);
    return (d < 0 ? d + 384 : d) <= 3;
}

/* A hit: the resonator swung (on top of its ring, when this voice was cut ringing by its own retrigger: the OS's
 * steal), the time glide, the harmonics for its swing; the reversed kicks' length. prev: the sound the voice played. */
__attribute__((noinline)) __attribute__((optimize("Os"))) static void bd_start(State *s, const uint32_t *params, int roll, uint32_t prev)
{
    Kick *b = &s->u.bd;
    int ring = (prev == BD || prev == BOOM) && b->faded && (s->sound == BD || s->sound == BOOM) && stamp_near(b->stamp);
    if (!ring) {
        b->c = b->s = 0;
        b->zq = 0;
    }
    b->faded = 0;
    b->stale = 0;
    fract32 acc = s->acc;
    int32_t dd = dial(params[OPZ_P_DECAY]);
    if (s->sound >= BOOMR) {
        int32_t bpm = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TEMPO, 0));
        if (bpm < 40 || bpm > 200) bpm = 120;
        uint32_t steps = 1u + ((uint32_t)dd >> 12);
        b->step = mulsat(steps * 661500u, div1((uint32_t)bpm) >> 4) >> 11;   /* steps x 15 s / bpm */
        if (!roll) s->rlag = 0;
        b->len = b->step + BD_SPIKE - (uint32_t)clampi(s->rlag, 0, 255);
#ifdef OTOH_FORCE_REVLEN
        b->len = OTOH_FORCE_REVLEN;   /* opz cycles --define OTOH_FORCE_REVLEN=samples: time a reversed kick's click */
#endif
        /* the swell: 36 dB over the length, len / (36 ln(10) / 20); 4620 is log2_q8(36 x 7545) */
        b->la = (int16_t)(log2_q8(b->len) + 16 * 256 - 4620);
        b->a0 = acc3(s_bd_rev, 3, acc);
    } else {
        int32_t a = acc3(s_bd_acc, 0, acc), ar = bd_arel(dd, s->sound == BOOM);
        /* the decay's swing scale, a factor a quarter sample over the first 3 blocks (as a step it would click) */
        int32_t lg = ((log2_q8((uint32_t)ar) - 12 * 256) << 8) * 1365 >> 16;   /* log2(ar) / 48, Q16 */
        b->grow = ar == 4096 ? 0 : (int32_t)(exp2q(lg) << 14);
        uint32_t th = (uint32_t)acc3(s_bd_acc, 1, acc);
        b->c += mul16(a, sine(th + 0x40000000u) >> 16);
        b->s += mul16(a, sine(th) >> 16);
        b->gl = acc3(s_bd_acc, 2, acc);
        b->seq = ++s_bdrec[s->track & 15u].seq;
        b->a0 = bd_amp(b->c, b->s) >> 16;
    }
    int32_t a0 = clampi(b->a0, 512, 32767);
    uint32_t r = div1((uint32_t)a0);   /* 2^31 / a0 (a0 Q15) */
    b->h2 = (int16_t)clampi((int32_t)(mulsat((uint32_t)acc3(s_bd_acc, 3, acc), r) >> 3), 0, 32767);   /* Q12 */
    b->h3 = (int16_t)-clampi((int32_t)(mulsat(mulsat((uint32_t)-acc3(s_bd_acc, 4, acc), r), r) >> 3), 0, 32767);
    b->wa = (int16_t)clampi(acc >> 16, 0, 32767);
    if (s->sound < BOOMR) b->zq = bd_val(b);   /* the ring starts from where the swing put it (the attack table
                                                * takes it to the trig's front) */
}

/* The resonator's coefficient for an increment (Q32 a sample) at the quarter rate: 2 sin(4 pi inc / 2^32), Q31. */
__attribute__((noinline)) static int32_t bd_fq_inc(uint32_t inc)
{
    int32_t x = (int32_t)(inc * 6u + mulsat(inc, 18559u));   /* 2 pi inc: (4 pi inc / 2^32) in Q31 */
    int32_t x3 = opz_mul_q31(opz_mul_q31(x, x), x);
    return (x << 1) - opz_mul_q31(x3, 715827883);
}

/* The resonator's 16 quarter-rate steps into s_buf (Q15 values << 16, interpolated from zq), its swing x r4 (Q30) a
 * step: the harmonics from its state (h2 Q12 at 1.4 rad, h3 Q12). On the Blackfin, asm (the same bits: OTOH_NO_ASM):
 * the four products as GCC's opz_mul_q31 (32 x 32), the squares as (T) halves (imul's saturation included), cs and
 * cc - ss through one dual multiply-accumulate, 3 cc - ss through another, 32-bit products only where a factor can
 * pass 16 bits (past a full swing); the constants and the step's previous value in a block read in free slots. */
__attribute__((noinline)) static void bd_ring(Kick *b, int32_t fq, int32_t r4)
{
    int32_t c = b->c, sn = b->s, h2 = b->h2, h3 = b->h3, prev = b->zq;
#if defined(__bfin__) && !defined(OTOH_NO_ASM)
    /* K (32276 | 11142), h2, h3, C3 (-1 | 3), 32767, -32767, prev */
    int32_t cst[7] = { (int32_t)0x7e142b86, h2, h3, (int32_t)0xffff0003, 32767, -32767, prev };
    fract32 *o = s_buf;
    __asm__ volatile(
        "LSETUP (1f, 2f) LC0 = %[n];\n"
        /* sn += fq c; c -= fq sn; c = c r4 << 1; sn = sn r4 << 1 */
        "1: A1 = %[fq].L * %[c].L (FU);\n\t"
        "A1 = A1 >> 16;\n\t"
        "A1 += %[fq].H * %[c].L (M), A0 = %[fq].H * %[c].H;\n\t"
        "A1 += %[c].H * %[fq].L (M);\n\t"
        "A1 = A1 >>> 15;\n\t"
        "R0 = (A0 += A1);\n\t"
        "%[s] = %[s] + R0;\n\t"
        "A1 = %[fq].L * %[s].L (FU);\n\t"
        "A1 = A1 >> 16;\n\t"
        "A1 += %[fq].H * %[s].L (M), A0 = %[fq].H * %[s].H;\n\t"
        "A1 += %[s].H * %[fq].L (M);\n\t"
        "A1 = A1 >>> 15;\n\t"
        "R0 = (A0 += A1);\n\t"
        "%[c] = %[c] - R0;\n\t"
        "A1 = %[c].L * %[r4].L (FU);\n\t"
        "A1 = A1 >> 16;\n\t"
        "A1 += %[c].H * %[r4].L (M), A0 = %[c].H * %[r4].H;\n\t"
        "A1 += %[r4].H * %[c].L (M);\n\t"
        "A1 = A1 >>> 15;\n\t"
        "%[c] = (A0 += A1);\n\t"
        "%[c] <<= 1;\n\t"
        "A1 = %[s].L * %[r4].L (FU);\n\t"
        "A1 = A1 >> 16;\n\t"
        "A1 += %[s].H * %[r4].L (M), A0 = %[s].H * %[r4].H;\n\t"
        "A1 += %[r4].H * %[s].L (M);\n\t"
        "A1 = A1 >>> 15;\n\t"
        "%[s] = (A0 += A1);\n\t"
        "%[s] <<= 1;\n\t"
        /* X = s16 | c16; Q = ss | cc; Y = cc - ss | cs; T1 = cs 11142 + (cc - ss) 32276 */
        "R0 = PACK (%[s].H, %[c].H);\n\t"
        "R2.H = R0.H * R0.H, R2.L = R0.L * R0.L (T) || R3 = [%[k]] || NOP;\n\t"
        "R1.H = R2.L - R2.H (NS);\n\t"
        "R1.L = R0.L * R0.H (T);\n\t"
        "A0 = R1.L * R3.L, A1 = R1.H * R3.H (IS) || R3 = [%[k] + 12] || NOP;\n\t"
        "R1 = (A0 += A1);\n\t"
        /* 3 cc - ss */
        "A0 = R2.L * R3.L, A1 = R2.H * R3.H (IS) || R3 = [%[k] + 4] || NOP;\n\t"
        "R2 = (A0 += A1);\n\t"
        "R1 = R1 >>> 15;\n\t"
        "R1 *= R3;\n\t"
        "R2 = R2 >>> 2;\n\t"
        "R2 = R2.L * R0.H (IS) || R3 = [%[k] + 8] || NOP;\n\t"
        "R2 = R2 >>> 13;\n\t"
        "R2 *= R3;\n\t"
        "R1 = R1 >>> 12;\n\t"
        "R2 = R2 >>> 12;\n\t"
        "R1 = R1 + R2 (NS);\n\t"
        "R0 = R0 >>> 16;\n\t"
        "R1 = R1 + R0 (NS) || R2 = [%[k] + 16] || NOP;\n\t"
        "R1 = MIN (R1, R2) || R3 = [%[k] + 20] || NOP;\n\t"
        "R1 = MAX (R1, R3) || R0 = [%[k] + 24] || NOP;\n\t"
        /* v in R1, prev in R0: the four outputs */
        "R2 = R1 - R0 (NS) || [%[k] + 24] = R1 || NOP;\n\t"
        "R2 = R2 >>> 2;\n\t"
        "R2 = R2 << 16;\n\t"
        "R0 = R0 << 16;\n\t"
        "R0 = R0 + R2 (NS);\n\t"
        "R3 = R0 + R2 (NS) || [%[o]++] = R0 || NOP;\n\t"
        "R1 = R1 << 16 || [%[o]++] = R3 || NOP;\n\t"
        "R2 = R1 - R2 (NS);\n\t"
        "[%[o]++] = R2;\n"
        "2: [%[o]++] = R1;\n\t"
        : [c] "+d"(c), [s] "+d"(sn), [o] "+a"(o)
        : [fq] "d"(fq), [r4] "d"(r4), [k] "a"(cst), [n] "a"(16)
        : "R0", "R1", "R2", "R3", "A0", "A1", "LC0", "LT0", "LB0", "memory");
    b->c = c;
    b->s = sn;
    b->zq = cst[6];
#else
    fract32 *o = s_buf;
    for (int k = 0; k < 16; k++) {
        sn += opz_mul_q31(fq, c);
        c -= opz_mul_q31(fq, sn);
        c = opz_mul_q31(c, r4) << 1;   /* r4: Q30 */
        sn = opz_mul_q31(sn, r4) << 1;
        int32_t c16 = c >> 16, s16 = sn >> 16;
        int32_t cc = imul(c16, c16) >> 15, ss = imul(s16, s16) >> 15, cs = imul(c16, s16) >> 15;   /* Q15 of a^2 */
        int32_t v = BD_VAL(s16, cc, ss, cs, h2, h3);
        int32_t dv = (v - prev) >> 2;
        o[0] = (prev + dv) << 16;
        o[1] = (prev + 2 * dv) << 16;
        o[2] = (v - dv) << 16;
        o[3] = v << 16;
        o += 4;
        prev = v;
    }
    b->c = c;
    b->s = sn;
    b->zq = prev;
#endif
}

/* The attack tables added into s_buf for the samples n0 .. n0 + 63 (only those in 0 .. the table's end), read at the
 * pitch kp (Q16: the table's samples a sample), tone wt and accent wa (Q15): TONE 10's tables, plain and accented,
 * and TONE 0's difference over their first 7 ms. On the Blackfin, asm (the same bits: compare the outHash with
 * OTOH_NO_ASM): a sample's pair of tables in one load, both products in one dual multiply-accumulate, the next
 * sample's loads and products under the current one's sum (the tables' padding rows take the reads ahead). The mixes
 * fit 16 bits and their steps 15 (|m| <= 26344, |dm| <= 6979 at every tone and accent): no saturation in the asm. */

/* The tables' mix for table samples i .. i + n - 1 (n >= 1) into m (Q15): both accents (w[0], w[1]), and TONE 0's
 * difference (w[2], w[3]) in its span. */
static void bd_mix(int16_t *m, int32_t i, int32_t n, const int32_t *w)
{
    int32_t nd = BD_ND - i;
    if (nd > n) nd = n;
    if (nd < 0) nd = 0;
#if defined(__bfin__) && !defined(OTOH_NO_ASM)
    uint32_t wa = ((uint32_t)w[1] << 16) | (uint16_t)w[0], wd = ((uint32_t)w[3] << 16) | (uint16_t)w[2];
    __asm__ volatile(
        "I0 = %[t];\n\t"
        "I1 = %[d];\n\t"
        "I2 = %[m];\n\t"
        "MNOP || R0 = [I0++] || R1 = [I1++];\n\t"
        "A0 = R0.L * %[wa].L, A1 = R0.H * %[wa].H || R0 = [I0++] || NOP;\n\t"
        "CC = %[nd] == 0;\n\t"
        "IF CC JUMP 3f;\n\t"
        "LSETUP (1f, 2f) LC0 = %[nd];\n"
        "1: A0 += R1.L * %[wd].L, A1 += R1.H * %[wd].H || R1 = [I1++] || NOP;\n\t"
        "R2 = (A0 += A1);\n"
        "2: A0 = R0.L * %[wa].L, A1 = R0.H * %[wa].H || R0 = [I0++] || W[I2++] = R2.H;\n"
        "3: CC = %[nn] == 0;\n\t"
        "IF CC JUMP 6f;\n\t"
        "LSETUP (4f, 5f) LC0 = %[nn];\n"
        "4: R2 = (A0 += A1);\n"
        "5: A0 = R0.L * %[wa].L, A1 = R0.H * %[wa].H || R0 = [I0++] || W[I2++] = R2.H;\n"
        "6:\n\t"
        :
        : [t] "a"(s_bd_att[i]), [d] "a"(s_bd_atd[nd ? i : 0]), [m] "a"(m), [nd] "a"(nd), [nn] "a"(n - nd),
          [wa] "d"(wa), [wd] "d"(wd)
        : "R0", "R1", "R2", "I0", "I1", "I2", "A0", "A1", "CC", "LC0", "LT0", "LB0", "memory");
#else
    const int16_t *t = s_bd_att[i];
    int32_t k = 0;
    if (nd > 0) {
        const int16_t *d = s_bd_atd[i];
        for (; k < nd; k++, t += 2, d += 2)
            m[k] = (int16_t)((imul(t[0], w[0]) + imul(t[1], w[1]) + imul(d[0], w[2]) + imul(d[1], w[3])) >> 15);
    }
    for (; k < n; k++, t += 2) m[k] = (int16_t)((imul(t[0], w[0]) + imul(t[1], w[1])) >> 15);
#endif
}

/* The same mix added into o (n >= 1 samples, at the table's own pitch). */
static void bd_mixadd(fract32 *o, int32_t i, int32_t n, const int32_t *w)
{
#if defined(__bfin__) && !defined(OTOH_NO_ASM)
    int32_t nd = BD_ND - i;
    if (nd > n) nd = n;
    if (nd < 0) nd = 0;
    uint32_t wa = ((uint32_t)w[1] << 16) | (uint16_t)w[0], wd = ((uint32_t)w[3] << 16) | (uint16_t)w[2];
    __asm__ volatile(
        "I0 = %[t];\n\t"
        "I1 = %[d];\n\t"
        "I2 = %[o];\n\t"
        "I3 = %[o];\n\t"
        "R4 = 0;\n\t"
        "MNOP || R0 = [I0++] || R1 = [I1++];\n\t"
        "A0 = R0.L * %[wa].L, A1 = R0.H * %[wa].H || R0 = [I0++] || NOP;\n\t"
        "CC = %[nd] == 0;\n\t"
        "IF CC JUMP 3f;\n\t"
        "LSETUP (1f, 2f) LC0 = %[nd];\n"
        "1: A0 += R1.L * %[wd].L, A1 += R1.H * %[wd].H || R1 = [I1++] || R3 = [I3++];\n\t"
        "R2 = (A0 += A1);\n\t"
        "R2 = PACK (R2.H, R4.L);\n\t"
        "R3 = R3 + R2 (S);\n"
        "2: A0 = R0.L * %[wa].L, A1 = R0.H * %[wa].H || R0 = [I0++] || [I2++] = R3;\n"
        "3: CC = %[nn] == 0;\n\t"
        "IF CC JUMP 6f;\n\t"
        "LSETUP (4f, 5f) LC0 = %[nn];\n"
        "4: R2 = (A0 += A1) || R3 = [I3++] || NOP;\n\t"
        "R2 = PACK (R2.H, R4.L);\n\t"
        "R3 = R3 + R2 (S);\n"
        "5: A0 = R0.L * %[wa].L, A1 = R0.H * %[wa].H || R0 = [I0++] || [I2++] = R3;\n"
        "6:\n\t"
        :
        : [t] "a"(s_bd_att[i]), [d] "a"(s_bd_atd[nd ? i : 0]), [o] "a"(o), [nd] "a"(nd), [nn] "a"(n - nd),
          [wa] "d"(wa), [wd] "d"(wd)
        : "R0", "R1", "R2", "R3", "R4", "I0", "I1", "I2", "I3", "A0", "A1", "CC", "LC0", "LT0", "LB0", "memory");
#else
    int16_t m[OPZ_BLOCK_FRAMES];
    bd_mix(m, i, n, w);
    for (int k = 0; k < n; k++) o[k] = opz_add_q31(o[k], m[k] << 16);
#endif
}

__attribute__((noinline)) static void bd_attack(int32_t n0, uint32_t kp, int32_t wt, int32_t wa)
{
    int32_t w[4] = { 32767 - wa, wa, imul(32767 - wt, 32767 - wa) >> 15, imul(32767 - wt, wa) >> 15 };
    int16_t m[2 * OPZ_BLOCK_FRAMES + 4];
    int j = n0 < 0 ? -n0 : 0;
    if (j >= OPZ_BLOCK_FRAMES) return;
    if (kp > 131072u) kp = 131072u;   /* the attack at twice its speed at most: m's span */
    uint32_t q = (uint32_t)(n0 + j) * kp;   /* Q16 */
    int32_t i0 = (int32_t)(q >> 16);
    if (i0 >= BD_NT - 1) return;
    if (kp == 65536u) {   /* at the 808's pitch: no interpolation */
        int32_t n = BD_NT - i0 < OPZ_BLOCK_FRAMES - j ? BD_NT - i0 : OPZ_BLOCK_FRAMES - j;
        bd_mixadd(s_buf + j, i0, n, w);
        return;
    }
    /* off it: the span the block reads (kp <= 2: 129 samples at most), then read linearly */
    int32_t n = (int32_t)(((uint32_t)(OPZ_BLOCK_FRAMES - 1 - j) * kp + (q & 0xffffu)) >> 16) + 2;
    int whole = n <= BD_NT - i0;   /* every sample of the block reads the tables */
    if (!whole) n = BD_NT - i0;
    bd_mix(m, i0, n, w);
    q &= 0xffffu;
#if defined(__bfin__) && !defined(OTOH_NO_ASM)
    if (whole) {
        /* a sample: its pair m[i] | m[i + 1] (read the sample before), their step x the fraction (T: the C's floor),
         * on m[i], into the high half (R2's low half stays 0); the next pair's address under it. m[] holds the reads
         * ahead (m[n], m[n + 1]: n + 2 <= 131) */
        __asm__ volatile(
            "R1 = W[%[m]] (X);\n\t"
            "R0 = W[%[m] + 2] (X);\n\t"
            "R1 = PACK (R0.L, R1.L);\n\t"
            "R3.L = %[q].L >> 1;\n\t"
            "R2 = 0;\n\t"
            "I0 = %[o];\n\t"
            "I1 = %[o];\n\t"
            "LSETUP (1f, 2f) LC0 = %[cnt];\n"
            "1: %[q] = %[q] + %[kp] (NS);\n\t"
            "R0 = %[q] >> 16;\n\t"
            "P1 = R0;\n\t"
            "P1 = %[m] + (P1 << 1);\n\t"
            "R0.L = R1.H - R1.L (NS) || R4 = [I0++] || NOP;\n\t"
            "R2.H = R0.L * R3.L (T);\n\t"
            "R2.H = R2.H + R1.L (NS);\n\t"
            "R3.L = %[q].L >> 1 || R1 = W[P1] (X) || NOP;\n\t"
            "R4 = R4 + R2 (S) || R0 = W[P1 + 2] (X) || NOP;\n"
            "2: R1 = PACK (R0.L, R1.L) || [I1++] = R4 || NOP;\n\t"
            : [q] "+d"(q)
            : [m] "a"(m), [kp] "d"(kp), [o] "a"(s_buf + j), [cnt] "a"(OPZ_BLOCK_FRAMES - j)
            : "R0", "R1", "R2", "R3", "R4", "P1", "I0", "I1", "A1", "LC0", "LT0", "LB0", "memory");
        return;
    }
#endif
    for (; j < OPZ_BLOCK_FRAMES; j++, q += kp) {
        int32_t i = (int32_t)(q >> 16);
        if (i >= n - 1) break;
        int32_t f = (int32_t)(q >> 1) & 0x7fff;
        s_buf[j] = opz_add_q31(s_buf[j], (m[i] + (imul(m[i + 1] - m[i], f) >> 15)) << 16);
    }
}

/* The pitch (Q16 factor with the host's tuning k16), the attack's tone (Q15) and the sweep (Q16) from the dials. */
__attribute__((noinline)) static uint32_t bd_pitch(State *s, const uint32_t *params, uint32_t k16, int32_t *wt, int32_t *sw)
{
    int32_t d1 = dial(params[OPZ_P_P1]), d2 = dial(params[OPZ_P_P2]);
    if (s->sound == BOOM || s->sound == BOOMR) {
        /* the boom: P1 +-12 semitones (noon: as keyed), P2 the sweep (none, the 808's at noon, x 2.5), tone at noon */
        *sw = d2 < 32768 ? d2 << 1 : 65536 + (((d2 - 32768) * 3) >> 1);
        *wt = s_bd_tone[2];
        return mulsat(k16, semis_q16(((((d1 * 25) >> 16) - 12) << 8) + s->shift));   /* 128: 0 */
    }
    /* BD: P1 the pitch, +-1 octave (noon: the 808's); P2 TONE */
    *sw = 65536;
    *wt = marks5(s_bd_tone, d2);
    return mulsat(k16, exp2q((d1 - (int32_t)ATT_HALF) << 1));   /* 128: exactly the 808's */
}

/* e^(-t / 2^(l / 256)), Q31, for t samples (< 2^24) and l >= 257. Per block. */
__attribute__((noinline)) __attribute__((optimize("Os"))) static fract32 ekl(uint32_t t, int32_t l) { return decay_u(mulsat(t << 8, exp2q((4096 - l) << 8))); }

/* A reversed kick's phase (Q32) at forward sample n >= 0: th0 + n ie + dq (1 - e^(-n / tau1)), dq in turns (Q16). */
static uint32_t bd_rev_th(uint32_t th0, uint32_t ie, int32_t dq, int32_t lt1, uint32_t n)
{
    return th0 + n * ie + ((uint32_t)opz_mul_q31(dq, OPZ_ONE - ekl(n, lt1)) << 16);
}

/* A reversed kick's block: the forward samples base .. base + 63 (base = max(n0, 0)) from every state at their start in
 * closed form, then played backwards, the last block ending on the hit's start. */
__attribute__((noinline)) static int bd_rev_block(State *s, const uint32_t *params, uint32_t k16)
{
    Kick *b = &s->u.bd;
    int32_t n1 = (int32_t)(b->len - s->pos), n0 = n1 - OPZ_BLOCK_FRAMES;
    if (n1 <= 0) return 0;
    int32_t wt, sw;
    uint32_t kp = bd_pitch(s, params, k16, &wt, &sw);
    fract32 acc = s->acc;
    uint32_t base = n0 > 0 ? (uint32_t)n0 : 0, nb = base ? base - 1 : 0;
    uint32_t ie = mulsat((uint32_t)acc3(s_bd_rev, 0, acc), kp);
    int32_t dq = (int32_t)mulsat(mulsat((uint32_t)acc3(s_bd_rev, 1, acc), (uint32_t)sw), kp);
    int32_t lt1 = acc3(s_bd_rev, 2, acc);
    uint32_t th0 = (uint32_t)acc3(s_bd_rev, 4, acc);
    uint32_t tha = bd_rev_th(th0, ie, dq, lt1, nb), thb = bd_rev_th(th0, ie, dq, lt1, nb + 64);
    int32_t a = mul16(b->a0, ekl(nb, b->la) >> 16) >> 16;   /* Q15 */
    b->c = mul16(a, sine(tha + 0x40000000u) >> 16);
    b->s = mul16(a, sine(tha) >> 16);
    b->zq = bd_val(b);
    bd_ring(b, bd_fq_inc((thb - tha) >> 6), decay_u(decay_l2u(b->la) >> 4) >> 1);
    bd_attack((int32_t)base, kp, wt, b->wa);
    /* backwards: out j = forward n1 - 1 - j (zero before the hit) */
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) s_tmp[j] = s_buf[j];
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        int32_t i = n1 - 1 - j - (int32_t)base;
        s_buf[j] = i >= 0 ? s_tmp[i] : 0;
    }
    return 1;
}

/* A kick's block (BD, boom): the swing sets the pitch (and the damping, a constant Q), an older voice ringing on the
 * track follows the newest hit's pitch; the attack added while it lasts. 0: over. */
__attribute__((noinline)) static int bd_block(State *s, const uint32_t *params, uint32_t k16)
{
    Kick *b = &s->u.bd;
    if (s->sound >= BOOMR) return bd_rev_block(s, params, k16);
    int32_t wt, sw, boom = s->sound == BOOM, dd = dial(params[OPZ_P_DECAY]);
    uint32_t kp = bd_pitch(s, params, k16, &wt, &sw);
    /* DECAY: the 808's over 0 .. 80 % of the dial (BD) or 0 .. noon (boom), then on to 1.5 s (1.8 s) */
    int32_t l = bd_tau(dd, boom);
    int32_t a = bd_amp(b->c, b->s);
    int32_t x = bd_ratio(a) - BD_RATIO_ONE + (b->gl >> 10);   /* the ratio's excess, Q14 */
    int32_t ratio = BD_RATIO_ONE + ((x * (sw >> 2)) >> 14);   /* x the sweep (Q16) */
    b->gl = opz_mul_q31(b->gl, BD_TAUG);
    int32_t fq = bd_fq((int32_t)mulsat((uint32_t)((BD_F_Q8 * ratio) >> 14), kp));
    BdRec *r = &s_bdrec[s->track & 15u];
    if (r->seq == b->seq) {
        r->fq = fq;
        r->cnt++;
    } else if (r->cnt != b->rseen) {   /* a newer hit rings on this track: its pitch */
        b->rseen = r->cnt;
        b->stale = 0;
        fq = r->fq;
    } else if (b->stale < 2) {
        b->stale++;
        fq = r->fq;
    }
    uint32_t u4 = mulsat(decay_l2u(l) >> 4, (uint32_t)ratio << 2);   /* e^(-4 ratio / tau) */
    int32_t r4 = decay_u(u4) >> 1;
    if (s->pos < 3 * OPZ_BLOCK_FRAMES && b->grow) r4 = opz_mul_q31(r4, b->grow) << 1;   /* the swing's scale eased in */
    bd_ring(b, fq, r4);
    int32_t n0 = (int32_t)s->pos;
    if (n0 < 4 * BD_NT) bd_attack(n0, kp, wt, b->wa);   /* it stops at the table's end (pitch down: x 4 at most) */
    return a > silence_level() || n0 < 4 * BD_NT;
}
/* ---- snare -------------------------------------------------------------------------------------------------------
 * The 808's snare: two bridged-T resonators (173 and 335 Hz; the early units' 249 and 498) rung by the 1 ms trig, its
 * front and its back each kicking them, mixed by TONE; and white noise chopped by a swing VCA whose envelope the trig
 * charges through SNAPPY, then high-passed. Here the resonators are complex rotations at the quarter rate (exact damped
 * sines in 16 bits, each block scaling a decayed swing back up; interpolated), kicked by 1 at the hit and by K 1 ms
 * later (per accent: the op-amps slew on the front), read through complex weights (TONE x accent, per block) plus a
 * decaying offset (the trig's plateau through the coupling caps); the edges' steps shaped as a one-pole at 0.4 shapes
 * them. The noise: xorshift32 through a fixed filter fitted to the 808's spectrum (a double zero at DC, a zero, two
 * pole pairs: its high-pass and its roll-off over 5 kHz), times an envelope that depends only on the trig's swing at
 * SNAPPY's wiper, u = trig x (1 + 10 rotation) / 11 (V): a table over u and time. After measurements of TR-808
 * models. P1: noon the late 808, 192 the early one (its resonators, levels and decays), a morph between; below noon
 * the late unit down to -1 octave, above 192 the early one up to +1 octave over the late (constant Q). Levels: Q15 of
 * s_buf. */

#include "otoh_sd_tables.h"

#define SD_EDGE 11          /* the trig's back, 1 ms in: the quarter step at sample 44 */
#define SD_EARLY 49344      /* P1 at 192: the early unit */
#define SD_TRIG0 17777      /* the trig's swing, plain: 4.34 V (Q12) */
#define SD_TRIGA 40468      /* its accent: + 9.88 V at a full one (Q12) */
#define SD_NB0 1774         /* the noise filter's input scale: sqrt 3 / 16 (Q14: two halves' product is sqrt 3 down) */

/* a step through a one-pole at 0.4: what it lacks at the step's sample and the next three (Q15) */
static const int16_t s_sd_edge[4] = { 13107, 5243, 2097, 839 };
/* SNAPPY's marks (0, 2.5 .. 10) as its pot's rotation (Q15) */
static const int16_t s_sd_law[5] = { 0, 5898, 18022, 29491, 32767 };

/* cos and sin of th (Q30 radians, 0 .. 1.6) in Q31: their series to the 9th power. Per block. */
__attribute__((noinline)) static void sd_sincos(int32_t th, int32_t *cs, int32_t *sn)
{
    static const int32_t k[8] = { 29826162, 51130563, 107374182, 357913941,      /* 1 / 72, 42, 20, 6 (Q31) */
                                  38347922, 71582788, 178956971, 1073741824 };   /* 1 / 56, 30, 12, 2 */
    int32_t t2 = opz_mul_q31(th, th), h = 1 << 30;   /* Q29; Q30 */
    for (int i = 0; i < 8; i++) {
        if (i == 4) {
            *sn = opz_shl_q31(opz_mul_q31(th, h), 2);
            h = 1 << 30;
        }
        h = (1 << 30) - (opz_mul_q31(opz_mul_q31(t2, k[i]), h) << 2);   /* 1 - t2 k h */
    }
    *cs = opz_shl_q31(h, 1);
}

/* A resonator's rotation a quarter step for log2 of its Hz (Q16) and of its time constant (Q8 samples). */
__attribute__((noinline)) __attribute__((optimize("Os"))) static void sd_rot(int16_t *c, int32_t lf, int32_t lt)
{
    int32_t th = (int32_t)mulsat(exp2q(lf), 612066u);   /* 2 pi 4 f / 44100, Q30 */
    int32_t r = decay_u(decay_l2u(lt) >> 4), cs, sn;    /* e^(-4 / tau) */
    sd_sincos(th < 1717986918 ? th : 1717986918, &cs, &sn);
    c[0] = (int16_t)((opz_mul_q31(r, cs) + 0x8000) >> 16);
    c[1] = (int16_t)((opz_mul_q31(r, sn) + 0x8000) >> 16);
}

/* P1: the morph to the early unit (Q15) and the pitch over it (Q8 octaves). */
static int32_t sd_tune(int32_t d1, int32_t *x)
{
    *x = 0;
    if (d1 <= (int32_t)ATT_HALF) {
        *x = ((d1 - (int32_t)ATT_HALF) * 255) >> 15;   /* the late unit, to -1 octave at 0 */
        return 0;
    }
    if (d1 <= SD_EARLY) return clampi((d1 - (int32_t)ATT_HALF) * 2, 0, 32767);
    *x = ((d1 - SD_EARLY) * 491) >> 16;   /* the early unit, to +0.474 octave: +1 over the late at 255 */
    return 32767;
}

/* a + (b - a) f for f in Q15 */
static inline int32_t sd_lerp(int32_t a, int32_t b, int32_t f) { return a + (((b - a) * f) >> 15); }

/* One unit's weights at the tone dial and the accent (a: 0 .. 65535): its marks read bilinearly. */
static void sd_wu(int32_t *w, const int16_t (*t)[3][5], int32_t d2, int32_t a)
{
    int32_t u = d2 >> 2, ti = u >> 12, tf = (u & 4095) << 3, ai = a >= 32768, af = a - (ai << 15);
    if (ti > 3) {
        ti = 3;
        tf = 32767;
    }
    for (int k = 0; k < 5; k++)
        w[k] = sd_lerp(sd_lerp(t[ti][ai][k], t[ti][ai + 1][k], af), sd_lerp(t[ti + 1][ai][k], t[ti + 1][ai + 1][k], af),
                       tf);
}

/* The tone's parameters from the dials, when they move: the rotations (P1's pitch and morph, the host's tuning), the
 * weights (TONE, accent, the morph). */
__attribute__((noinline)) __attribute__((optimize("Os"))) static void sd_par(Snare *d, State *s, const uint32_t *params,
                                                                           uint32_t k16, int fresh)
{
    int32_t d1 = dial(params[OPZ_P_P1]), d2 = dial(params[OPZ_P_P2]), a = clampi(s->acc >> 15, 0, 65535), x;
    int moved = fresh || d1 != d->kp1;
    if (!moved && d2 == d->kp2 && a == d->kacc && k16 == d->k16) return;
    int32_t m = sd_tune(d1, &x);
    if (moved || k16 != d->k16) {
        int32_t kx = log2_q8(k16) - 16 * 256 + x;   /* the pitch over the unit's, Q8 octaves */
        const int32_t *ul = s_sd_unit[0], *ue = s_sd_unit[1];
        sd_rot(d->c, sd_lerp(ul[0], ue[0], m) + (kx << 8), sd_lerp(ul[2], ue[2], m) - kx);
        sd_rot(d->c + 2, sd_lerp(ul[1], ue[1], m) + (kx << 8), sd_lerp(ul[3], ue[3], m) - kx);
        d->rho = (int16_t)(decay_u(decay_l2u(sd_lerp(ul[4], ue[4], m)) >> 4) >> 16);
    }
    int32_t w[5], we[5];
    sd_wu(w, s_sd_w[0], d2, a);
    if (m) sd_wu(we, s_sd_w[1], d2, a);
    for (int k = 0; k < 5; k++) d->w[k] = (int16_t)(m ? sd_lerp(w[k], we[k], m) : w[k]);
    d->kp1 = (uint16_t)d1;
    d->kp2 = (uint16_t)d2;
    d->kacc = (uint16_t)a;
    d->k16 = k16;
}

/* The tone's value now (Q15): the weights (Q15) on the resonators' swings (Q13 x 2^e) and the offset. */
#define SD_VAL(w, ar, ai, br, bi, sa, sb, sv)                                                                        \
    clampi(((mul16(w[0], ai) + mul16(w[1], ar)) >> (sa)) + ((mul16(w[2], bi) + mul16(w[3], br)) >> (sb)) +          \
               (mul16(w[4], sv) >> 16), -32767, 32767)

/* A complex swing times a rotation (Q15), rounded. */
#define SD_ROT(r, i, c0, c1)                                                                                         \
    do {                                                                                                             \
        int32_t t_ = (mul16(r, c0) - mul16(i, c1) + 0x8000) >> 16;                                                   \
        i = (mul16(r, c1) + mul16(i, c0) + 0x8000) >> 16;                                                            \
        r = t_;                                                                                                      \
    } while (0)

/* The tone's quarter steps k0 .. k1 - 1 into s_buf (samples 4 k0 .. 4 k1 - 1, linear from zq). */
__attribute__((noinline)) static void sd_ring(Snare *d, int k0, int k1)
{
    int32_t ar = d->ar, ai = d->ai, br = d->br, bi = d->bi, prev = d->zq, sv = d->sv;
    const int32_t c0 = d->c[0], c1 = d->c[1], c2 = d->c[2], c3 = d->c[3], rho = d->rho;
    const int32_t sa = 14 + d->ea, sb = 14 + d->eb;
    const int32_t w[5] = { d->w[0], d->w[1], d->w[2], d->w[3], d->w[4] };
    fract32 *o = s_buf + 4 * k0;
    for (int k = k0; k < k1; k++) {
        SD_ROT(ar, ai, c0, c1);
        SD_ROT(br, bi, c2, c3);
        sv = M16(sv, rho);
        int32_t v = SD_VAL(w, ar, ai, br, bi, sa, sb, sv), dv = v - prev;
        o[0] = prev << 16;
        o[1] = (prev + (dv >> 2)) << 16;
        o[2] = (prev + (dv >> 1)) << 16;
        o[3] = (v - (dv >> 2)) << 16;
        o += 4;
        prev = v;
    }
    d->ar = (int16_t)ar;
    d->ai = (int16_t)ai;
    d->br = (int16_t)br;
    d->bi = (int16_t)bi;
    d->zq = prev;
    d->sv = (int16_t)sv;
}

/* A resonator's swing scaled up (by 2^k, its exponent + k) while under half its kick's (Q13), to 2^-17 of it: the
 * rounding's noise follows its decay down. Per block. */
static void sd_norm(int16_t *r, int16_t *i, int16_t *e)
{
    int32_t a = *r, b = *i, m = (a < 0 ? -a : a) | (b < 0 ? -b : b), k = *e;
    if (!m) return;
    while (m < 4096 && k < 17) {
        a <<= 1;
        b <<= 1;
        m <<= 1;
        k++;
    }
    *r = (int16_t)a;
    *i = (int16_t)b;
    *e = (int16_t)k;
}

/* The noise: xorshift32, a word a sample, the product of its halves (two uniforms': spikier than one, as the 808's
 * chopped noise is), through the filter's two sections in transposed direct form 2 (the states as the Blackfin's
 * accumulators hold them: sums of 2 x Q14 products; each output their value / 2^15 rounded half to even, as its S2RND
 * extraction), times a gain ramped from g by dg a sample (Q16: its high half x the output x 8 is Q31 of s_buf), added
 * into s_buf. The first section into s_tmp (16 bits a sample), the second from it. On the Blackfin in asm, the same
 * bits as the C (OTOH_NO_ASM: the C; OTOH_ASM_TEST: both, to test one against the other). */
static inline int32_t sd_rnd(int32_t a)
{
    int32_t q = a >> 15, r = a & 0x7fff;
    if (r > 0x4000 || (r == 0x4000 && (q & 1))) q++;
    return clampi(q, -32768, 32767);
}

#if !defined(__bfin__) || defined(OTOH_NO_ASM) || defined(OTOH_ASM_TEST)
static void sd_noise_c(Snare *d, int32_t g, int32_t dg)
{
    uint32_t x = d->rng;
    int32_t s1 = d->u1, s2 = d->u2;
    int16_t *t = (int16_t *)s_tmp;
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        int32_t n = M16((int16_t)x, (int16_t)(x >> 16)), y;
        s1 += 2 * n * SD_NB0;
        t[j] = (int16_t)(y = sd_rnd(s1));
        s1 = s2 + 2 * n * -2 * SD_NB0 - 2 * y * SD_NA1;
        s2 = 2 * n * SD_NB0 - 2 * y * SD_NA2;
    }
    d->rng = x;
    d->u1 = s1;
    d->u2 = s2;
    s1 = d->v1;
    s2 = d->v2;
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        int32_t n = t[j], y;
        s1 += 2 * n * 16384;
        y = sd_rnd(s1);
        s1 = s2 + 2 * n * SD_NC - 2 * y * SD_NB1;
        s2 = 2 * y * -SD_NB2;
        s_buf[j] = opz_add_q31(s_buf[j], opz_shl_q31(mul16(y, g >> 16), 2));
        g += dg;
    }
    d->v1 = s1;
    d->v2 = s2;
}
#endif

#if defined(__bfin__) && !defined(OTOH_NO_ASM)
__attribute__((noinline)) static void sd_noise(Snare *d, int32_t g, int32_t dg)
{
    uint32_t x = d->rng;
    uint32_t kb = ((uint32_t)(uint16_t)(-2 * SD_NB0) << 16) | SD_NB0;
    uint32_t ka = ((uint32_t)(uint16_t)SD_NA1 << 16) | (uint16_t)SD_NA2;
    __asm__ volatile(
        "R1 = [%[st]];\n\t"
        "A0 = R1;\n\t"
        "R1 = [%[st] + 4];\n\t"
        "A1 = R1;\n\t"
        "I0 = %[t];\n\t"
        "P2 = 64 (X);\n\t"
        "LSETUP (1f, 2f) LC0 = P2;\n"
        "1: R1 = %[x] << 13;\n\t"
        "%[x] = %[x] ^ R1;\n\t"
        "R1 = %[x] >> 17;\n\t"
        "%[x] = %[x] ^ R1;\n\t"
        "R1 = %[x] << 5;\n\t"
        "%[x] = %[x] ^ R1;\n\t"
        "R1.L = %[x].L * %[x].H (T);\n\t"
        "R2.L = (A0 += R1.L * %[kb].L) (S2RND);\n\t"
        "A0 = A1 || W[I0++] = R2.L || NOP;\n\t"
        "A1 = R1.L * %[kb].L, A0 += R1.L * %[kb].H;\n"
        "2: A1 -= R2.L * %[ka].L, A0 -= R2.L * %[ka].H;\n\t"
        "R2 = A0;\n\t"
        "[%[st]] = R2;\n\t"
        "R1 = A1;\n\t"
        "[%[st] + 4] = R1;\n\t"
        : [x] "+d"(x)
        : [kb] "d"(kb), [ka] "d"(ka), [t] "a"(s_tmp), [st] "a"(&d->u1)
        : "R1", "R2", "P2", "I0", "A0", "A1", "LC0", "LT0", "LB0", "memory");
    d->rng = x;
    uint32_t kn = ((uint32_t)SD_NC << 16) | 16384u, kd = ((uint32_t)(uint16_t)SD_NB1 << 16) | (uint16_t)-SD_NB2;
    fract32 *o = s_buf;
    __asm__ volatile(
        "R1 = [%[st]];\n\t"
        "A0 = R1;\n\t"
        "R1 = [%[st] + 4];\n\t"
        "A1 = R1;\n\t"
        "I0 = %[t];\n\t"
        "P2 = 64 (X);\n\t"
        "R1.L = W[I0++];\n\t"
        "LSETUP (1f, 2f) LC0 = P2;\n"
        "1: R2.L = (A0 += R1.L * %[kn].L) (S2RND);\n\t"
        "A0 = A1 || R3 = [%[o]] || NOP;\n\t"
        "A0 += R1.L * %[kn].H;\n\t"
        "A1 = R2.L * %[kd].L, A0 -= R2.L * %[kd].H || R1.L = W[I0++] || NOP;\n\t"
        "R2 = R2.L * %[g].H;\n\t"
        "R2 = R2 << 2 (S);\n\t"
        "R2 = R2 + R3 (S);\n\t"
        "[%[o]++] = R2;\n"
        "2: %[g] = %[g] + %[dg];\n\t"
        "R2 = A0;\n\t"
        "[%[st]] = R2;\n\t"
        "R1 = A1;\n\t"
        "[%[st] + 4] = R1;\n\t"
        : [g] "+d"(g), [o] "+a"(o)
        : [kn] "d"(kn), [kd] "d"(kd), [dg] "d"(dg), [t] "a"(s_tmp), [st] "a"(&d->v1)
        : "R1", "R2", "R3", "P2", "I0", "A0", "A1", "LC0", "LT0", "LB0", "memory");
}
#else
#define sd_noise sd_noise_c
#endif

/* The noise's gain (Q16, as sd_noise takes it) at block boundary b (blocks since the hit) for SNAPPY's dial and the
 * accent: the table at u = trig x (1 + 10 rotation) / 11, read bilinearly (log2 u, time); past its end its last slope
 * (gone by 1.5 s). */
__attribute__((noinline)) __attribute__((optimize("Os"))) static int32_t sd_env(uint32_t b, int32_t d3, fract32 acc)
{
    if (b > 1024) return 0;
    int32_t trig = SD_TRIG0 + opz_mul_q31(SD_TRIGA, acc);                          /* V, Q12 */
    int32_t f = ((32768 + 10 * marks5(s_sd_law, d3)) * 2979) >> 15;                 /* (1 + 10 rotation) / 11, Q15 */
    int32_t kq = log2_q8((uint32_t)((trig * f) >> 15)) - 12 * 256 + 106;           /* log2(u / 0.75 V), Q8 */
    if (kq <= 0) return 0;
    int32_t k = kq >> 6, kf = (kq & 63) << 9, j = 1;
    if (k >= 17) {
        k = 16;
        kf = 32767;
    }
    while (j < SD_NG - 2 && s_sd_eg[j + 1] <= b) j++;
    int32_t g0 = s_sd_eg[j], lg = 30 - opz_norm32(s_sd_eg[j + 1] - g0), tf = ((int32_t)b - g0) << (15 - lg);
    const int16_t *r0 = s_sd_env[k] + j, *r1 = s_sd_env[k + 1] + j;
    int32_t l0 = r0[0] + (((r0[1] - r0[0]) * tf) >> 15), l1 = r1[0] + (((r1[1] - r1[0]) * tf) >> 15);
    int32_t l = sd_lerp(l0, l1, kf);
    return l < -15 * 256 ? 0 : (int32_t)exp2q(l << 8);
}

/* A hit: the resonators at rest (kicked at the first block), the noise's generator from the key's seed. */
__attribute__((optimize("Os"))) static void sd_start(State *s, const uint32_t *params)
{
    (void)params;
    Snare *d = &s->u.sd;
    opz_clear(d, sizeof(Snare));
    d->rng = s->seed | 1u;
}

/* A snare's block: the tone (its kicks in the first), the noise; 0 once both are under the silence level. */
__attribute__((noinline)) static int sd_block(State *s, const uint32_t *params, uint32_t k16)
{
    Snare *d = &s->u.sd;
    sd_par(d, s, params, k16, !s->pos);
    if (!s->pos) {
        /* the trig's front: both resonators swung by 1 (the edge's step from 0 shaped below), the offset */
        d->ar = d->br = 8192;
        d->ai = d->bi = 0;
        d->ea = d->eb = 0;
        d->sv = 32767;
        int32_t v0 = d->zq = SD_VAL(d->w, d->ar, d->ai, d->br, d->bi, 14, 14, d->sv);
        sd_ring(d, 0, SD_EDGE);
        /* its back, 1 ms in: K, per unit and accent (Q13) */
        int32_t x, m = sd_tune(dial(params[OPZ_P_P1]), &x), a = clampi(s->acc >> 15, 0, 65535), ai = a >= 32768;
        int32_t af = a - (ai << 15), kk[4];
        for (int k = 0; k < 4; k++)
            kk[k] = sd_lerp(sd_lerp(s_sd_kick[0][ai][k], s_sd_kick[0][ai + 1][k], af),
                            sd_lerp(s_sd_kick[1][ai][k], s_sd_kick[1][ai + 1][k], af), m);
        d->ar = (int16_t)(d->ar + kk[0]);
        d->ai = (int16_t)(d->ai + kk[1]);
        d->br = (int16_t)(d->br + kk[2]);
        d->bi = (int16_t)(d->bi + kk[3]);
        int32_t vo = d->zq;
        d->zq = SD_VAL(d->w, d->ar, d->ai, d->br, d->bi, 14, 14, d->sv);
        int32_t d1 = d->zq - vo;
        sd_ring(d, SD_EDGE, OPZ_BLOCK_FRAMES / 4);
        for (int j = 0; j < 4; j++) {
            s_buf[j] -= ((v0 * s_sd_edge[j]) >> 15) << 16;
            s_buf[4 * SD_EDGE + j] -= ((d1 * s_sd_edge[j]) >> 15) << 16;
        }
    } else {
        sd_norm(&d->ar, &d->ai, &d->ea);
        sd_norm(&d->br, &d->bi, &d->eb);
        sd_ring(d, 0, OPZ_BLOCK_FRAMES / 4);
    }
    int32_t g1 = sd_env((s->pos >> 6) + 1, dial(params[OPZ_P_DECAY]), s->acc);
    if (d->ne || g1) sd_noise(d, d->ne, (g1 - d->ne) >> 6);
    d->ne = g1;
    /* alive while the tone's bound (Q28 x 2^-e) or the noise's peak (about 1.25 x its gain, Q15) is over the silence
     * level (Q31) */
    const int16_t *w = d->w;
    int32_t t1 = (((d->ar < 0 ? -d->ar : d->ar) + (d->ai < 0 ? -d->ai : d->ai)) *
                  ((w[0] < 0 ? -w[0] : w[0]) + (w[1] < 0 ? -w[1] : w[1]))) >> d->ea;
    int32_t t2 = (((d->br < 0 ? -d->br : d->br) + (d->bi < 0 ? -d->bi : d->bi)) *
                  ((w[2] < 0 ? -w[2] : w[2]) + (w[3] < 0 ? -w[3] : w[3]))) >> d->eb;
    fract32 sil = silence_level();
    return (t1 + t2) > (sil >> 3) || (g1 >> 16) > (((sil >> 16) * 13107) >> 14);
}
/* ---- toms and congas --------------------------------------------------------------------------------------------
 * The 808's toms and congas are three circuits (LT/LC, MT/MC, HT/HC; the switch changes the resonator's capacitors and
 * its input's level): a bridged-T resonator rung by the trig, its centre leg the TUNING pot with two germanium diodes
 * across it: on the big early swings they conduct and the pitch rises, so an accented hit glides down as it fades (a
 * plain one barely: under 1 % on the toms, nothing on the congas), its damping with it. Here a resonator, a damped
 * rotation of (cos, sin) at a quarter rate (11.025 kHz) whose samples between are its exact rotations (no images),
 * which the hit sets swinging: its pitch is the settled pitch x a ratio of its swing (the diodes: a table in log2 of
 * the swing at each TUNING mark), its damping a time constant x that ratio. The attack (the trig's plateau through the
 * resonator's amplifier and the output's high-pass) is a table over the first block, plain and fully accented, mixed at
 * the accent and scaled at the TUNING mark, then an exponential tail; the body fades in under it (a linear ramp over
 * 0.5 ms). The toms add pink noise through a VCA that the trig holds open (the 808's "artificial reverberation"): white
 * noise at an eighth of the rate through two band-passes, under an envelope (from 2.9 ms: a rise, a plateau's pair
 * (1 + t / tau) e^(-t / tau) and a slow tail). P1 TUNING (noon: its 0.5 mark). P2 the toms' noise (none .. the 808's
 * at noon .. +9 dB), or the congas' slap: below noon the attack fades out and the onset slows (0.5 .. 4 ms: round, no
 * slap), above a click (the attack's slope) and a 1 ms burst of the attack transient's bright noise (up to 0.75 x the
 * swing, never past the loudest tom's peak). Decay the time constants x 0.4 .. 1 .. 2.5 (from the third block: the
 * attack's peaks keep the 808's level). Levels Q15 of s_buf; the swing's log2 Q8 (0: full scale). */

#include "otoh_tom_tables.h"

#define TOM_DL      4            /* the body's onset starts at sample 4 */
#define TOM_INC_MAX 170000000u   /* 1.75 kHz: the rotation's series stay exact */
#ifndef TOM_SLAP_K
#define TOM_SLAP_K  12288        /* the congas' slap at P2 255: its level over the hit's swing (Q14) */
#endif
#ifndef TOM_SLAP_F
#define TOM_SLAP_F  32034        /* its decay a sample (Q15): 1 ms */
#endif
#define TOM_SLAP_IN 5242880u     /* its read of the transient's table: 0.625 a sample (centroid 4 kHz) */
#define TOM_CAP     25000        /* no slap takes a sample past this (the loudest tom's peak, Q15 of s_buf) */

/* The TUNING dial (P1) as 0 .. 65535 with its noon (byte 128) on the 0.5 mark exactly. */
static int32_t tom_u(uint32_t p)
{
    int32_t d = dial(p), x = d - (int32_t)ATT_HALF;
    return x <= 0 ? d - (d >> 8) : 32768 + x + (x >> 8);
}

/* a + (b - a) f between two marks, f Q14. */
static inline int32_t tom_mk(int32_t a, int32_t b, int32_t f) { return a + (((b - a) * f) >> 14); }

/* Three accent points (plain, ACCENT 0.5, ACCENT 1) at acc (Q31): piecewise linear. Per hit. */
__attribute__((noinline)) __attribute__((optimize("Os"))) static int32_t tom_acc(int32_t p, int32_t m, int32_t q,
                                                                                 fract32 acc)
{
    int32_t a = clampi(acc >> 15, 0, 65535);
    return a < 32768 ? p + (((m - p) * (a >> 1)) >> 14) : m + (((q - m) * ((a - 32768) >> 1)) >> 14);
}

/* A hit: the swing, its phase and the attack's scale at the TUNING dial and the accent; the noise's levels. */
__attribute__((noinline)) __attribute__((optimize("Os"))) static void tom_start(State *s, const uint32_t *params)
{
    Tom *t = &s->u.tom;
    int v = s->sound - LT;
    fract32 acc = s->acc;
    int32_t u = tom_u(params[OPZ_P_P1]), i = u >> 14, f = u & 16383;
    const int16_t *a = s_tom_a0[v][i], *b = s_tom_a0[v][i + 1], *c = s_tom_sc[v][i], *d = s_tom_sc[v][i + 1];
    const uint16_t *p = s_tom_th[v][i], *q = s_tom_th[v][i + 1];
    t->a0 = (int16_t)tom_mk(tom_acc(a[0], a[1], a[2], acc), tom_acc(b[0], b[1], b[2], acc), f);
    t->sc = (int16_t)tom_mk(tom_acc(c[0], c[1], c[2], acc), tom_acc(d[0], d[1], d[2], acc), f);
    /* the phases as differences from the plain hit's (they wrap) */
    int32_t p0 = p[0], q0 = (int16_t)(q[0] - p0);
    int32_t ph = tom_acc(0, (int16_t)(p[1] - p0), (int16_t)(p[2] - p0), acc);
    int32_t qh = tom_acc(q0, q0 + (int16_t)(q[1] - q[0]), q0 + (int16_t)(q[2] - q[0]), acc);
    t->th = (uint16_t)(p0 + tom_mk(ph, qh, f));
    t->c = t->s = t->ne = 0;
    t->nq = t->xt = 0;
    t->l1 = t->b1 = t->l2 = t->b2 = 0;
    t->y1 = t->y2 = t->y3 = t->ya = 1 << 30;
    t->nz = s->seed + s->clock * 2654435761u;
    if (v < 3) {
        const int32_t (*n)[2] = s_tom_nz[v].g;
        t->g1 = tom_acc(n[0][0], n[1][0], n[2][0], acc);
        t->g2 = tom_acc(n[0][1], n[1][1], n[2][1], acc);
    }
}

/* The swing's log2 (Q8, 0: full scale) from the resonator's state. Per block. */
__attribute__((noinline)) static int32_t tom_lamp(const Tom *t)
{
    int32_t c16 = t->c >> 16, s16 = t->s >> 16, e = imul(c16, c16) + imul(s16, s16);   /* Q30 */
    return (log2_q8((uint32_t)(e < 1 ? 1 : e)) - 30 * 256) >> 1;
}

/* The pitch ratio's excess (Q16) at the swing's log2 la (Q8): the marks' tables (log2 of it, Q8, every half octave
 * from 2^-8 of full scale) between marks i and i + 1 (f Q14). Per block. */
__attribute__((noinline)) static int32_t tom_law(int v, int32_t i, int32_t f, int32_t la)
{
    int32_t p = la + 8 * 256;
    if (p < 0) return 0;
    int32_t j = p >> 7, r = p & 127;
    if (j >= 16) {
        j = 15;
        r = 128;
    }
    const int16_t *a = s_tom_law[v][i], *b = s_tom_law[v][i + 1];
    int32_t l0 = tom_mk(a[j], b[j], f), l1 = tom_mk(a[j + 1], b[j + 1], f);
    return (int32_t)exp2q((l0 + (((l1 - l0) * r) >> 7)) << 8);
}

/* The toms' noise envelope a block on (Q30 states: the plateau's pair y1, y2, the tail y3, the attack's remainder
 * ya), its rates x ku (Q16, the decay dial); its level at the block's end (Q15 of the noise's scale) x pg (Q12, P2). */
__attribute__((noinline)) static int32_t tom_env(Tom *t, const TomNoise *z, uint32_t ku, int32_t pg)
{
    fract32 p1 = decay_u(mulsat(z->u1, ku)), p2 = decay_u(mulsat(z->u2, ku)), pa = decay_u(z->ua);
    int32_t y1 = t->y1;
    t->y2 = opz_mul_q31(t->y2 + (int32_t)mulsat((uint32_t)y1, mulsat(z->c1, ku)), p1);
    t->y1 = opz_mul_q31(y1, p1);
    t->y3 = opz_mul_q31(t->y3, p2);
    t->ya = opz_mul_q31(t->ya, pa);
    int32_t e = opz_mul_q31(opz_mul_q31(t->g1, t->y2) + opz_mul_q31(t->g2, t->y3), (1 << 30) - t->ya) << 2;
    return (e * pg) >> 12;
}

/* cos and sin of a small angle y (radians, Q30, |y| < 1.1) by their series, Q30. Per block. */
__attribute__((noinline)) static void tom_cs(int32_t y, int32_t *c, int32_t *s)
{
    int32_t y2 = opz_mul_q31(y, y) << 1, t;   /* Q30 */
    t = (1 << 30) - opz_mul_q31(y2, 51130563);                                 /* 1 - y^2 / 42 */
    t = (1 << 30) - opz_mul_q31(opz_mul_q31(y2, t) << 1, 107374182);          /* 1 - y^2 / 20 (..) */
    t = (1 << 30) - opz_mul_q31(opz_mul_q31(y2, t) << 1, 357913941);          /* 1 - y^2 / 6 (..) */
    *s = opz_mul_q31(y, t) << 1;
    t = (1 << 30) - opz_mul_q31(y2, 38347922);                                 /* 1 - y^2 / 56 */
    t = (1 << 30) - opz_mul_q31(opz_mul_q31(y2, t) << 1, 71582788);           /* 1 - y^2 / 30 (..) */
    t = (1 << 30) - opz_mul_q31(opz_mul_q31(y2, t) << 1, 178956971);          /* 1 - y^2 / 12 (..) */
    *c = (1 << 30) - opz_mul_q31(y2, t);                                       /* 1 - y^2 / 2 (..) */
}

/* The resonator's coefficients for a block: the quarter rate's step, a rotation by 4 w (w = 2 pi inc / 2^32 a sample)
 * damped by r4 (Q31), r[0], r[1] (Q31, normalized: the swing keeps to r4); the samples between the quarter rate's,
 * rotations by w, 2 w, 3 w damped by r1 (a sample's damping, Q31): q[0 .. 5] = (cos, sin) x r1^k (Q15). Per block. */
__attribute__((noinline)) static void tom_rot(uint32_t inc, fract32 r4, fract32 r1, int32_t *r, int16_t *q)
{
    int32_t c1, s1, c2, s2, c3, s3, c4, s4, n;
    tom_cs((int32_t)mulsat(inc, 102944u), &c1, &s1);   /* w = inc x pi / 2, Q30 */
    c2 = (opz_mul_q31(c1, c1) - opz_mul_q31(s1, s1)) << 1;
    s2 = opz_mul_q31(s1, c1) << 2;
    c3 = (opz_mul_q31(c2, c1) - opz_mul_q31(s2, s1)) << 1;
    s3 = (opz_mul_q31(s2, c1) + opz_mul_q31(c2, s1)) << 1;
    c4 = (opz_mul_q31(c2, c2) - opz_mul_q31(s2, s2)) << 1;
    s4 = opz_mul_q31(s2, c2) << 2;
    n = (3 << 29) - (opz_mul_q31(c4, c4) + opz_mul_q31(s4, s4));   /* (3 - c^2 - s^2) / 2: one Newton step to 1 (Q30) */
    r4 = opz_mul_q31(r4, n) << 1;
    r[0] = opz_mul_q31(c4, r4) << 1;
    r[1] = opz_mul_q31(s4, r4) << 1;
    fract32 d = r1;
    q[0] = (int16_t)(opz_mul_q31(c1, d) >> 15);
    q[1] = (int16_t)(opz_mul_q31(s1, d) >> 15);
    d = opz_mul_q31(d, r1);
    q[2] = (int16_t)(opz_mul_q31(c2, d) >> 15);
    q[3] = (int16_t)(opz_mul_q31(s2, d) >> 15);
    d = opz_mul_q31(d, r1);
    q[4] = (int16_t)(opz_mul_q31(c3, d) >> 15);
    q[5] = (int16_t)(opz_mul_q31(s3, d) >> 15);
}

/* The resonator's quarter-rate step (a damped rotation by rc, rs, Q31) and its four samples into o (Q15 << 16): the
 * state's and its rotations by 1, 2, 3 samples (q, Q15). */
#define TOM_STEP(o, c, sn, rc, rs, q)                                                                                \
    do {                                                                                                             \
        int32_t c16_ = c >> 16, s16_ = sn >> 16, cn_;                                                                \
        o[0] = s16_ << 16;                                                                                           \
        o[1] = (mul16(s16_, q[0]) + mul16(c16_, q[1]) + 0x8000) & ~0xffff;                                           \
        o[2] = (mul16(s16_, q[2]) + mul16(c16_, q[3]) + 0x8000) & ~0xffff;                                           \
        o[3] = (mul16(s16_, q[4]) + mul16(c16_, q[5]) + 0x8000) & ~0xffff;                                           \
        cn_ = opz_mul_q31(c, rc) - opz_mul_q31(sn, rs);                                                              \
        sn = opz_mul_q31(sn, rc) + opz_mul_q31(c, rs);                                                               \
        c = cn_;                                                                                                     \
    } while (0)

/* The resonator's 16 quarter-rate steps into s_buf (64 samples). */
__attribute__((noinline)) static void tom_ring(Tom *t, const int32_t *r, const int16_t *q)
{
    int32_t c = t->c, sn = t->s, rc = r[0], rs = r[1];
    fract32 *o = s_buf;
    for (int k = 0; k < 16; k++, o += 4) TOM_STEP(o, c, sn, rc, rs, q);
    t->c = c;
    t->s = sn;
}

/* The toms' noise added into s_buf: white noise at an eighth of the rate through two band-passes (z's, Q15), under the
 * level e (Q15 of its scale) ramping by de a step, interpolated from the last step's value (nq). */
__attribute__((noinline)) static void tom_noise(Tom *t, const TomNoise *z, int32_t e, int32_t de)
{
    int32_t l1 = t->l1, b1 = t->b1, l2 = t->l2, b2 = t->b2, f1 = z->f1, d1 = z->d1, f2 = z->f2, d2 = z->d2, h;
    int32_t prev = t->nq << 16;
    uint32_t nz = t->nz;
    fract32 *o = s_buf;
    for (int k = 0; k < 8; k++, o += 8) {
        nz = nz * 1664525u + 1013904223u;
        l1 = A16(l1, M16(f1, b1));
        h = S16(S16((int32_t)nz >> 18, l1), M16(d1, b1));
        b1 = A16(b1, M16(f1, h));
        l2 = A16(l2, M16(f2, b2));
        h = S16(S16(b1, l2), M16(d2, b2));
        b2 = A16(b2, M16(f2, h));
        e += de;
        int32_t dv = ((imul(b2, e) >> 15) << 13) - (prev >> 3);   /* an eighth of the step, << 16 */
        for (int j = 0; j < 8; j++) {
            prev += dv;
            o[j] = opz_add_q31(o[j], prev);
        }
    }
    t->nq = (int16_t)(prev >> 16);
    t->l1 = (int16_t)l1;
    t->b1 = (int16_t)b1;
    t->l2 = (int16_t)l2;
    t->b2 = (int16_t)b2;
    t->nz = nz;
}

/* The attack's tail added into s_buf (Q15, x rt a sample, Q15), while it lasts. */
__attribute__((noinline)) static void tom_tail(Tom *t, int32_t rt)
{
    int32_t x = t->xt;
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        x = imul(x, rt) >> 15;
        s_buf[j] = opz_add_q31(s_buf[j], x << 16);
    }
    t->xt = (int16_t)(x > 1 ? x : 0);
}

/* The first block: the body's onset (a linear ramp from TOM_DL, dg a sample, Q15) under the attack's tables (plain,
 * ACCENT 1) at the weights wp, wa (Q12), plus kc (Q12) x its slope (the congas' click, P2 above noon); the tail from
 * the table's end. */
__attribute__((noinline)) static void tom_attack(Tom *t, int v, int32_t wp, int32_t wa, int32_t dg, int32_t kc)
{
    const int16_t *ap = s_tom_att[v][0], *aa = s_tom_att[v][1];
    int32_t g = -TOM_DL * dg, m0 = 0;
    for (int n = 0; n < TOM_NA; n++, g += dg) {
        int32_t m = (imul(ap[n], wp) + imul(aa[n], wa)) >> 12, w = clampi(g, 0, 32767);
        s_buf[n] = clampi((imul(s_buf[n] >> 16, w) >> 15) + m + (((m - m0) * kc) >> 12), -32767, 32767) << 16;
        m0 = m;
    }
    t->xt = (int16_t)((imul(s_tom_tx[v][0], wp) + imul(s_tom_tx[v][1], wa)) >> 12);
}

/* The congas' long onset (P2 below noon) past the first block: s_buf x its ramp, from g (Q15) up by dg a sample. */
__attribute__((noinline)) static void tom_fade(int32_t g, int32_t dg)
{
    for (int j = 0; j < OPZ_BLOCK_FRAMES && g < 32767; j++, g += dg) s_buf[j] = mul16(s_buf[j] >> 16, g) & ~0xffff;
}

/* The congas' slap (P2 above noon) added into s_buf from sample n0: the attack transient's bright noise (s_tr_tab,
 * centroid 4 kHz here) under a 1 ms decay; it takes no sample past the loudest tom's peak (TOM_CAP) unless the sound
 * itself is past it. */
__attribute__((noinline)) static void tom_slap(Tom *t, int n0)
{
    int32_t e = t->se;
    uint32_t ph = t->nz;
    for (int j = n0; j < OPZ_BLOCK_FRAMES; j++, ph += TOM_SLAP_IN) {
        int32_t b = s_buf[j] >> 16, m = b < 0 ? -b : b, x = b + (imul(s_tr_tab[ph >> 23], e) >> 7);
        m = m > TOM_CAP ? m : TOM_CAP;
        x = x < m ? x : m;
        x = x > -m ? x : -m;
        s_buf[j] = x << 16;
        e = M16(e, TOM_SLAP_F);
    }
    t->se = (int16_t)(e > 32 ? e : 0);   /* over under -60 dB of full scale */
    t->nz = ph;
}

/* A tom's or conga's block: the swing sets the pitch and the damping; the attack in the first block, the toms' noise
 * from the third. 0: over. */
__attribute__((noinline)) static int tom_block(State *s, const uint32_t *params, uint32_t k16)
{
    Tom *t = &s->u.tom;
    int v = s->sound - LT;
    int32_t u = tom_u(params[OPZ_P_P1]), i = u >> 14, f = u & 16383;
    int32_t dd = dial(params[OPZ_P_DECAY]), d2 = dial(params[OPZ_P_P2]), x2 = d2 - (int32_t)ATT_HALF;
    /* the rates x 2.5^-((dd - noon) / noon), Q16; the 808's over the first two blocks (the attack's peaks) */
    uint32_t ku = s->pos < 2 * OPZ_BLOCK_FRAMES ? 65536u : exp2q(-(((dd - (int32_t)ATT_HALF) * 2707) >> 10));
    int32_t la = s->pos ? tom_lamp(t) : log2_q8((uint32_t)t->a0) - 15 * 256;
    uint32_t ratio = 65536u + (uint32_t)tom_law(v, i, f, la);
    uint32_t inc = mulsat(mulsat(exp2q(tom_mk(s_tom_lf[v][i], s_tom_lf[v][i + 1], f)), ratio), k16);
    if (inc > TOM_INC_MAX) inc = TOM_INC_MAX;
    uint32_t u4 = mulsat(mulsat((uint32_t)tom_mk(s_tom_sg[v][i], s_tom_sg[v][i + 1], f), ratio), ku);
    int32_t r[2];
    int16_t q[6];
    tom_rot(inc, decay_u(u4), decay_u(u4 >> 2), r, q);
    if (!s->pos) {   /* the swing at its phase */
        uint32_t th = (uint32_t)t->th << 16;
        t->s = mul16(t->a0, sine(th) >> 16);
        t->c = mul16(t->a0, sine(th + 0x40000000u) >> 16);
    }
    int32_t ne = 0;
    if (v < 3 && s->pos >= 2 * OPZ_BLOCK_FRAMES) {
        /* P2: the noise's level, 0 .. the 808's at noon (linear) .. +9 dB (1.5 octaves), Q12 */
        int32_t pg = x2 <= 0 ? (d2 - (d2 >> 8)) >> 3 : (int32_t)(exp2q(x2 * 3) >> 4);
        ne = tom_env(t, &s_tom_nz[v], ku, pg);
    }
    tom_ring(t, r, q);
    if (ne | t->ne) tom_noise(t, &s_tom_nz[v], t->ne, (ne - t->ne) >> 3);
    t->ne = ne;
    if (t->xt) tom_tail(t, s_tom_tr[v]);
    /* the congas' P2 below noon: the onset 0.5 .. 4 ms long (past the first block) */
    int32_t tr = 24 + (v >= 3 && x2 < 0 ? (-x2 * 152) >> 15 : 0);
    if (!s->pos) {
        /* the attack's weights: the mark's scale x (1 - acc, acc) (Q12); the congas' P2 fades them out below noon, adds
         * a click (its slope x 0 .. 6) and a slap above */
        int32_t a15 = clampi(s->acc >> 16, 0, 32767), wp = (t->sc * (32768 - a15)) >> 17, wa = (t->sc * a15) >> 17;
        int32_t kc = 0;
        t->se = 0;
        if (v >= 3) {
            if (x2 < 0) {
                int32_t bg = (d2 - (d2 >> 8)) >> 3;   /* Q12 */
                wp = (wp * bg) >> 12;
                wa = (wa * bg) >> 12;
            } else {
                kc = (x2 * 3) >> 2;
                t->se = (int16_t)clampi((((t->a0 * (x2 >> 1)) >> 14) * TOM_SLAP_K) >> 14, 0, 32767);
            }
        }
        tom_attack(t, v, wp, wa, (int32_t)(div1((uint32_t)tr) >> 16), kc);
        if (t->se) tom_slap(t, TOM_DL);
    } else {
        if (t->se) tom_slap(t, 0);
        if (tr > 24 && s->pos < 4 * OPZ_BLOCK_FRAMES) {
            int32_t dg = (int32_t)(div1((uint32_t)tr) >> 16), g = ((int32_t)s->pos - TOM_DL) * dg;
            if (g < 32767) tom_fade(g, dg);
        }
    }
    fract32 sl = silence_level();
    return s->pos < 2 * OPZ_BLOCK_FRAMES || la > log2_q8((uint32_t)sl) - 31 * 256 || (ne << 12) > sl;
}

/* ---- rim shot and claves --------------------------------------------------------------------------------------
 * RS: the 808's two bridged-T resonators, IC21 (452 Hz, rung by the trig's edge through C111) and IC20a with C118
 * (1.72 kHz, rung by C114's short spike), mixed into Q62's base. Q62 is a swing VCA: it holds its collector down
 * while its base is up and lets C24's charge through R108 while the resonators swing it under its edge, so the rim is
 * the envelope on C24 chopped by the resonators' swing (half-wave), then high-passed (C121/C122 around Q63, 541 Hz)
 * and by the output (255 Hz) and the master's 22 kHz poles. Modelled as that circuit's behaviour, after measurements
 * of TR-808 models: the resonators at 44.1 kHz (rotating 16-bit phasors, fed the band-pass' numerator; their tails
 * truncated to rest); Q62's edge (a linear knee from where R108 x its current meets C24) at 2x, with C120's slow
 * charge on its base and C24's charge (the trig, R107) and discharge (R108, while Q62 conducts) held over 16-sample
 * chunks; a 7-tap half-band back to 44.1 kHz (the chopping's edges band-limited), the 255 Hz high-pass in 16 bits, the
 * 541 Hz one exact to Q28 (its remainders carried) and the master's poles. The accent is the trig's volts (4.34 +
 * 9.88 x acc): every level in the circuit follows it, the chopping too. The per-sample loops are Blackfin asm, their
 * C the reference (OTOH_NO_ASM builds it: the same bits).
 * CL: IC20a without C118 and with R313's feedback, a 2.42 kHz damped tone straight out, cut 32 ms in by Q74 (the
 * output's mute); the extras: two wooden partials (a free bar's 2.76 and 5.40) and a softer attack.
 * Volts: Q9 and Q8 (the resonators), Q11 (Q62's base, the trig), Q10 (its collector), Q27 (C24). */

#include "otoh_rs_tables.h"

/* A complex multiply of Q15 pairs (real low, imaginary high), rounded and saturated: one CMUL on the Blackfin. cmul_t
 * truncates toward zero (floored, then a negative half one up): a phasor decays to rest, where rounding leaves it a
 * limit cycle (10-20 LSB, which Q62's edge makes heard); four instructions. */
#if defined(__bfin__)
typedef short rs_v2 __attribute__((vector_size(4)));
static inline int32_t cmul(int32_t a, int32_t b) { return (int32_t)__builtin_bfin_cmplx_mul((rs_v2)a, (rs_v2)b); }
static inline int32_t cmul_t(int32_t a, int32_t b)
{
    int32_t z, s;
    __asm__("A1 = %[a].L * %[b].H, A0 = %[a].L * %[b].L (W32);\n\t"
            "%[z].H = (A1 += %[a].H * %[b].L), %[z].L = (A0 -= %[a].H * %[b].H) (T);\n\t"
            "%[s] = %[z] >>> 15 (V);\n\t"
            "%[z] = %[z] -|- %[s];"
            : [z] "=&d"(z), [s] "=&d"(s)
            : [a] "d"(a), [b] "d"(b)
            : "A0", "A1");
    return z;
}
/* A 16 x 16 -> 32 integer multiply: one instruction (imul is a fractional one and a shift). */
static inline int32_t im16(int32_t a, int32_t b) { return __builtin_bfin_mulhisill((rs_v2)a, (rs_v2)b); }
#else
static inline int32_t cmul(int32_t a, int32_t b)
{
    int32_t ar = (int16_t)a, ai = a >> 16, br = (int16_t)b, bi = b >> 16;
    int32_t re = sat16((ar * br - ai * bi + 0x4000) >> 15), im = sat16((ar * bi + ai * br + 0x4000) >> 15);
    return (int32_t)((uint32_t)(uint16_t)re | (uint32_t)im << 16);
}
static inline int32_t cmul_t(int32_t a, int32_t b)
{
    int32_t ar = (int16_t)a, ai = a >> 16, br = (int16_t)b, bi = b >> 16;
    int32_t re = sat16((ar * br - ai * bi) >> 15), im = sat16((ar * bi + ai * br) >> 15);
    re += re < 0;
    im += im < 0;
    return (int32_t)((uint32_t)(uint16_t)re | (uint32_t)im << 16);
}
static inline int32_t im16(int32_t a, int32_t b) { return (int32_t)(int16_t)a * (int16_t)b; }
#endif

/* x added to a pair's real part (saturating). */
static inline int32_t rs_addre(int32_t z, int32_t x)
{
    return (int32_t)(((uint32_t)z & 0xffff0000u) | (uint16_t)A16(z, x));
}

/* A dial's distance from noon as a signed Q16 fraction of its half: -1 (0) .. 0 (128) .. +1 (255). */
static int32_t rs_half(int32_t d)
{
    int32_t x = d - (int32_t)ATT_HALF;
    return (x * (x < 0 ? 255 : 257)) >> 7;
}

/* The pitch factor (Q16, with the host's tuning, x 2.5 at most): P1 +-1 octave, noon exact. */
static uint32_t rs_kp(const uint32_t *params, uint32_t k16)
{
    uint32_t kp = ((k16 >> 2) * (exp2q((dial(params[OPZ_P_P1]) - (int32_t)ATT_HALF) << 1) >> 2)) >> 12;
    return kp > 163840u ? 163840u : kp;
}

/* A pole pair at th (Q15 rad, under 2) with r = e^-u (u Q15): r e^(i th) as a Q15 pair (r cos low, r sin high), by
 * the series of cos and sin of th (of its half, squared, from 0.98 rad on). Per block, when a dial moved. */
__attribute__((noinline)) __attribute__((optimize("Os"))) static int32_t rs_rot(int32_t th, int32_t u)
{
    int half = th >= 32112;
    if (half) th >>= 1;
    int32_t t = M16(th, th), t2 = M16(t, t);
    int32_t sn = th - M16(M16(t, th), 5461) + M16(M16(t2, th), 273);                 /* th - th^3 / 6 + th^5 / 120 */
    int32_t cs = 32767 - (t >> 1) + M16(t2, 1365) - M16(M16(t2, t), 46);              /* 1 - th^2 / 2 + .. */
    if (half) {
        int32_t c2 = M16(cs, cs) - M16(sn, sn);
        sn = M16(cs, sn) << 1;
        cs = c2;
    }
    int32_t u15 = clampi(u, 0, 32767), r = 32767 - u15 + (M16(u15, u15) >> 1);   /* e^-u */
    return (int32_t)((uint32_t)(uint16_t)M16(r, cs) | (uint32_t)M16(r, sn) << 16);
}

/* The angle of inc (Q32 a sample, up to 0.31) in Q15 rad. */
static int32_t rs_th(uint32_t inc)
{
    return (int32_t)((((inc > 0x50000000u ? 0x50000000u : inc) >> 12) * 12868u) >> 16);
}

/* IC21's angle a sample at the pitch factor 1 (Q18 rad: 2 pi 2^18 / (16 x 44100) a Q4 Hz), the others' ratios to it
 * (Q14) and their pi / Q over 2 pi (u = th x that, Q16) */
#define RS_TH1 ((RS_HZ4_1 * 152986 + 32768) >> 16)
#define RS_RQ(hz4) ((((hz4) << 14) + RS_HZ4_1 / 2) / RS_HZ4_1)
#define RS_UQ(piq) (((piq) * 10430) >> 16)
/* 2^31 / (R317's conductance, plus R318's and R320's): along a chord between (P2's 0 and 255 against noon's) */
#define RS_GS (RS_G317 + RS_G318 + RS_G320)
#define RS_INV0 ((int32_t)((1u << 31) / RS_G317))
#define RS_INV1 ((int32_t)((1u << 31) / RS_GS))
#define RS_INVK (((RS_INV0 - RS_INV1) * 4096 + (RS_G318 + RS_G320) / 2) / (RS_G318 + RS_G320))

/* RS's coefficients when a dial or the tuning moved: P1 tunes the resonators and the high-passes with them (the rim
 * transposed); Decay the ring, C24's discharge (x 1/4 .. 8) and the resonators' Q (x 0.7 .. 3 and 2.3); P2 the
 * balance, from IC21 alone (0) through the 808's mix (noon: R318 against R320 into R317) to IC20a alone (255). */
__attribute__((noinline)) __attribute__((optimize("Os"))) static void rs_coefs(RsK *k, const uint32_t *params,
                                                                              uint32_t k16)
{
    uint32_t d1 = (uint32_t)dial(params[OPZ_P_P1]), d2 = (uint32_t)dial(params[OPZ_P_P2]);
    uint32_t dd = (uint32_t)dial(params[OPZ_P_DECAY]);
    if ((d1 << 16 | dd) != k->key0 || k16 != k->key1) {
        k->key0 = d1 << 16 | dd;
        k->key1 = k16;
        uint32_t kp = rs_kp(params, k16);
        int32_t x = rs_half((int32_t)dd);
        int32_t q1 = x > 0 ? (x * 13107) >> 13 : x >> 1, q2 = x > 0 ? (x * 19661) >> 14 : x >> 1;   /* 1.6, 1.2; 0.5 */
        uint32_t m1 = exp2q(-q1), m2 = exp2q(-q2);   /* 1 / Q's factor (Q16) */
        uint32_t t1 = (RS_TH1 * (kp >> 2)) >> 14;     /* Q18 */
        uint32_t t2 = (t1 * RS_RQ(RS_HZ4_2)) >> 14, th = (t1 * RS_RQ(RS_HZ4_HP)) >> 14;
        uint32_t to = (t1 * RS_RQ(RS_HZ4_O)) >> 14;
        k->w1 = rs_rot((int32_t)(t1 + 4) >> 3, (int32_t)((t1 * ((RS_UQ(RS_PIQ_1) * m1) >> 16)) >> 19));
        k->w2 = rs_rot((int32_t)(t2 + 4) >> 3, (int32_t)((t2 * ((RS_UQ(RS_PIQ_2) * m2) >> 16)) >> 19));
        /* the inputs' gains, G (1 - r^2) / (2 r sin th) = G sinh(u) / sin th ~ G / 2Q (1 + th^2 / 6) */
        int32_t a1 = (int32_t)(t1 + 4) >> 3, a2 = (int32_t)(t2 + 4) >> 3;
        int32_t b1 = (int32_t)((RS_B1 * m1) >> 16), b2 = (int32_t)((RS_B2 * m2) >> 16);
        k->b1 = (int16_t)(b1 + M16(b1, M16(M16(a1, a1), 5461)));
        k->b2 = (int16_t)(b2 + M16(b2, M16(M16(a2, a2), 5461)));
        int32_t wh = rs_rot((int32_t)(th + 4) >> 3, (int32_t)((th * RS_UQ(RS_PIQ_HP)) >> 19));
        int32_t hc = (int16_t)wh, hs = wh >> 16;
        int32_t hq = (hc * hc + hs * hs) >> 15;   /* r^2, Q15 */
        k->ha = (int16_t)hc;                        /* r cos in Q15: 2 r cos in Q14 */
        k->hb = (int16_t)(hq >> 1);
        k->hx = (int16_t)((((32768 + 2 * hc + hq) >> 3) * RS_GH) >> 16);   /* (1 + 2 r cos + r^2) / 4 x the level */
        int32_t wo = (int32_t)(to + 4) >> 3, wo2 = M16(wo, wo);   /* e^-w: its series */
        k->ao = (int16_t)(32767 - wo + (wo2 >> 1) - M16(wo2, M16(wo, 5461)));
        uint32_t ud = (RS_UDIS * (exp2q(-(x > 0 ? 3 * x : 2 * x)) >> 4)) >> 20;   /* 1 - e^-u (Q16) */
        k->kd = (int16_t)(ud - ((ud * ud) >> 17));
    }
    if (d2 != k->key2) {
        k->key2 = d2;
        /* the balance: R318's and R320's conductances x s1, s2 against R317's; the gains Q17 (IC20a's x 2: a bit
         * finer) */
        int32_t c1 = d2 <= ATT_HALF ? RS_G318 : ((((65535 - (int32_t)d2) * 32896) >> 15) * RS_G318) >> 15;
        int32_t c2 = d2 >= ATT_HALF ? RS_G320 : ((((int32_t)d2 * 32640) >> 15) * RS_G320) >> 15;
        int32_t sum = RS_G317 + c1 + c2, inv = RS_INV0 - (((sum - RS_G317) * RS_INVK) >> 12);
        k->g1 = (int16_t)((c1 * inv) >> 14);
        k->g2 = (int16_t)((c2 * inv) >> 13);
        k->kc = (int16_t)((sum * RS_KC) >> 20);
    }
}

/* theta: where R108 x Q62's current meets C24 (VT ln(E / (R108 hFE Ib))), Q11 volts; under 1 mV of C24, shut. */
__attribute__((noinline)) static int32_t rs_theta(int32_t E)
{
    if (E < (1 << 17)) return -8192;
    return imul(clampi(log2_q8((uint32_t)E) - RS_LK, -32767, 32767), RS_THK) >> 15;
}

/* The trig's drive into d while it lasts (its edge on C111 over D62, or IC21's input not yet back at rest), 16 samples
 * at a time: a word a sample, IC21's input G (u - u2) low and its direct path to Q62's base u / 4 high (u: the edge
 * through D62, Q11 volts). Returns the samples written (0, 16 .. 64). */
__attribute__((noinline)) static int rs_pre(Rim *r, uint32_t *d)
{
    int32_t x1 = r->v.r.x1, u1 = r->v.r.u1, u2 = r->v.r.u2, b1 = r->v.r.k.b1, j = 0;
#if defined(__bfin__) && !defined(OTOH_NO_ASM)
    /* asm (the same bits as the C: OTOH_NO_ASM) */
    int32_t uu = (int32_t)(((uint32_t)u2 << 16) | (uint16_t)u1), t, g, w;
    int32_t kv = (RS_KIN1 << 16) | RS_VD, kb = (int32_t)(((uint32_t)RS_D1 << 16) | (uint16_t)b1);
    for (; j < OPZ_BLOCK_FRAMES && ((int16_t)x1 > RS_VD || uu); j += 16)
        __asm__ volatile(
            "LSETUP (1f, 2f) LC0 = %[n];\n"
            "1: %[t].L = %[x].L - %[kv].L (S);\n\t"
            "%[t] = MAX (%[t], %[zero]) (V);\n\t"
            "%[t].L = %[t].L * %[kv].H (T);\n\t"
            "%[g].L = %[t].L - %[uu].H (NS);\n\t"
            "%[g] = %[g].L * %[kb].L (IS);\n\t"
            "%[g] = %[g] >>> 12;\n\t"
            "%[uu] = PACK (%[uu].L, %[t].L);\n\t"
            "%[t].L = %[t].L >>> 2;\n\t"
            "%[w] = PACK (%[t].L, %[g].L);\n"
            "2: %[x].L = %[x].L * %[kb].H || [%[pd]++] = %[w];\n\t"
            : [x] "+d"(x1), [uu] "+d"(uu), [t] "=&d"(t), [g] "=&d"(g), [w] "=&d"(w), [pd] "+a"(d)
            : [kv] "d"(kv), [kb] "d"(kb), [zero] "d"(0), [n] "a"(16)
            : "A0", "LC0", "LT0", "LB0", "memory");
    u1 = (int16_t)uu;
    u2 = uu >> 16;
#else
    for (; j < OPZ_BLOCK_FRAMES && (x1 > RS_VD || (u1 | u2)); j += 16) {
        for (int i = 0; i < 16; i++) {
            int32_t u = x1 > RS_VD ? M16(x1 - RS_VD, RS_KIN1) : 0;
            *d++ = (uint32_t)(uint16_t)(im16(u - u2, b1) >> 12) | (uint32_t)u >> 2 << 16;
            u2 = u1;
            u1 = u;
            x1 = MR16(x1, RS_D1);
        }
    }
#endif
    r->v.r.x1 = (int16_t)x1;
    r->v.r.u1 = (int16_t)u1;
    r->v.r.u2 = (int16_t)u2;
    return j;
}

/* The resonators' m samples into v, as Q62's base's drive (Q11): z1 = z1 w1 (IC21), then its input added (d: none
 * when free), z2 = z2 w2 (IC20a); rounded, or truncated toward zero (tr: their tails, to rest). */
static inline __attribute__((always_inline)) void rs_res_c(Rim *r, int16_t *v, const uint32_t *d, int m, int tr)
{
    const RsK *k = &r->v.r.k;
    int32_t z1 = r->z[0], z2 = r->z[1], w1 = k->w1, w2 = k->w2, g1 = k->g1, g2 = k->g2;
    for (int j = 0; j < m; j++) {
        z1 = tr ? cmul_t(z1, w1) : cmul(z1, w1);
        z2 = tr ? cmul_t(z2, w2) : cmul(z2, w2);
        int32_t ra = z1 >> 16;
        if (d) {
            ra = (int16_t)(ra + ((int32_t)d[j] >> 16));
            z1 = rs_addre(z1, (int16_t)d[j]);
        }
        v[j] = (int16_t)clampi((im16(ra, g1) + im16(z2 >> 16, g2)) >> 15, -32768, 32767);
    }
    r->z[0] = z1;
    r->z[1] = z2;
}

/* Under it (|re| + |im|, both phasors) the resonators' tails go truncated: rounding would hold them in a limit
 * cycle. */
#define RS_ZT 128
static int rs_small(const Rim *r)
{
    int32_t m = 0;
    for (int i = 0; i < 2; i++) {
        int32_t re = (int16_t)r->z[i], im = r->z[i] >> 16;
        m |= (re < 0 ? -re : re) + (im < 0 ? -im : im);
    }
    return m < RS_ZT;
}

#if defined(__bfin__) && !defined(OTOH_NO_ASM)
/* asm (the same bits as the C: OTOH_NO_ASM): the CMULs as the builtin's (cmul_t's steps in the tail's); each sample's
 * store with the next one's first multiply (the first rewrites v[-1] as it was) */
__attribute__((noinline)) static void rs_res_drive(Rim *r, int16_t *v, const uint32_t *d, int m)
{
    const RsK *k = &r->v.r.k;
    int32_t z1 = r->z[0], z2 = r->z[1], t0, t1;
    int32_t g = (int32_t)(((uint32_t)(uint16_t)k->g2 << 16) | (uint16_t)k->g1);
    int16_t *pv = v - 1;
    __asm__ volatile(
        "%[t0] = W[%[pv]] (X);\n\t"
        "LSETUP (1f, 2f) LC0 = %[n];\n"
        "1: A1 = %[z1].L * %[w1].H, A0 = %[z1].L * %[w1].L (W32) || %[t1] = [%[pd]++];\n\t"
        "%[z1].H = (A1 += %[z1].H * %[w1].L), %[z1].L = (A0 -= %[z1].H * %[w1].H);\n\t"
        "A1 = %[z2].L * %[w2].H, A0 = %[z2].L * %[w2].L (W32) || W[%[pv]++] = %[t0];\n\t"
        "%[z2].H = (A1 += %[z2].H * %[w2].L), %[z2].L = (A0 -= %[z2].H * %[w2].H);\n\t"
        "%[t1].H = %[z1].H + %[t1].H (NS);\n\t"
        "%[z1].L = %[z1].L + %[t1].L (S);\n\t"
        "A0 = %[t1].H * %[g].L;\n"
        "2: %[t0].L = (A0 += %[z2].H * %[g].H) (T);\n\t"
        "W[%[pv]] = %[t0];\n\t"
        : [z1] "+d"(z1), [z2] "+d"(z2), [t0] "=&d"(t0), [t1] "=&d"(t1), [pv] "+a"(pv), [pd] "+a"(d)
        : [w1] "d"(k->w1), [w2] "d"(k->w2), [g] "d"(g), [n] "a"(m)
        : "A0", "A1", "LC0", "LT0", "LB0", "memory");
    r->z[0] = z1;
    r->z[1] = z2;
}
#define RS_FREE(tr)                                                                                    \
    "%[t0] = W[%[pv]] (X);\n\t"                                                                         \
    "LSETUP (1f, 2f) LC0 = %[n];\n"                                                                     \
    "1: A1 = %[z1].L * %[w1].H, A0 = %[z1].L * %[w1].L (W32) || W[%[pv]++] = %[t0];\n\t"               \
    "%[z1].H = (A1 += %[z1].H * %[w1].L), %[z1].L = (A0 -= %[z1].H * %[w1].H)" tr ";\n\t"              \
    "A1 = %[z2].L * %[w2].H, A0 = %[z2].L * %[w2].L (W32);\n\t"                                         \
    "%[z2].H = (A1 += %[z2].H * %[w2].L), %[z2].L = (A0 -= %[z2].H * %[w2].H)" tr ";\n\t"
#define RS_FREE_END                                                                                    \
    "A0 = %[z1].H * %[g].L;\n"                                                                          \
    "2: %[t0].L = (A0 += %[z2].H * %[g].H) (T);\n\t"                                                    \
    "W[%[pv]] = %[t0];\n\t"                                                                             \
    : [z1] "+d"(z1), [z2] "+d"(z2), [t0] "=&d"(t0), [pv] "+a"(pv)                                       \
    : [w1] "d"(k->w1), [w2] "d"(k->w2), [g] "d"(g), [n] "a"(m)                                          \
    : "A0", "A1", "LC0", "LT0", "LB0", "memory"
__attribute__((noinline)) static void rs_res_free(Rim *r, int16_t *v, int m)
{
    const RsK *k = &r->v.r.k;
    int32_t z1 = r->z[0], z2 = r->z[1], t0;
    int32_t g = (int32_t)(((uint32_t)(uint16_t)k->g2 << 16) | (uint16_t)k->g1);
    int16_t *pv = v - 1;
    __asm__ volatile(RS_FREE("") RS_FREE_END);
    r->z[0] = z1;
    r->z[1] = z2;
}
__attribute__((noinline)) static void rs_res_tail(Rim *r, int16_t *v, int m)
{
    const RsK *k = &r->v.r.k;
    int32_t z1 = r->z[0], z2 = r->z[1], t0;
    int32_t g = (int32_t)(((uint32_t)(uint16_t)k->g2 << 16) | (uint16_t)k->g1);
    int16_t *pv = v - 1;
    __asm__ volatile(RS_FREE(" (T)")
                     "%[t0] = %[z1] >>> 15 (V);\n\t"
                     "%[z1] = %[z1] -|- %[t0];\n\t"
                     "%[t0] = %[z2] >>> 15 (V);\n\t"
                     "%[z2] = %[z2] -|- %[t0];\n\t"
                     RS_FREE_END);
    r->z[0] = z1;
    r->z[1] = z2;
}
#undef RS_FREE
#undef RS_FREE_END
#else
__attribute__((noinline)) static void rs_res_drive(Rim *r, int16_t *v, const uint32_t *d, int m)
{
    rs_res_c(r, v, d, m, 0);
}
__attribute__((noinline)) static void rs_res_free(Rim *r, int16_t *v, int m) { rs_res_c(r, v, 0, m, 0); }
__attribute__((noinline)) static void rs_res_tail(Rim *r, int16_t *v, int m) { rs_res_c(r, v, 0, m, 1); }
#endif

/* C120 charged over 16 samples of the base's drive v from cq (its charge, Q11): the drive over it (a Q11 sum); *wm the
 * lowest under it. */
#if defined(__bfin__) && !defined(OTOH_NO_ASM)
__attribute__((noinline)) static int32_t rs_up(const int16_t *v, int32_t cq, int32_t *wm)
{
    /* asm (the same bits as the C: OTOH_NO_ASM): two samples a step */
    int32_t cq2 = (int32_t)(((uint32_t)cq << 16) | (uint16_t)cq), m2 = (int32_t)(((uint32_t)*wm << 16) | (uint16_t)*wm);
    int32_t vv, t, up;
    __asm__ volatile(
        "A1 = A0 = 0;\n\t"
        "%[vv] = [%[pv]++];\n\t"
        "LSETUP (1f, 2f) LC0 = %[n];\n"
        "1: %[t] = %[vv] -|- %[cq] (S) || %[vv] = [%[pv]++];\n\t"
        "%[m] = MIN (%[m], %[t]) (V);\n\t"
        "%[t] = MAX (%[t], %[zero]) (V);\n"
        "2: A1 += %[t].H * %[one].L, A0 += %[t].L * %[one].L (IS);\n\t"
        "A0 += A1;\n\t"
        "%[up] = A0 (IS);\n\t"
        : [vv] "=&d"(vv), [t] "=&d"(t), [m] "+d"(m2), [up] "=&q0"(up), [pv] "+a"(v)
        : [cq] "d"(cq2), [zero] "d"(0), [one] "d"(1), [n] "a"(8)
        : "A0", "A1", "LC0", "LT0", "LB0", "memory");
    int32_t lo = (int16_t)m2, hi = m2 >> 16;
    *wm = lo < hi ? lo : hi;
    return up;
}
#else
__attribute__((noinline)) static int32_t rs_up(const int16_t *v, int32_t cq, int32_t *wm)
{
    int32_t up = 0, m = *wm;
    for (int j = 0; j < 16; j++) {
        int32_t w = clampi(v[j] - cq, -32768, 32767);
        up += w > 0 ? w : 0;
        m = w < m ? w : m;
    }
    *wm = m;
    return up;
}
#endif

/* Q62's collector at 2x for 16 samples of its base's drive v into o (the midpoint, then the sample; o[-1] the last
 * one, e): C24 (eq, Q10) along a linear edge under theta plus C120's charge (tc, Q11), nothing over it; it rises at
 * once and falls at the collector's rate. Returns the sum of its 16 samples (for C24's discharge). */
#if defined(__bfin__) && !defined(OTOH_NO_ASM)
#define RS_GATE(x, p)                                                         \
    "%[t0].L = %[kt].L - %[t0].L (S);\n\t"                                    \
    "%[t0].H = (A1 = %[t0].L * %[kq].H) (IS);\n\t"                            \
    "%[t0] = MAX (%[t0], %[zo]) (V);\n\t"                                     \
    "%[t0].L = %[t0].H * %[kq].L (T);\n\t"                                    \
    "%[t1].L = %[t0].L - %[e].L (NS);\n\t"                                    \
    "%[t1].L = %[t1].L * %[kt].H (T);\n\t"                                    \
    "%[t1].L = %[t1].L + %[e].L (NS);\n\t"                                    \
    "%[e] = MAX (%[t1], %[t0]) (V);\n\t"                                      \
    "%[t0].L = %[kt].L - %[" x "].L (S) || W[%[po]++] = %[e];\n\t"            \
    "%[t0].H = (A1 = %[t0].L * %[kq].H) (IS);\n\t"                            \
    "%[t0] = MAX (%[t0], %[zo]) (V);\n\t"                                     \
    "%[t0].L = %[t0].H * %[kq].L (T);\n\t"                                    \
    "%[t1].L = %[t0].L - %[e].L (NS);\n\t"                                    \
    "%[t1].L = %[t1].L * %[kt].H (T);\n\t"                                    \
    "%[t1].L = %[t1].L + %[e].L (NS);\n\t"                                    \
    "%[e] = MAX (%[t1], %[t0]) (V);\n\t"
__attribute__((noinline)) static int32_t rs_gate16(Rim *r, const int16_t *v, int16_t *o, int32_t tc, int32_t eq)
{
    /* asm (the same bits as the C: OTOH_NO_ASM), two samples a step (x and its last, p, swap); each store with the next
     * step (the first rewrites o[-1] as it was); e's high half is left over (only its low half is read) */
    int32_t e = r->v.r.e, p = r->v.r.vp, x, t0, t1;
    int32_t kq = (int32_t)(((uint32_t)RS_SDK << 16) | (uint16_t)eq);
    int32_t kt = (int32_t)(((uint32_t)RS_KF << 16) | (uint16_t)tc);
    o--;
    __asm__ volatile(
        "A0 = 0;\n\t"
        "%[x] = W[%[pv]++] (X);\n\t"
        "LSETUP (1f, 2f) LC0 = %[n];\n"
        "1: %[t0] = %[x] + %[p] (NS) || W[%[po]++] = %[e];\n\t"
        "%[t0] = %[t0] >>> 1;\n\t"
        RS_GATE("x", "p")
        "A0 += %[e].L * %[zo].L (IS) || %[p] = W[%[pv]++] (X);\n\t"
        "%[t0] = %[p] + %[x] (NS) || W[%[po]++] = %[e];\n\t"
        "%[t0] = %[t0] >>> 1;\n\t"
        RS_GATE("p", "x")
        "2: A0 += %[e].L * %[zo].L (IS) || %[x] = W[%[pv]++] (X);\n\t"
        "W[%[po]] = %[e];\n\t"
        "%[t0] = A0 (IS);\n\t"
        : [e] "+d"(e), [p] "+d"(p), [x] "=&d"(x), [t0] "=&q0"(t0), [t1] "=&d"(t1), [pv] "+a"(v), [po] "+a"(o)
        : [kt] "d"(kt), [kq] "d"(kq), [zo] "d"(1), [n] "a"(8)
        : "A0", "A1", "LC0", "LT0", "LB0", "memory");
    r->v.r.e = (int16_t)e;
    r->v.r.vp = p;
    return t0;
}
#undef RS_GATE
#else
__attribute__((noinline)) static int32_t rs_gate16(Rim *r, const int16_t *v, int16_t *o, int32_t tc, int32_t eq)
{
    int32_t e = (int16_t)r->v.r.e, vp = r->v.r.vp, se = 0;
    for (int j = 0; j < 16; j++) {
        int32_t x = v[j];
        for (int h = 0; h < 2; h++) {
            int32_t xx = h ? x : (vp + x) >> 1;
            int32_t z = clampi(im16(S16(tc, xx), RS_SDK), 0, 32767), t = M16(z, eq);
            int32_t f = (int16_t)(e + M16((int16_t)(t - e), RS_KF));
            e = f > t ? f : t;
            *o++ = (int16_t)e;
        }
        se += e;
        vp = x;
    }
    r->v.r.e = e;
    r->v.r.vp = vp;
    return se;
}
#endif

/* The collector back to 44.1 kHz (a 7-tap half-band, [-1 0 9 16 9 0 -1] / 32, over w's words: a midpoint low, a
 * sample high) and through the 255 Hz high-pass into x (Q10; its 16-bit deadband's offset is the 541 Hz high-pass' to
 * take out). */
#if defined(__bfin__) && !defined(OTOH_NO_ASM)
#define RS_DEC(a, b, c, d)                                                             \
    "%[t].L = %[hs].L - %[hs].H (S) || W[%[px]++] = %[hs];\n\t"                        \
    "A1 = %[" c "].L * %[k].L || %[" d "] = [%[pw]++];\n\t"                             \
    "A1 += %[" c "].H * %[k].H;\n\t"                                                   \
    "A1 += %[" b "].H * %[k].H;\n\t"                                                   \
    "A1 -= %[" a "].H * %[ka].L;\n\t"                                                  \
    "%[hs].H = (A1 -= %[" d "].H * %[ka].L) (T);\n\t"                                  \
    "%[t].L = %[t].L + %[hs].H (S);\n"
__attribute__((noinline)) static void rs_dec(Rim *r, const uint32_t *w, int16_t *x)
{
    /* asm (the same bits as the C: OTOH_NO_ASM), four outputs a step (the window's words rotate); each output's store
     * with the next one (the first rewrites x[-1]: free). No store reads a register its bundle's first op writes (the
     * simulator writes it first) */
    int32_t hs = (int32_t)(((uint32_t)r->v.r.y1 << 16) | (uint16_t)r->v.r.z1), a, b, c, d, t;
    int32_t ka = (int32_t)(((uint32_t)r->v.r.k.ao << 16) | 1024u);
    x--;
    __asm__ volatile(
        "%[a] = [%[pw]++];\n\t"
        "%[b] = [%[pw]++];\n\t"
        "%[c] = [%[pw]++];\n\t"
        "LSETUP (1f, 2f) LC0 = %[n];\n"
        "1: "
        RS_DEC("a", "b", "c", "d") "%[hs].L = %[t].L * %[ka].H (T);\n\t"
        RS_DEC("b", "c", "d", "a") "%[hs].L = %[t].L * %[ka].H (T);\n\t"
        RS_DEC("c", "d", "a", "b") "%[hs].L = %[t].L * %[ka].H (T);\n\t"
        RS_DEC("d", "a", "b", "c") "2: %[hs].L = %[t].L * %[ka].H (T);\n\t"
        "W[%[px]] = %[hs];\n\t"
        : [hs] "+d"(hs), [a] "=&d"(a), [b] "=&d"(b), [c] "=&d"(c), [d] "=&d"(d), [t] "=&d"(t), [pw] "+a"(w),
          [px] "+a"(x)
        : [k] "d"((9216 << 16) | 16384), [ka] "d"(ka), [n] "a"(OPZ_BLOCK_FRAMES / 4)
        : "A1", "LC0", "LT0", "LB0", "memory");
    r->v.r.y1 = hs >> 16;
    r->v.r.z1 = (int16_t)hs;
}
#undef RS_DEC
#else
__attribute__((noinline)) static void rs_dec(Rim *r, const uint32_t *w, int16_t *x)
{
    int32_t ao = r->v.r.k.ao, x1 = r->v.r.y1, z1 = r->v.r.z1;
    for (int n = 0; n < OPZ_BLOCK_FRAMES; n++) {
        int32_t c = (int32_t)w[n + 2], s = 16 * (int16_t)c + 9 * ((c >> 16) + ((int32_t)w[n + 1] >> 16));
        int32_t xx = clampi((s - ((int32_t)w[n] >> 16) - ((int32_t)w[n + 3] >> 16)) >> 5, -32768, 32767);
        z1 = M16(ao, A16(S16(z1, x1), xx));
        x1 = xx;
        x[n] = (int16_t)z1;
    }
    r->v.r.y1 = x1;
    r->v.r.z1 = z1;
}
#endif

/* x through the 541 Hz high-pass x the level (its feedback exact to Q28: the remainders under its 16-bit outputs, Q14
 * of s_buf, carried, and 1 Q28 LSB added a sample: the floors' drift would hold its rest a LSB under zero; the input
 * at Q9, its second difference in 16 bits) and the master's low-pass, y1 + a2 ((y2 + y)
 * / 2 - y1) (with y1's remainder) into s_buf. */
#if defined(__bfin__) && !defined(OTOH_NO_ASM)
__attribute__((noinline)) static void rs_hp(Rim *r, const int16_t *x)
{
    /* asm (the same bits as the C: OTOH_NO_ASM): the next input's load and this output's store with the last steps */
    const RsK *k = &r->v.r.k;
    int32_t hh = r->v.r.hh, yr1 = r->v.r.yy, yr2 = r->v.r.rr, t0, t1, t2;
    int32_t ka = (int32_t)(((uint32_t)(uint16_t)k->ha << 16) | (uint16_t)k->hx);
    int32_t kb = (int32_t)(((uint32_t)RS_A2 << 16) | (uint16_t)k->hb);
    fract32 *py = s_buf;
    __asm__ volatile(
        "%[t1] = W[%[px]++] (X);\n\t"
        "LSETUP (1f, 2f) LC0 = %[n];\n"
        "1: %[t1] = %[t1] >>> 1;\n\t"
        "%[t2].L = %[t1].L + %[hh].L (NS);\n\t"
        "%[t2].L = %[t2].L - %[hh].H (NS);\n\t"
        "%[t2].L = %[t2].L - %[hh].H (NS);\n\t"
        "%[hh] = PACK (%[t1].L, %[hh].H);\n\t"
        "A0 = %[t2].L * %[ka].L (IS);\n\t"
        "A1 = %[yr1].L * %[ka].H, A0 += %[yr1].H * %[ka].H (IS);\n\t"
        "A1 -= %[yr2].L * %[kb].L, A0 -= %[yr2].H * %[kb].L (IS);\n\t"
        "A1 = A1 >>> 14;\n\t"
        "A0 += A1;\n\t"
        "%[t0] = A0 (IS);\n\t"
        "%[t0] += 1;\n\t"
        "%[t2] = %[t0] >>> 14;\n\t"
        "%[t1] = %[t0] << 18;\n\t"
        "%[t1] = %[t1] >> 18;\n\t"
        "A0 = %[yr1];\n\t"
        "A0 += %[yr2].H * %[kb].H (IS);\n\t"
        "A0 += %[t2].L * %[kb].H (IS);\n\t"
        "A0 -= %[yr1].H * %[kb].H;\n\t"
        "%[t0] = A0 (ISS2);\n\t"
        "%[yr2] = PACK (%[yr1].H, %[yr1].L) || [%[py]++] = %[t0];\n"
        "2: %[yr1] = PACK (%[t2].L, %[t1].L) || %[t1] = W[%[px]++] (X);\n\t"
        : [hh] "+d"(hh), [yr1] "+d"(yr1), [yr2] "+d"(yr2), [t0] "=&q0"(t0), [t1] "=&d"(t1), [t2] "=&d"(t2),
          [px] "+a"(x), [py] "+a"(py)
        : [ka] "d"(ka), [kb] "d"(kb), [n] "a"(OPZ_BLOCK_FRAMES)
        : "A0", "A1", "LC0", "LT0", "LB0", "memory");
    r->v.r.hh = hh;
    r->v.r.yy = yr1;
    r->v.r.rr = yr2;
}
#else
__attribute__((noinline)) static void rs_hp(Rim *r, const int16_t *x)
{
    const RsK *k = &r->v.r.k;
    int32_t ha = k->ha, hb = k->hb, hx = k->hx, hh = r->v.r.hh, yr1 = r->v.r.yy, yr2 = r->v.r.rr;
    int32_t h1 = hh >> 16, h2 = (int16_t)hh, y1 = yr1 >> 16, r1 = (int16_t)yr1, y2 = yr2 >> 16, r2 = (int16_t)yr2;
    for (int n = 0; n < OPZ_BLOCK_FRAMES; n++) {
        int32_t x9 = x[n] >> 1, t = (int16_t)(x9 + h2 - h1 - h1);
        int32_t Y = t * hx + y1 * ha - y2 * hb + ((r1 * ha - r2 * hb) >> 14) + 1, y = (int16_t)(Y >> 14);
        int32_t s = y1 * (65536 - 2 * RS_A2) + RS_A2 * (y2 + y) + r1;   /* the master's low-pass, Q30 */
        s_buf[n] = s > 0x3fffffff ? 0x7fffffff : s < -0x40000000 ? (int32_t)0x80000000u : s * 2;
        h2 = h1;
        h1 = (int16_t)x9;
        y2 = y1;
        r2 = r1;
        y1 = y;
        r1 = (int16_t)((uint32_t)Y << 18 >> 18);
    }
    r->v.r.hh = (int32_t)((uint32_t)h1 << 16 | (uint16_t)h2);
    r->v.r.yy = (int32_t)((uint32_t)y1 << 16 | (uint16_t)r1);
    r->v.r.rr = (int32_t)((uint32_t)y2 << 16 | (uint16_t)r2);
}
#endif

/* ---- claves ---- */

/* CL's coefficients when the pitch, P2 or Decay moved: the tone's and the partials' rotations (P1 their pitch; Decay
 * the decay x 0.66 .. 2.8), the partials' levels (P2 above noon: up to -6 and -12 dB, faded out near 13 kHz), the
 * attack's step (P2 under noon: up to 3 ms), the mute's time (Decay: 3 .. 260 ms). */
static const uint16_t s_cl_mul[3] = { 256, 706, 1383 };   /* the partials' ratios (Q8) */

__attribute__((noinline)) __attribute__((optimize("Os"))) static void cl_coefs(ClK *k, const uint32_t *params,
                                                                              uint32_t k16)
{
    uint32_t d1 = (uint32_t)dial(params[OPZ_P_P1]), d2 = (uint32_t)dial(params[OPZ_P_P2]);
    uint32_t dd = (uint32_t)dial(params[OPZ_P_DECAY]);
    if ((d1 << 16 | dd) == k->key0 && d2 == k->key1 && k16 == k->key2) return;
    k->key0 = d1 << 16 | dd;
    k->key1 = d2;
    k->key2 = k16;
    uint32_t kp = k->kp = rs_kp(params, k16);
    uint32_t inc = hz4_inc(CL_HZ4, kp), ii = 0;
    int32_t x = rs_half((int32_t)dd);
    uint32_t u = mulsat(CL_U, exp2q(x > 0 ? -((x * 3) >> 1) : -((x * 19661) >> 15)));   /* x 2^1.5x; 2^0.6x */
    static const uint16_t um[3] = { 256, 563, 1024 };   /* the partials decay 2.2 and 4 times as fast */
    for (int i = 0; i < 3; i++) {
        ii = mulsat(inc, s_cl_mul[i] << 8);
        k->w[i] = rs_rot(rs_th(ii), (int32_t)(mulsat(u, um[i] << 8) >> 9));
    }
    int32_t w = d2 > ATT_HALF ? (((int32_t)d2 - (int32_t)ATT_HALF) * 257) >> 9 : 0;   /* 0 .. 16383 */
    k->g2 = (int16_t)(mulsat(inc, s_cl_mul[1] << 8) >= 0x50000000u ? 0 : w);
    k->g3 = (int16_t)(ii >= 0x50000000u ? 0
                      : ii <= 0x4c000000u ? w >> 1 : (((0x50000000u - ii) >> 11) * (uint32_t)w) >> 16);
    k->ia = (int16_t)(d2 >= ATT_HALF ? 32767
                      : clampi((int32_t)(div1((((ATT_HALF - d2) * 132u) >> 15) + 1u) >> 16), 1, 32767));
    k->tm = mulsat(CL_TM, exp2q(x > 0 ? 3 * x : (x * 216269) >> 16));   /* x 2^3x; 2^3.3x */
}

/* The hit's first block: the tone (and the partials, at its swing, from their peak) a sample before it (the host's
 * tuning is known from here on): a r^-1 e^(i (ph - th)). */
__attribute__((noinline)) __attribute__((optimize("Os"))) static void cl_hit(State *s, uint32_t kp)
{
    Rim *r = &s->u.rs;
    const ClK *k = &r->v.c.k;
    fract32 acc = s->acc;
    int32_t a = acc3(s_rs_acc, 0, acc);
    uint32_t ph = (uint32_t)acc3(s_rs_acc, 1, acc), inc = hz4_inc(CL_HZ4, kp);
    for (int i = 0; i < 3; i++) {
        uint32_t p = (i ? 0x40000000u : ph) - mulsat(inc, s_cl_mul[i] << 8);
        int32_t rc = (int16_t)k->w[i], rs = k->w[i] >> 16;
        int32_t ir = (196608 - ((rc * rc + rs * rs) >> 14)) >> 1;   /* 1 / r ~ (3 - r^2) / 2 (Q16) */
        int32_t re = ((mul16(a, sine(p + 0x40000000u) >> 16) >> 16) * ir) >> 16;
        int32_t im = ((mul16(a, sine(p) >> 16) >> 16) * ir) >> 16;
        r->z[i] = (int32_t)((uint32_t)(uint16_t)re | (uint32_t)im << 16);
    }
    r->v.c.a = (int16_t)a;
    r->v.c.gf = 32767 - CL_MM;
    r->v.c.gs = CL_MM;
    r->v.c.ga = k->ia == 32767 ? 32767 : 0;
}

/* n samples of the tone and the partials into o, times the attack's gain (and the mute's, mute); their tails
 * truncated toward zero (tr: to rest, rounding would leave them a limit cycle). */
static inline __attribute__((always_inline)) int32_t cl_run(Rim *r, fract32 *o, int n, int mute, int tr)
{
    const ClK *k = &r->v.c.k;
    int32_t z0 = r->z[0], z1 = r->z[1], z2 = r->z[2], w0 = k->w[0], w1 = k->w[1], w2 = k->w[2], g2 = k->g2, g3 = k->g3;
    int32_t ga = r->v.c.ga, ia = k->ia, gf = r->v.c.gf, gs = r->v.c.gs, pk = 0;
    for (int j = 0; j < n; j++) {
        z0 = tr ? cmul_t(z0, w0) : cmul(z0, w0);
        z1 = tr ? cmul_t(z1, w1) : cmul(z1, w1);
        z2 = tr ? cmul_t(z2, w2) : cmul(z2, w2);
        int32_t v = (z0 >> 16) + ((im16(z1 >> 16, g2) + im16(z2 >> 16, g3)) >> 15), g = ga;
        ga = ga + ia > 32767 ? 32767 : ga + ia;
        if (mute) {
            g = M16(g, gf + gs);
            gf = M16(gf, CL_MF);
            gs = M16(gs, CL_MS);
        }
        int32_t sv = mul16(clampi(v, -32767, 32767), g);
        o[j] = sv;
        pk |= sv ^ (sv >> 31);
    }
    r->z[0] = z0;
    r->z[1] = z1;
    r->z[2] = z2;
    r->v.c.ga = (int16_t)ga;
    r->v.c.gf = (int16_t)gf;
    r->v.c.gs = (int16_t)gs;
    return pk;
}

__attribute__((noinline)) static int32_t cl_open(Rim *r, fract32 *o, int n) { return cl_run(r, o, n, 0, 0); }
__attribute__((noinline)) static int32_t cl_muted(Rim *r, fract32 *o, int n) { return cl_run(r, o, n, 1, 0); }
__attribute__((noinline)) static int32_t cl_open_t(Rim *r, fract32 *o, int n) { return cl_run(r, o, n, 0, 1); }
__attribute__((noinline)) static int32_t cl_muted_t(Rim *r, fract32 *o, int n) { return cl_run(r, o, n, 1, 1); }

/* The phasors under their tails' edge (|re| + |im| < 256 each). */
static int cl_small(const Rim *r)
{
    int32_t m = 0;
    for (int i = 0; i < 3; i++) {
        int32_t re = (int16_t)r->z[i], im = r->z[i] >> 16;
        m |= (re < 0 ? -re : re) + (im < 0 ? -im : im);
    }
    return m < 256;
}

/* CL's block: the tone and the partials, the onset's first two samples band-limited (the 808's step), the attack,
 * the mute from its time on. 0: over. */
__attribute__((noinline)) static int cl_block(State *s, const uint32_t *params, uint32_t k16)
{
    Rim *r = &s->u.rs;
    cl_coefs(&r->v.c.k, params, k16);
    if (!s->pos) {
        cl_hit(s, r->v.c.k.kp);
        int32_t a = r->v.c.a, ga = r->v.c.ga, ia = r->v.c.k.ia;
        cl_open(r, s_buf, OPZ_BLOCK_FRAMES);
        s_buf[0] = opz_add_q31(s_buf[0], mul16((a * -27066) >> 15, ga));   /* the onset: -0.83 a, -0.25 a */
        s_buf[1] = opz_add_q31(s_buf[1], mul16((a * -8192) >> 15, ga + ia > 32767 ? 32767 : ga + ia));
        return 1;
    }
    int32_t m = clampi((int32_t)(r->v.c.k.tm - s->pos), 0, OPZ_BLOCK_FRAMES), pk = 0, tr = cl_small(r);
    if (m) pk = (tr ? cl_open_t : cl_open)(r, s_buf, m);
    if (m < OPZ_BLOCK_FRAMES) pk |= (tr ? cl_muted_t : cl_muted)(r, s_buf + m, OPZ_BLOCK_FRAMES - m);
    return pk >= silence_level();
}

/* ---- the hit and the block ---- */

__attribute__((noinline)) __attribute__((optimize("Os"))) static void rs_start(State *s, const uint32_t *params)
{
    (void)params;
    Rim *r = &s->u.rs;
    opz_clear(r, sizeof *r);
    if (s->sound == CL) return;   /* its first block starts it */
    r->v.r.k.key2 = ~0u;
    r->v.r.vt = (int16_t)(8888 + opz_mul_q31(s->acc, 20234));   /* the trig: 4.34 V + 9.88 V x the accent (Q11) */
    r->v.r.x1 = r->v.r.vt;
}

/* RS's block: the resonators (the trig's drive while it lasts); Q62's collector at 2x, C24 held over 16-sample chunks
 * (charged while the trig lasts, discharged by the chunk's collector) and C120 charged after each; back to 44.1 kHz
 * and out. 0: over. Scratch: the drive's words in s_buf (till the output), v in s_tmp (and x over it, v[-1] free). */
__attribute__((noinline)) static int rs_block(State *s, const uint32_t *params, uint32_t k16)
{
    if (s->sound == CL) return cl_block(s, params, k16);
    Rim *r = &s->u.rs;
    rs_coefs(&r->v.r.k, params, k16);
    uint32_t w[3 + OPZ_BLOCK_FRAMES], *d = (uint32_t *)s_buf;
    int16_t *v = (int16_t *)s_tmp + 2, *eh = (int16_t *)w;
    uint32_t n0 = s->pos;
    for (int i = 0; i < 6; i++) eh[i] = r->v.r.eb[i];
    int m0;
    if (!n0) {
        /* the hit: C114's spike into IC20a after its first and third samples (its area over the diode per accent,
         * Q11, times IC20a's input gain) */
        int32_t i2 = im16(acc3(s_rs_acc, 2, s->acc), r->v.r.k.b2) >> 12, m = rs_pre(r, d);
        rs_res_drive(r, v, d, 1);
        r->z[1] = rs_addre(r->z[1], -i2);
        rs_res_drive(r, v + 1, d + 1, 2);
        r->z[1] = rs_addre(r->z[1], i2);
        rs_res_drive(r, v + 3, d + 3, m - 3);
        if (m < OPZ_BLOCK_FRAMES) rs_res_free(r, v + m, OPZ_BLOCK_FRAMES - m);
    } else if ((m0 = rs_pre(r, d))) {
        rs_res_drive(r, v, d, m0);
        if (m0 < OPZ_BLOCK_FRAMES) rs_res_free(r, v + m0, OPZ_BLOCK_FRAMES - m0);
    } else if (rs_small(r)) {
        rs_res_tail(r, v, OPZ_BLOCK_FRAMES);
    } else {
        rs_res_free(r, v, OPZ_BLOCK_FRAMES);
    }
    /* C24's charge: the trig less D61 (Q27) */
    int32_t E = r->v.r.E, c = r->v.r.c, wm = 0, ech = (r->v.r.vt - RS_VD) << 16, kd = r->v.r.k.kd;
    for (int q = 0; q < 4; q++) {
        int32_t cq = c >> 18, eq = E >> 17, se = 0;
        int16_t *o = (int16_t *)(w + 3 + 16 * q);
        if (eq || (int16_t)r->v.r.e) {
            se = rs_gate16(r, v + 16 * q, o, rs_theta(E) + cq, eq);
        } else {   /* C24 empty (the hit's first chunk), the collector at rest */
            opz_clear(o, 64);
            r->v.r.vp = v[16 * q + 15];
        }
        c += rs_up(v + 16 * q, cq, &wm) * r->v.r.k.kc;
        if (n0 + 16u * (uint32_t)q < RS_NTRIG && E < ech) E += ((ech - E) >> 16) * RS_KCH;
        E -= ((16 * (E >> 17) - se) * kd) << 1;
        E = E > 0 ? E : 0;
    }
    r->v.r.E = E;
    r->v.r.c = c;
    r->v.r.wm[0] = r->v.r.wm[1];
    r->v.r.wm[1] = (int16_t)clampi(wm, -32768, 0);
    for (int i = 0; i < 6; i++) r->v.r.eb[i] = eh[2 * OPZ_BLOCK_FRAMES + i];
    rs_dec(r, w, v);
    rs_hp(r, v);
    /* over once the output is under the silence and C24 can't make more: under it, or the resonators no longer
     * swinging Q62's base under its edge (two blocks: IC21's cycle), or at rest (C24's slow fall alone is left, a few
     * LSB through the high-passes) */
    int32_t pk = 0, sil = silence_level();
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i += 4) pk |= s_buf[i] ^ (s_buf[i] >> 31);
    if (n0 < 4 * OPZ_BLOCK_FRAMES) return 1;
    if (!(r->z[0] | r->z[1]) && pk < (1 << 20)) return 0;
    return pk >= sil || (E + (E >> 2) >= sil && r->v.r.wm[0] + r->v.r.wm[1] < -4);
}
/* ---- hand clap and maracas ----------------------------------------------------------------------------------
 * The clap (after measurements of TR-808 models): white noise through IC21b's band-pass (a state-variable filter at
 * 1.05 kHz, 1/Q 0.525, its band less 0.057 of its high), then two paths:
 *   the bursts, through the sawtooth's VCA, then high-passed at 3.1 kHz and low-passed at 10.4 kHz: three short teeth
 *   (resets at 11.2, 22.4 and 30.6 ms, each falling ~20 dB plain, ~9 dB at a full accent) and the long last one; their
 *   levels a table every 16 samples (the last tooth every 128);
 *   the room (Q70's "reverb"), low-passed twice at 4.8 kHz and high-passed at 240 Hz, its level a table every 512
 *   samples (1.37 s, then a steady fall);
 *   and the thump: the trig felt through the VCA, a 40 Hz swing over the first 40 ms (36 dB under the bursts at a
 *   full accent, almost none plain).
 * The accent: tables at plain, ACCENT 0.5 and 1, interpolated in dB (bursts +2 .. 3 dB and slower to fall, the room
 * +3.4 dB and longer). P1 moves every filter +-1 octave (each path's RMS kept), P2 the teeth's spread (their times and
 * falls x 0.25 .. 2.5; the last tooth as the 808's), Decay the room (none, the 808's at noon, 3 x longer and +4 dB).
 * The maracas: the noise through a resonant high-pass (the state-variable filter near Nyquist, its high less 1.75 of
 * its band, then an 8 kHz high-pass: Q65's gate into the 10.6 kHz Sallen-Key), its level the window's swell (Q66,
 * Q67: 20 ms), held, then the gate's fall from 21, 29 or 33 ms (plain, ACCENT 0.5, 1). P1 moves it -1.5 .. +0.38
 * octave, P2 the swell (8 x faster .. 3 x slower, the gate held for it), Decay the gate's length (x 0.35 .. 4).
 * Levels: Q8 -dB x 2 under each path's largest gain (x 16 the bursts, x 0.5 the room, x 4 the maracas); clocks: Q8
 * samples of the tables' time. */

#include "otoh_cp_tables.h"

#define CP_TEETH (1360 << 8)                      /* the bursts' clock at the teeth's end */
#define CP_BEND  (CP_TEETH + ((CP_NL - 1) << 15)) /* ... at the last tooth's */
#define CP_REND  ((CP_NR - 1) << 17)              /* the room's at its table's end */
#define CP_Q     17200                            /* the band-pass's 1/Q, Q15 */
#define CP_A     1855                             /* its high-pass taken off its band, Q15 */
#define MA_Q     19114                            /* the maracas' 1/Q, Q15 */
#define MA_B     24435                            /* its band taken off its high, over 1 (Q15) */
#define MA_SWELL 700                              /* its swell's length (samples): a slower one holds the gate */

/* Q8 -dB x 2 under a path's largest gain as a gain, Q31. Per knot. */
__attribute__((noinline)) static int32_t cp_gain(int32_t v)
{
    if (v <= 0) return OPZ_ONE;
    if (v > 255 << 9) return 0;
    return (int32_t)(exp2q((14 << 16) - ((v * 1361) >> 6)) << 1);
}

/* A table's level (Q8 -dB x 2) at clock u (its knots every 2^sh samples), from row a towards the next by w (Q15: the
 * accent; 0: a alone), held past its end. Per knot. */
__attribute__((noinline)) static int32_t cp_tab(const uint8_t *a, int32_t n, int32_t u, int32_t sh, int32_t w)
{
    int32_t k = u >> (sh + 8), f = (u >> sh) & 255;
    if (k >= n - 1) {
        k = n - 2;
        f = 256;
    }
    int32_t va = (a[k] << 8) + (a[k + 1] - a[k]) * f;
    if (!w) return va;
    const uint8_t *b = a + n;
    int32_t vb = (b[k] << 8) + (b[k + 1] - b[k]) * f;
    return va + (((vb - va) * (w >> 3)) >> 12);
}

/* A one-pole's coefficient 1 - e^(-2 pi hz / fs), Q15. */
__attribute__((noinline)) __attribute__((optimize("Os"))) static int32_t cp_pole(uint32_t hz)
{
    uint32_t w = ((hz > 22050u ? 22050u : hz) * 9562u) >> 10;   /* 2 pi hz / fs, Q16 */
    return clampi(32768 - (int32_t)(exp2q(-(int32_t)mulsat(w, 94548u)) >> 1), 1, 32767);
}

/* The filters' coefficients for P1 (d1) and the tuning: the clap's +-1 octave (its band-pass held in 0.26 .. 3.2 kHz),
 * the maracas' -1.5 .. +0.38 octave (held under 10.2 kHz: past it the filter runs away). */
__attribute__((noinline)) __attribute__((optimize("Os"))) static void cp_coef(Clap *c, int32_t d1, uint32_t k16, int ma)
{
    int32_t o = d1 - (int32_t)ATT_HALF;
    c->key = ((uint32_t)d1 << 16) ^ k16;
    if (ma) {
        uint32_t r = mulsat(exp2q(o < 0 ? o * 3 : (o * 781) >> 10), k16), hz = mulsat(7828u, r);
        c->f = (int16_t)(sine((hz > 10200u ? 10200u : hz) * 97391u >> 1) >> 16);   /* half of 2 sin(pi f / fs) */
        c->ah = (int16_t)cp_pole(mulsat(8000u, r));
        return;
    }
    uint32_t r = mulsat(exp2q(o << 1), k16);
    r = r < 16384u ? 16384u : r > 196608u ? 196608u : r;
    c->f = (int16_t)svf_f(mulsat(1055u, r));
    c->ah = (int16_t)cp_pole(mulsat(3143u, r));
    c->al = (int16_t)cp_pole(mulsat(10406u, r));
    c->ar = (int16_t)cp_pole(mulsat(4790u, r));
    c->arh = (int16_t)cp_pole(mulsat(241u, r));
}

/* A hit: its noise from the key's seed (every hit of a key the same; the constant picks, for the clap's and maracas'
 * keys, realizations close to the 808's average spectrum, envelope and peak). */
__attribute__((noinline)) __attribute__((optimize("Os"))) static void cp_start(State *s, const uint32_t *params)
{
    (void)params;
    opz_clear(&s->u.cp, sizeof(Clap));
    s->seed = (s->seed ^ 0x0304eee9u) | 1u;
}

/* The bursts' level (Q8 -dB x 2) at their clock tb. */
static int32_t cp_burst(int32_t tb, int32_t ai, int32_t w)
{
    if (tb < CP_TEETH) return cp_tab(s_cp_teeth[ai], CP_NT, tb, 4, w);
    return cp_tab(s_cp_tail[ai], CP_NL, tb - CP_TEETH, 7, w);
}

/* The room's level (Q8 -dB x 2) at its clock. */
static int32_t cp_room(int32_t tr, int32_t ai, int32_t w)
{
    if (tr < CP_REND) return cp_tab(s_cp_room[ai], CP_NR, tr, 9, w);
    return cp_tab(s_cp_room[ai], CP_NR, CP_REND, 9, w) + ((((tr - CP_REND) >> 9) * CP_RSLOPE) >> 8);
}

/* The clap's gains for this block: the bursts' at its 5 knots (g, the first the last block's), the room's and the
 * thump at its end. 0: over. */
__attribute__((noinline)) static int cp_knots(State *s, const uint32_t *params, int32_t *g, int32_t *gr1, int32_t *th1)
{
    Clap *c = &s->u.cp;
    int32_t d1 = dial(params[OPZ_P_P1]), d2 = dial(params[OPZ_P_P2]), dd = dial(params[OPZ_P_DECAY]);
    int32_t a = clampi(s->acc >> 15, 0, 65535), ai = a >> 15, w = a & 32767, x1 = clampi(d1 - 128, 0, 65535);
    int32_t cb = three(s_cp_compb, x1), cr = three(s_cp_compr, x1);
    /* P2: the teeth's clock a knot, 16 samples x 4 .. 0.4 (Q8); Decay: the room's level (Q8 -dB x 2) and speed */
    int32_t o = d2 - (int32_t)ATT_HALF, inc = (int32_t)exp2q(o < 0 ? (-o * 4080) >> 10 : -((o * 2714) >> 10)) >> 4;
    int32_t lv, ls;
    o = dd - (int32_t)ATT_HALF;
    if (o < 0) {
        lv = ((log2_q8(ATT_HALF) - log2_q8((uint32_t)dd)) * 3082) >> 8;
        ls = -((-o * 2040) >> 10);
    } else {
        lv = -((o * 2056) >> 15);
        ls = (o * 3259) >> 10;
    }
    g[0] = c->gb;   /* 0 at the hit: its first tooth rises over 16 samples */
    int32_t tb = c->tb;
    if (tb >= CP_TEETH) {   /* the last tooth: one knot a block */
        tb = tb + (4096 << 2) > CP_BEND ? CP_BEND : tb + (4096 << 2);
        g[4] = tb >= CP_BEND ? 0 : cp_gain(cp_burst(tb, ai, w) + cb);
        g[2] = (g[0] >> 1) + (g[4] >> 1);
        g[1] = (g[0] >> 1) + (g[2] >> 1);
        g[3] = (g[2] >> 1) + (g[4] >> 1);
    } else {
        for (int k = 1; k <= 4; k++) {
            tb = tb + inc > CP_TEETH ? CP_TEETH : tb + inc;
            g[k] = cp_gain(cp_burst(tb, ai, w) + cb);
        }
    }
    c->tb = tb;
    c->gb = g[4];
    c->tr += (int32_t)exp2q(-ls) >> 2;
    *gr1 = dd ? cp_gain(cp_room(c->tr, ai, w) + cr + lv) : 0;
    int32_t n1 = (int32_t)(s->pos >> 6) + 1;
    *th1 = n1 < CP_NH ? (s_cp_thump[ai][n1] + (((s_cp_thump[ai + 1][n1] - s_cp_thump[ai][n1]) * w) >> 15)) << 17 : 0;
    /* over: the bursts done and the room's peaks (about 4 x its RMS) under the silence */
    return tb < CP_BEND || (c->gr >> 16) * 6000 > silence_level() || (*gr1 >> 16) * 6000 > silence_level();
}

/* The noise (two values a step of its generator, +-8192) through the band-pass into u. */
__attribute__((noinline)) static void cp_band(State *s, int16_t *u)
{
    Clap *c = &s->u.cp;
    uint32_t x = s->seed;
    fract16 lp = c->lp, bp = c->bp, f = c->f, hp;
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j += 2) {
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        lp = A16(lp, M16(f, bp));
        hp = S16(S16((int32_t)x >> 18, lp), M16(CP_Q, bp));
        bp = A16(bp, M16(f, hp));
        u[j] = S16(bp, M16(CP_A, hp));
        lp = A16(lp, M16(f, bp));
        hp = S16(S16((int32_t)(x << 16) >> 18, lp), M16(CP_Q, bp));
        bp = A16(bp, M16(f, hp));
        u[j + 1] = S16(bp, M16(CP_A, hp));
    }
    s->seed = x;
    c->lp = lp;
    c->bp = bp;
}

/* The room (two low-passes, a high-pass) from u, its gain ramped over the block, into s_buf. */
__attribute__((noinline)) static void cp_room_run(Clap *c, const int16_t *u, int32_t gr1)
{
    fract16 r1 = c->r1, r2 = c->r2, rl = c->rl, ar = c->ar, arh = c->arh;
    int32_t gr = c->gr, dgr = (gr1 >> 6) - (gr >> 6);
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        r1 = A16(r1, M16(ar, S16(u[j], r1)));
        r2 = A16(r2, M16(ar, S16(r1, r2)));
        rl = A16(rl, M16(arh, S16(r2, rl)));
        s_buf[j] = mul16(S16(r2, rl), gr >> 16) >> 1;
        gr += dgr;
    }
    c->r1 = r1;
    c->r2 = r2;
    c->rl = rl;
    c->gr = gr1;
}

/* The bursts from u added into s_buf with the thump (ramped to th1): the VCA (its gain ramped between the knots g, in a
 * block exponent e: the gain x 2^e, at most half scale; its filters' states in those units, e up 1 a block at most so
 * they keep in 16 bits), then the high-pass and low-pass. */
__attribute__((noinline)) static void cp_burst_run(Clap *c, const int16_t *u, const int32_t *g, int32_t th1)
{
    int32_t m = g[0] | g[1] | g[2] | g[3] | g[4], e = m ? opz_norm32(m) - 1 : 20, d;
    e = clampi(e, 0, c->e + 1 < 20 ? c->e + 1 : 20);
    d = e - c->e;   /* the states into this block's units */
    fract16 hl = d > 0 ? SHL16(c->hl, 1) : c->hl >> -d, bl = d > 0 ? SHL16(c->bl, 1) : c->bl >> -d;
    fract16 ah = c->ah, al = c->al, bh;
    int32_t sh = 20 - e, th = c->th, dth = (th1 - th) >> 6;
    c->e = (int16_t)e;
    fract32 *o = s_buf;
    for (int k = 0; k < 4; k++) {
        int32_t gb = g[k] << e, dgb = ((g[k + 1] << e) >> 4) - (gb >> 4);
        for (int j = 0; j < 16; j++) {
            fract16 v = M16(*u++, gb >> 16);
            hl = A16(hl, M16(ah, S16(v, hl)));
            bh = S16(v, hl);
            bl = A16(bl, M16(al, S16(bh, bl)));
            *o = opz_add_q31(*o + th, opz_shl_q31(bl, sh));
            o++;
            gb += dgb;
            th += dth;
        }
    }
    c->hl = hl;
    c->bl = bl;
    c->th = th1;
}

/* The maracas' level (Q8 -dB x 2) at its swell's clock tb and n samples into its gate's fall. */
static int32_t ma_level(int32_t tb, int32_t n)
{
    return cp_tab(s_ma_rise, MA_NR, tb, 4, 0) + (n > 0 ? cp_tab(s_ma_fall, MA_NF, n << 8, 4, 0) : 0);
}

/* The maracas' gains at the block's 5 knots. 0: over. */
__attribute__((noinline)) static int ma_knots(State *s, const uint32_t *params, int32_t *g)
{
    Clap *c = &s->u.cp;
    int32_t d1 = dial(params[OPZ_P_P1]), d2 = dial(params[OPZ_P_P2]), dd = dial(params[OPZ_P_DECAY]);
    int32_t a = clampi(s->acc >> 15, 0, 65535), ai = a >> 15, w = a & 32767;
    int32_t cm = three(s_ma_comp, clampi(d1 - 128, 0, 65535));
    /* Decay: the gate's length x 0.35 .. 4; P2: the swell's speed x 8 .. 1/3 (log2, Q16) */
    int32_t o = dd - (int32_t)ATT_HALF, ld = o < 0 ? -((-o * 3060) >> 10) : (o * 4112) >> 10;
    o = d2 - (int32_t)ATT_HALF;
    int32_t la = o < 0 ? (-o * 6120) >> 10 : -((o * 3259) >> 10);
    int32_t te = s_ma_tend[ai] + (((s_ma_tend[ai + 1] - s_ma_tend[ai]) * w) >> 15);
    te = (int32_t)mulsat((uint32_t)te, exp2q(ld));
    if (la < 0) te += (int32_t)mulsat(MA_SWELL, exp2q(-la)) - MA_SWELL;
    int32_t n = (int32_t)s->pos - te, inc = (int32_t)exp2q(la) >> 4;
    if (n >= (MA_NF - 1) << 4) return 0;
    g[0] = c->gb;   /* 0 at the hit */
    int32_t tb = c->tb;
    for (int k = 1; k <= 4; k++) {
        tb += inc;
        if (tb > MA_NR << 12) tb = MA_NR << 12;
        n += 16;
        g[k] = n >= (MA_NF - 1) << 4 ? 0 : cp_gain(ma_level(tb, n) + cm);
    }
    c->tb = tb;
    c->gb = g[4];
    return 1;
}

/* The maracas' 64 samples into s_buf. */
__attribute__((noinline)) static void ma_run(State *s, const int32_t *g)
{
    Clap *c = &s->u.cp;
    uint32_t x = s->seed;
    fract16 lp = c->lp, bp = c->bp, hl = c->hl, f = c->f, ah = c->ah, hp, y;
    fract32 *o = s_buf;
    for (int k = 0; k < 4; k++) {
        int32_t gb = g[k], dgb = (g[k + 1] >> 4) - (gb >> 4);
        for (int j = 0; j < 16; j++) {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            int32_t lo = (int16_t)x, n = M16((int32_t)x >> 16, lo ^ (lo >> 15)) >> 3;   /* peaky: Q65's gated noise */
            lp = A16(lp, SHL16(M16(f, bp), 1));
            hp = S16(S16(n, lp), M16(MA_Q, bp));
            bp = A16(bp, SHL16(M16(f, hp), 1));
            y = S16(S16(hp, bp), M16(MA_B, bp));
            hl = A16(hl, M16(ah, S16(y, hl)));
            *o++ = opz_shl_q31(mul16(S16(y, hl), gb >> 16), 2);
            gb += dgb;
        }
    }
    s->seed = x;
    c->lp = lp;
    c->bp = bp;
    c->hl = hl;
}

/* A block of the clap or the maracas: the filters' coefficients when P1 or the tuning moved, the gains, the samples. */
__attribute__((noinline)) static int cp_block(State *s, const uint32_t *params, uint32_t k16)
{
    Clap *c = &s->u.cp;
    int32_t d1 = dial(params[OPZ_P_P1]), g[5], gr1, th1;
    int ma = s->sound == MA;
    if (!c->f || (c->key != (((uint32_t)d1 << 16) ^ k16) && (s->pos & 64u)))   /* moving: every other block */
        cp_coef(c, d1, k16, ma);
    if (ma) {
        if (!ma_knots(s, params, g)) return 0;
        ma_run(s, g);
        return 1;
    }
    if (!cp_knots(s, params, g, &gr1, &th1)) return 0;
    int16_t u[OPZ_BLOCK_FRAMES];
    cp_band(s, u);
    if (s->pos) {
        cp_room_run(c, u, gr1);
    } else {   /* the hit's first block (its costliest): the room, 60 dB under its peak, starts at the next */
        for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) s_buf[j] = 0;
        c->gr = gr1;
    }
    if (g[0] | g[4] | th1 | c->th) cp_burst_run(c, u, g, th1);
    return 1;
}
/* ---- cowbell, cymbal and hats -------------------------------------------------------------------------------
 * The 808's metal is six square oscillators (Schmitt triggers: 558.3 and 823.6 Hz for the cowbell, 486.39, 287.82,
 * 378.58 and 198.83 Hz; high 0.545 of their period) that never stop: a hit meets them where the frame clock puts
 * them (as deterministic as the clock, new on every hit). Each block finds their edges and draws them as steps with
 * 2-point polyBLEP residuals (the cost goes with the edges, ~8 a block at noon; P1 and the host's tuning are capped).
 *
 * The cymbal and hats sum the six and band-pass the sum: the high band (6.76 kHz, Q 3.7), the cymbal also the low
 * band (3.52 kHz, Q 6.4). A band drives a swing VCA, a transistor its peaks switch on to empty the envelope at its
 * collector: here u = k x + b, then 1.5 u - 0.5 u^3, flat past |u| = 1 (the band's tops clipped as the collector's
 * swing is bounded; a cubic, so the 7 kHz band's folded harmonics stay ~40 dB under it), then each voice's
 * high-passes; the envelopes multiply the result (they are slow next to these filters, and the filters run at full
 * scale in 16 bits). The cowbell gates its two squares in two VCAs (their collectors rise in 143 us, fall in 19 us),
 * the difference of their sum through its 896 Hz band-pass (Q 12), times its envelope: the band-pass's ring-up and
 * its smoothing of the envelope's fast part are a one-pole on the envelope (2 Q / w0, refitted).
 *
 * Envelopes after measurements of TR-808 models, per accent (the narrowed trig: 6.8 V plain, 11.1 V at ACCENT 0.5,
 * clipped at 11.4 V), TONE and DECAY: OH an exponential (tau 0.37 s) less the VCA's offset, falling at 32 ms once
 * its DECAY timer fires; CH an exponential (15 ms); CB C9's charge shared with C34 (to 0.19, 9 ms), then 112 ms; CY a
 * spike (6.7 ms, TONE's high side), a fast (0.09 s) and a slow part on its high path, the low path DECAY's
 * exponential through its RC (30 ms) less its offset. Forward, the terms decay a block at a time (a held loop note
 * freezes them); the attack's upper half plays the envelope backwards first: the tail, squeezed or stretched into the
 * swell's length, in closed form at each block's end. Ramps between the envelope's points every 16 samples. */

#include "otoh_metal_tables.h"

#define MT_OFF (1 << 26)   /* the swing VCA's offset: 1 in V / 32, Q31 (OH's V, CY's low level) */
#define MT_TOP 441000u     /* a swelled tail's length at most (samples) */

/* A dial as a position, 0 .. 65536, its noon (byte 128) at 32768 exactly. */
static int32_t dpos(int32_t d)
{
    return d <= (int32_t)ATT_HALF ? (int32_t)(((uint32_t)d * 65281u) >> 16)
                                  : 32768 + (int32_t)(((uint32_t)(d - (int32_t)ATT_HALF) * 65795u) >> 16);
}

/* The accent's place on the narrowed trig: 0 plain (6.8 V), 32768 at ACCENT 0.5 (11.1 V), 65536 clipped (11.4 V). */
__attribute__((optimize("Os"))) static int32_t mt_accw(fract32 acc)
{
    int32_t a = clampi(acc >> 15, 0, 65536);   /* Q16 */
    if (a <= 32579) return a + ((a * 384) >> 16);
    return clampi(32768 + (((a - 32579) * 923) >> 6), 32768, 65536);
}

/* A three-point accent table (plain, ACCENT 0.5, ACCENT 1) at the accent's place w. */
__attribute__((noinline)) static int32_t mt_a3(const int16_t *t, int32_t w)
{
    return w < 32768 ? t[0] + (((t[1] - t[0]) * w) >> 15) : t[1] + (((t[2] - t[1]) * (w - 32768)) >> 15);
}

/* One square's edges this block into the steps d (Q12): from its phase ph at the block's first sample, a step at
 * each (up at the phase's wrap, down at MT_DUTY) on the first sample after it, with the polyBLEP residuals, before
 * the edge tau^2 / 2, after it -(1 - tau)^2 / 2 (tau: from the edge to that sample, Q15). th, tl: its high and low
 * halves (Q16 samples). Branch-free but for the loop: an edge on the block's last step writes d[64] and d[65]
 * (unused: the next block's level has its step; -d[65] is its residual on that block's first sample). */
static inline __attribute__((always_inline)) void mt_edges(int32_t *d, uint32_t ph, uint32_t th, uint32_t tl)
{
    int32_t up = ph < MT_DUTY;
    uint32_t t = (uint32_t)opz_mul_q31((int32_t)((up ? MT_DUTY - ph : 0u - ph) >> 1), (int32_t)(th + tl));
    uint32_t dh = tl - th;
    while (t <= (OPZ_BLOCK_FRAMES << 16)) {
        int32_t n = (int32_t)((t + 0xffffu) >> 16), m = -up;   /* m: -1 before a fall */
        n = n < 1 ? 1 : n;
        int32_t tau = (int32_t)((((uint32_t)n << 16) - t) >> 1);
        tau = tau > 32767 ? 32767 : tau;
        int32_t a = imul(tau, tau) >> 19, b = imul(32767 - tau, 32767 - tau) >> 19;
        a = (a ^ m) - m;
        b = (b ^ m) - m;
        d[n - 1] += a;
        d[n] += ((MT_U ^ m) - m) - a - b;
        d[n + 1] += b;
        t += th + (dh & (uint32_t)m);   /* a fall starts the low half, a rise the high one */
        up ^= 1;
    }
}

/* The squares' pitch factor (Q16): P1 (+-6 semitones, the cowbell +-1 octave; noon the 808's) x the host's tuning,
 * capped (x 2, the cowbell x 4: the edges a block stay bounded); and 1 / it (x 2^24), made again when it moves. */
__attribute__((noinline)) static uint32_t mt_kp(Metal *m, const uint32_t *params, uint32_t k16, int cb)
{
    int32_t p = dpos(dial(params[OPZ_P_P1])) - 32768;
    uint32_t kp = mulsat(k16, exp2q(cb ? p << 1 : p)), top = cb ? 262144u : 131072u;
    kp = kp > top ? top : kp < 16384u ? 16384u : kp;
    if (kp != m->kp) {
        m->kp = kp;
        m->rk = (int32_t)(div1(kp) << 9);   /* 2^31 / kp x 2^9 */
    }
    return kp;
}

/* Square i's steps this block (its phase advanced by kp's increment, its halves scaled by m->rk). */
static inline __attribute__((always_inline)) void mt_sq(Metal *m, int32_t *d, int i, uint32_t kp)
{
    uint32_t ph = m->ph[i];
    mt_edges(d, ph, (uint32_t)opz_mul_q31(s_mt_th7[i], m->rk), (uint32_t)opz_mul_q31(s_mt_tl7[i], m->rk));
    m->ph[i] = ph + ((uint32_t)opz_mul_q31(s_mt_inc4[i], (int32_t)(kp << 11)) << 6);
}

/* The six squares' sum this block as steps d[0 .. 63] (Q12); returns their level at the block's first sample
 * (centred on their mean); their phases advanced. */
__attribute__((noinline)) static int32_t mt_six(Metal *m, int32_t *d, uint32_t kp)
{
    int32_t lv = -MT_DC;
    for (int j = 0; j < OPZ_BLOCK_FRAMES + 2; j++) d[j] = 0;
    d[0] = m->r0;
    d[1] = -m->r0;
    for (int i = 0; i < 6; i++) {
        lv += m->ph[i] < MT_DUTY ? MT_U : 0;
        mt_sq(m, d, i, kp);
    }
    m->r0 = (int16_t)-d[OPZ_BLOCK_FRAMES + 1];
    return lv;
}

/* The ramps' points es[0 .. 4] (Q15, every 16 samples) from the envelope's raw values at the block's start (*keep)
 * and end (raw), times 1 - the attack still to come (fa: its factor a 16 samples, Q15) when att. */
__attribute__((noinline)) static void mt_ramps(Metal *m, int32_t raw, int32_t fa, int32_t *es, int16_t *keep, int att)
{
    int32_t r0 = *keep, at = att ? m->at : 0;
    fract32 f = fa << 16;
    raw = clampi(raw, 0, 32767);
    if (at == OPZ_ONE) r0 = raw;   /* the hit's first block */
    for (int k = 0; k <= 4; k++) {
        int32_t v = r0 + (((raw - r0) * k) >> 2);
        if (at) {
            v -= (v * (at >> 16)) >> 15;
            if (k < 4) at = opz_mul_q31(at, f);
        }
        es[k] = v;
    }
    if (att) m->at = at > (1 << 16) ? at : 0;
    *keep = (int16_t)raw;
}

/* The reversed swell's place at this block's end: the forward time it plays (the tail lt squeezed into ls; m->t
 * holds 2^31 / ls while it swells). */
__attribute__((noinline)) static uint32_t mt_swell_t(const State *s)
{
    const Metal *m = &s->u.mt;
    uint32_t left = m->ls - s->pos - OPZ_BLOCK_FRAMES;
    return (uint32_t)opz_mul_q31((int32_t)(left * m->t), (int32_t)m->lt);
}

/* Swelling (this block in the reversed swell)? */
static int mt_swell(const State *s) { return s->u.mt.ls && s->pos < s->u.mt.ls; }

static uint32_t mt_tail(State *s, const uint32_t *params);

/* The swell's first block (the hit's, the costliest): silent, it only measures the tail it will play back. */
static int mt_swell0(State *s, const uint32_t *params, int32_t *es)
{
    Metal *m = &s->u.mt;
    if (!m->ls || s->pos) return 0;
    m->lt = mt_tail(s, params);
    for (int k = 0; k < 5; k++) es[k] = 0;
    return 1;
}

/* After the swell, the forward envelope from its start (the time from 0, the factors made again). */
static void mt_unswell(State *s)
{
    Metal *m = &s->u.mt;
    if (m->ls && s->pos == m->ls) {
        m->t = 0;
        m->dk = -1;
    }
}

/* A time constant (Q8 log2 samples) in samples. */
static uint32_t mt_tau(int32_t l) { return exp2q((l - 4096) << 8); }

/* ln of a value in Q8 log2 (from its Q of q bits) as Q16. */
static int32_t mt_ln(uint32_t v, int q) { return ((log2_q8(v) - (q << 8)) * 45426) >> 8; }

/* ---- the shared passes ---------------------------------------------------------------------------------------
 * On the Blackfin in asm (each filter's states in the accumulators), the same bits as the C (OTOH_NO_ASM): 16-bit values
 * and Q13 coefficients, products 2ab summed at 32 bits; a value back to 16 bits from Q14 is saturated, as the
 * Blackfin's (v << 2, saturated) >> 16 (MT_SAT14). Buffers hold one 16-bit value a word: the band passes' in the low
 * half, the high-passes' in the high half (in C: the value). */

/* (v << 2, saturated) >> 16: v / 2^14 saturated to 16 bits. */
#define MT_SAT14(v) ((v) > 0x1fffffff ? 32767 : (v) < -0x20000000 ? -32768 : (v) >> 14)

/* A band-pass (c: b0, a1, a2, Q13; transposed direct form 2, its states f[0 .. 1]) on the squares' sum (its steps d
 * from S, Q12), then the swing VCA (u = KU y / 2^12 + BU, saturated, then u (0.75 - u^2 / 4)) into o (Q15, +-16384). */
__attribute__((noinline)) static void mt_band(int32_t *f, const int32_t *d, int32_t S, const int16_t *c, int32_t ku,
                                              int32_t bu, fract32 *o)
{
#if defined(__bfin__) && !defined(OTOH_NO_ASM)
    uint32_t k0 = ((uint32_t)(uint16_t)-c[0] << 16) | (uint16_t)c[0];   /* b0, -b0 */
    uint32_t k1 = ((uint32_t)(uint16_t)c[2] << 16) | (uint16_t)c[1];    /* a1, a2 */
    uint32_t kb = (24576u << 16) | (uint16_t)bu;
    __asm__ volatile(
        "R0 = [%[f]];\n\t"
        "A0 = R0;\n\t"
        "R0 = [%[f] + 4];\n\t"
        "A1 = R0;\n\t"
        "P1 = 64 (X);\n\t"
        "LSETUP (1f, 2f) LC0 = P1;\n"
        "1: R0 = [%[d]++];\n\t"
        "%[S] = %[S] + R0;\n\t"
        "R2 = (A0 += %[S].L * %[k0].L);\n\t"
        "A0 = A1;\n\t"
        "A1 = %[S].L * %[k0].H;\n\t"
        "R2 = R2 << 2 (S);\n\t"
        "A1 -= R2.H * %[k1].H, A0 -= R2.H * %[k1].L;\n\t"
        "R1 = R2.H * %[ku].L (IS);\n\t"
        "R1 = R1 << 4 (S);\n\t"
        "R1.H = R1.H + %[kb].L (S);\n\t"
        "R0.L = R1.H * R1.H (T);\n\t"
        "R0.L = R0.L >>> 2;\n\t"
        "R0.L = %[kb].H - R0.L (S);\n\t"
        "R0.L = R1.H * R0.L (T);\n"
        "2: [%[o]++] = R0;\n\t"
        "R0 = A0;\n\t"
        "[%[f]] = R0;\n\t"
        "R1 = A1;\n\t"
        "[%[f] + 4] = R1;\n\t"
        : [S] "+d"(S), [d] "+a"(d), [o] "+a"(o)
        : [f] "a"(f), [k0] "d"(k0), [k1] "d"(k1), [ku] "d"(ku), [kb] "d"(kb)
        : "R0", "R1", "R2", "P1", "A0", "A1", "LC0", "LT0", "LB0", "memory");
#else
    int32_t s1 = f[0], s2 = f[1], b0 = c[0], a1 = c[1], a2 = c[2];
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        S += d[j];
        int32_t p = mul16(b0, S), y = MT_SAT14(p + s1), u = imul(ku, y), v;
        s1 = s2 - mul16(a1, y);
        s2 = mul16(-b0, S) - mul16(a2, y);
        u = clampi(clampi(u >> 12, -32768, 32767) + bu, -32768, 32767);
        CLIP2(u, v);
        o[j] = v;
    }
    f[0] = s1;
    f[1] = s2;
#endif
}

/* A high-pass (c: b0, a1, a2, Q13; states f[0 .. 1]) on x in place (16-bit). */
__attribute__((noinline)) static void mt_hp(int32_t *f, const int16_t *c, fract32 *x)
{
#if defined(__bfin__) && !defined(OTOH_NO_ASM)
    uint32_t h = ((uint32_t)(uint16_t)(2 * c[0]) << 16) | (uint16_t)c[0];   /* b0, 2 b0 */
    uint32_t k = ((uint32_t)(uint16_t)c[2] << 16) | (uint16_t)c[1];         /* a1, a2 */
    __asm__ volatile(
        "R0 = [%[f]];\n\t"
        "A0 = R0;\n\t"
        "R0 = [%[f] + 4];\n\t"
        "A1 = R0;\n\t"
        "P1 = 64 (X);\n\t"
        "LSETUP (1f, 2f) LC0 = P1;\n"
        "1: R0 = [%[x]];\n\t"
        "R2 = (A0 += R0.L * %[h].L);\n\t"
        "A0 = A1;\n\t"
        "A1 = R0.L * %[h].L, A0 -= R0.L * %[h].H;\n\t"
        "R2 = R2 << 2 (S);\n\t"
        "A1 -= R2.H * %[k].H, A0 -= R2.H * %[k].L;\n"
        "2: [%[x]++] = R2;\n\t"
        "R0 = A0;\n\t"
        "[%[f]] = R0;\n\t"
        "R1 = A1;\n\t"
        "[%[f] + 4] = R1;\n\t"
        : [x] "+a"(x)
        : [f] "a"(f), [h] "d"(h), [k] "d"(k)
        : "R0", "R1", "R2", "P1", "A0", "A1", "LC0", "LT0", "LB0", "memory");
#else
    int32_t s1 = f[0], s2 = f[1], h0 = c[0], a1 = c[1], a2 = c[2];
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        int32_t p = mul16(h0, x[j]), y = MT_SAT14(p + s1);
        s1 = s2 - mul16(2 * h0, x[j]) - mul16(a1, y);
        s2 = p - mul16(a2, y);
        x[j] = y;
    }
    f[0] = s1;
    f[1] = s2;
#endif
}

/* The value a high-pass left in a buffer's word. */
#if defined(__bfin__) && !defined(OTOH_NO_ASM)
#define MT_HI(w) ((w) >> 16)
#else
#define MT_HI(w) (w)
#endif

/* ---- the hats -------------------------------------------------------------------------------------------------- */

/* OH: V (e[0], V / 32 in Q31) falls with tau1 till its DECAY timer fires at tk, then with tau2; the VCA passes what is
 * over its offset. DECAY: the 808's over 0 .. 80 % of the dial, then on to 1.6 s and tau1 x 2.5 at 255. */
static void mt_oh_dec(const State *s, const uint32_t *params, int32_t *l1, int32_t *tk)
{
    int32_t dd = dial(params[OPZ_P_DECAY]);
    *l1 = MT_OH_T1;
    if (dd <= 52428) {
        *tk = marks5(s_mt_oh_tk, (dd * 5) >> 2);
    } else {
        *tk = s_mt_oh_tk[4] + (((dd - 52428) * 3693) >> 10);
        *l1 += ((dd - 52428) * 1689) >> 16;
    }
    *tk += mt_a3(s_mt_oh_dtk, s->u.mt.aw);
}

__attribute__((noinline)) static int mt_env_oh(State *s, const uint32_t *params, int hold, int32_t *es)
{
    Metal *m = &s->u.mt;
    if (mt_swell0(s, params, es)) return 1;
    int32_t dk = (int32_t)(dial(params[OPZ_P_DECAY]) >> 1);
    if (dk != m->dk || mt_swell(s)) {   /* fac[0] tau1's factor, fac[1] tk */
        int32_t l1, tk;
        mt_oh_dec(s, params, &l1, &tk);
        m->dk = (int16_t)dk;
        m->fac[1] = tk;
        if (mt_swell(s)) {
            uint32_t T = mt_swell_t(s);
            fract32 v = T < (uint32_t)tk ? ekl(T, l1)
                                         : opz_mul_q31(ekl((uint32_t)tk, l1), ekl(T - (uint32_t)tk, MT_OH_T2));
            m->e[0] = opz_mul_q31(mt_a3(s_mt_oh_v0, m->aw) << 16, v);
            m->dk = -1;
        } else {
            m->fac[0] = decay64(l1);
        }
    }
    if (!mt_swell(s) && !hold) {
        m->e[0] = opz_mul_q31(m->e[0], m->t < (uint32_t)m->fac[1] ? m->fac[0] : MT_OH_F2);
        m->t += OPZ_BLOCK_FRAMES;
    }
    mt_ramps(m, opz_mul_q31(clampi(m->e[0] - MT_OFF, 0, OPZ_ONE), MT_OH_K), MT_OH_FA, es, &m->eh, 1);
    return m->e[0] > MT_OFF;
}

/* CH: e[0] falls with tau1 (15 ms; DECAY, an extra: +-2 octaves, noon the 808's). */
static int32_t mt_ch_l1(const uint32_t *params)
{
    return MT_CH_T1 + ((dpos(dial(params[OPZ_P_DECAY])) - 32768) >> 6);
}

__attribute__((noinline)) static int mt_env_ch(State *s, const uint32_t *params, int hold, int32_t *es)
{
    Metal *m = &s->u.mt;
    if (mt_swell0(s, params, es)) return 1;
    int32_t dk = (int32_t)(dial(params[OPZ_P_DECAY]) >> 1);
    if (mt_swell(s)) {
        m->e[0] = ekl(mt_swell_t(s), mt_ch_l1(params));
    } else if (!hold) {
        if (dk != m->dk) {
            m->dk = (int16_t)dk;
            m->fac[0] = decay64(mt_ch_l1(params));
        }
        m->e[0] = opz_mul_q31(m->e[0], m->fac[0]);
    }
    int32_t raw = (mt_a3(s_mt_ch_g, m->aw) * (m->e[0] >> 16)) >> 15;
    mt_ramps(m, raw, MT_CH_FA, es, &m->eh, 1);
    return ((uint32_t)raw << 16) > (uint32_t)silence_level();
}

/* Interpolate a filter row of a 17-point P2 table (rows of 6) at the position p (0 .. 65536). */
static void mt_row(const int16_t (*t)[6], int32_t p, int16_t *c)
{
    int32_t i = p >> 12, f = p & 4095;
    if (i >= 16) {
        i = 15;
        f = 4096;
    }
    for (int k = 0; k < 6; k++) c[k] = (int16_t)(t[i][k] + (((t[i + 1][k] - t[i][k]) * f) >> 12));
}

/* The hats' last pass: a first-order high-pass (a1; its gain is in the envelope's; g[0] its last input, g[1] its last
 * output) on x, times the envelope's ramps (es: every 16 samples, Q15), into s_buf. */
__attribute__((noinline)) static void mt_hat_out(int16_t *g, int32_t a1, fract32 *x, const int32_t *es)
{
    int32_t p1 = g[0], w1 = g[1];
    fract32 *o = s_buf;
    for (int q = 0; q < 4; q++) {
        int32_t e = es[q] << 16, de = ((es[q + 1] - es[q]) << 16) >> 4;
#if defined(__bfin__) && !defined(OTOH_NO_ASM)
        __asm__ volatile(
            "P1 = 16 (X);\n\t"
            "LSETUP (1f, 2f) LC0 = P1;\n"
            "1: R0 = [%[x]++];\n\t"
            "R1.L = R0.H - %[p1].L (S);\n\t"
            "R2.L = %[a1].L * %[w1].L (T);\n\t"
            "%[w1].L = R1.L + R2.L (S);\n\t"
            "%[p1] = R0 >>> 16;\n\t"
            "R2 = %[e].H * %[w1].L;\n\t"
            "[%[o]++] = R2;\n"
            "2: %[e] = %[e] + %[de];\n\t"
            : [x] "+a"(x), [o] "+a"(o), [p1] "+d"(p1), [w1] "+d"(w1), [e] "+d"(e)
            : [a1] "d"(a1), [de] "d"(de)
            : "R0", "R1", "R2", "P1", "LC0", "LT0", "LB0", "memory");
#else
        for (int j = 0; j < 16; j++) {
            int32_t h = MT_HI(*x++), w = clampi(clampi(h - (int16_t)p1, -32768, 32767) + M16(a1, w1), -32768, 32767);
            p1 = h;
            w1 = w;
            *o++ = mul16(e >> 16, w);
            e += de;
        }
#endif
    }
    g[0] = (int16_t)p1;
    g[1] = (int16_t)w1;
}

/* The hats' block: the six squares, the high band and its VCA (states f[0 .. 1]), their high-pass (f[2 .. 3]; P2 moves
 * both: the high band's brightness, +-0.6 octave, noon the 808's), the first-order one, the envelope. */
__attribute__((noinline)) static int mt_hat(State *s, const uint32_t *params, uint32_t k16, int hold)
{
    Metal *m = &s->u.mt;
    int oh = s->sound == OH;
    int32_t d[OPZ_BLOCK_FRAMES + 2], es[5];
    int16_t c[6];
    int32_t S = mt_six(m, d, mt_kp(m, params, k16, 0));
    mt_row(oh ? s_mt_oh_f : s_mt_ch_f, dpos(dial(params[OPZ_P_P2])), c);
    int alive = oh ? mt_env_oh(s, params, hold, es) : mt_env_ch(s, params, hold, es);
    mt_band(m->f, d, S, c, MT_KU, MT_BU, s_tmp);
    mt_hp(m->f + 2, c + 3, s_tmp);
    mt_hat_out(m->g, oh ? MT_OH_HP1 : MT_CH_HP1, s_tmp, es);
    return alive || m->at || mt_swell(s);
}

/* ---- the cymbal ------------------------------------------------------------------------------------------------ */

/* DECAY: the 808's over 0 .. 80 % of the dial, then on to 2.5 x its longest at 255: the slow part's time constant
 * (with the accent's scale) and the low path's. */
static void mt_cy_dec(const State *s, const uint32_t *params, int32_t *lsl, int32_t *l3)
{
    int32_t dd = dial(params[OPZ_P_DECAY]), u = dd <= 52428 ? (dd * 5) >> 2 : 65535;
    int32_t ext = dd <= 52428 ? 0 : ((dd - 52428) * 1689) >> 16;
    *lsl = marks5(s_mt_cy_tsl, u) + mt_a3(s_mt_cy_m, s->u.mt.aw) + ext;
    *l3 = marks5(s_mt_cy_t3, u) + ext;
}

/* The terms: e[0] the spike, e[1] the fast part, e[2] the slow part (its high path's), e[3] DECAY's exponential and
 * e[4] its RC's (the low path's); fac[0 .. 2] the fast, slow and DECAY's factors. P2 is TONE (0 .. 255: TONE 0 .. 10):
 * the parts' levels, the attack. */
__attribute__((noinline)) static int mt_env_cy(State *s, const uint32_t *params, int hold, int32_t *eh, int32_t *el)
{
    Metal *m = &s->u.mt;
    if (mt_swell0(s, params, eh)) {
        for (int k = 0; k < 5; k++) el[k] = 0;
        return 1;
    }
    int32_t aw = m->aw, tn = dpos(dial(params[OPZ_P_P2])), dk = (int32_t)(dial(params[OPZ_P_DECAY]) >> 1);
    if (mt_swell(s)) {   /* fac[0 .. 2]: the time constants (Q8 log2 samples) while it swells */
        uint32_t T = mt_swell_t(s);
        if (dk != m->dk) {
            mt_cy_dec(s, params, &m->fac[1], &m->fac[2]);
            m->fac[0] = mt_a3(s_mt_cy_t1, aw);
            m->dk = (int16_t)dk;
        }
        m->e[0] = T < 40 * 296u ? ekl(T, MT_CY_T0) : 0;   /* past 40 tau: nothing */
        m->e[1] = T < 40 * 4410u ? ekl(T, m->fac[0]) : 0;   /* tau1 <= 0.1 s */
        m->e[2] = ekl(T, m->fac[1]);
        m->e[3] = ekl(T, m->fac[2]);
        m->e[4] = clampi(m->e[3] - (T < 40 * 1323u ? ekl(T, MT_CY_TR) : 0), 0, OPZ_ONE);
    } else {   /* a held loop note holds the tail; the spike, the fast part and the RC go on */
        if (dk != m->dk) {
            int32_t lsl, l3;
            mt_cy_dec(s, params, &lsl, &l3);
            m->dk = (int16_t)dk;
            m->fac[0] = decay64(mt_a3(s_mt_cy_t1, aw));
            m->fac[1] = decay64(lsl);
            m->fac[2] = decay64(l3);
        }
        m->e[0] = opz_mul_q31(m->e[0], MT_CY_F0);
        m->e[1] = opz_mul_q31(m->e[1], m->fac[0]);
        if (!hold) {
            m->e[2] = opz_mul_q31(m->e[2], m->fac[1]);
            m->e[3] = opz_mul_q31(m->e[3], m->fac[2]);
        }
        m->e[4] += opz_mul_q31(m->e[3] - m->e[4], OPZ_ONE - MT_CY_FR);
    }
    if ((int16_t)(tn >> 1) != m->spare) {   /* TONE moved: the parts' levels (f[8 .. 9], 16-bit pairs) */
        uint32_t g0 = (uint32_t)(marks5(s_mt_cy_g0, tn) * mt_a3(s_mt_cy_c0, aw)) >> 10;
        uint32_t g1 = (uint32_t)(marks5(s_mt_cy_g1, tn) * mt_a3(s_mt_cy_c1, aw)) >> 10;
        uint32_t g2 = (uint32_t)(marks5(s_mt_cy_g2, tn) * mt_a3(s_mt_cy_c2, aw)) >> 10;
        m->f[8] = (int32_t)(g1 << 16 | g0);
        m->f[9] = (int32_t)((uint32_t)marks5(s_mt_cy_gl, tn) << 16 | g2);
        m->spare = (int16_t)(tn >> 1);
    }
    int32_t hi = ((m->f[8] & 0xffff) * (m->e[0] >> 16) + (m->f[8] >> 16) * (m->e[1] >> 16) +
                  (m->f[9] & 0xffff) * (m->e[2] >> 16)) >> 15;
    int32_t lv = ((mt_a3(s_mt_cy_v3, aw) * (m->e[4] >> 16)) >> 8) - 32768;   /* V3 R - 1, Q15 */
    int32_t lo = lv > 0 ? ((m->f[9] >> 16) * lv) >> 19 : 0;
    mt_ramps(m, hi, m->at ? marks5(s_mt_cy_fa, tn) : 0, eh, &m->eh, 1);
    mt_ramps(m, lo, 0, el, &m->el, 0);
    return ((uint32_t)(hi + lo) << 16) > (uint32_t)silence_level() || m->e[3] > (1 << 27);
}

/* The cymbal's last pass: the low path's low-pass (q, in g[0]) and first-order high-pass (the output stage's
 * differentiator, on the low-pass's steps; its last output in g[1]), then the high path (h) and the low one (l) times
 * their envelopes' ramps (eh, el: every 16 samples, Q15), into s_buf (h may be s_buf). */
__attribute__((noinline)) static void mt_cy_out(int16_t *g, fract32 *h, fract32 *l, const int32_t *eh,
                                                const int32_t *el)
{
    int32_t q = g[0], z = g[1];
    fract32 *o = s_buf;
    for (int k = 0; k < 4; k++) {
        int32_t da = (eh[k + 1] - eh[k]) >> 4, db = (el[k + 1] - el[k]) >> 4;
#if defined(__bfin__) && !defined(OTOH_NO_ASM)
        uint32_t qz = ((uint32_t)z << 16) | (uint16_t)q, e = ((uint32_t)el[k] << 16) | (uint16_t)eh[k];
        uint32_t de = ((uint32_t)db << 16) | (uint16_t)da, c = ((uint32_t)MT_CY_HP << 16) | MT_CY_LP;
        __asm__ volatile(
            "P1 = 16 (X);\n\t"
            "LSETUP (1f, 2f) LC0 = P1;\n"
            "1: R0 = [%[h]++];\n\t"
            "R1 = [%[l]++];\n\t"
            "R2.L = R1.H - %[qz].L (S);\n\t"
            "R2.L = R2.L * %[c].L (T);\n\t"
            "%[qz].L = %[qz].L + R2.L (S);\n\t"
            "R3.L = %[c].H * %[qz].H (T);\n\t"
            "%[qz].H = R2.L + R3.L (S);\n\t"
            "A0 = %[e].L * R0.H;\n\t"
            "R2 = (A0 += %[e].H * %[qz].H);\n\t"
            "%[e] = %[e] +|+ %[de];\n"
            "2: [%[o]++] = R2;\n\t"
            : [h] "+a"(h), [l] "+a"(l), [o] "+a"(o), [qz] "+d"(qz), [e] "+d"(e)
            : [de] "d"(de), [c] "d"(c)
            : "R0", "R1", "R2", "R3", "P1", "A0", "LC0", "LT0", "LB0", "memory");
        q = (int16_t)qz;
        z = (int16_t)(qz >> 16);
#else
        int32_t a = eh[k], b = el[k];
        for (int j = 0; j < 16; j++) {
            int32_t dq = M16(clampi(MT_HI(*l++) - q, -32768, 32767), MT_CY_LP);
            q = clampi(q + dq, -32768, 32767);
            z = clampi(dq + M16(MT_CY_HP, z), -32768, 32767);
            *o++ = mul16(a, MT_HI(*h++)) + mul16(b, z);
            a = (int16_t)(a + da);
            b = (int16_t)(b + db);
        }
#endif
    }
    g[0] = (int16_t)q;
    g[1] = (int16_t)z;
}

/* The cymbal's block: the six squares through the high band, its VCA and high-pass (states f[0 .. 3]) into s_buf,
 * through the low band, its VCA and high-pass (f[4 .. 7]) into s_tmp, then the low path's low- and high-pass (g[0],
 * g[1]) and the envelopes. */
__attribute__((noinline)) static int mt_cy(State *s, const uint32_t *params, uint32_t k16, int hold)
{
    Metal *m = &s->u.mt;
    int32_t d[OPZ_BLOCK_FRAMES + 2], eh[5], el[5];
    int32_t S = mt_six(m, d, mt_kp(m, params, k16, 0));
    int alive = mt_env_cy(s, params, hold, eh, el);
    mt_band(m->f, d, S, s_mt_oh_f[8], MT_KU, MT_BU, s_buf);
    mt_hp(m->f + 2, s_mt_cy_f + 3, s_buf);
    mt_band(m->f + 4, d, S, s_mt_cy_f, MT_KUL, MT_BUL, s_tmp);
    mt_hp(m->f + 6, s_mt_cy_f + 6, s_tmp);
    mt_cy_out(m->g, s_buf, s_tmp, eh, el);
    if (!hold && !mt_swell(s)) m->t += OPZ_BLOCK_FRAMES;
    return alive || m->at || mt_swell(s);
}

/* ---- the cowbell -------------------------------------------------------------------------------------------- */

/* e[0] the fast part (C9's share to C34, 9 ms), e[1] the decay (112 ms; DECAY, an extra: +-1.5 octaves, noon the
 * 808's; fac[0] its factor). The band-pass rings up (and smooths the fast part) as a one-pole on the envelope, its
 * time 2 Q / w0 (ring: a 16 samples' step, Q15; its state g[2]). */
static int32_t mt_cb_lb(const uint32_t *params)
{
    return MT_CB_TB + (((dpos(dial(params[OPZ_P_DECAY])) - 32768) * 3) >> 8);
}

__attribute__((noinline)) static int mt_env_cb(State *s, const uint32_t *params, int hold, int32_t ring, int32_t *es)
{
    Metal *m = &s->u.mt;
    if (mt_swell0(s, params, es)) return 1;
    int32_t dk = (int32_t)(dial(params[OPZ_P_DECAY]) >> 1);
    if (mt_swell(s)) {
        uint32_t T = mt_swell_t(s);
        m->e[0] = ekl(T, MT_CB_TA);
        m->e[1] = ekl(T, mt_cb_lb(params));
    } else {   /* a held loop note holds the tail; the fast part goes on */
        if (dk != m->dk) {
            m->dk = (int16_t)dk;
            m->fac[0] = decay64(mt_cb_lb(params));
        }
        m->e[0] = opz_mul_q31(m->e[0], MT_CB_FA);
        if (!hold) m->e[1] = opz_mul_q31(m->e[1], m->fac[0]);
    }
    int32_t w = MT_CB_C + M16(32767 - MT_CB_C, m->e[0] >> 16);
    int32_t raw = (((mt_a3(s_mt_cb_g, m->aw) * M16(m->e[1] >> 16, w)) >> 12) * MT_CB_E) >> 15;
    mt_ramps(m, raw, MT_CB_FAT, es, &m->eh, 1);
    int32_t er = m->g[2];
    es[0] = er;
    for (int k = 1; k <= 4; k++) es[k] = er += ((es[k] - er) * ring) >> 15;
    m->g[2] = (int16_t)er;
    return ((uint32_t)(raw > er ? raw : er) << 16) > (uint32_t)silence_level();
}

/* Its two squares (the six's first two) as steps into d[0 .. 65] and d[66 .. 131]; their levels at the block's first
 * sample into lv; their phases advanced. */
__attribute__((noinline)) static void mt_two(Metal *m, int32_t *d, uint32_t kp, int32_t *lv)
{
    for (int j = 0; j < 2 * (OPZ_BLOCK_FRAMES + 2); j++) d[j] = 0;
    for (int i = 0; i < 2; i++) {
        int32_t *di = d + i * (OPZ_BLOCK_FRAMES + 2), c = i ? m->r1 : m->r0;
        di[0] = c;
        di[1] = -c;
        lv[i] = m->ph[i] < MT_DUTY ? MT_U : 0;
        mt_sq(m, di, i, kp);
        c = -di[OPZ_BLOCK_FRAMES + 1];
        if (i) m->r1 = (int16_t)c;
        else m->r0 = (int16_t)c;
    }
}

/* The cowbell's VCAs: each square's gate (on while it is low: from MT_U - lv, less its steps) through its collector
 * (g[0], g[1]: up slowly, down fast, the step the smaller of the two rates'), the difference of their sum (its last
 * in g[3]) into s_tmp (Q12). Both at once on the Blackfin (16-bit pairs). */
__attribute__((noinline)) static void mt_cb_vca(int16_t *g, const int32_t *d, const int32_t *lv)
{
    const int32_t *d2 = d + OPZ_BLOCK_FRAMES + 2;
    fract32 *o = s_tmp;
#if defined(__bfin__) && !defined(OTOH_NO_ASM)
    uint32_t q = ((uint32_t)(MT_U - lv[1]) << 16) | (uint16_t)(MT_U - lv[0]);
    uint32_t gg = ((uint32_t)(uint16_t)g[1] << 16) | (uint16_t)g[0];
    uint32_t k = ((uint32_t)MT_CB_AF << 16) | MT_CB_AR, vp = (uint16_t)g[3];
    __asm__ volatile(
        "I0 = %[d];\n\t"
        "I1 = %[d2];\n\t"
        "P1 = 64 (X);\n\t"
        "LSETUP (1f, 2f) LC0 = P1;\n"
        "1: MNOP || R0 = [I0++] || R1 = [I1++];\n\t"
        "R0 = PACK (R1.L, R0.L);\n\t"
        "%[q] = %[q] -|- R0 (S);\n\t"
        "R1 = %[q] -|- %[g] (S);\n\t"
        "R2.H = R1.H * %[k].L, R2.L = R1.L * %[k].L (T);\n\t"
        "R0.H = R1.H * %[k].H, R0.L = R1.L * %[k].H (T);\n\t"
        "R2 = MIN (R2, R0) (V);\n\t"
        "%[g] = %[g] +|+ R2 (S);\n\t"
        "R1.L = %[g].L + %[g].H (S);\n\t"
        "R2.L = R1.L - %[vp].L (S);\n\t"
        "%[vp] = R1;\n"
        "2: [%[o]++] = R2;\n\t"
        : [o] "+a"(o), [q] "+d"(q), [g] "+d"(gg), [vp] "+d"(vp)
        : [d] "a"(d), [d2] "a"(d2), [k] "d"(k)
        : "R0", "R1", "R2", "P1", "I0", "I1", "LC0", "LT0", "LB0", "memory");
    g[0] = (int16_t)gg;
    g[1] = (int16_t)(gg >> 16);
    g[3] = (int16_t)vp;
#else
    int32_t q1 = MT_U - lv[0], q2 = MT_U - lv[1], g1 = g[0], g2 = g[1], vp = g[3];
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        q1 = clampi(q1 - (int16_t)d[j], -32768, 32767);
        q2 = clampi(q2 - (int16_t)d2[j], -32768, 32767);
        int32_t x1 = clampi(q1 - g1, -32768, 32767), x2 = clampi(q2 - g2, -32768, 32767);
        int32_t s1 = M16(x1, MT_CB_AR), t1 = M16(x1, MT_CB_AF), s2 = M16(x2, MT_CB_AR), t2 = M16(x2, MT_CB_AF);
        g1 = clampi(g1 + (s1 < t1 ? s1 : t1), -32768, 32767);
        g2 = clampi(g2 + (s2 < t2 ? s2 : t2), -32768, 32767);
        int32_t v = clampi(g1 + g2, -32768, 32767);
        o[j] = clampi(v - vp, -32768, 32767);
        vp = v;
    }
    g[0] = (int16_t)g1;
    g[1] = (int16_t)g2;
    g[3] = (int16_t)vp;
#endif
}

/* The cowbell's band-pass (c: b0, a1, a2, Q13; states f[0 .. 1]) on the VCAs' differences (x), times the envelope's
 * ramps (es: every 16 samples, Q15) into s_buf. */
__attribute__((noinline)) static void mt_cb_out(int32_t *f, const int16_t *c, fract32 *x, const int32_t *es)
{
    fract32 *o = s_buf;
#if defined(__bfin__) && !defined(OTOH_NO_ASM)
    uint32_t b = ((uint32_t)(uint16_t)-c[0] << 16) | (uint16_t)c[0];   /* b0, -b0 */
    uint32_t k = ((uint32_t)(uint16_t)c[2] << 16) | (uint16_t)c[1];    /* a1, a2 */
    for (int q = 0; q < 4; q++) {
        int32_t e = es[q] << 16, de = ((es[q + 1] - es[q]) << 16) >> 4;
        __asm__ volatile(
            "R0 = [%[f]];\n\t"
            "A0 = R0;\n\t"
            "R0 = [%[f] + 4];\n\t"
            "A1 = R0;\n\t"
            "P1 = 16 (X);\n\t"
            "LSETUP (1f, 2f) LC0 = P1;\n"
            "1: R0 = [%[x]++];\n\t"
            "R2 = (A0 += R0.L * %[b].L);\n\t"
            "A0 = A1;\n\t"
            "A1 = R0.L * %[b].H;\n\t"
            "R2 = R2 << 2 (S);\n\t"
            "A1 -= R2.H * %[k].H, A0 -= R2.H * %[k].L;\n\t"
            "R1 = %[e].H * R2.H;\n\t"
            "[%[o]++] = R1;\n"
            "2: %[e] = %[e] + %[de];\n\t"
            "R0 = A0;\n\t"
            "[%[f]] = R0;\n\t"
            "R1 = A1;\n\t"
            "[%[f] + 4] = R1;\n\t"
            : [x] "+a"(x), [o] "+a"(o), [e] "+d"(e)
            : [f] "a"(f), [b] "d"(b), [k] "d"(k), [de] "d"(de)
            : "R0", "R1", "R2", "P1", "A0", "A1", "LC0", "LT0", "LB0", "memory");
    }
#else
    int32_t s1 = f[0], s2 = f[1], b0 = c[0], a1 = c[1], a2 = c[2];
    for (int q = 0; q < 4; q++) {
        int32_t e = es[q] << 16, de = ((es[q + 1] - es[q]) << 16) >> 4;
        for (int j = 0; j < 16; j++) {
            int32_t u = *x++, p = mul16(b0, u), y = MT_SAT14(p + s1);
            s1 = s2 - mul16(a1, y);
            s2 = mul16(-b0, u) - mul16(a2, y);
            *o++ = mul16(e >> 16, y);
            e += de;
        }
    }
    f[0] = s1;
    f[1] = s2;
#endif
}

__attribute__((noinline)) static int mt_cb(State *s, const uint32_t *params, uint32_t k16, int hold)
{
    Metal *m = &s->u.mt;
    int32_t d[2 * (OPZ_BLOCK_FRAMES + 2)], lv[2], es[5];
    int16_t c[4];
    mt_two(m, d, mt_kp(m, params, k16, 1), lv);
    /* the band-pass's centre (rows of 0.1 octave, Q12): P1 and the host's tuning take it along with the squares, P2
     * moves it +-0.7 octave (noon the 808's; its level made up) */
    int32_t p2 = dpos(dial(params[OPZ_P_P2]));
    int32_t kt = log2_q8(mulsat(k16, exp2q((dpos(dial(params[OPZ_P_P1])) - 32768) << 1)));   /* Q8 octaves + 16 */
    int32_t rq = clampi(17 * 4096 + (((p2 - 32768) * 28672) >> 15) + (kt - 16 * 256) * 160, 0, 34 * 4096 - 1);
    int32_t i = rq >> 12, f = rq & 4095, gp = s_mt_cb_p2g[clampi(p2 >> 12, 0, 15)];
    gp += ((s_mt_cb_p2g[clampi((p2 >> 12) + 1, 0, 16)] - gp) * (p2 & 4095)) >> 12;
    for (int k = 0; k < 4; k++)
        c[k] = (int16_t)(s_mt_cb_bp[i][k] + (((s_mt_cb_bp[i + 1][k] - s_mt_cb_bp[i][k]) * f) >> 12));
    c[0] = (int16_t)((c[0] * gp) >> 14);
    int alive = mt_env_cb(s, params, hold, c[3], es);
    mt_cb_vca(m->g, d, lv);
    mt_cb_out(m->f, c, s_tmp, es);
    return alive || m->at || mt_swell(s);
}

/* ---- the hit --------------------------------------------------------------------------------------------------- */

__attribute__((optimize("Os"))) static void metal_init(void) {}

/* The forward tail's length to the swell (samples): what it plays back, squeezed or stretched into the swell. OH to
 * where its V meets the offset, CY the longer of its low path's (likewise) and its slow part's -60 dB, CH and CB their
 * decay's -60 dB. */
__attribute__((optimize("Os"))) static uint32_t mt_tail(State *s, const uint32_t *params)
{
    Metal *m = &s->u.mt;
    uint32_t lt;
    if (s->sound == OH) {
        int32_t l1, tk;
        mt_oh_dec(s, params, &l1, &tk);
        int32_t lnv = mt_ln((uint32_t)mt_a3(s_mt_oh_v0, m->aw), 10);
        lt = mulsat(mt_tau(l1), (uint32_t)lnv);
        if (lt > (uint32_t)tk)
            lt = (uint32_t)tk + mulsat(mt_tau(MT_OH_T2), (uint32_t)lnv) -
                 mulsat((uint32_t)tk, exp2q((MT_OH_T2 - l1) << 8));
    } else if (s->sound == CY) {
        int32_t lsl, l3;
        mt_cy_dec(s, params, &lsl, &l3);
        uint32_t a = mulsat(mt_tau(l3), (uint32_t)mt_ln((uint32_t)mt_a3(s_mt_cy_v3, m->aw), 8));
        uint32_t b = mulsat(mt_tau(lsl), 452198u);
        lt = a > b ? a : b;
    } else {
        lt = mulsat(mt_tau(s->sound == CH ? mt_ch_l1(params) : mt_cb_lb(params)), 452198u);   /* x 6.9 */
    }
    return lt < OPZ_BLOCK_FRAMES ? OPZ_BLOCK_FRAMES : lt > MT_TOP ? MT_TOP : lt;
}

/* A hit: the squares where the frame clock puts them, the envelope at its start; with up (the attack's upper half),
 * the swell first: 30 ms just above 128 .. 1 s at 255 (whole blocks), from silence. */
__attribute__((optimize("Os"))) static void metal_start(State *s, const uint32_t *params, int32_t up)
{
    (void)params;
    Metal *m = &s->u.mt;
    opz_clear(m, sizeof(Metal));
    for (int i = 0; i < 6; i++) m->ph[i] = s->clock * s_mt_inc[i];
    m->aw = mt_accw(s->acc);
    m->at = OPZ_ONE;
    m->dk = -1;
    m->spare = -1;
    m->e[0] = m->e[1] = m->e[2] = m->e[3] = OPZ_ONE;
    if (s->sound == OH) m->e[0] = mt_a3(s_mt_oh_v0, m->aw) << 16;
    if (s->sound == CY) m->e[4] = 0;
    if (s->sound == CB) {   /* its collectors where its gates are */
        m->g[0] = (int16_t)(m->ph[0] < MT_DUTY ? 0 : MT_U);
        m->g[1] = (int16_t)(m->ph[1] < MT_DUTY ? 0 : MT_U);
        m->g[3] = (int16_t)(m->g[0] + m->g[1]);
    }
    if (up) {
        uint32_t ls = mulsat(1323u, exp2q((up * 10363) >> 10));   /* 30 ms x 2^(5.06 up) */
        m->ls = (ls + OPZ_BLOCK_FRAMES - 1) & ~(uint32_t)(OPZ_BLOCK_FRAMES - 1);
        m->t = div1(m->ls);
        m->at = 0;
    }
}

/* A block of the cowbell, cymbal or hats into s_buf; 0 once over. hold: a held loop note (its tail stands still). */
static int metal_block(State *s, const uint32_t *params, uint32_t k16, int hold)
{
    mt_unswell(s);
    if (s->sound == CB) return mt_cb(s, params, k16, hold);
    if (s->sound == CY) return mt_cy(s, params, k16, hold);
    return mt_hat(s, params, k16, hold);
}

/* ---- render --------------------------------------------------------------------------------------------------- */


static int is_metal(uint32_t sound) { return sound >= CB && sound <= CH; }

/* A hit's first block: the sound's start, the envelope's landmarks, the gains. */
__attribute__((noinline)) __attribute__((optimize("Os"))) static void start_hit(State *s, const uint32_t *params)
{
    uint32_t key = s->p_key < 24 ? s->p_key : 0, sound = s->p_sound < SOUNDS ? s->p_sound : BD, prev = s->sound;
    uint32_t v = s->p_vel;
    int roll = s->start == 2, page = s->p_page;
    s->start = 0;
    s->key = (uint8_t)key;
    s->sound = (uint8_t)sound;
    s->note = s->p_note;
    s->clock = s->p_clock;
    s->off = 0;
    s->hp = 0;
    s->fl0 = 0;
    /* the boom page: the key's MIDI pitch (F1 .. E3) over the 808's kick (49.4 Hz, MIDI 31.18) */
    s->shift = (int16_t)(page < 0 ? (int32_t)key * 256 - 558 : 0);
    s->kpitch = 0xffffffffu;   /* the tuning factor, for this shift */
    s->pos = 0;
    s->ending = 0;
    s->choke = s_choke[s->track & 15u];
    s->seed = 0x2545f491u + 7919u * key;
    s->gains.started = 0;
    s->ce = s->cp = s->cl = s->dlp = 0;
    s->cg = 4096;

    /* the accent: forced on the black keys, else from the velocity above 100; below 100 a quieter plain hit. The
     * release dial (ACCENT) scales how hard it triggers the voice */
    int forced = page >= 0 && opz_table(KIT, key, ACCENT) != 0;
    s->accent = forced ? OPZ_ONE : v > 100 ? (fract32)((v > 127 ? 27 : v - 100) * 79536431u) : 0;   /* / 27 */
    s->vel = forced || v >= 100 ? OPZ_ONE : (fract32)(v * 21474836u);                               /* / 100 */
    s->acc = opz_mul_q31(s->accent, opz_param_q31(params[OPZ_P_RELEASE]));

    /* the attack dial: up to 128 a fade-in (0 .. 100 ms); above, none, but the metal swells in reversed and the others
     * get a transient (up: 1 .. 32767 over 129 .. 255) */
    uint32_t att = (uint32_t)dial(params[OPZ_P_ATTACK]);
#ifdef OTOH_FORCE_ATTACK
    att = OTOH_FORCE_ATTACK * 257u;   /* opz cycles --define OTOH_FORCE_ATTACK=byte: time the attack's upper half */
#endif
    int32_t up = att > ATT_HALF ? clampi((int32_t)(((att - ATT_HALF) * ATT_HALF) >> 15), 1, 32767) : 0;
    s->up = (int16_t)up;
    s->tlen = 0xffffu;   /* its transient's values come at its first block */

    /* the drum envelope: the fade-in, then held; the sound itself decides when it ends */
    s->ahd.attack_end = up ? 0 : (uint32_t)clampi((int32_t)((att * 8820u) >> 16), 0, 4410);
    s->ahd.hold_end = 12u * OPZ_SAMPLE_RATE;
    s->ahd.decay_end = 12u * OPZ_SAMPLE_RATE + OPZ_BLOCK_FRAMES;
    s->ahd.coef = OPZ_ONE;
    s->ahd.shape = OPZ_ONE;

    switch (sound) {
    case SD: sd_start(s, params); break;
    case LT: case MT: case HT: case LC: case MC: case HC: tom_start(s, params); break;
    case RS: case CL: rs_start(s, params); break;
    case CP: case MA: cp_start(s, params); break;
    case CB: case CY: case OH: case CH: metal_start(s, params, up); break;
    default: bd_start(s, params, roll, prev); break;
    }
}

/* The level tweak (%) as a Q31 gain. On the OP-Z the tweak is a constant and so is this. */
static fract32 level_gain(void) { return (fract32)(clampi(opz_tweak(OPZ_TWEAK_LEVEL), 0, 100) * 21474836); }


/* ---- the dynamics (sustain) and the output -------------------------------------------------------------------
 * 0: clean. 1 .. 128: a compressor that holds the hit's peak and raises what is under it, fatter and flatter: the knob
 * sweeps its threshold under the peak from 0 to the cmp_thr tweak (-24 dB) and its ratio from 1 to cmp_ratio's (5),
 * the make-up keeping the peak where it was (+19 dB for the tails at the defaults, up to +46); its detector is the
 * block's peak, a block late, rising at cmp_att (12 ms; 0: at once) and falling at cmp_rel (100 ms). Leaving it
 * mid-hit, its gain glides to 1. 129 .. 255: a drive after velocity and accent (they drive it harder), warm then
 * crunchy: an asymmetric soft clip (even harmonics) of the signal raised up to the sat tweak (+12 dB at 191), then the
 * lows (under the xover tweak, 160 Hz) taken out of the clip and kept clean while the rest is raised on to the drive
 * tweak (+72 dB at 255, up to +84), a Tube Screamer's split; make-up tables (by the raise) hold the loudness. Tweak dB
 * count 6 an octave of gain. */

#define DYN_CLEAN 256u     /* the sustain dial up to here: clean */
#define MK_STEP   1792     /* the make-up tables' step: 0.875 octave of raise (Q11), 0 .. 14 octaves (84 dB) in 16 */


/* The make-up (-dB x 2) per sound by the raise (every MK_STEP: 5.25 dB, up to 84), warm (the whole signal into the
 * clip, its bias at 0.25) and crunchy (half the lows round it, split at 160 Hz): measured (K-weighted, velocity 100,
 * the hit's loudest 100 ms, Decay 128 and 255 averaged; the reversed kicks at 3 and 5 steps) to hold each hit's level
 * against its clean one; the tails come out louder, as a drive's do.
 * Interpolated in the raise, then by the square of how far into the crunch half the dial is (the loudness follows
 * the lows' share late). */
#define MK_ROWS SOUNDS

static const uint8_t s_drv_mk[MK_ROWS][2][17] = {
    { { 7, 16, 24, 28, 29, 30, 30, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31 },
      { 4, 12, 20, 26, 29, 30, 31, 31, 32, 32, 32, 32, 32, 32, 32, 32, 32 } },   /* BD */
    { { 7, 17, 26, 33, 39, 43, 46, 48, 49, 50, 50, 50, 51, 51, 51, 51, 51 },
      { 7, 17, 25, 33, 39, 43, 46, 48, 49, 50, 50, 51, 51, 51, 51, 51, 51 } },   /* SD */
    { { 7, 17, 26, 33, 37, 38, 39, 39, 40, 40, 40, 40, 40, 40, 40, 40, 40 },
      { 5, 13, 21, 29, 35, 38, 39, 40, 40, 40, 40, 40, 41, 41, 41, 41, 41 } },   /* LT */
    { { 7, 17, 26, 33, 37, 39, 40, 40, 40, 41, 41, 41, 41, 41, 41, 41, 41 },
      { 5, 14, 23, 30, 36, 38, 39, 40, 40, 41, 41, 41, 41, 41, 41, 41, 41 } },   /* MT */
    { { 7, 17, 25, 32, 36, 38, 39, 40, 40, 40, 40, 40, 40, 40, 40, 40, 41 },
      { 6, 15, 23, 31, 35, 37, 39, 40, 40, 40, 40, 41, 41, 41, 41, 41, 41 } },   /* HT */
    { { 7, 17, 25, 32, 35, 36, 36, 37, 37, 37, 37, 37, 37, 37, 37, 37, 37 },
      { 6, 15, 24, 31, 34, 36, 37, 37, 37, 37, 38, 38, 38, 38, 38, 38, 38 } },   /* LC */
    { { 7, 17, 27, 35, 41, 45, 46, 48, 48, 49, 49, 49, 49, 49, 49, 49, 49 },
      { 6, 16, 25, 34, 41, 44, 46, 47, 48, 49, 49, 49, 49, 49, 49, 49, 49 } },   /* MC */
    { { 7, 17, 26, 33, 37, 40, 41, 42, 43, 43, 43, 43, 43, 43, 43, 43, 43 },
      { 7, 16, 25, 32, 37, 39, 41, 42, 43, 43, 43, 43, 43, 43, 43, 43, 43 } },   /* HC */
    { { 7, 17, 25, 32, 36, 39, 40, 41, 42, 43, 44, 44, 44, 45, 45, 45, 45 },
      { 7, 17, 25, 32, 36, 39, 40, 41, 42, 43, 44, 44, 44, 45, 45, 46, 46 } },   /* RS */
    { { 7, 17, 26, 33, 38, 42, 44, 46, 47, 47, 48, 48, 48, 48, 48, 48, 48 },
      { 7, 17, 26, 33, 38, 42, 44, 46, 47, 47, 48, 48, 48, 48, 48, 48, 48 } },   /* CL */
    { { 6, 16, 22, 27, 31, 33, 34, 35, 35, 36, 36, 36, 36, 36, 36, 36, 36 },
      { 6, 15, 22, 27, 31, 33, 34, 35, 35, 36, 36, 36, 36, 36, 36, 36, 36 } },   /* CP */
    { { 7, 17, 25, 31, 34, 36, 38, 39, 39, 40, 40, 40, 40, 40, 40, 41, 41 },
      { 7, 16, 25, 31, 34, 36, 38, 39, 39, 40, 40, 40, 40, 40, 40, 41, 41 } },   /* MA */
    { { 7, 17, 26, 35, 42, 48, 52, 55, 56, 56, 56, 57, 57, 57, 57, 57, 57 },
      { 7, 17, 26, 35, 42, 48, 53, 55, 56, 57, 57, 57, 57, 57, 57, 57, 57 } },   /* CB */
    { { 7, 17, 26, 35, 43, 49, 52, 53, 54, 54, 54, 54, 54, 54, 54, 54, 54 },
      { 7, 17, 26, 35, 43, 49, 51, 53, 53, 54, 54, 54, 54, 54, 54, 54, 54 } },   /* CY */
    { { 7, 17, 26, 35, 42, 46, 48, 49, 49, 50, 50, 50, 50, 50, 50, 50, 50 },
      { 7, 17, 26, 35, 42, 46, 48, 49, 50, 50, 50, 50, 50, 50, 50, 50, 50 } },   /* OH */
    { { 7, 17, 27, 36, 44, 50, 55, 58, 60, 61, 62, 63, 64, 64, 65, 65, 65 },
      { 7, 17, 27, 36, 44, 50, 54, 57, 59, 61, 62, 63, 64, 64, 65, 65, 65 } },   /* CH */
    { { 7, 16, 24, 27, 28, 29, 30, 30, 30, 30, 31, 31, 31, 31, 31, 31, 31 },
      { 4, 12, 20, 26, 28, 30, 30, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31 } },   /* BOOM */
    { { 7, 17, 25, 29, 31, 32, 33, 33, 34, 34, 34, 34, 34, 34, 34, 34, 34 },
      { 5, 12, 20, 27, 30, 32, 33, 34, 34, 35, 35, 35, 35, 35, 35, 35, 35 } },   /* BOOMR */
    { { 7, 17, 25, 29, 31, 32, 33, 33, 34, 34, 34, 34, 34, 34, 34, 34, 34 },
      { 5, 12, 20, 27, 30, 32, 33, 34, 34, 35, 35, 35, 35, 35, 35, 35, 35 } },   /* BDR */
};

typedef struct Drive {
    int32_t dial, tw;      /* the sustain dial and the sat, drive and xover tweaks these are for (dial 0: none yet) */
    int32_t lpk;           /* the split's one-pole (xover), Q15 */
    int32_t g, sh;         /* the raise before the clip: g / 2^(15 - sh) (g Q15 < 1) */
    int32_t be, cb;        /* the clip's bias and its output at the bias (/ 2), Q15 */
    int32_t m;             /* how much of the lows goes round the clip, Q15 */
    int32_t at, c;         /* the make-up's place: in the tables (Q12 steps) and between them (the crunch, 0 .. 65535) */
} Drive;

static Drive s_drv;   /* one shared entry: tracks with other drives just recompute */
static fract32 s_drv_mkc[MK_ROWS];   /* each row's make-up at s_drv (0: not made yet) */

/* tw: the sat (dB) | drive (dB) << 8 | xover (Hz) << 16 tweaks. */
__attribute__((noinline)) static void drive_at(int32_t dv, int32_t tw)
{
    int32_t ts = tw & 255, td = (tw >> 8) & 255;
    int32_t d = clampi((int32_t)((((uint32_t)dv - ATT_HALF) * 131589u) >> 16), 0, 65535);   /* x 65535 / 32639 */
    int32_t warm = d < 32768 ? d << 1 : 65535, crunch = d < 32768 ? 0 : (d - 32768) << 1;   /* 0 .. 65535 each */
    /* the raise: x1 .. sat warm, then on to drive crunchy (octaves Q11: 6 dB each); 2 x it (from half scale) */
    int32_t sq = (ts << 10) / 3, dq = (td << 10) / 3;   /* constants on the OP-Z */
    int32_t oct = ((warm * sq) >> 16) + ((crunch * (dq - sq)) >> 16);
    uint32_t x = exp2q(oct << 5);   /* 2 x 2^oct, Q15 */
    int32_t sh = clampi(16 - opz_norm32((int32_t)x), 6, 15);   /* x >> sh < 2^15; 15: past it every sample clips */
    s_drv.g = (int32_t)(x >> sh > 32767u ? 32767u : x >> sh);
    s_drv.sh = sh;
    if ((tw ^ s_drv.tw) >> 16) s_drv.lpk = onepole((uint32_t)(tw >> 16) * 97391u) >> 16;   /* 400 Hz: 1815; once */
    s_drv.be = clampi(oct, 0, 4096) << 1;                /* the bias: 0 .. 0.25 over the first 12 dB of raise */
    CLIP2(s_drv.be, s_drv.cb);
    s_drv.m = crunch >> 1;
    s_drv.at = clampi((oct * 18725) >> 13, 0, 16 << 12);   /* oct / MK_STEP, Q12 */
    s_drv.c = crunch;
    s_drv.dial = dv;
    s_drv.tw = tw;
    for (int i = 0; i < MK_ROWS; i++) s_drv_mkc[i] = 0;
}

/* A sound's make-up at the drive, Q31 (<= 0 dB), made once per sound and drive setting. */
__attribute__((noinline)) __attribute__((optimize("Os"))) static fract32 drive_mk(uint32_t sound)
{
    sound = sound < MK_ROWS ? sound : BD;
    if (s_drv_mkc[sound]) return s_drv_mkc[sound];
    const uint8_t(*t)[17] = s_drv_mk[sound];
    int32_t i = s_drv.at >> 12, f = s_drv.at & 4095;
    if (i >= 16) {
        i = 15;
        f = 4096;
    }
    int32_t w = (t[0][i] << 12) + (t[0][i + 1] - t[0][i]) * f, c = (t[1][i] << 12) + (t[1][i + 1] - t[1][i]) * f;
    int32_t q = ((s_drv.c >> 1) * (s_drv.c >> 1)) >> 18;          /* the crunch squared, Q12: it louds late */
    int32_t db2 = w + ((((c - w) >> 4) * q) >> 8);                /* -dB x 2, Q12 */
    s_drv_mkc[sound] = (fract32)(exp2q(-(((db2 >> 4) * 10885) >> 9)) << 15);
    return s_drv_mkc[sound];
}

/* The compressor for a sustain dial (1 .. 32896) and its tweaks: its threshold (Q8 octaves under the peak), slope k
 * (1 - 1 / ratio, Q15) and make-up (Q8 octaves); its detector's attack and release (Q15 a block; att 32768: at once). */
typedef struct Comp {
    int32_t dial, tt, tr, thr, k, mk;
    int32_t ta, tl, att, rel;
} Comp;

static Comp s_cmp;

/* The detector's coefficients for the attack and release tweaks. */
__attribute__((noinline)) __attribute__((optimize("Os"))) static void comp_coefs(void)
{
    int32_t ta = clampi(opz_tweak(OPZ_TWEAK_CMP_ATT), 0, 1000), tl = clampi(opz_tweak(OPZ_TWEAK_CMP_REL), 5, 1000);
    if (ta != s_cmp.ta || tl != s_cmp.tl) {
        s_cmp.rel = decay64(time_q8((uint32_t)tl * 10u)) >> 16;
        s_cmp.att = ta ? 32768 - (decay64(time_q8((uint32_t)ta)) >> 16) : 32768;
        s_cmp.ta = ta;
        s_cmp.tl = tl;
    }
}

/* A Q12 gain over 2^sh as Q31 (saturated below 1). */
static fract32 q12_sh(int32_t g, int32_t sh)
{
    uint32_t v = (uint32_t)g << (19 - sh);
    return v >= 0x80000000u ? OPZ_ONE : (fract32)v;
}

/* The compressor's gain (Q12, 1 .. 256) for the detector's level e under the hit's peak p (both Q15). With an attack,
 * the detector lags the fronts, which then pass at the make-up's gain: capped so the blocks' held peak l comes out at
 * most 6 dB over p (punch, not a hard clip; held: a slow kick's blocks alternate between crests and troughs, and a
 * trough's peak would open the next block's gain). Without an attack the cap never acts (the curve keeps every level
 * under p). */
__attribute__((noinline)) __attribute__((optimize("Os"))) static int32_t comp_gain(int32_t dv, int32_t e, int32_t p, int32_t l)
{
    int32_t tt = clampi(opz_tweak(OPZ_TWEAK_CMP_THR), 0, 48), tr = clampi(opz_tweak(OPZ_TWEAK_CMP_RATIO), 10, 200);
    if (dv != s_cmp.dial || tt != s_cmp.tt || tr != s_cmp.tr) {
        int32_t a = clampi((int32_t)((((uint32_t)dv - DYN_CLEAN) * 65791u) >> 16), 0, 32767);   /* 0 .. 1, Q15 */
        int32_t rq = ((tr - 10) << 8) / 10;   /* ratio - 1, Q8 (a constant on the OP-Z) */
        int32_t c = (rq * a) >> 8;            /* (ratio - 1) a: the ratio at this dial is 1 + c */
        s_cmp.thr = -((a * ((tt * 10885) >> 8)) >> 15);                                    /* -thr a, Q8 octaves */
        s_cmp.k = (int32_t)mulsat((uint32_t)c, div1((uint32_t)(32768 + c)));              /* c / (1 + c), Q15 */
        s_cmp.mk = (-s_cmp.thr * s_cmp.k) >> 15;
        s_cmp.dial = dv;
        s_cmp.tt = tt;
        s_cmp.tr = tr;
    }
    if (p <= 0 || e <= 0) return 4096;
    int32_t lp = log2_q8((uint32_t)p), over = log2_q8((uint32_t)e) - lp - s_cmp.thr;
    int32_t g = s_cmp.mk - ((over > 0 ? over * s_cmp.k : 0) >> 15);
    if (s_cmp.att < 32768 && l > 0) {
        int32_t cap = 256 + lp - log2_q8((uint32_t)l);
        g = g < cap ? g : cap;
    }
    return clampi((int32_t)(exp2q(g << 8) >> 4), 4096, 4096 << 8);
}

/* The output: s_buf (the voice at half scale; y its high half) times the gains ramping from gl to gl + 64 dgl (Q15),
 * ADDED into out twice, saturating (x 2: s_buf is at half scale). On the Blackfin, asm with the gains as one 2 x 16
 * vector (the same bits: compare the outHash with OTOH_NO_ASM). */
__attribute__((noinline)) static void out_clean(fract32 *out, int32_t gl, int32_t dgl, int32_t gr, int32_t dgr)
{
#if defined(__bfin__) && !defined(OTOH_NO_ASM)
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

/* The dynamics run in place on s_buf before out_clean, which reads each value's high half. On the Blackfin, asm (its C
 * twin the same bits: OTOH_NO_ASM). */

/* The compressor: s_buf raised by 2^sh (saturating; the gains carry the rest). Returns the block's peak before it
 * (|s_buf| >> 16, Q15), the detector's input. */
__attribute__((noinline)) static int32_t dyn_comp(int32_t sh)
{
#if defined(__bfin__) && !defined(OTOH_NO_ASM)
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
 * velocity and accent's level va: the raise gz x 2^sh carries them too). */
__attribute__((noinline)) static void dyn_drive(int16_t *lpp, int32_t gz, int32_t va)
{
    int32_t be = s_drv.be, cb = s_drv.cb, m = s_drv.m, mva = M16(m, va), lp = *lpp, sh = s_drv.sh;
#if defined(__bfin__) && !defined(OTOH_NO_ASM)
    /* Two samples at a time as 2 x 16 vectors (y1 | y0: the C's operations on each half), the lows' one-pole run
     * between them; s_buf read a pair ahead, its two words written through two pointers (c0 << 16, then c1 over c0:
     * out_clean reads the high halves only). */
#define V2(x) (((uint32_t)(x) << 16) | (uint16_t)(x))
    if (!m) {
        uint32_t kk = ((uint32_t)gz << 16) | (uint16_t)sh;
        __asm__ volatile(
            "I0 = %[buf];\n\t"
            "I1 = %[buf];\n\t"
            "I2 = %[buf];\n\t"
            "I2 += 4;\n\t"
            "M2 = 8 (X);\n\t"
            "P2 = 32 (X);\n\t"
            "R0 = [I0++];\n\t"
            "R1 = [I0++];\n\t"
            "R2 = PACK (R1.H, R0.H);\n\t"
            "LSETUP (1f, 2f) LC0 = P2;\n"
            "1: R2.H = R2.H * %[kk].H, R2.L = R2.L * %[kk].H (T);\n\t"
            "R2 = ASHIFT R2 BY %[kk].L (V, S) || R0 = [I0++] || NOP;\n\t"
            "R2 = R2 +|+ %[be] (S) || R1 = [I0++] || NOP;\n\t"
            "R3.H = R2.H * R2.H, R3.L = R2.L * R2.L (T);\n\t"
            "R3 = R3 >>> 2 (V);\n\t"
            "R3 = %[k2] -|- R3 (S);\n\t"
            "R2.H = R2.H * R3.H, R2.L = R2.L * R3.L (T);\n\t"
            "R2 = R2 -|- %[cb] (S);\n\t"
            "R3 = R2 << 16 || [I2 ++ M2] = R2 || NOP;\n"
            "2: R2 = PACK (R1.H, R0.H) || [I1 ++ M2] = R3 || NOP;\n\t"
            :
            : [buf] "a"(s_buf), [kk] "d"(kk), [be] "d"(V2(be)), [k2] "d"(V2(CLIP_K)), [cb] "d"(V2(cb))
            : "R0", "R1", "R2", "R3", "P2", "I0", "I1", "I2", "M2", "LC0", "LT0", "LB0", "memory");
    } else {
        /* the constants a pair needs, read in the loads' free slots (I3 back to their start once a pair) */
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

/* The engine's own fades (a choke, the gate mode's release) as S-curves in time: l0 S(1 - t / len), S(x) = x^2 (3 - 2 x)
 * (l0 Q15, t and len in samples): no corner where they leave or land, as long as a linear one. The OS's fades (a steal,
 * a kill: ~8.7 ms, front-loaded but smooth) keep its own trajectory. Per block. */
__attribute__((noinline)) __attribute__((optimize("Os"))) static fract32 fade_s(uint32_t t, uint32_t len, int32_t l0)
{
    if (t >= len) return 0;
    int32_t x = 32767 - clampi((int32_t)mulsat(t, div1(len)), 0, 32767);   /* 1 - t / len, Q15 */
    uint32_t x2 = ((uint32_t)x * (uint32_t)x) >> 15, sx = (x2 * (uint32_t)(98304 - 2 * x)) >> 16;   /* Q14 */
    return (fract32)(((uint32_t)l0 * sx) << 2);
}


void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    (void)pitchSlope;
    State *s = state;
    s_clock += OPZ_BLOCK_FRAMES;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
    if (s->start) start_hit(s, params);
    /* the play mode (the note style byte, zones of 64: retrig, mono (the OS's voicing), gate, loop) and the key held */
    int pm = dial(params[OPZ_P_NOTE_STYLE]) >> 14;
#ifdef OTOH_FORCE_MODE
    pm = OTOH_FORCE_MODE;   /* opz cycles --define OTOH_FORCE_MODE=0..3: time a play mode */
#endif
    int held = OPZ_ADSR_GATE(env) && !s->off, metal = is_metal(s->sound);
    /* the host's tuning (pitch / 1024) as a Q16 factor */
    if (pitch != s->kpitch) {
        s->kpitch = pitch;
        s->k16 = (pitch > 4 * OPZ_DRUM_UNITY_PITCH ? 4 * OPZ_DRUM_UNITY_PITCH : pitch) << 6;
    }
    uint32_t k16 = s->k16;

    s->acc = opz_mul_q31(s->accent, opz_param_q31(params[OPZ_P_RELEASE]));
    int alive;
    switch (s->sound) {
    case SD: alive = sd_block(s, params, k16); break;
    case LT: case MT: case HT: case LC: case MC: case HC: alive = tom_block(s, params, k16); break;
    case RS: case CL: alive = rs_block(s, params, k16); break;
    case CP: case MA: alive = cp_block(s, params, k16); break;
    case CB: case CY: case OH: case CH: alive = metal_block(s, params, k16, pm == 3 && held); break;
    default: alive = bd_block(s, params, k16); break;   /* BD, boom, the reversed kicks */
    }
    /* a sound that is over wrote nothing: silence under the end's fade, not the last render's s_buf (another voice's).
     * The transient: from the hit's second block until it's over; not on the metal (it swells in reversed instead) nor
     * on the reversed kicks (they end on their own click) */
    if (!alive)
        for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) s_buf[j] = 0;
    else if (s->up && s->tlen && !metal && s->sound < BOOMR && s->pos)
        tr_block(s, opz_table(KIT, s->key, TRANSIENT), opz_table(KIT, s->key, TR_LEVEL));

    /* the loop mode: while the key is held, the hit starts again once it has fallen 42 dB under its peak (or ended): a
     * roll at the sound's own length, which Decay sets (the metal holds its tail instead). The peaks come from every
     * 4th sample (a few dB low on the highs, plenty for a 42 dB threshold, a quarter of the cost), from the hit's second
     * block (its first is its costliest; no roll comes before the fourth) */
    int roll = 0;
    if (pm == 3 && held && !metal && !s->ending) {
        int32_t pk = 0;
        for (int j = s->pos ? 0 : OPZ_BLOCK_FRAMES; j < OPZ_BLOCK_FRAMES; j += 4) {
            int32_t a = s_buf[j] >> 16;
            a = a < 0 ? -a : a;
            pk = a > pk ? a : pk;
        }
        if (pk > s->hp) s->hp = (int16_t)pk;
        roll = !alive || (s->pos >= 4u * OPZ_BLOCK_FRAMES && pk < (s->hp >> 7));
        if (roll) {   /* the next block starts it (2: a roll); a reversed kick's next swell keeps to the grid */
            if (s->sound >= BOOMR) s->rlag = (int16_t)(s->rlag + s->pos + OPZ_BLOCK_FRAMES - s->u.bd.step);
            s->start = 2;
        }
    }
    if (!s->ending && !roll) {
        if (s->sound == OH && s->choke != s_choke[s->track & 15u])
            end_soon(s, (uint32_t)(clampi(opz_tweak(OPZ_TWEAK_CHOKE), 5, 500) * 441 + 50) / 100);
        else if (pm == 2 && !held)   /* the gate mode: the key's release ends the hit */
            end_soon(s, (uint32_t)(clampi(opz_tweak(OPZ_TWEAK_GATE), 10, 5000) * 441 + 50) / 100);
        else if (!alive || s->pos > 10u * OPZ_SAMPLE_RATE)
            end_soon(s, OPZ_BLOCK_FRAMES);
    }
    s_cb->updateParametersAHD(env, s->pos, s->ahd.attack_end, s->ahd.hold_end, s->ahd.decay_end, s->ahd.coef,
                              s->ahd.shape);
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
    /* a ringing kick faded by the OS (its retrigger's steal, or a pattern change): its next hit on this voice rings on
     * if it comes at once */
    if ((s->sound == BD || s->sound == BOOM) && OPZ_ADSR_STAGE(env) == OPZ_STAGE_FADE && !s->ending) {
        s->u.bd.faded = 1;
        s->u.bd.stamp = seq_stamp();
    }

    /* velocity (below 100: quieter; the accent is the voice's own, its trig's swing); the level: the track's x the
     * level tweak, then the key's (-24 .. +6 dB: x 2 at most) */
    fract32 va = s->vel;
    fract32 amp = mulq(mulq(2147483600, s->track_gain), level_gain());
    int32_t kdb = clampi(opz_table(KIT, s->key, LEVEL), -24, 6);
    if (kdb) amp = opz_shl_q31(mulq(amp, (fract32)(exp2q(kdb * 10885) << 14)), 1);   /* 2^(dB / 6.02), Q30 */
    int32_t sv = dial(params[OPZ_P_SUSTAIN]);
#ifdef OTOH_FORCE_SUSTAIN
    sv = OTOH_FORCE_SUSTAIN * 257;   /* opz cycles --define OTOH_FORCE_SUSTAIN=byte: time the compressor or a drive */
#endif
    int32_t mode = sv <= (int32_t)DYN_CLEAN ? 0 : sv <= (int32_t)ATT_HALF ? 1 : 2;
    if (mode == 2) {
        int32_t tw = clampi(opz_tweak(OPZ_TWEAK_SAT), 0, 48) | clampi(opz_tweak(OPZ_TWEAK_DRIVE), 0, 84) << 8 |
                     clampi(opz_tweak(OPZ_TWEAK_XOVER), 80, 2000) << 16;
        if (sv != s_drv.dial || tw != s_drv.tw) drive_at(sv, tw);
        amp = mulq(amp, drive_mk(s->sound));
    } else {
        amp = mulq(amp, va);
    }

    fract32 dl, dr;
    opz_voice_gains(&s->gains, params, amp, OPZ_ONE, &dl, &dr);
    fract32 level = OPZ_ADSR_LEVEL(env), coef = OPZ_ADSR_COEF(env), step = OPZ_ADSR_STEP(env), end;
    if (coef == OPZ_ONE) {
        end = opz_add_q31(level, opz_shl_q31(step, 6));
    } else {
        end = level;
        for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) end = opz_ahd_tick(end, coef, step);
    }
    /* the levels at the block's ends: the envelope's (the engine's choke and gate fades as S-curves), and the
     * compressor's gain (Q12, from the last blocks' detector) over 2^sh */
    if (s->ending > 1 && OPZ_ADSR_STAGE(env) == OPZ_STAGE_RELEASE) {
        if (!s->fl0) {
            s->fl0 = (int16_t)clampi(level >> 16, 1, 32767);
            s->fpos = s->pos;
            s->flen = (uint16_t)clampi((int32_t)(s->ahd.decay_end - s->pos), 1, 65535);
        }
        level = fade_s(s->pos - s->fpos, s->flen, s->fl0);
        end = fade_s(s->pos + OPZ_BLOCK_FRAMES - s->fpos, s->flen, s->fl0);
    }
    fract32 a0 = level, a1 = end;
    int32_t cg = 4096, sh = 0, ex = 0;
    if (mode == 1) {
        comp_coefs();
        cg = comp_gain(sv, s->ce, s->cp, s->cl);
    } else if (s->cg > 4160 && s->pos >= 4u * OPZ_BLOCK_FRAMES) {   /* out of the compressor mid-hit: its gain glides
                                                                      * to 1 (x 0.875 a block, ~11 ms); in a hit's
                                                                      * first blocks (its costliest) it is ~1 anyway */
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
    int32_t l0 = mulq(a0, gl) >> 16, r0 = mulq(a0, gr) >> 16;
    int32_t l1 = mulq(a1, gl1) >> 16, r1 = mulq(a1, gr1) >> 16;
    if (ex) {
        l0 = clampi(l0 << ex, 0, 32767);
        r0 = clampi(r0 << ex, 0, 32767);
        l1 = clampi(l1 << ex, 0, 32767);
        r1 = clampi(r1 << ex, 0, 32767);
    }
    if (mode == 1) {
        int32_t pk = dyn_comp(sh), e = (s->ce * s_cmp.rel) >> 15;
        if (pk > e) e += ((pk - e) * s_cmp.att) >> 15;   /* att 32768: the peak at once */
        s->ce = (int16_t)e;
        e = (s->cl * 31831) >> 15;   /* the held peak: up at once, down with a 50 ms time constant (a slow kick's
                                      * blocks alternate between its crests and troughs) */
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
    s->pos += OPZ_BLOCK_FRAMES;
}

OPZ_EXPORTS_INSTRUMENT();

