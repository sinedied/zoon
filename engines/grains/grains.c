#include "opz_dsp.h"
#include "opz_tweak.h"

#define RING 4094u
#define HOP_FRAMES(ms) ((ms) * OPZ_SAMPLE_RATE / 2000u)
#define WINDOW 1024
#define MARK 0x66727a65u

typedef struct Pool {
    uint32_t first;
    int16_t line[RING][2];
    uint32_t last;
} Pool;

typedef struct State {
    Pool *pool;
    uint32_t write, filled, head[2];
    uint32_t remaining, fade, fade_step;
    fract32 mix;
    uint8_t front;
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

/* Grains alternate between replaying the mix from about 39 and 52 ms earlier. */
static uint32_t grain_start(const State *s)
{
    return wrap(s->write + RING - (s->front ? 1728u : 2304u));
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

    fract32 amount = opz_param_q31(params[OPZ_P_P1]);
    fract32 mix = s->mix;
    if (!amount && !mix) {
        s->filled = s->remaining = 0;
        return;
    }
    fract32 wet = opz_tweak(OPZ_TWEAK_MIX) * (OPZ_ONE / 100);
    fract32 target = s->filled == RING ? opz_mul_q31(amount, wet) : 0;
    fract32 change = target - mix;
    fract32 move = change > -128 && change < 128 ? change : change / 6;
    fract32 step = move / OPZ_BLOCK_FRAMES;
    s->mix = mix + move;

    uint32_t hop = HOP_FRAMES((uint32_t)opz_tweak(OPZ_TWEAK_GRAIN_TIME));
    uint32_t fade_step = (WINDOW << 16) / hop;
    fract32 *x = (fract32 *)in;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, x += 2) {
        mix += step;
        pool->line[s->write][0] = (int16_t)(x[0] >> 16);
        pool->line[s->write][1] = (int16_t)(x[1] >> 16);
        s->write = wrap(s->write + 1u);
        if (s->filled < RING) {
            if (++s->filled == RING) {
                s->head[1] = wrap(s->write + RING - 1728u);
                s->front = 1;
            }
            continue;
        }
        /* Swap at a window boundary so changing grain time never jumps a sounding read head. */
        if (!s->remaining) {
            s->front ^= 1u;
            s->head[s->front] = grain_start(s);
            s->remaining = hop;
            s->fade = 0;
            s->fade_step = fade_step;
        }
        uint32_t a = s->head[s->front], b = s->head[s->front ^ 1u];
        int32_t w = (int32_t)(s->fade >> 16);
        if (mix) {
            for (int ch = 0; ch < 2; ch++) {
                fract32 grain = (pool->line[a][ch] * w + pool->line[b][ch] * (WINDOW - w)) * 64;
                x[ch] = opz_add_q31(opz_mul_q31(x[ch], OPZ_ONE - mix), opz_mul_q31(grain, mix));
            }
        }
        s->head[s->front] = wrap(a + 1u);
        s->head[s->front ^ 1u] = wrap(b + 1u);
        s->fade += s->fade_step;
        --s->remaining;
    }
}

OPZ_EXPORTS_FX();
