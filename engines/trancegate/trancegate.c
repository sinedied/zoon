/*
 * trancegate — a trance gate for the OP-Z's tape track, programmed with the tape's own 16-step sequencer: every note
 * on the tape track opens the gate on the tracks marked for tape, and the key it is on decides how.
 *
 *   P1     length    the gate's length, 2 % .. 100 % of a sixteenth at the tempo (the keys' lengths multiply it)
 *   P2     shape     hard edges (0) .. soft, long edges up to a pumping swell (255)
 *   level  dry/wet   how much of the marked tracks goes through the gate: 0 as without tape, 255 only the gated signal
 *   pan    the gated signal's left/right balance (opz_balance)
 *   keys   one row each in the "keys" table (white 1-7: hold, x1/4, x1/2, x1, x1.5, x2, x4; white 8-14: the same at
 *          half volume; black: ratchets of 2, 3, 4 hits in a sixteenth, left, right, then the same at half volume).
 *          Hold keeps the gate open until the note ends: the sequencer's own note length
 *   filter, resonance, FX1/FX2 sends: the OS's, on the gated signal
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
#define NEVER       0xFFFFFFFFu

enum { SIDE_BOTH, SIDE_LEFT, SIDE_RIGHT, SIDE_PINGPONG };

/* 1 / hits in Q31 (the ratchet's spacing in sixteenths). */
static const fract32 k_inv_hits[5] = { 0, 0x7FFFFFFF, 0x40000000, 0x2AAAAAAB, 0x20000000 };

typedef struct State {
    fract32 env[2];        /* the gate, left and right */
    fract32 duck;          /* the ducker set last block: the OS applies it to this one */
    fract32 gain[2];       /* balance x gain, ramped */
    uint32_t pos;          /* samples into the current hit */
    uint32_t hit;          /* hits since the note */
    uint8_t key;           /* the keys table's row of the running gate */
    uint8_t note;          /* the note that opened it (its note-off closes a hold) */
    uint8_t active;        /* a gate runs */
    uint8_t held;          /* that note is still down */
    /* written by onNoteOn, taken by renderFX (which may run while onNoteOn is half done: `trigger` goes last) */
    uint8_t next_key, next_note, next_released, trigger;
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

/* Move `env` towards `target` by at most `up` or `down`. */
static fract32 slope(fract32 env, fract32 target, fract32 up, fract32 down)
{
    if (env < target) return opz_sub_q31(target, env) > up ? env + up : target;
    return opz_sub_q31(env, target) > down ? env - down : target;
}

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = 0;
    return 1;
}

/* When the tape switches to this plug (interrupts masked). The OS's ducker is not reset here: the first blocks
 * assume 0 and ramp from there. */
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)mem; (void)scratch;
    opz_clear(state, sizeof(State));
}

/* A note on the tape track (a key, or a step of its sequence): the gate starts at the next block. 255 follows init
 * when the plug is selected, and velocity 0 is a held note sent again: neither is a new gate. */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)params;
    State *s = state;
    if (note < 0 || note > 127 || !velocity) return;
    int k = note + 19;                                       /* (note - 53) mod 24 for 0..127 */
    while (k >= 24) k -= 24;
    s->next_key = (uint8_t)k;
    s->next_note = (uint8_t)note;
    s->next_released = 0;
    s->trigger = 1;
}

/* Ends a hold gate if it is its note (short and idempotent). */
void onNoteOff(int note, void *state)
{
    State *s = state;
    if (s->trigger && note == s->next_note) s->next_released = 1;
    if (note == s->note) s->held = 0;
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend;
    State *s = state;
    int playing = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_PLAYING, 0)) > 0;
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_TAPE_FREEZE, 0), !playing);   /* as TE's tape (Q-32) */

    if (s->trigger) {                                        /* a new note: its gate from the start */
        s->key = s->next_key < OPZ_TABLE_KEYS_ROWS ? s->next_key : 0;
        s->note = s->next_note;
        s->held = !s->next_released;
        s->trigger = 0;
        s->active = 1;
        s->pos = 0;
        s->hit = 0;
    }

    /* ---- the gate's timing, in samples: a sixteenth, the key's hits and how long each stays open ---- */
    int32_t bpm = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TEMPO, 0));
    if (bpm < 20 || bpm > 400) bpm = 120;
    uint32_t sixteenth = (uint32_t)opz_mul_q31(SIXTEENTH_K, (fract32)opz_div_one_by((uint32_t)bpm));
    uint32_t key = s->key;
    int32_t length = clampi(opz_table(KEYS, key, LENGTH), 0, 800);     /* % of P1's length; 0 = hold */
    fract32 level = clampi(opz_table(KEYS, key, LEVEL), 0, 100) * PCT;
    int32_t hits = clampi(opz_table(KEYS, key, HITS), 1, 4);
    int32_t side = clampi(opz_table(KEYS, key, SIDE), SIDE_BOTH, SIDE_PINGPONG);
    fract32 fraction = opz_add_q31(OPZ_ONE / 50, opz_mul_q31(opz_param_q31(params[OPZ_P_P1]), OPZ_ONE / 50 * 49));
    uint32_t spacing = (uint32_t)opz_mul_q31((fract32)sixteenth, k_inv_hits[hits]);
    uint32_t open = (uint32_t)opz_mul_q31(fraction, (fract32)spacing);    /* P1's length of one hit */
    int hold = length == 0;
    if (!hold) {
        open = (uint32_t)opz_mul_q31((fract32)(open * (uint32_t)length), PCT);
        if (hits > 1 && open > spacing) open = spacing;
    }
    uint32_t period = hits > 1 ? spacing : NEVER;            /* one hit, or ratchets repeating every `spacing` */
    uint32_t last = hold ? NEVER : (uint32_t)hits;           /* hold repeats its hits until the note ends */
    if (!s->active) last = 0;

    /* ---- P2: the edges, from 1 ms to a swell (45 % of the open time up, 50 % down) ---- */
    fract32 sh = opz_param_q31(params[OPZ_P_P2]);
    int32_t a = opz_mul_q31(opz_mul_q31(sh, OPZ_ONE / 100 * 45), (fract32)open);
    int32_t r = opz_mul_q31(opz_mul_q31(sh, OPZ_ONE / 2), (fract32)open);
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
    fract32 gl_step = opz_sub_q31(opz_mul_q31(gain, bl), gl) >> 8;
    fract32 gr_step = opz_sub_q31(opz_mul_q31(gain, br), gr) >> 8;

    /* ---- per sample ---- */
    uint32_t pos = s->pos, hit = s->hit;
    int held = s->held;
    fract32 el = s->env[0], er = s->env[1];
    /* closed for the whole block (no note yet, its hits over, a hold released, past a single hit's open time) and
     * silent: zeros, the gains and the hit count moved on as the loop below would, for a fraction of its cost */
    int closed = !el && !er && (hit >= last || (hold ? !held : period == NEVER && pos >= open));
    if (closed) {
        for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) out[i] = 0;
        gl += gl_step * OPZ_BLOCK_FRAMES;                    /* a quarter of the way: never saturates */
        gr += gr_step * OPZ_BLOCK_FRAMES;
        for (uint32_t n = OPZ_BLOCK_FRAMES; n;) {            /* the loop's ++pos >= period, a step at a time */
            uint32_t until = pos + 1 >= period ? 1 : period - pos;
            if (n < until) {
                pos += n;
                break;
            }
            n -= until;
            pos = 0;
            if (hit < NEVER) hit++;
        }
    } else {
        int one = hold && hits == 1;                         /* a plain hold: open while the note lasts */
        int ramping = gl_step || gr_step;
        const fract32 *x = in;
        fract32 *o = out;
        for (uint32_t rest = OPZ_BLOCK_FRAMES; rest;) {
            /* a stretch with one target for the gate: up to the block's end, the next hit or the open time's end */
            int on = hit < last && (hold ? held && (one || pos < open) : pos < open);
            int lft = side != SIDE_RIGHT && (side != SIDE_PINGPONG || !(hit & 1));
            int rgt = side != SIDE_LEFT && (side != SIDE_PINGPONG || (hit & 1));
            fract32 tl = on && lft ? level : 0, tr = on && rgt ? level : 0;
            uint32_t until = pos + 1 >= period ? 1 : period - pos;   /* samples to the next hit, its first included */
            uint32_t n = rest < until ? rest : until, k = 0;
            if (!one && pos < open && open - pos < n) n = open - pos;
            for (; k < n && (el != tl || er != tr || ramping); k++, x += 2, o += 2) {   /* an edge, the gain moving */
                el = slope(el, tl, up, down);
                er = slope(er, tr, up, down);
                gl = opz_add_q31(gl, gl_step);
                gr = opz_add_q31(gr, gr_step);
                fract32 wl = opz_mul_q31(opz_mul_q31(el, duck), gl), wr = opz_mul_q31(opz_mul_q31(er, duck), gr);
                o[0] = wl ? opz_mul_q31(bus_shape(x[0]), wl) : 0;
                o[1] = wr ? opz_mul_q31(bus_shape(x[1]), wr) : 0;
            }
            if (k < n) {                                     /* the gate at its target, the gain still */
                steady(x, o, n - k, opz_mul_q31(opz_mul_q31(el, duck), gl), opz_mul_q31(opz_mul_q31(er, duck), gr));
                x += 2 * (n - k);
                o += 2 * (n - k);
            }
            rest -= n;
            if (n == until) {
                pos = 0;
                if (hit < NEVER) hit++;
            } else {
                pos += n;
            }
        }
    }
    if (pos > 0x7FFFFFFFu) pos = 0x7FFFFFFFu;                /* a very long hold: stay open, never wrap */
    s->pos = pos;
    s->hit = hit;
    s->env[0] = el;
    s->env[1] = er;
    s->gain[0] = gl;
    s->gain[1] = gr;
}

OPZ_EXPORTS_FX();
