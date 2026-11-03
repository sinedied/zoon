/* Follows every rule, master included (out = NULL: in place): output identical to the input (opzsim exit 0). */
#include "fx_common.h"
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}
void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)params; (void)pitchBend; (void)state; (void)gain;
    if (!out) return;                          /* master: the result is already in place */
    for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) out[i] = in[i];
}
