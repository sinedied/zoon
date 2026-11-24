/*
 * param_probe — a test drum engine for the extra-parameter routes (.agents/skills/opz-engine/references/extra-params.md).
 * Each hit starts with a short noise click, then a sine whose pitch tells the value of one source, read every block:
 *
 *     f = 110 Hz x 2^(byte / 48)      (4 bytes a semitone: byte 0 = 110 Hz, 48 = 220 Hz, 96 = 440 Hz, 255 = 4.4 kHz)
 *
 * so a tuner (or a recording) reads the byte back. The key picks the source (keys 13-24 repeat keys 1-12):
 *
 *   key  source                          byte
 *    1   portamento word, params[12]     params[12] >> 23 (track + red dial; the portamento step component)
 *    2   note style word, params[17]     params[17] >> 23 (drums: retrig, mono, gate, loop)
 *    3   velocity                        2 x velocity (the velocity step component, MIDI)
 *    4   note number, raw                note + 64 (octave presses; notes outside 0-127 read below 64 or above 191)
 *    5   note-off and gate               96 (440 Hz) while held, 48 (220 Hz) once onNoteOff came, 76 (330 Hz) if the
 *                                        envelope's gate byte cleared without an onNoteOff
 *    6   filter word, params[8]          params[8] >> 23 (flag 0x04: if the OS still filtered, low filter bytes would
 *                                        also muffle the tone)
 *    7   resonance word, params[9]       params[9] >> 23
 *    8   init's track                    32 x track (kick 0, snare 32, perc 64, sample 96)
 *    9   render's pitch word             440 Hz x pitch / 1024 (tuning, bend, the LFO's pitch target)
 *   10   tempo (sequencer key 4)         whole BPM; a 2 ms click at every new global step while playing
 *   11   init's arg2 (sample-pack id)    0 when the plug has no pack, else 192 (1.76 kHz)
 *   12   attack word, params[2]          params[2] >> 23 (the LFO's attack target on a drum track)
 *
 * The envelope is fixed: a 1.5 ms attack, a 2 s hold, a 0.2 s fall (long presses and gates have time). Level, pan and
 * velocity apply as in every engine; P1, P2 and the green page do nothing else (the scenarios say so with `allow`).
 * Never calls getPresetData or getSample: their behaviour is not known well enough to call them from a test.
 *
 * The plug has flag 0x04 (the engine owns filter and resonance), to test that flag too: this engine does not filter.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_env.h"

enum {
    SRC_PORTA, SRC_STYLE, SRC_VELOCITY, SRC_NOTE, SRC_GATE, SRC_FILTER, SRC_RES, SRC_TRACK, SRC_PITCH, SRC_TEMPO,
    SRC_PACK, SRC_ATTACK, SOURCES
};

#define INC_110HZ    10713069u    /* 110 x 2^32 / 44100 */
#define INC_440HZ    42852276u
#define INC_MAX      0x1fffffffu  /* ~5.5 kHz */
#define CLICK_FRAMES 128u         /* the noise click at each hit: 2.9 ms */
#define TICK_FRAMES  96u          /* the step click (tempo source): 2.2 ms */
#define HOLD_FRAMES  88200u       /* 2 s */
#define FALL_FRAMES  8820u        /* 0.2 s */
#define TONE_AMP     0x40000000   /* the tone at half scale */

typedef struct State {
    OpzGains gains;
    uint32_t pos, phase, seed, pack;
    int32_t note, last_step;
    uint32_t click;               /* frames of click left */
    fract32 track_gain, amp;
    uint8_t src, velocity, track, noteoff;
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
    s->track = (uint8_t)(track & 15u);
    s->pack = arg2;
    s->seed = 0x2545f491u;
}

/* Compute into locals, store the source last: render() can run before this returns. */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)params;
    State *s = state;
    int rel = (note < -480 ? -480 : note > 480 ? 480 : note) - OPZ_DRUM_FIRST_KEY;   /* bounded loops below */
    while (rel < 0) rel += 24;
    while (rel >= 24) rel -= 24;
    s->amp = opz_mul_q31(opz_velocity_q31(velocity), s->track_gain);
    s->gains.started = 0;
    s->note = note;
    s->velocity = velocity;
    s->noteoff = 0;
    s->last_step = -1;
    s->phase = 0;
    s->click = CLICK_FRAMES;
    s->pos = 0;
    s->src = (uint8_t)(rel >= SOURCES ? rel - SOURCES : rel);
}

/* Idempotent: only a flag. */
void onNoteOff(int note, void *state)
{
    (void)note;
    State *s = state;
    s->noteoff = 1;
}

static uint32_t byte_of(uint32_t word) { return (word & 0x7fffffffu) >> 23; }

static uint32_t clamp_byte(int32_t b) { return b < 0 ? 0u : b > 255 ? 255u : (uint32_t)b; }

/* The tone for a byte: 110 Hz x 2^(byte / 48) (21845 / 16 = 65536 / 48). */
static uint32_t tone_inc(uint32_t byte)
{
    return opz_mul_u32_shr16_sat(INC_110HZ, opz_exp2_q16((int32_t)((byte * 21845u) >> 4)));
}

/* This block's tone, as a phase increment, from the voice's source. */
static uint32_t source_inc(State *s, uint32_t pitch, const uint32_t *params, ADSR *env)
{
    switch (s->src) {
    case SRC_PORTA: return tone_inc(byte_of(params[OPZ_P_PORTAMENTO]));
    case SRC_STYLE: return tone_inc(byte_of(params[OPZ_P_NOTE_STYLE]));
    case SRC_VELOCITY: return tone_inc(clamp_byte(2 * (int32_t)s->velocity));
    case SRC_NOTE: return tone_inc(clamp_byte(s->note + 64));
    case SRC_GATE: return tone_inc(s->noteoff ? 48u : OPZ_ADSR_GATE(env) ? 96u : 76u);
    case SRC_FILTER: return tone_inc(byte_of(params[OPZ_P_FILTER]));
    case SRC_RES: return tone_inc(byte_of(params[OPZ_P_RESONANCE]));
    case SRC_TRACK: return tone_inc(32u * (s->track & 7u));
    case SRC_PITCH: {
        uint32_t p = pitch > 4 * OPZ_DRUM_UNITY_PITCH ? 4 * OPZ_DRUM_UNITY_PITCH : pitch;
        return opz_mul_u32_shr16_sat(INC_440HZ, p << 6);
    }
    case SRC_TEMPO: {
        int bpm = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TEMPO, 0));
        if (s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_PLAYING, 0)) == 1) {
            int step = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_STEP, 0));
            if (step != s->last_step) {
                if (s->last_step >= 0) s->click = TICK_FRAMES;
                s->last_step = step;
            }
        }
        return tone_inc(clamp_byte(bpm));
    }
    case SRC_PACK: return tone_inc(s->pack ? 192u : 0u);
    default: return tone_inc(byte_of(params[OPZ_P_ATTACK]));
    }
}

void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    (void)pitchSlope;
    State *s = state;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
    s_cb->updateParametersAHD(env, s->pos, OPZ_BLOCK_FRAMES, OPZ_BLOCK_FRAMES + HOLD_FRAMES,
                              OPZ_BLOCK_FRAMES + HOLD_FRAMES + FALL_FRAMES, OPZ_ONE, 0);
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;

    uint32_t inc = source_inc(s, pitch, params, env);
    if (inc > INC_MAX) inc = INC_MAX;
    fract32 dl, dr;
    opz_voice_gains(&s->gains, params, s->amp, OPZ_ONE, &dl, &dr);
    fract32 level = OPZ_ADSR_LEVEL(env), coef = OPZ_ADSR_COEF(env), step = OPZ_ADSR_STEP(env);
    fract32 gl = s->gains.l, gr = s->gains.r;
    uint32_t ph = s->phase, seed = s->seed, click = s->click;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        fract32 x = opz_mul_q31(opz_sine(ph), TONE_AMP);
        if (click) {
            x = opz_add_q31(x, opz_noise(&seed) >> 2);
            click--;
        }
        x = opz_mul_q31(x, level);
        out[2 * i] = opz_add_q31(out[2 * i], opz_mul_q31(x, gl));   /* ADD into the interleaved stereo buffer */
        out[2 * i + 1] = opz_add_q31(out[2 * i + 1], opz_mul_q31(x, gr));
        level = opz_ahd_tick(level, coef, step);
        gl = opz_add_q31(gl, dl);
        gr = opz_add_q31(gr, dr);
        ph += inc;
    }
    OPZ_ADSR_LEVEL(env) = level;
    s->gains.l = gl;
    s->gains.r = gr;
    s->phase = ph;
    s->seed = seed;
    s->click = click;
    s->pos += OPZ_BLOCK_FRAMES;
}

OPZ_EXPORTS_INSTRUMENT();
