/*
 * buffer — a glitch multi-effect for the OP-Z's tape track: every key plays its own effect on the tracks marked for
 * tape (live, or a note on the tape's 16-step sequencer: its step and length), and P1/P2 mean what that effect needs.
 * With no effect the marked tracks pass untouched: the default, and the first key's.
 *
 *   play mode, the tape's note style (hold track + blue dial, params[17]'s byte in thirds as the dial's LED shows them,
 *          the synths' note style's: 0-85, 86-170, 171-255; nothing else reads it on the tape):
 *          gate    a key plays while its note lasts (the preset); echoes ring out after it, until another key (off
 *                  too) cuts them
 *          retrig  a key latches its effect until the next note; every note restarts it (a new capture)
 *          mono    a key latches; a note asking for the effect playing carries it on, another switches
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
 *   P1/P2  per effect, lengths on the sequencer's clock (a step lock gives each step its own). The tape cues P2's
 *          centre and never P1's: P1 runs one way (a length, a rate) or picks (the distortion's model, the gater's
 *          window); P2 plays the effect plain at its centre, a character to either side (a few run one way, useful at
 *          the centre). Per key, P1 | P2:
 *            comb           pitch C1 .. C6 | feedback -95 % (hollow) .. +95 % (ringing)
 *            delay          1/32 .. a bar (centre a dotted 1/8) | a single echo at the centre; to either side more
 *                           feedback (60 % halfway), then the signal fades out as it goes on to 90 %: only the repeats
 *                           at the ends. Darker repeats left, ping-pong right (the input's mono sum to the left)
 *            reverse delay  chunk 1/16 .. 1/2 | as the delay, each chunk echoed backwards
 *            modulation     0.05 .. 10 Hz | chorus left (a Juno's: its sides swept in antiphase, +-6 cents next to the
 *                           centre to +-25 at the end, its wet darkened), flanger at the centre, more feedback right
 *            tremolo/pan    1 bar .. 1/32 | tremolo left, half each at the centre, auto-pan right
 *            gater          by tenths: hold, 1/2, 3/2 (gater's windows, steps from the note's start), the same on the
 *                           left only, then the right only, silence | edges: hard (1 ms) at the centre, a swell left,
 *                           a release tail right
 *            distortion     4 models by quarters (overdrive, distortion, fuzz, wavefolder), each bright to dark
 *                           (700 Hz) across its quarter | drive 0 .. +60 dB past the signal's own level (the drive
 *                           tweak, the wavefolder's half of it)
 *            lofi           bits 12 .. 1, counted from the signal's own level | full rate at the centre, down to 1 kHz
 *                           to either side: raw left, smoothed right
 *            ring mod       20 Hz .. 4 kHz | a glide over a bar: down 3 octaves left, none at the centre, up right
 *            freq shifter   feedback 0 .. 90 % | shift -2 kHz .. +2 kHz, finer near the centre (mono)
 *            filter         0-31 static (a DJ filter on P2), then a sweep over the note 1/16 .. 4 bars | low-pass
 *                           closing 15 kHz .. 150 Hz left, high-pass opening 20 Hz .. 6 kHz right, open at the centre
 *            retrigger      the note's slice, 1/64 .. a bar (centre 1/8) | pitch per repeat -12 .. +12 st
 *            roll           first repeat 1/32 .. 1/2 (centre 1/8) | steady at the centre, each repeat shorter to x1/2
 *                           left (to 9 ms), longer to x2 right
 *            reverser       chunk 1/32 .. a bar | speed 1/2 .. 1 (centre) .. 2
 *            shuffler       slice 1/64 .. 1/4, of the last 8 | 25 % of the slices jumping, none backwards (left) ..
 *                           every slice, 1 in 4 backwards (centre) .. more backwards, double and half speed (right)
 *            tape stop      1/32 .. 2 bars | brakes late left, linear at the centre, early right
 *            backspin       1/16 .. a bar | speed 1 .. 4x backwards
 *            scratch        one stroke 1/2 .. 1/32 | 50 ms deep at the centre, to 200 ms either side: smooth strokes
 *                           left, the fader closed on each pull back right
 *            stretcher      speed 1/2 .. 1/16, the pitch kept | grain 10 .. 150 ms
 *            freeze         grain 20 .. 500 ms | held at the centre, spread in time (up to 1 s more) left, in pitch
 *                           right (grains an octave up, a fifth up, an octave down)
 *            pitch shift    window 10 .. 100 ms | -12 .. +12 st
 *            slow           0-36 at once, then a slide 1/16 .. 2 bars (centre a beat) | 0 .. -24 st (centre -12)
 *            random         chance per note | seed
 *   level  blend: the tape ducker while an effect plays (0 the marked tracks as without tape, 255 only the effect;
 *          the delays, comb and modulation keep the signal in their effect: the delays' P2 ends take it out)
 *   pan    the return's left/right balance (opz_balance)
 *   filter, resonance, FX1/FX2 sends: the tape's own, on the effect only (nothing returns while no effect plays)
 *   mute   the marked tracks pass, clean. Velocity: ignored
 *
 * Replacing (dev/docs/host.md "Tape track"): the OS scales the marked tracks' sends by 1 - ducker from the block after
 * it is set, and ramps their dry bus gain there from the ducker before. While no effect plays the ducker is 0 and the
 * output silent: the marked tracks pass as without tape. A note ramps the ducker to the level over 4 blocks while the
 * return carries the dry signal as shape(x) - shape((1 - e) x), shape the drum/synth bus's soft clip and (1 - e) the
 * bus's ramp: with the ducked dry signal through the bus it sums to the undisturbed one, whatever the ducker's step.
 * Then the return crossfades into the effect (two blocks, a smoothstep); a release crossfades back to the dry signal,
 * then ramps the ducker to 0. A new effect fades the playing one out first; the same key struck again restarts its
 * effect in place (a new capture, the heads crossfading). An effect starts, or restarts, the block after its note: a
 * block never runs both the note's handling and a start. Echoes (delay, reverse delay, comb) ring out after the
 * release, the ducker up until their tail is below -54 dBFS for 16 blocks.
 *
 * Headroom: the effect y joins the ducked dry signal inside the bus's soft clip, shape((1 - e) x + e y) - shape((1 - e)
 * x): with the bus's own part the main mix is the blend through one clip (clipped apart, then summed, the two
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
 * sample loop, nothing cleared, 200-byte state, 1.5 MB in mem. A block where nothing moves takes a lean path (the
 * delays walk their lines in pointer runs split at the wrap). The device runs each block on a cold code cache (~0.75
 * cycles a sample per distinct 32-byte code line it runs: dev/docs/cpu.md), so a block's code is kept short: rare
 * paths cold and out of line, a start apart from its note, the effects' loops Blackfin asm (#if defined(__bfin__))
 * with a C version that renders the same bits (the host's, the simulator's).
 *
 * CPU, measured on version 15's code (cycles per sample): on the device, simulated + 0.75 per distinct 32-byte code
 * line a block runs (its cold code cache), at level 200, a key's median block / its worst over the knobs moving,
 * notes, a random walk, the pool zeroed and the plug selected again: comb 176 / 183, delay 163 / 188, reverse delay
 * 165 / 182, modulation 190 / 199, tremolo/pan 158 / 165, gater 166 / 182, distortion 189 / 193 (overdrive), 191 /
 * 196 (distortion), 191 / 198 (fuzz), 189 / 198 (wavefolder), lofi 166 / 194, ring mod 149 / 164, freq shifter 176 /
 * 184, filter 163 / 201 (a note's block in a fade, 198 at the unit's measured 0.73 a line), retrigger 148 / 190, roll
 * 148 / 191, reverser 152 / 197, shuffler 148 / 197, tape stop 151 / 193, backspin 149 / 190, scratch 164 / 188,
 * stretcher 159 / 182, freeze 167 / 192, pitch shift 155 / 192, slow 149 / 191, random 158 / 197, switching keys
 * 182 / 195, no effect 29 / 88 (v8 reached 321, v6-v8 froze units). Simulated alone (opz cycles): 14 with no effect,
 * 65-92 a key's mean, 75-109 its worst block, the stock cases' notes switching effects 80 / 103. The RAT's filter runs
 * in 16-bit lanes (234 in 32 bits), the freq shifter's Hilbert pair in 34 cycles. 980 bytes of stack. Pool traffic at
 * key 0, where opz cycles counts it: 70 accesses to 9 distinct 32-byte lines a block (the tape ring and echo line
 * barely touched).
 *
 * Built with -mspecld-anomaly and -mcsync-anomaly (plug.json cflags, the second changes nothing here). The input
 * loops, which write the tape ring, take one memory access per instruction, none in a loop's last (v15: its frequent
 * freezes gone), and a CSYNC follows them and ends every call (drain()). No Q31 0.5 or P2-centre word waits
 * in a pointer register across a branch, a call or a return: the fade in Q15, the ducker's step out of line, the mix's
 * ducker and fade in memory across the effect, the RAT's coefficients loaded inside its asm (dev/docs/engines.md, rule
 * 10; v14). The freezes: dev/docs/open-questions.md, Q-buffer.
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
#define FADE_STEP   0x4000                  /* dry <-> effect in two blocks (Q15, 2.9 ms, a smoothstep) */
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
enum { PM_RETRIG, PM_MONO, PM_GATE };   /* the play modes: the tape's note style, params[17]'s byte in thirds */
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
        fract32 hx[4], hy[4];           /* the loudness weighting's states (3 used), of the input and the effect */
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
        uint32_t hil[2][5];             /* the freq shifter's sections (both chains): even and odd z[0..4] (in the
                                           state: the pool is external memory) */
        int32_t hil_d;                  /* chain 1's extra sample */
    } rm;
    struct { fract32 st[4]; fract32 u; int32_t in; uint8_t hp; } fl;   /* in: the input's scale last block (Q15) */
} Fx;

typedef struct State {
    Mem *mem;                           /* NULL off the tape track: silent */
    uint32_t wpos, filled;              /* the ring's write head (frames, free running) and how much it holds */
    uint32_t epos, efill;               /* the echo line's, and what the playing echo wrote */
    uint32_t need;                      /* the furthest back the playing effect will read, frames */
    uint32_t te_tape_step;              /* never written: TE's tape reads it after a switch (known-bugs.md, KB-8) */
    uint32_t t;                         /* samples since the effect started */
    uint32_t tempo;                     /* the tempo (top 9 bits) and its samples per tick (Q8) */
    uint32_t rcount, rstep;             /* random: its notes so far (live, stopped: each its own), its draw's seed */
    fract32 duck;                       /* the ducker set last block (the OS applies it now) */
    int32_t fade;                       /* dry -> effect, Q15 (no Q31 0.5: 0x40000000 is a hang address, see renderFX) */
    fract32 gain[2];                    /* balance x gain, ramped */
    Fx fx;
    uint8_t cur, want, mode, pending, rnd, rp1, rp2, started;
    uint8_t rknobs;                     /* the effect playing is random's draw: its P1/P2, to the end of its tail */
    uint8_t dip;                        /* the effect asks for the dry signal: it switches its mode once there */
    uint8_t key, note, held, stale;
    uint8_t pm;                         /* the play mode last block */
    uint8_t again;                      /* the playing effect struck again: it starts over next block */
    uint16_t lim;                       /* the limiter's gain reduction (Q15, 0: none) at the block's end */
    uint16_t tpct;                      /* the return's trim: the key's GAIN percent, x2 for a half-scale effect */
    uint16_t since;                     /* samples since the note started, to 0xffff (a tick is under 1,500) */
    /* written by onNoteOn, taken by renderFX (which may run while onNoteOn is half done: `trigger` goes last) */
    uint8_t next_key, next_note, next_released, next_stale, next_cont, trigger;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");
#if defined(__bfin__)
_Static_assert(__builtin_offsetof(State, te_tape_step) == 0x18, "TE's tape reads the state word at 0x18");
#endif

/* What every effect needs this block. */
typedef struct Ctx {
    uint32_t wbase;                     /* the ring frame of in[0] */
    uint32_t tick_q8;                   /* samples per tick, Q8 */
    uint32_t avail;                     /* how far back the ring may be read, frames */
    int32_t p1b, p2b;                   /* P1, P2 as bytes (random: its own draw) */
    fract32 q1, q2, b2;                 /* the same as Q31 0..1, and P2 bipolar -1..1 */
    const v2 *x;                        /* the block's input */
    int32_t xpk;                        /* its peak (Q15, the louder side) */
    int dry;                            /* the return is the dry signal for the whole block: the effect unheard */
    int fresh;                          /* an effect started from the dry signal: it plays from the next block */
    int ctrl;                           /* control() ran this block (defer optional AGC work by 1 block) */
} Ctx;

static const ModuleCallbackInterface *s_cb;

/* After the loops that write the pool (the tape ring, in DDR) and before returning to the OS: CSYNC, so no cache
 * fill or victim of ours is in flight when an interrupt returns or the OS runs on. A published BF707 core hang:
 * an interrupt returning into a hardware loop whose bundles store to cached external memory beside a load (CSYNC
 * cures it, NOPs don't). Those loops take one memory access per instruction from v15 (dev/docs/open-questions.md,
 * Q-buffer). v16 tried a NOP in its place, never played: v17 is v15's code, v18 the same linked for memory slot 5. */
static inline void drain(void)
{
#if defined(__bfin__)
    __asm__ volatile("CSYNC;" ::: "memory");
#endif
}

static int32_t clampi(int32_t x, int32_t lo, int32_t hi) { return x < lo ? lo : x > hi ? hi : x; }
static int32_t absi(int32_t x) { return x < 0 ? -x : x; }
static uint32_t ticks(const Ctx *c, uint32_t n) { return (n * c->tick_q8) >> 8; }
static uint32_t live(const Ctx *c, uint32_t done) { return (c->wbase + done) << FRAC; }
static uint32_t inc_of(uint32_t samples) { return opz_div_one_by(samples) << 1; }   /* a turn in `samples` */

/* (num << 15) / den, Q15, for 0 <= num < den < 32768: the hardware divider (16 bytes, one line, exact). */
static __attribute__((noinline)) int32_t div15(int32_t num, int32_t den)
{
#if defined(__bfin__)
    __asm__("P0 = 15 (X);\n\t"
            "%[n] <<= 16;\n\t"
            "DIVS (%[n], %[d]);\n\t"
            "LSETUP (1f, 1f) LC1 = P0;\n"
            "1: DIVQ (%[n], %[d]);\n\t"
            "%[n] = %[n].L (Z);"
            : [n] "+d"(num)
            : [d] "d"(den)
            : "P0", "CC", "ASTAT", "LC1", "LT1", "LB1");
    return num;
#else
    return (int32_t)(((uint32_t)num << 15) / (uint32_t)den);
#endif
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

#if defined(__bfin__)
#define HEADS_FN      __attribute__((noinline, optimize("Os"), aligned(32)))
#define HEADS_MATH    __attribute__((noinline, optimize("Os"), section(".text.heads_math")))
#define HEADS_COLD    __attribute__((noinline, cold, optimize("Os")))
#else
#define HEADS_FN
#define HEADS_MATH
#define HEADS_COLD
#endif

/* Compact per-block helpers for the slicer and varispeed, packed in one 32-byte-aligned section.
 * heads_advance: a sweep's progress u (Q31, 0..1, held at 1) moved on by n samples of a T-sample sweep (a new T
 * changes its speed, not where it is). On the Blackfin heads_mul_q31, heads_div_one_by and heads_advance are
 * leaf/minimal-frame asm (same bits as opz_mul_q31, opz_div_one_by and the C below, no nested calls in the Newton
 * loop, 6 cache lines total). */
#if defined(__bfin__)
fract32 heads_mul_q31(fract32 a, fract32 b);
uint32_t heads_div_one_by(uint32_t n);
fract32 heads_advance(fract32 u, uint32_t n, uint32_t T);
uint32_t heads_exp2_q16(int32_t x);
#define HEADS_MUL31_(D, A, B)                                                                                          \
    "\tA1 = " A ".L * " B ".L (FU);\n"                                                                                 \
    "\tA1 = A1 >> 16;\n"                                                                                               \
    "\tA1 += " A ".H * " B ".L (M), A0 = " A ".H * " B ".H;\n"                                                         \
    "\tA1 += " B ".H * " A ".L (M);\n"                                                                                 \
    "\tA1 = A1 >>> 15;\n"                                                                                              \
    "\t" D " = (A0 += A1);\n"
__asm__(
    ".section .text.heads_math,\"ax\",@progbits\n"
    "\t.align 32\n"
    "\t.type _heads_mul_q31, STT_FUNC\n"
    "_heads_mul_q31:\n"
    HEADS_MUL31_("R0", "R0", "R1")
    "\tRTS;\n"
    "\t.size _heads_mul_q31, . - _heads_mul_q31\n"
    "\t.align 2\n"
    "\t.type _heads_div_one_by, STT_FUNC\n"
    "_heads_div_one_by:\n"
    "\tCC = R0 <= 1 (IU);\n"
    "\tIF CC JUMP .Lhd_one;\n"
    "\tR2.L = SIGNBITS R0;\n"
    "\tR2 = R2.L (X);\n"
    "\tP2 = R2;\n"
    "\tR0 <<= R2;\n"
    "\tR2 = R0;\n"
    "\tR1.H = 0x7878;\n"
    "\tR1.L = 0x7878;\n"
    HEADS_MUL31_("R0", "R2", "R1")
    "\tR3.H = 0xb4b4;\n"
    "\tR3.L = 0xb4b4;\n"
    "\tR3 = R3 - R0;\n"
    "\tR1 = -1 (X);\n"
    "\tR1 <<= 31;\n"
    "\tP1 = R1;\n"
    "\tP0 = 3 (X);\n"
    "\tLSETUP (.Lhd_1, .Lhd_2) LC1 = P0;\n"
    ".Lhd_1:\n"
    HEADS_MUL31_("R0", "R2", "R3")
    "\tR0 <<= 1;\n"
    "\tR1 = P1;\n"
    "\tR1 = R1 - R0;\n"
    HEADS_MUL31_("R0", "R3", "R1")
    ".Lhd_2:\n"
    "\tR3 = R3 + R0 (S);\n"
    "\tR0 = 30 (X);\n"
    "\tR1 = P2;\n"
    "\tR0 = R0 - R1;\n"
    "\tR3 >>= R0;\n"
    "\tR0 = R3;\n"
    "\tRTS;\n"
    ".Lhd_one:\n"
    "\tR0 = -1 (X);\n"
    "\tR0.H = 0x7fff;\n"
    "\tRTS;\n"
    "\t.size _heads_div_one_by, . - _heads_div_one_by\n"
    "\t.align 2\n"
    "\t.type _heads_advance, STT_FUNC\n"
    "_heads_advance:\n"
    "\tR3 = -1 (X);\n"
    "\tR3.H = 0x7fff;\n"
    "\tCC = R0 == R3;\n"
    "\tIF CC JUMP .Lhd_one;\n"
    "\tM0 = R1;\n"
    "\tR1 = 63 (X);\n"
    "\tCC = R2 <= R1 (IU);\n"
    "\tIF CC JUMP .Lhd_one;\n"
    "\t[--SP] = RETS;\n"
    "\tI0 = R0;\n"
    "\tR3 = R3 - R0;\n"
    "\tM1 = R3;\n"
    "\tR0 = R2;\n"
    "\tCALL _heads_div_one_by;\n"
    "\tR1 = M0;\n"
    "\tR0 *= R1;\n"
    "\tR3 = M1;\n"
    "\tCC = R0 < R3;\n"
    "\tR1 = I0;\n"
    "\tRETS = [SP++];\n"
    "\tIF !CC JUMP .Lhd_one;\n"
    "\tR0 = R1 + R0;\n"
    "\tRTS;\n"
    "\t.size _heads_advance, . - _heads_advance\n"
    "\t.align 2\n"
    "\t.type _heads_exp2_q16, STT_FUNC\n"
    "_heads_exp2_q16:\n"
    "\tR1 = R0 >>> 16;\n"
    "\tR2 = R0.L (Z);\n"
    "\tR3 = 5125 (X);\n"
    "\tR0 = R2.L * R3.L (FU);\n"
    "\tR0 >>= 16;\n"
    "\tR3 = 14824 (X);\n"
    "\tR0 = R0 + R3;\n"
    "\tR0 = R0.L * R2.L (FU);\n"
    "\tR0 >>= 16;\n"
    "\tR3 = 45586 (Z);\n"
    "\tR0 = R0 + R3;\n"
    "\tR0 = R0.L * R2.L (FU);\n"
    "\tR0 >>= 16;\n"
    "\tR3 = 1 (X);\n"
    "\tR3 <<= 16;\n"
    "\tR0 = R0 + R3;\n"
    "\tCC = R1 < 0;\n"
    "\tIF CC JUMP .Lhe_neg;\n"
    "\tR0 <<= R1;\n"
    "\tRTS;\n"
    ".Lhe_neg:\n"
    "\tR1 = -R1;\n"
    "\tR0 >>= R1;\n"
    "\tRTS;\n"
    "\t.size _heads_exp2_q16, . - _heads_exp2_q16\n"
    "\t.text\n");
#undef HEADS_MUL31_
#else
static fract32 heads_mul_q31(fract32 a, fract32 b) { return opz_mul_q31(a, b); }
static uint32_t heads_div_one_by(uint32_t n) { return opz_div_one_by(n); }
static fract32 heads_advance(fract32 u, uint32_t n, uint32_t T)
{
    uint32_t rem = (uint32_t)OPZ_ONE - (uint32_t)u;
    if (!rem || T < BLOCK) return OPZ_ONE;
    uint32_t du = n * heads_div_one_by(T);
    return rem > du ? (fract32)((uint32_t)u + du) : OPZ_ONE;
}
static uint32_t heads_exp2_q16(int32_t x) { return opz_exp2_q16(x); }
#endif

static HEADS_MATH uint32_t heads_mul_u32_shr16(uint32_t a, uint32_t b)
{
    return opz_mul_u32_shr16(a, b);
}

static inline fract32 heads_lerp(fract32 a, fract32 b, fract32 w)
{
    return opz_add_q31(a, heads_mul_q31(w, opz_sub_q31(b, a)));
}

static inline int32_t heads_semis_rate(int32_t semis_q16)
{
    return (int32_t)(heads_exp2_q16(heads_mul_q31(semis_q16, 0x0aaaaaab)) >> 2);
}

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

/* n frames of the heads into y. Whole frames at rate +-1 are copied, anything else is interpolated.
 * On the Blackfin one 32-byte-aligned leaf asm function with circular addressing on the 1 MB ring (L0=L1=0x100000,
 * cleared before RTS): 27 cycles/sample crossfading (exact smooth15 via a reversed 129-entry table indexed by xf and
 * walked with W[I2--] in a free parallel slot; 222 bytes = 7 cache lines on crossfade-only blocks), 11 interpolated
 * (dr == 0 or != 0), 2 copying. */
#if defined(__bfin__)
/* Exact smooth15((128 - xf) << 8) at index xf = 1..128 (index 0 unused; 32-byte aligned, 4 data lines per 64-frame
 * crossfade block). */
const int16_t heads_smooth15[XF + 1] __attribute__((used, aligned(32))) = {
        0, 32764, 32746, 32716, 32674, 32622, 32560, 32486, 32400, 32306, 32200, 32084, 31958, 31824, 31678, 31524,
    31360, 31188, 31008, 30818, 30618, 30412, 30198, 29976, 29744, 29508, 29262, 29010, 28750, 28486, 28212, 27934,
    27648, 27358, 27062, 26758, 26450, 26138, 25820, 25496, 25168, 24836, 24500, 24160, 23814, 23466, 23114, 22760,
    22400, 22040, 21676, 21308, 20938, 20568, 20194, 19818, 19440, 19062, 18682, 18302, 17918, 17536, 17152, 16768,
    16384, 16002, 15618, 15234, 14850, 14468, 14088, 13708, 13328, 12952, 12576, 12202, 11830, 11462, 11094, 10730,
    10368, 10010,  9656,  9304,  8954,  8610,  8270,  7934,  7600,  7274,  6950,  6632,  6318,  6012,  5708,  5412,
     5120,  4836,  4558,  4284,  4018,  3760,  3508,  3262,  3024,  2794,  2572,  2358,  2150,  1952,  1762,  1582,
     1408,  1246,  1092,   946,   810,   686,   570,   464,   368,   284,   210,   148,    94,    54,    24,     6,
        0
};
void heads_render(Heads *h, const uint32_t *ring, v2 *y, uint32_t n);
__asm__(
    ".section .text.heads_render,\"ax\",@progbits\n"
    "\t.align 32\n"
    "\t.type _heads_render, STT_FUNC\n"
    "_heads_render:\n"
    "\tR3 = [SP + 12];\n"
    "\tCC = R3 == 0;\n"
    "\tIF CC JUMP .Lhr_ret;\n"
    "\t[--SP] = (R7:4, P5:3);\n"
    "\tP5 = R0;\n"
    "\tP3 = R1;\n"
    "\tP4 = R2;\n"
    "\tB0 = R1;\n"
    "\tB1 = R1;\n"
    "\tR0 = 0x10 (X);\n"
    "\tR0 <<= 16;\n"
    "\tL0 = R0;\n"
    "\tL1 = R0;\n"
    "\tR7 = [P5 + 0];\n"
    "\tR5 = [P5 + 8];\n"
    "\tR0 = R7 >> 14;\n"
    "\tP0 = R0;\n"
    "\tR2 = [P5 + 20];\n"
    "\tCC = R2 <= 0;\n"
    "\tP0 = P3 + (P0 << 2);\n"
    "\tI0 = P0;\n"
    "\tIF CC JUMP .Lhr_noxf;\n"
    /* crossfade: k = min(n, xf); I2 = &heads_smooth15[xf] walked down; CC = (xf < n) preserved across loop */
    "\tP1 = R2;\n"
    "\tP0.H = _heads_smooth15;\n"
    "\tP0.L = _heads_smooth15;\n"
    "\tP0 = P0 + (P1 << 1);\n"
    "\tI2 = P0;\n"
    "\tR6 = [P5 + 4];\n"
    "\tR1 = R6 >> 14;\n"
    "\tP1 = R1;\n"
    "\tP1 = P3 + (P1 << 2);\n"
    "\tI1 = P1;\n"
    "\tCC = R2 < R3 (IU);\n"
    "\tR0 = R2 - R3;\n"
    "\tIF !CC R2 = R3;\n"
    "\tP2 = R2;\n"
    "\t[P5 + 20] = R0;\n"
    "\tM2 = R0;\n"
    "\tLSETUP (.Lhr_xf1, .Lhr_xf2) LC1 = P2;\n"
    ".Lhr_xf1:\n"
    "\tR2 = R6 << 18 || R0 = [I1++] || R4.L = W[I2--];\n"
    "\tR2 = R2 >> 1 || R1 = [P5 + 12] || R3 = [I1];\n"
    "\tR3 = R3 -|- R0 (S);\n"
    "\tR2.H = R3.H * R2.H, R2.L = R3.L * R2.H (T);\n"
    "\tR3 = R0 +|+ R2 (S) || R0 = [I0++] || NOP;\n"
    "\tR6 = R6 + R1 (NS) || R1 = [I0] || NOP;\n"
    "\tR1 = R1 -|- R0 (S);\n"
    "\tR2 = R7 << 18;\n"
    "\tR2 >>= 1;\n"
    "\tR2.H = R1.H * R2.H, R2.L = R1.L * R2.H (T);\n"
    "\tR2 = R0 +|+ R2 (S);\n"
    "\tR0 = R2 >>> 1 (V);\n"
    "\tR1 = R3 >>> 1 (V);\n"
    "\tR0 = R0 -|- R1 (S);\n"
    "\tR0.H = R0.H * R4.L, R0.L = R0.L * R4.L (T);\n"
    "\tR0 = R0 << 1 (V, S);\n"
    "\tR0 = R3 +|+ R0 (S) || R1 = [P5 + 16] || NOP;\n"
    "\tR7 = R7 + R5 (NS) || [P4++] = R0 || NOP;\n"
    "\tR2 = R6 >> 14;\n"
    "\tP1 = R2;\n"
    "\tR0 = R7 >> 14;\n"
    "\tP0 = R0;\n"
    "\tP1 = P3 + (P1 << 2);\n"
    "\tI1 = P1;\n"
    "\tP0 = P3 + (P0 << 2);\n"
    "\tI0 = P0;\n"
    ".Lhr_xf2:\n"
    "\tR5 = R5 + R1;\n"
    "\t[P5 + 4] = R6;\n"
    "\tIF CC JUMP .Lhr_noxf_m2;\n"
    ".Lhr_done:\n"
    "\t[P5 + 0] = R7;\n"
    "\t[P5 + 8] = R5;\n"
    "\tR0 = 0 (X);\n"
    "\tL0 = R0;\n"
    "\tL1 = R0;\n"
    "\t(R7:4, P5:3) = [SP++];\n"
    ".Lhr_ret:\n"
    "\tRTS;\n"
    ".Lhr_noxf_m2:\n"
    "\tR0 = 0 (X);\n"
    "\t[P5 + 20] = R0;\n"
    "\tR3 = M2;\n"
    "\tR3 = -R3;\n"
    ".Lhr_noxf:\n"
    "\tR4 = [P5 + 16];\n"
    "\tP2 = R3;\n"
    "\tCC = R4 == 0;\n"
    "\tIF !CC JUMP .Lhr_interp;\n"
    "\tR0 = 0x3fff (X);\n"
    "\tR0 = R7 & R0;\n"
    "\tCC = R0 == 0;\n"
    "\tIF !CC JUMP .Lhr_interp;\n"
    "\tR0 = 0x4000 (X);\n"
    "\tR1 = 4 (X);\n"
    "\tCC = R5 == R0;\n"
    "\tIF CC JUMP .Lhr_copy;\n"
    "\tR0 = -0x4000 (X);\n"
    "\tR1 = -4 (X);\n"
    "\tCC = R5 == R0;\n"
    "\tIF !CC JUMP .Lhr_interp;\n"
    ".Lhr_copy:\n"
    "\tM0 = R1;\n"
    "\tLSETUP (.Lhr_cp1, .Lhr_cp2) LC1 = P2;\n"
    ".Lhr_cp1:\n"
    "\tR0 = [I0 ++ M0];\n"
    ".Lhr_cp2:\n"
    "\t[P4++] = R0;\n"
    "\tR0 = I0;\n"
    "\tR1 = P3;\n"
    "\tR7 = R0 - R1;\n"
    "\tR7 <<= 12;\n"
    "\tJUMP.S .Lhr_done;\n"
    ".Lhr_interp:\n"
    "\tLSETUP (.Lhr_in1, .Lhr_in2) LC1 = P2;\n"
    ".Lhr_in1:\n"
    "\tR2 = R7 << 18 || R0 = [I0++] || NOP;\n"
    "\tR7 = R7 + R5 (NS) || R1 = [I0] || NOP;\n"
    "\tR3 = R7 >> 14;\n"
    "\tP0 = R3;\n"
    "\tR2 >>= 1;\n"
    "\tR1 = R1 -|- R0 (S);\n"
    "\tP0 = P3 + (P0 << 2);\n"
    "\tI0 = P0;\n"
    "\tR1.H = R1.H * R2.H, R1.L = R1.L * R2.H (T);\n"
    "\tR0 = R0 +|+ R1 (S);\n"
    ".Lhr_in2:\n"
    "\tR5 = R5 + R4 (NS) || [P4++] = R0 || NOP;\n"
    "\tJUMP.S .Lhr_done;\n"
    "\t.size _heads_render, . - _heads_render\n"
    "\t.text\n");
#else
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
#endif

/* ---- slicer: retrigger, roll, reverser, shuffler ------------------------------------------------------------- */

/* A slice starts `done` frames into the block: its length, and where head 0 plays it from. */
/* A jump of j slices of lt ticks lands a whole number of beats back. */
static int on_beat(uint32_t j, uint32_t lt)
{
    uint32_t m = j * lt;
    while (m >= 96) m -= 96;
    return !m;
}

static HEADS_FN void slice_other(State *s, const Ctx *c, uint32_t done, int fresh)
{
    __typeof__(s->fx.sl) *sl = &s->fx.sl;
    uint32_t now = live(c, done), k = sl->k, len, pos = now;
    int32_t rate = UNITY;
    sl->wrap = 0;
    if (s->cur == T_RETRIGGER) {
        len = ticks(c, ZONE(k_retrig, c->p1b));
        if (len > RING - 4 * MARGIN) len = RING - 4 * MARGIN;   /* a bar under 41 BPM: its capture fits the ring */
        if (k) {                                             /* a repeat: the captured slice, pitched per repeat */
            int32_t semis = ((c->p2b * 25) >> 8) - 12;
            rate = heads_semis_rate(clampi(semis * (int32_t)(k < 24 ? k : 24), -24, 24) * 65536);
            uint32_t got = c->wbase + done - sl->start_frame, span = len < got ? len : got;
            pos = sl->start;
            sl->span = (span > XF ? span : XF) << FRAC;
            sl->wrap = rate > UNITY;
            if (sl->wrap) sl->inv = heads_div_one_by((uint32_t)rate);
        }
    } else if (s->cur == T_ROLL) {
        if (!k) {
            len = ticks(c, ZONE(k_roll, c->p1b));
        } else {                                             /* each repeat shorter (P2 left, down to a half) */
            uint32_t d = heads_mul_u32_shr16(sl->len, (uint32_t)absi(c->b2) >> 15);   /* or longer (right, to 2x: */
            len = c->b2 < 0 ? sl->len - (d >> 1) : sl->len + d;   /* what followed the slice plays on) */
            if (len > RING / 4) len = RING / 4;
            if (len < ROLL_MIN) len = ROLL_MIN;
            pos = sl->start;
        }
    } else {                                                 /* T_SHUFFLER: a slice of the last 8, maybe bent */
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
    }
    sl->len = len > XF ? len : XF;
    sl->at = 0;
    if (fresh) heads_set(&sl->h, pos, rate);
    else if (pos != sl->h.pos[0] || rate != sl->h.rate[0]) heads_jump(&sl->h, pos, rate);
}

static HEADS_COLD uint32_t slice_rev_long(uint32_t len, uint32_t rate, uint32_t limit)
{
    while (len > XF && heads_mul_u32_shr16(len, rate << 2) > limit) len >>= 1;
    return len;
}

static HEADS_FN void slice_begin(State *s, const Ctx *c, uint32_t done, int fresh)
{
    if (s->cur != T_REVERSER) {
        slice_other(s, c, done, fresh);
        return;
    }
    __typeof__(s->fx.sl) *sl = &s->fx.sl;
    uint32_t now = live(c, done);
    int32_t rate = (int32_t)(heads_exp2_q16(c->b2 >> 15) >> 2);
    uint32_t len = ticks(c, ZONE(k_reverse, c->p1b));
    uint32_t limit = c->avail < RING / 2 ? c->avail : RING / 2;
    /* rate <= 32768 (2x), so for len < 0x20000 len * rate fits in 32-bit unsigned (same bits as mul_u32_shr16) */
    if (__builtin_expect(len >= 0x20000u, 0)) len = slice_rev_long(len, (uint32_t)rate, limit);
    else while (len > XF && ((len * (uint32_t)rate) >> 14) > limit) len >>= 1;
    rate = -rate;
    sl->wrap = 0;
    sl->len = len > XF ? len : XF;
    sl->at = 0;
    if (fresh) heads_set(&sl->h, now, rate);
    else if (now != sl->h.pos[0] || rate != sl->h.rate[0]) heads_jump(&sl->h, now, rate);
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

static HEADS_COLD uint32_t slicer_wrap_n(__typeof__(((Fx *)0)->sl) *sl, uint32_t n)
{
    uint32_t prog = sl->h.pos[0] - sl->start, rem = prog < sl->span ? sl->span - prog : 0;
    uint32_t nw = (heads_mul_u32_shr16(rem >> 4, sl->inv) >> 11) + 1;
    return n > nw ? nw : n;
}

static HEADS_COLD void slicer_wrap_check(__typeof__(((Fx *)0)->sl) *sl)
{
    if (sl->h.pos[0] - sl->start >= sl->span) heads_jump(&sl->h, sl->h.pos[0] - sl->span, sl->h.rate[0]);
}

static HEADS_FN void slicer_render(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.sl) *sl = &s->fx.sl;
    const uint32_t *ring = s->mem->ring;
    for (uint32_t done = 0; done < BLOCK;) {
        uint32_t n = BLOCK - done, left = sl->len - sl->at;
        if (n > left) n = left;
        if (__builtin_expect(sl->wrap, 0)) n = slicer_wrap_n(sl, n);
        heads_render(&sl->h, ring, y + done, n);
        done += n;
        sl->at += n;
        if (sl->at >= sl->len) {
            sl->k++;
            slice_begin(s, c, done, 0);
        } else if (__builtin_expect(sl->wrap, 0)) {
            slicer_wrap_check(sl);
        }
    }
    s->need = s->cur <= T_ROLL ? c->wbase + 2 * BLOCK - sl->start_frame : 0;
}

/* ---- varispeed: tape stop, backspin, scratch, slow ----------------------------------------------------------- */

static void vari_start(State *s, const Ctx *c, int fresh)
{
    __typeof__(s->fx.vs) *v = &s->fx.vs;
    uint32_t st = live(c, 0);
    v->start = st;
    v->start_frame = c->wbase;
    v->phase = 0;
    if (!fresh) {
        v->h.pos[1] = v->h.pos[0];
        v->h.rate[1] = v->h.rate[0];
        v->h.xf = XF;
    } else {
        v->h.xf = 0;
        v->amp = Q15;
    }
    v->h.pos[0] = st;
    v->h.rate[0] = UNITY;
    v->h.drate = 0;
}

typedef struct RateAmp { int32_t r, a; } RateAmp;           /* returned in R0, R1: no &amp1 stack spill in vari_render */

static HEADS_FN RateAmp vari_tapestop(fract32 u, fract32 b2)
{
    RateAmp ra = { 0, 0 };
    if (u == OPZ_ONE) return ra;
    fract32 w = OPZ_ONE - u, t = b2 >= 0 ? w : u;
    fract32 c3 = heads_mul_q31(heads_mul_q31(t, t), t);
    fract32 r = heads_lerp(w, b2 >= 0 ? c3 : OPZ_ONE - c3, absi(b2));
    ra.r = r > 0 ? r >> 17 : 0;
    ra.a = ra.r < UNITY / 8 ? ra.r * 16 : Q15;
    return ra;
}

static HEADS_FN RateAmp vari_backspin(State *s, const Ctx *c)
{
    __typeof__(s->fx.vs) *v = &s->fx.vs;
    RateAmp ra = { 0, Q15 };
    uint32_t t1 = s->t + BLOCK, Ta = ticks(c, 6);
    int32_t S = UNITY + heads_mul_q31(c->q2, 3 * UNITY);
    if (t1 < Ta) {
        ra.r = UNITY - heads_mul_q31((fract32)(t1 * heads_div_one_by(Ta)), UNITY + S);
        return ra;
    }
    fract32 u = heads_advance((fract32)v->phase, t1 - Ta < BLOCK ? t1 - Ta : BLOCK, ticks(c, ZONE(k_spin, c->p1b)));
    v->phase = (uint32_t)u;
    if (u == OPZ_ONE) {
        ra.a = 0;
        return ra;
    }
    fract32 w = OPZ_ONE - u;
    ra.r = -heads_mul_q31(heads_mul_q31(w, w), S);
    ra.a = -ra.r < UNITY / 8 ? -ra.r * 16 : Q15;
    return ra;
}

static HEADS_FN int32_t vari_scratch(State *s, const Ctx *c)
{
    __typeof__(s->fx.vs) *v = &s->fx.vs;
    uint32_t depth = 2205 + (uint32_t)heads_mul_q31(absi(c->b2), 6615);
    v->phase += (heads_div_one_by(ticks(c, ZONE(k_scratch, c->p1b))) << 1) * BLOCK;
    int32_t sx = (int32_t)(v->phase + 0x40000000u);
    int32_t sy = opz_shl_q31(heads_mul_q31(sx, OPZ_ONE - opz_abs_q31(sx)), 2);
    int32_t sn = opz_add_q31(sy, heads_mul_q31(0x1ccccccd, heads_mul_q31(sy, opz_abs_q31(sy)) - sy));
    fract32 u = 0x3fffffff - (sn >> 1);
    uint32_t target = v->start - (uint32_t)heads_mul_q31(u, (fract32)(depth << FRAC));
    v->h.rate[0] = (int32_t)(target - v->h.pos[0]) >> 6;
    v->h.drate = 0;
    s->need = c->wbase + 2 * BLOCK - v->start_frame + depth;
    return c->b2 > 0 && v->phase < 0x80000000u ? 0 : Q15;
}

static HEADS_COLD void vari_slow_jump(Heads *h, uint32_t now)
{
    heads_jump(h, now, h->rate[0]);
}

static HEADS_COLD void vari_silent(Heads *h, v2 *y)
{
    for (uint32_t i = 0; i < BLOCK; i++) y[i] = vsplat(0);
    h->rate[0] += h->drate * BLOCK;
}

static HEADS_FN void vari_render(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.vs) *v = &s->fx.vs;
    Heads *h = &v->h;
    int32_t amp1 = Q15;
    int cur = s->cur;
    if (cur == T_SCRATCH) {
        amp1 = vari_scratch(s, c);
    } else {
        int32_t rate1;
        if (cur == T_BACKSPIN) {
            RateAmp ra = vari_backspin(s, c);
            rate1 = ra.r;
            amp1 = ra.a;
        } else {
            (void)k_slow;
            uint32_t z = ((uint32_t)c->p1b * 7u) >> 8;
            fract32 u = heads_advance((fract32)v->phase, BLOCK, ticks(c, !z && cur == T_SLOW ? 0u : (uint32_t)k_stop[z]));
            v->phase = (uint32_t)u;
            if (cur == T_TAPESTOP) {
                RateAmp ra = vari_tapestop(u, c->b2);
                rate1 = ra.r;
                amp1 = ra.a;
            } else {
                rate1 = heads_semis_rate(heads_mul_q31(u, -(int32_t)c->p2b * 6144));
            }
        }
        h->drate = (rate1 - h->rate[0]) >> 6;
        if (cur == T_SLOW && !h->drate) h->rate[0] = rate1;   /* held: on its rate (the step's >> 6 falls short) */
        uint32_t delay = (live(c, 0) - h->pos[0]) >> FRAC;
        int32_t rd = (int32_t)c->avail - (int32_t)delay;
        uint32_t room = (uint32_t)(rd > 0 ? rd : 0);
        if (__builtin_expect(c->avail > 8192 && cur == T_SLOW && room < 4096, 0)) {   /* held long: back to live */
            vari_slow_jump(h, live(c, 0));
            delay = 0;
        } else if (room < 1024) {
            amp1 = mul15(amp1, (int32_t)room << 5);          /* fades out before the ring's oldest audio */
        }
        s->need = delay + 2 * BLOCK;
    }
    int32_t a = v->amp;
    if (__builtin_expect(!a && !amp1 && cur != T_SCRATCH, 0)) {   /* stopped: silence, the heads still */
        vari_silent(h, y);
        return;
    }
    heads_render(h, s->mem->ring, y, BLOCK);
    if (a != Q15 || amp1 != Q15) {
        int32_t da = (amp1 - a) >> 6;
#if defined(__bfin__)
        v2 *yp = y;
        const v2 *yr = y;
        int32_t n = BLOCK - 1;
        uint32_t t;
        __asm__ volatile(
            "%[t] = [%[yr]++];\n\t"
            "LSETUP (1f, 2f) LC1 = %[n];\n"
            "1: %[t].H = %[t].H * %[a].L, %[t].L = %[t].L * %[a].L (T);\n"
            "2: %[a] = %[a] + %[da] (NS) || [%[yp]++] = %[t] || %[t] = [%[yr]++];\n\t"
            "%[t].H = %[t].H * %[a].L, %[t].L = %[t].L * %[a].L (T);\n\t"
            "[%[yp]++] = %[t];"
            : [t] "=&d"(t), [a] "+d"(a), [yp] "+a"(yp), [yr] "+b"(yr)
            : [da] "d"(da), [n] "a"(n)
            : "LC1", "LT1", "LB1", "memory");
#else
        for (uint32_t i = 0; i < BLOCK; i++, a += da) y[i] = vmul(y[i], vsplat(a));
#endif
    }
    v->amp = amp1;
}

/* ---- grains: stretcher, freeze, pitch shift; the reverse delay's on the echo line ------------------------------ */

/* n frames of one grain at its window x its amp, into y (add: onto it). The window a triangle (two grains half a grain
 * apart sum to a constant: for grains of the same audio), or with `sine` (the table) a half sine (their powers sum to a
 * constant: for grains of different audio, the freeze's). Whole frames at rate +-1 are read without interpolation. */
#if defined(__bfin__)
static inline int grain_whole(const Grain *g)
{
    return !(g->rate & FRAC_MASK) && !(g->pos & FRAC_MASK);
}

/* Both grains whole-frame (integer frame rate, aligned), triangle window, fused in one hardware loop (11 cycles/sample). */
static inline __attribute__((always_inline)) void grains_whole_tri(Grain *g, const uint32_t *buf, uint32_t mask, v2 *y,
                                                                   uint32_t n)
{
    uint32_t buf_a = (uint32_t)(uintptr_t)buf, m = mask;
    v2 *yp = y;
    __asm__ volatile(
        "R4 = %[buf];\n\t"
        "R5 = %[mask];\n\t"
        "R0 = R5;\n\t"
        "R0 += 1;\n\t"
        "R0 <<= 2;\n\t"
        "B0 = R4;\n\t"
        "L0 = R0;\n\t"
        "B1 = R4;\n\t"
        "L1 = R0;\n\t"
        "R0 = [%[g]];\n\t"
        "R0 >>= 14;\n\t"
        "R0 = R0 & R5;\n\t"
        "R0 <<= 2;\n\t"
        "R0 = R0 + R4;\n\t"
        "I0 = R0;\n\t"
        "R0 = [%[g] + 4];\n\t"
        "R0 >>>= 12;\n\t"
        "M0 = R0;\n\t"
        "R0 = [%[g] + 24];\n\t"
        "R0 >>= 14;\n\t"
        "R0 = R0 & R5;\n\t"
        "R0 <<= 2;\n\t"
        "R0 = R0 + R4;\n\t"
        "I1 = R0;\n\t"
        "R0 = [%[g] + 28];\n\t"
        "R0 >>>= 12;\n\t"
        "M1 = R0;\n\t"
        "R0 = [%[g] + 20];\n\t"
        "R1 = [%[g] + 44];\n\t"
        "R1 = PACK(R1.L, R0.L);\n\t"
        "R6 = [%[g] + 8];\n\t"
        "R4 = [%[g] + 12];\n\t"
        "R7 = [%[g] + 32];\n\t"
        "R5 = [%[g] + 36];\n\t"
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: R0 = R6 >>> 31 || R2 = [I0 ++ M0] || NOP;\n\t"
        "R0 = R0 ^ R6;\n\t"
        "R0 = R0.H * R1.L;\n\t"
        "R2.H = R2.H * R0.H, R2.L = R2.L * R0.H (T) || R3 = [I1 ++ M1] || NOP;\n\t"
        "R0 = R7 >>> 31;\n\t"
        "R0 = R0 ^ R7;\n\t"
        "R0 = R0.H * R1.H;\n\t"
        "R0.H = R3.H * R0.H, R0.L = R3.L * R0.H (T);\n\t"
        "R0 = R2 +|+ R0 (S);\n\t"
        "R6 = R6 + R4 (NS) || [%[y]++] = R0 || NOP;\n"
        "2: R7 = R7 + R5 (NS);\n\t"
        "R0 = 0;\n\t"
        "L0 = R0;\n\t"
        "L1 = R0;\n\t"
        "R4 = B0;\n\t"
        "R2 = I0;\n\t"
        "R2 = R2 - R4;\n\t"
        "R2 <<= 12;\n\t"
        "[%[g]] = R2;\n\t"
        "[%[g] + 8] = R6;\n\t"
        "R3 = I1;\n\t"
        "R3 = R3 - R4;\n\t"
        "R3 <<= 12;\n\t"
        "[%[g] + 24] = R3;\n\t"
        "[%[g] + 32] = R7;"
        : [y] "+a"(yp)
        : [g] "a"(g), [buf] "m"(buf_a), [mask] "m"(m), [n] "a"(n)
        : "R0", "R1", "R2", "R3", "R4", "R5", "R6", "R7", "I0", "B0", "L0", "M0", "I1", "B1", "L1", "M1", "LC1", "LT1",
          "LB1", "memory");
}

/* One grain interpolated, triangle window, added into y (17 cycles/sample, stall-free). */
static inline __attribute__((always_inline)) void grain_interp_tri(Grain *g, const uint32_t *buf, uint32_t mask, v2 *y,
                                                                   uint32_t n)
{
    uint32_t m4 = mask << 2, buf_a = (uint32_t)(uintptr_t)buf;
    v2 *yp = y;
    __asm__ volatile(
        "R4 = %[buf];\n\t"
        "R5 = %[m4];\n\t"
        "R0 = [%[g]];\n\t"
        "I2 = R0;\n\t"
        "R0 = [%[g] + 4];\n\t"
        "M2 = R0;\n\t"
        "R0 = [%[g] + 8];\n\t"
        "I3 = R0;\n\t"
        "R0 = [%[g] + 12];\n\t"
        "M3 = R0;\n\t"
        "R1 = [%[g] + 20];\n\t"
        "B0 = R4;\n\t"
        "R0 = R5;\n\t"
        "R0 += 4;\n\t"
        "L0 = R0;\n\t"
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: R7 = I2;\n\t"
        "R0 = R7 >> 12 || I2 += M2 || NOP;\n\t"
        "R0 = R0 & R5;\n\t"
        "R0 = R0 + R4;\n\t"
        "I0 = R0;\n\t"
        "R6 = I3;\n\t"
        "R0 = R7 << 18 || I3 += M3 || NOP;\n\t"
        "R7 = R6 >>> 31;\n\t"
        "R7 = R7 ^ R6;\n\t"
        "R7 = R7.H * R1.L || R2 = [I0++] || NOP;\n\t"
        "R0 = R0 >> 1 || R3 = [I0] || NOP;\n\t"
        "R3 = R3 -|- R2 (S);\n\t"
        "R0.H = R3.H * R0.H, R0.L = R3.L * R0.H (T);\n\t"
        "R2 = R2 +|+ R0 (S);\n\t"
        "R0.H = R2.H * R7.H, R0.L = R2.L * R7.H (T) || R2 = [%[y]] || NOP;\n\t"
        "R0 = R2 +|+ R0 (S);\n"
        "2: [%[y]++] = R0;\n\t"
        "R0 = I2;\n\t"
        "[%[g]] = R0;\n\t"
        "R0 = I3;\n\t"
        "[%[g] + 8] = R0;\n\t"
        "R0 = 0;\n\t"
        "L0 = R0;"
        : [y] "+a"(yp)
        : [g] "a"(g), [buf] "m"(buf_a), [m4] "m"(m4), [n] "a"(n)
        : "R0", "R1", "R2", "R3", "R4", "R5", "R6", "R7", "I0", "B0", "L0", "I2", "M2", "I3", "M3", "LC1", "LT1",
          "LB1", "memory");
}

/* Both grains whole-frame, half-sine window, fused in one hardware loop (15 cycles/sample, stall-free). */
static inline __attribute__((always_inline)) void grains_whole_sine(Grain *g, const uint32_t *buf, uint32_t mask, v2 *y,
                                                                    uint32_t n, const fract32 *sine)
{
    uint32_t buf_a = (uint32_t)(uintptr_t)buf, m = mask;
    v2 *yp = y;
    __asm__ volatile(
        "R4 = %[buf];\n\t"
        "R5 = %[mask];\n\t"
        "R0 = R5;\n\t"
        "R0 += 1;\n\t"
        "R0 <<= 2;\n\t"
        "B0 = R4;\n\t"
        "L0 = R0;\n\t"
        "B1 = R4;\n\t"
        "L1 = R0;\n\t"
        "R0 = [%[g]];\n\t"
        "R0 >>= 14;\n\t"
        "R0 = R0 & R5;\n\t"
        "R0 <<= 2;\n\t"
        "R0 = R0 + R4;\n\t"
        "I0 = R0;\n\t"
        "R0 = [%[g] + 4];\n\t"
        "R0 >>>= 12;\n\t"
        "M0 = R0;\n\t"
        "R0 = [%[g] + 24];\n\t"
        "R0 >>= 14;\n\t"
        "R0 = R0 & R5;\n\t"
        "R0 <<= 2;\n\t"
        "R0 = R0 + R4;\n\t"
        "I1 = R0;\n\t"
        "R0 = [%[g] + 28];\n\t"
        "R0 >>>= 12;\n\t"
        "M1 = R0;\n\t"
        "R0 = [%[g] + 20];\n\t"
        "R1 = [%[g] + 44];\n\t"
        "R1 = PACK(R1.L, R0.L);\n\t"
        "R6 = [%[g] + 8];\n\t"
        "R4 = [%[g] + 12];\n\t"
        "R7 = [%[g] + 32];\n\t"
        "R5 = [%[g] + 36];\n\t"
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: R0 = R6 >> 20 || R2 = [I0 ++ M0] || NOP;\n\t"
        "P2 = R0;\n\t"
        "R0 = R7 >> 20 || R3 = [I1 ++ M1] || NOP;\n\t"
        "P3 = R0;\n\t"
        "R6 = R6 + R4 (NS);\n\t"
        "R7 = R7 + R5 (NS);\n\t"
        "P2 = %[sn] + (P2 << 2);\n\t"
        "P3 = %[sn] + (P3 << 2);\n\t"
        "R0 = [P2];\n\t"
        "R0 = R0.H * R1.L;\n\t"
        "R2.H = R2.H * R0.H, R2.L = R2.L * R0.H (T) || R0 = [P3] || NOP;\n\t"
        "R0 = R0.H * R1.H;\n\t"
        "R0.H = R3.H * R0.H, R0.L = R3.L * R0.H (T);\n\t"
        "R0 = R2 +|+ R0 (S);\n"
        "2: [%[y]++] = R0;\n\t"
        "R0 = 0;\n\t"
        "L0 = R0;\n\t"
        "L1 = R0;\n\t"
        "R4 = B0;\n\t"
        "R2 = I0;\n\t"
        "R2 = R2 - R4;\n\t"
        "R2 <<= 12;\n\t"
        "[%[g]] = R2;\n\t"
        "[%[g] + 8] = R6;\n\t"
        "R3 = I1;\n\t"
        "R3 = R3 - R4;\n\t"
        "R3 <<= 12;\n\t"
        "[%[g] + 24] = R3;\n\t"
        "[%[g] + 32] = R7;"
        : [y] "+a"(yp)
        : [g] "a"(g), [buf] "m"(buf_a), [mask] "m"(m), [sn] "a"(sine), [n] "a"(n)
        : "R0", "R1", "R2", "R3", "R4", "R5", "R6", "R7", "P2", "P3", "I0", "B0", "L0", "M0", "I1", "B1", "L1", "M1",
          "LC1", "LT1", "LB1", "memory");
}

/* One grain interpolated, half-sine window, added into y (18 cycles/sample, stall-free). */
static inline __attribute__((always_inline)) void grain_interp_sine(Grain *g, const uint32_t *buf, uint32_t mask, v2 *y,
                                                                    uint32_t n, const fract32 *sine)
{
    uint32_t m4 = mask << 2, buf_a = (uint32_t)(uintptr_t)buf;
    v2 *yp = y;
    __asm__ volatile(
        "R4 = %[buf];\n\t"
        "R5 = %[m4];\n\t"
        "R0 = [%[g]];\n\t"
        "I2 = R0;\n\t"
        "R0 = [%[g] + 4];\n\t"
        "M2 = R0;\n\t"
        "R0 = [%[g] + 8];\n\t"
        "I3 = R0;\n\t"
        "R0 = [%[g] + 12];\n\t"
        "M3 = R0;\n\t"
        "R1 = [%[g] + 20];\n\t"
        "B0 = R4;\n\t"
        "R0 = R5;\n\t"
        "R0 += 4;\n\t"
        "L0 = R0;\n\t"
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: R7 = I2;\n\t"
        "R0 = R7 >> 12 || I2 += M2 || NOP;\n\t"
        "R0 = R0 & R5;\n\t"
        "R0 = R0 + R4;\n\t"
        "I0 = R0;\n\t"
        "R6 = I3;\n\t"
        "R0 = R6 >> 20 || I3 += M3 || NOP;\n\t"
        "P2 = R0;\n\t"
        "R0 = R7 << 18 || R2 = [I0++] || NOP;\n\t"
        "R0 = R0 >> 1 || R3 = [I0] || NOP;\n\t"
        "R3 = R3 -|- R2 (S);\n\t"
        "P2 = %[sn] + (P2 << 2);\n\t"
        "R0.H = R3.H * R0.H, R0.L = R3.L * R0.H (T) || R7 = [P2] || NOP;\n\t"
        "R2 = R2 +|+ R0 (S);\n\t"
        "R7 = R7.H * R1.L;\n\t"
        "R0.H = R2.H * R7.H, R0.L = R2.L * R7.H (T) || R2 = [%[y]] || NOP;\n\t"
        "R0 = R2 +|+ R0 (S);\n"
        "2: [%[y]++] = R0;\n\t"
        "R0 = I2;\n\t"
        "[%[g]] = R0;\n\t"
        "R0 = I3;\n\t"
        "[%[g] + 8] = R0;\n\t"
        "R0 = 0;\n\t"
        "L0 = R0;"
        : [y] "+a"(yp)
        : [g] "a"(g), [buf] "m"(buf_a), [m4] "m"(m4), [sn] "a"(sine), [n] "a"(n)
        : "R0", "R1", "R2", "R3", "R4", "R5", "R6", "R7", "P2", "I0", "B0", "L0", "I2", "M2", "I3", "M3", "LC1", "LT1",
          "LB1", "memory");
}

static inline void grain_zero(v2 *y, uint32_t n)
{
    v2 *yp = y;
    __asm__ volatile("R0 = 0;\n\t"
                     "LSETUP (1f, 1f) LC1 = %[n];\n"
                     "1: [%[y]++] = R0;"
                     : [y] "+a"(yp)
                     : [n] "a"(n)
                     : "R0", "LC1", "LT1", "LB1", "memory");
}

static __attribute__((noinline)) void grains_run(Grain *g, const uint32_t *buf, uint32_t mask, v2 *y, uint32_t n)
{
    if (__builtin_expect((int32_t)n <= 0, 0)) return;
    if (__builtin_expect(!g[0].amp && !g[1].amp, 0)) {
        grain_zero(y, n);
        g[0].pos += (uint32_t)g[0].rate * n;
        g[0].ph += g[0].inc * n;
        g[1].pos += (uint32_t)g[1].rate * n;
        g[1].ph += g[1].inc * n;
        return;
    }
    if (grain_whole(&g[0]) && grain_whole(&g[1])) {
        grains_whole_tri(g, buf, mask, y, n);
        return;
    }
    grain_zero(y, n);
    for (int k = 0; k < 2; k++) {
        if (!g[k].amp) {
            g[k].pos += (uint32_t)g[k].rate * n;
            g[k].ph += g[k].inc * n;
        } else {
            grain_interp_tri(&g[k], buf, mask, y, n);
        }
    }
}

static __attribute__((noinline)) void grains_run_sine(Grain *g, const uint32_t *buf, uint32_t mask, v2 *y, uint32_t n,
                                                      const fract32 *sine)
{
    if (__builtin_expect((int32_t)n <= 0, 0)) return;
    if (__builtin_expect(!g[0].amp && !g[1].amp, 0)) {
        grain_zero(y, n);
        g[0].pos += (uint32_t)g[0].rate * n;
        g[0].ph += g[0].inc * n;
        g[1].pos += (uint32_t)g[1].rate * n;
        g[1].ph += g[1].inc * n;
        return;
    }
    if (__builtin_expect(grain_whole(&g[0]) && grain_whole(&g[1]), 1)) {
        grains_whole_sine(g, buf, mask, y, n, sine);
        return;
    }
    grain_zero(y, n);
    for (int k = 0; k < 2; k++) {
        if (!g[k].amp) {
            g[k].pos += (uint32_t)g[k].rate * n;
            g[k].ph += g[k].inc * n;
        } else {
            grain_interp_sine(&g[k], buf, mask, y, n, sine);
        }
    }
}
#else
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
#endif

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
static __attribute__((noinline)) void grain_spawn(State *s, const Ctx *c, Grain *g, uint32_t done)
{
    __typeof__(s->fx.gr) *gr = &s->fx.gr;
    uint32_t now = live(c, done), len, back;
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
        uint32_t h = hash32(++gr->seed);
        len = 882 + (((uint32_t)c->p1b * 21168) >> 8);       /* or some grains an octave up, a fifth up or an */
        uint32_t held = (now - gr->src) >> FRAC;             /* octave down (right: a shimmer), ending there */
        uint32_t jit = (len >> 1) + (c->b2 < 0 ? (uint32_t)opz_mul_q31(-c->b2, 44100) : 0);
        uint32_t limit = c->avail > held + 4 * BLOCK ? c->avail - held - 3 * BLOCK : BLOCK;   /* what the ring holds */
        if (len > limit) len = limit;
        if (jit > limit - len) jit = limit - len;
        uint32_t off = ((h & 0xffff) * jit) >> 16, span = len;
        if (__builtin_expect(c->b2 > 0 && ((h >> 16) & 0xff) < (uint32_t)(c->b2 >> 23), 0)) {
            static const int32_t k_shimmer[4] = { 2 * UNITY, 2 * UNITY, 24548, UNITY / 2 };   /* +12, +12, +7, -12 */
            int32_t r = k_shimmer[(h >> 24) & 3];
            uint32_t sp = (len * (uint32_t)r) >> FRAC;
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
    if (back + 2 * BLOCK > c->avail) {
        g->pos = pos;
        g->rate = rate;
        g->ph = 0;
        g->inc = 0;
        g->left = (int32_t)len;
        g->amp = 0;
    } else {
        grain_set(g, pos, rate, len, amp);
    }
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

static __attribute__((noinline)) void grains_render(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.gr) *gr = &s->fx.gr;
    int cur = s->cur;
    for (uint32_t done = 0; done < BLOCK;) {
        uint32_t n = BLOCK - done;
        if (n > (uint32_t)gr->g[0].left) n = (uint32_t)gr->g[0].left;
        if (n > (uint32_t)gr->g[1].left) n = (uint32_t)gr->g[1].left;
        if (cur == T_FREEZE) grains_run_sine(gr->g, s->mem->ring, RING_MASK, y + done, n, s_cb->g_sine);
        else grains_run(gr->g, s->mem->ring, RING_MASK, y + done, n);
        done += n;
        for (int k = 0; k < 2; k++)
            if (__builtin_expect(!(gr->g[k].left -= (int32_t)n), 0)) grain_spawn(s, c, &gr->g[k], done);
    }
    uint32_t now = live(c, BLOCK);
    if (cur == T_STRETCHER) {
        gr->src += (uint32_t)ZONE(k_stretch, c->p1b) * BLOCK;
        if (__builtin_expect((now - gr->src) >> FRAC > RING - 70000 - 2 * MARGIN - 2 * BLOCK, 0))
            gr->src = now;                                   /* latched long: back to live, the grains crossfading */
    }
    uint32_t held = cur == T_STRETCHER || cur == T_FREEZE ? (now - gr->src) >> FRAC : 0;
    s->need = held + (cur == T_FREEZE ? 80000 : 70000);      /* the longest grain, spread or look-back */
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
static inline __attribute__((always_inline)) int32_t send_step(const State *s)
{
    int32_t d = (-(int32_t)(s->mode == M_ON) & Q15) - s->fx.ec.send;
    return clampi(d >> 6, -256, 256);
}

/* A feedback from the last block's (*fb, Q31) to `to` across this one: its start, *fb its end, *step per sample. */
static int32_t fb_ramp(int32_t *fb, int32_t to, int32_t *step)
{
    int32_t f = *fb, d = ((to >> 1) - (f >> 1)) >> 5;
    *fb = (int32_t)((uint32_t)f + (uint32_t)d * BLOCK);    /* d x 64 alone may not fit (-1 to 1): the sum does */
    *step = d;
    return f;
}

/* A tap is valid once the effect has written as far back: per sample only while it hasn't for the whole block. */
static inline __attribute__((always_inline)) int all_valid(const State *s, int32_t d0, int32_t d1)
{
    return (uint32_t)((d0 > d1 ? d0 : d1) >> FRAC) + 2 <= s->efill;
}

#if defined(__bfin__)
#define ECHO_OS __attribute__((noinline, optimize("Os")))
#define ECHO_ALIGN32 __attribute__((aligned(32)))
#else
#define ECHO_OS __attribute__((noinline))
#define ECHO_ALIGN32
#endif

/* Non-unrolled opz_div_one_by shared by reverse delay and modulation (keeps cold code lines small). */
static ECHO_OS ECHO_ALIGN32 uint32_t echo_div_one_by(uint32_t n)
{
    if (n <= 1) return 0x7fffffffu;
    if (n > 0x7fffffffu) return 0;
    int k = opz_norm32((int32_t)n);
    int32_t m = (int32_t)(n << k);
    fract32 h = 884257973 + (OPZ_ONE - opz_mul_q31(2021161080, m));
    for (int i = 0; i < 3; i++) {
#if defined(__bfin__)
        __asm__ volatile("" : "+d"(h));
#endif
        int32_t e = (int32_t)(0x80000000u - ((uint32_t)opz_mul_q31(m, h) << 1));
        h = opz_add_q31(h, opz_mul_q31(h, e));
    }
    return (uint32_t)h >> (30 - k);
}

/* 0.05 .. 10 Hz LFO increment from P1 (same bits as opz_mul_u32_shr16(4870, opz_exp2_q16(opz_mul_q31(q1, RATE_OCT)))). */
static ECHO_OS ECHO_ALIGN32 uint32_t echo_mod_inc(fract32 q1)
{
    int32_t x = opz_mul_q31(q1, RATE_OCT);
    uint32_t f = (uint32_t)x & 0xffffu, p = 5125u;
    p = (opz_mul_u16(p, f) >> 16) + 14824u;
    p = (opz_mul_u16(p, f) >> 16) + 45586u;
    p = (opz_mul_u16(p, f) >> 16) + 65536u;
    uint32_t e2 = p << (x >> 16);
    return opz_mul_u16(4870u, e2 >> 16) + (opz_mul_u16(4870u, e2) >> 16);
}

/* 26-byte aligned Q31 multiply subroutine (keeps inline LFO compact with zero self-call recursion warning). */
#if defined(__bfin__)
static __attribute__((noinline, used)) ECHO_ALIGN32 fract32 echo_mul_q31(fract32 a, fract32 b) __asm__("_echo_mul_q31");
static __attribute__((noinline, used)) ECHO_ALIGN32 fract32 echo_mul_q31(fract32 a, fract32 b)
{
    return opz_mul_q31(a, b);
}
#endif

/* Flanger LFO step + both channels' tap delays, inlined in mod_render so outputs stay in registers. */
static inline __attribute__((always_inline)) void echo_flanger_lfo(fract32 q1, uint32_t lfo,
                                                                   uint32_t *ph_out, int32_t *l1_out, int32_t *r1_out)
{
#if defined(__bfin__)
    uint32_t ph = lfo;
    int32_t l1, r1;
    __asm__ volatile(
        "R0 = %[q1]; I0 = %[ph];\n\t"
        "R1.H = 0x7; R1.L = 0xa4d4;\n\t"                    /* RATE_OCT = 500948 */
        "CALL _echo_mul_q31;\n\t"
        "R2 = R0.L (Z); R3 = R0 >>> 16;\n\t"
        "R0 = 5125 (X);\n\t"
        "R0 = R0.L * R2.L (FU); R0 >>= 16; R1 = 14824 (X); R0 = R0 + R1;\n\t"
        "R0 = R0.L * R2.L (FU); R0 >>= 16; R1 = 45586 (Z); R0 = R0 + R1;\n\t"
        "R0 = R0.L * R2.L (FU); R0 >>= 16; BITSET(R0, 16);\n\t"
        "R0 <<= R3;\n\t"
        "R2 = 4870 (X);\n\t"
        "R1 = R0.L * R2.L (FU); R1 >>= 16;\n\t"
        "R0 >>= 16; R0 = R0.L * R2.L (FU); R0 = R0 + R1;\n\t"
        "R0 <<= 6; R1 = I0; R0 = R0 + R1;\n\t"
        "%[ph] = R0; I0 = R0;\n\t"
        "R1 = 1 (X); R1 <<= 30; M0 = R1;\n\t"
        "P1 = 2;\n\t"
        "LSETUP (1f, 2f) LC0 = P1;\n"
        "1: R0 = I0;\n\t"
        "R2 = ABS R0;\n\t"
        "R1 = -1 (X); R1 >>= 1; R1 = R1 - R2;\n\t"
        "CALL _echo_mul_q31;\n\t"
        "R0 = R0 << 2 (S); I1 = R0;\n\t"
        "R1 = ABS R0;\n\t"
        "CALL _echo_mul_q31;\n\t"
        "R1 = I1; R0 = R0 - R1;\n\t"
        "R1.H = 0x1ccc; R1.L = 0xcccd;\n\t"
        "CALL _echo_mul_q31;\n\t"
        "R1 = I1; R0 = R1 + R0 (S);\n\t"
        "R1 = 123 (X); R1 <<= 14;\n\t"                      /* 123 << FRAC */
        "CALL _echo_mul_q31;\n\t"
        "R1 = 33 (X); R1 <<= 16; R0 = R0 + R1;\n\t"         /* 132 << FRAC */
        "%[l1] = %[r1]; %[r1] = R0;\n"
        "2: I0 += M0;"
        : [ph] "+d"(ph), [l1] "=d"(l1), [r1] "=d"(r1)
        : [q1] "d"(q1)
        : "R0", "R1", "R2", "R3", "P1", "I0", "I1", "M0", "A0", "A1", "LC0", "LT0", "LB0", "RETS", "CC");
    *ph_out = ph;
    *l1_out = l1;
    *r1_out = r1;
#else
    uint32_t ph = lfo + echo_mod_inc(q1) * BLOCK;
    *ph_out = ph;
    *l1_out = (132 << FRAC) + opz_mul_q31(opz_sine(ph), 123 << FRAC);
    *r1_out = (132 << FRAC) + opz_mul_q31(opz_sine(ph + 0x40000000u), 123 << FRAC);
#endif
}

static inline __attribute__((always_inline)) uint32_t vpack16(int32_t lo, int32_t hi)
{
#if defined(__bfin__)
    uint32_t r;
    __asm__("%0 = PACK(%2.L, %1.L);" : "=d"(r) : "d"(lo), "d"(hi));
    return r;
#else
    return W(vpair(lo, hi));
#endif
}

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

/* The echoes' input and feedback by P2's side (host path; Blackfin uses the asm loops below). */
static inline __attribute__((always_inline)) v2 echo_in(v2 x, v2 lp, v2 t, v2 sv, v2 fv, int32_t pp, const int pong)
{
    if (pong == 0) return vadd(vmul(x, sv), vmul(lp, fv));
    v2 m = V(W(vadd(vhalf(x), vhalf(vswap(x)))) & 0xffffu), tx = vswap(t);
    if (pong == 1) return vadd(vmul(m, sv), vmul(tx, fv));
    v2 a = vsplat(pp);
    return vadd(vmul(vmix(x, m, pp), sv), vmul(vadd(lp, vmul(vsub(tx, lp), a)), fv));
}

/* P2's side for the delay and the reverse delay, from the centre out: the first half raises the feedback (squared, to
 * 60 %) with the signal at full; the second half fades the signal out while the feedback goes on to 90 %: only the
 * repeats at the end. fb: the feedback (Q15); dq: the signal kept (Q15). */
#define FB_HALF     19661                   /* the feedback halfway out (0.6) */
#define FB_MAX      29491                   /* at the end (0.9) */
#define FB_LIMIT    12136                   /* the loop's soft limit per unit of feedback: 1/3 at FB_MAX (Q15) */
static inline __attribute__((always_inline)) void echo_side(const Ctx *c, int32_t *fb, int32_t *dq)
{
    int32_t u = absi(c->b2) >> 16;
    if (u < 16384) {
        int32_t v = u << 1;
        *fb = mul15(mul15(v, v), FB_HALF);
        *dq = Q15;
    } else {
        int32_t v = (u - 16384) << 1;
        *fb = FB_HALF + mul15(v, FB_MAX - FB_HALF);
        *dq = Q15 - v;
    }
}

static const uint32_t k_silent[BLOCK];                      /* a tap not written yet reads these */

/* State passed into the shared delay / reverse-delay segment runners. */
typedef struct EchoState {
    const v2 *x;          /* +0x00 */
    v2 *y;                /* +0x04 */
    const uint32_t *r0;   /* +0x08 */
    const uint32_t *r1;   /* +0x0c */
    uint32_t *wp;         /* +0x10 */
    uint32_t lp;          /* +0x14 */
    uint32_t sf;          /* +0x18: fv.H | sv.L */
    uint32_t sfd;         /* +0x1c: fd.H | sd.L */
    uint32_t dg;          /* +0x20: g.H  | dv.L */
    uint32_t dgd;         /* +0x24: 32.H | dd.L */
    uint32_t kp;          /* +0x28: 0x5000.H | kv.L */
    int32_t pp;           /* +0x2c */
    int32_t dp;           /* +0x30 */
    uint32_t pk;          /* +0x34 */
} EchoState;

#if defined(__bfin__)
_Static_assert(__builtin_offsetof(EchoState, x) == 0x00, "EchoState.x");
_Static_assert(__builtin_offsetof(EchoState, y) == 0x04, "EchoState.y");
_Static_assert(__builtin_offsetof(EchoState, r0) == 0x08, "EchoState.r0");
_Static_assert(__builtin_offsetof(EchoState, r1) == 0x0c, "EchoState.r1");
_Static_assert(__builtin_offsetof(EchoState, wp) == 0x10, "EchoState.wp");
_Static_assert(__builtin_offsetof(EchoState, lp) == 0x14, "EchoState.lp");
_Static_assert(__builtin_offsetof(EchoState, sf) == 0x18, "EchoState.sf");
_Static_assert(__builtin_offsetof(EchoState, sfd) == 0x1c, "EchoState.sfd");
_Static_assert(__builtin_offsetof(EchoState, dg) == 0x20, "EchoState.dg");
_Static_assert(__builtin_offsetof(EchoState, dgd) == 0x24, "EchoState.dgd");
_Static_assert(__builtin_offsetof(EchoState, kp) == 0x28, "EchoState.kp");
_Static_assert(__builtin_offsetof(EchoState, pp) == 0x2c, "EchoState.pp");
_Static_assert(__builtin_offsetof(EchoState, dp) == 0x30, "EchoState.dp");
_Static_assert(__builtin_offsetof(EchoState, pk) == 0x34, "EchoState.pk");
#endif

/* Whole silent-tap block shared by delay and reverse delay (Block 0 / startup, non-wrapping wp, lp == 0).
 * Keeps Block 0 code footprint tiny (~7 lines); pong == 2 is first to sit right next to the prologue and epilogue. */
static __attribute__((noinline)) void echo_silent_block(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.ec) *e = &s->fx.ec;
    int32_t df, fq, dq;
    echo_side(c, &fq, &dq);
    fb_ramp(&e->fb, fq * 65536, &df);
    int32_t kl = mul15(fq, FB_LIMIT);
    int pong = (c->b2 > 0) != (e->pp == Q15) ? 2 : c->b2 > 0;
    int32_t send = e->send, ds = send_step(s);
    int32_t dq0 = e->dq, dq1 = s->mode == M_ON ? ((dq >> 1) + 32) & ~63 : DRY_FULL, dd = (dq1 - dq0) >> 6;
    e->send = send + ds * BLOCK;
    e->dq = dq1;
    const v2 *xp = c->x;
    v2 *yp = y;
    uint32_t *wp = s->mem->echo + (s->epos & ECHO_MASK);
#if defined(__bfin__)
    uint32_t dg = W(vpair(dq0, kl));                        /* kv in .H (untouched as dgd.H == 0), dv in .L */
    uint32_t dgd = W(vpair(dd, 0));
    uint32_t n = BLOCK;
    if (pong == 2) {
        int32_t dp = ((e->pp ? 0 : Q15) - e->pp) >> 6;
        uint32_t sf = W(vpair(send >> 1, e->pp)), sfd = W(vpair(ds >> 1, dp));
        uint32_t t0, t1, t2;
        __asm__ volatile(
            "LSETUP (1f, 2f) LC1 = %[n];\n"
            "1: %[t2] = [%[x]++];\n\t"
            "%[t0].H = %[t2].H * %[dg].L, %[t0].L = %[t2].L * %[dg].L (T);\n\t"
            "%[t1] = PACK(%[t2].L, %[t2].H) || [%[y]++] = %[t0] || NOP;\n\t"
            "%[t0] = %[t2] >>> 1 (V, S);\n\t"
            "%[t1] = %[t1] >>> 1 (V, S);\n\t"
            "%[t1] = %[t0] +|+ %[t1] (S);\n\t"
            "%[t1] = %[t1].L (Z);\n\t"
            "%[t1] = %[t1] >>> 1 (V, S);\n\t"
            "%[t1] = %[t1] -|- %[t0] (S);\n\t"
            "%[t1].H = %[t1].H * %[sf].H, %[t1].L = %[t1].L * %[sf].H (T);\n\t"
            "%[t1] = %[t1] << 1 (V, S);\n\t"
            "%[t2] = %[t2] +|+ %[t1] (S);\n\t"
            "%[t2].H = %[t2].H * %[sf].L, %[t2].L = %[t2].L * %[sf].L (T);\n\t"
            "%[t0].H = %[t2].H * %[t2].H, %[t0].L = %[t2].L * %[t2].L (T);\n\t"
            "%[t0].H = %[t0].H * %[t2].H, %[t0].L = %[t0].L * %[t2].L (T);\n\t"
            "%[t0].H = %[t0].H * %[dg].H, %[t0].L = %[t0].L * %[dg].H (T);\n\t"
            "%[t2] = %[t2] -|- %[t0] (S);\n\t"
            "%[sf] = %[sf] +|+ %[sfd] (S) || [%[wp]++] = %[t2] || NOP;\n"
            "2: %[dg] = %[dg] +|+ %[dgd] (S);"
            : [x] "+a"(xp), [y] "+a"(yp), [wp] "+a"(wp), [sf] "+d"(sf), [dg] "+d"(dg),
              [t0] "=&d"(t0), [t1] "=&d"(t1), [t2] "=&d"(t2)
            : [sfd] "d"(sfd), [dgd] "d"(dgd), [n] "a"(n)
            : "LC1", "LT1", "LB1", "CC", "memory");
        e->pp = ((int32_t)sf >> 16) > Q15 / 2 ? Q15 : 0;
    } else if (pong == 0) {
        uint32_t sf = W(vpair(send >> 1, 0)), sfd = W(vpair(ds >> 1, 0));
        uint32_t t0, t2;
        __asm__ volatile(
            "LSETUP (1f, 2f) LC1 = %[n];\n"
            "1: %[t2] = [%[x]++];\n\t"
            "%[t0].H = %[t2].H * %[dg].L, %[t0].L = %[t2].L * %[dg].L (T);\n\t"
            "%[t2].H = %[t2].H * %[sf].L, %[t2].L = %[t2].L * %[sf].L (T) || [%[y]++] = %[t0] || NOP;\n\t"
            "%[t0].H = %[t2].H * %[t2].H, %[t0].L = %[t2].L * %[t2].L (T);\n\t"
            "%[t0].H = %[t0].H * %[t2].H, %[t0].L = %[t0].L * %[t2].L (T);\n\t"
            "%[t0].H = %[t0].H * %[dg].H, %[t0].L = %[t0].L * %[dg].H (T);\n\t"
            "%[t2] = %[t2] -|- %[t0] (S);\n\t"
            "%[sf] = %[sf] +|+ %[sfd] (S) || [%[wp]++] = %[t2] || NOP;\n"
            "2: %[dg] = %[dg] +|+ %[dgd] (S);"
            : [x] "+a"(xp), [y] "+a"(yp), [wp] "+a"(wp), [sf] "+d"(sf), [dg] "+d"(dg),
              [t0] "=&d"(t0), [t2] "=&d"(t2)
            : [sfd] "d"(sfd), [dgd] "d"(dgd), [n] "a"(n)
            : "LC1", "LT1", "LB1", "CC", "memory");
    } else {
        uint32_t sf = W(vpair(send >> 1, 0)), sfd = W(vpair(ds >> 1, 0));
        uint32_t t0, t1, t2;
        __asm__ volatile(
            "LSETUP (1f, 2f) LC1 = %[n];\n"
            "1: %[t2] = [%[x]++];\n\t"
            "%[t0].H = %[t2].H * %[dg].L, %[t0].L = %[t2].L * %[dg].L (T);\n\t"
            "%[t1] = PACK(%[t2].L, %[t2].H) || [%[y]++] = %[t0] || NOP;\n\t"
            "%[t0] = %[t2] >>> 1 (V, S);\n\t"
            "%[t1] = %[t1] >>> 1 (V, S);\n\t"
            "%[t1] = %[t0] +|+ %[t1] (S);\n\t"
            "%[t1] = %[t1].L (Z);\n\t"
            "%[t2].H = %[t1].H * %[sf].L, %[t2].L = %[t1].L * %[sf].L (T);\n\t"
            "%[t0].H = %[t2].H * %[t2].H, %[t0].L = %[t2].L * %[t2].L (T);\n\t"
            "%[t0].H = %[t0].H * %[t2].H, %[t0].L = %[t0].L * %[t2].L (T);\n\t"
            "%[t0].H = %[t0].H * %[dg].H, %[t0].L = %[t0].L * %[dg].H (T);\n\t"
            "%[t2] = %[t2] -|- %[t0] (S);\n\t"
            "%[sf] = %[sf] +|+ %[sfd] (S) || [%[wp]++] = %[t2] || NOP;\n"
            "2: %[dg] = %[dg] +|+ %[dgd] (S);"
            : [x] "+a"(xp), [y] "+a"(yp), [wp] "+a"(wp), [sf] "+d"(sf), [dg] "+d"(dg),
              [t0] "=&d"(t0), [t1] "=&d"(t1), [t2] "=&d"(t2)
            : [sfd] "d"(sfd), [dgd] "d"(dgd), [n] "a"(n)
            : "LC1", "LT1", "LB1", "CC", "memory");
    }
#else
    v2 sv = vsplat(send >> 1), sd = vsplat(ds >> 1), dv = vsplat(dq0), ddv = vsplat(dd), kv = vsplat(kl), z = vsplat(0);
    int32_t pp = e->pp, dp = pong == 2 ? ((e->pp ? 0 : Q15) - e->pp) >> 6 : 0;
    for (uint32_t i = 0; i < BLOCK; i++) {
        v2 xx = *xp++;
        v2 u = pong == 0 ? echo_in(xx, z, z, sv, z, pp, 0)
               : pong == 1 ? echo_in(xx, z, z, sv, z, pp, 1) : echo_in(xx, z, z, sv, z, pp, 2);
        *wp++ = W(vlimit(u, kv));
        *yp++ = vmul(xx, dv);
        pp += dp;
        sv = vadd(sv, sd);
        dv = vadd(dv, ddv);
    }
    if (pong == 2) e->pp = pp > Q15 / 2 ? Q15 : 0;
#endif
}

#define ECHO_CLOBBERS \
    "R0", "R1", "R2", "R3", "R4", "R5", "R6", "R7", "P0", "P1", "P2", "I0", "I1", "I2", "M0", "M1", "M2", "B0", \
    "LC1", "LT1", "LB1", "CC", "memory"

/* Still non-wrapping segment for delay / reverse delay (pong 0 dark, 1 ping-pong). */
static __attribute__((noinline)) void echo_seg_still(EchoState *st, uint32_t n, int pong)
{
    if (!n) return;
#if defined(__bfin__)
    if (!pong) {
        __asm__ volatile(
            "P0 = [%[st] + 0x00];\n\t"
            "P1 = [%[st] + 0x04];\n\t"
            "R0 = [%[st] + 0x08]; I0 = R0;\n\t"
            "P2 = [%[st] + 0x10];\n\t"
            "R4 = [%[st] + 0x14];\n\t"
            "R5 = [%[st] + 0x18];\n\t"
            "R6 = [%[st] + 0x20];\n\t"
            "R3 = [%[st] + 0x28];\n\t"
            "R6 = PACK(R3.H, R6.L);\n\t"
            "R7 = [%[st] + 0x34];\n\t"
            "LSETUP (1f, 2f) LC1 = %[n];\n"
            "1: MNOP || R2 = [P0++] || R0 = [I0++];\n\t"
            "R1 = R0 -|- R4 (S);\n\t"
            "R1.H = R1.H * R6.H, R1.L = R1.L * R6.H (T);\n\t"
            "R4 = R4 +|+ R1 (S);\n\t"
            "R1 = ABS R0 (V);\n\t"
            "R7 = MAX(R7, R1) (V);\n\t"
            "R0 = R0 >>> 1 (V, S);\n\t"
            "R1.H = R2.H * R6.L, R1.L = R2.L * R6.L (T);\n\t"
            "R0 = R1 +|+ R0 (S);\n\t"
            "R2.H = R2.H * R5.L, R2.L = R2.L * R5.L (T) || [P1++] = R0 || NOP;\n\t"
            "R1.H = R4.H * R5.H, R1.L = R4.L * R5.H (T);\n\t"
            "R2 = R2 +|+ R1 (S);\n\t"
            "R0.H = R2.H * R2.H, R0.L = R2.L * R2.L (T);\n\t"
            "R0.H = R0.H * R2.H, R0.L = R0.L * R2.L (T);\n\t"
            "R0.H = R0.H * R3.L, R0.L = R0.L * R3.L (T);\n\t"
            "R2 = R2 -|- R0 (S);\n"
            "2: [P2++] = R2;\n\t"
            "[%[st] + 0x14] = R4;\n\t"
            "[%[st] + 0x34] = R7;"
            : : [st] "a"(st), [n] "a"(n) : ECHO_CLOBBERS);
    } else {
        __asm__ volatile(
            "P0 = [%[st] + 0x00];\n\t"
            "P1 = [%[st] + 0x04];\n\t"
            "R0 = [%[st] + 0x08]; I0 = R0;\n\t"
            "P2 = [%[st] + 0x10];\n\t"
            "R5 = [%[st] + 0x18];\n\t"
            "R6 = [%[st] + 0x20];\n\t"
            "R4 = [%[st] + 0x28];\n\t"
            "R7 = [%[st] + 0x34];\n\t"
            "LSETUP (1f, 2f) LC1 = %[n];\n"
            "1: MNOP || R2 = [P0++] || R1 = [I0++];\n\t"
            "R0.H = R2.H * R6.L, R0.L = R2.L * R6.L (T);\n\t"
            "R3 = R1 >>> 1 (V, S);\n\t"
            "R0 = R0 +|+ R3 (S);\n\t"
            "R3 = PACK(R2.L, R2.H) || [P1++] = R0 || NOP;\n\t"
            "R0 = R2 >>> 1 (V, S);\n\t"
            "R3 = R3 >>> 1 (V, S);\n\t"
            "R3 = R0 +|+ R3 (S);\n\t"
            "R3 = R3.L (Z);\n\t"
            "R0 = PACK(R1.L, R1.H);\n\t"
            "R3.H = R3.H * R5.L, R3.L = R3.L * R5.L (T);\n\t"
            "R0.H = R0.H * R5.H, R0.L = R0.L * R5.H (T);\n\t"
            "R2 = R3 +|+ R0 (S);\n\t"
            "R0.H = R2.H * R2.H, R0.L = R2.L * R2.L (T);\n\t"
            "R0.H = R0.H * R2.H, R0.L = R0.L * R2.L (T);\n\t"
            "R0.H = R0.H * R4.L, R0.L = R0.L * R4.L (T);\n\t"
            "R2 = R2 -|- R0 (S);\n\t"
            "R1 = ABS R1 (V) || [P2++] = R2 || NOP;\n"
            "2: R7 = MAX(R7, R1) (V);\n\t"
            "[%[st] + 0x34] = R7;"
            : : [st] "a"(st), [n] "a"(n) : ECHO_CLOBBERS);
    }
#else
    const v2 *x = st->x;
    v2 *y = st->y, lp = V(st->lp), pk = V(st->pk), k = vsplat(0x5000);
    const uint32_t *r0 = st->r0;
    uint32_t *wp = st->wp;
    v2 sv = vsplat(vl(V(st->sf))), fv = vsplat(vr(V(st->sf))), dv = vsplat(vl(V(st->dg))), kv = vsplat(vl(V(st->kp)));
    for (uint32_t i = 0; i < n; i++) {
        v2 xx = *x++, t = V(*r0++);
        if (!pong) lp = vadd(lp, vmul(vsub(t, lp), k));
        v2 u = pong ? echo_in(xx, lp, t, sv, fv, 0, 1) : echo_in(xx, lp, t, sv, fv, 0, 0);
        *wp++ = W(vlimit(u, kv));
        *y++ = vadd(vmul(xx, dv), vhalf(t));
        pk = vmax(pk, vabs(t));
    }
    st->lp = W(lp);
    st->pk = W(pk);
#endif
}

/* Worst moving case (xfade=1, pong=2, M_ON: no peak) in its own tight 32B-aligned function (37 cycles/sample). */
static __attribute__((noinline)) ECHO_ALIGN32 void echo_seg_xf_glide(EchoState *st, uint32_t n)
{
#if defined(__bfin__)
    register uint32_t r_n __asm__("R1") = n;
    __asm__ volatile(
        "LC1 = %[n];\n\t"
        "P0 = [%[st] + 0x00];\n\t"
        "P1 = [%[st] + 0x04];\n\t"
        "R0 = [%[st] + 0x08]; I0 = R0;\n\t"
        "R0 = [%[st] + 0x0c]; I1 = R0;\n\t"
        "P2 = [%[st] + 0x10];\n\t"
        "R4 = [%[st] + 0x14];\n\t"
        "R5 = [%[st] + 0x18];\n\t"
        "R6 = [%[st] + 0x20];\n\t"
        "R7 = [%[st] + 0x28];\n\t"
        "R0 = [%[st] + 0x2c]; I2 = R0;\n\t"
        "R0 = [%[st] + 0x30]; M2 = R0;\n\t"
        "P3 = %[st]; P3 += 0x1c;\n\t"
        "P4 = %[st]; P4 += 0x24; I3 = P4;\n\t"
        "LSETUP (1f, 2f) LC1;\n"
        "1: R0 = [I0++];\n\t"
        "R3 = R0 >>> 1 (V, S) || R2 = [P0++] || R1 = [I1++];\n\t"
        "R0 = R1 >>> 1 (V, S);\n\t"
        "R3 = R3 -|- R0 (S);\n\t"
        "R3.H = R3.H * R6.H, R3.L = R3.L * R6.H (T);\n\t"
        "R3 = R3 << 1 (V, S);\n\t"
        "R1 = R1 +|+ R3 (S);\n\t"
        "R0 = R1 -|- R4 (S);\n\t"
        "R0.H = R0.H * R7.H, R0.L = R0.L * R7.H (T);\n\t"
        "R4 = R4 +|+ R0 (S);\n\t"
        "R0.H = R2.H * R6.L, R0.L = R2.L * R6.L (T);\n\t"
        "R3 = R1 >>> 1 (V, S);\n\t"
        "R0 = R0 +|+ R3 (S);\n\t"
        "R3 = PACK(R2.L, R2.H) || [P1++] = R0 || NOP;\n\t"
        "R0 = R2 >>> 1 (V, S);\n\t"
        "R3 = R3 >>> 1 (V, S);\n\t"
        "R3 = R0 +|+ R3 (S);\n\t"
        "R3 = R3.L (Z);\n\t"
        "R3 = R3 >>> 1 (V, S);\n\t"
        "R3 = R3 -|- R0 (S);\n\t"
        "R0 = I2;\n\t"
        "R3.H = R3.H * R0.L, R3.L = R3.L * R0.L (T);\n\t"
        "R3 = R3 << 1 (V, S);\n\t"
        "R2 = R2 +|+ R3 (S);\n\t"
        "R2.H = R2.H * R5.L, R2.L = R2.L * R5.L (T);\n\t"
        "R3 = PACK(R1.L, R1.H);\n\t"
        "R3 = R3 -|- R4 (S);\n\t"
        "R3.H = R3.H * R0.L, R3.L = R3.L * R0.L (T);\n\t"
        "R3 = R4 +|+ R3 (S) || I2 += M2 || NOP;\n\t"
        "R3.H = R3.H * R5.H, R3.L = R3.L * R5.H (T);\n\t"
        "R2 = R2 +|+ R3 (S);\n\t"
        "R0.H = R2.H * R2.H, R0.L = R2.L * R2.L (T) || R3 = [P3] || R1 = [I3];\n\t"
        "R0.H = R0.H * R2.H, R0.L = R0.L * R2.L (T);\n\t"
        "R0.H = R0.H * R7.L, R0.L = R0.L * R7.L (T);\n\t"
        "R2 = R2 -|- R0 (S);\n\t"
        "R5 = R5 +|+ R3 (S) || [P2++] = R2 || NOP;\n"
        "2: R6 = R6 +|+ R1 (S);\n\t"
        "[%[st] + 0x14] = R4;\n\t"
        "[%[st] + 0x18] = R5;\n\t"
        "[%[st] + 0x20] = R6;\n\t"
        "R0 = I2; [%[st] + 0x2c] = R0;"
        : [n] "+d"(r_n)
        : [st] "a"(st)
        : "R0", "R2", "R3", "R4", "R5", "R6", "R7", "P0", "P1", "P2", "P3", "P4",
          "I0", "I1", "I2", "I3", "M2", "LC1", "LT1", "LB1", "CC", "memory");
#else
    const v2 *x = st->x;
    v2 *y = st->y, lp = V(st->lp), sf = V(st->sf), sfd = V(st->sfd), dg = V(st->dg), dgd = V(st->dgd);
    v2 k = vsplat(0x5000), kv = vsplat(vl(V(st->kp)));
    const uint32_t *r0 = st->r0, *r1 = st->r1;
    uint32_t *wp = st->wp;
    int32_t pp = st->pp, dp = st->dp;
    for (uint32_t i = 0; i < n; i++) {
        v2 xx = *x++, t = vmix(V(*r1++), V(*r0++), vr(dg));
        lp = vadd(lp, vmul(vsub(t, lp), k));
        v2 sv = vsplat(vl(sf)), fv = vsplat(vr(sf)), dv = vsplat(vl(dg));
        *wp++ = W(vlimit(echo_in(xx, lp, t, sv, fv, pp, 2), kv));
        *y++ = vadd(vmul(xx, dv), vhalf(t));
        pp += dp;
        sf = vadd(sf, sfd);
        dg = vadd(dg, dgd);
    }
    st->lp = W(lp);
    st->sf = W(sf);
    st->dg = W(dg);
    st->pp = pp;
#endif
}

/* Moving / crossfading non-wrapping segment (mode 0..2: xfade=0 pong 0..2; 3..5: xfade=1 pong 0..2). */
static __attribute__((noinline)) void echo_seg_move(EchoState *st, uint32_t n, int mode)
{
    if (!n) return;
#if defined(__bfin__)
    switch (mode) {
    case 0: /* xfade=0, dark */
        __asm__ volatile(
            "P0 = [%[st] + 0x00];\n\t"
            "P1 = [%[st] + 0x04];\n\t"
            "R0 = [%[st] + 0x08]; I0 = R0;\n\t"
            "P2 = [%[st] + 0x10];\n\t"
            "R4 = [%[st] + 0x14];\n\t"
            "R5 = [%[st] + 0x18];\n\t"
            "R0 = [%[st] + 0x1c]; M0 = R0;\n\t"
            "R6 = [%[st] + 0x20];\n\t"
            "R0 = [%[st] + 0x24]; M1 = R0;\n\t"
            "R7 = [%[st] + 0x28];\n\t"
            "R0 = [%[st] + 0x34]; B0 = R0;\n\t"
            "LSETUP (1f, 2f) LC1 = %[n];\n"
            "1: MNOP || R2 = [P0++] || R1 = [I0++];\n\t"
            "R0 = R1 -|- R4 (S);\n\t"
            "R0.H = R0.H * R7.H, R0.L = R0.L * R7.H (T);\n\t"
            "R4 = R4 +|+ R0 (S);\n\t"
            "R0.H = R2.H * R6.L, R0.L = R2.L * R6.L (T);\n\t"
            "R3 = R1 >>> 1 (V, S);\n\t"
            "R0 = R0 +|+ R3 (S);\n\t"
            "R2.H = R2.H * R5.L, R2.L = R2.L * R5.L (T) || [P1++] = R0 || NOP;\n\t"
            "R3.H = R4.H * R5.H, R3.L = R4.L * R5.H (T);\n\t"
            "R2 = R2 +|+ R3 (S);\n\t"
            "R0.H = R2.H * R2.H, R0.L = R2.L * R2.L (T);\n\t"
            "R0.H = R0.H * R2.H, R0.L = R0.L * R2.L (T);\n\t"
            "R0.H = R0.H * R7.L, R0.L = R0.L * R7.L (T);\n\t"
            "R2 = R2 -|- R0 (S);\n\t"
            "R1 = ABS R1 (V) || [P2++] = R2 || NOP;\n\t"
            "R3 = B0;\n\t"
            "R3 = MAX(R3, R1) (V);\n\t"
            "B0 = R3;\n\t"
            "R3 = M0;\n\t"
            "R5 = R5 +|+ R3 (S);\n\t"
            "R3 = M1;\n"
            "2: R6 = R6 +|+ R3 (S);\n\t"
            "[%[st] + 0x14] = R4;\n\t"
            "[%[st] + 0x18] = R5;\n\t"
            "[%[st] + 0x20] = R6;\n\t"
            "R0 = B0; [%[st] + 0x34] = R0;"
            : : [st] "a"(st), [n] "a"(n) : ECHO_CLOBBERS);
        break;
    case 1: /* xfade=0, pong */
        __asm__ volatile(
            "P0 = [%[st] + 0x00];\n\t"
            "P1 = [%[st] + 0x04];\n\t"
            "R0 = [%[st] + 0x08]; I0 = R0;\n\t"
            "P2 = [%[st] + 0x10];\n\t"
            "R5 = [%[st] + 0x18];\n\t"
            "R0 = [%[st] + 0x1c]; M0 = R0;\n\t"
            "R6 = [%[st] + 0x20];\n\t"
            "R0 = [%[st] + 0x24]; M1 = R0;\n\t"
            "R7 = [%[st] + 0x28];\n\t"
            "R4 = [%[st] + 0x34];\n\t"
            "LSETUP (1f, 2f) LC1 = %[n];\n"
            "1: MNOP || R2 = [P0++] || R1 = [I0++];\n\t"
            "R0.H = R2.H * R6.L, R0.L = R2.L * R6.L (T);\n\t"
            "R3 = R1 >>> 1 (V, S);\n\t"
            "R0 = R0 +|+ R3 (S);\n\t"
            "R3 = PACK(R2.L, R2.H) || [P1++] = R0 || NOP;\n\t"
            "R0 = R2 >>> 1 (V, S);\n\t"
            "R3 = R3 >>> 1 (V, S);\n\t"
            "R3 = R0 +|+ R3 (S);\n\t"
            "R3 = R3.L (Z);\n\t"
            "R0 = PACK(R1.L, R1.H);\n\t"
            "R3.H = R3.H * R5.L, R3.L = R3.L * R5.L (T);\n\t"
            "R0.H = R0.H * R5.H, R0.L = R0.L * R5.H (T);\n\t"
            "R2 = R3 +|+ R0 (S);\n\t"
            "R0.H = R2.H * R2.H, R0.L = R2.L * R2.L (T);\n\t"
            "R0.H = R0.H * R2.H, R0.L = R0.L * R2.L (T);\n\t"
            "R0.H = R0.H * R7.L, R0.L = R0.L * R7.L (T);\n\t"
            "R2 = R2 -|- R0 (S);\n\t"
            "R1 = ABS R1 (V) || [P2++] = R2 || NOP;\n\t"
            "R4 = MAX(R4, R1) (V);\n\t"
            "R3 = M0;\n\t"
            "R5 = R5 +|+ R3 (S);\n\t"
            "R3 = M1;\n"
            "2: R6 = R6 +|+ R3 (S);\n\t"
            "[%[st] + 0x18] = R5;\n\t"
            "[%[st] + 0x20] = R6;\n\t"
            "[%[st] + 0x34] = R4;"
            : : [st] "a"(st), [n] "a"(n) : ECHO_CLOBBERS);
        break;
    case 2: /* xfade=0, glide */
        __asm__ volatile(
            "P0 = [%[st] + 0x00];\n\t"
            "P1 = [%[st] + 0x04];\n\t"
            "R0 = [%[st] + 0x08]; I0 = R0;\n\t"
            "P2 = [%[st] + 0x10];\n\t"
            "R4 = [%[st] + 0x14];\n\t"
            "R5 = [%[st] + 0x18];\n\t"
            "R0 = [%[st] + 0x1c]; M0 = R0;\n\t"
            "R6 = [%[st] + 0x20];\n\t"
            "R0 = [%[st] + 0x24]; M1 = R0;\n\t"
            "R7 = [%[st] + 0x28];\n\t"
            "R0 = [%[st] + 0x2c]; I2 = R0;\n\t"
            "R0 = [%[st] + 0x30]; M2 = R0;\n\t"
            "R0 = [%[st] + 0x34]; B0 = R0;\n\t"
            "LSETUP (1f, 2f) LC1 = %[n];\n"
            "1: MNOP || R2 = [P0++] || R1 = [I0++];\n\t"
            "R0 = R1 -|- R4 (S);\n\t"
            "R0.H = R0.H * R7.H, R0.L = R0.L * R7.H (T);\n\t"
            "R4 = R4 +|+ R0 (S);\n\t"
            "R0.H = R2.H * R6.L, R0.L = R2.L * R6.L (T);\n\t"
            "R3 = R1 >>> 1 (V, S);\n\t"
            "R0 = R0 +|+ R3 (S);\n\t"
            "R3 = PACK(R2.L, R2.H) || [P1++] = R0 || NOP;\n\t"
            "R0 = R2 >>> 1 (V, S);\n\t"
            "R3 = R3 >>> 1 (V, S);\n\t"
            "R3 = R0 +|+ R3 (S);\n\t"
            "R3 = R3.L (Z);\n\t"
            "R3 = R3 >>> 1 (V, S);\n\t"
            "R3 = R3 -|- R0 (S);\n\t"
            "R0 = I2;\n\t"
            "R3.H = R3.H * R0.L, R3.L = R3.L * R0.L (T);\n\t"
            "R3 = R3 << 1 (V, S);\n\t"
            "R2 = R2 +|+ R3 (S);\n\t"
            "R2.H = R2.H * R5.L, R2.L = R2.L * R5.L (T);\n\t"
            "R3 = PACK(R1.L, R1.H);\n\t"
            "R3 = R3 -|- R4 (S);\n\t"
            "R3.H = R3.H * R0.L, R3.L = R3.L * R0.L (T);\n\t"
            "R3 = R4 +|+ R3 (S) || I2 += M2 || NOP;\n\t"
            "R3.H = R3.H * R5.H, R3.L = R3.L * R5.H (T);\n\t"
            "R2 = R2 +|+ R3 (S);\n\t"
            "R0.H = R2.H * R2.H, R0.L = R2.L * R2.L (T);\n\t"
            "R0.H = R0.H * R2.H, R0.L = R0.L * R2.L (T);\n\t"
            "R0.H = R0.H * R7.L, R0.L = R0.L * R7.L (T);\n\t"
            "R2 = R2 -|- R0 (S);\n\t"
            "R1 = ABS R1 (V) || [P2++] = R2 || NOP;\n\t"
            "R3 = B0;\n\t"
            "R3 = MAX(R3, R1) (V);\n\t"
            "B0 = R3;\n\t"
            "R3 = M0;\n\t"
            "R5 = R5 +|+ R3 (S);\n\t"
            "R3 = M1;\n"
            "2: R6 = R6 +|+ R3 (S);\n\t"
            "[%[st] + 0x14] = R4;\n\t"
            "[%[st] + 0x18] = R5;\n\t"
            "[%[st] + 0x20] = R6;\n\t"
            "R0 = I2; [%[st] + 0x2c] = R0;\n\t"
            "R0 = B0; [%[st] + 0x34] = R0;"
            : : [st] "a"(st), [n] "a"(n) : ECHO_CLOBBERS);
        break;
    case 3: /* xfade=1, dark */
        __asm__ volatile(
            "P0 = [%[st] + 0x00];\n\t"
            "P1 = [%[st] + 0x04];\n\t"
            "R0 = [%[st] + 0x08]; I0 = R0;\n\t"
            "R0 = [%[st] + 0x0c]; I1 = R0;\n\t"
            "P2 = [%[st] + 0x10];\n\t"
            "R4 = [%[st] + 0x14];\n\t"
            "R5 = [%[st] + 0x18];\n\t"
            "R0 = [%[st] + 0x1c]; M0 = R0;\n\t"
            "R6 = [%[st] + 0x20];\n\t"
            "R0 = [%[st] + 0x24]; M1 = R0;\n\t"
            "R7 = [%[st] + 0x28];\n\t"
            "R0 = [%[st] + 0x34]; B0 = R0;\n\t"
            "LSETUP (1f, 2f) LC1 = %[n];\n"
            "1: R0 = [I0++];\n\t"
            "R3 = R0 >>> 1 (V, S) || R2 = [P0++] || R1 = [I1++];\n\t"
            "R0 = R1 >>> 1 (V, S);\n\t"
            "R3 = R3 -|- R0 (S);\n\t"
            "R3.H = R3.H * R6.H, R3.L = R3.L * R6.H (T);\n\t"
            "R3 = R3 << 1 (V, S);\n\t"
            "R1 = R1 +|+ R3 (S);\n\t"
            "R0 = R1 -|- R4 (S);\n\t"
            "R0.H = R0.H * R7.H, R0.L = R0.L * R7.H (T);\n\t"
            "R4 = R4 +|+ R0 (S);\n\t"
            "R0.H = R2.H * R6.L, R0.L = R2.L * R6.L (T);\n\t"
            "R3 = R1 >>> 1 (V, S);\n\t"
            "R0 = R0 +|+ R3 (S);\n\t"
            "R2.H = R2.H * R5.L, R2.L = R2.L * R5.L (T) || [P1++] = R0 || NOP;\n\t"
            "R3.H = R4.H * R5.H, R3.L = R4.L * R5.H (T);\n\t"
            "R2 = R2 +|+ R3 (S);\n\t"
            "R0.H = R2.H * R2.H, R0.L = R2.L * R2.L (T);\n\t"
            "R0.H = R0.H * R2.H, R0.L = R0.L * R2.L (T);\n\t"
            "R0.H = R0.H * R7.L, R0.L = R0.L * R7.L (T);\n\t"
            "R2 = R2 -|- R0 (S);\n\t"
            "R1 = ABS R1 (V) || [P2++] = R2 || NOP;\n\t"
            "R3 = B0;\n\t"
            "R3 = MAX(R3, R1) (V);\n\t"
            "B0 = R3;\n\t"
            "R3 = M0;\n\t"
            "R5 = R5 +|+ R3 (S);\n\t"
            "R3 = M1;\n"
            "2: R6 = R6 +|+ R3 (S);\n\t"
            "[%[st] + 0x14] = R4;\n\t"
            "[%[st] + 0x18] = R5;\n\t"
            "[%[st] + 0x20] = R6;\n\t"
            "R0 = B0; [%[st] + 0x34] = R0;"
            : : [st] "a"(st), [n] "a"(n) : ECHO_CLOBBERS);
        break;
    case 4: /* xfade=1, pong */
        __asm__ volatile(
            "P0 = [%[st] + 0x00];\n\t"
            "P1 = [%[st] + 0x04];\n\t"
            "R0 = [%[st] + 0x08]; I0 = R0;\n\t"
            "R0 = [%[st] + 0x0c]; I1 = R0;\n\t"
            "P2 = [%[st] + 0x10];\n\t"
            "R5 = [%[st] + 0x18];\n\t"
            "R0 = [%[st] + 0x1c]; M0 = R0;\n\t"
            "R6 = [%[st] + 0x20];\n\t"
            "R0 = [%[st] + 0x24]; M1 = R0;\n\t"
            "R7 = [%[st] + 0x28];\n\t"
            "R4 = [%[st] + 0x34];\n\t"
            "LSETUP (1f, 2f) LC1 = %[n];\n"
            "1: R0 = [I0++];\n\t"
            "R3 = R0 >>> 1 (V, S) || R2 = [P0++] || R1 = [I1++];\n\t"
            "R0 = R1 >>> 1 (V, S);\n\t"
            "R3 = R3 -|- R0 (S);\n\t"
            "R3.H = R3.H * R6.H, R3.L = R3.L * R6.H (T);\n\t"
            "R3 = R3 << 1 (V, S);\n\t"
            "R1 = R1 +|+ R3 (S);\n\t"
            "R0.H = R2.H * R6.L, R0.L = R2.L * R6.L (T);\n\t"
            "R3 = R1 >>> 1 (V, S);\n\t"
            "R0 = R0 +|+ R3 (S);\n\t"
            "R3 = PACK(R2.L, R2.H) || [P1++] = R0 || NOP;\n\t"
            "R0 = R2 >>> 1 (V, S);\n\t"
            "R3 = R3 >>> 1 (V, S);\n\t"
            "R3 = R0 +|+ R3 (S);\n\t"
            "R3 = R3.L (Z);\n\t"
            "R0 = PACK(R1.L, R1.H);\n\t"
            "R3.H = R3.H * R5.L, R3.L = R3.L * R5.L (T);\n\t"
            "R0.H = R0.H * R5.H, R0.L = R0.L * R5.H (T);\n\t"
            "R2 = R3 +|+ R0 (S);\n\t"
            "R0.H = R2.H * R2.H, R0.L = R2.L * R2.L (T);\n\t"
            "R0.H = R0.H * R2.H, R0.L = R0.L * R2.L (T);\n\t"
            "R0.H = R0.H * R7.L, R0.L = R0.L * R7.L (T);\n\t"
            "R2 = R2 -|- R0 (S);\n\t"
            "R1 = ABS R1 (V) || [P2++] = R2 || NOP;\n\t"
            "R4 = MAX(R4, R1) (V);\n\t"
            "R3 = M0;\n\t"
            "R5 = R5 +|+ R3 (S);\n\t"
            "R3 = M1;\n"
            "2: R6 = R6 +|+ R3 (S);\n\t"
            "[%[st] + 0x18] = R5;\n\t"
            "[%[st] + 0x20] = R6;\n\t"
            "[%[st] + 0x34] = R4;"
            : : [st] "a"(st), [n] "a"(n) : ECHO_CLOBBERS);
        break;
    default: /* xfade=1, glide (with peak, M_TAIL) */
        __asm__ volatile(
            "P0 = [%[st] + 0x00];\n\t"
            "P1 = [%[st] + 0x04];\n\t"
            "R0 = [%[st] + 0x08]; I0 = R0;\n\t"
            "R0 = [%[st] + 0x0c]; I1 = R0;\n\t"
            "P2 = [%[st] + 0x10];\n\t"
            "R4 = [%[st] + 0x14];\n\t"
            "R5 = [%[st] + 0x18];\n\t"
            "R0 = [%[st] + 0x1c]; M0 = R0;\n\t"
            "R6 = [%[st] + 0x20];\n\t"
            "R0 = [%[st] + 0x24]; M1 = R0;\n\t"
            "R7 = [%[st] + 0x28];\n\t"
            "R0 = [%[st] + 0x2c]; I2 = R0;\n\t"
            "R0 = [%[st] + 0x30]; M2 = R0;\n\t"
            "R0 = [%[st] + 0x34]; B0 = R0;\n\t"
            "LSETUP (1f, 2f) LC1 = %[n];\n"
            "1: R0 = [I0++];\n\t"
            "R3 = R0 >>> 1 (V, S) || R2 = [P0++] || R1 = [I1++];\n\t"
            "R0 = R1 >>> 1 (V, S);\n\t"
            "R3 = R3 -|- R0 (S);\n\t"
            "R3.H = R3.H * R6.H, R3.L = R3.L * R6.H (T);\n\t"
            "R3 = R3 << 1 (V, S);\n\t"
            "R1 = R1 +|+ R3 (S);\n\t"
            "R0 = R1 -|- R4 (S);\n\t"
            "R0.H = R0.H * R7.H, R0.L = R0.L * R7.H (T);\n\t"
            "R4 = R4 +|+ R0 (S);\n\t"
            "R0.H = R2.H * R6.L, R0.L = R2.L * R6.L (T);\n\t"
            "R3 = R1 >>> 1 (V, S);\n\t"
            "R0 = R0 +|+ R3 (S);\n\t"
            "R3 = PACK(R2.L, R2.H) || [P1++] = R0 || NOP;\n\t"
            "R0 = R2 >>> 1 (V, S);\n\t"
            "R3 = R3 >>> 1 (V, S);\n\t"
            "R3 = R0 +|+ R3 (S);\n\t"
            "R3 = R3.L (Z);\n\t"
            "R3 = R3 >>> 1 (V, S);\n\t"
            "R3 = R3 -|- R0 (S);\n\t"
            "R0 = I2;\n\t"
            "R3.H = R3.H * R0.L, R3.L = R3.L * R0.L (T);\n\t"
            "R3 = R3 << 1 (V, S);\n\t"
            "R2 = R2 +|+ R3 (S);\n\t"
            "R2.H = R2.H * R5.L, R2.L = R2.L * R5.L (T);\n\t"
            "R3 = PACK(R1.L, R1.H);\n\t"
            "R3 = R3 -|- R4 (S);\n\t"
            "R3.H = R3.H * R0.L, R3.L = R3.L * R0.L (T);\n\t"
            "R3 = R4 +|+ R3 (S) || I2 += M2 || NOP;\n\t"
            "R3.H = R3.H * R5.H, R3.L = R3.L * R5.H (T);\n\t"
            "R2 = R2 +|+ R3 (S);\n\t"
            "R0.H = R2.H * R2.H, R0.L = R2.L * R2.L (T);\n\t"
            "R0.H = R0.H * R2.H, R0.L = R0.L * R2.L (T);\n\t"
            "R0.H = R0.H * R7.L, R0.L = R0.L * R7.L (T);\n\t"
            "R2 = R2 -|- R0 (S);\n\t"
            "R1 = ABS R1 (V) || [P2++] = R2 || NOP;\n\t"
            "R3 = B0;\n\t"
            "R3 = MAX(R3, R1) (V);\n\t"
            "B0 = R3;\n\t"
            "R3 = M0;\n\t"
            "R5 = R5 +|+ R3 (S);\n\t"
            "R3 = M1;\n"
            "2: R6 = R6 +|+ R3 (S);\n\t"
            "[%[st] + 0x14] = R4;\n\t"
            "[%[st] + 0x18] = R5;\n\t"
            "[%[st] + 0x20] = R6;\n\t"
            "R0 = I2; [%[st] + 0x2c] = R0;\n\t"
            "R0 = B0; [%[st] + 0x34] = R0;"
            : : [st] "a"(st), [n] "a"(n) : ECHO_CLOBBERS);
        break;
    }
#else
    const v2 *x = st->x;
    v2 *y = st->y, lp = V(st->lp), sf = V(st->sf), sfd = V(st->sfd), dg = V(st->dg), dgd = V(st->dgd);
    v2 pk = V(st->pk), k = vsplat(0x5000), kv = vsplat(vl(V(st->kp)));
    const uint32_t *r0 = st->r0, *r1 = st->r1;
    uint32_t *wp = st->wp;
    int32_t pp = st->pp, dp = st->dp;
    int xfade = mode >= 3, pong = mode == 6 ? 2 : (xfade ? mode - 3 : mode);
    for (uint32_t i = 0; i < n; i++) {
        v2 xx = *x++, t = V(*r0++);
        if (xfade) t = vmix(V(*r1++), t, vr(dg));
        if (pong != 1) lp = vadd(lp, vmul(vsub(t, lp), k));
        v2 sv = vsplat(vl(sf)), fv = vsplat(vr(sf)), dv = vsplat(vl(dg));
        v2 u = pong == 0 ? echo_in(xx, lp, t, sv, fv, pp, 0)
               : pong == 1 ? echo_in(xx, lp, t, sv, fv, pp, 1) : echo_in(xx, lp, t, sv, fv, pp, 2);
        *wp++ = W(vlimit(u, kv));
        *y++ = vadd(vmul(xx, dv), vhalf(t));
        pk = vmax(pk, vabs(t));
        if (pong == 2) pp += dp;
        sf = vadd(sf, sfd);
        dg = vadd(dg, dgd);
    }
    st->lp = W(lp);
    st->sf = W(sf);
    st->dg = W(dg);
    st->pp = pp;
    st->pk = W(pk);
#endif
}
#undef ECHO_CLOBBERS

/* Multi-segment wrap / partial-startup delay loop (3-arg entry so delay_active stays small & low-stack). */
static ECHO_OS void delay_segments(EchoState *st, const State *s, int flags)
{
    uint32_t *line = s->mem->echo, w = s->epos, ef = s->efill;
    const v2 *x = st->x;
    v2 *y = st->y;
    int32_t d0 = s->fx.ec.d[0], d1 = s->fx.ec.d[1];
    int xfade = s->fx.ec.xf != 0, pong = flags & 3, still = (flags >> 2) & 1, no_pk = (flags >> 3) & 1;
    uint32_t on0 = (uint32_t)d0 > ef ? (uint32_t)d0 - ef : 0;
    uint32_t on1 = xfade && (uint32_t)d1 > ef ? (uint32_t)d1 - ef : 0;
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
        st->x = x + done;
        st->y = y + done;
        st->r0 = r0;
        st->r1 = r1;
        st->wp = line + wi;
        if (still) echo_seg_still(st, n, pong);
        else if (no_pk) echo_seg_xf_glide(st, n);
        else echo_seg_move(st, n, (xfade ? 3 : 0) + pong);
        w += n;
        done += n;
    }
}

/* Active/general delay path: single-segment fast path keeps knobs-moving blocks tight. */
static ECHO_OS ECHO_ALIGN32 void delay_active(State *s, const Ctx *c, v2 *y, uint32_t *peak)
{
    __typeof__(s->fx.ec) *e = &s->fx.ec;
    int32_t df, fq, dq;
    echo_side(c, &fq, &dq);
    int32_t f = fb_ramp(&e->fb, fq * 65536, &df), d0 = e->d[0], d1 = e->d[1], kl = mul15(fq, FB_LIMIT);
    int pong = (c->b2 > 0) != (e->pp == Q15) ? 2 : c->b2 > 0;
    int32_t send = e->send, ds = send_step(s);
    int32_t dq0 = e->dq, dq1 = s->mode == M_ON ? ((dq >> 1) + 32) & ~63 : DRY_FULL, dd = (dq1 - dq0) >> 6;
    int xfade = e->xf != 0;
    int still = !xfade && pong != 2 && !(ds >> 1) && !(df >> 16) && dq0 == dq1;
    int no_pk = xfade && pong == 2 && s->mode == M_ON;
    e->send = send + ds * BLOCK;
    e->dq = dq1;

    uint32_t *line = s->mem->echo, w = s->epos, ef = s->efill;
    uint32_t wi = w & ECHO_MASK, ri0 = (w - (uint32_t)d0) & ECHO_MASK, ri1 = (w - (uint32_t)d1) & ECHO_MASK;
    uint32_t need_ef = (uint32_t)(xfade && d1 > d0 ? d1 : d0);
    int s0 = ef + BLOCK <= (uint32_t)d0, v0 = ef >= (uint32_t)d0;
    int s1 = !xfade || ef + BLOCK <= (uint32_t)d1, v1 = !xfade || ef >= (uint32_t)d1;
    EchoState st;
    st.x = c->x;
    st.y = y;
    st.r0 = s0 ? k_silent : line + ri0;
    st.r1 = s1 ? k_silent : line + ri1;
    st.wp = line + wi;
    st.lp = e->lp;
    st.sf = vpack16(send >> 1, f >> 16);
    st.sfd = vpack16(ds >> 1, df >> 16);
    st.dg = vpack16(dq0, xfade ? (int32_t)(DXF - e->xf) << (15 - DXF_BITS) : 0);
    st.dgd = vpack16(dd, xfade ? (1 << (15 - DXF_BITS)) : 0);
    st.kp = vpack16(kl, 0x5000);
    st.pp = e->pp;
    st.dp = pong == 2 ? ((e->pp ? 0 : Q15) - e->pp) >> 6 : 0;
    st.pk = 0;

    if ((v0 || s0) && (v1 || s1) && wi <= ECHO - BLOCK && (s0 || ri0 <= ECHO - BLOCK) && (s1 || ri1 <= ECHO - BLOCK)) {
        if (still) echo_seg_still(&st, BLOCK, pong);
        else if (no_pk) echo_seg_xf_glide(&st, BLOCK);
        else echo_seg_move(&st, BLOCK, (xfade ? 3 : 0) + pong);
    } else {
        delay_segments(&st, s, pong | (still << 2) | (no_pk << 3));
    }
    e->lp = st.lp;
    if (pong == 2) e->pp = st.pp > Q15 / 2 ? Q15 : 0;
    if (xfade) {
        e->xf -= BLOCK;
        e->span = need_ef;
    } else {
        e->span = (uint32_t)d0;
    }
    *peak = st.pk << 1;
}

/* Delay: synced to P1 (1/32 .. a bar); P2 a single echo at the centre, to either side more feedback (darker repeats
 * to the left, ping-pong to the right: the side glides over a block), then only the repeats (echo_side). A new time
 * (P1, the tempo) crossfades the old tap into the new one (23 ms; the next waits for it): a sweep never speeds the
 * echoes up. */
static __attribute__((noinline)) void delay_render(State *s, const Ctx *c, v2 *y, uint32_t *peak)
{
    __typeof__(s->fx.ec) *e = &s->fx.ec;
    int32_t D = (int32_t)ticks(c, ZONE(k_delay, c->p1b));
    D = clampi(D, 1, (int32_t)(ECHO - 4 * BLOCK));
    if (!e->d[0]) e->d[0] = D;
    if (!e->xf && D != e->d[0]) {
        e->d[1] = e->d[0];
        e->d[0] = D;
        e->xf = DXF;
    }
    uint32_t dmin = (uint32_t)e->d[0];
    if (e->xf && (uint32_t)e->d[1] < dmin) dmin = (uint32_t)e->d[1];
    if (!e->lp && s->efill + BLOCK <= dmin && (s->epos & ECHO_MASK) <= ECHO - BLOCK) {
        echo_silent_block(s, c, y);
        if (e->xf) {
            e->xf -= BLOCK;
            e->span = (uint32_t)(e->d[0] > e->d[1] ? e->d[0] : e->d[1]);
        } else {
            e->span = (uint32_t)e->d[0];
        }
        *peak = 0;
        return;
    }
    delay_active(s, c, y, peak);
}

/* Precomputed (opz_div_one_by(opz_note_inc(24 + n) >> 8) << 7) for n = 0..60 (C1 .. C6). */
static const uint32_t k_comb[61] = {
    22094464u, 20852480u, 19686144u, 18577792u, 17536000u, 16551808u, 15619712u, 14744960u,
    13917056u, 13135616u, 12397440u, 11701888u, 11045888u, 10426240u, 9841920u, 9289472u,
    8768000u, 8275200u, 7810304u, 7371648u, 6957952u, 6568064u, 6198784u, 5851008u,
    5522944u, 5213312u, 4921088u, 4644736u, 4384000u, 4137728u, 3905280u, 3685888u,
    3479040u, 3284096u, 3099520u, 2925568u, 2761472u, 2606720u, 2460544u, 2322432u,
    2192000u, 2068864u, 1952640u, 1842944u, 1739520u, 1642112u, 1549696u, 1462784u,
    1380736u, 1303424u, 1230208u, 1161216u, 1096064u, 1034496u, 976384u, 921472u,
    869760u, 820992u, 774912u, 731392u, 690432u
};

typedef struct CombState {
    uint32_t *line;   /* +0x00 */
    const v2 *x;      /* +0x04 */
    v2 *y;            /* +0x08 */
    uint32_t *wp;     /* +0x0c */
    uint32_t pos2;    /* +0x10: ((w << FRAC) - d) << 1 */
    uint32_t step2;   /* +0x14: (UNITY - dd) << 1 */
    uint32_t sf;      /* +0x18: fv.H | sv.L */
    uint32_t sfd;     /* +0x1c: fd.H | sd.L */
    uint32_t ke;      /* +0x20: k.H  | 0x000f.L */
    uint32_t pk;      /* +0x24 */
} CombState;

#if defined(__bfin__)
_Static_assert(__builtin_offsetof(CombState, line) == 0x00, "CombState.line");
_Static_assert(__builtin_offsetof(CombState, x) == 0x04, "CombState.x");
_Static_assert(__builtin_offsetof(CombState, y) == 0x08, "CombState.y");
_Static_assert(__builtin_offsetof(CombState, wp) == 0x0c, "CombState.wp");
_Static_assert(__builtin_offsetof(CombState, pos2) == 0x10, "CombState.pos2");
_Static_assert(__builtin_offsetof(CombState, step2) == 0x14, "CombState.step2");
_Static_assert(__builtin_offsetof(CombState, sf) == 0x18, "CombState.sf");
_Static_assert(__builtin_offsetof(CombState, sfd) == 0x1c, "CombState.sfd");
_Static_assert(__builtin_offsetof(CombState, ke) == 0x20, "CombState.ke");
_Static_assert(__builtin_offsetof(CombState, pk) == 0x24, "CombState.pk");
#endif

/* Comb core: circular buffers I0 (tap) and I1 (write), I2 += M2 phase step, full parallel multi-issue. */
static __attribute__((noinline)) void comb_run_asm(CombState *cs, uint32_t n, int silent)
{
    if (!n) return;
#if defined(__bfin__)
    if (silent) {
        __asm__ volatile(
            "R0 = [%[cs] + 0x00]; B1 = R0;\n\t"
            "R1.H = 0x8; R1.L = 0x0; L1 = R1;\n\t"
            "P0 = [%[cs] + 0x04];\n\t"
            "P1 = [%[cs] + 0x08];\n\t"
            "R0 = [%[cs] + 0x0c]; I1 = R0;\n\t"
            "R5 = [%[cs] + 0x18];\n\t"
            "R6 = [%[cs] + 0x1c];\n\t"
            "R7 = [%[cs] + 0x20];\n\t"
            "LSETUP (1f, 2f) LC1 = %[n];\n"
            "1: R2 = [P0++];\n\t"
            "R0 = R2 >>> 2 (V, S);\n\t"
            "R2.H = R2.H * R5.L, R2.L = R2.L * R5.L (T) || [P1++] = R0 || NOP;\n\t"
            "R1.H = R2.H * R2.H, R1.L = R2.L * R2.L (T);\n\t"
            "R1.H = R1.H * R2.H, R1.L = R1.L * R2.L (T);\n\t"
            "R1.H = R1.H * R7.H, R1.L = R1.L * R7.H (T);\n\t"
            "R2 = R2 -|- R1 (S);\n"
            "2: R5 = R5 +|+ R6 (S) || [I1++] = R2 || NOP;\n\t"
            "L1 = 0;\n\t"
            "[%[cs] + 0x18] = R5;"
            : : [cs] "a"(cs), [n] "a"(n)
            : "R0", "R1", "R2", "R5", "R6", "R7", "P0", "P1", "I1", "B1", "L1", "LC1", "LT1", "LB1", "CC", "memory");
    } else {
        __asm__ volatile(
            "R4 = [%[cs] + 0x00]; B0 = R4; B1 = R4;\n\t"
            "R1.H = 0x8; R1.L = 0x0; L0 = R1; L1 = R1;\n\t"
            "P0 = [%[cs] + 0x04];\n\t"
            "P1 = [%[cs] + 0x08];\n\t"
            "R0 = [%[cs] + 0x0c]; I1 = R0;\n\t"
            "R0 = [%[cs] + 0x10]; I2 = R0;\n\t"
            "R0 = [%[cs] + 0x14]; M2 = R0;\n\t"
            "R5 = [%[cs] + 0x18];\n\t"
            "R0 = [%[cs] + 0x1c]; M0 = R0;\n\t"
            "R7 = [%[cs] + 0x20];\n\t"
            "R6 = [%[cs] + 0x24];\n\t"
            "LSETUP (1f, 2f) LC1 = %[n];\n"
            "1: R1 = I2;\n\t"
            "R0 = R1 >> 15 || R2 = [P0] || NOP;\n\t"
            "R0 = R0 << 2;\n\t"
            "R0 = R0 + R4 (NS) || I2 += M2 || NOP;\n\t"
            "I0 = R0;\n\t"
            "R3 = EXTRACT(R1, R7.L) (Z);\n\t"
            "R2.H = R2.H * R5.L, R2.L = R2.L * R5.L (T);\n\t"
            "R0 = [I0++];\n\t"
            "R1 = [I0];\n\t"
            "R1 = R1 -|- R0 (S);\n\t"
            "R1.H = R1.H * R3.L, R1.L = R1.L * R3.L (T);\n\t"
            "R0 = R0 +|+ R1 (S);\n\t"
            "R1.H = R0.H * R5.H, R1.L = R0.L * R5.H (T);\n\t"
            "R2 = R2 +|+ R1 (S);\n\t"
            "R1.H = R2.H * R2.H, R1.L = R2.L * R2.L (T);\n\t"
            "R1.H = R1.H * R2.H, R1.L = R1.L * R2.L (T);\n\t"
            "R1.H = R1.H * R7.H, R1.L = R1.L * R7.H (T) || R3 = [P0++] || NOP;\n\t"
            "R2 = R2 -|- R1 (S);\n\t"
            "R1 = ABS R0 (V) || [I1++] = R2 || NOP;\n\t"
            "R6 = MAX(R6, R1) (V);\n\t"
            "R0 = R0 >>> 2 (V, S);\n\t"
            "R3 = R3 >>> 2 (V, S);\n\t"
            "R0 = R3 +|+ R0 (S);\n\t"
            "R1 = M0;\n"
            "2: R5 = R5 +|+ R1 (S) || [P1++] = R0 || NOP;\n\t"
            "L0 = 0; L1 = 0;\n\t"
            "[%[cs] + 0x18] = R5;\n\t"
            "[%[cs] + 0x24] = R6;"
            : : [cs] "a"(cs), [n] "a"(n)
            : "R0", "R1", "R2", "R3", "R4", "R5", "R6", "R7", "P0", "P1", "I0", "I1", "I2", "B0", "B1", "L0", "L1",
              "M0", "M2", "LC1", "LT1", "LB1", "CC", "memory");
    }
#else
    uint32_t *line = cs->line, wi = (uint32_t)(cs->wp - line), pos2 = cs->pos2, step2 = cs->step2;
    const v2 *xp = cs->x;
    v2 *yp = cs->y, sf = V(cs->sf), sfd = V(cs->sfd), pk = V(cs->pk), k = vsplat(vr(V(cs->ke)));
    for (uint32_t i = 0; i < n; i++, wi = (wi + 1) & ECHO_MASK, pos2 += step2) {
        v2 x = *xp++, t = vsplat(0);
        if (!silent) {
            uint32_t i0 = pos2 >> 15;
            v2 a = V(line[i0]), b = V(line[(i0 + 1) & ECHO_MASK]);
            t = vadd(a, vmul(vsub(b, a), vsplat((int32_t)(pos2 & 0x7fffu))));
        }
        line[wi] = W(vlimit(vadd(vmul(x, vsplat(vl(sf))), vmul(t, vsplat(vr(sf)))), k));
        sf = vadd(sf, sfd);
        *yp++ = vadd(vshl(x, -2), vshl(t, -2));
        if (!silent) pk = vmax(pk, vabs(t));
    }
    cs->sf = W(sf);
    cs->pk = W(pk);
#endif
}

/* Comb: a feedback comb tuned to P1 (C1 .. C6), its feedback bipolar on P2, soft-limited in the loop. */
static ECHO_OS void comb_render(State *s, const Ctx *c, v2 *y, uint32_t *peak)
{
    __typeof__(s->fx.ec) *e = &s->fx.ec;
    int32_t D = (int32_t)k_comb[((uint32_t)c->p1b * 61u) >> 8];
    int32_t d = e->d[0] ? e->d[0] : D, d1 = d + ((D - d) >> 3);   /* a pitch change glides (~15 ms) */
    if (absi(D - d1) < (1 << 7)) d1 = D;
    int32_t dd = (d1 - d) >> 6, send = e->send, ds = send_step(s), df;
    int32_t f = mul15(c->b2 >> 16, 31130), fq = fb_ramp(&e->fb, f * 65536, &df);
    int32_t kq = absi(f) >> 2;
    uint32_t *line = s->mem->echo, w = s->epos, ef = s->efill;

    CombState cs;
    cs.line = line;
    cs.x = c->x;
    cs.y = y;
    cs.wp = line + (w & ECHO_MASK);
    cs.pos2 = ((w << FRAC) - (uint32_t)d) << 1;
    cs.step2 = (uint32_t)(UNITY - dd) << 1;
    cs.sf = W(vpair(send, fq >> 16));
    cs.sfd = W(vpair(ds, df >> 16));
    cs.ke = W(vpair(0x000f, kq));
    cs.pk = 0;

    if (all_valid(s, d, d1)) {
        comb_run_asm(&cs, BLOCK, 0);
    } else if (!dd) {
        uint32_t req = (uint32_t)(d >> FRAC) + 2, on = req > ef ? req - ef : 0;
        if (on > BLOCK) on = BLOCK;
        comb_run_asm(&cs, on, 1);
        if (on < BLOCK) {
            cs.x += on;
            cs.y += on;
            cs.wp = line + ((w + on) & ECHO_MASK);
            cs.pos2 += cs.step2 * on;
            comb_run_asm(&cs, BLOCK - on, 0);
        }
    } else {
        int32_t td = d;
        for (uint32_t done = 0; done < BLOCK;) {
            int v = (uint32_t)(td >> FRAC) + 2 <= ef + done;
            uint32_t n = 1;
            td += dd;
            while (done + n < BLOCK && (((uint32_t)(td >> FRAC) + 2 <= ef + done + n) == v)) {
                td += dd;
                n++;
            }
            comb_run_asm(&cs, n, !v);
            done += n;
            if (done < BLOCK) {
                cs.x += n;
                cs.y += n;
                cs.wp = line + ((w + done) & ECHO_MASK);
                cs.pos2 += cs.step2 * n;
            }
        }
    }
    *peak = cs.pk;
    e->d[0] = d1;
    e->send = send + ds * BLOCK;
    e->span = (uint32_t)d1 >> FRAC;
}

/* Modulation: chorus (P2 left of centre, deeper to the left) or flanger (from the centre, more feedback to the right),
 * its sweep on P1 (0.05 .. 10 Hz). The chorus as a Juno's: a triangle sweeping left and right in antiphase, as deep as
 * keeps the pitch within +-6 cents (+-25 full left) at any rate, the wet darkened; the flanger's right channel a
 * quarter turn behind. Crossing the centre dips to the dry signal and switches there. */
#define CH_DEV      7456500                 /* the chorus's pitch bend near the centre: 6 cents (2^(6/1200) - 1, Q31) */
#define CH_DEEP     31235000                /* full left: 25 cents */
#define CH_CENTRE   (441 << FRAC)           /* its delay: 10 ms */
#define CH_DMAX     (309 << FRAC)           /* swept 7 ms each way at the most (slow rates bend less) */

typedef struct ModState {
    uint32_t r;       /* +0x00: rR.H | rL.L (scratch filled by asm prologue) */
    uint32_t sfd;     /* +0x04: fd.H | sd.L */
    uint32_t *line;   /* +0x08 */
    const v2 *x;      /* +0x0c */
    v2 *y;            /* +0x10 */
    uint32_t *wp;     /* +0x14 */
    uint32_t posL2;   /* +0x18 */
    uint32_t stepL2;  /* +0x1c */
    uint32_t posR2;   /* +0x20 */
    uint32_t stepR2;  /* +0x24 */
    uint32_t sf;      /* +0x28: fv.H | sv.L */
    uint32_t gk;      /* +0x2c: 11469.H | (fed ? k : 0x5000).L */
    uint32_t lp;      /* +0x30 */
} ModState;

#if defined(__bfin__)
_Static_assert(__builtin_offsetof(ModState, r) == 0x00, "ModState.r");
_Static_assert(__builtin_offsetof(ModState, sfd) == 0x04, "ModState.sfd");
_Static_assert(__builtin_offsetof(ModState, line) == 0x08, "ModState.line");
_Static_assert(__builtin_offsetof(ModState, x) == 0x0c, "ModState.x");
_Static_assert(__builtin_offsetof(ModState, y) == 0x10, "ModState.y");
_Static_assert(__builtin_offsetof(ModState, wp) == 0x14, "ModState.wp");
_Static_assert(__builtin_offsetof(ModState, posL2) == 0x18, "ModState.posL2");
_Static_assert(__builtin_offsetof(ModState, stepL2) == 0x1c, "ModState.stepL2");
_Static_assert(__builtin_offsetof(ModState, posR2) == 0x20, "ModState.posR2");
_Static_assert(__builtin_offsetof(ModState, stepR2) == 0x24, "ModState.stepR2");
_Static_assert(__builtin_offsetof(ModState, sf) == 0x28, "ModState.sf");
_Static_assert(__builtin_offsetof(ModState, gk) == 0x2c, "ModState.gk");
_Static_assert(__builtin_offsetof(ModState, lp) == 0x30, "ModState.lp");

#define MOD_CLOBBERS \
    "R0", "R2", "R3", "R4", "R5", "R6", "R7", "P0", "P1", "P2", "P3", "P4", \
    "I0", "I1", "M0", "M1", "M2", "M3", "LC1", "LT1", "LB1", "CC", "memory"
/* Incremental I0/I1 dual-load tap (zero L regs): M0/M1 hold 4*(q-1), M2/M3 add 4*carry per iter. */
#define MOD_TAP_PRE                                         \
    "LC1 = %[n];\n\t"                                       \
    "R5 = -1 (X); R5 = R5 >> 1 (V);\n\t"                    \
    "P3 = [%[ms] + 0x08];\n\t"                              \
    "R1 = [%[ms] + 0x18]; R2 = [%[ms] + 0x20];\n\t"         \
    "R4 = PACK(R2.L, R1.L); R4 = R4 & R5;\n\t"              \
    "R1 >>= 15; P4 = R1; P4 = P3 + (P4 << 2); I0 = P4;\n\t" \
    "R2 >>= 15; P4 = R2; P4 = P3 + (P4 << 2); I1 = P4;\n\t" \
    "R1 = [%[ms] + 0x1c]; R2 = [%[ms] + 0x24];\n\t"         \
    "R3 = PACK(R2.L, R1.L); R3 = R3 & R5; [%[ms] + 0x00] = R3;\n\t" \
    "R1 >>>= 15; R1 += -1; R1 <<= 2; M0 = R1;\n\t"          \
    "R2 >>>= 15; R2 += -1; R2 <<= 2; M1 = R2;\n\t"          \
    "P0 = [%[ms] + 0x0c];\n\t"                              \
    "P1 = [%[ms] + 0x10];\n\t"                              \
    "P2 = [%[ms] + 0x14];\n\t"                              \
    "P3 = %[ms];\n\t"                                       \
    "R7 = [%[ms] + 0x2c];\n\t"
#define MOD_TAP_BODY                                        \
    "1: R0 = [I0++] || R2 = [I1++];\n\t"                    \
    "R0 = PACK(R2.H, R0.L) || R1 = [I0] || R2 = [I1];\n\t"  \
    "R1 = PACK(R2.H, R1.L) || R2 = [P0++] || NOP;\n\t"      \
    "R1 = R1 -|- R0 (S) || I0 += M0 || NOP;\n\t"            \
    "R1.H = R1.H * R4.H, R1.L = R1.L * R4.L (T) || R3 = [P3++] || NOP;\n\t" \
    "R0 = R0 +|+ R1 (S) || I1 += M1 || NOP;\n\t"            \
    "R4 = R4 +|+ R3;\n\t"                                   \
    "R1 = R4 >> 15 (V);\n\t"                                \
    "R1 = R1 << 2 (V);\n\t"                                 \
    "R3 = R1.L (Z); M2 = R3;\n\t"                           \
    "R1 >>= 16; M3 = R1;\n\t"
#endif

/* Chorus core: 23 cycles/sample, non-wrapping (caller passes n >= 1). */
static __attribute__((noinline)) ECHO_ALIGN32 void mod_chorus_asm(ModState *ms, uint32_t n)
{
#if defined(__bfin__)
    register uint32_t r_n __asm__("R1") = n;
    __asm__ volatile(
        MOD_TAP_PRE
        "R5 = [%[ms] + 0x28];\n\t"
        "R6 = [%[ms] + 0x30];\n\t"
        "LSETUP (1f, 2f) LC1;\n"
        MOD_TAP_BODY
        "R4 = R4 << 1 (V) || I0 += M2 || NOP;\n\t"
        "R4 = R4 >> 1 (V) || I1 += M3 || NOP;\n\t"
        "R3.H = R2.H * R5.L, R3.L = R2.L * R5.L (T);\n\t"
        "R0 = R0 -|- R6 (S) || [P2++] = R3 || NOP;\n\t"
        "R0.H = R0.H * R7.L, R0.L = R0.L * R7.L (T);\n\t"
        "R6 = R6 +|+ R0 (S);\n\t"
        "R2.H = R2.H * R7.H, R2.L = R2.L * R7.H (T) || R1 = [P3--] || NOP;\n\t"
        "R0.H = R6.H * R7.H, R0.L = R6.L * R7.H (T);\n\t"
        "R0 = R2 +|+ R0 (S);\n"
        "2: R5 = R5 +|+ R1 (S) || [P1++] = R0 || NOP;\n\t"
        "[%[ms] + 0x28] = R5;\n\t"
        "[%[ms] + 0x30] = R6;"
        : [n] "+d"(r_n) : [ms] "a"(ms) : MOD_CLOBBERS);
#else
    uint32_t *line = ms->line, posL2 = ms->posL2, stepL2 = ms->stepL2, posR2 = ms->posR2, stepR2 = ms->stepR2;
    const v2 *xp = ms->x;
    v2 *yp = ms->y, sf = V(ms->sf), sfd = V(ms->sfd), lp = V(ms->lp);
    v2 g = vsplat(vr(V(ms->gk))), kw = vsplat(vl(V(ms->gk)));
    uint32_t *wp = ms->wp;
    for (uint32_t i = 0; i < n; i++, posL2 += stepL2, posR2 += stepR2) {
        v2 x = *xp++;
        uint32_t iL = posL2 >> 15, iR = posR2 >> 15;
        v2 a = vpair(vl(V(line[iL])), vr(V(line[iR])));
        v2 b = vpair(vl(V(line[(iL + 1) & ECHO_MASK])), vr(V(line[(iR + 1) & ECHO_MASK])));
        v2 f = vpair((int32_t)(posL2 & 0x7fffu), (int32_t)(posR2 & 0x7fffu));
        v2 t = vadd(a, vmul(vsub(b, a), f));
        *wp++ = W(vmul(x, vsplat(vl(sf))));
        sf = vadd(sf, sfd);
        lp = vadd(lp, vmul(vsub(t, lp), kw));
        *yp++ = vadd(vmul(x, g), vmul(lp, g));
    }
    ms->sf = W(sf);
    ms->lp = W(lp);
#endif
}

/* Flanger core: 25 cycles/sample, non-wrapping (caller passes n >= 1). */
static __attribute__((noinline)) ECHO_ALIGN32 void mod_flanger_asm(ModState *ms, uint32_t n)
{
#if defined(__bfin__)
    register uint32_t r_n __asm__("R1") = n;
    __asm__ volatile(
        MOD_TAP_PRE
        "R6 = [%[ms] + 0x28];\n\t"
        "LSETUP (1f, 2f) LC1;\n"
        MOD_TAP_BODY
        "R4 = R4 & R5;\n\t"
        "R3.H = R2.H * R6.L, R3.L = R2.L * R6.L (T) || I0 += M2 || NOP;\n\t"
        "R1.H = R0.H * R6.H, R1.L = R0.L * R6.H (T) || I1 += M3 || NOP;\n\t"
        "R3 = R3 +|+ R1 (S);\n\t"
        "R1.H = R3.H * R3.H, R1.L = R3.L * R3.L (T);\n\t"
        "R1.H = R1.H * R3.H, R1.L = R1.L * R3.L (T);\n\t"
        "R1.H = R1.H * R7.L, R1.L = R1.L * R7.L (T);\n\t"
        "R3 = R3 -|- R1 (S);\n\t"
        "R2.H = R2.H * R7.H, R2.L = R2.L * R7.H (T) || [P2++] = R3 || NOP;\n\t"
        "R0.H = R0.H * R7.H, R0.L = R0.L * R7.H (T) || R1 = [P3--] || NOP;\n\t"
        "R0 = R2 +|+ R0 (S);\n"
        "2: R6 = R6 +|+ R1 (S) || [P1++] = R0 || NOP;\n\t"
        "[%[ms] + 0x28] = R6;"
        : [n] "+d"(r_n) : [ms] "a"(ms) : MOD_CLOBBERS);
#else
    uint32_t *line = ms->line, posL2 = ms->posL2, stepL2 = ms->stepL2, posR2 = ms->posR2, stepR2 = ms->stepR2;
    const v2 *xp = ms->x;
    v2 *yp = ms->y, sf = V(ms->sf), sfd = V(ms->sfd);
    v2 g = vsplat(vr(V(ms->gk))), kl = vsplat(vl(V(ms->gk)));
    uint32_t *wp = ms->wp;
    for (uint32_t i = 0; i < n; i++, posL2 += stepL2, posR2 += stepR2) {
        v2 x = *xp++;
        uint32_t iL = posL2 >> 15, iR = posR2 >> 15;
        v2 a = vpair(vl(V(line[iL])), vr(V(line[iR])));
        v2 b = vpair(vl(V(line[(iL + 1) & ECHO_MASK])), vr(V(line[(iR + 1) & ECHO_MASK])));
        v2 f = vpair((int32_t)(posL2 & 0x7fffu), (int32_t)(posR2 & 0x7fffu));
        v2 t = vadd(a, vmul(vsub(b, a), f));
        v2 u = vlimit(vadd(vmul(x, vsplat(vl(sf))), vmul(t, vsplat(vr(sf)))), kl);
        *wp++ = W(u);
        sf = vadd(sf, sfd);
        *yp++ = vadd(vmul(x, g), vmul(t, g));
    }
    ms->sf = W(sf);
#endif
}

/* Silent-tap segment for modulation (startup & transition runs, preserving chorus lp decay). */
static __attribute__((noinline)) void mod_silent_asm(ModState *ms, uint32_t n, int alt)
{
    if (!n) return;
#if defined(__bfin__)
#define MOD_SIL_CLOBBERS "R0", "R1", "R2", "R3", "R4", "R5", "R6", "R7", "P0", "P1", "P2", "LC1", "LT1", "LB1", "CC", "memory"
    if (!alt) {
        __asm__ volatile(
            "P0 = [%[ms] + 0x0c];\n\t"
            "P1 = [%[ms] + 0x10];\n\t"
            "P2 = [%[ms] + 0x14];\n\t"
            "R5 = [%[ms] + 0x28];\n\t"
            "R4 = [%[ms] + 0x04];\n\t"
            "R7 = [%[ms] + 0x2c];\n\t"
            "R6 = [%[ms] + 0x30];\n\t"
            "R3 = 0;\n\t"
            "LSETUP (1f, 2f) LC1 = %[n];\n"
            "1: R2 = [P0++];\n\t"
            "R0 = R3 -|- R6 (S);\n\t"
            "R0.H = R0.H * R7.L, R0.L = R0.L * R7.L (T);\n\t"
            "R6 = R6 +|+ R0 (S);\n\t"
            "R0.H = R2.H * R7.H, R0.L = R2.L * R7.H (T);\n\t"
            "R1.H = R6.H * R7.H, R1.L = R6.L * R7.H (T);\n\t"
            "R0 = R0 +|+ R1 (S);\n\t"
            "R2.H = R2.H * R5.L, R2.L = R2.L * R5.L (T) || [P1++] = R0 || NOP;\n"
            "2: R5 = R5 +|+ R4 (S) || [P2++] = R2 || NOP;\n\t"
            "[%[ms] + 0x28] = R5;\n\t"
            "[%[ms] + 0x30] = R6;"
            : : [ms] "a"(ms), [n] "a"(n) : MOD_SIL_CLOBBERS);
    } else {
        __asm__ volatile(
            "P0 = [%[ms] + 0x0c];\n\t"
            "P1 = [%[ms] + 0x10];\n\t"
            "P2 = [%[ms] + 0x14];\n\t"
            "R5 = [%[ms] + 0x28];\n\t"
            "R6 = [%[ms] + 0x04];\n\t"
            "R7 = [%[ms] + 0x2c];\n\t"
            "LSETUP (1f, 2f) LC1 = %[n];\n"
            "1: R2 = [P0++];\n\t"
            "R0.H = R2.H * R7.H, R0.L = R2.L * R7.H (T);\n\t"
            "R2.H = R2.H * R5.L, R2.L = R2.L * R5.L (T) || [P1++] = R0 || NOP;\n\t"
            "R1.H = R2.H * R2.H, R1.L = R2.L * R2.L (T);\n\t"
            "R1.H = R1.H * R2.H, R1.L = R1.L * R2.L (T);\n\t"
            "R1.H = R1.H * R7.L, R1.L = R1.L * R7.L (T);\n\t"
            "R2 = R2 -|- R1 (S);\n"
            "2: R5 = R5 +|+ R6 (S) || [P2++] = R2 || NOP;\n\t"
            "[%[ms] + 0x28] = R5;"
            : : [ms] "a"(ms), [n] "a"(n) : MOD_SIL_CLOBBERS);
    }
#undef MOD_SIL_CLOBBERS
#else
    const v2 *xp = ms->x;
    v2 *yp = ms->y, sf = V(ms->sf), sfd = V(ms->sfd), lp = V(ms->lp);
    v2 g = vsplat(vr(V(ms->gk))), kl = vsplat(vl(V(ms->gk))), z = vsplat(0);
    uint32_t *wp = ms->wp;
    for (uint32_t i = 0; i < n; i++) {
        v2 x = *xp++, u = vmul(x, vsplat(vl(sf)));
        if (alt) u = vlimit(u, kl);
        *wp++ = W(u);
        sf = vadd(sf, sfd);
        v2 t = z;
        if (!alt) t = lp = vadd(lp, vmul(vsub(z, lp), kl));
        *yp++ = vadd(vmul(x, g), vmul(t, g));
    }
    ms->sf = W(sf);
    ms->lp = W(lp);
#endif
}
#if defined(__bfin__)
#undef MOD_CLOBBERS
#undef MOD_TAP_PRE
#undef MOD_TAP_BODY
#endif

/* Rare wrap-around segment for modulation (~1 in 2048 blocks). */
static ECHO_OS void mod_wrap_c(ModState *ms, uint32_t n, int alt)
{
    uint32_t *line = ms->line, wi = (uint32_t)(ms->wp - line);
    uint32_t posL2 = ms->posL2, stepL2 = ms->stepL2, posR2 = ms->posR2, stepR2 = ms->stepR2;
    const v2 *xp = ms->x;
    v2 *yp = ms->y, sf = V(ms->sf), sfd = V(ms->sfd), lp = V(ms->lp);
    v2 g = vsplat(vr(V(ms->gk))), kl = vsplat(vl(V(ms->gk)));
    for (uint32_t i = 0; i < n; i++, wi = (wi + 1) & ECHO_MASK, posL2 += stepL2, posR2 += stepR2) {
        v2 x = *xp++;
        uint32_t iL = posL2 >> 15, iR = posR2 >> 15;
        v2 a = vpair(vl(V(line[iL])), vr(V(line[iR])));
        v2 b = vpair(vl(V(line[(iL + 1) & ECHO_MASK])), vr(V(line[(iR + 1) & ECHO_MASK])));
        v2 f = vpair((int32_t)(posL2 & 0x7fffu), (int32_t)(posR2 & 0x7fffu));
        v2 t = vadd(a, vmul(vsub(b, a), f));
        v2 u = vmul(x, vsplat(vl(sf)));
        if (alt) u = vlimit(vadd(u, vmul(t, vsplat(vr(sf)))), kl);
        line[wi] = W(u);
        sf = vadd(sf, sfd);
        if (!alt) t = lp = vadd(lp, vmul(vsub(t, lp), kl));
        *yp++ = vadd(vmul(x, g), vmul(t, g));
    }
    ms->sf = W(sf);
    ms->lp = W(lp);
}

static ECHO_OS void mod_run_one(ModState *ms, uint32_t n, uint32_t *wip, uint32_t dlim, int alt, int silent)
{
    uint32_t wi = *wip;
    while (n) {
        uint32_t m = n < ECHO - wi ? n : ECHO - wi;
        if (silent) mod_silent_asm(ms, m, alt);
        else if (wi < dlim || wi > ECHO - m - 1u) mod_wrap_c(ms, m, alt);
        else if (alt) mod_flanger_asm(ms, m);
        else mod_chorus_asm(ms, m);
        n -= m;
        ms->x += m;
        ms->y += m;
        wi = (wi + m) & ECHO_MASK;
        ms->wp = ms->line + wi;
        ms->posL2 += ms->stepL2 * m;
        ms->posR2 += ms->stepR2 * m;
    }
    *wip = wi;
}

/* Rare modulation startup/transition/wrap block: 3-arg entry so mod_render/mod_chorus stay small & low-stack. */
static ECHO_OS void mod_partial(ModState *ms, const State *s, int alt)
{
    uint32_t w = s->epos, wi = w & ECHO_MASK, ef = s->efill;
    int32_t dl = (int32_t)(((w << 15) - ms->posL2) >> 1), dr = (int32_t)(((w << 15) - ms->posR2) >> 1);
    int32_t ddl = UNITY - ((int32_t)ms->stepL2 >> 1), ddr = UNITY - ((int32_t)ms->stepR2 >> 1);
    int32_t l_end = dl + 63 * ddl, r_end = dr + 63 * ddr;
    int32_t lo_l = dl < l_end ? dl : l_end, lo_r = dr < r_end ? dr : r_end, lo = lo_l > lo_r ? lo_l : lo_r;
    if ((uint32_t)(lo >> FRAC) + 2 > ef + BLOCK - 1 && wi <= ECHO - BLOCK) {
        mod_silent_asm(ms, BLOCK, alt);
        return;
    }
    int32_t hi_l = dl > l_end ? dl : l_end, hi_r = dr > r_end ? dr : r_end, hi = hi_l > hi_r ? hi_l : hi_r;
    /* When ef <= wi and wi doesn't wrap in this block, every valid sample has d <= ef+i <= wi+i so taps never wrap below 0. */
    uint32_t dlim = (ef <= wi && wi <= ECHO - BLOCK) ? 0u : (uint32_t)(hi >> FRAC) + 2u;
    if (ddl < UNITY && ddr < UNITY) {
        uint32_t on = 0;
        for (uint32_t step = 32; step; step >>= 1) {
            uint32_t m = on + step;
            int32_t tl = dl + (int32_t)m * ddl, tr = dr + (int32_t)m * ddr;
            if ((uint32_t)((tl > tr ? tl : tr) >> FRAC) + 2 > ef + m) on = m;
        }
        int32_t tl = dl + (int32_t)on * ddl, tr = dr + (int32_t)on * ddr;
        if ((uint32_t)((tl > tr ? tl : tr) >> FRAC) + 2 > ef + on) on++;
        if (on > 0) mod_run_one(ms, on, &wi, dlim, alt, 1);
        if (on < BLOCK) mod_run_one(ms, BLOCK - on, &wi, dlim, alt, 0);
        return;
    }
    int32_t tl = dl, tr = dr;
    for (uint32_t done = 0; done < BLOCK;) {
        int v = (uint32_t)((tl > tr ? tl : tr) >> FRAC) + 2 <= ef + done;
        uint32_t n = 1;
        int32_t nl = tl + ddl, nr = tr + ddr;
        while (done + n < BLOCK && (((uint32_t)((nl > nr ? nl : nr) >> FRAC) + 2 <= ef + done + n) == v)) {
            nl += ddl;
            nr += ddr;
            n++;
        }
        mod_run_one(ms, n, &wi, dlim, alt, !v);
        tl = nl;
        tr = nr;
        done += n;
    }
}

static __attribute__((noinline, cold)) void mod_switch(State *s, const Ctx *c, int alt)
{
    __typeof__(s->fx.ec) *e = &s->fx.ec;
    if (c->dry) {
        e->alt = (uint8_t)alt;
        e->d[0] = e->d[1] = 0;
        e->fb = 0;
        e->lp = 0;
    }
    s->dip = !c->dry;
}

static ECHO_OS ECHO_ALIGN32 void mod_chorus(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.ec) *e = &s->fx.ec;
    uint32_t inc = echo_mod_inc(c->q1);
    int32_t dev = CH_DEV + opz_mul_q31(c->b2 < 0 ? -c->b2 : 0, CH_DEEP - CH_DEV), df;
    int32_t depth = (int32_t)(opz_mul_u32_shr16((uint32_t)dev, echo_div_one_by(inc)) >> 2);
    if (depth > CH_DMAX) depth = CH_DMAX;
    fb_ramp(&e->fb, 0, &df);
    e->lfo += inc * BLOCK;
    int32_t dl = e->d[0] ? e->d[0] : CH_CENTRE, dr = e->d[1] ? e->d[1] : CH_CENTRE;
    int32_t sw = opz_mul_q31((fract32)((tri(e->lfo) - 16384) * 131072), depth);
    int32_t l1 = CH_CENTRE + sw, r1 = CH_CENTRE - sw;
    int32_t ddl = (l1 - dl) >> 6, ddr = (r1 - dr) >> 6;
    int32_t send = e->send, ds = send_step(s);
    uint32_t *line = s->mem->echo, w = s->epos, wi = w & ECHO_MASK, ef = s->efill;
    int32_t d0 = dl > dr ? dl : dr, d1 = l1 > r1 ? l1 : r1;
    uint32_t dlim = (uint32_t)((d0 > d1 ? d0 : d1) >> FRAC) + 2u;
    ModState ms;
    ms.line = line;
    ms.x = c->x;
    ms.y = y;
    ms.wp = line + wi;
    ms.posL2 = ((w << FRAC) - (uint32_t)dl) << 1;
    ms.stepL2 = (uint32_t)(UNITY - ddl) << 1;
    ms.posR2 = ((w << FRAC) - (uint32_t)dr) << 1;
    ms.stepR2 = (uint32_t)(UNITY - ddr) << 1;
    ms.sf = vpack16(send, 0);
    ms.sfd = vpack16(ds, 0);
    ms.gk = vpack16(0x5000, 11469);
    ms.lp = e->lp;
    if ((ef < wi ? ef : wi) >= dlim && !((wi + BLOCK) >> 17)) mod_chorus_asm(&ms, BLOCK);
    else mod_partial(&ms, s, 0);
    e->send = send + ds * BLOCK;
    e->lp = ms.lp;
    e->d[0] = l1;
    e->d[1] = r1;
}

static ECHO_OS ECHO_ALIGN32 void mod_render(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.ec) *e = &s->fx.ec;
    int alt = c->b2 >= 0;
    if (__builtin_expect(alt != e->alt, 0)) mod_switch(s, c, alt);
    else s->dip = 0;
    if (__builtin_expect(!e->alt, 0)) {
        mod_chorus(s, c, y);
    } else {
        uint32_t ph;
        int32_t l1, r1;
        echo_flanger_lfo(c->q1, e->lfo, &ph, &l1, &r1);
        e->lfo = ph;
        int32_t fb = mul15((c->b2 > 0 ? c->b2 : 0) >> 16, 29491), df;
        int32_t f = fb_ramp(&e->fb, fb * 65536, &df);
        int32_t dl = e->d[0] ? e->d[0] : (132 << FRAC), dr = e->d[1] ? e->d[1] : (132 << FRAC);
        int32_t ddl = (l1 - dl) >> 6, ddr = (r1 - dr) >> 6;
        int32_t send = e->send, ds = send_step(s);
        uint32_t *line = s->mem->echo, w = s->epos, wi = w & ECHO_MASK, ef = s->efill;
        int32_t d0 = dl > dr ? dl : dr, d1 = l1 > r1 ? l1 : r1;
        uint32_t dlim = (uint32_t)((d0 > d1 ? d0 : d1) >> FRAC) + 2u;
        ModState ms;
        ms.line = line;
        ms.x = c->x;
        ms.y = y;
        ms.wp = line + wi;
        ms.posL2 = ((w << FRAC) - (uint32_t)dl) << 1;
        ms.stepL2 = (uint32_t)(UNITY - ddl) << 1;
        ms.posR2 = ((w << FRAC) - (uint32_t)dr) << 1;
        ms.stepR2 = (uint32_t)(UNITY - ddr) << 1;
        ms.sf = vpack16(send, f >> 16);
        ms.sfd = vpack16(ds, df >> 16);
        ms.gk = vpack16(fb >> 2, 11469);
        if (__builtin_expect((ef < wi ? ef : wi) >= dlim && !((wi + BLOCK) >> 17), 1)) mod_flanger_asm(&ms, BLOCK);
        else mod_partial(&ms, s, 1);
        e->send = send + ds * BLOCK;
        e->d[0] = l1;
        e->d[1] = r1;
    }
}

typedef struct RevGrainState {
    uint32_t *line;   /* +0x00 */
    v2 *y;            /* +0x04 */
    uint32_t *p0;     /* +0x08 */
    uint32_t *p1;     /* +0x0c */
    uint32_t ph0;     /* +0x10 */
    uint32_t ph1;     /* +0x14 */
    uint32_t inc0;    /* +0x18 */
    uint32_t inc1;    /* +0x1c */
    uint32_t amps;    /* +0x20: amp1.H | amp0.L */
} RevGrainState;

#if defined(__bfin__)
_Static_assert(__builtin_offsetof(RevGrainState, line) == 0x00, "RevGrainState.line");
_Static_assert(__builtin_offsetof(RevGrainState, y) == 0x04, "RevGrainState.y");
_Static_assert(__builtin_offsetof(RevGrainState, p0) == 0x08, "RevGrainState.p0");
_Static_assert(__builtin_offsetof(RevGrainState, p1) == 0x0c, "RevGrainState.p1");
_Static_assert(__builtin_offsetof(RevGrainState, ph0) == 0x10, "RevGrainState.ph0");
_Static_assert(__builtin_offsetof(RevGrainState, ph1) == 0x14, "RevGrainState.ph1");
_Static_assert(__builtin_offsetof(RevGrainState, inc0) == 0x18, "RevGrainState.inc0");
_Static_assert(__builtin_offsetof(RevGrainState, inc1) == 0x1c, "RevGrainState.inc1");
_Static_assert(__builtin_offsetof(RevGrainState, amps) == 0x20, "RevGrainState.amps");
#endif

/* Both backwards whole-frame triangle grains of reverse delay in one pass, with circular buffers I0/I1. */
static __attribute__((noinline)) void revdelay_grains_asm(Grain *g, uint32_t *line, v2 *y, uint32_t n)
{
    if (!n) return;
    RevGrainState rg;
    rg.line = line;
    rg.y = y;
    rg.p0 = line + ((g[0].pos >> FRAC) & ECHO_MASK);
    rg.p1 = line + ((g[1].pos >> FRAC) & ECHO_MASK);
    rg.ph0 = g[0].ph;
    rg.ph1 = g[1].ph;
    rg.inc0 = g[0].inc;
    rg.inc1 = g[1].inc;
    rg.amps = W(vpair(g[0].amp, g[1].amp));
#if defined(__bfin__)
    __asm__ volatile(
        "R0 = [%[rg] + 0x00]; B0 = R0; B1 = R0;\n\t"
        "R1.H = 0x8; R1.L = 0x0; L0 = R1; L1 = R1;\n\t"
        "P0 = [%[rg] + 0x04];\n\t"
        "R0 = [%[rg] + 0x08]; I0 = R0;\n\t"
        "R0 = [%[rg] + 0x0c]; I1 = R0;\n\t"
        "R4 = [%[rg] + 0x10];\n\t"
        "R5 = [%[rg] + 0x14];\n\t"
        "R0 = [%[rg] + 0x18]; M0 = R0;\n\t"
        "R0 = [%[rg] + 0x1c]; M1 = R0;\n\t"
        "R6 = [%[rg] + 0x20];\n\t"
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: R0 = R4 >>> 31 || NOP || R2 = [I0--];\n\t"
        "R0 = R0 ^ R4;\n\t"
        "R0 = R0 >> 16;\n\t"
        "R0 = R0.L * R6.L || NOP || R3 = [I1--];\n\t"
        "R2.H = R2.H * R0.H, R2.L = R2.L * R0.H (T);\n\t"
        "R1 = R5 >>> 31;\n\t"
        "R1 = R1 ^ R5;\n\t"
        "R1 = R1 >> 16;\n\t"
        "R1 = R1.L * R6.H;\n\t"
        "R3.H = R3.H * R1.H, R3.L = R3.L * R1.H (T);\n\t"
        "R2 = R2 +|+ R3 (S);\n\t"
        "R0 = M0;\n\t"
        "R4 = R4 + R0 (NS) || [P0++] = R2 || NOP;\n\t"
        "R1 = M1;\n"
        "2: R5 = R5 + R1 (NS);\n\t"
        "L0 = 0; L1 = 0;\n\t"
        "[%[rg] + 0x10] = R4;\n\t"
        "[%[rg] + 0x14] = R5;"
        : : [rg] "a"(&rg), [n] "a"(n)
        : "R0", "R1", "R2", "R3", "R4", "R5", "R6", "P0", "I0", "I1", "B0", "B1", "L0", "L1", "M0", "M1",
          "LC1", "LT1", "LB1", "CC", "memory");
    g[0].ph = rg.ph0;
    g[1].ph = rg.ph1;
    g[0].pos = (((g[0].pos >> FRAC) - n) & ECHO_MASK) << FRAC;
    g[1].pos = (((g[1].pos >> FRAC) - n) & ECHO_MASK) << FRAC;
#else
    uint32_t i0 = (g[0].pos >> FRAC) & ECHO_MASK, i1 = (g[1].pos >> FRAC) & ECHO_MASK;
    uint32_t ph0 = g[0].ph, ph1 = g[1].ph, inc0 = g[0].inc, inc1 = g[1].inc;
    int32_t a0 = g[0].amp, a1 = g[1].amp;
    for (uint32_t i = 0; i < n; i++, i0 = (i0 - 1) & ECHO_MASK, i1 = (i1 - 1) & ECHO_MASK, ph0 += inc0, ph1 += inc1) {
        v2 s0 = vmul(V(line[i0]), vsplat(mul15(tri(ph0), a0)));
        v2 s1 = vmul(V(line[i1]), vsplat(mul15(tri(ph1), a1)));
        y[i] = vadd(s0, s1);
    }
    g[0].pos = i0 << FRAC;
    g[1].pos = i1 << FRAC;
    g[0].ph = ph0;
    g[1].ph = ph1;
#endif
}

/* Spawn expired reverse-delay grain(s); skip echo_div_one_by while silent (amp == 0 never reads inc/ph). */
static ECHO_OS void revdelay_spawn(State *s, uint32_t len)
{
    Grain *gs = s->fx.ec.g;
    int32_t amp = s->efill >= len + 2 ? Q15 : 0;
    uint32_t inc = amp ? echo_div_one_by(len) << 1 : 0;
    int first = gs[0].left <= 0 && gs[1].left <= 0;
    for (int gi = 0; gi < 2; gi++) {
        Grain *g = &gs[gi];
        if (g->left > 0) continue;
        g->pos = (s->epos - 1) << FRAC;
        g->rate = -UNITY;
        g->ph = 0;
        g->inc = inc;
        g->left = (int32_t)len;
        g->amp = amp;
        if (gi && first) {
            int32_t half = g->left >> 1;
            g->pos += (uint32_t)((-2 * UNITY) * half);
            g->ph = 0x80000000u;
            g->left -= half;
        }
    }
}

/* Active/general reverse-delay path (out of revdelay_render so Block 0 stays tiny). */
static ECHO_OS void revdelay_active(State *s, const Ctx *c, v2 *y, uint32_t len, uint32_t *peak)
{
    __typeof__(s->fx.ec) *e = &s->fx.ec;
    uint32_t *line = s->mem->echo;
    int32_t send = e->send, ds = send_step(s), df, fq, dq;
    echo_side(c, &fq, &dq);
    int32_t f = fb_ramp(&e->fb, fq * 65536, &df), kl = mul15(fq, FB_LIMIT);
    int pong = (c->b2 > 0) != (e->pp == Q15) ? 2 : c->b2 > 0;
    int32_t dq0 = e->dq, dq1 = s->mode == M_ON ? ((dq >> 1) + 32) & ~63 : DRY_FULL, dd = (dq1 - dq0) >> 6;
    int still = pong != 2 && !(ds >> 1) && !(df >> 16) && dq0 == dq1;
    e->send = send + ds * BLOCK;
    e->dq = dq1;

    EchoState st;
    st.lp = e->lp;
    st.sf = W(vpair(send >> 1, f >> 16));
    st.sfd = W(vpair(ds >> 1, df >> 16));
    st.dg = W(vpair(dq0, 0));
    st.dgd = W(vpair(dd, 0));
    st.kp = W(vpair(kl, 0x5000));
    st.pp = e->pp;
    st.dp = pong == 2 ? ((e->pp ? 0 : Q15) - e->pp) >> 6 : 0;
    st.pk = 0;

    for (uint32_t done = 0; done < BLOCK;) {
        if (e->g[0].left <= 0 || e->g[1].left <= 0) revdelay_spawn(s, len);
        uint32_t n = BLOCK - done;
        if (n > (uint32_t)e->g[0].left) n = (uint32_t)e->g[0].left;
        if (n > (uint32_t)e->g[1].left) n = (uint32_t)e->g[1].left;
        int quiet_g = !e->g[0].amp && !e->g[1].amp;
        if (!quiet_g) revdelay_grains_asm(e->g, line, y + done, n);
        uint32_t w = s->epos, rem = n, off = 0;
        while (rem) {
            uint32_t wi = w & ECHO_MASK, m = rem < ECHO - wi ? rem : ECHO - wi;
            st.x = c->x + done + off;
            st.y = y + done + off;
            st.r0 = quiet_g ? k_silent : (const uint32_t *)(y + done + off);
            st.r1 = k_silent;
            st.wp = line + wi;
            if (still) echo_seg_still(&st, m, pong);
            else echo_seg_move(&st, m, pong);
            w += m;
            off += m;
            rem -= m;
        }
        s->epos = w;
        s->efill = s->efill + n < ECHO ? s->efill + n : ECHO;
        e->g[0].left -= (int32_t)n;
        e->g[1].left -= (int32_t)n;
        done += n;
    }
    e->lp = st.lp;
    if (pong == 2) e->pp = st.pp > Q15 / 2 ? Q15 : 0;
    e->span = 2 * len;
    *peak = st.pk << 1;
}

/* Reverse delay: two grains read the line backwards from its newest frame, a chunk (P1) each, half a chunk apart; P2
 * as the delay's: a single reversed echo at the centre, more feedback to either side (darker to the left, ping-pong to
 * the right), then only the reversed repeats. */
static __attribute__((noinline)) void revdelay_render(State *s, const Ctx *c, v2 *y, uint32_t *peak)
{
    __typeof__(s->fx.ec) *e = &s->fx.ec;
    uint32_t len = ticks(c, ZONE(k_revdelay, c->p1b));
    if (len > ECHO / 2) len = ECHO / 2;
    if (s->efill < len + 2 && !e->g[0].amp && !e->g[1].amp && !e->lp && len >= 2 * BLOCK &&
        (e->g[0].left <= 0 || e->g[0].left >= BLOCK) && (e->g[1].left <= 0 || e->g[1].left >= BLOCK) &&
        (s->epos & ECHO_MASK) <= ECHO - BLOCK) {
        if (e->g[0].left <= 0 && e->g[1].left <= 0) {
            e->g[0].left = (int32_t)len;
            e->g[1].left = (int32_t)(len - (len >> 1));
        } else {
            if (e->g[0].left <= 0) e->g[0].left = (int32_t)len;
            if (e->g[1].left <= 0) e->g[1].left = (int32_t)len;
        }
        echo_silent_block(s, c, y);
        s->epos += BLOCK;
        s->efill = s->efill + BLOCK < ECHO ? s->efill + BLOCK : ECHO;
        e->g[0].left -= BLOCK;
        e->g[1].left -= BLOCK;
        e->span = 2 * len;
        *peak = 0;
        return;
    }
    revdelay_active(s, c, y, len, peak);
}

/* ---- processors ---------------------------------------------------------------------------------------------- */

/* Gater: the gater engine's windows on P1's tenths: hold (open while the note lasts), 1/2 (each step's first half),
 * 3/2 (a hold, then the next step's first half) on both sides, the same on the left side only (the right cut), on the
 * right only, then silence; steps from the note's start. A release counts as at the end of the step it falls in (within
 * a tick and a block of an edge: on it), so a 1/2 plays its step out and a 3/2 the next step's half; then closed, in
 * gate mode to that step's end (and the tracks pass), latched until the next note.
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

static __attribute__((noinline)) fract32 gater_div(uint32_t n) { return (fract32)opz_div_one_by(n); }

static __attribute__((noinline)) void gater_render(State *s, const Ctx *c, v2 *y)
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
    if (s->held) {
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
    if (ka != g->ka) g->ka = ka, g->up = gater_div(ka);      /* the edges' steps, when they change */
    if (kr != g->kr) g->kr = kr, g->down = gater_div(kr);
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
static __attribute__((noinline)) void tremolo_render(State *s, const Ctx *c, v2 *y)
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

#if defined(__bfin__)
#define DIST_S0  __attribute__((noinline, optimize("Os"), section(".text.z_dist0")))
#define DIST_S0A __attribute__((noinline, optimize("Os"), section(".text.z_dist0"), aligned(32)))
#define DIST_SEC __attribute__((noinline, optimize("Os"), section(".text.z_dist")))
#define DIST_ALN __attribute__((noinline, optimize("Os"), section(".text.z_dist"), aligned(32)))
#define DIST_HOT __attribute__((noinline, section(".text.z_dist"), aligned(32)))
#define LOFI_SEC __attribute__((noinline, optimize("Os"), section(".text.z_lofi")))
#else
#define DIST_S0  __attribute__((noinline))
#define DIST_S0A __attribute__((noinline))
#define DIST_SEC __attribute__((noinline))
#define DIST_ALN __attribute__((noinline))
#define DIST_HOT __attribute__((noinline))
#define LOFI_SEC __attribute__((noinline))
#endif

/* Always-inlined 32 x 16 multiply (keeps -Os from emitting CALL _mul_coef). */
static inline __attribute__((always_inline)) fract32 dmul_coef(fract32 a, fract32 d)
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

/* C equivalents of the Blackfin dual-accumulator MAC idioms used by the distortion loops:
 * - dist_lp:    A = x*k + lp*(32768-k) with convergent (half-to-even) rounding (no DC deadband, no x-lp overflow).
 * - dist_cubic: A = u*c1 - (u^2 >> sh)*u with (T) truncation (single 32-bit MAC instead of multi-step vshape). */
static inline __attribute__((unused)) int32_t dist_lp1(int32_t x, int32_t lp, int32_t k)
{
    int32_t p = x * k + lp * (32768 - k);
    int32_t q = p >> 15, r = p & 0x7fff;
    if (r > 0x4000 || (r == 0x4000 && (q & 1))) q++;
    return clampi(q, -32768, 32767);
}
static inline __attribute__((unused)) v2 dist_lp(v2 x, v2 lp, int32_t k)
{
    return vpair(dist_lp1(vl(x), vl(lp), k), dist_lp1(vr(x), vr(lp), k));
}
static inline __attribute__((unused)) v2 dist_cubic(v2 u, int32_t c1, int sh)
{
    v2 u2 = vshl(vmul(u, u), -sh);
    return vpair((vl(u) * (c1 - vl(u2))) >> 15, (vr(u) * (c1 - vr(u2))) >> 15);
}

/* Darkening one-pole low-pass coefficients (Q15) for pos 0 .. 63: open at 0, then 16 kHz .. 700 Hz.
 * Exact precomputed values of (65536 - opz_exp2_q16(-opz_mul_u32_shr16(9430, opz_exp2_q16((63 - pos) * 4757)))) >> 1. */
static const uint16_t k_dark[64] = {
    32767, 29339, 28937, 28512, 28064, 27595, 27105, 26595,
    26067, 25525, 24968, 24399, 23818, 23230, 22634, 22034,
    21430, 20824, 20218, 19613, 19010, 18411, 17817, 17231,
    16652, 16081, 15517, 14965, 14423, 13894, 13377, 12872,
    12380, 11901, 11434, 10980, 10539, 10113,  9699,  9298,
     8910,  8535,  8173,  7824,  7488,  7164,  6852,  6552,
     6263,  5985,  5719,  5463,  5217,  4981,  4755,  4538,
     4330,  4132,  3941,  3760,  3586,  3419,  3260,  3107,
};

/* 0 (default): 2x16 vector stereo LM308 SVF with dynamic gain split + shared post pass (no diode knee).
 * 1: full 32-bit stereo LM308 SVF + cubic diode knee (compile with --define DIST_RAT_FULL=1 to select). */
#ifndef DIST_RAT_FULL
#define DIST_RAT_FULL 0
#endif

#define KW_HP_Q15   2823                    /* 38 Hz HP at fs / 16 (2756 Hz), Q15 (high half of KW_HP) */

/* log2(x) in octaves, Q16, for x >= 2: 16-bit Q15 cubic on mantissa (within 0.0007 dB of Q31 cubic).
 * Shared fractional 2^(oct & 0xffff) in Q16 ([65536, 131068]): packed right next to log2_q16 (3 cache lines total). */
static DIST_S0A uint32_t dist_exp2_f(int32_t oct)
{
    uint32_t f = (uint32_t)oct & 0xffffu;
    uint32_t p = 5125;
    p = (opz_mul_u16(p, f) >> 16) + 14824;
    p = (opz_mul_u16(p, f) >> 16) + 45586;
    return (opz_mul_u16(p, f) >> 16) | 65536u;
}

static DIST_S0 int32_t log2_q16(uint32_t x)
{
#if defined(__bfin__)
    int32_t r, n, c;
    __asm__(
        "%[x] >>= 1;\n\t"
        "%[n].L = SIGNBITS %[x];\n\t"
        "%[n] = %[n].L (X);\n\t"
        "%[x] <<= %[n];\n\t"
        "%[x] <<= 2;\n\t"
        "%[x] >>= 17;\n\t"
        "%[r] = 2713 (X);\n\t"
        "%[r] *= %[x];\n\t"
        "%[c] = -9630 (X);\n\t"
        "%[r] >>>= 15;\n\t"
        "%[r] = %[r] + %[c];\n\t"
        "%[r] *= %[x];\n\t"
        "%[c] = 23322 (X);\n\t"
        "%[r] >>>= 15;\n\t"
        "%[r] = %[r] + %[c];\n\t"
        "%[r] *= %[x];\n\t"
        "%[x] = 31 (X);\n\t"
        "%[x] = %[x] - %[n];\n\t"
        "%[x] <<= 16;\n\t"
        "%[r] >>>= 13;\n\t"
        "%[r] = %[r] + %[x];"
        : [r] "=&d"(r), [n] "=&d"(n), [c] "=&d"(c), [x] "+d"(x));
    return r;
#else
    uint32_t y = x >> 1;
    int n = opz_norm32((int32_t)y);
    int32_t th = (int32_t)(((y << n) & 0x3fffffffu) >> 15);  /* mantissa - 1, Q15 */
    int32_t p = 2713;
    p = ((p * th) >> 15) - 9630;
    p = ((p * th) >> 15) + 23322;
    return ((31 - n) << 16) + ((p * th) >> 13);              /* Q16 */
#endif
}

/* Ramp from 2^x0 to 2^x1 (octaves Q16) over a block: packs (g << 16) | (uint16_t)dg (Q15) in *gdg, returns exponent.
 * Callers only ramp within <= 12 octaves (|ea - eb| <= 12 < 15), so da/db are always in [0, 12]. */
static DIST_ALN int dist_ramp_oct(int32_t x0, int32_t x1, uint32_t *gdg)
{
    uint32_t p0 = dist_exp2_f(x0) >> 2;                      /* Q15 mantissa in [16384, 32767] */
    int ea = 1 + (x0 >> 16);
    if (x1 == x0) {
        *gdg = p0 << 16;
        return ea;
    }
    uint32_t p1 = dist_exp2_f(x1) >> 2;
    int eb = 1 + (x1 >> 16);
    int e = ea > eb ? ea : eb;
    int32_t ma = (int32_t)(p0 >> (e - ea));
    int32_t mb = (int32_t)(p1 >> (e - eb));
    *gdg = ((uint32_t)(uint16_t)ma << 16) | (uint16_t)((mb - ma) >> 6);
    return e;
}

/* Per-block parameters passed in one pointer to each distortion model's leaf function. */
typedef struct DistArgs {
    const v2 *x;
    v2 *y;
    int32_t gin, o0, o1, xpk;
#if DIST_RAT_FULL
    int ctrl;
#endif
} DistArgs;

/* The drive P2 asks of the model (octaves, Q16): 0 .. the tweak's dB; the folder half of it (20 folds at 60 dB).
 * Uses c->p2b (0 .. 255) directly with one 16 x 16 multiply instead of 32 x 32 opz_mul_q31 (within 0.001 dB). */
static inline int32_t drive_of(const Ctx *c, int zone)
{
    uint32_t span = (uint32_t)(clampi(opz_tweak(OPZ_TWEAK_DRIVE), 12, 72) * DB_OCT);
    int32_t oct = (int32_t)(((uint32_t)c->p2b * ((span * 257u) >> 8)) >> 8);
    return zone == Z_FOLD ? oct >> 1 : oct;
}

static void distortion_start(State *s, const Ctx *c, int fresh)
{
    __typeof__(s->fx.ds) *d = &s->fx.ds;
    if (!fresh) return;                                      /* a restart: the same model, its estimates kept */
    d->zone = (uint8_t)(c->p1b >> 6);
    d->oct = drive_of(c, d->zone);
    d->agc = 0;
    d->odd = 0;
}

static __attribute__((noinline, cold)) void dist_zone_reset(__typeof__(((Fx *)0)->ds) *d, const Ctx *c, int zone)
{
    d->zone = (uint8_t)zone;
    d->m1[0] = d->m1[1] = d->m2[0] = d->m2[1] = 0;
    d->tone = d->lo = d->lh = d->ky = 0;
    d->dch = d->dcx = 0;
    opz_clear(d->hy, sizeof(d->hy));
    d->ex = d->ey = 0;
    d->agc = 0;
    d->n = 0;
    d->odd = 0;
    d->rk = 0;
    d->oct = drive_of(c, zone);
}

static __attribute__((noinline, cold)) uint32_t dist_gate_scale(uint32_t gdg, int32_t g0, int32_t g1)
{
    int32_t g = (int16_t)(gdg >> 16), dg = (int16_t)gdg;
    int32_t ga = (g * g0) >> 15, gb = ((g + (dg << 6)) * g1) >> 15;
    return ((uint32_t)(uint16_t)ga << 16) | (uint16_t)((gb - ga) >> 6);
}

#if DIST_RAT_FULL
static __attribute__((noinline, cold)) void dist_rat_rescale(__typeof__(((Fx *)0)->ds) *d, int dk)
{
    for (int ch = 0; ch < 2; ch++) {
        d->m1[ch] = dk > 0 ? d->m1[ch] >> dk : opz_shl_q31(d->m1[ch], -dk);
        d->m2[ch] = dk > 0 ? d->m2[ch] >> dk : opz_shl_q31(d->m2[ch], -dk);
    }
}
#endif

/* Overdrive (a Tube Screamer): the clean signal plus its part above 720 Hz times D - 1, soft clipped.
 * Outputs at half scale (>> 1) so dist_post_vec needs no per-sample halving before darkening/DC blocker.
 * 14-instruction Blackfin loop: single-state HPF (lp = h - hp) + dual-accumulator A1/A0 0.375*u - 0.125*u^3. */
static DIST_ALN void dist_over_run(__typeof__(((Fx *)0)->ds) *d, const DistArgs *a)
{
    uint32_t gl_m = dist_exp2_f(a->gin) >> 2;
    int gl_e = clampi((a->gin >> 16) - 1, -15, 15);          /* (1 + (gin >> 16)) - 2 folds clean >> 2 into shift */
    uint32_t q0 = (dist_exp2_f(a->o0) << (a->o0 >> 16)) - 65536u;
    uint32_t q1 = a->o1 == a->o0 ? q0 : (dist_exp2_f(a->o1) << (a->o1 >> 16)) - 65536u;
    uint32_t qm = q0 > q1 ? q0 : q1;
    int e = 0, ma = 0, mb = 0;
    if (qm >= 2) {
        int n = opz_norm32((int32_t)(qm >> 1));
        e = 16 - n;
        ma = (int32_t)(((q0 >> 1) << n) >> 16);
        mb = (int32_t)(((q1 >> 1) << n) >> 16);
    }
    int dg = (mb - ma) >> 6;
    e = clampi(e, -16, 13) + 2;                              /* +2 compensates for h at >> 2 instead of >> 1 */
    uint32_t lp = (uint32_t)d->m1[0];
#if defined(__bfin__)
    uint32_t gl_el = (gl_m << 16) | (uint16_t)gl_e;
    uint32_t kh_e = ((uint32_t)TS_HP << 16) | (uint16_t)e;
    uint32_t gw = (uint32_t)(uint16_t)ma << 16;
    uint32_t dg_c = ((uint32_t)(uint16_t)dg << 16) | 0x3000u; /* .H = dg, .L = 0.375 (Q15) */
    uint32_t t0, t1, h;
    const uint32_t *xp = (const uint32_t *)a->x;
    uint32_t *yp = (uint32_t *)a->y;
    int32_t n = BLOCK;
    __asm__ volatile(
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: %[t0] = [%[x]++];\n\t"
        "%[t0].H = %[t0].H * %[gl].H, %[t0].L = %[t0].L * %[gl].H (T);\n\t"
        "%[h] = ASHIFT %[t0] BY %[gl].L (V, S);\n\t"
        "%[t1] = %[h] -|- %[lp] (S);\n\t"
        "%[t1].H = %[t1].H * %[kh].H, %[t1].L = %[t1].L * %[kh].H;\n\t"
        "%[lp] = %[h] -|- %[t1] (S);\n\t"
        "%[t0].H = %[t1].H * %[g].H, %[t0].L = %[t1].L * %[g].H (T);\n\t"
        "%[t0] = ASHIFT %[t0] BY %[kh].L (V, S);\n\t"
        "%[t1].H = %[t0].H * %[t0].H, %[t1].L = %[t0].L * %[t0].L (T);\n\t"
        "%[t1] = %[t1] >>> 3 (V, S);\n\t"
        "A1 = %[t0].H * %[dg].L, A0 = %[t0].L * %[dg].L;\n\t"
        "%[t0].H = (A1 -= %[t1].H * %[t0].H), %[t0].L = (A0 -= %[t1].L * %[t0].L) (T);\n\t"
        "%[t0] = %[t0] +|+ %[h] (S);\n"
        "2: %[g].H = %[g].H + %[dg].H (S) || [%[y]++] = %[t0] || NOP;"
        : [t0] "=&d"(t0), [t1] "=&d"(t1), [h] "=&d"(h), [lp] "+d"(lp), [g] "+d"(gw), [x] "+b"(xp), [y] "+a"(yp)
        : [gl] "d"(gl_el), [kh] "d"(kh_e), [dg] "d"(dg_c), [n] "a"(n)
        : "A0", "A1", "LC1", "LT1", "LB1", "memory");
    d->m1[0] = (fract32)lp;
#else
    v2 glv = vsplat((int32_t)gl_m), k = vsplat(TS_HP), lpv = V(lp), gv = vsplat(ma), dgv = vsplat(dg);
    for (uint32_t i = 0; i < BLOCK; i++, gv = vadd(gv, dgv)) {
        v2 h = vshl(vmul(a->x[i], glv), gl_e);
        v2 hp = vmulr(vsub(h, lpv), k);
        lpv = vsub(h, hp);
        a->y[i] = vadd(dist_cubic(vshl(vmul(hp, gv), e), 0x3000, 3), h);
    }
    d->m1[0] = (fract32)W(lpv);
#endif
}

#if DIST_RAT_FULL
/* Distortion (a ProCo RAT, full 32-bit stereo LM308 + cubic diode knee in dist_post_rat_*): 19 insns/channel. */
static DIST_ALN void dist_rat_run(__typeof__(((Fx *)0)->ds) *d, const DistArgs *a)
{
    int32_t o0 = a->o0, o1 = a->o1;
    int k = (o0 > o1 ? o0 : o1) >> 16, dk = k - d->rk;
    if (__builtin_expect(d->n && dk, 0)) {
        if (a->ctrl && dk >= -1 && dk <= 1) k = d->rk;       /* a 1-bit rescale waits out a note's block */
        else dist_rat_rescale(d, dk);
    }
    d->rk = (int8_t)k;
    int32_t base = a->gin - ((k + 2) << 16);                 /* gl x 2^(o - k) / 4 = 2^(gin + o - k - 2) */
    uint32_t gdg;
    int e = clampi(dist_ramp_oct(base + o0, base + o1, &gdg), -15, 15);

    /* RAT filter coefficients at o1 (o1 >= 0 always). */
    int32_t oc = o1 > (15 << 15) - 1 ? (15 << 15) - 1 : o1;
    int32_t p = oc < 65536 ? oc << 2 : oc + (3 << 16);
    int32_t f = p & 32767;
    const uint16_t *r = &k_rat[(p >> 15) * 3];
    int32_t v[3];
    for (int j = 0; j < 3; j++) v[j] = ((int32_t)r[j] << 15) + ((int32_t)r[j + 3] - (int32_t)r[j]) * f;
    int shc = clampi(opz_norm32(v[2]) - 1, 0, 4);
    fract32 ab = (fract32)(((uint32_t)(v[0] >> 15) << 16) | (uint32_t)(v[1] >> 15));
    fract32 cc = (fract32)(((uint32_t)((v[2] << shc) >> 15) << 16) | (uint32_t)(4 - shc));

    int us = k + 2;
    const v2 *x = a->x;
    v2 *y = a->y;
#if defined(__bfin__)
    uint32_t gu0 = (gdg & 0xffff0000u) | (uint16_t)us;
    uint32_t ge = (gdg << 16) | (uint16_t)e;
    int32_t st = 4, n = BLOCK;
    for (int ch = 0; ch < 2; ch++) {
        const lane16 *u = (const lane16 *)x + ch;
        lane16 *vout = (lane16 *)y + ch;
        fract32 lp = d->m1[ch], sb = d->m2[ch], t0, t1;
        uint32_t gu = gu0;
        __asm__ volatile(
            "LSETUP (1f, 2f) LC1 = %[n];\n"
            "1: A1 = %[ab].H * %[sb].L (M), A0 = %[ab].H * %[sb].H || %[t0] = W[%[u] ++ %[st]] (X) || NOP;\n\t"
            "A1 = A1 >>> 15;\n\t"
            "%[t1] = (A0 += A1);\n\t"
            "%[lp] = %[lp] + %[t1] (S);\n\t"
            "%[t0] = %[t0].L * %[gu].H;\n\t"
            "%[t0] = ASHIFT %[t0] BY %[ge].L (S);\n\t"
            "%[t0] = %[t0] - %[lp] (S);\n\t"
            "A1 = %[ab].L * %[sb].L (M), A0 = %[ab].L * %[sb].H;\n\t"
            "A1 = A1 >>> 15;\n\t"
            "%[t1] = (A0 += A1);\n\t"
            "%[t0] = %[t0] - %[t1] (S);\n\t"
            "A1 = %[cc].H * %[t0].L (M), A0 = %[cc].H * %[t0].H;\n\t"
            "A1 = A1 >>> 15;\n\t"
            "%[t1] = (A0 += A1);\n\t"
            "%[t1] = ASHIFT %[t1] BY %[cc].L (S);\n\t"
            "%[sb] = %[sb] + %[t1] (S);\n\t"
            "%[t0] = %[lp] + %[sb] (S);\n\t"
            "%[t0] = ASHIFT %[t0] BY %[gu].L (S);\n"
            "2: %[gu].H = %[gu].H + %[ge].H (S) || W[%[v] ++ %[st]] = %[t0].H || NOP;"
            : [t0] "=&d"(t0), [t1] "=&d"(t1), [lp] "+d"(lp), [sb] "+d"(sb), [gu] "+d"(gu), [u] "+a"(u), [v] "+a"(vout)
            : [ab] "d"(ab), [cc] "d"(cc), [ge] "d"(ge), [st] "a"(st), [n] "a"(n)
            : "A0", "A1", "LC1", "LT1", "LB1", "memory");
        d->m1[ch] = lp;
        d->m2[ch] = sb;
    }
#else
    int32_t g = (int16_t)(gdg >> 16), dg = (int16_t)gdg;
    int cs = 4 - shc;
    for (int ch = 0; ch < 2; ch++) {
        const lane16 *u = (const lane16 *)x + ch;
        lane16 *vout = (lane16 *)y + ch;
        fract32 lp = d->m1[ch], sb = d->m2[ch];
        v2 gvc = vsplat(g), dgvc = vsplat(dg);
        for (uint32_t i = 0; i < BLOCK; i++, u += 2, vout += 2, gvc = vadd(gvc, dgvc)) {
            fract32 aa = shl_s(opz_mul16(*u, vl(gvc)), e);
            lp = opz_add_q31(lp, mul_coef(ab, sb));
            fract32 hp = opz_sub_q31(opz_sub_q31(aa, lp), mul_lo(ab, sb));
            sb = opz_add_q31(sb, opz_shl_q31(mul_coef(cc, hp), cs));
            *vout = (int16_t)(opz_shl_q31(opz_add_q31(lp, sb), us) >> 16);
        }
        d->m1[ch] = lp;
        d->m2[ch] = sb;
    }
#endif
}
#else
/* RAT filter coefficients at o1 (cached in d->m1[1]=ab, d->m2[1]=cc; only called on first block or when P2 moves). */
static DIST_ALN void dist_rat_coefs(__typeof__(((Fx *)0)->ds) *d, int32_t o1)
{
    int32_t oc = o1 > (15 << 15) - 1 ? (15 << 15) - 1 : o1;
    int32_t p = oc < 65536 ? oc << 2 : oc + (3 << 16);
    int32_t f = p & 32767;
    const uint16_t *r = &k_rat[(p >> 15) * 3];
    int32_t v0 = ((int32_t)r[0] << 15) + ((int32_t)r[3] - (int32_t)r[0]) * f;
    int32_t v1 = ((int32_t)r[1] << 15) + ((int32_t)r[4] - (int32_t)r[1]) * f;
    int32_t v2c = ((int32_t)r[2] << 15) + ((int32_t)r[5] - (int32_t)r[2]) * f;
    int shc = opz_norm32(v2c) - 1;                           /* v2c in [486<<15, 28739<<15] -> norm32 in [1, 6] */
    if (shc > 4) shc = 4;
    d->m1[1] = (fract32)(((uint32_t)(v0 >> 15) << 16) | (uint32_t)(v1 >> 15));
    d->m2[1] = (fract32)(((uint32_t)((v2c << shc) >> 15) << 16) | (uint32_t)(4 - shc));
}

/* Distortion (a ProCo RAT, default 2x16 vector stereo LM308 SVF, 14 insns/sample for both channels):
 * Splits total gain into pre-SVF shift (tracked dynamically from c->xpk so quiet tails down to -60 dBFS keep full
 * 11-12 bit SVF precision with zero quantization grit, guarded by state headroom so ringouts never clip) and
 * post-SVF saturating shift; outputs at half scale (>> 1) to share dist_post_open/dist_post_dark (no diode knee). */
static DIST_ALN void dist_rat_run(__typeof__(((Fx *)0)->ds) *d, const DistArgs *a)
{
    int32_t o0 = a->o0, o1 = a->o1;
    uint32_t gdg;
    int tot_sh;
    if (__builtin_expect(o1 != o0, 0)) {
        tot_sh = dist_ramp_oct(a->gin + o0, a->gin + o1, &gdg);
        dist_rat_coefs(d, o1);
    } else {
        int32_t x0 = a->gin + o0;
        gdg = (dist_exp2_f(x0) >> 2) << 16;
        tot_sh = 1 + (x0 >> 16);
        if (__builtin_expect(!d->m1[1], 0)) dist_rat_coefs(d, o1);
    }
    int cs = (int)((uint32_t)d->m2[1] & 0xffffu);

    v2 lp = V((uint32_t)d->m1[0]), sb = V((uint32_t)d->m2[0]);
    int pre = opz_norm32((a->xpk | 1) << 16) - (4 + ((cs + 1) >> 2));
    int lo = tot_sh - ((o1 >> 16) + 2);                      /* match 32-bit LM308 slew ceiling on loud inputs */
    if (pre < lo) pre = lo;
    if (pre > tot_sh) pre = tot_sh;
    int rk = d->rk;
    uint32_t st = W(vmax(vabs(lp), vabs(sb)));
    if (st) {
        int max_dk = opz_norm32((int32_t)(st | (st << 16))) - 2;
        if (max_dk < 0) max_dk = 0;
        int dk = pre - rk;
        if (dk > max_dk) {
            dk = max_dk;
            pre = rk + dk;
        }
        lp = vshl(lp, dk);
        sb = vshl(sb, dk);
    }
    d->rk = (int8_t)pre;
    int post = tot_sh - pre;
    if (post > 15) post = 15;

#if defined(__bfin__)
    uint32_t lpw = W(lp), sbw = W(sb);
    uint32_t gp = (gdg & 0xffff0000u) | (uint16_t)pre;
    uint32_t dp = (gdg << 16) | (uint16_t)post;
    uint32_t t0, t1, ab, cc;
    const fract32 *m1p = &d->m1[1], *m2p = &d->m2[1];
    const uint32_t *xp = (const uint32_t *)a->x;
    uint32_t *yp = (uint32_t *)a->y;
    int32_t n = BLOCK;
    __asm__ volatile(
        "%[ab] = [%[m1p]];\n\t"
        "%[cc] = [%[m2p]];\n\t"
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: %[t0].H = %[sb].H * %[ab].H, %[t0].L = %[sb].L * %[ab].H || %[t1] = [%[x]++] || NOP;\n\t"
        "%[lp] = %[lp] +|+ %[t0] (S);\n\t"
        "%[t1] = ASHIFT %[t1] BY %[gp].L (V, S);\n\t"
        "%[t1].H = %[t1].H * %[gp].H, %[t1].L = %[t1].L * %[gp].H (T);\n\t"
        "%[t1] = %[t1] -|- %[lp] (S);\n\t"
        "%[t0].H = %[sb].H * %[ab].L, %[t0].L = %[sb].L * %[ab].L;\n\t"
        "%[t1] = %[t1] -|- %[t0] (S);\n\t"
        "%[t0].H = %[t1].H * %[cc].H, %[t0].L = %[t1].L * %[cc].H;\n\t"
        "%[t0] = ASHIFT %[t0] BY %[cc].L (V, S);\n\t"
        "%[sb] = %[sb] +|+ %[t0] (S);\n\t"
        "%[t0] = %[lp] +|+ %[sb] (S);\n\t"
        "%[t0] = ASHIFT %[t0] BY %[dp].L (V, S);\n\t"
        "%[t0] = %[t0] >>> 1 (V, S);\n"
        "2: %[gp].H = %[gp].H + %[dp].H (S) || [%[y]++] = %[t0] || NOP;"
        : [t0] "=&d"(t0), [t1] "=&d"(t1), [ab] "=&d"(ab), [cc] "=&d"(cc),
          [lp] "+d"(lpw), [sb] "+d"(sbw), [gp] "+d"(gp), [x] "+b"(xp), [y] "+a"(yp)
        : [m1p] "a"(m1p), [m2p] "a"(m2p), [dp] "d"(dp), [n] "a"(n)
        : "LC1", "LT1", "LB1", "memory");
    d->m1[0] = (fract32)lpw;
    d->m2[0] = (fract32)sbw;
#else
    uint32_t ab = (uint32_t)d->m1[1], cc = (uint32_t)d->m2[1];
    v2 g = vsplat((int16_t)(gdg >> 16)), dg = vsplat((int16_t)gdg);
    v2 ka = vsplat((int16_t)(ab >> 16)), kb = vsplat((int16_t)ab), kc = vsplat((int16_t)(cc >> 16));
    for (uint32_t i = 0; i < BLOCK; i++, g = vadd(g, dg)) {
        v2 aa = vmul(vshl(a->x[i], pre), g);
        lp = vadd(lp, vmulr(sb, ka));
        v2 hp = vsub(vsub(aa, lp), vmulr(sb, kb));
        sb = vadd(sb, vshl(vmulr(hp, kc), cs));
        a->y[i] = vhalf(vshl(vadd(lp, sb), post));
    }
    d->m1[0] = (fract32)W(lp);
    d->m2[0] = (fract32)W(sb);
#endif
}
#endif

/* Fuzz (a Big Muff): two stages of sqrt(D), a soft clip then a hard one, then its tone stack at noon.
 * Computes stage 2 ramp directly from dist_exp2_f (no dist_ramp_oct call); outputs at half scale (>> 2).
 * 17-instruction Blackfin loop: dual-accumulator A1/A0 0.75*u - 0.25*u^3 + dual-accumulator 1-pole tone stack,
 * using 0-cycle parallel loads from k_fc (rodata) and stack slot for dgs so _dist_fuzz_run fits in 9 cache lines. */
static DIST_ALN void dist_fuzz_run(__typeof__(((Fx *)0)->ds) *d, const DistArgs *a)
{
    int32_t o0 = a->o0, o1 = a->o1;
    uint32_t p0 = dist_exp2_f(o0 >> 1) >> 2;
    int e2 = o0 >> 17;                                       /* biased by -1 (actual e2 = e2 + 1) */
    int32_t g2 = (int32_t)p0, dg2 = 0;
    if (o1 != o0) {
        uint32_t p1 = dist_exp2_f(o1 >> 1) >> 2;
        int eb = o1 >> 17, e = e2 > eb ? e2 : eb;
        g2 = (int32_t)(p0 >> (e - e2));
        dg2 = ((int32_t)(p1 >> (e - eb)) - g2) >> 6;
        e2 = e;
    }
    int32_t gl_m = (int32_t)(dist_exp2_f(a->gin) >> 2);
    int e1 = 2 + (a->gin >> 16) + e2;
    int32_t g1 = (g2 * gl_m) >> 15, dg1 = (dg2 * gl_m) >> 15;
    if (!(g1 & 16384)) {
        g1 <<= 1;
        dg1 <<= 1;
        e1--;
    }
    if (e1 > 15) e1 = 15;                                    /* gin >= 0.5 and e2 >= 0 so e1 >= 1 always */
#if defined(__bfin__)
    static const uint32_t k_fc[2] = { 0x6000u, ((uint32_t)(32768u - BM_HI) << 16) | (uint16_t)(32768u - BM_LO) };
    uint32_t lo = d->lo, lh = d->lh;
    uint32_t ge1 = ((uint32_t)(uint16_t)g1 << 16) | (uint16_t)e1;
    uint32_t ge2 = ((uint32_t)(uint16_t)(g2 - dg2) << 16) | (uint32_t)(e2 + 2);
    uint32_t dgs = ((uint32_t)(uint16_t)dg1 << 16) | (uint16_t)dg2;
    uint32_t dgs_s = dgs;
    uint32_t ks = ((uint32_t)BM_HI << 16) | (uint16_t)BM_LO;
    const uint32_t *pc = k_fc, *pd = &dgs_s;
    uint32_t t0, t1;
    const uint32_t *xp = (const uint32_t *)a->x;
    uint32_t *yp = (uint32_t *)a->y;
    int32_t n = BLOCK;
    __asm__ volatile(
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: %[ge2].H = %[ge2].H + %[dgs].L (NS) || %[t1] = [%[x]++] || NOP;\n\t"
        "%[t1] = ASHIFT %[t1] BY %[ge1].L (V, S);\n\t"
        "%[t1].H = %[t1].H * %[ge1].H, %[t1].L = %[t1].L * %[ge1].H (T);\n\t"
        "%[t0].H = %[t1].H * %[t1].H, %[t0].L = %[t1].L * %[t1].L (T) || %[dgs] = [%[pc]] || NOP;\n\t"
        "%[t0] = %[t0] >>> 2 (V, S);\n\t"
        "A1 = %[t1].H * %[dgs].L, A0 = %[t1].L * %[dgs].L;\n\t"
        "%[t0].H = (A1 -= %[t0].H * %[t1].H), %[t0].L = (A0 -= %[t0].L * %[t1].L) (T);\n\t"
        "%[t0].H = %[t0].H * %[ge2].H, %[t0].L = %[t0].L * %[ge2].H (T);\n\t"
        "%[t0] = ASHIFT %[t0] BY %[ge2].L (V, S);\n\t"
        "%[t0] = %[t0] >>> 2 (V, S) || %[dgs] = [%[pc] + 4] || NOP;\n\t"
        "A1 = %[t0].H * %[ks].L, A0 = %[t0].L * %[ks].L;\n\t"
        "%[lo].H = (A1 += %[lo].H * %[dgs].L), %[lo].L = (A0 += %[lo].L * %[dgs].L);\n\t"
        "A1 = %[t0].H * %[ks].H, A0 = %[t0].L * %[ks].H;\n\t"
        "%[lh].H = (A1 += %[lh].H * %[dgs].H), %[lh].L = (A0 += %[lh].L * %[dgs].H);\n\t"
        "%[t0] = %[t0] -|- %[lh] (S) || %[dgs] = [%[pd]] || NOP;\n\t"
        "%[t0] = %[t0] +|+ %[lo] (S);\n"
        "2: %[ge1].H = %[ge1].H + %[dgs].H (S) || [%[y]++] = %[t0] || NOP;"
        : [t0] "=&d"(t0), [t1] "=&d"(t1), [lo] "+d"(lo), [lh] "+d"(lh), [ge1] "+d"(ge1), [ge2] "+d"(ge2),
          [dgs] "+d"(dgs), [x] "+b"(xp), [y] "+a"(yp)
        : [ks] "d"(ks), [pc] "a"(pc), [pd] "a"(pd), [n] "a"(n)
        : "A0", "A1", "LC1", "LT1", "LB1", "memory");
    d->lo = lo;
    d->lh = lh;
#else
    v2 lo = V(d->lo), lh = V(d->lh);
    v2 gv = vsplat(g1), dgv = vsplat(dg1), gv2 = vsplat(g2), dgv2 = vsplat(dg2);
    for (uint32_t i = 0; i < BLOCK; i++, gv = vadd(gv, dgv), gv2 = vadd(gv2, dgv2)) {
        v2 o = vshl(vshl(vmul(dist_cubic(vmul(vshl(a->x[i], e1), gv), 0x6000, 2), gv2), e2 + 2), -2);
        lo = dist_lp(o, lo, BM_LO);
        lh = dist_lp(o, lh, BM_HI);
        a->y[i] = vadd(vsub(o, lh), lo);
    }
    d->lo = W(lo);
    d->lh = W(lh);
#endif
}

/* The wavefolder: sin(pi/2 x G), G = 2^(gin + o - 1) (Q16, stepping by dG) unclipped: the phase wraps, it folds on.
 * Outputs at half scale (>> 1) so dist_post_vec needs no per-sample halving before darkening/DC blocker. */
static DIST_ALN void dist_fold_run(__typeof__(((Fx *)0)->ds) *d, const DistArgs *a)
{
    (void)d;
    int32_t x0 = a->gin + a->o0 - 65536, x1 = a->gin + a->o1 - 65536;
    int32_t i0 = x0 >> 16;
    uint32_t p0 = dist_exp2_f(x0);
    uint32_t G = i0 >= 15 ? 0xffffffffu : i0 >= 0 ? p0 << i0 : p0 >> -i0;
    uint32_t G1 = G;
    if (x1 != x0) {
        int32_t i1 = x1 >> 16;
        uint32_t p1 = dist_exp2_f(x1);
        G1 = i1 >= 15 ? 0xffffffffu : i1 >= 0 ? p1 << i1 : p1 >> -i1;
    }
    int32_t dG = ((int32_t)G1 - (int32_t)G) >> 6;
    const fract32 *sine = s_cb->g_sine;
#if defined(__bfin__)
    const uint16_t *shi = (const uint16_t *)sine + 1;        /* high halfword of each Q31 sine entry */
    const uint32_t *xp = (const uint32_t *)a->x;
    uint32_t *yp = (uint32_t *)a->y;
    int32_t n = BLOCK;
    uint32_t Gm = G - (uint32_t)dG, t0, t1, t2;
    const void *p0r, *p1r;
    __asm__ volatile(
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: %[G] = %[G] + %[dG] (NS) || %[t2] = [%[x]++] || NOP;\n\t"
        "%[t1] = %[t2].L (X);\n\t"
        "%[t0] = %[t2] >>> 16;\n\t"
        "%[t0] *= %[G];\n\t"
        "%[t1] *= %[G];\n\t"
        "%[t0] >>= 19;\n\t"
        "%[t1] >>= 19;\n\t"
        "%[p0] = %[t0];\n\t"
        "%[p1] = %[t1];\n\t"
        "%[p0] = %[shi] + (%[p0] << 2);\n\t"
        "%[p1] = %[shi] + (%[p1] << 2);\n\t"
        "%[t0].H = W[%[p0]];\n\t"
        "%[t0].L = W[%[p1]];\n\t"
        "%[t0] = %[t0] >>> 1 (V, S);\n"
        "2: [%[y]++] = %[t0];"
        : [t0] "=&d"(t0), [t1] "=&d"(t1), [t2] "=&d"(t2), [p0] "=&a"(p0r), [p1] "=&a"(p1r),
          [G] "+d"(Gm), [x] "+b"(xp), [y] "+a"(yp)
        : [shi] "a"(shi), [dG] "d"(dG), [n] "a"(n)
        : "LC1", "LT1", "LB1", "memory");
#else
    for (uint32_t i = 0; i < BLOCK; i++, G += (uint32_t)dG) {
        uint32_t pl = (uint32_t)vl(a->x[i]) * G, pr = (uint32_t)vr(a->x[i]) * G;
        a->y[i] = vhalf(vpair(sine[pl >> 19] >> 16, sine[pr >> 19] >> 16));
    }
#endif
}

/* Fused post-model passes split by open (kt == Q15) vs darkened (kt < Q15) so each packs into 3-4 cache lines
 * with zero skipped loop body. Input y for vec models is already at half scale (>> 1). */
static DIST_ALN void dist_post_open(__typeof__(((Fx *)0)->ds) *d, v2 *y, uint32_t gdg, uint32_t kt_sh)
{
#if defined(__bfin__)
    uint32_t dc = d->dch, gw = gdg;
    uint32_t r_sh = ((uint32_t)DC_R << 16) | (uint16_t)kt_sh;
    uint32_t t0, t1;
    const uint32_t *yi = (const uint32_t *)y;
    uint32_t *yo = (uint32_t *)y;
    int32_t n = BLOCK;
    __asm__ volatile(
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: %[t0] = [%[yi]++];\n\t"
        "%[t1] = %[t0] -|- %[dc] (S);\n\t"
        "%[t1].H = %[t1].H * %[rs].H, %[t1].L = %[t1].L * %[rs].H;\n\t"
        "%[dc] = %[t0] -|- %[t1] (S);\n\t"
        "%[t0].H = %[t1].H * %[g].H, %[t0].L = %[t1].L * %[g].H (T);\n\t"
        "%[t0] = ASHIFT %[t0] BY %[rs].L (V, S);\n"
        "2: %[g].H = %[g].H + %[dg].L (S) || [%[yo]++] = %[t0] || NOP;"
        : [t0] "=&d"(t0), [t1] "=&d"(t1), [dc] "+d"(dc), [g] "+d"(gw), [yi] "+b"(yi), [yo] "+a"(yo)
        : [rs] "d"(r_sh), [dg] "d"(gdg), [n] "a"(n)
        : "LC1", "LT1", "LB1", "memory");
    d->dch = dc;
#else
    int sh = (int16_t)kt_sh;
    v2 g = vsplat((int16_t)(gdg >> 16)), dg = vsplat((int16_t)gdg), dc = V(d->dch), r = vsplat(DC_R);
    for (uint32_t i = 0; i < BLOCK; i++, g = vadd(g, dg)) {
        v2 xh = y[i], h = vmulr(vsub(xh, dc), r);
        dc = vsub(xh, h);
        y[i] = vshl(vmul(h, g), sh);
    }
    d->dch = W(dc);
#endif
}

static DIST_ALN void dist_post_dark(__typeof__(((Fx *)0)->ds) *d, v2 *y, uint32_t gdg, uint32_t kt_sh)
{
    uint32_t kt = kt_sh >> 16;
#if defined(__bfin__)
    uint32_t dc = d->dch, lp = d->tone;
    uint32_t gw = (gdg & 0xffff0000u) | (uint16_t)(32768u - kt); /* .H = g, .L = 1 - kt (Q15) */
    uint32_t r_sh = ((uint32_t)DC_R << 16) | (uint16_t)kt_sh;
    uint32_t kt_dg = (kt_sh & 0xffff0000u) | (uint16_t)gdg;
    uint32_t t0, t1;
    const uint32_t *yi = (const uint32_t *)y;
    uint32_t *yo = (uint32_t *)y;
    int32_t n = BLOCK;
    __asm__ volatile(
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: %[t0] = [%[yi]++];\n\t"
        "A1 = %[t0].H * %[kd].H, A0 = %[t0].L * %[kd].H;\n\t"
        "%[lp].H = (A1 += %[lp].H * %[g].L), %[lp].L = (A0 += %[lp].L * %[g].L);\n\t"
        "%[t1] = %[lp] -|- %[dc] (S);\n\t"
        "%[t1].H = %[t1].H * %[rs].H, %[t1].L = %[t1].L * %[rs].H;\n\t"
        "%[dc] = %[lp] -|- %[t1] (S);\n\t"
        "%[t0].H = %[t1].H * %[g].H, %[t0].L = %[t1].L * %[g].H (T);\n\t"
        "%[t0] = ASHIFT %[t0] BY %[rs].L (V, S);\n"
        "2: %[g].H = %[g].H + %[kd].L (S) || [%[yo]++] = %[t0] || NOP;"
        : [t0] "=&d"(t0), [t1] "=&d"(t1), [dc] "+d"(dc), [g] "+d"(gw), [lp] "+d"(lp),
          [yi] "+b"(yi), [yo] "+a"(yo)
        : [rs] "d"(r_sh), [kd] "d"(kt_dg), [n] "a"(n)
        : "A0", "A1", "LC1", "LT1", "LB1", "memory");
    d->tone = lp;
    d->dch = dc;
#else
    int sh = (int16_t)kt_sh;
    v2 g = vsplat((int16_t)(gdg >> 16)), dg = vsplat((int16_t)gdg);
    v2 dc = V(d->dch), r = vsplat(DC_R), lp = V(d->tone);
    for (uint32_t i = 0; i < BLOCK; i++, g = vadd(g, dg)) {
        lp = dist_lp(y[i], lp, (int32_t)kt);
        v2 h = vmulr(vsub(lp, dc), r);
        dc = vsub(lp, h);
        y[i] = vshl(vmul(h, g), sh);
    }
    d->tone = W(lp);
    d->dch = W(dc);
#endif
}

#if DIST_RAT_FULL
/* Fused post-model passes for RAT (split open vs dark): dual-accumulator A1/A0 diode knee (0.625*o - 0.125*o^3)
 * + darkening + single-state DC blocker + gain ramp. */
static DIST_ALN void dist_post_rat_open(__typeof__(((Fx *)0)->ds) *d, v2 *y, uint32_t gdg, uint32_t kt_sh)
{
#if defined(__bfin__)
    uint32_t dc = d->dch, gw = (gdg & 0xffff0000u) | 0x5000u; /* .H = g, .L = 0.625 (Q15) */
    uint32_t r_sh = ((uint32_t)DC_R << 16) | (uint16_t)kt_sh;
    uint32_t t0, t1;
    const uint32_t *yi = (const uint32_t *)y;
    uint32_t *yo = (uint32_t *)y;
    int32_t n = BLOCK;
    __asm__ volatile(
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: %[t0] = [%[yi]++];\n\t"
        "%[t1].H = %[t0].H * %[t0].H, %[t1].L = %[t0].L * %[t0].L (T);\n\t"
        "%[t1] = %[t1] >>> 3 (V, S);\n\t"
        "A1 = %[t0].H * %[g].L, A0 = %[t0].L * %[g].L;\n\t"
        "%[t0].H = (A1 -= %[t1].H * %[t0].H), %[t0].L = (A0 -= %[t1].L * %[t0].L) (T);\n\t"
        "%[t1] = %[t0] -|- %[dc] (S);\n\t"
        "%[t1].H = %[t1].H * %[rs].H, %[t1].L = %[t1].L * %[rs].H;\n\t"
        "%[dc] = %[t0] -|- %[t1] (S);\n\t"
        "%[t0].H = %[t1].H * %[g].H, %[t0].L = %[t1].L * %[g].H (T);\n\t"
        "%[t0] = ASHIFT %[t0] BY %[rs].L (V, S);\n"
        "2: %[g].H = %[g].H + %[dg].L (S) || [%[yo]++] = %[t0] || NOP;"
        : [t0] "=&d"(t0), [t1] "=&d"(t1), [dc] "+d"(dc), [g] "+d"(gw), [yi] "+b"(yi), [yo] "+a"(yo)
        : [rs] "d"(r_sh), [dg] "d"(gdg), [n] "a"(n)
        : "A0", "A1", "LC1", "LT1", "LB1", "memory");
    d->dch = dc;
#else
    int sh = (int16_t)kt_sh;
    v2 g = vsplat((int16_t)(gdg >> 16)), dg = vsplat((int16_t)gdg), dc = V(d->dch), r = vsplat(DC_R);
    for (uint32_t i = 0; i < BLOCK; i++, g = vadd(g, dg)) {
        v2 xh = dist_cubic(y[i], 0x5000, 3);
        v2 h = vmulr(vsub(xh, dc), r);
        dc = vsub(xh, h);
        y[i] = vshl(vmul(h, g), sh);
    }
    d->dch = W(dc);
#endif
}

static DIST_ALN void dist_post_rat_dark(__typeof__(((Fx *)0)->ds) *d, v2 *y, uint32_t gdg, uint32_t kt_sh)
{
    uint32_t kt = kt_sh >> 16;
#if defined(__bfin__)
    uint32_t dc = d->dch, lp = d->tone, omk = 32768u - kt;
    uint32_t gw = (gdg & 0xffff0000u) | 0x5000u;             /* .H = g, .L = 0.625 (Q15) */
    uint32_t r_sh = ((uint32_t)DC_R << 16) | (uint16_t)kt_sh;
    uint32_t kt_dg = (kt_sh & 0xffff0000u) | (uint16_t)gdg;
    uint32_t t0, t1;
    const uint32_t *yi = (const uint32_t *)y;
    uint32_t *yo = (uint32_t *)y;
    int32_t n = BLOCK;
    __asm__ volatile(
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: %[t0] = [%[yi]++];\n\t"
        "%[t1].H = %[t0].H * %[t0].H, %[t1].L = %[t0].L * %[t0].L (T);\n\t"
        "%[t1] = %[t1] >>> 3 (V, S);\n\t"
        "A1 = %[t0].H * %[g].L, A0 = %[t0].L * %[g].L;\n\t"
        "%[t0].H = (A1 -= %[t1].H * %[t0].H), %[t0].L = (A0 -= %[t1].L * %[t0].L) (T);\n\t"
        "A1 = %[t0].H * %[kd].H, A0 = %[t0].L * %[kd].H;\n\t"
        "%[lp].H = (A1 += %[lp].H * %[omk].L), %[lp].L = (A0 += %[lp].L * %[omk].L);\n\t"
        "%[t1] = %[lp] -|- %[dc] (S);\n\t"
        "%[t1].H = %[t1].H * %[rs].H, %[t1].L = %[t1].L * %[rs].H;\n\t"
        "%[dc] = %[lp] -|- %[t1] (S);\n\t"
        "%[t0].H = %[t1].H * %[g].H, %[t0].L = %[t1].L * %[g].H (T);\n\t"
        "%[t0] = ASHIFT %[t0] BY %[rs].L (V, S);\n"
        "2: %[g].H = %[g].H + %[kd].L (S) || [%[yo]++] = %[t0] || NOP;"
        : [t0] "=&d"(t0), [t1] "=&d"(t1), [dc] "+d"(dc), [g] "+d"(gw), [lp] "+d"(lp),
          [yi] "+b"(yi), [yo] "+a"(yo)
        : [rs] "d"(r_sh), [kd] "d"(kt_dg), [omk] "d"(omk), [n] "a"(n)
        : "A0", "A1", "LC1", "LT1", "LB1", "memory");
    d->tone = lp;
    d->dch = dc;
#else
    int sh = (int16_t)kt_sh;
    v2 g = vsplat((int16_t)(gdg >> 16)), dg = vsplat((int16_t)gdg);
    v2 dc = V(d->dch), r = vsplat(DC_R), lp = V(d->tone);
    for (uint32_t i = 0; i < BLOCK; i++, g = vadd(g, dg)) {
        v2 xh = dist_cubic(y[i], 0x5000, 3);
        lp = dist_lp(xh, lp, (int32_t)kt);
        v2 h = vmulr(vsub(lp, dc), r);
        dc = vsub(lp, h);
        y[i] = vshl(vmul(h, g), sh);
    }
    d->tone = W(lp);
    d->dch = W(dc);
#endif
}
#endif

/* Open-loop AGC update + output gain ramp for ph == 3 (only when a fresh ey was measured):
 * direct log2(ex / ey) / 2 target matching the original AGC, ramping a0 -> a1 in one helper. */
static DIST_ALN int dist_ph3_out(__typeof__(((Fx *)0)->ds) *d, int32_t nlvl, uint32_t *gdg)
{
    int32_t a0 = d->agc;
    int32_t a1 = clampi((log2_q16((uint32_t)d->ex | 2) - log2_q16((uint32_t)d->ey | 2)) >> 1, AGC_MIN, AGC_MAX);
    d->agc = a1;
    int32_t x0 = a0 + nlvl, x1 = a1 + nlvl;
    uint32_t p0 = dist_exp2_f(x0) >> 2, p1 = dist_exp2_f(x1) >> 2;
    int ea = x0 >> 16, eb = x1 >> 16, e = ea > eb ? ea : eb;
    int32_t ma = (int32_t)(p0 >> (e - ea)), mb = (int32_t)(p1 >> (e - eb));
    *gdg = ((uint32_t)(uint16_t)ma << 16) | (uint16_t)((mb - ma) >> 6);
    int sh = e + 2;
    return sh < -15 ? -15 : sh;                              /* AGC_MAX + NORM_OCT <= +2.5 oct -> sh <= 4 always */
}

/* Exact 16-sample BS.1770 K-weighted energy (every 4th frame at fs/4 = 11025 Hz, 2-pole 38 Hz HP stepped every
 * 16th frame at fs/16 = 2756 Hz with KW_HP_Q15 = 2823, then +4 dB 1.5 kHz shelf KW_LP/KW_GAIN, dual A1/A0 MACs).
 * sh is a compile-time constant (-2 for full-scale signals, 0 when y is already scaled >> 2 on dry calibration). */
static inline __attribute__((always_inline)) int32_t dist_weigh_in(const v2 *src, fract32 *hp, int sh)
{
    uint32_t h0 = (uint32_t)hp[0], kv = (uint32_t)hp[1], h1 = (uint32_t)hp[2];
    int32_t se;
#if defined(__bfin__)
    const uint32_t *ap = (const uint32_t *)src;
    uint32_t khv = (uint32_t)KW_HP_Q15 << 16;
    uint32_t ks = ((uint32_t)KW_GAIN << 16) | (uint16_t)KW_LP;
    int32_t st = 16, n4 = 4;
    uint32_t t0, t1, hv;
    if (sh == -2) {
        __asm__ volatile(
            "A1 = A0 = 0;\n\t"
            "LSETUP (1f, 4f) LC0 = %[n4];\n"
            "1: %[t1] = [%[a]];\n\t"
            "%[t1] = %[t1] >>> 2 (V, S);\n\t"
            "%[t0] = %[t1] -|- %[h0] (S);\n\t"
            "%[t1].H = %[t0].H * %[kh].H, %[t1].L = %[t0].L * %[kh].H;\n\t"
            "%[h0] = %[h0] +|+ %[t1] (S);\n\t"
            "%[t0] = %[t0] -|- %[h1] (S);\n\t"
            "%[t0].H = %[t0].H * %[kh].H, %[t0].L = %[t0].L * %[kh].H;\n\t"
            "%[h1] = %[h1] +|+ %[t0] (S);\n\t"
            "%[hv] = %[h0] +|+ %[h1] (S);\n\t"
            "LSETUP (2f, 3f) LC1 = %[n4];\n"
            "2: %[t1] = [%[a] ++ %[st]];\n\t"
            "%[t1] = %[t1] >>> 2 (V, S);\n\t"
            "%[t1] = %[t1] -|- %[hv] (S);\n\t"
            "%[t0] = %[t1] -|- %[kv] (S);\n\t"
            "%[t0].H = %[t0].H * %[ks].L, %[t0].L = %[t0].L * %[ks].L (T);\n\t"
            "%[kv] = %[kv] +|+ %[t0] (S);\n\t"
            "%[t0] = %[t1] -|- %[kv] (S);\n\t"
            "%[t0].H = %[t0].H * %[ks].H, %[t0].L = %[t0].L * %[ks].H (T);\n\t"
            "%[t1] = %[t1] +|+ %[t0] (S);\n"
            "3: A1 += %[t1].H * %[t1].H, A0 += %[t1].L * %[t1].L;\n"
            "4: NOP;\n\t"
            "A0 = A0 >>> 4;\n\t"
            "A1 = A1 >>> 4;\n\t"
            "%[hv] = (A0 += A1);"
            : [t0] "=&d"(t0), [t1] "=&d"(t1), [hv] "=&d"(hv), [h0] "+d"(h0), [h1] "+d"(h1), [kv] "+d"(kv),
              [a] "+a"(ap)
            : [kh] "d"(khv), [ks] "d"(ks), [st] "a"(st), [n4] "a"(n4)
            : "A0", "A1", "LC0", "LT0", "LB0", "LC1", "LT1", "LB1", "memory");
    } else {
        __asm__ volatile(
            "A1 = A0 = 0;\n\t"
            "LSETUP (1f, 4f) LC0 = %[n4];\n"
            "1: %[t1] = [%[a]];\n\t"
            "%[t0] = %[t1] -|- %[h0] (S);\n\t"
            "%[t1].H = %[t0].H * %[kh].H, %[t1].L = %[t0].L * %[kh].H;\n\t"
            "%[h0] = %[h0] +|+ %[t1] (S);\n\t"
            "%[t0] = %[t0] -|- %[h1] (S);\n\t"
            "%[t0].H = %[t0].H * %[kh].H, %[t0].L = %[t0].L * %[kh].H;\n\t"
            "%[h1] = %[h1] +|+ %[t0] (S);\n\t"
            "%[hv] = %[h0] +|+ %[h1] (S);\n\t"
            "LSETUP (2f, 3f) LC1 = %[n4];\n"
            "2: %[t1] = [%[a] ++ %[st]];\n\t"
            "%[t1] = %[t1] -|- %[hv] (S);\n\t"
            "%[t0] = %[t1] -|- %[kv] (S);\n\t"
            "%[t0].H = %[t0].H * %[ks].L, %[t0].L = %[t0].L * %[ks].L (T);\n\t"
            "%[kv] = %[kv] +|+ %[t0] (S);\n\t"
            "%[t0] = %[t1] -|- %[kv] (S);\n\t"
            "%[t0].H = %[t0].H * %[ks].H, %[t0].L = %[t0].L * %[ks].H (T);\n\t"
            "%[t1] = %[t1] +|+ %[t0] (S);\n"
            "3: A1 += %[t1].H * %[t1].H, A0 += %[t1].L * %[t1].L;\n"
            "4: NOP;\n\t"
            "A0 = A0 >>> 4;\n\t"
            "A1 = A1 >>> 4;\n\t"
            "%[hv] = (A0 += A1);"
            : [t0] "=&d"(t0), [t1] "=&d"(t1), [hv] "=&d"(hv), [h0] "+d"(h0), [h1] "+d"(h1), [kv] "+d"(kv),
              [a] "+a"(ap)
            : [kh] "d"(khv), [ks] "d"(ks), [st] "a"(st), [n4] "a"(n4)
            : "A0", "A1", "LC0", "LT0", "LB0", "LC1", "LT1", "LB1", "memory");
    }
    se = (int32_t)hv;
#else
    uint32_t sl = 0, sr = 0, rl = 0, rr = 0;
    v2 hv0 = V(h0), hv1 = V(h1), kvv = V(kv);
    v2 khvv = vsplat(KW_HP_Q15), kl = vsplat(KW_LP), kg = vsplat(KW_GAIN);
    for (uint32_t j = 0; j < BLOCK; j += 16) {
        v2 b0 = sh ? vshl(src[j], sh) : src[j];
        v2 th = vsub(b0, hv0);
        hv0 = vadd(hv0, vmulr(th, khvv));
        hv1 = vadd(hv1, vmulr(vsub(th, hv1), khvv));
        v2 hv = vadd(hv0, hv1);
        for (uint32_t i = j; i < j + 16; i += 4) {
            v2 b = vsub(sh ? vshl(src[i], sh) : src[i], hv);
            kvv = vadd(kvv, vmul(vsub(b, kvv), kl));
            b = vadd(b, vmul(vsub(b, kvv), kg));
            uint32_t ql = vl(b) == -32768 ? 0x3fffffffu : (uint32_t)(vl(b) * vl(b));
            uint32_t qr = vr(b) == -32768 ? 0x3fffffffu : (uint32_t)(vr(b) * vr(b));
            sl += ql >> 3;
            rl += ql & 7u;
            sr += qr >> 3;
            rr += qr & 7u;
        }
    }
    se = (int32_t)(sl + (rl >> 3) + sr + (rr >> 3));
    h0 = W(hv0);
    h1 = W(hv1);
    kv = W(kvv);
#endif
    hp[0] = (fract32)h0;
    hp[1] = (fract32)kv;
    hp[2] = (fract32)h1;
    return se;
}

/* Steady/startup open-loop loudness steps:
 * - For d->n < 16 (first ~22 ms after start or model switch): 2-block cycle:
 *     ph == 0: update d->agc from previous matched (ex, ey) pair BEFORE k_post, then weigh x (independent of agc)
 *     ph == 1: run k_post at constant d->agc (zero ramp bias), then weigh y and undo 2^(2 * d->agc)
 * - For d->n >= 16 (steady): 4-block staggered cycle (0: x, 1: y, 2: agc, 3: idle) with exact time-constant match
 *   (k = 3 at n=16 -> 32 blk, k = 4 at n=32 -> 64 blk, k = 5 at n>=64 -> 128 blk = 186 ms steady / 46 ms moving). */
static inline __attribute__((always_inline)) int dist_agc_k(uint32_t n, int moving)
{
    return clampi(29 - opz_norm32((int32_t)n + 2), 1, moving ? 3 : 5);
}

static DIST_ALN void dist_weigh_x(__typeof__(((Fx *)0)->ds) *d, const v2 *x, int moving)
{
    int32_t se = dist_weigh_in(x, d->hx, -2);
    uint32_t n = d->n;
    d->ex += (se - d->ex) >> dist_agc_k(n, moving);
    if (n < 16) d->n = (uint8_t)(n + 1);
}

static DIST_ALN void dist_weigh_y(__typeof__(((Fx *)0)->ds) *d, const v2 *y, int moving)
{
    int32_t se = dist_weigh_in(y, d->hy, -2);
    int32_t ey = 1;
    if (se > 0) {                                            /* undo 2^(2 * d->agc) to recover open-loop E(y_dark * gb) */
        int32_t oct = -(d->agc << 1);
        uint32_t p = dist_exp2_f(oct);
        int n = opz_norm32(se);
        int32_t m = (int32_t)(((uint32_t)(se << n) >> 16) * (p >> 1));
        int rsh = n - 1 - (oct >> 16);
        ey = rsh <= 0 ? 0x3fffffff : rsh >= 31 ? 1 : (m >> rsh);
        if (ey < 1) ey = 1;
    }
    uint32_t n = d->n;
    d->ey += (ey - d->ey) >> dist_agc_k(n, moving);          /* ey >= 1, d->ey >= 1, k >= 1 => d->ey >= 1 always */
    if (n < 252) d->n = (uint8_t)(n + (n < 16 ? 1 : 4));
    d->odd |= 0x40u;
}

/* Cold same-block calibration on unheard dry blocks (start / model switch) or silent-start wake:
 * measures both x and y on the exact same block (averaging across consecutive dry blocks on start). */
static __attribute__((noinline, cold)) void dist_agc_init(__typeof__(((Fx *)0)->ds) *d, const v2 *x, const v2 *y,
                                                          int dry)
{
    int32_t ex = dist_weigh_in(x, d->hx, -2);
    int32_t ey = dry ? dist_weigh_in(y, d->hy, 0) : dist_weigh_in(y, d->hy, -2);
    if (ey > 0) {
        if (!d->ey) {
            d->ex = ex > 0 ? ex : 1;
            d->ey = ey;
            d->n = 1;
        } else {
            int k = clampi(30 - opz_norm32(((int32_t)d->n >> 1) + 1), 1, 3);
            d->ex += (ex - d->ex) >> k;
            d->ey += (ey - d->ey) >> k;
            if (d->ey < 1) d->ey = 1;
            if (d->n < 252) d->n++;
        }
        if (dry) {
            d->agc = clampi((log2_q16((uint32_t)d->ex | 2) - log2_q16((uint32_t)d->ey | 2)) >> 1, AGC_MIN, AGC_MAX);
            d->odd = 0x81u;                                  /* ph=1 (y next, as up to v12) + bit 7: reset dry hy */
        } else {
            d->odd = 0x40u;                                  /* live wake: ramp smoothly on next block (fast ph == 0) */
        }
    }
}

/* Distortion: P1 the model by quarters (ph3's overdrive, distortion and fuzz, and a wavefolder), each darker across
 * its quarter (open, then 16 kHz .. 700 Hz); P2 the drive, 0 .. 60 dB (the "drive" tweak) counted from the signal's
 * own level (a peak follower: its peaks reach the clip at 0, 60 dB past it at 255, whatever the tracks' level). An
 * auto gain matches the effect's weighted loudness to the input's over ~190 ms (fast after a start or a model change,
 * held below -54 dBFS), so the drive and the tone change the sound, not the level, and a heavy drive still sustains;
 * a gate fades it out below -60 dBFS. A DC blocker after it (asymmetric clips). A new model dips to the dry signal and
 * starts there.
 * Cold tails sit after the hot return so the hot path packs into dense contiguous cache lines. */
static DIST_HOT void distortion_render(State *s, const Ctx *c, v2 *y)
{
    static void (*const k_model[4])(__typeof__(s->fx.ds) *, const DistArgs *) = {
        dist_over_run, dist_rat_run, dist_fuzz_run, dist_fold_run,
    };
#if DIST_RAT_FULL
    static void (*const k_post[8])(__typeof__(s->fx.ds) *, v2 *, uint32_t, uint32_t) = {
        dist_post_dark,     dist_post_open,
        dist_post_rat_dark, dist_post_rat_open,
        dist_post_dark,     dist_post_open,
        dist_post_dark,     dist_post_open,
    };
#endif
    __typeof__(s->fx.ds) *d = &s->fx.ds;
    int zone = c->p1b >> 6, pos = c->p1b & 63;
    if (__builtin_expect(zone != d->zone, 0)) goto cold_zone;
    s->dip = 0;
after_zone:;

    /* the level: the block's peak at once, a 1.5 s release, -50 dBFS at least; the input scaled by 0.7 / level */
    int32_t p = c->xpk;
    int32_t env = d->env - (d->env >> LVL_REL);
    if (env < p) env = p;
    if (env < LVL_FLOOR) env = LVL_FLOOR;
    d->env = env;

    int loud = 1;
    int32_t g0 = d->gate, g1 = Q15;
    if (__builtin_expect(p < PK_OPEN, 0)) goto cold_quiet;
    d->open = 1;
after_gate:
    d->gate = g1;

    int32_t kt = k_dark[pos];
    int32_t nlvl = log2_q16((uint32_t)env) + (NORM_OCT - (15 << 16)); /* lvl + NORM_OCT; gin = -nlvl */

    /* On a block that handled a note (control() ran) while playing, the P2 glide waits a block (1.45 ms): a note's
     * handling never shares a block with dist_ramp_oct / dist_rat_coefs. */
    int32_t o0 = d->oct, o1 = o0;
    if (!c->ctrl || !d->n) {
        o1 = o0 + clampi(drive_of(c, zone) - o0, -DRIVE_GLIDE, DRIVE_GLIDE);
        d->oct = o1;
    }
    int moving = o0 != o1;
#if DIST_RAT_FULL
    DistArgs a = { c->x, y, -nlvl, o0, o1, p, c->ctrl };
#else
    DistArgs a = { c->x, y, -nlvl, o0, o1, p };
#endif
    k_model[zone](d, &a);

    /* The auto gain waits a block when control() ran (no AGC work on a note's block).
     * Steady (d->n >= 16): 4-block staggered cycle (0: x, 1: y, 2: agc, 3: idle), never sharing weigh & agc.
     * Startup (d->n < 16): 2-block cycle (0: agc + x, 1: y), v12's non-aliasing 345 Hz cadence;
     * when P2 is moving (dist_rat_coefs + dist_ramp_oct already ran), stagger agc & x across separate blocks. */
    int ph = 2, fast = 0;
    uint32_t gdg;
    int sh;
    if (__builtin_expect(c->dry, 0)) goto cold_dry_gain;
    if (__builtin_expect(c->ctrl, 0)) goto const_gain;
    {
        uint8_t odd = d->odd;
        ph = odd & 3;
        fast = d->n < 16 && d->ey;
        if (__builtin_expect(odd & 0x80u, 0)) {
            d->hy[0] = d->hy[1] = d->hy[2] = 0;     /* first wet block after dry cal: reset dry-scale hy */
            odd &= 0x7fu;
        }
        if (__builtin_expect((odd & 0x40u) && ph == (fast ? 0 : 2) && loud, 0)) goto cold_ph2;
        d->odd = (uint8_t)((fast ? (ph ^ 1) : ((ph + 1) & 3)) | (odd & 0x40u));
    }
const_gain:
    {
        int32_t goct = d->agc + nlvl;
        gdg = (dist_exp2_f(goct) >> 2) << 16;
        sh = (goct >> 16) + 2;
        if (sh < -15) sh = -15;
    }
after_ramp:
    if (__builtin_expect((g0 & g1) < Q15, 0)) goto cold_gscale;
after_gscale:;
    uint32_t kt_sh = ((uint32_t)(uint16_t)kt << 16) | (uint16_t)sh;
#if DIST_RAT_FULL
    k_post[(zone << 1) | (kt == Q15)](d, y, gdg, kt_sh);
#else
    (kt == Q15 ? dist_post_open : dist_post_dark)(d, y, gdg, kt_sh);
#endif

    /* calibration on dry blocks / silent wake; steady/startup open-loop measuring on ph == 0 (x) and ph == 1 (y) */
    if (__builtin_expect(c->dry, 0)) goto cold_dry_init;
    if (c->ctrl) return;
    if (__builtin_expect(!d->ey && loud, 0)) goto cold_init;
    if (ph < 2 && loud && (!ph || g0 == Q15))
        (ph ? dist_weigh_y : dist_weigh_x)(d, ph ? y : c->x, moving);
    return;

cold_zone:
    if (c->dry) dist_zone_reset(d, c, zone);
    s->dip = !c->dry;
    zone = d->zone;
    pos = clampi(c->p1b - (zone << 6), 0, 63);
    goto after_zone;
cold_quiet:
    loud = 0;
    d->open = d->open && p >= PK_CLOSE;
    g1 = d->open ? Q15 : g0 > 4096 ? g0 - 4096 : 0;
    goto after_gate;
cold_dry_gain: {
    int32_t goct = nlvl - (2 << 16);                         /* unheard dry block: output at a0=0, >> 2 for calibration */
    gdg = (dist_exp2_f(goct) >> 2) << 16;
    sh = (goct >> 16) + 2;
    if (sh < -15) sh = -15;
    goto after_gscale;
}
cold_ph2:
    if (fast && moving) {
        d->odd = 0;
        ph = 2;
    } else {
        d->odd = (uint8_t)(fast ? 1 : 3);
    }
    sh = dist_ph3_out(d, nlvl, &gdg);
    goto after_ramp;
cold_gscale:
    gdg = dist_gate_scale(gdg, g0, g1);
    goto after_gscale;
cold_dry_init:
    if (loud) dist_agc_init(d, c->x, y, 1);
    return;
cold_init:
    dist_agc_init(d, c->x, y, 0);
}

/* Shared out-of-line reciprocal and 2^x (Q16) for lofi (local body prevents tail-call thunk to opz_exp2_q16). */
static inline __attribute__((always_inline)) uint32_t lofi_exp2_frac(int32_t oct)
{
    uint32_t f = (uint32_t)oct & 0xffffu;
    uint32_t p = 5125;
    p = (opz_mul_u16(p, f) >> 16) + 14824;
    p = (opz_mul_u16(p, f) >> 16) + 45586;
    return (opz_mul_u16(p, f) >> 16) + 65536;
}

static LOFI_SEC fract32 lofi_recip(int32_t m) { return opz_recip_q31(m); }

static LOFI_SEC uint32_t lofi_exp2(int32_t x)
{
    int32_t i = x >> 16;
    uint32_t p = lofi_exp2_frac(x);
    if (i >= 15) return 0xffffffffu;
    return i >= 0 ? p << i : (i > -32 ? p >> -i : 0);
}

/* Lofi's variable-rate loop (b2 != 0): kept out of lofi_render so the full-rate path packs tightly on block 0. */
static LOFI_SEC void lofi_rate_loop(__typeof__(((Fx *)0)->lf) *lf, const v2 *x, v2 *y, fract32 b2, int32_t gm,
                                    int32_t iv, int gs, v2 half, uint32_t mask)
{
    uint32_t inc = lofi_exp2(-opz_mul_q31(absi(b2), 357826));   /* log2(44.1) octaves down, Q16 of a sample */
    uint32_t ks_u = (inc * 5u) >> 2;                            /* the poles at ~0.4 x the new rate */
    int32_t ks = b2 > 0 && ks_u < Q15 ? (int32_t)ks_u : Q15;
    int smooth = b2 > 0;
    uint32_t acc = lf->acc, hold = lf->hold;
#if defined(__bfin__)
    uint32_t l0 = lf->lp[0], l1 = lf->lp[1];
    uint32_t g1 = (uint32_t)(uint16_t)gm << 16 | (uint16_t)(gs - 1);
    uint32_t g2 = (uint32_t)(uint16_t)iv << 16 | (uint16_t)(1 - gs);
    uint32_t kv = (uint32_t)(uint16_t)ks << 16;
    uint32_t hm[2] = { W(half), mask };
    const uint32_t *hmp = hm;
    const uint32_t *xp = (const uint32_t *)x;
    uint32_t *yp = (uint32_t *)y;
    uint32_t t0, t2;
    int32_t n = BLOCK;
    if (smooth) {
        __asm__ volatile(
            "LSETUP (1f, 3f) LC1 = %[n];\n"
            "1: %[acc] = %[acc] + %[inc];\n\t"
            "%[t2] = %[acc];\n\t"
            "CC = BITTST(%[t2], 16);\n\t"
            "IF !CC JUMP 2f;\n\t"
            "BITCLR(%[t2], 16);\n\t"
            "%[acc] = %[t2];\n\t"
            "%[t0] = [%[x]];\n\t"
            "%[t0] = ASHIFT %[t0] BY %[g1].L (V, S);\n\t"
            "%[t0].H = %[t0].H * %[g1].H, %[t0].L = %[t0].L * %[g1].H (T);\n\t"
            "%[t0] = %[t0] << 1 (V, S) || %[t2] = [%[hm]] || NOP;\n\t"
            "%[t0] = %[t0] +|+ %[t2] (S) || %[t2] = [%[hm] + 4] || NOP;\n\t"
            "%[t0] = %[t0] & %[t2];\n\t"
            "%[t0].H = %[t0].H * %[g2].H, %[t0].L = %[t0].L * %[g2].H (T);\n\t"
            "%[hold] = ASHIFT %[t0] BY %[g2].L (V, S);\n"
            "2: %[t2] = %[hold] -|- %[l0] (S) || %[t0] = [%[x]++] || NOP;\n\t"
            "%[t2].H = %[t2].H * %[k].H, %[t2].L = %[t2].L * %[k].H (T);\n\t"
            "%[l0] = %[l0] +|+ %[t2] (S);\n\t"
            "%[t2] = %[l0] -|- %[l1] (S);\n\t"
            "%[t2].H = %[t2].H * %[k].H, %[t2].L = %[t2].L * %[k].H (T);\n\t"
            "%[l1] = %[l1] +|+ %[t2] (S);\n"
            "3: [%[y]++] = %[l1];"
            : [t0] "=&d"(t0), [t2] "=&d"(t2), [l0] "+d"(l0), [l1] "+d"(l1), [hold] "+d"(hold),
              [acc] "+a"(acc), [x] "+b"(xp), [y] "+a"(yp)
            : [inc] "a"(inc), [hm] "a"(hmp), [g1] "d"(g1), [g2] "d"(g2), [k] "d"(kv), [n] "a"(n)
            : "CC", "LC1", "LT1", "LB1", "memory");
    } else {
        __asm__ volatile(
            "LSETUP (1f, 3f) LC1 = %[n];\n"
            "1: %[acc] = %[acc] + %[inc];\n\t"
            "%[t2] = %[acc];\n\t"
            "CC = BITTST(%[t2], 16);\n\t"
            "IF !CC JUMP 2f;\n\t"
            "BITCLR(%[t2], 16);\n\t"
            "%[acc] = %[t2];\n\t"
            "%[t0] = [%[x]];\n\t"
            "%[t0] = ASHIFT %[t0] BY %[g1].L (V, S);\n\t"
            "%[t0].H = %[t0].H * %[g1].H, %[t0].L = %[t0].L * %[g1].H (T);\n\t"
            "%[t0] = %[t0] << 1 (V, S) || %[t2] = [%[hm]] || NOP;\n\t"
            "%[t0] = %[t0] +|+ %[t2] (S) || %[t2] = [%[hm] + 4] || NOP;\n\t"
            "%[t0] = %[t0] & %[t2];\n\t"
            "%[t0].H = %[t0].H * %[g2].H, %[t0].L = %[t0].L * %[g2].H (T);\n\t"
            "%[hold] = ASHIFT %[t0] BY %[g2].L (V, S);\n"
            "2: %[t2] = %[hold] -|- %[l0] (S) || %[t0] = [%[x]++] || NOP;\n\t"
            "%[t2].H = %[t2].H * %[k].H, %[t2].L = %[t2].L * %[k].H (T);\n\t"
            "%[l0] = %[l0] +|+ %[t2] (S);\n\t"
            "%[t2] = %[l0] -|- %[l1] (S);\n\t"
            "%[t2].H = %[t2].H * %[k].H, %[t2].L = %[t2].L * %[k].H (T);\n"
            "3: %[l1] = %[l1] +|+ %[t2] (S) || [%[y]++] = %[hold] || NOP;"
            : [t0] "=&d"(t0), [t2] "=&d"(t2), [l0] "+d"(l0), [l1] "+d"(l1), [hold] "+d"(hold),
              [acc] "+a"(acc), [x] "+b"(xp), [y] "+a"(yp)
            : [inc] "a"(inc), [hm] "a"(hmp), [g1] "d"(g1), [g2] "d"(g2), [k] "d"(kv), [n] "a"(n)
            : "CC", "LC1", "LT1", "LB1", "memory");
    }
    lf->acc = acc;
    lf->hold = hold;
    lf->lp[0] = l0;
    lf->lp[1] = l1;
#else
    v2 gmv = vsplat(gm), ivv = vsplat(iv), kv = vsplat(ks), l0 = V(lf->lp[0]), l1 = V(lf->lp[1]);
    for (uint32_t i = 0; i < BLOCK; i++) {
        acc += inc;
        if (acc >= 0x10000u) {
            acc -= 0x10000u;
            uint32_t q = W(vadd(vshl(vmul(vshl(x[i], gs - 1), gmv), 1), half)) & mask;
            hold = W(vshl(vmul(V(q), ivv), 1 - gs));
        }
        l0 = vadd(l0, vmul(vsub(V(hold), l0), kv));
        l1 = vadd(l1, vmul(vsub(l0, l1), kv));
        y[i] = smooth ? l1 : V(hold);
    }
    lf->acc = acc;
    lf->hold = hold;
    lf->lp[0] = W(l0);
    lf->lp[1] = W(l1);
#endif
}

/* Lofi: P1 the bits (12 .. 1) counted from the signal's own level (a peak follower, ~190 ms release): the same crush
 * at any level, never silent; P2 the sample rate, full at the centre, down to 1 kHz to either side: raw (sample and
 * hold, aliasing) to the left, smoothed to the right (two poles near the new rate's Nyquist, a vintage sampler's
 * filter; they follow the raw signal on the left, so a side change is continuous). The crush on 2 x 16 lanes:
 * scaled so the level is half scale (G = gm 2^gs), rounded to a multiple of 2^K by a mask (silence stays silent),
 * scaled back; K and G take the bits' whole and fractional parts. */
static LOFI_SEC void lofi_render(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.lf) *lf = &s->fx.lf;
    int32_t pk = c->xpk, env = lf->env - (lf->env >> 7);
    if (env < pk) env = pk;
    if (env < LOFI_FLOOR) env = LOFI_FLOOR;
    lf->env = env;
    fract32 p = c->q1;                                       /* bits 1 + 11 (1 - p) (1 - 3/4 p): even steps */
    int32_t bits = 65536 + dmul_coef(11 << 16, opz_mul_q31(OPZ_ONE - p, OPZ_ONE - (p >> 1) - (p >> 2)));
    int32_t whole = (bits + 0xffff) >> 16, K = 15 - whole;   /* the level at 2^(14 - frac): 2^(bits - 1) steps */
    int nk = opz_norm32(env);
    uint32_t inv_env = (uint32_t)lofi_recip(env << nk) >> (30 - nk);
    uint32_t ef = (bits & 0xffff) ? (lofi_exp2_frac(bits) >> 1) : 65536u;   /* opz_exp2_q16(bits - (whole << 16)) */
    uint32_t G = opz_mul_u32_shr16(inv_env, ef) >> 1;                  /* Q16 */
    int n = opz_norm32((int32_t)G), gs = 15 - n;
    fract32 g31 = (fract32)(G << n);                         /* G = g31 / 2^31 x 2^gs, g31 in [1/2, 1) */
    int32_t im = lofi_recip(g31) >> 16;                      /* 1 / (2 g31) */
    int32_t iv = im > Q15 ? Q15 : im;
    v2 half = vsplat(1 << (K - 1));
    uint32_t mask = W(vsplat((int32_t)(0xffffu << K)));
    if (c->b2 == 0) {
#if defined(__bfin__)
        uint32_t l0 = lf->lp[0], l1 = lf->lp[1], hold = lf->hold;
        uint32_t g1 = (uint32_t)(uint16_t)(g31 >> 16) << 16 | (uint16_t)(gs - 1);
        uint32_t g2 = (uint32_t)(uint16_t)iv << 16 | (uint16_t)(1 - gs);
        uint32_t kv = (uint32_t)Q15 << 16;
        uint32_t hm[2] = { W(half), mask };
        const uint32_t *hmp = hm;
        const uint32_t *xi = (const uint32_t *)c->x;
        uint32_t *yo = (uint32_t *)y;
        uint32_t lt0, lt2;
        int32_t nb = BLOCK;
        __asm__ volatile(
            "LSETUP (1f, 3f) LC1 = %[n];\n"
            "1: %[t0] = [%[x]++];\n\t"
            "%[t0] = ASHIFT %[t0] BY %[g1].L (V, S);\n\t"
            "%[t0].H = %[t0].H * %[g1].H, %[t0].L = %[t0].L * %[g1].H (T);\n\t"
            "%[t0] = %[t0] << 1 (V, S) || %[t2] = [%[hm]] || NOP;\n\t"
            "%[t0] = %[t0] +|+ %[t2] (S) || %[t2] = [%[hm] + 4] || NOP;\n\t"
            "%[t0] = %[t0] & %[t2];\n\t"
            "%[t0].H = %[t0].H * %[g2].H, %[t0].L = %[t0].L * %[g2].H (T);\n\t"
            "%[hold] = ASHIFT %[t0] BY %[g2].L (V, S);\n\t"
            "%[t2] = %[hold] -|- %[l0] (S);\n\t"
            "%[t2].H = %[t2].H * %[k].H, %[t2].L = %[t2].L * %[k].H (T);\n\t"
            "%[l0] = %[l0] +|+ %[t2] (S);\n\t"
            "%[t2] = %[l0] -|- %[l1] (S);\n\t"
            "%[t2].H = %[t2].H * %[k].H, %[t2].L = %[t2].L * %[k].H (T);\n"
            "3: %[l1] = %[l1] +|+ %[t2] (S) || [%[y]++] = %[hold] || NOP;"
            : [t0] "=&d"(lt0), [t2] "=&d"(lt2), [l0] "+d"(l0), [l1] "+d"(l1), [hold] "+d"(hold),
              [x] "+b"(xi), [y] "+a"(yo)
            : [hm] "a"(hmp), [g1] "d"(g1), [g2] "d"(g2), [k] "d"(kv), [n] "a"(nb)
            : "LC1", "LT1", "LB1", "memory");
        lf->hold = hold;
        lf->lp[0] = l0;
        lf->lp[1] = l1;
#else
        v2 gmv = vsplat(g31 >> 16), ivv = vsplat(iv), kv = vsplat(Q15), l0 = V(lf->lp[0]), l1 = V(lf->lp[1]);
        uint32_t hold = lf->hold;
        for (uint32_t i = 0; i < BLOCK; i++) {
            uint32_t q = W(vadd(vshl(vmul(vshl(c->x[i], gs - 1), gmv), 1), half)) & mask;
            hold = W(vshl(vmul(V(q), ivv), 1 - gs));
            l0 = vadd(l0, vmul(vsub(V(hold), l0), kv));
            l1 = vadd(l1, vmul(vsub(l0, l1), kv));
            y[i] = V(hold);
        }
        lf->hold = hold;
        lf->lp[0] = W(l0);
        lf->lp[1] = W(l1);
#endif
    } else {
        lofi_rate_loop(lf, c->x, y, c->b2, g31 >> 16, iv, gs, half, mask);
    }
}

/* Ring modulation by a sine, P1 20 Hz .. 4 kHz, gliding over a bar by P2 (down left, up right, up to 3 octaves). */
static __attribute__((noinline, aligned(32), optimize("Os"))) void ringmod_render(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.rm) *rm = &s->fx.rm;
    int32_t oct = opz_mul_q31(c->q1, RATE_OCT);
    if (__builtin_expect(s->t && c->b2, 0)) {
        uint32_t bar = ticks(c, 384);
        fract32 u = s->t >= bar ? OPZ_ONE : (fract32)(s->t * opz_div_one_by(bar));
        oct += mul_coef(3 << 16, opz_mul_q31(c->b2, u));
    }
    uint32_t inc = opz_mul_u32_shr16(20 * HZ_INC, opz_exp2_q16(oct)), ph = rm->phase;
    const fract32 *sine = s_cb->g_sine;
#if defined(__bfin__)
    const uint32_t *xp = (const uint32_t *)c->x;
    uint32_t *yp = (uint32_t *)y;
    const fract32 *sp;
    uint32_t r0, r1, r2;
    int32_t n = BLOCK;
    __asm__ volatile(
        "%[r0] = %[ph] >> 19;\n\t"
        "%[sp] = %[r0];\n\t"
        "%[ph] = %[ph] + %[inc] (NS);\n\t"
        "%[sp] = %[sine] + (%[sp] << 2);\n\t"
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: %[r0] = %[ph] >> 19 || %[r1] = [%[sp]] || %[r2] = [%[x]++];\n\t"
        "%[r1].H = %[r2].H * %[r1].H, %[r1].L = %[r2].L * %[r1].H (T);\n\t"
        "%[sp] = %[r0];\n\t"
        "%[r2] = %[r1] >>> 2 (V);\n\t"
        "%[r2] = %[r1] +|+ %[r2] (S);\n\t"
        "%[r1] = %[r1] >>> 3 (V);\n\t"
        "%[sp] = %[sine] + (%[sp] << 2);\n\t"
        "%[r0] = %[r2] +|+ %[r1] (S);\n"
        "2: %[ph] = %[ph] + %[inc] (NS) || [%[y]++] = %[r0] || NOP;"
        : [r0] "=&d"(r0), [r1] "=&d"(r1), [r2] "=&d"(r2), [ph] "+&d"(ph),
          [x] "+&b"(xp), [y] "+&a"(yp), [sp] "=&a"(sp)
        : [inc] "d"(inc), [sine] "a"(sine), [n] "a"(n)
        : "LC1", "LT1", "LB1", "memory");
    rm->phase = ph - inc;
#else
    for (uint32_t i = 0; i < BLOCK; i++, ph += inc) {
        v2 r = vmul(c->x[i], vsplat(sine15(sine, ph)));
        y[i] = vadd(vadd(r, vshl(r, -2)), vshl(r, -3));      /* x 1.375: the power ring modulation halves */
    }
    rm->phase = ph;
#endif
}

#if !defined(__bfin__)
/* One sample of the allpass pair (the two chains as the two lanes), the even or the odd chain's 5 shared states:
 * since section j's output y[n-2] is section j+1's input x[n-2], z[0..4] = {x0, y0=x1, y1=x2, y2=x3, y3}. */
static inline v2 hilbert(v2 a, uint32_t *z)
{
    v2 z0 = V(z[0]), z1 = V(z[1]), z2 = V(z[2]), z3 = V(z[3]), z4 = V(z[4]);
    v2 o0 = vsub(vmulr(vadd(a, z1), V(k_hil[0])), z0);       /* y = a^2 (x + y[n-2]) - x[n-2], rounded: no DC */
    v2 o1 = vsub(vmulr(vadd(o0, z2), V(k_hil[1])), z1);
    v2 o2 = vsub(vmulr(vadd(o1, z3), V(k_hil[2])), z2);
    v2 o3 = vsub(vmulr(vadd(o2, z4), V(k_hil[3])), z3);
    z[0] = W(a);
    z[1] = W(o0);
    z[2] = W(o1);
    z[3] = W(o2);
    z[4] = W(o3);
    return o3;
}

/* One output sample of the frequency shifter from the pair's output `a` (chain 1 in the low lane): chain 1 a sample
 * late (`re`) is 90 degrees behind chain 2, so re cos + im sin is the input moved up by the phase's rate. */
static inline int32_t rotate(v2 a, int32_t *re, const fract32 *sine, uint32_t ph)
{
    int32_t out = mul15(*re, sine15(sine, ph + 0x40000000u)) + mul15(vr(a), sine15(sine, ph));
    *re = vl(a);
    return opz_clamp15(out * 2);
}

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
static inline __attribute__((always_inline)) void fshift_loop(const v2 *x, v2 *y, uint32_t (*z)[5], const fract32 *sine,
                                                              uint32_t ph, uint32_t inc, int32_t fb, int32_t df,
                                                              int32_t kq, int32_t *prevp, int32_t *rep, const int fed)
{
    int32_t prev = *prevp, re = *rep;
    for (const v2 *end = x + BLOCK; x < end; x += 2, y += 2) {
        int32_t m = fshift_in(x[0], prev, fb, kq, fed);
        prev = rotate(hilbert(vsplat(m >> 1), z[0]), &re, sine, ph);
        y[0] = vsplat(prev >> 1);
        ph += inc;
        fb += df;
        m = fshift_in(x[1], prev, fb, kq, fed);
        fb += df;
        prev = rotate(hilbert(vsplat(m >> 1), z[1]), &re, sine, ph);
        y[1] = vsplat(prev >> 1);
        ph += inc;
    }
    *prevp = prev;
    *rep = re;
}
#endif

/* Frequency shifter (mono): the sum through Niemitalo's 90-degree allpass pair (the two chains as the two lanes; each
 * section y = a^2 (x + y[n-2]) - x[n-2], so even and odd samples run separate states), rotated by the shift (P2,
 * +-2 kHz, finer near the centre), the output fed back (P1, up to 90 %) through a soft limit as deep as the feedback
 * (a cubic, 2/3 of full scale at the most). Half scale inside and out. */
static __attribute__((noinline, aligned(32), optimize("Os"))) void fshift_render(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.rm) *rm = &s->fx.rm;
    const fract32 *sine = s_cb->g_sine;
    int32_t fq = mul15(c->q1 >> 16, 29491), kq = mul15(fq, 12136);   /* the limit: 1/3 at 90 % */
    int32_t df, fb = fb_ramp(&rm->g, fq * 65536, &df);
    int32_t hz = mul_lo(2000, opz_mul_q31(c->b2, opz_abs_q31(c->b2))) >> 16;
    uint32_t inc = (uint32_t)(hz * HZ_INC);
#if defined(__bfin__)
    /* One 34-cycle hardware loop for all 64 samples (even and odd states alternate via 40-byte circular I0/I2,
     * k_hil wraps via 16-byte circular I1, cosine wraps around g_sine via 32 KB circular I3 + M3 = 8 KB;
     * P4 ping-pongs {inc, kq} and P5 ping-pongs {df, re} in free parallel slots). */
    uint32_t consts[4] = { inc, (uint32_t)(uint16_t)kq, (uint32_t)df, (uint32_t)(uint16_t)rm->hil_d };
    const uint32_t *xp = (const uint32_t *)c->x;
    uint32_t *yp = (uint32_t *)y, *p3, *p5;
    uint32_t r0 = (uint32_t)(uint16_t)rm->fb;
    uint32_t r1 = (uint32_t)(uintptr_t)rm->hil, r2 = (uint32_t)(uintptr_t)k_hil, r3, r4, r7;
    uint32_t r5 = rm->phase, r6 = (uint32_t)fb;
    __asm__ volatile(
        "B0 = %[r1]; I0 = %[r1]; B2 = %[r1]; I2 = %[r1];\n\t"
        "B1 = %[r2]; I1 = %[r2];\n\t"
        "%[r1] = 40 (X); L0 = %[r1]; L2 = %[r1];\n\t"
        "%[r1] = 16 (X); L1 = %[r1];\n\t"
        "B3 = %[p2]; I3 = %[p2];\n\t"
        "%[r1] = 0x8000 (Z); L3 = %[r1]; %[r1] >>= 2; M3 = %[r1];\n\t"
        "%[p5] = %[p4]; %[p5] += 12;\n\t"
        "%[r7].H = 0x4000; %[r7].L = 0x8001;\n\t"
        "%[p3] = 64 (X);\n\t"
        "LSETUP (1f, 2f) LC1 = %[p3];\n"
        "1: %[r0].H = %[r0].L * %[r6].H (T) || %[r1] = [%[p0]++] || %[r3] = [I0++];\n\t"
        "A0 = %[r1].L * %[r7].H, A1 = %[r1].H * %[r7].H || %[r2] = [%[p4]++] || NOP;\n\t"
        "%[r1] = (A0 += A1) || %[r4] = [%[p4]--] || NOP;\n\t"
        "%[r0].L = %[r1].H + %[r0].H (S);\n\t"
        "%[r0] = MAX(%[r0], %[r7]) (V);\n\t"
        "%[r1] = %[r5] >> 19;\n\t"
        "%[p3] = %[r1];\n\t"
        "%[r5] = %[r5] + %[r2] (NS) || NOP || %[r2] = [I0++];\n\t"
        "%[r1].L = %[r0].L * %[r0].L (T);\n\t"
        "%[r1].L = %[r1].L * %[r0].L (T);\n\t"
        "%[r1].L = %[r1].L * %[r4].L (T);\n\t"
        "%[p3] = %[p2] + (%[p3] << 2);\n\t"
        "%[r0].L = %[r0].L - %[r1].L (S);\n\t"
        "%[r0].H = %[r0].L * %[r7].H, %[r0].L = %[r0].L * %[r7].H (T) || NOP || %[r4] = [I1++];\n\t"
        "%[r1] = %[r0] +|+ %[r2] (S);\n\t"
        "I3 = %[p3];\n\t"
        "%[r1].H = %[r1].H * %[r4].H, %[r1].L = %[r1].L * %[r4].L || [I2++] = %[r0] || %[r4] = [I1++];\n\t"
        "%[r0] = %[r1] -|- %[r3] (S) || NOP || %[r3] = [I0++];\n\t"
        "%[r1] = %[r0] +|+ %[r3] (S);\n\t"
        "%[r1].H = %[r1].H * %[r4].H, %[r1].L = %[r1].L * %[r4].L || [I2++] = %[r0] || %[r4] = [I1++];\n\t"
        "I3 += M3;\n\t"
        "%[r0] = %[r1] -|- %[r2] (S) || NOP || %[r2] = [I0++];\n\t"
        "%[r1] = %[r0] +|+ %[r2] (S);\n\t"
        "%[r1].H = %[r1].H * %[r4].H, %[r1].L = %[r1].L * %[r4].L || [I2++] = %[r0] || %[r4] = [I1++];\n\t"
        "%[r0] = %[r1] -|- %[r3] (S) || NOP || %[r3] = [I0++];\n\t"
        "%[r1] = %[r0] +|+ %[r3] (S) || [I2++] = %[r0] || NOP;\n\t"
        "%[r1].H = %[r1].H * %[r4].H, %[r1].L = %[r1].L * %[r4].L || %[r3] = [%[p3]] || %[r4] = [I3];\n\t"
        "%[r0] = %[r1] -|- %[r2] (S) || %[r2] = [%[p5]] || NOP;\n\t"
        "%[r1].L = %[r2].L * %[r4].H (T) || [I2++] = %[r0] || NOP;\n\t"
        "%[r1].H = %[r0].H * %[r3].H (T) || [%[p5]--] = %[r0] || NOP;\n\t"
        "%[r1].L = %[r1].L + %[r1].H (S);\n\t"
        "%[r0] = %[r1] << 1 (V, S) || %[r3] = [%[p5]++] || NOP;\n\t"
        "%[r2].H = %[r0].L * %[r7].H, %[r2].L = %[r0].L * %[r7].H (T);\n"
        "2: %[r6] = %[r6] + %[r3] (NS) || [%[p1]++] = %[r2] || NOP;\n\t"
        "%[r0] = MAX(%[r0], %[r7]) (V);\n\t"
        "%[r1] = 0; L0 = %[r1]; L1 = %[r1]; L2 = %[r1]; L3 = %[r1];"
        : [r0] "+d"(r0), [r1] "+d"(r1), [r2] "+d"(r2), [r3] "=d"(r3), [r4] "=d"(r4),
          [r5] "+d"(r5), [r6] "+d"(r6), [r7] "=d"(r7),
          [p0] "+&a"(xp), [p1] "+&a"(yp), [p3] "=&a"(p3), [p5] "=&a"(p5)
        : [p2] "a"(sine), [p4] "a"(consts)
        : "A0", "A1", "I0", "I1", "I2", "I3", "B0", "B1", "B2", "B3", "L0", "L1", "L2", "L3", "M3",
          "LC1", "LT1", "LB1", "memory");
    rm->phase = r5;
    rm->fb = (int16_t)r0;
    rm->hil_d = (int16_t)consts[3];
#else
    uint32_t ph = rm->phase;
    int32_t prev = rm->fb, re = rm->hil_d;
    if (fb || df) fshift_loop(c->x, y, rm->hil, sine, ph, inc, fb, df, kq, &prev, &re, 1);
    else fshift_loop(c->x, y, rm->hil, sine, ph, inc, fb, df, kq, &prev, &re, 0);
    rm->phase = ph + inc * BLOCK;
    rm->fb = prev;
    rm->hil_d = re;
#endif
}

/* Filter: a sweep over P1 of a low-pass closing from 15 kHz to 150 Hz (P2 left, more resonance to the left) or a
 * high-pass opening from 20 Hz to 6 kHz (right); P1's first eighth static, P2 the cutoff (a DJ filter: open at the
 * centre); crossing the centre dips to the dry signal and switches there. A trapezoidal state-variable filter
 * (Zavalishin's, Simper's form): stable at any cutoff at the sample rate. With g = tan(w), s, c = sin w, cos w and
 * D = 1 / (1 + k s c): v1 = c^2 D ic1 + s c D v3, v2 = ic2 + g v1. Q31 states at an eighth of full scale (headroom for
 * the resonance), Q15 coefficients (g / 4: up to 2.6 at 16 kHz). A sweep's input comes down as its resonance goes up
 * (-6 dB at the most), the output at half scale. */


/* Input trim ramp (only when P2/P1 changes the input scale): out of line so filter_render stays dense and straight. */
static __attribute__((noinline, cold)) void filt_trim(const v2 *x, v2 *y, int32_t in0, int32_t in)
{
    v2 gv = vsplat(in0), gd = vsplat((in - in0) >> 6);
#if defined(__bfin__)
    const v2 *xi = x;
    v2 *yo = y, t0, t1;
    int32_t cnt = BLOCK - 1;
    __asm__ volatile("%[t0] = [%[x]++];\n\t"
                     "LSETUP (1f, 2f) LC1 = %[n];\n"
                     "1: %[t1].L = %[t0].L * %[g].L, %[t1].H = %[t0].H * %[g].H (T) || %[t0] = [%[x]++] || NOP;\n"
                     "2: %[g] = %[g] +|+ %[d] (S) || [%[y]++] = %[t1] || NOP;\n\t"
                     "%[t1].L = %[t0].L * %[g].L, %[t1].H = %[t0].H * %[g].H (T);\n\t"
                     "[%[y]++] = %[t1];"
                     : [t0] "=&d"(t0), [t1] "=&d"(t1), [g] "+d"(gv), [x] "+b"(xi), [y] "+a"(yo)
                     : [d] "d"(gd), [n] "a"(cnt)
                     : "LC1", "LT1", "LB1", "memory");
#else
    for (uint32_t i = 0; i < BLOCK; i++, gv = vadd(gv, gd)) y[i] = vmul(x[i], gv);
#endif
}

/* Stereo block through the filter, one channel at a time (half scale: the return doubles it). Full Q31 integrator
 * states with Q15 coefficients (ac = a1<<16 | a2, gk = g4<<16 | kg4 where kg4 = (k2>>1) + g4) and input scale sc
 * ((in+4)>>3, 4096 at unity). Fused 40-bit MAC for v1 = a1*c1 + a2*v3, 16x16->32 for g4*v1 and HP kg4*v1, outer
 * 2-channel loop in asm with zero spills: 15 cycles/ch HP, 13 cycles/ch LP. */
static inline __attribute__((always_inline)) void tpt_stereo(const v2 *x, v2 *y, fract32 *st, int32_t a1, int32_t a2,
                                                             int32_t g4, int32_t kg4, int32_t sc, const int hp)
{
#if defined(__bfin__)
    uint32_t ac = ((uint32_t)a1 << 16) | (uint16_t)a2;
    uint32_t gk = ((uint32_t)g4 << 16) | (uint16_t)kg4;
    const lane16 *u = (const lane16 *)x;
    lane16 *v = (lane16 *)y;
    fract32 *sp = st;
    int32_t n = BLOCK, ch = 2;
    fract32 t0, t1, t2, c1, c2;
#define TPT_HEAD                                                                                                        \
    "%[t0] = 256 (X);\n\t"                                                                                             \
    "L0 = %[t0];\n"                                                                                                    \
    "3: %[c1] = [%[sp]];\n\t"                                                                                          \
    "%[c2] = [%[sp] + 4];\n\t"                                                                                         \
    "%[t0] = %[u];\n\t"                                                                                                \
    "B0 = %[t0];\n\t"                                                                                                  \
    "I0 = %[t0];\n\t"                                                                                                  \
    "%[t0] = %[v];\n\t"                                                                                                \
    "I1 = %[t0];\n\t"                                                                                                  \
    "%[t0].L = W[I0++];\n\t"                                                                                           \
    "I0 += 2;\n\t"                                                                                                     \
    "LSETUP (1f, 2f) LC1 = %[n];\n"                                                                                    \
    "1: %[t0] = %[t0].L * %[sc].L;\n\t"                                     /* x = *u * 2 * sc */                      \
    "%[t1] = %[t0] - %[c2] (S);\n\t"                                        /* v3 = x - c2 */                          \
    "A1 = %[ac].H * %[c1].L (M), A0 = %[ac].H * %[c1].H;\n\t"               /* a1 c1 */                                \
    "A1 += %[ac].L * %[t1].L (M), A0 += %[ac].L * %[t1].H;\n\t"             /* + a2 v3 */                              \
    "A1 = A1 >>> 15;\n\t"                                                                                              \
    "%[t2] = (A0 += A1);\n\t"                                               /* v1 */
#define TPT_END                                                                                                         \
    "[%[sp]++] = %[c1];\n\t"                                                                                           \
    "[%[sp]++] = %[c2];\n\t"                                                                                           \
    "%[u] += 2;\n\t"                                                                                                   \
    "%[v] += 2;\n\t"                                                                                                   \
    "%[ch] += -1;\n\t"                                                                                                 \
    "CC = %[ch] == 0;\n\t"                                                                                             \
    "IF !CC JUMP 3b;\n\t"                                                                                              \
    "%[t0] = 0;\n\t"                                                                                                   \
    "L0 = %[t0];"
#define TPT_OPS                                                                                                         \
    : [t0] "=&d"(t0), [t1] "=&d"(t1), [t2] "=&d"(t2), [c1] "=&d"(c1), [c2] "=&d"(c2),                                \
      [u] "+a"(u), [v] "+a"(v), [sp] "+a"(sp), [ch] "+a"(ch)                                                          \
    : [ac] "d"(ac), [gk] "d"(gk), [sc] "d"(sc), [n] "a"(n)                                                            \
    : "A0", "A1", "CC", "I0", "B0", "L0", "I1", "LC1", "LT1", "LB1", "memory"
    if (hp)
        __asm__ volatile(TPT_HEAD
                         "%[t0] = %[gk].L * %[t2].H;\n\t"                             /* kg4 * v1.H (16x16->32) */
                         "%[t0] = %[t0] << 2 (S);\n\t"                                /* (k + g) v1 */
                         "%[t0] = %[t1] - %[t0] (S);\n\t"                             /* hp = v3 - (k + g) v1 */
                         "%[t0] = %[t0] << 2 (S);\n\t"
                         "%[t1] = %[gk].H * %[t2].H || W[I1++] = %[t0].H || NOP;\n\t" /* g4 * v1.H, store hp */
                         "%[t1] = %[t1] << 3 (S) || %[t0].L = W[I0++] || I1 += 2;\n\t"
                         "%[c2] = %[c2] + %[t1] (S) || I0 += 2 || NOP;\n\t"
                         "%[t2] = %[t2] << 1 (S);\n"
                         "2: %[c1] = %[t2] - %[c1] (S);\n\t" TPT_END TPT_OPS);
    else
        __asm__ volatile(TPT_HEAD
                         "%[t1] = %[gk].H * %[t2].H;\n\t"                             /* g4 * v1.H (16x16->32) */
                         "%[t1] = %[t1] << 2 (S);\n\t"                                /* g v1 */
                         "%[c2] = %[c2] + %[t1] (S);\n\t"                             /* v2 */
                         "%[t0] = %[c2] << 2 (S);\n\t"
                         "%[c2] = %[c2] + %[t1] (S) || W[I1++] = %[t0].H || NOP;\n\t" /* c2 = v2 + g v1, store v2 */
                         "%[t2] = %[t2] << 1 (S) || %[t0].L = W[I0++] || I1 += 2;\n"
                         "2: %[c1] = %[t2] - %[c1] (S) || I0 += 2 || NOP;\n\t" TPT_END TPT_OPS);
#undef TPT_HEAD
#undef TPT_END
#undef TPT_OPS
#else
    for (int ch = 0; ch < 2; ch++) {
        const lane16 *u = (const lane16 *)x + ch;
        lane16 *v = (lane16 *)y + ch;
        fract32 c1 = st[2 * ch], c2 = st[2 * ch + 1];
        for (const lane16 *end = u + 2 * BLOCK; u < end; u += 2, v += 2) {
            fract32 xi = opz_mul16(*u, sc);
            fract32 v3 = opz_sub_q31(xi, c2);
            fract32 v1 = opz_sat32(((int64_t)a1 * c1 + (int64_t)a2 * v3) >> 15);
            fract32 gv = opz_mul16(g4, v1 >> 16);
            fract32 o;
            if (hp) {
                fract32 kgv = opz_mul16(kg4, v1 >> 16);
                o = opz_sub_q31(v3, opz_shl_q31(kgv, 2));
                c2 = opz_add_q31(c2, opz_shl_q31(gv, 3));
            } else {
                fract32 g4v = opz_shl_q31(gv, 2);
                o = opz_add_q31(c2, g4v);
                c2 = opz_add_q31(o, g4v);
            }
            c1 = opz_sub_q31(opz_shl_q31(v1, 1), c1);
            *v = (lane16)(opz_shl_q31(o, 2) >> 16);
        }
        st[2 * ch] = c1;
        st[2 * ch + 1] = c2;
    }
#endif
}

static __attribute__((noinline)) void filter_render(State *s, const Ctx *c, v2 *y)
{
    __typeof__(s->fx.fl) *fl = &s->fx.fl;
    int hp = c->b2 >= 0;
    if (__builtin_expect(hp != fl->hp, 0)) {
        if (c->dry) {
            fl->hp = (uint8_t)hp;
            fl->st[0] = fl->st[1] = fl->st[2] = fl->st[3] = 0;
        }
        s->dip = !c->dry;
    } else {
        s->dip = 0;
    }
    hp = fl->hp;
    fract32 res = hp ? (c->b2 > 0 ? c->b2 : 0) : (c->b2 < 0 ? -c->b2 : 0), u = fl->u;
    uint32_t len = ZONE(k_sweep, c->p1b);
    int32_t in = Q15;                                        /* the input's scale, Q15 */
    if (__builtin_expect(len != 0, 1)) {
        uint32_t T = ticks(c, len);
        if (__builtin_expect(T > BLOCK, 1)) {
            int k = opz_norm32((int32_t)T);                  /* T <= 2.1M -> k >= 9 always */
            fract32 du = (fract32)((uint32_t)div15(4096, (int32_t)((T << k) >> 17)) << (k - 7));
            fl->u = opz_add_q31(u, du);
        } else {
            fl->u = OPZ_ONE;
        }
        in -= res >> 17;                                     /* down to -6 dB at full resonance */
    } else {                                                 /* static: P2's distance from the centre is the cutoff's */
        u = fl->u = res;                                     /* (a sweep from here goes on from it), a mild bump */
        res = STATIC_RES;
    }
    int32_t in0 = fl->in ? fl->in : in;
    fl->in = in;
    uint32_t m = ((uint32_t)(u >> 16) * (hp ? 67174u : 54657u)) >> 12;
    uint32_t oct = hp ? m : 437256u - m;
    uint32_t base = hp ? 30435u : 27994u, sh0 = hp ? 9u : 6u;
#if defined(__bfin__)
    __asm__("" : "+d"(oct), "+d"(base), "+d"(sh0));          /* keep one shared exp2 for both hp and lp */
#endif
    uint32_t f = oct & 0xffffu;
    uint32_t p = 65536u + (opz_mul_u16(f, 43220u + (opz_mul_u16(f, 22316u) >> 16)) >> 16);
    uint32_t inc = (base * (p >> 1)) >> (sh0 - (oct >> 16));
    uint32_t idx = inc >> 20;
    int32_t fr = (int32_t)((inc >> 5) & 0x7fffu);
    const fract32 *sine = s_cb->g_sine;
    int32_t s0 = sine[idx] >> 16, sn = s0 + mul15((sine[idx + 1] >> 16) - s0, fr);
    int32_t cs = sine[idx + 2048] >> 16;                     /* Q15 sin w (interpolated), cos w (<= 0.07% step) */
    int32_t k2 = 23170 - mul15(res >> 16, 20480);            /* k / 2: Q 0.71 .. 6.7 */
    int32_t sc = mul15(sn, cs), cs2 = mul15(cs, cs);
    int32_t den2 = (16386 + mul15(k2, sc)) >> 1;             /* (1 + k s c) / 4, always >= 8193 */
    int32_t d = div15(8192, den2);                      /* 1 / (1 + k s c), Q15 */
    int32_t a1 = mul15(cs2, d), a2 = mul15(sc, d);
    int sh = (sn >> 13) & 2;                                 /* 0 for sn < 16384, 2 otherwise (branchless) */
    int32_t g4 = div15(sn >> (sh + 1), cs >> 1) >> (2 - sh);
    int32_t kg4 = (k2 >> 1) + g4;
    const v2 *x = c->x;
    int32_t in_s;
    if (__builtin_expect(in != in0, 0)) {
        filt_trim(x, y, in0, in);
        x = y;
        in_s = 4096;
    } else {
        in_s = (in + 4) >> 3;                                /* 4096 when in == Q15 */
    }
    if (__builtin_expect(hp, 1)) tpt_stereo(x, y, fl->st, a1, a2, g4, kg4, in_s, 1);
    else tpt_stereo(x, y, fl->st, a1, a2, g4, kg4, in_s, 0);
}

/* ---- the effect's life ---------------------------------------------------------------------------------------- */

/* Start the effect `type` (fresh: from the dry signal, its states cleared) or restart it in place (the same key). */
static __attribute__((noinline, cold)) void fx_start(State *s, Ctx *c, int type, int fresh)
{
    if (fresh) {
        opz_clear(&s->fx, sizeof(s->fx));
        s->cur = (uint8_t)type;
        s->lim = 0;                                          /* it fades in from the dry signal */
        c->fresh = 1;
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
static __attribute__((noinline, cold)) void request(State *s, Ctx *c, int type)
{
    s->want = (uint8_t)type;
    if (type != T_NONE && type == s->cur && type != T_FILTER) {   /* the same effect: again, from next block */
        s->again = 1;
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
    __asm__ volatile("" ::: "memory");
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

/* The return's coefficients, both channels as Q15 lanes: a = gain x balance, b = a x (1 - ducker), w = ducker x a x
 * the key's gain / 2. */
typedef struct Mix {
    v2 a, b, w;
} Mix;

/* A Mix from the bus gains g (Q31), the ducker the bus steps from (eb) and the one the effect plays at (ew), the key's
 * gain / 2 (trim, Q30 read as Q31) and the limiter's gain lg (Q31): 16-bit products, both channels at once (Q31 ones
 * cost a 32 x 32 multiply each, six instructions, in a block's per-block code). Out of line, called twice. */
static __attribute__((noinline)) void mix_of(Mix *m, const fract32 *g, int32_t eb15, int32_t ew15, int32_t trim, fract32 lg)
{
    v2 a = vpair(g[0] >> 16, g[1] >> 16), w = vmul(vmul(a, vsplat(ew15)), vsplat(trim >> 16));
    m->a = a;
    m->b = vmul(a, vsplat(Q15 - eb15));
    uint32_t sel = 0u - (uint32_t)(lg != OPZ_ONE);           /* without a branch: w stays out of a P register */
    m->w = V((W(vmul(w, vsplat(lg >> 16))) & sel) | (W(w) & ~sel));
}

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
 * With the bus's shape(b x) the main mix is shape(b x + 2 w y): the blend through one soft clip, as the bus
 * would do it (two parts clipped apart, then summed, would pass full scale: +4 dB). */
static inline v2 alone(v2 x, v2 y, v2 b, v2 w, const int has_b)
{
    if (!has_b) return wet(y, w);
    v2 v = vmul(x, b), u = vadd(v, vshl(vmul(y, w), 1));
    v2 cu = vsub(u, vmul(vmul(u, u), u)), cv = vsub(v, vmul(vmul(v, v), v));   /* z - z^3: within +-0.385 */
    return vadd(vsub(u, v), vhalf(vsub(cu, cv)));            /* shape(z) = z + (z - z^3) / 2 */
}

/* The step per sample from v0 to v1 across a block (both lanes, Q15), rounded: it ends within 32 of v1, the next
 * block's start (-60 dB, for the ducked dry signal's cancellation); a difference under 32 holds (no drift). */
static inline v2 vramp(v2 v0, v2 v1) { return vpair((vl(v1) - vl(v0) + 32) >> 6, (vr(v1) - vr(v0) + 32) >> 6); }

/* The dry signal alone, a and b stepping by da and db. */
static inline __attribute__((always_inline)) void output_dry(const v2 *x, fract32 *out, v2 a, v2 b, v2 da, v2 db)
{
    uint32_t z = zero_reg();
    for (const v2 *end = x + BLOCK; x < end; out += 2, a = vadd(a, da), b = vadd(b, db)) put(out, dry(*x++, a, b, 1), z);
}

/* A crossfade between the dry signal and the effect: shape(A x + 2 W y) - shape(b x), A from the dry bus gain a to the
 * ducked one b and W from 0 to w (the dry signal at one end, the effect alone at the other, as `dry` and `alone`): two
 * shapes a frame, not the three of a mix of both parts. A, b and W step by dA, db and dW. */
static inline __attribute__((always_inline)) void output_fade(const v2 *x, const v2 *y, fract32 *out, v2 A, v2 b, v2 W,
                                                              v2 dA, v2 db, v2 dW, const int has_b)
{
    uint32_t z = zero_reg();
    for (const v2 *end = x + BLOCK; x < end; out += 2, A = vadd(A, dA), W = vadd(W, dW)) {
        v2 u = vadd(vmul(*x, A), vshl(vmul(*y++, W), 1));
        if (has_b) {
            v2 v = vmul(*x, b), cu = vsub(u, vmul(vmul(u, u), u)), cv = vsub(v, vmul(vmul(v, v), v));
            put(out, vadd(vsub(u, v), vhalf(vsub(cu, cv))), z);
            b = vadd(b, db);
        } else {
            put(out, vshape(u), z);
        }
        x++;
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
    if (!fx) f0 = f1 = 0;
    v2 a = m0->a, b = m0->b, w = m0->w;
    v2 da = vramp(a, m1->a), db = vramp(b, m1->b), dw = vramp(w, m1->w);
    int hb = W(b) || W(db);
    uint32_t z = zero_reg();
    const v2 *end = x + BLOCK;
    if (!f0 && !f1) {                                        /* the dry signal alone */
        if (W(da) || W(db)) output_dry(x, out, a, b, da, db);
        else if (!W(b)) for (; x < end; out += 2) put(out, dry(*x++, a, b, 0), z);
        else for (; x < end; out += 2) put(out, dry(*x++, a, b, 1), z);
    } else if (f0 == Q15 && f1 == Q15) {                     /* the effect alone */
        if (hb) {
            if (W(db) || W(dw)) output_alone(x, y, out, b, w, db, dw, 1, 1);
            else output_alone(x, y, out, b, w, db, dw, 1, 0);
        } else if (W(dw)) {
            output_alone(x, y, out, b, w, db, dw, 0, 1);
        } else {
            output_alone(x, y, out, b, w, db, dw, 0, 0);
        }
    } else {                                                 /* the fade: g (smoothstep at the ends) from f0 to f1 */
        v2 g0 = vsplat(smooth15(f0)), g1 = vsplat(smooth15(f1)), a1 = m1->a, b1 = m1->b;
        v2 A0 = vadd(a, vmul(vsub(b, a), g0)), A1 = vadd(a1, vmul(vsub(b1, a1), g1));
        v2 W0 = vmul(w, g0), W1 = vmul(m1->w, g1);
        if (hb) output_fade(x, y, out, A0, b, W0, vramp(A0, A1), db, vramp(W0, W1), 1);
        else output_fade(x, y, out, A0, b, W0, vramp(A0, A1), db, vramp(W0, W1), 0);
    }
}

/* The block in (Q31 frames): packed into the ring (r) and x; the peak of both lanes. On the Blackfin five instructions
 * a frame, at most one memory access each, none in the loop's last (see drain()). */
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
        "%[t1] = ABS %[t3] (V) || [%[r]++] = %[t3] || NOP;\n\t"
        "%[t0] = [%[ip]++];\n\t"
        "[%[x]++] = %[t3];\n"
        "2: %[pk] = MAX (%[pk], %[t1]) (V);\n\t"
        "%[t3] = PACK (%[t0].H, %[t2].H);\n\t"
        "%[t1] = ABS %[t3] (V) || [%[r]++] = %[t3] || NOP;\n\t"
        "[%[x]++] = %[t3];\n\t"
        "%[pk] = MAX (%[pk], %[t1]) (V);"
        : [t0] "=&d"(t0), [t1] "=&d"(t1), [t2] "=&d"(t2), [t3] "=&d"(t3), [pk] "+&d"(pk), [ip] "+b"(ip), [r] "+a"(r),
          [x] "+a"(xp)
        : [n] "a"(n)
        : "LC1", "LT1", "LB1", "memory");
    drain();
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

/* No effect: the block into the ring, out zeroed; the peak of both lanes. On the Blackfin eight instructions a frame,
 * one memory access each (see drain()). */
static inline v2 take_idle(const fract32 *in, uint32_t *r, fract32 *out)
{
#if defined(__bfin__)
    uint32_t pk = 0, z, t0, t1, t2, t3;
    const fract32 *ip = in;
    int32_t n = BLOCK;
    __asm__ volatile(
        "%[z] = 0;\n\t"
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: %[t2] = [%[ip]++];\n\t"
        "%[t0] = [%[ip]++];\n\t"
        "%[t3] = PACK (%[t0].H, %[t2].H);\n\t"
        "%[t1] = ABS %[t3] (V);\n\t"
        "[%[r]++] = %[t3];\n\t"
        "[%[o]++] = %[z];\n\t"
        "[%[o]++] = %[z];\n"
        "2: %[pk] = MAX (%[pk], %[t1]) (V);"
        : [t0] "=&d"(t0), [t1] "=&d"(t1), [t2] "=&d"(t2), [t3] "=&d"(t3), [z] "=&d"(z), [pk] "+&d"(pk), [ip] "+b"(ip),
          [r] "+a"(r), [o] "+a"(out)
        : [n] "a"(n)
        : "LC1", "LT1", "LB1", "memory");
    drain();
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

/* The peak of both lanes of a block. On the Blackfin two instructions a frame, two frames a pass, the next frame's load
 * beside the abs and none in the loop's last (see drain()). */
static inline uint32_t peak_of(const v2 *y)
{
#if defined(__bfin__)
    uint32_t pk = 0, t0, t1;
    const uint32_t *yp = (const uint32_t *)y;
    int32_t n = (BLOCK >> 1) - 1;
    __asm__ volatile(
        "%[t0] = [%[y]++];\n\t"
        "LSETUP (1f, 2f) LC1 = %[n];\n"
        "1: %[t1] = ABS %[t0] (V) || %[t0] = [%[y]++] || NOP;\n\t"
        "%[pk] = MAX (%[pk], %[t1]) (V);\n\t"
        "%[t1] = ABS %[t0] (V) || %[t0] = [%[y]++] || NOP;\n"
        "2: %[pk] = MAX (%[pk], %[t1]) (V);\n\t"
        "%[t1] = ABS %[t0] (V) || %[t0] = [%[y]++] || NOP;\n\t"
        "%[pk] = MAX (%[pk], %[t1]) (V);\n\t"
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
static inline __attribute__((always_inline)) uint32_t input_ref(State *s, Mem *m, v2 pk)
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
static inline __attribute__((always_inline)) void limiter(State *s, const v2 *y, int32_t trim, uint32_t ref, fract32 *l)
{
    uint32_t pk = peak_of(y);
    uint32_t tp = (pk * ((uint32_t)trim >> 14)) >> 16;       /* the peak x trim (Q30), Q15 */
    uint32_t top = (ref * opz_exp2_q16(clampi(opz_tweak(OPZ_TWEAK_MARGIN), 0, 6) * DB_OCT)) >> 16;
    top = top < LIM_FLOOR ? LIM_FLOOR : top > LIM_CEIL ? LIM_CEIL : top;
    uint32_t r0 = s->lim, r1 = r0 > 64 ? r0 - (r0 >> LIM_REL) : 0;
    if (tp > top) {
        uint32_t h = tp >> 15;                               /* tp < 65536: both halved past Q15 */
        uint32_t need = Q15 - (uint32_t)div15((int32_t)(top >> h), (int32_t)(tp >> h));
        if (need > r1) r1 = need;
    }
    s->lim = (uint16_t)r1;
    l[0] = r0 ? (fract32)((Q15 - r0) << 16) : OPZ_ONE;
    l[1] = r1 ? (fract32)((Q15 - r1) << 16) : OPZ_ONE;
}

/* The play mode and the notes, once per block (out of renderFX, whose inlined effects keep their registers): the
 * effect a note asks for, or -1. pm: the play mode (lat: one that latches). */
static __attribute__((noinline, cold)) int notes(State *s, int pm, int lat, int playing, fract32 tp1, fract32 tp2)
{
    int32_t g = s->trigger ? s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_STEP, 0)) : 0;
    s->pm = (uint8_t)pm;

    /* a new note takes over at this block (its effect starts in renderFX, with the knobs) */
    int req = -1, fire = 0, key = s->key;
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
        fire = !cont;
    }
    if (fire) {                                              /* a note */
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

/* a x b from their top 16 bits (Q31 out): one multiply, where only a Q15 result is needed. */
static inline fract32 mul16(fract32 a, fract32 b)
{
#if defined(__bfin__)
    return __builtin_bfin_mult_fr1x32((short)(a >> 16), (short)(b >> 16));
#else
    int32_t p = (a >> 16) * (b >> 16);
    return p == 0x40000000 ? 0x7fffffff : p * 2;             /* -1 x -1 saturates, as the Blackfin's */
#endif
}

/* The knobs: P1/P2 of the track, or of random's draw. */
static inline __attribute__((always_inline)) void knobs(State *s, Ctx *c, const uint32_t *params)
{
    c->p1b = s->rknobs ? s->rp1 : opz_param_q31(params[OPZ_P_P1]) >> 23;
    c->p2b = s->rknobs ? s->rp2 : opz_param_q31(params[OPZ_P_P2]) >> 23;
    c->q1 = (fract32)(opz_param_from_byte((uint8_t)c->p1b) & 0x7fffffffu);
    c->q2 = (fract32)(opz_param_from_byte((uint8_t)c->p2b) & 0x7fffffffu);
    c->b2 = opz_param_bipolar((uint32_t)c->q2);
    if (c->b2 < -OPZ_ONE) c->b2 = -OPZ_ONE;                  /* byte 0 saturates to INT32_MIN: keep -b2 a number */
}

/* The block's notes, the play mode, a release, a switch: all but an effect playing on (renderFX's hot path). The
 * play mode (the tape's note style): gate plays a key while its note lasts; retrig and mono latch it until the next
 * note (the first key latches no effect). Retrig restarts the effect on every note, mono carries on when the note
 * asks for the effect playing. */
static __attribute__((noinline, cold)) void control(State *s, Ctx *c, const uint32_t *params, int pm, int lat,
                                                    int playing, uint32_t snap)
{
    fract32 tp1 = opz_param_q31(params[OPZ_P_P1]), tp2 = opz_param_q31(params[OPZ_P_P2]);
    int req = -1, again = s->again;
    s->again = 0;
    if (s->trigger || pm != s->pm) req = notes(s, pm, lat, playing, tp1, tp2);   /* else nothing to do */
    if (s->stale && s->since >= snap) s->stale = 0;
    if (s->rnd && !s->held && !lat) s->rnd = 0;
    knobs(s, c, params);
    if (req >= 0) request(s, c, req);
    /* struck again last block: it starts over now (a start never shares its block with the note's handling) */
    if (again && s->cur != T_NONE && !s->pending && s->mode == M_ON) fx_start(s, c, s->cur, 0);
    if (!s->held && !lat && !s->rnd && s->mode == M_ON) {     /* released (gate) */
        if (s->pending) s->want = T_NONE;
        s->mode = is_echo(s->cur) || s->cur == T_GATER ? M_TAIL : M_OFF;   /* the gater: its window's end */
    }
    if (s->pending && !s->fade) {                            /* faded out: the next effect, from the dry signal */
        int type = s->want;
        s->pending = 0;
        s->cur = T_NONE;
        if (type != T_NONE && (s->held || lat || s->rnd)) {
            fx_start(s, c, type, 1);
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
    s->tpct = (uint16_t)(clampi(opz_table(KEYS, s->key < OPZ_TABLE_KEYS_ROWS ? s->key : 0, GAIN), 0, 200)
                         << half_scale(s->cur));               /* the key and the effect change here only */
}

/* The ducker's step: the level while an effect plays, `fast` while the return is the dry signal at unity. Out of line,
 * the OS's call last: its words (Q31, 0.5 and up from a level of 128) never sit in renderFX's registers, where they
 * would wait in pointer registers across its branches (dev/docs/engines.md, rule 10). renderFX gets Q15 copies and
 * flags. */
typedef struct Duck {
    int32_t e15, e015;                  /* the ducker this block and the bus's start (the last block's), Q15 */
    uint8_t target;                     /* a level to duck to */
    uint8_t settled;                    /* the ducker holds still at its target */
    uint8_t none;                       /* nothing taken from the marked tracks, this block or the last */
} Duck;

static __attribute__((noinline)) void duck_step(State *s, Mem *m, const uint32_t *params, fract32 gain, int tape,
                                                int fast, Duck *d)
{
    fract32 e = s->duck, e0 = m->duck0 > 0 ? m->duck0 : 0;  /* the bus ramps from 1 - e0 to 1 - e this block */
    m->duck0 = e;
    d->e015 = e0 >> 16;                                      /* each word's last use first: none waits in a */
    d->none = !e && !e0;                                     /* pointer register */
    d->e15 = e >> 16;
    fract32 target = s->mode != M_IDLE && gain > 0 ? opz_param_q31(params[OPZ_P_LEVEL]) : 0;
    fract32 stepd = fast ? DUCK_FAST : DUCK_SLOW;
    fract32 next = opz_add_q31(e, stepd);                    /* toward the target, at most a step: without a branch */
    next = next < target ? next : target;
    next = next > e - stepd ? next : e - stepd;
    s->duck = next;
    d->target = target != 0;
    d->settled = next == e && opz_abs_q31(next - target) <= DUCK_SLOW >> 2;
    if (tape) s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_TAPE_DUCKER, 0), next);
#if defined(__bfin__)
    __asm__ volatile("P0 = 0; P1 = 0; P2 = 0;" ::: "P0", "P1", "P2", "memory");   /* whatever the OS's call left there
                                                                                   (its word): a call, not a tail jump */
#else
    __asm__ volatile("" ::: "memory");
#endif
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend;
    State *s = state;
    int tape = s->mem != 0;                                  /* init gives the pool on the tape only */
    int playing = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_PLAYING, 0)) > 0;
    if (tape) s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_TAPE_FREEZE, 0), !playing);   /* as TE's tape (Q-32) */
    if (!out) return;                                        /* master (in place): never offered, leave the mix */
    Mem *m = s->mem;
    if (__builtin_expect(!m, 0)) {                           /* off the tape: nothing to replace */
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
        drain();                                             /* and a call, not an indirect tail jump */
        return;
    }

    /* ---- the block as frames; the ring records it, unless the effect still needs what it would overwrite ---- */
    v2 x[BLOCK], y[BLOCK];
    Ctx c;
    c.x = x;
    c.wbase = s->wpos;
    v2 pk;
    if (__builtin_expect(s->need + 2 * MARGIN < RING, 1)) {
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
    c.xpk = vl(pk) > vr(pk) ? vl(pk) : vr(pk);
    c.avail = s->filled > MARGIN ? s->filled - MARGIN : 0;

    c.fresh = 0;
    c.ctrl = 0;

    /* ---- the clock: ticks (24 per step) at the tempo ---- */
    int32_t bpm = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TEMPO, 0));
    if (bpm < 20 || bpm > 400) bpm = 120;
    if (__builtin_expect(s->tempo >> 23 != (uint32_t)bpm, 0))   /* its samples per tick, on a change only */
        s->tempo = (uint32_t)bpm << 23 | (uint32_t)opz_mul_q31(TICK_Q8_K, (fract32)opz_div_one_by((uint32_t)bpm));
    c.tick_q8 = s->tempo & 0x7fffffu;
    uint32_t snap = (c.tick_q8 >> 8) + BLOCK;

    /* ---- the play mode (the tape's note style), its byte in thirds as the dial's LED (the synths' note style) ---- */
    uint32_t ns = params[OPZ_P_NOTE_STYLE] >> 23;
    int pm = ns < 86 ? PM_RETRIG : ns < 171 ? PM_MONO : PM_GATE, lat = pm != PM_GATE;
    /* one branch, not one per test (no load in a branch's shadow: dev/docs/engines.md, rule 10) */
    uint32_t busy = (uint32_t)s->trigger | (uint32_t)(pm != s->pm) | s->stale | s->rnd | s->pending | s->again |
                    (uint32_t)(s->mode != M_ON) | (uint32_t)!(s->held | lat) | (uint32_t)(s->cur == T_NONE);
    if (__builtin_expect(busy != 0, 0)) {
        c.ctrl = 1;
        control(s, &c, params, pm, lat, playing, snap);      /* a note, a switch, a release: out of line */
    } else
        knobs(s, &c, params);                                /* an effect playing on: the knobs only */

    /* ---- the ducker: the level while an effect plays; fast while the return is the dry signal at unity ---- */
    fract32 bl, br;
    opz_balance(params[OPZ_P_PAN], &bl, &br);
    fract32 g0[2] = { s->gain[0], s->gain[1] }, g1[2];
    fract32 tl = mul16(gain, bl), tr = mul16(gain, br);     /* the targets: 16-bit products (the return is Q15) */
    if (__builtin_expect(!s->started, 0)) {                  /* the first block: no ramp from 0 */
        g0[0] = tl;
        g0[1] = tr;
        s->started = 1;
    }
    g1[0] = g0[0] + (opz_sub_q31(tl, g0[0]) >> 2);
    g1[1] = g0[1] + (opz_sub_q31(tr, g0[1]) >> 2);
    s->gain[0] = g1[0];
    s->gain[1] = g1[1];
    Duck d;
    duck_step(s, m, params, gain, tape, !s->fade && g0[0] > 0x7d70a3d7 && g0[1] > 0x7d70a3d7, &d);

    /* ---- the fade: to the dry signal for a switch, a release, nothing to replace or the effect's own switch (a
     * dip); to the effect once the ducker holds still (its steps cancel only against the dry signal). A start
     * from the dry signal stays dry for its block, its first render the next: start and render never share a
     * block (the worst block's code, on a cold cache) ---- */
    fract32 f0 = s->fade, f1 = f0;
    int playing_fx = s->cur != T_NONE;
    if (!playing_fx || s->pending || s->mode == M_OFF || !d.target || s->dip || c.fresh)
        f1 = f0 > FADE_STEP ? f0 - FADE_STEP : 0;
    else if (d.settled) f1 = Q15 - f0 > FADE_STEP ? f0 + FADE_STEP : Q15;
    s->fade = f1;
    volatile int32_t e0_save = d.e015, e_save = d.e15;      /* in memory across the effect: registers free for its */
    volatile int32_t f1_save = f1;                           /* loops and the return's (fewer stalls) */
    c.dry = !f0 && !f1;
    if (c.fresh && c.dry) playing_fx = 0;

    uint32_t since = s->since + BLOCK;
    s->since = (uint16_t)(since > 0xffffu ? 0xffffu : since);
    if (__builtin_expect(d.none && s->mode == M_IDLE, 0)) {  /* nothing taken from the tracks: nothing back */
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
        if (__builtin_expect(s->mode == M_TAIL, 0) && s->cur == T_GATER) {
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
    uint32_t tu = (uint32_t)s->tpct * PCT_Q30;               /* <= 400 %: within 32 bits */
    int32_t trim = tu > 0x7fffffffu ? 0x7fffffff : (int32_t)tu;
    fract32 lg[2] = { OPZ_ONE, OPZ_ONE };
    if (playing_fx) limiter(s, y, trim, ref, lg);
    int32_t e0r = e0_save, er = e_save, f1r = f1_save;
    Mix m0, m1;
    mix_of(&m0, g0, e0r, er, trim, lg[0]);
    mix_of(&m1, g1, er, er, trim, lg[1]);
    output(x, y, out, &m0, &m1, f0, f1r, playing_fx);
    drain();
}

OPZ_EXPORTS_FX();
