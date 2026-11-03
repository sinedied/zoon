/* Shared skeleton of the host self-test engines: a sine voice (instruments) or a pass-through (effects), each fixture
 * breaking one ABI rule on purpose. dev/sim/tests/run.sh lists what opzsim must answer for each. */
#include "opz_dsp.h"
#include "opz_env.h"

static const ModuleCallbackInterface *s_cb;

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = 0;
    return 1;
}

typedef struct Voice {
    uint32_t phase;
    fract32 amp;
} Voice;

#define SINE_VOICE(OUT_OP)                                                                                       \
    Voice *s = state;                                                                                            \
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;                                                           \
    s_cb->updateParametersADSR(env, params[2], params[3], params[4], params[5]);                                 \
    fract32 level = OPZ_ADSR_LEVEL(env), coef = OPZ_ADSR_COEF(env), step = OPZ_ADSR_STEP(env);                   \
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {                                                                 \
        fract32 y = opz_mul_q31(opz_mul_q31(opz_sine(s->phase), s->amp), level);                                 \
        OUT_OP;                                                                                                  \
        level = opz_env_tick(level, coef, step);                                                                 \
        s->phase += pitch;                                                                                       \
    }                                                                                                            \
    (void)pitchSlope;                                                                                            \
    OPZ_ADSR_LEVEL(env) = level
