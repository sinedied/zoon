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
    uint32_t write, filled, head[2], frac[2], rng;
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
    s->rng = 0x9e3779b9u;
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

/* Per-block grain placement, in frames: the lags of the two alternating grains, the random extra, and the limits
 * that keep a pitched grain's read head between the write head and the oldest frame for its whole life. */
typedef struct Placement {
    uint32_t lag[2], scatter, lowest, highest;
} Placement;

/* Hundredths of a millisecond to frames, rounded. */
static uint32_t frames(int32_t hundredths)
{
    return ((uint32_t)hundredths * 441u + 500u) / 1000u;
}

static uint32_t grain_start(State *s, const Placement *p)
{
    uint32_t lag = p->lag[s->front];
    if (p->scatter) lag += ((uint32_t)opz_noise(&s->rng) >> 16) * p->scatter >> 16;
    if (lag < p->lowest) lag = p->lowest;
    if (lag > p->highest) lag = p->highest;
    return wrap(s->write + RING - lag);
}

/* A frame `frac` (Q16) of the way to the next, newer one: int16 scale. */
static int32_t sample(const Pool *pool, uint32_t i, uint32_t frac, int ch)
{
    int32_t first = pool->line[i][ch];
    if (!frac) return first;
    int32_t next = pool->line[wrap(i + 1u)][ch];
    return first + (((next - first) * (int32_t)(frac >> 1)) >> 15);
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
    uint32_t rate = opz_exp2_q16(opz_tweak(OPZ_TWEAK_PITCH) * 65536 / 120); /* Q16, 1.0 at 0 */
    uint32_t stereo = frames(opz_tweak(OPZ_TWEAK_STEREO));
    fract32 feedback = opz_tweak(OPZ_TWEAK_FEEDBACK) * (OPZ_ONE / 100);
    Placement place;
    place.lag[1] = frames(opz_tweak(OPZ_TWEAK_DELAY));
    place.lag[0] = place.lag[1] + frames(opz_tweak(OPZ_TWEAK_ALTERNATE));
    place.scatter = frames(opz_tweak(OPZ_TWEAK_SCATTER));
    /* A grain plays two hops: at a higher pitch its head gains on the write head, at a lower one it falls back. */
    uint32_t life = 2u * hop;
    place.lowest = 2u + (rate > 65536u ? opz_mul_u32_shr16(life, rate - 65536u) + 1u : 0u);
    place.highest = RING - 2u - stereo - (rate < 65536u ? opz_mul_u32_shr16(life, 65536u - rate) + 1u : 0u);

    fract32 *x = (fract32 *)in;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, x += 2) {
        mix += step;
        uint32_t slot = s->write;
        pool->line[slot][0] = (int16_t)(x[0] >> 16);
        pool->line[slot][1] = (int16_t)(x[1] >> 16);
        s->write = wrap(slot + 1u);
        if (s->filled < RING) {
            if (++s->filled == RING) {
                s->front = 1;
                s->head[1] = grain_start(s, &place);
                s->frac[1] = 0;
            }
            continue;
        }
        /* Swap at a window boundary so changing grain time never jumps a sounding read head. */
        if (!s->remaining) {
            s->front ^= 1u;
            s->head[s->front] = grain_start(s, &place);
            s->frac[s->front] = 0;
            s->remaining = hop;
            s->fade = 0;
            s->fade_step = fade_step;
        }
        uint32_t a = s->head[s->front], b = s->head[s->front ^ 1u];
        uint32_t fa = s->frac[s->front], fb = s->frac[s->front ^ 1u];
        int32_t w = (int32_t)(s->fade >> 16);
        if (mix || feedback) {
            for (int ch = 0; ch < 2; ch++) {
                /* The right channel's grains can trail the left's for width. */
                uint32_t ra = ch ? wrap(a + RING - stereo) : a, rb = ch ? wrap(b + RING - stereo) : b;
                fract32 grain = (sample(pool, ra, fa, ch) * w + sample(pool, rb, fb, ch) * (WINDOW - w)) * 64;
                /* Feed the grains back in after reading, so a grain never hears itself in the same frame. */
                if (feedback) pool->line[slot][ch] = (int16_t)(opz_add_q31(x[ch], opz_mul_q31(grain, feedback)) >> 16);
                if (mix) x[ch] = opz_add_q31(opz_mul_q31(x[ch], OPZ_ONE - mix), opz_mul_q31(grain, mix));
            }
        }
        fa += rate;
        fb += rate;
        s->head[s->front] = wrap(a + (fa >> 16));
        s->head[s->front ^ 1u] = wrap(b + (fb >> 16));
        s->frac[s->front] = fa & 0xffffu;
        s->frac[s->front ^ 1u] = fb & 0xffffu;
        s->fade += s->fade_step;
        --s->remaining;
    }
}

OPZ_EXPORTS_FX();
