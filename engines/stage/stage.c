#include "opz_dsp.h"

#define RING 256u

typedef struct State {
    int16_t *line;
    fract32 amount, low[2][2];
    uint32_t write, filled;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "FX state too large");

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version; (void)cb;
    *memRequest = RING * sizeof(int16_t);
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->line = mem;
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

static fract32 high(fract32 x, fract32 low[2])
{
    x = opz_sub_q31(x, opz_onepole(&low[0], x, 0x04500000)); /* about 240 Hz */
    return opz_sub_q31(x, opz_onepole(&low[1], x, 0x04500000));
}

/* Limit the added side signal, rather than clipping L/R independently and changing their sum. */
static fract32 fit_side(fract32 l, fract32 r, fract32 delta)
{
    if (delta > 0) {
        if (l > 0 && delta > OPZ_ONE - l) delta = OPZ_ONE - l;
        if (r < 0 && delta > r - INT32_MIN) delta = r - INT32_MIN;
    } else {
        if (l < 0 && delta < INT32_MIN - l) delta = INT32_MIN - l;
        if (r > 0 && delta < r - OPZ_ONE) delta = r - OPZ_ONE;
    }
    return delta;
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend; (void)out; (void)gain;
    State *s = state;
    fract32 *x = (fract32 *)in;
    fract32 target = opz_param_q31(params[OPZ_P_P1]);
    fract32 amount = s->amount, step = (target - amount) / OPZ_BLOCK_FRAMES;
    if (!target && !amount) {
        s->filled = 0;
        s->low[0][0] = s->low[0][1] = s->low[1][0] = s->low[1][1] = 0;
        return;
    }
    s->amount = target;

    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, x += 2) {
        amount += step;
        fract32 l = x[0], r = x[1];
        fract32 mid = (l >> 1) + (r >> 1), side = (l >> 1) - (r >> 1);
        fract32 mh = high(mid >> 1, s->low[0]), sh = high(side >> 1, s->low[1]);
        s->line[s->write] = (int16_t)(mh >> 16);
        fract32 a = s->filled >= 71u ? (int32_t)s->line[(s->write - 71u) & (RING - 1)] * 65536 : 0;
        fract32 b = s->filled >= 167u ? (int32_t)s->line[(s->write - 167u) & (RING - 1)] * 65536 : 0;
        s->write = (s->write + 1u) & (RING - 1);
        if (s->filled < 167u) s->filled++;
        if (!amount) continue;
        fract32 spread = opz_add_q31(opz_sub_q31(a, b - (b >> 2)), sh);
        spread = opz_add_q31(spread, spread >> 1);
        fract32 d = fit_side(l, r, opz_mul_q31(amount, spread));
        x[0] = l + d;
        x[1] = r - d;
    }
}

OPZ_EXPORTS_FX();
