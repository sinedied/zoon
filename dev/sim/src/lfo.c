/*
 * lfo.c — the track LFO as the OS runs it (dev/docs/host.md "LFO"): once per block per track on the smoothed words,
 * rewriting one destination word (P1, P2, filter, resonance, attack, pan, level) or the pitch word (vibrato), and
 * once more at every voice start (note-triggered shapes restart there). Our own code from the documented behaviour.
 */
#include "host.h"

static fract32 q(fract32 a, fract32 b) { return opz_mul_q31(a, b); }
static fract32 add(fract32 a, fract32 b) { return opz_add_q31(a, b); }
static fract32 sub(fract32 a, fract32 b) { return opz_sub_q31(a, b); }

/* target byte >> 5 -> destination word (18 = the pitch word) and the shape group */
static const uint8_t k_dest[8] = { 0, 1, 8, 9, 2, 18, 10, 11 };
static const uint8_t k_group[8] = { 2, 2, 2, 2, 2, 1, 1, 0 };
enum { W_COS, W_SINE, W_TRI, W_TRI_BI, W_CLIP, W_RAMP = 6, W_RAMP_BI, W_ONESHOT = 10, W_SQUARE = 12, W_SH,
       W_SH_BI, W_TILT, W_TILT_BI };
/* shape index (byte * 6 >> 8: 0-5 free-running, 6-11 restarted at each note) -> wave, per group */
static const uint8_t k_shapes[3][12] = {
    { W_COS, W_TRI, W_CLIP, W_RAMP, W_SH, W_TILT, W_COS, W_TRI, W_CLIP, W_RAMP, W_SH, W_ONESHOT },
    { W_SINE, W_TRI_BI, W_SQUARE, W_RAMP_BI, W_SH_BI, W_TILT_BI, W_SINE, W_TRI_BI, W_SQUARE, W_RAMP_BI, W_SH_BI,
      W_ONESHOT },
    { W_COS, W_TRI, W_CLIP, W_RAMP, W_SH, W_TILT, W_COS, W_TRI, W_CLIP, W_RAMP, W_SH, W_ONESHOT },
};
static const uint16_t k_sync[8] = { 256, 128, 64, 32, 16, 8, 4, 2 };

#define SEED 0x56ceu                    /* the OS's random seed at boot */
static uint32_t s_seed = SEED;           /* the sample-and-hold generator, shared by every LFO */

void sim_lfo_init(SimLfo *l)
{
    l->phase = 0;
    l->pan_flip = l->started = 0;
    l->sh = (fract32)0xffffffffu;        /* as the OS's Lfo: no value and no half drawn yet, so the first */
    l->msb = 0xffffffffu;                /* evaluation of a random shape draws one */
}

void sim_lfo_seed(void) { s_seed = SEED; }

static int shape_index(uint32_t shape_word) { return (int)((((shape_word & 0x7fffffffu) >> 16) * 6) >> 14); }

static fract32 sh_draw(fract32 prev)
{
    fract32 r;
    do {
        s_seed = s_seed * 0x0bb38435u + 0x3619636bu;
        r = (fract32)(((int32_t)(s_seed % 15u) - 7) * (1 << 28));
    } while (r == prev);
    return r;
}

static void lfo_reset(SimLfo *l, uint32_t target_word, uint32_t shape_word)
{
    int t = (int)((target_word & 0x7fffffffu) >> 28);
    if (k_dest[t] == OPZ_P_PAN) {           /* a pan LFO starts on alternate sides at each reset */
        l->phase = l->pan_flip ? 0x80000000u : 0;
        l->pan_flip ^= 1;
    } else {
        l->phase = 0;
    }
    if (shape_index(shape_word) >= 6) l->sh = sh_draw(l->sh);
}

static fract32 wave(SimLfo *l, int code, int *bipolar)
{
    const fract32 *sine = sim_sine_table();
    uint32_t ph = l->phase;
    *bipolar = 0;
    switch (code) {
    case W_COS: return add(sine[(ph + 0xc0000000u) >> 19] >> 1, 0x3fffffff);
    case W_SINE: *bipolar = 1; return sine[ph >> 19];
    case W_TRI: return opz_shl_q31(opz_abs_q31(sub((fract32)((ph + 0x80000000u) >> 1), 0x3fffffff)), 1);
    case W_TRI_BI:
        *bipolar = 1;
        return opz_shl_q31(sub(opz_abs_q31(sub((fract32)((ph + 0xc0000000u) >> 1), 0x3fffffff)), 0x1fffffff), 2);
    case W_CLIP: return add(opz_shl_q31(sine[(ph + 0x0a5b4000u) >> 19], 2) >> 1, 0x3fffffff);
    case W_SQUARE: *bipolar = 1; return ph < 0x80000000u ? 0x7fffffff : INT32_MIN;
    case W_RAMP: return (fract32)(ph >> 1);
    case W_RAMP_BI: *bipolar = 1; return opz_shl_q31(sub((fract32)((ph + 0x80000000u) >> 1), 0x3fffffff), 1);
    case W_SH:
    case W_SH_BI:
        if ((ph >> 31) != l->msb) {           /* a new value twice per cycle */
            l->msb = ph >> 31;
            l->sh = sh_draw(l->sh);
        }
        if (code == W_SH_BI) {
            *bipolar = 1;
            return l->sh;
        }
        return (l->sh >> 1) + 0x3fffffff;          /* 0x07FFFFFF..0x77FFFFFF */
    case W_TILT:
    case W_TILT_BI: *bipolar = 1; return 0;   /* the accelerometer: the unit lies flat */
    case W_ONESHOT: return (fract32)((0xffffffffu - ph) >> 1);
    default: return 0;
    }
}

/* One evaluation: out[0..17] = in with the destination rewritten, out[18] = the pitch word; then the phase moves. */
void sim_lfo_render(SimLfo *l, const uint32_t *in, uint32_t *out)
{
    if (!l->started) {
        lfo_reset(l, in[OPZ_P_LFO_TARGET], in[OPZ_P_LFO_SHAPE]);
        l->started = 1;
    }
    for (int i = 0; i < OPZ_NUM_PARAMS; i++) out[i] = in[i];
    out[OPZ_NUM_PARAMS] = 0x3fffffff;
    int t = (int)((in[OPZ_P_LFO_TARGET] & 0x7fffffffu) >> 28), dest = k_dest[t];
    int k = shape_index(in[OPZ_P_LFO_SHAPE]), code = k_shapes[k_group[t]][k], bipolar;
    fract32 v = wave(l, code, &bipolar);
    int32_t d = (int32_t)(in[OPZ_P_LFO_DEPTH] & 0x7fffffffu);
    fract32 pos = d > 0x41800000 ? (d - 0x41800000) * 2 : 0;
    fract32 neg = 0x7c000000 - 2 * (d < 0x3e000000 ? d : 0x3e000000);   /* bytes 124-130: no modulation */
    fract32 base = (fract32)out[dest], w;
    if (bipolar) {
        fract32 a = sub(pos, neg);
        if (dest == OPZ_NUM_PARAMS) a >>= 1;
        w = add(base, q(v, q(a, opz_abs_q31(a))));
    } else {
        w = add(sub(base, q(base, q(v, q(neg, neg)))), q(v, q(sub(SIM_FULL, base), q(pos, pos))));
    }
    out[dest] = (uint32_t)(w < 0 ? 0 : w);

    uint32_t sw = in[OPZ_P_LFO_SPEED] & 0x7fffffffu, inc;
    if (sw < 0x3fffffffu) {
        int bpm = (int)(g_seq.bpm + 0.5);
        inc = (uint32_t)bpm * k_sync[sw >> 27 > 7 ? 7 : sw >> 27] * 6464u;
    } else {
        uint32_t x = (sw - 0x3fffffffu) >> 23;
        inc = 2u * x * x * x * x + 100000u;
    }
    if (code == W_ONESHOT && inc > 0xffffffffu - l->phase) inc = 0xffffffffu - l->phase;   /* stops at the end */
    l->phase += inc;
}

/* A voice starts: restart note-triggered shapes, then evaluate for onNoteOn (this moves the phase one block too). */
void sim_lfo_note(SimLfo *l, const uint32_t *in, uint32_t *out)
{
    if (l->started && (in[OPZ_P_LFO_SHAPE] & 0x7fffffffu) > 0x3fffffffu)
        lfo_reset(l, in[OPZ_P_LFO_TARGET], in[OPZ_P_LFO_SHAPE]);
    sim_lfo_render(l, in, out);
}

/* The sequencer starts: synced, free-running LFOs restart. */
void sim_lfo_play(SimLfo *l, const uint32_t *in)
{
    if ((in[OPZ_P_LFO_SPEED] & 0x7fffffffu) < 0x3fffffffu && (in[OPZ_P_LFO_SHAPE] & 0x7fffffffu) <= 0x3fffffffu)
        lfo_reset(l, in[OPZ_P_LFO_TARGET], in[OPZ_P_LFO_SHAPE]);
}
