/*
 * space — a compact stereo reverb for the OP-Z's FX1 and FX2 tracks.
 *
 *   P1     space   short, tight rooms to a large, long tail
 *   P2     tone    dark and damped to bright and open
 *   keys   0..7 normal, 8..15 shimmer, 16..23 dark shimmer; eight blur levels in each bank
 *   LFO    attack moves the taps by up to 48 samples for slow pitch drift and movement
 *
 * Two cross-fed Q15 lines make the late field. Three unequal taps create density; blur blends the direct taps
 * towards that denser field. Shimmer uses a DC-blocked full-wave octave texture; dark shimmer uses a zero-crossing
 * suboctave divider and damping. Both are deliberately cheaper than a delay-line pitch shifter.
 *
 * Wet only, as an OP-Z effect: the OS adds the dry signal by the FX track's dry-level byte.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_shape.h"
#include "opz_tweak.h"

#define LINE_FRAMES   16384u
#define LINE_MASK     (LINE_FRAMES - 1u)
#define MEM_SAMPLES   (2u * LINE_FRAMES)
#define MEM_BYTES     (MEM_SAMPLES * 2u)
#define MODE_STEP     2048
#define SHIMMER_MIX   8192
#define DARK_MIX      9830

static const uint16_t k_blur_mix[8] = { 0, 4096, 8192, 12288, 17408, 22528, 27648, 32767 };

typedef struct State {
    int16_t *left;
    int16_t *right;
    uint32_t pos;
    uint32_t filled;
    int32_t damp[2];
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
    uint32_t dl0, dl1, dr0, dr1;
    int32_t blur;
    int32_t feedback;
    int32_t damp;
    int32_t gl, gr, dgl, dgr;
    int32_t shift_mix, dshift;
} Plan;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");

static const ModuleCallbackInterface *s_cb;

static int32_t clampi(int32_t v, int32_t lo, int32_t hi) { return v < lo ? lo : v > hi ? hi : v; }

static inline __attribute__((always_inline)) int32_t sat16(int32_t x)
{
    return x < -32767 ? -32767 : x > 32767 ? 32767 : x;
}

static inline __attribute__((always_inline)) int32_t mul15(int32_t a, int32_t b)
{
    return opz_mul16(a, b) >> 16;
}

static inline __attribute__((always_inline)) int32_t mix15(int32_t a, int32_t b, int32_t amount)
{
    return a + mul15(b - a, amount);
}

static int32_t move_towards(int32_t value, int32_t target, int32_t step)
{
    if (value < target) return value + step > target ? target : value + step;
    if (value > target) return value - step < target ? target : value - step;
    return value;
}

static inline __attribute__((always_inline)) int32_t dense3(int32_t a, int32_t b, int32_t c)
{
    int32_t sum = a + b + c;
    return sat16((sum >> 2) + (sum >> 4) + (sum >> 6));      /* 21 / 64, close to one third */
}

/* Inlined with constant shimmer and dark flags, so normal mode has no pitch-shifter reads or dark filter. */
static inline __attribute__((always_inline)) void run(const Plan *p, State *s, const fract32 *in, fract32 *out,
                                                       const int shimmer, const int dark)
{
    uint32_t pos = s->pos;
    int32_t dl = s->damp[0], dr = s->damp[1];
    int32_t gl = p->gl, gr = p->gr, sm = p->shift_mix;
    int32_t shine_dc = s->shine_dc, last = s->shift_last, sign = s->sub_sign;
    for (int n = 0; n < OPZ_BLOCK_FRAMES; n++) {
        int32_t l0 = s->left[(pos - p->dl0) & LINE_MASK];
        int32_t r0 = s->right[(pos - p->dr0) & LINE_MASK];
        int32_t e = s->left[(pos - p->dl1) & LINE_MASK];
        int32_t wet_l = mix15(l0, dense3(l0, r0, e), p->blur);
        int32_t wet_r = mix15(r0, dense3(r0, l0, -e), p->blur);

        dl += mul15(p->damp, wet_l - dl);
        dr += mul15(p->damp, wet_r - dr);
        int32_t shift_in = sat16((wet_l + wet_r) >> 1);

        int32_t shifted = 0;
        if (shimmer && dark) {
            int32_t crossing = (last <= 0) & (shift_in > 0);
            sign ^= -crossing;
            shifted = (shift_in ^ sign) - sign;
            last = shift_in;
        } else if (shimmer) {
            int32_t mag = shift_in < 0 ? -shift_in : shift_in;
            shine_dc += (mag - shine_dc) >> 8;
            shifted = sat16(mag - shine_dc);
        }

        int32_t fb_l = dr, fb_r = dl;
        if (shimmer) {
            fb_l = mix15(fb_l, shifted, sm);
            fb_r = mix15(fb_r, -shifted, sm);
        }
        int32_t x = sat16((in[2 * n] >> 17) + (in[2 * n + 1] >> 17));
        x -= x >> 2;
        s->left[pos] = (int16_t)sat16(x + mul15(fb_l, p->feedback));
        s->right[pos] = (int16_t)sat16(x + mul15(fb_r, p->feedback));

        out[2 * n] = wet_l * gl * 2;
        out[2 * n + 1] = wet_r * gr * 2;
        gl += p->dgl;
        gr += p->dgr;
        sm += p->dshift;
        pos = (pos + 1u) & LINE_MASK;
    }
    s->pos = pos;
    s->damp[0] = dl;
    s->damp[1] = dr;
    s->shine_dc = shine_dc;
    s->shift_last = last;
    s->sub_sign = sign;
}

/* Before every tap holds this plug's audio, fill the lines and keep the wet return silent. */
static void fill(State *s, const fract32 *in, fract32 *out)
{
    uint32_t pos = s->pos, filled = s->filled;
    for (int n = 0; n < OPZ_BLOCK_FRAMES; n++) {
        int32_t x = sat16((in[2 * n] >> 17) + (in[2 * n + 1] >> 17));
        x -= x >> 2;
        s->left[pos] = (int16_t)x;
        s->right[pos] = (int16_t)x;
        out[2 * n] = 0;
        out[2 * n + 1] = 0;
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
    s->left = (int16_t *)mem;
    s->right = s->left + LINE_FRAMES;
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
    if (!s->left) {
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
        int32_t wanted = requested == 1 ? SHIMMER_MIX : requested == 2 ? DARK_MIX : 0;
        shift_to = move_towards(s->shift_mix, wanted, MODE_STEP);
    }

    uint32_t p1 = params[OPZ_P_P1] & 0x7fffffffu;
    int32_t room = (int32_t)(p1 >> 16);
    int32_t mod = (int32_t)((params[OPZ_P_ATTACK] & 0x7fffffffu) >> 25);
    Plan p;
    p.dl0 = (uint32_t)(577 + ((3640 * room) >> 15) + mod);
    p.dr0 = (uint32_t)(811 + ((5056 * room) >> 15) + mod);
    p.dl1 = (p.dl0 * 5u) >> 3;
    p.dr1 = 0;
    p.blur = k_blur_mix[blur];

    fract32 p1q = (fract32)p1;
    p.feedback = clampi(19005 + (opz_mul_q31(p1q, p1q) >> 16), 0, 32358); /* 0.58 .. 0.99 */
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
    p.dshift = (shift_to - p.shift_mix) >> 6;

    if (s->filled < p.dr0) {
        fill(s, in, dst);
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
