/*
 * slot_probe: a test instrument with canaries for the memory slots (H-16, Q-16: dev/docs/open-questions.md), built
 * into slot 58, the probe identity's (version 11 proved slot 90, version 13 slot 255 and the range). At every note-on
 * it checks its own 5 KB window: its code and constants against their checksum at boot, and a pattern written at boot
 * over the rest of the window (its .bss). Built with SLOT_PROBE_RANGE, the range canary covers slots 91–255 but its
 * own: a pattern written there at boot, one 512-byte chunk of it checked in each render of a sounding voice (a full
 * pass in ~2.4 s of one held note). Never on a unit with an engine in one of those slots: the fill overwrites it.
 * Anything else writing into a slot it watches breaks a canary.
 *
 *   P1  latched at each note-on:
 *         0–191    sine  a sine at the note with TE's gains (opz_voice_gains), × the host envelope
 *         192–255  slot  the slot it runs in, beeped at a fixed level: each digit that many 1 kHz beeps, a 0 one long
 *                        500 Hz beep, a pause between digits (58: 5 and 8 beeps). Hold the key
 *   P2  unused
 *
 * Intact: clean tones. Once a check fails (latched until a restart): a buzz instead, a square chopped at ~21 Hz, in
 * both modes, from the next note-on, and the slot mode beeps the slot found written first (its own for its window).
 * The slot is read from where the export table sits (the 5 KB class's formula), not from plug.json. Off the OP-Z (the
 * simulator's host build, the lab) only the .bss pattern is checked and the slot reads 0.
 *
 * CPU (opz cycles): worst block 105.9 cycles a sample a voice, 118.8 with the range canary (measured on version 13's
 * code). The bench doesn't time the range's DDR reads (16 cache lines a render): more on the device. initModule with
 * the range: ~672,000 cycles (the fill, ~1.7 ms at 400 MHz, at boot).
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_env.h"

enum { MODE_SINE, MODE_SLOT };

/* .bss up to the window's top in a slot of the 5 KB class */
#if defined(SLOT_PROBE_RANGE)
#define CANARY_WORDS 723
#else
#define CANARY_WORDS 793
#endif
#define CANARY_KEY   0x5107CA9Au
#define SLOT58_BASE  0x81BE1000u  /* the 5 KB class's first slot */
#define SLOT_BYTES   0x1400u
#define RANGE_LO     0x81C0A400u  /* slot 91 */
#define RANGE_HI     0x81CD8800u  /* the end of slot 255 */
#define RANGE_KEY    0x9A1F0B5Eu
#define CHUNK_SHIFT  9u           /* 512 bytes: a slot is 10 chunks */
#define CHUNK_WORDS  (1u << (CHUNK_SHIFT - 2u))
#define RANGE_CHUNKS ((RANGE_HI - RANGE_LO) >> CHUNK_SHIFT)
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
    uint32_t next;            /* the range's next chunk */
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

/* The 5 KB class's slot holding address a. */
static uint32_t slot_at(uint32_t a)
{
    if (a < SLOT58_BASE) return 0;
    return 58u + ((((a - SLOT58_BASE) >> 10) * 52429u) >> 18); /* 5 KB a slot: KB / 5 */
}

static uint32_t slot_number(void)
{
#if defined(__bfin__)
    return slot_at((uint32_t)&opz_exports);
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

#if defined(__bfin__) && defined(SLOT_PROBE_RANGE)
static inline int own_chunk(uint32_t a)
{
    return a - (uint32_t)&opz_exports < SLOT_BYTES;
}

static void range_fill(void)
{
    for (uint32_t a = RANGE_LO; a < RANGE_HI; a += 1u << CHUNK_SHIFT) {
        if (own_chunk(a)) continue;
        volatile uint32_t *p = (volatile uint32_t *)a;
        for (uint32_t i = 0; i < CHUNK_WORDS; i++) p[i] = (uint32_t)(uintptr_t)&p[i] ^ RANGE_KEY;
    }
    __asm__ volatile("CSYNC;" ::: "memory");
}

/* One chunk of the range, the next each call: the first one found written latches its slot into the report. */
static void range_step(void)
{
    uint32_t a = RANGE_LO + (g.next << CHUNK_SHIFT);
    g.next = g.next + 1u < RANGE_CHUNKS ? g.next + 1u : 0u;
    if (own_chunk(a)) return;
    const volatile uint32_t *p = (const volatile uint32_t *)a;
    uint32_t bad = 0;
    for (uint32_t i = 0; i < CHUNK_WORDS; i++) bad |= p[i] ^ ((uint32_t)(uintptr_t)&p[i] ^ RANGE_KEY);
    if (bad && !g.broken) {
        g.broken = 1;
        set_digits(slot_at(a));
    }
}
#else
static inline void range_fill(void) {}
static inline void range_step(void) {}
#endif

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    *memRequest = 0;
    g.cb = cb;
    volatile uint32_t *c = g.canary;
    for (int i = 0; i < CANARY_WORDS; i++) c[i] = (uint32_t)(uintptr_t)&c[i] ^ CANARY_KEY;
    g.sum = image_sum();
    g.broken = 0;
    g.next = 0;
    set_digits(slot_number());
    range_fill();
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
    range_step();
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
