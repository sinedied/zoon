/*
 * rnd_probe — a test instrument for one question (dev/docs/open-questions.md, Q-Z19): how does the OP-Z round a
 * result that lands exactly halfway, in the engines' context? The Blackfin's rounding instructions (a multiply into a
 * half register, an accumulator's 16-bit extraction, S2RND) round a tie to even, or up when ASTAT's RND_MOD bit (8) is
 * set. The GNU simulator behind `opz cycles` and `opz crashcheck` always rounds to even; the OS could set the bit.
 *
 * At a note's first render block (the OS's render context), the engine reads ASTAT and multiplies 0.5 by one LSB
 * (0x4000 x 1: exactly half an LSB of a Q15 result) with the default rounding; then it beeps, 880 Hz, 120 ms on, 180 ms
 * off, while the key is held:
 *   1 beep   the bit clear, the tie rounded to even: the simulator is right
 *   2 beeps  the bit set, the tie rounded up
 *   3 beeps  the bit clear, yet the tie rounded up
 *   4 beeps  the bit set, yet the tie rounded to even
 * The host build (opz sim, the workbench) has no asm: one beep. P1 and P2 do nothing; the pitch doesn't move the tone.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_env.h"

#define INC_880HZ 85704563u   /* f x 2^32 / 44100 */
#define BEEP_ON   5292u       /* 120 ms */
#define BEEP_ALL  13230u      /* 300 ms a beep */
#define RAMP      0x00950000  /* the beep's gate in 5 ms (220 samples) */

typedef struct State {
    uint32_t phase, pos;
    fract32 track_gain, amp, gate;
    OpzGains gains;
    uint8_t beeps;   /* 0: not measured yet (the note's first block measures) */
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
    (void)params;
    State *s = state;
    s->amp = opz_mul_q31(opz_velocity_q31(velocity), s->track_gain);
    s->gains.started = 0;
    s->phase = 0;
    s->pos = 0;
    s->gate = 0;
    s->beeps = 0;
}

void onNoteOff(int note, void *state)
{
    (void)note;
    (void)state;
}

/* The answer as a beep count (above). */
static uint8_t measure(void)
{
#if defined(__bfin__)
    int32_t astat, r;
    __asm__ volatile(
        "%[a] = ASTAT;\n\t"
        "R1 = 0x4000 (Z);\n\t"
        "R2 = 1 (Z);\n\t"
        "R0.L = R1.L * R2.L;\n\t"   /* no option: the rounding RND_MOD picks; even gives 0, up gives 1 */
        "%[r] = R0.L (Z);\n\t"
        : [a] "=&d"(astat), [r] "=&d"(r)
        :
        : "R0", "R1", "R2");
    int bit = (astat >> 8) & 1, up = r != 0;
#else
    int bit = 0, up = 0;   /* the host: as the simulator */
#endif
    return (uint8_t)(up == bit ? 1 + bit : 3 + bit);
}

void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    (void)pitchSlope;
    State *s = state;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
    s_cb->updateParametersADSR(env, params[OPZ_P_ATTACK], params[OPZ_P_DECAY], params[OPZ_P_SUSTAIN],
                               params[OPZ_P_RELEASE]);
    if (!s->beeps) s->beeps = measure();
    fract32 dl, dr;
    opz_voice_gains(&s->gains, params, s->amp, opz_key_gain(pitch), &dl, &dr);
    fract32 gl = s->gains.l, gr = s->gains.r;
    fract32 level = OPZ_ADSR_LEVEL(env), coef = OPZ_ADSR_COEF(env), step = OPZ_ADSR_STEP(env), g = s->gate;
    uint32_t ph = s->phase, pos = s->pos, end = (uint32_t)s->beeps * BEEP_ALL, t = pos % BEEP_ALL;   /* per block */
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        int on = pos < end && t < BEEP_ON;
        if (++t == BEEP_ALL) t = 0;
        g = on ? (g < OPZ_ONE - RAMP ? g + RAMP : OPZ_ONE) : (g > RAMP ? g - RAMP : 0);
        fract32 y = opz_mul_q31(opz_mul_q31(opz_sine(ph), level), g);
        out[2 * i] = opz_add_q31(out[2 * i], opz_mul_q31(y, gl));
        out[2 * i + 1] = opz_add_q31(out[2 * i + 1], opz_mul_q31(y, gr));
        level = opz_env_tick(level, coef, step);
        gl = opz_add_q31(gl, dl);
        gr = opz_add_q31(gr, dr);
        ph += INC_880HZ;
        pos++;
    }
    OPZ_ADSR_LEVEL(env) = level;
    s->gains.l = gl;
    s->gains.r = gr;
    s->phase = ph;
    s->pos = pos;
    s->gate = g;
}

OPZ_EXPORTS_INSTRUMENT();
