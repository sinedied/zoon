/* Keeps the oscillator phase in a global: every voice shares it (opzsim exit 4). */
#include "common.h"
static uint32_t g_phase;
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)mem; (void)scratch;
    opz_clear(state, sizeof(Voice));
}
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)params;
    ((Voice *)state)->amp = opz_velocity_amp(velocity);
}
void onNoteOff(int note, void *state) { (void)note; (void)state; }
void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    Voice *s = state;
    (void)pitchSlope;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
    s_cb->updateParametersADSR(env, params[2], params[3], params[4], params[5]);
    fract32 level = OPZ_ADSR_LEVEL(env), coef = OPZ_ADSR_COEF(env), step = OPZ_ADSR_STEP(env);
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        fract32 y = opz_mul_q31(opz_mul_q31(opz_sine(g_phase), s->amp), level);
        out[2 * i] = opz_add_q31(out[2 * i], y);
        out[2 * i + 1] = opz_add_q31(out[2 * i + 1], y);
        level = opz_env_tick(level, coef, step);
        g_phase += pitch;
    }
    OPZ_ADSR_LEVEL(env) = level;
}
