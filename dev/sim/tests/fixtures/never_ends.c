/* Ignores the host's envelope: its voices never reach stage 0 and are never freed (opzsim warning). */
#include "common.h"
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
    (void)pitchSlope; (void)params;
    OPZ_ADSR_STAGE(env) = OPZ_STAGE_SUSTAIN;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        fract32 y = opz_mul_q31(opz_sine(s->phase), s->amp);
        out[2 * i] = opz_add_q31(out[2 * i], y);
        out[2 * i + 1] = opz_add_q31(out[2 * i + 1], y);
        s->phase += pitch;
    }
}
