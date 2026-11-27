#include "opz_dsp.h"
#include "opz_tweak.h"

#define UNITY 0x20000000 /* a gain of 1, stored at a quarter */
#define GATE 2048        /* the detector's energy for about -54 dBFS: quieter holds the auto level */

/* A rough K-weighting (100 Hz high-pass, +4 dB shelf above 1.5 kHz) of the mid signal, for loudness. */
typedef struct Weigh {
    fract32 low, shelf;
} Weigh;

typedef struct State {
    fract32 amount, low[2];
    Weigh weigh[2];           /* the dry mix, the drive */
    int32_t dry_avg, wet_avg; /* their mean energy a block, smoothed over ~0.19 s */
    int32_t dry_fast, wet_fast; /* and over 12 ms */
    fract32 gain, goal;       /* the auto level now and at the end of this block */
    uint32_t boost;           /* the boost the last block used */
    int32_t moving;           /* blocks left of the fast detector, after P1 or the boost moved */
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "FX state too large");

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version; (void)cb;
    *memRequest = 0;
    return 1;
}

static void rest(State *s)
{
    s->low[0] = s->low[1] = 0;
    opz_clear(s->weigh, sizeof s->weigh);
    s->dry_avg = s->wet_avg = s->dry_fast = s->wet_fast = 0;
    s->gain = s->goal = UNITY;
    s->moving = 0;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)mem; (void)scratch;
    opz_clear(state, sizeof(State));
    rest(state);
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

static uint32_t isqrt(uint32_t v)
{
    uint32_t root = 0, bit = 1u << 30;
    while (bit > v) bit >>= 2;
    while (bit) {
        if (v >= root + bit) {
            v -= root + bit;
            root = (root >> 1) + bit;
        } else {
            root >>= 1;
        }
        bit >>= 2;
    }
    return root;
}

/* A frame's weighted energy, / 64 so a block's sum is its mean. */
static int32_t weigh(Weigh *k, fract32 l, fract32 r)
{
    fract32 m = (l >> 2) + (r >> 2);
    fract32 hp = opz_sub_q31(m, opz_onepole(&k->low, m, 0x01cfc000));
    fract32 hi = opz_sub_q31(hp, opz_onepole(&k->shelf, hp, 0x18a40000));
    fract32 v = opz_add_q31(hp, opz_mul_q31(hi, 0x4ae147ae));
    return (int32_t)((uint32_t)opz_mul_q31(v, v) >> 6);
}

/* The gain (Q31, at a quarter) that brings the drive's loudness `wet` to the dry mix's `dry` times `allow` (Q16),
 * between `lowest` and `highest` (Q13); `held` through silence. Per block. */
static fract32 match(int32_t dry, int32_t wet, fract32 held, uint32_t allow, uint32_t lowest, uint32_t highest)
{
    if (dry < GATE || wet < GATE) return held;
    uint32_t d = (uint32_t)dry, w = (uint32_t)wet;
    int k = opz_norm32((int32_t)(d > w ? d : w));
    d <<= k;
    w <<= k;
    uint32_t q = w >> 12 ? d / (w >> 12) : 65536u; /* energy ratio, Q12 */
    if (q > 65536u) q = 65536u;
    uint32_t g = opz_mul_u32_shr16(isqrt(q << 14), allow); /* amplitude, Q13 */
    if (g < lowest) g = lowest;
    if (g > highest) g = highest;
    return (fract32)(g << 16);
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
    uint32_t max_gain = opz_exp2_q16(opz_tweak(OPZ_TWEAK_BOOST_RANGE) * 10885 / 10);
    /* A common scale for both gains: keep the original Q26 precision until the boost needs more headroom. */
    int scale = opz_norm32((int32_t)max_gain);
    if (scale > 10) scale = 10;
    fract32 start = 0x16000 << scale; /* 1.375 in Q16 + scale */
    fract32 range = (fract32)(max_gain << scale) - start;
    int automatic = opz_tweak(OPZ_TWEAK_LEVEL);
    if (!automatic) s->gain = s->goal = UNITY;
    fract32 level = s->gain, dlevel = (s->goal - level) / OPZ_BLOCK_FRAMES;
    int32_t dry_sum = 0, wet_sum = 0;

    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, x += 2) {
        amount += step;
        fract32 curve = opz_mul_q31(amount, amount);
        fract32 drive = start + opz_mul_q31(curve, range);
        fract32 trim = 0x78000000 - opz_mul_q31(amount, 0x54000000) -
                       (opz_mul_q31(amount, OPZ_ONE - amount) >> 2);
        fract32 mix = opz_shl_q31(amount, 2);
        fract32 dry[2] = { x[0], x[1] }, wet[2];
        for (int ch = 0; ch < 2; ch++) {
            fract32 base = dry[ch] >> 2;
            fract32 low = opz_onepole(&s->low[ch], base, 0x0b800000); /* about 660 Hz */
            fract32 tilt = base + (opz_mul_q31(amount, base - low) >> 1);
            fract32 clip = opz_shl_q31(opz_mul_q31(tilt, drive), 17 - scale);
            if (clip < -0x64000000) clip = -0x64000000;
            wet[ch] = opz_mul_q31(clip + ((opz_clip(clip) - clip) >> 2), trim);
        }
        if (automatic) {
            /* Only the drive is levelled, so it fades out with the mix and P1 0 meets the dry mix. */
            dry_sum += weigh(&s->weigh[0], dry[0], dry[1]);
            wet_sum += weigh(&s->weigh[1], wet[0], wet[1]);
            level += dlevel;
            wet[0] = opz_shl_q31(opz_mul_q31(wet[0], level), 2);
            wet[1] = opz_shl_q31(opz_mul_q31(wet[1], level), 2);
        }
        for (int ch = 0; ch < 2; ch++) x[ch] = opz_add_q31(opz_mul_q31(dry[ch], OPZ_ONE - mix), opz_mul_q31(wet[ch], mix));
    }

    if (!target) {
        rest(s);
    } else if (automatic) {
        /* Auto level: the drive may make the mix up to Loudness louder than the dry mix, never more, down to -30 dB.
         * It follows 0.19 s of the mix; while P1 or the boost moves, also 12 ms whenever that gives less gain, so a
         * turn never blasts. (The fast one alone would let every clipped kick through louder.) */
        fract32 moved = step * OPZ_BLOCK_FRAMES;
        if (moved > 0x00100000 || moved < -0x00100000 || max_gain != s->boost) s->moving = 64;
        s->boost = max_gain;
        s->dry_avg += (dry_sum - s->dry_avg) >> 7;
        s->wet_avg += (wet_sum - s->wet_avg) >> 7;
        s->dry_fast += (dry_sum - s->dry_fast) >> 3;
        s->wet_fast += (wet_sum - s->wet_fast) >> 3;
        uint32_t allow = opz_exp2_q16(opz_tweak(OPZ_TWEAK_LOUDNESS) * 10885 / 10);
        s->gain = s->goal;
        fract32 goal = match(s->dry_avg, s->wet_avg, s->goal, allow, 259u, 8192u);
        if (s->moving > 0) {
            fract32 quick = match(s->dry_fast, s->wet_fast, goal, allow, 259u, 8192u);
            if (quick < goal) goal = quick;
            s->moving--;
        }
        s->goal = goal;
    }
}

OPZ_EXPORTS_FX();
