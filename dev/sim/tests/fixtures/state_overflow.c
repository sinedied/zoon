/* Clears 300 bytes of its 280-byte voice state: the OS's own fields after it are overwritten. */
#include "common.h"
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)mem; (void)scratch;
    opz_clear(state, 300);
}
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note;
    note_on(state, velocity, params);
}
void onNoteOff(int note, void *state) { (void)note; (void)state; }
void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    sine_voice(out, pitch, pitchSlope, state, params, env, 0);
}
