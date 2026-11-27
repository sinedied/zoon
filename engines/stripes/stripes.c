#include "opz_dsp.h"
#include "opz_tweak.h"

/*
 * A side band filter after Roland's published structure (JPH064076A, JP2003167579A): a two-pole state-variable
 * filter whose one-sample delays are N-sample delay lines. Its response repeats around every multiple of 44.1 kHz / N:
 * the low-pass tap passes a band at each harmonic, the band-pass tap a pair beside each one.
 */

#define RING 1024u
#define MASK (RING - 1u)
#define FADE_IN 0x08000000 /* the first sixteenth of P1 fades the filter in */
#define KNEE (1 << 23)     /* -6 dBFS at the output, before the x128 below */
#define GATE (1 << 21)     /* about -54 dBFS of the dry mix: quieter holds the auto level */

typedef struct State {
    int32_t (*line)[4]; /* per frame: low-pass L, R, band-pass L, R */
    uint32_t write, filled, delay;
    fract32 mix, damp[4];
    int32_t dry_avg, wet_avg; /* mean |x| >> 8 a block, smoothed over ~0.4 s */
    uint32_t makeup;          /* Q16, after the x8 input headroom */
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "FX state too large");

/* The longest delay of each range (low, mid, high): the band spacing at the start of P1's sweep. */
static const uint32_t k_longest[3] = { 1000u, 441u, 147u };

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version; (void)cb;
    *memRequest = RING * 4u * sizeof(int32_t);
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->line = mem;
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

static fract32 knee(fract32 y)
{
    fract32 mag = opz_abs_q31(y);
    if (mag <= KNEE) return y;
    mag = KNEE + ((mag - KNEE) >> 2);
    return y < 0 ? -mag : mag;
}

/* The line `age` frames back, `frac` (Q16) of the way to the frame before; silence where nothing was written yet. */
static fract32 tap(const State *s, uint32_t age, uint32_t frac, int column)
{
    uint32_t a = (s->write - age) & MASK;
    fract32 first = age <= s->filled ? s->line[a][column] : 0;
    if (!frac) return first;
    fract32 next = age < s->filled ? s->line[(a - 1u) & MASK][column] : 0;
    return opz_lerp(first, next, (fract32)(frac << 15));
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend; (void)out; (void)gain;
    State *s = state;
    fract32 *x = (fract32 *)in;
    fract32 amount = opz_param_q31(params[OPZ_P_P1]);
    fract32 target = amount >= FADE_IN ? OPZ_ONE : amount * 16;
    uint32_t longest = k_longest[opz_tweak(OPZ_TWEAK_RANGE)] << 16;
    /* f and q at half scale: f 0.9 (wide) .. 0.056 (narrow), q 1.41 (Butterworth) .. 0.2 (Q 5). */
    fract32 f = (fract32)opz_mul_u32_shr16(0x39999999u, opz_exp2_q16(-opz_tweak(OPZ_TWEAK_WIDTH) * 2621));
    fract32 q = 0x5a827999 - opz_tweak(OPZ_TWEAK_RESONANCE) * 13037000;
    /* Fixed makeup for the share of white noise the bands pass, about f / 2q, at most +12 dB. */
    uint32_t fixed = isqrt((uint32_t)q / ((uint32_t)f >> 17)) << 8;
    if (fixed > 0x40000u) fixed = 0x40000u;
    if (!target && !s->mix) {
        s->filled = 0;
        s->delay = longest;
        s->damp[0] = s->damp[1] = s->damp[2] = s->damp[3] = 0;
        s->dry_avg = s->wet_avg = 0;
        s->makeup = fixed;
        return;
    }

    /* P1 after the fade-in: four octaves of spacing, dense to sparse. */
    uint32_t wanted = longest;
    if (amount > FADE_IN) {
        int32_t travel = (amount - FADE_IN) / 30720; /* Q16 over the rest of the dial */
        wanted = opz_mul_u32_shr16(longest, opz_exp2_q16(-4 * travel));
    }
    int smooth = opz_tweak(OPZ_TWEAK_SWEEP);
    uint32_t delay = s->delay;
    int32_t rate = smooth ? ((int32_t)wanted - (int32_t)delay) / OPZ_BLOCK_FRAMES : 0;
    uint32_t steps = (wanted + 0x8000u) >> 16;
    s->delay = wanted;

    int automatic = opz_tweak(OPZ_TWEAK_LEVEL);
    if (!automatic) s->makeup = fixed;
    uint32_t level = opz_mul_u32_shr16(s->makeup, opz_exp2_q16(opz_tweak(OPZ_TWEAK_GAIN) * 10885)); /* Q16 */
    if (level > 0xfffffu) level = 0xfffffu;
    fract32 scale = (fract32)(level << 11); /* x 8 for the input headroom, / 128 before the knee */
    /* The one-pole coefficient from 1 (off) to 0.2 (about 1.5 kHz). */
    fract32 damping = OPZ_ONE - opz_tweak(OPZ_TWEAK_DARKEN) * 17179869;
    int original = opz_tweak(OPZ_TWEAK_ORIGINAL);
    fract32 dry_in = original == 100 ? OPZ_ONE : original * (OPZ_ONE / 100);
    int side = opz_tweak(OPZ_TWEAK_TAP);

    fract32 mix = s->mix, dm = (target - mix) / OPZ_BLOCK_FRAMES;
    s->mix = target;
    int32_t dry_sum = 0, wet_sum = 0;

    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, x += 2) {
        mix += dm;
        uint32_t age = steps, frac = 0;
        if (smooth) {
            delay = (uint32_t)((int32_t)delay + rate);
            age = delay >> 16;
            frac = delay & 0xffffu;
        }
        for (int ch = 0; ch < 2; ch++) {
            fract32 dry = x[ch];
            /* The 2001 patent's one-pole low-pass in both loops keeps the upper bands from ringing harshly. */
            fract32 dl = opz_onepole(&s->damp[ch], tap(s, age, frac, ch), damping);
            fract32 db = opz_onepole(&s->damp[ch + 2], tap(s, age, frac, ch + 2), damping);
            fract32 lp = opz_add_q31(dl, opz_shl_q31(opz_mul_q31(f, db), 1));
            fract32 hp = opz_sub_q31(opz_sub_q31(dry >> 3, lp), opz_shl_q31(opz_mul_q31(q, db), 1));
            fract32 bp = opz_add_q31(db, opz_shl_q31(opz_mul_q31(f, hp), 1));
            s->line[s->write][ch] = lp;
            s->line[s->write][ch + 2] = bp;
            fract32 band = side ? bp : lp;
            dry_sum += (int32_t)((uint32_t)opz_abs_q31(dry) >> 8);
            wet_sum += (int32_t)((uint32_t)opz_abs_q31(band) >> 8);
            fract32 wet = opz_shl_q31(knee(opz_mul_q31(band, scale)), 7);
            wet = opz_add_q31(wet, opz_mul_q31(dry, dry_in));
            x[ch] = opz_add_q31(opz_mul_q31(dry, OPZ_ONE - mix), opz_mul_q31(wet, mix));
        }
        s->write = (s->write + 1u) & MASK;
        if (s->filled < MASK) s->filled++;
    }

    /* Auto level: the filtered sound's long-term mean level matches the dry mix's, from -6 to +18 dB, held while the
     * mix is quiet so tails keep the last level. */
    s->dry_avg += (dry_sum - s->dry_avg) >> 8;
    s->wet_avg += (wet_sum - s->wet_avg) >> 8;
    uint32_t wet = (uint32_t)s->wet_avg >> 13;
    if (automatic && s->dry_avg > GATE && wet >= 16u) {
        uint32_t makeup = (uint32_t)s->dry_avg / wet; /* dry / (8 wet), Q16 */
        s->makeup = makeup < 0x8000u ? 0x8000u : makeup > 0x80000u ? 0x80000u : makeup;
    }
}

OPZ_EXPORTS_FX();
