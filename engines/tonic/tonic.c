/*
 * tonic — a synthesized drum kit for the OP-Z's drum tracks (kick, snare, perc, sample), after the PO-32 tonic and
 * Sonic Charge's Microtonic: every key plays its own sound, made of a tone with a pitch sweep and a filtered noise.
 *
 *   keys     a 24-key kit: kicks (1-4), snares (5-8), claps (9-10), toms (11-14), perc (15-19), hats (20-24); each
 *            octave press moves the kit 12 semitones
 *   P1       pitch   -12 (0) .. +12 (255) semitones: tone, metal and filter together, as a sample's speed
 *   P2       the model's macro, in three zones (0-85, 85-170, 170-255) that each move other parameters, on one
 *            continuous path (no jump at a zone's edge); 128 plays the sound as voiced. See s_zones.
 *   attack, decay, sustain, release: the host's drum envelope over the sound, as a sampler (opz_env.h: attack
 *            0-100 ms, decay 20 ms-2 s, hold, the decay's curve); the sound's own decays run inside it
 *
 * Six models share one voice: a tone (two sines, the second at an interval, with an exponential pitch sweep), a
 * source into a state-variable filter (white noise, or for hats and cowbell six or two square oscillators at the
 * TR-808's ratios blended with noise), their own exponential decays, and a soft-clip drive. Each key is a patch in
 * s_kit; P2 moves the patch along its model's waypoints (s_zones).
 *
 * The voice frees itself early: when the tone and noise have decayed below -90 dB, or when a closed hat on the same
 * track chokes an open one, it moves the drum envelope's end to now (a 1.5 ms or 3 ms fade). Only the open/closed
 * choke counters (s_choke, one per track) are global; everything else is per voice.
 *
 * Same ground rules as every engine: integers only, no division in the sample loop, P1 and P2 read every block,
 * level, pan and velocity applied here (opz_voice_gains). Our own DSP: no Sonic Charge or teenage engineering code.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_env.h"

#define INC_MAX      0x3fffffffu   /* ~11 kHz: every oscillator and the sweep stay below it */
#define CUT_MAX      0x55555555u   /* ~14.7 kHz: the filter's limit */
#define QUIET        0x00010000    /* -90 dB: below it the voice ends itself */
#define CHOKE_FRAMES 128u          /* an open hat choked by a closed one fades in ~3 ms */
#define OUT_GAIN     0x5999999a    /* 0.7: a full-scale hit at level 255, velocity 127 peaks around -9 dBFS */
#define BURSTS       3             /* a clap's extra bursts before its tail */

enum { KICK, SNARE, CLAP, TOM, HAT, PERC, MODELS };

#define FL_METAL  0x01  /* the metal voice: square oscillators and noise into the filter (hats, cowbell) */
#define FL_DUO    0x02  /* metal with two oscillators (cowbell), else six (hats) */
#define FL_CLOSED 0x04  /* chokes the track's ringing open hats */
#define FL_OPEN   0x08  /* choked by the track's closed hats */
#define FL_CLICK  0x10  /* the tone starts at the top of its cycle: a click */

/*
 * A sound's parameters while it plays, in units that P2's waypoints add to: Q8 semitones (pitch, sweep, ratio,
 * cutoff), Q8 log2 of samples (times), Q8 levels (256 = 1; noise 256 = 4x). Fields in MULT scale instead of adding
 * (x (1 + mod / 256)), so a sound without noise keeps none.
 */
enum {
    F_PITCH, F_SWEEP, F_SWEEP_T, F_TONE_DEC, F_TONE_LVL, F_OSC2, F_RATIO, F_NOISE_LVL, F_NOISE_DEC, F_CUTOFF, F_RES,
    F_FMODE, F_METAL, F_DRIVE, F_SPACING, NF
};
#define MULT ((1u << F_SWEEP) | (1u << F_TONE_LVL) | (1u << F_OSC2) | (1u << F_NOISE_LVL))
#define ST(n)  ((n) * 256)        /* semitones, Q8 */
#define OCT(t) ((t) * 256 / 10)   /* tenths of an octave of time (OCT(10) doubles it), Q8 */

/* A key's sound, in the units it is voiced in. Times are 1/e time constants in 0.1 ms. */
typedef struct Patch {
    uint8_t model, flags;
    uint16_t hz;         /* tone; metal: the lowest oscillator */
    int8_t sweep;        /* the tone starts this many semitones up and falls back */
    int8_t ratio;        /* osc 2 above the tone, semitones; metal: spread (0 = TR-808 ratios, 12 = twice as wide) */
    uint16_t sweep_t;    /* the sweep's time constant */
    uint16_t tone_t;     /* the tone's decay */
    uint8_t tone, osc2;  /* tone level, osc 2's level within it, /255 */
    uint8_t noise, res;  /* filtered source level (64 = unity, 255 = 4x; metal 16 = unity, 255 = 16x), resonance */
    uint16_t noise_t;    /* the filtered source's decay (clap: its tail) */
    uint16_t cut;        /* filter cutoff, Hz */
    uint8_t fmode;       /* low-pass 0, band-pass 128, high-pass 255, blends between */
    uint8_t metal;       /* metal: square oscillators (255) vs noise (0) into the filter */
    uint8_t drive;       /* soft clip: x1 (0) .. x8 (255) */
    uint8_t spacing;     /* clap: ms between bursts */
} Patch;

/*         model  flags                 hz sweep ratio sw_t tone_t tone osc2 noise res noise_t   cut fmode metal drive sp */
static const Patch s_kit[24] = {
    { KICK,  0,                     45, 14,   0,  250, 2200, 255,   0,  40,   0,   12,  5000,   0,    0,  20,  0 }, /* F3  deep */
    { KICK,  FL_CLICK,              55, 24,   0,   80,  900, 255,   0,  70,   0,   20,  4000, 100,    0,  60,  0 }, /* F#3 punch */
    { KICK,  FL_CLICK,              60, 36,   0,   40,  600, 255,   0, 110,  30,   30,  2500, 200,    0, 170,  0 }, /* G3  hard */
    { KICK,  0,                     50, 48,   0,  300, 1500, 255,   0,   0,   0,   10,  3000,   0,    0,  40,  0 }, /* G#3 zap */
    { SNARE, 0,                    180,  5,   8,   60,  600, 230, 150, 150,  40,  700,  5000, 200,    0,  30,  0 }, /* A3  classic */
    { SNARE, 0,                    240,  7,   7,   40,  350, 220, 120, 170,  30,  450,  7000, 220,    0,  50,  0 }, /* A#3 tight */
    { SNARE, 0,                    200,  3,   9,   50,  300, 140,  60, 200,  20, 1100,  6500,   0,    0,  20,  0 }, /* B3  noisy */
    { SNARE, 0,                    140,  8,   5,  100,  900, 240, 160, 140,  60,  900,  3000, 128,    0,  90,  0 }, /* C4  fat */
    { CLAP,  0,                   1000,  0,   0,   10,   10,   0,   0, 230,  90,  600,  1200, 128,    0,  30,  9 }, /* C#4 tight */
    { CLAP,  0,                   1000,  0,   0,   10,   10,   0,   0, 230,  70, 1800,  1000, 128,    0,  50, 13 }, /* D4  roomy */
    { TOM,   0,                     80, 10,   0,  400, 1800, 255,   0,  25,   0,  200,  2000,   0,    0,  20,  0 }, /* D#4 floor */
    { TOM,   0,                    110, 10,   0,  350, 1500, 255,   0,  25,   0,  180,  2500,   0,    0,  20,  0 }, /* E4  low */
    { TOM,   0,                    150,  9,   0,  300, 1200, 255,   0,  25,   0,  150,  3000,   0,    0,  20,  0 }, /* F4  mid */
    { TOM,   0,                    200,  8,   0,  250, 1000, 255,   0,  25,   0,  120,  3500,   0,    0,  20,  0 }, /* F#4 high */
    { PERC,  FL_CLICK,            1700,  0, -23,   10,   80, 220, 160, 120,  20,   30,  3000, 255,    0,  80,  0 }, /* G4  rim */
    { PERC,  0,                   2500,  0,   0,   10,  250, 255,   0,  30,   0,   20,  4000, 255,    0,  20,  0 }, /* G#4 clave */
    { PERC,  FL_METAL | FL_DUO,    540,  0,   0,   10,   10,   0,   0,  32,  40,  700,   800, 128,  255,  40,  0 }, /* A4  cowbell */
    { PERC,  0,                    900,  4,  17,   30,  300, 230,  70,  40,   0,   20,  3000, 128,    0,  20,  0 }, /* A#4 wood */
    { PERC,  0,                   1200, 24,   0,  100,  400, 255,   0,   0,   0,   10,  3000,   0,    0,  30,  0 }, /* B4  blip */
    { HAT,   FL_METAL | FL_CLOSED, 410,  0,   0,   10,   10,   0,   0, 150,  40,  250,  7000, 255,  180,  60,  0 }, /* C5  closed */
    { HAT,   FL_METAL | FL_CLOSED, 300,  0,   0,   10,   10,   0,   0, 170,  70,  180,  9000, 255,  140,  60,  0 }, /* C#5 bright */
    { HAT,   FL_METAL | FL_CLOSED, 205,  0,   0,   10,   10,   0,   0,  60,  50,  350,  4500, 150,  200,  40,  0 }, /* D5  dark */
    { HAT,   FL_METAL | FL_OPEN,   205,  0,   0,   10,   10,   0,   0, 140,  40, 1800,  7000, 255,  180,  60,  0 }, /* D#5 open */
    { HAT,   FL_METAL | FL_OPEN,   250,  0,   0,   10,   10,   0,   0,  80,  50, 4500,  8000, 190,  150,  50,  0 }, /* E5  long */
};

/*
 * P2's path per model: the modifier at P2 = 0, 85, 170 and 255, linear between them. Each zone moves its own fields
 * and every waypoint table is zero at 128 (the middle of zone B), so P2 = 128 plays the patch as written.
 */
static const int16_t s_zones[MODELS][4][NF] = {
    [KICK] = {   /* A: sweep range · B: sweep time · C: drive, longer body, a bit more sweep */
        { [F_SWEEP] = -200, [F_SWEEP_T] = -OCT(12) },
        { [F_SWEEP_T] = -OCT(12) },
        { [F_SWEEP_T] = OCT(12) },
        { [F_SWEEP_T] = OCT(12), [F_SWEEP] = 80, [F_TONE_DEC] = OCT(8), [F_DRIVE] = 160 },
    },
    [SNARE] = {  /* A: body, low and long to tight · B: snap (noise up, tone down) · C: brighter noise, drive */
        { [F_PITCH] = -ST(4), [F_TONE_DEC] = OCT(8), [F_TONE_LVL] = 60, [F_NOISE_LVL] = -160, [F_NOISE_DEC] = -OCT(6) },
        { [F_TONE_LVL] = 60, [F_NOISE_LVL] = -160, [F_NOISE_DEC] = -OCT(6) },
        { [F_TONE_LVL] = -80, [F_NOISE_LVL] = 160, [F_NOISE_DEC] = OCT(6) },
        { [F_TONE_LVL] = -80, [F_NOISE_LVL] = 160, [F_NOISE_DEC] = OCT(6), [F_CUTOFF] = ST(12), [F_DRIVE] = 140 },
    },
    [CLAP] = {   /* A: burst spacing, tight to spread · B: tail length · C: brighter, more resonant */
        { [F_SPACING] = -OCT(8), [F_NOISE_DEC] = -OCT(10) },
        { [F_NOISE_DEC] = -OCT(10) },
        { [F_NOISE_DEC] = OCT(10) },
        { [F_NOISE_DEC] = OCT(10), [F_CUTOFF] = ST(9), [F_RES] = 90 },
    },
    [TOM] = {    /* A: sweep depth · B: decay · C: skin noise and drive */
        { [F_SWEEP] = -220, [F_TONE_DEC] = -OCT(7) },
        { [F_TONE_DEC] = -OCT(7) },
        { [F_TONE_DEC] = OCT(7) },
        { [F_TONE_DEC] = OCT(7), [F_NOISE_LVL] = 512, [F_DRIVE] = 140 },
    },
    [HAT] = {    /* A: cutoff, dark to bright · B: noise to metal · C: resonance, wider metal ratios */
        { [F_CUTOFF] = -ST(24), [F_METAL] = -100 },
        { [F_METAL] = -100 },
        { [F_METAL] = 76 },
        { [F_METAL] = 76, [F_RES] = 110, [F_RATIO] = ST(3) },
    },
    [PERC] = {   /* A: ring (decay) · B: resonance and click · C: detune, inharmonic */
        { [F_TONE_DEC] = -OCT(10), [F_NOISE_DEC] = -OCT(10), [F_RES] = -60, [F_NOISE_LVL] = -128 },
        { [F_RES] = -60, [F_NOISE_LVL] = -128 },
        { [F_RES] = 100, [F_NOISE_LVL] = 256 },
        { [F_RES] = 100, [F_NOISE_LVL] = 256, [F_RATIO] = ST(5), [F_OSC2] = 128 },
    },
};

/* The TR-808 hi-hat's six oscillator ratios (1, 1.483, 1.800, 2.546, 2.630, 3.897), in Q8 semitones. */
static const int16_t s_metal[6] = { 0, 1746, 2606, 4142, 4285, 6029 };

/* What the voice derives from the patch, P1, P2 and the tuning: recomputed only when one of them moves. */
typedef struct Block {
    uint32_t key[3];     /* params[P1], params[P2], pitch it was derived from */
    uint32_t inc[6];     /* tone: [0] the patch's pitch (the sweep goes on top); metal: the six oscillators */
    uint32_t r16;        /* osc 2's ratio to the tone, Q16 */
    uint32_t spacing;    /* clap: samples between bursts */
    fract32 tc, nc, bc, pc;  /* per-block decays: tone, noise, a clap's burst, the sweep */
    int32_t sw;          /* the sweep, Q8 semitones */
    int16_t a1, a2, g;   /* tone and osc 2 levels, drive / 8, Q15 */
    int16_t f, d;        /* the filter's frequency and damping, Q15 */
    int16_t wa, wb;      /* low-pass (or high-pass, hp) and band-pass weights x the source level, Q15 */
    int16_t xw;          /* metal: the noise's share of the filter's input, Q15 (the squares get the rest) */
    int16_t spread;      /* metal: the F_RATIO the ratios were computed for */
    uint16_t ratio[6];   /* metal: the oscillators' ratios to the lowest, Q11 */
    int32_t amp;         /* metal: each square's amplitude x its share */
    uint8_t hp, valid;
} Block;

typedef struct State {
    OpzAhd ahd;          /* the drum envelope's landmarks; moved to now when the voice ends itself */
    OpzGains gains;      /* level, pan, ramped per block */
    uint32_t pos;        /* frames since the hit */
    uint32_t ph[6];      /* tone: [0], osc 2: [1]; metal: all six */
    uint32_t inc;        /* the tone's pitch at the end of the last block (the sweep ramps from it) */
    fract32 penv;        /* the pitch sweep, 1 at the hit */
    fract32 tenv, nenv;  /* tone and noise envelopes */
    OpzSvf svf;
    uint32_t seed;
    fract32 track_gain;  /* TE's gain for this track, from init */
    fract32 amp;         /* velocity x track gain x OUT_GAIN */
    uint32_t base_inc;   /* the patch's tone */
    uint32_t cut_inc;    /* the patch's cutoff */
    uint32_t burst_pos;  /* clap: where the last burst started */
    Block b;
    int16_t v[NF];       /* the patch at P2 = 128 */
    int16_t shift;       /* the octave press, Q8 semitones */
    uint8_t model, flags, track, bursts, choke, ending;
} State;

_Static_assert(sizeof(State) <= OPZ_VOICE_STATE_BYTES, "the voice state must fit in OPZ_VOICE_STATE_BYTES");

static const ModuleCallbackInterface *s_cb;
static uint8_t s_choke[16];  /* per track: bumped by every closed hat; an open hat that sees it move ends */

static inline int32_t clampi(int32_t x, int32_t lo, int32_t hi) { return x < lo ? lo : x > hi ? hi : x; }

/* Q8 level (256 = 1) -> Q31 and Q15 */
static inline fract32 q8_q31(int32_t x) { return x <= 0 ? 0 : x >= 256 ? OPZ_ONE : (fract32)(x << 23); }
static inline int32_t q8_q15(int32_t x) { return q8_q31(x) >> 16; }

/* 16 x 16 -> 32 fractional multiply, one Blackfin instruction (-1 x -1 saturates), the same bits on the host. A 32 x 32
 * one (opz_mul_q31) is six: the sample loops use this one, the envelopes keep 32 bits per block. */
#if defined(__bfin__)
static inline fract32 mul16(int32_t a, int32_t b) { return __builtin_bfin_mult_fr1x32((fract16)a, (fract16)b); }
#else
static inline fract32 mul16(int32_t a, int32_t b)
{
    int32_t p = (int32_t)(fract16)a * (fract16)b;
    return p == 0x40000000 ? INT32_MAX : p * 2;
}
#endif

/* log2(n) in Q8, n >= 1. Per note. */
static int32_t log2_q8(uint32_t n)
{
    if (n < 1) n = 1;
    if (n > 0x7fffffffu) n = 0x7fffffffu;
    int k = opz_norm32((int32_t)n);                        /* n << k in [2^30, 2^31) */
    int32_t f = (int32_t)(((n << k) - 0x40000000u) >> 14); /* the mantissa's fraction, Q16 */
    int32_t c = (int32_t)(((uint32_t)f * (uint32_t)(65536 - f)) >> 16);
    return ((30 - k) << 8) + ((f + ((c * 22713) >> 16)) >> 8);   /* log2(1 + f) ~ f + 0.3466 f (1 - f) */
}

/* 0.1 ms -> Q8 log2 of samples. Per note. */
static int32_t time_q8(uint32_t dms) { return log2_q8((dms * 4516u) >> 10); }

/* Q8 log2 of samples -> samples (2 .. ~256k). */
static uint32_t samples_q8(int32_t l) { return opz_exp2_q16((clampi(l, 256, 4600) - 4096) << 8); }

/* A decay's fall over one block, e^(-64 / samples) = 2^(-92.33 / samples), Q31, for a time constant given as Q8 log2
 * of samples (16 .. ~256k): two exponentials, no division. */
static fract32 decay64(int32_t l)
{
    uint32_t t = opz_exp2_q16((18 * 256 - clampi(l, 4 * 256, 4600)) << 8);   /* 2^(18 - log2 samples), Q16 */
    int32_t x = (int32_t)(opz_mul_u32_shr16(t >> 8, 1512767u) >> 8);           /* x 92.33 / 2^18: octaves, Q16 */
    uint32_t c = opz_exp2_q16(-x);
    return c >= 0x10000u ? OPZ_ONE : (fract32)(c << 15);
}

/* inc moved by Q8 semitones and by the host's tuning (tune6 = pitch << 6: x pitch / 1024), clamped to max. */
static uint32_t shift_inc(uint32_t inc, int32_t semis_q8, uint32_t tune6, uint32_t max)
{
    int32_t x = (clampi(semis_q8, -ST(96), ST(96)) * 21845) >> 10;   /* / 12, in Q16 octaves */
    uint32_t r = opz_mul_u32_shr16_sat(inc, opz_mul_u32_shr16(opz_exp2_q16(x), tune6));   /* both <= 2^24 */
    return r > max ? max : r;
}

/* The patch moved along its model's P2 path. */
static void patch_at(const State *s, uint32_t m, uint32_t p2, int32_t *v)
{
    uint32_t u = (uint32_t)opz_param_u16(p2) * 3u;   /* 0 .. 3 * 65535: the zone and the way through it */
    uint32_t z = u >> 16;
    int32_t f = (int32_t)((u >> 4) & 0xfff);
    if (z > 2) { z = 2; f = 0xfff; }
    const int16_t *a = s_zones[m][z], *b = s_zones[m][z + 1];
    for (int i = 0; i < NF; i++) {
        int32_t mod = a[i] + (((b[i] - a[i]) * f) >> 12);
        int32_t base = s->v[i];
        v[i] = (MULT >> i) & 1u ? base + ((base * (mod < -256 ? -256 : mod)) >> 8) : base + mod;
    }
}

/* Everything the sample loops need from the patch, P1, P2 and the tuning. Only when one of them moved. */
static void derive(State *s, uint32_t m, uint32_t p1, uint32_t p2, uint32_t pitch)
{
    Block *b = &s->b;
    int32_t v[NF];
    patch_at(s, m, p2, v);
    uint32_t tune6 = (pitch > 4 * OPZ_DRUM_UNITY_PITCH ? 4 * OPZ_DRUM_UNITY_PITCH : pitch) << 6;
    int32_t semis = v[F_PITCH] + s->shift + ((opz_param_bipolar(p1) >> 16) * ST(12) >> 15);
    int metal = s->flags & FL_METAL;

    b->nc = decay64(v[F_NOISE_DEC]);
    if (m == CLAP) {
        b->bc = decay64(v[F_SPACING] - OCT(20));   /* a burst decays in a quarter of the spacing */
        b->spacing = samples_q8(v[F_SPACING]);
    }
    b->g = (int16_t)(opz_mul_u32_shr16_sat(opz_exp2_q16(clampi(v[F_DRIVE], 0, 255) * 768), 0x10000000u) >> 16);
    if (!metal) {
        b->tc = decay64(v[F_TONE_DEC]);
        b->pc = decay64(v[F_SWEEP_T]);
        b->sw = clampi(v[F_SWEEP], 0, ST(60));
        b->a1 = (int16_t)q8_q15(v[F_TONE_LVL]);
        b->a2 = (int16_t)(mul16(b->a1, q8_q15(v[F_OSC2])) >> 16);
        b->inc[0] = shift_inc(s->base_inc, semis, tune6, INC_MAX);
        b->r16 = opz_exp2_q16((clampi(v[F_RATIO], -ST(36), ST(36)) * 21845) >> 10);
    }

    /* the filter: frequency 2 sin(pi fc / 2 fs) and damping 1 / Q at 2x oversampling, both <= 1 in Q15 (Q >= 1) */
    int32_t nl = clampi(v[F_NOISE_LVL], 0, 1023) << 5;   /* level / 4 (metal / 16), Q15 */
    b->wa = b->wb = 0;
    if (nl) {
        OpzSvfCoef c = opz_svf_coef(shift_inc(s->cut_inc, v[F_CUTOFF] + semis, tune6, CUT_MAX),
                                    (fract32)(clampi(v[F_RES], 0, 255) << 23));
        int32_t d = clampi(c.q >> 15, 0, 32767), fm = clampi(v[F_FMODE], 0, 510);
        b->f = (int16_t)clampi(c.f >> 15, 0, 32767);
        b->d = (int16_t)d;
        b->hp = fm > 256;
        b->wa = (int16_t)(mul16(q8_q15(b->hp ? fm - 256 : 256 - fm), nl) >> 16);
        b->wb = (int16_t)(mul16(mul16(q8_q15(fm < 256 ? fm : 512 - fm), nl) >> 16, d) >> 16);   /* band peak 1 */
    }

    if (metal) {
        /* six (or two) squares at the TR-808's ratios, spread by F_RATIO; the ratios only when the spread moved */
        int32_t sp = clampi(v[F_RATIO], -ST(11), ST(36));
        if (!b->ratio[0] || b->spread != sp) {
            uint32_t k = (uint32_t)((ST(12) + sp) * 21845) >> 10;   /* the spread as a factor, Q16 */
            for (int j = 0; j < 6; j++) {
                uint32_t r = opz_exp2_q16((((s_metal[j] * k) >> 16) * 21845) >> 10) >> 5;
                b->ratio[j] = (uint16_t)(r > 0xffffu ? 0xffffu : r);
            }
            b->spread = (int16_t)sp;
        }
        uint32_t base = shift_inc(s->base_inc, semis, tune6, INC_MAX);
        for (int j = 0; j < 6; j++) {
            uint32_t i = opz_mul_u32_shr16_sat(base, (uint32_t)b->ratio[j] << 5);
            b->inc[j] = i > INC_MAX ? INC_MAX : i;
        }
        int32_t mw = q8_q15(v[F_METAL]);
        b->xw = (int16_t)q8_q15(256 - v[F_METAL]);
        b->amp = mul16(s->flags & FL_DUO ? 0x3000 : 0x1000, mw);
    }
    b->key[0] = p1;
    b->key[1] = p2;
    b->key[2] = pitch;
    b->valid = 1;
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

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = 0;
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2; (void)mem; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->seed = 0x2545f491u + 7919u * track;   /* a different noise per track */
    s->track_gain = opz_track_gain(track);
    s->track = (uint8_t)(track & 15u);
}

/* A hit: the key picks the patch, the octave shifts it. Compute into locals, store last: render() can run before this
 * returns (and clamps what it indexes with). */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    State *s = state;
    int rel = (note < 0 ? 0 : note > 127 ? 127 : note) - OPZ_DRUM_FIRST_KEY, oct = 0;
    while (rel < 0) { rel += 24; oct--; }
    while (rel >= 24) { rel -= 24; oct++; }
    const Patch *p = &s_kit[rel];
    OpzAhd ahd;
    opz_ahd_layout(&ahd, params);

    int16_t v[NF];
    v[F_PITCH] = 0;
    v[F_SWEEP] = (int16_t)ST(p->sweep);
    v[F_SWEEP_T] = (int16_t)time_q8(p->sweep_t);
    v[F_TONE_DEC] = (int16_t)time_q8(p->tone_t);
    v[F_TONE_LVL] = p->tone;
    v[F_OSC2] = p->osc2;
    v[F_RATIO] = (int16_t)ST(p->ratio);
    v[F_NOISE_LVL] = (int16_t)(p->noise << 2);
    v[F_NOISE_DEC] = (int16_t)time_q8(p->noise_t);
    v[F_CUTOFF] = 0;
    v[F_RES] = p->res;
    v[F_FMODE] = (int16_t)(p->fmode << 1);
    v[F_METAL] = p->metal;
    v[F_DRIVE] = p->drive;
    v[F_SPACING] = (int16_t)time_q8(p->spacing * 10u);

    if (oct < -3) oct = -3;
    if (oct > 3) oct = 3;
    if (p->flags & FL_CLOSED) s_choke[s->track]++;
    s->b.valid = 0;
    s->b.ratio[0] = 0;
    for (int i = 0; i < NF; i++) s->v[i] = v[i];
    s->shift = (int16_t)(oct * ST(12));
    s->base_inc = p->hz * 97391u;    /* Hz -> Q32 turns per sample */
    s->cut_inc = p->cut * 97391u;
    s->amp = opz_mul_q31(opz_mul_q31(opz_velocity_q31(velocity), s->track_gain), OUT_GAIN);
    s->gains.started = 0;
    for (int i = 0; i < 6; i++) s->ph[i] = 0;
    if (p->flags & FL_CLICK) s->ph[0] = 0x40000000u;
    s->inc = 0;
    s->penv = OPZ_ONE;
    s->tenv = (p->flags & FL_METAL) ? 0 : OPZ_ONE;
    s->nenv = OPZ_ONE;
    s->svf.low = 0;
    s->svf.band = 0;
    s->bursts = p->model == CLAP ? BURSTS : 0;
    s->burst_pos = 0;
    s->choke = s_choke[s->track];
    s->ending = 0;
    s->ahd = ahd;
    s->pos = 0;
    s->flags = p->flags;
    s->model = p->model;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/*
 * Scratch for one render call: the voice's mono signal at half scale (src: the metal squares) over the block. Shared
 * by every voice, which is safe because the OS renders voices one after the other and every call writes what it reads.
 */
static fract32 s_buf[OPZ_BLOCK_FRAMES], s_src[OPZ_BLOCK_FRAMES];

static void clear_buf(void)
{
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) s_buf[j] = 0;
}

/* The tone: one or (duo) two sines from the host's table, the pitch ramping by di per sample, times the envelope
 * ramp, into s_buf. */
static inline void tone_block(uint32_t *ph, uint32_t inc, int32_t di, uint32_t inc2, int32_t di2, int32_t a1,
                              int32_t a2, fract32 env, fract32 denv, int duo)
{
    const fract32 *sn = s_cb->g_sine;
    uint32_t p0 = ph[0], p1 = ph[1];
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        fract32 t = mul16(sn[p0 >> 19] >> 16, a1);
        if (duo) {
            t = opz_add_q31(t, mul16(sn[p1 >> 19] >> 16, a2));
            p1 += inc2;
            inc2 += (uint32_t)di2;
        }
        s_buf[j] = mul16(t >> 16, env >> 16) >> 1;
        env += denv;
        p0 += inc;
        inc += (uint32_t)di;
    }
    ph[0] = p0;
    ph[1] = p1;
}

__attribute__((noinline)) static void tone_one(uint32_t *ph, uint32_t inc, int32_t di, int32_t a1, fract32 env,
                                               fract32 denv)
{
    tone_block(ph, inc, di, 0, 0, a1, 0, env, denv, 0);
}

__attribute__((noinline)) static void tone_two(uint32_t *ph, uint32_t inc, int32_t di, uint32_t inc2, int32_t di2,
                                               int32_t a1, int32_t a2, fract32 env, fract32 denv)
{
    tone_block(ph, inc, di, inc2, di2, a1, a2, env, denv, 1);
}

/* Two square oscillators at +-amp over the block, written into (first) or added to s_src. */
static inline void squares(uint32_t *ph, uint32_t ia, uint32_t ib, int32_t amp, int first)
{
    uint32_t a = ph[0], b = ph[1];
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        a += ia;
        b += ib;
        int32_t v = (amp ^ ((int32_t)a >> 31)) + (amp ^ ((int32_t)b >> 31));
        s_src[j] = (first ? 0 : s_src[j]) + v;
    }
    ph[0] = a;
    ph[1] = b;
}

__attribute__((noinline)) static void squares_set(uint32_t *ph, uint32_t ia, uint32_t ib, int32_t amp)
{
    squares(ph, ia, ib, amp, 1);
}

__attribute__((noinline)) static void squares_add(uint32_t *ph, uint32_t ia, uint32_t ib, int32_t amp)
{
    squares(ph, ia, ib, amp, 0);
}

/*
 * White noise (with `metal`: added to the squares in s_src, already scaled by their share) through the state-variable
 * filter (Chamberlin, 2x oversampled as opz_svf), low-pass or high-pass blended with band-pass, times the envelope
 * ramp, into s_buf: written with `metal`, else added to the tone. The filter's state stays 32-bit; coefficients and
 * signal go through 16-bit multiplies. The source level comes back from the weights by a shift: 4x, or 16x for the
 * thin high-passed metal.
 */
static inline void noise_block(const Block *b, OpzSvf *svf, uint32_t *seed_p, fract32 env, fract32 denv, int metal)
{
    fract32 low = svf->low, band = svf->band;
    uint32_t seed = *seed_p;
    int32_t f = b->f, d = b->d, wa = b->wa, wb = b->wb, xw = b->xw, hp = -(int32_t)b->hp;
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        seed = seed * 1664525u + 1013904223u;
        fract32 x = metal ? opz_add_q31(s_src[j], mul16((int32_t)seed >> 17, xw)) : (fract32)seed >> 1;
        int32_t b16 = band >> 16;
        low = opz_add_q31(low, mul16(f, b16));
        fract32 high = opz_sub_q31(opz_sub_q31(x, low), mul16(d, b16));
        band = opz_add_q31(band, mul16(f, high >> 16));
        b16 = band >> 16;
        low = opz_add_q31(low, mul16(f, b16));
        high = opz_sub_q31(opz_sub_q31(x, low), mul16(d, b16));
        band = opz_add_q31(band, mul16(f, high >> 16));
        fract32 sel = low ^ ((low ^ high) & hp);   /* low-pass, or high-pass */
        fract32 y = opz_add_q31(mul16(sel >> 16, wa), mul16(band >> 16, wb));
        y = mul16(opz_shl_q31(y, metal ? 4 : 2) >> 16, env >> 17);   /* at half scale */
        s_buf[j] = metal ? y : s_buf[j] + y;
        env += denv;
    }
    svf->low = low;
    svf->band = band;
    *seed_p = seed;
}

__attribute__((noinline)) static void noise_tone(const Block *b, OpzSvf *svf, uint32_t *seed, fract32 env,
                                                 fract32 denv)
{
    noise_block(b, svf, seed, env, denv, 0);
}

__attribute__((noinline)) static void noise_metal(const Block *b, OpzSvf *svf, uint32_t *seed, fract32 env,
                                                  fract32 denv)
{
    noise_block(b, svf, seed, env, denv, 1);
}

/* s_buf through the drive (gain, then the soft clip 1.5 x - 0.5 x^3), times the output gain ramping from gl to gl + 64
 * dgl (and gr), ADDED into out. */
__attribute__((noinline)) static void out_block(fract32 *out, int32_t g, fract32 gl, fract32 dgl, fract32 gr,
                                                fract32 dgr)
{
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        int32_t x = opz_shl_q31(mul16(s_buf[j] >> 16, g), 3) >> 16;
        int32_t x3 = mul16(mul16(x, x) >> 16, x) >> 16;
        int32_t y = (x + (x >> 1) - (x3 >> 1)) >> 1;   /* the soft clip, halved: x in -1..1 gives -0.5..0.5 */
        out[2 * j] = opz_add_q31(out[2 * j], mul16(y, gl >> 16));   /* ADD into the interleaved stereo buffer */
        out[2 * j + 1] = opz_add_q31(out[2 * j + 1], mul16(y, gr >> 16));
        gl += dgl;
        gr += dgr;
    }
}

void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    (void)pitchSlope;
    State *s = state;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
    uint32_t m = s->model < MODELS ? s->model : KICK;
    Block *b = &s->b;
    uint32_t p1 = params[OPZ_P_P1], p2 = params[OPZ_P_P2];
    if (!b->valid || b->key[0] != p1 || b->key[1] != p2 || b->key[2] != pitch) derive(s, m, p1, p2, pitch);

    /* clap: the next burst restarts the noise; the last one leaves the tail */
    if (s->bursts && s->pos - s->burst_pos >= b->spacing) {
        s->nenv = OPZ_ONE;
        s->bursts--;
        s->burst_pos = s->pos;
    }
    if (!s->ending) {
        if ((s->flags & FL_OPEN) && s->choke != s_choke[s->track & 15u]) end_soon(s, CHOKE_FRAMES);
        else if (s->tenv < QUIET && s->nenv < QUIET && !s->bursts) end_soon(s, OPZ_BLOCK_FRAMES);
    }
    s_cb->updateParametersAHD(env, s->pos, s->ahd.attack_end, s->ahd.hold_end, s->ahd.decay_end, s->ahd.coef,
                              s->ahd.shape);
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;

    /* the envelopes fall exponentially per block, linearly inside it */
    fract32 tenv = s->tenv, tend = opz_mul_q31(tenv, b->tc);
    fract32 nenv = s->nenv, nend = opz_mul_q31(nenv, s->bursts ? b->bc : b->nc);
    int metal = s->flags & FL_METAL;

    /* 1. the tone, its pitch swept down from sw semitones (exponential per block, a linear ramp inside it) */
    if (!metal) {
        fract32 pe = opz_mul_q31(s->penv, b->pc);
        int32_t up = (b->sw * (pe >> 16)) >> 15;
        uint32_t inc1 = up ? shift_inc(b->inc[0], up, OPZ_DRUM_UNITY_PITCH << 6, INC_MAX) : b->inc[0];
        uint32_t inc0 = s->inc ? s->inc : shift_inc(b->inc[0], (b->sw * (s->penv >> 16)) >> 15,
                                                    OPZ_DRUM_UNITY_PITCH << 6, INC_MAX);
        s->penv = pe;
        s->inc = inc1;
        if (b->a1 && tenv) {
            if (b->a2) {
                uint32_t i2 = opz_mul_u32_shr16_sat(inc0, b->r16), i21 = opz_mul_u32_shr16_sat(inc1, b->r16);
                if (i2 > INC_MAX) i2 = INC_MAX;
                if (i21 > INC_MAX) i21 = INC_MAX;
                tone_two(s->ph, inc0, (int32_t)(inc1 - inc0) >> 6, i2, (int32_t)(i21 - i2) >> 6, b->a1, b->a2, tenv,
                         (tend - tenv) >> 6);
            } else {
                tone_one(s->ph, inc0, (int32_t)(inc1 - inc0) >> 6, b->a1, tenv, (tend - tenv) >> 6);
            }
        } else {
            clear_buf();
        }
    }

    /* 2. the filtered source: noise added to the tone, or the metal squares blended with noise */
    if ((b->wa || b->wb) && nenv) {
        if (metal) {
            squares_set(&s->ph[0], b->inc[0], b->inc[1], b->amp);
            if (!(s->flags & FL_DUO)) {
                squares_add(&s->ph[2], b->inc[2], b->inc[3], b->amp);
                squares_add(&s->ph[4], b->inc[4], b->inc[5], b->amp);
            }
            noise_metal(b, &s->svf, &s->seed, nenv, (nend - nenv) >> 6);
        } else {
            noise_tone(b, &s->svf, &s->seed, nenv, (nend - nenv) >> 6);
        }
    } else if (metal) {
        clear_buf();
    }
    s->tenv = tend;
    s->nenv = nend;

    /* 3. drive, the drum envelope, level, pan and velocity (no key tracking on drum tracks), ADDED into out. The
     * envelope keeps its exact per-sample step: coef x level + step, with coef 1.0 but in the host's fade before it
     * reuses the voice; the output gain ramps linearly between the block's ends. */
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
    fract32 l0 = opz_mul_q31(level, gl) << 1, r0 = opz_mul_q31(level, gr) << 1;   /* x 2: s_buf is at half scale */
    fract32 l1 = opz_mul_q31(end, gl1) << 1, r1 = opz_mul_q31(end, gr1) << 1;
    out_block(out, b->g, l0, (l1 - l0) >> 6, r0, (r1 - r0) >> 6);
    OPZ_ADSR_LEVEL(env) = end;
    s->gains.l = gl1;
    s->gains.r = gr1;
    s->pos += OPZ_BLOCK_FRAMES;
}

OPZ_EXPORTS_INSTRUMENT();
