#include "opz_dsp.h"

#define RING 256u

typedef struct State {
    int16_t (*line)[2];
    uint32_t write, filled, wow, flutter, rng;
    fract32 amount, envelope, dust, low[2];
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "FX state too large");

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version; (void)cb;
    *memRequest = RING * 2 * sizeof(int16_t);
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->line = mem;
    s->rng = 0xa39e27c5u;
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

static fract32 read_half(const State *s, uint32_t delay, int ch)
{
    uint32_t a = (s->write - (delay >> 16)) & (RING - 1);
    uint32_t frac = delay & 0xffffu;
    fract32 first = (int32_t)s->line[a][ch] * 32768;
    if (!frac) return first;
    fract32 next = (int32_t)s->line[(a - 1) & (RING - 1)][ch] * 32768;
    return opz_lerp(first, next, (fract32)(frac << 15));
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend; (void)out; (void)gain;
    State *s = state;
    fract32 *x = (fract32 *)in;
    fract32 target = opz_param_q31(params[OPZ_P_P1]);
    fract32 amount = s->amount, step = (target - amount) / OPZ_BLOCK_FRAMES;
    if (!target && !amount) return;
    s->amount = target;

    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, x += 2) {
        amount += step;
        s->line[s->write][0] = (int16_t)(x[0] >> 16);
        s->line[s->write][1] = (int16_t)(x[1] >> 16);
        s->wow += 54106u;      /* one turn at 33 1/3 RPM */
        s->flutter += 700000u;
        fract32 wobble = (64 << 16) + opz_mul_q31(opz_sine(s->wow), 56 << 16) +
                         opz_mul_q31(opz_sine(s->flutter), 3 << 16);
        uint32_t delay = (uint32_t)opz_mul_q31(amount, wobble);
        uint32_t ready = s->filled << 16;
        if (delay > ready) delay = ready;
        fract32 half[2] = { read_half(s, delay, 0), read_half(s, delay, 1) };
        s->write = (s->write + 1u) & (RING - 1);
        if (s->filled < RING - 1) s->filled++;

        fract32 l = opz_abs_q31(half[0]), r = opz_abs_q31(half[1]), peak = l > r ? l : r;
        opz_onepole(&s->envelope, peak, peak > s->envelope ? 0x00900000 : 0x00058000);
        fract32 excess = s->envelope > 0x0d000000 ? (s->envelope - 0x0d000000) * 2 : 0;
        fract32 level = OPZ_ONE - opz_mul_q31(amount, excess);

        uint32_t noise = (uint32_t)opz_noise(&s->rng);
        s->dust = opz_mul_q31(s->dust, 0x78000000);
        if (noise < 500000u) s->dust = (noise & 1u) ? 0x08000000 : -0x08000000;
        fract32 dusty = amount > 0x4c000000 ? (amount - 0x4c000000) * 2 : 0;
        fract32 pop = opz_mul_q31(dusty, s->dust);
        fract32 tone = opz_mul_q31(amount, 0x72000000);
        if (amount) {
            for (int ch = 0; ch < 2; ch++) {
                fract32 low = opz_onepole(&s->low[ch], half[ch], 0x35800000);
                fract32 soft = opz_lerp(half[ch], low, tone);
                x[ch] = opz_add_q31(opz_shl_q31(opz_mul_q31(soft, level), 1), ch ? pop - (pop >> 2) : pop);
            }
        }
    }

    if (!target) {
        s->filled = 0;
        s->envelope = s->dust = s->low[0] = s->low[1] = 0;
    }
}

OPZ_EXPORTS_FX();
