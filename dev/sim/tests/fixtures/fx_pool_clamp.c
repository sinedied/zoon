/* Requests what FX1 allows and clamps by init's track, as the device's fixed pools want: it writes the last byte of
 * its track's pool every block. On FX2 that's an info line, not a warning (opzsim --werror exit 0). */
#define FX_MEM_REQUEST OPZ_FX1_POOL_BYTES
#define init fx_common_init
#include "fx_common.h"
#undef init
static uint8_t *s_last;   /* test fixture only: one track */
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    fx_common_init(state, track, arg2, mem, scratch);
    s_last = (uint8_t *)mem + (track == OPZ_TRACK_FX2 ? OPZ_FX2_POOL_BYTES : OPZ_FX1_POOL_BYTES) - 1;
}
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}
void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)params; (void)pitchBend; (void)state; (void)gain;
    *s_last = 0;
    if (!out) return;
    for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) out[i] = in[i];
}
