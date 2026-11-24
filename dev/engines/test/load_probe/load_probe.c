/*
 * load_probe — a test effect for FX1/FX2 that measures how much CPU the OP-Z gives an effect before it hangs.
 * It outputs silence and does nothing until a key on its track arms it (so a project saved with it still boots).
 *
 *   keys  the load: key k (0 .. 23, notes 53 .. 76) burns k x 50 cycles per sample (0 .. 1,150), timed on the
 *         CYCLES counter (the same on any core); the key stays lit, as TE's delay shows its time (FX timing set in
 *         onNoteOn, never read or written in renderFX)
 *   P2    external-memory traffic: left of the centre none, right of it 12 KB read and written per block, one word
 *         per 32-byte line along 64 KB (every access a cache miss, about what space makes)
 */
#include "opz_dsp.h"
#include "opz_engine.h"

#define MEM_BYTES 65536u                          /* walked by the memory traffic; fits FX2's pool */
#define TRAFFIC   (12 * 32)                       /* words a block: 12 KB of lines */

typedef struct State {
    uint32_t *mem;
    uint32_t walk;                                /* the next word of the walk */
    int32_t armed;
    int32_t key;                                  /* the load key, 0 .. 23 */
    int32_t track;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");

static const ModuleCallbackInterface *s_cb;

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = MEM_BYTES;
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->mem = track == OPZ_TRACK_MASTER ? 0 : (uint32_t *)mem;
    s->track = (int32_t)track;
}

/* As TE's delay: the flag on every note, the FX timing (the lit key) for notes 53 .. 76. */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)velocity; (void)params;
    State *s = state;
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_HAS_FX_TIMING, s->track), 1);
    if (note < 53 || note > 76) return;
    s->key = note - 53;
    s->armed = 1;
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_FX_TIMING, s->track), note - 53);
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

static inline uint32_t cycles(void)
{
#if defined(__bfin__)
    uint32_t c;
    __asm__ volatile("%0 = CYCLES;" : "=d"(c));
    return c;
#else
    static uint32_t c;                            /* the host has no CYCLES: the burn ends at once */
    return c += 1u << 20;
#endif
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend; (void)gain;
    State *s = state;
    fract32 *dst = out ? out : (fract32 *)in;
    const uint32_t t0 = cycles();
    for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) dst[i] = 0;
    if (!s->armed || !s->mem || !params) return;

    if ((params[OPZ_P_P2] & 0x7fffffffu) >= 0x40000000u) {   /* right of the centre: the memory traffic */
        uint32_t w = s->walk, acc = 0;
        for (int32_t i = 0; i < TRAFFIC; i++) {
            uint32_t *p = s->mem + w;
            acc += *p;
            *p = acc;
            w = (w + 8) & (MEM_BYTES / 4 - 1);
        }
        s->walk = w;
    }

    /* the load: burn until key x 50 cycles per sample have gone since the block began */
    const uint32_t target = (uint32_t)s->key * 50u * OPZ_BLOCK_FRAMES;
    while (cycles() - t0 < target) {
    }
}

OPZ_EXPORTS_FX();
