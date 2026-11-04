/* Keeps its per-voice data (the phase) in init's mem buffer, as the OS allows: opzsim must pass it, its probe renders
 * included. */
#include "common.h"

typedef struct MemVoice {
    Voice v;
    uint32_t *phase;   /* in mem */
} MemVoice;

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2;
    (void)scratch;
    MemVoice *s = state;
    voice_init(&s->v, track);
    s->phase = mem;
    *s->phase = 0;
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note;
    note_on(&((MemVoice *)state)->v, velocity, params);
}

void onNoteOff(int note, void *state)
{
    (void)note;
    (void)state;
}

void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    MemVoice *s = state;
    s->v.phase = *s->phase;
    sine_voice(out, pitch, pitchSlope, &s->v, params, env, 0);
    *s->phase = s->v.phase;
}
