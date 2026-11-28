/*
 * orbit — modulation for the OP-Z's tape track: flanger, through-zero flanger, chorus, ensemble, vibrato and phaser
 * on the tracks marked for tape, the type picked with the tape's keys (live, or from notes on its 16-step sequencer).
 *
 *   P1     rate      the sweep's speed, 0.05 Hz .. 10 Hz (exponential); each key's row scales it (rate %)
 *   P2     flanger, through-zero, phaser: feedback, bipolar around the centre cue: negative (hollow) .. none (128) ..
 *          positive (resonant), up to the key's feedback %
 *          chorus, ensemble, doubler, vibrato: depth: near none at 0, the key's depth at 128, as wide as the type
 *          allows at 255
 *   pan    spread: the right channel's sweep against the left, 0 (mono) .. 90° (128) .. 180° (255)
 *   level  dry/wet   the tape ducker: 0 the marked tracks as without tape, 255 only the modulated signal (each type
 *                    mixes its own dry part, as a flanger or a phaser must)
 *   keys   a key picks a row of the "keys" table; the first key (F) is off. The key is the tape's FX timing
 *          (sequencer keys 2/3 of track 10, lit by the OS), saved with the pattern: a fresh pattern holds 5 (A#), the
 *          flanger
 *   play mode, the tape's note style (hold track + blue dial, params[17], zones of 64 as TE's drum sampler reads
 *          it; nothing else reads it on the tape):
 *          retrig  the key stays until the next one; every note restarts the sweep at its bottom
 *          mono    the key stays until the next one; the sweep runs free (the preset)
 *          gate    the type plays while a note lasts (key held, or the step's note length), restarting the sweep;
 *                  between notes the tracks pass
 *          loop    the key stays; the sweep locked to the sequencer: one cycle per 1 to 256 steps (a power of two
 *                  near P1 x the key's rate at the tempo), its bottom on the pattern's first step
 *   filter, resonance, FX1/FX2 sends: the OS's, on the return
 *
 * Replacing, as gater (dev/docs/host.md "Tape track"): the OS scales every marked track's dry signal and sends by
 * 1 - ducker from the block after it is set. The engine sets ducker = level (ramped; 0 when off or muted) and outputs
 * fx(in) x e, with e the ducker it set one block earlier: the marked tracks sound in x (1 - e) + fx(in) x e. The
 * return goes through the drum/synth bus's soft clip, x + (x - x^3) / 2, as the dry signal does, so the level keeps
 * the loudness; the same curve rounds off a phaser's spikes and resonant feedback.
 *
 * A key change fades the playing type into its own dry signal (11.6 ms), switches, and fades the new type in once
 * the ducker has settled: no click, and one type renders at a time. The fade, the type's dry/wet mix, the ducker and
 * the output gain fold into a dry and a wet coefficient computed per block.
 *
 * Cost first (the tape runs inside the OS's block, untimed: dev/docs/cpu.md): Q15 audio and 16 x 16 multiplies; one
 * multiply per interpolated tap, on a mirrored line walked by pointers; feedback only where the type has it and P2 is
 * off its centre; one loop per channel and variant, the coefficients held still unless they move this block; the
 * sweep computed once per block (its end; the start is the last block's end); no buffer clearing (the fade waits until
 * the lines have refilled themselves). The delay types read one line per channel (46 ms, int16) in mem; the phaser's
 * first-order allpasses (up to 4, one 32 x 16 multiply each, unrolled for 2 and 4) keep Q31 states at half scale, so
 * low corners add no rumble. On the Blackfin a few multiplies are inline asm that does in one or two instructions what
 * the C needs shifts, masks and saturations for, with the same bits (the C fallbacks are what opzsim and the goldens
 * run; `opz cycles --json`'s outHash compares the two on the device build).
 *
 * A sweep that has to jump (a restart, the sequencer's position) glides there over a few blocks (the tweak glide)
 * while the type sounds, and jumps at once while it rests at its dry signal.
 *
 * Integers only, no division, 92-byte state, 16 KB in mem.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_shape.h"
#include "opz_tweak.h"

#define LINE        2048u               /* frames per channel: 46 ms */
#define LINE_MASK   (LINE - 1)
#define MIN_DELAY   (1 << 15)           /* the shortest tap: one frame, Q15 */
#define MAX_DELAY   ((int32_t)(LINE - 3) << 15)
#define STAGES      4                   /* the phaser's longest chain */
#define FADE_STEP   0x10000000          /* a key change: 1/8 per block out, then in (11.6 ms each way) */
#define DUCK_STEP   0x05D1745D          /* the ducker moves 1/22 per block at most: a full swing in 32 ms */
#define WARM_BLOCKS (LINE / OPZ_BLOCK_FRAMES)   /* blocks until the line holds only this plug's audio */
#define DEFAULT_KEY 5                   /* a fresh pattern's FX timing (the third black key) */
#define Q30_ONE     0x40000000
#define PCT         0x0147AE14          /* 1 / 100 in Q31 */
#define PCT_Q30     10737418            /* 1 / 100 in Q30 */
#define FRAMES_CMS  14451               /* frames per 0.01 ms, Q15 (0.441 x 32768) */
#define RATE_MIN    4870u               /* 0.05 Hz, Q32 per sample */
#define RATE_OCT    500948              /* log2(200) in Q16: P1 spans 0.05 .. 10 Hz */
#define PI_FS       152983              /* pi / 44100 in Q31, per Hz */
#define W_MAX       0x4CCCCCCD          /* the phaser's highest corner: w = 0.6 (8.4 kHz) */
#define BOTTOM      0xC0000000u         /* the sweep's phase at its bottom (sine and triangle at -1) */
#define TICK_PHASE  178956971u          /* 2^32 / 24: a turn per step, in ticks */
#define LOOP_K      1662149u            /* 2^40 / 661500: a turn per step, per sample = BPM x this >> 8 */
#define SQRT2_Q16   92682u              /* sqrt(2) in Q16 */
#define LOOP_MAX    8                   /* loop: at most 2^8 = 256 steps (16 bars) per cycle */
#define LOCK        (1 << 27)           /* loop: farther than 1/32 of a turn from the sequencer, glide */

enum { T_OFF, T_FLANGER, T_THROUGH_ZERO, T_CHORUS, T_VIBRATO, T_PHASER };
enum { M_RETRIG, M_MONO, M_GATE, M_LOOP };   /* the play modes: params[17] >> 29 */

/* 1/sqrt(taps): the wet voices' gain, so more voices don't get louder. */
static const fract32 k_voice_gain[4] = { 0, 0x7FFFFFFF, 0x5A82799A, 0x49E69D16 };

/* The effect's buffer (memRequest): a delay line per channel, mirrored (every frame written at w and w + LINE, so a
 * tap reads LINE + w - d without wrapping), and the phaser's states. */
typedef struct Mem {
    int16_t line[2][2 * LINE];          /* Q15 */
    fract32 ap[2][STAGES + 1];          /* per channel: each stage's last input, then the chain's last output */
} Mem;

typedef struct State {
    Mem *mem;
    uint32_t write;                     /* the lines' write position, frames */
    uint32_t lfo;                       /* the sweep's phase */
    fract32 duck;                       /* the ducker set last block: the OS applies it to this one */
    fract32 gain;                       /* the output gain, ramped */
    fract32 fade;                       /* the playing type against its dry signal: 0 .. 1 */
    int32_t d[3][2];                    /* the taps' delays at the last block's end (Q15 frames) */
    fract32 a[2];                       /* the phaser's coefficients at the last block's end */
    int32_t glide_rest;                 /* a glide: how far the sweep still has to go, and its step per block */
    int32_t glide_step;
    uint32_t steps;                     /* loop: the sequencer's steps counted since play (or loop) began */
    int32_t last_step;                  /* loop: the global step last read */
    uint8_t key;                        /* the keys table's row playing */
    uint8_t warm;                       /* blocks left before the line holds only this plug's audio */
    uint8_t swept;                      /* d / a hold the playing row's last block end */
    uint8_t started;
    uint8_t glide;                      /* blocks left of a glide */
    uint8_t trig;                       /* a note since the last block (retrig and gate restart the sweep) */
    uint8_t held, note, stale;          /* gate: a note sounds, which one, and whether its first release is stale */
    uint8_t mode, last_tick, was_playing, bpm;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");

/* The playing row's block: what the sample loops need. dry and wet (Q30) hold the fade, the ducker, the output gain
 * and the type's mix; they and the feedback step linearly from the block's start to its end. */
typedef struct Plan {
    int32_t type, taps, stages, tz;     /* tz: the through-zero flanger's dry tap, frames */
    int32_t fb, dfb, soft;              /* feedback (Q31, signed) x the fade; its soft limit |fb| / 4 (Q15) */
    int32_t dry, ddry, wet, dwet;
    int32_t fx, dfx;                    /* through-zero: the fade's dry part, on the undelayed input */
    int32_t d[3][2], dd[3][2];          /* each tap's delay (Q15 frames) at the block's start, and per sample */
    fract32 a[2], da[2];                /* the phaser's allpass coefficient at the block's start, and per sample */
} Plan;

static const ModuleCallbackInterface *s_cb;

static int32_t clampi(int32_t x, int32_t lo, int32_t hi) { return x < lo ? lo : x > hi ? hi : x; }

/* A mirrored line (`head` = its frame LINE + w) D frames (Q16) back, linearly interpolated with one multiply, Q15.
 * D's low half is the fraction (even: D is twice a Q15 delay), so the Blackfin multiplies it as an unsigned half
 * against the signed step without a mask: h x 2f >> 15 = opz_mul16(h, f) >> 15. */
static inline int32_t tap16(const int16_t *head, int32_t D)
{
    const int16_t *q = head - (D >> 16);
    int32_t a = q[0], h = (q[-1] - a) >> 1;
#if defined(__bfin__)
    int32_t p;
    __asm__("%0 = %1.L * %2.L (M, IS);" : "=W"(p) : "d"(h), "d"(D));
    return a + (p >> 15);
#else
    return a + (opz_mul16(h, (D >> 1) & 0x7FFF) >> 15);
#endif
}

/* The bus's soft clip, 1.5 x - 0.5 x^3, on r's top half (Q15), full scale from 1; the output's saturating shift
 * clamps it (the truncated cube gives 32768 at +1), so the return reaches +-1. The cube: a truncated 16-bit square
 * times x, two instructions on the Blackfin. */
static inline fract32 shape_sat(fract32 r)
{
    int32_t x = r >> 16, x3;
#if defined(__bfin__)
    int32_t t;
    __asm__("%0.L = %2.H * %2.H (T);\n\t%1 = %0.L * %2.H;" : "=&d"(t), "=D"(x3) : "d"(r));
#else
    x3 = opz_mul16(opz_mul16(x, x) >> 16, x);
#endif
    return opz_shl_q31(x + (x >> 1) - (x3 >> 17), 16);
}

/* The return, Q30 (+-2) -> Q31 through the soft clip; the doubling saturates its input. */
static inline fract32 shape_out(int32_t acc) { return shape_sat(opz_shl_q31(acc, 1)); }

/* The mixes. The per-block coefficients (dry, wet, fx, the feedback) are words whose top half is the Q15 factor:
 * the Blackfin multiplies that half where it sits, so the ramping loops step the words with no shift per sample. A
 * mix sums its products in an accumulator and extracts it once, doubled and saturated (S2RND): the same bits as
 * opz_add_q31 then opz_shl_q31(.., 1) (a sum past full scale saturates the same way), and shape_sat's input. The
 * one exception, a -1 x -1 product (the accumulator holds +1 where opz_mul16 saturates), needs a gain of -1: dry,
 * wet and fx are never negative. */

/* x (Q15) x dw's top half + c's top half x ww's top half, doubled, saturating once. */
static inline fract32 mix_hh(int32_t x, fract32 dw, fract32 c, fract32 ww)
{
#if defined(__bfin__)
    fract32 r;
    __asm__("A0 = %1.L * %2.H;\n\t%0 = (A0 += %3.H * %4.H) (S2RND);" : "=D"(r) : "d"(x), "d"(dw), "d"(c), "d"(ww) : "A0");
    return r;
#else
    return opz_shl_q31(opz_add_q31(opz_mul16(x, dw >> 16), opz_mul16(c >> 16, ww >> 16)), 1);
#endif
}

/* t x ww's top half + x x dw's top half (t, x Q15), doubled, saturating once. */
static inline fract32 mix_lh(int32_t t, fract32 ww, int32_t x, fract32 dw)
{
#if defined(__bfin__)
    fract32 r;
    __asm__("A0 = %1.L * %2.H;\n\t%0 = (A0 += %3.L * %4.H) (S2RND);" : "=D"(r) : "d"(t), "d"(ww), "d"(x), "d"(dw) : "A0");
    return r;
#else
    return opz_shl_q31(opz_add_q31(opz_mul16(t, ww >> 16), opz_mul16(x, dw >> 16)), 1);
#endif
}

/* acc + x x dw's top half, doubled, saturating once. */
static inline fract32 mac_lh(fract32 acc, int32_t x, fract32 dw)
{
#if defined(__bfin__)
    fract32 r;
    __asm__("A0 = %1;\n\t%0 = (A0 += %2.L * %3.H) (S2RND);" : "=D"(r) : "d"(acc), "d"(x), "d"(dw) : "A0");
    return r;
#else
    return opz_shl_q31(opz_add_q31(acc, opz_mul16(x, dw >> 16)), 1);
#endif
}

/* The word w's top half x t (Q15): opz_mul16(w >> 16, t). */
static inline fract32 mul_hl(fract32 w, int32_t t)
{
#if defined(__bfin__)
    fract32 r;
    __asm__("%0 = %1.H * %2.L;" : "=D"(r) : "d"(w), "d"(t));
    return r;
#else
    return opz_mul16(w >> 16, t);
#endif
}

/* x plus the feedback (fbw's top half, Q15) x t, limited by u - k u^3 (k = |fb| / 4, Q15: nothing without
 * feedback). */
static inline int32_t feed(int32_t x, int32_t t, fract32 fbw, int32_t k)
{
    int32_t u = opz_clamp15(x + (mul_hl(fbw, t) >> 16));
    int32_t u3 = opz_mul16(opz_mul16(u, u) >> 16, u) >> 16;
    return u - (opz_mul16(u3, k) >> 16);
}

/* d x a's top half (a Q15 coefficient in a Q31 word): a 32 x 16 fractional product, floor, three instructions on the
 * Blackfin instead of opz_mul_q31's six; the same bits as opz_mul_q31(a & 0xffff0000, d). */
static inline fract32 mul_coef(fract32 a, fract32 d)
{
#if defined(__bfin__)
    fract32 r;
    __asm__("A1 = %1.H * %2.L (M), A0 = %1.H * %2.H;\n\tA1 = A1 >>> 15;\n\t%0 = (A0 += A1);"
            : "=d"(r) : "d"(a), "d"(d) : "A0", "A1");
    return r;
#else
    return opz_mul_q31((fract32)((uint32_t)a & 0xffff0000u), d);
#endif
}

static fract32 lfo_at(uint32_t phase, int tri) { return tri ? opz_tri(phase) : opz_sine(phase); }

/* The phaser's first-order allpass coefficient for a corner at w = pi f / fs (Q31): (t - 1) / (t + 1), t = tan w. */
static fract32 allpass_coef(fract32 w)
{
    fract32 t = opz_add_q31(w, opz_mul_q31(opz_mul_q31(opz_mul_q31(w, w), w), 0x2AAAAAAB));   /* w + w^3 / 3 */
    return -opz_mul_q31(OPZ_ONE - t, opz_recip_q31(0x40000000 + (t >> 1)));
}

static fract32 phaser_coef(uint32_t phase, int tri, uint32_t low_w, int32_t span)
{
    fract32 u = (lfo_at(phase, tri) >> 1) + 0x40000000;               /* 0 .. 1 */
    uint32_t w = opz_mul_u32_shr16_sat(low_w, opz_exp2_q16(opz_mul_q31(span, u)));
    return allpass_coef((fract32)(w > W_MAX ? W_MAX : w));
}

/* The fade f (0 dry .. 1 the type) and the gain g folded with the type's dry (Q30) or wet (Q30) part: Q30. */
static int32_t fold_dry(fract32 f, int32_t dry, fract32 g)
{
    return opz_mul_q31(opz_add_q31((OPZ_ONE - f) >> 1, opz_mul_q31(f, dry)), g);
}

static int32_t fold_wet(fract32 f, int32_t wet, fract32 g) { return opz_mul_q31(opz_mul_q31(f, wet), g); }

/* P2 as a chorus type's depth (Q15 frames): 1/16 of the key's at 0, the key's at the centre, the widest the line
 * and the delay allow at 255. */
static int32_t chorus_depth(uint32_t p2, int32_t depth, int32_t centre)
{
    int32_t widest = clampi(centre - MIN_DELAY, 0, MAX_DELAY - centre);
    if (depth > widest) depth = widest;
    fract32 p = opz_param_q31(p2);
    if (p < 0x40000000) return opz_add_q31(depth >> 4, opz_mul_q31(depth - (depth >> 4), p << 1));
    return opz_add_q31(depth, opz_mul_q31(widest - depth, (p - 0x40000000) << 1));
}

/* The playing row's block. The sweep runs from `lfo` to `lfo + span`; its start comes from the last block's end
 * (s->d, s->a) when it is the same row, so only the end is computed. */
static void plan(Plan *p, State *s, int row, const uint32_t *params, uint32_t span, fract32 f0, fract32 f1,
                 fract32 g0, fract32 g1)
{
    int32_t type = clampi(opz_table(KEYS, row, TYPE), T_OFF, T_PHASER);
    int tri = opz_table(KEYS, row, SHAPE) != 0;
    uint32_t spread = (uint32_t)opz_param_q31(params[OPZ_P_PAN]);          /* 0 .. half a turn */
    int32_t mix = clampi(opz_table(KEYS, row, MIX), 0, 100);
    fract32 trim = clampi(opz_table(KEYS, row, GAIN), 0, 200) * PCT_Q30;
    int32_t taps = type == T_CHORUS || type == T_VIBRATO ? clampi(opz_table(KEYS, row, VOICES), 1, 3) : 1;
    int feedback = type == T_FLANGER || type == T_THROUGH_ZERO || type == T_PHASER;
    fract32 fb = feedback ? opz_mul_q31(opz_param_bipolar(params[OPZ_P_P2]),
                                        clampi(opz_table(KEYS, row, FEEDBACK), 0, 95) * PCT) : 0;
    int32_t centre = clampi(opz_table(KEYS, row, DELAY), 1, 3000) * FRAMES_CMS;
    p->type = type;
    p->taps = taps;
    p->fb = opz_mul_q31(fb, f0);                             /* the feedback fades with the type: the line */
    p->dfb = (opz_mul_q31(fb, f1) - p->fb) >> 6;             /* holds the plain input when keys switch */
    p->soft = opz_abs_q31(opz_mul_q31(fb, f1)) >> 18;        /* |fb| / 4, faded too */
    p->tz = type == T_THROUGH_ZERO ? clampi(centre >> 15, 1, (int32_t)LINE - 3) : 0;

    /* the type's own mix, Q30: off is its dry signal; the phaser's chain runs at half scale (wet x 2) */
    int32_t dry = type == T_OFF ? Q30_ONE : type == T_VIBRATO ? 0 : opz_mul_q31((100 - mix) * PCT, trim);
    int32_t wet = type == T_OFF ? 0 : opz_mul_q31(opz_mul_q31(type == T_VIBRATO ? OPZ_ONE : mix * PCT,
                                                              k_voice_gain[taps]), trim);
    if (type == T_PHASER) wet = opz_shl_q31(wet, 1);
    /* through-zero's dry is a delayed tap: the fade's dry part stays on the undelayed input */
    int32_t d0 = p->tz ? fold_wet(f0, dry, g0) : fold_dry(f0, dry, g0);
    int32_t d1 = p->tz ? fold_wet(f1, dry, g1) : fold_dry(f1, dry, g1);
    p->dry = d0;
    p->ddry = (d1 - d0) >> 6;
    p->wet = fold_wet(f0, wet, g0);
    p->dwet = (fold_wet(f1, wet, g1) - p->wet) >> 6;
    p->fx = p->tz ? fold_dry(f0, 0, g0) : 0;
    p->dfx = p->tz ? (fold_dry(f1, 0, g1) - p->fx) >> 6 : 0;

    int fresh = !s->swept;
    s->swept = 1;
    if (type == T_PHASER) {
        p->stages = clampi(opz_table(KEYS, row, STAGES), 1, STAGES);
        uint32_t low_w = (uint32_t)clampi(opz_table(KEYS, row, LOW), 20, 8000) * PI_FS;
        int32_t oct = clampi(opz_table(KEYS, row, SPAN), 0, 80) * 6554;   /* tenths of an octave -> Q16 */
        for (int c = 0; c < 2; c++) {
            uint32_t ph = s->lfo + (c ? spread : 0);
            fract32 a0 = fresh ? phaser_coef(ph, tri, low_w, oct) : s->a[c], a1 = phaser_coef(ph + span, tri, low_w, oct);
            p->a[c] = a0;
            p->da[c] = (a1 - a0) >> 6;
            s->a[c] = a1;
        }
    } else if (type != T_OFF) {
        int32_t depth = clampi(opz_table(KEYS, row, DEPTH), 0, 1500) * FRAMES_CMS;
        if (!feedback) depth = chorus_depth(params[OPZ_P_P2], depth, centre);
        uint32_t voice = taps == 2 ? 0x80000000u : taps == 3 ? 0x55555555u : 0;
        for (int v = 0; v < taps; v++)
            for (int c = 0; c < 2; c++) {
                uint32_t ph = s->lfo + (uint32_t)v * voice + (c ? spread : 0);
                int32_t e = clampi(centre + opz_mul_q31(depth, lfo_at(ph + span, tri)), MIN_DELAY, MAX_DELAY);
                int32_t b = fresh ? clampi(centre + opz_mul_q31(depth, lfo_at(ph, tri)), MIN_DELAY, MAX_DELAY) : s->d[v][c];
                p->d[v][c] = b;
                p->dd[v][c] = (e - b) >> 6;
                s->d[v][c] = e;
            }
    }
}

/* The delay types, one channel: dry x x (through-zero: its fixed tap, and the fade's part on x) + the taps x wet,
 * through the bus shape; the line written with x, plus the first tap's feedback where the type has one. The taps'
 * delays (Q16 here, for tap16) step every frame; the mix and the feedback too while they move (`ramp`: a fade, the
 * gain or the level), else they hold. A block never wraps the line (LINE is a multiple of 64): plain pointers walk
 * it. Inlined with constant `taps`, `fb_on`, `tz` and `ramp` into one loop per variant. */
static inline __attribute__((always_inline)) void delay_channel(const Plan *p, int c, int16_t *ln, uint32_t w,
                                                                const fract32 *in, fract32 *out, const int taps,
                                                                const int fb_on, const int tz, const int ramp)
{
    int32_t d0 = p->d[0][c] << 1, dd0 = p->dd[0][c] << 1;   /* Q16 */
    int32_t d1 = taps > 1 ? p->d[1][c] << 1 : 0, dd1 = taps > 1 ? p->dd[1][c] << 1 : 0;
    int32_t d2 = taps > 2 ? p->d[2][c] << 1 : 0, dd2 = taps > 2 ? p->dd[2][c] << 1 : 0;
    int32_t dry = p->dry, wet = p->wet, fb = fb_on ? p->fb : 0, fx = tz ? p->fx : 0, k = p->soft;
    int32_t back = p->tz;
    int16_t *wp = ln + w, *hp = ln + LINE + w;               /* the frame written, and its mirror (the taps' head) */
    in += c;
    out += c;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, in += 2, out += 2) {
        int32_t x = *in >> 16;
        int32_t t0 = tap16(hp, d0);
        if (tz) {
            fract32 acc = mul_hl(wet, t0);
            acc = opz_add_q31(opz_add_q31(acc, mul_hl(dry, hp[-back])), mul_hl(fx, x));
            *out = shape_out(acc);
        } else if (taps == 1) {
            *out = shape_sat(mix_lh(t0, wet, x, dry));
        } else {
            fract32 acc = mul_hl(wet, t0);
            acc = opz_add_q31(acc, mul_hl(wet, tap16(hp, d1)));
            if (taps > 2) acc = opz_add_q31(acc, mul_hl(wet, tap16(hp, d2)));
            *out = shape_sat(mac_lh(acc, x, dry));
        }
        int16_t v = (int16_t)(fb_on ? feed(x, t0, fb, k) : x);
        *wp++ = v;
        *hp++ = v;
        d0 += dd0;
        if (taps > 1) d1 += dd1;
        if (taps > 2) d2 += dd2;
        if (ramp) {
            dry += p->ddry;
            wet += p->dwet;
            if (fb_on) fb += p->dfb;
            if (tz) fx += p->dfx;
        }
    }
}

/* Feedback this block (none at P2's centre, nor on the chorus types). */
static int fed(const Plan *p) { return p->fb | p->dfb | p->soft; }

/* The variant for this block's type, feedback and whether its mix moves. */
static inline __attribute__((always_inline)) void delay_variant(const Plan *p, int c, int16_t *ln, uint32_t w,
                                                                const fract32 *in, fract32 *out, const int ramp)
{
    int fb_on = fed(p);
    if (p->tz && fb_on) delay_channel(p, c, ln, w, in, out, 1, 1, 1, ramp);
    else if (p->tz) delay_channel(p, c, ln, w, in, out, 1, 0, 1, ramp);
    else if (fb_on) delay_channel(p, c, ln, w, in, out, 1, 1, 0, ramp);
    else if (p->taps == 1) delay_channel(p, c, ln, w, in, out, 1, 0, 0, ramp);
    else if (p->taps == 2) delay_channel(p, c, ln, w, in, out, 2, 0, 0, ramp);
    else delay_channel(p, c, ln, w, in, out, 3, 0, 0, ramp);
}

static int moving(const Plan *p) { return p->ddry | p->dwet | p->dfb | p->dfx; }

static void run_delay(const Plan *p, Mem *m, uint32_t write, const fract32 *in, fract32 *out)
{
    int ramp = moving(p);
    for (int c = 0; c < 2; c++) {
        if (ramp) delay_variant(p, c, m->line[c], write, in, out, 1);
        else delay_variant(p, c, m->line[c], write, in, out, 0);
    }
}

/* The phaser, one channel: x plus the fed-back output, at half scale through the allpass chain (y = a (x - y1) + x1,
 * one 32 x 16 multiply per stage: the coefficient in Q15, the signal in Q31, as at low corners the poles near DC
 * would amplify a 16-bit signal's error), then dry x x + wet x chain through the bus shape. The coefficient steps
 * every frame; the mix and the feedback too while they move (`ramp`). Inlined with constant `ramp`, `fb_on` and `ns`
 * (2 or 4: the chain unrolled; 0: p->stages, in a loop). */
static inline __attribute__((always_inline)) void phaser_channel(const Plan *p, int c, fract32 *z, const fract32 *in,
                                                                 fract32 *out, const int ramp, const int fb_on,
                                                                 const int ns)
{
    int stages = ns ? ns : p->stages;
    fract32 a = p->a[c], da = p->da[c];
    int32_t dry = p->dry, wet = p->wet, fb = p->fb, k = p->soft;
    in += c;
    out += c;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, in += 2, out += 2) {
        int32_t x = *in >> 16;
        fract32 cur = (fb_on ? feed(x, opz_clamp15(z[stages] >> 15), fb, k) : x) << 15;   /* Q31, half scale */
        if (ns) {
#pragma GCC unroll 4
            for (int j = 0; j < ns; j++) {
                fract32 y = opz_add_q31(mul_coef(a, opz_sub_q31(cur, z[j + 1])), z[j]);
                z[j] = cur;
                cur = y;
            }
        } else {
            for (int j = 0; j < stages; j++) {
                fract32 y = opz_add_q31(mul_coef(a, opz_sub_q31(cur, z[j + 1])), z[j]);
                z[j] = cur;
                cur = y;
            }
        }
        z[stages] = cur;
        *out = shape_sat(mix_hh(x, dry, cur, wet));
        a += da;
        if (ramp) {
            dry += p->ddry;
            wet += p->dwet;
            fb += p->dfb;
        }
    }
}

/* The variant for this block's stages, feedback and whether its mix moves. */
static inline __attribute__((always_inline)) void phaser_variant(const Plan *p, int c, fract32 *z, const fract32 *in,
                                                                 fract32 *out, const int ramp, const int fb_on)
{
    if (p->stages == 4) phaser_channel(p, c, z, in, out, ramp, fb_on, 4);
    else if (p->stages == 2) phaser_channel(p, c, z, in, out, ramp, fb_on, 2);
    else phaser_channel(p, c, z, in, out, ramp, fb_on, 0);
}

static void run_phaser(const Plan *p, Mem *m, const fract32 *in, fract32 *out)
{
    int ramp = moving(p), fb_on = fed(p);
    for (int c = 0; c < 2; c++) {
        if (ramp) phaser_variant(p, c, m->ap[c], in, out, 1, 1);
        else if (fb_on) phaser_variant(p, c, m->ap[c], in, out, 0, 1);
        else phaser_variant(p, c, m->ap[c], in, out, 0, 0);
    }
}

/* Two int16 frames in one word: the first in the low half (the Blackfin is little-endian). */
typedef uint32_t __attribute__((may_alias)) pair16;

/* The lines written with the block's input (the types that don't write them, and blocks with nothing taken), two
 * frames per store. */
static void write_lines(Mem *m, uint32_t write, const fract32 *in)
{
    for (int c = 0; c < 2; c++) {
        pair16 *ln = (pair16 *)(m->line[c] + write);               /* write is a multiple of 64: aligned */
        const fract32 *x = in + c;
        for (int i = 0; i < OPZ_BLOCK_FRAMES / 2; i++, x += 4) {    /* a block never wraps: LINE is a multiple of 64 */
            uint32_t v = ((uint32_t)x[2] & 0xffff0000u) | ((uint32_t)x[0] >> 16);   /* two frames, the first low */
            ln[i] = v;
            ln[i + LINE / 2] = v;
        }
    }
}

/* Off: the input x dry, through the bus shape. */
static void run_dry(const Plan *p, const fract32 *in, fract32 *out)
{
    int32_t dry = p->dry, ddry = p->ddry;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, dry += ddry) {
        int32_t d = dry >> 16;
        out[2 * i] = shape_out(opz_mul16(in[2 * i] >> 16, d));
        out[2 * i + 1] = shape_out(opz_mul16(in[2 * i + 1] >> 16, d));
    }
}

/* P1 as the sweep's phase increment per sample, times the row's rate %. */
static uint32_t lfo_inc(uint32_t p1, int32_t pct)
{
    uint32_t inc = opz_mul_u32_shr16(RATE_MIN, opz_exp2_q16(opz_mul_q31(opz_param_q31(p1), RATE_OCT)));
    return (uint32_t)opz_mul_q31((fract32)(inc * (uint32_t)pct), PCT);
}

/* Loop: the sweep's span per block locked to the tempo, its cycle the power of two of steps nearest inc's (1 to
 * 2^LOOP_MAX, the nearest in octaves); its log2 in *k. */
static uint32_t loop_span(uint32_t inc, int32_t bpm, int *k)
{
    uint32_t x = (uint32_t)bpm * LOOP_K >> 8;               /* a turn per step, per sample */
    uint32_t top = opz_mul_u32_shr16(inc, SQRT2_Q16);       /* inc < 2^23: no overflow */
    int n = 0;
    while (n < LOOP_MAX && x > top) x >>= 1, n++;            /* halve the cycle's rate while it is above inc x sqrt 2 */
    *k = n;
    return x << 6;
}

/* Where the sweep is this block, by the play mode: retrig and gate restart it at its bottom on each note, loop holds
 * it to the sequencer, mono lets it run. A jump the type would hear (f0 > 0) glides over 2^glide blocks; one it can't
 * (resting at its dry signal) is taken at once. Returns the block's span. Once per block: compiled for size (the
 * slot is full). */
#if defined(__bfin__)
__attribute__((optimize("Os")))
#endif
static __attribute__((noinline)) uint32_t sweep(State *s, int mode, uint32_t inc, int playing, fract32 f0)
{
    uint32_t span = inc << 6, aim = 0;
    int jump = 0;
    if (s->trig) {
        s->trig = 0;
        if (mode == M_RETRIG || mode == M_GATE) aim = BOTTOM, jump = 1;
    }
    if (mode == M_LOOP) {
        int32_t tick = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TICK, 0));   /* runs while stopped too */
        int begin = s->mode != M_LOOP || playing != s->was_playing;   /* loop, play or stop begins */
        int moved = begin || tick != s->last_tick;           /* the tempo and the step move only with the tick */
        int k;
        if (moved) s->bpm = (uint8_t)s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TEMPO, 0));   /* 40..200 */
        s->last_tick = (uint8_t)tick;
        span = loop_span(inc, s->bpm, &k);
        if (playing && moved) {
            int32_t step = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_STEP, 0));
            if (begin) s->steps = (uint32_t)step;               /* the bar is the first */
            else if (step != s->last_step) s->steps++;
            s->last_step = step;
            /* the tick before the one read has just played, about half a block ago */
            int32_t pos = (int32_t)(s->steps & ((1u << k) - 1)) * 24 + tick - 1;
            if (pos < 0) pos += 24 << k;
            uint32_t at = BOTTOM + (uint32_t)pos * (TICK_PHASE >> k) + (span >> 1);
            int32_t err = (int32_t)(at - s->lfo);
            if (s->glide) {
            } else if (err > LOCK || err < -LOCK) {               /* a glide's aim already moves at this rate */
                aim = at, jump = 1;
            } else {
                s->lfo += (uint32_t)(err >> 3);                   /* a gentle pull keeps it on the beat */
            }
        }
    }
    s->mode = (uint8_t)mode;
    s->was_playing = (uint8_t)playing;
    if (jump) {
        int g = clampi(opz_tweak(OPZ_TWEAK_GLIDE), 0, 5);
        s->glide_rest = (int32_t)(aim - s->lfo);
        s->glide_step = s->glide_rest >> g;
        s->glide = (uint8_t)(1 << g);
    }
    if (s->glide) {                                          /* at rest (or the last block): the rest at once */
        int32_t d = !f0 || !--s->glide ? s->glide_rest : s->glide_step;
        s->lfo += (uint32_t)d;
        s->glide_rest -= d;
        if (!f0) s->glide = 0, s->swept = 0;
    }
    return span;
}

/* Once at boot: the lines and the phaser's states (16 KB: every track's pool holds it). */
uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = sizeof(Mem);
    return 1;
}

/* When the tape switches to this plug (interrupts masked): the state only; mem refills as it plays. */
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->mem = (Mem *)mem;
}

/* A key on the tape track (live, or a step of its sequence): it becomes the tape's FX timing, which renderFX reads
 * every block and the pattern keeps; it restarts the sweep (retrig, gate) and holds the gate. 255 follows init when
 * the plug is selected, velocity 0 is a held note sent again: neither is a key. params may be NULL. */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)params;
    State *s = state;
    if (note < 0 || note > 127 || !velocity) return;
    int k = note + 19;                                       /* (note - 53) mod 24 for 0..127 */
    while (k >= 24) k -= 24;
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_HAS_FX_TIMING, OPZ_TRACK_TAPE), 1);
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_FX_TIMING, OPZ_TRACK_TAPE), k);
    s->stale = s->held && note == s->note;                   /* the same note again before its release: skip that */
    s->held = 1;
    s->note = (uint8_t)note;
    s->trig = 1;
}

/* A note's end closes the gate (the other modes latch). */
void onNoteOff(int note, void *state)
{
    State *s = state;
    if (note != s->note) return;
    if (s->stale) s->stale = 0;
    else s->held = 0;
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend;
    State *s = state;
    Mem *m = s->mem;
    int playing = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_PLAYING, 0)) > 0;
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_TAPE_FREEZE, 0), !playing);   /* as TE's tape (Q-32) */
    if (!out) return;                                        /* master (in place): never offered, leave the mix */
    if (!m) {                                                /* no buffer: the marked tracks as without tape */
        s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_TAPE_DUCKER, 0), 0);
        for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) out[i] = 0;
        return;
    }

    /* ---- the key: the tape's FX timing; a new one fades the playing type out, then in as the new one ---- */
    int32_t key = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_FX_TIMING, OPZ_TRACK_TAPE));
    if (key < 0 || key >= OPZ_TABLE_KEYS_ROWS) key = DEFAULT_KEY;
    if (!s->started) {                                       /* mem holds the last plug's bytes: the line refills */
        opz_clear(m->ap, sizeof(m->ap));                     /* while the fade waits (WARM_BLOCKS) */
        s->key = (uint8_t)key;
        s->warm = WARM_BLOCKS;
        s->started = 1;
    }
    int pending = key != s->key;
    int32_t type = clampi(opz_table(KEYS, s->key, TYPE), T_OFF, T_PHASER);
    int mode = (int)(params[OPZ_P_NOTE_STYLE] >> 29);

    /* ---- level: the dry/wet mix, which is the ducker (0 when off or muted); the OS applies last block's ---- */
    fract32 duck = s->duck, target = gain > 0 && type != T_OFF ? opz_param_q31(params[OPZ_P_LEVEL]) : 0, next;
    if (duck < target) next = opz_sub_q31(target, duck) > DUCK_STEP ? duck + DUCK_STEP : target;
    else next = opz_sub_q31(duck, target) > DUCK_STEP ? duck - DUCK_STEP : target;
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_TAPE_DUCKER, 0), next);
    s->duck = next;

    /* ---- the fade: out to the dry signal for a new key; in only once the ducker has (nearly) settled. The OS steps
     * the ducker per block: against the dry signal those steps cancel, against the effect they would tick. With
     * nothing ducked (off, muted, level 0) or the line still refilling, the type rests at its dry signal; in gate
     * mode it also rests there between notes ---- */
    fract32 f0 = s->fade, f1 = f0;
    if (!next || s->warm) f1 = 0;
    else if (pending || (mode == M_GATE && !s->held)) f1 = f0 > FADE_STEP ? f0 - FADE_STEP : 0;
    else if (opz_abs_q31(next - duck) <= DUCK_STEP >> 2) f1 = OPZ_ONE - f0 > FADE_STEP ? f0 + FADE_STEP : OPZ_ONE;
    if (s->warm) s->warm--;

    /* ---- the output gain (the tape's gain x mute), a quarter of the way per block, times the ducker ---- */
    fract32 g = s->gain, g1 = g + (opz_sub_q31(gain, g) >> 2);   /* a quarter of the way: never saturates */
    s->gain = g1;

    uint32_t span = sweep(s, mode, lfo_inc(params[OPZ_P_P1], clampi(opz_table(KEYS, s->key, RATE), 25, 400)), playing,
                          f0);
    if (!duck) {                                             /* the OS takes nothing of the marked tracks this block */
        write_lines(m, s->write, in);
        for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) out[i] = 0;
        s->swept = 0;
    } else {
        Plan p;
        plan(&p, s, s->key, params, span, f0, f1, opz_mul_q31(duck, g), opz_mul_q31(duck, g1));
        if (p.type == T_PHASER) {
            write_lines(m, s->write, in);
            run_phaser(&p, m, in, out);
        } else if (p.type == T_OFF) {
            write_lines(m, s->write, in);
            run_dry(&p, in, out);
        } else {
            run_delay(&p, m, s->write, in, out);
        }
    }
    if (pending && !f1) {                                    /* faded out: the new key, the phaser from rest */
        s->key = (uint8_t)key;
        s->swept = 0;
        opz_clear(m->ap, sizeof(m->ap));
    }
    s->fade = f1;
    s->lfo += span;
    s->write = (s->write + OPZ_BLOCK_FRAMES) & LINE_MASK;
}

OPZ_EXPORTS_FX();
