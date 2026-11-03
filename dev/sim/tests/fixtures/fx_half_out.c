/* Writes only the left channel: the rest of out is not the input (opzsim exit 4). */
#include "fx_common.h"
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}
void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)params; (void)pitchBend; (void)state; (void)gain;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) out[2 * i] = in[2 * i];
}
