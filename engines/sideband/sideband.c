#include "opz_dsp.h"
#include "opz_tweak.h"

#define RING 256u
#define GRAIN_RING 1024u
#define FADE_IN 0x08000000
#define START_DELAY (128u << 16)

typedef struct State {
    int16_t (*line)[2], (*grains)[2];
    uint32_t write, filled, delay;
    uint32_t grain_write, grain_filled, phase, rng;
    int32_t grain_age[2], grain_drift[2];
    fract32 mix, feedback, boost, grain;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "FX state too large");

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version; (void)cb;
    *memRequest = (RING + GRAIN_RING) * 2 * sizeof(int16_t);
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->line = mem;
    s->grains = s->line + RING;
    s->delay = START_DELAY;
    s->rng = 0xb31784f3u;
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

static fract32 tap(int16_t (*line)[2], uint32_t mask, uint32_t write, uint32_t filled, uint32_t delay, int ch)
{
    uint32_t age = delay >> 16;
    uint32_t a = (write - age) & mask, b = (a - 1) & mask;
    int32_t first = age <= filled ? line[a][ch] : 0;
    uint32_t frac = delay & 0xffffu;
    if (!frac) return first * 65536;
    int32_t next = age < filled ? line[b][ch] : 0;
    return first * (int32_t)(65536u - frac) + next * (int32_t)frac;
}

static void reset_grain(State *s, int head, int frames)
{
    uint32_t random = (uint32_t)opz_noise(&s->rng);
    s->grain_age[head] = ((frames / 2 + 8) << 16) + (int32_t)((random >> 24) * (uint32_t)frames * 64u);
    s->grain_drift[head] = (int32_t)((random >> 8) & 0xffffu) * 3 / 4 - 0x6000;
}

static uint32_t step_grain(State *s, int head)
{
    int32_t age = s->grain_age[head] + s->grain_drift[head];
    if (age < 65536) age = 65536;
    if (age > ((int32_t)GRAIN_RING - 2) << 16) age = ((int32_t)GRAIN_RING - 2) << 16;
    s->grain_age[head] = age;
    return (uint32_t)age;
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
        s->grain_filled = 0;
        s->phase = 0;
        s->feedback = feedback_target;
        s->boost = (OPZ_ONE - feedback_target) >> 2;
        s->grain = 0;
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
    fract32 grain = s->grain;
    int texture = opz_tweak(OPZ_TWEAK_GRAIN);
    fract32 grain_target = texture == 100 ? OPZ_ONE : texture * (OPZ_ONE / 100);
    fract32 dg = (grain_target - grain) / OPZ_BLOCK_FRAMES;
    int grain_frames = (opz_tweak(OPZ_TWEAK_GRAIN_TIME) * 441) / 10;
    uint32_t grain_inc = UINT32_MAX / (uint32_t)grain_frames + 1u;
    if (!s->grain_filled) {
        reset_grain(s, 0, grain_frames);
        reset_grain(s, 1, grain_frames);
    }
    s->mix = target;
    s->feedback = feedback_target;
    s->boost = boost_target;
    s->grain = grain_target;

    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        delay = (uint32_t)((int32_t)delay + rate);
        mix += dm;
        feedback += df;
        boost += db;
        grain += dg;
        uint32_t phase = s->phase + grain_inc;
        /* Restart each head when its triangular window is silent; both channels share the same grains. */
        if ((phase ^ s->phase) & 0x80000000u) reset_grain(s, phase >> 31, grain_frames);
        s->phase = phase;
        fract32 window = (fract32)(phase & 0x80000000u ? ~phase : phase);
        uint32_t age_a = step_grain(s, 0), age_b = step_grain(s, 1);
        for (int ch = 0; ch < 2; ch++, x++) {
            fract32 dry = *x;
            fract32 delayed = tap(s->line, RING - 1, s->write, s->filled, delay, ch);
            /* The negative feedback sharpens the odd passbands; the zero at DC stays fixed. */
            fract32 state = (dry >> 3) - opz_mul_q31(delayed, feedback);
            s->line[s->write][ch] = (int16_t)(state >> 16);
            fract32 wet = gain_wet((state >> 1) - (delayed >> 1), boost);
            s->grains[s->grain_write][ch] = (int16_t)(wet >> 16);
            if (grain) {
                fract32 a = tap(s->grains, GRAIN_RING - 1, s->grain_write, s->grain_filled, age_a, ch);
                fract32 b = tap(s->grains, GRAIN_RING - 1, s->grain_write, s->grain_filled, age_b, ch);
                fract32 grains = opz_add_q31(opz_mul_q31(a, window), opz_mul_q31(b, OPZ_ONE - window));
                wet = opz_add_q31(opz_mul_q31(wet, OPZ_ONE - grain), opz_mul_q31(grains, grain));
            }
            if (mix) {
                *x = opz_add_q31(opz_mul_q31(dry, OPZ_ONE - mix), opz_mul_q31(wet, mix));
            }
        }
        s->write = (s->write + 1) & (RING - 1);
        if (s->filled < RING - 1) s->filled++;
        s->grain_write = (s->grain_write + 1) & (GRAIN_RING - 1);
        if (s->grain_filled < GRAIN_RING - 1) s->grain_filled++;
    }
}

OPZ_EXPORTS_FX();
