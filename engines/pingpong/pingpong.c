/*
 * pingpong — a stereo ping pong delay for the OP-Z's FX1 and FX2 tracks: the echoes bounce from one side to the other,
 * timed by the track's FX timing like TE's delay.
 *
 *   P1     feedback  one echo (0) .. long trails (255): each echo is the previous one x 0.92 P1, through the loop's
 *                    soft clip (the saturation tweak) and the tone filter, so it never runs away
 *   P2     tone      the repeats' one-pole low-pass, as TE's delay: 117 Hz (dark) at 0 .. flat (bright) at 255
 *   time   the FX timing (sequencer key 2: 1/128 .. 4 bars, 1-10 sixteenths; notes 53-76 on the FX track set it) at
 *          the tempo (key 4; pitch bend shifts it by up to 64 BPM); changes glide over ~0.37 s, as TE's delay
 *   pan    the echoes' left/right balance, as TE's effects (opz_balance): left = min(2(1 - p), 1), right = min(2p, 1)
 *   level  output level, times the FX track's mixer gain and mute (`gain`); pan and level ramp a quarter per block
 *
 * Tweaks (plug.json): spread (how far the echoes swing), start (the first echo's side), offset (the second side's
 * delay against the first: a dotted or swung feel), saturation (soft clipping in the loop) and wow (tape-like drift).
 *
 * Wet only, like TE's effects: the OS adds each sending track's dry signal by the FX track's byte 12 (dry level).
 *
 * Two mono lines in the effect's pool (memRequest 2 MB: 11.9 s per line on FX1; FX2's pool is 256 KB, so 1.49 s
 * there: the time clamps to what fits). The input (L + R) / 2 goes into line A; A's echo plays on the start side and,
 * x feedback, goes into line B; B's echo plays on the other side and, x feedback, goes back into A. The pool still
 * holds the previous plug's bytes: it is cleared a piece per block ahead of the write head (never in init, where
 * interrupts are masked), and what isn't cleared yet reads as silence.
 *
 * Integers only (Q31 audio, int16 in the lines), no division per sample, per-track data in `state`.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_tweak.h"

#define MEM_BYTES    OPZ_FX1_POOL_BYTES          /* 2 MB: FX1's whole pool */
#define CLEAR_FRAMES 1024u                       /* frames of each line cleared per block (4 KB; even) */
#define FB_MAX       0x75c28f5c                  /* 0.92 */
#define PCT          21474836                    /* 1 % in Q31 */
#define THIRD        0x2aaaaaab                  /* 1/3 */
#define WOW_FRAMES   96                          /* the wow's swing at 100 %, frames (2.2 ms) */
#define WOW_INC      3428183u                    /* 0.55 Hz, per block */
#define FLUTTER_INC  40514000u                   /* 6.5 Hz, per block */
#define START_TIMING 5                           /* 3/16: the default FX timing of every project */

/* FX timing index -> frames at 1 BPM: 44100 * 60 * 4 * (the note as a fraction of a whole note); divided by the
 * tempo per block. White keys 1/128 .. 4 bars, black keys 1..10 sixteenths (dev/docs/host.md "FX tracks"). */
static const int32_t k_frames_1bpm[24] = {
    82688,   661500,   110250,  1323000, 165375,  1984500, 220500,   330750,
    2646000, 441000,   3307500, 882000,  1764000, 3969000, 3528000,  4630500,
    5292000, 5292000,  10584000, 21168000, 5953500, 31752000, 6615000, 42336000,
};

typedef struct State {
    int16_t *line[2];   /* A (fed by the input), B (fed by A); NULL on master: pass the input through */
    uint32_t mask;      /* frames per line - 1 (a power of two) */
    uint32_t cleared;   /* frames of each line cleared so far: the rest still holds the previous plug's bytes */
    uint32_t write;     /* write position, frames */
    int32_t delay[2];   /* the lines' delays, frames << 8, gliding to their targets */
    fract32 tone[2];    /* the one-pole low-pass on each line's echo */
    fract32 gain[2];    /* the output gains, left and right, ramped */
    uint32_t wow, flutter;   /* the drift's phases */
    int32_t drift;      /* the drift at the end of the last block, frames << 8 */
    int32_t track;
    uint8_t started;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");

static const ModuleCallbackInterface *s_cb;

static int32_t clampi(int32_t v, int32_t lo, int32_t hi) { return v < lo ? lo : v > hi ? hi : v; }

/* Once at boot: FX1's whole pool (FX2's is 256 KB: init sizes the lines by the track). */
uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = MEM_BYTES;
    return 1;
}

/* When an FX track switches to this plug. Interrupts are masked: only the state is cleared here. */
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->track = (int32_t)track;
    if (track == OPZ_TRACK_MASTER || !mem) return;
    uint32_t frames = (track == OPZ_TRACK_FX2 ? OPZ_FX2_POOL_BYTES : MEM_BYTES) / 4;   /* two int16 lines */
    s->mask = frames - 1;
    s->line[0] = (int16_t *)mem;
    s->line[1] = (int16_t *)mem + frames;
}

/* Notes on an FX track set its timing, as TE's delay does (keys 3 and 2 of the track). params may be NULL. */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)velocity; (void)params;
    State *s = state;
    if (note < 53 || note > 76) return;
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_HAS_FX_TIMING, s->track), 1);
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_FX_TIMING, s->track), note - 53);
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/* A line's sample `back` frames (<< 8) behind the write head, linearly interpolated; silence where not cleared. */
static inline fract32 tap(const int16_t *line, uint32_t write, int32_t back, uint32_t mask, uint32_t cleared)
{
    uint32_t p0 = (write - (uint32_t)(back >> 8)) & mask, p1 = (p0 - 1) & mask;
    int32_t a = p0 < cleared ? line[p0] : 0, b = p1 < cleared ? line[p1] : 0;
    return (a + (((b - a) * (back & 255)) >> 8)) * 65536;
}

/* Soft clip in the loop: y - d y^3 / 3 (unity slope at 0, so the feedback's gain stays P1's). */
static inline fract32 saturate(fract32 y, fract32 d3)
{
    return opz_sub_q31(y, opz_mul_q31(opz_mul_q31(opz_mul_q31(y, y), y), d3));
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    State *s = state;
    fract32 *dst = out ? out : (fract32 *)in;
    if (!s->line[0]) {                                       /* master (in place): the mix stays as it is */
        if (out)
            for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) dst[i] = in[i];
        return;
    }

    /* ---- per block: clear the next piece of the lines ---- */
    uint32_t frames = s->mask + 1, cleared = s->cleared;
    if (cleared < frames) {
        uint32_t end = cleared + CLEAR_FRAMES > frames ? frames : cleared + CLEAR_FRAMES;
        /* two frames per 32-bit store: the pool, both lines and every piece start on a 4-byte boundary */
        uint32_t *a = (uint32_t *)(void *)(s->line[0] + cleared), *b = (uint32_t *)(void *)(s->line[1] + cleared);
        for (uint32_t i = 0; i < (end - cleared) >> 1; i++) {
            a[i] = 0;
            b[i] = 0;
        }
        s->cleared = cleared = end;
    }

    /* ---- per block: the delays from the FX timing and the tempo (bend: +-64 BPM) ---- */
    int32_t timing = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_FX_TIMING, s->track));
    if (timing < 0 || timing > 23) timing = START_TIMING;
    int32_t bpm = clampi(s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TEMPO, 0)), 20, 400);
    bpm = clampi(bpm + (pitchBend >> 25), 20, 400);
    int32_t wow_pct = clampi(opz_tweak(OPZ_TWEAK_WOW), 0, 100);
    int32_t longest = (int32_t)frames - 4 - WOW_FRAMES;      /* room for the drift and the interpolation */
    int32_t a = clampi(opz_mul_q31(k_frames_1bpm[timing], (fract32)opz_div_one_by((uint32_t)bpm)), 2 + WOW_FRAMES, longest);
    int32_t b = clampi(opz_mul_q31(a * clampi(opz_tweak(OPZ_TWEAK_OFFSET), 25, 200), PCT), 2 + WOW_FRAMES, longest);
    int32_t target[2] = { a << 8, b << 8 }, step[2];
    if (!s->started) {
        s->delay[0] = target[0];
        s->delay[1] = target[1];
        s->started = 1;
    }
    for (int k = 0; k < 2; k++) step[k] = (target[k] - s->delay[k]) >> 14;   /* 1/256 of the way per block */

    /* the drift: a slow wow and a little flutter, ramped across the block */
    s->wow += WOW_INC;
    s->flutter += FLUTTER_INC;
    int32_t swing = opz_mul_q31(wow_pct * PCT, WOW_FRAMES << 8);   /* frames << 8 */
    int32_t drift = opz_mul_q31(swing, opz_add_q31(opz_mul_q31(opz_sine(s->wow), 0x6ccccccd),
                                                   opz_mul_q31(opz_sine(s->flutter), 0x13333333)));
    int32_t drift_step = (drift - s->drift) >> 6, dr = s->drift;
    s->drift = drift;

    /* the knobs and tweaks */
    fract32 fb = opz_mul_q31(opz_param_q31(params[OPZ_P_P1]), FB_MAX);
    uint32_t p2 = params[OPZ_P_P2] & 0x7fffffffu;
    fract32 tone = s_cb->k_lp_table[34 + (p2 >> 25) + (p2 >> 26)];
    fract32 d3 = opz_mul_q31(clampi(opz_tweak(OPZ_TWEAK_SATURATION), 0, 100) * PCT, THIRD);
    fract32 spread = clampi(opz_tweak(OPZ_TWEAK_SPREAD), 0, 100) * PCT;
    fract32 main = (OPZ_ONE >> 1) + (spread >> 1), cross = (OPZ_ONE >> 1) - (spread >> 1);
    int right_first = opz_tweak(OPZ_TWEAK_START) != 0;

    /* the output: TE's balance x level x gain, a quarter of the way per block */
    fract32 out_gain = opz_mul_q31(opz_param_q31(params[OPZ_P_LEVEL]), gain), bl, br;
    opz_balance(params[OPZ_P_PAN], &bl, &br);
    fract32 gl = s->gain[0], gr = s->gain[1];
    fract32 gl_step = opz_sub_q31(opz_mul_q31(out_gain, bl), gl) >> 8;
    fract32 gr_step = opz_sub_q31(opz_mul_q31(out_gain, br), gr) >> 8;

    /* ---- per sample ---- */
    int16_t *la = s->line[0], *lb = s->line[1];
    uint32_t mask = s->mask, write = s->write;
    int32_t da = s->delay[0], db = s->delay[1];
    fract32 ta = s->tone[0], tb = s->tone[1];
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        da += step[0];
        db += step[1];
        dr += drift_step;
        fract32 ea = opz_onepole(&ta, tap(la, write, da + dr, mask, cleared), tone);   /* the start side's echo */
        fract32 eb = opz_onepole(&tb, tap(lb, write, db + dr, mask, cleared), tone);   /* the other side's */
        fract32 x = (in[2 * i] >> 1) + (in[2 * i + 1] >> 1);
        la[write] = (int16_t)(saturate(opz_add_q31(x, opz_mul_q31(eb, fb)), d3) >> 16);
        lb[write] = (int16_t)(saturate(opz_mul_q31(ea, fb), d3) >> 16);
        fract32 first = opz_add_q31(opz_mul_q31(ea, main), opz_mul_q31(eb, cross));
        fract32 second = opz_add_q31(opz_mul_q31(eb, main), opz_mul_q31(ea, cross));
        gl = opz_add_q31(gl, gl_step);
        gr = opz_add_q31(gr, gr_step);
        dst[2 * i] = opz_mul_q31(right_first ? second : first, gl);   /* the wet signal only */
        dst[2 * i + 1] = opz_mul_q31(right_first ? first : second, gr);
        write = (write + 1) & mask;
    }
    s->write = write;
    s->delay[0] = da;
    s->delay[1] = db;
    s->tone[0] = ta;
    s->tone[1] = tb;
    s->gain[0] = gl;
    s->gain[1] = gr;
}

OPZ_EXPORTS_FX();
