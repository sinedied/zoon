/* One voice at full scale: far over a full-scale oscillator through TE's gains (opzsim warns, --werror fails). */
#include "common.h"
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2; (void)mem; (void)scratch;
    voice_init(state, track);
}
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note;
    note_on(state, velocity, params);
    ((Voice *)state)->amp = 0x7fffffff;
}
void onNoteOff(int note, void *state) { (void)note; (void)state; }
void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    sine_voice(out, pitch, pitchSlope, state, params, env, 0);
}
