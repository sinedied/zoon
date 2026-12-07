/*
 * opz_shape.h — waveshapers for drive and destruction, in Q15 (a sample >> 16), for an engine's sample loop.
 *
 * Integer only, header-only, per sample unless named. Work on Q15 values held in int32 (±32767 = ±1.0): a gain stage
 * can go past ±1 before a shaper brings it back. The 16 x 16 multiply is one Blackfin instruction; on the host it is
 * the same bits. GPL-3.0-or-later licence.
 *
 *   opz_mul16(a, b)          Q15 x Q15 -> Q31 (-1 x -1 saturates)
 *   opz_gain15(x, g8)        x times a Q8 gain (256 = 1.0), unclamped
 *   opz_clamp15(x)           hard clip to ±32767
 *   opz_soft15(x)            clamp, then the soft clip 1.5 x - 0.5 x^3 (unity slope at 0, ±1 at ±1), in ±32767
 *   opz_fold_phase(x, k8)    sine folder: the phase whose sine is sin(pi/2 · x · k) for g_sine (index >> 19); past
 *                            |x · k| = 1 the wave folds back instead of clipping (a uint32 phase wraps)
 *   opz_crush15(x, bits)     drop the lowest `bits` bits (0..14): a coarser amplitude
 */
#ifndef OPZ_SHAPE_H
#define OPZ_SHAPE_H

#include "opz_engine.h"

#ifdef __cplusplus
extern "C" {
#endif

#define OPZ_Q15_MAX 32767

#if defined(__bfin__)
static inline fract32 opz_mul16(int32_t a, int32_t b) { return __builtin_bfin_mult_fr1x32((int16_t)a, (int16_t)b); }
#else
static inline fract32 opz_mul16(int32_t a, int32_t b)
{
    int32_t p = (int32_t)(int16_t)a * (int16_t)b;
    return p == 0x40000000 ? INT32_MAX : p * 2;
}
#endif

static inline int32_t opz_gain15(int32_t x, int32_t g8) { return (x * g8) >> 8; }

static inline int32_t opz_clamp15(int32_t x) { return x > OPZ_Q15_MAX ? OPZ_Q15_MAX : x < -OPZ_Q15_MAX ? -OPZ_Q15_MAX : x; }

static inline int32_t opz_soft15(int32_t x)
{
    x = opz_clamp15(x);
    int32_t x3 = opz_mul16(opz_mul16(x, x) >> 16, x) >> 16;
    return opz_clamp15(x + (x >> 1) - (x3 >> 1));   /* the truncated cube leaves 32769 at full scale: keep 16 bits */
}

/* x (Q15, any size) times k (Q8, 256 = 1.0) as a quarter of a turn per unit: x = 1, k = 1 gives the sine's peak. */
static inline uint32_t opz_fold_phase(int32_t x, int32_t k8) { return ((uint32_t)x * (uint32_t)k8) << 7; }

static inline int32_t opz_crush15(int32_t x, int bits) { return x & ~((1 << bits) - 1); }

#ifdef __cplusplus
}
#endif

#endif /* OPZ_SHAPE_H */
