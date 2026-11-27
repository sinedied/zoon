#include "opz_dsp.h"
#include "opz_tweak.h"

#define RING 256u
#define UNITY 0x10000000 /* an auto makeup of 1, stored at an eighth */
#define GATE 2048        /* the detector's energy for about -54 dBFS: quieter holds the auto makeup */

/* A rough K-weighting (100 Hz high-pass, +4 dB shelf above 1.5 kHz) of the mid signal, for loudness. */
typedef struct Weigh {
    fract32 low, shelf;
} Weigh;

typedef struct State {
    int16_t (*line)[2];
    uint32_t write, filled, wow, flutter, events, rng;
    fract32 envelope, gain, low[2];
    fract32 tone, wow_depth, flutter_depth, crackle, worn;
    fract32 pop, decay, surface, rumble;
    Weigh weigh[2];           /* the dry mix, Vinyl's output before the crackle */
    int32_t dry_avg, wet_avg; /* their mean energy a block, smoothed over ~0.37 s */
    fract32 makeup, goal;     /* the auto makeup now and at the end of this block */
    uint8_t active;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "FX state too large");

static const ModuleCallbackInterface *s_cb;

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = RING * 2 * sizeof(int16_t);
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->line = mem;
    s->events = 0x60b1ed29u;
    s->rng = 0xa39e27c5u;
    s->gain = 0x40000000;
    s->makeup = s->goal = UNITY;
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

static fract32 read_half(const State *s, uint32_t delay, int ch, fract32 dry)
{
    uint32_t age = delay >> 16, a = (s->write - age) & (RING - 1);
    uint32_t frac = delay & 0xffffu;
    fract32 first = age ? (int32_t)s->line[a][ch] * 32768 : dry >> 1;
    if (!frac) return first;
    fract32 next = (int32_t)s->line[(a - 1) & (RING - 1)][ch] * 32768;
    return opz_lerp(first, next, (fract32)(frac << 15));
}

static uint32_t db_gain(int32_t tenths)
{
    return opz_exp2_q16(tenths * 108853 / 100); /* log2(10) * 2^16 / 200, result Q16 */
}

static fract32 comp_rate(int32_t tenths)
{
    /* 1 - exp(-block duration / time constant), in tenths of a millisecond. */
    uint32_t e = tenths ? opz_exp2_q16(-1372132 / tenths) : 0;
    return e ? (fract32)((65536u - e) << 15) : OPZ_ONE;
}

static fract32 comp_curve(fract32 makeup, fract32 threshold, fract32 env, uint32_t ratio)
{
    if (env <= threshold || ratio == 100) return makeup;

    /* Blend a limiter with the uncompressed signal. Its slope just above threshold is 1/ratio. */
    uint32_t gain = (uint32_t)makeup;
    /* Split gain * 100 / ratio so the numerator fits in 32 bits. */
    fract32 floor = (fract32)((gain / ratio) * 100u + ((gain % ratio) * 100u) / ratio);
    fract32 hold = (fract32)((uint32_t)(threshold >> 16) * opz_div_one_by((uint32_t)env >> 16));
    return floor + opz_mul_q31(hold, makeup - floor);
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

/* The makeup (Q31, at an eighth) that brings the output's loudness `wet` to the dry mix's `dry`, from -6 to +18 dB;
 * `held` through silence. Per block. */
static fract32 match(int32_t dry, int32_t wet, fract32 held)
{
    if (dry < GATE || wet < GATE) return held;
    uint32_t d = (uint32_t)dry, w = (uint32_t)wet;
    int k = opz_norm32((int32_t)(d > w ? d : w));
    d <<= k;
    w <<= k;
    uint32_t q = w >> 12 ? d / (w >> 12) : 1u << 18; /* energy ratio, Q12 */
    if (q > 1u << 18) q = 1u << 18;
    uint32_t g = isqrt(q << 12); /* amplitude, Q12 */
    if (g < 2048u) g = 2048u;
    if (g > 32525u) g = 32525u;
    return (fract32)(g << 16);
}

static fract32 comp_gain(State *s, fract32 peak)
{
    int32_t threshold_db = opz_tweak(OPZ_TWEAK_THRESHOLD);
    uint32_t ratio = (uint32_t)opz_tweak(OPZ_TWEAK_RATIO);
    int32_t attack_tenths = opz_tweak(OPZ_TWEAK_ATTACK), release_tenths = opz_tweak(OPZ_TWEAK_RELEASE);
    /* Keep the original coefficients at the displayed defaults, which round to one decimal place. */
    fract32 threshold = threshold_db == 0 ? OPZ_ONE :
                        threshold_db == -209 ? 0x0b800000 : (fract32)(db_gain(threshold_db) << 15);
    fract32 attack = attack_tenths == 67 ? 0x19000000 : comp_rate(attack_tenths);
    fract32 release = release_tenths == 1644 ? 0x01200000 : comp_rate(release_tenths);
    fract32 env = opz_onepole(&s->envelope, peak, peak > s->envelope ? attack : release);

    fract32 makeup = 0x40000000; /* half scale; auto makes up after the whole chain, in renderFX */
    if (!opz_tweak(OPZ_TWEAK_MAKEUP_MODE)) {
        int32_t makeup_db = opz_tweak(OPZ_TWEAK_MAKEUP);
        makeup = makeup_db == 39 ? 0x64000000 : (fract32)(db_gain(makeup_db) << 14);
    }
    return comp_curve(makeup, threshold, env, ratio);
}

static fract32 percent(int value)
{
    return value == 100 ? OPZ_ONE : value * (OPZ_ONE / 100);
}

static fract32 wear_ramp(uint32_t wear, uint32_t start, uint32_t end)
{
    if (wear <= start) return 0;
    if (wear >= end) return OPZ_ONE;
    return (fract32)((((wear - start) << 16) / (end - start)) << 15);
}

static fract32 surface_noise(State *s, fract32 worn, fract32 level, fract32 density)
{
    if (!worn) {
        s->pop = s->surface = s->rumble = 0;
        return 0;
    }

    s->pop = opz_mul_q31(s->pop, s->decay);
    uint32_t random = (uint32_t)opz_noise(&s->events) >> 1;
    if (random < (uint32_t)opz_mul_q31(worn, density)) {
        uint32_t shape = (uint32_t)opz_noise(&s->rng);
        fract32 size = (fract32)(shape >> 1);
        /* More small ticks than loud pops; each has its own polarity and decay. */
        fract32 strength = 0x01800000 + (opz_mul_q31(size, size) >> 2);
        if (strength > opz_abs_q31(s->pop)) {
            s->pop = shape & 1u ? strength : -strength;
            s->decay = 0x76800000 + (fract32)(((shape >> 8) & 63u) << 21);
        }
    }

    /* A short, noisy tail through a band-limited pickup response, not a raw digital impulse. */
    fract32 grit = opz_mul_q31(opz_noise(&s->rng), opz_abs_q31(s->pop) >> 2);
    fract32 body = opz_onepole(&s->surface, s->pop + grit, 0x18000000);
    fract32 pop = body - opz_onepole(&s->rumble, body, 0x06800000);
    return opz_mul_q31(pop, opz_mul_q31(worn, level));
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend; (void)out; (void)gain;
    State *s = state;
    fract32 *x = (fract32 *)in;
    /* Q16 bins keep bytes 128 and 192 on the same boundary despite host smoothing's rounding. */
    uint32_t wear = (uint32_t)opz_param_u16(params[OPZ_P_P1]);
    if (!wear && !s->active) return;
    s->active = wear != 0;
    uint32_t half_wear = (uint32_t)opz_param_u16(opz_param_from_byte(128));
    uint32_t three_quarters = (uint32_t)opz_param_u16(opz_param_from_byte(192));
    fract32 character = wear_ramp(wear, 0, half_wear);
    fract32 warp = wear_ramp(wear, half_wear, three_quarters);

    fract32 peak = 0;
    for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) {
        fract32 mag = opz_abs_q31(x[i]);
        if (mag > peak) peak = mag;
    }
    fract32 strength = opz_mul_q31(character, percent(opz_tweak(OPZ_TWEAK_COMPRESSION)));
    fract32 level = s->gain, wanted = opz_lerp(0x40000000, comp_gain(s, peak), strength);
    fract32 dlevel = (wanted - level) / OPZ_BLOCK_FRAMES;
    s->gain = wanted;

    fract32 tone = s->tone, wow = s->wow_depth, flutter = s->flutter_depth, crackle = s->crackle, worn = s->worn;
    s->tone = opz_mul_q31(character, opz_mul_q31(0x68000000, percent(opz_tweak(OPZ_TWEAK_TONE))));
    s->wow_depth = opz_mul_q31(warp, opz_tweak(OPZ_TWEAK_WOW) * (82 << 16) / 100);
    s->flutter_depth = opz_mul_q31(warp, opz_tweak(OPZ_TWEAK_FLUTTER) * (10 << 16) / 100);
    s->crackle = percent(opz_tweak(OPZ_TWEAK_CRACKLE));
    s->worn = wear_ramp(wear, three_quarters, UINT16_MAX);
    fract32 dtone = (s->tone - tone) / OPZ_BLOCK_FRAMES, dwow = (s->wow_depth - wow) / OPZ_BLOCK_FRAMES;
    fract32 dflutter = (s->flutter_depth - flutter) / OPZ_BLOCK_FRAMES, dcrackle = (s->crackle - crackle) / OPZ_BLOCK_FRAMES;
    fract32 dworn = (s->worn - worn) / OPZ_BLOCK_FRAMES;
    fract32 density = opz_tweak(OPZ_TWEAK_DENSITY) * (0x80000000u / 44100u);
    int playing = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_PLAYING, 0)) > 0;
    if (!playing) s->pop = s->surface = s->rumble = 0;
    int automatic = opz_tweak(OPZ_TWEAK_MAKEUP_MODE);
    if (!automatic) s->makeup = s->goal = UNITY;
    fract32 makeup = s->makeup, dmakeup = (s->goal - makeup) / OPZ_BLOCK_FRAMES;
    /* Eased in over the first sixteenth of Wear, so its return to zero always meets the dry mix. */
    fract32 ease = opz_shl_q31(character, 3);
    int32_t dry_sum = 0, wet_sum = 0;

    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, x += 2) {
        level += dlevel;
        tone += dtone;
        wow += dwow;
        flutter += dflutter;
        crackle += dcrackle;
        worn += dworn;
        s->line[s->write][0] = (int16_t)(x[0] >> 16);
        s->line[s->write][1] = (int16_t)(x[1] >> 16);
        s->wow += 54106u;      /* one turn at 33 1/3 RPM */
        s->flutter += 700000u;
        fract32 wobble = wow + flutter + opz_mul_q31(opz_sine(s->wow), wow) +
                         opz_mul_q31(opz_sine(s->flutter), flutter);
        uint32_t delay = (uint32_t)wobble;
        uint32_t ready = s->filled << 16;
        if (delay > ready) delay = ready;
        fract32 half[2] = { read_half(s, delay, 0, x[0]), read_half(s, delay, 1, x[1]) };
        s->write = (s->write + 1u) & (RING - 1);
        if (s->filled < RING - 1) s->filled++;

        fract32 dust = playing ? surface_noise(s, worn, crackle, density) : 0;
        fract32 y[2];
        for (int ch = 0; ch < 2; ch++) {
            fract32 low = opz_onepole(&s->low[ch], half[ch], 0x46e2e4af); /* 6 kHz at 44.1 kHz */
            fract32 soft = opz_lerp(half[ch], low, tone);
            y[ch] = opz_shl_q31(opz_mul_q31(soft, level), 2);
        }
        if (automatic) {
            dry_sum += weigh(&s->weigh[0], x[0], x[1]);
            wet_sum += weigh(&s->weigh[1], y[0], y[1]);
            makeup += dmakeup;
            fract32 g = UNITY + opz_mul_q31(makeup - UNITY, ease);
            y[0] = opz_shl_q31(opz_mul_q31(y[0], g), 3);
            y[1] = opz_shl_q31(opz_mul_q31(y[1], g), 3);
        }
        x[0] = opz_add_q31(y[0], dust);
        x[1] = opz_add_q31(y[1], dust - (dust >> 2));
    }

    if (automatic && wear) {
        /* Auto makeup: Vinyl's output (compression and tone together, not the crackle) keeps the dry mix's loudness,
         * followed over 0.37 s and held through silence. */
        s->dry_avg += (dry_sum - s->dry_avg) >> 8;
        s->wet_avg += (wet_sum - s->wet_avg) >> 8;
        s->makeup = s->goal;
        s->goal = match(s->dry_avg, s->wet_avg, s->goal);
    }

    if (!wear) {
        s->filled = 0;
        s->envelope = s->low[0] = s->low[1] = 0;
        s->gain = 0x40000000;
        opz_clear(s->weigh, sizeof s->weigh);
        s->dry_avg = s->wet_avg = 0;
        s->makeup = s->goal = UNITY;
    }
}

OPZ_EXPORTS_FX();
