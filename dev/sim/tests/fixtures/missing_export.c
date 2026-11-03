/* No onNoteOff: the OS refuses the engine (opzsim exit 2). */
#include "common.h"
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)state; (void)track; (void)arg2; (void)mem; (void)scratch;
}
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}
void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    (void)out; (void)pitch; (void)pitchSlope; (void)state; (void)params; (void)env;
}
