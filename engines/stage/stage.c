#include "opz_dsp.h"
#include "opz_tweak.h"

/*
 * Stereo width for the whole mix, without touching its mono sum. Whatever Stage adds goes to the left channel and
 * comes off the right, as a side signal:
 * - first half of P1: the existing side signal above the crossover, raised up to Width;
 * - second half: Space, a diffuse copy of the mid signal above the crossover, through four allpass filters a few
 *   milliseconds long (like a small room's early reflections), so even a mono mix opens up.
 */

#define LINE 512u
#define MASK (LINE - 1u)
#define STAGES 4
#define DIFFUSION 0x4ccccccd /* 0.6 */

typedef struct Pool {
    fract32 line[STAGES][LINE];
} Pool;

typedef struct State {
    Pool *pool;
    uint32_t write, filled;
    fract32 amount, side_low[2], mid_low[2];
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "FX state too large");
_Static_assert(sizeof(Pool) <= 16 * 1024, "master effect pool too large");

/* Each allpass's delay at full Size, in frames (2.9, 4.8, 7.2 and 11 ms): primes, so their echoes never line up. */
static const uint32_t k_delay[STAGES] = { 127u, 211u, 317u, 487u };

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
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/* Two one-pole high-passes: what lies above the crossover. */
static fract32 high(fract32 x, fract32 low[2], fract32 a)
{
    x = opz_sub_q31(x, opz_onepole(&low[0], x, a));
    return opz_sub_q31(x, opz_onepole(&low[1], x, a));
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
        s->side_low[0] = s->side_low[1] = s->mid_low[0] = s->mid_low[1] = 0;
        return;
    }
    s->amount = target;

    fract32 crossover = opz_onepole_coef((uint32_t)opz_tweak(OPZ_TWEAK_CROSSOVER) * 97391u);
    /* Width - 1 at a quarter (100-400 %: 0-3), and Space, both at full P1's share of them. */
    fract32 widen = (opz_tweak(OPZ_TWEAK_WIDTH) - 100) * (OPZ_ONE / 400);
    fract32 space = opz_tweak(OPZ_TWEAK_SPACE) * (OPZ_ONE / 100);
    uint32_t size = (uint32_t)opz_tweak(OPZ_TWEAK_SIZE), delay[STAGES];
    for (int k = 0; k < STAGES; k++) {
        delay[k] = (k_delay[k] * size + 50u) / 100u;
        if (delay[k] < 1u) delay[k] = 1u;
    }
    Pool *pool = s->pool;

    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, x += 2) {
        amount += step;
        fract32 l = x[0], r = x[1];
        fract32 mid = (l >> 1) + (r >> 1), side = (l >> 1) - (r >> 1);
        fract32 sh = high(side, s->side_low, crossover), mh = high(mid, s->mid_low, crossover);

        /* The diffuser, at an eighth for headroom: w = in + g w[n - D], out = w[n - D] - g w. Lines read as silence
         * until written, so nothing is cleared when Stage comes back on. */
        fract32 v = mh >> 3;
        for (int k = 0; k < STAGES; k++) {
            fract32 old = delay[k] <= s->filled ? pool->line[k][(s->write - delay[k]) & MASK] : 0;
            fract32 w = opz_add_q31(v, opz_mul_q31(old, DIFFUSION));
            pool->line[k][s->write] = w;
            v = opz_sub_q31(old, opz_mul_q31(w, DIFFUSION));
        }
        s->write = (s->write + 1u) & MASK;
        if (s->filled < MASK) s->filled++;

        /* P1's first half raises the side signal to Width, its second half adds Space. */
        fract32 half = amount >= 0x40000000 ? OPZ_ONE : amount << 1;
        fract32 deep = amount > 0x40000000 ? (amount - 0x40000000) << 1 : 0;
        fract32 d = opz_shl_q31(opz_mul_q31(sh, opz_mul_q31(widen, half)), 2);
        d = opz_add_q31(d, opz_shl_q31(opz_mul_q31(v, opz_mul_q31(space, deep)), 3));
        d = fit_side(l, r, d);
        x[0] = l + d;
        x[1] = r - d;
    }
}

OPZ_EXPORTS_FX();
