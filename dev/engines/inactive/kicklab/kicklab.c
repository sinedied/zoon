/*
 * kicklab — a 24-key kick kit for the OP-Z's drum tracks: every key is its own kick (808s, techno, FM, hard and
 * lo-fi), P1 pitches it as TE's drum sampler does and P2 moves it along its family's path from clean to punchy,
 * driven and destroyed. Approach A next to thump (one tuned kick synth): the same voice, laid out as a kit, for many
 * different kicks on one track (thump: one kick played as a bass line).
 *
 *   keys       a 24-key kit (the kit table); each octave press moves it 12 semitones
 *   P1         pitch in whole semitones as TE's drum sampler reads it: -32 (0) .. -1 (123), 0 (124..132, a centre
 *              detent), +1 (133) .. +31 (255)
 *   P2         the key's family path: clean (0), punchy (85: the kit as voiced), driven (170), destroyed (255). The
 *              knobs act on every key of the track at once, so each key follows its own family's path
 *   attack, decay, sustain, release: the OP-Z's drum envelope as zoon maps it (opz_env.h: attack 0-100 ms, decay
 *              20 ms-2 s, a hold up to 0.5 s, the fall's curve), with the key's own exponential under it
 *   velocity   level, the transient's level and the drive (neutral at 100)
 *   level, pan applied here (opz_voice_gains, the level tweak); the output capped 2 dB over the clean body's peak:
 *              about -11 dBFS at level 200, velocity 100, -7 dBFS at most
 *   filter, resonance, sends, LFO: the OS's
 *
 * The voice is thump's: a sine body with a two-stage exponential pitch sweep, optionally phase-modulated; a tick and
 * a filtered noise burst; a soft clip with an offset blended with a sine folder, a hard clip, a crusher, a tone
 * one-pole and the clean body in parallel; each stage its own small loop, run only when it does something. The sound
 * is data in plug.json's tables (dev/sdk/README.md § Tables): "kit", one kick per key, and "zones", each family's P2
 * path (waypoints at 0, 85, 170 and 255, linear between). Every hit is the same sample for sample.
 *
 * CPU, measured on version 1's code: per voice 66 cycles per sample clean (P2 0), 110 punchy to driven, 120
 * destroyed, 115 while P1 or P2 moves; the worst block 185 (a destroyed lo-fi hit's first, with its transient).
 * Within opz cycles' budget (150, 167 sustained, 188 in one block), tight. State: 224 of the 280 bytes per voice.
 *
 * Same ground rules as every engine: integers only, no division in the sample loop, P1 and P2 read every block.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_env.h"
#include "opz_shape.h"
#include "opz_tweak.h"

#define INC_MAX   0x3fffffffu   /* ~11 kHz: the body, the modulator and the sweeps stay below it */
#define FAMILIES  5
#define WAYPOINTS 4

enum { Z_DRIVE, Z_ASYM, Z_FOLD, Z_CLIP, Z_CRUSH, Z_FM, Z_TRANS, Z_TLEN, Z_TONE, Z_CLEAN, Z_GAIN, Z_SWEEP, Z_STIME, NZ };

_Static_assert(OPZ_TABLE_KIT_ROWS == 24, "kit: one row per key");
_Static_assert(OPZ_TABLE_ZONES_ROWS == WAYPOINTS * FAMILIES && OPZ_TABLE_ZONES_COLS == NZ,
               "zones: four waypoints per family");
_Static_assert(OPZ_COL_ZONES_STIME == Z_STIME, "the column enum follows plug.json");

#define ST(n) ((n) * 256)   /* semitones, Q8 */
#define PEAK  20642         /* the output's ceiling, Q15: the clean body's peak (half scale) + 2 dB for transients */

/* What the voice derives from its key, P1, P2 and the tuning: the pitch part (P1, tuning) and P2's (everything else),
 * recomputed only when their inputs move. Levels and mixes Q15, gains Q8 (256 = 1.0). */
typedef struct Block {
    uint32_t k_p1, k_pitch, k_p2;   /* the words each part was derived from */
    uint32_t base;             /* the body's pitch before the sweeps */
    int32_t sw1, sw2;          /* the sweeps, Q8 semitones */
    fract32 c1, c2, ct;        /* per-block decays: punch sweep, boom sweep, transient */
    int16_t click, noise;      /* transient levels */
    int16_t fm_depth;
    int16_t drive_g, mix;      /* gain into the shapers; their share against the signal */
    int16_t bias, bias_out;    /* the soft clip's offset, and what it gives for silence */
    int16_t fold_mix, fold_k;  /* the sine folder's share (against the soft clip) and gain (Q8) */
    int16_t clip_g;            /* 0: off */
    int16_t tone;              /* one-pole coefficient; 0: open */
    int16_t clean, gain;
    int32_t mask;              /* the crusher: the bits kept (-1: all) */
    uint8_t hold, valid;
} Block;

/* The key's numbers, read once per note (thump's Model, from a kit row). */
typedef struct Model {
    uint32_t click_inc;
    uint32_t fm_r16;           /* the modulator's ratio to the body, Q16 */
    fract32 cf;                /* the FM depth's per-block decay */
    int16_t sw1, sw2;          /* semitones */
    int16_t l_t1, l_t2, l_tlen;   /* times as Q8 log2 of samples */
    int16_t click, noise, fm_index, fm_fb, ncoef, level, drive;
    uint8_t nhp, family;
} Model;

typedef struct State {
    OpzAhd ahd;                /* the drum envelope's landmarks for this hit */
    OpzGains gains;            /* level, pan, ramped per block */
    uint32_t pos;              /* frames since the hit */
    uint32_t ph, phm, phc;     /* body, modulator, tick */
    uint32_t inc;              /* the body's pitch at the end of the last block (0: none yet) */
    uint32_t key_inc;          /* the key's pitch, before P1, the octave and the tuning */
    fract32 pe1, pe2, tenv, fenv;   /* punch and boom sweeps, transient, FM depth: 1.0 at the hit */
    fract32 nlp, tlp;          /* noise (Q31 of half scale) and tone (Q30) one-pole states */
    int32_t mprev;             /* the modulator's last output, for its feedback */
    int32_t held;              /* the rate crusher's held sample */
    uint32_t seed;
    fract32 track_gain, amp;
    fract32 c64;               /* the drum envelope's coefficient over a block, coef^64 */
    Model md;
    Block b;
    int16_t shift;             /* the octave press, Q8 semitones */
    int16_t vel_drive;         /* the drive's factor from velocity, Q8 */
    int16_t vel_trans;         /* the transient's factor from velocity, Q8 */
    uint8_t track, held_n;
} State;

_Static_assert(sizeof(State) <= OPZ_VOICE_STATE_BYTES, "the voice state must fit in OPZ_VOICE_STATE_BYTES");

static const ModuleCallbackInterface *s_cb;

static inline int32_t clampi(int32_t x, int32_t lo, int32_t hi) { return x < lo ? lo : x > hi ? hi : x; }

/* log2(n) in Q8, n >= 1. Per note or block. */
static int32_t log2_q8(uint32_t n)
{
    if (n < 1) n = 1;
    if (n > 0x7fffffffu) n = 0x7fffffffu;
    int k = opz_norm32((int32_t)n);                        /* n << k in [2^30, 2^31) */
    int32_t f = (int32_t)(((n << k) - 0x40000000u) >> 14); /* the mantissa's fraction, Q16 */
    int32_t c = (int32_t)(((uint32_t)f * (uint32_t)(65536 - f)) >> 16);
    return ((30 - k) << 8) + ((f + ((c * 22713) >> 16)) >> 8);   /* log2(1 + f) ~ f + 0.3466 f (1 - f) */
}

/* 0.1 ms -> Q8 log2 of samples. */
static int32_t time_q8(int32_t dms) { return log2_q8(((uint32_t)clampi(dms, 1, 50000) * 4516u) >> 10); }

/* Q8 log2 of samples -> samples (2 .. ~256k). */
static uint32_t samples_q8(int32_t l) { return opz_exp2_q16((clampi(l, 256, 4600) - 4096) << 8); }

/* Octaves x 100 (the tables' unit) -> Q8 octaves. */
static int32_t oct_q8(int32_t v) { return (v * 655) >> 8; }

/* A decay's fall over one block, e^(-64 / samples), Q31, for a time constant as Q8 log2 of samples. */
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
    uint32_t r = opz_mul_u32_shr16_sat(inc, opz_mul_u32_shr16(opz_exp2_q16(x), tune6));
    return r > max ? max : r;
}

/* P1 as TE's drum sampler reads it, in semitones: byte 0..123 -> -32..-1 (four bytes each), 124..132 -> 0 (the
 * centre detent), 133..255 -> +1..+31. */
static int32_t p1_semis(uint32_t p1)
{
    int32_t b = (int32_t)((p1 >> 23) & 0xffu);
    if (b > 123) return b < 133 ? 0 : ((b - 133) >> 2) + 1;
    return ((b + 3) >> 2) - 32;
}

/* A byte-scale value 0..255 as Q15. */
static inline int32_t b_q15(int32_t v) { return clampi(v, 0, 255) * 128; }

/* Hz -> a one-pole coefficient, Q15. */
static inline int16_t onepole_q15(int32_t hz) { return (int16_t)(opz_onepole_coef((uint32_t)hz * 97391u) >> 16); }

/* P2: the two waypoints of the key's family around the knob (0, 85, 170, 255), linear between, then everything but
 * the pitch. */
static void derive_p2(State *s, uint32_t p2)
{
    Block *b = &s->b;
    const Model *md = &s->md;
    uint32_t u = (uint32_t)opz_param_u16(p2) * 3u;   /* the zone and the way through it */
    uint32_t zn = u >> 16, row = (md->family < FAMILIES ? md->family : 0) * WAYPOINTS + (zn > 2 ? 2 : zn);
    int32_t f = zn > 2 ? 0xfff : (int32_t)((u >> 4) & 0xfff), z[NZ];
    for (int i = 0; i < NZ; i++) {
        int32_t a = opz_table_at(ZONES, row, i), bb = opz_table_at(ZONES, row + 1, i);
        z[i] = a + (((bb - a) * f) >> 12);
    }

    /* the sweeps */
    int32_t st = oct_q8(clampi(z[Z_STIME], -400, 400));
    b->sw1 = ST(clampi(md->sw1 + z[Z_SWEEP], 0, 72));
    b->sw2 = ST(md->sw2);
    b->c1 = decay64(md->l_t1 + st);
    b->c2 = decay64(md->l_t2 + st);

    /* the transient: the key's levels x the zone's % x velocity (255 at 100 % is 1.0), and FM */
    int32_t pct = clampi(z[Z_TRANS], 0, 400) * 1311;   /* x 2^17 / 100 */
    b->click = (int16_t)clampi((((md->click * pct) >> 17) * 128 * s->vel_trans) >> 8, 0, 32767);
    b->noise = (int16_t)clampi((((md->noise * pct) >> 17) * 128 * s->vel_trans) >> 8, 0, 32767);
    b->ct = decay64(md->l_tlen + oct_q8(clampi(z[Z_TLEN], -200, 400)));
    b->fm_depth = (int16_t)b_q15(md->fm_index + z[Z_FM]);

    /* the chain */
    int32_t drive = clampi(((clampi(z[Z_DRIVE], 0, 255) + md->drive) * s->vel_drive) >> 8, 0, 255);
    b->drive_g = (int16_t)(opz_exp2_q16(drive * 1285) >> 8);       /* 2^(drive / 51), Q8: x1 .. x32 */
    int32_t fold = clampi(z[Z_FOLD], 0, 255);
    b->fold_mix = (int16_t)clampi(fold * 512, 0, 32767);            /* full from 64 */
    b->fold_k = (int16_t)(256 + fold * 8);                           /* x1 .. x9 */
    int32_t dmix = clampi(drive * 1024, 0, 32767);                   /* full from 32 */
    b->mix = (int16_t)(dmix > b->fold_mix ? dmix : b->fold_mix);
    b->bias = (int16_t)(clampi(z[Z_ASYM], 0, 255) * 40);             /* up to 0.31 */
    b->bias_out = (int16_t)opz_soft15(b->bias);
    int32_t clip = clampi(z[Z_CLIP], 0, 255);
    b->clip_g = (int16_t)(clip ? 256 + clip * 16 : 0);              /* x1 .. x17 into the hard clip */
    int32_t crush = clampi(z[Z_CRUSH], 0, 255);
    b->mask = ~((1 << ((crush * 12) >> 8)) - 1);                     /* up to 12 bits dropped */
    b->hold = (uint8_t)(crush > 128 ? 1 + ((crush - 128) >> 4) : 1); /* then 1 .. 8 samples held */
    int32_t tone = clampi(z[Z_TONE], 200, 20000);
    b->tone = tone >= 16000 ? 0 : onepole_q15(tone);
    b->clean = (int16_t)b_q15(z[Z_CLEAN]);
    b->gain = (int16_t)((clampi(z[Z_GAIN], 10, 200) * md->level * 1678) >> 16);   /* % x % -> Q8 */
    b->k_p2 = p2;
}

/* Whatever moved since the last block (everything when the block isn't valid). onNoteOn does it all ahead of the
 * first block; render then only follows the knobs. */
static void derive(State *s, uint32_t p1, uint32_t p2, uint32_t pitch)
{
    Block *b = &s->b;
    int fresh = !b->valid;
    if (fresh || b->k_p1 != p1 || b->k_pitch != pitch) {
        uint32_t tune6 = (pitch > 4 * OPZ_DRUM_UNITY_PITCH ? 4 * OPZ_DRUM_UNITY_PITCH : pitch) << 6;
        b->base = shift_inc(s->key_inc, ST(p1_semis(p1)) + s->shift, tune6, INC_MAX);
        b->k_p1 = p1;
        b->k_pitch = pitch;
    }
    if (fresh || b->k_p2 != p2) derive_p2(s, p2);
    b->valid = 1;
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
    s->seed = 0x2545f491u;
    s->track_gain = opz_track_gain(track);
    s->track = (uint8_t)(track & 15u);
}

/* The level tweak (%) as a Q31 gain. A constant on the OP-Z. */
static fract32 level_gain(void)
{
    return (fract32)((uint32_t)clampi(opz_tweak(OPZ_TWEAK_LEVEL), 0, 100) * 21474836u);
}

/* e^(-64 / tau) from a per-sample coefficient: coef^64, six squarings. Per note. */
static fract32 pow64(fract32 c)
{
    for (int i = 0; i < 6; i++) c = opz_mul_q31(c, c);
    return c;
}

/* The key's numbers for a note. */
static void read_key(Model *md, uint32_t k)
{
    md->family = (uint8_t)clampi(opz_table(KIT, k, FAMILY), 0, FAMILIES - 1);
    md->sw1 = (int16_t)clampi(opz_table(KIT, k, SWEEP1), 0, 72);
    md->sw2 = (int16_t)clampi(opz_table(KIT, k, SWEEP2), 0, 48);
    md->l_t1 = (int16_t)time_q8(opz_table(KIT, k, T1));
    md->l_t2 = (int16_t)time_q8(opz_table(KIT, k, T2));
    md->l_tlen = (int16_t)time_q8(opz_table(KIT, k, TLEN));
    md->fm_r16 = (uint32_t)clampi(opz_table(KIT, k, FM_RATIO), 25, 800) * 41943u >> 6;   /* / 100, Q16 */
    md->fm_index = (int16_t)clampi(opz_table(KIT, k, FM_INDEX), 0, 255);
    md->fm_fb = (int16_t)b_q15(opz_table(KIT, k, FM_FB));
    md->cf = decay64(time_q8(opz_table(KIT, k, FM_T)));
    md->click = (int16_t)clampi(opz_table(KIT, k, CLICK), 0, 255);
    md->noise = (int16_t)clampi(opz_table(KIT, k, NOISE), 0, 255);
    md->click_inc = (uint32_t)clampi(opz_table(KIT, k, CLICK_HZ), 100, 8000) * 97391u;
    md->ncoef = onepole_q15(clampi(opz_table(KIT, k, NCUT), 100, 16000));
    md->nhp = (uint8_t)(opz_table(KIT, k, NHP) != 0);
    md->drive = (int16_t)clampi(opz_table(KIT, k, DRIVE), 0, 255);
    md->level = (int16_t)clampi(opz_table(KIT, k, LEVEL), 10, 200);
}

/* A hit: the key picks its row of the kit, the octave shifts it. Compute into locals, store last: render() can run
 * before this returns, and it clamps what it indexes with. */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    State *s = state;
    int rel = (note < -480 ? -480 : note > 480 ? 480 : note) - OPZ_DRUM_FIRST_KEY, oct = 0;
    while (rel < 0) { rel += 24; oct--; }
    while (rel >= 24) { rel -= 24; oct++; }
    oct = clampi(oct, -3, 3);

    /* the drum envelope from the green page, the key's exponential under its fall */
    OpzAhd ahd;
    opz_ahd_layout(&ahd, params);
    int32_t curve = clampi(opz_table(KIT, rel, CURVE), -100, 100);
    if (curve < 0) ahd.coef = opz_decay_coef(samples_q8(log2_q8(ahd.decay_end - ahd.hold_end) + ((curve * 2621) >> 8)));
    int32_t v = velocity > 127 ? 127 : velocity;
    int32_t vd = 256 + (((v - 100) * clampi(opz_tweak(OPZ_TWEAK_VEL_DRIVE), 0, 200) * 13) >> 8);   /* x 256 / 5000 */

    s->b.valid = 0;
    read_key(&s->md, (uint32_t)rel);
    s->key_inc = (uint32_t)clampi(opz_table(KIT, rel, HZ), 20, 200) * 97391u;   /* Hz -> Q32 turns per sample */
    s->shift = (int16_t)(oct * ST(12));
    s->vel_drive = (int16_t)clampi(vd, 0, 1024);
    s->vel_trans = (int16_t)((v * 655) >> 8);   /* v / 100, Q8 */
    s->amp = opz_mul_q31(opz_mul_q31(opz_velocity_q31(velocity), s->track_gain), level_gain());
    s->gains.started = 0;
    s->ph = (uint32_t)clampi(opz_table(KIT, rel, START), 0, 90) * 11930465u;   /* degrees -> Q32 turns */
    s->phm = 0;
    s->phc = 0;
    s->inc = 0;
    s->pe1 = OPZ_ONE;
    s->pe2 = OPZ_ONE;
    s->tenv = OPZ_ONE;
    s->fenv = OPZ_ONE;
    s->nlp = 0;
    s->tlp = 0;
    s->mprev = 0;
    s->held = 0;
    s->held_n = 0;
    s->seed = 0x2545f491u + 7919u * (uint32_t)rel;   /* the same noise at every hit of a key (never 0: xorshift) */
    s->c64 = pow64(ahd.coef);
    s->ahd = ahd;
    s->pos = 0;
    /* everything the first block needs, here rather than in the audio interrupt; at standard tuning (render follows
     * the real pitch). A render that runs before this ends finds the block invalid and derives it itself. */
    derive(s, params[OPZ_P_P1], params[OPZ_P_P2], OPZ_DRUM_UNITY_PITCH);
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/*
 * The block, stage by stage through two scratch buffers (Q15 in int32): the body (s_body, half scale, kept for the
 * clean mix) and the signal through the chain (s_mix). Each stage is its own small loop, run only when it does
 * something, so its values stay in registers. Shared by every voice: the OS renders voices one after the other and
 * every call writes what it reads.
 */
static int32_t s_body[OPZ_BLOCK_FRAMES], s_mix[OPZ_BLOCK_FRAMES];

/* The body: a sine at a pitch ramping by di per sample. */
__attribute__((noinline)) static void body_sine(State *s, uint32_t inc, int32_t di)
{
    const fract32 *sn = s_cb->g_sine;
    uint32_t ph = s->ph;
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        s_body[j] = sn[ph >> 19] >> 17;
        ph += inc;
        inc += (uint32_t)di;
    }
    s->ph = ph;
}

/* The body phase-modulated by a second sine at fm_r16 times its pitch, depth d ramping by dd (1.0: one turn), fed
 * back by fm_fb. */
__attribute__((noinline)) static void body_fm(State *s, uint32_t inc, int32_t di, fract32 d, fract32 dd)
{
    const fract32 *sn = s_cb->g_sine;
    uint32_t ph = s->ph, phm = s->phm;
    uint32_t incm = opz_mul_u32_shr16_sat(inc, s->md.fm_r16);
    int32_t dim = (int32_t)(opz_mul_u32_shr16_sat(inc + ((uint32_t)di << 6), s->md.fm_r16) - incm) >> 6;
    int32_t mprev = s->mprev, fb = s->md.fm_fb;
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        int32_t ms = sn[(phm + (uint32_t)opz_mul16(mprev, fb)) >> 19] >> 16;
        s_body[j] = sn[(ph + ((uint32_t)opz_mul16(ms, d >> 16) << 1)) >> 19] >> 17;
        mprev = ms;
        ph += inc;
        inc += (uint32_t)di;
        phm += incm;
        incm += (uint32_t)dim;
        d += dd;
    }
    s->ph = ph;
    s->phm = phm;
    s->mprev = mprev;
}

/* The transient into s_mix: the body plus the tick (a sine) and the noise burst (xorshift, one-pole low-passed, or
 * with hp what the low-pass leaves: high-passed), their levels ramping (Q31) by per-sample steps. */
__attribute__((always_inline)) static inline void transient_block(State *s, fract32 ca, fract32 dca, fract32 na,
                                                                 fract32 dna, int hp)
{
    const fract32 *sn = s_cb->g_sine;
    uint32_t phc = s->phc, ci = s->md.click_inc, seed = s->seed;
    fract32 nlp = s->nlp;
    int32_t nc = s->md.ncoef;
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        int32_t n = (int32_t)seed >> 17;                              /* half scale */
        nlp += opz_mul16(nc, n - (nlp >> 16));
        int32_t sel = hp ? n - (nlp >> 16) : nlp >> 16;
        int32_t t = (opz_mul16(sn[phc >> 19] >> 17, ca >> 16) >> 16) + (opz_mul16(sel, na >> 16) >> 15);
        s_mix[j] = opz_clamp15(s_body[j] + t);   /* the tick half scale at level 1.0, the noise x 2 for its filter */
        phc += ci;
        ca += dca;
        na += dna;
    }
    s->phc = phc;
    s->seed = seed;
    s->nlp = nlp;
}

__attribute__((noinline)) static void transient_lp(State *s, fract32 ca, fract32 dca, fract32 na, fract32 dna)
{
    transient_block(s, ca, dca, na, dna, 0);
}

__attribute__((noinline)) static void transient_hp(State *s, fract32 ca, fract32 dca, fract32 na, fract32 dna)
{
    transient_block(s, ca, dca, na, dna, 1);
}

/* Drive: gain into the soft clip (with the offset for even harmonics), mixed against the signal. src -> s_mix. */
__attribute__((noinline)) static void drive(const int32_t *src, int32_t g, int32_t bias, int32_t bo, int32_t mix)
{
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        int32_t x = src[j];
        int32_t y = opz_soft15((opz_mul16(x, g) >> 9) + bias) - bo;
        s_mix[j] = x + (opz_mul16((y >> 1) - (x >> 1), mix) >> 15);
    }
}

/* The same blended with the sine folder (its own gain k: on the driven signal it would only fold noise); with
 * destroy, the hard clip and the crusher's mask in the same pass (the destroyed end, without a held rate). */
__attribute__((always_inline)) static inline void fold_block(const int32_t *src, const Block *b, int destroy)
{
    const fract32 *sn = s_cb->g_sine;
    int32_t g = b->drive_g, bias = b->bias, bo = b->bias_out, mix = b->mix, fk = b->fold_k, fm = b->fold_mix;
    int32_t cg = b->clip_g ? b->clip_g : 256, mask = b->mask;
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        int32_t x = src[j];
        int32_t y = opz_soft15((opz_mul16(x, g) >> 9) + bias) - bo;
        int32_t fy = sn[opz_fold_phase(x, fk) >> 19] >> 16;
        y += opz_mul16((fy >> 1) - (y >> 1), fm) >> 15;
        x += opz_mul16((y >> 1) - (x >> 1), mix) >> 15;
        if (destroy) x = opz_clamp15(opz_mul16(x, cg) >> 9) & mask;
        s_mix[j] = x;
    }
}

__attribute__((noinline)) static void drive_fold(const int32_t *src, const Block *b) { fold_block(src, b, 0); }

__attribute__((noinline)) static void drive_fold_destroy(const int32_t *src, const Block *b) { fold_block(src, b, 1); }

/* Destruction: the hard clip (gain cg, 256: none), the crusher (mask, and each sample held for `hold`). Selects, not
 * branches. src -> s_mix. */
__attribute__((noinline)) static void destroy(State *s, const int32_t *src, int32_t cg, int32_t mask, int32_t hold)
{
    int32_t held = s->held, n = s->held_n;
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        int32_t x = opz_clamp15(opz_mul16(src[j], cg) >> 9) & mask;
        held = n == 0 ? x : held;
        n = n + 1 >= hold ? 0 : n + 1;
        s_mix[j] = held;
    }
    s->held = held;
    s->held_n = (uint8_t)n;
}

/* The tone filter (with tone: one-pole tc) and the clean body in parallel (cl). src -> s_mix. */
__attribute__((always_inline)) static inline void finish_block(State *s, const int32_t *src, int32_t tc, int32_t cl,
                                                              int tone)
{
    fract32 tlp = s->tlp;
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        int32_t x = src[j];
        if (tone) {   /* the state is Q30 (x << 15): the step tc (x - y) / 2 never overflows */
            tlp += opz_mul16(tc, (x >> 1) - (tlp >> 16));
            x = tlp >> 15;
        }
        s_mix[j] = opz_clamp15(x + (opz_mul16(s_body[j], cl) >> 16));
    }
    s->tlp = tlp;
}

__attribute__((noinline)) static void finish_tone(State *s, const int32_t *src, int32_t tc, int32_t cl)
{
    finish_block(s, src, tc, cl, 1);
}

__attribute__((noinline)) static void finish_clean(State *s, const int32_t *src, int32_t cl)
{
    finish_block(s, src, 0, cl, 0);
}

/* The make-up gain under the ceiling, then the output gains (the drum envelope x level, pan, velocity) ramping from
 * gl by dgl (and gr), ADDED into out. */
__attribute__((noinline)) static void output(const int32_t *src, fract32 *out, int32_t gain, fract32 gl, fract32 dgl,
                                             fract32 gr, fract32 dgr)
{
    for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) {
        int32_t x = opz_mul16(src[j], gain) >> 9;
        x = x > PEAK ? PEAK : x < -PEAK ? -PEAK : x;
        out[2 * j] = opz_add_q31(out[2 * j], opz_mul16(x, gl >> 16));   /* ADD into the interleaved stereo buffer */
        out[2 * j + 1] = opz_add_q31(out[2 * j + 1], opz_mul16(x, gr >> 16));
        gl += dgl;
        gr += dgr;
    }
}

void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    (void)pitchSlope;
    State *s = state;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
    Block *b = &s->b;
    derive(s, params[OPZ_P_P1], params[OPZ_P_P2], pitch);

    s_cb->updateParametersAHD(env, s->pos, s->ahd.attack_end, s->ahd.hold_end, s->ahd.decay_end, s->ahd.coef,
                              s->ahd.shape);
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;

    /* 1. the body: the sweeps fall exponentially per block, the pitch ramps linearly inside it */
    fract32 pe1 = opz_mul_q31(s->pe1, b->c1), pe2 = opz_mul_q31(s->pe2, b->c2);
    int32_t up1 = ((b->sw1 * (pe1 >> 16)) >> 15) + ((b->sw2 * (pe2 >> 16)) >> 15);
    uint32_t inc1 = shift_inc(b->base, up1, OPZ_DRUM_UNITY_PITCH << 6, INC_MAX);
    uint32_t inc0 = s->inc;
    if (!inc0) {
        int32_t up0 = ((b->sw1 * (s->pe1 >> 16)) >> 15) + ((b->sw2 * (s->pe2 >> 16)) >> 15);
        inc0 = shift_inc(b->base, up0, OPZ_DRUM_UNITY_PITCH << 6, INC_MAX);
    }
    s->pe1 = pe1;
    s->pe2 = pe2;
    s->inc = inc1;
    int32_t di = (int32_t)(inc1 - inc0) >> 6;
    fract32 fenv = s->fenv, fend = opz_mul_q31(fenv, s->md.cf);
    fract32 d0 = opz_mul16(b->fm_depth, fenv >> 16);
    if (d0 > 0x00200000) {   /* FM until its depth is below 1/1000 of a turn */
        fract32 d1 = opz_mul16(b->fm_depth, fend >> 16);
        body_fm(s, inc0, di, d0, (d1 - d0) >> 6);
    } else {
        body_sine(s, inc0, di);
    }
    s->fenv = fend;

    /* 2. the transient, while it is audible; 3. CHARACTER, the stages that do something */
    const int32_t *src = s_body;
    fract32 tenv = s->tenv, tend = opz_mul_q31(tenv, b->ct);
    fract32 ca = opz_mul16(b->click, tenv >> 16), na = opz_mul16(b->noise, tenv >> 16);
    if ((ca | na) > 0x00200000) {   /* the transient until it is 60 dB down */
        fract32 ca1 = opz_mul16(b->click, tend >> 16), na1 = opz_mul16(b->noise, tend >> 16);
        if (s->md.nhp) transient_hp(s, ca, (ca1 - ca) >> 6, na, (na1 - na) >> 6);
        else transient_lp(s, ca, (ca1 - ca) >> 6, na, (na1 - na) >> 6);
        src = s_mix;
    }
    s->tenv = tend;
    int destroying = b->clip_g || b->mask != -1 || b->hold > 1;
    if (b->fold_mix && destroying && b->hold <= 1) {
        drive_fold_destroy(src, b);
        src = s_mix;
    } else {
        if (b->fold_mix) {
            drive_fold(src, b);
            src = s_mix;
        } else if (b->mix) {
            drive(src, b->drive_g, b->bias, b->bias_out, b->mix);
            src = s_mix;
        }
        if (destroying) {
            destroy(s, src, b->clip_g ? b->clip_g : 256, b->mask, b->hold);
            src = s_mix;
        }
    }
    if (b->tone) {
        finish_tone(s, src, b->tone, b->clean);
        src = s_mix;
    } else if (b->clean) {
        finish_clean(s, src, b->clean);
        src = s_mix;
    }

    /* 4. the drum envelope (coef x level + step per sample: over a block level x coef^64 + 64 step x (1 + coef^64)
     * / 2; the host's own fade before it reuses a voice brings another coef: then step by step), level, pan and
     * velocity (no key tracking on drum tracks), ramping linearly over the block */
    fract32 dl, dr;
    opz_voice_gains(&s->gains, params, s->amp, OPZ_ONE, &dl, &dr);
    fract32 level = OPZ_ADSR_LEVEL(env), coef = OPZ_ADSR_COEF(env), step = OPZ_ADSR_STEP(env), end;
    if (coef == OPZ_ONE) {
        end = opz_add_q31(level, opz_shl_q31(step, 6));
    } else if (coef == s->ahd.coef) {
        end = opz_add_q31(opz_mul_q31(level, s->c64), opz_mul_q31(opz_shl_q31(step, 6), (s->c64 >> 1) + 0x40000000));
    } else {
        end = level;
        for (int j = 0; j < OPZ_BLOCK_FRAMES; j++) end = opz_ahd_tick(end, coef, step);
    }
    if (end < 0) end = 0;
    fract32 gl = s->gains.l, gr = s->gains.r, gl1 = gl + (dl << 6), gr1 = gr + (dr << 6);
    fract32 l0 = opz_mul_q31(level, gl) << 1, r0 = opz_mul_q31(level, gr) << 1;   /* x 2: the body is at half scale */
    fract32 l1 = opz_mul_q31(end, gl1) << 1, r1 = opz_mul_q31(end, gr1) << 1;
    output(src, out, b->gain, l0, (l1 - l0) >> 6, r0, (r1 - r0) >> 6);
    OPZ_ADSR_LEVEL(env) = end;
    s->gains.l = gl1;
    s->gains.r = gr1;
    s->pos += OPZ_BLOCK_FRAMES;
}

OPZ_EXPORTS_INSTRUMENT();
