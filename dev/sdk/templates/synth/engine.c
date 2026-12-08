/*
 * my_engine — a synth for the OP-Z's synth tracks (bass, lead, arp, chord), made from zoon's synth template.
 *
 * The knobs, by what the code does with each (plug.json names them for players):
 *   P1        a low-pass that follows the note: cutoff at the note's pitch (0) .. 6 octaves above it (255)
 *   P2        a second saw, in unison (0) .. 30 cents sharp (255)
 *
 * The smallest complete instrument that keeps every OP-Z page working (dev/docs/host.md "The engine contract"): two
 * band-limited saws, a one-pole filter whose cutoff is set once per block, P1 and P2 read every block (knob moves,
 * the LFO and step locks reach held notes), the host's ADSR envelope, level, pan and velocity applied the way TE's
 * engines do (opz_voice_gains: the OS applies neither), and pitch glide inside the block. About 112 Blackfin cycles
 * per sample of the ~150 a voice may use (`opz cycles`): keep the skeleton, replace the sound, measure. A band-limited
 * saw costs more as the note rises (its PolyBLEP runs on more samples), so from 11 kHz this plays the saws'
 * fundamentals instead (~181 in the worst block, at the top of the keyboard); `opz cycles` checks up to the top notes
 * and past Nyquist. Its loudness: about -13 dBFS per voice on lead at level 200, velocity 127, C4. opz_dsp.h has a
 * resonant state-variable filter too (about 60 cycles more); never read the filter knobs (params 8/9) unless the plug
 * has flag 0x04: they are the OS's track filter.
 *
 * Ground rules (the Blackfin has no FPU and there is no libc: dev/docs/engines.md § Rules has all of them):
 *   - integers only: audio and gains are Q31 (fract32, 0x7fffffff = +1.0), phases and pitch are Q32 turns;
 *   - per sample, use the opz_* helpers (opz_mul_q31, opz_add_q31, ...): one or a few Blackfin instructions each,
 *     where (int64_t)a * b becomes a slow library call; no division per sample;
 *   - one copy of this code serves every voice of every track: per-voice data lives in `state`
 *     (OPZ_VOICE_STATE_BYTES = 280 bytes), never in globals.
 */
#include "opz_dsp.h"    /* oscillators, filters, pitch and parameter helpers */
#include "opz_engine.h" /* the ABI: types, callback table, parameter indices, export table */
#include "opz_env.h"    /* stepping the host's envelope */

#define DETUNE_MAX 0x023cc649 /* 2^(30/1200) - 1 in Q31: 30 cents */

/* ---- per-voice state: the host does not clear it between notes, init() does ------------------------------------ */
typedef struct State {
    uint32_t phase[2];  /* the two saws, Q32 turns */
    fract32 lp;         /* low-pass memory */
    fract32 track_gain; /* TE's gain for this track, from init */
    fract32 amp;        /* velocity x track gain, set at note-on */
    OpzGains gains;     /* the output gains (level, pan), ramped per block */
} State;

_Static_assert(sizeof(State) <= OPZ_VOICE_STATE_BYTES, "the voice state must fit in OPZ_VOICE_STATE_BYTES");

/* The one legitimate global: the host's callback table, the same for every voice. */
static const ModuleCallbackInterface *s_cb;

/* Once, when the OP-Z loads the engine at boot. Instruments ask for no buffer. */
uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = 0;
    return 1;
}

/* A voice plays its first note on this plug: clear the state (it holds the previous plug's bytes). */
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2; (void)mem; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->track_gain = opz_track_gain(track);
}

/* A note starts; the host has already reset the envelope to its attack. Don't store a frequency here: with the legato
 * note style, new notes only move `pitch` and never come here. render() can run before this returns, so every single
 * store must leave a state that is safe to render. */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)params;
    State *s = state;
    s->amp = opz_mul_q31(opz_velocity_q31(velocity), s->track_gain);
    s->gains.started = 0;                  /* the first block starts at the target gains */
    s->phase[0] = 0;
    s->phase[1] = 0;
}

/* The key was released: the host moves the envelope to its release by itself. May be called twice. */
void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/* The block's 64 samples. `top` is a constant at each call, so this is two loops: from 11 kHz (inc 2^30) a saw's only
 * partial below Nyquist is its fundamental, -2/pi sin, played instead (the PolyBLEP's branch would run on half the
 * samples or more up there, more than a voice may spend). */
__attribute__((always_inline)) static inline void voice_block(fract32 *out, State *s, ADSR *env, uint32_t inc,
                                                              int32_t slope, uint32_t inc2, int32_t slope2,
                                                              fract32 a, fract32 dl, fract32 dr, int top)
{
    uint32_t r1 = opz_saw_recip(inc), r2 = opz_saw_recip(inc2);

    /* Locals for the loop (the compiler must assume writes to out[] could change *s and would reload it). */
    fract32 level = OPZ_ADSR_LEVEL(env), coef = OPZ_ADSR_COEF(env), step = OPZ_ADSR_STEP(env);
    fract32 gl = s->gains.l, gr = s->gains.r;
    uint32_t p1 = s->phase[0], p2 = s->phase[1];
    fract32 lp = s->lp;

    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        /* the sound: two saws at half scale each, through the low-pass */
        fract32 x = top ? -opz_mul_q31((opz_sine(p1) >> 1) + (opz_sine(p2) >> 1), 0x517cc1b7)
                        : (opz_saw(p1, inc, r1) >> 1) + (opz_saw(p2, inc2, r2) >> 1);
        fract32 y = opz_mul_q31(opz_onepole(&lp, x, a), level);   /* the envelope */
        /* ADD into both channels with their gains, saturating */
        out[2 * i] = opz_add_q31(out[2 * i], opz_mul_q31(y, gl));
        out[2 * i + 1] = opz_add_q31(out[2 * i + 1], opz_mul_q31(y, gr));
        /* advance: envelope, gains, phases (they wrap, as they should), glide */
        level = opz_env_tick(level, coef, step);
        gl = opz_add_q31(gl, dl);
        gr = opz_add_q31(gr, dr);
        p1 += inc;
        p2 += inc2;
        inc += (uint32_t)slope;
        inc2 += (uint32_t)slope2;
    }

    /* Store what the next block continues from. The host frees the voice when the envelope reaches stage 0. */
    OPZ_ADSR_LEVEL(env) = level;
    s->gains.l = gl;
    s->gains.r = gr;
    s->phase[0] = p1;
    s->phase[1] = p2;
    s->lp = lp;
}

/* 64 frames for one voice. ADD into out (interleaved stereo, 128 values, shared by every voice of the track). */
void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    State *s = state;

    /* 1. Stage 0: the voice is idle. */
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;

    /* 2. The host moves the envelope on (attack, decay, sustain, release, fade) with this block's knobs. */
    s_cb->updateParametersADSR(env, params[OPZ_P_ATTACK], params[OPZ_P_DECAY], params[OPZ_P_SUSTAIN],
                               params[OPZ_P_RELEASE]);

    /* 3. Per block. pitch can go past Nyquist (0x80000000: top notes with bend and tuning): hold it there. */
    uint32_t inc = pitch;
    int32_t slope = pitchSlope;
    if (inc > 0x7fffffffu || inc + ((uint32_t)slope << 6) > 0x7fffffffu) {
        inc = inc > 0x7fffffffu ? 0x7fffffffu : inc;
        slope = 0;
    }
    fract32 detune = opz_mul_q31(opz_param_q31(params[OPZ_P_P2]), DETUNE_MAX);
    uint32_t inc2 = inc + (uint32_t)opz_mul_q31((fract32)inc, detune);
    int32_t slope2 = slope + opz_mul_q31(slope, detune);
    if (inc2 > 0x7fffffffu) inc2 = 0x7fffffffu, slope2 = 0;
    /* low-pass coefficient: cutoff at the note's pitch transposed up 0..72 semitones by P1 */
    fract32 a = opz_onepole_coef(opz_transpose(inc, opz_param_u16(params[OPZ_P_P1]) * 72));
    /* level x velocity x track x key, balanced by pan: the OS applies neither level nor pan */
    fract32 dl, dr;
    opz_voice_gains(&s->gains, params, s->amp, opz_key_gain(inc), &dl, &dr);

    /* 4. The samples: the saws, or their fundamentals at the top of the keyboard. */
    if (inc >= 0x40000000u) voice_block(out, s, env, inc, slope, inc2, slope2, a, dl, dr, 1);
    else voice_block(out, s, env, inc, slope, inc2, slope2, a, dl, dr, 0);
}

/* The export table the OS looks up by name. Always the last line. */
OPZ_EXPORTS_INSTRUMENT();
