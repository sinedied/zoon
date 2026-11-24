/*
 * load_probe — a test effect for FX1/FX2 that measures how much CPU the OP-Z gives an effect before it hangs.
 * It outputs silence but for its blips, makes no OS call, and does nothing until a note on its track arms it (so a
 * project saved with a high load still boots).
 *
 *   P1  the load: 16 steps (its top 4 bits), step k burning k x 100 cycles per sample (0 .. 1,500), timed on the
 *       CYCLES counter, so the same on any core
 *   P2  external-memory traffic: 16 steps, step m reading and writing m KB of the pool per block (0 .. 15 KB),
 *       walking 64 KB so every access misses the cache (space makes ~12 KB a block)
 *
 * When the load step changes, it blips once per step (step 0: one long blip), so the step can be counted by ear.
 */
#include "opz_dsp.h"
#include "opz_engine.h"

#define MEM_BYTES  65536u                         /* walked by the memory traffic; fits FX2's pool */
#define BLIP_ON    14                             /* blocks: ~20 ms on, ~60 ms off */
#define BLIP_EVERY 56

typedef struct State {
    uint32_t *mem;
    uint32_t walk;                                /* the next word of the walk */
    int32_t armed;
    int32_t step;                                 /* the load step blipped last (-1: none yet) */
    int32_t blips;                                /* blocks of blipping left */
    int32_t long_blip;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version; (void)cb;
    *memRequest = MEM_BYTES;
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->mem = track == OPZ_TRACK_MASTER ? 0 : (uint32_t *)mem;
    s->step = -1;
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)velocity; (void)params;
    State *s = state;
    if (note >= 53 && note <= 76) s->armed = 1;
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

    const int32_t step = (int32_t)((params[OPZ_P_P1] & 0x7fffffffu) >> 27);
    const int32_t kb = (int32_t)((params[OPZ_P_P2] & 0x7fffffffu) >> 27);

    /* memory traffic: kb KB read and written, one word per 32-byte line, along the 64 KB walk */
    uint32_t w = s->walk, acc = 0;
    for (int32_t i = 0; i < kb * 32; i++) {
        uint32_t *p = s->mem + w;
        acc += *p;
        *p = acc;
        w = (w + 8) & (MEM_BYTES / 4 - 1);
    }
    s->walk = w;

    /* the blips: step k (re)announced when it changes */
    if (step != s->step) {
        s->step = step;
        s->long_blip = step == 0;
        s->blips = (step ? step : 1) * BLIP_EVERY;
    }
    if (s->blips) {
        s->blips--;
        const int32_t len = s->long_blip ? BLIP_EVERY - 8 : BLIP_ON;
        if ((s->blips % BLIP_EVERY) >= BLIP_EVERY - len)
            for (int t = 0; t < OPZ_BLOCK_FRAMES; t++)
                dst[2 * t] = dst[2 * t + 1] = (t & 16) ? 0x08000000 : -0x08000000;
    }

    /* the load: burn until step x 100 cycles per sample have gone since the block began */
    const uint32_t target = (uint32_t)step * 100u * OPZ_BLOCK_FRAMES;
    while (cycles() - t0 < target) {
    }
}

OPZ_EXPORTS_FX();
