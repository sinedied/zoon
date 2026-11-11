/*
 * orbit — modulation for the OP-Z's tape track: flanger, through-zero flanger, chorus, ensemble, vibrato and phaser
 * on the tracks marked for tape, the type picked with the tape's keys (live, or from notes on its 16-step sequencer).
 *
 *   P1     rate      the sweep's speed, 0.05 Hz .. 10 Hz (exponential); each key's row scales it (rate %)
 *   P2     feedback  bipolar around the centre cue: negative (hollow) .. none (128) .. positive (resonant), up to the
 *                    key's feedback %
 *   level  dry/wet   the tape ducker: 0 the marked tracks as without tape, 255 only the modulated signal (each type
 *                    mixes its own dry part, as a flanger or a phaser must)
 *   pan    the return's left/right balance (opz_balance)
 *   keys   latch: a key picks a row of the "keys" table (type, delay, depth, voices, stages, spread, shape, rate, mix,
 *          feedback, gain) and it stays until the next key; the first key (F) is off. The key is the tape's FX timing
 *          (sequencer keys 2/3 of track 10), saved with the pattern: a fresh pattern holds 5 (A#), the stereo flanger
 *   filter, resonance, FX1/FX2 sends: the OS's, on the return
 *
 * Replacing, as gater (dev/docs/host.md "Tape track"): the OS scales every marked track's dry signal and sends by
 * 1 - ducker from the block after it is set. The engine sets ducker = level (ramped; 0 when off or muted) and outputs
 * fx(in) x e, with e the ducker it set one block earlier: the marked tracks sound in x (1 - e) + fx(in) x e. The input
 * goes through the drum/synth bus's soft clip first, as the dry signal does, so the level keeps the loudness.
 *
 * A key change fades the playing type into its own dry signal (11.6 ms), switches, and fades the new type in once
 * the ducker has settled: no click, and only one type renders at a time. The fade, the type's dry/wet mix, the ducker and the output gain fold
 * into two coefficients per channel (dry, wet), computed at the block's start and end and stepped per sample.
 *
 * The delay types share one stereo line (46 ms, int16) in mem, written by the playing type with its feedback; their
 * taps' delays (Q16 frames) come per block from the sweep at the block's start and end and step per sample. The
 * audio runs in Q15 with 16 x 16 multiplies (opz_shape.h); the phaser's first-order allpasses (one multiply each)
 * keep Q31 states at half scale, so low corners don't add rumble.
 *
 * Integers only, no division in the sample loop, 32-byte state, 8.4 KB in mem.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_shape.h"
#include "opz_tweak.h"

#define LINE        2048u               /* frames per channel: 46 ms */
#define LINE_MASK   (LINE - 1)
#define MIN_DELAY   (1 << 16)           /* the shortest tap: one frame, Q16 */
#define MAX_DELAY   ((int32_t)(LINE - 3) << 16)
#define STAGES      12                  /* the phaser's longest chain */
#define FADE_STEP   0x10000000          /* a key change: 1/8 per block out, then in (11.6 ms each way) */
#define DUCK_STEP   0x05D1745D          /* the ducker moves 1/22 per block at most: a full swing in 32 ms */
#define DEFAULT_KEY 5                   /* a fresh pattern's FX timing (the third black key) */
#define Q30_ONE     0x40000000
#define PCT         0x0147AE14          /* 1 / 100 in Q31 */
#define PCT_Q30     10737418            /* 1 / 100 in Q30 */
#define FRAMES_CMS  28901               /* frames per 0.01 ms, Q16 (0.441 x 65536) */
#define RATE_MIN    4870u               /* 0.05 Hz, Q32 per sample */
#define RATE_OCT    500948              /* log2(200) in Q16: P1 spans 0.05 .. 10 Hz */
#define PI_FS       152983              /* pi / 44100 in Q31, per Hz */
#define W_MAX       0x4CCCCCCD          /* the phaser's highest corner: w = 0.6 (8.4 kHz) */

enum { T_OFF, T_FLANGER, T_THROUGH_ZERO, T_CHORUS, T_VIBRATO, T_PHASER };

/* 1/sqrt(taps): the wet voices' gain, so more voices don't get louder. */
static const fract32 k_voice_gain[4] = { 0, 0x7FFFFFFF, 0x5A82799A, 0x49E69D16 };

/* The effect's buffer (memRequest): the delay line, the block's shaped input and the phaser's states. */
typedef struct Mem {
    int16_t line[2 * LINE];             /* interleaved stereo, Q15 */
    int16_t x[2 * OPZ_BLOCK_FRAMES];    /* the block's input through the bus shape, Q15 */
    fract32 ap[2][STAGES + 1];          /* per channel: each stage's last input, then the chain's last output */
} Mem;

typedef struct State {
    Mem *mem;
    uint32_t write;                     /* the line's write position, frames */
    uint32_t lfo;                       /* the sweep's phase */
    fract32 duck;                       /* the ducker set last block: the OS applies it to this one */
    fract32 gain[2];                    /* balance x gain, ramped */
    fract32 fade;                       /* the playing type against its dry signal: 0 .. 1 */
    uint8_t key;                        /* the keys table's row playing */
    uint8_t started;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");

/* The playing row's block: what the sample loops need. dry and wet (Q30) already hold the fade, the ducker, the
 * output gain and the type's mix; each steps linearly from the block's start to its end. */
typedef struct Plan {
    int32_t type, taps, stages, tz;     /* tz: the through-zero flanger's dry tap, frames */
    int32_t fb, dfb;                    /* feedback (Q31, signed) x the fade, and per sample */
    int32_t dry[2], ddry[2], wet[2], dwet[2];
    int32_t fx[2], dfx[2];              /* through-zero: the fade's dry part, on the undelayed input */
    int32_t d[3][2], dd[3][2];          /* each tap's delay (Q16 frames) at the block's start, and per sample */
    fract32 a[2], da[2];                /* the phaser's allpass coefficient at the block's start, and per sample */
} Plan;

static const ModuleCallbackInterface *s_cb;

static int32_t clampi(int32_t x, int32_t lo, int32_t hi) { return x < lo ? lo : x > hi ? hi : x; }

/* The drum/synth bus's soft clip, x + (x - x^3) / 2 (host.md "The instrument track after the engine"), in Q15: the
 * marked tracks' dry signal goes through it, the tape's return does not. */
static inline int32_t bus_shape15(int32_t x)
{
    int32_t x3 = opz_mul16(opz_mul16(x, x) >> 16, x) >> 16;
    return opz_clamp15(x + ((x - x3) >> 1));
}

/* x plus the feedback fb (Q15) x t, limited by u - k u^3 with k = |fb| / 4: nothing without feedback, and no jump
 * when P2 crosses the centre or a key fades. */
static inline int32_t feed(int32_t x, int32_t t, int32_t fb)
{
    int32_t u = opz_clamp15(x + (opz_mul16(fb, t) >> 16));
    int32_t u3 = opz_mul16(opz_mul16(u, u) >> 16, u) >> 16;
    return u - (opz_mul16(u3, opz_abs_q31(fb) >> 2) >> 16);
}

/* The return's soft limit, from Q30 (+-2) to Q31: unity up to half scale, then v - (|v| - 1/2)^2 / 2, reaching full
 * scale at 1.5. A phaser turns a step into a spike, feedback piles resonance up: they round off instead of clipping. */
static inline fract32 limit(fract32 v)
{
    fract32 a = opz_abs_q31(v) - 0x20000000;
    if (a > 0) {
        if (a >= Q30_ONE) return v < 0 ? -OPZ_ONE : OPZ_ONE;
        fract32 k = opz_mul_q31(a, a);                       /* (|v| - 1/2)^2 / 2, Q30 */
        v = v < 0 ? v + k : v - k;
    }
    return opz_shl_q31(v, 1);
}

/* One channel of the line (stride 2), `d` frames (Q16) behind `w`, linearly interpolated, Q15. */
static inline int32_t tap15(const int16_t *ln, uint32_t w, int32_t d)
{
    uint32_t p0 = (w - (uint32_t)(d >> 16)) & LINE_MASK, p1 = (p0 - 1) & LINE_MASK;
    int32_t f = (d & 0xFFFF) >> 1;
    return opz_add_q31(opz_mul16(ln[2 * p0], 32767 - f), opz_mul16(ln[2 * p1], f)) >> 16;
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

/* The fold of the fade f (0 dry .. 1 the type), the type's mix and the gain g: dry and wet, Q30. */
static int32_t fold_dry(fract32 f, int32_t dry, fract32 g)
{
    return opz_mul_q31(opz_add_q31((OPZ_ONE - f) >> 1, opz_mul_q31(f, dry)), g);
}

static int32_t fold_wet(fract32 f, int32_t wet, fract32 g) { return opz_mul_q31(opz_mul_q31(f, wet), g); }

/* The playing row's block: its type, feedback (P2, bipolar), the sweep from `lfo` to `lfo + span`, and the dry and wet
 * coefficients from the fade (f0 -> f1) and each channel's output gain (g0 -> g1). */
static void plan(Plan *p, int row, uint32_t lfo, uint32_t span, fract32 p2, fract32 f0, fract32 f1,
                 const fract32 g0[2], const fract32 g1[2])
{
    int32_t type = clampi(opz_table(KEYS, row, TYPE), T_OFF, T_PHASER);
    int tri = opz_table(KEYS, row, SHAPE) != 0;
    uint32_t spread = (uint32_t)clampi(opz_table(KEYS, row, SPREAD), 0, 180) * 11930465u;   /* degrees -> Q32 */
    int32_t mix = clampi(opz_table(KEYS, row, MIX), 0, 100);
    fract32 trim = clampi(opz_table(KEYS, row, GAIN), 0, 200) * PCT_Q30;
    int32_t taps = type == T_CHORUS || type == T_VIBRATO ? clampi(opz_table(KEYS, row, VOICES), 1, 3) : 1;
    fract32 fb = opz_mul_q31(p2, clampi(opz_table(KEYS, row, FEEDBACK), 0, 95) * PCT);
    p->type = type;
    p->taps = taps;
    p->fb = opz_mul_q31(fb, f0);                             /* the feedback fades with the type: the line */
    p->dfb = (opz_mul_q31(fb, f1) - p->fb) >> 6;             /* holds the plain input when keys switch */
    p->tz = type == T_THROUGH_ZERO ? clampi(clampi(opz_table(KEYS, row, DELAY), 1, 3000) * FRAMES_CMS >> 16, 1,
                                            (int32_t)LINE - 3) : 0;

    /* the type's own mix, Q30: off is its dry signal; the phaser's chain runs at half scale (wet x 2) */
    int32_t dry = type == T_OFF ? Q30_ONE : type == T_VIBRATO ? 0 : opz_mul_q31((100 - mix) * PCT, trim);
    int32_t wet = type == T_OFF ? 0 : opz_mul_q31(opz_mul_q31(type == T_VIBRATO ? OPZ_ONE : mix * PCT,
                                                              k_voice_gain[taps]), trim);
    if (type == T_PHASER) wet = opz_shl_q31(wet, 1);
    for (int c = 0; c < 2; c++) {
        /* through-zero's dry is a delayed tap: the fade's dry part stays on the undelayed input */
        int32_t d0 = p->tz ? fold_wet(f0, dry, g0[c]) : fold_dry(f0, dry, g0[c]), w0 = fold_wet(f0, wet, g0[c]);
        int32_t d1 = p->tz ? fold_wet(f1, dry, g1[c]) : fold_dry(f1, dry, g1[c]);
        int32_t x0 = p->tz ? fold_dry(f0, 0, g0[c]) : 0, x1 = p->tz ? fold_dry(f1, 0, g1[c]) : 0;
        p->dry[c] = d0;
        p->ddry[c] = (d1 - d0) >> 6;
        p->wet[c] = w0;
        p->dwet[c] = (fold_wet(f1, wet, g1[c]) - w0) >> 6;
        p->fx[c] = x0;
        p->dfx[c] = (x1 - x0) >> 6;
    }

    if (type == T_PHASER) {
        p->stages = clampi(opz_table(KEYS, row, STAGES), 1, STAGES);
        uint32_t low_w = (uint32_t)clampi(opz_table(KEYS, row, LOW), 20, 8000) * PI_FS;
        int32_t oct = clampi(opz_table(KEYS, row, SPAN), 0, 80) * 6554;   /* tenths of an octave -> Q16 */
        for (int c = 0; c < 2; c++) {
            uint32_t ph = lfo + (c ? spread : 0);
            fract32 a0 = phaser_coef(ph, tri, low_w, oct), a1 = phaser_coef(ph + span, tri, low_w, oct);
            p->a[c] = a0;
            p->da[c] = (a1 - a0) >> 6;
        }
    } else if (type != T_OFF) {
        int32_t centre = clampi(opz_table(KEYS, row, DELAY), 1, 3000) * FRAMES_CMS;
        int32_t depth = clampi(opz_table(KEYS, row, DEPTH), 0, 1500) * FRAMES_CMS;
        uint32_t voice = taps == 2 ? 0x80000000u : taps == 3 ? 0x55555555u : 0;
        for (int v = 0; v < taps; v++)
            for (int c = 0; c < 2; c++) {
                uint32_t ph = lfo + (uint32_t)v * voice + (c ? spread : 0);
                int32_t d0 = clampi(centre + opz_mul_q31(depth, lfo_at(ph, tri)), MIN_DELAY, MAX_DELAY);
                int32_t d1 = clampi(centre + opz_mul_q31(depth, lfo_at(ph + span, tri)), MIN_DELAY, MAX_DELAY);
                p->d[v][c] = d0;
                p->dd[v][c] = (d1 - d0) >> 6;
            }
    }
}

/* The delay types, one channel: dry x (or through-zero's fixed tap) + the taps x wet, the line written with x plus the
 * first tap's feedback. Inlined with constant `taps` and `tz` into one loop per variant. */
static inline __attribute__((always_inline)) void delay_channel(const Plan *p, int c, int16_t *line, uint32_t w,
                                                                const int16_t *x, fract32 *out, const int taps,
                                                                const int tz)
{
    int16_t *ln = line + c;
    int32_t dry = p->dry[c], ddry = p->ddry[c], wet = p->wet[c], dwet = p->dwet[c], fb = p->fb, dfb = p->dfb;
    int32_t fx = tz ? p->fx[c] : 0, dfx = tz ? p->dfx[c] : 0;
    int32_t d0 = p->d[0][c], dd0 = p->dd[0][c];
    int32_t d1 = taps > 1 ? p->d[1][c] : 0, dd1 = taps > 1 ? p->dd[1][c] : 0;
    int32_t d2 = taps > 2 ? p->d[2][c] : 0, dd2 = taps > 2 ? p->dd[2][c] : 0;
    uint32_t back = (uint32_t)p->tz;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        int32_t xv = x[2 * i + c];
        int32_t t0 = tap15(ln, w, d0), wh = wet >> 16;
        fract32 acc = opz_mul16(t0, wh);
        if (taps > 1) acc = opz_add_q31(acc, opz_mul16(tap15(ln, w, d1), wh));
        if (taps > 2) acc = opz_add_q31(acc, opz_mul16(tap15(ln, w, d2), wh));
        int32_t dv = tz ? ln[2 * ((w - back) & LINE_MASK)] : xv;
        if (tz) acc = opz_add_q31(acc, opz_mul16(xv, fx >> 16));
        out[2 * i + c] = limit(opz_add_q31(acc, opz_mul16(dv, dry >> 16)));
        ln[2 * w] = (int16_t)feed(xv, t0, fb >> 16);
        fb += dfb;
        fx += dfx;
        d0 += dd0;
        d1 += dd1;
        d2 += dd2;
        dry += ddry;
        wet += dwet;
        w = (w + 1) & LINE_MASK;
    }
}

static void run_delay(const Plan *p, int16_t *line, uint32_t write, const int16_t *x, fract32 *out)
{
    for (int c = 0; c < 2; c++) {
        if (p->tz) delay_channel(p, c, line, write, x, out, 1, 1);
        else if (p->taps == 1) delay_channel(p, c, line, write, x, out, 1, 0);
        else if (p->taps == 2) delay_channel(p, c, line, write, x, out, 2, 0);
        else delay_channel(p, c, line, write, x, out, 3, 0);
    }
}

/* The phaser, one channel at a time: x plus the fed-back output, at half scale through the allpass chain
 * (y = a (x - y1) + x1, one multiply per stage), then dry x x + wet x chain. */
static void run_phaser(const Plan *p, Mem *m, fract32 *out)
{
    int stages = p->stages;
    for (int c = 0; c < 2; c++) {
        fract32 *z = m->ap[c];
        fract32 a = p->a[c], da = p->da[c];
        int32_t dry = p->dry[c], ddry = p->ddry[c], wet = p->wet[c], dwet = p->dwet[c], fb = p->fb;
        const int16_t *x = m->x + c;
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
            int32_t xv = x[2 * i];
            int32_t last = opz_clamp15(z[stages] >> 15);     /* the chain's last output, Q15 at full scale */
            fract32 cur = feed(xv, last, fb >> 16) << 15;    /* Q31 at half scale */
            for (int k = 0; k < stages; k++) {
                fract32 y = opz_add_q31(opz_mul_q31(a, opz_sub_q31(cur, z[k + 1])), z[k]);
                z[k] = cur;
                cur = y;
            }
            z[stages] = cur;
            out[2 * i + c] = limit(opz_add_q31(opz_mul16(xv, dry >> 16), opz_mul16(cur >> 16, wet >> 16)));
            a += da;
            dry += ddry;
            wet += dwet;
            fb += p->dfb;
        }
    }
}

/* Off: the dry signal x dry, and the line written with it. */
static void run_dry(const Plan *p, int16_t *x, fract32 *out)
{
    for (int c = 0; c < 2; c++) {
        int32_t dry = p->dry[c], ddry = p->ddry[c];
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, dry += ddry) out[2 * i + c] = limit(opz_mul16(x[2 * i + c], dry >> 16));
    }
}

/* The line written with the block's input, for the types that don't write it themselves. */
static void write_line(Mem *m, uint32_t write)
{
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, write = (write + 1) & LINE_MASK) {
        m->line[2 * write] = m->x[2 * i];
        m->line[2 * write + 1] = m->x[2 * i + 1];
    }
}

/* P1 as the sweep's phase increment per sample, times the row's rate %. */
static uint32_t lfo_inc(uint32_t p1, int32_t pct)
{
    uint32_t inc = opz_mul_u32_shr16(RATE_MIN, opz_exp2_q16(opz_mul_q31(opz_param_q31(p1), RATE_OCT)));
    return (uint32_t)opz_mul_q31((fract32)(inc * (uint32_t)pct), PCT);
}

/* Once at boot: the line and the phaser's states (8.4 KB: every track's pool holds it). */
uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = sizeof(Mem);
    return 1;
}

/* When the tape switches to this plug (interrupts masked): the state only; mem is cleared by the first block. */
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->mem = (Mem *)mem;
}

/* A key on the tape track (live, or a step of its sequence): it becomes the tape's FX timing, which renderFX reads
 * every block and the pattern keeps. 255 follows init when the plug is selected, velocity 0 is a held note sent
 * again: neither is a key. params may be NULL. */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)state; (void)params;
    if (note < 0 || note > 127 || !velocity) return;
    int k = note + 19;                                       /* (note - 53) mod 24 for 0..127 */
    while (k >= 24) k -= 24;
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_HAS_FX_TIMING, OPZ_TRACK_TAPE), 1);
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_FX_TIMING, OPZ_TRACK_TAPE), k);
}

/* The key latches: a note's end changes nothing. */
void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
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
    if (!s->started) {                                       /* the first block: mem still holds the last plug's bytes */
        opz_clear(m, sizeof(Mem));
        s->key = (uint8_t)key;
        s->started = 1;
    }
    int pending = key != s->key;
    int32_t type = clampi(opz_table(KEYS, s->key, TYPE), T_OFF, T_PHASER);

    /* ---- level: the dry/wet mix, which is the ducker (0 when off or muted); the OS applies last block's ---- */
    fract32 duck = s->duck, target = gain > 0 && type != T_OFF ? opz_param_q31(params[OPZ_P_LEVEL]) : 0, next;
    if (duck < target) next = opz_sub_q31(target, duck) > DUCK_STEP ? duck + DUCK_STEP : target;
    else next = opz_sub_q31(duck, target) > DUCK_STEP ? duck - DUCK_STEP : target;
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_TAPE_DUCKER, 0), next);
    s->duck = next;

    /* ---- the fade: out to the dry signal for a new key; in only once the ducker has (nearly) settled. The OS steps
     * the ducker per block: against the dry signal those steps cancel, against the effect they would tick. With
     * nothing ducked (off, muted, level 0) the type rests at its dry signal ---- */
    fract32 f0 = s->fade, f1 = f0;
    if (!next) f1 = 0;
    else if (pending) f1 = f0 > FADE_STEP ? f0 - FADE_STEP : 0;
    else if (opz_abs_q31(next - duck) <= DUCK_STEP >> 2) f1 = OPZ_ONE - f0 > FADE_STEP ? f0 + FADE_STEP : OPZ_ONE;

    /* ---- the output gains: TE's balance x gain, a quarter of the way per block, times the ducker ---- */
    fract32 bl, br, g0[2], g1[2];
    opz_balance(params[OPZ_P_PAN], &bl, &br);
    fract32 gl = s->gain[0], gr = s->gain[1];
    fract32 gl1 = gl + (opz_sub_q31(opz_mul_q31(gain, bl), gl) >> 2);   /* a quarter of the way: never saturates */
    fract32 gr1 = gr + (opz_sub_q31(opz_mul_q31(gain, br), gr) >> 2);
    g0[0] = opz_mul_q31(duck, gl);
    g0[1] = opz_mul_q31(duck, gr);
    g1[0] = opz_mul_q31(duck, gl1);
    g1[1] = opz_mul_q31(duck, gr1);
    s->gain[0] = gl1;
    s->gain[1] = gr1;

    /* ---- the sweep (P1 x the playing row's rate) and the block's input through the bus shape ---- */
    uint32_t span = lfo_inc(params[OPZ_P_P1], clampi(opz_table(KEYS, s->key, RATE), 25, 400)) << 6;
    for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) m->x[i] = (int16_t)bus_shape15(in[i] >> 16);

    if (!duck) {                                             /* the OS takes nothing of the marked tracks this block */
        write_line(m, s->write);
        for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) out[i] = 0;
    } else {
        Plan p;
        plan(&p, s->key, s->lfo, span, opz_param_bipolar(params[OPZ_P_P2]), f0, f1, g0, g1);
        if (p.type == T_PHASER) {
            write_line(m, s->write);
            run_phaser(&p, m, out);
        } else if (p.type == T_OFF) {
            write_line(m, s->write);
            run_dry(&p, m->x, out);
        } else {
            run_delay(&p, m->line, s->write, m->x, out);
        }
    }
    if (pending && !f1) {                                    /* faded out: the new key, the phaser from rest */
        s->key = (uint8_t)key;
        opz_clear(m->ap, sizeof(m->ap));
    }
    s->fade = f1;
    s->lfo += span;
    s->write = (s->write + OPZ_BLOCK_FRAMES) & LINE_MASK;
}

OPZ_EXPORTS_FX();
