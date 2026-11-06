/* Effects for the host self-tests: a pass-through skeleton. */
#include "opz_engine.h"
#ifndef FX_MEM_REQUEST
#define FX_MEM_REQUEST 1024
#endif
uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version; (void)cb;
    *memRequest = FX_MEM_REQUEST;
    return 1;
}
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)mem; (void)scratch;
    opz_clear(state, OPZ_FX_STATE_BYTES);
}
void onNoteOff(int note, void *state) { (void)note; (void)state; }
