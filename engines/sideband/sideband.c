#include "opz_dsp.h"
#include "opz_tweak.h"

#define RING 256u
#define FADE_IN 0x08000000
#define START_DELAY (128u << 16)

typedef struct State {
    int16_t (*line)[2];
    uint32_t write, filled, delay;
    fract32 mix, feedback, boost;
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
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

static fract32 tap(const State *s, uint32_t delay, int ch)
{
    uint32_t age = delay >> 16;
    uint32_t a = (s->write - age) & (RING - 1), b = (a - 1) & (RING - 1);
    fract32 first = age <= s->filled ? (int32_t)s->line[a][ch] * 65536 : 0;
    uint32_t frac = delay & 0xffffu;
    if (!frac) return first;
    fract32 next = age < s->filled ? (int32_t)s->line[b][ch] * 65536 : 0;
    return opz_mul_q31(first, (fract32)((0x10000u - frac) << 15)) +
           opz_mul_q31(next, (fract32)(frac << 15));
}

static fract32 gain_wet(fract32 wet, fract32 boost)
{
    /* A gentle ceiling keeps the spacing-dependent makeup from clipping a hot passband. */
    fract32 quarter = opz_shl_q31(opz_mul_q31(wet, boost), 3), mag = opz_abs_q31(quarter);
    if (mag > 0x14000000) {
        mag = 0x14000000 + ((mag - 0x14000000) >> 4);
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
    fract32 feedback_target = opz_tweak(OPZ_TWEAK_NARROWNESS) * (OPZ_ONE / 100);
    if (!target && !s->mix) {
        s->delay = START_DELAY;
        s->filled = 0;
        s->feedback = feedback_target;
        s->boost = (OPZ_ONE - feedback_target) >> 2;
        return;
    }

    uint32_t delay = s->delay, wanted = START_DELAY;
    fract32 boost = s->boost, makeup = 0x20000000;
    if (amount > FADE_IN) {
        int32_t travel = (amount - FADE_IN) / 30720; /* Q16 over the rest of the dial */
        wanted = 128u * opz_exp2_q16(-opz_tweak(OPZ_TWEAK_SPAN) * travel);
        makeup += travel * 16384;
    }
    int32_t change = (int32_t)wanted - (int32_t)delay;
    int32_t move = (change > -64 && change < 64) ? change : change / 4;
    int32_t rate = move / OPZ_BLOCK_FRAMES;
    s->delay = (uint32_t)((int32_t)delay + move);
    fract32 mix = s->mix, dm = (target - mix) / OPZ_BLOCK_FRAMES;
    fract32 feedback = s->feedback, df = (feedback_target - feedback) / OPZ_BLOCK_FRAMES;
    fract32 boost_target = opz_mul_q31(OPZ_ONE - feedback_target, makeup);
    fract32 db = (boost_target - boost) / OPZ_BLOCK_FRAMES;
    s->mix = target;
    s->feedback = feedback_target;
    s->boost = boost_target;

    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        delay = (uint32_t)((int32_t)delay + rate);
        mix += dm;
        feedback += df;
        boost += db;
        for (int ch = 0; ch < 2; ch++, x++) {
            fract32 dry = *x;
            fract32 delayed = tap(s, delay, ch);
            /* The negative feedback sharpens the odd passbands; the zero at DC stays fixed. */
            fract32 state = (dry >> 3) - opz_mul_q31(delayed, feedback);
            s->line[s->write][ch] = (int16_t)(state >> 16);
            if (mix) {
                fract32 wet = (state >> 1) - (delayed >> 1);
                *x = opz_add_q31(opz_mul_q31(dry, OPZ_ONE - mix), opz_mul_q31(gain_wet(wet, boost), mix));
            }
        }
        s->write = (s->write + 1) & (RING - 1);
        if (s->filled < RING - 1) s->filled++;
    }
}

OPZ_EXPORTS_FX();
