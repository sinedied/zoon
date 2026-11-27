#include "opz_dsp.h"
#include "opz_tweak.h"

typedef struct State {
    fract32 amount, low[2];
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "FX state too large");

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version; (void)cb;
    *memRequest = 0;
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)mem; (void)scratch;
    opz_clear(state, sizeof(State));
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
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
    int32_t range = (int32_t)(opz_exp2_q16(opz_tweak(OPZ_TWEAK_BOOST_RANGE) * 10885 / 10) << 10) - 0x05800000;

    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        amount += step;
        fract32 curve = opz_mul_q31(amount, amount);
        fract32 drive = 0x05800000 + opz_mul_q31(curve, range); /* pre-clip gain in Q26 */
        fract32 trim = 0x78000000 - opz_mul_q31(amount, 0x54000000) -
                       (opz_mul_q31(amount, OPZ_ONE - amount) >> 2);
        fract32 mix = opz_shl_q31(amount, 2);
        for (int ch = 0; ch < 2; ch++, x++) {
            fract32 dry = *x, base = dry >> 2;
            fract32 low = opz_onepole(&s->low[ch], base, 0x0b800000); /* about 660 Hz */
            fract32 tilt = base + (opz_mul_q31(amount, base - low) >> 1);
            fract32 clip = opz_shl_q31(opz_mul_q31(tilt, drive), 7);
            if (clip < -0x64000000) clip = -0x64000000;
            fract32 wet = opz_mul_q31(clip + ((opz_clip(clip) - clip) >> 2), trim);
            *x = opz_add_q31(opz_mul_q31(dry, OPZ_ONE - mix), opz_mul_q31(wet, mix));
        }
    }

    if (!target) s->low[0] = s->low[1] = 0;
}

OPZ_EXPORTS_FX();
