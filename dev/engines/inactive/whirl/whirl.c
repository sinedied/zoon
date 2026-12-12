/*
 * whirl — a pitch-shifting, slowly moving ambience for the OP-Z's FX1 and FX2 tracks, after teenage engineering's
 * unreleased Swirl (an effect file found on some units, which the OS never loads), rebuilt from its behaviour.
 *
 * The input feeds two short width lines (left 1,877 frames, right 1,873: about 42.5 ms), whose ends go straight to
 * the output at half level and, damped, into a feedback network of four longer lines (A 9,469, B 3,283, C 3,291,
 * D 9,465 frames: 215, 74, 75 and 215 ms) read at moving offsets. The network also feeds a pitch shifter, a line of
 * 8,192 frames (186 ms) read by two taps half a line apart, crossfaded by a triangle on their distance to the write
 * position: its output is the effect's main voice and, scaled and freed of DC, goes back into every line.
 *
 *   out L = shifted + width L / 2              out R = shifted + width R / 2
 *   A <- gA - gB - lowL - dc                   C <- gC - dc - lowR - gD
 *   B <- gB - gA - lowL - dc                   D <- gD - dc - lowR - gC
 *   width L <- in L + lowL - gA - gB - dc      width R <- in R + lowR - dc - gC - gD
 *   shifter <- (dc - gA - gB - lowL) / 2 + (dc - lowR - gC - gD) / 2
 *
 * where gX is line X's read scaled by the feedback g, lowL and lowR the width lines' ends scaled by g through a
 * one-pole low-pass (k_lp_table[120], about 12.4 kHz), and dc the shifted signal scaled by g through a DC blocker
 * (1 - k_lp_table[0], 10 Hz). Two rotating sine and cosine pairs (1.09 Hz and 0.25 Hz, starting at 0.98 and 0.52 of
 * full scale, stepped in a forward Euler rotation every frame, so they grow very slowly) move the four lines' read
 * points: A by the first sine, D its cosine, C the second sine, B its cosine, 0..64 whole frames around 32, deeper
 * with P2.
 *
 * The knobs, by what the code does with each:
 *   P1     the pitch shift on a cubic curve, none at 128: small moves detune, 255 is an octave up and 0 an octave
 *          down (Swirl halves downward shifts, and its curve reaches twice as far down). Smoothed by 1/64 per block
 *   P2     the feedback g, 0.25 (0) .. 0.5 (255), and the read points' movement
 *   keys   a key held on the FX track (notes 53..76) sets an interval instead of P1: the upper twelve 1..12
 *          semitones up, the lower twelve 12..1 down at half size (the lowest about 5 semitones). Releasing it hands
 *          back to P1
 *   bend   the FX track's pitch bend adds to the shift: up in full, down at half
 *   pan    the output's left/right balance (opz_balance), level its level times the FX track's gain and mute.
 *          Swirl ignores all three: this is whirl's one addition (WHIRL_RAW_OUTPUT takes it out)
 *
 * Every block runs four passes in Swirl's order: the shifter's 64 frames from the line as it was, the four moving
 * reads, the width lines' ends and the output, then the network's writes. The arithmetic follows Swirl's (Q31,
 * saturating, the multiplies truncated as opz_mul_q31 does), so whirl renders Swirl's bits on zoon's device bench.
 * Wet signal only: the OS adds each sending track's dry signal. The pool (149,800 bytes of lines and 1,792 of block
 * buffers) is cleared in init, as Swirl does, and positions live in the state: a pool zeroed without init plays
 * silence until the lines refill.
 *
 * CPU, measured on version 1's code (`opz cycles`, cycles per sample): 577 steady, worst block 607, over the effect
 * budget (150, 200 at most): not optimised yet. Swirl's own build measures about 260 on the same bench. Pool traffic:
 * 2,048 accesses to 152 lines per block (the block buffers live in the pool, as the stack holds 1 KB at most).
 */
#include "opz_dsp.h"
#include "opz_engine.h"

#define BLOCK OPZ_BLOCK_FRAMES

/* Line lengths, frames. */
#define LEN_A  9469u
#define LEN_B  3283u
#define LEN_WL 1877u   /* width, fed by the left input */
#define LEN_SH 8192u   /* the shifter */
#define LEN_WR 1873u   /* width, fed by the right input */
#define LEN_C  3291u
#define LEN_D  9465u

/* The pool in fract32 words: the lines, then the block buffers. */
enum {
    OFF_A = 0,
    OFF_B = OFF_A + LEN_A,
    OFF_WL = OFF_B + LEN_B,
    OFF_SH = OFF_WL + LEN_WL,
    OFF_WR = OFF_SH + LEN_SH,
    OFF_C = OFF_WR + LEN_WR,
    OFF_D = OFF_C + LEN_C,
    OFF_SHIFTED = OFF_D + LEN_D,
    OFF_READ_A = OFF_SHIFTED + BLOCK,
    OFF_READ_B = OFF_READ_A + BLOCK,
    OFF_READ_C = OFF_READ_B + BLOCK,
    OFF_READ_D = OFF_READ_C + BLOCK,
    OFF_END_L = OFF_READ_D + BLOCK,
    OFF_END_R = OFF_END_L + BLOCK,
    POOL_WORDS = OFF_END_R + BLOCK,
};
_Static_assert(OFF_SHIFTED * 4 == 149800, "the lines take Swirl's 149,800 bytes");

#define SH_HALF     (LEN_SH / 2)        /* the second tap, half a line behind the first */
#define PHASE_MASK  0x1fffffffu         /* the shifter's read position: 16.16 frames, wrapping at 8,192 */
#define LFO1_RATE   0x00051615          /* rotation steps (2 pi f / fs, Q31): 1.09 Hz and 0.25 Hz */
#define LFO2_RATE   0x00012fd1
#define LFO1_START  0x7d3e4b87          /* the cosines' starting values */
#define LFO2_START  0x423a35c7
#define READ_CENTRE 32                  /* the moving reads' offset, frames: 0..64 */
#define DAMP_INDEX  120                 /* k_lp_table: about 12.4 kHz */
#define NOTE_FIRST  53                  /* the FX track's interval keys: 53..76 */
#define NOTE_KEYS   24

/* 2^(n/12) - 1 in Q31 for n = -12..-1, then 1..12 (the top saturates at 1.0). */
static const fract32 k_intervals[NOTE_KEYS] = {
    (fract32)0xc0000000, (fract32)0xc3ce3e4b, (fract32)0xc7d66b0f, (fract32)0xcc1bf829, (fract32)0xd0a28be6,
    (fract32)0xd56e0424, (fract32)0xda82799a, (fract32)0xdfe4435e, (fract32)0xe597fa95, (fract32)0xeba27e65,
    (fract32)0xf208f81d, (fract32)0xf8d0df9c, 0x079c7c97, 0x0facd61e, 0x1837f052, 0x214517cc, 0x2adc0848,
    0x3504f334, 0x3fc886bb, 0x4b2ff52a, 0x5744fccb, 0x6411f03a, 0x71a1bf39, 0x7fffffff,
};

typedef struct State {
    fract32 *pool;      /* NULL off FX1 and FX2: the pool is too small there */
    uint32_t w_a, w_b, w_wl, w_sh, w_wr, w_c, w_d;   /* write positions, frames */
    uint32_t phase;     /* the shifter's first tap, 16.16 frames */
    fract32 shift;      /* the shift (pitch ratio - 1), smoothed toward target */
    fract32 target;
    uint8_t held;       /* a key on the FX track sets target */
    fract32 sin1, cos1, sin2, cos2;
    fract32 low_l, low_r;  /* the width lines' low-passes */
    fract32 dc_in, dc_out; /* the DC blocker's last input and output */
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");

static const ModuleCallbackInterface *s_cb;

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = POOL_WORDS * 4;
    return 1;
}

/* When an FX track switches to this plug (interrupts masked). Clears the pool, as Swirl does. */
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    if (track != OPZ_TRACK_FX1 && track != OPZ_TRACK_FX2) return;
    s->pool = mem;
    opz_clear(mem, POOL_WORDS * 4);
    s->cos1 = LFO1_START;
    s->cos2 = LFO2_START;
}

/* A key on the FX track holds an interval. params can be NULL: never read here. 255 (plug switch) is ignored. */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)velocity; (void)params;
    State *s = state;
    if (note < NOTE_FIRST || note >= NOTE_FIRST + NOTE_KEYS) return;
    s->target = k_intervals[note - NOTE_FIRST];
    s->held = 1;
}

void onNoteOff(int note, void *state)
{
    (void)note;
    ((State *)state)->held = 0;
}

static inline fract32 neg(fract32 x) { return opz_sub_q31(0, x); }

/* A write position one block on. */
static inline uint32_t advance(uint32_t w, uint32_t len)
{
    w += BLOCK;
    return w >= len ? w - len : w;
}

/* A moving read point: 0..64 frames past `w`, deeper with P2. */
static inline uint32_t read_at(uint32_t w, fract32 depth, fract32 lfo, uint32_t len)
{
    uint32_t r = w + (uint32_t)((opz_mul_q31(depth, lfo) >> 26) + READ_CENTRE);
    return r >= len ? r - len : r;
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    State *s = state;
    fract32 *p = s->pool;
    if (!p) {
        if (out)
            for (int i = 0; i < 2 * BLOCK; i++) out[i] = 0;
        return;
    }
    fract32 *shifted = p + OFF_SHIFTED, *read_a = p + OFF_READ_A, *read_b = p + OFF_READ_B;
    fract32 *read_c = p + OFF_READ_C, *read_d = p + OFF_READ_D, *end_l = p + OFF_END_L, *end_r = p + OFF_END_R;
    fract32 *line_a = p + OFF_A, *line_b = p + OFF_B, *line_wl = p + OFF_WL, *line_sh = p + OFF_SH;
    fract32 *line_wr = p + OFF_WR, *line_c = p + OFF_C, *line_d = p + OFF_D;

    /* ---- per block ---- */
    fract32 dc_coef = opz_sub_q31(OPZ_ONE, s_cb->k_lp_table[0]);
    fract32 damp = s_cb->k_lp_table[DAMP_INDEX];
    fract32 p1 = (fract32)params[OPZ_P_P1], p2 = (fract32)params[OPZ_P_P2];
    if (!s->held) {                                     /* P1 on a cubic curve, none at the centre */
        fract32 x = opz_shl_q31(opz_sub_q31(p1, 0x40000000), 1);
        s->target = opz_mul_q31(x, opz_mul_q31(x, x));
    }
    s->shift = opz_add_q31(s->shift, opz_sub_q31(s->target, s->shift) >> 6);
    fract32 half = s->shift < 0 ? s->shift >> 2 : s->shift >> 1;   /* downward shifts at half size */
    fract32 bend_up = pitchBend > 0 ? pitchBend : 0;
    fract32 bend_down = (pitchBend >> 1) < 0 ? pitchBend >> 1 : 0;
    fract32 speed = opz_add_q31(bend_down, opz_add_q31(half, bend_up));
    uint32_t step = (uint32_t)((speed >> 14) + 0x10000);             /* read speed, 16.16 frames */
    fract32 g = (p2 >> 2) + 0x20000000;                               /* feedback 0.25 .. 0.5 */

    /* ---- the shifter, from the line as it was: two taps half a line apart, crossfaded ---- */
    uint32_t phase = s->phase;
    for (int i = 0; i < BLOCK; i++) {
        phase = (phase + step) & PHASE_MASK;
        uint32_t t1 = phase >> 16, t2 = (t1 + SH_HALF) & (LEN_SH - 1);
        fract32 frac = (fract32)((phase & 0xffffu) << 15), rest = opz_sub_q31(OPZ_ONE, frac);
        fract32 a = opz_add_q31(opz_mul_q31(line_sh[t1], rest), opz_mul_q31(line_sh[(t1 + 1) & (LEN_SH - 1)], frac));
        fract32 b = opz_add_q31(opz_mul_q31(line_sh[t2], rest), opz_mul_q31(line_sh[(t2 + 1) & (LEN_SH - 1)], frac));
        int32_t d = (int32_t)((s->w_sh + (uint32_t)i) & (LEN_SH - 1)) - (int32_t)t1;
        int32_t dist = d < 0 ? -d : d;
        int32_t tri = dist < (int32_t)LEN_SH - dist ? dist : (int32_t)LEN_SH - dist;
        fract32 fade = opz_shl_q31(tri, 19);
        shifted[i] = opz_add_q31(opz_mul_q31(fade, a), opz_mul_q31(opz_sub_q31(OPZ_ONE, fade), b));
    }
    s->phase = phase;

    /* ---- the four moving reads, the rotations stepped every frame ---- */
    fract32 s1 = s->sin1, c1 = s->cos1, s2 = s->sin2, c2 = s->cos2;
    for (uint32_t i = 0; i < BLOCK; i++) {
        fract32 s1n = opz_add_q31(s1, opz_mul_q31(c1, LFO1_RATE)), c1n = opz_sub_q31(c1, opz_mul_q31(s1, LFO1_RATE));
        fract32 s2n = opz_add_q31(s2, opz_mul_q31(c2, LFO2_RATE)), c2n = opz_sub_q31(c2, opz_mul_q31(s2, LFO2_RATE));
        s1 = s1n, c1 = c1n, s2 = s2n, c2 = c2n;
        uint32_t wa = s->w_a + i, wb = s->w_b + i, wc = s->w_c + i, wd = s->w_d + i;
        if (wa >= LEN_A) wa -= LEN_A;
        if (wb >= LEN_B) wb -= LEN_B;
        if (wc >= LEN_C) wc -= LEN_C;
        if (wd >= LEN_D) wd -= LEN_D;
        read_a[i] = line_a[read_at(wa, p2, s1, LEN_A)];
        read_b[i] = line_b[read_at(wb, p2, c2, LEN_B)];
        read_c[i] = line_c[read_at(wc, p2, s2, LEN_C)];
        read_d[i] = line_d[read_at(wd, p2, c1, LEN_D)];
    }
    s->sin1 = s1, s->cos1 = c1, s->sin2 = s2, s->cos2 = c2;

    /* ---- the width lines' ends, and the output ---- */
#ifdef WHIRL_RAW_OUTPUT
    (void)gain;
#else
    fract32 level = opz_mul_q31(opz_param_q31(params[OPZ_P_LEVEL]), gain), bl, br;
    opz_balance(params[OPZ_P_PAN], &bl, &br);
    fract32 gl = opz_mul_q31(level, bl), gr = opz_mul_q31(level, br);
#endif
    for (uint32_t i = 0; i < BLOCK; i++) {
        uint32_t wl = s->w_wl + i, wr = s->w_wr + i;
        if (wl >= LEN_WL) wl -= LEN_WL;
        if (wr >= LEN_WR) wr -= LEN_WR;
        fract32 el = line_wl[wl], er = line_wr[wr];
        end_l[i] = el;
        end_r[i] = er;
        fract32 ol = opz_add_q31(shifted[i], el >> 1), or_ = opz_add_q31(shifted[i], er >> 1);
#ifdef WHIRL_RAW_OUTPUT
        out[2 * i] = ol;
        out[2 * i + 1] = or_;
#else
        out[2 * i] = opz_mul_q31(ol, gl);
        out[2 * i + 1] = opz_mul_q31(or_, gr);
#endif
    }

    /* ---- the network's writes ---- */
    fract32 low_l = s->low_l, low_r = s->low_r, dc_in = s->dc_in, dc_out = s->dc_out;
    for (uint32_t i = 0; i < BLOCK; i++) {
        low_l = opz_add_q31(opz_add_q31(low_l, opz_mul_q31(damp, opz_mul_q31(g, end_l[i]))), opz_mul_q31(damp, neg(low_l)));
        low_r = opz_add_q31(opz_add_q31(low_r, opz_mul_q31(damp, opz_mul_q31(g, end_r[i]))), opz_mul_q31(damp, neg(low_r)));
        fract32 x = opz_mul_q31(g, shifted[i]);
        fract32 dc = opz_mul_q31(dc_coef, opz_sub_q31(opz_add_q31(x, dc_out), dc_in));
        dc_in = x;
        dc_out = dc;
        fract32 ga = opz_mul_q31(g, read_a[i]), gb = opz_mul_q31(g, read_b[i]);
        fract32 gc = opz_mul_q31(g, read_c[i]), gd = opz_mul_q31(g, read_d[i]);
        fract32 ndc = neg(dc), nga = neg(ga);
        fract32 left = opz_sub_q31(nga, gb), right_mid = opz_sub_q31(ndc, low_r);

        uint32_t wa = s->w_a + i, wb = s->w_b + i, wl = s->w_wl + i, wr = s->w_wr + i, wc = s->w_c + i, wd = s->w_d + i;
        if (wa >= LEN_A) wa -= LEN_A;
        if (wb >= LEN_B) wb -= LEN_B;
        if (wl >= LEN_WL) wl -= LEN_WL;
        if (wr >= LEN_WR) wr -= LEN_WR;
        if (wc >= LEN_C) wc -= LEN_C;
        if (wd >= LEN_D) wd -= LEN_D;
        line_a[wa] = opz_sub_q31(opz_sub_q31(opz_sub_q31(ga, gb), low_l), dc);
        line_b[wb] = opz_sub_q31(opz_sub_q31(opz_add_q31(gb, nga), low_l), dc);
        line_wl[wl] = opz_add_q31(in[2 * i], opz_sub_q31(opz_add_q31(low_l, left), dc));
        line_wr[wr] = opz_add_q31(in[2 * i + 1], opz_sub_q31(opz_sub_q31(opz_add_q31(low_r, ndc), gc), gd));
        line_c[wc] = opz_sub_q31(opz_add_q31(gc, right_mid), gd);
        line_d[wd] = opz_add_q31(gd, opz_sub_q31(right_mid, gc));
        fract32 to_l = opz_add_q31(dc, opz_sub_q31(left, low_l));
        fract32 to_r = opz_sub_q31(opz_sub_q31(opz_sub_q31(dc, low_r), gc), gd);
        line_sh[(s->w_sh + i) & (LEN_SH - 1)] = opz_add_q31(to_l >> 1, to_r >> 1);
    }
    s->low_l = low_l, s->low_r = low_r, s->dc_in = dc_in, s->dc_out = dc_out;

    s->w_a = advance(s->w_a, LEN_A);
    s->w_b = advance(s->w_b, LEN_B);
    s->w_wl = advance(s->w_wl, LEN_WL);
    s->w_sh = (s->w_sh + BLOCK) & (LEN_SH - 1);
    s->w_wr = advance(s->w_wr, LEN_WR);
    s->w_c = advance(s->w_c, LEN_C);
    s->w_d = advance(s->w_d, LEN_D);
}

OPZ_EXPORTS_FX();
