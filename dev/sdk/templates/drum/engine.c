/*
 * my_engine — a drum voice for the OP-Z's drum tracks (kick, snare, perc, sample), made from zoon's drum template.
 *
 * The knobs, by what the code does with each (plug.json names them for players):
 *   keys     the 24 keys play 24 semitones from C2 (first key) up; each octave press moves them two octaves
 *   P1       the pitch: -12 (0) .. +12 (255) semitones
 *   P2       the noise mix: pure tone (0) .. noise (255)
 *   attack, decay, sustain, release: the hit's attack (0-100 ms), decay (20 ms-2 s), hold (up to 0.5 s) and decay
 *            curve (opz_env.h)
 *
 * Drum tracks differ from synth tracks in two ways, and this template shows both:
 *   - render's pitch is not a note frequency but a fixed unity rate (OPZ_DRUM_UNITY_PITCH, moved by the global tuning
 *     and pitch bend): the note number from onNoteOn gives the pitch (keys send MIDI 53..76, octaves +-24);
 *   - the envelope is the host's drum envelope (updateParametersAHD), which runs on positions along the sound; the
 *     voice is freed when the position passes the decay's end. Note-off does nothing: drums are one-shots.
 *
 * And like every engine it applies level, pan and velocity itself (opz_voice_gains): the OS applies neither; level x
 * velocity x 0.5 (TE's drum-track gain): about -14 dBFS per hit at level 200, velocity 127. About 95 cycles per sample
 * per voice of the ~150 a voice may use (`opz cycles`).
 * Same ground rules as every engine: integers only, opz_* helpers per sample, per-voice data in `state`.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_env.h"

#define SWEEP_KEEP 0x7a000000   /* the pitch sweep keeps 0.95 of itself per block: ~30 ms to fall to 1/e */
#define INC_MAX    0x1fffffffu  /* ~5.5 kHz: x4 for the sweep stays below Nyquist */

typedef struct State {
    OpzAhd ahd;         /* the envelope's landmarks for this hit, frames */
    uint32_t pos;       /* frames played since the hit */
    uint32_t phase;     /* tone, Q32 turns */
    uint32_t inc;       /* the key's pitch, Q32 turns per sample */
    fract32 sweep;      /* 1.0 at the hit, falling: adds up to 3x the pitch */
    uint32_t seed;      /* noise */
    fract32 track_gain; /* TE's gain for this track, from init */
    fract32 amp;        /* velocity x track gain */
    OpzGains gains;     /* the output gains (level, pan), ramped per block */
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
    (void)arg2; (void)mem; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->seed = 0x2545f491u + 7919u * track;   /* a different noise per track */
    s->track_gain = opz_track_gain(track);
}

/* A hit. Compute into locals, store last: render() can run before this returns. */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    State *s = state;
    uint32_t inc = opz_note_inc(note - OPZ_DRUM_FIRST_KEY + 36);   /* first key (53) -> C2 (36) */
    OpzAhd ahd;
    opz_ahd_layout(&ahd, params);
    s->inc = inc > INC_MAX ? INC_MAX : inc;
    s->amp = opz_mul_q31(opz_velocity_q31(velocity), s->track_gain);
    s->gains.started = 0;
    s->phase = 0;
    s->sweep = 0x7fffffff;
    s->ahd = ahd;
    s->pos = 0;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    (void)pitchSlope;
    State *s = state;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;

    /* The host moves the drum envelope on from our position; past decay_end it sets stage 0 (the voice is done). */
    s_cb->updateParametersAHD(env, s->pos, s->ahd.attack_end, s->ahd.hold_end, s->ahd.decay_end, s->ahd.coef,
                              s->ahd.shape);
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;

    /* per block: P1 transposes, `pitch` carries the global tuning and bend (1024 = none), the sweep falls */
    uint32_t tune = pitch > 4 * OPZ_DRUM_UNITY_PITCH ? 4 * OPZ_DRUM_UNITY_PITCH : pitch;
    uint32_t inc = opz_transpose(s->inc, (opz_param_u16(params[OPZ_P_P1]) - 32768) * 24);   /* +-12 semitones */
    inc = opz_mul_u32_shr16_sat(inc, tune << 6);
    if (inc > INC_MAX) inc = INC_MAX;
    inc += 3 * (uint32_t)opz_mul_q31((fract32)inc, s->sweep);
    s->sweep = opz_mul_q31(s->sweep, SWEEP_KEEP);
    fract32 noise = opz_param_q31(params[OPZ_P_P2]);
    /* level x velocity x track, balanced by pan (no key tracking on drum tracks: pitch is the unity rate) */
    fract32 dl, dr;
    opz_voice_gains(&s->gains, params, s->amp, OPZ_ONE, &dl, &dr);

    fract32 level = OPZ_ADSR_LEVEL(env), coef = OPZ_ADSR_COEF(env), step = OPZ_ADSR_STEP(env);
    fract32 gl = s->gains.l, gr = s->gains.r;
    uint32_t phase = s->phase, seed = s->seed;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        fract32 x = opz_lerp(opz_sine(phase), opz_noise(&seed), noise) >> 1;
        x = opz_mul_q31(x, level);
        out[2 * i] = opz_add_q31(out[2 * i], opz_mul_q31(x, gl));   /* ADD into the interleaved stereo buffer */
        out[2 * i + 1] = opz_add_q31(out[2 * i + 1], opz_mul_q31(x, gr));
        level = opz_ahd_tick(level, coef, step);           /* the drum envelope's linear step */
        gl = opz_add_q31(gl, dl);
        gr = opz_add_q31(gr, dr);
        phase += inc;
    }
    OPZ_ADSR_LEVEL(env) = level;
    s->gains.l = gl;
    s->gains.r = gr;
    s->phase = phase;
    s->seed = seed;
    s->pos += OPZ_BLOCK_FRAMES;
}

OPZ_EXPORTS_INSTRUMENT();
