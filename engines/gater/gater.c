/*
 * gater — a trance gate for the OP-Z's tape track, programmed with the tape's own 16-step sequencer. The tracks marked
 * for tape pass untouched until a note plays on the tape track; the key decides what the gate does while it lasts.
 *
 *   P1     length    how much of each retrig, ratchet or ping-pong hit stays open, 2 % .. 100 % (holds follow
 *                    the note)
 *   P2     shape     hard edges (0) .. soft, long edges up to a pumping swell (255), scaled to P1's share of a hit
 *   level  dry/wet   how much of the marked tracks goes through the gate: 0 as without tape, 255 only the gated signal
 *   pan    the gated signal's left/right balance (opz_balance)
 *   keys   one row each in the "keys" table (white: hold at 100, 75, 50, 25 %, hold left, hold right, silence; the
 *          upper octave retrigs instead of holding; black: ratchets of 2, 3, 4 hits, ping-pong of 2 and 4; the upper
 *          octave at half volume)
 *   filter, resonance, FX1/FX2 sends: the OS's, on the gated signal
 *
 * A note acts from its start to the end of the step its release falls in: a hold (and silence) stays at the key's
 * volume on its side(s) while the note lasts; a retrig, ratchet or ping-pong cuts each step it covers into the key's
 * hits, each open for P1's share (the table's `length` column). After the release the gate stays closed to the end of
 * that step, then passes again. A release within a tick and a block of a step's edge counts as on it, so a note that
 * lasts whole steps leaves no gap. Steps count from the note's start (a sequenced note starts on its step).
 *
 * How it replaces the tracks (dev/docs/host.md "Tape track"): the OS scales every marked track's dry signal and sends
 * by 1 - ducker from the block after the ducker is set. The engine sets ducker = level (ramped) and outputs
 * in x e x gate, with e the ducker it set one block earlier, the one the OS applies now: the marked tracks sound
 * in x (1 - e + e x gate), and nothing doubles. Muting the tape lets the tracks through dry. The gate goes through the
 * drum/synth bus's soft clip as the dry signal does (the OS adds the tape after it), so dry/wet keeps the loudness.
 *
 * Integers only, no division in the sample loop, 200-byte state, no buffer.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_tweak.h"

#define DUCK_STEP   0x05D1745D              /* the ducker moves 1/22 per block at most: a full swing in 32 ms */
#define EDGE        44                      /* the shortest rise and fall, in samples (1 ms): no clicks */
#define SIXTEENTH_K 661500                  /* samples of a sixteenth at 1 BPM: 44100 * 60 / 4 */
#define PCT         0x0147AE14              /* 1 / 100 in Q31 */
#define TICK        0x05555555              /* 1 / 24 in Q31: a sequencer tick is 1/24 of a step */
#define FULL        0x7FFFFFFF
#define GRACE       (2 * OPZ_BLOCK_FRAMES)  /* after a step's end the gate waits this long for the note-off or the next
                                               note, which arrive with the block, not with the sample */

enum { SIDE_BOTH, SIDE_LEFT, SIDE_RIGHT, SIDE_PINGPONG };
enum { MODE_PASS, MODE_NOTE, MODE_TAIL };   /* no note: open; a note's steps; closed to the end of its last step */

/* 1 / hits in Q31 (the ratchet's spacing in steps). */
static const fract32 k_inv_hits[5] = { 0, 0x7FFFFFFF, 0x40000000, 0x2AAAAAAB, 0x20000000 };

typedef struct State {
    fract32 env[2];        /* the gate, left and right */
    fract32 duck;          /* the ducker set last block: the OS applies it to this one */
    fract32 gain[2];       /* balance x gain, ramped */
    uint32_t step_pos;     /* samples into the note's current step */
    uint32_t pos;          /* samples into the current hit */
    uint32_t since;        /* samples since the note started (saturating) */
    uint32_t wait;         /* samples the gate still holds where it is, after a step's end */
    uint8_t hit;           /* the step's current hit */
    uint8_t mode;
    uint8_t ending;        /* released at the end of a step: the note plays to it, then the gate passes */
    uint8_t key;           /* the keys table's row of the note */
    uint8_t note;          /* the note playing (its note-off releases it) */
    uint8_t held;          /* that note is still down */
    uint8_t stale;         /* the same key struck while still down: its old note-off may still come, just after */
    uint8_t started;       /* a block rendered: the output gains glide from then on */
    /* written by onNoteOn, taken by renderFX (which may run while onNoteOn is half done: `trigger` goes last) */
    uint8_t next_key, next_note, next_released, next_stale, next_cont, trigger;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");

static const ModuleCallbackInterface *s_cb;

static int32_t clampi(int32_t x, int32_t lo, int32_t hi) { return x < lo ? lo : x > hi ? hi : x; }

/* The drum/synth bus's soft clip, x + (x - x^3) / 2: the marked tracks' dry signal goes through it, the tape's
 * return does not (host.md "The instrument track after the engine"), so the open gate keeps their level and warmth. */
static fract32 bus_shape(fract32 x)
{
    return opz_add_q31(x, opz_sub_q31(x, opz_mul_q31(x, opz_mul_q31(x, x))) >> 1);
}

/* n frames of a steady gate: each channel's gain (env x ducker x balance) is fixed, so the bus shape and one multiply
 * per sample, or nothing for a closed side. */
static void steady(const fract32 *in, fract32 *out, uint32_t n, fract32 wl, fract32 wr)
{
    if (wl && wr) {
        for (uint32_t k = 0; k < n; k++, in += 2, out += 2) {
            out[0] = opz_mul_q31(bus_shape(in[0]), wl);
            out[1] = opz_mul_q31(bus_shape(in[1]), wr);
        }
    } else if (wl) {
        for (uint32_t k = 0; k < n; k++, in += 2, out += 2) {
            out[0] = opz_mul_q31(bus_shape(in[0]), wl);
            out[1] = 0;
        }
    } else if (wr) {
        for (uint32_t k = 0; k < n; k++, in += 2, out += 2) {
            out[0] = 0;
            out[1] = opz_mul_q31(bus_shape(in[1]), wr);
        }
    } else {
        for (uint32_t k = 0; k < 2 * n; k++) out[k] = 0;
    }
}

/* n frames of a steady gate while the output gain glides: each channel's gain moves by a fixed step per frame. */
static void glide(const fract32 *in, fract32 *out, uint32_t n, fract32 wl, fract32 wr, fract32 dl, fract32 dr)
{
    for (uint32_t k = 0; k < n; k++, in += 2, out += 2) {
        out[0] = opz_mul_q31(bus_shape(in[0]), wl);
        out[1] = opz_mul_q31(bus_shape(in[1]), wr);
        wl = opz_add_q31(wl, dl);
        wr = opz_add_q31(wr, dr);
    }
}

/* Move `env` towards `target` by at most `up` or `down`. */
static fract32 slope(fract32 env, fract32 target, fract32 up, fract32 down)
{
    if (env < target) return opz_sub_q31(target, env) > up ? env + up : target;
    return opz_sub_q31(env, target) > down ? env - down : target;
}

/* A step's end: the next one starts at its first hit; a released note's last step is over, so the gate passes. Either
 * way the gate first waits where it is: the note-off or the next note may still come with the next block. */
static void next_step(State *s)
{
    s->step_pos = 0;
    s->pos = 0;
    s->hit = 0;
    s->wait = GRACE;
    if (s->mode == MODE_TAIL || s->ending) {
        s->mode = MODE_PASS;
        s->ending = 0;
    }
}

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = 0;
    return 1;
}

/* When the tape switches to this plug (interrupts masked): the gate passes. The OS's ducker is not reset here: the
 * first blocks assume 0 and ramp from there. */
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)mem; (void)scratch;
    State *s = state;
    opz_clear(state, sizeof(State));
    s->env[0] = s->env[1] = FULL;
}

/* A note on the tape track (a key, or a step of its sequence): it takes over at the next block. 255 follows init
 * when the plug is selected: not a key. Velocity 0 is a note still held, sent again when another one is released:
 * it plays on from where the gate is. */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)params;
    State *s = state;
    if (note < 0 || note > 127) return;
    int k = note + 19;                                       /* (note - 53) mod 24 for 0..127 */
    while (k >= 24) k -= 24;
    s->next_key = (uint8_t)k;
    s->next_note = (uint8_t)note;
    s->next_released = 0;
    s->next_cont = !velocity;
    s->next_stale = velocity && s->held && note == s->note;
    s->trigger = 1;
}

/* Releases its note (short and idempotent). A note-off of the same key just after it was struck again is the old
 * note's: the new one plays on. */
void onNoteOff(int note, void *state)
{
    State *s = state;
    if (s->trigger && note == s->next_note) {
        if (s->next_stale) s->next_stale = 0;
        else s->next_released = 1;
        return;
    }
    if (note != s->note) return;
    if (s->stale) s->stale = 0;
    else s->held = 0;
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend;
    State *s = state;
    int playing = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_PLAYING, 0)) > 0;
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_TAPE_FREEZE, 0), !playing);   /* as TE's tape (Q-32) */

    if (s->trigger) {                                        /* a new note from its first step; a re-sent one plays on */
        int cont = s->next_cont && s->mode == MODE_NOTE;
        s->key = s->next_key < OPZ_TABLE_KEYS_ROWS ? s->next_key : 0;
        s->note = s->next_note;
        s->held = !s->next_released;
        s->stale = s->next_stale;
        s->trigger = 0;
        s->mode = MODE_NOTE;
        s->ending = 0;
        if (!cont) {
            s->step_pos = s->pos = s->since = s->wait = 0;
            s->hit = 0;
        }
    }

    /* ---- timing, in samples: a step at the tempo, the key's hits and how long each stays open ---- */
    int32_t bpm = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TEMPO, 0));
    if (bpm < 20 || bpm > 400) bpm = 120;
    uint32_t step = (uint32_t)opz_mul_q31(SIXTEENTH_K, (fract32)opz_div_one_by((uint32_t)bpm));
    uint32_t snap = (uint32_t)opz_mul_q31((fract32)step, TICK) + OPZ_BLOCK_FRAMES;
    uint32_t key = s->key;
    fract32 level = clampi(opz_table(KEYS, key, LEVEL), 0, 100) * PCT;
    uint32_t hits = (uint32_t)clampi(opz_table(KEYS, key, HITS), 1, 4);
    int32_t side = clampi(opz_table(KEYS, key, SIDE), SIDE_BOTH, SIDE_PINGPONG);
    int by_p1 = opz_table(KEYS, key, LENGTH) > 0;            /* 0: open while the note lasts; 1: P1's share of a hit */
    uint32_t spacing = hits > 1 ? (uint32_t)opz_mul_q31((fract32)step, k_inv_hits[hits]) : step;
    fract32 fraction = opz_add_q31(OPZ_ONE / 50, opz_mul_q31(opz_param_q31(params[OPZ_P_P1]), OPZ_ONE / 50 * 49));
    uint32_t share = (uint32_t)opz_mul_q31(fraction, (fract32)spacing);   /* P1's share of a hit */
    uint32_t open = by_p1 ? share : spacing;                  /* a hold stays open while its note lasts */
    if (spacing - open <= EDGE) open = spacing;              /* no gap shorter than an edge */

    /* ---- the note's place: tempo changes, a late old note-off's window, its release ---- */
    if (s->mode != MODE_PASS) {
        if (s->step_pos >= step) next_step(s);
        while (s->hit + 1u < hits && s->pos >= spacing) {
            s->pos -= spacing;
            s->hit++;
        }
    }
    if (s->stale && s->since >= snap) s->stale = 0;
    if (s->mode == MODE_NOTE && !s->held && !s->ending) {
        if (s->since >= step && s->step_pos < snap) {                       /* released as its step began */
            s->mode = MODE_PASS;
            s->wait = 0;
        }
        else if (step - s->step_pos <= snap) s->ending = 1;                /* as its step ends */
        else s->mode = MODE_TAIL;                                           /* within it: closed to its end */
    }

    /* ---- P2: the edges, from 1 ms to a swell (45 % of P1's share up, 50 % down) ---- */
    fract32 sh = opz_param_q31(params[OPZ_P_P2]);
    int32_t a = opz_mul_q31(opz_mul_q31(sh, OPZ_ONE / 100 * 45), (fract32)share);
    int32_t r = opz_mul_q31(opz_mul_q31(sh, OPZ_ONE / 2), (fract32)share);
    fract32 up = (fract32)opz_div_one_by((uint32_t)(a > EDGE ? a : EDGE));
    fract32 down = (fract32)opz_div_one_by((uint32_t)(r > EDGE ? r : EDGE));

    /* ---- level: the dry/wet mix, which is the ducker; the OS applies last block's ---- */
    fract32 duck = s->duck, target = gain > 0 ? opz_param_q31(params[OPZ_P_LEVEL]) : 0, next;
    if (duck < target) next = opz_sub_q31(target, duck) > DUCK_STEP ? duck + DUCK_STEP : target;
    else next = opz_sub_q31(duck, target) > DUCK_STEP ? duck - DUCK_STEP : target;
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_TAPE_DUCKER, 0), next);
    s->duck = next;

    /* ---- the output gains: TE's balance x gain, a quarter of the way per block ---- */
    fract32 bl, br;
    opz_balance(params[OPZ_P_PAN], &bl, &br);
    fract32 gl = s->gain[0], gr = s->gain[1];
    if (!s->started) {                                       /* the first block: the ducker fades it in from 0 */
        gl = opz_mul_q31(gain, bl);
        gr = opz_mul_q31(gain, br);
        s->started = 1;
    }
    fract32 gl_step = opz_sub_q31(opz_mul_q31(gain, bl), gl) >> 8;
    fract32 gr_step = opz_sub_q31(opz_mul_q31(gain, br), gr) >> 8;
    int ramping = gl_step || gr_step;

    /* ---- per sample, in stretches with one target for the gate: up to the block's end, the step's, the next hit or
     * the open time's end ---- */
    fract32 el = s->env[0], er = s->env[1];
    const fract32 *x = in;
    fract32 *o = out;
    for (uint32_t rest = OPZ_BLOCK_FRAMES; rest;) {
        fract32 tl = FULL, tr = FULL;
        uint32_t n = rest;
        if (s->wait) {                                       /* waiting after a step's end: the gate holds */
            tl = el;
            tr = er;
            if (n > s->wait) n = s->wait;
        }
        if (s->mode != MODE_PASS) {
            uint32_t to_step = step - s->step_pos;
            if (n > to_step) n = to_step;
            if (s->mode == MODE_TAIL) {
                if (!s->wait) tl = tr = 0;
            } else {
                uint32_t pos = s->pos, hit = s->hit;
                int on = pos < open;
                int lft = side != SIDE_RIGHT && (side != SIDE_PINGPONG || !(hit & 1));
                int rgt = side != SIDE_LEFT && (side != SIDE_PINGPONG || (hit & 1));
                if (!s->wait) {
                    tl = on && lft ? level : 0;
                    tr = on && rgt ? level : 0;
                }
                if (hit + 1 < hits && spacing - pos < n) n = spacing - pos;
                if (on && open - pos < n) n = open - pos;
            }
        }
        uint32_t k = 0;
        if (ramping) {                                       /* the output gain moving (a pan or gain change) */
            for (; k < n && (el != tl || er != tr); k++, x += 2, o += 2) {
                el = slope(el, tl, up, down);
                er = slope(er, tr, up, down);
                gl = opz_add_q31(gl, gl_step);
                gr = opz_add_q31(gr, gr_step);
                fract32 wl = opz_mul_q31(opz_mul_q31(el, duck), gl), wr = opz_mul_q31(opz_mul_q31(er, duck), gr);
                o[0] = wl ? opz_mul_q31(bus_shape(x[0]), wl) : 0;
                o[1] = wr ? opz_mul_q31(bus_shape(x[1]), wr) : 0;
            }
            if (k < n) {                                     /* the gate at its target */
                fract32 cl = opz_mul_q31(el, duck), cr = opz_mul_q31(er, duck);
                glide(x, o, n - k, opz_mul_q31(cl, gl), opz_mul_q31(cr, gr), opz_mul_q31(cl, gl_step),
                      opz_mul_q31(cr, gr_step));
                gl = opz_add_q31(gl, gl_step * (int32_t)(n - k));   /* a quarter of the way at most: no overflow */
                gr = opz_add_q31(gr, gr_step * (int32_t)(n - k));
                x += 2 * (n - k);
                o += 2 * (n - k);
            }
        } else {                                             /* the output gain still: ducker x gain once */
            fract32 kl = opz_mul_q31(duck, gl), kr = opz_mul_q31(duck, gr);
            for (; k < n && (el != tl || er != tr); k++, x += 2, o += 2) {   /* an edge */
                el = slope(el, tl, up, down);
                er = slope(er, tr, up, down);
                fract32 wl = opz_mul_q31(el, kl), wr = opz_mul_q31(er, kr);
                o[0] = wl ? opz_mul_q31(bus_shape(x[0]), wl) : 0;
                o[1] = wr ? opz_mul_q31(bus_shape(x[1]), wr) : 0;
            }
            if (k < n) {                                     /* the gate at its target */
                steady(x, o, n - k, opz_mul_q31(el, kl), opz_mul_q31(er, kr));
                x += 2 * (n - k);
                o += 2 * (n - k);
            }
        }
        rest -= n;
        if (s->wait) s->wait -= n;
        if (s->mode != MODE_PASS) {
            s->step_pos += n;
            s->pos += n;
            if (s->step_pos >= step) next_step(s);
            else if (s->mode == MODE_NOTE && s->hit + 1u < hits && s->pos >= spacing) {
                s->pos = 0;
                s->hit++;
            }
        }
    }
    s->since = s->since < 0x7FFFFFFFu - OPZ_BLOCK_FRAMES ? s->since + OPZ_BLOCK_FRAMES : 0x7FFFFFFFu;
    s->env[0] = el;
    s->env[1] = er;
    s->gain[0] = gl;
    s->gain[1] = gr;
}

OPZ_EXPORTS_FX();
