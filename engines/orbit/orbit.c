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
 *   keys   a key picks a row of the "keys" table: F off, then the doubler and choruses to the vibrato (F# to B),
 *          the flangers and phasers (C to E); up an octave the high phaser (F), then the same types drifting. The key
 *          is the tape's FX timing (sequencer keys 2/3 of track 10, lit by the OS), saved with the pattern: a fresh
 *          pattern holds 5 (A#), the chorale
 *   play mode, the tape's note style (hold track + blue dial, params[17] in thirds, as the dial's LED: nothing else
 *          reads it on the tape):
 *          retrig  the key stays until the next one; every note restarts the sweep at its bottom
 *          mono    the key stays until the next one; the sweep runs free (the preset)
 *          gate    the type plays while a note lasts (key held, or the step's note length), restarting the sweep;
 *                  between notes the tracks pass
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
 * A sweep that restarts glides there over 8 blocks (11.6 ms) while the type sounds, and jumps at once
 * while it rests at its dry signal. The upper octave's sweeps drift: a sine with a slower one on top. The flanger
 * with P1 slow (about 23) and P2 near 255 is the jet flanger.
 *
 * Integers only, no division, 80-byte state, 16 KB in mem.
 *
 * CPU (`opz cycles`, measured on version 7's code; cycles per sample steady / with feedback, then the worst block: a
 * fade, the gain or the level moving the mix): off 17; chorus and vibrato 80, worst 88; doubler and wide chorus 131,
 * worst 131; ensemble and chorale 162, worst 181; flangers 78 / 124, worst 132; through-zero 90 / 128, worst 148;
 * phaser 2 92 / 144, worst 154; phaser 4 and the high phaser 150 / 181, worst 181. Drifting, 2-3 more: the drifting
 * ensemble's worst block 184, the drifting phaser 4's 185 (key 23, the knobs moving), the highest. Retrig and gate
 * about the same. The 3-voice types and the 4-stage phasers pass the effect target of 150 (tight), the worst block
 * (185) stays below the 200 limit. Phaser 4's steady cost rose 128 -> 150 in version 6 (GCC's registers): the variant
 * that keeps every block lowest. Pool traffic at key 23: 1,408 accesses to 18 distinct 32-byte lines (0.6 KB) a block.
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
#define GLIDE_LOG2  3                   /* a restart glides over 2^3 blocks (11.6 ms) */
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

enum { T_OFF, T_FLANGER, T_THROUGH_ZERO, T_CHORUS, T_VIBRATO, T_PHASER };
enum { M_RETRIG, M_MONO, M_GATE };           /* the play modes: byte 17 in thirds */
enum { SH_SINE, SH_TRIANGLE, SH_DRIFT };     /* the keys table's shape column */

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
    uint32_t lfo2;                      /* drift: its slower companion's phase, never reset */
    fract32 duck;                       /* the ducker set last block: the OS applies it to this one */
    fract32 gain;                       /* the output gain, ramped */
    uint32_t te_tape_step;              /* never written: TE's tape reads it after a switch (known-bugs.md, KB-8) */
    fract32 fade;                       /* the playing type against its dry signal: 0 .. 1 */
    int32_t d[3][2];                    /* the taps' delays at the last block's end (Q15 frames) */
    fract32 a[2];                       /* the phaser's coefficients at the last block's end */
    int32_t glide_rest;                 /* a glide: how far the sweep still has to go, and its step per block */
    int32_t glide_step;
    uint8_t key;                        /* the keys table's row playing */
    uint8_t warm;                       /* blocks left before the line holds only this plug's audio */
    uint8_t swept;                      /* d / a hold the playing row's last block end */
    uint8_t started;
    uint8_t glide;                      /* blocks left of a glide */
    uint8_t trig;                       /* a note since the last block (retrig and gate restart the sweep) */
    uint8_t held, note, stale;          /* gate: a note sounds, which one, and whether its first release is stale */
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");
#if defined(__bfin__)
_Static_assert(__builtin_offsetof(State, te_tape_step) == 0x18, "TE's tape reads the state word at 0x18");
#endif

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

/* After the loops that store to the pool (the lines and the phaser's states, in external memory) and before returning
 * to the OS: CSYNC. A BF707 core can hang when an interrupt returns into a hardware loop storing to external memory, a
 * CSYNC after it cures that, a NOP doesn't (dev/docs/engines.md rule 12). The same bits. */
static inline void drain(void)
{
#if defined(__bfin__)
    __asm__ volatile("CSYNC;" ::: "memory");
#endif
}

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

/* The sweep at phase ph (Q31, -1 .. 1): a sine, a triangle, or drift: 5/8 of the sine plus w, 3/8 of a slower
 * companion sine (companion() of lfo2, which runs free at ~0.618 x: the wobble's speed never exceeds the sine's). */
static inline __attribute__((always_inline)) fract32 sweep_at(uint32_t ph, int shape, fract32 w)
{
    if (shape == SH_TRIANGLE) return opz_tri(ph);
    fract32 v = opz_sine(ph);
    return shape == SH_DRIFT ? (v >> 1) + (v >> 3) + w : v;
}

static fract32 companion(uint32_t ph2)
{
    fract32 v = opz_sine(ph2);
    return (v >> 2) + (v >> 3);
}

/* The phaser's first-order allpass coefficient for a corner at w = pi f / fs (Q31): (t - 1) / (t + 1), t = tan w. */
static fract32 allpass_coef(fract32 w)
{
    fract32 t = opz_add_q31(w, opz_mul_q31(opz_mul_q31(opz_mul_q31(w, w), w), 0x2AAAAAAB));   /* w + w^3 / 3 */
    return -opz_mul_q31(OPZ_ONE - t, opz_recip_q31(0x40000000 + (t >> 1)));
}

static __attribute__((noinline)) fract32 phaser_coef(fract32 sweep, uint32_t low_w, int32_t span)
{
    fract32 u = (sweep >> 1) + 0x40000000;                             /* 0 .. 1 */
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

/* The playing row's block. The sweep runs from `lfo` to `lfo + span` (drift's companion from `lfo2` to
 * `lfo2 + span2`); its start comes from the last block's end (s->d, s->a) when it is the same row, so only the end
 * is computed. A fresh sweep (a new row, or after a jump at rest) holds the end over its first block: the type fades
 * in from its dry signal there, so nothing can be heard of it, and that block costs no more than the others. */
static void plan(Plan *p, State *s, int row, const uint32_t *params, uint32_t span, uint32_t span2, fract32 f0,
                 fract32 f1, fract32 g0, fract32 g1)
{
    int32_t type = clampi(opz_table(KEYS, row, TYPE), T_OFF, T_PHASER);
    int shape = clampi(opz_table(KEYS, row, SHAPE), SH_SINE, SH_DRIFT);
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
    /* drift's companion per channel at the block's end, the right one at -spread (the voices share it) */
    fract32 w1[2] = { 0, 0 };
    if (shape == SH_DRIFT && type != T_OFF)
        for (int c = 0; c < 2; c++) w1[c] = companion(s->lfo2 + span2 - (c ? spread : 0));
    if (type == T_PHASER) {
        p->stages = opz_table(KEYS, row, STAGES) > 2 ? 4 : 2;
        uint32_t low_w = (uint32_t)clampi(opz_table(KEYS, row, LOW), 20, 8000) * PI_FS;
        int32_t oct = clampi(opz_table(KEYS, row, SPAN), 0, 80) * 6554;   /* tenths of an octave -> Q16 */
        for (int c = 0; c < 2; c++) {
            uint32_t ph = s->lfo + (c ? spread : 0);
            fract32 a1 = phaser_coef(sweep_at(ph + span, shape, w1[c]), low_w, oct), a0 = fresh ? a1 : s->a[c];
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
                int32_t e = clampi(centre + opz_mul_q31(depth, sweep_at(ph + span, shape, w1[c])), MIN_DELAY, MAX_DELAY);
                int32_t b = fresh ? e : s->d[v][c];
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
 * (the stages, 2 or 4: the chain unrolled). */
static inline __attribute__((always_inline)) void phaser_channel(const Plan *p, int c, fract32 *z, const fract32 *in,
                                                                 fract32 *out, const int ramp, const int fb_on,
                                                                 const int ns)
{
    fract32 a = p->a[c], da = p->da[c];
    int32_t dry = p->dry, wet = p->wet, fb = p->fb, k = p->soft;
    in += c;
    out += c;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, in += 2, out += 2) {
        int32_t x = *in >> 16;
        fract32 cur = (fb_on ? feed(x, opz_clamp15(z[ns] >> 15), fb, k) : x) << 15;   /* Q31, half scale */
#pragma GCC unroll 4
        for (int j = 0; j < ns; j++) {
            fract32 y = opz_add_q31(mul_coef(a, opz_sub_q31(cur, z[j + 1])), z[j]);
            z[j] = cur;
            cur = y;
        }
        z[ns] = cur;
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
    else phaser_channel(p, c, z, in, out, ramp, fb_on, 2);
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

/* Where the sweep is this block, by the play mode: retrig and gate restart it at its bottom on each note, mono lets
 * it run. A jump the type would hear (f0 > 0) glides over 2^GLIDE_LOG2 blocks; one it can't (resting at its dry
 * signal) is taken at once. Once per block: compiled for size. */
#if defined(__bfin__)
__attribute__((optimize("Os")))
#endif
static __attribute__((noinline)) void sweep(State *s, int mode, fract32 f0)
{
    if (s->trig && mode != M_MONO) {
        s->glide_rest = (int32_t)(BOTTOM - s->lfo);
        s->glide_step = s->glide_rest >> GLIDE_LOG2;
        s->glide = 1 << GLIDE_LOG2;
    }
    s->trig = 0;
    if (s->glide) {                                          /* at rest (or the last block): the rest at once */
        int32_t d = !f0 || !--s->glide ? s->glide_rest : s->glide_step;
        s->lfo += (uint32_t)d;
        s->glide_rest -= d;
        if (!f0) s->glide = 0, s->swept = 0;
    }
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
 * the plug is selected, velocity 0 is a held note sent again: neither is a key, but both set the flag that lights the
 * timing's key (the sequencer's resets clear it), as TE's delay and fdnreverb do on every note. params may be NULL. */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)params;
    State *s = state;
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_HAS_FX_TIMING, OPZ_TRACK_TAPE), 1);
    if (note < 0 || note > 127 || !velocity) return;
    int k = note + 19;                                       /* (note - 53) mod 24 for 0..127 */
    while (k >= 24) k -= 24;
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
    int mode = (int)(((params[OPZ_P_NOTE_STYLE] >> 23) * 3) >> 8);   /* the byte (never smoothed), in thirds */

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

    sweep(s, mode, f0);
    uint32_t span = lfo_inc(params[OPZ_P_P1], clampi(opz_table(KEYS, s->key, RATE), 25, 400)) << 6;
    uint32_t span2 = (span >> 1) + (span >> 3) - (span >> 7);   /* drift's companion: ~0.617 x */
    if (!duck) {                                             /* the OS takes nothing of the marked tracks this block */
        write_lines(m, s->write, in);
        for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) out[i] = 0;
        s->swept = 0;
    } else {
        Plan p;
        plan(&p, s, s->key, params, span, span2, f0, f1, opz_mul_q31(duck, g), opz_mul_q31(duck, g1));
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
    s->lfo2 += span2;
    s->write = (s->write + OPZ_BLOCK_FRAMES) & LINE_MASK;
    drain();
}

OPZ_EXPORTS_FX();
