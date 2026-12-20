/*
 * opz_dsp.h — fixed-point DSP building blocks for OP-Z engines: parameters, pitch, oscillators, filters, noise.
 *
 * Integer only (the Blackfin has no FPU), no libc, header-only. Audio and gains are Q31, phases and pitch words are
 * Q32 turns per sample (the unit of render's pitch), control values Q16 where named. Everything marked "per sample" is
 * 32-bit maths that maps to a few Blackfin instructions; "per block" or "per note" helpers may cost tens to hundreds
 * of cycles. GPL-3.0-or-later licence.
 */
#ifndef OPZ_DSP_H
#define OPZ_DSP_H

#include "opz_engine.h"

#ifdef __cplusplus
extern "C" {
#endif

#define OPZ_ONE 0x7fffffff /* +1.0 in Q31 */

/* ---- parameters ---------------------------------------------------------------------------------------------- */

/* A parameter word (0..0x7fffffff, but mask anyway) as Q31 0..1, or as 0..65535. Per block. */
static inline fract32 opz_param_q31(uint32_t p) { return (fract32)(p & 0x7fffffffu); }
static inline int32_t opz_param_u16(uint32_t p) { return (int32_t)((p & 0x7fffffffu) >> 15); }
/* -1..+1 around the knob's centre (byte 128), Q31: for bipolar P1/P2 (plug flags 0x08/0x10). */
static inline fract32 opz_param_bipolar(uint32_t p) { return opz_shl_q31((fract32)((p & 0x7fffffffu) - 0x40404040u), 1); }

/* Velocity 0..127 as Q31 0..1 (linear, 127 = 0x7fffffff, as TE's engines), and as the amplitude of a voice
 * (OPZ_VOICE_PEAK at 127). Per note. */
static inline fract32 opz_velocity_q31(uint8_t v)
{
    uint32_t c = v > 127 ? 127 : v;
    return (fract32)(c * 0x01020408u + (c >> 4));
}
static inline fract32 opz_velocity_amp(uint8_t v) { return opz_mul_q31(opz_velocity_q31(v), OPZ_VOICE_PEAK); }

/* ---- level, pan and velocity: the engine's job (dev/docs/host.md "Pan and level") ---------------------------- */

/* The OS never applies params[10] (pan) or params[11] (level): every engine does, as TE's do. */

/* TE's balance law: left = min(2(1 - pan), 1), right = min(2 pan, 1) (centre: both 1.0). Effects use it for their
 * wet return (on FX1/FX2 the OS pins pan to centre: only the LFO moves it), instruments for their voice. Per block. */
static inline void opz_balance(uint32_t pan, fract32 *left, fract32 *right)
{
    fract32 p = (fract32)(pan & 0x7fffffffu);
    *left = opz_shl_q31(OPZ_ONE - p, 1);
    *right = opz_shl_q31(p, 1);
}

/* TE's voice gain per track (init's track): bass and arp 0.5, lead 0.375, chord 0.3125, every other track 0.5. */
static inline fract32 opz_track_gain(uint32_t track)
{
    return track == OPZ_TRACK_LEAD ? 0x30000000 : track == OPZ_TRACK_CHORD ? 0x28000000 : 0x40000000;
}

/* TE's key-tracked gain from render's pitch: 0.8 up to C4, then 0.7 at C5, 0.6 at C6, 0.5 at C7, 0.4 at C8, 0.25 at
 * C9 and 0 from C10, between two Cs by the squared fraction of the octave. Per block. */
static inline fract32 opz_key_gain(uint32_t pitch)
{
    static const uint16_t g[] = { 26214, 22938, 19661, 16384, 13107, 8192, 0 };
    const uint32_t c4 = 0x184cbb0u;
    if (pitch < c4) return (fract32)g[0] << 16;
    if (pitch >= (c4 << 6)) return 0;
    /* Normalise to bit 30, then shift once more if still below C10. The shift count gives the octave. */
    int k = opz_norm32((int32_t)pitch);
    uint32_t n = pitch << k;
    int under = n < (c4 << 6);
    int o = 6 - k - under;
    uint32_t f16 = ((((n << under) - (c4 << 6)) >> 15) * 2697u) >> 11;   /* 0..65535 */
    uint32_t sq = (f16 * f16) >> 16;
    int32_t a = g[o], b = g[o + 1];
    return (fract32)(a + (((b - a) * (int32_t)sq) >> 16)) << 16;
}

/* A voice's output gains, ramped as TE's: a quarter of the way to the target per block, set at once on a voice's first
 * block. Keep one in the voice's state; clear it (started = 0) in onNoteOn. */
typedef struct OpzGains {
    fract32 l, r;
    uint8_t started;
} OpzGains;

/* Per block: the targets level x amp x key, balanced by pan, and the per-sample steps (add dl/dr to l/r after each
 * frame, store l/r back at the end). amp = opz_mul_q31(opz_velocity_q31(velocity), opz_track_gain(track)) from
 * onNoteOn; key = opz_key_gain(pitch) on synth tracks, OPZ_ONE on drum tracks. */
static inline void opz_voice_gains(OpzGains *g, const uint32_t *params, fract32 amp, fract32 key, fract32 *dl,
                                   fract32 *dr)
{
    fract32 a = opz_mul_q31(opz_mul_q31(opz_param_q31(params[OPZ_P_LEVEL]), amp), key), bl, br;
    opz_balance(params[OPZ_P_PAN], &bl, &br);
    fract32 tl = opz_mul_q31(a, bl), tr = opz_mul_q31(a, br);
    if (!g->started) {
        g->l = tl;
        g->r = tr;
        g->started = 1;
    }
    *dl = opz_sub_q31(tl, g->l) >> 8;
    *dr = opz_sub_q31(tr, g->r) >> 8;
}

/* ---- arithmetic without libgcc -------------------------------------------------------------------------------- */

#if defined(__bfin__)
/* A1 holds the high product. A0 keeps both cross products and the carry from the low product in 40 bits. */
#define OPZ_MUL_U32_PARTS_                              \
    "A1 = %2.H * %3.H, A0 = %2.L * %3.L (FU);\n\t"    \
    "A0 = A0 >> 16;\n\t"                               \
    "A0 += %2.H * %3.L (FU);\n\t"                      \
    "A0 += %2.L * %3.H (FU);\n\t"
#endif

/* (a * b) >> 16 of two unsigned words, truncated to 32 bits, from four 16 x 16 products (no 64-bit maths). */
static inline uint32_t opz_mul_u32_shr16(uint32_t a, uint32_t b)
{
#if defined(__bfin__)
    /* Let GCC fold away partial products when a high half is known. */
    if (!__builtin_constant_p(a >> 16) && !__builtin_constant_p(b >> 16)) {
        uint32_t hi, lo;
        __asm__(OPZ_MUL_U32_PARTS_
                "%0 = A1.w;\n\t"
                "%1 = A0.w;"
                : "=d"(hi), "=d"(lo) : "d"(a), "d"(b) : "A0", "A1", "ASTAT");
        return (hi << 16) + lo;
    }
#endif
    uint32_t al = a & 0xffff, ah = a >> 16, bl = b & 0xffff, bh = b >> 16;
    return (opz_mul_u16(ah, bh) << 16) + opz_mul_u16(ah, bl) + opz_mul_u16(al, bh) + (opz_mul_u16(al, bl) >> 16);
}

/* min((a * b) >> 16, 0x7fffffff) of two unsigned words. */
static inline uint32_t opz_mul_u32_shr16_sat(uint32_t a, uint32_t b)
{
#if defined(__bfin__)
    /* Both terms are nonnegative, so saturate before narrowing, then again on the shift and sum. */
    uint32_t hi, lo;
    __asm__(OPZ_MUL_U32_PARTS_
            "A1 = A1 (S), A0 = A0 (S);\n\t"
            "%0 = A1.w;\n\t"
            "%1 = A0.w;"
            : "=d"(hi), "=d"(lo) : "d"(a), "d"(b) : "A0", "A1", "ASTAT");
    return opz_add_q31((int32_t)lo, opz_shl_q31((int32_t)hi, 16));
#else
    uint32_t ah = a >> 16, bh = b >> 16;
    uint32_t hh = opz_mul_u16(ah, bh);
    if (hh >= 0x8000) return 0x7fffffffu;
    /* Now ah + bh <= 65535 (if both are nonzero, at most hh + 1), so the cross terms and carry fit. */
    uint32_t t = opz_mul_u16(ah, b) + opz_mul_u16(a, bh) + (opz_mul_u16(a, b) >> 16);
    return t > 0x7fffffffu - (hh << 16) ? 0x7fffffffu : (hh << 16) + t;
#endif
}

#undef OPZ_MUL_U32_PARTS_

/* 2^31 / (2 m) for m in [2^30, 2^31) (a Q31 value in [0.5, 1)): a linear first guess and three Newton steps, no
 * division. Within 2 LSB. Per block. */
static inline fract32 opz_recip_q31(int32_t m)
{
    fract32 h = 884257973 + (OPZ_ONE - opz_mul_q31(2021161080, m)); /* 24/17 - 32/17 m/2 */
    for (int i = 0; i < 3; i++) {
        int32_t e = (int32_t)(0x80000000u - ((uint32_t)opz_mul_q31(m, h) << 1)); /* 1 - 2 m h */
        h = opz_add_q31(h, opz_mul_q31(h, e));
    }
    return h;
}

/* 2^31 / n for n >= 1, without a division (opz_recip_q31). Per block. */
static inline uint32_t opz_div_one_by(uint32_t n)
{
    if (n <= 1) return 0x7fffffffu;
    if (n > 0x7fffffffu) return 0;
    int k = opz_norm32((int32_t)n);                     /* n << k in [2^30, 2^31) */
    return (uint32_t)opz_recip_q31((int32_t)(n << k)) >> (30 - k);
}

/* 2^(x / 65536) in Q16 for x in about [-15, 14] octaves: cubic on the fraction, error ~0.01 %. Per block. */
static inline uint32_t opz_exp2_q16(int32_t x)
{
    int32_t i = x >> 16;
    uint32_t f = (uint32_t)x & 0xffff;
    uint32_t p = 5125;
    p = (opz_mul_u16(p, f) >> 16) + 14824;
    p = (opz_mul_u16(p, f) >> 16) + 45586;
    p = (opz_mul_u16(p, f) >> 16) | 65536u;   /* set the integer bit in one instruction */
    if (i >= 15) return 0xffffffffu;
    return i >= 0 ? p << i : (i > -32 ? p >> -i : 0);
}

/* ---- pitch --------------------------------------------------------------------------------------------------- */

/* MIDI note -> Q32 phase increment at 44.1 kHz (A4 = 69 = 440 Hz), as the OS computes render's pitch. Per note. */
static inline uint32_t opz_note_inc(int note)
{
    if (note < 0) note = 0;
    if (note > 127) note = 127;
    uint32_t hz_q16 = 440u * opz_exp2_q16((note - 69) * 5461);   /* 5461 = 65536 / 12 */
    return opz_mul_u32_shr16(hz_q16, 97391);                       /* 2^32 / 44100 = 97391.5 */
}

/* inc transposed by semitones (Q16, e.g. 7 << 16 for a fifth), saturated below 2^31 (Nyquist). Per block. */
static inline uint32_t opz_transpose(uint32_t inc, int32_t semitones_q16)
{
    return opz_mul_u32_shr16_sat(inc, opz_exp2_q16(opz_mul_q31(semitones_q16, 0x0aaaaaab)));   /* / 12 */
}

/* ---- oscillators (per sample) --------------------------------------------------------------------------------- */

/* sin(2 pi phase) in Q31: a parabola with one correction step, error ~0.1 %. ~8 instructions. */
static inline fract32 opz_sine(uint32_t phase)
{
    int32_t x = (int32_t)phase;                                     /* -1..1 for -pi..pi */
    int32_t y = opz_shl_q31(opz_mul_q31(x, OPZ_ONE - opz_abs_q31(x)), 2);
    int32_t c = opz_mul_q31(y, opz_abs_q31(y)) - y;
    return opz_add_q31(y, opz_mul_q31(0x1ccccccd, c));
}

/* Triangle in Q31, 0 at phase 0, +1 at a quarter turn. */
static inline fract32 opz_tri(uint32_t phase)
{
    int32_t x = (int32_t)(phase + 0x40000000u);
    uint32_t m = (uint32_t)(x >> 31);
    uint32_t a = ((uint32_t)x ^ m) - m;                             /* |x| without a branch */
    return opz_shl_q31((int32_t)(a - 0x40000000u), 1);
}

/* 2^31 / inc in Q16 for opz_saw, per block (clamped to inc in [2^16, 2^31)). */
static inline uint32_t opz_saw_recip(uint32_t inc)
{
    if (inc < 0x10000) inc = 0x10000;
    if (inc > 0x7fffffffu) inc = 0x7fffffffu;
    int n = opz_norm32((int32_t)inc);
    return (uint32_t)opz_recip_q31((int32_t)(inc << n)) >> (14 - n);
}

/* Inside the wrap interval the phase's top bit is set only before the wrap. Mirror the distance and the residual. */
static inline int32_t opz__blep(uint32_t phase, uint32_t recip)
{
    uint32_t mask = (uint32_t)((int32_t)phase >> 31);
    int32_t x = (int32_t)opz_mul_u32_shr16(phase ^ mask, recip);
    uint32_t r = 2u * (uint32_t)x - 0x7fffffffu - (uint32_t)opz_mul_q31(x, x);
    return (int32_t)((r ^ mask) - mask);
}

/* Band-limited saw -1..1 (PolyBLEP). inc below 2^31, recip = opz_saw_recip(inc) for this block. */
static inline fract32 opz_saw(uint32_t phase, uint32_t inc, uint32_t recip)
{
    int32_t y = (int32_t)(phase ^ 0x80000000u);
    if (__builtin_expect(phase + inc < 2u * inc, 0)) y = opz_sub_q31(y, opz__blep(phase, recip));
    return y;
}

/* ---- noise (per sample) --------------------------------------------------------------------------------------- */

/* White noise, full scale, from a 32-bit LCG. Keep the seed in state (one per voice). */
static inline fract32 opz_noise(uint32_t *seed)
{
    *seed = *seed * 1664525u + 1013904223u;
    return (fract32)*seed;
}

/* ---- shaping (per sample) ------------------------------------------------------------------------------------- */

/* a + (b - a) w, w in Q31 0..1 */
static inline fract32 opz_lerp(fract32 a, fract32 b, fract32 w) { return opz_add_q31(a, opz_mul_q31(w, opz_sub_q31(b, a))); }

/* ---- filters -------------------------------------------------------------------------------------------------- */

/* One-pole low-pass y += a (x - y). Coefficient from a cutoff given as a Q32 increment (opz_note_inc, or
 * hz * 97391): a = 1 - e^(-w) by its series, w = 2 pi f / fs clamped to 1 (about 7 kHz). Per block. */
static inline fract32 opz_onepole_coef(uint32_t cutoff_inc)
{
    fract32 w = cutoff_inc >= 0x28be60dbu ? OPZ_ONE : opz_shl_q31(opz_mul_q31((fract32)cutoff_inc, 0x6487ed51), 2);
    fract32 w2 = opz_mul_q31(w, w);
    return opz_add_q31(opz_sub_q31(w, w2 >> 1), opz_mul_q31(opz_mul_q31(w2, w), 0x15555555));   /* w^3 / 6 */
}

static inline fract32 opz_onepole(fract32 *y, fract32 x, fract32 a)
{
    return *y = opz_add_q31(*y, opz_mul_q31(a, opz_sub_q31(x, *y)));
}

/* Chamberlin state-variable filter, run twice per sample (2x oversampled) so it stays stable up to ~14.7 kHz with
 * Q from 0.7 to 16. Keep the input near half scale: resonance raises the band-pass level. */
typedef struct OpzSvf {
    fract32 low, band;
} OpzSvf;

typedef struct OpzSvfCoef {
    fract32 f;     /* half of 2 sin(pi fc / 2 fs), Q31 */
    fract32 q;     /* half of the damping 1/Q: 0.7 (Q 0.7) .. 0.031 (Q 16), Q31 */
} OpzSvfCoef;

/* cutoff as a Q32 increment (clamped to ~14.7 kHz), resonance Q31 0..1. Per block. */
static inline OpzSvfCoef opz_svf_coef(uint32_t cutoff_inc, fract32 resonance)
{
    OpzSvfCoef c;
    if (cutoff_inc > 0x55555555u) cutoff_inc = 0x55555555u;
    c.f = opz_sine(cutoff_inc >> 2);                                 /* sin(pi fc / 2 fs) */
    if (resonance < 0) resonance = 0;
    c.q = 0x5999999a - opz_mul_q31(resonance, 0x55999999);           /* 0.7 .. 0.031 */
    return c;
}

/* One sample in, low-pass out; s->band holds the band-pass, x - low - q band the high-pass. */
static inline fract32 opz_svf(OpzSvf *s, const OpzSvfCoef *c, fract32 x)
{
    fract32 low = s->low, band = s->band;
    for (int k = 0; k < 2; k++) {
        low = opz_add_q31(low, opz_shl_q31(opz_mul_q31(c->f, band), 1));
        fract32 high = opz_sub_q31(opz_sub_q31(x, low), opz_shl_q31(opz_mul_q31(c->q, band), 1));
        band = opz_add_q31(band, opz_shl_q31(opz_mul_q31(c->f, high), 1));
    }
    s->low = low;
    s->band = band;
    return low;
}

/* ---- time ---------------------------------------------------------------------------------------------------- */

/* Per-sample multiplier that decays by 1/e in `samples` samples (~1 - 1/samples), Q31. Per block. */
static inline fract32 opz_decay_coef(uint32_t samples)
{
    return (fract32)(0x7fffffffu - opz_div_one_by(samples < 2 ? 2 : samples));
}

/* Milliseconds -> samples (0..~97 s). */
static inline uint32_t opz_ms(uint32_t ms) { return ms * 441u / 10u; }

#ifdef __cplusplus
}
#endif

#endif /* OPZ_DSP_H */
