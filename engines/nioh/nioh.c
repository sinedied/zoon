/*
 * nioh — a TR-909 kit for the OP-Z's drum tracks (kick, snare, perc, sample): the 909's eleven sounds on the
 * white keys in its panel's order, their accented hits on the black keys, and three variants.
 *
 *   keys     F3 BD, G3 SD, A3 LT, B3 MT, C4 HT, D4 RS, E4 CP, F4 CH, G4 OH, A4 crash, B4 ride; each black key plays the
 *            white key on its left fully accented (C#5 the clap, D#5 the ride); C5 a half-open hat, D5 a choked crash,
 *            E5 rim and clap together. Octave presses move the kit 12 semitones.
 *   P1       tune: the 909's Tune dial (0 = 0, 128 = noon, 255 = 10); the hats', the rim's and the clap's are extras
 *   P2       the 909's second dial: BD attack, SD snappy; toms the sweep's depth, RS and the cymbals a tone, CP the
 *            spread of its bursts (extras)
 *   attack   a fade-in, 0 .. 100 ms
 *   decay    the 909's Decay dial (SD: its Tone; RS: the ring; CP: the tail; crash and ride: an extra)
 *   sustain  a warm overdrive: 0 the clean 909, up to a hard drive
 *   release  the 909's Accent dial: how much an accent adds (level and, on BD and SD, punch)
 *
 * Velocity is the accent: up to 100 (the OP-Z's step default) a plain hit, quieter below; 100 .. 127 a growing
 * accent; the black keys a full one. The dials are absolute and track-wide, as the 909's: the knobs set the sound.
 *
 * BD, SD, toms, RS and CP are synthesized (our own fixed-point DSP, after measurements of TR-909 models); CH, OH,
 * crash and ride play TR-909 samples (samples.h: 4.25 bits a sample, decoded as they play) through a VCA, as the 909
 * plays its ROMs. A closed hat chokes the open and half-open hats ringing on its track.
 *
 * Every hit restarts its oscillators, filters and noise: the same key, dials and velocity give the same sound. A voice
 * ends itself when its sound has decayed (or a hat is choked) by moving the drum envelope's end to now.
 *
 * Same ground rules as every engine: integers only, no division in the sample loop, P1, P2 and the green page read
 * every block, level, pan and velocity applied here (opz_voice_gains).
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_env.h"
#include "opz_tweak.h"
#include "samples.h"

enum { BD, SD, LT, MT, HT, RS, CP, CH, OH, CRASH, RIDE, RSCP, SOUNDS };
enum { CHOKE_NONE, CHOKE_CLOSED, CHOKE_OPEN };

_Static_assert(OPZ_TABLE_KIT_ROWS == 24, "the kit table has one row per key");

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

/* Per-block arithmetic, out of line: the SDK's inline versions repeated in every model cost kilobytes. */
__attribute__((noinline)) static uint32_t mulsat(uint32_t a, uint32_t b) { return opz_mul_u32_shr16_sat(a, b); }
__attribute__((noinline)) static uint32_t exp2q(int32_t x) { return opz_exp2_q16(x); }
__attribute__((noinline)) static fract32 mulq(fract32 a, fract32 b) { return opz_mul_q31(a, b); }
__attribute__((noinline)) static fract32 recipq(int32_t m) { return opz_recip_q31(m); }
__attribute__((noinline)) static uint32_t div1(uint32_t n) { return opz_div_one_by(n); }
__attribute__((noinline)) static fract32 onepole(uint32_t inc) { return opz_onepole_coef(inc); }
__attribute__((noinline)) static fract32 sine(uint32_t ph) { return opz_sine(ph); }

/* A dial (a parameter word) as 0 .. 65535. */
static inline int32_t dial(uint32_t p) { return opz_param_u16(p); }

/* a + (b - a) d for a dial d (0 .. 65535). */
static inline int32_t along(int32_t a, int32_t b, int32_t d) { return a + (((b - a) * (d >> 1)) >> 15); }   /* |b - a| < 2^15 */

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

/* Per-block factor of an exponential decay with time constant 2^(l / 256) samples: e^(-64 / samples). Per block. */
__attribute__((noinline)) static fract32 decay64(int32_t l)
{
    uint32_t t = exp2q((18 * 256 - clampi(l, 4 * 256, 4600)) << 8);
    int32_t x = (int32_t)(opz_mul_u32_shr16(t >> 8, 1512767u) >> 8);
    uint32_t c = exp2q(-x);
    return c >= 0x10000u ? OPZ_ONE : (fract32)(c << 15);
}

/* A time constant set by a dial between two times (0.1 ms), exponentially: its per-block decay. */
__attribute__((noinline)) static fract32 decay_dial(uint32_t lo_dms, uint32_t hi_dms, int32_t d)
{
    return decay64(along(time_q8(lo_dms), time_q8(hi_dms), d));
}

/* Semitones (Q8) as a Q16 frequency factor. */
__attribute__((noinline)) static uint32_t semis_q16(int32_t st_q8) { return exp2q((clampi(st_q8, -96 * 256, 96 * 256) * 21845) >> 10); }

/* ---- shared synthesis pieces ---------------------------------------------------------------------------------- */

/* fract16 arithmetic (Q15, saturating; the product truncates): one instruction each on the Blackfin. */
#if defined(__bfin__)
#define M16(a, b) __builtin_bfin_mult_fr1x16((fract16)(a), (fract16)(b))
#define A16(a, b) __builtin_bfin_add_fr1x16((fract16)(a), (fract16)(b))
#define SHL16(a, n) __builtin_bfin_shl_fr1x16((fract16)(a), (n))
#else
static inline int32_t sat16(int32_t x) { return x > 32767 ? 32767 : x < -32768 ? -32768 : x; }
#define M16(a, b) sat16(((int32_t)(int16_t)(a) * (int16_t)(b)) >> 15)
#define A16(a, b) sat16((int32_t)(int16_t)(a) + (int16_t)(b))
#define SHL16(a, n) sat16((int32_t)(int16_t)(a) << (n))
#endif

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

/* tanh of a Q12 value, Q15, per block. */
__attribute__((noinline)) static int32_t tanh12(int32_t x)
{
    int32_t y;
    TANHV(clampi((x * 21845) >> 13, -32767, 32767), y);
    return y;
}


/* sin of a Q32 phase from the host's table, Q15. */
#define SIN15(sn, ph) (((const int16_t *)(sn))[(((uint32_t)(ph) >> 18) | 1u)])   /* the Q31 entry's high half */

/* A Chamberlin state-variable filter's coefficients for a cutoff in Hz: f = 2 sin(pi fc / fs), Q15. */
__attribute__((noinline)) static int32_t svf_f(uint32_t hz) { return sine(hz * 97391u >> 1) >> 15; }

/* An envelope's value over the block: from v, by a per-block factor; the samples ramp linearly between. */
static inline fract32 env_next(fract32 v, fract32 factor) { return opz_mul_q31(v, factor); }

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

/* ---- toms (LT, MT, HT) ---------------------------------------------------------------------------------------
 * A sine with its 2nd, 3rd and 5th harmonics and a sub at ~0.64 f (with its 3rd), each driven into tanh by a drive
 * that relaxes from ~3.6 to 1; the pitch falls by two exponentials to the tuned anchor (its value 325 ms in). An attack
 * partial at ~1.7-2.1 f with a short glide, band-passed noise (~550 Hz, for 300 Hz-1 kHz) with a burst, and a click
 * (1.5 .. 11 kHz). Everything through tanh(0.3 x). Times are Q8 log2 of samples (τ), levels Q15 unless noted. */

typedef struct TomK {
    int16_t hz[3];        /* the anchor at tune 0, noon, 10: Hz Q4 */
    int16_t fast[3], slow[3], glide[3];   /* sweep depths, attack glide: Hz Q4, low/centre/high */
    int16_t alvl[3];      /* attack partial level, Q12 */
    int16_t fast_off, slow_off;           /* the sweeps' values at 325 ms */
    int16_t l_fast, l_slow, l_glide, l_drive;
    int16_t sub_ratio, sub_lvl, h2, h3, h5, sub_h3;
    uint16_t ph[3];       /* start phases: main, sub, attack (Q16 turns) */
    int16_t a_ratio;      /* attack partial over the anchor, Q12 */
    int16_t l_arise, l_atk, l_brise;
    int16_t drive;        /* the drive at the hit, Q12 */
    int16_t l_body, l_late, sw;           /* body decay, after the switch (block sw x decay) */
    int16_t l_sub, l_sublate, len;        /* sub decays; the voice's length (blocks x decay) */
    int16_t l_nrise, nlvl, l_noise, nburst, l_nburst, n_hz;   /* nlvl Q10; n_hz: the noise band's centre */
    int16_t clvl, l_crise, l_click, cburst, l_cburst, c_a;    /* cburst Q12; c_a: the click's high-pass (1.5 kHz), Q15 */
    int16_t out;          /* the output tanh's input scale */
} TomK;

static const TomK s_tom[3] = {
    { { 916, 1397, 1816 }, { 520, 580, 607 }, { 10, 5, 1 }, { 896, 960, 960 }, { 4710, 4710, 4710 }, 9, 4105, 2756, 3265, 2804, 2911, 20972, 17203, 1638, 4424, 1147, 3604, { 45257, 64700, 31479 }, 8479, 1910, 2459, 1737, 14746, 3225, 3130, 241, 3246, 3151, 1170, 2523, 6502, 2385, 14582, 1260, 548, 3749, 1788, 2482, 16179, 1097, 6304, 10158 },
    { { 1152, 1760, 2294 }, { 448, 626, 768 }, { 354, 382, 394 }, { 768, 720, 784 }, { 6554, 5530, 5530 }, 0, 9432, 2463, 3454, 3060, 2505, 21103, 14746, 2064, 4424, 983, 4588, { 39323, 45007, 41617 }, 6922, 1910, 2510, 1737, 14746, 3144, 3035, 103, 3213, 3074, 941, 2523, 6502, 2385, 14582, 1260, 548, 4325, 1087, 2338, 0, 0, 6304, 9601 },
    { { 1560, 2217, 3016 }, { 516, 671, 827 }, { 388, 391, 391 }, { 1264, 1264, 1264 }, { 7578, 7578, 7578 }, 0, 885, 2466, 3060, 2788, 2911, 20578, 12452, 2064, 4751, 1180, 3604, { 35881, 50170, 31291 }, 6963, 1910, 2482, 1737, 11469, 3115, 2888, 207, 3133, 2906, 868, 2106, 3430, 2385, 19005, 1457, 568, 4047, 1353, 2468, 17531, 957, 6304, 9830 },
};

enum { TE_F, TE_S, TE_G, TE_D, TE_EB, TE_ES, TE_RB, TE_A, TE_AR, TE_N, TE_NB, TE_NR, TE_C, TE_CB, TE_CR, TE_COUNT };

typedef struct Tom {
    uint32_t ph[3];           /* main, sub, attack */
    fract32 e[TE_COUNT];      /* envelopes (the rises' remainders: 1 - rise) */
    fract32 f[TE_COUNT];      /* their per-block factors */
    OpzSvf n1, c1;            /* the noise band, the click's high-pass */
    int32_t zlast;            /* the last half-rate sample, Q15 */
    uint32_t inc[3];          /* the last block's end increments: main, sub, attack */
    uint32_t dkey;            /* the tune and P2 dials dv was made for */
    int16_t dv[4];            /* their sweep depths (fast, slow), glide and attack level */
    int32_t obp;              /* and its 1 / (2 tanh g) */
    uint32_t key;             /* the decay dial the factors were derived for (+1) */
    uint16_t blocks, sw, len;
    uint8_t which;
} Tom;

/* The factors the decay dial doesn't move, made once (initModule). */
#define TOM_FIXED 8
static const uint8_t s_tom_fixed[TOM_FIXED] = { TE_F, TE_S, TE_G, TE_D, TE_RB, TE_AR, TE_NR, TE_CR };
static fract32 s_tom_cf[3][TOM_FIXED];

static void tom_init(void)
{
    for (int w = 0; w < 3; w++) {
        const TomK *k = &s_tom[w];
        const int16_t l[TOM_FIXED] = { k->l_fast, k->l_slow, k->l_glide, k->l_drive, k->l_brise, k->l_arise, k->l_nrise, k->l_crise };
        for (int i = 0; i < TOM_FIXED; i++) s_tom_cf[w][i] = decay64(l[i]);
    }
}

__attribute__((noinline)) static void tom_factors(Tom *t, int32_t dd)
{
    const TomK *k = &s_tom[t->which];
    int32_t d = clampi(655 + (int32_t)(((uint32_t)dd * 64881u) >> 16), 3277, 65536);   /* 0.01 + 0.99 v, 0.05 .. 1, Q16 */
    int32_t ld = log2_q8((uint32_t)d) - 16 * 256;
    for (int i = 0; i < TOM_FIXED; i++) t->f[s_tom_fixed[i]] = s_tom_cf[t->which][i];
    uint32_t late = t->blocks >= t->sw;
    t->f[TE_EB] = decay64((late ? k->l_late : k->l_body) + ld);
    t->f[TE_ES] = decay64((late ? k->l_sublate : k->l_sub) + ld);
    t->f[TE_A] = decay64(k->l_atk + ld);
    t->f[TE_N] = decay64(k->l_noise + ld);
    t->f[TE_NB] = decay64(k->l_nburst + ld);
    t->f[TE_C] = decay64(k->l_click + ld);
    t->f[TE_CB] = k->cburst ? decay64(k->l_cburst + ld) : 0;
    t->sw = (uint16_t)((k->sw * d) >> 16);
    t->len = (uint16_t)(((k->len * d) >> 16) + 69);   /* + 0.1 s */
    t->key = (uint32_t)dd + 1u;
}


/* ---- bass drum ------------------------------------------------------------------------------------------------
 * A near-sine (2nd and 3rd harmonics at -27 and -24 dB) swept by one pole from 268 Hz to 52.6 Hz; Tune sets the
 * sweep's time (6.8 .. 29 ms). The amplitude holds, then decays (Decay: 10 .. 94 ms, the hold 0.67 of it), with a
 * small DC thump riding on it. The hit: a 2 ms rise into a sharp negative spike (the thud, Attack's click), an onset
 * pulse and the body starting in its negative lobe 2.7 ms after the trigger; and the 909's filtered noise, which
 * Attack adds too. */

static const int16_t s_bd_thud[144] = { 0, 281, 545, 795, 1030, 1251, 1460, 1657, 1842, 2017, 2182, 2337, 2484, 2622, 2752, 2874, 2990, 3099, 3201, 3298, 3389, 3475, 3556, 3632, 3704, 3772, 3836, 3896, 3953, 4006, 4057, 4104, 4149, 4191, 4231, 4269, 4304, 4337, 4369, 4398, 4426, 4453, 4477, 4501, 4523, 4543, 4563, 4581, 4599, 4615, 4631, 4645, 4659, 4672, 4684, 4695, 4706, 4716, 4726, 4735, 4744, 4752, 4759, 4766, 4773, 4780, 4786, 4791, 4796, 4801, 4806, 4811, 4815, 4819, 4823, 4826, 4829, 4832, 4835, 4838, 4841, 4843, 4846, 4848, 4850, 4852, 4854, 4855, 4857, 4858, 4860, 4861, 4825, -887, -11797, -21374, -22853, -20221, -17892, -15831, -14007, -12394, -10966, -9703, -8586, -7597, -6722, -5947, -5262, -4656, -4120, -3645, -3225, -2854, -2525, -2234, -1977, -1749, -1548, -1370, -1212, -1072, -949, -839, -743, -657, -581, -515, -455, -403, -356, -315, -279, -247, -218, -193, -171, -151, -134, -118, -105, -93, -82, -73 };
static const int16_t s_bd_tau[5] = { 2108, 2236, 2363, 2520, 2648 };   /* the sweep's time constant at tune 0, 2.5, 5, 7.5, 10 */

#define BD_BODY    121      /* samples: the body's start (2.74 ms); its oscillator starts 18 samples before, at pi */
#define BD_OSC     103
#define BD_PULSE   98       /* the onset pulse's start: a half sine (4 samples), then two exponentials */
#define BD_PULSE_END 354    /* the pulse at -80 dB */
#define BD_NOISE   95       /* the 909's noise's start */

typedef struct Kick {
    uint32_t ph;         /* the body's phase */
    fract32 sweep;       /* (f - fe) / (fc - fe), Q30 (up to 2 before the body's start) */
    fract32 amp;         /* the amplitude after its hold */
    fract32 thump;       /* e^(-t / 8 ms): the thump is 0.06 (1 - this) */
    int32_t pa, pb;      /* the onset pulse's two exponentials, Q15 */
    fract32 nz, lp;      /* the attack noise's envelope and low-pass */
    int32_t zq;          /* the oscillator's last quarter-rate value */
    uint16_t blocks;
} Kick;

/* ---- snare drum -----------------------------------------------------------------------------------------------
 * The body: two oscillators (125 .. 255 Hz and 1.29 x that over the tune dial) as their 7 strongest partials and
 * intermodulation products (f1, f2, 2f1 - f2, f2 - f1, 2f2 - f1, 2f1, 3f1 - f2), each with its own fitted envelope,
 * all swept up by +250 Hz (6 ms) and +7 Hz (60 ms) at the hit, starting 2.3 ms in, ending near 200 ms. The snappy
 * noise: white noise coloured around 7 kHz, a 3.6 ms rise with a crack at 3.6 ms and a ~100 ms stretched tail, with
 * three short transients (750 Hz, 1.45 kHz, 5.1 kHz) as its attack; Snappy sets its level. The 909's body noise: the
 * same noise, low-passed by Tone (which colours the snappy noise too), decaying with the body. A gate ends it all by
 * 356 ms. */

#define SD_PARTS 7
#define SD_BODY  100        /* samples: the body's start (2.28 ms) */

typedef struct SdPart {
    int8_t m, n;            /* the partial is m f1 + n f2 */
    int16_t s[5], c[5];     /* its sine and cosine amplitudes: polynomials in E^16, E^8, E^4, E^2, E (Q13) */
} SdPart;

static const SdPart s_sd_part[SD_PARTS] = {
    { 1, 0, { -543, 2415, 470, -68, 20 }, { -1116, 3094, -2919, 504, -182 } },
    { 0, 1, { 2920, -2183, 1494, -377, 100 }, { -162, 424, 394, -75, 17 } },
    { 2, -1, { -2409, 1487, -542, -210, 187 }, { 625, -2724, 3843, -3150, 1174 } },
    { -1, 1, { 3759, -8872, 12435, -10558, 3834 }, { -2458, 6782, -9816, 8434, -3088 } },
    { -1, 2, { -522, 1686, -2636, 2327, -872 }, { 1509, -1835, 1488, -927, 272 } },
    { 2, 0, { -1395, 2455, -2434, 2045, -783 }, { -291, 2870, -4752, 4239, -1655 } },
    { 3, -1, { 570, -1247, 1629, -1358, 495 }, { -1414, 2535, -3088, 2491, -885 } },
};

static const int16_t s_sd_early[57] = { 0, 1314, 2654, 4090, 5678, 7441, 9346, 11293, 13128, 14671, 15764, 16311, 16308, 15881, 15309, 14687, 14089, 13575, 13164, 12837, 12580, 12460, 12439, 12477, 12545, 12624, 12704, 12779, 12847, 12906, 12959, 13004, 13042, 13074, 13101, 13122, 13139, 13152, 13161, 13166, 13169, 13168, 13165, 13159, 13151, 13142, 13130, 13116, 13101, 13085, 13067, 13048, 13028, 13007, 12985, 12962, 12938 };
static const int16_t s_str15[33] = { 32767, 31350, 28917, 26044, 23009, 19992, 17114, 14453, 12054, 9936, 8100, 6534, 5219, 4129, 3236, 2514, 1937, 1480, 1121, 843, 629, 466, 343, 250, 181, 131, 94, 66, 47, 33, 23, 16, 11 };
static const int16_t s_str16[33] = { 32767, 31631, 29426, 26654, 23605, 20489, 17459, 14625, 12054, 9785, 7828, 6175, 4805, 3691, 2800, 2098, 1553, 1136, 822, 588, 416, 291, 202, 138, 94, 63, 42, 28, 18, 12, 8, 5, 3 };

typedef struct Snare {
    uint32_t ph[SD_PARTS];   /* partial phases */
    int16_t as[SD_PARTS], ac[SD_PARTS];   /* their sine and cosine amplitudes at the block's start, Q15 */
    uint32_t binc[3];        /* the last block's end increments of f1, f2 and the sweep */
    int32_t zq;              /* the body's last quarter-rate sample */
    int32_t u1, u2, v1, v2;  /* the noise colour's two biquads (transposed direct form 2) */
    int16_t lp;              /* Tone's low-pass */
    int16_t gs, gb;          /* the noise gains at the last block's end */
    uint16_t blocks;
} Snare;

/* ---- rim shot ------------------------------------------------------------------------------------------------
 * Eight damped resonant modes (fitted to a 909 rim shot's spectrum: 215, 225, 275, 475, 706, 988, 3133 Hz and a
 * 25 Hz thump), each a rotating phasor started at its amplitude and phase, plus a short click of filtered noise for
 * the modes left out (700 Hz high-pass, two 800 Hz low-passes, 3 ms). Tune scales every frequency (+-1 octave);
 * P2 the click (tone: none, as fitted at noon, x 2); Decay damps every mode more (noon: as fitted) and moves the
 * fade-out window. */

#define RS_MODES 8
#define RS_HI    5          /* the mode above 1 kHz (3133 Hz), at full rate; the others at a quarter rate */
#define RS_LAYER 4          /* the modes in the RS + CP key: the strongest (92 % of the energy) */

typedef struct RsMode {
    int16_t hz;
    uint32_t itau;          /* 2^31 / tau (samples): the mode's damping per sample */
    int16_t re, im;         /* its starting phasor (quarter scale), Q15 */
} RsMode;

static const RsMode s_rs_mode[RS_MODES] = {
    { 475, 5560783, 1268, -5111 },   /* 475 Hz, tau 8.757 ms */
    { 215, 3810609, 3460, -2388 },   /* 215 Hz, tau 12.779 ms */
    { 275, 30453893, -3116, 9899 },   /* 275 Hz, tau 1.599 ms */
    { 988, 9801887, -2070, -2913 },   /* 988 Hz, tau 4.968 ms */
    { 225, 3154484, 880, -720 },   /* 225 Hz, tau 15.437 ms */
    { 3133, 20872599, 858, 618 },   /* 3133 Hz, tau 2.333 ms */
    { 706, 6717585, -1474, 700 },   /* 706 Hz, tau 7.249 ms */
    { 25, 6717585, 14, -2142 },   /* 25 Hz, tau 7.249 ms */
};

typedef struct Rim {
    fract32 re[RS_MODES], im[RS_MODES];
    int16_t c[RS_MODES], s[RS_MODES];   /* rho cos theta, rho sin theta, Q15 (a quarter-rate step but RS_HI's) */
    uint32_t key;                       /* the dials the coefficients were made for */
    int32_t hx, hy, l1, l2;             /* the click's filters */
    fract32 ce;                         /* its envelope */
    int16_t trim;                       /* the tune's level trim x 0.794, Q15 */
    uint16_t fade0, fade1;              /* the fade-out window (samples) */
    int32_t zq;                         /* the quarter-rate modes' last sum */
} Rim;

/* ---- hand clap -----------------------------------------------------------------------------------------------
 * One noise source through two filters: the body (a 1.4 kHz band with some highs: the bursts) and the room (a 914 Hz
 * band, low-passed at 2.1 kHz: the reverb tail). Their levels follow fitted envelopes (bursts at 0.4, 12.1,
 * 23.8 and 32.2 ms, the last held, then the room's ~100 ms decay) and a fine contour gates them (-12 dB in the gaps,
 * spikes at the onsets), after a mild cubic expansion. Spread stretches or squeezes the burst region (noon as
 * fitted, 0: one clap); Decay sets the room's level (x0 .. x3); Tune moves both filters (+-1 octave). */

static const uint8_t s_cp_body[70] = { 46, 46, 46, 46, 46, 51, 56, 62, 67, 72, 76, 81, 86, 81, 58, 47, 42, 40, 40, 42, 46, 52, 57, 62, 67, 72, 77, 82, 86, 81, 58, 48, 42, 40, 40, 42, 46, 51, 56, 61, 65, 65, 55, 47, 42, 39, 38, 38, 38, 39, 39, 40, 41, 42, 42, 43, 43, 44, 44, 45, 46, 47, 48, 48, 49, 50, 50, 51, 51, 51 };   /* -dB x 2, every 32 samples */
static const uint8_t s_cp_room[70] = { 74, 74, 75, 78, 82, 84, 86, 75, 62, 61, 61, 64, 68, 72, 75, 73, 61, 55, 57, 62, 67, 75, 69, 57, 55, 54, 54, 54, 56, 62, 62, 60, 61, 62, 69, 78, 69, 68, 67, 64, 64, 66, 67, 68, 67, 68, 71, 74, 73, 71, 71, 72, 75, 77, 77, 76, 75, 75, 76, 76, 78, 79, 80, 79, 78, 77, 78, 78, 79, 81 };   /* -dB x 2, every 64 samples */
static const uint8_t s_cp_gate[146] = { 60, 134, 151, 124, 109, 107, 98, 81, 72, 72, 69, 60, 55, 56, 57, 56, 55, 61, 66, 65, 60, 55, 55, 58, 59, 57, 54, 58, 66, 67, 62, 60, 59, 60, 59, 56, 53, 44, 29, 19, 16, 16, 16, 16, 16, 16, 16, 33, 75, 102, 93, 75, 68, 62, 56, 55, 60, 60, 55, 53, 57, 60, 58, 60, 64, 66, 65, 61, 61, 63, 59, 55, 56, 54, 56, 61, 64, 63, 64, 71, 69, 62, 56, 52, 47, 37, 29, 25, 20, 18, 17, 17, 16, 16, 40, 90, 106, 82, 68, 63, 59, 61, 61, 58, 56, 59, 64, 65, 61, 57, 55, 54, 55, 57, 59, 63, 66, 62, 58, 51, 37, 30, 26, 20, 18, 18, 16, 24, 50, 77, 79, 71, 68, 65, 62, 65, 69, 70, 68, 65, 65, 67, 70, 71, 70, 64 };   /* x 64, every 11 samples from 5.5 */

typedef struct Clap {
    OpzSvf b, r;            /* body and room filters (16-bit values) */
    int32_t rlp;            /* the room's low-pass */
    int16_t gb, gr;         /* body and room levels at the last block's end (gb < 0: none yet) */
    int16_t zr;             /* the room's last half-rate value */
    int16_t fb, fr, la;     /* the filters' coefficients (body, room at half rate, its low-pass at half rate) */
    uint32_t key;           /* the tune dial and pitch they were made for */
} Clap;

typedef struct RimClap {
    Rim rs;
    Clap cp;
} RimClap;

/* ---- the sample voice (CH, OH, crash, ride) ------------------------------------------------------------------- */

typedef struct Smp {
    uint32_t len;        /* samples */
    uint32_t pos;        /* the sample under the read position */
    uint32_t frac;       /* the read position past it, Q16 */
    fract32 env;         /* the VCA */
    int32_t lp;          /* the tone control's low-pass, Q14 */
    uint16_t first;      /* first block */
    uint16_t rate;       /* Hz */
} Smp;

/* Per-render scratch: the sample voice's decoded samples (s_dec), the synthesized models' working buffer (s_tmp); never
 * both in one call. */
static union {
    int16_t dec[2 * 64 + 4];
    fract32 tmp[OPZ_BLOCK_FRAMES];
} s_scr;
#define s_dec s_scr.dec
#define s_tmp s_scr.tmp

/* Decodes samples pos .. pos + count - 1 of a sound (zeros past its end) into s_dec, Q14. Per block. */

__attribute__((noinline)) static void smp_decode(const uint8_t *base, uint32_t pos, uint32_t count, uint32_t len)
{
    uint32_t end = pos + count > len ? (len > pos ? len : pos) : pos + count, k = 0, n = pos;
    while (n < end) {   /* per coded block: its scale, then its samples */
        const uint8_t *b = base + (n / SMP_BLOCK) * SMP_BLOCK_BYTES;
        uint32_t e = 127u - (b[0] & 127u), stop = (n | (SMP_BLOCK - 1u)) + 1u;
        int32_t sc = s_smp_mant[e & 7u] >> (e >> 3);
        if (stop > end) stop = end;
        for (; n < stop; n++, k++) {
            uint32_t code = (b[1 + ((n % SMP_BLOCK) >> 1)] >> ((n & 1u) << 2)) & 15u;
            s_dec[k] = (int16_t)(imul(s_smp_level[code], sc) >> 16);
        }
    }
    for (; k < count; k++) s_dec[k] = 0;
}

/* ---- the voice ----------------------------------------------------------------------------------------------- */

typedef struct State {
    OpzAhd ahd;          /* the drum envelope's landmarks; its end moves to now when the voice ends itself */
    OpzGains gains;      /* level, pan, ramped per block */
    uint32_t pos;        /* frames since the hit */
    fract32 track_gain;  /* TE's gain for this track, from init */
    fract32 vel;         /* the hit's level from its velocity (accents not included), Q31 */
    fract32 accent;      /* how accented the hit is, 0 .. 1 (Q31); the release dial scales it */
    fract32 acc;         /* this block's accent: accent x the accent dial (release), Q31 */
    uint32_t k16, kpitch; /* the tuning factor (Q16) and the host pitch it was made for */
    uint32_t seed;
    int16_t shift;       /* the octave press, Q8 semitones */
    uint8_t sound, key, track, choke, ending, start;
    uint8_t p_sound, p_key, p_vel;   /* the next hit, from onNoteOn; start is stored last */
    int8_t p_oct;
    union {
        Smp smp;
        Tom tom;
        Kick bd;
        Snare sd;
        RimClap rc;
    } u;
} State;

_Static_assert(sizeof(State) <= OPZ_VOICE_STATE_BYTES, "the voice state must fit in OPZ_VOICE_STATE_BYTES");

static const ModuleCallbackInterface *s_cb;
static int32_t s_drv[3];   /* the overdrive for a sustain dial (> 256; 0: none yet): dial, gain, make-up */
static uint8_t s_choke[16];   /* per track: bumped by every closed hat; an open hat that sees it move ends */

/* Scratch for one render call: the voice's mono signal at half scale, shared by every voice (the OS renders voices
 * one after the other, and each call writes what it reads). */
static fract32 s_buf[OPZ_BLOCK_FRAMES];

static void sd_init(const fract32 *sn);

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = 0;
    tom_init();
    sd_init(cb->g_sine);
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

/* A hit: only notes what it is; render starts it on its next block (render can run while this is half done). */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)params;
    State *s = state;
    int rel = (note < 0 ? 0 : note > 127 ? 127 : note) - OPZ_DRUM_FIRST_KEY, oct = 0;
    while (rel < 0) { rel += 24; oct--; }
    while (rel >= 24) { rel -= 24; oct++; }
#ifdef NIOH_FORCE_KEY
    rel = NIOH_FORCE_KEY;   /* opz cycles --define NIOH_FORCE_KEY=n: time one key's sound */
#endif
    int32_t sound = clampi(opz_table(KIT, rel, SOUND), 0, SOUNDS - 1);
    if (opz_table(KIT, rel, CHOKE) == CHOKE_CLOSED) s_choke[s->track]++;
    s->p_sound = (uint8_t)sound;
    s->p_key = (uint8_t)rel;
    s->p_vel = velocity;
    s->p_oct = (int8_t)clampi(oct, -3, 3);
    s->start = 1;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/* Move the drum envelope's end to now: the host fades the voice out in `frames` and frees it. */
static void end_soon(State *s, uint32_t frames)
{
    s->ahd.attack_end = s->pos;
    s->ahd.hold_end = s->pos;
    s->ahd.decay_end = s->pos + frames;
    s->ahd.coef = OPZ_ONE;
    s->ahd.shape = 0;
    s->ending = 1;
}

/* The tweak in dB (negative) as a Q31 level: a power of two, -6.02 dB each. */
static fract32 silence_level(void) { return 1 << (31 - (clampi(-opz_tweak(OPZ_TWEAK_SILENCE), 48, 120) * 100 + 301) / 602); }

/* ---- per-sound starts and blocks -------------------------------------------------------------------------------
 * A block function writes the voice's mono signal (half scale) into s_buf and returns 0 once its sound is over. */

static const uint8_t s_smp_of[SOUNDS] = { [CH] = SMP_CH, [OH] = SMP_OH, [CRASH] = SMP_CRASH, [RIDE] = SMP_RIDE };

__attribute__((noinline)) static void smp_start(State *s)
{
    Smp *m = &s->u.smp;
    const SmpInfo *in = &s_smp_info[s_smp_of[s->sound]];
    m->first = in->first;
    m->rate = in->rate;
    m->len = (uint32_t)in->blocks * SMP_BLOCK;
    m->pos = 0;
    m->frac = 0;
    m->env = OPZ_ONE;
    m->lp = 0;
}

/* The VCA's decay by sound: the dial's ends (0.1 ms). */
static const uint16_t s_smp_decay[4][2] = {
    { 150, 1500 },     /* CH */
    { 600, 12000 },    /* OH */
    { 1200, 60000 },   /* crash */
    { 1200, 60000 },   /* ride */
};

__attribute__((noinline)) static int smp_block(State *s, const uint32_t *params, uint32_t pitch)
{
    Smp *m = &s->u.smp;
    uint32_t which = s_smp_of[s->sound];
    const uint8_t *base = s_smp_data + (uint32_t)m->first * SMP_BLOCK_BYTES;
    int32_t d1 = dial(params[OPZ_P_P1]), d2 = dial(params[OPZ_P_P2]), dd = dial(params[OPZ_P_DECAY]);
    dd = (int32_t)(((uint32_t)dd * (uint32_t)clampi(opz_table(KIT, s->key, DECAY), 1, 100) * 655u) >> 16);

    /* rate: the sample's own over the OP-Z's, then tune (+-6 semitones), the octave and the host's tuning; <= 2 */
    uint32_t inc = (uint32_t)m->rate * 97391u >> 16;   /* rate / 44100, Q16 */
    inc = mulsat(inc, semis_q16(along(-6 * 256, 6 * 256, d1) + s->shift));
    inc = mulsat(inc, (pitch > 4 * OPZ_DRUM_UNITY_PITCH ? 4 * OPZ_DRUM_UNITY_PITCH : pitch) << 6);
    if (inc > 0x20000u) inc = 0x20000u;

    fract32 env = m->env, end = mulq(env, decay_dial(s_smp_decay[which][0], s_smp_decay[which][1], dd));
    fract32 g = (fract32)s_smp_info[which].gain << 16, genv = mulq(env, g), denv = (mulq(end, g) - genv) >> 6;
    /* the block's source samples, then interpolated (linear) and toned: out = lp + t (x - lp) with a one-pole
     * low-pass at ~2.4 kHz, t 0 (dark) .. 1 (noon, flat) .. 2 (bright) */
    uint32_t frac = m->frac, need = ((frac + OPZ_BLOCK_FRAMES * inc) >> 16) + 2;
    smp_decode(base, m->pos, need, m->len);
    int32_t t = d2 >> 1, lp = m->lp;   /* t: 0 .. 2 in Q14 */
    const int16_t *dec = s_dec;
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        uint32_t i = frac >> 16;
        int32_t d0 = dec[i], x = d0 + (imul(dec[i + 1] - d0, (int32_t)((frac & 0xffffu) >> 1)) >> 15);
        lp += imul(x - lp, 9480) >> 15;   /* a = 0.289: ~2.4 kHz */
        int32_t y = lp + (imul(x - lp, t) >> 14);
        s_buf[j] = imul(y, genv >> 16) << 1;   /* half scale, at the 909's level (env x gain) */
        genv += denv;
        frac += inc;
    }
    m->pos += frac >> 16;
    m->frac = frac & 0xffffu;
    m->lp = lp;
    m->env = end;
    return m->pos < m->len && end > silence_level();
}

__attribute__((noinline)) static void tom_start(State *s)
{
    Tom *t = &s->u.tom;
    const TomK *k;
    t->which = (uint8_t)(s->sound == HT ? 2 : s->sound == MT ? 1 : 0);
    k = &s_tom[t->which];
    for (int i = 0; i < 3; i++) t->ph[i] = (uint32_t)k->ph[i] << 16;
    for (int i = 0; i < TE_COUNT; i++) t->e[i] = OPZ_ONE;
    t->n1.low = t->n1.band = t->c1.low = t->c1.band = 0;
    t->zlast = 0;
    t->blocks = 0;
    t->key = 0;
    t->sw = 0xffff;
}

/* A 16-bit gain ramped across the block: g0 + j * dg (both << 16). */
#define RAMP(g0, g1) int32_t g0##_r = (g0) << 16, g0##_d = (((g1) - (g0)) << 16) >> 6
#define RAMP32(g0, g1) int32_t g0##_r = (g0) << 16, g0##_d = (((g1) - (g0)) << 16) >> 5
#define RAMP8(g0, g1) int32_t g0##_r = (g0) << 16, g0##_d = (((g1) - (g0)) << 16) >> 3

__attribute__((noinline)) static int tom_block(State *s, const uint32_t *params, uint32_t k16)
{
    Tom *t = &s->u.tom;
    const TomK *k = &s_tom[t->which];
    const fract32 *sn = s_cb->g_sine;
    int32_t d1 = dial(params[OPZ_P_P1]), d2 = dial(params[OPZ_P_P2]), dd = dial(params[OPZ_P_DECAY]);
    if (t->key != (uint32_t)dd + 1u || t->blocks == t->sw) tom_factors(t, dd);
    if (t->blocks >= t->len || t->e[TE_EB] < 0x8000) return 0;
    fract32 *e = t->e, n[TE_COUNT];
    for (int i = 0; i < TE_COUNT; i++) n[i] = env_next(e[i], t->f[i]);
    int first = t->blocks == 0;

    /* the tune dial: the anchor on its curve (tune 0, noon, 10), the calibration between low, centre and high;
     * P2 scales the sweeps (noon as voiced) */
    int32_t c0 = k->hz[0], c2 = k->hz[1], c3 = k->hz[2], tq = d1 >> 1;
    int32_t anchor = c0 + (((c3 - c0) * tq) >> 15) + (((c2 - ((c0 + c3) >> 1)) * ((tq * (32768 - tq)) >> 13)) >> 15);
    uint32_t dk = ((uint32_t)d1 << 16) | (uint32_t)d2;
    if (first || dk != t->dkey) {
        t->dkey = dk;
        t->dv[0] = (int16_t)((three(k->fast, d1) * d2) >> 15);
        t->dv[1] = (int16_t)((three(k->slow, d1) * d2) >> 15);
        t->dv[2] = (int16_t)three(k->glide, d1);
        t->dv[3] = (int16_t)three(k->alvl, d1);
    }
    int32_t fd = t->dv[0], sd = t->dv[1], gl = t->dv[2], al = t->dv[3];
    int32_t hz0 = anchor + ((fd * ((e[TE_F] >> 16) - k->fast_off)) >> 15) + ((sd * ((e[TE_S] >> 16) - k->slow_off)) >> 15);
    int32_t hz1 = anchor + ((fd * ((n[TE_F] >> 16) - k->fast_off)) >> 15) + ((sd * ((n[TE_S] >> 16) - k->slow_off)) >> 15);
    /* each block starts where the last ended (the same values unless a dial moved: then it glides) */
    uint32_t im1 = hz4_inc(hz1, k16), im = first ? hz4_inc(hz0, k16) : t->inc[0];
    uint32_t is1 = opz_mul_u32_shr16(im1, (uint32_t)k->sub_ratio << 1), is_ = first ? opz_mul_u32_shr16(im, (uint32_t)k->sub_ratio << 1) : t->inc[1];
    int32_t ah = (anchor * k->a_ratio) >> 12;
    uint32_t ia1 = hz4_inc(ah + ((gl * (n[TE_G] >> 16)) >> 15), k16), ia = first ? hz4_inc(ah + ((gl * (e[TE_G] >> 16)) >> 15), k16) : t->inc[2];
    t->inc[0] = im1;
    t->inc[1] = is1;
    t->inc[2] = ia1;

    /* the drive g = 1 + (start - 1) D into tanh, normalised by tanh(g); the body's rise after it */
    int32_t g0 = 4096 + (((k->drive - 4096) * (e[TE_D] >> 16)) >> 15), g1 = 4096 + (((k->drive - 4096) * (n[TE_D] >> 16)) >> 15);
    int32_t ib0 = (g0 * (e[TE_EB] >> 16)) >> 15, ib1 = (g1 * (n[TE_EB] >> 16)) >> 15;   /* Q12 */
    int32_t is0 = (g0 * (e[TE_ES] >> 16)) >> 15, is1g = (g1 * (n[TE_ES] >> 16)) >> 15;
    int32_t r0 = (OPZ_ONE - e[TE_RB]) >> 16, r1 = (OPZ_ONE - n[TE_RB]) >> 16;
    int32_t ob1 = recipq(tanh12(g1) << 16) >> 15, ob0 = first ? recipq(tanh12(g0) << 16) >> 15 : t->obp;   /* 1 / (2 tanh g), Q16 */
    t->obp = ob1;
    ob0 = (ob0 * r0) >> 16;   /* rise / tanh g, Q14 */
    ob1 = (ob1 * r1) >> 16;
    int32_t os0 = imul(ob0, k->sub_lvl) >> 15, os1 = imul(ob1, k->sub_lvl) >> 15;
    /* the attack partial: its level x its decay x its rise, Q14 */
    int32_t ag0 = (((al * (e[TE_A] >> 16)) >> 15) * ((OPZ_ONE - e[TE_AR]) >> 16)) >> 13;
    int32_t ag1 = (((al * (n[TE_A] >> 16)) >> 15) * ((OPZ_ONE - n[TE_AR]) >> 16)) >> 13;

    /* Everything but the click runs at half rate (22.05 kHz: the body, the attack partial and the noise band stay
     * under ~3 kHz) into h[32], in Q29 (Q13 << 16), one layer per pass (fewer live values, no spills): main, sub,
     * attack, then the noise and the output's tanh. Then linear interpolation to 44.1 kHz (one sample late) with the
     * click at full rate. Each pair's phase step is the two samples' sum; gains ramp in 16 bits. */
    fract32 *h = s_tmp, *wv = s_buf;   /* s_buf: the sub's waveform, then the click's noise, until the end */
    uint32_t pm = t->ph[0], ps = t->ph[1], pa = t->ph[2];
    {
        /* main = s (1 + 3 h3 + 5 h5 - (4 h3 + 20 h5) s^2 + 16 h5 s^4) + h2 sin 2 phase (Chebyshev), at half scale; the
         * phase steps by the block's mean increment (the sweep moves < 2 Hz a block) */
        int32_t ca = 16384 + ((3 * k->h3 + 5 * k->h5) >> 1), h2 = k->h2 >> 1, c2 = -((4 * k->h3 + 20 * k->h5) >> 1), c4 = 8 * k->h5;
        uint32_t i2 = im + im1;
        fract32 *p = h;
        for (int j = 0; j < 32; j++) {
            pm += i2;
            int32_t sv = SIN15(sn, pm), s2 = M16(sv, sv);
            *p++ = M16(sv, A16(ca, M16(s2, A16(c2, M16(c4, s2))))) + M16(h2, SIN15(sn, pm << 1));
        }
        /* sub = u (1 + 3 k - 4 k u^2), at half scale */
        int32_t sa = 16384 + ((3 * k->sub_h3) >> 1), s2c = -2 * k->sub_h3;
        i2 = is_ + is1;
        p = wv;
        for (int j = 0; j < 32; j++) {
            ps += i2;
            int32_t u = SIN15(sn, ps);
            *p++ = M16(u, A16(sa, M16(s2c, M16(u, u))));
        }
    }
    {
        /* each into tanh(g w) as v = g w / 3: the drive at the block's mean, the output gain (the body's rise) ramped */
        int32_t ib = ((ib0 + ib1) * 21845) >> 15, ob = ob0, dob = (ob1 - ob0) >> 5;
        fract32 *p = h;
        for (int j = 0; j < 32; j++) {
            int32_t y;
            TANHV(SHL16(M16(*p, ib), 2), y);
            *p++ = mul16(y, ob) >> 1;
            ob += dob;
        }
        int32_t is = ((is0 + is1g) * 21845) >> 15, os = os0, dos = (os1 - os0) >> 5;
        const fract32 *q = wv;
        p = h;
        for (int j = 0; j < 32; j++) {
            int32_t y;
            TANHV(SHL16(M16(*q++, is), 2), y);
            *p++ += mul16(y, os) >> 1;
            os += dos;
        }
    }
    if (ag0 + ag1 > 8) {
        int32_t ag = ag0, dag = (ag1 - ag0) >> 5;
        uint32_t i2 = ia + ia1;
        fract32 *p = h;
        for (int j = 0; j < 32; j++) {
            pa += i2;
            *p++ += mul16(SIN15(sn, pa), ag) >> 1;
            ag += dag;
        }
    } else {
        pa += (ia + ia1) << 5;
    }
    t->ph[0] = pm;
    t->ph[1] = ps;
    t->ph[2] = pa;

    /* the noise (a 548 Hz band, Q 0.69, for the 300 Hz - 1 kHz band, its burst and its rise; x 1.33: the band's peak
     * to the original filters'; / sqrt 2: white noise at half rate is twice as dense) into the output's tanh(out x)
     * (as v = out x / 3: out x 4/3 on x's Q13); then the click (1.5 kHz up, its top the interpolation's roll-off),
     * after it: x its slope there (1 - y^2) and its input scale. One xorshift word, two noises (its halves). */
    int32_t ng0 = (k->nlvl * ((imul(k->nburst, e[TE_NB] >> 16) >> 15) + (imul((OPZ_ONE - e[TE_NR]) >> 16, e[TE_N] >> 16) >> 15))) >> 14;
    int32_t ng1 = (k->nlvl * ((imul(k->nburst, n[TE_NB] >> 16) >> 15) + (imul((OPZ_ONE - n[TE_NR]) >> 16, n[TE_N] >> 16) >> 15))) >> 14;
    ng0 = (ng0 * 30816) >> 15;
    ng1 = (ng1 * 30816) >> 15;
    int32_t cg0 = (k->clvl * ((imul((OPZ_ONE - e[TE_CR]) >> 16, e[TE_C] >> 16) >> 15) + ((k->cburst * (e[TE_CB] >> 16)) >> 12))) >> 15;
    int32_t cg1 = (k->clvl * ((imul((OPZ_ONE - n[TE_CR]) >> 16, n[TE_C] >> 16) >> 15) + ((k->cburst * (n[TE_CB] >> 16)) >> 12))) >> 15;
    int32_t out = k->out, oq = (out * 43691) >> 15;
    cg0 = (((cg0 * out) >> 14) * 23170) >> 15;
    cg1 = (((cg1 * out) >> 14) * 23170) >> 15;
    uint32_t x = s->seed | 1u;
    if (ng0 + ng1 + cg0 + cg1 > 16) {
        int32_t ng = ng0, dng = (ng1 - ng0) >> 5;   /* Q11 */
        int32_t f = svf_f(k->n_hz << 1);
        int32_t lo = t->n1.low, bd = t->n1.band;
        fract32 *p = h, *q = wv;
        for (int j = 0; j < 32; j++) {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            int32_t w = (int32_t)x >> 17;   /* half scale, Q15 */
            *q++ = (int32_t)(x << 16) >> 17;
            lo += M16(f, bd);
            int32_t hi = w - lo - bd - M16(14713, bd);   /* 1 / Q = 1.449 */
            bd += M16(f, hi);
            int32_t y;
            TANHV(M16((*p + (mul16(bd, ng) << 3)) >> 16, oq), y);
            *p++ = y;
            ng += dng;
        }
        t->n1.low = lo;
        t->n1.band = bd;
        if (cg0 + cg1 > 8) {
            int32_t cg = cg0, dcg = (cg1 - cg0) >> 5;
            int32_t fc = 2 * k->c_a - ((k->c_a * k->c_a) >> 15), chp = t->c1.low;   /* the click's pole at half rate */
            const fract32 *r = wv;
            p = h;
            for (int j = 0; j < 32; j++) {
                int32_t y = *p, wc = *r++;
                chp += M16(wc - chp, fc);
                *p++ = y + M16(wc - chp, M16(cg, 32767 - M16(y, y)));
                cg += dcg;
            }
            t->c1.low = chp;
        }
    } else {
        fract32 *p = h;
        for (int j = 0; j < 32; j++) {
            int32_t y;
            TANHV(M16(*p >> 16, oq), y);
            *p++ = y;
        }
    }

    /* to 44.1 kHz */
    int32_t prev = t->zlast;
    fract32 *o = s_buf;
    const fract32 *p = h;
    for (int j = 0; j < 32; j++) {
        int32_t y = *p++;
        o[0] = (prev + y) << 14;
        o[1] = y << 15;
        o += 2;
        prev = y;
    }
    t->zlast = prev;
    s->seed = x;
    for (int i = 0; i < TE_COUNT; i++) e[i] = n[i];
    t->blocks++;
    return 1;
}

/* 2^(-n rate / 2^20) in Q15 (<= 32767): e^(-n / tau) for rate = 2^20 / (tau ln 2), tau and n in samples. */
__attribute__((noinline)) static int32_t ex15(uint32_t n, uint32_t rate)
{
    uint32_t x = (n * rate) >> 4;
    if (x >= (15u << 16)) return 0;
    int32_t v = (int32_t)(exp2q(-(int32_t)x) >> 1);
    return v > 32767 ? 32767 : v;
}

/* e^(-x^p) from a 33-point table (x = 0 .. 4 in eighths), x in Q8. */
__attribute__((noinline)) static int32_t stretched(const int16_t *tab, int32_t q8)
{
    if (q8 <= 0) return 32767;
    int32_t i = q8 >> 5;
    if (i >= 32) return tab[32];
    return tab[i] + (((tab[i + 1] - tab[i]) * (q8 & 31)) >> 5);
}

/* ---- bass drum ---- */

__attribute__((noinline)) static void bd_start(State *s)
{
    Kick *b = &s->u.bd;
    b->ph = 0x80000000u;
    b->sweep = 1 << 30;
    b->amp = OPZ_ONE;
    b->thump = OPZ_ONE;
    b->pa = b->pb = 32767;
    b->nz = OPZ_ONE;
    b->lp = 0;
    b->zq = 0;
    b->blocks = 0;
}

__attribute__((noinline)) static int bd_block(State *s, const uint32_t *params, uint32_t k16)
{
    Kick *b = &s->u.bd;
    const fract32 *sn = s_cb->g_sine;
    int32_t d1 = dial(params[OPZ_P_P1]), d2 = dial(params[OPZ_P_P2]), dd = dial(params[OPZ_P_DECAY]);
    uint32_t n0 = (uint32_t)b->blocks * OPZ_BLOCK_FRAMES;

    /* tune: the sweep's time constant, geometric between five points; decay: amplitude 10 .. 94 ms, held 0.67 of it */
    int32_t u = d1 >> 2, i = u >> 12, lsw = i >= 4 ? s_bd_tau[4] : s_bd_tau[i] + (((s_bd_tau[i + 1] - s_bd_tau[i]) * (u & 4095)) >> 12);
    int32_t d = 655 + (int32_t)(((uint32_t)dd * 64881u) >> 16);   /* 0.01 + 0.99 v, Q16 */
    int32_t d2q = (int32_t)(((uint32_t)d * (uint32_t)d) >> 16);   /* its square */
    uint32_t ta = 441u + (((uint32_t)d2q * 3704u) >> 16);                  /* samples */
    uint32_t hold = (ta * 44198u) >> 16;                                  /* 0.6744 */
    if (hold > 2797) hold = 2797;
    int32_t la = log2_q8(ta);
    if (n0 >= hold && b->amp < 0x10000) return 0;

    /* the attack dial: the thud (noon: 0.7 as voiced, up to 1.4) and the 909's noise; an accent adds to both */
    int32_t acc = s->acc >> 16;
    int32_t gth = (d2 * 14336) >> 16;                                     /* 1.4 x dial, Q14 */
    gth += ((imul(gth, acc) >> 15) * 13107) >> 15;   /* + 0.4 x accent */
    int32_t gnz = ((d2 * 9830) >> 16) + (imul((d2 * 9830) >> 16, acc) >> 15);   /* 0.6 x dial, Q14 */
    int32_t fe = 841, fc = 4288;                                           /* 52.58 and 268 Hz, Q4 */
    uint32_t n1 = n0 + OPZ_BLOCK_FRAMES;

    /* the sweep at the block's ends: e^(-(n - 121) / tau) (its value at the oscillator's first block from the
     * series), the increments linear between (the sweep moves < 21 % a block: within 0.6 %) */
    if (n0 <= BD_OSC && n1 > BD_OSC) {
        fract32 r = (BD_BODY - (int32_t)n0) * (fract32)exp2q((15 * 256 - lsw) << 8);   /* (121 - n0) / tau, Q31 */
        b->sweep = (1 << 30) + (r >> 1) + (mulq(r, r) >> 2);
    }
    fract32 sw0 = b->sweep, sw1 = n1 > BD_OSC ? mulq(sw0, decay64(lsw)) : sw0;
    uint32_t inc0 = hz4_inc(fe + (((fc - fe) * (sw0 >> 14)) >> 16), k16);
    uint32_t inc1 = hz4_inc(fe + (((fc - fe) * (sw1 >> 14)) >> 16), k16);
    int32_t di = (int32_t)(inc1 - inc0) >> 6;

    /* s_tmp: the body's oscillator (from 103, at pi) at a quarter rate, interpolated (Q15; each quarter-rate value
     * is the 4th of its 4 samples) */
    fract32 *sm = s_tmp;
    {
        int ko = n0 + 3 >= BD_OSC ? 0 : (int)(BD_OSC - n0) / 4, k = 0;
        for (; k < ko && k < 16; k++) sm[4 * k] = sm[4 * k + 1] = sm[4 * k + 2] = sm[4 * k + 3] = 0;
        uint32_t ph = b->ph, i4 = (inc0 << 2) + (uint32_t)((16 * k + 6) * di), d4 = (uint32_t)di << 4;
        int32_t prev = b->zq;
        fract32 *o = sm + 4 * k;
        for (; k < 16; k++) {
            ph += i4;
            i4 += d4;
            int32_t v = SIN15(sn, ph) + (imul(1398, SIN15(sn, (ph << 1) + 1142938519u)) >> 15) +
                        (imul(2044, SIN15(sn, ph + (ph << 1) + 4291388157u)) >> 15);
            int32_t dv = (v - prev) >> 2;
            o[0] = prev + dv;
            o[1] = prev + 2 * dv;
            o[2] = v - dv;
            o[3] = v;
            o += 4;
            prev = v;
        }
        b->ph = ph;
        b->zq = prev;
    }

    /* the lead-in ramp until the body (121), then the thump 0.06 (1 - e^(-t / 8 ms)) */
    int jb = n0 >= BD_BODY ? 0 : n1 <= BD_BODY ? 64 : BD_BODY - (int)n0;
    for (int j = 0; j < jb; j++) sm[j] -= (int32_t)(((n0 + (uint32_t)j) * 309u) >> 5);
    fract32 th1 = n1 > BD_BODY ? mulq(b->thump, decay64(2167)) : b->thump;
    int32_t t0 = (1966 * ((OPZ_ONE - b->thump) >> 16)) >> 15, t1 = (1966 * ((OPZ_ONE - th1) >> 16)) >> 15;
    if (t0 | t1) {
        RAMP(t0, t1);
        for (int j = jb; j < OPZ_BLOCK_FRAMES; j++) {
            sm[j] += t0_r >> 16;
            t0_r += t0_d;
        }
    }
    b->thump = th1;

    /* the onset pulse: a half sine, then -0.28 (e^(-t / 22) - e^(-t / 2)) (samples) */
    if (n0 < BD_PULSE_END && n1 > BD_PULSE) {
        static const int16_t half[4] = { 0, 979, 1376, 955 };
        int j = n0 >= BD_PULSE ? 0 : BD_PULSE - (int)n0, je = (int)(BD_PULSE + 4 - n0);
        for (; j < je && j < 64; j++) sm[j] += half[(int)n0 + j - BD_PULSE];
        int32_t ea = b->pa, eb = b->pb;
        for (; j < 64; j++) {
            sm[j] -= imul(9175, ea - eb) >> 15;
            ea = (imul(ea, 31315) + 16384) >> 15;
            eb = (imul(eb, 19897) + 16384) >> 15;
        }
        b->pa = ea;
        b->pb = eb;
    }

    /* the amplitude (held, then decaying) x 0.786 over the clamped sum; the thud (Attack) on top over its 144 samples,
     * clipped (a full Attack and accent reach 1.25) */
    fract32 amp1 = n1 > hold ? mulq(b->amp, decay64(la)) : b->amp;
    int32_t a0 = mul16(b->amp >> 16, 25751) >> 16, a1 = mul16(amp1 >> 16, 25751) >> 16;
    b->amp = amp1;
    {
        RAMP(a0, a1);
        int jt = n0 >= 144 ? 0 : n1 <= 144 ? 64 : 144 - (int)n0, j = 0;
        const int16_t *th = s_bd_thud + n0;
        for (; j < jt; j++) {
            s_buf[j] = clampi((imul(clampi(sm[j], -32767, 32767), a0_r >> 16) >> 16) + (imul(*th++, gth) >> 14), -32767, 32767) << 16;
            a0_r += a0_d;
        }
        for (; j < OPZ_BLOCK_FRAMES; j++) {
            s_buf[j] = (imul(clampi(sm[j], -32767, 32767), a0_r >> 16) >> 16) << 16;
            a0_r += a0_d;
        }
    }

    /* the 909's noise (from 95): ~3 kHz low-passed, e^(-t / 1.5 ms) */
    if (n1 > BD_NOISE && b->nz > 0x10000 && gnz) {
        int jn = n0 >= BD_NOISE ? 0 : BD_NOISE - (int)n0;
        fract32 nzb = mulq(b->nz, ex15(n1 - (n0 > BD_NOISE ? n0 : BD_NOISE), 22920) << 16);   /* tau 66 samples */
        int32_t nz0 = imul(b->nz >> 16, gnz) >> 15, nz1 = imul(nzb >> 16, gnz) >> 15;
        RAMP(nz0, nz1);
        nz0_r += jn * nz0_d;
        uint32_t x = s->seed | 1u;
        int32_t lp = b->lp;
        for (int j = jn; j < OPZ_BLOCK_FRAMES; j++) {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            lp += M16(((int32_t)x >> 17) - lp, 11410);   /* ~3 kHz; half scale */
            s_buf[j] = opz_add_q31(s_buf[j], (imul(lp, nz0_r >> 16) >> 14) << 16);
            nz0_r += nz0_d;
        }
        s->seed = x;
        b->lp = lp;
        b->nz = nzb;
    }
    b->sweep = sw1;
    b->blocks++;
    return 1;
}

/* ---- snare drum ---- */

/* The transients: 750 Hz + 1.45 kHz from 1.2 ms (sample 53), 5.1 kHz from 1.9 ms (84), each with its fitted
 * envelope; the snappy dial and the gate scale them. Rendered once, at initModule. */
#define SD_TR_START 53
#define SD_TR_END   210   /* the envelopes at -51 dB */
static int16_t s_sd_tr[SD_TR_END - SD_TR_START];

static void sd_init(const fract32 *sn)
{
    int32_t ea = 32767, eab = 32767, e3 = 0;
    uint32_t p0 = 11089u << 16, p1 = 30236u << 16, p2 = 0;
    for (int n = SD_TR_START; n < SD_TR_END; n++) {
        if (n == 84) { e3 = 32767; p2 = 958u << 16; }
        int32_t s1 = ((imul(3931, SIN15(sn, p0)) + imul(4024, SIN15(sn, p1))) >> 15) - 2013;
        int32_t tr = imul(ea - eab, s1) >> 15;
        tr += imul(e3 - (imul(e3, e3) >> 15), imul(31391, SIN15(sn, p2)) >> 15) >> 15;
        s_sd_tr[n - SD_TR_START] = (int16_t)clampi(tr, -32767, 32767);
        ea = (imul(ea, 31553) + 16384) >> 15;
        eab = (imul(eab, 29574) + 16384) >> 15;
        e3 = (imul(e3, 29256) + 16384) >> 15;
        p0 += 73043250u;      /* 750 Hz */
        p1 += 141216950u;     /* 1450 Hz */
        p2 += 496694100u;     /* 5100 Hz */
    }
}

__attribute__((noinline)) static void sd_start(State *s)
{
    Snare *d = &s->u.sd;
    opz_clear(d, sizeof(Snare));
}

#define SD_GATE_HOLD 9391u   /* the gate (fitted at Decay noon): held 213 ms, then e^(-11.05 x) over 144 ms */
#define SD_GATE_END  15721u

__attribute__((noinline)) static int32_t sd_gate(uint32_t n) { return n <= SD_GATE_HOLD ? 32767 : n >= SD_GATE_END ? 0 : ex15(n - SD_GATE_HOLD, 2641); }

/* The snappy noise's envelope at n samples (n a multiple of 16), Q15. */
__attribute__((noinline)) static int32_t sd_noise_env(uint32_t n)
{
    if (n < 57 * 16) return s_sd_early[n >> 4];
    return (stretched(s_str16, (int32_t)((n * 60u) >> 10)) * 14044) >> 15;   /* 0.4286 x e^(-(t / 99 ms)^1.61) */
}

__attribute__((noinline)) static int sd_block(State *s, const uint32_t *params, uint32_t k16)
{
    Snare *d = &s->u.sd;
    const fract32 *sn = s_cb->g_sine;
    int32_t T = dial(params[OPZ_P_P1]), d2 = dial(params[OPZ_P_P2]), dd = dial(params[OPZ_P_DECAY]);
    uint32_t n0 = (uint32_t)d->blocks * OPZ_BLOCK_FRAMES, n1 = n0 + OPZ_BLOCK_FRAMES;
    if (n0 >= SD_GATE_END) return 0;
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) s_buf[j] = 0;
    int32_t gate1 = sd_gate(n1);

    /* the body at a quarter rate (11 kHz: every partial stays under ~1.1 kHz) into q[16], then interpolated into
     * s_buf (4 samples late): per partial, its amplitude and phase offset at the block's end from the fitted
     * polynomials (CORDIC), ramped from the last block's; its frequency m f1 + n f2 + (m + n) sweep, ramped too */
    fract32 *q = s_tmp;
    for (int k = 0; k < 16; k++) q[k] = 0;
    if (n1 > SD_BODY) {
        uint32_t t1 = n1 - SD_BODY;
        int32_t T2 = (int32_t)(((uint32_t)T * (uint32_t)T) >> 16);
        int32_t f1 = 2011 + ((2054 * T) >> 16) + ((15 * T2) >> 16), f2 = 2590 + ((2633 * T) >> 16) + ((24 * T2) >> 16);
        int32_t sw1 = ((4000 * ex15(t1, 5717)) >> 15) + ((112 * ex15(t1, 572)) >> 15);
        int32_t ep[5];
        ep[4] = ex15(t1, 357);
        for (int k = 3; k >= 0; k--) ep[k] = imul(ep[k + 1], ep[k + 1]) >> 15;
        int32_t late = stretched(s_str15, (int32_t)((t1 - 1764) * 198) >> 10);
        int32_t second = ((31883 * stretched(s_str15, (int32_t)((t1 - 1341) * 186) >> 10)) >> 15) + 885;
        int32_t stop_at = 8370 + ((1253 * T) >> 16) - ((595 * T2) >> 16);
        int32_t common = stretched(s_str15, (int32_t)((t1 - 6615) * 119) >> 10);   /* fade from 150 ms */
        if ((int32_t)t1 > stop_at) common = imul(common, ex15(t1 - (uint32_t)stop_at, 6861)) >> 15;
        int32_t kt = imul((31467 + ((3444 * T) >> 16) - ((1684 * T2) >> 16)) >> 1, 22616) >> 14;   /* the level trim x 1.38 / 2 */
        common = imul(imul(common, gate1) >> 15, kt) >> 15;
        int first = n0 < SD_BODY;
        int k0 = first ? (int)(SD_BODY - n0) >> 2 : 0;
        uint32_t b1 = hz4_inc(f1, k16), b2 = hz4_inc(f2, k16), bs = hz4_inc(sw1, k16);
        uint32_t a1 = first ? b1 : d->binc[0], a2 = first ? b2 : d->binc[1], as = first ? bs : d->binc[2];
        d->binc[0] = b1;
        d->binc[1] = b2;
        d->binc[2] = bs;
        for (int p = 0; p < SD_PARTS; p++) {
            /* the partial is As sin(phase) + Ac cos(phase): its fitted sine and cosine amplitudes (Q28 -> Q15) x its
             * envelope (the late or second fade) x the common one */
            const SdPart *c = &s_sd_part[p];
            int32_t ps = 0, pc = 0;
            for (int k = 0; k < 5; k++) {
                ps += imul(c->s[k], ep[k]);
                pc += imul(c->c[k], ep[k]);
            }
            int32_t g = imul(p < 2 ? 32767 : p == 5 ? second : late, common) >> 15;
            int32_t as1 = imul(ps >> 13, g) >> 15, ac1 = imul(pc >> 13, g) >> 15;
            uint32_t m = (uint32_t)c->m, nn = (uint32_t)c->n, mn = m + nn;
            uint32_t inc0 = m * a1 + nn * a2 + mn * as, inc1 = m * b1 + nn * b2 + mn * bs;
            int32_t as0 = as1, ac0 = ac1;
            uint32_t ph = 0, i4 = inc1 << 2, di4 = 0;
            if (!first) {
                ph = d->ph[p];
                as0 = d->as[p];
                ac0 = d->ac[p];
                i4 = inc0 << 2;
                di4 = (uint32_t)((int32_t)(inc1 - inc0) >> 2);
            }
            /* the phase steps by the block's mean increment (its end phase within 8 / 2^32 of the ramp's); the amplitudes
             * ramp in 16 bits (on the Blackfin, asm: one 2 x 16 vector) */
            int32_t sa = as0, sd = (as1 - as0) / 16, ca = ac0, cd = (ac1 - ac0) / 16;
            uint32_t im = i4 + (uint32_t)(((int32_t)di4 * 15) >> 1);
#if defined(__bfin__) && !defined(NIOH_NO_ASM)
            {
                uint32_t sc = ((uint32_t)ca << 16) | (uint16_t)sa, dsc = ((uint32_t)cd << 16) | (uint16_t)sd;
                fract32 *qp = q + k0;
                __asm__ volatile(
                    "P2 = %[n];\n\t"
                    "LSETUP (1f, 2f) LC0 = P2;\n"
                    "1: %[ph] = %[ph] + %[im];\n\t"
                    "R1 = %[ph] >> 18;\n\t"
                    "BITSET (R1, 0);\n\t"
                    "P1 = R1;\n\t"
                    "P1 = %[sn] + (P1 << 1);\n\t"
                    "R1 = W[P1] (X);\n\t"
                    "R2 = %[ph] + %[qc];\n\t"
                    "R2 >>= 18;\n\t"
                    "BITSET (R2, 0);\n\t"
                    "P1 = R2;\n\t"
                    "P1 = %[sn] + (P1 << 1);\n\t"
                    "R2 = W[P1] (X);\n\t"
                    "A0 = R1.L * %[sc].L;\n\t"
                    "R0 = (A0 += R2.L * %[sc].H);\n\t"
                    "R2 = [%[qp]];\n\t"
                    "R2 = R2 + R0;\n\t"
                    "[%[qp]++] = R2;\n"
                    "2: %[sc] = %[sc] +|+ %[dsc] (S);\n\t"
                    : [ph] "+d"(ph), [sc] "+d"(sc), [qp] "+a"(qp)
                    : [im] "d"(im), [qc] "d"(0x40000000u), [dsc] "d"(dsc), [sn] "a"(sn), [n] "a"(16 - k0)
                    : "R0", "R1", "R2", "P1", "P2", "A0", "LC0", "LT0", "LB0", "memory");
            }
#else
            {
                fract32 *qp = q + k0;
                for (int k = k0; k < 16; k++) {
                    ph += im;
                    *qp++ += mul16(SIN15(sn, ph), sa) + mul16(SIN15(sn, ph + 0x40000000u), ca);
                    sa = clampi(sa + sd, -32768, 32767);
                    ca = clampi(ca + cd, -32768, 32767);
                }
            }
#endif
            d->ph[p] = ph;
            d->as[p] = (int16_t)as1;
            d->ac[p] = (int16_t)ac1;
        }
    }
    {
        int32_t prev = d->zq;
        fract32 *o = s_buf;
        for (int k = 0; k < 16; k++) {
            int32_t v = q[k], dv = (v >> 2) - (prev >> 2);
            o[0] = prev + dv;
            o[1] = prev + 2 * dv;
            o[2] = v - dv;
            o[3] = v;
            o += 4;
            prev = v;
        }
        d->zq = prev;
    }

    /* the noise: Tone's low-pass (wide open at 10), then the snappy band (~7 kHz) and the body noise */
    int32_t acc = s->acc >> 16;
    int32_t snap = clampi(d2 + (imul(d2 >> 1, acc) >> 15), 0, 65535) >> 1;   /* Q15; an accent adds up to half */
    int32_t ta = 32767;
    if (dd < 64225) {
        uint32_t hz = (800u * exp2q(((dd >> 4) * 18842) >> 8)) >> 16;   /* 800 Hz x 2^(4.6 u) */
        ta = onepole(hz * 97391u) >> 16;
    }
    /* the noise gains every 16 samples over the first 20 ms (the snappy rise and its crack), at the block's end
     * after; each block starts where the last ended */
    int32_t gs[5], gb[5];
    gs[0] = d->blocks ? d->gs : 0;
    gb[0] = d->blocks ? d->gb : 0;
    for (int c = n0 < 57 * 16 ? 1 : 4; c < 5; c++) {
        uint32_t n = n0 + 16u * (uint32_t)c;
        int32_t g = imul(sd_gate(n), 22616) >> 15;
        gs[c] = imul(imul(sd_noise_env(n), snap) >> 15, g) >> 15;
        gb[c] = n > SD_BODY ? imul(imul(ex15(n - SD_BODY, 1372), 3932) >> 15, g) >> 15 : 0;   /* 0.12, e^(-t / 25 ms) */
    }
    if (n0 >= 57 * 16)
        for (int c = 1; c < 4; c++) {
            gs[c] = gs[0] + (((gs[4] - gs[0]) * c) >> 2);
            gb[c] = gb[0] + (((gb[4] - gb[0]) * c) >> 2);
        }
    d->gs = (int16_t)gs[4];
    d->gb = (int16_t)gb[4];
    /* pass A: the noise (+-8192: 1.0), its low-pass lp and the first biquad y (Q14 coefficients, states x 2^15) into
     * s_tmp as y << 16 | lp; pass B: the second biquad z, as z << 16 | lp; |y|, |z| < 11200 (the filters' L1 norms
     * < 1.4); pass C: the gains into s_buf. On the Blackfin, A and B in asm, each biquad's states in the
     * accumulators (the same bits: NIOH_NO_ASM) */
    uint32_t x = s->seed | 1u;
    int32_t lp = d->lp;
#if defined(__bfin__) && !defined(NIOH_NO_ASM)
    {
        uint32_t tb = (5137u << 16) | (uint16_t)ta, k1 = ((uint32_t)(uint16_t)-9781 << 16) | 4656u;
        uint32_t k2 = ((uint32_t)(uint16_t)-10465 << 16) | 8745u;
        __asm__ volatile(
            "R2 = [%[st]];\n\t"
            "A0 = R2;\n\t"
            "R1 = [%[st] + 4];\n\t"
            "A1 = R1;\n\t"
            "I0 = %[q];\n\t"
            "P2 = 64 (X);\n\t"
            "LSETUP (1f, 2f) LC0 = P2;\n"
            "1: R1 = %[x] << 13;\n\t"
            "%[x] = %[x] ^ R1;\n\t"
            "R1 = %[x] >> 17;\n\t"
            "%[x] = %[x] ^ R1;\n\t"
            "R1 = %[x] << 5;\n\t"
            "%[x] = %[x] ^ R1;\n\t"
            "R1 = %[x] >>> 18;\n\t"
            "R1 = R1 - %[lp];\n\t"
            "R1.L = R1.L * %[tb].L (T);\n\t"
            "R1 = R1.L (X);\n\t"
            "%[lp] = %[lp] + R1;\n\t"
            "R2 = (A0 += %[lp].L * %[tb].H);\n\t"
            "R2 >>>= 15;\n\t"
            "A0 = A1;\n\t"
            "A1 = %[lp].L * %[k1].L, A0 += %[lp].L * %[k1].H;\n\t"
            "A1 -= R2.L * %[k2].L, A0 -= R2.L * %[k2].H;\n\t"
            "R1 = PACK (R2.L, %[lp].L);\n"
            "2: [I0++] = R1;\n\t"
            "R2 = A0;\n\t"
            "[%[st]] = R2;\n\t"
            "R1 = A1;\n\t"
            "[%[st] + 4] = R1;\n\t"
            : [x] "+d"(x), [lp] "+d"(lp)
            : [tb] "d"(tb), [k1] "d"(k1), [k2] "d"(k2), [q] "a"(s_tmp), [st] "a"(&d->u1)
            : "R1", "R2", "P2", "I0", "A0", "A1", "LC0", "LT0", "LB0", "memory");
        uint32_t kz = 16384u << 16, k3 = (7147u << 16) | 779u, k4 = ((uint32_t)(uint16_t)-28293 << 16) | 12215u;
        __asm__ volatile(
            "R2 = [%[st]];\n\t"
            "A0 = R2;\n\t"
            "R1 = [%[st] + 4];\n\t"
            "A1 = R1;\n\t"
            "I0 = %[q];\n\t"
            "P2 = 64 (X);\n\t"
            "LSETUP (1f, 2f) LC0 = P2;\n"
            "1: R1 = [I0];\n\t"
            "R2 = (A0 += R1.H * %[kz].H);\n\t"
            "R2 >>>= 15;\n\t"
            "A0 = A1;\n\t"
            "A1 = R1.H * %[k3].L, A0 += R1.H * %[k3].H;\n\t"
            "A1 -= R2.L * %[k4].L, A0 -= R2.L * %[k4].H;\n\t"
            "R1 = PACK (R2.L, R1.L);\n"
            "2: [I0++] = R1;\n\t"
            "R2 = A0;\n\t"
            "[%[st]] = R2;\n\t"
            "R1 = A1;\n\t"
            "[%[st] + 4] = R1;\n\t"
            :
            : [kz] "d"(kz), [k3] "d"(k3), [k4] "d"(k4), [q] "a"(s_tmp), [st] "a"(&d->v1)
            : "R1", "R2", "P2", "I0", "A0", "A1", "LC0", "LT0", "LB0", "memory");
    }
#else
    {
        int32_t u1 = d->u1, u2 = d->u2;
        fract32 *q = s_tmp;
        for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            lp += M16(((int32_t)x >> 18) - lp, ta);
            int32_t y = (mul16(5137, lp) + u1) >> 15;
            u1 = mul16(-9781, lp) - mul16(-10465, y) + u2;
            u2 = mul16(4656, lp) - mul16(8745, y);
            *q++ = (int32_t)((uint32_t)y << 16) | (lp & 0xffff);
        }
        d->u1 = u1;
        d->u2 = u2;
        int32_t v1 = d->v1, v2 = d->v2;
        q = s_tmp;
        for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
            int32_t y = *q >> 16, z = ((y << 15) + v1) >> 15;
            v1 = mul16(7147, y) - mul16(-28293, z) + v2;
            v2 = mul16(779, y) - mul16(12215, z);
            *q = (int32_t)((uint32_t)z << 16) | (*q & 0xffff);
            q++;
        }
        d->v1 = v1;
        d->v2 = v2;
    }
#endif
    s->seed = x;
    d->lp = (int16_t)lp;
    {
        const fract32 *q = s_tmp;
        fract32 *o = s_buf;
        for (int c = 0; c < 4; c++) {
            int32_t g1 = gs[c], dg1 = (gs[c + 1] - gs[c]) >> 4, g2 = gb[c], dg2 = (gb[c + 1] - gb[c]) >> 4;
            for (int j = 0; j < 16; j++) {
                int32_t t = *q++;
                *o = opz_add_q31(*o, (mul16(t >> 16, g1) + mul16((int16_t)t, g2)) << 2);
                o++;
                g1 += dg1;
                g2 += dg2;
            }
        }
    }

    /* the transients, the snappy noise's attack (rendered once: sd_init) */
    if (n0 < SD_TR_END && n1 > SD_TR_START) {
        int32_t gt = imul(imul(snap, sd_gate(n0)) >> 15, 22616) >> 15;
        int j = n0 >= SD_TR_START ? 0 : SD_TR_START - (int)n0, je = n1 > SD_TR_END ? SD_TR_END - (int)n0 : 64;
        const int16_t *tr = s_sd_tr + n0 + j - SD_TR_START;
        for (; j < je; j++) s_buf[j] = opz_add_q31(s_buf[j], imul(*tr++, gt) << 1);
    }
    d->blocks++;
    return 1;
}

/* ---- rim shot ---- */

__attribute__((noinline)) static void rs_start(State *s)
{
    Rim *r = &s->u.rc.rs;
    for (int i = 0; i < RS_MODES; i++) {
        r->re[i] = (fract32)s_rs_mode[i].re << 16;
        r->im[i] = (fract32)s_rs_mode[i].im << 16;
    }
    r->key = 0;
    r->hx = r->hy = r->l1 = r->l2 = 0;
    r->ce = OPZ_ONE;
    r->zq = 0;
}

/* The rim's coefficients for the tune and decay dials. */
__attribute__((noinline)) static void rs_coefs(Rim *r, int32_t d1, int32_t dd, uint32_t k16, int modes)
{
    /* decay: noon as fitted (d = 1), down to d = 0 (+200 /s on every mode), up to d = 1.3 */
    int32_t d = dd < 32768 ? dd << 1 : 65536 + (((dd - 32768) * 39322) >> 15);   /* Q16 */
    uint32_t extra = (uint32_t)(((65536 - d) * 9741) >> 7);   /* (1 - d) x 200 / 44100, Q31 (negative above noon) */
    uint32_t rq16 = mulsat(exp2q(((d1 >> 1) - 16384) << 2), k16);   /* 2^(2u - 1), Q16 */
    for (int i = 0; i < modes; i++) {
        int32_t x = (int32_t)(s_rs_mode[i].itau + extra);
        if (x < 0x10000) x = 0x10000;
        uint32_t inc = mulsat((uint32_t)s_rs_mode[i].hz * 97391u, rq16);
        if (i != RS_HI) {   /* four samples a step (<= 1976 Hz: under a quarter turn) */
            x <<= 2;
            inc <<= 2;
        }
        fract32 rho = OPZ_ONE - x + (mulq(x, x) >> 1);   /* e^(-x) */
        if (inc > 0x40000000u) inc = 0x40000000u;
        r->c[i] = (int16_t)(mulq(rho, sine(inc + 0x40000000u)) >> 16);
        r->s[i] = (int16_t)(mulq(rho, sine(inc)) >> 16);
    }
    /* the level trim: 1 / (1 + 1.25 (r - 1)^2) above r = 1, 0.28 + 0.72 r below; then -2 dB */
    int32_t rr = (int32_t)(rq16 > 0x20000u ? 0x20000u : rq16), t;
    if (rr >= 65536) {
        int32_t e = rr - 65536, e2 = (int32_t)(((uint32_t)e * (uint32_t)e) >> 16);
        t = (int32_t)div1((uint32_t)(65536 + e2 + (e2 >> 2)));   /* Q15 */
    } else {
        t = 9175 + ((rr * 23593) >> 16);
    }
    r->trim = (int16_t)((clampi(t, 0, 32767) * 26029) >> 15);
    r->fade0 = (uint16_t)(1544 + ((d * 1985) >> 16));
    r->fade1 = (uint16_t)(2426 + ((d * 3308) >> 16));
    r->key = (uint32_t)(d1 ^ (dd << 16)) | 1u;
}

/* The rim into s_buf: written, or added to what is there (the RS + CP key: its 4 strongest tonal modes alone, the
 * clap's noise covering its click and its 3.1 kHz mode). */
__attribute__((noinline)) static int rs_block(State *s, const uint32_t *params, uint32_t k16, int add)
{
    Rim *r = &s->u.rc.rs;
    int32_t d1 = dial(params[OPZ_P_P1]), dd = dial(params[OPZ_P_DECAY]);
    uint32_t key = (uint32_t)(d1 ^ (dd << 16)) | 1u;
    /* new coefficients when a dial moves, every 4th block at most (they cost ~19 cycles a sample); in the RS + CP key
     * the rim starts a block late (1.45 ms), its first block making them while the clap starts */
    if (r->key != key && (r->key == 0 || !((s->pos >> 6) & 3u))) rs_coefs(r, d1, dd, k16, add ? RS_LAYER : RS_MODES);
    if (add && s->pos == 0) return 1;
    uint32_t n0 = add ? s->pos - OPZ_BLOCK_FRAMES : s->pos, n1 = n0 + OPZ_BLOCK_FRAMES;
    if (n0 >= r->fade1) return 0;

    /* the fade-out: linear across its window, as gains at the block's ends */
    int32_t g0 = r->trim, g1 = r->trim, w = r->fade1 - r->fade0;
    if (n1 > r->fade0) {
        uint32_t inv = div1((uint32_t)w);   /* 2^31 / w */
        g0 = n0 <= r->fade0 ? r->trim : imul(r->trim, (int32_t)(((r->fade1 - n0) * inv) >> 16)) >> 15;
        g1 = imul(r->trim, (int32_t)(((n1 >= r->fade1 ? 0 : r->fade1 - n1) * inv) >> 16)) >> 15;
    }

    /* the modes, each a damped phasor (quarter scale; rounded: truncation feeds the resonance), skipped once under
     * -96 dB: those under 1 kHz at a quarter rate into q (s_tmp's last quarter), interpolated into s_tmp (4 samples
     * late, each value written after its slot is read), then RS_HI at full rate */
    fract32 *q = s_tmp + 48;
    for (int k = 0; k < 16; k++) q[k] = 0;
    for (int i = 0; i < (add ? RS_LAYER : RS_MODES); i++) {
        fract32 re = r->re[i], im = r->im[i];
        if (i == RS_HI || ((re ^ (re >> 31)) | (im ^ (im >> 31))) < 0x8000) continue;
        int32_t c = r->c[i], sn = r->s[i];
        fract32 *p = q;
        for (int k = 0; k < 16; k++) {
            int32_t r16 = (re + 0x8000) >> 16, i16 = (im + 0x8000) >> 16;
            *p++ += re;
            re = mul16(c, r16) - mul16(sn, i16);
            im = mul16(sn, r16) + mul16(c, i16);
        }
        r->re[i] = re;
        r->im[i] = im;
    }
    {
        int32_t prev = r->zq;
        fract32 *o = s_tmp;
        for (int k = 0; k < 16; k++) {
            int32_t v = q[k], dv = (v >> 2) - (prev >> 2);
            o[0] = prev + dv;
            o[1] = prev + 2 * dv;
            o[2] = v - dv;
            o[3] = v;
            o += 4;
            prev = v;
        }
        r->zq = prev;
    }
    {
        fract32 re = r->re[RS_HI], im = r->im[RS_HI];
        if (!add && ((re ^ (re >> 31)) | (im ^ (im >> 31))) >= 0x8000) {   /* not in the layer: the clap covers it */
            int32_t c = r->c[RS_HI], sn = r->s[RS_HI];
            fract32 *p = s_tmp;
            for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
                int32_t r16 = (re + 0x8000) >> 16, i16 = (im + 0x8000) >> 16;
                *p++ += re;
                re = mul16(c, r16) - mul16(sn, i16);
                im = mul16(sn, r16) + mul16(c, i16);
            }
            r->re[RS_HI] = re;
            r->im[RS_HI] = im;
        }
    }

    /* the click (noise at quarter scale: 700 Hz high-pass, two 800 Hz low-passes, 3 ms; |input| < 31212 for the
     * high-pass' L1 norm of 1.81) */
    fract32 ce = r->ce;
    int32_t tone = dial(params[OPZ_P_P2]) >> 1;   /* P2: the click (the bright attack) x 0 .. 1 (noon) .. 2, Q14 */
    int32_t cg = imul(ce >> 16, tone) >> 14, cg1 = imul(mulq(ce, 1302148454) >> 16, tone) >> 14;   /* e^(-64 / 3 ms) */
    r->ce = mulq(ce, 1302148454);
    if (!add && cg + cg1 > 16) {   /* not in the layer: the clap's noise covers the click */
        RAMP(cg, cg1);
        uint32_t x = s->seed | 1u;
        int32_t hx = r->hx, hy = r->hy, l1 = r->l1, l2 = r->l2;
        fract32 *p = s_tmp;
        for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            int32_t v = (int32_t)x >> 18;
            hy = M16(hy + v - hx, 29656);   /* 0.905 */
            hx = v;
            l1 += M16(hy - l1, 3526);       /* 0.1076 */
            l2 += M16(l1 - l2, 3526);
            *p++ += imul(imul(l2, cg_r >> 16) >> 15, 14114) << 5;   /* x 6.89 / 4 */
            cg_r += cg_d;
        }
        s->seed = x;
        r->hx = hx; r->hy = hy; r->l1 = l1; r->l2 = l2;
    }

    /* the trims, quarter scale to half; added (the RS + CP key) or written */
    RAMP(g0, g1);
    if (add) {
        for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
            s_buf[j] = opz_add_q31(s_buf[j], mul16(s_tmp[j] >> 16, g0_r >> 16) << 1);
            g0_r += g0_d;
        }
    } else {
        for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
            s_buf[j] = mul16(s_tmp[j] >> 16, g0_r >> 16) << 1;
            g0_r += g0_d;
        }
    }
    return 1;
}

/* ---- hand clap ---- */

__attribute__((noinline)) static void cp_start(State *s)
{
    Clap *c = &s->u.rc.cp;
    c->b.low = c->b.band = c->r.low = c->r.band = 0;
    c->rlp = 0;
    c->gb = c->gr = -1;
    c->zr = 0;
    c->key = 0;
}

#define CP_END (28512 << 8)   /* model time (Q8 samples): the room's end */

/* Model time (Q8 samples) at sample n: Spread stretches the bursts' region (16.5 .. last) by 2 spread, the rest
 * follows from the last burst on. */
__attribute__((noinline)) static int32_t cp_model(uint32_t n, int32_t last, int32_t slope)
{
    int32_t nq = (int32_t)(n > 0x7fffffu ? 0x7fffffu : n) << 8;
    if (nq < 4224) return nq;
    if (nq < last) return 4224 + (((nq - 4224) * slope) >> 8);
    return nq + 364672 - last;   /* 1424.5 */
}

/* A level in -dB x 2 (Q8) as Q15. */
__attribute__((noinline)) static int32_t db2_q15(int32_t db2q8) { return clampi((int32_t)(exp2q(-((db2q8 * 1361) >> 6)) >> 1), 0, 32767); }

/* The body's and room's levels (Q15, before their filters' normalisation) at model time m. */
__attribute__((noinline)) static void cp_levels(int32_t m, int32_t *body, int32_t *room)
{
    if (m > 0xffffff) m = 0xffffff;   /* 1.5 s: everything is silent by then */
    int32_t p = m >> 5, i = p >> 8, v;
    v = i >= 69 ? (s_cp_body[69] << 8) + (((m - 565248) * 91) >> 12) : (s_cp_body[i] << 8) + (s_cp_body[i + 1] - s_cp_body[i]) * (p & 255);
    *body = db2_q15(v);
    p = m >> 6;
    i = p >> 8;
    v = i >= 69 ? (s_cp_room[69] << 8) + ((m - 1130496) >> 8) : (s_cp_room[i] << 8) + (s_cp_room[i + 1] - s_cp_room[i]) * (p & 255);
    *room = db2_q15(v);
}

/* The contour (x 64 x 101: x 3.16 / 2, Q12) every 8 samples from n0, 9 points. */
__attribute__((noinline)) static void cp_gates(uint32_t n0, int32_t last, int32_t slope, int32_t *xg)
{
    for (int k = 0; k < 9; k++) {
        uint32_t n = n0 + 8u * (uint32_t)k;
        int32_t nq = (int32_t)(n > 0x7fffffu ? 0x7fffffu : n) << 8, g = 64;
        int32_t m = nq < 4224 ? nq : nq < last ? 4224 + (((nq - 4224) * slope) >> 8) : nq + 364672 - last;   /* cp_model */
        if (m < 1408) {
            g = 18;
        } else if (m < 1408 + (102000 << 2)) {
            int32_t p = (((m - 1408) >> 2) * 5958) >> 14, i = p >> 8;   /* / 11, Q8 */
            if (i < 145) g = ((s_cp_gate[i] << 8) + (s_cp_gate[i + 1] - s_cp_gate[i]) * (p & 255)) >> 8;
        }
        xg[k] = g * 101;
    }
}

__attribute__((noinline)) static int cp_block(State *s, const uint32_t *params, uint32_t k16)
{
    Clap *c = &s->u.rc.cp;
    int32_t d1 = dial(params[OPZ_P_P1]), d2 = dial(params[OPZ_P_P2]), dd = dial(params[OPZ_P_DECAY]);
    int32_t last = 4224 + 11 * d2, slope = d2 > 0 ? (int32_t)(div1((uint32_t)d2) >> 8) : 0;
    uint32_t n0 = s->pos;
    if (cp_model(n0, last, slope) >= CP_END) return 0;

    /* tune: both filters x 2^(2u - 1) (the room's at half rate); decay: the room x 0 .. 1 (noon) .. 3 */
    uint32_t key = ((uint32_t)d1 << 16) ^ k16;
    if (key != c->key && (c->key == 0 || ((s->pos >> 6) & 3u) == 2u)) {   /* every 4th block at most, off the rim's */
        uint32_t r16 = mulsat(exp2q(((d1 >> 1) - 16384) << 2), k16);
        c->fb = (int16_t)svf_f(mulsat(1400, r16));
        c->fr = (int16_t)svf_f(mulsat(1828, r16));
        c->la = (int16_t)(onepole(mulsat(4220u * 97391u, r16)) >> 16);
        c->key = key;
    }
    int32_t fb = c->fb, fr = c->fr, la = c->la;
    int32_t rg = dd < 32768 ? dd >> 2 : 8192 + ((dd - 32768) >> 1);   /* Q13: 0 .. 1 (noon) .. 3 */

    /* the levels every 32 samples x the filters' normalisation (body 7.01, room 8.29 x the decay dial), the contour
     * every 8; each block starts where the last ended */
    int32_t lb[3], lr[3], xg[9];
    if (c->gb < 0) {
        cp_levels(cp_model(n0, last, slope), &lb[0], &lr[0]);
    } else {
        lb[0] = c->gb;
        lr[0] = c->gr;
    }
    cp_levels(cp_model(n0 + 32, last, slope), &lb[1], &lr[1]);
    cp_levels(cp_model(n0 + 64, last, slope), &lb[2], &lr[2]);
    cp_gates(n0, last, slope, xg);
    c->gb = (int16_t)lb[2];
    c->gr = (int16_t)lr[2];
    for (int k = 0; k < 3; k++) {
        lb[k] = (lb[k] * 7178) >> 10;                 /* Q15 */
        lr[k] = (((((lr[k] * 8489) >> 10) * rg) >> 14) * 23170) >> 15;   /* Q14; / sqrt 2: noise at half rate */
    }

    /* the noise (+-4096: the original's 0.5 / 4) through both filters, at 16 bits: s_tmp = the body's output (1.04
     * band + 0.121 high), s_buf = the room's (-0.065 low + 1.3 band - 0.085 high, low-passed at 2.1 kHz), both
     * x 1/8; three passes (the noise, each filter) */
    {
        uint32_t x = s->seed | 1u;
        fract32 *o = s_buf;
        for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            *o++ = (int32_t)x >> 19;
        }
        s->seed = x;
    }
    {
        int32_t bl = c->b.low, bb = c->b.band;
        const fract32 *w = s_buf;
        fract32 *o = s_tmp;
        for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
            bl += M16(fb, bb);
            int32_t bh = *w++ - bl - M16(19497, bb);   /* 1 / Q = 0.595 */
            bb += M16(fb, bh);
            *o++ = M16(bb, 17039) + M16(bh, 1982);
        }
        c->b.low = bl;
        c->b.band = bb;
    }
    {
        /* the room (under 3 kHz) at half rate, on every other noise sample, interpolated in place (one sample late) */
        int32_t rl = c->r.low, rb = c->r.band, rlp = c->rlp, prev = c->zr;
        fract32 *o = s_buf;
        for (int j = 0; j < 32; j++) {
            rl += M16(fr, rb);
            int32_t rh = o[0] - rl - M16(15253, rb);   /* 1 / Q = 0.466 */
            rb += M16(fr, rh);
            rlp += M16(M16(rl, -1065) + M16(rb, 21316) + M16(rh, -1393) - rlp, la);
            o[0] = (prev + rlp) >> 1;
            o[1] = rlp;
            o += 2;
            prev = rlp;
        }
        c->r.low = rl;
        c->r.band = rb;
        c->rlp = rlp;
        c->zr = (int16_t)prev;
    }

    /* the levels, a mild cubic expansion (x + 1.5 x^3) and the contour; y is already x 3.16 / 2: half scale. The
     * levels ramp over 32 samples, the contour over 8, in 16 bits (on the Blackfin, asm: the levels one 2 x 16
     * vector, body and room one packed pair; the same bits: NIOH_NO_ASM) */
    {
        const fract32 *ob = s_tmp;
        fract32 *o = s_buf;
        for (int h = 0; h < 2; h++) {
            int32_t b = lb[h], db = (lb[h + 1] - lb[h]) >> 5, r = lr[h], dr = (lr[h + 1] - lr[h]) >> 5;
#if defined(__bfin__) && !defined(NIOH_NO_ASM)
            uint32_t br = ((uint32_t)r << 16) | (uint16_t)b, dbr = ((uint32_t)dr << 16) | (uint16_t)db;
#endif
            for (int k = 4 * h; k < 4 * h + 4; k++) {
                int32_t g = xg[k], dg = (xg[k + 1] - xg[k]) >> 3;
#if defined(__bfin__) && !defined(NIOH_NO_ASM)
                __asm__ volatile(
                    "P2 = 8;\n\t"
                    "LSETUP (1f, 2f) LC0 = P2;\n"
                    "1: R0 = [%[ob]++];\n\t"
                    "R1 = [%[o]];\n\t"
                    "R1 = PACK (R1.L, R0.L);\n\t"
                    "R3 = (A1 = R1.H * %[br].H), R2 = (A0 = R1.L * %[br].L);\n\t"
                    "R2 >>>= 13;\n\t"
                    "R3 >>>= 12;\n\t"
                    "R2 = R2 + R3;\n\t"
                    "R2 = R2 << 16 (S);\n\t"
                    "R2 >>>= 16;\n\t"
                    "R3.L = R2.L * R2.L (T);\n\t"
                    "R3.L = R3.L * R2.L (T);\n\t"
                    "R3 = R3.L (X);\n\t"
                    "R0 = R3 >>> 1;\n\t"
                    "R3 = R3 + R0;\n\t"
                    "R3 = R3 + R2;\n\t"
                    "R3 >>>= 2;\n\t"
                    "R3 = R3.L * %[g].L;\n\t"
                    "R3 >>>= 11;\n\t"
                    "R3 = R3 << 16 (S);\n\t"
                    "[%[o]++] = R3;\n\t"
                    "%[br] = %[br] +|+ %[dbr] (S);\n"
                    "2: %[g] = %[g] + %[dg];\n\t"
                    : [br] "+d"(br), [g] "+d"(g), [ob] "+a"(ob), [o] "+a"(o)
                    : [dbr] "d"(dbr), [dg] "d"(dg)
                    : "R0", "R1", "R2", "R3", "P2", "A0", "A1", "LC0", "LT0", "LB0", "memory");
#else
                for (int j = 0; j < 8; j++) {
                    int32_t sv = (mul16(*ob++, b) >> 13) + (mul16(*o, r) >> 12);
                    sv = clampi(sv, -32768, 32767);
                    int32_t s3 = M16(M16(sv, sv), sv);
                    int32_t v = mul16((sv + s3 + (s3 >> 1)) >> 2, g) >> 11;
                    *o++ = v > 32767 ? 0x7fffffff : v < -32768 ? (int32_t)0x80000000 : v << 16;
                    b = clampi(b + db, -32768, 32767);
                    r = clampi(r + dr, -32768, 32767);
                    g += dg;
                }
#endif
            }
        }
    }
    return 1;
}

/* ---- render --------------------------------------------------------------------------------------------------- */

/* A hit's first block: the sound's start, the envelope's landmarks, the gains. */
__attribute__((noinline)) static void start_hit(State *s, const uint32_t *params)
{
    uint32_t key = s->p_key < 24 ? s->p_key : 0, sound = s->p_sound < SOUNDS ? s->p_sound : BD;
    uint32_t v = s->p_vel;
    s->start = 0;
    s->key = (uint8_t)key;
    s->sound = (uint8_t)sound;
    s->shift = (int16_t)(s->p_oct * 12 * 256);
    s->kpitch = 0xffffffffu;   /* the tuning factor, for this shift */
    s->pos = 0;
    s->ending = 0;
    s->choke = s_choke[s->track];
    s->seed = 0x2545f491u + 7919u * key;
    s->gains.started = 0;

    /* the accent: forced on the black keys, else from the velocity above 100; below 100 a quieter plain hit */
    int forced = opz_table(KIT, key, ACCENT) != 0;
    s->accent = forced ? OPZ_ONE : v > 100 ? (fract32)((v > 127 ? 27 : v - 100) * 79536431u) : 0;   /* / 27 */
    s->vel = forced || v >= 100 ? OPZ_ONE : (fract32)(v * 21474836u);                               /* / 100 */

    /* the drum envelope: the attack dial's fade-in, then held; the sound itself decides when it ends */
    uint32_t att = (uint32_t)dial(params[OPZ_P_ATTACK]);
    s->ahd.attack_end = (att * 4410u) >> 16;
    s->ahd.hold_end = 12u * OPZ_SAMPLE_RATE;
    s->ahd.decay_end = 12u * OPZ_SAMPLE_RATE + OPZ_BLOCK_FRAMES;
    s->ahd.coef = OPZ_ONE;
    s->ahd.shape = OPZ_ONE;

    switch (sound) {
    case CH: case OH: case CRASH: case RIDE: smp_start(s); break;
    case LT: case MT: case HT: tom_start(s); break;
    case BD: bd_start(s); break;
    case SD: sd_start(s); break;
    case RS: rs_start(s); break;
    case CP: cp_start(s); break;
    case RSCP: rs_start(s); cp_start(s); break;
    default: break;
    }
}

/* The level tweak (%) as a Q31 gain. On the OP-Z the tweak is a constant and so is this. */
static fract32 level_gain(void) { return (fract32)(clampi(opz_tweak(OPZ_TWEAK_LEVEL), 0, 100) * 21474836); }

/* s_buf (half scale) through the overdrive, times the output gains ramping from gl to gl + 64 dgl (Q15), ADDED into
 * out (twice, saturating: x 2, s_buf being at half scale). drive: 0 bypasses it; else the signal is raised by g (gq:
 * g / 16 in Q15, g 1 .. 16) into the soft clip 1.5 x - 0.5 x^3 and brought back by c (Q15: 2 / (3 sqrt g)) so small
 * signals keep their level at the lowest drive and the drive thickens more than it louds. On the Blackfin, asm with
 * the gains as one 2 x 16 vector (the same bits: compare the outHash with NIOH_NO_ASM); else two C loops. */
static inline __attribute__((always_inline)) void out_loop(fract32 *out, int32_t gq, int32_t c, int32_t gl, int32_t dgl,
                                                           int32_t gr, int32_t dgr, int drive)
{
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        int32_t y = s_buf[j] >> 16;   /* half scale, Q15 */
        if (drive) {
            int32_t x = SHL16(M16(y, gq), 5), x3 = M16(M16(x, x), x);   /* x 2 (back to full scale) x g */
            y = M16(x - (x >> 2) - (x3 >> 2), c);
        }
        fract32 pl = mul16(y, gl), pr = mul16(y, gr);
        out[2 * j] = opz_add_q31(opz_add_q31(out[2 * j], pl), pl);
        out[2 * j + 1] = opz_add_q31(opz_add_q31(out[2 * j + 1], pr), pr);
        gl = clampi(gl + dgl, -32768, 32767);   /* as the saturating vector add */
        gr = clampi(gr + dgr, -32768, 32767);
    }
}

__attribute__((noinline)) static void out_block(fract32 *out, int32_t gq, int32_t c, int32_t gl, int32_t dgl, int32_t gr,
                                                int32_t dgr)
{
#if defined(__bfin__) && !defined(NIOH_NO_ASM)
    uint32_t g = ((uint32_t)gr << 16) | (uint16_t)gl, dg = ((uint32_t)dgr << 16) | (uint16_t)dgl;
    if (gq) {
        uint32_t gc = ((uint32_t)c << 16) | (uint16_t)gq;
        __asm__ volatile(
            "I0 = %[in];\n\t"
            "I1 = %[out];\n\t"
            "I2 = %[out];\n\t"
            "P2 = 64 (X);\n\t"
            "LSETUP (1f, 2f) LC0 = P2;\n"
            "1: R0 = [I0++];\n\t"
            "R1.L = R0.H * %[gc].L (T);\n\t"
            "R1 = R1 << 5 (V, S);\n\t"
            "R2.L = R1.L * R1.L (T);\n\t"
            "R2.L = R2.L * R1.L (T);\n\t"
            "R1 = R1.L (X);\n\t"
            "R2 = R2.L (X);\n\t"
            "R3 = R1 >>> 2;\n\t"
            "R2 >>>= 2;\n\t"
            "R2 = R3 + R2;\n\t"
            "R1 = R1 - R2;\n\t"
            "R1.L = R1.L * %[gc].H (T);\n\t"
            "R3 = (A1 = R1.L * %[g].H), R2 = (A0 = R1.L * %[g].L) || R1 = [I1++] || NOP;\n\t"
            "R1 = R1 + R2 (S) || R4 = [I1++] || NOP;\n\t"
            "R1 = R1 + R2 (S);\n\t"
            "R4 = R4 + R3 (S) || [I2++] = R1 || NOP;\n\t"
            "R4 = R4 + R3 (S);\n"
            "2: %[g] = %[g] +|+ %[dg] (S) || [I2++] = R4 || NOP;\n\t"
            : [g] "+d"(g)
            : [in] "a"(s_buf), [out] "a"(out), [dg] "d"(dg), [gc] "d"(gc)
            : "R0", "R1", "R2", "R3", "R4", "P2", "I0", "I1", "I2", "A0", "A1", "LC0", "LT0", "LB0", "memory");
    } else {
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
    }
#else
    if (gq) out_loop(out, gq, c, gl, dgl, gr, dgr, 1);
    else out_loop(out, 0, 0, gl, dgl, gr, dgr, 0);
#endif
}

void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    (void)pitchSlope;
    State *s = state;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
    if (s->start) start_hit(s, params);
    /* the octave press and the host's tuning (pitch / 1024) as one Q16 factor */
    if (pitch != s->kpitch) {
        s->kpitch = pitch;
        s->k16 = mulsat(semis_q16(s->shift), (pitch > 4 * OPZ_DRUM_UNITY_PITCH ? 4 * OPZ_DRUM_UNITY_PITCH : pitch) << 6);
    }
    uint32_t k16 = s->k16;

    s->acc = mulq(s->accent, opz_param_q31(params[OPZ_P_RELEASE]));
    int alive;
    switch (s->sound) {
    case CH: case OH: case CRASH: case RIDE: alive = smp_block(s, params, pitch); break;
    case LT: case MT: case HT: alive = tom_block(s, params, k16); break;
    case BD: alive = bd_block(s, params, k16); break;
    case SD: alive = sd_block(s, params, k16); break;
    case RS: alive = rs_block(s, params, k16, 0); break;
    case CP: alive = cp_block(s, params, k16); break;
    case RSCP: {
        int c = cp_block(s, params, k16);
        if (!c) for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) s_buf[j] = 0;
        alive = rs_block(s, params, k16, 1) | c;
        break;
    }
    default: alive = 0; for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) s_buf[j] = 0; break;
    }

    if (!s->ending) {
        if (opz_table(KIT, s->key, CHOKE) == CHOKE_OPEN && s->choke != s_choke[s->track & 15u])
            end_soon(s, (uint32_t)(clampi(opz_tweak(OPZ_TWEAK_CHOKE), 5, 500) * 441 + 50) / 100);
        else if (!alive || s->pos > 10u * OPZ_SAMPLE_RATE)
            end_soon(s, OPZ_BLOCK_FRAMES);
    }
    s_cb->updateParametersAHD(env, s->pos, s->ahd.attack_end, s->ahd.hold_end, s->ahd.decay_end, s->ahd.coef,
                              s->ahd.shape);
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;

    /* level: velocity x (0.65 + 0.35 accent x the accent dial: up to +3.7 dB) x the key's level x the level tweak */
    fract32 amp = mulq(s->vel, 0x53333333 + mulq(s->acc, 0x2ccccccd));
    amp = mulq(amp, (fract32)(clampi(opz_table(KIT, s->key, LEVEL), 0, 100) * 21474836));
    amp = mulq(mulq(amp, s->track_gain), level_gain());

    /* the overdrive (sustain): gain 1 .. 16 on a squared dial, its make-up ~ 1 / sqrt(gain) */
    int32_t dv = dial(params[OPZ_P_SUSTAIN]), g = 0, c = 0;
    if (dv > 256) {
        if (dv != s_drv[0]) {   /* one shared entry: tracks with other drives just recompute */
            int32_t d2 = (int32_t)(((uint32_t)dv * (uint32_t)dv) >> 16);
            g = 2048 + ((d2 * 15) >> 5);                       /* Q11 */
            c = (int32_t)(exp2q(-(log2_q8((uint32_t)g) - 11 * 256) * 128) >> 1);   /* 1 / sqrt(g), Q15 */
            s_drv[0] = dv;
            s_drv[1] = g;
            s_drv[2] = mul16(c > 32767 ? 32767 : c, 21845) >> 16;   /* x 2/3: the clip's slope at 0 is 1.5 */
        }
        g = s_drv[1];
        c = s_drv[2];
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
    fract32 gl = s->gains.l, gr = s->gains.r, gl1 = gl + (dl << 6), gr1 = gr + (dr << 6);
    int32_t l0 = mulq(level, gl) >> 16, r0 = mulq(level, gr) >> 16;
    int32_t l1 = mulq(end, gl1) >> 16, r1 = mulq(end, gr1) >> 16;
    out_block(out, g > 32767 ? 32767 : g, c, l0, (l1 - l0) / 64, r0, (r1 - r0) / 64);
    OPZ_ADSR_LEVEL(env) = end;
    s->gains.l = gl1;
    s->gains.r = gr1;
    s->pos += OPZ_BLOCK_FRAMES;
}

OPZ_EXPORTS_INSTRUMENT();
