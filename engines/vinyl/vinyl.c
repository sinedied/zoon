#include "opz_dsp.h"

#define RING 256u
#define THRESHOLD 0x0b800000 /* -21 dBFS */
#define DUST_START 0x44000000

typedef struct State {
    int16_t (*line)[2];
    uint32_t write, filled, wow, flutter, rng;
    fract32 amount, envelope, gain, dust, surface, low[2];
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
    s->gain = 0x40000000;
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

static fract32 comp_gain(State *s, fract32 peak)
{
    /* A stereo-linked detector: kick-led gain reduction with a slower, audible recovery. */
    fract32 env = opz_onepole(&s->envelope, peak, peak > s->envelope ? 0x19000000 : 0x01200000);
    fract32 gain = 0x64000000; /* +3.9 dB of make-up, stored at half scale */
    if (env > THRESHOLD) {
        fract32 hold = (fract32)((THRESHOLD >> 16) * opz_div_one_by((uint32_t)env >> 16));
        gain = 0x10000000 + opz_mul_q31(hold, 0x54000000);
    }
    return gain;
}

static fract32 surface_noise(State *s, fract32 amount)
{
    if (amount <= DUST_START) {
        s->dust = s->surface = 0;
        return 0;
    }
    fract32 noise = opz_noise(&s->rng);
    s->dust = opz_mul_q31(s->dust, 0x7f650000);
    if ((uint32_t)noise + 0x40000000u < 510000u)
        s->dust = noise & 0x40000 ? 0x03000000 : -0x03000000;
    fract32 surface = opz_onepole(&s->surface, s->dust + (noise >> 8), 0x09000000);
    return opz_mul_q31(surface, (amount - DUST_START) * 2);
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

    fract32 peak = 0;
    for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) {
        fract32 mag = opz_abs_q31(x[i]);
        if (mag > peak) peak = mag;
    }
    fract32 level = s->gain, wanted = comp_gain(s, peak);
    fract32 dlevel = (wanted - level) / OPZ_BLOCK_FRAMES;
    s->gain = wanted;

    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, x += 2) {
        amount += step;
        level += dlevel;
        fract32 character = opz_shl_q31(amount, 1);
        fract32 worn = amount > 0x40000000 ? (amount - 0x40000000) * 2 : 0;
        s->line[s->write][0] = (int16_t)(x[0] >> 16);
        s->line[s->write][1] = (int16_t)(x[1] >> 16);
        s->wow += 54106u;      /* one turn at 33 1/3 RPM */
        s->flutter += 700000u;
        fract32 wobble = (100 << 16) + opz_mul_q31(opz_sine(s->wow), 82 << 16) +
                         opz_mul_q31(opz_sine(s->flutter), 10 << 16);
        uint32_t delay = (uint32_t)opz_mul_q31(worn, wobble);
        uint32_t ready = s->filled << 16;
        if (delay > ready) delay = ready;
        fract32 half[2] = { read_half(s, delay, 0), read_half(s, delay, 1) };
        s->write = (s->write + 1u) & (RING - 1);
        if (s->filled < RING - 1) s->filled++;

        fract32 dust = surface_noise(s, amount);
        fract32 tone = opz_mul_q31(character, 0x48000000) + (worn >> 2);
        fract32 comp = opz_lerp(0x40000000, level, character);
        for (int ch = 0; ch < 2; ch++) {
            fract32 low = opz_onepole(&s->low[ch], half[ch], 0x1e000000);
            if (amount) {
                fract32 signal = delay ? half[ch] : x[ch] >> 1;
                fract32 soft = opz_lerp(signal, low, tone);
                x[ch] = opz_add_q31(opz_shl_q31(opz_mul_q31(soft, comp), 2), ch ? dust - (dust >> 2) : dust);
            }
        }
    }

    if (!target) {
        s->filled = 0;
        s->envelope = s->low[0] = s->low[1] = 0;
        s->gain = 0x40000000;
    }
}

OPZ_EXPORTS_FX();
