/* Reads params in onNoteOn: the OS re-sends a held note with params = NULL (opzsim exit 4). */
#include "fx_common.h"
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity;
    *(volatile uint32_t *)state = params[OPZ_P_P1];
}
void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)params; (void)pitchBend; (void)state; (void)gain;
    for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) out[i] = in[i];
}
