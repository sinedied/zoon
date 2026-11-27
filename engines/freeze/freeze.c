#include "opz_dsp.h"

#define RING 4094u
#define GRAIN 2048u
#define HOP (GRAIN / 2)
#define MARK 0x66727a65u
#define HOLD_IN 0x70000000
#define HOLD_OUT 0x68000000

typedef struct Pool {
    uint32_t first;
    int16_t line[RING][2];
    uint32_t last;
} Pool;

typedef struct State {
    Pool *pool;
    uint32_t write, filled, phase, head[2], slice;
    fract32 mix;
    uint8_t held;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "FX state too large");
_Static_assert(sizeof(Pool) <= 16 * 1024, "master effect pool too large");

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version; (void)cb;
    *memRequest = sizeof(Pool);
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->pool = mem;
    s->pool->first = s->pool->last = MARK;
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

static uint32_t wrap(uint32_t i)
{
    return i >= RING ? i - RING : i;
}

static uint32_t grain_start(State *s, uint32_t lag)
{
    if (!s->held) return wrap(s->write + RING - lag);
    /* Vary the start within the captured slice; leave writer clearance when the hold lets go. */
    s->slice = (s->slice + 643u) & (HOP - 1u);
    return wrap(s->write + HOP + s->slice);
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend; (void)out; (void)gain;
    State *s = state;
    Pool *pool = s->pool;
    if (pool->first != MARK || pool->last != MARK) {
        /* Third STOP clears the pool front to back without init. Don't read it mid-clear. */
        opz_clear(s, sizeof(State));
        s->pool = pool;
        if (!pool->first && !pool->last) pool->first = pool->last = MARK;
        return;
    }

    fract32 amount = opz_param_q31(params[OPZ_P_P1]), mix = s->mix;
    if (!amount && !mix) {
        s->filled = s->phase = s->held = 0;
        return;
    }
    if (amount <= HOLD_OUT) s->held = 0;
    else if (amount >= HOLD_IN && s->filled == RING) s->held = 1;
    fract32 target = s->held ? OPZ_ONE : opz_mul_q31(amount, 0x65000000);
    if (s->filled < RING) target = 0;
    fract32 change = target - mix;
    fract32 move = change > -128 && change < 128 ? change : change / 6;
    fract32 step = move / OPZ_BLOCK_FRAMES;
    s->mix = mix + move;

    fract32 *x = (fract32 *)in;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, x += 2) {
        mix += step;
        if (!s->held) {
            pool->line[s->write][0] = (int16_t)(x[0] >> 16);
            pool->line[s->write][1] = (int16_t)(x[1] >> 16);
            s->write = wrap(s->write + 1u);
        }
        if (s->filled < RING) {
            if (++s->filled == RING) s->head[1] = wrap(s->write + RING - 1728u - HOP);
            continue;
        }
        uint32_t p = s->phase, q = (p + HOP) & (GRAIN - 1u);
        if (!p) s->head[0] = grain_start(s, 2304u);
        if (!q) s->head[1] = grain_start(s, 1728u);
        uint32_t a = wrap(s->head[0] + p), b = wrap(s->head[1] + q);
        int32_t w = (int32_t)(p < HOP ? p : GRAIN - p);
        if (mix) {
            for (int ch = 0; ch < 2; ch++) {
                fract32 wet = (pool->line[a][ch] * w + pool->line[b][ch] * ((int32_t)HOP - w)) * 64;
                x[ch] = opz_add_q31(opz_mul_q31(x[ch], OPZ_ONE - mix), opz_mul_q31(wet, mix));
            }
        }
        s->phase = (p + 1u) & (GRAIN - 1u);
    }
}

OPZ_EXPORTS_FX();
