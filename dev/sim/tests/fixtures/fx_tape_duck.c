/* A tape effect that replaces the marked tracks with silence: the ducker at full every block, nothing out. With
 * the chain on, a marked track goes quiet from the block after the first (the OS reads the ducker before the tape
 * renders); an unmarked one plays on. */
#include "opz_engine.h"
static const ModuleCallbackInterface *s_cb;
uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = 0;
    return 1;
}
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)mem; (void)scratch;
    opz_clear(state, OPZ_FX_STATE_BYTES);
}
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}
void onNoteOff(int note, void *state) { (void)note; (void)state; }
void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)params; (void)pitchBend; (void)state; (void)in; (void)gain;
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_TAPE_DUCKER, 0), 0x7fffffff);
    for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) out[i] = 0;
}
