/* An effect that passes its input while its level word is at least one half, else writes silence: a scenario hears
 * where the track's LFO holds the level word (LFO on level) without TE's balance law in the way. */
#include "fx_common.h"
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}
void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend; (void)state; (void)gain;
    if (!out) return;
    int open = (params[OPZ_P_LEVEL] & 0x7fffffffu) >= 0x40000000u;
    for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) out[i] = open ? in[i] : 0;
}
