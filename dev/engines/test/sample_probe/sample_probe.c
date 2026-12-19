/*
 * sample_probe: a test instrument for engine samples (dev/sdk/memory-slots.md § Sample plugs): it plays the slice
 * getSample gives for its plug's pack (init's arg2), so a recording tells whether an engine can read a user sample
 * and what the slice holds. Played through a sample plug (62999, the probe's) that names its pack.
 *
 *   P1  mode, latched at each note-on:
 *         0–63     sample  the slice at the note (C4 = its original speed) × its rate field, × its volume (clipped
 *                          at 1.0), TE's gains (opz_voice_gains) × the host envelope. One shot: silent past frames
 *         64–127   raw     the slice at one frame a sample, whatever the note and rate: its length as heard is frames
 *         128–191  loop    as sample, then loopStart..loopEnd over and over while the voice sounds (one shot when
 *                          the loop points are unusable)
 *         192–255  report  frames in tenths of a second, beeped at a fixed level: each digit that many 1 kHz beeps,
 *                          a 0 one long 500 Hz beep, a pause between digits (1 s: 1 beep, then a long one)
 *   P2  unused
 *
 * No slice: a fixed-level tone in every mode, 125 Hz when the plug has no pack (arg2 0), 250 Hz when getSample gave
 * NULL (the pack isn't loaded or has no such key), 500 Hz when the slice is unusable (no data, odd address, no frames).
 * Follows the engine contract except that P1 is latched and P2 does nothing: its scenarios say `allow p1 p2`.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_env.h"

enum { MODE_SAMPLE, MODE_RAW, MODE_LOOP, MODE_REPORT };
enum { TONE_NONE, TONE_NO_PACK, TONE_NO_SLICE, TONE_BAD_SLICE };

#define FIXED_AMP   0x20000000   /* −12 dBFS */
#define STEP_ONE    65536u       /* one frame a sample, Q16 */
#define STEP_MAX    (16u << 16)  /* four octaves up */
#define K_C4        43152u       /* 2^40 / opz_note_inc(60): pitch → frames a sample, 1.0 at C4 */
#define INC_125HZ   12173944u    /* f · 2^32 / 44100 */
#define INC_250HZ   24347887u
#define INC_HIGH    97391549u    /* 1 kHz */
#define INC_LOW     48695775u    /* 500 Hz */
#define BEEP        112u         /* blocks a beep slot, ~163 ms: a beep sounds for its first BEEP_ON */
#define BEEP_ON     48u
#define ZERO_SLOTS  3u           /* a 0: one long beep over this many beep slots */
#define GAP_SLOTS   3u           /* silent beep slots between digits */
#define REPORT_END  0xFFFFu

typedef struct State {
    const int16_t *data;
    uint32_t frames, loop_start, loop_end, rate;
    uint32_t idx, frac;          /* position: frame and Q16 fraction */
    uint32_t phase, pack;
    fract32 track_gain, amp;
    OpzGains gains;
    uint16_t at, in;             /* the report: beep slot, block within it */
    uint8_t mode, tone, busy, ndigits, digits[3];
} State;

_Static_assert(sizeof(State) <= OPZ_VOICE_STATE_BYTES, "the voice state must fit in OPZ_VOICE_STATE_BYTES");

static const ModuleCallbackInterface *s_cb;

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = 0;
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)mem;
    (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->track_gain = opz_track_gain(track);
    s->pack = arg2;
}

/* frames in tenths of a second, rounded ((frames · 951 + 2^21) >> 22 ≈ frames / 4410), as up to three digits. */
static void report_digits(State *s, uint32_t frames)
{
    uint32_t t = frames > 4400000u ? 999u : (frames * 951u + (1u << 21)) >> 22;
    if (t > 999u) t = 999u;
    uint8_t h = 0, d = 0, n = 0;
    while (t >= 100u) t -= 100u, h++;
    while (t >= 10u) t -= 10u, d++;
    if (h) s->digits[n++] = h;
    if (h || d) s->digits[n++] = d;
    s->digits[n++] = (uint8_t)t;
    s->ndigits = n;
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    State *s = state;
    s->busy = 1;
    __asm__ volatile("" ::: "memory");
    uint32_t p1 = params ? params[OPZ_P_P1] & 0x7fffffffu : 0;
    uint8_t mode = (uint8_t)(p1 >> 29), tone = TONE_NONE;
    const OpzSampleSlice *sl = 0;
    if (!s->pack) {
        tone = TONE_NO_PACK;
    } else {
        sl = s_cb->getSample((int)s->pack, (uint8_t)(note < 0 ? 0 : note > 127 ? 127 : note));
        if (!sl) tone = TONE_NO_SLICE;
        else if (!sl->data || ((uint32_t)sl->data & 1u) || !sl->frames) tone = TONE_BAD_SLICE;
    }
    fract32 amp = opz_mul_q31(opz_velocity_q31(velocity), s->track_gain);
    s->frames = 0;
    if (!tone) {
        uint32_t vol = sl->knobs & 0xffffu;
        amp = opz_mul_q31(amp, vol >= 8192u ? OPZ_ONE : (fract32)(vol << 18));
        s->data = sl->data;
        s->rate = sl->rate;
        s->loop_start = sl->loopStart;
        s->loop_end = sl->loopEnd > sl->frames ? sl->frames : sl->loopEnd;
        s->frames = sl->frames;
        report_digits(s, sl->frames);
    }
    s->amp = amp;
    s->mode = mode;
    s->tone = tone;
    s->idx = 0;
    s->frac = 0;
    s->phase = 0;
    s->at = 0;
    s->in = 0;
    s->gains.started = 0;
    __asm__ volatile("" ::: "memory");
    s->busy = 0;   /* last: render plays from its next block */
}

void onNoteOff(int note, void *state)
{
    (void)note;
    (void)state;
}

/* The report's tone in beep slot `at`, block `in` of it: 0 silent, else its phase step. */
static uint32_t report_tone(const State *s, uint32_t at, uint32_t in)
{
    for (uint32_t d = 0; d < s->ndigits && d < 3u; d++) {
        uint32_t n = s->digits[d];
        if (!n) {
            if (at < ZERO_SLOTS) return at + 1 < ZERO_SLOTS || in < BEEP_ON ? INC_LOW : 0;
            at -= ZERO_SLOTS;
        } else {
            if (at < n) return in < BEEP_ON ? INC_HIGH : 0;
            at -= n;
        }
        if (at < GAP_SLOTS) return 0;
        at -= GAP_SLOTS;
    }
    return 0;
}

/* A fixed-level tone (the diagnostic tones, the report) × the envelope: returns the envelope's level. */
static fract32 render_tone(fract32 *out, State *s, uint32_t inc, fract32 level, fract32 coef, fract32 step)
{
    fract32 g = inc ? FIXED_AMP : 0;
    uint32_t ph = s->phase;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        fract32 y = opz_mul_q31(opz_mul_q31(opz_sine(ph), level), g);
        out[2 * i] = opz_add_q31(out[2 * i], y);
        out[2 * i + 1] = opz_add_q31(out[2 * i + 1], y);
        level = opz_env_tick(level, coef, step);
        ph += inc;
    }
    s->phase = ph;
    return level;
}

void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    (void)pitchSlope;
    State *s = state;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE || s->busy) return;
    s_cb->updateParametersADSR(env, params[OPZ_P_ATTACK], params[OPZ_P_DECAY], params[OPZ_P_SUSTAIN],
                               params[OPZ_P_RELEASE]);
    fract32 level = OPZ_ADSR_LEVEL(env), coef = OPZ_ADSR_COEF(env), step = OPZ_ADSR_STEP(env);

    if (s->tone || s->mode == MODE_REPORT) {
        uint32_t inc = s->tone == TONE_NO_PACK    ? INC_125HZ
                       : s->tone == TONE_NO_SLICE ? INC_250HZ
                       : s->tone                  ? INC_LOW
                                                  : report_tone(s, s->at, s->in);
        if (!s->tone && ++s->in >= BEEP) {
            s->in = 0;
            if (s->at < REPORT_END) s->at++;
        }
        OPZ_ADSR_LEVEL(env) = render_tone(out, s, inc, level, coef, step);
        return;
    }

    uint32_t inc = pitch > 0x7fffffffu ? 0x7fffffffu : pitch;
    fract32 dl = 0, dr = 0;
    opz_voice_gains(&s->gains, params, s->amp, opz_key_gain(inc), &dl, &dr);
    fract32 gl = s->gains.l, gr = s->gains.r;

    uint32_t adv = STEP_ONE;
    if (s->mode != MODE_RAW) {
        adv = opz_mul_u32_shr16(inc, K_C4) >> 8;
        adv = opz_mul_u32_shr16_sat(adv, s->rate >> 11);   /* rate in Q16: OPZ_SLICE_RATE_UNITY → 1.0 */
        if (adv > STEP_MAX) adv = STEP_MAX;
    }
    uint32_t adv_i = adv >> 16, adv_f = adv & 0xffffu;
    const int16_t *data = s->data;
    uint32_t frames = data ? s->frames : 0, idx = s->idx, frac = s->frac;   /* data NULL: a torn note-on */
    uint32_t lo = s->loop_start, hi = s->loop_end;
    int loop = s->mode == MODE_LOOP && hi > lo && hi - lo > 1u;

    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        fract32 x = 0;
        if (idx < frames) {
            int32_t a = data[idx], b = idx + 1u < frames ? data[idx + 1u] : a;
            /* a + (b − a) · frac in Q31: the product may wrap, the sum lands between a and b */
            x = (fract32)(((uint32_t)a << 16) + (uint32_t)(b - a) * frac);
        }
        fract32 y = opz_mul_q31(x, level);
        out[2 * i] = opz_add_q31(out[2 * i], opz_mul_q31(y, gl));
        out[2 * i + 1] = opz_add_q31(out[2 * i + 1], opz_mul_q31(y, gr));
        level = opz_env_tick(level, coef, step);
        gl = opz_add_q31(gl, dl);
        gr = opz_add_q31(gr, dr);
        frac += adv_f;
        idx += adv_i + (frac >> 16);
        frac &= 0xffffu;
        if (loop && idx >= hi) {
            idx -= hi - lo;
            if (idx >= hi) idx = lo;
        }
        if (idx > frames) idx = frames;
    }
    OPZ_ADSR_LEVEL(env) = level;
    s->gains.l = gl;
    s->gains.r = gr;
    s->idx = idx;
    s->frac = frac;
}

OPZ_EXPORTS_INSTRUMENT();
