/* Clears 300 bytes of a 280-byte voice state: the OS's portamento fields follow (opzsim exit 4). */
#include "common.h"
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)mem; (void)scratch;
    opz_clear(state, 300);
}
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)params;
    ((Voice *)state)->amp = opz_velocity_amp(velocity);
}
void onNoteOff(int note, void *state) { (void)note; (void)state; }
void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    SINE_VOICE((out[2 * i] = opz_add_q31(out[2 * i], y), out[2 * i + 1] = opz_add_q31(out[2 * i + 1], y)));
}
