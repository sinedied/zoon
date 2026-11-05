/*
 * host_probe — a test instrument for the hardware A/B (dev/docs/open-questions.md, "Hardware A/B checklist"): known
 * signals in four modes, so recordings of an OP-Z measure the OS around the engine rather than the engine.
 *
 *   P1  mode, latched at each note-on:
 *         0–63     sdk     a sine, × the host envelope × level × velocity × track × key, balanced by pan
 *                          (opz_voice_gains, TE's law): the reference
 *         64–127   ignore  the same sine at a fixed −12 dBFS × the envelope: level, pan, velocity and track are not
 *                          applied, so any effect those knobs have comes from the OS (Q-Z2)
 *         128–191  canary  per-voice `mem` (Q-Z4): the voice's first canary note writes a pattern into init's
 *                          `mem` and sounds 250 Hz; a later note that reads the pattern back sounds 1 kHz; 125 Hz
 *                          when `mem` is NULL or (on the OP-Z) not one of the OS's 44 per-voice 8 KB buffers, in
 *                          which case nothing is written
 *         192–255  noise   white noise with the sdk gains: the track filter's response
 *   P2  unused
 *
 * Follows the engine contract (dev/docs/host.md) except that P1 is latched and P2 does nothing: its scenarios say
 * `allow p1 p2`.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_env.h"

enum { MODE_SDK, MODE_IGNORE, MODE_CANARY, MODE_NOISE };

#define FIXED_AMP  0x20000000 /* −12 dBFS */
#define CANARY_WORDS 16
#define INC_125HZ  12173944u /* f · 2^32 / 44100 */
#define INC_250HZ  24347887u
#define INC_1000HZ 97391549u

/* The OS's per-voice instrument buffers (host.md "init's mem"): 44 × 8 KB from here. */
#define VOICE_MEM_BASE  0x8156FAB8u
#define VOICE_MEM_SIZE  0x2000u
#define VOICE_MEM_COUNT 44u

typedef struct State {
    uint32_t phase, seed, fixed_inc;
    uint32_t *mem;      /* init's mem, when usable */
    fract32 track_gain, amp;
    OpzGains gains;
    uint8_t mode, mem_refused;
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

/* On the OP-Z, only a pointer to the start of one of the OS's per-voice buffers is written to. */
static int mem_usable(const void *mem)
{
    if (!mem) return 0;
#if defined(__bfin__)
    uint32_t a = (uint32_t)mem;
    if (a < VOICE_MEM_BASE || a >= VOICE_MEM_BASE + VOICE_MEM_SIZE * VOICE_MEM_COUNT) return 0;
    if ((a - VOICE_MEM_BASE) % VOICE_MEM_SIZE) return 0;
#endif
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2;
    (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->track_gain = opz_track_gain(track);
    s->seed = 0x2545F491u;
    if (mem_usable(mem)) s->mem = mem;
    else s->mem_refused = 1;
}

static uint32_t canary_word(int i) { return 0x5EED0000u ^ ((uint32_t)i * 0x01010101u); }

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note;
    State *s = state;
    uint32_t p1 = params[OPZ_P_P1] & 0x7fffffffu;
    s->mode = (uint8_t)(p1 >> 29);
    s->amp = opz_mul_q31(opz_velocity_q31(velocity), s->track_gain);
    s->gains.started = 0;
    s->phase = 0;
    s->fixed_inc = 0;
    if (s->mode == MODE_CANARY) {
        if (!s->mem) {
            s->fixed_inc = INC_125HZ;
            return;
        }
        int match = 1;
        for (int i = 0; i < CANARY_WORDS; i++) match &= s->mem[i] == canary_word(i);
        if (match) {
            s->fixed_inc = INC_1000HZ;
        } else {
            for (int i = 0; i < CANARY_WORDS; i++) s->mem[i] = canary_word(i);
            s->fixed_inc = INC_250HZ;
        }
    }
}

void onNoteOff(int note, void *state)
{
    (void)note;
    (void)state;
}

void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    State *s = state;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
    s_cb->updateParametersADSR(env, params[OPZ_P_ATTACK], params[OPZ_P_DECAY], params[OPZ_P_SUSTAIN],
                               params[OPZ_P_RELEASE]);

    uint32_t inc = pitch;
    int32_t slope = pitchSlope;
    if (s->fixed_inc) inc = s->fixed_inc, slope = 0;
    if (inc > 0x7fffffffu || inc + ((uint32_t)slope << 6) > 0x7fffffffu) {
        inc = inc > 0x7fffffffu ? 0x7fffffffu : inc;
        slope = 0;
    }
    fract32 gl, gr, dl = 0, dr = 0;
    if (s->mode == MODE_IGNORE) {
        gl = gr = FIXED_AMP;
    } else {
        opz_voice_gains(&s->gains, params, s->amp, opz_key_gain(s->fixed_inc ? pitch : inc), &dl, &dr);
        gl = s->gains.l;
        gr = s->gains.r;
    }

    fract32 level = OPZ_ADSR_LEVEL(env), coef = OPZ_ADSR_COEF(env), step = OPZ_ADSR_STEP(env);
    uint32_t ph = s->phase, seed = s->seed;
    int noise = s->mode == MODE_NOISE;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        fract32 x = noise ? opz_noise(&seed) : opz_sine(ph);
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
    if (s->mode != MODE_IGNORE) {
        s->gains.l = gl;
        s->gains.r = gr;
    }
    s->phase = ph;
    s->seed = seed;
}

OPZ_EXPORTS_INSTRUMENT();
