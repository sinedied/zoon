/*
 * gater — a trance gate for the OP-Z's tape track, programmed with the tape's own 16-step sequencer: a note on the
 * tape track gates the tracks marked for tape, and its key decides how while it lasts. The play mode decides what
 * happens between notes and what a key's volume means.
 *
 *   P1     split     where each step splits, 10 % .. 50 % (byte 128) .. 90 %: the 1/2 keys open up to it, the 2nd half
 *                    from it, a 3/2's extra step up to it (holds follow the note)
 *   P2     shape     bipolar: hard edges at the centre; left a swell, up to rising over the whole window (a step for
 *                    a hold) and falling over the whole closed part after it: a smooth pump across each step at 0;
 *                    right each window plucks: a hard rise, then a decay that ends with it, from its last moments to
 *                    all of it; a hold's release falls up to half a step
 *   level  dry/wet   how much of the marked tracks goes through the gate: 0 as without tape, 255 only the gated signal
 *   pan    the gated signal's left/right balance (opz_balance)
 *   play mode, the tape's note style (hold track + blue dial, params[17] >> 29, as TE's drum sampler and orbit read it;
 *          nothing else reads it on the tape):
 *          retrig  pass: between notes the tracks pass
 *          mono    closed (the preset): between notes the tracks are cut while the sequencer plays, pass stopped
 *          gate    duck: the tracks pass, each window dips them by the key's volume (the gate played inverted:
 *                  the silence key cuts); with P2 right a sidechain pump
 *          loop    chance: as closed, each step plays at full volume with the key's volume as its odds, else stays
 *                  closed
 *   keys   one row each in the "keys" table. Lower octave, both sides: 1/2, 3/2, hold, reverse, 2nd half, tremolo,
 *          silence, each black key the white key on its left at 50 %. Upper octave, one side each, mirrored: 1/2, 3/2,
 *          hold on the left from F, on the right from E, each 50 % twin next to it towards the middle. Columns:
 *          `length` the window open in each step (note, 1/2, 3/2, 2nd half), `side`, and `curve`: the gate, a reverse
 *          (rises across the window, then cuts) or a tremolo (a hold: one smooth cycle a step, open on the beat; a
 *          window: a smooth bump over it)
 *   filter, resonance, FX1/FX2 sends: the OS's, on the gated signal
 *
 * A note acts from its start to the end of the step its release falls in: a hold (and silence) stays at the key's
 * volume on its side(s) while the note lasts; a window key opens its part of every step it covers (a step after the
 * note's first opens late by the wait below and stays open as long after it). After the release the gate stays closed
 * to the end of that step, then rests again. A release within a tick and a block of a step's edge counts as on it, so
 * a note that lasts whole steps leaves no gap. Steps count from the note's start (a sequenced note starts on its step).
 * So the sequencer's 1/16 steps program a 1/32 gate. A 3/2 is a hold that stays open half a step more: through its
 * note's last step (a release within a step counts as at its end), then the next step up to the split, closed to that
 * step's end, then the gate rests; a note on that step takes over at its start.
 *
 * How it replaces the tracks (dev/docs/host.md "Tape track"): the OS scales every marked track's dry signal and sends
 * by 1 - ducker from the block after the ducker is set. The engine sets ducker = level (ramped) and outputs
 * in x e x gate, with e the ducker it set one block earlier, the one the OS applies now: the marked tracks sound
 * in x (1 - e + e x gate), and nothing doubles. Muting the tape lets the tracks through dry. The gate goes through the
 * drum/synth bus's soft clip as the dry signal does (the OS adds the tape after it), so dry/wet keeps the loudness.
 *
 * Integers only, no division in the sample loop, 200-byte state, no buffer. The sample loops are Blackfin asm (the
 * bus's soft clip and the gate in seven instructions a sample) with a C twin that gives the same bits for the simulator
 * and the lab.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_shape.h"
#include "opz_tweak.h"

#define DUCK_STEP   0x05D1745D              /* the ducker moves 1/22 per block at most: a full swing in 32 ms */
#define EDGE        44                      /* the shortest rise and fall, in samples (1 ms): no clicks */
#define SIXTEENTH_K 661500                  /* samples of a sixteenth at 1 BPM: 44100 * 60 / 4 */
#define PCT         0x0147AE14              /* 1 / 100 in Q31 */
#define TICK        0x05555555              /* 1 / 24 in Q31: a sequencer tick is 1/24 of a step */
#define FULL        0x7FFFFFFF
#define EDGE_STEP   0x02E8BA2E              /* 1 / EDGE in Q31: the hard edge's step per sample */
#define WEIGHT_MAX  0x7FFF7FFF              /* the weights' top: room for their rounding bias (0x8000) */
#define GRACE       (2 * OPZ_BLOCK_FRAMES)  /* after a step's end the gate waits this long for the note-off or the next
                                               note, which arrive with the block, not with the sample */

enum { SIDE_BOTH, SIDE_LEFT, SIDE_RIGHT };
enum { LEN_NOTE, LEN_HALF, LEN_3H, LEN_SECOND };   /* a key's window in each step (the keys table's `length`) */
/* no note: at rest; a note's steps; closed to the end of its last step; a 3/2's extra step (open up to the split) */
enum { MODE_PASS, MODE_NOTE, MODE_TAIL, MODE_EXTRA };
enum { PM_PASS, PM_CLOSED, PM_DUCK, PM_CHANCE };   /* the play mode, params[17] >> 29: retrig, mono, gate, loop */
enum { CURVE_GATE, CURVE_REVERSE, CURVE_TREMOLO };   /* a key's shape while open (the keys table's `curve`) */

/* 1 / n in Q31 for n = 1..64 (a stretch's length): a curve's chord over a stretch, no division. */
static const fract32 k_inv_n[65] = {
    0x00000000, 0x7FFFFFFF, 0x3FFFFFFF, 0x2AAAAAAA, 0x1FFFFFFF, 0x19999999,
    0x15555555, 0x12492492, 0x0FFFFFFF, 0x0E38E38E, 0x0CCCCCCC, 0x0BA2E8BA,
    0x0AAAAAAA, 0x09D89D89, 0x09249249, 0x08888888, 0x07FFFFFF, 0x07878787,
    0x071C71C7, 0x06BCA1AF, 0x06666666, 0x06186186, 0x05D1745D, 0x0590B216,
    0x05555555, 0x051EB851, 0x04EC4EC4, 0x04BDA12F, 0x04924924, 0x0469EE58,
    0x04444444, 0x04210842, 0x03FFFFFF, 0x03E0F83E, 0x03C3C3C3, 0x03A83A83,
    0x038E38E3, 0x03759F22, 0x035E50D7, 0x03483483, 0x03333333, 0x031F3831,
    0x030C30C3, 0x02FA0BE8, 0x02E8BA2E, 0x02D82D82, 0x02C8590B, 0x02B93105,
    0x02AAAAAA, 0x029CBC14, 0x028F5C28, 0x02828282, 0x02762762, 0x026A439F,
    0x025ED097, 0x0253C825, 0x02492492, 0x023EE08F, 0x0234F72C, 0x022B63CB,
    0x02222222, 0x02192E29, 0x02108421, 0x02082082, 0x01FFFFFF
};

typedef struct State {
    fract32 env[2];        /* the gate, left and right */
    fract32 duck;          /* the ducker set last block: the OS applies it to this one */
    fract32 gain[2];       /* balance x gain, ramped */
    uint32_t step_pos;     /* samples into the note's current step */
    uint32_t since;        /* samples since the note started (saturating) */
    uint32_t wait;         /* samples the gate still holds where it is, after a step's end */
    uint32_t late;         /* samples a step after the note's first opens late (that wait): open as long after it */
    uint8_t mode;
    uint8_t ending;        /* released at the end of a step: the note plays to it, then the gate rests */
    uint8_t ext;           /* the key is a 3/2: after its note's last step, the next one opens up to the split */
    uint8_t prev_play;     /* chance: the last step's draw, which a 3/2's extra step keeps */
    uint8_t key;           /* the keys table's row of the note */
    uint8_t note;          /* the note playing (its note-off releases it) */
    uint8_t held;          /* that note is still down */
    uint8_t stale;         /* the same key struck while still down: its old note-off may still come, just after */
    uint8_t started;       /* a block rendered: the output gains glide from then on */
    uint8_t pm;            /* the play mode of the last block (duck plays the gate inverted: a change flips env) */
    uint8_t roll;          /* a step has begun: chance draws whether it plays */
    uint8_t play;          /* chance: the current step plays */
    uint32_t seed;         /* chance's random numbers (a linear congruential generator, seeded in init) */
    uint32_t c_period, t_inc;   /* a held tremolo: its period (a step) and its phase's step per sample (a turn 2^32) */
    uint32_t c_wlen;       /* a reverse's rise or a tremolo bump's length, in samples */
    fract32 w_inv;         /* and 1 / it in Q31 */
    /* per-block values kept until what they come from changes (a reciprocal costs ~60 cycles) */
    int32_t c_bpm;         /* the tempo of c_step */
    uint32_t c_step;       /* a step at that tempo, in samples */
    fract32 up, down;      /* the gate's rise and fall per sample */
    uint32_t up_len, down_len;  /* their lengths, in samples (a full swing) */
    uint32_t c_fall;       /* P2 right of the centre: the decay inside a window, its length in samples */
    fract32 c_level;       /* and the key's volume it falls from */
    uint32_t pk, pk_len;   /* that decay's step per sample (level / c_fall) and its full swing */
    /* written by onNoteOn, taken by renderFX (which may run while onNoteOn is half done: `trigger` goes last) */
    uint8_t next_key, next_note, next_released, next_stale, next_cont, trigger;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");

static const ModuleCallbackInterface *s_cb;

static int32_t clampi(int32_t x, int32_t lo, int32_t hi) { return x < lo ? lo : x > hi ? hi : x; }

/* x through the drum/synth bus's soft clip, x + (x - x^3) / 2, times the gate's weight w: the marked tracks' dry signal
 * goes through that clip, the tape's return does not (host.md "The instrument track after the engine"), so the open
 * gate keeps their level and warmth. x w (1.5 - 0.5 x^2) = 2 x (a - b x^2), with b = w / 4 and a = w - b: x^2 and
 * the gain a - b x^2 at 16 bits (an error near -90 dBFS; w's 0x8000 bias rounds the gain), x at 32 bits.
 * Seven instructions on the Blackfin, with orbit's 32 x 16 product; the C below gives the same bits. */
static inline fract32 shape_gate(fract32 x, int32_t a, int32_t b)
{
#if defined(__bfin__)
    fract32 r;
    __asm__("%0 = %1.H * %1.H;\n\t"
            "%0 = %0.H * %3.H;\n\t"
            "%0 = %2 - %0;\n\t"
            "A1 = %0.H * %1.L (M), A0 = %0.H * %1.H;\n\t"
            "A1 = A1 >>> 15;\n\t"
            "%0 = (A0 += A1);\n\t"
            "%0 = %0 << 1 (S);"
            : "=&d"(r) : "d"(x), "d"(a), "d"(b) : "A0", "A1");
    return r;
#else
    int32_t h = x >> 16;
    int32_t g = a - opz_mul16(opz_mul16(h, h) >> 16, b >> 16);
    return opz_shl_q31(opz_mul_q31((fract32)((uint32_t)g & 0xffff0000u), x), 1);
#endif
}

/* n frames at fixed weights (wl, wr biased; below 0x10000 = closed, exact zeros): a closed side writes zeros. Both
 * sides open is the common case (passing, a hold): on the Blackfin one asm frame does both shape_gates with the loads
 * and stores paired with the multiplies, 16 instructions. */
static void steady(const fract32 *in, fract32 *out, uint32_t n, int32_t wl, int32_t wr)
{
    int32_t bl = wl >> 2, br = wr >> 2, al = wl - bl, ar = wr - br;
    int l = wl >> 16 != 0, r = wr >> 16 != 0;
    if (l && r) {
#if defined(__bfin__)
        for (uint32_t k = 0; k < n; k++) {
            int32_t xl, xr, t;
            __asm__ volatile("%2 = [%0++];\n\t"
                             "%4 = %2.H * %2.H || %3 = [%0++] || NOP;\n\t"
                             "%4 = %4.H * %6.H;\n\t"
                             "%4 = %5 - %4;\n\t"
                             "A1 = %4.H * %2.L (M), A0 = %4.H * %2.H;\n\t"
                             "A1 = A1 >>> 15;\n\t"
                             "%4 = (A0 += A1);\n\t"
                             "%4 = %4 << 1 (S);\n\t"
                             "%2 = %3.H * %3.H || [%1++] = %4 || NOP;\n\t"
                             "%2 = %2.H * %8.H;\n\t"
                             "%2 = %7 - %2;\n\t"
                             "A1 = %2.H * %3.L (M), A0 = %2.H * %3.H;\n\t"
                             "A1 = A1 >>> 15;\n\t"
                             "%2 = (A0 += A1);\n\t"
                             "%2 = %2 << 1 (S);\n\t"
                             "[%1++] = %2;"
                             : "+a"(in), "+a"(out), "=&d"(xl), "=&d"(xr), "=&d"(t)
                             : "d"(al), "d"(bl), "d"(ar), "d"(br)
                             : "A0", "A1", "memory");
        }
#else
        for (uint32_t k = 0; k < n; k++, in += 2, out += 2) {
            out[0] = shape_gate(in[0], al, bl);
            out[1] = shape_gate(in[1], ar, br);
        }
#endif
    } else if (l) {
        for (uint32_t k = 0; k < n; k++, in += 2, out += 2) {
            out[0] = shape_gate(in[0], al, bl);
            out[1] = 0;
        }
    } else if (r) {
        for (uint32_t k = 0; k < n; k++, in += 2, out += 2) {
            out[0] = 0;
            out[1] = shape_gate(in[1], ar, br);
        }
    } else {
        for (uint32_t k = 0; k < 2 * n; k++) out[k] = 0;
    }
}

/* One frame of moving weights: each weight grows by its d, then shapes and gates its side as steady() does. On the
 * Blackfin the weights' updates, loads and stores pair with the multiplies: 21 instructions a frame. */
static inline void ramp_frame(const fract32 **in, fract32 **out, int32_t *wl, int32_t *wr, int32_t dl, int32_t dr)
{
#if defined(__bfin__)
    const fract32 *i = *in;
    fract32 *o = *out;
    int32_t l = *wl, r = *wr, x, t, b;
    __asm__ volatile("%2 = %2 + %7 (NS) || %4 = [%0++] || NOP;\n\t"
                     "%6 = %2 >>> 2;\n\t"
                     "%5 = %4.H * %4.H;\n\t"
                     "%5 = %5.H * %6.H;\n\t"
                     "%6 = %2 - %6;\n\t"
                     "%5 = %6 - %5;\n\t"
                     "A1 = %5.H * %4.L (M), A0 = %5.H * %4.H;\n\t"
                     "A1 = A1 >>> 15 || %4 = [%0++] || NOP;\n\t"
                     "%5 = (A0 += A1);\n\t"
                     "%5 = %5 << 1 (S);\n\t"
                     "%3 = %3 + %8 (NS) || [%1++] = %5 || NOP;\n\t"
                     "%6 = %3 >>> 2;\n\t"
                     "%5 = %4.H * %4.H;\n\t"
                     "%5 = %5.H * %6.H;\n\t"
                     "%6 = %3 - %6;\n\t"
                     "%5 = %6 - %5;\n\t"
                     "A1 = %5.H * %4.L (M), A0 = %5.H * %4.H;\n\t"
                     "A1 = A1 >>> 15;\n\t"
                     "%5 = (A0 += A1);\n\t"
                     "%5 = %5 << 1 (S);\n\t"
                     "[%1++] = %5;"
                     : "+a"(i), "+a"(o), "+d"(l), "+d"(r), "=&d"(x), "=&d"(t), "=&d"(b)
                     : "d"(dl), "d"(dr)
                     : "A0", "A1", "memory");
    *in = i;
    *out = o;
    *wl = l;
    *wr = r;
#else
    const fract32 *i = *in;
    fract32 *o = *out;
    int32_t l = *wl + dl, r = *wr + dr;
    o[0] = shape_gate(i[0], l - (l >> 2), l >> 2);
    o[1] = shape_gate(i[1], r - (r >> 2), r >> 2);
    *in = i + 2;
    *out = o + 2;
    *wl = l;
    *wr = r;
#endif
}

/* n frames of moving weights: each grows by d per frame, and d by dd (a gate edge and a gain glide at once). */
static void ramp(const fract32 *in, fract32 *out, uint32_t n, int32_t wl, int32_t wr, int32_t dl, int32_t dr,
                 int32_t ddl, int32_t ddr)
{
    if (!ddl && !ddr) {
        for (uint32_t k = 0; k < n; k++) ramp_frame(&in, &out, &wl, &wr, dl, dr);
    } else {
        for (uint32_t k = 0; k < n; k++) {
            ramp_frame(&in, &out, &wl, &wr, dl, dr);
            dl += ddl;
            dr += ddr;
        }
    }
}

/* The gate's way from e to its target t: the step per sample, and the samples it moves by that step before the last
 * one lands on t (m - 1 of m = ceil(|t - e| / slope)); with one sample left, the step is the whole way. 0: at t. */
static uint32_t edge(fract32 e, fract32 t, uint32_t up, uint32_t up_len, uint32_t down, uint32_t down_len,
                     fract32 *step)
{
    *step = 0;
    if (e == t) return 0;
    int rise = e < t;
    uint32_t d = rise ? (uint32_t)(t - e) : (uint32_t)(e - t);
    uint32_t sz = rise ? up : down, len = rise ? up_len : down_len;
    uint32_t m = (uint32_t)opz_mul_q31((fract32)d, (fract32)len) + 1;   /* about d / sz, then exact */
    while (m > 1 && sz * (m - 1) >= d) m--;
    while (sz * m < d) m++;
    if (m == 1) {
        *step = t - e;
        return 1;
    }
    *step = rise ? (fract32)sz : -(fract32)sz;
    return m - 1;
}

/* The gate straight towards t over n samples (a curve's chord), never past it nor faster than a hard edge: its step per
 * sample; 1 if it lands on t at the n-th sample. */
static int land(fract32 e, fract32 t, uint32_t n, fract32 *step)
{
    int32_t d = t > e ? opz_mul_q31(t - e, k_inv_n[n]) : opz_mul_q31(e - t, k_inv_n[n]);
    int lands = d <= EDGE_STEP;
    if (!lands) d = EDGE_STEP;
    *step = t > e ? d : -d;
    return lands;
}

/* A step's end: a released note's last step is over, so the gate rests. Either way the gate first waits where it is:
 * the note-off or the next note may still come with the next block. */
static void next_step(State *s)
{
    s->step_pos = 0;
    s->prev_play = s->play;
    s->roll = 1;
    s->wait = s->late = GRACE;
    if (s->mode == MODE_EXTRA) s->mode = MODE_PASS;
    else if (s->mode == MODE_TAIL || s->ending) {
        s->mode = s->ending && s->ext ? MODE_EXTRA : MODE_PASS;   /* a 3/2 opens half a step more, no new draw */
        if (s->mode == MODE_EXTRA) s->roll = 0;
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

/* When the tape switches to this plug (interrupts masked): the gate starts open (closed and chance close it over its
 * fall). The OS's ducker is not reset here: the first blocks assume 0 and ramp from there. */
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)mem; (void)scratch;
    State *s = state;
    opz_clear(state, sizeof(State));
    s->env[0] = s->env[1] = FULL;
    s->play = 1;
    s->seed = 0x2545F491u;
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
            s->step_pos = s->since = s->wait = s->late = 0;
            s->roll = 1;
        }
    }

    /* ---- timing, in samples: a step at the tempo and the key's window in it (P1 the split) ---- */
    int32_t bpm = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TEMPO, 0));
    if (bpm < 20 || bpm > 400) bpm = 120;
    if (bpm != s->c_bpm) {
        s->c_bpm = bpm;
        s->c_step = (uint32_t)opz_mul_q31(SIXTEENTH_K, (fract32)opz_div_one_by((uint32_t)bpm));
    }
    uint32_t step = s->c_step;
    uint32_t snap = (uint32_t)opz_mul_q31((fract32)step, TICK) + OPZ_BLOCK_FRAMES;
    uint32_t key = s->key;
    int32_t pct = clampi(opz_table(KEYS, key, LEVEL), 0, 100);
    fract32 level = pct * PCT;
    int32_t side = clampi(opz_table(KEYS, key, SIDE), SIDE_BOTH, SIDE_RIGHT);
    int len = clampi(opz_table(KEYS, key, LENGTH), LEN_NOTE, LEN_SECOND);
    int frac = len == LEN_HALF || len == LEN_SECOND;         /* a part of each step, else open while the note lasts */
    s->ext = len == LEN_3H;                                  /* a hold, then half a step more */
    int curve = clampi(opz_table(KEYS, key, CURVE), CURVE_GATE, CURVE_TREMOLO);
    fract32 split = opz_add_q31(OPZ_ONE / 2, opz_mul_q31(opz_param_bipolar(params[OPZ_P_P1]), OPZ_ONE / 10 * 4));
    uint32_t mid = (uint32_t)opz_mul_q31(split, (fract32)step);   /* 10 % .. 50 % (byte 128) .. 90 % of a step */
    uint32_t from = len == LEN_SECOND ? mid : 0;             /* the window: 1/2 to the split, the 2nd half from it */
    uint32_t to = len == LEN_HALF ? mid : step;
    if (from <= EDGE) from = 0;                              /* no gap shorter than an edge */
    if (step - to <= EDGE) to = step;
    uint32_t xto = step - mid <= EDGE ? step : mid;          /* a 3/2's extra step: open up to the split */
    /* what P2's edges scale to: right, a hold's release (up to half a step); left, the swell's rise (the window, a step
     * for a hold) and its fall (the closed part after the window, so it lands as the next one opens) */
    uint32_t share = frac ? to - from : step >> 1;
    uint32_t open = frac ? to - from : step;
    uint32_t shut = len == LEN_HALF ? step - to : len == LEN_3H ? step - xto : len == LEN_SECOND ? from : step;
    int trem = curve == CURVE_TREMOLO && !frac;              /* a held tremolo: a cycle a step, open on the beat */
    if (trem && step != s->c_period) {
        s->c_period = step;
        s->t_inc = (uint32_t)opz_div_one_by(step) << 1;
    }

    /* ---- the play mode: what the gate does at rest and what a key's volume means. env is the gate (duck: the dip,
     * played inverted), so a change in or out of duck flips it: no jump ---- */
    int pm = (int)(params[OPZ_P_NOTE_STYLE] >> 29);
    if ((pm == PM_DUCK) != (s->pm == PM_DUCK)) {
        s->env[0] = FULL - s->env[0];
        s->env[1] = FULL - s->env[1];
    }
    s->pm = (uint8_t)pm;
    fract32 rest_at = pm == PM_PASS || ((pm == PM_CLOSED || pm == PM_CHANCE) && !playing) ? FULL : 0;
    fract32 vol = pm == PM_CHANCE || (pm == PM_DUCK && !level) ? FULL : level;   /* a window's gate when it plays */

    /* ---- the note's place: tempo changes, a late old note-off's window, its release ---- */
    if (s->mode != MODE_PASS && s->step_pos >= step) next_step(s);
    if (s->stale && s->since >= snap) s->stale = 0;
    if (s->mode == MODE_NOTE && !s->held && !s->ending) {
        if (s->since >= step && s->step_pos < snap) {                       /* released as its step began */
            if (s->ext) {                                                   /* a 3/2: this step is its extra half */
                s->mode = MODE_EXTRA;
                s->play = s->prev_play;
                s->roll = 0;
            } else {
                s->mode = MODE_PASS;
                s->wait = 0;
            }
        }
        else if (s->ext || step - s->step_pos <= snap) s->ending = 1;      /* as its step ends (a 3/2: always) */
        else s->mode = MODE_TAIL;                                           /* within it: closed to its end */
    }

    /* ---- P2: the edges from 1 ms. Left: a swell, up to rising over the whole window and falling over the whole closed
     * part after it (at 0 a 1/2 is a smooth pump across its step); right: 1 ms up, and a hold's release down to half a
     * step. The reciprocals are kept until a length changes ---- */
    fract32 p2 = opz_param_bipolar(params[OPZ_P_P2]), sh = opz_abs_q31(p2);
    {
        uint32_t a = 0, r;
        if (p2 > 0) r = (uint32_t)opz_mul_q31(sh, (fract32)share);
        else {
            a = (uint32_t)opz_mul_q31(sh, (fract32)open);
            r = (uint32_t)opz_mul_q31(sh, (fract32)shut);
        }
        if (a < EDGE) a = EDGE;
        if (r < EDGE) r = EDGE;
        if (a != s->up_len) {
            s->up_len = a;
            s->up = (fract32)opz_div_one_by(a);
        }
        if (r != s->down_len) {
            s->down_len = r;
            s->down = (fract32)opz_div_one_by(r);
        }
    }
    /* right of the centre a window (1/2, 2nd half) decays inside itself: from its volume to 0 at its end, over up
     * to all of it but the rise (P2), whatever the volume; too short a window keeps hard edges */
    uint32_t fall = 0;
    if (curve == CURVE_GATE && frac && p2 > 0 && to - from > 2 * EDGE && vol > 0) {
        fall = (uint32_t)opz_mul_q31(sh, (fract32)(to - from - EDGE));
        if (fall < EDGE) fall = EDGE;
        if (fall != s->c_fall || vol != s->c_level) {
            uint32_t pk = (uint32_t)opz_mul_q31(vol, (fract32)opz_div_one_by(fall));
            s->c_fall = fall;
            s->c_level = vol;
            s->pk = pk ? pk : 1;
            s->pk_len = opz_div_one_by(s->pk);
        }
    }
    uint32_t hit_down = s->pk, hit_down_len = s->pk_len;     /* a window's fall: its decay, or a hard edge */
    if ((!fall && frac && p2 > 0) || curve != CURVE_GATE) hit_down = EDGE_STEP, hit_down_len = EDGE;
    int hard = curve != CURVE_GATE || (frac && p2 > 0);    /* a window ends with hit_down */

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
    fract32 dk = opz_mul_q31(duck, WEIGHT_MAX);              /* a weight is gate x ducker x gain, below WEIGHT_MAX */
    fract32 kql = opz_mul_q31(dk, gl_step), kqr = opz_mul_q31(dk, gr_step);

    /* ---- per sample, in stretches with one target for the gate: up to the block's end, the step's, the window's
     * start, the decay's start or the window's end. A reverse or tremolo moves its target along its curve: the gate
     * follows its chord over the stretch (64 samples at most) ---- */
    fract32 el = s->env[0], er = s->env[1];
    const fract32 *x = in;
    fract32 *o = out;
    for (uint32_t rest = OPZ_BLOCK_FRAMES; rest;) {
        fract32 tl = rest_at, tr = rest_at;
        uint32_t n = rest;
        int ll = 0, lr = 0;                                  /* a side on its curve: it lands on its target */
        if (s->wait) {                                       /* waiting after a step's end: the gate holds */
            tl = el;
            tr = er;
            if (n > s->wait) n = s->wait;
        }
        uint32_t down = (uint32_t)s->down, down_len = s->down_len;
        if (s->mode != MODE_PASS) {
            uint32_t to_step = step - s->step_pos;
            if (n > to_step) n = to_step;
            if (s->mode == MODE_TAIL) {
                if (!s->wait) tl = tr = 0;
            } else {
                int extra = s->mode == MODE_EXTRA;            /* already open from the step before: on time */
                uint32_t wf = extra ? 0 : from, pos = s->step_pos, ho = extra ? xto : to;
                if (!extra && !from && s->late && to < step) {   /* opening late by the wait: as long after it */
                    ho = to + s->late;
                    if (ho > step || step - ho <= EDGE) ho = step;
                }
                uint32_t bs = wf ? wf : extra ? 0 : s->late;  /* where the window opens */
                int cv = curve;
                uint32_t wlen = cv == CURVE_REVERSE ? ho - EDGE - bs : ho - bs;   /* a reverse rises, then cuts */
                if (cv != CURVE_GATE && !trem && (ho < bs + 2 * EDGE || wlen < EDGE)) cv = CURVE_GATE;   /* too short */
                uint32_t fs = ho - (cv == CURVE_REVERSE ? EDGE : fall);   /* the decay's or the cut's start */
                if (s->roll) {                                /* a step begins: chance draws it, at the key's odds */
                    s->roll = 0;
                    s->seed = s->seed * 1664525u + 1013904223u;
                    s->play = (int32_t)(((s->seed >> 16) * 100u) >> 16) < pct;
                }
                int on = pos >= wf && pos < fs && (pm != PM_CHANCE || s->play);
                int lft = side != SIDE_RIGHT, rgt = side != SIDE_LEFT;
                if (on && cv != CURVE_GATE && (trem || !s->wait)) {   /* the curve's value at the stretch's end */
                    if (fs - pos < n) n = fs - pos;
                    fract32 g;
                    if (trem) g = (OPZ_ONE >> 1) + (opz_sine(s->t_inc * (pos + n) + 0x40000000u) >> 1);
                    else {
                        if (wlen != s->c_wlen) {
                            s->c_wlen = wlen;
                            s->w_inv = (fract32)opz_div_one_by(wlen);
                        }
                        uint32_t f = pos + n > bs ? pos + n - bs : 0;
                        if (f > wlen) f = wlen;
                        fract32 x = (fract32)(f * (uint32_t)s->w_inv);   /* 0 .. 1 over the rise or the window */
                        g = cv == CURVE_REVERSE ? x : (OPZ_ONE >> 1) - (opz_sine((uint32_t)x * 2u + 0x40000000u) >> 1);
                    }
                    g = opz_mul_q31(vol, g);
                    tl = lft ? g : 0;
                    tr = rgt ? g : 0;
                    ll = lft;
                    lr = rgt;
                } else if (!s->wait) {
                    tl = on && lft ? vol : 0;
                    tr = on && rgt ? vol : 0;
                }
                if (pos < wf && wf - pos < n) n = wf - pos;
                if (on && fs - pos < n) n = fs - pos;
                if (hard) down = hit_down, down_len = hit_down_len;
            }
        }
        /* the stretch in runs where each weight is a + b j + c j^2 (j = 1.. the frame): the gate rising or falling by a
         * fixed step until the sample before it lands on its target, the gain gliding by its step */
        for (uint32_t left = n; left;) {
            fract32 sl = 0, sr = 0;
            uint32_t up = (uint32_t)s->up, up_len = s->up_len, k = left;
            int sl_on = ll && land(el, tl, left, &sl), sr_on = lr && land(er, tr, left, &sr);
            uint32_t ml = ll ? left : el != tl ? edge(el, tl, up, up_len, down, down_len, &sl) : 0;
            uint32_t mr = lr ? left : er != tr ? edge(er, tr, up, up_len, down, down_len, &sr) : 0;
            if (ml && ml < k) k = ml;
            if (mr && mr < k) k = mr;
            fract32 kl = opz_mul_q31(dk, gl), kr = opz_mul_q31(dk, gr);
            fract32 wl = el, wr = er, vl = sl, vr = sr;       /* the gate as heard: duck plays it inverted */
            if (pm == PM_DUCK) wl = FULL - el, wr = FULL - er, vl = -sl, vr = -sr;
            int32_t al = opz_mul_q31(wl, kl) + 0x8000, ar = opz_mul_q31(wr, kr) + 0x8000;
            if (vl || vr || kql || kqr) {
                int32_t bl1 = opz_add_q31(opz_mul_q31(wl, kql), opz_mul_q31(vl, kl));
                int32_t br1 = opz_add_q31(opz_mul_q31(wr, kqr), opz_mul_q31(vr, kr));
                int32_t cl = opz_mul_q31(vl, kql), cr = opz_mul_q31(vr, kqr);
                ramp(x, o, k, al, ar, bl1 + cl, br1 + cr, 2 * cl, 2 * cr);
            }
            else steady(x, o, k, al, ar);
            el = (fract32)((uint32_t)el + (uint32_t)sl * k);  /* within [0, 1]: the unsigned sum is exact */
            er = (fract32)((uint32_t)er + (uint32_t)sr * k);
            if (sl_on && k == left) el = tl;                 /* a chord lands on its point (a few LSB off) */
            if (sr_on && k == left) er = tr;
            gl = opz_add_q31(gl, gl_step * (int32_t)k);      /* a quarter of the way at most: no overflow */
            gr = opz_add_q31(gr, gr_step * (int32_t)k);
            x += 2 * k;
            o += 2 * k;
            left -= k;
        }
        rest -= n;
        if (s->wait) s->wait -= n;
        if (s->mode != MODE_PASS) {
            s->step_pos += n;
            if (s->step_pos >= step) next_step(s);
        }
    }
    s->since = s->since < 0x7FFFFFFFu - OPZ_BLOCK_FRAMES ? s->since + OPZ_BLOCK_FRAMES : 0x7FFFFFFFu;
    s->env[0] = el;
    s->env[1] = er;
    s->gain[0] = gl;
    s->gain[1] = gr;
}

OPZ_EXPORTS_FX();
