/*
 * my_engine — a stereo widener for the OP-Z's master track, made from zoon's master template.
 *
 * The knobs, by what the code does with each (plug.json names them for players):
 *   P1     the width: 0 = bypass, bit for bit (as TE's chorus at 0: the OS's mix passes untouched); 255 = the side
 *          signal (left minus right) doubled
 *   P2     never read: on master it is the OS's drive, applied after the engine
 *
 * On master the OS calls renderFX with out = NULL: the engine processes `in`, the main mix, in place, after FX1 and
 * FX2 and before the OS's master filter, compressor, level and drive. Its sound page holds P1, P2, filter and resonance
 * (dev/docs/host.md § Tape track lists every track's pages): no pan, level or LFO reach it, `gain` is always 1.0 and
 * no note comes. Its words are smoothed by the OS (~93 ms).
 *
 * Ground rules as for every effect (integers only, Q31 audio, per-track data in `state`: OPZ_FX_STATE_BYTES = 200
 * bytes), plus master's own: a 16 KB pool at most (memRequest; this one asks none), and TE's chorus's ~116 cycles per
 * sample as the CPU ceiling, which the OP-Z spends on master in every project (dev/docs/cpu.md § Master).
 */
#include "opz_dsp.h"
#include "opz_engine.h"

#define UNITY 0x40000000 /* 1.0 in the Q30 side gain */

typedef struct State {
    fract32 side; /* the side gain the last block ended on, Q30: UNITY = 1 (bypass), 2 * UNITY = 2 */
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version; (void)cb;
    *memRequest = 0;
    return 1;
}

/* When master switches to this plug (interrupts masked: keep it short). track is 11 on master. */
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)mem; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->side = UNITY;
}

/* Master gets no notes but the plug switch (OPZ_NOTE_PLUG_SWITCH); params can be NULL: never read it here. */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/* 64 frames of interleaved stereo. On master out is NULL: read and write `in`. Elsewhere (not offered there) write
 * all of out. */
void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend; (void)gain;
    State *s = state;
    fract32 *x = out ? out : (fract32 *)in;
    if (out)
        for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) out[i] = in[i];

    /* ---- per block: the side gain, ramped across the block from where the last one ended ---- */
    fract32 target = UNITY + (opz_param_q31(params[OPZ_P_P1]) >> 1);
    fract32 g = s->side;
    if (g == UNITY && target == UNITY) return;                /* P1 at 0: the mix passes as it is */
    fract32 step = (target - g) / OPZ_BLOCK_FRAMES;
    s->side = target;

    /* ---- per sample: mid and side, the side scaled ---- */
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        g += step;
        fract32 l = x[2 * i], r = x[2 * i + 1];
        fract32 mid = (l >> 1) + (r >> 1), side = (l >> 1) - (r >> 1);
        side = opz_shl_q31(opz_mul_q31(side, g), 1);
        x[2 * i] = opz_add_q31(mid, side);
        x[2 * i + 1] = opz_sub_q31(mid, side);
    }
}

OPZ_EXPORTS_FX();
