/* Ignores velocity: every note at full level. */
#include "common.h"
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2; (void)mem; (void)scratch;
    voice_init(state, track);
}
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity;
    note_on(state, 127, params);
}
void onNoteOff(int note, void *state) { (void)note; (void)state; }
void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    sine_voice(out, pitch, pitchSlope, state, params, env, 0);
}
