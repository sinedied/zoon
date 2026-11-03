/* Writes out without checking it: on master out is NULL and the OP-Z crashes (opzsim exit 4 on master). */
#include "fx_common.h"
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}
void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)params; (void)pitchBend; (void)state; (void)gain;
    for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) ((volatile fract32 *)out)[i] = in[i];
}
