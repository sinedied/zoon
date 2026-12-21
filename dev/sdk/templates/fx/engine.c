/*
 * my_engine — an echo for the OP-Z's FX1 and FX2 tracks, made from zoon's effect template.
 *
 * The knobs, by what the code does with each (plug.json names them for players):
 *   P1     the echo time, synced to the tempo: 1/16, 1/8 triplet, 1/8, dotted 1/8, 1/4, dotted 1/4 (halved until it
 *          fits the 0.74 s buffer)
 *   P2     the feedback: one echo (0) .. 90 % (255), darkened a little on every repeat
 *   pan    the echoes' left/right balance, as TE's effects (opz_balance): left = min(2(1 - p), 1), right = min(2p, 1)
 *   level  output level, times the FX track's mixer gain and mute (`gain`)
 *          FX1/FX2 have no mix page: the OS pins pan to centre and level to full there, and only the track's LFO
 *          (targets pan, level) moves them; on tape they are the track's bytes. Apply both anyway.
 *
 * Like TE's effects it outputs the wet signal only: the OS adds each sending track's dry signal itself, by the FX
 * track's byte 12 (dry level: 255 keeps it, as this template's preset does; 0 crossfades it into the effect).
 *
 * The template shows what most effects need: a delay line in the large buffer the OS gives an effect (memRequest),
 * read safely before it has been filled (no clearing in init: the OS masks interrupts there), a sequencer key (the
 * tempo), per-block parameter maths, a per-sample loop over interleaved stereo, and writing all of `out`. Notes on the
 * FX track are ignored. About 125 cycles per sample (`opz cycles`; target 150, 200 at the worst).
 *
 * Ground rules: integers only (Q31 audio), opz_* helpers per sample, per-track data in `state`
 * (OPZ_FX_STATE_BYTES = 200 bytes), big buffers in `mem`.
 */
#include "opz_dsp.h"
#include "opz_engine.h"

#define DELAY_FRAMES 32768u                       /* per channel: 0.74 s; a power of two wraps with a mask */
#define DELAY_MASK   (DELAY_FRAMES - 1)
#define MEM_BYTES    (DELAY_FRAMES * 2 * 2)       /* interleaved int16: 128 KB, fits FX2's 256 KB pool */
#define FEEDBACK_MAX 0x73333333                   /* 0.9 */
#define TONE         0x50000000                   /* feedback low-pass coefficient: a gentle darkening */

/* Note values in twelfths of a beat: 1/16, 1/8T, 1/8, 1/8., 1/4, 1/4. */
static const uint8_t k_twelfths[6] = { 3, 4, 6, 9, 12, 18 };

typedef struct State {
    int16_t *buf;       /* the delay line in mem (NULL: pass the input through) */
    uint32_t write;     /* write position, frames */
    uint32_t filled;    /* frames written since init: older ones still hold the previous plug's bytes */
    uint32_t delay;     /* delay, frames */
    int32_t bpm;        /* the tempo and note value the delay was computed for */
    int32_t division;
    uint32_t te_tape_step; /* never written: TE's tape reads it after a switch (dev/docs/known-bugs.md, KB-8) */
    fract32 tone[2];    /* the feedback low-pass, left and right */
    uint32_t track;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");
#if defined(__bfin__)
_Static_assert(__builtin_offsetof(State, te_tape_step) == 0x18, "TE's tape reads the state word at 0x18");
#endif

static const ModuleCallbackInterface *s_cb;

/* Once at boot: ask for the delay line (capped by each track's pool: FX1 2 MB, FX2 256 KB, master 16 KB). */
uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = MEM_BYTES;
    return 1;
}

/* When an FX track switches to this plug. Interrupts are masked: no clearing of mem here. `track` is 8 (FX1),
 * 9 (FX2), 10 (tape) or 11 (master). Master's pool is too small for the delay line: leave the mix as it is there. */
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->buf = track == OPZ_TRACK_MASTER ? 0 : (int16_t *)mem;
    s->delay = 1;
    s->track = track;
}

/* Notes on an FX track are control input; this effect ignores them. params can be NULL here: never read it. Note
 * OPZ_NOTE_PLUG_SWITCH (255) comes right after init when the plug is selected: an engine that reads notes skips it. */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/* 64 frames of interleaved stereo: read in, write all 128 values of out. On master out is NULL: work in place. */
void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend;
    State *s = state;
    fract32 *dst = out ? out : (fract32 *)in;
    /* On tape the OS ducks the marked tracks' dry signal by the ducker until something resets it (only a restart
     * does): an effect that adds writes 0 every block. */
    if (s->track == OPZ_TRACK_TAPE) s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_TAPE_DUCKER, 0), 0);

    /* ---- per block: the delay from the tempo (recomputed only when it or P1 changes) ---- */
    int32_t bpm = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TEMPO, 0));
    if (bpm < 20 || bpm > 400) bpm = 120;
    int32_t division = (int32_t)(((params[OPZ_P_P1] & 0x7fffffffu) >> 16) * 6 >> 15);   /* 0..5 */
    if (division > 5) division = 5;
    if (bpm != s->bpm || division != s->division) {
        /* frames = 44100 * 60 / bpm * twelfths / 12, without a division: x * (2^31 / bpm) / 2^31 */
        uint32_t frames = (uint32_t)opz_mul_q31((fract32)(220500u * k_twelfths[division]), (fract32)opz_div_one_by((uint32_t)bpm));
        while (frames >= DELAY_FRAMES) frames >>= 1;
        s->delay = frames ? frames : 1;
        s->bpm = bpm;
        s->division = division;
    }
    fract32 feedback = opz_mul_q31(opz_param_q31(params[OPZ_P_P2]), FEEDBACK_MAX);
    fract32 out_gain = opz_mul_q31(opz_param_q31(params[OPZ_P_LEVEL]), gain), bl, br;
    opz_balance(params[OPZ_P_PAN], &bl, &br);                /* pan: the return's left/right balance */
    fract32 gl = opz_mul_q31(out_gain, bl), gr = opz_mul_q31(out_gain, br);

    int16_t *buf = s->buf;
    if (!buf) {                                              /* master (in place): the mix stays as it is */
        if (out)
            for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) dst[i] = in[i];
        return;
    }

    /* ---- per sample ---- */
    uint32_t write = s->write, filled = s->filled, delay = s->delay;
    fract32 tl = s->tone[0], tr = s->tone[1];
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        uint32_t r = 2 * ((write - delay) & DELAY_MASK), w = 2 * write;
        fract32 xl = in[2 * i], xr = in[2 * i + 1];
        /* the echo: silence until the line holds `delay` frames of this plug's audio */
        fract32 el = 0, er = 0;
        if (filled >= delay) {
            el = (fract32)buf[r] << 16;
            er = (fract32)buf[r + 1] << 16;
        }
        opz_onepole(&tl, el, TONE);
        opz_onepole(&tr, er, TONE);
        buf[w] = (int16_t)(opz_add_q31(xl, opz_mul_q31(tl, feedback)) >> 16);
        buf[w + 1] = (int16_t)(opz_add_q31(xr, opz_mul_q31(tr, feedback)) >> 16);
        dst[2 * i] = opz_mul_q31(el, gl);                    /* the wet signal only: the OS adds the dry */
        dst[2 * i + 1] = opz_mul_q31(er, gr);
        write = (write + 1) & DELAY_MASK;
        if (filled < DELAY_FRAMES) filled++;
    }
    s->write = write;
    s->filled = filled;
    s->tone[0] = tl;
    s->tone[1] = tr;
}

OPZ_EXPORTS_FX();
