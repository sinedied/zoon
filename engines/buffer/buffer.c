/*
 * buffer — a glitch multi-effect for the OP-Z's tape track, after dblue's Glitch: every key plays its own effect on
 * the tracks marked for tape (live, or a note on the tape's 16-step sequencer: its step and length), and P1/P2 mean
 * what that effect needs. With no effect the marked tracks pass untouched: the default, and the first key's.
 *
 *   play mode, the tape's note style (hold track + blue dial, params[17] >> 29, as TE's drum sampler reads it; nothing
 *          else reads it on the tape):
 *          gate    a key plays while its note lasts (the preset); echoes ring out after it
 *          retrig  a key latches its effect until the next note; every note restarts it (a new capture)
 *          mono    a key latches; a note asking for the effect playing carries it on, another switches
 *          loop    a key latches and restarts every N steps, N its note's length (1 to 64): on the sequencer's steps
 *                  while it plays, the tempo's while stopped; random draws again each cycle
 *          The latched key lives in the state: buffer starts with no effect (picked, restarted), the first key latches
 *          none, turning the dial to gate with no key held ends the effect.
 *
 *   keys   one row each in the "keys" table (type, chance, gain); key = (note - 53) mod 24. A white key and the black
 *          key to its right are twins; off first, random last:
 *            lower octave, the effects (colour the sound): echoes and modulation on F .. B, tone on C .. E
 *              F  off              F# comb           G  delay          G# reverse delay A  modulation   A# tremolo/pan
 *              B  gater            C  distortion     C# lofi           D  ring mod      D# freq shifter E  filter
 *            upper octave, the tape (cut it, from the recent audio): repeats, slices and speed on F .. B, grains after
 *              F  retrigger        F# roll           G  reverser       G# shuffler      A  tape stop    A# backspin
 *              B  scratch          C  stretcher      C# freeze         D  pitch shift   D# slow         E  random
 *   P1/P2  per effect (README.md). The tape cues P2's centre and never P1's: P1 runs one way (a length, a rate) or
 *          picks (the distortion's model, the gater's window); P2 plays the effect plain at its centre, a character to
 *          either side (a few run one way, useful at the centre)
 *   level  dry/wet: the tape ducker while an effect plays (0 the marked tracks as without tape, 255 only the effect;
 *          the delays, comb and modulation keep the signal in their effect: the delays' P2 ends take it out)
 *   pan    the return's left/right balance (opz_balance)
 *   filter, resonance, FX1/FX2 sends: the tape's own, on the effect only (nothing returns while no effect plays)
 *
 * Replacing (dev/docs/host.md "Tape track"): the OS scales the marked tracks' sends by 1 - ducker from the block after
 * it is set, and ramps their dry bus gain there from the ducker before. While no effect plays the ducker is 0 and the
 * output silent: the marked tracks pass as without tape. A note ramps the ducker to the level over 4 blocks while the
 * return carries the dry signal as shape(x) - shape((1 - e) x), shape the drum/synth bus's soft clip and (1 - e) the
 * bus's ramp: with the ducked dry signal through the bus it sums to the undisturbed one, whatever the ducker's step.
 * Then the return crossfades into the effect (two blocks, a smoothstep); a release crossfades back to the dry signal,
 * then ramps the ducker to 0. A new effect fades the playing one out first; the same key struck again restarts its
 * effect in place (a new capture, the heads crossfading). Echoes (delay, reverse delay, comb) ring out after the
 * release, the ducker up until their tail is below -54 dBFS for 16 blocks.
 *
 * Headroom: the effect y joins the ducked dry signal inside the bus's soft clip, shape((1 - e) x + e y) - shape((1 - e)
 * x): with the bus's own part the main mix is the dry/wet blend through one clip (clipped apart, then summed, the two
 * passed full scale by up to 4 dB). A limiter holds the effect to the peak of the tracks it replaces (over the last
 * seconds, + the margin tweak; -12 to -0.9 dBFS): the OS's master (its level: +5 dB at 128) clips what the passthrough
 * wouldn't. The effects that add to the signal (the echoes, modulation, filter, freq shifter) render at half scale, so
 * what they add reaches the clip whole instead of clipping inside, and their loops are soft-limited.
 *
 * Shared parts: a 5.9 s tape ring that always records the marked tracks (every tape effect reads it: two crossfading
 * heads for the slicer and varispeed effects, two windowed grains for the granular ones; it stops recording only while
 * an effect holds audio about to be overwritten); a 3 s echo line written while an echo effect plays (taps never read
 * what was written before it started); the sequencer clock (ticks: 24 per step) for every synced length; one output
 * stage. One effect renders per block.
 *
 * Cost first (the tape runs untimed inside the OS's block: dev/docs/cpu.md): a frame is both channels in a word, Q15,
 * worked as the Blackfin's 2 x 16 vectors (an interpolated tap in three instructions, the bus's soft clip in six); the
 * host build has the same arithmetic in C, so the simulator hears the device's bits. Integers only, no division in the
 * sample loop, nothing cleared, 196-byte state, 1.5 MB in mem. A block where nothing moves takes a lean path (the
 * delays walk their lines in pointer runs split at the wrap); the filter's loop is asm, the return's fades read a table.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_shape.h"
#include "opz_tweak.h"

#define BLOCK       OPZ_BLOCK_FRAMES
#define RING_BITS   18
#define RING        (1u << RING_BITS)       /* tape ring frames: 5.9 s */
#define RING_MASK   (RING - 1u)
#define ECHO        (1u << 17)              /* echo line frames: 3 s */
#define ECHO_MASK   (ECHO - 1u)
#define FRAC        14                      /* head positions: frames << 14, wrapping with the ring */
#define UNITY       (1 << FRAC)             /* a head's rate 1.0 */
#define FRAC_MASK   (UNITY - 1)
#define XF_BITS     7
#define XF          (1 << XF_BITS)          /* de-click: a jumping head crossfades over 128 samples (2.9 ms) */
#define MARGIN      (4u * BLOCK)            /* ring frames kept clear of the write head */
#define DUCK_FAST   0x20000000              /* the ducker's step per block while the return is the dry signal */
#define DUCK_SLOW   0x05D1745D              /* 1/22 per block otherwise (level moves, mute): orbit's */
#define FADE_STEP   0x40000000              /* dry <-> effect in two blocks (2.9 ms, a smoothstep) */
#define LIM_CEIL    29491                   /* the limiter: the effect at full level never above -0.9 dBFS (Q15), */
#define LIM_FLOOR   8231                    /* nor held under -12 dBFS by the input's peak (no clip that low) */
#define LIM_REL     6                       /* its release: 1/64 of the reduction per block (~90 ms) */
#define REF_WIN     2048                    /* the input's peak: windows of 3 s (blocks) */
#define REF_QUIET   65                      /* below -54 dBFS (Q15) the input counts as silent */
#define TICK_Q8_K   7056000                 /* samples per tick at 1 BPM, Q8: 44100 * 60 / 96 * 256 */
#define Q15         32767
#define PCT_Q30     10737418                /* 1 / 100 in Q30 */
#define ROLL_MIN    (3u * XF)               /* the roll's shortest repeat */
#define EDGE        44                      /* the gate's fastest edge (1 ms) */
#define HZ_INC      97391                   /* Q32 phase increment per Hz at 44.1 kHz */
#define RATE_OCT    500948                  /* log2(200) in Q16 */
#define STATIC_RES  0x30000000              /* the static filter's resonance: Q ~1 */
#define DB_OCT      10885                   /* octaves per dB, Q16 (65536 / 6.02) */
#define DRIVE_GLIDE 32768                   /* the drive's fastest move: half an octave per block */
#define PK_OPEN     66                      /* a block's peak at -54 dBFS (Q15): the auto gain holds below, the */
#define PK_CLOSE    33                      /* gate opens above; it closes below -60 dBFS */
#define AGC_SLOW    7                       /* the auto gain's window: 128 blocks (186 ms), 32 while a knob moves */
#define AGC_MIN     (-12 * 65536)           /* the auto gain's range, octaves Q16: -72 dB */
#define AGC_MAX     (3 << 16)               /* .. +18 dB */
#define NORM_OCT    33724                   /* log2(1 / 0.7), Q16 */
#define LVL_FLOOR   104                     /* that level never under -50 dBFS (Q15); */
#define LVL_REL     10                      /* its release 1/1024 a block (1.5 s), its attack at once */
#define TS_HP       29573                   /* overdrive: the Tube Screamer's 720 Hz split, as a high-pass's pole */
#define BM_LO       1851                    /* fuzz: the Big Muff's tone stack at noon, a low-pass at 408 Hz (Q15) */
#define BM_HI       7610                    /* and a high-pass at 1.85 kHz */
#define KW_LP       18832                   /* the loudness weighting (every 4th frame): a 1.5 kHz low-pass, Q15, */
#define KW_GAIN     19169                   /* the shelf +4 dB above it (0.585 of the high part), and */
#define KW_HP       (2720 << 16)            /* two high-passes at 38 Hz (every 16th frame, Q31 states): BS.1770's */
#define DC_R        32675                   /* the effect's DC blocker: its pole at 20 Hz (Q15) */
#define LOFI_FLOOR  33                      /* the crusher's level, never under -60 dBFS */
#define DXF_BITS    10
#define DXF         (1u << DXF_BITS)        /* a delay time change crossfades its taps over 1024 samples (23 ms) */
#define DRY_FULL    0x4000                  /* the delays' signal at full in their half-scale output */

/* A frame: both channels in a word, left in the low half, Q15 (the Blackfin's 2 x 16 vector registers). */
typedef int16_t v2 __attribute__((vector_size(4)));
typedef union { uint32_t w; v2 v; } V2W;
typedef int16_t lane16 __attribute__((may_alias));      /* a frame's lanes in place: left at 2 i, right at 2 i + 1 */

enum {
    T_NONE, T_RETRIGGER, T_ROLL, T_REVERSER, T_SHUFFLER, T_STRETCHER, T_FREEZE, T_TAPESTOP, T_BACKSPIN, T_SCRATCH,
    T_PITCH, T_MODULATION, T_DELAY, T_REVDELAY, T_COMB, T_GATER, T_TREMOLO, T_DISTORTION, T_LOFI, T_RINGMOD,
    T_FSHIFT, T_FILTER, T_RANDOM, T_SLOW, T_COUNT
};
enum { M_IDLE, M_ON, M_TAIL, M_OFF };       /* no effect; a note's; ringing out after it; fading to the dry signal */
enum { PM_RETRIG, PM_MONO, PM_GATE, PM_LOOP };   /* the play modes: the tape's note style, params[17] >> 29 */
enum { Z_OVER, Z_DIST, Z_FUZZ, Z_FOLD };    /* the distortion's models, by P1's quarters */

/* P1 zones, in ticks (24 per step: 6 = 1/64, 384 = a bar). */
static const uint16_t k_retrig[] = { 6, 8, 12, 16, 24, 32, 48, 64, 96, 144, 192, 288, 384 };
static const uint16_t k_roll[] = { 12, 16, 24, 32, 48, 64, 96, 144, 192 };
static const uint16_t k_reverse[] = { 12, 24, 36, 48, 72, 96, 144, 192, 288, 384 };
static const uint16_t k_shuffle[] = { 6, 8, 12, 16, 24, 32, 48, 64, 96 };
static const uint16_t k_stop[] = { 12, 24, 48, 96, 192, 384, 768 };
static const uint16_t k_spin[] = { 24, 48, 96, 192, 384 };
static const uint16_t k_slow[] = { 0, 24, 48, 96, 192, 384, 768 };   /* 0: at once */
static const uint16_t k_scratch[] = { 192, 144, 96, 72, 48, 36, 24, 16, 12 };
static const uint16_t k_delay[] = { 12, 16, 24, 36, 48, 72, 96, 144, 192, 288, 384 };
static const uint16_t k_revdelay[] = { 24, 36, 48, 72, 96, 144, 192 };
static const uint16_t k_trem[] = { 384, 192, 96, 64, 48, 32, 24, 16, 12 };
static const uint16_t k_sweep[] = { 0, 24, 48, 96, 192, 384, 768, 1536 };   /* 0: static, P2 sets it */
/* The stretcher's speeds, Q14: 1/2 .. 1/16. */
static const uint16_t k_stretch[] = { 8192, 5461, 4096, 2731, 2048, 1365, 1024 };
/* The frequency shifter's two allpass chains (Niemitalo's 90-degree pair): a^2 in Q15, chain 1 low, chain 2 high. */
static const uint32_t k_hil[4] = { 0x14b53d5du, 0x5dd47028u, 0x79017d01u, 0x7ecc7faeu };

/* distortion: a ProCo RAT's gain stage (ph3's), its LM308 as one two-pole filter of the gain G (up to 45 dB, a boost
 * before it above): a treble shelf at low gain, past 25 dB a resonant hump moving down as the gain rises (2 kHz at
 * 24 dB, 400 Hz at 45). A Chamberlin state-variable filter, G (lp + s): lp += A s, hp = v - lp - B s, s += C hp; A, B
 * and C / 16 (Q15) every eighth of an octave of G to 1 octave, then every half octave to 7.5 octaves. */
#define RAT_ROWS    22
static const uint16_t k_rat[RAT_ROWS * 3] = {
    7092, 32767, 2880, 3568, 18931, 5756, 2451, 12935, 8431, 1904, 9990, 10925, 1581, 8239, 13261,
    1367, 7076, 15457, 1217, 6245, 17534, 1105, 5619, 19513, 1019, 5129, 21413, 814, 3858, 28739,
    717, 3369, 21670, 661, 3123, 15376, 627, 2989, 10895, 605, 2926, 7715, 590, 2917, 5460,
    580, 2956, 3863, 573, 3045, 2733, 568, 3195, 1933, 565, 3423, 1367, 563, 3758, 967,
    561, 4239, 684, 560, 4911, 486 };

#define ZONE(tab, b) ((uint32_t)(tab)[((uint32_t)(b) * (uint32_t)(sizeof(tab) / sizeof((tab)[0]))) >> 8])

/* The effect's buffer (memRequest, the OP-Z's external memory): the tape ring and the echo line, a frame per word
 * (left in the low half, right in the high half, Q15). */
typedef struct Mem {
    uint32_t ring[RING];
    uint32_t echo[ECHO];
    uint16_t ref[2];                    /* the input's peak (Q15) in this window and the last: the limiter's reference */
    uint16_t refn;                      /* blocks into this window */
    fract32 duck0;                      /* the ducker set two blocks ago: the OS's bus gain ramps from it this block */
} Mem;

/* Two playheads on the ring: 0 plays, 1 (the one 0 jumped from) fades out over XF samples. */
typedef struct Heads {
    uint32_t pos[2];
    int32_t rate[2];                    /* Q14, signed */
    int32_t drate;                      /* head 0's rate change per sample */
    int32_t xf;                         /* crossfade samples left */
} Heads;

typedef struct Grain {
    uint32_t pos;
    int32_t rate;
    uint32_t ph, inc;                   /* the window's phase, a whole turn per grain */
    int32_t left;                       /* samples to the grain's end */
    int32_t amp;                        /* Q15 */
} Grain;

typedef union Fx {
    struct { Heads h; uint32_t start, start_frame, len, at, k, span, inv, seed; uint8_t wrap; } sl;
    struct { Heads h; uint32_t start, start_frame, phase; int32_t amp; } vs;
    struct { Grain g[2]; uint32_t src, start_frame, seed; } gr;
    struct {
        Grain g[2];
        int32_t d[2];                   /* delay: the time and, while xf runs, the one it crossfades from (frames) */
        uint32_t lp, lfo;
        int32_t send, fb;               /* the send (Q15) and the feedback the last block ended at (Q31) */
        uint32_t quiet, span, xf;
        int32_t pp;                     /* delay, reverse delay: how far into ping-pong (Q15), gliding per sample */
        int32_t dq;                     /* delay, reverse delay: the signal's gain last block (Q15, half scale out) */
        uint8_t alt;                    /* modulation: the flanger playing (else the chorus) */
    } ec;
    struct {
        fract32 env[2];                 /* per side, Q31 */
        uint32_t sp, ka, kr;            /* the position in the step; the edges' lengths (samples) */
        fract32 up, down;               /* the edges' steps per sample for ka, kr */
        uint16_t k, kend;               /* the step from the note's start; where the note ends (GT_HELD while held) */
        uint8_t zone, done;             /* P1's window playing; the window over (gate mode: the effect ends) */
    } gt;
    struct { uint32_t phase; fract32 g[2]; } tr;
    struct {
        fract32 m1[2], m2[2];           /* the RAT's filter per channel (lp, s, Q31); the overdrive's high-pass */
        uint32_t lo, lh;                /* the fuzz's tone stack (v2) */
        uint32_t tone, kx, ky;          /* the darkening; the loudness weighting's low-passes, input and effect (v2) */
        fract32 hx[2][2], hy[2][2];     /* its high-passes' low-passes, per stage and channel, input and effect */
        uint32_t dch, dcx;              /* the effect's DC blocker: its output (half scale) and last input (v2) */
        int32_t env;                    /* the input's level, Q15 */
        int32_t ex, ey;                 /* the input's (scaled to its level) and the effect's weighted energy */
        int32_t agc, gate, oct;         /* the auto gain and the drive (octaves, Q16), the gate (Q15) */
        uint8_t zone, n, open, odd;     /* the model playing, blocks since it started (to 255), the gate open,
                                         * the block measuring the effect (else the input) */
        int8_t rk;                      /* the RAT's whole octaves of drive last block (its filter's scale) */
    } ds;
    struct { uint32_t acc, hold, lp[2]; int32_t env; } lf;   /* lp: the smoothed side's two poles */
    struct {
        uint32_t phase;
        int32_t fb, g;
        uint32_t hil[4][4];             /* the freq shifter's sections (both chains): even x, y; odd x, y (in the state:
                                           the pool is external memory) */
        int32_t hil_d;                  /* chain 1's extra sample */
    } rm;
    struct { fract32 st[4]; fract32 u; int32_t in; uint8_t hp; } fl;   /* in: the input's scale last block (Q15) */
} Fx;

typedef struct State {
    Mem *mem;                           /* NULL off the tape track: silent */
    uint32_t wpos, filled;              /* the ring's write head (frames, free running) and how much it holds */
    uint32_t epos, efill;               /* the echo line's, and what the playing echo wrote */
    uint32_t need;                      /* the furthest back the playing effect will read, frames */
    uint32_t t;                         /* samples since the effect started */
    uint32_t since;                     /* samples since the note started */
    uint32_t tempo;                     /* the tempo (top 9 bits) and its samples per tick (Q8) */
    uint32_t rcount, rstep;             /* random: its notes so far (live, stopped: each its own), its draw's seed */
    fract32 duck, fade;                 /* the ducker set last block (the OS applies it now); dry -> effect */
    fract32 gain[2];                    /* balance x gain, ramped */
    Fx fx;
    uint8_t track, cur, want, mode, pending, rnd, rp1, rp2, started;
    uint8_t rknobs;                     /* the effect playing is random's draw: its P1/P2, to the end of its tail */
    uint8_t dip;                        /* the effect asks for the dry signal: it switches its mode once there */
    uint8_t key, note, held, stale;
    uint8_t pm;                         /* the play mode last block */
    uint8_t loopn, lsteps, last_step;   /* loop: the note's length in steps (0 until released), the steps since the
                                           cycle began, the sequencer's step last read */
    uint16_t lim;                       /* the limiter's gain reduction (Q15, 0: none) at the block's end */
    /* written by onNoteOn, taken by renderFX (which may run while onNoteOn is half done: `trigger` goes last) */
    uint8_t next_key, next_note, next_released, next_stale, next_cont, trigger;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");

/* What every effect needs this block. */
typedef struct Ctx {
    uint32_t wbase;                     /* the ring frame of in[0] */
    uint32_t tick_q8;                   /* samples per tick, Q8 */
    uint32_t avail;                     /* how far back the ring may be read, frames */
    int32_t p1b, p2b;                   /* P1, P2 as bytes (random: its own draw) */
    fract32 q1, q2, b2;                 /* the same as Q31 0..1, and P2 bipolar -1..1 */
    const v2 *x;                        /* the block's input */
    int dry;                            /* the return is the dry signal for the whole block: the effect unheard */
} Ctx;

static const ModuleCallbackInterface *s_cb;

static int32_t clampi(int32_t x, int32_t lo, int32_t hi) { return x < lo ? lo : x > hi ? hi : x; }
static int32_t absi(int32_t x) { return x < 0 ? -x : x; }
static uint32_t ticks(const Ctx *c, uint32_t n) { return (n * c->tick_q8) >> 8; }
static uint32_t live(const Ctx *c, uint32_t done) { return (c->wbase + done) << FRAC; }
static uint32_t inc_of(uint32_t samples) { return opz_div_one_by(samples) << 1; }   /* a turn in `samples` */

/* A sweep's progress u (Q31, 0..1, held at 1) moved on by n samples of a T-sample sweep: a new T changes its speed,
 * not where it is. */
static fract32 advance(fract32 u, uint32_t n, uint32_t T)
{
    if (T < BLOCK) return OPZ_ONE;
    fract32 du = (fract32)(n * opz_div_one_by(T));
    return OPZ_ONE - u > du ? u + du : OPZ_ONE;
}

static uint32_t hash32(uint32_t x)
{
    x ^= x >> 16;
    x *= 0x7feb352du;
    x ^= x >> 15;
    x *= 0x846ca68bu;
    return x ^ (x >> 16);
}

static int is_echo(int type) { return type == T_DELAY || type == T_REVDELAY || type == T_COMB; }

/* The effects whose y is half scale (feedback, resonance, a sum with the signal: headroom for what they add, so it
 * reaches the return's soft clip whole instead of clipping inside). */
static int half_scale(int type)
{
    return (type >= T_MODULATION && type <= T_COMB) || type == T_FILTER || type == T_FSHIFT;
}

static int type_of(int key) { return clampi(opz_table(KEYS, key < OPZ_TABLE_KEYS_ROWS ? key : 0, TYPE), 0, T_COUNT - 1); }

/* ---- samples ------------------------------------------------------------------------------------------------- */

static inline v2 V(uint32_t w) { V2W u; u.w = w; return u.v; }
static inline uint32_t W(v2 v) { V2W u; u.v = v; return u.w; }

#if defined(__bfin__)
static inline v2 vadd(v2 a, v2 b) { return __builtin_bfin_add_fr2x16(a, b); }            /* saturating */
static inline v2 vsub(v2 a, v2 b) { return __builtin_bfin_sub_fr2x16(a, b); }
static inline v2 vmul(v2 a, v2 b) { return __builtin_bfin_mult_fr2x16(a, b); }           /* Q15, truncated */
static inline v2 vmulr(v2 a, v2 b) { return __builtin_bfin_multr_fr2x16(a, b); }         /* Q15, rounded to even */
static inline v2 vshl(v2 a, int n) { return __builtin_bfin_shl_fr2x16(a, (short)n); }   /* saturating; < 0: >>> */
static inline v2 vabs(v2 a) { return __builtin_bfin_abs_fr2x16(a); }
static inline v2 vmin(v2 a, v2 b) { return __builtin_bfin_min_fr2x16(a, b); }
static inline v2 vmax(v2 a, v2 b) { return __builtin_bfin_max_fr2x16(a, b); }
static inline v2 vpair(int32_t l, int32_t r) { return __builtin_bfin_compose_2x16((short)r, (short)l); }
static inline int32_t vl(v2 a) { return __builtin_bfin_extract_lo(a); }
static inline int32_t vr(v2 a) { return __builtin_bfin_extract_hi(a); }
#else /* the same bits on the host */
static inline int32_t sat16(int32_t x) { return x > 32767 ? 32767 : x < -32768 ? -32768 : x; }
static inline int32_t mul1(int32_t a, int32_t b) { return a == -32768 && b == -32768 ? 32767 : (a * b) >> 15; }
static inline v2 vpair(int32_t l, int32_t r)
{
    v2 v;
    v[0] = (int16_t)l;
    v[1] = (int16_t)r;
    return v;
}
static inline int32_t vl(v2 a) { return a[0]; }
static inline int32_t vr(v2 a) { return a[1]; }
static inline v2 vadd(v2 a, v2 b) { return vpair(sat16(a[0] + b[0]), sat16(a[1] + b[1])); }
static inline v2 vsub(v2 a, v2 b) { return vpair(sat16(a[0] - b[0]), sat16(a[1] - b[1])); }
static inline v2 vmul(v2 a, v2 b) { return vpair(mul1(a[0], b[0]), mul1(a[1], b[1])); }
/* The Blackfin's default rounding: convergent (half to even) on the product's low 16 bits. */
static inline int32_t mulr1(int32_t a, int32_t b)
{
    int32_t p = a * b, q = p >> 15, r = p & 0x7fff;
    if (r > 0x4000 || (r == 0x4000 && (q & 1))) q++;
    return sat16(q);
}
static inline v2 vmulr(v2 a, v2 b) { return vpair(mulr1(a[0], b[0]), mulr1(a[1], b[1])); }
static inline v2 vshl(v2 a, int n)
{
    return n >= 0 ? vpair(sat16(a[0] * (1 << n)), sat16(a[1] * (1 << n))) : vpair(a[0] >> -n, a[1] >> -n);
}
static inline v2 vabs(v2 a) { return vpair(sat16(a[0] < 0 ? -a[0] : a[0]), sat16(a[1] < 0 ? -a[1] : a[1])); }
static inline v2 vmin(v2 a, v2 b) { return vpair(a[0] < b[0] ? a[0] : b[0], a[1] < b[1] ? a[1] : b[1]); }
static inline v2 vmax(v2 a, v2 b) { return vpair(a[0] > b[0] ? a[0] : b[0], a[1] > b[1] ? a[1] : b[1]); }
#endif

static inline v2 vsplat(int32_t x) { return vpair(x, x); }
static inline v2 vhalf(v2 a) { return vshl(a, -1); }

/* a + (b - a) g, g Q15, for any a and b: the halved difference never saturates. */
static inline v2 vmix(v2 a, v2 b, int32_t g) { return vadd(a, vshl(vmul(vsub(vhalf(b), vhalf(a)), vsplat(g)), 1)); }

/* The drum/synth bus's soft clip 1.5 x - 0.5 x^3, per lane (in this order nothing saturates on the way). */
static inline v2 vshape(v2 x) { return vadd(vsub(x, vhalf(vmul(vmul(x, x), x))), vhalf(x)); }

/* u - k u^3: a feedback loop's soft limit. */
static inline v2 vlimit(v2 u, v2 k) { return vsub(u, vmul(vmul(vmul(u, u), u), k)); }

/* Both channels of a buffer at a fractional position (frames << FRAC), linearly interpolated. */
static inline v2 tapv(const uint32_t *buf, uint32_t mask, uint32_t pos)
{
    uint32_t i = (pos >> FRAC) & mask;
    v2 a = V(buf[i]);
    return vadd(a, vmul(vsub(V(buf[(i + 1) & mask]), a), vsplat((int32_t)(pos & FRAC_MASK) << 1)));
}

static inline int32_t mul15(int32_t x, int32_t g) { return opz_mul16(x, g) >> 16; }

/* a + (b - a) f, f Q15 (|b - a| < 1). */
static inline int32_t lerp15(int32_t a, int32_t b, int32_t f) { return a + (opz_mul16((b - a) >> 1, f) >> 15); }

/* d x a's top half (a Q15 coefficient in a Q31 word): orbit's 32 x 16 multiply. */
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

/* d x a's low half (a positive Q15 coefficient), as mul_coef: two coefficients in a register (the RAT's A and B). */
static inline fract32 mul_lo(fract32 a, fract32 d)
{
#if defined(__bfin__)
    fract32 r;
    __asm__("A1 = %1.L * %2.L (M), A0 = %1.L * %2.H;\n\tA1 = A1 >>> 15;\n\t%0 = (A0 += A1);"
            : "=d"(r) : "d"(a), "d"(d) : "A0", "A1");
    return r;
#else
    return (fract32)(((int64_t)d * (int16_t)(a & 0xffff)) >> 15);
#endif
}

/* Both lanes of a x g's high half (Q15, truncated): vmul(a, vsplat(g >> 16)) in one instruction. */
static inline v2 vmul_h(v2 a, fract32 g)
{
#if defined(__bfin__)
    v2 r;
    __asm__("%0.H = %1.H * %2.H, %0.L = %1.L * %2.H (T);" : "=d"(r) : "d"(a), "d"(g));
    return r;
#else
    return vmul(a, vsplat(g >> 16));
#endif
}

/* A frame from two Q31 samples (PACK): hi's high half in the high lane, lo's in the low one. */
static inline uint32_t pack_hi(uint32_t hi, uint32_t lo)
{
#if defined(__bfin__)
    uint32_t r;
    __asm__("%0 = PACK(%1.H, %2.H);" : "=d"(r) : "d"(hi), "d"(lo));
    return r;
#else
    return (hi & 0xffff0000u) | (lo >> 16);
#endif
}

/* A zero the compiler can't see through, so it stays in a register across a loop (hi_only's). */
static inline uint32_t zero_reg(void)
{
    uint32_t z = 0;
#if defined(__bfin__)
    __asm__("%0 = 0;" : "=d"(z));
#endif
    return z;
}

/* x's high half, its low half cleared (PACK with z, a zero_reg()). */
static inline uint32_t hi_only(uint32_t x, uint32_t z)
{
#if defined(__bfin__)
    uint32_t r;
    __asm__("%0 = PACK(%1.H, %2.L);" : "=d"(r) : "d"(x), "d"(z));
    return r;
#else
    return (x & 0xffff0000u) | (z & 0xffffu);
#endif
}

/* x 2^n, saturating up, any n. */
static inline fract32 shl_s(fract32 x, int n) { return n >= 0 ? opz_shl_q31(x, n) : x >> (-n > 31 ? 31 : -n); }

/* The triangle window at phase ph, Q15. */
static inline int32_t tri(uint32_t ph) { return (int32_t)((ph ^ (uint32_t)((int32_t)ph >> 31)) >> 16); }

/* 2^(semitones / 12) as a Q14 rate; semitones Q16. */
static int32_t semis_rate(int32_t semis_q16) { return (int32_t)(opz_exp2_q16(opz_mul_q31(semis_q16, 0x0aaaaaab)) >> 2); }

/* A sine from the OS's table, Q15. */
static inline int32_t sine15(const fract32 *tab, uint32_t ph) { return tab[ph >> 19] >> 16; }

/* 3 f^2 - 2 f^3 = f^2 + 2 f^2 (1 - f), Q15: a crossfade without corners. */
static inline int32_t smooth15(int32_t f)
{
    int32_t t = mul15(f, f);
    t += (t - mul15(t, f)) << 1;
    return t > Q15 ? Q15 : t;
}

/* ---- heads: the slicer's and the varispeed's playheads ------------------------------------------------------- */

static void heads_set(Heads *h, uint32_t pos, int32_t rate)
{
    h->pos[0] = pos;
    h->rate[0] = rate;
    h->drate = 0;
    h->xf = 0;
}

/* Head 0 jumps: the old position plays on at its rate and fades out. */
static void heads_jump(Heads *h, uint32_t pos, int32_t rate)
{
    h->pos[1] = h->pos[0];
    h->rate[1] = h->rate[0];
    h->pos[0] = pos;
    h->rate[0] = rate;
    h->xf = XF;
}

/* n frames of the heads into y. Whole frames at rate +-1 are copied, anything else is interpolated. */
static void heads_render(Heads *h, const uint32_t *ring, v2 *y, uint32_t n)
{
    uint32_t p0 = h->pos[0], i = 0;
    int32_t r0 = h->rate[0], dr = h->drate;
    if (h->xf > 0) {
        uint32_t p1 = h->pos[1];
        int32_t r1 = h->rate[1], xf = h->xf;
        uint32_t k = n < (uint32_t)xf ? n : (uint32_t)xf;
        for (; i < k; i++, xf--) {
            int32_t g = smooth15((XF - xf) << (15 - XF_BITS));
            y[i] = vmix(tapv(ring, RING_MASK, p1), tapv(ring, RING_MASK, p0), g);
            p0 += (uint32_t)r0;
            r0 += dr;
            p1 += (uint32_t)r1;
        }
        h->pos[1] = p1;
        h->xf = xf;
    }
    if (i < n) {
        if (!dr && (r0 == UNITY || r0 == -UNITY) && !(p0 & FRAC_MASK)) {
            uint32_t idx = (p0 >> FRAC) & RING_MASK, step = r0 > 0 ? 1u : RING_MASK;
            for (; i < n; i++, idx = (idx + step) & RING_MASK) y[i] = V(ring[idx]);
            p0 = idx << FRAC;
        } else if (!dr) {
            for (; i < n; i++, p0 += (uint32_t)r0) y[i] = tapv(ring, RING_MASK, p0);
        } else {
            for (; i < n; i++) {
                y[i] = tapv(ring, RING_MASK, p0);
                p0 += (uint32_t)r0;
                r0 += dr;
            }
        }
    }
    h->pos[0] = p0;
    h->rate[0] = r0;
}

/* ---- slicer: retrigger, roll, reverser, shuffler ------------------------------------------------------------- */

/* A slice starts `done` frames into the block: its length, and where head 0 plays it from. */
/* A jump of j slices of lt ticks lands a whole number of beats back. */
static int on_beat(uint32_t j, uint32_t lt)
{
    uint32_t m = j * lt;
    while (m >= 96) m -= 96;
    return !m;
}

static void slice_begin(State *s, const Ctx *c, uint32_t done, int fresh)
{
    __typeof__(s->fx.sl) *sl = &s->fx.sl;
    uint32_t now = live(c, done), k = sl->k, len, pos = now;
    int32_t rate = UNITY;
    sl->wrap = 0;
    switch (s->cur) {
    case T_RETRIGGER:
        len = ticks(c, ZONE(k_retrig, c->p1b));
        if (len > RING - 4 * MARGIN) len = RING - 4 * MARGIN;   /* a bar under 41 BPM: its capture fits the ring */
        if (k) {                                             /* a repeat: the captured slice, pitched per repeat */
            int32_t semis = ((c->p2b * 25) >> 8) - 12;
            rate = semis_rate(clampi(semis * (int32_t)(k < 24 ? k : 24), -24, 24) * 65536);
            uint32_t got = c->wbase + done - sl->start_frame, span = len < got ? len : got;
            pos = sl->start;
            sl->span = (span > XF ? span : XF) << FRAC;
            sl->wrap = rate > UNITY;
            sl->inv = opz_div_one_by((uint32_t)rate);
        }
        break;
    case T_ROLL:
        if (!k) {
            len = ticks(c, ZONE(k_roll, c->p1b));
        } else {                                             /* each repeat shorter (P2 left, down to a half) */
            uint32_t d = opz_mul_u32_shr16(sl->len, (uint32_t)absi(c->b2) >> 15);   /* or longer (right, to 2x: */
            len = c->b2 < 0 ? sl->len - (d >> 1) : sl->len + d;   /* what followed the slice plays on) */
            if (len > RING / 4) len = RING / 4;
            if (len < ROLL_MIN) len = ROLL_MIN;
            pos = sl->start;
        }
        break;
    case T_REVERSER: {                                       /* the last chunk backwards, 0.5x .. 2x (P2) */
        rate = (int32_t)(opz_exp2_q16(c->b2 >> 15) >> 2);
        len = ticks(c, ZONE(k_reverse, c->p1b));
        uint32_t limit = c->avail < RING / 2 ? c->avail : RING / 2;
        while (len > XF && opz_mul_u32_shr16(len, (uint32_t)rate << 2) > limit) len >>= 1;
        rate = -rate;
        break;
    }
    default: {                                               /* T_SHUFFLER: a slice of the last 8, maybe bent */
        uint32_t lt = ZONE(k_shuffle, c->p1b);
        len = ticks(c, lt);
        uint32_t h = hash32(sl->seed + k * 0x9e3779b9u), chaos = (uint32_t)c->p2b, j = 0;
        if (k && ((h & 0xff) < 64 + chaos + (chaos >> 1) || chaos >= 128)) j = ((h >> 8) & 7) + 1;   /* 25 .. 100 % */
        for (uint32_t n = 0; j && lt < 96 && n < 8 && on_beat(j, lt); n++) j = (j & 7) + 1;   /* never whole beats
                                                               back: on a steady pattern they'd sound as played */
        while (j && (j + 1) * len > c->avail) j--;
        uint32_t var = 4;                                    /* backwards: none full left, 1 in 4 at the centre; */
        if (((h >> 12) & 0xff) < (chaos < 128 ? chaos >> 1 : 64)) var = 0;   /* right also double and half speed */
        else if (chaos > 128 && ((h >> 20) & 0xff) < 2 * (chaos - 128)) var = (h >> 28) & 3;
        if (j) {
            pos = now - ((j * len) << FRAC);
            if (var == 0 || var == 3) {                      /* backwards */
                pos = now - (((j - 1) * len) << FRAC);
                rate = -UNITY;
            } else if (var == 1 && j >= 2) {
                rate = 2 * UNITY;
            } else if (var == 2) {
                rate = UNITY / 2;
            }
        }
        break;
    }
    }
    sl->len = len > XF ? len : XF;
    sl->at = 0;
    if (fresh) heads_set(&sl->h, pos, rate);
    else if (pos != sl->h.pos[0] || rate != sl->h.rate[0]) heads_jump(&sl->h, pos, rate);
}

static void slicer_start(State *s, const Ctx *c, int fresh)
{
    __typeof__(s->fx.sl) *sl = &s->fx.sl;
    sl->start = live(c, 0);
    sl->start_frame = c->wbase;
    sl->seed = hash32(s->rstep * 0x85ebca6bu + s->note);
    sl->k = 0;
    slice_begin(s, c, 0, fresh);
}

static void slicer_render(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.sl) *sl = &s->fx.sl;
    const uint32_t *ring = s->mem->ring;
    for (uint32_t done = 0; done < BLOCK;) {
        uint32_t n = BLOCK - done, left = sl->len - sl->at;
        if (n > left) n = left;
        if (sl->wrap) {                                      /* stop where the pitched head leaves the slice */
            uint32_t prog = sl->h.pos[0] - sl->start, rem = prog < sl->span ? sl->span - prog : 0;
            uint32_t nw = (opz_mul_u32_shr16(rem >> 4, sl->inv) >> 11) + 1;
            if (n > nw) n = nw;
        }
        heads_render(&sl->h, ring, y + done, n);
        done += n;
        sl->at += n;
        if (sl->at >= sl->len) {
            sl->k++;
            slice_begin(s, c, done, 0);
        } else if (sl->wrap && sl->h.pos[0] - sl->start >= sl->span) {
            heads_jump(&sl->h, sl->h.pos[0] - sl->span, sl->h.rate[0]);
        }
    }
    s->need = s->cur == T_RETRIGGER || s->cur == T_ROLL ? c->wbase + 2 * BLOCK - sl->start_frame : 0;
}

/* ---- varispeed: tape stop, backspin, scratch, slow ----------------------------------------------------------- */

static void vari_start(State *s, const Ctx *c, int fresh)
{
    __typeof__(s->fx.vs) *v = &s->fx.vs;
    v->start = live(c, 0);
    v->start_frame = c->wbase;
    v->phase = 0;
    if (fresh) {
        heads_set(&v->h, v->start, UNITY);
        v->amp = Q15;
    } else {
        heads_jump(&v->h, v->start, UNITY);
        v->h.drate = 0;
    }
}

static void vari_render(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.vs) *v = &s->fx.vs;
    Heads *h = &v->h;
    uint32_t t1 = s->t + BLOCK;
    int32_t amp1 = Q15, rate1 = UNITY;
    if (s->cur == T_SCRATCH) {                               /* back and forth behind the note's start, 50 ms deep */
        uint32_t depth = 2205 + (uint32_t)opz_mul_q31(absi(c->b2), 6615);   /* at the centre, to 200 ms either side */
        v->phase += inc_of(ticks(c, ZONE(k_scratch, c->p1b))) * BLOCK;
        if (c->b2 > 0 && v->phase < 0x80000000u) amp1 = 0;  /* right: the crossfader closed on each pull back */
        fract32 u = 0x3fffffff - (opz_sine(v->phase + 0x40000000u) >> 1);   /* (1 - cos) / 2 */
        uint32_t target = v->start - (uint32_t)opz_mul_q31(u, (fract32)(depth << FRAC));
        h->rate[0] = (int32_t)(target - h->pos[0]) >> 6;
        h->drate = 0;
        s->need = c->wbase + 2 * BLOCK - v->start_frame + depth;
    } else {
        if (s->cur == T_TAPESTOP) {                          /* 1 -> 0 over P1, eased in or out by P2 */
            v->phase = (uint32_t)advance((fract32)v->phase, BLOCK, ticks(c, ZONE(k_stop, c->p1b)));
            fract32 u = (fract32)v->phase, w = OPZ_ONE - u, r;
            if (c->b2 >= 0) r = opz_lerp(w, opz_mul_q31(opz_mul_q31(w, w), w), c->b2);
            else r = opz_lerp(w, OPZ_ONE - opz_mul_q31(opz_mul_q31(u, u), u), -c->b2);
            rate1 = r > 0 ? r >> 17 : 0;
            amp1 = rate1 < UNITY / 8 ? rate1 * 16 : Q15;
        } else if (s->cur == T_SLOW) {                       /* down P2's semitones (the centre: half speed) over P1,
                                                                gliding in pitch, then held */
            v->phase = (uint32_t)advance((fract32)v->phase, BLOCK, ticks(c, ZONE(k_slow, c->p1b)));
            rate1 = semis_rate(opz_mul_q31((fract32)v->phase, -(int32_t)c->p2b * 6144));
        } else {                                             /* T_BACKSPIN: to -S in a 1/64, then slowing to 0 */
            uint32_t Ta = ticks(c, 6), T = ticks(c, ZONE(k_spin, c->p1b));
            int32_t S = UNITY + opz_mul_q31(c->q2, 3 * UNITY);
            if (t1 < Ta) {
                rate1 = UNITY - opz_mul_q31((fract32)(t1 * opz_div_one_by(Ta)), UNITY + S);
            } else {
                v->phase = (uint32_t)advance((fract32)v->phase, t1 - Ta < BLOCK ? t1 - Ta : BLOCK, T);
                fract32 u = (fract32)v->phase, w = OPZ_ONE - u;
                rate1 = -opz_mul_q31(opz_mul_q31(w, w), S);
                amp1 = -rate1 < UNITY / 8 ? -rate1 * 16 : Q15;
            }
        }
        h->drate = (rate1 - h->rate[0]) >> 6;
        if (s->cur == T_SLOW && !h->drate) h->rate[0] = rate1;   /* held: on its rate (the step's >> 6 falls short) */
        uint32_t delay = (live(c, 0) - h->pos[0]) >> FRAC, room = c->avail > delay ? c->avail - delay : 0;
        if (s->cur == T_SLOW && room < 4096 && c->avail > 8192) {   /* held long: back to live (the heads crossfade) */
            heads_jump(h, live(c, 0), h->rate[0]);
            delay = 0;
        } else if (room < 1024) {
            amp1 = mul15(amp1, (int32_t)room << 5);          /* fades out before the ring's oldest audio */
        }
        s->need = delay + 2 * BLOCK;
    }
    int32_t a = v->amp;
    if (!a && !amp1 && s->cur != T_SCRATCH) {                /* stopped: silence, the heads still */
        for (uint32_t i = 0; i < BLOCK; i++) y[i] = vsplat(0);
        h->rate[0] += h->drate * BLOCK;
        return;
    }
    heads_render(h, s->mem->ring, y, BLOCK);
    if (a != Q15 || amp1 != Q15) {
        int32_t da = (amp1 - a) >> 6;
        for (uint32_t i = 0; i < BLOCK; i++, a += da) y[i] = vmul(y[i], vsplat(a));
    }
    v->amp = amp1;
}

/* ---- grains: stretcher, freeze, pitch shift; the reverse delay's on the echo line ------------------------------ */

/* n frames of one grain at its window x its amp, into y (add: onto it). The window a triangle (two grains half a grain
 * apart sum to a constant: for grains of the same audio), or with `sine` (the table) a half sine (their powers sum to a
 * constant: for grains of different audio, the freeze's). Whole frames at rate +-1 are read without interpolation.
 * Inlined with constants `add` and `win` (the half sine). */
static inline __attribute__((always_inline)) int32_t win_at(uint32_t ph, const fract32 *sine, const int win)
{
    return win ? sine[ph >> 20] >> 16 : tri(ph);
}

static inline __attribute__((always_inline)) void grain_pass(Grain *g, const uint32_t *buf, uint32_t mask, v2 *y,
                                                             uint32_t n, const int add, const fract32 *sine,
                                                             const int win)
{
    uint32_t pos = g->pos, ph = g->ph, inc = g->inc;
    int32_t rate = g->rate, amp = g->amp;
    if (!amp) {
        if (!add)
            for (uint32_t i = 0; i < n; i++) y[i] = vsplat(0);
        pos += (uint32_t)rate * n;
        ph += inc * n;
    } else if ((rate == UNITY || rate == -UNITY) && !(pos & FRAC_MASK)) {
        uint32_t idx = (pos >> FRAC) & mask, step = rate > 0 ? 1u : mask;   /* the echo line is half the ring */
        for (uint32_t i = 0; i < n; i++, idx = (idx + step) & mask, ph += inc) {
            v2 s = vmul(V(buf[idx]), vsplat(mul15(win_at(ph, sine, win), amp)));
            y[i] = add ? vadd(y[i], s) : s;
        }
        pos = idx << FRAC;
    } else {
        for (uint32_t i = 0; i < n; i++, pos += (uint32_t)rate, ph += inc) {
            v2 s = vmul(tapv(buf, mask, pos), vsplat(mul15(win_at(ph, sine, win), amp)));
            y[i] = add ? vadd(y[i], s) : s;
        }
    }
    g->pos = pos;
    g->ph = ph;
}

static void grains_run(Grain *g, const uint32_t *buf, uint32_t mask, v2 *y, uint32_t n)
{
    grain_pass(&g[0], buf, mask, y, n, 0, 0, 0);
    grain_pass(&g[1], buf, mask, y, n, 1, 0, 0);
}

static void grains_run_sine(Grain *g, const uint32_t *buf, uint32_t mask, v2 *y, uint32_t n, const fract32 *sine)
{
    grain_pass(&g[0], buf, mask, y, n, 0, sine, 1);
    grain_pass(&g[1], buf, mask, y, n, 1, sine, 1);
}

static void grain_set(Grain *g, uint32_t pos, int32_t rate, uint32_t len, int32_t amp)
{
    g->pos = pos;
    g->rate = rate;
    g->ph = 0;
    g->inc = inc_of(len);
    g->left = (int32_t)len;
    g->amp = amp;
}

/* A grain of the tape effects starts `done` frames into the block. Grains at rate 1 start on whole frames. */
static void grain_spawn(State *s, const Ctx *c, Grain *g, uint32_t done)
{
    __typeof__(s->fx.gr) *gr = &s->fx.gr;
    uint32_t now = live(c, done), h = hash32(++gr->seed), len, back;
    int32_t rate = UNITY, amp = Q15;
    uint32_t pos;
    switch (s->cur) {
    case T_STRETCHER: {                                      /* behind the slowly moving source */
        uint32_t held = (now - gr->src) >> FRAC;
        uint32_t limit = c->avail > held + 4 * BLOCK ? c->avail - held - 3 * BLOCK : BLOCK;   /* what the ring holds */
        len = 441 + (((uint32_t)c->p2b * 6174) >> 8);
        if (len > limit) len = limit;
        pos = (gr->src - (len << FRAC)) & ~(uint32_t)FRAC_MASK;
        back = held + len + 1;
        break;
    }
    case T_FREEZE: {                                         /* the note's start, each grain from a random point up to
                                                                half a grain before it (the sound held, never looped),
                                                                spread over up to 1 s more (P2 left) */
        len = 882 + (((uint32_t)c->p1b * 21168) >> 8);      /* or some grains an octave up, a fifth up or an */
        uint32_t held = (now - gr->src) >> FRAC;             /* octave down (right: a shimmer), ending there */
        uint32_t jit = (len >> 1) + (c->b2 < 0 ? (uint32_t)opz_mul_q31(-c->b2, 44100) : 0);
        uint32_t limit = c->avail > held + 4 * BLOCK ? c->avail - held - 3 * BLOCK : BLOCK;   /* what the ring holds */
        if (len > limit) len = limit;
        if (jit > limit - len) jit = limit - len;
        uint32_t off = ((h & 0xffff) * jit) >> 16, span = len;
        if (c->b2 > 0 && ((h >> 16) & 0xff) < (uint32_t)(c->b2 >> 23)) {
            static const int32_t k_shimmer[4] = { 2 * UNITY, 2 * UNITY, 24548, UNITY / 2 };   /* +12, +12, +7, -12 */
            int32_t r = k_shimmer[(h >> 24) & 3];
            uint32_t sp = opz_mul_u32_shr16(len, (uint32_t)r << 2);
            if (sp <= limit) rate = r, span = sp;
        }
        back = held + span + off + 1;
        pos = gr->src - ((span + off) << FRAC);
        if (rate == UNITY) pos &= ~(uint32_t)FRAC_MASK;
        break;
    }
    default: {                                               /* T_PITCH: reads at the interval, never ahead */
        len = 441 + (((uint32_t)c->p1b * 3969) >> 8);
        rate = semis_rate(opz_mul_q31(c->b2, 12 << 16));
        uint32_t ahead = rate > UNITY ? (uint32_t)(rate - UNITY) * len : 0;
        pos = now - ahead - (2u << FRAC);
        back = (ahead >> FRAC) + 2;
        break;
    }
    }
    if (back + 2 * BLOCK > c->avail) amp = 0;
    grain_set(g, pos, rate, len, amp);
}

/* The second grain starts half a grain in, as if it had started half a grain ago: the windows overlap by half from
 * the first sample, and it never reads ahead of the write head. */
static void grain_stagger(Grain *g)
{
    int32_t half = g->left >> 1;
    g->pos += (uint32_t)((g->rate - UNITY) * half);
    g->ph = 0x80000000u;
    g->left -= half;
}

static void grains_start(State *s, const Ctx *c, int fresh)
{
    __typeof__(s->fx.gr) *gr = &s->fx.gr;
    gr->src = live(c, 0);
    if (!fresh) return;                                      /* a restart: the next grains take the new source */
    gr->seed = hash32(s->rstep + s->note);
    grain_spawn(s, c, &gr->g[0], 0);
    grain_spawn(s, c, &gr->g[1], 0);
    grain_stagger(&gr->g[1]);
}

static void grains_render(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.gr) *gr = &s->fx.gr;
    for (uint32_t done = 0; done < BLOCK;) {
        uint32_t n = BLOCK - done;
        if (n > (uint32_t)gr->g[0].left) n = (uint32_t)gr->g[0].left;
        if (n > (uint32_t)gr->g[1].left) n = (uint32_t)gr->g[1].left;
        if (s->cur == T_FREEZE) grains_run_sine(gr->g, s->mem->ring, RING_MASK, y + done, n, s_cb->g_sine);
        else grains_run(gr->g, s->mem->ring, RING_MASK, y + done, n);
        done += n;
        for (int k = 0; k < 2; k++)
            if (!(gr->g[k].left -= (int32_t)n)) grain_spawn(s, c, &gr->g[k], done);
    }
    uint32_t now = live(c, BLOCK);
    if (s->cur == T_STRETCHER) {
        gr->src += (uint32_t)ZONE(k_stretch, c->p1b) * BLOCK;
        if ((now - gr->src) >> FRAC > RING - 70000 - 2 * MARGIN - 2 * BLOCK)   /* latched long, before the ring */
            gr->src = now;                                   /* stalls: back to live, the grains crossfading */
    }
    uint32_t held = s->cur == T_STRETCHER || s->cur == T_FREEZE ? (now - gr->src) >> FRAC : 0;
    s->need = held + (s->cur == T_FREEZE ? 80000 : 70000);   /* the longest grain, spread or look-back */
}

/* ---- echoes: modulation, delay, reverse delay, comb ---------------------------------------------------------- */

static void echo_start(State *s, const Ctx *c, int fresh)
{
    __typeof__(s->fx.ec) *e = &s->fx.ec;
    s->need = 0;
    e->quiet = 0;
    if (!fresh) return;                                      /* a restart keeps the line and its echoes */
    s->efill = 0;
    e->send = e->fb = 0;
    e->d[0] = e->d[1] = 0;
    e->xf = 0;
    e->lp = 0;
    e->lfo = 0;
    e->g[0].left = e->g[1].left = 0;
    e->alt = c->b2 >= 0;
    e->dq = DRY_FULL;
}

/* The send (Q15) ramps up over two blocks while the note is held, down after its release: a step per sample. */
static int32_t send_step(State *s)
{
    int32_t target = s->mode == M_ON ? Q15 : 0, send = s->fx.ec.send;
    if (send == target) return 0;
    if (target > send) return target - send >= 256 * BLOCK ? 256 : (target - send) >> 6;
    return send - target >= 256 * BLOCK ? -256 : (target - send) >> 6;
}

/* A feedback from the last block's (*fb, Q31) to `to` across this one: its start, *fb its end, *step per sample. */
static int32_t fb_ramp(int32_t *fb, int32_t to, int32_t *step)
{
    int32_t f = *fb, d = ((to >> 1) - (f >> 1)) >> 5;
    *fb = f + d * BLOCK;
    *step = d;
    return f;
}

/* A tap is valid once the effect has written as far back: per sample only while it hasn't for the whole block. */
static int all_valid(const State *s, int32_t d0, int32_t d1)
{
    return (uint32_t)((d0 > d1 ? d0 : d1) >> FRAC) + 2 <= s->efill;
}

/* The echoes' input and feedback by P2's side (pp Q15: 0 dark, Q15 ping-pong, stepping by dp): dark feeds the input
 * as it is and the darkened repeats back; ping-pong feeds the input's mono sum to the left only and the repeats back
 * crossed, so each bounces to the other side. The line holds half scale: sv is half the send. */
/* The lanes swapped (vpair(vr(a), vl(a))): one PACK on the device. */
static inline v2 vswap(v2 a)
{
#if defined(__bfin__)
    uint32_t r;
    __asm__("%0 = PACK(%1.L, %1.H);" : "=d"(r) : "d"(W(a)));
    return V(r);
#else
    return vpair(vr(a), vl(a));
#endif
}

static inline __attribute__((always_inline)) v2 echo_in(v2 x, v2 lp, v2 t, v2 sv, v2 fv, int32_t pp, const int pong)
{
    if (pong == 0) return vadd(vmul(x, sv), vmul(lp, fv));
    v2 m = V(W(vadd(vhalf(x), vhalf(vswap(x)))) & 0xffffu), tx = vswap(t);   /* (mono, 0), the repeats crossed */
    if (pong == 1) return vadd(vmul(m, sv), vmul(tx, fv));
    v2 a = vsplat(pp);                                       /* gliding: the two mixed */
    return vadd(vmul(vmix(x, m, pp), sv), vmul(vadd(lp, vmul(vsub(tx, lp), a)), fv));
}

/* P2's side for the delay and the reverse delay, from the centre out: the first half raises the feedback (squared, to
 * 60 %) with the signal at full; the second half fades the signal out while the feedback goes on to 90 %: only the
 * repeats at the end. fb: the feedback (Q15); dq: the signal kept (Q15). */
#define FB_HALF     19661                   /* the feedback halfway out (0.6) */
#define FB_MAX      29491                   /* at the end (0.9) */
#define FB_LIMIT    12136                   /* the loop's soft limit per unit of feedback: 1/3 at FB_MAX (Q15) */
static void echo_side(const Ctx *c, int32_t *fb, int32_t *dq)
{
    int32_t u = absi(c->b2) >> 16;
    if (u < 16384) {                                         /* v Q15, never 32768 (mul15 takes 16 bits) */
        int32_t v = u << 1;
        *fb = mul15(mul15(v, v), FB_HALF);
        *dq = Q15;
    } else {
        int32_t v = (u - 16384) << 1;
        *fb = FB_HALF + mul15(v, FB_MAX - FB_HALF);
        *dq = Q15 - v;
    }
}

/* The signal's gain this block (half scale out: d / 2), from the last block's to P2's while the note plays, back to
 * full after it (the repeats ring out over the tracks): its start in *dv, its step per sample in *dd. Gains on
 * multiples of 64, so a ramp ends exactly on its target (a turning P2 never steps, the end is silent). */
static void echo_mix(State *s, int32_t dq, v2 *dv, v2 *dd)
{
    int32_t d0 = s->fx.ec.dq, d1 = s->mode == M_ON ? ((dq >> 1) + 32) & ~63 : DRY_FULL;
    *dv = vsplat(d0);
    *dd = vsplat((d1 - d0) >> 6);
    s->fx.ec.dq = d1;
}

/* What the delay's loop carries from run to run: the darkened repeats, the send, the feedback, the signal's gain (v2),
 * the side's glide, the time crossfade's position, the repeats' peak. */
typedef struct EchoRun {
    v2 lp, sv, fv, dv;
    int32_t pp, g;
    uint32_t pk;
} EchoRun;

static const uint32_t k_silent[BLOCK];                      /* a tap not written yet reads these */

/* n frames of the delay's general block (ramps moving, a time crossfade, a side glide): the taps read at r0 (and r1,
 * the time crossfaded from), the line written at wp, none wrapping. Inlined with constants `xfade` and `pong` (0 dark,
 * 1 ping-pong, 2 gliding between them). */
static inline __attribute__((always_inline)) void delay_seg(const v2 *x, v2 *y, const uint32_t *r0, const uint32_t *r1,
                                                            uint32_t *wp, uint32_t n, EchoRun *u, v2 sd, v2 fd, v2 dd,
                                                            int32_t dp, v2 kv, const int xfade, const int pong)
{
    v2 k = vsplat(0x5000), lp = u->lp, sv = u->sv, fv = u->fv, dv = u->dv;
    int32_t pp = u->pp, g = u->g;
    uint32_t pk = u->pk;
    for (const v2 *end = x + n; x < end; pp += dp) {
        v2 xx = *x++, t = V(*r0++);
        if (xfade) {
            t = vmix(V(*r1++), t, g);
            g += 1 << (15 - DXF_BITS);
        }
        if (pong != 1) lp = vadd(lp, vmul(vsub(t, lp), k));   /* the repeats darken (stale in ping-pong: a glide back
                                                                catches up within samples while its weight is ~0) */
        *wp++ = W(vlimit(echo_in(xx, lp, t, sv, fv, pp, pong), kv));
        *y++ = vadd(vmul(xx, dv), vhalf(t));                 /* the repeats at half the signal's level */
        dv = vadd(dv, dd);
        sv = vadd(sv, sd);
        fv = vadd(fv, fd);
        pk |= W(vabs(t));
    }
    u->lp = lp;
    u->sv = sv;
    u->fv = fv;
    u->dv = dv;
    u->pp = pp;
    u->g = g;
    u->pk = pk;
}

/* The delay's general block, inlined with constants `xfade` (t1, d1 frames back, crossfading into t0, d0, by g) and
 * `pong`: in runs that never wrap the line, a tap not written yet reading silence. The line holds half scale,
 * soft-limited in the loop (kl); y is half scale too (the return doubles it). */
static inline __attribute__((always_inline)) uint32_t delay_loop(State *s, const Ctx *c, v2 *y, int32_t d0, int32_t d1,
                                                                 int32_t g, int32_t f, int32_t df, int32_t kl,
                                                                 int32_t dq, const int xfade, const int pong)
{
    __typeof__(s->fx.ec) *e = &s->fx.ec;
    uint32_t *line = s->mem->echo, w = s->epos, ef = s->efill;
    uint32_t on0 = (uint32_t)d0 > ef ? (uint32_t)d0 - ef : 0, on1 = xfade && (uint32_t)d1 > ef ? (uint32_t)d1 - ef : 0;
    int32_t send = e->send, ds = send_step(s), dp = pong == 2 ? ((e->pp ? 0 : Q15) - e->pp) >> 6 : 0;
    v2 dd, sd = vsplat(ds >> 1), fd = vsplat(df >> 16), kv = vsplat(kl);
    EchoRun u;
    u.lp = V(e->lp);
    u.sv = vsplat(send >> 1);                                /* the line's send (half scale) and feedback, stepping */
    u.fv = vsplat(f >> 16);                                  /* as vectors */
    u.pp = e->pp;
    u.g = g;
    u.pk = 0;
    echo_mix(s, dq, &u.dv, &dd);
    e->send = send + ds * BLOCK;
    for (uint32_t done = 0; done < BLOCK;) {
        uint32_t wi = w & ECHO_MASK, n = BLOCK - done;
        const uint32_t *r0 = k_silent, *r1 = k_silent;
        if (n > ECHO - wi) n = ECHO - wi;
        if (done < on0) {
            if (n > on0 - done) n = on0 - done;
        } else {
            uint32_t ri = (w - (uint32_t)d0) & ECHO_MASK;
            if (n > ECHO - ri) n = ECHO - ri;
            r0 = line + ri;
        }
        if (xfade) {
            if (done < on1) {
                if (n > on1 - done) n = on1 - done;
            } else {
                uint32_t ri = (w - (uint32_t)d1) & ECHO_MASK;
                if (n > ECHO - ri) n = ECHO - ri;
                r1 = line + ri;
            }
        }
        delay_seg(c->x + done, y + done, r0, r1, line + wi, n, &u, sd, fd, dd, dp, kv, xfade, pong);
        w += n;
        done += n;
    }
    e->lp = W(u.lp);
    if (pong == 2) e->pp = u.pp > Q15 / 2 ? Q15 : 0;
    return u.pk << 1;                                        /* the repeats' peak at full scale (the tail's test) */
}

/* A still run of the delay (no time crossfade, no side glide, every tap written, nothing ramping): n frames, the line
 * read at rp and written at wp, neither wrapping (pointers walk, no mask). Inlined with constants `pong` (0 or 1),
 * `lim` (the soft limit: its term is 0 without feedback), `peak` (only a ringing tail reads it) and `none` (no tap
 * written yet: silent). The same bits as delay_loop. */
static inline __attribute__((always_inline)) void delay_run(const v2 *x, v2 *y, const uint32_t *rp, uint32_t *wp,
                                                            uint32_t n, v2 *lpp, v2 sv, v2 fv, v2 dv, v2 kv,
                                                            uint32_t *pkp, const int pong, const int lim,
                                                            const int peak, const int none)
{
    v2 k = vsplat(0x5000), lp = *lpp;
    uint32_t pk = *pkp;
    for (const v2 *end = x + n; x < end;) {
        v2 xx = *x++, t = none ? vsplat(0) : V(*rp++);
        if (pong != 1) lp = vadd(lp, vmul(vsub(t, lp), k));
        v2 u = echo_in(xx, lp, t, sv, fv, 0, pong);
        *wp++ = W(lim ? vlimit(u, kv) : u);
        *y++ = vadd(vmul(xx, dv), vhalf(t));
        if (peak) pk |= W(vabs(t));
    }
    *lpp = lp;
    *pkp = pk;
}

/* The delay's still block in runs that never wrap the line: silent taps until the first one written (sample `on`). */
static inline __attribute__((always_inline)) uint32_t delay_still(State *s, const Ctx *c, v2 *y, int32_t d0, v2 sv,
                                                                  v2 fv, v2 dv, v2 kv, const int pong, const int lim,
                                                                  const int peak)
{
    uint32_t *line = s->mem->echo, w = s->epos, r = w - (uint32_t)d0, pk = 0, ef = s->efill;
    uint32_t on = (uint32_t)d0 > ef ? (uint32_t)d0 - ef : 0;
    v2 lp = V(s->fx.ec.lp);
    for (uint32_t done = 0; done < BLOCK;) {
        uint32_t wi = w & ECHO_MASK, ri = r & ECHO_MASK, n = BLOCK - done;
        if (n > ECHO - wi) n = ECHO - wi;
        if (done < on) {                                     /* nothing written that far back yet */
            if (n > on - done) n = on - done;
            delay_run(c->x + done, y + done, line, line + wi, n, &lp, sv, fv, dv, kv, &pk, pong, lim, peak, 1);
        } else {
            if (n > ECHO - ri) n = ECHO - ri;
            delay_run(c->x + done, y + done, line + ri, line + wi, n, &lp, sv, fv, dv, kv, &pk, pong, lim, peak, 0);
        }
        w += n;
        r += n;
        done += n;
    }
    s->fx.ec.lp = W(lp);
    return pk << 1;
}

/* The delay's still block, out of delay_render (its general loops keep their registers). */
static __attribute__((noinline)) uint32_t delay_fast(State *s, const Ctx *c, v2 *y, int32_t d0, v2 sv, v2 fv, v2 dv,
                                                     v2 kv, int pong, int lim, int peak)
{
    if (pong) {
        if (!lim) return peak ? delay_still(s, c, y, d0, sv, fv, dv, kv, 1, 0, 1) : delay_still(s, c, y, d0, sv, fv, dv, kv, 1, 0, 0);
        return peak ? delay_still(s, c, y, d0, sv, fv, dv, kv, 1, 1, 1) : delay_still(s, c, y, d0, sv, fv, dv, kv, 1, 1, 0);
    }
    if (!lim) return peak ? delay_still(s, c, y, d0, sv, fv, dv, kv, 0, 0, 1) : delay_still(s, c, y, d0, sv, fv, dv, kv, 0, 0, 0);
    return peak ? delay_still(s, c, y, d0, sv, fv, dv, kv, 0, 1, 1) : delay_still(s, c, y, d0, sv, fv, dv, kv, 0, 1, 0);
}

/* The delay's block while something moves (a time crossfade, a side glide, a ramp): out of renderFX. */
static __attribute__((noinline)) uint32_t delay_slow(State *s, const Ctx *c, v2 *y, int32_t f, int32_t df, int32_t kl,
                                                     int32_t dq, int pong)
{
    __typeof__(s->fx.ec) *e = &s->fx.ec;
    int32_t d0 = e->d[0];
    uint32_t pk;
    if (e->xf) {
        int32_t g = (int32_t)(DXF - e->xf) << (15 - DXF_BITS);
        if (pong == 0) pk = delay_loop(s, c, y, d0, e->d[1], g, f, df, kl, dq, 1, 0);
        else if (pong == 1) pk = delay_loop(s, c, y, d0, e->d[1], g, f, df, kl, dq, 1, 1);
        else pk = delay_loop(s, c, y, d0, e->d[1], g, f, df, kl, dq, 1, 2);
        e->xf -= BLOCK;
        e->span = (uint32_t)(d0 > e->d[1] ? d0 : e->d[1]);
    } else {
        if (pong == 0) pk = delay_loop(s, c, y, d0, d0, 0, f, df, kl, dq, 0, 0);
        else if (pong == 1) pk = delay_loop(s, c, y, d0, d0, 0, f, df, kl, dq, 0, 1);
        else pk = delay_loop(s, c, y, d0, d0, 0, f, df, kl, dq, 0, 2);
        e->span = (uint32_t)d0;
    }
    return pk;
}

/* Delay: synced to P1 (1/32 .. a bar); P2 a single echo at the centre, to either side more feedback (darker repeats
 * to the left, ping-pong to the right: the side glides over a block), then only the repeats (echo_side). A new time
 * (P1, the tempo) crossfades the old tap into the new one (23 ms; the next waits for it): a sweep never speeds the
 * echoes up. The block's setup inline, its loops out of renderFX (still or moving: one call deep). */
static inline __attribute__((always_inline)) void delay_render(State *s, const Ctx *c, v2 *y, uint32_t *peak)
{
    __typeof__(s->fx.ec) *e = &s->fx.ec;
    int32_t D = (int32_t)ticks(c, ZONE(k_delay, c->p1b)), df, fq, dq;
    D = clampi(D, 1, (int32_t)(ECHO - 4 * BLOCK));
    if (!e->d[0]) e->d[0] = D;
    if (!e->xf && D != e->d[0]) {
        e->d[1] = e->d[0];
        e->d[0] = D;
        e->xf = DXF;
    }
    echo_side(c, &fq, &dq);
    int32_t f = fb_ramp(&e->fb, fq * 65536, &df), d0 = e->d[0], kl = mul15(fq, FB_LIMIT);
    int pong = (c->b2 > 0) != (e->pp == Q15) ? 2 : c->b2 > 0;   /* a side change glides */
    int32_t ds = send_step(s), dq0 = e->dq, dq1 = s->mode == M_ON ? ((dq >> 1) + 32) & ~63 : DRY_FULL;
    if (!e->xf && pong != 2 && !(ds >> 1) && !(df >> 16) && dq0 == dq1) {   /* still */
        v2 sv = vsplat(e->send >> 1), fv = vsplat(f >> 16), dv = vsplat(dq0), kv = vsplat(kl);
        e->send += ds * BLOCK;
        *peak = delay_fast(s, c, y, d0, sv, fv, dv, kv, pong, kl != 0, s->mode != M_ON);
        e->span = (uint32_t)d0;
        return;
    }
    *peak = delay_slow(s, c, y, f, df, kl, dq, pong);
}

/* The comb's block: the send and the feedback stepping as vectors (sv by sd, fv by fd), inlined with constant `ok`
 * (every tap already written). */
static inline __attribute__((always_inline)) uint32_t comb_loop(State *s, const Ctx *c, v2 *y, int32_t d, int32_t dd,
                                                                v2 sv, v2 sd, v2 fv, v2 fd, v2 k, const int ok)
{
    uint32_t *line = s->mem->echo, w = s->epos, ef = s->efill, pk = 0;
    const v2 *xp = c->x;
    for (uint32_t i = 0; i < BLOCK; i++, w++, d += dd) {
        v2 x = *xp++, t = vsplat(0);
        if (ok || (uint32_t)(d >> FRAC) + 2 <= ef + i) t = tapv(line, ECHO_MASK, (w << FRAC) - (uint32_t)d);
        line[w & ECHO_MASK] = W(vlimit(vadd(vmul(x, sv), vmul(t, fv)), k));
        sv = vadd(sv, sd);
        fv = vadd(fv, fd);
        *y++ = vadd(vshl(x, -2), vshl(t, -2));              /* half scale (the return doubles it) */
        pk |= W(vabs(t));
    }
    return pk;
}

/* Comb: a feedback comb tuned to P1 (C1 .. C6), its feedback bipolar on P2, soft-limited in the loop. */
static void comb_render(State *s, const Ctx *c, v2 *y, uint32_t *peak)
{
    __typeof__(s->fx.ec) *e = &s->fx.ec;
    uint32_t inc = opz_note_inc(24 + ((c->p1b * 61) >> 8));
    int32_t D = (int32_t)(opz_div_one_by(inc >> 8) << 7);    /* 2^46 / inc: frames per cycle, Q14 */
    int32_t d = e->d[0] ? e->d[0] : D, d1 = d + ((D - d) >> 3);   /* a pitch change glides (~15 ms) */
    if (absi(D - d1) < (1 << 7)) d1 = D;
    int32_t dd = (d1 - d) >> 6, send = e->send, ds = send_step(s), df;
    int32_t f = mul15(c->b2 >> 16, 31130), fq = fb_ramp(&e->fb, f * 65536, &df);
    v2 k = vsplat(absi(f) >> 2), sv = vsplat(send), sd = vsplat(ds), fv = vsplat(fq >> 16), fd = vsplat(df >> 16);
    if (all_valid(s, d, d1)) *peak = comb_loop(s, c, y, d, dd, sv, sd, fv, fd, k, 1);
    else *peak = comb_loop(s, c, y, d, dd, sv, sd, fv, fd, k, 0);
    e->d[0] = d1;
    e->send = send + ds * BLOCK;
    e->span = (uint32_t)d1 >> FRAC;
}

/* Modulation: chorus (P2 left of centre, deeper to the left) or flanger (from the centre, more feedback to the right),
 * its sweep on P1 (0.05 .. 10 Hz). The chorus as a Juno's: a triangle sweeping left and right in antiphase, as deep as
 * keeps the pitch within +-6 cents (+-25 full left) at any rate, the wet darkened; the flanger's right channel a
 * quarter turn behind. Crossing the centre dips to the dry signal and switches there. Inlined with constant `fed`
 * (the flanger, its feedback f Q31 stepping by df; else the chorus), `ok` (every tap already written) and `ramp` (the
 * send moving). */
#define CH_DEV      7456500                 /* the chorus's pitch bend near the centre: 6 cents (2^(6/1200) - 1, Q31) */
#define CH_DEEP     31235000                /* full left: 25 cents */
#define CH_CENTRE   (441 << FRAC)           /* its delay: 10 ms */
#define CH_DMAX     (309 << FRAC)           /* swept 7 ms each way at the most (slow rates bend less) */
static inline __attribute__((always_inline)) void mod_loop(State *s, const Ctx *c, v2 *y, int32_t dl, int32_t ddl,
                                                           int32_t dr, int32_t ddr, int32_t f, int32_t df, v2 k,
                                                           const int fed, const int ok, const int ramp)
{
    uint32_t *line = s->mem->echo, w = s->epos, ef = s->efill;
    int32_t send = s->fx.ec.send, ds = ramp ? send_step(s) : 0;
    v2 g = vsplat(11469), sv = vsplat(send), sd = vsplat(ds);   /* 0.7 each at half scale (the return doubles it) */
    v2 fv = vsplat(f >> 16), fd = vsplat(df >> 16);
    v2 lp = V(s->fx.ec.lp), kw = vsplat(0x5000);             /* the chorus's wet, darkened (~7 kHz) */
    const v2 *xp = c->x;
    for (uint32_t i = 0; i < BLOCK; i++, w++, dl += ddl, dr += ddr) {
        v2 x = *xp++, t = vsplat(0);
        uint32_t now = w << FRAC;
        if (ok || (uint32_t)((dl > dr ? dl : dr) >> FRAC) + 2 <= ef + i)
            t = vpair(vl(tapv(line, ECHO_MASK, now - (uint32_t)dl)), vr(tapv(line, ECHO_MASK, now - (uint32_t)dr)));
        v2 u = vmul(x, sv);
        if (ramp) sv = vadd(sv, sd);
        if (fed) {
            u = vlimit(vadd(u, vmul(t, fv)), k);
            fv = vadd(fv, fd);
        }
        line[w & ECHO_MASK] = W(u);
        if (!fed) t = lp = vadd(lp, vmul(vsub(t, lp), kw));
        *y++ = vadd(vmul(x, g), vmul(t, g));
    }
    s->fx.ec.send = send + ds * BLOCK;
    if (!fed) s->fx.ec.lp = W(lp);
}

static void mod_render(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.ec) *e = &s->fx.ec;
    int alt = c->b2 >= 0;
    if (alt != e->alt) {                                     /* across the centre: switch once unheard */
        if (c->dry) {
            e->alt = (uint8_t)alt;
            e->d[0] = e->d[1] = 0;
            e->fb = 0;
            e->lp = 0;
        }
        s->dip = !c->dry;
    } else {
        s->dip = 0;
    }
    uint32_t inc = opz_mul_u32_shr16(4870, opz_exp2_q16(opz_mul_q31(c->q1, RATE_OCT)));   /* 0.05 .. 10 Hz */
    int32_t centre, depth, fb = 0, df;
    if (!e->alt) {                                           /* chorus: a bend of dev at the rate: dev / (4 f) deep */
        int32_t dev = CH_DEV + opz_mul_q31(c->b2 < 0 ? -c->b2 : 0, CH_DEEP - CH_DEV);
        centre = CH_CENTRE;
        depth = (int32_t)(opz_mul_u32_shr16((uint32_t)dev, opz_div_one_by(inc)) >> 2);
        if (depth > CH_DMAX) depth = CH_DMAX;
    } else {                                                 /* flanger: 3 ms, swept 2.8 ms, feedback to 90 % */
        centre = 132 << FRAC;
        depth = 123 << FRAC;
        fb = mul15((c->b2 > 0 ? c->b2 : 0) >> 16, 29491);
    }
    int32_t f = fb_ramp(&e->fb, fb * 65536, &df);
    v2 k = vsplat(fb >> 2);
    e->lfo += inc * BLOCK;
    int32_t dl = e->d[0] ? e->d[0] : centre, dr = e->d[1] ? e->d[1] : centre;
    int32_t l1, r1;
    if (!e->alt) {                                           /* the chorus: a triangle, the sides in antiphase */
        int32_t sw = opz_mul_q31((fract32)((tri(e->lfo) - 16384) * 131072), depth);
        l1 = centre + sw;
        r1 = centre - sw;
    } else {
        l1 = centre + opz_mul_q31(opz_sine(e->lfo), depth);
        r1 = centre + opz_mul_q31(opz_sine(e->lfo + 0x40000000u), depth);
    }
    int32_t ddl = (l1 - dl) >> 6, ddr = (r1 - dr) >> 6;
    int ok = all_valid(s, dl > dr ? dl : dr, l1 > r1 ? l1 : r1), ramp = send_step(s) != 0;
    if (!ok || ramp) {
        if (e->alt) mod_loop(s, c, y, dl, ddl, dr, ddr, f, df, k, 1, 0, 1);
        else mod_loop(s, c, y, dl, ddl, dr, ddr, 0, 0, k, 0, 0, 1);
    } else if (e->alt) {
        mod_loop(s, c, y, dl, ddl, dr, ddr, f, df, k, 1, 1, 0);
    } else {
        mod_loop(s, c, y, dl, ddl, dr, ddr, 0, 0, k, 0, 1, 0);
    }
    e->d[0] = l1;
    e->d[1] = r1;
}

/* The reverse delay's n frames into the line (the input and the reversed repeats r, in y, half scale), y the output
 * (half scale: the signal at dv, stepping by dd, the repeats at half its level). */
static inline __attribute__((always_inline)) uint32_t revdelay_write(uint32_t *line, uint32_t w, const v2 *x, v2 *y,
                                                                     uint32_t n, v2 *svp, v2 sd, v2 *fvp, v2 fd,
                                                                     v2 *lpp, int32_t *ppp, int32_t dp, v2 kv,
                                                                     v2 *dvp, v2 dd, const int pong)
{
    int32_t pp = *ppp;
    uint32_t pk = 0;
    v2 lp = *lpp, k = vsplat(0x5000), dv = *dvp, sv = *svp, fv = *fvp;
    while (n) {                                              /* runs that never wrap the line */
        uint32_t wi = w & ECHO_MASK, m = n < ECHO - wi ? n : ECHO - wi;
        uint32_t *wp = line + wi;
        for (const v2 *end = x + m; x < end; pp += dp) {
            v2 r = *y;
            if (pong != 1) lp = vadd(lp, vmul(vsub(r, lp), k));   /* the repeats darken (the dark side) */
            *wp++ = W(vlimit(echo_in(*x, lp, r, sv, fv, pp, pong), kv));
            *y++ = vadd(vmul(*x++, dv), vhalf(r));
            dv = vadd(dv, dd);
            sv = vadd(sv, sd);
            fv = vadd(fv, fd);
            pk |= W(vabs(r));
        }
        w += m;
        n -= m;
    }
    *svp = sv;
    *fvp = fv;
    *ppp = pp;
    *lpp = lp;
    *dvp = dv;
    return pk;
}

/* The reverse delay's still n frames (nothing ramping, no glide), as delay_run with the repeats r in y. */
static inline __attribute__((always_inline)) void revdelay_run(uint32_t *wp, const v2 *x, v2 *y, uint32_t n, v2 *lpp,
                                                               v2 sv, v2 fv, v2 dv, v2 kv, uint32_t *pkp,
                                                               const int pong, const int lim, const int peak)
{
    v2 lp = *lpp, k = vsplat(0x5000);
    uint32_t pk = *pkp;
    for (const v2 *end = x + n; x < end;) {
        v2 r = *y;
        if (pong != 1) lp = vadd(lp, vmul(vsub(r, lp), k));
        v2 u = echo_in(*x, lp, r, sv, fv, 0, pong);
        *wp++ = W(lim ? vlimit(u, kv) : u);
        *y++ = vadd(vmul(*x++, dv), vhalf(r));
        if (peak) pk |= W(vabs(r));
    }
    *lpp = lp;
    *pkp = pk;
}

static __attribute__((noinline)) uint32_t revdelay_fast(uint32_t *line, uint32_t w, const v2 *x, v2 *y, uint32_t n,
                                                        v2 *lpp, v2 sv, v2 fv, v2 dv, v2 kv, int pong, int lim,
                                                        int peak)
{
    uint32_t pk = 0;
    while (n) {                                              /* runs that never wrap the line */
        uint32_t wi = w & ECHO_MASK, m = n < ECHO - wi ? n : ECHO - wi;
        uint32_t *wp = line + wi;
        int v = (pong ? 4 : 0) + (lim ? 2 : 0) + (peak ? 1 : 0);
        switch (v) {
        case 0: revdelay_run(wp, x, y, m, lpp, sv, fv, dv, kv, &pk, 0, 0, 0); break;
        case 1: revdelay_run(wp, x, y, m, lpp, sv, fv, dv, kv, &pk, 0, 0, 1); break;
        case 2: revdelay_run(wp, x, y, m, lpp, sv, fv, dv, kv, &pk, 0, 1, 0); break;
        case 3: revdelay_run(wp, x, y, m, lpp, sv, fv, dv, kv, &pk, 0, 1, 1); break;
        case 4: revdelay_run(wp, x, y, m, lpp, sv, fv, dv, kv, &pk, 1, 0, 0); break;
        case 5: revdelay_run(wp, x, y, m, lpp, sv, fv, dv, kv, &pk, 1, 0, 1); break;
        case 6: revdelay_run(wp, x, y, m, lpp, sv, fv, dv, kv, &pk, 1, 1, 0); break;
        default: revdelay_run(wp, x, y, m, lpp, sv, fv, dv, kv, &pk, 1, 1, 1); break;
        }
        x += m;
        y += m;
        w += m;
        n -= m;
    }
    return pk;
}

/* Reverse delay: two grains read the line backwards from its newest frame, a chunk (P1) each, half a chunk apart; P2
 * as the delay's: a single reversed echo at the centre, more feedback to either side (darker to the left, ping-pong to
 * the right), then only the reversed repeats. */
static void revdelay_render(State *s, const Ctx *c, v2 *y, uint32_t *peak)
{
    __typeof__(s->fx.ec) *e = &s->fx.ec;
    uint32_t *line = s->mem->echo, pk = 0;
    uint32_t len = ticks(c, ZONE(k_revdelay, c->p1b));
    if (len > ECHO / 2) len = ECHO / 2;
    int32_t send = e->send, ds = send_step(s), df, pp = e->pp, dp = 0, fq, dq;
    echo_side(c, &fq, &dq);
    int32_t f = fb_ramp(&e->fb, fq * 65536, &df);
    int pong = (c->b2 > 0) != (pp == Q15) ? 2 : c->b2 > 0;
    if (pong == 2) dp = ((pp ? 0 : Q15) - pp) >> 6;
    int32_t kl = mul15(fq, FB_LIMIT);
    v2 lp = V(e->lp), kv = vsplat(kl), dv, dd;
    v2 sv = vsplat(send >> 1), sd = vsplat(ds >> 1), fv = vsplat(f >> 16), fd = vsplat(df >> 16);
    int dq0 = e->dq;
    echo_mix(s, dq, &dv, &dd);
    int still = pong != 2 && !(ds >> 1) && !(df >> 16) && dq0 == e->dq, tail = s->mode != M_ON;
    for (uint32_t done = 0; done < BLOCK;) {
        int first = e->g[0].left <= 0 && e->g[1].left <= 0;
        for (int gi = 0; gi < 2; gi++) {
            Grain *g = &e->g[gi];
            if (g->left > 0) continue;
            grain_set(g, (s->epos - 1) << FRAC, -UNITY, len, s->efill >= len + 2 ? Q15 : 0);
            if (gi && first) grain_stagger(g);               /* the first pair: half a chunk apart */
        }
        uint32_t n = BLOCK - done;
        if (n > (uint32_t)e->g[0].left) n = (uint32_t)e->g[0].left;
        if (n > (uint32_t)e->g[1].left) n = (uint32_t)e->g[1].left;
        grains_run(e->g, line, ECHO_MASK, y + done, n);
        uint32_t w = s->epos;
        if (still) pk |= revdelay_fast(line, w, c->x + done, y + done, n, &lp, sv, fv, dv, kv, pong, kl != 0, tail);
        else if (pong == 0)
            pk |= revdelay_write(line, w, c->x + done, y + done, n, &sv, sd, &fv, fd, &lp, &pp, dp, kv, &dv, dd, 0);
        else if (pong == 1)
            pk |= revdelay_write(line, w, c->x + done, y + done, n, &sv, sd, &fv, fd, &lp, &pp, dp, kv, &dv, dd, 1);
        else
            pk |= revdelay_write(line, w, c->x + done, y + done, n, &sv, sd, &fv, fd, &lp, &pp, dp, kv, &dv, dd, 2);
        w += n;
        s->epos = w;
        s->efill = s->efill + n < ECHO ? s->efill + n : ECHO;
        e->g[0].left -= (int32_t)n;
        e->g[1].left -= (int32_t)n;
        done += n;
    }
    e->send = send + ds * BLOCK;
    e->lp = W(lp);
    if (pong == 2) e->pp = pp > Q15 / 2 ? Q15 : 0;
    e->span = 2 * len;
    *peak = pk << 1;
}

/* ---- processors ---------------------------------------------------------------------------------------------- */

/* Gater: the gater engine's windows on P1's tenths: hold (open while the note lasts), 1/2 (each step's first half),
 * 3/2 (a hold, then the next step's first half) on both sides, the same on the left side only (the right cut), on the
 * right only, then silence; steps from the note's start. A release counts as at the end of the step it falls in (within
 * a tick and a block of an edge: on it), so a 1/2 plays its step out and a 3/2 the next step's half; then closed, in
 * gate mode to that step's end (and the tracks pass), latched until the next note (loop: a note as long as its cycle).
 * P2 the edges: hard (1 ms) at the centre; a swell to the left (at 0 rising over the whole window and falling over the
 * whole closed part); a release to the right (rising hard, falling over up to the closed part). Moving to another side
 * dips to the dry signal and switches there. */
#define GT_HELD     0xffffu
enum { GW_HOLD, GW_HALF, GW_3HALF, GW_SILENCE };

/* n samples of both sides' envelopes, rising (on) or falling, onto y. Inlined with constant `onl`, `onr` and `one`
 * (both sides on one envelope: they move together and are equal). */
static inline __attribute__((always_inline)) const v2 *gate_run(const v2 *x, v2 *y, uint32_t n, fract32 *el,
                                                                fract32 *er, fract32 up, fract32 down, const int onl,
                                                                const int onr, const int one)
{
    fract32 l = *el, r = *er;
    for (v2 *end = y + n; y < end;) {
        if (onl) l = opz_add_q31(l, up);                     /* rising: saturates at 1 */
        else l = l - down < 0 ? 0 : l - down;                /* falling to 0 */
        if (one) {
            *y++ = vmul_h(*x++, l);
            continue;
        }
        if (onr) r = opz_add_q31(r, up);
        else r = r - down < 0 ? 0 : r - down;
        *y++ = vmul(*x++, vpair(l >> 16, r >> 16));
    }
    *el = l;
    *er = one ? l : r;
    return x;
}

static void gater_render(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.gt) *g = &s->fx.gt;
    int zone = (c->p1b * 10) >> 8;
    s->dip = 0;
    if (zone != g->zone) {                                   /* sides: 0 both, 1 left, 2 right (silence: both) */
        int was = g->zone >= 9 ? 0 : g->zone >= 6 ? 2 : g->zone >= 3, to = zone >= 9 ? 0 : zone >= 6 ? 2 : zone >= 3;
        if (was == to || c->dry) g->zone = (uint8_t)zone;
        else s->dip = 1;
    }
    int z = g->zone, side = z >= 9 ? 0 : z >= 6 ? 2 : z >= 3, win = z >= 9 ? GW_SILENCE : z - 3 * side;
    uint32_t S = ticks(c, 24), H = S >> 1;
    if (S < 2 * BLOCK) S = 2 * BLOCK, H = BLOCK;
    if (s->held || s->pm == PM_LOOP) {
        g->kend = GT_HELD;                                   /* held (again: mono carries on, the windows reopen) */
    } else if (g->kend == GT_HELD) {                         /* released: the end of its step */
        g->kend = g->sp <= (c->tick_q8 >> 8) + BLOCK ? g->k : g->k + 1u;
    }
    uint32_t lo = win == GW_HALF ? H : S, lc = win == GW_3HALF ? H : win == GW_HALF ? S - H : S;   /* open, closed */
    uint32_t ka = EDGE, kr = EDGE;
    if (c->b2 < 0) {
        ka = (uint32_t)opz_mul_q31(-c->b2, (fract32)lo);
        kr = (uint32_t)opz_mul_q31(-c->b2, (fract32)lc);
    } else {
        kr = (uint32_t)opz_mul_q31(c->b2, (fract32)lc);
    }
    if (ka < EDGE) ka = EDGE;
    if (kr < EDGE) kr = EDGE;
    if (ka != g->ka) g->ka = ka, g->up = (fract32)opz_div_one_by(ka);      /* the edges' steps, when they change */
    if (kr != g->kr) g->kr = kr, g->down = (fract32)opz_div_one_by(kr);
    const v2 *x = c->x;
    for (v2 *o = y, *end = y + BLOCK; o < end;) {            /* runs to the next half step, each without a branch */
        if (g->sp >= S) g->sp = 0, g->k += g->k < 0xfffe;
        uint32_t k = g->k, ke = g->kend, n = (g->sp < H ? H : S) - g->sp, left = (uint32_t)(end - o);
        int on = win == GW_HOLD ? ke == GT_HELD
               : win == GW_HALF ? g->sp < H && k < ke
               : win == GW_3HALF ? k < ke || (k == ke && g->sp < H) : 0;
        if (n > left) n = left;
        g->sp += n;
        int l = on && side != 2, r = on && side != 1;
        if (l == r && g->env[0] == g->env[1]) {              /* both sides as one */
            if (l) x = gate_run(x, o, n, &g->env[0], &g->env[1], g->up, g->down, 1, 1, 1);
            else x = gate_run(x, o, n, &g->env[0], &g->env[1], g->up, g->down, 0, 0, 1);
        } else if (l && r) x = gate_run(x, o, n, &g->env[0], &g->env[1], g->up, g->down, 1, 1, 0);
        else if (l) x = gate_run(x, o, n, &g->env[0], &g->env[1], g->up, g->down, 1, 0, 0);
        else if (r) x = gate_run(x, o, n, &g->env[0], &g->env[1], g->up, g->down, 0, 1, 0);
        else x = gate_run(x, o, n, &g->env[0], &g->env[1], g->up, g->down, 0, 0, 0);
        o += n;
    }
    g->done = g->kend != GT_HELD && g->k >= g->kend + (win == GW_3HALF);
}

/* Tremolo (P2 left) into auto-pan (P2 right), half each at the centre; the gains glide across the block. */
static void tremolo_render(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.tr) *tr = &s->fx.tr;
    tr->phase += inc_of(ticks(c, ZONE(k_trem, c->p1b))) * BLOCK;
    fract32 pan = (c->b2 >> 1) + 0x40000000, depth = OPZ_ONE - pan;
    fract32 mc = opz_sine(tr->phase + 0x40000000u), ms = opz_sine(tr->phase);
    fract32 dip = opz_mul_q31(depth, 0x3fffffff - (mc >> 1));    /* (1 - cos) / 2 */
    fract32 gl = OPZ_ONE - dip - opz_mul_q31(pan, ms > 0 ? ms : 0);
    fract32 gr = OPZ_ONE - dip - opz_mul_q31(pan, ms < 0 ? opz_sub_q31(0, ms) : 0);
    int32_t l = tr->g[0], r = tr->g[1], dl = (gl - l) >> 6, dr = (gr - r) >> 6;
    for (uint32_t i = 0; i < BLOCK; i++, l += dl, r += dr) y[i] = vmul(c->x[i], vpair(l >> 16, r >> 16));
    tr->g[0] = gl;
    tr->g[1] = gr;
}

/* log2(x) in octaves, Q16, for x >= 2: its mantissa through a cubic, within 0.0013 octave (0.008 dB). */
static int32_t log2_q16(uint32_t x)
{
    uint32_t y = x >> 1;
    int n = opz_norm32((int32_t)y);
    fract32 t = (fract32)(((y << n) - 0x40000000u) << 1);  /* the mantissa - 1, Q31 */
    fract32 p = opz_add_q31(opz_mul_q31(177804528, t), -631116703);
    p = opz_add_q31(opz_mul_q31(p, t), 1528466315);
    return ((31 - n) << 16) + (opz_mul_q31(p, t) >> 14);   /* Q30 -> Q16 */
}

/* A gain m / 2^31 x 2^e, m in [1/4, 1) (a product of two in [1/2, 1)). */
typedef struct Gain { fract32 m; int e; } Gain;

static Gain gain_q16(uint32_t q16)
{
    Gain g = { 0, 0 };
    if (q16 < 2) return g;
    int n = opz_norm32((int32_t)(q16 >> 1));                /* q16 < 2^32: halved first, m in [1/2, 1) */
    g.m = (fract32)((q16 >> 1) << n);
    g.e = 16 - n;
    return g;
}

static Gain gain_mul(Gain a, Gain b)
{
    Gain g = { opz_mul_q31(a.m, b.m), a.e + b.e };
    return g;
}

/* 2^oct, oct Q16 (>= 0). */
static Gain gain_oct(int32_t oct)
{
    Gain g = gain_q16(opz_exp2_q16(oct & 0xffff));
    g.e += oct >> 16;
    return g;
}

/* a and b on a common exponent (returned): a's mantissa, and its step per sample to b's over the block. */
static int gain_ramp(Gain a, Gain b, fract32 *m, int32_t *dm)
{
    int e = a.e > b.e ? a.e : b.e, da = e - a.e, db = e - b.e;
    fract32 ma = da > 31 ? 0 : a.m >> da, mb = db > 31 ? 0 : b.m >> db;
    *m = ma;
    *dm = (mb - ma) >> 6;
    return e;
}

/* The drive P2 asks of the model (octaves, Q16): 0 .. the tweak's dB; the folder half of it (20 folds at 60 dB). */
static int32_t drive_of(const Ctx *c, int zone)
{
    int32_t oct = opz_mul_q31(c->q2, clampi(opz_tweak(OPZ_TWEAK_DRIVE), 12, 72) * DB_OCT);
    return zone == Z_FOLD ? oct >> 1 : oct;
}

static void distortion_start(State *s, const Ctx *c, int fresh)
{
    __typeof__(s->fx.ds) *d = &s->fx.ds;
    if (!fresh) return;                                      /* a restart: the same model, its estimates kept */
    d->zone = (uint8_t)(c->p1b >> 6);
    d->oct = drive_of(c, d->zone);
    d->agc = 0;
}

/* The RAT's filter at the drive o (octaves of G, Q16; ph3's knob_rat): A and B in ab's halves, C's mantissa in cc's
 * high half and its shift (0 .. 4) in its low half. */
static void rat_coefs(int32_t o, fract32 *ab, fract32 *cc)
{
    o = o < 0 ? 0 : o > (15 << 15) - 1 ? (15 << 15) - 1 : o;
    int32_t p = o < 65536 ? o << 2 : o + (3 << 16), f = (p & 32767) >> 1;   /* rows Q15, f Q14 */
    const uint16_t *r = &k_rat[(p >> 15) * 3];
    int32_t v[3];
    for (int k = 0; k < 3; k++) v[k] = (r[k] << 15) + opz_mul16(r[k + 3] - r[k], f);   /* Q30 */
    int32_t cv = v[2], cs = 4;
    while (cs && cv < (1 << 29)) cv <<= 1, cs--;
    *ab = (fract32)((uint32_t)(v[0] >> 15) << 16 | (uint32_t)(v[1] >> 15));
    *cc = (fract32)((uint32_t)(cv >> 15) << 16 | (uint32_t)cs);
}

/* The RAT's gain stage on one channel of x into y: its input x the level and a quarter of D's mantissa (g Q15,
 * stepping by dg, then 2^e: an exact product, shifted saturating), its filter, then everything else of D and the
 * quarter in one shift (us, saturating: the clip). The device runs it as one hardware loop of 21 instructions (GCC's
 * spilled the coefficients); the C below is the same, operation for operation. */
static inline __attribute__((always_inline)) void rat_chan(__typeof__(((Fx *)0)->ds) *d, const v2 *x, v2 *y,
                                                           const int ch, fract32 ab, fract32 cc, int us, int32_t g,
                                                           int32_t dg, int e)
{
    const lane16 *u = (const lane16 *)x + ch;
    lane16 *v = (lane16 *)y + ch;
    fract32 lp = d->m1[ch], sb = d->m2[ch];
#if defined(__bfin__)
    /* gu: g in the high half, us in the low; ge: dg and e; the lanes 4 bytes apart */
    uint32_t gu = (uint32_t)(uint16_t)g << 16 | (uint16_t)us, ge = (uint32_t)(uint16_t)dg << 16 | (uint16_t)e;
    int32_t st = 4, n = BLOCK;
    fract32 t0, t1;
    __asm__ volatile(
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: %[t0] = W[%[u] ++ %[st]] (X);\n\t"
        "%[t0] = %[t0].L * %[gu].H;\n\t"                              /* a = x g 2^e */
        "%[t0] = ASHIFT %[t0] BY %[ge].L (S);\n\t"
        "A1 = %[ab].H * %[sb].L (M), A0 = %[ab].H * %[sb].H;\n\t"     /* lp += A sb */
        "A1 = A1 >>> 15;\n\t"
        "%[t1] = (A0 += A1);\n\t"
        "%[lp] = %[lp] + %[t1] (S);\n\t"
        "%[t0] = %[t0] - %[lp] (S);\n\t"                              /* hp = a - lp - B sb */
        "A1 = %[ab].L * %[sb].L (M), A0 = %[ab].L * %[sb].H;\n\t"
        "A1 = A1 >>> 15;\n\t"
        "%[t1] = (A0 += A1);\n\t"
        "%[t0] = %[t0] - %[t1] (S);\n\t"
        "A1 = %[cc].H * %[t0].L (M), A0 = %[cc].H * %[t0].H;\n\t"     /* sb += C hp 2^cs */
        "A1 = A1 >>> 15;\n\t"
        "%[t1] = (A0 += A1);\n\t"
        "%[t1] = ASHIFT %[t1] BY %[cc].L (S);\n\t"
        "%[sb] = %[sb] + %[t1] (S);\n\t"
        "%[t0] = %[lp] + %[sb] (S);\n\t"                              /* out (lp + sb) 2^us */
        "%[t0] = ASHIFT %[t0] BY %[gu].L (S);\n\t"
        "W[%[v] ++ %[st]] = %[t0].H;\n"
        "2: %[gu].H = %[gu].H + %[ge].H (S);"
        : [t0] "=&d"(t0), [t1] "=&d"(t1), [lp] "+d"(lp), [sb] "+d"(sb), [gu] "+d"(gu), [u] "+a"(u), [v] "+a"(v)
        : [ab] "d"(ab), [cc] "d"(cc), [ge] "d"(ge), [st] "a"(st), [n] "a"(n)
        : "A0", "A1", "LC1", "LT1", "LB1", "memory");
#else
    int cs = (int16_t)cc;
    v2 gv = vsplat(g), dgv = vsplat(dg);
    for (uint32_t i = 0; i < BLOCK; i++, u += 2, v += 2, gv = vadd(gv, dgv)) {
        fract32 a = shl_s(opz_mul16(*u, vl(gv)), e);
        lp = opz_add_q31(lp, mul_coef(ab, sb));
        fract32 hp = opz_sub_q31(opz_sub_q31(a, lp), mul_lo(ab, sb));
        sb = opz_add_q31(sb, opz_shl_q31(mul_coef(cc, hp), cs));
        *v = (int16_t)(opz_shl_q31(opz_add_q31(lp, sb), us) >> 16);
    }
#endif
    d->m1[ch] = lp;
    d->m2[ch] = sb;
}

/* The wavefolder: sin(pi/2 x G), G the level's and the drive's gain (Q15, stepping by dG) unclipped: the phase wraps,
 * it folds on. */
static void dist_fold(const v2 *x, v2 *y, uint32_t G, int32_t dG)
{
    const fract32 *sine = s_cb->g_sine;
    for (uint32_t i = 0; i < BLOCK; i++, G += (uint32_t)dG) {
        uint32_t pl = (uint32_t)vl(x[i]) * G, pr = (uint32_t)vr(x[i]) * G;
        y[i] = vpair(sine[pl >> 19] >> 16, sine[pr >> 19] >> 16);
    }
}

/* A gain as both halves of a vector (Q15) and its step per frame: m (Q31) to m + 64 dm, x 2^e. */
static inline v2 vgain(fract32 m) { return vsplat(m >> 16); }
static inline v2 vstep(fract32 m, int32_t dm) { return vsplat((((m + dm * 64) >> 16) - (m >> 16)) >> 6); }

/* A model on both channels at once into y: the input scaled by the level (gl x 2^el) for the overdrive; the drive's
 * gain g (stepping by dg) x 2^e before the clip, g2 (dg2) x 2^e2 after it. Inlined with constant `model`:
 *   overdrive (a Tube Screamer): the clean signal plus its part above 720 Hz times D - 1, soft clipped: the bass stays
 *     clean, the mids break up;
 *   distortion (a ProCo RAT): rat_chan's clipped gain stage (in y), then the diodes' knee u + (u - u^3) / 4;
 *   fuzz (a Big Muff): two stages of sqrt(D), the soft clip then a hard one (the saturating shift), then its tone
 *     stack at noon: half a low-pass at 408 Hz plus half a high-pass at 1.85 kHz, a 9 dB scoop around 870 Hz. */
static inline __attribute__((always_inline)) void dist_vec(__typeof__(((Fx *)0)->ds) *d, const v2 *x, v2 *y, v2 gl,
                                                           int el, v2 g, v2 dg, int e, v2 g2, v2 dg2, int e2,
                                                           const int model)
{
    if (model == Z_OVER) {
        v2 hp = V((uint32_t)d->m1[0]), hx = V((uint32_t)d->m1[1]), k = vsplat(TS_HP);
        for (uint32_t i = 0; i < BLOCK; i++, g = vadd(g, dg)) {
            v2 h = vhalf(vshl(vmul(x[i], gl), el));          /* the input at its level (peaks 0.7), halved */
            hp = vmulr(vadd(hp, vsub(h, hx)), k);            /* its part above 720 Hz */
            hx = h;
            y[i] = vadd(vhalf(vshape(vshl(vmul(hp, g), e + 1))), h);
        }
        d->m1[0] = (fract32)W(hp);
        d->m1[1] = (fract32)W(hx);
    } else if (model == Z_DIST) {
        for (uint32_t i = 0; i < BLOCK; i++) {
            v2 u = y[i];
            y[i] = vadd(u, vshl(vsub(u, vmul(vmul(u, u), u)), -2));
        }
    } else {
        v2 lo = V(d->lo), lh = V(d->lh), klo = vsplat(BM_LO), khi = vsplat(BM_HI);
        for (uint32_t i = 0; i < BLOCK; i++, g = vadd(g, dg), g2 = vadd(g2, dg2)) {
            v2 o = vhalf(vshl(vmul(vshape(vmul(vshl(x[i], e), g)), g2), e2));   /* shifted first (it clips) */
            lo = vadd(lo, vmul(vsub(o, lo), klo));
            lh = vadd(lh, vmul(vsub(o, lh), khi));
            y[i] = vadd(vsub(o, lh), lo);
        }
        d->lo = W(lo);
        d->lh = W(lh);
    }
}

/* The darkening: a one-pole low-pass (kt, Q15) on y in place, at half scale (no overflow); with `knee`, y first through
 * the RAT's diodes' knee u + (u - u^3) / 4. */
static inline __attribute__((always_inline)) void dist_dark(__typeof__(((Fx *)0)->ds) *d, v2 *y, int32_t kt,
                                                            const int knee)
{
    v2 lp = V(d->tone), k = vsplat(kt);
    for (uint32_t i = 0; i < BLOCK; i++) {
        v2 o = y[i];
        if (knee) o = vadd(o, vshl(vsub(o, vmul(vmul(o, o), o)), -2));
        lp = vadd(lp, vmul(vsub(vhalf(o), lp), k));
        y[i] = vshl(lp, 1);
    }
    d->tone = W(lp);
}

/* One path's weighted energy, every 4th frame of a, scaled by g x 2^e to a quarter of the output's level: BS.1770's
 * two high-passes at 38 Hz (their low-passes h in Q31, stepped every 16th frame), then a shelf +4 dB above 1.5 kHz
 * (its low-pass k): near enough for a ratio. Without `full` only the high-passes step (the other path's block). */
static int32_t weigh(const v2 *a, v2 g, int e, uint32_t *k, fract32 h[2][2], int full)
{
    v2 kv = V(*k), kl = vsplat(KW_LP), kg = vsplat(KW_GAIN);
    int32_t se = 0;
    for (uint32_t j = 0; j < BLOCK; j += 16) {
        v2 b0 = vshl(vmul(a[j], g), e);
        for (int ch = 0; ch < 2; ch++) {                     /* the high-passes' low-passes, at a 16th of the rate */
            fract32 x = (ch ? vr(b0) : vl(b0)) * 65536, h1 = opz_sub_q31(x, h[0][ch]);
            h[0][ch] = opz_add_q31(h[0][ch], mul_coef(KW_HP, h1));
            h[1][ch] = opz_add_q31(h[1][ch], mul_coef(KW_HP, opz_sub_q31(h1, h[1][ch])));
        }
        if (!full) continue;
        v2 hv = vpair(opz_add_q31(h[0][0], h[1][0]) >> 16, opz_add_q31(h[0][1], h[1][1]) >> 16);
        for (uint32_t i = j; i < j + 16; i += 4) {
            v2 b = vsub(vshl(vmul(a[i], g), e), hv);
            kv = vadd(kv, vmul(vsub(b, kv), kl));
            b = vadd(b, vmul(vsub(b, kv), kg));
            se += ((vl(b) * vl(b)) >> 3) + ((vr(b) * vr(b)) >> 3);   /* up to 2^30.4 a block (the shelf: 0.56) */
        }
    }
    *k = W(kv);
    return se;
}

/* Distortion: P1 the model by quarters (ph3's overdrive, distortion and fuzz, and a wavefolder), each darker across
 * its quarter (open, then 16 kHz .. 700 Hz); P2 the drive, 0 .. 60 dB (the "drive" tweak) counted from the signal's
 * own level (a peak follower: its peaks reach the clip at 0, 60 dB past it at 255, whatever the tracks' level). An
 * auto gain matches the effect's weighted loudness to the input's over ~190 ms (fast after a start or a model change,
 * held below -54 dBFS), so the drive and the tone change the sound, not the level, and a heavy drive still sustains;
 * a gate fades it out below -60 dBFS. A DC blocker after it (asymmetric clips). A new model dips to the dry signal and
 * starts there. */
static void distortion_render(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.ds) *d = &s->fx.ds;
    int zone = c->p1b >> 6;
    if (zone != d->zone) {
        if (c->dry) {                                        /* unheard: the new model from rest */
            d->zone = (uint8_t)zone;
            d->m1[0] = d->m1[1] = d->m2[0] = d->m2[1] = 0;
            d->tone = d->lo = d->lh = d->ky = 0;
            d->dch = d->dcx = 0;
            opz_clear(d->hy, sizeof(d->hy));
            d->ex = d->ey = 0;
            d->n = 0;
            d->oct = drive_of(c, zone);
        }
        s->dip = !c->dry;
    } else {
        s->dip = 0;
    }
    zone = d->zone;

    /* the darkening: open at the quarter's start, then a one-pole low-pass from 16 kHz down to 700 Hz */
    int32_t pos = clampi(c->p1b - (zone << 6), 0, 63), kt = Q15;
    if (pos) {
        uint32_t oct = (uint32_t)(63 - pos) * 4757u;           /* 4.5 octaves over 62 steps, Q16 */
        int32_t w = (int32_t)opz_mul_u32_shr16(9430, opz_exp2_q16((int32_t)oct));   /* w log2(e) at 700 Hz x 2^oct */
        kt = (int32_t)((65536 - opz_exp2_q16(-w)) >> 1);       /* 1 - e^-w */
        if (kt > Q15) kt = Q15;
    }

    /* the level: the block's peak at once, a 1.5 s release, -50 dBFS at least; the input scaled by 0.7 / level */
    v2 pk = vsplat(0);
    for (uint32_t i = 0; i < BLOCK; i += 2) pk = vmax(pk, vabs(c->x[i]));   /* every other frame: near enough */
    int32_t env = d->env - (d->env >> LVL_REL), p = vl(pk) > vr(pk) ? vl(pk) : vr(pk);
    if (env < p) env = p;
    if (env < LVL_FLOOR) env = LVL_FLOOR;
    d->env = env;
    int32_t lvl = log2_q16((uint32_t)env) - (15 << 16), gin = -NORM_OCT - lvl;   /* octaves: the level, 0.7 / it */
    Gain gl = gain_oct(gin);
    uint32_t lv = opz_exp2_q16(gin);                         /* the same in Q16 */

    /* the drive, gliding at most half an octave per block */
    int32_t o0 = d->oct, o1 = o0 + clampi(drive_of(c, zone) - o0, -DRIVE_GLIDE, DRIVE_GLIDE);
    d->oct = o1;
    int moving = o0 != o1;
    v2 glv = vgain(gl.m);
    if (zone == Z_FOLD) {
        uint32_t G0 = opz_mul_u32_shr16(opz_exp2_q16(o0) >> 1, lv), G1 = opz_mul_u32_shr16(opz_exp2_q16(o1) >> 1, lv);
        dist_fold(c->x, y, G0, ((int32_t)G1 - (int32_t)G0) >> 6);
    } else if (zone == Z_OVER) {                             /* (D - 1) on the part above 720 Hz */
        fract32 m;
        int32_t dm;
        int e = gain_ramp(gain_q16(opz_exp2_q16(o0) - 65536), gain_q16(opz_exp2_q16(o1) - 65536), &m, &dm);
        dist_vec(d, c->x, y, glv, gl.e, vgain(m), vstep(m, dm), clampi(e, -16, 14), glv, glv, 0, Z_OVER);
    } else if (zone == Z_DIST) {                             /* D's octaves after the filter, a quarter before */
        int k = (o0 > o1 ? o0 : o1) >> 16, dk = k - d->rk;
        if (d->n && dk) {                                    /* the filter's state to this block's scale */
            for (int ch = 0; ch < 2; ch++) {
                d->m1[ch] = dk > 0 ? d->m1[ch] >> dk : opz_shl_q31(d->m1[ch], -dk);
                d->m2[ch] = dk > 0 ? d->m2[ch] >> dk : opz_shl_q31(d->m2[ch], -dk);
            }
        }
        d->rk = (int8_t)k;
        Gain a = gain_mul(gl, gain_q16(opz_exp2_q16(o0 - (k << 16)) >> 2));
        Gain b = gain_mul(gl, gain_q16(opz_exp2_q16(o1 - (k << 16)) >> 2));
        fract32 m, ab, cc;
        int32_t dm;
        int e = clampi(gain_ramp(a, b, &m, &dm), -15, 15);
        int32_t g = vl(vgain(m)), dg = vl(vstep(m, dm));
        rat_coefs(o1, &ab, &cc);
        rat_chan(d, c->x, y, 0, ab, cc, k + 2, g, dg, e);
        rat_chan(d, c->x, y, 1, ab, cc, k + 2, g, dg, e);
        if (kt < Q15) dist_dark(d, y, kt, 1);               /* the knee and the darkening in one pass */
        else dist_vec(d, c->x, y, glv, 0, glv, glv, 0, glv, glv, 0, Z_DIST);
    } else {                                                 /* sqrt(D) into each stage */
        Gain h0 = gain_oct(o0 >> 1), h1 = gain_oct(o1 >> 1);
        fract32 m, m2;
        int32_t dm, dm2;
        int e = clampi(gain_ramp(gain_mul(gl, h0), gain_mul(gl, h1), &m, &dm), -15, 15);
        int e2 = clampi(gain_ramp(h0, h1, &m2, &dm2), -15, 15);
        dist_vec(d, c->x, y, glv, 0, vgain(m), vstep(m, dm), e, vgain(m2), vstep(m2, dm2), e2, Z_FUZZ);
    }
    if (kt < Q15 && zone != Z_DIST) dist_dark(d, y, kt, 0);

    /* the weighted energies at the output's level (a quarter): the input's, and the effect's scaled back by the level,
     * so the gain matches what goes out (the level's release included); one each block in turn, both on the first */
    Gain gb = gain_oct(lvl + NORM_OCT);
    int both = !d->ey, mx = both || !d->odd, my = both || d->odd;
    int32_t ex = weigh(c->x, vsplat(Q15), -2, &d->kx, d->hx, mx);
    int32_t ey = weigh(y, vgain(gb.m), gb.e - 2, &d->ky, d->hy, my);
    d->odd ^= 1;

    /* the auto gain: sqrt(input's / effect's loudness); the first measure taken as it is, then an average over the
     * blocks so far, up to 128 (32 while the drive moves); held below -54 dBFS */
    int32_t a0 = d->agc, a1 = a0, loud = p >= PK_OPEN;
    if (loud) {
        if (both) {
            if (ey > 0) d->ex = ex, d->ey = ey;
        } else {
            int k = 30 - opz_norm32(((int32_t)d->n >> 1) + 1);   /* each path every other block */
            if (k < 1) k = 1;
            if (k > AGC_SLOW - 1) k = AGC_SLOW - 1;
            if (moving && k > 4) k = 4;
            if (mx) d->ex += (ex - d->ex) >> k;
            if (my) d->ey += (ey - d->ey) >> k;
            if (d->ey < 1) d->ey = 1;
        }
        d->n = d->n < 255 ? d->n + 1 : 252;
        if (d->ey && (d->n < 16 || !(d->n & 3) || moving)) {   /* settled: every 4th block */
            a1 = clampi((log2_q16((uint32_t)d->ex | 2) - log2_q16((uint32_t)d->ey | 2)) >> 1, AGC_MIN, AGC_MAX);
            if (both) a0 = a1;                               /* the first: no ramp from the guess */
        }
    }
    d->agc = a1;

    /* the gate: open on a block above -54 dBFS, closing over 8 blocks once below -60 */
    int32_t g0 = d->gate;
    d->open = loud || (d->open && p >= PK_CLOSE);
    int32_t g1 = d->open ? Q15 : g0 > 4096 ? g0 - 4096 : 0;
    d->gate = g1;

    /* out: y x the auto gain x the gate (both ramped) x the level back (0.7: the clean signal's own) */
    Gain G0 = gain_oct(a0 + lvl + NORM_OCT), G1 = gain_oct(a1 + lvl + NORM_OCT);
    G0.m = opz_mul_q31(G0.m, g0 << 16);
    G1.m = opz_mul_q31(G1.m, g1 << 16);
    fract32 m;
    int32_t dm;
    int sh = clampi(gain_ramp(G0, G1, &m, &dm) + 1, -15, 15);
    v2 g = vgain(m), dg = vstep(m, dm), h = V(d->dch), x1 = V(d->dcx), r = vsplat(DC_R);
    for (uint32_t i = 0; i < BLOCK; i++, g = vadd(g, dg)) {   /* without its DC (asymmetric clips): at half scale */
        v2 xh = vhalf(y[i]);
        h = vmulr(vadd(h, vsub(xh, x1)), r);
        x1 = xh;
        y[i] = vshl(vmul(h, g), sh);
    }
    d->dch = W(h);
    d->dcx = W(x1);
}

/* Lofi: P1 the bits (12 .. 1) counted from the signal's own level (a peak follower, ~190 ms release): the same crush
 * at any level, never silent; P2 the sample rate, full at the centre, down to 1 kHz to either side: raw (sample and
 * hold, aliasing) to the left, smoothed to the right (two poles near the new rate's Nyquist, a vintage sampler's
 * filter; they follow the raw signal on the left, so a side change is continuous). The crush on 2 x 16 lanes:
 * scaled so the level is half scale (G = gm 2^gs), rounded to a multiple of 2^K by a mask (silence stays silent),
 * scaled back; K and G take the bits' whole and fractional parts. */
static void lofi_render(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.lf) *lf = &s->fx.lf;
    v2 m = vsplat(0);
    for (uint32_t i = 0; i < BLOCK; i++) m = vmax(m, vabs(c->x[i]));
    int32_t pk = vl(m) > vr(m) ? vl(m) : vr(m), env = lf->env - (lf->env >> 7);
    if (env < pk) env = pk;
    if (env < LOFI_FLOOR) env = LOFI_FLOOR;
    lf->env = env;
    fract32 p = c->q1;                                       /* bits 1 + 11 (1 - p) (1 - 3/4 p): even steps */
    int32_t bits = 65536 + opz_mul_q31(opz_mul_q31(OPZ_ONE - p, OPZ_ONE - (p >> 1) - (p >> 2)), 11 << 16);
    int32_t whole = (bits + 0xffff) >> 16, K = 15 - whole;   /* the level at 2^(14 - frac): 2^(bits - 1) steps */
    uint32_t G = opz_mul_u32_shr16(opz_div_one_by((uint32_t)env), opz_exp2_q16(bits - (whole << 16))) >> 1;   /* Q16 */
    int n = opz_norm32((int32_t)G), gs = 15 - n;
    fract32 g31 = (fract32)(G << n);                         /* G = g31 / 2^31 x 2^gs, g31 in [1/2, 1) */
    int32_t im = opz_recip_q31(g31) >> 16;                   /* 1 / (2 g31) */
    v2 gm = vsplat(g31 >> 16), iv = vsplat(im > Q15 ? Q15 : im), half = vsplat(1 << (K - 1));
    uint32_t mask = (0xffffu << K) & 0xffffu;
    mask |= mask << 16;
    uint32_t inc = opz_exp2_q16(-opz_mul_q31(absi(c->b2), 357826));   /* log2(44.1) octaves down, Q16 of a sample */
    uint32_t acc = lf->acc, hold = lf->hold, ks = (inc * 5u) >> 2;   /* the poles at ~0.4 x the new rate */
    v2 k = vsplat(c->b2 > 0 && ks < Q15 ? (int32_t)ks : Q15), l0 = V(lf->lp[0]), l1 = V(lf->lp[1]);
    for (uint32_t i = 0; i < BLOCK; i++) {
        acc += inc;
        if (acc >= 0x10000u) {
            acc -= 0x10000u;
            uint32_t q = W(vadd(vshl(vmul(vshl(c->x[i], gs - 1), gm), 1), half)) & mask;
            hold = W(vshl(vmul(V(q), iv), 1 - gs));
        }
        l0 = vadd(l0, vmul(vsub(V(hold), l0), k));
        l1 = vadd(l1, vmul(vsub(l0, l1), k));
        y[i] = c->b2 > 0 ? l1 : V(hold);
    }
    lf->acc = acc;
    lf->hold = hold;
    lf->lp[0] = W(l0);
    lf->lp[1] = W(l1);
}

/* Ring modulation by a sine, P1 20 Hz .. 4 kHz, gliding over a bar by P2 (down left, up right, up to 3 octaves). */
static void ringmod_render(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.rm) *rm = &s->fx.rm;
    uint32_t bar = ticks(c, 384);
    fract32 u = s->t >= bar ? OPZ_ONE : (fract32)(s->t * opz_div_one_by(bar));
    int32_t oct = opz_mul_q31(c->q1, RATE_OCT) + opz_mul_q31(opz_mul_q31(c->b2, u), 3 << 16);
    uint32_t inc = opz_mul_u32_shr16(20 * HZ_INC, opz_exp2_q16(oct)), ph = rm->phase;
    const fract32 *sine = s_cb->g_sine;
    for (uint32_t i = 0; i < BLOCK; i++, ph += inc) {
        v2 r = vmul(c->x[i], vsplat(sine15(sine, ph)));
        y[i] = vadd(vadd(r, vshl(r, -2)), vshl(r, -3));      /* x 1.375: the power ring modulation halves */
    }
    rm->phase = ph;
}

/* One sample of the allpass pair (the two chains as the two lanes), the even or the odd chain's states. */
static inline v2 hilbert(v2 a, uint32_t *xs, uint32_t *ys)
{
    for (int j = 0; j < 4; j++) {                            /* y = a^2 (x + y[n-2]) - x[n-2], rounded: no DC */
        v2 o = vsub(vmulr(vadd(a, V(ys[j])), V(k_hil[j])), V(xs[j]));
        xs[j] = W(a);
        ys[j] = W(o);
        a = o;
    }
    return a;
}

/* One output sample of the frequency shifter from the pair's output `a` (chain 1 in the low lane): chain 1 a sample
 * late (`re`) is 90 degrees behind chain 2, so re cos + im sin is the input moved up by the phase's rate. */
static inline int32_t rotate(v2 a, int32_t *re, const fract32 *sine, uint32_t ph)
{
    int32_t out = mul15(*re, sine15(sine, ph + 0x40000000u)) + mul15(vr(a), sine15(sine, ph));
    *re = vl(a);
    return opz_clamp15(out * 2);
}

/* Frequency shifter (mono): the sum through Niemitalo's 90-degree allpass pair (the two chains as the two lanes; each
 * section y = a^2 (x + y[n-2]) - x[n-2], so even and odd samples run separate states), rotated by the shift (P2,
 * +-2 kHz, finer near the centre), the output fed back (P1, up to 90 %) through a soft limit as deep as the feedback
 * (a cubic, 2/3 of full scale at the most). Half scale inside and out. */
/* The shifter's input sample: the mono sum, with `fed` the output fed back and soft-limited (without, both terms are
 * 0: the same bits). */
static inline __attribute__((always_inline)) int32_t fshift_in(v2 x, int32_t prev, int32_t fb, int32_t kq, const int fed)
{
    int32_t m = ((vl(x) + vr(x)) >> 1);
    if (!fed) return opz_clamp15(m);
    m = opz_clamp15(m + mul15(prev, fb >> 16));
    return m - mul15(mul15(mul15(m, m), m), kq);
}

/* The shifter's block, the allpass states z in the state. Inlined with constant `fed`. */
static inline __attribute__((always_inline)) void fshift_loop(const v2 *x, v2 *y, uint32_t (*z)[4], const fract32 *sine,
                                                              uint32_t ph, uint32_t inc, int32_t fb, int32_t df,
                                                              int32_t kq, int32_t *prevp, int32_t *rep, const int fed)
{
    int32_t prev = *prevp, re = *rep;
    for (const v2 *end = x + BLOCK; x < end; x += 2, y += 2) {
        int32_t m = fshift_in(x[0], prev, fb, kq, fed);
        prev = rotate(hilbert(vsplat(m >> 1), z[0], z[1]), &re, sine, ph);
        y[0] = vsplat(prev >> 1);
        ph += inc;
        fb += df;
        m = fshift_in(x[1], prev, fb, kq, fed);
        fb += df;
        prev = rotate(hilbert(vsplat(m >> 1), z[2], z[3]), &re, sine, ph);
        y[1] = vsplat(prev >> 1);
        ph += inc;
    }
    *prevp = prev;
    *rep = re;
}

static __attribute__((noinline)) void fshift_render(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.rm) *rm = &s->fx.rm;
    uint32_t (*z)[4] = rm->hil;                              /* even x, even y, odd x, odd y: 4 sections each */
    const fract32 *sine = s_cb->g_sine;
    int32_t hz = opz_mul_q31(opz_mul_q31(c->b2, opz_abs_q31(c->b2)), 2000);
    uint32_t inc = (uint32_t)(hz * HZ_INC), ph = rm->phase;
    int32_t fq = mul15(c->q1 >> 16, 29491), kq = mul15(fq, 12136);   /* the limit: 1/3 at 90 % */
    int32_t df, fb = fb_ramp(&rm->g, fq * 65536, &df), prev = rm->fb, re = rm->hil_d;
    if (fb || df) fshift_loop(c->x, y, z, sine, ph, inc, fb, df, kq, &prev, &re, 1);
    else fshift_loop(c->x, y, z, sine, ph, inc, fb, df, kq, &prev, &re, 0);
    rm->phase = ph + inc * BLOCK;
    rm->fb = prev;
    rm->hil_d = re;
}

/* Filter: a sweep over P1 of a low-pass closing from 15 kHz to 150 Hz (P2 left, more resonance to the left) or a
 * high-pass opening from 20 Hz to 6 kHz (right); P1's first eighth static, P2 the cutoff (a DJ filter: open at the
 * centre); crossing the centre dips to the dry signal and switches there. A trapezoidal state-variable filter
 * (Zavalishin's, Simper's form): stable at any cutoff at the sample rate. With g = tan(w), s, c = sin w, cos w and
 * D = 1 / (1 + k s c): v1 = c^2 D ic1 + s c D v3, v2 = ic2 + g v1. Q31 states at an eighth of full scale (headroom for
 * the resonance), Q15 coefficients (g / 4: up to 2.6 at 16 kHz). A sweep's input comes down as its resonance goes up
 * (-6 dB at the most), the output at half scale. */
static inline __attribute__((always_inline)) void tpt(fract32 x, fract32 *c1, fract32 *c2, fract32 a1, fract32 a2,
                                                      fract32 g4, fract32 k2, fract32 *out, const int hp)
{
    fract32 v1 = opz_add_q31(mul_coef(a1, *c1), mul_coef(a2, opz_sub_q31(x, *c2)));
    fract32 v2 = opz_add_q31(*c2, opz_shl_q31(mul_coef(g4, v1), 2));
    *c1 = opz_sub_q31(opz_shl_q31(v1, 1), *c1);
    *c2 = opz_sub_q31(opz_shl_q31(v2, 1), *c2);
    *out = hp ? opz_sub_q31(opz_sub_q31(x, opz_shl_q31(mul_coef(k2, v1), 1)), v2) : v2;
}

/* One channel's block through the filter, its lane read at u and written at v (half scale: the return doubles it).
 * A channel at a time keeps its states and the coefficients in registers. Inlined with constant `hp`. On the device
 * one hardware loop with every value in a data register: the four coefficients' high halves (all mul_coef reads)
 * packed two to a register; the host runs the same arithmetic in C. */
static inline __attribute__((always_inline)) void tpt_pass(const lane16 *u, lane16 *v, fract32 *st, fract32 a1,
                                                           fract32 a2, fract32 g4, fract32 k2, const int hp)
{
    fract32 c1 = st[0], c2 = st[1];
#if defined(__bfin__)
    uint32_t ac = ((uint32_t)a1 & 0xffff0000u) | ((uint32_t)a2 >> 16), gk = ((uint32_t)g4 & 0xffff0000u) | ((uint32_t)k2 >> 16);
    int32_t stp = 4, n = BLOCK;
    fract32 t0, t1, t2, t3;
#define TPT_HEAD                                                                                                        \
    "LSETUP (1f, 2f) LC1 = %[n];\n"                                                                                    \
    "1: %[t0] = W[%[u] ++ %[st]] (X);\n\t"                                                                             \
    "%[t0] <<= 13;\n\t"                                                     /* x */                                    \
    "%[t1] = %[t0] - %[c2] (S);\n\t"                                        /* x - c2 */                               \
    "A1 = %[ac].H * %[c1].L (M), A0 = %[ac].H * %[c1].H;\n\t"               /* a1 c1 */                                \
    "A1 = A1 >>> 15;\n\t"                                                                                              \
    "%[t2] = (A0 += A1);\n\t"                                                                                          \
    "A1 = %[ac].L * %[t1].L (M), A0 = %[ac].L * %[t1].H;\n\t"               /* a2 (x - c2) */                          \
    "A1 = A1 >>> 15;\n\t"                                                                                              \
    "%[t1] = (A0 += A1);\n\t"                                                                                          \
    "%[t2] = %[t2] + %[t1] (S);\n\t"                                        /* v1 */                                   \
    "A1 = %[gk].H * %[t2].L (M), A0 = %[gk].H * %[t2].H;\n\t"               /* g4 v1 */                                \
    "A1 = A1 >>> 15;\n\t"                                                                                              \
    "%[t1] = (A0 += A1);\n\t"                                                                                          \
    "%[t1] = %[t1] << 2 (S);\n\t"                                                                                      \
    "%[t3] = %[c2] + %[t1] (S);\n\t"                                        /* v2 */                                   \
    "%[t1] = %[t2] << 1 (S);\n\t"                                                                                      \
    "%[c1] = %[t1] - %[c1] (S);\n\t"                                        /* c1 = 2 v1 - c1 */                       \
    "%[t1] = %[t3] << 1 (S);\n\t"                                                                                      \
    "%[c2] = %[t1] - %[c2] (S);\n\t"                                        /* c2 = 2 v2 - c2 */
#define TPT_TAIL                                                                                                        \
    "%[t3] >>>= 14;\n\t"                                                    /* out, clamped to +-32767 */              \
    "%[t1] = -32767 (X);\n\t"                                                                                          \
    "%[t3] = MAX(%[t3], %[t1]);\n\t"                                                                                   \
    "%[t1] = 32767 (X);\n\t"                                                                                           \
    "%[t3] = MIN(%[t3], %[t1]);\n"                                                                                     \
    "2: W[%[v] ++ %[st]] = %[t3].L;"
#define TPT_OPS                                                                                                         \
    : [t0] "=&d"(t0), [t1] "=&d"(t1), [t2] "=&d"(t2), [t3] "=&d"(t3), [c1] "+d"(c1), [c2] "+d"(c2), [u] "+a"(u),     \
      [v] "+a"(v)                                                                                                     \
    : [ac] "d"(ac), [gk] "d"(gk), [st] "a"(stp), [n] "a"(n)                                                           \
    : "A0", "A1", "LC1", "LT1", "LB1", "memory"
    if (hp)
        __asm__ volatile(TPT_HEAD
                         "A1 = %[gk].L * %[t2].L (M), A0 = %[gk].L * %[t2].H;\n\t"   /* x - 2 k2 v1 - v2 */
                         "A1 = A1 >>> 15;\n\t"
                         "%[t1] = (A0 += A1);\n\t"
                         "%[t1] = %[t1] << 1 (S);\n\t"
                         "%[t0] = %[t0] - %[t1] (S);\n\t"
                         "%[t3] = %[t0] - %[t3] (S);\n\t" TPT_TAIL TPT_OPS);
    else
        __asm__ volatile(TPT_HEAD TPT_TAIL TPT_OPS);
#undef TPT_HEAD
#undef TPT_TAIL
#undef TPT_OPS
#else
    for (const lane16 *end = u + 2 * BLOCK; u < end; u += 2, v += 2) {
        fract32 o;
        tpt(*u * 8192, &c1, &c2, a1, a2, g4, k2, &o, hp);
        *v = (lane16)opz_clamp15(o >> 14);
    }
#endif
    st[0] = c1;
    st[1] = c2;
}

/* The filter's block, inlined with constant `hp` and `trim` (the input scaled by gv, Q15, stepping by gd: into y first,
 * which each channel's pass then reads and overwrites in place). */
static inline __attribute__((always_inline)) void tpt_loop(const Ctx *c, v2 *y, fract32 *st, fract32 a1, fract32 a2,
                                                           fract32 g4, fract32 k2, v2 gv, v2 gd, const int hp,
                                                           const int trim)
{
    const v2 *x = c->x;
    if (trim) {
#if defined(__bfin__)
        const v2 *xi = x;                                    /* a hardware loop (GCC's is a branch here) */
        v2 *yo = y, t;
        int32_t n = BLOCK;
        __asm__ volatile("LSETUP (1f, 2f) LC1 = %[n];\n"
                         "1: %[t] = [%[x]++];\n\t"
                         "%[t].L = %[t].L * %[g].L, %[t].H = %[t].H * %[g].H (T);\n\t"
                         "[%[y]++] = %[t];\n"
                         "2: %[g] = %[g] +|+ %[d] (S);"
                         : [t] "=&d"(t), [g] "+d"(gv), [x] "+a"(xi), [y] "+a"(yo)
                         : [d] "d"(gd), [n] "a"(n)
                         : "LC1", "LT1", "LB1", "memory");
#else
        for (uint32_t i = 0; i < BLOCK; i++, gv = vadd(gv, gd)) y[i] = vmul(x[i], gv);
#endif
        x = y;
    }
    tpt_pass((const lane16 *)x, (lane16 *)y, st, a1, a2, g4, k2, hp);
    tpt_pass((const lane16 *)x + 1, (lane16 *)y + 1, st + 2, a1, a2, g4, k2, hp);
}

static void filter_render(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.fl) *fl = &s->fx.fl;
    int hp = c->b2 >= 0;
    if (hp != fl->hp) {
        if (c->dry) {
            fl->hp = (uint8_t)hp;
            opz_clear(fl->st, sizeof(fl->st));
        }
        s->dip = !c->dry;
    } else {
        s->dip = 0;
    }
    hp = fl->hp;
    fract32 res = hp ? (c->b2 > 0 ? c->b2 : 0) : (c->b2 < 0 ? -c->b2 : 0), u = fl->u;
    uint32_t len = ZONE(k_sweep, c->p1b);
    int32_t in = Q15;                                        /* the input's scale, Q15 */
    if (!len) {                                              /* static: P2's distance from the centre is the cutoff's */
        u = fl->u = res;                                     /* (a sweep from here goes on from it), a mild bump */
        res = STATIC_RES;
    } else {
        fl->u = advance(u, BLOCK, ticks(c, len));
        in -= res >> 17;                                     /* down to -6 dB at full resonance */
    }
    int32_t in0 = fl->in ? fl->in : in;
    v2 gv = vsplat(in0), gd = vsplat((in - in0) >> 6);
    fl->in = in;
    uint32_t inc = hp ? opz_mul_u32_shr16(20 * HZ_INC, opz_exp2_q16(opz_mul_q31(u, 537395)))           /* 8.2 oct */
                      : opz_mul_u32_shr16(15000 * HZ_INC >> 4, opz_exp2_q16(4 * 65536 - opz_mul_q31(u, 437256)));
    if (inc > 0x5c71c71cu) inc = 0x5c71c71cu;                /* 16 kHz */
    fract32 sn = opz_sine(inc >> 1), cs = opz_sine((inc >> 1) + 0x40000000u);   /* w = pi f / fs */
    fract32 k2 = 0x5a82799a - opz_mul_q31(res, 0x50000000);  /* k / 2: Q 0.71 .. 6.7 */
    fract32 sc = opz_mul_q31(sn, cs), d = opz_recip_q31(0x40000000 + opz_mul_q31(k2, sc));   /* 1 / (1 + k s c) */
    fract32 a1 = opz_mul_q31(opz_mul_q31(cs, cs), d), a2 = opz_mul_q31(sc, d);
    int32_t n = opz_norm32(cs);                              /* g / 4 = s / 4c (c >= 0.41: n <= 1) */
    fract32 g4 = (fract32)((opz_mul_u32_shr16((uint32_t)sn, (uint32_t)opz_recip_q31(cs << n) >> 15) << n) >> 1);
    int trim = in != Q15 || in0 != Q15;
    if (hp && trim) tpt_loop(c, y, fl->st, a1, a2, g4, k2, gv, gd, 1, 1);
    else if (hp) tpt_loop(c, y, fl->st, a1, a2, g4, k2, gv, gd, 1, 0);
    else if (trim) tpt_loop(c, y, fl->st, a1, a2, g4, k2, gv, gd, 0, 1);
    else tpt_loop(c, y, fl->st, a1, a2, g4, k2, gv, gd, 0, 0);
}

/* ---- the effect's life ---------------------------------------------------------------------------------------- */

/* Start the effect `type` (fresh: from the dry signal, its states cleared) or restart it in place (the same key). */
static void fx_start(State *s, const Ctx *c, int type, int fresh)
{
    if (fresh) {
        opz_clear(&s->fx, sizeof(s->fx));
        s->cur = (uint8_t)type;
        s->lim = 0;                                          /* it fades in from the dry signal */
    }
    s->t = 0;
    s->need = 0;
    s->dip = 0;
    switch (type) {
    case T_RETRIGGER: case T_ROLL: case T_REVERSER: case T_SHUFFLER:
        slicer_start(s, c, fresh);
        break;
    case T_TAPESTOP: case T_BACKSPIN: case T_SCRATCH: case T_SLOW:
        vari_start(s, c, fresh);
        break;
    case T_STRETCHER: case T_FREEZE: case T_PITCH:
        grains_start(s, c, fresh);
        break;
    case T_MODULATION: case T_DELAY: case T_REVDELAY: case T_COMB:
        echo_start(s, c, fresh);
        break;
    case T_GATER:
        s->fx.gt.sp = 0;
        s->fx.gt.k = 0;
        s->fx.gt.kend = GT_HELD;
        s->fx.gt.done = 0;
        if (fresh) {
            s->fx.gt.env[0] = s->fx.gt.env[1] = OPZ_ONE;
            s->fx.gt.zone = (uint8_t)((c->p1b * 10) >> 8);
        }
        break;
    case T_TREMOLO:
        s->fx.tr.phase = 0;
        if (fresh) s->fx.tr.g[0] = s->fx.tr.g[1] = OPZ_ONE;
        break;
    case T_DISTORTION:
        distortion_start(s, c, fresh);
        break;
    case T_FILTER:
        s->fx.fl.hp = c->b2 >= 0;
        break;
    default:
        break;
    }
}

/* A key asks for `type` (T_NONE: the dry signal). */
static void request(State *s, const Ctx *c, int type)
{
    s->want = (uint8_t)type;
    if (type != T_NONE && type == s->cur && type != T_FILTER) {   /* the same effect: again from here */
        fx_start(s, c, type, 0);
        s->mode = M_ON;
        s->pending = 0;
    } else if (s->cur == T_NONE) {
        if (type != T_NONE) {
            fx_start(s, c, type, 1);
            s->mode = M_ON;
        }
        s->pending = 0;
    } else {
        s->pending = 1;                                      /* fade the playing one out first */
        s->mode = M_ON;
    }
}

/* Random: a draw when its key is struck, held for the note: an effect (by the keys' chance) with its own P1/P2, or
 * none. */
static int draw(State *s, uint32_t chance, uint32_t seed)
{
    uint32_t h = hash32(s->rstep++ * 0x9e3779b9u + seed * 0x85ebca6bu + 1);
    int type = T_NONE;
    if ((h & 0xff) < chance || chance == 255) {
        int32_t sum = 0;
        for (int k = 0; k < OPZ_TABLE_KEYS_ROWS; k++) {
            int t = type_of(k);
            if (t != T_NONE && t != T_RANDOM) sum += clampi(opz_table(KEYS, k, CHANCE), 0, 100);
        }
        int32_t pick = (int32_t)((((h >> 8) & 0xffff) * (uint32_t)sum) >> 16);
        for (int k = 0; k < OPZ_TABLE_KEYS_ROWS && sum; k++) {
            int t = type_of(k);
            if (t == T_NONE || t == T_RANDOM) continue;
            pick -= clampi(opz_table(KEYS, k, CHANCE), 0, 100);
            if (pick < 0) {
                type = t;
                break;
            }
        }
    }
    h = hash32(h);
    s->rp1 = (uint8_t)h;
    s->rp2 = (uint8_t)(h >> 8);
    return type;
}

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = sizeof(Mem);
    return 1;
}

/* When the tape switches to this plug (interrupts masked): the state only; the ring fills as it plays. */
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->track = (uint8_t)track;
    s->mem = track == OPZ_TRACK_TAPE ? (Mem *)mem : 0;
    if (s->mem) {                                            /* the limiter's reference: from the input to come */
        s->mem->ref[0] = s->mem->ref[1] = 0;
        s->mem->refn = 0;
        s->mem->duck0 = 0;
    }
}

/* A note on the tape track (a key, or a step of its sequence): it takes over at the next block. 255 follows init when
 * the plug is selected: not a key. Velocity 0 is a note still held, sent again when another one is released. */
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
 * note's: the new one plays on (gater's rule). */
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

/* The return's coefficients per channel, Q31: a = gain x balance, b = a x (1 - ducker), w = ducker x a x the key's
 * gain / 2. */
typedef struct Mix {
    fract32 a[2], b[2], w[2];
} Mix;

static inline v2 vcoef(const fract32 *k) { return vpair(k[0] >> 16, k[1] >> 16); }

/* The fade's smoothstep smooth15(f) for the six ways a fade crosses a block (s->fade moves by halves: 0, 0x3fffffff,
 * 0x40000000, OPZ_ONE; f Q15 from f0 >> 16 stepping by df): both lanes of a word per sample, so a fade block reads
 * its gains instead of computing them. Generated from smooth15: the same bits. */
static const uint32_t k_fade[6][BLOCK] = {
    {0x00000000, 0x00060006, 0x00180018, 0x00360036, 0x005e005e, 0x00940094, 0x00d200d2, 0x011c011c,
     0x01700170, 0x01d001d0, 0x023a023a, 0x02ae02ae, 0x032a032a, 0x03b203b2, 0x04440444, 0x04de04de,
     0x05800580, 0x062e062e, 0x06e206e2, 0x07a007a0, 0x08660866, 0x09360936, 0x0a0c0a0c, 0x0aea0aea,
     0x0bd00bd0, 0x0cbe0cbe, 0x0db40db4, 0x0eb00eb0, 0x0fb20fb2, 0x10bc10bc, 0x11ce11ce, 0x12e412e4,
     0x14001400, 0x15241524, 0x164c164c, 0x177c177c, 0x18ae18ae, 0x19e819e8, 0x1b261b26, 0x1c6a1c6a,
     0x1db01db0, 0x1efe1efe, 0x204e204e, 0x21a221a2, 0x22fa22fa, 0x24582458, 0x25b825b8, 0x271a271a,
     0x28802880, 0x29ea29ea, 0x2b562b56, 0x2cc62cc6, 0x2e362e36, 0x2faa2faa, 0x31203120, 0x32983298,
     0x34103410, 0x358c358c, 0x37083708, 0x38843884, 0x3a023a02, 0x3b823b82, 0x3d023d02, 0x3e823e82},
    {0x40004000, 0x417e417e, 0x42fb42fb, 0x447a447a, 0x45f745f7, 0x47744774, 0x48f148f1, 0x4a6c4a6c,
     0x4be54be5, 0x4d5b4d5b, 0x4ed24ed2, 0x50475047, 0x51b951b9, 0x53285328, 0x54965496, 0x56015601,
     0x576a576a, 0x58ce58ce, 0x5a305a30, 0x5b915b91, 0x5ceb5ceb, 0x5e445e44, 0x5f965f96, 0x60e660e6,
     0x62336233, 0x63796379, 0x64bb64bb, 0x65f765f7, 0x672f672f, 0x68636863, 0x69916991, 0x6aba6aba,
     0x6bdc6bdc, 0x6cfa6cfa, 0x6e0f6e0f, 0x6f1f6f1f, 0x70297029, 0x712d712d, 0x72297229, 0x731f731f,
     0x740d740d, 0x74f274f2, 0x75d275d2, 0x76a876a8, 0x77777777, 0x783f783f, 0x78fd78fd, 0x79b479b4,
     0x7a627a62, 0x7b057b05, 0x7ba17ba1, 0x7c347c34, 0x7cbb7cbb, 0x7d3b7d3b, 0x7db07db0, 0x7e1b7e1b,
     0x7e7d7e7d, 0x7ed47ed4, 0x7f1f7f1f, 0x7f607f60, 0x7f977f97, 0x7fc27fc2, 0x7fe47fe4, 0x7ff77ff7},
    {0x7fff7fff, 0x7ffa7ffa, 0x7fea7fea, 0x7fcc7fcc, 0x7fa27fa2, 0x7f6e7f6e, 0x7f307f30, 0x7ee67ee6,
     0x7e907e90, 0x7e327e32, 0x7dc87dc8, 0x7d547d54, 0x7cd67cd6, 0x7c4e7c4e, 0x7bbe7bbe, 0x7b247b24,
     0x7a807a80, 0x79d479d4, 0x791e791e, 0x78607860, 0x779a779a, 0x76cc76cc, 0x75f475f4, 0x75167516,
     0x74307430, 0x73427342, 0x724c724c, 0x71507150, 0x704e704e, 0x6f446f44, 0x6e326e32, 0x6d1c6d1c,
     0x6c006c00, 0x6adc6adc, 0x69b469b4, 0x68846884, 0x67506750, 0x66186618, 0x64da64da, 0x63966396,
     0x624e624e, 0x61026102, 0x5fb25fb2, 0x5e5e5e5e, 0x5d045d04, 0x5ba85ba8, 0x5a485a48, 0x58e458e4,
     0x577e577e, 0x56145614, 0x54a854a8, 0x533a533a, 0x51c851c8, 0x50545054, 0x4ede4ede, 0x4d684d68,
     0x4bee4bee, 0x4a744a74, 0x48f848f8, 0x477a477a, 0x45fc45fc, 0x447c447c, 0x42fe42fe, 0x417e417e},
    {0x3fff3fff, 0x3e7f3e7f, 0x3cff3cff, 0x3b813b81, 0x3a013a01, 0x38833883, 0x37073707, 0x358b358b,
     0x340f340f, 0x32973297, 0x311f311f, 0x2fa92fa9, 0x2e352e35, 0x2cc32cc3, 0x2b552b55, 0x29e929e9,
     0x287f287f, 0x27192719, 0x25b525b5, 0x24552455, 0x22f922f9, 0x21a121a1, 0x204b204b, 0x1efb1efb,
     0x1daf1daf, 0x1c671c67, 0x1b251b25, 0x19e519e5, 0x18ad18ad, 0x17791779, 0x164b164b, 0x15211521,
     0x13ff13ff, 0x12e112e1, 0x11cb11cb, 0x10bb10bb, 0x0fb10fb1, 0x0ead0ead, 0x0db10db1, 0x0cbd0cbd,
     0x0bcf0bcf, 0x0ae90ae9, 0x0a090a09, 0x09330933, 0x08650865, 0x079d079d, 0x06e106e1, 0x062b062b,
     0x057f057f, 0x04db04db, 0x04410441, 0x03af03af, 0x03290329, 0x02ab02ab, 0x02370237, 0x01cd01cd,
     0x016f016f, 0x01190119, 0x00cf00cf, 0x00910091, 0x005d005d, 0x00330033, 0x00150015, 0x00030003},
    {0x3fff3fff, 0x417e417e, 0x42fe42fe, 0x447c447c, 0x45fc45fc, 0x477a477a, 0x48f848f8, 0x4a744a74,
     0x4bee4bee, 0x4d684d68, 0x4ede4ede, 0x50545054, 0x51c851c8, 0x533a533a, 0x54a854a8, 0x56145614,
     0x577e577e, 0x58e458e4, 0x5a485a48, 0x5ba85ba8, 0x5d045d04, 0x5e5e5e5e, 0x5fb25fb2, 0x61026102,
     0x624e624e, 0x63966396, 0x64da64da, 0x66186618, 0x67506750, 0x68846884, 0x69b469b4, 0x6adc6adc,
     0x6c006c00, 0x6d1c6d1c, 0x6e326e32, 0x6f446f44, 0x704e704e, 0x71507150, 0x724c724c, 0x73427342,
     0x74307430, 0x75167516, 0x75f475f4, 0x76cc76cc, 0x779a779a, 0x78607860, 0x791e791e, 0x79d479d4,
     0x7a807a80, 0x7b247b24, 0x7bbe7bbe, 0x7c4e7c4e, 0x7cd67cd6, 0x7d547d54, 0x7dc87dc8, 0x7e327e32,
     0x7e907e90, 0x7ee67ee6, 0x7f307f30, 0x7f6e7f6e, 0x7fa27fa2, 0x7fcc7fcc, 0x7fea7fea, 0x7ffa7ffa},
    {0x40004000, 0x3e823e82, 0x3d023d02, 0x3b823b82, 0x3a023a02, 0x38843884, 0x37083708, 0x358c358c,
     0x34103410, 0x32983298, 0x31203120, 0x2faa2faa, 0x2e362e36, 0x2cc62cc6, 0x2b562b56, 0x29ea29ea,
     0x28802880, 0x271a271a, 0x25b825b8, 0x24582458, 0x22fa22fa, 0x21a221a2, 0x204e204e, 0x1efe1efe,
     0x1db01db0, 0x1c6a1c6a, 0x1b261b26, 0x19e819e8, 0x18ae18ae, 0x177c177c, 0x164c164c, 0x15241524,
     0x14001400, 0x12e412e4, 0x11ce11ce, 0x10bc10bc, 0x0fb20fb2, 0x0eb00eb0, 0x0db40db4, 0x0cbe0cbe,
     0x0bd00bd0, 0x0aea0aea, 0x0a0c0a0c, 0x09360936, 0x08660866, 0x07a007a0, 0x06e206e2, 0x062e062e,
     0x05800580, 0x04de04de, 0x04440444, 0x03b203b2, 0x032a032a, 0x02ae02ae, 0x023a023a, 0x01d001d0,
     0x01700170, 0x011c011c, 0x00d200d2, 0x00940094, 0x005e005e, 0x00360036, 0x00180018, 0x00060006}
};

/* The gains for a block whose fade starts at f and steps by df (Q15), or NULL (computed then). */
static const uint32_t *fade_table(int32_t f, int32_t df)
{
    static const int16_t k_f[6] = { 0, 16384, 32767, 16383, 16383, 16384 }, k_d[6] = { 256, 255, -256, -256, 256, -256 };
    for (int k = 0; k < 6; k++)
        if (f == k_f[k] && df == k_d[k]) return k_fade[k];
    return 0;
}

/* vmix with the gain as a vector (both lanes g): vmix(a, b, g) = vmixv(a, b, vsplat(g)). */
static inline v2 vmixv(v2 a, v2 b, v2 g) { return vadd(a, vshl(vmul(vsub(vhalf(b), vhalf(a)), g), 1)); }

/* Two gains' high halves as a vector, (l >> 16, r >> 16) in one instruction. */
static inline v2 vhigh(fract32 l, fract32 r) { return V(pack_hi((uint32_t)r, (uint32_t)l)); }

/* A frame out as two Q31 samples, z a zero_reg(). The loops below walk pointers: GCC indexes their stack arrays by
 * recomputing the address before each access (a stall each on the Blackfin). */
static inline void put(fract32 *out, v2 o, uint32_t z)
{
    out[0] = (fract32)(W(o) << 16);
    out[1] = (fract32)hi_only(W(o), z);
}

/* The dry part shape(a x) - shape(b x): with the marked tracks' ducked dry signal through the bus shape it sums to
 * their undisturbed signal, whatever the ducker's step (b = 0 when the ducker is full). */
static inline v2 dry(v2 x, v2 a, v2 b, const int has_b)
{
    v2 o = vshape(vmul(x, a));
    return has_b ? vsub(o, vshape(vmul(x, b))) : o;
}

/* The effect's part shape(2 w y). */
static inline v2 wet(v2 y, v2 w) { return vshape(vshl(vmul(y, w), 1)); }

/* The effect with the dry signal the OS keeps on its bus (b x, the ducked tracks): shape(b x + 2 w y) - shape(b x).
 * With the bus's shape(b x) the main mix is shape(b x + 2 w y): the dry/wet blend through one soft clip, as the bus
 * would do it (two parts clipped apart, then summed, would pass full scale: +4 dB). */
static inline v2 alone(v2 x, v2 y, v2 b, v2 w, const int has_b)
{
    if (!has_b) return wet(y, w);
    v2 v = vmul(x, b), u = vadd(v, vshl(vmul(y, w), 1));
    v2 cu = vsub(u, vmul(vmul(u, u), u)), cv = vsub(v, vmul(vmul(v, v), v));   /* z - z^3: within +-0.385 */
    return vadd(vsub(u, v), vhalf(vsub(cu, cv)));            /* shape(z) = z + (z - z^3) / 2 */
}

/* The dry part crossfaded by g into the effect: mix(shape(a x), shape(b x + 2 w y), g) - shape(b x). */
static inline v2 mixed(v2 x, v2 y, v2 a, v2 b, v2 w, v2 g, const int has_b)
{
    if (!has_b) return vmixv(vshape(vmul(x, a)), wet(y, w), g);
    v2 bx = vmul(x, b);
    return vsub(vmixv(vshape(vmul(x, a)), vshape(vadd(bx, vshl(vmul(y, w), 1))), g), vshape(bx));
}

/* The step per sample from v0 to v1 across a block (both lanes, Q15): it ends up to 63 below v1, the next block's
 * start (-54 dB, for the ducked dry signal's cancellation). */
static inline v2 vramp(v2 v0, v2 v1) { return vpair((vl(v1) - vl(v0)) >> 6, (vr(v1) - vr(v0)) >> 6); }

/* The dry signal alone, a and b stepping by da and db. */
static inline __attribute__((always_inline)) void output_dry(const v2 *x, fract32 *out, v2 a, v2 b, v2 da, v2 db)
{
    uint32_t z = zero_reg();
    for (const v2 *end = x + BLOCK; x < end; out += 2, a = vadd(a, da), b = vadd(b, db)) put(out, dry(*x++, a, b, 1), z);
}

/* A crossfade between the dry signal and the effect, a, b and w stepping when `mv` (the gain's ramp, the ducker's, the
 * limiter's), its gains read from gt with `tab`. */
static inline __attribute__((always_inline)) void output_fade(const v2 *x, const v2 *y, fract32 *out, v2 a, v2 b, v2 w,
                                                              v2 da, v2 db, v2 dw, int32_t f, int32_t df,
                                                              const uint32_t *gt, const int has_b, const int tab,
                                                              const int mv)
{
    uint32_t z = zero_reg();
    for (const v2 *end = x + BLOCK; x < end; f += df, out += 2) {
        put(out, mixed(*x++, *y++, a, b, w, tab ? V(*gt++) : vsplat(smooth15(f)), has_b), z);
        if (mv) {
            a = vadd(a, da);
            b = vadd(b, db);
            w = vadd(w, dw);
        }
    }
}

/* The effect alone (alone()), b and w stepping when `mv`. */
static inline __attribute__((always_inline)) void output_alone(const v2 *x, const v2 *y, fract32 *out, v2 b, v2 w,
                                                               v2 db, v2 dw, const int has_b, const int mv)
{
    uint32_t z = zero_reg();
    for (const v2 *end = y + BLOCK; y < end; out += 2) {
        put(out, alone(has_b ? *x++ : w, *y++, b, w, has_b), z);
        if (mv) {
            if (has_b) b = vadd(b, db);
            w = vadd(w, dw);
        }
    }
}

/* The return, f (Q31) from f0 to f1 across the block; the coefficients from m0 to m1 (Q15 steps). */
static void output(const v2 *x, const v2 *y, fract32 *out, const Mix *m0, const Mix *m1, fract32 f0, fract32 f1, int fx)
{
    int32_t f = f0 >> 16, df = ((f1 >> 16) - f) >> 6;
    if (!fx) f0 = f1 = 0;
    v2 a = vcoef(m0->a), b = vcoef(m0->b), w = vcoef(m0->w);
    v2 da = vramp(a, vcoef(m1->a)), db = vramp(b, vcoef(m1->b)), dw = vramp(w, vcoef(m1->w));
    int hb = W(b) || W(db), mv = W(da) || W(db) || W(dw);
    const uint32_t *gt;
    uint32_t z = zero_reg();
    const v2 *end = x + BLOCK;
    if (!f0 && !f1) {                                        /* the dry signal alone */
        if (W(da) || W(db)) output_dry(x, out, a, b, da, db);
        else if (!W(b)) for (; x < end; out += 2) put(out, dry(*x++, a, b, 0), z);
        else for (; x < end; out += 2) put(out, dry(*x++, a, b, 1), z);
    } else if (f0 == OPZ_ONE && f1 == OPZ_ONE) {             /* the effect alone */
        if (hb) {
            if (W(db) || W(dw)) output_alone(x, y, out, b, w, db, dw, 1, 1);
            else output_alone(x, y, out, b, w, db, dw, 1, 0);
        } else if (W(dw)) {
            output_alone(x, y, out, b, w, db, dw, 0, 1);
        } else {
            output_alone(x, y, out, b, w, db, dw, 0, 0);
        }
    } else if (f0 != f1 && (gt = fade_table(f, df)) != 0) {
        if (mv) output_fade(x, y, out, a, b, w, da, db, dw, f, df, gt, 1, 1, 1);
        else if (!hb) output_fade(x, y, out, a, b, w, da, db, dw, f, df, gt, 0, 1, 0);
        else output_fade(x, y, out, a, b, w, da, db, dw, f, df, gt, 1, 1, 0);
    } else {
        output_fade(x, y, out, a, b, w, da, db, dw, f, df, 0, 1, 0, 1);
    }
}

/* The block in (Q31 frames): packed into the ring (r) and x; the peak of both lanes. On the Blackfin a hardware loop
 * of three bundles per frame (the loads and stores beside the pack, abs and max). */
static inline v2 take(const fract32 *in, uint32_t *r, v2 *x)
{
#if defined(__bfin__)
    uint32_t pk = 0, t0, t1, t2, t3, *xp = (uint32_t *)x;
    const fract32 *ip = in;
    int32_t n = BLOCK - 1;
    __asm__ volatile(
        "%[t2] = [%[ip]++];\n\t"
        "%[t0] = [%[ip]++];\n\t"
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: %[t3] = PACK (%[t0].H, %[t2].H) || %[t2] = [%[ip]++] || NOP;\n\t"
        "%[t1] = ABS %[t3] (V) || [%[r]++] = %[t3] || %[t0] = [%[ip]++];\n"
        "2: %[pk] = MAX (%[pk], %[t1]) (V) || [%[x]++] = %[t3] || NOP;\n\t"
        "%[t3] = PACK (%[t0].H, %[t2].H);\n\t"
        "%[t1] = ABS %[t3] (V) || [%[r]++] = %[t3] || NOP;\n\t"
        "%[pk] = MAX (%[pk], %[t1]) (V) || [%[x]++] = %[t3] || NOP;"
        : [t0] "=&d"(t0), [t1] "=&d"(t1), [t2] "=&d"(t2), [t3] "=&d"(t3), [pk] "+&d"(pk), [ip] "+b"(ip), [r] "+a"(r),
          [x] "+a"(xp)
        : [n] "a"(n)
        : "LC1", "LT1", "LB1", "memory");
    return V(pk);
#else
    const uint32_t *ip = (const uint32_t *)in;
    v2 pk = vsplat(0);
    for (v2 *xe = x + BLOCK; x < xe; ip += 2) {
        uint32_t w = pack_hi(ip[1], ip[0]);
        *r++ = w;
        *x++ = V(w);
        pk = vmax(pk, vabs(V(w)));
    }
    return pk;
#endif
}

/* No effect: the block into the ring, out zeroed; the peak of both lanes. On the Blackfin four bundles per frame. */
static inline v2 take_idle(const fract32 *in, uint32_t *r, fract32 *out)
{
#if defined(__bfin__)
    uint32_t pk = 0, z, t0, t1, t2, t3;
    const fract32 *ip = in;
    int32_t n = BLOCK - 1;
    __asm__ volatile(
        "%[z] = 0;\n\t"
        "%[t2] = [%[ip]++];\n\t"
        "%[t0] = [%[ip]++];\n\t"
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: %[t3] = PACK (%[t0].H, %[t2].H) || %[t2] = [%[ip]++] || NOP;\n\t"
        "%[t1] = ABS %[t3] (V) || [%[r]++] = %[t3] || %[t0] = [%[ip]++];\n\t"
        "%[pk] = MAX (%[pk], %[t1]) (V) || [%[o]++] = %[z] || NOP;\n"
        "2: [%[o]++] = %[z];\n\t"
        "%[t3] = PACK (%[t0].H, %[t2].H);\n\t"
        "%[t1] = ABS %[t3] (V) || [%[r]++] = %[t3] || NOP;\n\t"
        "%[pk] = MAX (%[pk], %[t1]) (V) || [%[o]++] = %[z] || NOP;\n\t"
        "[%[o]++] = %[z];"
        : [t0] "=&d"(t0), [t1] "=&d"(t1), [t2] "=&d"(t2), [t3] "=&d"(t3), [z] "=&d"(z), [pk] "+&d"(pk), [ip] "+b"(ip),
          [r] "+a"(r), [o] "+a"(out)
        : [n] "a"(n)
        : "LC1", "LT1", "LB1", "memory");
    return V(pk);
#else
    const uint32_t *ip = (const uint32_t *)in;
    v2 pk = vsplat(0);
    for (uint32_t *end = r + BLOCK; r < end; ip += 2, out += 2) {
        uint32_t w = pack_hi(ip[1], ip[0]);
        *r++ = w;
        pk = vmax(pk, vabs(V(w)));
        out[0] = out[1] = 0;
    }
    return pk;
#endif
}

/* The peak of both lanes of a block. On the Blackfin two bundles per frame. */
static inline uint32_t peak_of(const v2 *y)
{
#if defined(__bfin__)
    uint32_t pk = 0, t0, t1;
    const uint32_t *yp = (const uint32_t *)y;
    int32_t n = BLOCK - 1;
    __asm__ volatile(
        "%[t0] = [%[y]++];\n\t"
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: %[t1] = ABS %[t0] (V) || %[t0] = [%[y]++] || NOP;\n"
        "2: %[pk] = MAX (%[pk], %[t1]) (V);\n\t"
        "%[t1] = ABS %[t0] (V);\n\t"
        "%[pk] = MAX (%[pk], %[t1]) (V);"
        : [t0] "=&d"(t0), [t1] "=&d"(t1), [pk] "+&d"(pk), [y] "+b"(yp)
        : [n] "a"(n)
        : "LC1", "LT1", "LB1", "memory");
    v2 m = V(pk);
#else
    v2 m = vsplat(0);
    for (const v2 *end = y + BLOCK; y < end; y++) m = vmax(m, vabs(*y));
#endif
    return (uint32_t)(vl(m) > vr(m) ? vl(m) : vr(m));
}

/* The input's peak over the last 3 to 6 s (two windows of REF_WIN blocks, from this block's peak pk). The windows
 * turn only while no effect plays and the input sounds: a held effect, an echo's tail or a stop keep the peak of what
 * they play. */
static uint32_t input_ref(State *s, Mem *m, v2 pk)
{
    uint32_t p = (uint32_t)(vl(pk) > vr(pk) ? vl(pk) : vr(pk)), cur = m->ref[0] & Q15, prev = m->ref[1] & Q15;
    if (p > cur) cur = p;
    if (s->mode == M_IDLE && p > REF_QUIET && ++m->refn >= REF_WIN) {
        prev = cur;
        cur = p;
        m->refn = 0;
    }
    m->ref[0] = (uint16_t)cur;
    m->ref[1] = (uint16_t)prev;
    return cur > prev ? cur : prev;
}

/* The limiter: the effect at full level (trim x y) never peaks above the tracks it replaces (ref, their peak over the
 * last seconds) by more than the tweak's margin, between LIM_FLOOR and LIM_CEIL: the OS's master (its level, +5 dB
 * at 128) clips what the passthrough wouldn't. Its block is rendered before the return, so the reduction it needs is
 * known before it plays: reached across this block (w's ramp; the soft clip takes what the ramp's start lets through),
 * released by 1/64 per block. l: its gains at the block's start and end (OPZ_ONE: none, w untouched). */
static __attribute__((noinline)) void limiter(State *s, const v2 *y, int32_t trim, uint32_t ref, fract32 *l)
{
    uint32_t pk = peak_of(y);
    uint32_t tp = (pk * ((uint32_t)trim >> 14)) >> 16;       /* the peak x trim (Q30), Q15 */
    uint32_t top = (ref * opz_exp2_q16(clampi(opz_tweak(OPZ_TWEAK_MARGIN), 0, 6) * DB_OCT)) >> 16;
    top = top < LIM_FLOOR ? LIM_FLOOR : top > LIM_CEIL ? LIM_CEIL : top;
    uint32_t r0 = s->lim, r1 = r0 > 64 ? r0 - (r0 >> LIM_REL) : 0;
    if (tp > top) {
        uint32_t need = Q15 - ((top * opz_div_one_by(tp)) >> 16);
        if (need > r1) r1 = need;
    }
    s->lim = (uint16_t)r1;
    l[0] = r0 ? (fract32)((Q15 - r0) << 16) : OPZ_ONE;
    l[1] = r1 ? (fract32)((Q15 - r1) << 16) : OPZ_ONE;
}

/* The play mode and the notes, once per block (out of renderFX, whose inlined effects keep their registers): the
 * effect a note or loop's cycle asks for, or -1. pm: the play mode (lat: one that latches); step: in samples. */
static __attribute__((noinline)) int notes(State *s, int pm, int lat, int playing, uint32_t step, fract32 tp1,
                                           fract32 tp2)
{
    int loop = pm == PM_LOOP && (s->mode == M_ON || s->rnd) && !s->pending;
    int32_t g = s->trigger || loop ? s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_STEP, 0)) : 0;
    if (pm == PM_LOOP && s->pm != PM_LOOP) {                 /* loop begins: its cycle from here */
        s->lsteps = 0;
        s->last_step = (uint8_t)g;
        if (s->loopn) s->since = 0;
    }
    s->pm = (uint8_t)pm;
    if (!s->held && !s->loopn) {                             /* released: its length in steps, rounded, 1 .. 64 */
        uint32_t at = s->since < 64 * step ? s->since + (step >> 1) : 64 * step;
        uint32_t n = opz_mul_u32_shr16(at, opz_div_one_by(step)) >> 15;
        s->loopn = (uint8_t)(n < 1 ? 1 : n > 64 ? 64 : n);
    }
    int again = 0;                                           /* loop: the cycle's end, the note again */
    if (loop && !s->trigger) {
        if (!playing) {                                      /* stopped: the tempo's steps */
            if (s->since >= (uint32_t)(s->lsteps + 1) * step) s->lsteps++;
        } else if ((uint8_t)g != s->last_step && s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TICK, 0))) {
            s->lsteps++;                                     /* a step once its first tick has played (the counter */
            s->last_step = (uint8_t)g;                       /* turns a tick early), with its notes */
        }
        if (s->loopn && s->lsteps >= s->loopn) {
            uint32_t over = s->since - (uint32_t)s->loopn * step;   /* stopped: on the tempo's grid */
            again = 1;
            s->lsteps = 0;
            s->since = !playing && over < BLOCK ? over : 0;
        }
    }

    /* a new note takes over at this block (its effect starts in renderFX, with the knobs) */
    int req = -1, fire = again, key = s->key;
    if (s->trigger) {
        key = s->next_key < OPZ_TABLE_KEYS_ROWS ? s->next_key : 0;
        int type = type_of(key);
        int playing_it = type == T_RANDOM ? s->rnd : s->mode == M_ON && !s->pending && s->cur == type;
        int cont = (s->next_cont && key == s->key && s->held) || (pm == PM_MONO && key == s->key && playing_it);
        s->note = s->next_note;
        s->held = !s->next_released;
        s->stale = s->next_stale;
        s->trigger = 0;
        if (!cont || !lat) s->since = 0;                     /* latched: a resend or mono's carry-on goes on */
        if (!cont) s->loopn = s->lsteps = 0, s->last_step = (uint8_t)g;
        fire = !cont;
    }
    if (fire) {                                              /* a note, or loop's cycle */
        int type = type_of(key);
        s->key = (uint8_t)key;
        s->rnd = type == T_RANDOM;
        s->rstep = (uint32_t)(g > 0 ? g : 0);                /* random's draws repeat with the pattern */
        if (s->rnd) {                                        /* random: one draw, held for the note */
            s->rcount++;
            if (!playing) s->rstep += s->rcount << 8;        /* live and stopped: each press its own */
            req = draw(s, (uint32_t)(tp1 >> 23), (uint32_t)(tp2 >> 23));
            s->rknobs = 1;
        } else {
            req = type;
            s->rknobs = 0;
        }
    }
    return req;
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend;
    State *s = state;
    int tape = s->track == OPZ_TRACK_TAPE;
    int playing = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_PLAYING, 0)) > 0;
    if (tape) s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_TAPE_FREEZE, 0), !playing);   /* as TE's tape (Q-32) */
    if (!out) return;                                        /* master (in place): never offered, leave the mix */
    Mem *m = s->mem;
    if (!m) {                                                /* off the tape: nothing to replace */
        for (int i = 0; i < 2 * BLOCK; i++) out[i] = 0;
        return;
    }

    /* ---- no effect: the ring records, the marked tracks pass, nothing returns ---- */
    if (s->mode == M_IDLE && !s->duck && !m->duck0 && !s->trigger && !s->rnd) {
        uint32_t *r = m->ring + (s->wpos & RING_MASK);           /* a block never wraps: RING is a multiple of 64 */
        input_ref(s, m, take_idle(in, r, out));
        s->wpos += BLOCK;
        if (s->filled < RING) s->filled += BLOCK;
        s->need = 0;
        s->started = 0;
        if (tape) s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_TAPE_DUCKER, 0), 0);
        return;
    }

    /* ---- the block as frames; the ring records it, unless the effect still needs what it would overwrite ---- */
    v2 x[BLOCK], y[BLOCK];
    Ctx c;
    c.x = x;
    c.wbase = s->wpos;
    v2 pk;
    if (s->need + 2 * MARGIN < RING) {
        pk = take(in, m->ring + (s->wpos & RING_MASK), x);
        s->wpos += BLOCK;
        if (s->filled < RING) s->filled += BLOCK;
    } else {
        v2 *xp = x, *xe = x + BLOCK;
        pk = vsplat(0);
        for (const uint32_t *ip = (const uint32_t *)in; xp < xe; ip += 2) {
            v2 v = V(pack_hi(ip[1], ip[0]));
            *xp++ = v;
            pk = vmax(pk, vabs(v));
        }
        c.wbase = s->wpos - BLOCK;                           /* stopped: the effect reads behind it anyway */
    }
    uint32_t ref = input_ref(s, m, pk);
    c.avail = s->filled > MARGIN ? s->filled - MARGIN : 0;

    /* ---- the clock: ticks (24 per step) at the tempo ---- */
    int32_t bpm = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TEMPO, 0));
    if (bpm < 20 || bpm > 400) bpm = 120;
    if (s->tempo >> 23 != (uint32_t)bpm)                     /* its samples per tick, on a change only */
        s->tempo = (uint32_t)bpm << 23 | (uint32_t)opz_mul_q31(TICK_Q8_K, (fract32)opz_div_one_by((uint32_t)bpm));
    c.tick_q8 = s->tempo & 0x7fffffu;
    uint32_t step = ticks(&c, 24), snap = (c.tick_q8 >> 8) + BLOCK;

    /* ---- the play mode (the tape's note style): gate plays a key while its note lasts; retrig, mono and loop latch
     * it until the next note (the first key latches no effect). Retrig restarts the effect on every note, mono carries
     * on when the note asks for the effect playing, loop also restarts it every N steps, N the note's length ---- */
    int pm = (int)(params[OPZ_P_NOTE_STYLE] >> 29), lat = pm != PM_GATE;
    fract32 tp1 = opz_param_q31(params[OPZ_P_P1]), tp2 = opz_param_q31(params[OPZ_P_P2]);
    int req = -1;
    if (s->trigger || pm == PM_LOOP || pm != s->pm || (!s->held && !s->loopn))   /* else nothing to do */
        req = notes(s, pm, lat, playing, step, tp1, tp2);
    if (s->stale && s->since >= snap) s->stale = 0;
    if (s->rnd && !s->held && !lat) s->rnd = 0;

    /* ---- the knobs: P1/P2 of the track, or of random's draw ---- */
    c.p1b = s->rknobs ? s->rp1 : tp1 >> 23;
    c.p2b = s->rknobs ? s->rp2 : tp2 >> 23;
    c.q1 = (fract32)(opz_param_from_byte((uint8_t)c.p1b) & 0x7fffffffu);
    c.q2 = (fract32)(opz_param_from_byte((uint8_t)c.p2b) & 0x7fffffffu);
    c.b2 = opz_param_bipolar((uint32_t)c.q2);
    if (c.b2 < -OPZ_ONE) c.b2 = -OPZ_ONE;                    /* byte 0 saturates to INT32_MIN: keep -b2 a number */
    if (req >= 0) request(s, &c, req);
    if (!s->held && !lat && !s->rnd && s->mode == M_ON) {     /* released (gate) */
        if (s->pending) s->want = T_NONE;
        s->mode = is_echo(s->cur) || s->cur == T_GATER ? M_TAIL : M_OFF;   /* the gater: its window's end */
    }
    if (s->pending && !s->fade) {                            /* faded out: the next effect, from the dry signal */
        int type = s->want;
        s->pending = 0;
        s->cur = T_NONE;
        if (type != T_NONE && (s->held || lat || s->rnd)) {
            fx_start(s, &c, type, 1);
            s->mode = M_ON;
        } else {
            s->mode = M_IDLE;
        }
    }
    if (s->mode == M_OFF && !s->fade) {
        s->mode = M_IDLE;
        s->cur = T_NONE;
    }
    if (s->cur == T_NONE) s->dip = 0;
    if (s->mode == M_IDLE && !s->rnd) s->rknobs = 0;

    /* ---- the ducker: the level while an effect plays; fast while the return is the dry signal at unity ---- */
    fract32 bl, br;
    opz_balance(params[OPZ_P_PAN], &bl, &br);
    fract32 g0[2] = { s->gain[0], s->gain[1] }, g1[2];
    if (!s->started) {                                       /* the first block: no ramp from 0 */
        g0[0] = opz_mul_q31(gain, bl);
        g0[1] = opz_mul_q31(gain, br);
        s->started = 1;
    }
    g1[0] = g0[0] + (opz_sub_q31(opz_mul_q31(gain, bl), g0[0]) >> 2);
    g1[1] = g0[1] + (opz_sub_q31(opz_mul_q31(gain, br), g0[1]) >> 2);
    s->gain[0] = g1[0];
    s->gain[1] = g1[1];
    fract32 e = s->duck, target = s->mode != M_IDLE && gain > 0 ? opz_param_q31(params[OPZ_P_LEVEL]) : 0, next;
    fract32 e0 = m->duck0 > 0 ? m->duck0 : 0;                /* the bus ramps from 1 - e0 to 1 - e this block */
    m->duck0 = e;
    fract32 stepd = !s->fade && g0[0] > 0x7d70a3d7 && g0[1] > 0x7d70a3d7 ? DUCK_FAST : DUCK_SLOW;
    if (e < target) next = opz_sub_q31(target, e) > stepd ? e + stepd : target;
    else next = opz_sub_q31(e, target) > stepd ? e - stepd : target;
    if (tape) s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_TAPE_DUCKER, 0), next);
    s->duck = next;

    /* ---- the fade: to the dry signal for a switch, a release, nothing to replace or the effect's own switch (a
     * dip); to the effect once the ducker holds still (its steps cancel only against the dry signal) ---- */
    fract32 f0 = s->fade, f1 = f0;
    int playing_fx = s->cur != T_NONE;
    if (!playing_fx || s->pending || s->mode == M_OFF || !target || s->dip) f1 = f0 > FADE_STEP ? f0 - FADE_STEP : 0;
    else if (next == e && opz_abs_q31(next - target) <= DUCK_SLOW >> 2) f1 = OPZ_ONE - f0 > FADE_STEP ? f0 + FADE_STEP : OPZ_ONE;
    s->fade = f1;
    c.dry = !f0 && !f1;

    s->since = s->since < 0x7fffffffu - BLOCK ? s->since + BLOCK : 0x7fffffffu;
    if (!e && !e0 && s->mode == M_IDLE) {                    /* nothing taken from the marked tracks: nothing back */
        for (int i = 0; i < 2 * BLOCK; i++) out[i] = 0;
        s->need = 0;
        return;
    }

    /* ---- the effect ---- */
    uint32_t peak = 0;
    if (playing_fx) {
        switch (s->cur) {
        case T_RETRIGGER: case T_ROLL: case T_REVERSER: case T_SHUFFLER: slicer_render(s, &c, y); break;
        case T_TAPESTOP: case T_BACKSPIN: case T_SCRATCH: case T_SLOW: vari_render(s, &c, y); break;
        case T_STRETCHER: case T_FREEZE: case T_PITCH: grains_render(s, &c, y); break;
        case T_MODULATION: mod_render(s, &c, y); break;
        case T_DELAY: delay_render(s, &c, y, &peak); break;
        case T_REVDELAY: revdelay_render(s, &c, y, &peak); break;
        case T_COMB: comb_render(s, &c, y, &peak); break;
        case T_GATER: gater_render(s, &c, y); break;
        case T_TREMOLO: tremolo_render(s, &c, y); break;
        case T_DISTORTION: distortion_render(s, &c, y); break;
        case T_LOFI: lofi_render(s, &c, y); break;
        case T_RINGMOD: ringmod_render(s, &c, y); break;
        case T_FSHIFT: fshift_render(s, &c, y); break;
        case T_FILTER: filter_render(s, &c, y); break;
        default: break;
        }
        if (s->cur >= T_MODULATION && s->cur <= T_COMB && s->cur != T_REVDELAY) {
            s->epos += BLOCK;
            s->efill = s->efill + BLOCK < ECHO ? s->efill + BLOCK : ECHO;
        }
        if (s->mode == M_TAIL && s->cur == T_GATER) {
            if (s->fx.gt.done) s->mode = M_OFF;              /* the window's end: the tracks pass again */
        } else if (s->mode == M_TAIL) {                      /* rung out: both lanes below -54 dBFS for 16 blocks */
            __typeof__(s->fx.ec) *ec = &s->fx.ec;               /* and a whole echo (a repeat after a gap: on) */
            ec->quiet = (peak & 0xffc0ffc0u) ? 0 : ec->quiet + 1;
            if (ec->quiet > 16 && ec->quiet * BLOCK > ec->span + 2 * BLOCK) s->mode = M_OFF;
        }
        s->t += BLOCK;
    } else {
        s->need = 0;
    }

    /* ---- the return ---- */
    int32_t trim = clampi(opz_table(KEYS, s->key < OPZ_TABLE_KEYS_ROWS ? s->key : 0, GAIN), 0, 200) * PCT_Q30;
    if (half_scale(s->cur)) trim = trim < 0x40000000 ? trim << 1 : 0x7fffffff;   /* its y is half scale */
    fract32 lg[2] = { OPZ_ONE, OPZ_ONE };
    if (playing_fx) limiter(s, y, trim, ref, lg);
    Mix m0, m1;
    for (int ch = 0; ch < 2; ch++) {
        m0.a[ch] = g0[ch];
        m1.a[ch] = g1[ch];
        m0.b[ch] = opz_mul_q31(g0[ch], OPZ_ONE - e0);           /* the bus's ramp, as the OS steps it */
        m1.b[ch] = opz_mul_q31(g1[ch], OPZ_ONE - e);
        m0.w[ch] = opz_mul_q31(opz_mul_q31(e, g0[ch]), trim);   /* trim Q30: half the gain, doubled after */
        m1.w[ch] = opz_mul_q31(opz_mul_q31(e, g1[ch]), trim);
        if (lg[0] != OPZ_ONE) m0.w[ch] = opz_mul_q31(m0.w[ch], lg[0]);
        if (lg[1] != OPZ_ONE) m1.w[ch] = opz_mul_q31(m1.w[ch], lg[1]);
    }
    output(x, y, out, &m0, &m1, f0, f1, playing_fx);
}

OPZ_EXPORTS_FX();
