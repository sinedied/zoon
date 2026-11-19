/*
 * space — an eight-line stereo reverb for the OP-Z's FX1 and FX2 tracks.
 *
 *   P1     space   short, tight rooms to a large, long tail
 *   P2     tone    dark and damped to bright and open
 *   keys   0..7 normal, 8..15 shimmer, 16..23 dark shimmer; eight blur levels in each bank
 *   LFO    attack moves the half-rate taps by up to 63 frames for slow pitch drift and movement
 *
 * Eight unequal Q15 delay lines feed an orthogonal Householder matrix. Blur changes only the normalized input
 * distribution, so it increases excitation density without changing the feedback gain or decay time. Shimmer uses
 * a DC-blocked full-wave octave texture; dark shimmer uses a zero-crossing suboctave divider and darker damping.
 *
 * Wet only, as an OP-Z effect: the OS adds the dry signal by the FX track's dry-level byte.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_shape.h"
#include "opz_tweak.h"

#define LINE_COUNT    8
#define LINE_FRAMES   4096u
#define LINE_MASK     (LINE_FRAMES - 1u)
#define MEM_SAMPLES   (LINE_COUNT * LINE_FRAMES)
#define MEM_BYTES     (MEM_SAMPLES * 2u)
#define MODE_STEP     1024
#define SHIMMER_MIX   3072
#define DARK_MIX      3584

static const uint16_t k_input_gain[8] = {
    32767, 23170, 18919, 16384, 14654, 13377, 12385, 11585
};
static const uint16_t k_delay_base[8] = { 131, 169, 211, 261, 317, 373, 439, 507 };
static const uint16_t k_delay_span[8] = { 500, 650, 800, 1000, 1200, 1450, 1750, 2150 };

typedef struct State {
    int16_t *line[LINE_COUNT];
    uint32_t pos;
    uint32_t filled;
    int32_t damp[LINE_COUNT];
    int32_t prev_wet[2];
    int32_t out_gain[2];
    int32_t shine_dc;
    int32_t shift_last;
    int32_t shift_mix;
    int32_t active_mode;
    int32_t requested_mode;
    int32_t track;
    int32_t sub_sign;
} State;

typedef struct Plan {
    uint32_t delay[LINE_COUNT];
    uint32_t max_delay;
    uint32_t fill_delay;
    int32_t input_count;
    int32_t input_gain;
    int32_t feedback;
    int32_t texture_feedback;
    int32_t damp;
    int32_t gl, gr, dgl, dgr;
    int32_t shift_mix, dshift;
} Plan;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");

static const ModuleCallbackInterface *s_cb;

static int32_t clampi(int32_t v, int32_t lo, int32_t hi) { return v < lo ? lo : v > hi ? hi : v; }

static inline __attribute__((always_inline)) int32_t sat16(int32_t x)
{
    return opz_shl_q31(x, 16) >> 16;
}

static inline __attribute__((always_inline)) int32_t mul15(int32_t a, int32_t b)
{
    return opz_mul16(a, b) >> 16;
}

static inline __attribute__((always_inline)) int32_t mul_delta15(int32_t coefficient, int32_t delta)
{
#if defined(__bfin__)
    fract32 r;
    fract32 c = coefficient << 16;
    fract32 d = delta * 32768;
    __asm__("A1 = %1.H * %2.L (M), A0 = %1.H * %2.H;\n\tA1 = A1 >>> 15;\n\t%0 = (A0 += A1);"
            : "=d"(r) : "d"(c), "d"(d) : "A0", "A1");
    return r >> 15;
#else
    return (coefficient * delta) >> 15;
#endif
}

static int32_t move_towards(int32_t value, int32_t target, int32_t step)
{
    if (value < target) return value + step > target ? target : value + step;
    if (value > target) return value - step < target ? target : value - step;
    return value;
}

static inline __attribute__((always_inline)) void add_input(int32_t *v, int32_t count, int32_t x)
{
    switch (count) {
    case 8: v[7] -= x; /* fall through */
    case 7: v[6] += x; /* fall through */
    case 6: v[5] -= x; /* fall through */
    case 5: v[4] += x; /* fall through */
    case 4: v[3] -= x; /* fall through */
    case 3: v[2] += x; /* fall through */
    case 2: v[1] -= x; /* fall through */
    default: v[0] += x;
    }
}

static inline __attribute__((always_inline)) void run(const Plan *p, State *s, const fract32 *in, fract32 *out,
                                                       const int shimmer, const int dark)
{
    uint32_t pos = s->pos, filled = s->filled;
    int32_t gl = p->gl, gr = p->gr;
    int32_t shine_dc = s->shine_dc, last = s->shift_last, sign = s->sub_sign;
    int32_t texture_feedback = p->texture_feedback;
    int32_t prev_l = s->prev_wet[0], prev_r = s->prev_wet[1];
    int32_t d0 = s->damp[0], d1 = s->damp[1], d2 = s->damp[2], d3 = s->damp[3];
    int32_t d4 = s->damp[4], d5 = s->damp[5], d6 = s->damp[6], d7 = s->damp[7];
    for (int n = 0; n < OPZ_BLOCK_FRAMES; n += 2) {
        int32_t v0 = s->line[0][(pos - p->delay[0]) & LINE_MASK];
        int32_t v1 = s->line[1][(pos - p->delay[1]) & LINE_MASK];
        int32_t v2 = s->line[2][(pos - p->delay[2]) & LINE_MASK];
        int32_t v3 = s->line[3][(pos - p->delay[3]) & LINE_MASK];
        int32_t v4 = s->line[4][(pos - p->delay[4]) & LINE_MASK];
        int32_t v5 = s->line[5][(pos - p->delay[5]) & LINE_MASK];
        int32_t v6 = s->line[6][(pos - p->delay[6]) & LINE_MASK];
        int32_t v7 = s->line[7][(pos - p->delay[7]) & LINE_MASK];

        d0 += mul_delta15(p->damp, v0 - d0);
        d1 += mul_delta15(p->damp, v1 - d1);
        d2 += mul_delta15(p->damp, v2 - d2);
        d3 += mul_delta15(p->damp, v3 - d3);
        d4 += mul_delta15(p->damp, v4 - d4);
        d5 += mul_delta15(p->damp, v5 - d5);
        d6 += mul_delta15(p->damp, v6 - d6);
        d7 += mul_delta15(p->damp, v7 - d7);

        int32_t mean2 = (d0 + d1 + d2 + d3 + d4 + d5 + d6 + d7) >> 2;
        int32_t f[LINE_COUNT];
        f[0] = mul15(sat16(d0 - mean2), p->feedback);
        f[1] = mul15(sat16(d1 - mean2), p->feedback);
        f[2] = mul15(sat16(d2 - mean2), p->feedback);
        f[3] = mul15(sat16(d3 - mean2), p->feedback);
        f[4] = mul15(sat16(d4 - mean2), p->feedback);
        f[5] = mul15(sat16(d5 - mean2), p->feedback);
        f[6] = mul15(sat16(d6 - mean2), p->feedback);
        f[7] = mul15(sat16(d7 - mean2), p->feedback);

        int32_t texture = 0;
        if (shimmer) {
            int32_t shift_in = sat16((d0 - d1 + d2 - d3 + d4 - d5 + d6 - d7) >> 2);
            int32_t shifted;
            if (dark) {
                int32_t crossing = (last <= 0) & (shift_in > 0);
                sign ^= -crossing;
                shifted = (shift_in ^ sign) - sign;
                last = shift_in;
            } else {
                int32_t mag = shift_in < 0 ? -shift_in : shift_in;
                shine_dc += (mag - shine_dc) >> 8;
                shifted = sat16(mag - shine_dc);
            }
            texture = mul15(shifted, texture_feedback);
        }

        int32_t x = sat16((in[2 * n] >> 18) + (in[2 * n + 1] >> 18)
                          + (in[2 * n + 2] >> 18) + (in[2 * n + 3] >> 18));
        x -= x >> 2;
        if (shimmer) x = sat16(x + texture);
        add_input(f, p->input_count, mul15(x, p->input_gain));

        s->line[0][pos] = (int16_t)sat16(f[0]);
        s->line[1][pos] = (int16_t)sat16(f[1]);
        s->line[2][pos] = (int16_t)sat16(f[2]);
        s->line[3][pos] = (int16_t)sat16(f[3]);
        s->line[4][pos] = (int16_t)sat16(f[4]);
        s->line[5][pos] = (int16_t)sat16(f[5]);
        s->line[6][pos] = (int16_t)sat16(f[6]);
        s->line[7][pos] = (int16_t)sat16(f[7]);

        int32_t wet_l = sat16((v0 - v1 + v2 - v3 + v4 - v5 + v6 - v7) >> 1);
        int32_t wet_r = sat16((v0 + v1 - v2 - v3 + v4 + v5 - v6 - v7) >> 1);
        out[2 * n] = ((prev_l + wet_l) >> 1) * gl * 2;
        out[2 * n + 1] = ((prev_r + wet_r) >> 1) * gr * 2;
        gl += p->dgl;
        gr += p->dgr;
        out[2 * n + 2] = wet_l * gl * 2;
        out[2 * n + 3] = wet_r * gr * 2;
        gl += p->dgl;
        gr += p->dgr;
        prev_l = wet_l;
        prev_r = wet_r;
        texture_feedback += p->dshift * 2;
        pos = (pos + 1u) & LINE_MASK;
        if (filled < LINE_FRAMES) filled++;
    }
    s->pos = pos;
    s->filled = filled;
    s->damp[0] = d0;
    s->damp[1] = d1;
    s->damp[2] = d2;
    s->damp[3] = d3;
    s->damp[4] = d4;
    s->damp[5] = d5;
    s->damp[6] = d6;
    s->damp[7] = d7;
    s->prev_wet[0] = prev_l;
    s->prev_wet[1] = prev_r;
    s->shine_dc = shine_dc;
    s->shift_last = last;
    s->sub_sign = sign;
}

/* Before every tap holds this plug's audio, fill all eight line regions and keep the wet return silent. */
static void fill(const Plan *p, State *s, const fract32 *in, fract32 *out)
{
    uint32_t pos = s->pos, filled = s->filled;
    for (int n = 0; n < OPZ_BLOCK_FRAMES; n += 2) {
        int32_t v[LINE_COUNT] = { 0 };
        int32_t x = sat16((in[2 * n] >> 18) + (in[2 * n + 1] >> 18)
                          + (in[2 * n + 2] >> 18) + (in[2 * n + 3] >> 18));
        x -= x >> 2;
        add_input(v, p->input_count, mul15(x, p->input_gain));
        s->line[0][(pos + p->fill_delay - p->delay[0]) & LINE_MASK] = (int16_t)v[0];
        s->line[1][(pos + p->fill_delay - p->delay[1]) & LINE_MASK] = (int16_t)v[1];
        s->line[2][(pos + p->fill_delay - p->delay[2]) & LINE_MASK] = (int16_t)v[2];
        s->line[3][(pos + p->fill_delay - p->delay[3]) & LINE_MASK] = (int16_t)v[3];
        s->line[4][(pos + p->fill_delay - p->delay[4]) & LINE_MASK] = (int16_t)v[4];
        s->line[5][(pos + p->fill_delay - p->delay[5]) & LINE_MASK] = (int16_t)v[5];
        s->line[6][(pos + p->fill_delay - p->delay[6]) & LINE_MASK] = (int16_t)v[6];
        s->line[7][(pos + p->fill_delay - p->delay[7]) & LINE_MASK] = (int16_t)v[7];
        out[2 * n] = 0;
        out[2 * n + 1] = 0;
        out[2 * n + 2] = 0;
        out[2 * n + 3] = 0;
        pos = (pos + 1u) & LINE_MASK;
        if (filled < LINE_FRAMES) filled++;
    }
    s->pos = pos;
    s->filled = filled;
}

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = MEM_BYTES;
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->track = (int32_t)track;
    if (track == OPZ_TRACK_MASTER || !mem) return;
    int16_t *base = (int16_t *)mem;
    for (int i = 0; i < LINE_COUNT; i++) s->line[i] = base + i * LINE_FRAMES;
}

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

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend;
    State *s = state;
    fract32 *dst = out ? out : (fract32 *)in;
    if (!s->line[0]) {
        if (out)
            for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) dst[i] = in[i];
        return;
    }

    int32_t choice = clampi(s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_FX_TIMING, s->track)), 0, 23);
    int32_t requested = clampi(opz_table(KEYS, choice, MODE), 0, 2);
    int32_t blur = clampi(opz_table(KEYS, choice, BLUR), 0, 7);
    s->requested_mode = requested;

    int32_t shift_to;
    if (s->active_mode != requested) {
        shift_to = move_towards(s->shift_mix, 0, MODE_STEP);
        if (!shift_to) {
            s->active_mode = requested;
            s->sub_sign = 0;
            s->shift_last = 0;
            s->shine_dc = 0;
        }
    } else {
        shift_to = requested == 1 ? SHIMMER_MIX : requested == 2 ? DARK_MIX : 0;
        shift_to = move_towards(s->shift_mix, shift_to, MODE_STEP);
    }

    uint32_t p1 = params[OPZ_P_P1] & 0x7fffffffu;
    int32_t room = (int32_t)(p1 >> 16);
    int32_t mod = (int32_t)((params[OPZ_P_ATTACK] & 0x7fffffffu) >> 25);
    Plan p;
    p.max_delay = 0;
    for (int i = 0; i < LINE_COUNT; i++) {
        p.delay[i] = (uint32_t)(k_delay_base[i] + ((k_delay_span[i] * room) >> 15) + mod);
        if (p.delay[i] > p.max_delay) p.max_delay = p.delay[i];
    }
    p.fill_delay = (p.max_delay + 31u) & ~31u;
    p.input_count = blur + 1;
    p.input_gain = k_input_gain[blur];

    fract32 p1q = (fract32)p1;
    int32_t feedback = clampi(19005 + (opz_mul_q31(p1q, p1q) >> 16), 0, 32358); /* 0.58 .. 0.99 */
    int32_t base_scale = 32767 - (s->shift_mix >> 1);
    p.feedback = mul15(feedback, base_scale);
    p.texture_feedback = mul15(feedback, s->shift_mix);
    int32_t texture_to = mul15(feedback, shift_to);
    int32_t tone = (int32_t)((params[OPZ_P_P2] & 0x7fffffffu) >> 23);
    int32_t tone_index = 10 + ((tone * 110) >> 8) - (s->active_mode == 2 ? 20 : 0);
    p.damp = s_cb->k_lp_table[clampi(tone_index, 4, 120)] >> 16;

    fract32 out_gain = opz_mul_q31(opz_mul_q31(opz_param_q31(params[OPZ_P_LEVEL]), gain), 0x73333333), bl, br;
    opz_balance(params[OPZ_P_PAN], &bl, &br);
    int32_t gl_to = opz_mul_q31(out_gain, bl) >> 16;
    int32_t gr_to = opz_mul_q31(out_gain, br) >> 16;
    p.gl = s->out_gain[0];
    p.gr = s->out_gain[1];
    p.dgl = (gl_to - p.gl) >> 6;
    p.dgr = (gr_to - p.gr) >> 6;
    p.shift_mix = s->shift_mix;
    p.dshift = (texture_to - p.texture_feedback) >> 6;

    if (s->filled < p.fill_delay) {
        fill(&p, s, in, dst);
    } else if (s->active_mode == 1 && (p.shift_mix | p.dshift)) {
        run(&p, s, in, dst, 1, 0);
    } else if (s->active_mode == 2 && (p.shift_mix | p.dshift)) {
        run(&p, s, in, dst, 1, 1);
    } else {
        run(&p, s, in, dst, 0, 0);
    }

    s->out_gain[0] = gl_to;
    s->out_gain[1] = gr_to;
    s->shift_mix = shift_to;
}

OPZ_EXPORTS_FX();
