/*
 * opz_env.h — stepping the host's envelopes inside render.
 *
 * Synth tracks (ADSR). Once per block the engine calls cb->updateParametersADSR(env, params[2..5]); the host moves
 * the stage machine (attack, decay, sustain, release, and the fade it applies before reusing a busy voice) and writes
 * a coefficient and a step. The engine steps the level every sample with opz_env_tick and stores it back:
 *
 *     if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
 *     cb->updateParametersADSR(env, params[OPZ_P_ATTACK], params[OPZ_P_DECAY], params[OPZ_P_SUSTAIN],
 *                              params[OPZ_P_RELEASE]);
 *     fract32 level = OPZ_ADSR_LEVEL(env), coef = OPZ_ADSR_COEF(env), step = OPZ_ADSR_STEP(env);
 *     for (64 frames) { ... sample * level ...; level = opz_env_tick(level, coef, step); }
 *     OPZ_ADSR_LEVEL(env) = level;
 *
 * The host frees the voice when the stage reaches 0 (release or fade below about -66 dB).
 *
 * Drum tracks (AHD). The drum envelope runs on positions along a sound of fixed length: the engine keeps a frame
 * counter, derives three landmarks from the knobs (opz_ahd_layout) and calls once per block
 * cb->updateParametersAHD(env, pos, attack_end, hold_end, decay_end, coef, shape). Past decay_end the stage is 0 and
 * the voice is freed. Note-off does nothing (drums are one-shots). The engine steps the level with opz_ahd_tick.
 * The knobs' meaning is the engine's: opz_ahd_layout is zoon's usual one, not the host's
 * (.agents/skills/opz-engine/references/extra-params.md).
 *
 * Both steps use opz_mul_q31 (floor), so the simulator and the device give the same bits. GPL-3.0-or-later licence.
 */
#ifndef OPZ_ENV_H
#define OPZ_ENV_H

#include "opz_engine.h"

#ifdef __cplusplus
extern "C" {
#endif

/* One sample of the ADSR: r = coef * level; level = r + (1 - r^3) * step. */
static inline fract32 opz_env_tick(fract32 level, fract32 coef, fract32 step)
{
    fract32 r = opz_mul_q31(coef, level);
#if defined(__bfin__)
    /* The square's two cross products are equal. Halve the low carry and shift the sum one bit less. */
    fract32 r2;
    __asm__("A1 = %1.L * %1.L (FU);\n\t"
            "A1 = A1 >> 17;\n\t"
            "A1 += %1.H * %1.L (M), A0 = %1.H * %1.H;\n\t"
            "A1 = A1 >>> 14;\n\t"
            "%0 = (A0 += A1);"
            : "=D"(r2) : "d"(r) : "A0", "A1", "ASTAT");
#else
    fract32 r2 = opz_mul_q31(r, r);
#endif
    fract32 r3 = opz_mul_q31(r2, r);
    return opz_add_q31(r, opz_mul_q31(opz_sub_q31(0x7fffffff, r3), step));
}

/* The same when step is 0 (decay, release): a quarter of the cost. Test step once per block. */
static inline fract32 opz_env_tick0(fract32 level, fract32 coef) { return opz_mul_q31(coef, level); }

/* One sample of the drum envelope: level = coef * level + step (linear, unlike the ADSR). */
static inline fract32 opz_ahd_tick(fract32 level, fract32 coef, fract32 step)
{
    return opz_add_q31(opz_mul_q31(coef, level), step);
}

/* Landmarks for updateParametersAHD, positions in frames from the hit. */
typedef struct OpzAhd {
    uint32_t attack_end, hold_end, decay_end;
    fract32 coef;   /* per-sample multiplier during the decay (1.0: none) */
    fract32 shape;  /* 0 straight line to 0 at decay_end .. 1.0 hold up, then drop */
} OpzAhd;

/*
 * zoon's mapping of a drum track's green knobs (attack, decay, sustain, release) to the drum envelope:
 *   attack   0 .. 100 ms rise
 *   decay    20 ms .. 2 s fall (squared: fine control of short hits)
 *   sustain  64 frames .. 500 ms hold at full level before the fall (the hold is what sets the level to full)
 *   release  the fall's curve: straight (0) .. held up, then dropping (255)
 * Per note (or per block, to let the knobs reshape a ringing hit).
 */
static inline void opz_ahd_layout(OpzAhd *a, const uint32_t *params)
{
    uint32_t att = (params[OPZ_P_ATTACK] & 0x7fffffffu) >> 16;      /* 0..32767 */
    uint32_t dec = (params[OPZ_P_DECAY] & 0x7fffffffu) >> 16;
    uint32_t hold = (params[OPZ_P_SUSTAIN] & 0x7fffffffu) >> 16;
    uint32_t curve = params[OPZ_P_RELEASE] & 0x7fffffffu;
    uint32_t dq = (dec * dec) >> 15;                                 /* 0..32767 */
    a->attack_end = (att * 4410u) >> 15;
    a->hold_end = a->attack_end + OPZ_BLOCK_FRAMES + ((hold * 22050u) >> 15);
    a->decay_end = a->hold_end + 882u + ((dq * 87318u) >> 15);
    a->coef = 0x7fffffff;
    a->shape = (fract32)curve;
}

#ifdef __cplusplus
}
#endif

#endif /* OPZ_ENV_H */
