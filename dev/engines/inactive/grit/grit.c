/*
 * grit — distortion for the OP-Z's tape track: overdrive, fuzz, distortion, wavefolder, rectifier, tape saturation,
 * bitcrusher and downsampler on the tracks marked for tape, the type picked with the tape's keys (live, or from notes
 * on its 16-step sequencer).
 *
 *   P1     amount     the drive into the clippers (0 dB .. the key's drive), the crusher's bits (16 .. 2, 5.7 at 128)
 *                     or the downsampler's rate (44.1 kHz .. 690 Hz)
 *   P2     character  what each type shapes besides the amount, up to the key's char %: overdrive bias (even
 *                     harmonics), fuzz gate (open while the input is above up to -18 dBFS, 0.2 ms attack, 12 ms
 *                     release: the tails sputter and cut as notes fade), distortion tightness (a low cut before the
 *                     clipper, 20 Hz .. 700 Hz), fold symmetry, rectifier half to full wave (an octave up),
 *                     tape wear (its tone down 3.4 octaves), bitcrusher sample rate (44.1 kHz .. 1 kHz), downsampler
 *                     smoothing (its tone down 5 octaves)
 *   level  dry/wet    the tape ducker: 0 the marked tracks as without tape, 128 half and half, 255 only the distorted
 *                     signal
 *   pan    the return's left/right balance (opz_balance)
 *   keys   latch: a key picks a row of the "keys" table (type, drive, tone, char, mix, gain) and it stays until the
 *          next key; the first key (F) is off; velocity is ignored. The key is the tape's FX timing (sequencer keys
 *          2/3 of track 10), saved with the pattern: a fresh pattern holds 5 (A#), the overdrive
 *   filter, resonance, FX1/FX2 sends: the OS's, on the return
 *
 * Replacing, as gater and orbit (dev/docs/host.md "Tape track"): the engine sets ducker = level (ramped; 0 when off
 * or muted) and outputs fx(in) x e, with e the ducker it set one block earlier. The input goes through the drum/synth
 * bus's soft clip first, as the dry signal does. A key change fades the type into its dry signal (11.6 ms), switches,
 * and fades the new one in once the ducker has settled.
 *
 * Loudness: an automatic gain matches the shaper's RMS to the input's (both smoothed over ~90 ms, ~6 ms for 16 blocks
 * after a key change), times the key's gain %: sqrt(input / shaper), 1/64 .. 4, held below about -50 dBFS. The amount
 * changes the sound, not the level (within +-0.5 dB on a saw at every amount). The fuzz is measured before its gate
 * and every type before its tone, so those still shape the level as they should.
 *
 * Per channel: pre-gain and the shaper (one small loop per type) into a block buffer, then a 10 Hz DC blocker, the
 * fuzz's gate, the tone (one-pole low-pass), then dry x dry + wet x wet with the fade, mix, auto gain, ducker and
 * output gain folded into two coefficients stepped per sample, and a soft limit (unity to -6 dBFS). Q15 audio, Q31
 * filter states.
 *
 * CPU, measured on version 1's code (opz cycles): about 210 .. 290 cycles per sample by type, the fuzz and its gate
 * the most, 32 when off: over the effect budget (150, 200 at the worst), not yet optimised. State: 92 of the 200 bytes.
 *
 * Integers only, no division in the sample loop, no memory pool.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_shape.h"
#include "opz_tweak.h"

#define FADE_STEP   0x10000000          /* a key change: 1/8 per block out, then in (11.6 ms each way) */
#define DUCK_STEP   0x05D1745D          /* the ducker moves 1/22 per block at most: a full swing in 32 ms */
#define DEFAULT_KEY 5                   /* a fresh pattern's FX timing (the third black key) */
#define Q30_ONE     0x40000000
#define PCT         0x0147AE14          /* 1 / 100 in Q31 */
#define PCT_Q30     10737418            /* 1 / 100 in Q30 */
#define DB_OCT      10885               /* 1 dB in octaves, Q16 (1 / 6.0206) */
#define DC_COEF     3057600             /* the DC blocker's one-pole: 10 Hz */
#define LP_7K       0x50CB5C5A          /* the one-pole's coefficient at 7 kHz (1 - e^-w, w = 0.997) */
#define LP_SLOPE    63224               /* its rise per Hz up to 16 kHz (0.897 there), Q31 */
#define AGC_FLOOR   2700                /* below about -50 dBFS the auto gain holds */
#define AGC_MIN     256                 /* 1/64, Q14 */
#define AGC_MAX     65535               /* 4, Q14 */
#define AGC_FAST    16                  /* blocks of fast matching after a key change */
#define FUZZ_NEG    (-19661)            /* the fuzz's lower rail: -0.6 */
#define TAPE_BIAS   1638                /* tape's fixed bias: 0.05 */

enum { T_OFF, T_OVERDRIVE, T_FUZZ, T_DISTORTION, T_FOLD, T_RECTIFY, T_TAPE, T_BITCRUSH, T_DOWNSAMPLE };

/* One channel's memory. */
typedef struct Chan {
    fract32 lp;                         /* the tone */
    fract32 dc;                         /* the DC blocker's low-pass */
    fract32 pre;                        /* distortion: the tightness low cut's low-pass; rectifier: its DC */
    int32_t env, gate;                  /* fuzz: the input's envelope and the gate, Q15 */
    int32_t hold;                       /* the crushers' held sample, Q15 */
    uint32_t acc;                       /* their hold phase, Q16 */
} Chan;

typedef struct State {
    Chan ch[2];
    fract32 duck;                       /* the ducker set last block: the OS applies it to this one */
    fract32 gain[2];                    /* balance x gain, ramped */
    fract32 fade;                       /* the playing type against its dry signal: 0 .. 1 */
    int32_t ex, ey;                     /* the input's and the shaper's energy per block, smoothed */
    int32_t agc, agt;                   /* the auto gain at the last block's end and its target, Q14 */
    uint8_t key;                        /* the keys table's row playing */
    uint8_t fast;                       /* blocks of fast matching left */
    uint8_t started;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");

/* The playing row's block. dry (Q30) and wet (Q28) hold the fade, the mix, the auto gain, the ducker and the output
 * gain, stepped per sample. */
typedef struct Plan {
    int32_t type;
    int32_t g8;                         /* pre-gain, Q8 */
    int32_t bias, bias_out;             /* overdrive/tape: the bias and what it gives at rest; fold: a phase */
    int32_t thr;                        /* fuzz: the gate's threshold, Q15 */
    int32_t blend;                      /* rectifier: half (0) .. full (32767) wave */
    int32_t qs, qr;                     /* bitcrusher: 2^(15 - e) (Q0) and 2^e (Q8), e the bits taken away */
    uint32_t inc;                       /* the crushers' hold rate, Q16 (65536 = every sample) */
    fract32 tone, pre;                  /* the tone's and the low cut's one-pole coefficients */
    int32_t dry[2], ddry[2], wet[2], dwet[2];
} Plan;

static const ModuleCallbackInterface *s_cb;

static int32_t clampi(int32_t x, int32_t lo, int32_t hi) { return x < lo ? lo : x > hi ? hi : x; }

/* The drum/synth bus's soft clip, x + (x - x^3) / 2, in Q15 (host.md "The instrument track after the engine"). */
static inline int32_t bus_shape15(int32_t x)
{
    int32_t x3 = opz_mul16(opz_mul16(x, x) >> 16, x) >> 16;
    return opz_clamp15(x + ((x - x3) >> 1));
}

/* The return's soft limit, from Q30 (+-2) to Q31: unity up to half scale, then v - (|v| - 1/2)^2 / 2, reaching full
 * scale at 1.5. */
static inline fract32 limit(fract32 v)
{
    fract32 a = opz_abs_q31(v) - 0x20000000;
    if (a > 0) {
        if (a >= Q30_ONE) return v < 0 ? -OPZ_ONE : OPZ_ONE;
        fract32 k = opz_mul_q31(a, a);
        v = v < 0 ? v + k : v - k;
    }
    return opz_shl_q31(v, 1);
}

/* A one-pole low-pass's coefficient for a cutoff in Hz: exact to 7 kHz, a line to 16 kHz, open from there. */
static fract32 lp_coef(int32_t hz)
{
    if (hz >= 16000) return OPZ_ONE;
    if (hz <= 7000) return opz_onepole_coef((uint32_t)(hz < 1 ? 1 : hz) * 97391u);
    return LP_7K + (hz - 7000) * LP_SLOPE;
}

/* octaves (Q16) x c (Q15 0..1), in Q16. */
static int32_t oct_c(int32_t octaves, int32_t c) { return opz_mul_q31(octaves, c << 16); }

/* hz x 2^(-octaves x c). */
static int32_t hz_down(int32_t hz, int32_t octaves, int32_t c)
{
    return (int32_t)opz_mul_u32_shr16((uint32_t)hz, opz_exp2_q16(-oct_c(octaves, c)));
}

static uint32_t isqrt(uint32_t v)
{
    uint32_t r = 0, b = 1u << 30;
    while (b > v) b >>= 2;
    while (b) {
        if (v >= r + b) {
            v -= r + b;
            r = (r >> 1) + b;
        } else {
            r >>= 1;
        }
        b >>= 2;
    }
    return r;
}

/* The fold of the fade f (0 dry .. 1 the type), the mix m (Q31; with the trim, Q30), the auto gain a (Q14) and the
 * output gain g: dry (Q30) and wet (Q28). */
static int32_t fold_dry(fract32 f, fract32 m, fract32 g)
{
    return opz_mul_q31(opz_sub_q31(OPZ_ONE, opz_mul_q31(f, m)) >> 1, g);
}

static int32_t fold_wet(fract32 f, fract32 m, int32_t a, fract32 g)
{
    return opz_mul_q31(opz_mul_q31(opz_mul_q31(f, m), g), a << 15);   /* m: mix x trim, Q30 */
}

/* The playing row's block: the type's parameters from P1 (amount) and P2 (character), and the coefficients. */
static void plan(Plan *p, int row, uint32_t p1, uint32_t p2, fract32 f0, fract32 f1, int32_t a0, int32_t a1,
                 const fract32 g0[2], const fract32 g1[2])
{
    int32_t type = clampi(opz_table(KEYS, row, TYPE), T_OFF, T_DOWNSAMPLE);
    int32_t amount = opz_param_u16(p1) >> 1;                                   /* Q15 0..1 */
    int32_t c = opz_mul16(opz_param_u16(p2) >> 1, clampi(opz_table(KEYS, row, CHAR), 0, 100) * 327) >> 16;
    int32_t drive = clampi(opz_table(KEYS, row, DRIVE), 0, 48) * DB_OCT;      /* octaves, Q16 */
    int32_t tone = clampi(opz_table(KEYS, row, TONE), 500, 16000);
    fract32 trim = clampi(opz_table(KEYS, row, GAIN), 0, 200) * PCT_Q30;
    fract32 mix = type == T_OFF ? 0 : clampi(opz_table(KEYS, row, MIX), 0, 100) * PCT;
    int crusher = type == T_BITCRUSH || type == T_DOWNSAMPLE;
    p->type = type;
    /* clippers: 0 dB .. drive with the amount; crushers: drive is a fixed pre-gain */
    p->g8 = (int32_t)(opz_exp2_q16(crusher ? drive : oct_c(drive, amount)) >> 8);
    p->bias = p->bias_out = p->thr = p->blend = 0;
    p->qs = 32768;
    p->qr = 256;
    p->inc = 65536;
    p->pre = 0;
    switch (type) {
    case T_OVERDRIVE:
        p->bias = c >> 1;                                                      /* up to 0.5 */
        p->bias_out = opz_soft15(p->bias);
        break;
    case T_TAPE:
        p->bias = TAPE_BIAS;
        p->bias_out = opz_soft15(TAPE_BIAS);
        tone = hz_down(tone, 222822, c);                                       /* wear: 3.4 octaves */
        break;
    case T_FUZZ:
        p->thr = opz_mul16(opz_mul16(c, c) >> 16, 3932) >> 16;               /* up to 0.12 (-18 dBFS) */
        break;
    case T_DISTORTION:
        p->pre = opz_onepole_coef((uint32_t)hz_down(700, 336384, 32767 - c) * 97391u);    /* 20 Hz .. 700 Hz */
        break;
    case T_FOLD:
        p->bias = c << 14;                                                     /* up to an eighth of a turn */
        break;
    case T_RECTIFY:
        p->blend = c;
        p->pre = opz_onepole_coef(20u * 97391u);
        break;
    case T_BITCRUSH: {
        /* bits 16 .. 2 (16 x 2^(-3 amount)), e = 16 - bits taken away; the rate from P2: 5.5 octaves down */
        int32_t bits = (int32_t)opz_mul_u32_shr16(16u << 16, opz_exp2_q16(-oct_c(3 << 16, amount)));
        int32_t e = clampi((16 << 16) - bits, 0, 14 << 16);
        p->qs = (int32_t)(opz_exp2_q16((15 << 16) - e) >> 16);
        p->qr = (int32_t)(opz_exp2_q16(e) >> 8);
        p->inc = opz_exp2_q16(-oct_c(360448, c));
        break;
    }
    case T_DOWNSAMPLE:
        p->inc = opz_exp2_q16(-oct_c(393216, amount));                         /* 6 octaves down */
        tone = hz_down(tone, 327680, c);                                       /* smoothing: 5 octaves */
        break;
    default:
        break;
    }
    p->tone = lp_coef(tone);
    for (int ch = 0; ch < 2; ch++) {
        int32_t d0 = fold_dry(f0, mix, g0[ch]), w0 = fold_wet(f0, opz_mul_q31(mix, trim), a0, g0[ch]);
        p->dry[ch] = d0;
        p->ddry[ch] = (fold_dry(f1, mix, g1[ch]) - d0) >> 6;
        p->wet[ch] = w0;
        p->dwet[ch] = (fold_wet(f1, opz_mul_q31(mix, trim), a1, g1[ch]) - w0) >> 6;
    }
}

/* One channel's shaper, inlined with a constant `type` into one small loop per type: the input (Q15, stride 2)
 * through the pre-gain and the type into y (Q15). */
static inline __attribute__((always_inline)) void shape(Chan *ch, const Plan *p, const int16_t *x0, int16_t *y,
                                                        const int type)
{
    fract32 pre = ch->pre;
    int32_t hold = ch->hold, g8 = p->g8;
    uint32_t acc = ch->acc;
    const fract32 *sine = s_cb->g_sine;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        int32_t x = x0[2 * i], v, out;
        if (type == T_RECTIFY) x = x > 0 ? x : opz_mul16(-x, p->blend) >> 16;   /* half .. full wave */
        if (type == T_DISTORTION || type == T_RECTIFY) {       /* the low cut (rectifier: its DC) before the gain */
            pre = opz_add_q31(pre, opz_mul_q31(p->pre, opz_sub_q31(x << 16, pre)));
            x = opz_clamp15(x - (pre >> 16));
        }
        v = (x * g8) >> 8;                                     /* up to 48 dB: Q15 past 1 */
        if (type == T_OVERDRIVE || type == T_TAPE) {
            out = (opz_soft15(v + p->bias) - p->bias_out) >> 1;   /* the bias shifts the rails: half scale */
        } else if (type == T_FUZZ) {
            out = v > 32767 ? 32767 : v < FUZZ_NEG ? FUZZ_NEG : v;
        } else if (type == T_DISTORTION) {
            out = opz_clamp15(v);
        } else if (type == T_FOLD) {
            out = sine[((uint32_t)v << 15) + (uint32_t)p->bias >> 19] >> 16;   /* sin(pi/2 v): past 1 it folds */
        } else if (type == T_RECTIFY) {
            out = opz_soft15(v);
        } else {                                               /* the crushers: sample and hold */
            acc += p->inc;
            if (acc >= 65536) {
                acc -= 65536;
                hold = opz_clamp15(v);
            }
            out = type == T_BITCRUSH ? opz_clamp15(((((hold * p->qs) + 16384) >> 15) * p->qr) >> 8) : hold;
        }
        y[i] = (int16_t)out;
    }
    ch->pre = pre;
    ch->hold = hold;
    ch->acc = acc;
}

/* One channel after the shaper: its DC blocker, the energies (e[0] the input's, e[1] the shaper's), the fuzz's gate
 * (`gated`, constant), the tone, and dry x x + wet x y into out through the soft limit. */
static inline __attribute__((always_inline)) void finish(Chan *ch, const Plan *p, int c, const int16_t *x0,
                                                         const int16_t *yb, fract32 *out, int32_t e[2],
                                                         const int gated)
{
    int32_t dry = p->dry[c], ddry = p->ddry[c], wet = p->wet[c], dwet = p->dwet[c];
    fract32 lp = ch->lp, dc = ch->dc, tone = p->tone;
    int32_t env = ch->env, gate = ch->gate, sx = 0, sy = 0;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        int32_t x = x0[2 * i], y = yb[i];
        dc = opz_add_q31(dc, opz_mul_q31(DC_COEF, opz_sub_q31(y << 16, dc)));
        y = opz_clamp15(opz_sub_q31(y << 16, dc) >> 16);       /* without its DC (bias, rectifier) */
        sx += (x * x) >> 9;
        sy += (y * y) >> 9;
        if (gated) {                                           /* the gate: open while the input is above thr */
            int32_t ax = x < 0 ? -x : x;
            env += (ax - env) >> (ax > env ? 3 : 9);
            gate += ((env >= p->thr ? 32767 : 0) - gate) >> 6;
            y = opz_mul16(y, gate) >> 16;
        }
        lp = opz_add_q31(lp, opz_mul_q31(tone, opz_sub_q31(y << 16, lp)));
        out[2 * i] = limit(opz_add_q31(opz_mul16(x, dry >> 16), opz_shl_q31(opz_mul16(lp >> 16, wet >> 16), 2)));
        dry += ddry;
        wet += dwet;
    }
    ch->lp = lp;
    ch->dc = dc;
    ch->env = env;
    ch->gate = gate;
    e[0] += sx;
    e[1] += sy;
}

static void run(State *s, const Plan *p, const int16_t *xb, fract32 *out, int32_t e[2])
{
    int16_t y[OPZ_BLOCK_FRAMES];
    for (int c = 0; c < 2; c++) {
        Chan *ch = &s->ch[c];
        const int16_t *x = xb + c;
        switch (p->type) {
        case T_OVERDRIVE: shape(ch, p, x, y, T_OVERDRIVE); break;
        case T_FUZZ: shape(ch, p, x, y, T_FUZZ); break;
        case T_DISTORTION: shape(ch, p, x, y, T_DISTORTION); break;
        case T_FOLD: shape(ch, p, x, y, T_FOLD); break;
        case T_RECTIFY: shape(ch, p, x, y, T_RECTIFY); break;
        case T_TAPE: shape(ch, p, x, y, T_TAPE); break;
        case T_BITCRUSH: shape(ch, p, x, y, T_BITCRUSH); break;
        case T_DOWNSAMPLE: shape(ch, p, x, y, T_DOWNSAMPLE); break;
        default:
            for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) y[i] = x[2 * i];
            break;
        }
        if (p->type == T_FUZZ) finish(ch, p, c, x, y, out + c, e, 1);
        else finish(ch, p, c, x, y, out + c, e, 0);
    }
}

/* The auto gain's next target from the smoothed energies: sqrt(input / shaper), Q14, held in silence. */
static void match(State *s, const int32_t e[2])
{
    int k = s->fast ? 2 : 6;
    s->ex += (e[0] - s->ex) >> k;
    s->ey += (e[1] - s->ey) >> k;
    if (s->fast) s->fast--;
    if (s->ex < AGC_FLOOR || s->ey < 1) return;
    uint32_t r = opz_mul_u32_shr16_sat((uint32_t)s->ex, opz_div_one_by((uint32_t)s->ey));   /* ex / ey, Q15 */
    if (r > 0x7FFFF) r = 0x7FFFF;                                                             /* below 16 */
    s->agt = clampi((int32_t)isqrt(r << 13), AGC_MIN, AGC_MAX);
}

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = 0;
    return 1;
}

/* When the tape switches to this plug (interrupts masked). */
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)mem; (void)scratch;
    opz_clear(state, sizeof(State));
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
    int playing = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_PLAYING, 0)) > 0;
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_TAPE_FREEZE, 0), !playing);   /* as TE's tape (Q-32) */
    if (!out) return;                                        /* master (in place): never offered, leave the mix */

    /* ---- the key: the tape's FX timing; a new one fades the playing type out, then in as the new one ---- */
    int32_t key = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_FX_TIMING, OPZ_TRACK_TAPE));
    if (key < 0 || key >= OPZ_TABLE_KEYS_ROWS) key = DEFAULT_KEY;
    if (!s->started) {
        s->key = (uint8_t)key;
        s->agc = s->agt = 1 << 14;
        s->fast = AGC_FAST;
        s->started = 1;
    }
    int pending = key != s->key;
    int32_t type = clampi(opz_table(KEYS, s->key, TYPE), T_OFF, T_DOWNSAMPLE);

    /* ---- level: the dry/wet mix, which is the ducker (0 when off or muted); the OS applies last block's ---- */
    fract32 duck = s->duck, target = gain > 0 && type != T_OFF ? opz_param_q31(params[OPZ_P_LEVEL]) : 0, next;
    if (duck < target) next = opz_sub_q31(target, duck) > DUCK_STEP ? duck + DUCK_STEP : target;
    else next = opz_sub_q31(duck, target) > DUCK_STEP ? duck - DUCK_STEP : target;
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_TAPE_DUCKER, 0), next);
    s->duck = next;

    /* ---- the fade: out to the dry signal for a new key; in once the ducker has (nearly) settled, as orbit ---- */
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

    /* ---- the block: the input through the bus shape, the type, then the auto gain for the next block ---- */
    int16_t xb[2 * OPZ_BLOCK_FRAMES];
    for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) xb[i] = (int16_t)bus_shape15(in[i] >> 16);
    if (!duck) {                                             /* the OS takes nothing of the marked tracks this block */
        for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) out[i] = 0;
    } else {
        Plan p;
        int32_t e[2] = { 0, 0 };
        plan(&p, s->key, params[OPZ_P_P1], params[OPZ_P_P2], f0, f1, s->agc, s->agt, g0, g1);
        run(s, &p, xb, out, e);
        s->agc = s->agt;
        match(s, e);
    }
    if (pending && !f1) {                                    /* faded out: the new key from rest */
        s->key = (uint8_t)key;
        opz_clear(s->ch, sizeof(s->ch));
        s->ex = s->ey = 0;
        s->agc = s->agt = 1 << 14;
        s->fast = AGC_FAST;
    }
    s->fade = f1;
}

OPZ_EXPORTS_FX();
