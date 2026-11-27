#include "opz_dsp.h"

#define RING 512u
#define FADE_IN 0x08000000
#define START_DELAY (128u << 16)

typedef struct State {
    int16_t (*line)[2];
    uint32_t write, filled, delay;
    fract32 mix, boost;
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
    s->delay = START_DELAY;
    s->boost = 0x20000000;
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/* Delayed samples at half scale so the interpolation difference always fits in Q31. */
static fract32 tap(const State *s, uint32_t delay, int ch)
{
    uint32_t age = delay >> 16;
    uint32_t a = (s->write - age) & (RING - 1), b = (a - 1) & (RING - 1);
    fract32 first = age <= s->filled ? (int32_t)s->line[a][ch] * 32768 : 0;
    fract32 next = age < s->filled ? (int32_t)s->line[b][ch] * 32768 : 0;
    return opz_lerp(first, next, (fract32)((delay & 0xffffu) << 15));
}

static fract32 gain_wet(fract32 wet, fract32 boost)
{
    /* A gentle ceiling keeps the spacing-dependent makeup from clipping a hot passband. */
    fract32 quarter = opz_mul_q31(wet, boost), mag = opz_abs_q31(quarter);
    if (mag > 0x14000000) {
        mag = 0x14000000 + ((mag - 0x14000000) >> 3);
        quarter = quarter < 0 ? -mag : mag;
    }
    return opz_shl_q31(quarter, 2);
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend; (void)out; (void)gain;
    State *s = state;
    fract32 *x = (fract32 *)in;
    fract32 amount = opz_param_q31(params[OPZ_P_P1]);
    fract32 target = amount >= FADE_IN ? OPZ_ONE : amount * 16;
    uint32_t delay = s->delay, wanted = START_DELAY;
    fract32 boost = s->boost, boost_target = 0x20000000;
    if (amount > FADE_IN) {
        int32_t travel = (amount - FADE_IN) / 30720; /* Q16 over the rest of the dial */
        wanted = 128u * opz_exp2_q16(-4 * travel);
        boost_target += travel * 16384;
    }
    int32_t change = (int32_t)wanted - (int32_t)delay;
    int32_t move = (change > -64 && change < 64) ? change : change / 4;
    int32_t rate = move / OPZ_BLOCK_FRAMES;
    s->delay = (uint32_t)((int32_t)delay + move);
    fract32 mix = s->mix, dm = (target - mix) / OPZ_BLOCK_FRAMES;
    fract32 db = (boost_target - boost) / OPZ_BLOCK_FRAMES;
    s->mix = target;
    s->boost = boost_target;

    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        delay = (uint32_t)((int32_t)delay + rate);
        mix += dm;
        boost += db;
        for (int ch = 0; ch < 2; ch++, x++) {
            fract32 dry = *x;
            s->line[s->write][ch] = (int16_t)(dry >> 16);
            if (!mix) continue;
            /* (1 - z^-D)^2 / 4: a row of normalized passbands, with zero DC. */
            fract32 wet = opz_sub_q31((dry >> 2) + (tap(s, delay * 2u, ch) >> 1), tap(s, delay, ch));
            *x = opz_add_q31(opz_mul_q31(dry, OPZ_ONE - mix), opz_mul_q31(gain_wet(wet, boost), mix));
        }
        s->write = (s->write + 1) & (RING - 1);
        if (s->filled < RING - 1) s->filled++;
    }
}

OPZ_EXPORTS_FX();
