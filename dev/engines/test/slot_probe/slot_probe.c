/*
 * slot_probe: a test instrument with a canary for the unproven memory slots (H-16, Q-16: dev/docs/open-questions.md),
 * built into slot 90. At every note-on it checks its whole 5 KB window: its code and constants against their checksum
 * at boot, and a pattern written at boot over the rest of the window (its .bss). Anything else writing into the slot
 * breaks one of them.
 *
 *   P1  latched at each note-on:
 *         0–191    sine  a sine at the note with TE's gains (opz_voice_gains), × the host envelope
 *         192–255  slot  the slot it runs in, beeped at a fixed level: each digit that many 1 kHz beeps, a 0 one long
 *                        500 Hz beep, a pause between digits (90: 9 beeps, a pause, a long low beep). Hold the key
 *   P2  unused
 *
 * Window intact: clean tones. Once a check fails (latched until a restart): a buzz instead, a square chopped at
 * ~21 Hz, in both modes. The slot is read from where the export table sits (the 5 KB class's formula), not from
 * plug.json. Off the OP-Z (the simulator's host build, the lab) only the pattern is checked and the slot reads 0.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_env.h"

enum { MODE_SINE, MODE_SLOT };

#define CANARY_WORDS 792          /* .bss up to the window's top in a slot of the 5 KB class */
#define CANARY_KEY   0x5107CA9Au
#define SLOT58_BASE  0x81BE1000u  /* the 5 KB class's first slot */
#define FIXED_AMP    0x20000000   /* −12 dBFS */
#define BUZZ_AMP     0x16000000   /* the square, about as loud as the sine */
#define INC_HIGH     97391549u    /* 1 kHz: f · 2^32 / 44100 */
#define INC_LOW      48695775u    /* 500 Hz */
#define BEEP         112u         /* blocks a beep slot, ~163 ms: a beep sounds for its first BEEP_ON */
#define BEEP_ON      48u
#define ZERO_SLOTS   3u           /* a 0: one long beep over this many beep slots */
#define GAP_SLOTS    3u           /* silent beep slots between digits */
#define REPORT_END   0xFFFFu

typedef struct State {
    uint32_t phase;
    fract32 track_gain, amp;
    OpzGains gains;
    uint16_t at, in;          /* the report: beep slot, block within it */
    uint8_t mode, broken, chop;
} State;

_Static_assert(sizeof(State) <= OPZ_VOICE_STATE_BYTES, "the voice state must fit in OPZ_VOICE_STATE_BYTES");

/* The engine's only .bss: the checksum's range ends where it starts. */
static struct {
    const ModuleCallbackInterface *cb;
    uint32_t sum;             /* code and constants at boot */
    uint8_t digits[3], ndigits, broken;
    uint32_t canary[CANARY_WORDS];
} g;

#if defined(__bfin__)
extern const OpzExportTable opz_exports;
#endif

/* Code and constants: from the slot base (the export table) to the .bss. */
static uint32_t image_sum(void)
{
    uint32_t sum = 0;
#if defined(__bfin__)
    const volatile uint32_t *p = (const volatile uint32_t *)&opz_exports, *end = (const volatile uint32_t *)&g;
    for (; p < end; p++) sum = ((sum << 1) | (sum >> 31)) ^ *p;
#endif
    return sum;
}

static int canary_intact(void)
{
    const volatile uint32_t *c = g.canary;
    uint32_t bad = 0;
    for (int i = 0; i < CANARY_WORDS; i++) bad |= c[i] ^ ((uint32_t)(uintptr_t)&c[i] ^ CANARY_KEY);
    return bad == 0;
}

static uint32_t slot_number(void)
{
#if defined(__bfin__)
    uint32_t a = (uint32_t)&opz_exports;
    if (a < SLOT58_BASE) return 0;
    return 58u + ((((a - SLOT58_BASE) >> 10) * 52429u) >> 18); /* 5 KB a slot: KB / 5 */
#else
    return 0;
#endif
}

static void set_digits(uint32_t v)
{
    uint8_t h = 0, t = 0, n = 0;
    while (v >= 100u) v -= 100u, h++;
    while (v >= 10u) v -= 10u, t++;
    if (h) g.digits[n++] = h;
    if (h || t) g.digits[n++] = t;
    g.digits[n++] = (uint8_t)v;
    g.ndigits = n;
}

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    *memRequest = 0;
    g.cb = cb;
    volatile uint32_t *c = g.canary;
    for (int i = 0; i < CANARY_WORDS; i++) c[i] = (uint32_t)(uintptr_t)&c[i] ^ CANARY_KEY;
    g.sum = image_sum();
    g.broken = 0;
    set_digits(slot_number());
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2;
    (void)mem;
    (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->track_gain = opz_track_gain(track);
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note;
    State *s = state;
    if (!g.broken && (image_sum() != g.sum || !canary_intact())) g.broken = 1;
    s->mode = (params[OPZ_P_P1] & 0x7fffffffu) >> 29 == 3 ? MODE_SLOT : MODE_SINE;
    s->broken = g.broken;
    s->amp = opz_mul_q31(opz_velocity_q31(velocity), s->track_gain);
    s->gains.started = 0;
    s->phase = 0;
    s->at = 0;
    s->in = 0;
}

void onNoteOff(int note, void *state)
{
    (void)note;
    (void)state;
}

/* The report's tone in beep slot `at`, block `in` of it: 0 silent, else its phase step. */
static uint32_t report_tone(uint32_t at, uint32_t in)
{
    for (uint32_t d = 0; d < g.ndigits; d++) {
        uint32_t n = g.digits[d];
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

void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    State *s = state;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
    g.cb->updateParametersADSR(env, params[OPZ_P_ATTACK], params[OPZ_P_DECAY], params[OPZ_P_SUSTAIN],
                               params[OPZ_P_RELEASE]);

    uint32_t inc = pitch;
    int32_t slope = pitchSlope;
    fract32 gl, gr, dl = 0, dr = 0;
    if (s->mode == MODE_SLOT) {
        inc = report_tone(s->at, s->in);
        slope = 0;
        if (++s->in >= BEEP) {
            s->in = 0;
            if (s->at < REPORT_END) s->at++;
        }
        gl = gr = inc ? FIXED_AMP : 0;
    } else {
        if (inc > 0x7fffffffu || inc + ((uint32_t)slope << 6) > 0x7fffffffu) {
            inc = inc > 0x7fffffffu ? 0x7fffffffu : inc;
            slope = 0;
        }
        opz_voice_gains(&s->gains, params, s->amp, opz_key_gain(inc), &dl, &dr);
        gl = s->gains.l;
        gr = s->gains.r;
    }

    fract32 level = OPZ_ADSR_LEVEL(env), coef = OPZ_ADSR_COEF(env), step = OPZ_ADSR_STEP(env);
    uint32_t ph = s->phase;
    int broken = s->broken;
    fract32 buzz = s->chop++ & 16u ? 0 : BUZZ_AMP;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        fract32 x = broken ? ((int32_t)ph < 0 ? -buzz : buzz) : opz_sine(ph);
        fract32 y = opz_mul_q31(x, level);
        out[2 * i] = opz_add_q31(out[2 * i], opz_mul_q31(y, gl));
        out[2 * i + 1] = opz_add_q31(out[2 * i + 1], opz_mul_q31(y, gr));
        level = opz_env_tick(level, coef, step);
        gl = opz_add_q31(gl, dl);
        gr = opz_add_q31(gr, dr);
        ph += inc;
        inc += (uint32_t)slope;
    }
    OPZ_ADSR_LEVEL(env) = level;
    if (s->mode == MODE_SINE) {
        s->gains.l = gl;
        s->gains.r = gr;
    }
    s->phase = ph;
}

OPZ_EXPORTS_INSTRUMENT();
