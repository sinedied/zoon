/* Shared skeleton of the host self-test engines: a sine voice (instruments) or a pass-through (effects), each fixture
 * breaking one ABI rule or one rule of the engine contract on purpose. dev/sim/tests/run.sh lists what opzsim must
 * answer for each. The sine voice follows the contract (dev/docs/host.md): P1 and P2 read every block, the host
 * envelope, level, pan and velocity applied with opz_voice_gains, pitch and its slope followed. */
#include "opz_dsp.h"
#include "opz_env.h"

static const ModuleCallbackInterface *s_cb;

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = 0;
    return 1;
}

typedef struct Voice {
    uint32_t phase;
    fract32 track_gain, amp, p1;
    OpzGains gains;
} Voice;

/* The rules a fixture breaks. */
enum {
    BREAK_ADD = 1,        /* overwrite out */
    BREAK_P1 = 2,         /* P1 latched at note-on */
    BREAK_GAINS = 4,      /* level and pan ignored */
    BREAK_FILTER = 8,     /* reads the filter knob (needs plug flag 0x04) */
    BREAK_PITCH = 16,     /* a fixed frequency */
    BREAK_ENV = 32,       /* never calls updateParametersADSR: ends its voice from the gate byte */
};

static inline void voice_init(Voice *s, uint32_t track)
{
    opz_clear(s, sizeof(Voice));
    s->track_gain = opz_track_gain(track);
}

static inline void note_on(Voice *s, uint8_t velocity, const uint32_t *params)
{
    s->amp = opz_mul_q31(opz_velocity_q31(velocity), s->track_gain);
    s->p1 = params ? (fract32)params[OPZ_P_P1] : 0;
    s->gains.started = 0;
}

static inline void sine_voice(fract32 *out, uint32_t pitch, int32_t slope, Voice *s, const uint32_t *params, ADSR *env,
                       int breaks)
{
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
    if (breaks & BREAK_ENV) {   /* its own envelope: full while the key is held, then off */
        if (!*((volatile uint8_t *)env + 20)) {
            OPZ_ADSR_STAGE(env) = OPZ_STAGE_IDLE;
            return;
        }
        OPZ_ADSR_LEVEL(env) = 0x7fffffff;
        OPZ_ADSR_COEF(env) = 0x7fffffff;
        OPZ_ADSR_STEP(env) = 0;
    } else {
        s_cb->updateParametersADSR(env, params[2], params[3], params[4], params[5]);
    }
    fract32 p1 = breaks & BREAK_P1 ? s->p1 : (fract32)params[OPZ_P_P1];
    uint32_t inc = breaks & BREAK_PITCH ? 0x0a3d70a : pitch;      /* 440 Hz */
    if (breaks & BREAK_PITCH) slope = 0;
    inc += (uint32_t)opz_mul_q31((fract32)(inc >> 5), opz_param_q31((uint32_t)p1));   /* P1: up to 3 % sharp */
    fract32 amp = opz_mul_q31(s->amp, OPZ_ONE - (opz_param_q31(params[OPZ_P_P2]) >> 2)); /* P2: up to -2.5 dB */
    if (breaks & BREAK_FILTER) amp = opz_mul_q31(amp, opz_param_q31(params[OPZ_P_FILTER]));
    fract32 dl = 0, dr = 0, gl = amp, gr = amp;
    if (!(breaks & BREAK_GAINS)) {
        opz_voice_gains(&s->gains, params, amp, opz_key_gain(breaks & BREAK_PITCH ? inc : pitch), &dl, &dr);
        gl = s->gains.l;
        gr = s->gains.r;
    }
    fract32 level = OPZ_ADSR_LEVEL(env), coef = OPZ_ADSR_COEF(env), step = OPZ_ADSR_STEP(env);
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        fract32 y = opz_mul_q31(opz_sine(s->phase), level);
        if (breaks & BREAK_ADD) {
            out[2 * i] = opz_mul_q31(y, gl);
            out[2 * i + 1] = opz_mul_q31(y, gr);
        } else {
            out[2 * i] = opz_add_q31(out[2 * i], opz_mul_q31(y, gl));
            out[2 * i + 1] = opz_add_q31(out[2 * i + 1], opz_mul_q31(y, gr));
        }
        level = opz_env_tick(level, coef, step);
        gl = opz_add_q31(gl, dl);
        gr = opz_add_q31(gr, dr);
        s->phase += inc;
        inc += (uint32_t)slope;
    }
    OPZ_ADSR_LEVEL(env) = level;
    if (!(breaks & BREAK_GAINS)) {
        s->gains.l = gl;
        s->gains.r = gr;
    }
}

/* The standard exports of a sine fixture breaking `BREAKS`. */
#define SINE_FIXTURE(BREAKS)                                                                                     \
    void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)                              \
    {                                                                                                            \
        (void)arg2; (void)mem; (void)scratch;                                                                    \
        voice_init(state, track);                                                                                \
    }                                                                                                            \
    void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)                               \
    {                                                                                                            \
        (void)note;                                                                                              \
        note_on(state, velocity, params);                                                                        \
    }                                                                                                            \
    void onNoteOff(int note, void *state) { (void)note; (void)state; }                                          \
    void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env) \
    {                                                                                                            \
        sine_voice(out, pitch, pitchSlope, state, params, env, (BREAKS));                                        \
    }
