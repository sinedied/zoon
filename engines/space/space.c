/*
 * space: rebonze's reverb (its 8-line trial, Reverb8) brought to four lines for the OP-Z's FX1 and FX2.
 *
 *   P1     space   decay 0.2 .. 30 s (the same in every mode and tone) and size 5 .. 125 ms together, the echoes'
 *                  level; the tank's size grows faster than the decay (56 ms at P1 128 instead of rebonze's 25 ms,
 *                  less metallic with four lines), the input side keeps rebonze's
 *   P2     tone    0 .. 128: the loop's low-pass 2 .. 16 kHz (9.9 kHz at most in the half-rate tank), the lines'
 *                  modulation (depth and rate, from `mod_depth` and `mod_rate`), the wet level's tilt; 129 .. 255:
 *                  the grit; from 192 the tone falls back to its darkest at 255 (but for the modulation)
 *   keys   blur    24 keys, latched in the FX track's timing: three banks, plain (0 .. 7), halo up (8 .. 15: an
 *                  octave up a pass) and halo down (16 .. 23), each with blur = (key & 7) / 7, from clear echoes
 *                  (fading over keys 0 .. 2 of a bank, none from 3) to a quick swell into a dense wash
 *   pan    the return's left/right balance (opz_balance); level: output level x the FX track's gain. FX1/FX2 pin
 *          both: only the track's LFO moves them
 *
 * The flow, as rebonze's Reverb8 at Mix 1 (wet only) with 4 channels instead of 8:
 *   input -> stereo pre-delay line -> 3 echoes per side (Blur 0) through the loop's low-pass and high-pass
 *                                  -> the tail start, (0.25 + 1.5 (1 - blur)) x size later (rebonze's size)
 *   tail start -> softening -> plain vector [L, R, L, R] / sqrt 2
 *              -> 4 more softenings -> diffuser: 4 steps of (a delay per channel, shuffle, polarity flips, 4 x 4
 *                 Hadamard), the spread halving per step (at blur 1: 4 x the size, at least 0.2 s)
 *   tank input = sqrt(1 - blur) plain + sqrt(blur) diffused
 *   tank: 4 lines (an octave of lengths over size) read with 4-point Hermite interpolation, modulated by 4 sine
 *         LFOs -> Schroeder allpass (g = 0.7 blur) -> 1-pole low-pass (tone) -> 1-pole high-pass 160 Hz -> output
 *         taps; x the RT60 gain -> 4 x 4 Householder -> back into the lines with the tank input
 *   output: two Hadamard rows of the lines (L, R) / 4 + the echoes, x the wet level
 * The smoothed parameters (decay, tone, blur) follow 50 ms one-poles per block; the reverb sleeps after its tail dies.
 *
 * Two changes to the flow (approved):
 * - Space and blur move the delays without rebonze's 50 ms crossfades (every read twice): the tank's lines and
 *   allpasses glide (a one-pole of 200 ms, at most 24 semitones per second: a resized
 *   recirculating line carries its tail along, whose pitch follows the size, an octave down per doubling); the input
 *   side (tail start, echoes, diffuser) jumps at the bottom of a dip, ~3 ms down and ~3 ms up, of the tank's input and
 *   the echoes (the tail is never dipped). A dip starts when blur moved, space moved by 1/8 of the size, or rested
 *   25 ms off the delays' target, at most one per ~50 ms.
 * - The diffuser, the blend and the tank run at 22.05 kHz. The tail start is
 * averaged in pairs (its FIR, 3 taps, keeps the four softenings' response to 10 kHz over the average), the tank's
 * filters, softening and gains are set for the half rate (the low-pass's input x the 44.1 kHz high-pass's passband
 * over the half-rate one's, so the loop's peak gain, and rebonze's 0.999 clamp, stay as at 44.1 kHz), and the rows
 * go back to 44.1 kHz linearly before the echoes, which stay at 44.1 kHz. Nothing passes above ~10 kHz but the echoes.
 *
 * Two twists of its own, in the loop (they cost nothing while off):
 * - the grit (P2 above 128): the four writes after the Householder held between the wraps of one phase, a sample rate
 *   falling to `grit_low` semitones below 22.05 kHz (tweak; fixed: the track's LFO on P2 moves it): every pass folds
 *   the tail again;
 * - the halo (keys 8 .. 23), rebonze's modes in mono: the tank's mixdown, low-passed, an octave up or down (two heads,
 *   93 ms grains, power-complementary windows), smeared by three allpasses (more with blur) and added into line 0's
 *   input at rebonze's level (growing with space): each pass shifts again.
 * The decay is calibrated to its formula in every mode: the RT60's offset measured (CAL_RT), the bright tone's and the
 * grit's losses per pass given back in the line gains, the halo's lengthening taken off the RT60 (k_halo), its
 * injection and smear capped in short rooms (CAL_HALO, CAL_SMEAR).
 *
 * OP-Z adaptations (no change to the flow): wet only (the OS adds the dry), integers (Q15 feed-forward lines, Q23
 * tank, 16 x 16 and 32 x 16 multiplies), coefficients per 64-frame block, the stages run per block, the LFOs per
 * block ramped across it, the pool cleared progressively once (output muted meanwhile), sleep without clearing. The
 * steady loops are Blackfin asm (parallel issue, software pipelined), each with a C reference that gives the same
 * bits (the simulator and the WASM build run the C).
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_shape.h"
#include "opz_tweak.h"

/* Diagnostic builds (`opz build --define`; raise the versions to install one):
 * - SPACE_NO_ASM: the C references instead of the Blackfin kernels and inline multiplies (the same bits, slower);
 * - SPACE_C=MASK: only the kernels of MASK's bits in C (ASM_ON below);
 * - SPACE_KEY=N: the key fixed at N (0 .. 23), the FX track's notes ignored;
 * - SPACE_COLOR=N: P2 ignored, the tone fixed at N (0 .. 255);
 * - SPACE_NO_SLEEP: never sleeps (the whole flow runs on silence);
 * - SPACE_ARM: silent, nothing processed, until a note on the FX track (a hang then needs only a power cycle); a
 *   white key arms it reading the FX timing every block (as usual), a black key never reading it (its notes kept);
 * - SPACE_TRIP=N: every renderFX timed (the pool's clearing included); a block over N cycles per sample adds a beep
 *   to the output for 100 ms, high (2.8 kHz) for a clearing block, low (690 Hz) otherwise. No OS call;
 * - SPACE_MODES (with SPACE_ARM): the arming key picks a mode, keys 0, 2, 4, 6 (the first four white keys): 1 as
 *   usual, 2 P1 ignored (the space held where it was when armed), 3 the allpasses jump (no glide), 4 the input side
 *   jumps (no dip); any other key: 1;
 * - SPACE_METER: the slowest block since the last note on the FX track, shown as the FX timing (its lit key): key
 *   k = k x 100 cycles per sample (23: 2,300 or more); the key fixed (SPACE_KEY, by default 8: halo up with the
 *   echoes, the costliest). */
#if defined(__bfin__) && !defined(SPACE_NO_ASM)
#define SPACE_ASM 1
#else
#define SPACE_ASM 0
#endif
#if !defined(SPACE_C)
#define SPACE_C 0
#endif
/* Kernel b in asm (b: 0 write, 1 soften, 2 echo, 3 fir, 4 dstep, 5 blend, 6 tank_read, 7 tank_run, 8 feedback,
 * 9 halo_src, 10 halo_heads, 11 halo_ap/add, 12 hold, 13 out, 14 the inline multiplies) unless bit b of SPACE_C. */
#define ASM_ON(b) (SPACE_ASM && !(((SPACE_C) >> (b)) & 1))
#if defined(SPACE_METER) && !defined(SPACE_KEY)
#define SPACE_KEY 8
#endif

#define BLOCK  OPZ_BLOCK_FRAMES
#define N      4                    /* lines, diffuser channels */
#define STEPS  4                    /* diffuser steps */
#define TAPS   3                    /* echoes per side */
#define HB     (BLOCK / 2)          /* frames per block at the tank's half rate (22.05 kHz) */
#define GUARD  80                   /* frames past a line's end mirroring its first frames: block runs never wrap */
#define AP_LEN 512                  /* allpass lines, half rate (a power of two: masked) */
#define AP_MASK (AP_LEN - 1)

#define MIN_SIZE_Q8    56448        /* 5 ms = 220.5 frames (full rate), Q8 */
#define LOG2_MAX_Q16   304341       /* log2(125 ms / 5 ms): the largest size */
#define SPREAD         4            /* the diffuser's spread at blur 1: 4 x rebonze's size (rebonze: 8), */
#define BLOOM_Q8       1128960      /* at least 0.2 s (rebonze: 0.4 s), half-rate frames Q8 */
#define LOG2_RT0_Q16   (-152170)    /* log2(0.2 s) */
#define LOG2_RTK_Q16   473750       /* log2(150) */
#define HP_A           739          /* the echoes' high-pass at 160 Hz, 1-pole at 44.1 kHz, Q15 */
#define HP2_A          1460         /* the loop's, at 22.05 kHz */
#define SOFT_A         25843        /* (1 + 1/sqrt 3) / 2: the 2-tap softening of an interpolated read, Q15 */
#define SOFT_B         6925
#define SOFT2_A        30666        /* the same response below 10 kHz at 22.05 kHz (the tank's allpass reads) */
#define SOFT2_B        2102
#define IN_NORM        23170        /* 1/sqrt 2: L on the even channels, R on the odd, Q15 */
#define PARAM_COEF     1875         /* 1 - exp(-64 / (0.05 s x sr)): the 50 ms one-poles per block, Q16 */
#define DIP_SPACE      2398         /* a space change (Q16) moving the size by 1/8: the input side dips at once */
#define REST_BLOCKS    17           /* ~25 ms of a still space target: a dip to land on it */
#define DIP_GAP        32           /* blocks (~46 ms) after a dip before the next may start */
#define GLIDE_SNAP     64           /* the glided size lands on its target within 1/1024 frame (Q16) */
#define GLIDE_A        474          /* the tank's glide: a one-pole of 200 ms per block, 1 - 2^-(64 log2(e) / 8820) */
#define GLIDE_R        132          /* at most 24 semitones per second: 2^(24 x 64 / (12 x 44100)) - 1 per block (Q16) */
#define LFO_HZ_INC     6233059u     /* phase per block for 1 Hz */
#define QUIET_IN       2147         /* -120 dB, Q31 */
#define QUIET_TAIL     32           /* -114 dB: the output rows (Q23 sums of four lines) */
#define CLEAR_BYTES    65536        /* per block while the pool is cleared (about 256 cycles per sample) */
#define TONE_TOP       32896        /* P2 128 (Q16): the tone's top, then the grit */
#define DARK_K         16585        /* from P2 192 the tone falls back to 0 at 255: (65535 - p2) x 65535 / 16191, Q12 */
#define GRAIN          2048         /* the halo's grain, half-rate frames (93 ms; a power of two, of blocks) */
#define SH_STEP        1024         /* the halo's amount per block while it ramps (Q15: full in ~46 ms) */
#define SM_LEN         352          /* the halo's smear lines, half-rate frames (a multiple of HB past the longest) */
#define SM_CLEARS      (4 * SM_LEN / (2 * BLOCK))   /* the blocks that clear them (128 words each) as a grain fills */
#define SH_UP_A        19602        /* the halo source's two one-poles (Q15), up: 3.2 kHz (no aliasing: ~5 kHz after) */
#define SH_DN_A        29416        /* down: 8 kHz (~4 kHz after, as rebonze) */
#define CAL_RT         11010        /* log2 (1 / 0.89) (Q16): the decay measured 11 % short of its formula */
#define CAL_GRIT       2296         /* the grit's loss per pass at full grit (Q17 of the gain): 0.15 dB, given back */
#define CAL_GRIT_SP    2790         /* + 0.18 dB x space^2 */
#define CAL_TONE       350          /* the bright tone's loss per pass (the lines' interpolation): 0.023 dB x tone */
#define CAL_HALO       39190        /* the halo's loop (~60 ms: its latency, line 0), x log2(10^3) (Q16) */
#define CAL_SMEAR      26150        /* its smear's ring (~40 ms), x log2(10^3) (Q16) */
#define MEM_BYTES      OPZ_FX2_POOL_BYTES   /* 256 KB on FX1 and FX2 (about 230 KB used) */

/* The halo's modes (up, down): its source's one-poles, its injection's share and growth (share x grow, Q16), then
 * its lengthening, taken off the RT60 (log2, Q16), measured: g0 + g1 tone + space^8 (gg grit^2 + gd d (1 - d) - gs),
 * d the darkness from P2 192 to 255 (the grit folds the shifted tail back into the band, the less so the darker). */
static const uint16_t k_halo[2][8] = {
    { SH_UP_A, 18350, 14680, 7209, 10486, 28180, 6554, 3277 },        /* 0.28 x (1 + 0.8 u); x 1.08 .. 1.21 */
    { SH_DN_A, 19661, 31457, 15073, 15073, 19661, 9830, 15073 },      /* 0.30 x (1 + 1.6 u) */
};

/* rebonze Reverb8's seeded layout (seed 0x5eed1234) at 4 channels. Diffuser: per step, each channel's delay (Q16
 * of the total spread); its shuffles and polarity flips are in k_lanes. */

static const uint16_t k_step_delay[STEPS][N] = {
    { 2394, 8746, 20544, 24910 },
    { 2003, 7405, 9519, 14030 },
    { 1824, 2603, 5898, 8126 },
    { 205, 1634, 2915, 3140 },
};
/* Tank lines and allpasses, x size (Q16); echoes' times x size (Q16) and gains (Q15), left then right. */
static const uint32_t k_line[N] = { 67052, 83085, 94894, 118646 };
static const uint32_t k_ap[N] = { 9200, 8085, 7455, 7710 };
static const uint32_t k_er_time[2][TAPS] = { { 89569, 149261, 212333 }, { 119106, 180440, 239417 } };
static const int16_t k_er_gain[2][TAPS] = { { 26848, 16109, -9665 }, { 26827, 16165, 9630 } };
/* The RT60 gain's exponent per line: 3 log2(10) (line + allpass) / (22050 x 256) x 2^32 (sizes in half-rate frames). */
static const uint32_t k_gain_k[N] = { 8822, 10549, 11842, 14620 };
/* LFOs: rates x 0.7, 0.9, 1.1, 1.3 (Q15), start phases. */
static const uint16_t k_lfo_mul[N] = { 22938, 29491, 36045, 42598 };
static const uint32_t k_lfo_phase[N] = { 72548868u, 1274021168u, 1070638652u, 1545738228u };
/* The four further softenings of the diffuser's input, (SOFT_A + SOFT_B z^-1)^4 at 44.1 kHz, over the decimator's
 * pair average, times 1/sqrt 2 (the input vector's L, R, L, R): 3 taps at 22.05 kHz, Q15 (within 0.2 dB to 10 kHz). */
static const int16_t k_fir[3] = { 19806, 3691, -327 };
/* the halo's smear: three allpasses' delays (half-rate frames, multiples of HB: 4.4, 8.7, 14.5 ms; rebonze's 4.7, 8.3,
 * 13.9 ms) */
static const int16_t k_smear[3] = { 96, 192, 320 };
/* blur = (key & 7) / 7, Q16 (keys 0 .. 7 plain, 8 .. 15 halo up, 16 .. 23 down) */
static const uint16_t k_blur[8] = { 0, 9362, 18725, 28087, 37449, 46811, 56174, 65535 };
/* Per tone (33 points, 2 .. 16 kHz): the echoes' low-pass coefficient at 44.1 kHz (Q15); the loop's at 22.05 kHz
 * (capped at 0.45 x 22.05 kHz, as rebonze caps it), and its input's, x peak44 / peak22 x rebonze's 1 / the peak of the
 * loop's low-pass x high-pass at 44.1 kHz: the loop's peak gain is 1 (the one-pole high-pass loses about h / 2 in its
 * passband, twice as much at half rate), so the RT60 holds at the loop filters' peak; rebonze puts that compensation
 * in the line gains, clamped at 0.999 with it, which cut the longest dark decays by half. */
static const int16_t k_damp[33] = {
    8125, 8592, 9080, 9591, 10124, 10678, 11256, 11855, 12476, 13119, 13782, 14465,
    15167, 15886, 16621, 17371, 18132, 18903, 19681, 20463, 21246, 22027, 22802, 23567,
    24320, 25054, 25768, 26457, 27118, 27747, 28341, 28898, 29415,
};
static const int16_t k_damp2[27] = {   /* then 30829 (the cap): read at 25 x 0 */
    14235, 14931, 15644, 16375, 17119, 17877, 18645, 19421, 20202, 20985, 21767, 22545,
    23314, 24071, 24812, 25533, 26231, 26901, 27541, 28147, 28717, 29247, 29737, 30185,
    30590, 30829,
    30829,
};
static const int16_t k_damp2r[33] = {
    15713, 16402, 17111, 17834, 18570, 19321, 20079, 20845, 21616, 22387, 23156, 23919,
    24673, 25415, 26140, 26843, 27522, 28174, 28793, 29378, 29926, 30434, 30901, 31325,
    31707, 31931, 31931, 31931, 31932, 31931, 31933, 31932, 31931,
};
/* 1 / sqrt(1 + 0.5 e^2) for the echo amount e = 0 .. 1 (33 points, Q15): Blur keeps the level. */
static const int16_t k_echo_norm[33] = {
    32767, 32760, 32736, 32696, 32641, 32570, 32484, 32383, 32268, 32139, 31996, 31841,
    31673, 31494, 31304, 31104, 30894, 30675, 30448, 30213, 29972, 29724, 29470, 29212,
    28949, 28682, 28413, 28140, 27866, 27589, 27312, 27034, 26755,
};

/* ---- data ------------------------------------------------------------------------------------------------------ */

/* A delay line of int16 frames (Q15, the input at half scale): `len` frames in a circle, then GUARD frames
 * mirroring the first ones, so a block's run of reads or writes from any position stays contiguous. `pos`: the
 * frame this block's first sample goes to. */
typedef struct Line {
    int16_t *d;
    int32_t len;
    int32_t pos;
} Line;

/* The same for the tank's lines, 32-bit (Q23: a line's Q15 << 8): its tail decays far below 16 bits. */
typedef struct Line32 {
    int32_t *d;
    int32_t len;
    int32_t pos;
} Line32;

/* The input side's delays, set by space and blur (frames; Q8 for the sizes): the tail start and the echoes at
 * 44.1 kHz, the diffuser at 22.05 kHz. They jump at the bottom of a dip; the tank's lines glide instead. */
typedef struct Geo {
    int32_t spread, late_q8;        /* Q8: the spread at half rate, late at full rate */
    int32_t late;                   /* the tail start's delay */
    int32_t echo[2][TAPS];
    int32_t diff[STEPS][N];
} Geo;

/* The dips' echo gains, made once: per side and dip block, per frame, g0 | g1 and g2 x the envelope, Q15 (one row
 * more: the echo asm reads one past). */
typedef struct Tabs {
    int32_t echo[2][4][BLOCK + 1][2];
} Tabs;

/* Per block coefficients (Q15 unless said), kept while the smoothed parameters and the size don't move. */
typedef struct Coef {
    int32_t damp, damp2, damp2r, ap_g, gain[N];   /* the echoes' low-pass (44.1 kHz), the loop's (22.05 kHz), its input */
    int32_t diff_v, plain;          /* sqrt(blur), sqrt(1 - blur) / sqrt 2 */
    int32_t er_level;
    int32_t wet;                    /* wet x 2 / 8 */
    int32_t depth;                  /* the lines' modulation depth, half-rate frames Q16 */
    uint32_t rate;                  /* the LFOs' rate, Hz Q16 */
    int32_t halo;                   /* the halo's injection at full amount (Q14) */
    int32_t smear;                  /* its allpasses' gain */
    int32_t sp, co, bl, size, hm;   /* what they were computed for (hm: the halo's mode while it sounds) */
    int32_t lrt;                    /* log2 of the RT60 (Q16) */
} Coef;

/* The halo's state (the asm reads the first fields at fixed offsets). */
typedef struct Halo {
    Line32 l;                       /* 0 .. 8: its source, the tank's mixdown low-passed (Q23) */
    int32_t mode;                   /* 12: 0 off, 1 up, 2 down */
    int32_t win;                    /* 16: the heads' windows at the block's start, B | A (Q14 x the injection) */
    int32_t ph;                     /* 20: head A's phase in its grain (frames) */
    int32_t dwin;                   /* 24: the windows' step per frame */
    int32_t amt;                    /* its amount (Q15), ramped */
    int32_t fill;                   /* blocks to fill before it ramps in */
    int32_t lp[2];                  /* the source's low-passes */
    int32_t *sm;                    /* the smear: the heads' output and the three allpasses', SM_LEN frames each */
    int32_t sm_pos;                 /* their write position (a multiple of HB) */
} Halo;

/* Everything but the 200-byte state, at the start of the pool. The input lines run at 44.1 kHz, the diffuser's banks,
 * the tank and its allpasses at 22.05 kHz. Bank 0 holds the diffuser's input, whose four channels are L, R, L, R:
 * two lines, read at the four channels' delays. */
typedef struct Ctl {
    union {
        struct {
            Line in[2], bank0[2], bank[STEPS - 1][N];
        };
        Line lines[4 + (STEPS - 1) * N];  /* all of them, in that order */
    };
    Line32 tank[N];
    int32_t *ap;                    /* N allpass lines of AP_LEN, Q23 */
    int32_t ap_pos;
    Tabs *tabs;
    Geo geo;                        /* the input side's delays */
    int32_t space_g, blur_g;        /* the targets geo was made for */
    int32_t space_p, still;         /* the last block's space target, and blocks it stayed */
    int32_t dip, gap;               /* the input side's dip: its block, 1 .. 4 (0: none); blocks before the next */
    int32_t gsz;                    /* the tank's glided size, half-rate frames Q16 */
    int32_t tsz, room_t;            /* its target, and the room target (the size's exponent, Q16) */
    int32_t tsz_space;              /* the space target the room target was made for */
    int32_t ld[N];                  /* each tank line's delay at the end of the last block, frames Q16 */
    int32_t lt[N], apt[N];          /* the lines' and allpasses' delays for gsz (frames Q16, frames) */
    int32_t apd[N];                 /* each tank allpass's delay, frames */
    int32_t ap_turn;                /* the line whose allpass may move this block: ap_turn & 3 */
    int32_t coef_skip;              /* the coefficients were made last block (while they move: every other block) */
    int32_t space_s, color_s, blur_s;   /* smoothed parameters, Q16 */
    Coef k;
    int32_t mod[N];                 /* each line's modulation at the end of the last block, half-rate frames Q16 */
    uint32_t lfo[N];                /* LFO phases */
    int32_t lp[N], hp[N];           /* the loop's filters, Q23 (a line's Q15 << 8) */
    int32_t soft_ap[N];             /* the allpass reads' softening: the previous read */
    int32_t soft_tail[2], soft_echo[2];   /* the same for the tail start and the echoes, L and R */
    int32_t er_lp[2], er_hp[2];     /* the echoes' filters, Q23 */
    int32_t gain_l, gain_r;         /* output gains at the end of the last block, Q31 (-1: none yet) */
    int32_t row_l, row_r;           /* the tank's last half-rate output (the interpolation's start) */
    int32_t dg_l, dg_r;             /* this block's output gain steps (after row_l, row_r: the output asm reads them) */
    int32_t gl_to, gr_to;           /* this block's output gain targets */
    int32_t echo_on;                /* the scratch's echoes were written last block (else they are 0) */
    int32_t quiet;                  /* frames of silence in and out */
    int32_t sleeping;
    int32_t started;
    Halo ha;
    uint32_t grit[2 + N];           /* the hold: its phase, increment per half-rate frame (0: off), the held writes */
} Ctl;

/* One block's intermediate signals, after Ctl. */
typedef struct Scratch {
    int32_t pk[BLOCK];              /* the softened tail start, L | R (low | high half) */
    int32_t pk2[4 + HB];            /* the same at half rate, after the FIR's history */
    int32_t echo[2][BLOCK];         /* the filtered echoes x their level, Q23 */
    int16_t v[N][HB];               /* the diffuser's output (half rate) */
    int32_t tin[N][HB];             /* the tank's input: the blur blend, Q23 */
    int32_t o[N][HB];               /* the lines after their filters, Q23 */
} Scratch;

typedef struct State {
    uint8_t *mem;                   /* the pool (NULL on master and tape) */
    Ctl *c;                         /* set up on the first render */
    uint32_t used;                  /* bytes the layout takes */
    uint32_t cleared;               /* bytes cleared so far */
    int32_t track;
#if defined(SPACE_ARM)
    int32_t armed;                  /* 0 idle; the first note: 1 a white key (the timing read), 2 a black key (not) */
    int32_t key;                    /* the last note's key */
    int32_t space_a;                /* SPACE_MODES 2: the space held, + 1 (0: not yet) */
#endif
#if defined(SPACE_TRIP)
    int32_t beep;                   /* blocks of beep left */
    int32_t beep_hi;                /* the slow block was clearing the pool */
#endif
#if defined(SPACE_METER)
    uint32_t meter_worst;           /* the slowest block since the last note, cycles */
    int32_t meter_shown;            /* the key written into the FX timing, plus 1 (0: none yet) */
#endif
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");
_Static_assert(SM_CLEARS * 2 * BLOCK == 4 * SM_LEN && SM_CLEARS <= GRAIN / HB, "the smear clears in whole blocks");

static const ModuleCallbackInterface *s_cb;
#if defined(SPACE_MODES)
static int32_t s_mode;                                       /* the diagnostic's mode (one track at a time) */
#endif

/* ---- arithmetic ------------------------------------------------------------------------------------------------ */

#define INLINE static inline __attribute__((always_inline))
/* Rare per-block or one-off code, compiled for size (the slot is 10 KB). */
#if defined(__GNUC__) && !defined(__clang__)
/* Loops GCC must not turn into memcpy or memset calls (there are none on the device): COLD's, NO_LIBCALLS' */
#define SMALL __attribute__((optimize("Os", "no-tree-loop-distribute-patterns")))
#define COLD static __attribute__((noinline)) SMALL
#define NO_LIBCALLS static __attribute__((noinline, optimize("no-tree-loop-distribute-patterns")))
#else
#define SMALL
#define COLD static __attribute__((noinline))
#define NO_LIBCALLS static __attribute__((noinline))
#endif

/* Clears n words, a store a cycle (opz_clear's bytes are volatile: 1408 of them cost a block 40 cycles a sample). */
NO_LIBCALLS void clear32(void *p, int32_t n)
{
    for (int32_t i = 0; i < n; i++) ((int32_t *)p)[i] = 0;
}

/* A silent block. */
#define silence(dst) clear32(dst, 2 * BLOCK)

#if !ASM_ON(14) && defined(__bfin__)
#define MULFN static __attribute__((noinline))   /* out of line: the C build's multiplies fit the slot */
#else
#define MULFN INLINE
#endif
#if !ASM_ON(14) && defined(__bfin__)
/* The device's C build (SPACE_NO_ASM) without 64-bit products (they outgrow the slot): c d = 2^16 c dh + c dl, d's
 * halves signed and unsigned, so floor(sum c d / 2^15) = sum 2 c dh + floor(sum c dl / 2^15), the last one from each
 * product's floor plus its remainders' sum. The same bits as the dual MAC for 16-bit c (not -32768 with dh -32768). */
INLINE int32_t prod_lo(int32_t c, int32_t d) { return c * (int32_t)(d & 0xffff); }
INLINE int32_t prod_hi(int32_t c, int32_t d) { return ((int32_t)(int16_t)c * (int16_t)(d >> 16)) << 1; }
INLINE int32_t mul_lo15(int32_t c, int32_t d) { return prod_hi(c, d) + (prod_lo(c, d) >> 15); }
INLINE int32_t floor3(int32_t p0, int32_t p1, int32_t p2)
{
    return (p0 >> 15) + (p1 >> 15) + (p2 >> 15) + (((p0 & 0x7fff) + (p1 & 0x7fff) + (p2 & 0x7fff)) >> 15);
}
#endif

/* (c x d) >> 15 for a Q15 coefficient c (0 .. 32767) held in the high half of `ch`, and any d: 32 x 16, three
 * instructions. */
MULFN int32_t mulh(int32_t ch, int32_t d)
{
#if ASM_ON(14)
    fract32 r;
    __asm__("A1 = %1.H * %2.L (M), A0 = %1.H * %2.H;\n\tA1 = A1 >>> 15;\n\t%0 = (A0 += A1);"
            : "=d"(r) : "d"(ch), "d"(d) : "A0", "A1");
    return r;
#elif defined(__bfin__)
    return mul_lo15(ch >> 16, d);
#else
    return (int32_t)(((int64_t)(ch >> 16) * d) >> 15);
#endif
}

INLINE int32_t mulq(int32_t c, int32_t d) { return mulh(c << 16, d); }

/* Dot products of Q15 coefficients (0 .. 32767, packed two to a register: lo, hi) with any int32 values, with one
 * floor at the end: floor((c1 d1 + c2 d2 [+ c3 d3]) / 2^15). Each term is one dual-MAC instruction (the
 * coefficient times the value's high half, signed, and its low half, unsigned), then a shift and an add. */
#if ASM_ON(14)
/* c1 = k.L, c2 = k.H */
MULFN int32_t dot2(int32_t k, int32_t d1, int32_t d2)
{
    fract32 r;
    __asm__("A1 = %1.L * %2.L (M), A0 = %1.L * %2.H;\n\t"
            "A1 += %1.H * %3.L (M), A0 += %1.H * %3.H;\n\t"
            "A1 = A1 >>> 15;\n\t%0 = (A0 += A1);"
            : "=d"(r) : "d"(k), "d"(d1), "d"(d2) : "A0", "A1");
    return r;
}
/* c1 = k.L, c2 = k.H, c3 = k3.L */
MULFN int32_t dot3(int32_t k, int32_t d1, int32_t d2, int32_t k3, int32_t d3)
{
    fract32 r;
    __asm__("A1 = %1.L * %2.L (M), A0 = %1.L * %2.H;\n\t"
            "A1 += %1.H * %3.L (M), A0 += %1.H * %3.H;\n\t"
            "A1 += %4.L * %5.L (M), A0 += %4.L * %5.H;\n\t"
            "A1 = A1 >>> 15;\n\t%0 = (A0 += A1);"
            : "=d"(r) : "d"(k), "d"(d1), "d"(d2), "d"(k3), "d"(d3) : "A0", "A1");
    return r;
}
/* The Hermite's c1 d1 - c2 d2 + c3 d3: c1 in a low half, c2 and c3 in high halves */
MULFN int32_t dot3s(int32_t c1, int32_t d1, int32_t c2, int32_t d2, int32_t c3, int32_t d3)
{
    fract32 r;
    __asm__("A1 = %1.L * %2.L (M), A0 = %1.L * %2.H;\n\t"
            "A1 -= %3.H * %4.L (M), A0 -= %3.H * %4.H;\n\t"
            "A1 += %5.H * %6.L (M), A0 += %5.H * %6.H;\n\t"
            "A1 = A1 >>> 15;\n\t%0 = (A0 += A1);"
            : "=d"(r) : "d"(c1), "d"(d1), "d"(c2), "d"(d2), "d"(c3), "d"(d3) : "A0", "A1");
    return r;
}
/* c (Q15) in the low half of k times d: floor(c d / 2^15) */
MULFN int32_t mulL(int32_t k, int32_t d)
{
    fract32 r;
    __asm__("A1 = %1.L * %2.L (M), A0 = %1.L * %2.H;\n\tA1 = A1 >>> 15;\n\t%0 = (A0 += A1);"
            : "=d"(r) : "d"(k), "d"(d) : "A0", "A1");
    return r;
}
#elif defined(__bfin__)
MULFN int32_t dot2(int32_t k, int32_t d1, int32_t d2)
{
    const int32_t c1 = (int16_t)k, c2 = k >> 16;
    return prod_hi(c1, d1) + prod_hi(c2, d2) + floor3(prod_lo(c1, d1), prod_lo(c2, d2), 0);
}
MULFN int32_t dot3(int32_t k, int32_t d1, int32_t d2, int32_t k3, int32_t d3)
{
    const int32_t c1 = (int16_t)k, c2 = k >> 16, c3 = (int16_t)k3;
    return prod_hi(c1, d1) + prod_hi(c2, d2) + prod_hi(c3, d3) +
           floor3(prod_lo(c1, d1), prod_lo(c2, d2), prod_lo(c3, d3));
}
MULFN int32_t dot3s(int32_t c1, int32_t d1, int32_t c2, int32_t d2, int32_t c3, int32_t d3)
{
    const int32_t a = (int16_t)c1, b = c2 >> 16, e = c3 >> 16;
    return prod_hi(a, d1) - prod_hi(b, d2) + prod_hi(e, d3) + floor3(prod_lo(a, d1), -prod_lo(b, d2), prod_lo(e, d3));
}
MULFN int32_t mulL(int32_t k, int32_t d) { return mul_lo15((int16_t)k, d); }
#else
MULFN int32_t dot2(int32_t k, int32_t d1, int32_t d2)
{
    return (int32_t)(((int64_t)(k & 0xffff) * d1 + (int64_t)((uint32_t)k >> 16) * d2) >> 15);
}
MULFN int32_t dot3(int32_t k, int32_t d1, int32_t d2, int32_t k3, int32_t d3)
{
    return (int32_t)(((int64_t)(k & 0xffff) * d1 + (int64_t)((uint32_t)k >> 16) * d2 + (int64_t)(k3 & 0xffff) * d3)
                     >> 15);
}
MULFN int32_t dot3s(int32_t c1, int32_t d1, int32_t c2, int32_t d2, int32_t c3, int32_t d3)
{
    return (int32_t)(((int64_t)c1 * d1 - (int64_t)(c2 >> 16) * d2 + (int64_t)(c3 >> 16) * d3) >> 15);
}
MULFN int32_t mulL(int32_t k, int32_t d) { return (int32_t)(((int64_t)(k & 0xffff) * d) >> 15); }
#endif
/* Two Q15 coefficients in one register: lo in the low half, hi in the high one. */
INLINE int32_t pack2(int32_t lo, int32_t hi) { return (int32_t)(((uint32_t)hi << 16) | ((uint32_t)lo & 0xffff)); }

/* a x b for two 16-bit values, as an int32 (one instruction) */
INLINE int32_t mul16i(int32_t a, int32_t b) { return (int32_t)(int16_t)a * (int16_t)b; }

INLINE int32_t sat16(int32_t x) { return opz_shl_q31(x, 16) >> 16; }
/* The tank (Q23) within +-2^26: 16 x the input's full scale, safe in the Hermite's sums. */
INLINE int32_t sat_tank(int32_t x) { return opz_shl_q31(x, 5) >> 5; }
/* rebonze's softening of an interpolated read, A x + B z with A + B = 1: x - B (x - z), one multiply */
INLINE int32_t soften16(int32_t x, int32_t z) { return x - ((mul16i(SOFT_B, x - z) + (1 << 14)) >> 15); }

static inline int32_t clampi(int32_t x, int32_t lo, int32_t hi) { return x < lo ? lo : x > hi ? hi : x; }
static inline int32_t maxi(int32_t a, int32_t b) { return a > b ? a : b; }
static inline int32_t mini(int32_t a, int32_t b) { return a < b ? a : b; }
static inline int32_t absi(int32_t a) { return a < 0 ? -a : a; }
/* floor(a k / 2^16) for a 16-bit k, exactly, inline: mulu's for small constants. */
static inline uint32_t mulk(uint32_t a, uint32_t k) { return (a >> 16) * k + (((a & 0xffffu) * k) >> 16); }
/* Per-block maths, out of line (the slot is 10 KB). */
static __attribute__((noinline)) uint32_t mulu(uint32_t a, uint32_t b) { return opz_mul_u32_shr16(a, b); }
static __attribute__((noinline)) uint32_t exp2q(int32_t x) { return opz_exp2_q16(x); }
static __attribute__((noinline)) fract32 mulq31(fract32 a, fract32 b) { return opz_mul_q31(a, b); }

/* A 33-point table at x (Q16, 0 .. 65535). */
static int32_t table33(const int16_t *t, int32_t x)
{
    int32_t i = x >> 11, f = x & 2047;
    return t[i] + (((t[i + 1] - t[i]) * f) >> 11);
}

/* floor(sqrt(x)) */
static uint32_t isqrt(uint32_t x)
{
    uint32_t r = 0, b = 1u << 30;
    while (b > x) b >>= 2;
    while (b) {
        if (x >= r + b) {
            x -= r + b;
            r = (r >> 1) + b;
        } else {
            r >>= 1;
        }
        b >>= 2;
    }
    return r;
}

/* ---- lines ----------------------------------------------------------------------------------------------------- */

/* The first frame of a block's run `delay` frames behind this block's first write. */
static inline const int16_t *run_at(const Line *l, int32_t delay)
{
    int32_t r = l->pos - delay;
    if (r < 0) r += l->len;
    return l->d + r;
}

static inline int16_t *run_w(const Line *l) { return l->d + l->pos; }

/* After a block's run was written at pos (into the guard past the end): the wrapped frames go back to the start,
 * or frames written at the start are mirrored into the guard. */
static void fixup(Line *l, int32_t n)
{
    int32_t len = l->len, pos = l->pos, end = pos + n;
    int16_t *d = l->d;
    if (end > len) {
        for (int32_t i = len; i < end; i++) d[i - len] = d[i];
    } else if (pos < GUARD) {
        int32_t e = end < GUARD ? end : GUARD;
        for (int32_t i = pos; i < e; i++) d[len + i] = d[i];
    }
}

static inline __attribute__((always_inline)) void advance(Line *l, int32_t n)
{
    int32_t p = l->pos + n;
    l->pos = p >= l->len ? p - l->len : p;
}

static inline const int32_t *run_at32(const Line32 *l, int32_t delay)
{
    int32_t r = l->pos - delay;
    if (r < 0) r += l->len;
    return l->d + r;
}

static __attribute__((noinline)) void fixup32(Line32 *l)
{
    int32_t len = l->len, pos = l->pos, end = pos + HB;
    int32_t *d = l->d;
    if (end > len) {
        for (int32_t i = len; i < end; i++) d[i - len] = d[i];
    } else if (pos < GUARD) {
        int32_t e = end < GUARD ? end : GUARD;
        for (int32_t i = pos; i < e; i++) d[len + i] = d[i];
    }
}

static inline __attribute__((always_inline)) void advance32(Line32 *l)
{
    int32_t p = l->pos + HB;
    l->pos = p >= l->len ? p - l->len : p;
}

/* ---- geometry -------------------------------------------------------------------------------------------------- */

static int32_t round8(int32_t q8) { return (q8 + 128) >> 8; }

/* The room for a space (both Q16, 0 .. 1): the size's exponent, bent above the space (rebonze's room is the space):
 * 1 - (1 - space)^2 = space + space (1 - space) (56 ms at P1 128, rebonze's 25 ms). */
static int32_t room(int32_t space)
{
    return space + (int32_t)(((uint32_t)space * (uint32_t)(65536 - space)) >> 16);
}

/* The size for a room (Q16, 0 .. 1): 5 .. 125 ms, 44.1 kHz frames Q8. */
static int32_t size1_q8(int32_t room)
{
    return (int32_t)mulu(MIN_SIZE_Q8, exp2q((int32_t)mulu((uint32_t)room, LOG2_MAX_Q16)));
}

/* The lines' lengths for the largest size (125 ms) and rebonze's spread (8 x its half; ours is 4): the inputs (the
 * longest echo + BLOCK + 4), bank 0 (its longest step delays: channels 0, 2 on L, 1, 3 on R) and the banks (step
 * delay + HB + 4), the tank (line + 160): as lens() makes them (checked off the device). */
static const uint16_t k_len[4 + (STEPS - 1) * N + N] = {
    20206, 20206, 6948, 8417, 709, 2527, 3238, 4756, 649, 911, 2020, 2770, 104, 585, 1016, 1092,
    2980, 3654, 4150, 5149,
};

/* The input side's delays for a space and a blur: on rebonze's size (the space unbent: the bent size is the tank's
 * only), the spread at blur 1 SPREAD x the size, at least BLOOM_Q8. */
COLD void geometry(Geo *g, int32_t space, int32_t blur)
{
    int32_t size1 = size1_q8(space);                                                                  /* 44.1 kHz */
    int32_t size = size1 >> 1;                                                                        /* 22.05 kHz */
    int32_t lo = size >> 2, hi = maxi(size * SPREAD, BLOOM_Q8);
    int32_t spread = lo + (int32_t)mulu((uint32_t)(hi - lo), (uint32_t)blur);
    int32_t late = (size1 >> 2) + (int32_t)mulu((uint32_t)size1, (uint32_t)(65536 - blur) * 3 / 2) + 256;
    g->spread = spread;
    g->late_q8 = late;
    g->late = mini(round8(late), k_len[0] - BLOCK - 2) - 1;   /* late: 1 ms at least */
    for (int s = 0; s < 2; s++)
        for (int k = 0; k < TAPS; k++)
            g->echo[s][k] = mini(round8((int32_t)mulu((uint32_t)size1, k_er_time[s][k])), k_len[0] - BLOCK - 2);
    for (int st = 0; st < STEPS; st++)
        for (int ch = 0; ch < N; ch++) {
            int32_t len = k_len[st ? st * N + ch : 2 + (ch & 1)];
            g->diff[st][ch] = mini(round8((int32_t)mulk((uint32_t)spread, k_step_delay[st][ch])), len - HB - 2);
        }
}

/* A tank line's delay for the glided size (frames Q16), and its allpass's (frames). */
static int32_t line_q16(const Ctl *c, int ch)
{
    return mini((int32_t)mulu((uint32_t)c->gsz, k_line[ch]), (c->tank[ch].len - HB - 64) << 16);   /* >= 112 frames */
}

static int32_t ap_frames(const Ctl *c, int ch)
{
    return mini((int32_t)((mulk((uint32_t)c->gsz, k_ap[ch]) + 32768u) >> 16), AP_LEN - 1);   /* 12 frames at least */
}

/* The tank's lines' and allpasses' delays for the glided size. */
static void targets(Ctl *c)
{
    for (int ch = 0; ch < N; ch++) {
        c->lt[ch] = line_q16(c, ch);
        c->apt[ch] = ap_frames(c, ch);
    }
}

/* ---- layout ---------------------------------------------------------------------------------------------------- */

static int16_t *take(uint8_t **p, int32_t frames)
{
    int16_t *d = (int16_t *)*p;
    *p += ((uint32_t)frames * 2 + 3) & ~3u;
    return d;
}

static void line(Line *l, uint8_t **p, int32_t len)
{
    l->len = len;
    l->d = take(p, len + GUARD);
}

static void line32(Line32 *l, uint8_t **p, int32_t len)
{
    l->len = len;
    l->d = (int32_t *)*p;
    *p += (uint32_t)(len + GUARD) * 4;
}


#if !defined(__bfin__)
static int32_t lens(int i)
{
    int32_t smax1 = (int32_t)mulu(MIN_SIZE_Q8, exp2q(LOG2_MAX_Q16)), smax = smax1 >> 1;   /* Q8, full and half rate */
    int32_t spread = smax << 3;
    if (i < 2) return (int32_t)mulu((uint32_t)smax1, k_er_time[1][2]) / 256 + BLOCK + 4;
    if (i < 4) return (int32_t)mulu((uint32_t)spread, k_step_delay[0][i]) / 256 + HB + 4;
    if (i < 4 + (STEPS - 1) * N) return (int32_t)mulu((uint32_t)spread, k_step_delay[i / N][i % N]) / 256 + HB + 4;
    return (int32_t)mulu((uint32_t)smax, k_line[i % N]) / 256 + 160;
}
#endif

/* The lines for the largest size, on FX1 and FX2 alike. Returns the bytes used. */
COLD uint32_t layout(State *s)
{
    uint8_t *p = s->mem;
    Ctl *c = (Ctl *)p;
    clear32(c, sizeof(Ctl) / 4);
    p += (sizeof(Ctl) + 3) & ~3u;
    p += (sizeof(Scratch) + 3) & ~3u;
    c->tabs = (Tabs *)p;
    p += sizeof(Tabs);
#if !defined(__bfin__)
    for (int i = 0; i < (int)(sizeof k_len / sizeof k_len[0]); i++)
        if (lens(i) != k_len[i]) __builtin_trap();
#endif
    for (int i = 0; i < 4 + (STEPS - 1) * N; i++) line(&c->lines[i], &p, k_len[i]);
    for (int ch = 0; ch < N; ch++) line32(&c->tank[ch], &p, k_len[4 + (STEPS - 1) * N + ch]);
    c->ap = (int32_t *)p;
    p += N * AP_LEN * 4;
    p += 4;                                          /* the source's kernel writes a frame before its run */
    line32(&c->ha.l, &p, GRAIN + 2 * HB);
    c->ha.sm = (int32_t *)p;
    p += (4 * SM_LEN + 1) * 4;                       /* the kernels read a frame past */
#if !defined(__bfin__)
    if (p - s->mem > MEM_BYTES) __builtin_trap();    /* the same constants on the device: checked here */
#endif
    return (uint32_t)(p - s->mem);
}

/* ---- entry points ---------------------------------------------------------------------------------------------- */

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = MEM_BYTES;
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2;
    (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->track = (int32_t)track;
    if (track == OPZ_TRACK_FX1 || track == OPZ_TRACK_FX2) s->mem = mem;   /* MEM_BYTES */
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)velocity;
    (void)params;
    State *s = state;
#if !defined(SPACE_METER)
    /* as TE's delay and fdnreverb: the flag (the timing key's LED) on every note, the plug switch's 255 included */
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_HAS_FX_TIMING, s->track), 1);
#endif
    if (note < 53 || note > 76) return;
#if defined(SPACE_ARM)
    if (!s->armed) {
#if defined(SPACE_KEY)
        s->armed = 1;                                        /* the timing never read: no A/B */
#else
        int32_t n = note - 48;                               /* 5 .. 28: its pitch class without a division */
        while (n >= 12) n -= 12;
        s->armed = (0x54a >> n) & 1 ? 2 : 1;                 /* C#, D#, F#, G#, A# */
#endif
#if defined(SPACE_MODES)
        const int32_t k = note - 53;
        s_mode = (k & 1) || k > 6 ? 1 : (k >> 1) + 1;        /* keys 0, 2, 4, 6: modes 1 .. 4 */
#endif
    }
    s->key = note - 53;
#endif
#if defined(SPACE_METER)
    s->meter_worst = 0;                                      /* a note restarts the meter */
    s->meter_shown = 0;
    return;
#endif
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_FX_TIMING, s->track), note - 53);
}

void onNoteOff(int note, void *state)
{
    (void)note;
    (void)state;
}

/* ---- DSP stages: each runs a block ------------------------------------------------------------------------------- */

#if ASM_ON(0)
/* Both sides: 4 bundles per frame, the inputs' high halves packed and halved (in >> 17), stored as L and R; loud
 * when a frame is outside 0 and -1 (the halves' running max above 0 or min below -1). The last frame is peeled: no
 * read past the input. */
int32_t space_write(const fract32 *in, int16_t *wl, int16_t *wr);
__asm__(".section .text.space_write,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _space_write, STT_FUNC\n"
        "_space_write:\n"
        "\t[--SP] = (R7:6);\n"
        "\tI0 = R0;\n\tR0 += 4;\n\tI1 = R0;\n\tP0 = R1;\n\tI2 = R2;\n"
        "\tM0 = 8 (X);\n\tR6 = 0;\n\tR7 = -1;\n\tP1 = 63 (X);\n"
        "\tMNOP || R0 = [I0 ++ M0] || R1 = [I1 ++ M0];\n"
        "\tLSETUP(1f, 2f) LC0 = P1;\n"
        "1:\tR2 = PACK(R1.H, R0.H) || R0 = [I0 ++ M0] || R1 = [I1 ++ M0];\n"
        "\tR2 = R2 >>> 1 (V);\n"
        "\tR6 = MAX(R6, R2) (V) || W[P0++] = R2 || NOP;\n"
        "2:\tR7 = MIN(R7, R2) (V) || W[I2++] = R2.H || NOP;\n"
        "\tR2 = PACK(R1.H, R0.H);\n"
        "\tR2 = R2 >>> 1 (V);\n"
        "\tR6 = MAX(R6, R2) (V) || W[P0++] = R2 || NOP;\n"
        "\tR7 = MIN(R7, R2) (V) || W[I2++] = R2.H || NOP;\n"
        "\tR7 = ~R7;\n\tR0 = R6 | R7;\n"
        "\t(R7:6) = [SP++];\n"
        "\tRTS;\n"
        "\t.size _space_write, . - _space_write\n"
        "\t.text\n");
#endif

/* The input (both sides, L R interleaved) into the input lines, at half scale (Q15); non-zero if not silent. */
static __attribute__((noinline)) int32_t stage_write(Ctl *c, const fract32 *in)
{
    int32_t loud = 0;
#if ASM_ON(0)
    loud = space_write(in, run_w(&c->in[0]), run_w(&c->in[1]));
#else
    for (int s = 0; s < 2; s++) {
        int16_t *w = run_w(&c->in[s]);
        for (int t = 0; t < BLOCK; t++) {
            int32_t v = in[2 * t + s] >> 17;
            w[t] = (int16_t)v;
            loud |= v ^ (v >> 31);
        }
    }
#endif
    fixup(&c->in[0], BLOCK);
    fixup(&c->in[1], BLOCK);
    return loud;
}

/* The tail start, softened, both sides at once into pk (L | R), from the runs l and r; z: the sides' last frames
 * (Ctl's soft_tail). soften16(x, z) = floor((A x + B z + 16383) / 2^15) (A + B = 2^15). */
#if ASM_ON(1)
/* 3 bundles per frame: A x and B z for both sides on the dual MAC (fractional: x 2), then + 2 x 16383 and both
 * halves out truncated (bits 31 .. 16); z is the frame before x (the runs are contiguous), the first frame's from the
 * state. Reads two frames past the runs (unused, inside their lines' guards). */
void space_soften(const int16_t *l, const int16_t *r, int32_t *pk, const int32_t *z);
__asm__(".section .text.space_soften,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _space_soften, STT_FUNC\n"
        "_space_soften:\n"
        "\t[--SP] = (R7:5);\n"
        "\tI0 = R0;\n\tI2 = R0;\n\tI1 = R1;\n\tI3 = R1;\n\tP0 = R2;\n"
        "\tP1 = [SP + 24];\n"
        "\tR5.L = 25843;\n\tR5.H = 6925;\n"
        "\tR6.L = 1;\n\tR6.H = 1;\n"
        "\tR7.H = 16383;\n"
        "\tR1 = [P1];\n\tR2 = [P1 + 4];\n\tR1 = PACK(R2.L, R1.L);\n"
        "\tR0.L = W[I0++];\n\tR0.H = W[I1++];\n"
        "\tP2 = 64 (X);\n"
        "\tA1 = R5.L * R0.H, A0 = R5.L * R0.L || R0.L = W[I0++] || NOP;\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        "1:\tA1 += R5.H * R1.H, A0 += R5.H * R1.L || R0.H = W[I1++] || R1.L = W[I2++];\n"
        "\tR3.H = (A1 += R7.H * R6.H), R3.L = (A0 += R7.H * R6.L) (T) || R1.H = W[I3++] || NOP;\n"
        "2:\tA1 = R5.L * R0.H, A0 = R5.L * R0.L || R0.L = W[I0++] || [P0++] = R3;\n"
        "\t(R7:5) = [SP++];\n"
        "\tRTS;\n"
        "\t.size _space_soften, . - _space_soften\n"
        "\t.text\n");
#endif

/* One side's echoes: e = (g0 e0 + g1 e1 + g2 e2) >> 15, es = soften16(e, ze) << 8, the low-pass and high-pass
 * (Q23), x their level, into eo. The gains come in rows (g0 | g1, g2), one per frame in a dip (the envelope in them),
 * else one row for the block. st = soft_echo[s] (ze), then er_lp[s], er_hp[s] (stride 8 bytes); k = the rows, the
 * stride between rows' second and next first words (bytes: -4 for one row, +4 for one per frame), SOFT_B | 16384, 1,
 * the low-pass's 1 - d | d, the high-pass's, the level (high half). */
#if ASM_ON(2)
/* 23 bundles per frame: the taps through P0 .. P2, the gains through I1 and the coefficients through P3, reloaded
 * beside the ALU, soften16's
 * (int16)(e - ze) as the low half of the difference; the frame goes out in the next frame's first bundle. Reads one
 * frame past each tap's run (unused, inside the line's guard). */
void space_echo(const int16_t *e0, const int16_t *e1, const int16_t *e2, int32_t *eo, int32_t *st, const int32_t *k);
__asm__(".section .text.space_echo,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _space_echo, STT_FUNC\n"
        "_space_echo:\n"
        "\t[--SP] = (R7:4, P5:3);\n"
        "\tP0 = R0;\n\tP1 = R1;\n\tP2 = R2;\n"
        "\tR0 = [SP + 40];\n\tI0 = R0;\n"
        "\tP4 = [SP + 44];\n\tP3 = [SP + 48];\n"
        "\tR3 = [P3];\n\tI1 = R3;\n\tR3 = [P3 + 4];\n\tM1 = R3;\n"
        "\tR5 = [P4];\n\tR6 = [P4 + 8];\n\tR7 = [P4 + 16];\n"
        "\tR3 = [I1++];\n"
        "\tR0 = W[P0++] (X);\n\tR1 = W[P1++] (X);\n\tR2 = W[P2++] (X);\n"
        "\tP5 = 64 (X);\n"
        "\tA0 = R3.L * R0.L (IS);\n"
        "\tLSETUP(1f, 2f) LC0 = P5;\n"
        "1:\tA0 += R3.H * R1.L (IS) || R4 = [I1 ++ M1] || NOP;\n"          /* the taps */
        "\tR0 = (A0 += R4.L * R2.L) (IS) || R3 = [P3 + 8] || NOP;\n"
        "\tR2 = R0 >>> 15 || R4 = [P3 + 12] || NOP;\n"                       /* e */
        "\tR1 = R2 - R5 (NS);\n"                                             /* soften16 */
        "\tA0 = R3.L * R1.L (IS);\n"
        "\tR4 = (A0 += R3.H * R4.L) (IS) || R3 = [P3 + 16] || NOP;\n"
        "\tR4 = R4 >>> 15;\n"
        "\tR4 = R2 - R4 (S) || R1 = W[P1++] (X) || NOP;\n"
        "\tR5 = R0 >>> 15 || R0 = W[P0++] (X) || NOP;\n"                     /* ze = e */
        "\tR4 = R4 << 8;\n"
        "\tA1 = R3.L * R6.L (M), A0 = R3.L * R6.H || R2 = W[P2++] (X) || NOP;\n"   /* low-pass */
        "\tA1 += R3.H * R4.L (M), A0 += R3.H * R4.H || R3 = [P3 + 20] || NOP;\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR6 = (A0 += A1);\n"
        "\tA1 = R3.L * R7.L (M), A0 = R3.L * R7.H;\n"                        /* high-pass */
        "\tA1 += R3.H * R6.L (M), A0 += R3.H * R6.H || R3 = [P3 + 24] || NOP;\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR7 = (A0 += A1);\n"
        "\tR4 = R6 - R7 (S);\n"                                              /* x the level */
        "\tA1 = R3.H * R4.L (M), A0 = R3.H * R4.H || R3 = [I1++] || NOP;\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR4 = (A0 += A1);\n"
        "2:\tA0 = R3.L * R0.L (IS) || [I0++] = R4 || NOP;\n"
        "\t[P4] = R5;\n\t[P4 + 8] = R6;\n\t[P4 + 16] = R7;\n"
        "\t(R7:4, P5:3) = [SP++];\n"
        "\tRTS;\n"
        "\t.size _space_echo, . - _space_echo\n"
        "\t.text\n");
#else
/* The C reference: gains from rows of g0 | g1, g2, `gs` words apart (0: one row for the block). */
static void side(Ctl *c, Scratch *x, int s, const int32_t *g, int32_t gs)
{
    const Line *l = &c->in[s];
    const int16_t *e0 = run_at(l, c->geo.echo[s][0]), *e1 = run_at(l, c->geo.echo[s][1]), *e2 = run_at(l, c->geo.echo[s][2]);
    int32_t *eo = x->echo[s];
    int32_t ze = c->soft_echo[s], lp = c->er_lp[s], hp = c->er_hp[s];
    const int32_t kd = pack2(32768 - c->k.damp, c->k.damp), kh = pack2(32768 - HP_A, HP_A), er = c->k.er_level << 16;
    for (int t = 0; t < BLOCK; t++, g += gs) {
        int32_t e = (mul16i(g[0], e0[t]) + mul16i(g[0] >> 16, e1[t]) + mul16i(g[1], e2[t])) >> 15;
        int32_t es = soften16(e, ze) << 8;                   /* Q23 */
        ze = e;
        lp = dot2(kd, lp, es);
        hp = dot2(kh, hp, lp);
        eo[t] = mulh(er, lp - hp);
    }
    c->soft_echo[s] = ze;
    c->er_lp[s] = lp;
    c->er_hp[s] = hp;
}
#endif

/* The tail start, softened, both sides into pk; the echoes when on (E), their gains x the dip's envelope in a dip. */
COLD void stage_sides(Ctl *c, Scratch *x, int E)
{
    const int16_t *l = run_at(&c->in[0], c->geo.late), *r = run_at(&c->in[1], c->geo.late);
#if ASM_ON(1)
    space_soften(l, r, x->pk, c->soft_tail);
    c->soft_tail[0] = l[BLOCK - 1];
    c->soft_tail[1] = r[BLOCK - 1];
#else
    for (int s = 0; s < 2; s++) {
        const int16_t *ra = s ? r : l;
        int16_t *pl = (int16_t *)x->pk + s;
        int32_t z = c->soft_tail[s];
        for (int t = 0; t < BLOCK; t++) {
            pl[2 * t] = (int16_t)soften16(ra[t], z);
            z = ra[t];
        }
        c->soft_tail[s] = z;
    }
#endif
    if (E) {
        int32_t rest[2];                                     /* one row of gains outside a dip */
#if ASM_ON(2)
        int32_t k[7];
        k[2] = pack2(SOFT_B, 16384);
        k[3] = 1;
        k[4] = pack2(32768 - c->k.damp, c->k.damp);
        k[5] = pack2(32768 - HP_A, HP_A);
        k[6] = c->k.er_level << 16;
#endif
        for (int s = 0; s < 2; s++) {
            const int32_t *g = rest;
            rest[0] = pack2(k_er_gain[s][0], k_er_gain[s][1]);
            rest[1] = k_er_gain[s][2];
            if (c->dip) g = c->tabs->echo[s][c->dip - 1][0];
#if ASM_ON(2)
            const Line *ln = &c->in[s];
            const int32_t *d = c->geo.echo[s];
            k[0] = (int32_t)g;
            k[1] = c->dip ? 4 : -4;
            space_echo(run_at(ln, d[0]), run_at(ln, d[1]), run_at(ln, d[2]), x->echo[s], &c->soft_echo[s], k);
#else
            side(c, x, s, g, c->dip ? 2 : 0);
#endif
        }
        c->echo_on = 1;
    } else {
        for (int s = 0; s < 2; s++) c->soft_echo[s] = c->er_lp[s] = c->er_hp[s] = 0;
        if (c->echo_on)                                      /* off: the echoes' scratch reads 0 */
            for (int i = 0; i < BLOCK; i++) x->echo[0][i] = x->echo[1][i] = 0;
        c->echo_on = 0;
    }
}

/* The tail start to half rate: each pair of frames averaged, both sides at once (one 2 x 16-bit add with a shift). */
#if ASM_ON(14)
INLINE int32_t avg2(int32_t a, int32_t b)
{
    int32_t r, d;                                           /* the single 2 x 16-bit add takes no ASR: the quad one */
    __asm__("%0 = %2 +|+ %3, %1 = %2 -|- %3 (ASR);" : "=&d"(r), "=&d"(d) : "d"(a), "d"(b));
    return r;
}
#else
INLINE int32_t avg2(int32_t a, int32_t b)
{
    int32_t lo = ((int16_t)a + (int16_t)b) >> 1, hi = ((a >> 16) + (b >> 16)) >> 1;
    return (int32_t)(((uint32_t)hi << 16) | ((uint32_t)lo & 0xffff));
}
#endif

static __attribute__((noinline)) void decimate(Scratch *x)
{
    for (int n = 0; n < HB; n++) x->pk2[4 + n] = avg2(x->pk[2 * n], x->pk[2 * n + 1]);
}

/* The diffuser's input: the half-rate tail start through the four further softenings and / sqrt 2 (one 3-tap FIR),
 * into bank 0, both sides at once (a packed L | R frame per tap): (2 k0 p[n + 2] + 2 k1 p[n + 1] + 2 k2 p[n] + 0x8000)
 * >> 16 per side. */
#if ASM_ON(3)
/* 4 bundles per frame: three dual MACs (fractional: x 2) and a fourth adding 2 x 16384 that puts both sides out
 * truncated (bits 31 .. 16); the taps reload each frame (I1: p[n + 3] down to p[n + 1], then up 3); a frame's two
 * stores go out beside the next one's MACs (frame 0 peeled). k01 = k0 | k1, k2x = k2 | 16384. Reads three frames past
 * (inside Scratch). */
void space_fir(const int32_t *p, int16_t *wl, int16_t *wr, int32_t k01, int32_t k2x);
__asm__(".section .text.space_fir,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _space_fir, STT_FUNC\n"
        "_space_fir:\n"
        "\t[--SP] = (R7:4);\n"
        "\tI1 = R0;\n\tP0 = R1;\n\tI0 = R2;\n"
        "\tR4 = [SP + 28];\n\tR5 = [SP + 32];\n"
        "\tR6.L = 1;\n\tR6.H = 1;\n"
        "\tM0 = 12 (X);\n\tP1 = 32 (X);\n"
        "\tR0 = [I1++];\n\tR1 = [I1++];\n\tR2 = [I1++];\n"
        "\tA1 = R4.L * R2.H, A0 = R4.L * R2.L || R2 = [I1--] || NOP;\n"         /* frame 0 */
        "\tA1 += R4.H * R1.H, A0 += R4.H * R1.L || R1 = [I1--] || NOP;\n"
        "\tA1 += R5.L * R0.H, A0 += R5.L * R0.L || R0 = [I1 ++ M0] || NOP;\n"
        "\tR3.H = (A1 += R5.H * R6.H), R3.L = (A0 += R5.H * R6.L) (T);\n"
        "\tP1 += -1;\n"
        "\tLSETUP(1f, 2f) LC0 = P1;\n"
        "1:\tA1 = R4.L * R2.H, A0 = R4.L * R2.L || R2 = [I1--] || W[P0++] = R3;\n"
        "\tA1 += R4.H * R1.H, A0 += R4.H * R1.L || R1 = [I1--] || W[I0++] = R3.H;\n"
        "\tA1 += R5.L * R0.H, A0 += R5.L * R0.L || R0 = [I1 ++ M0] || NOP;\n"
        "2:\tR3.H = (A1 += R5.H * R6.H), R3.L = (A0 += R5.H * R6.L) (T);\n"
        "\tW[P0++] = R3;\n\tW[I0++] = R3.H;\n"
        "\t(R7:4) = [SP++];\n"
        "\tRTS;\n"
        "\t.size _space_fir, . - _space_fir\n"
        "\t.text\n");
#else
INLINE void fir3(const int32_t *p, int32_t k01, int32_t k2, int32_t *l, int32_t *r)
{
    const int32_t k[3] = { (int16_t)k01, k01 >> 16, (int16_t)k2 };
    int32_t a = 0, b = 0;
    for (int i = 0; i < 3; i++) {
        a += 2 * k[i] * (int16_t)p[2 - i];
        b += 2 * k[i] * (p[2 - i] >> 16);
    }
    *l = a;
    *r = b;
}
#endif

static __attribute__((noinline)) void stage_fir(Ctl *c, Scratch *x)
{
    int16_t *wl = run_w(&c->bank0[0]), *wr = run_w(&c->bank0[1]);
    const int32_t k01 = pack2(k_fir[0], k_fir[1]);
#if ASM_ON(3)
    space_fir(x->pk2 + 2, wl, wr, k01, pack2(k_fir[2], 16384));
#else
    const int32_t *a = x->pk2 + 2;                       /* a[2 + n] is half-rate frame n */
    for (int n = 0; n < HB; n++) {
        int32_t l, r;
        fir3(a + n, k01, k_fir[2], &l, &r);
        wl[n] = (int16_t)((l + 0x8000) >> 16);
        wr[n] = (int16_t)((r + 0x8000) >> 16);
    }
#endif
    for (int i = 0; i < 4; i++) x->pk2[i] = x->pk2[HB + i];
    fixup(&c->bank0[0], HB);
    fixup(&c->bank0[1], HB);
}

/* A diffuser step as lanes of 2 x 16-bit operations (rebonze's shuffle and flips folded into which delayed channel
 * goes to which lane and into the signs): X = (u[xl] | u[xh]), Y = (u[yl] | u[yh]) (low | high half);
 * S = ((X.lo + sl Y.lo) / 2, (X.hi + sh Y.hi) / 2), D = ((X.lo - sl Y.lo) / 2, (X.hi - sh Y.hi) / 2) (floors);
 * outputs 0, 1, 2, 3 = S.lo + o S.hi, D.lo + o D.hi, S.lo - o S.hi, D.lo - o D.hi, saturated: the 4 x 4 Hadamard / 2
 * of rebonze's shuffled, flipped channels (0 3 2 1 / + + + -, 3 0 2 1 / + - + +, 0 3 2 1 / + - + +,
 * 2 0 1 3 / + - - -). */
typedef struct Lanes {
    uint8_t xl, xh, yl, yh;
    int8_t sl, sh, o;
    uint8_t px;                     /* the steady kernel's outputs: channel ch ^ px (its lanes are step 1's) */
} Lanes;
static const Lanes k_lanes[STEPS] = {
    { 0, 2, 3, 1, 1, -1, 1, 1 },
    { 3, 2, 0, 1, -1, 1, 1, 0 },
    { 0, 2, 3, 1, -1, 1, 1, 0 },
    { 2, 1, 0, 3, -1, 1, -1, 2 },
};

INLINE void lanes(int32_t xl, int32_t xh, int32_t yl, int32_t yh, int sl, int sh, int o, int32_t *y)
{
    int32_t s0 = (xl + sl * yl) >> 1, s1 = (xh + sh * yh) >> 1;
    int32_t d0 = (xl - sl * yl) >> 1, d1 = (xh - sh * yh) >> 1;
    y[0] = sat16(s0 + o * s1);
    y[1] = sat16(d0 + o * d1);
    y[2] = sat16(s0 - o * s1);
    y[3] = sat16(d0 - o * d1);
}

/* One step through a block without a crossfade, with step 1's lanes (sl -1, sh +1, o +1): reads at xl, xh, yl, yh,
 * writes w0 .. w3. Step 0's lanes are these with outputs 0 <-> 1 and 2 <-> 3 swapped (S and D trade places), step 3's
 * with 0 <-> 2 and 1 <-> 3 (o = -1): the caller permutes the outputs (px). In a dip (denv not 0), the four reads x the
 * envelope first, e (Q15) from env, + denv per frame (env, denv: e | e). */
#if ASM_ON(4)
/* Without the envelope, 5 bundles per frame, software pipelined: the quad add/subtract (ASR) or a saturating half on
 * the ALU, the next frame's four half loads and the four stores beside them (y3 goes out in the next frame's second
 * bundle). In a dip, 8 bundles per frame: both reads' pairs x e on the dual MAC (fractional, truncated:
 * floor(u e / 2^15)), then the five ALU bundles, the next frame's loads and the stores beside them, and e + de. Never
 * both halves of one register in a bundle: the simulator commits each from the old value and keeps one. */
void space_dstep(const int16_t *xl, const int16_t *xh, const int16_t *yl, const int16_t *yh, int16_t *w0, int16_t *w1,
                  int16_t *w2, int16_t *w3, int32_t env, int32_t denv);
__asm__(".section .text.space_dstep,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _space_dstep, STT_FUNC\n"
        "_space_dstep:\n"
        "\t[--SP] = (R7:4, P5:3);\n"
        "\tI0 = R0;\n\tI1 = R1;\n\tI2 = R2;\n"
        "\tR0 = [SP + 40];\n\tI3 = R0;\n"
        "\tP0 = [SP + 44];\n\tP1 = [SP + 48];\n\tP2 = [SP + 52];\n\tP3 = [SP + 56];\n"
        "\tR5 = [SP + 60];\n\tR4 = [SP + 64];\n"
        "\tMNOP || R0.L = W[I0++] || R1.L = W[I2++];\n"
        "\tMNOP || R0.H = W[I1++] || R1.H = W[I3++];\n"
        "\tCC = R4 == 0;\n"
        "\tIF CC JUMP 3f;\n"
        "\tP5 = 32 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P5;\n"
        "1:\tR0.H = R0.H * R5.H, R0.L = R0.L * R5.L (T);\n"
        "\tR1.H = R1.H * R5.H, R1.L = R1.L * R5.L (T);\n"
        "\tR2 = R0 +|- R1, R3 = R0 -|+ R1 (ASR) || R0.L = W[I0++] || R1.L = W[I2++];\n"
        "\tR6.L = R2.L + R2.H (S) || R0.H = W[I1++] || R1.H = W[I3++];\n"
        "\tR7.L = R2.L - R2.H (S) || W[P0++] = R6 || NOP;\n"
        "\tR6.L = R3.L + R3.H (S) || W[P2++] = R7 || NOP;\n"
        "\tR7.L = R3.L - R3.H (S) || W[P1++] = R6 || NOP;\n"
        "2:\tR5 = R5 +|+ R4 || W[P3++] = R7 || NOP;\n"
        "\tJUMP.S 5f;\n"
        "3:\tP5 = 31 (X);\n"
        "\tR2 = R0 +|- R1, R3 = R0 -|+ R1 (ASR) || R0.L = W[I0++] || R1.L = W[I2++];\n"
        "\tR6.L = R2.L + R2.H (S) || R0.H = W[I1++] || NOP;\n"
        "\tR7.L = R2.L - R2.H (S) || W[P0++] = R6 || R1.H = W[I3++];\n"
        "\tR6.L = R3.L + R3.H (S) || W[P2++] = R7 || NOP;\n"
        "\tR7.L = R3.L - R3.H (S) || W[P1++] = R6 || NOP;\n"
        "\tLSETUP(1f, 4f) LC0 = P5;\n"
        "1:\tR2 = R0 +|- R1, R3 = R0 -|+ R1 (ASR) || R0.L = W[I0++] || R1.L = W[I2++];\n"
        "\tR6.L = R2.L + R2.H (S) || W[P3++] = R7 || R0.H = W[I1++];\n"
        "\tR7.L = R2.L - R2.H (S) || W[P0++] = R6 || R1.H = W[I3++];\n"
        "\tR6.L = R3.L + R3.H (S) || W[P2++] = R7 || NOP;\n"
        "4:\tR7.L = R3.L - R3.H (S) || W[P1++] = R6 || NOP;\n"
        "\tW[P3++] = R7;\n"
        "5:\t(R7:4, P5:3) = [SP++];\n"
        "\tRTS;\n"
        "\t.size _space_dstep, . - _space_dstep\n"
        "\t.text\n");
#define dstep space_dstep
#else
static void dstep(const int16_t *xl, const int16_t *xh, const int16_t *yl, const int16_t *yh, int16_t *w0, int16_t *w1,
                  int16_t *w2, int16_t *w3, int32_t env, int32_t denv)
{
    int32_t e = (int16_t)env, de = (int16_t)denv;
    for (int t = 0; t < HB; t++, e += de) {
        int32_t y[N];
        if (de)
            lanes((xl[t] * e) >> 15, (xh[t] * e) >> 15, (yl[t] * e) >> 15, (yh[t] * e) >> 15, -1, 1, 1, y);
        else
            lanes(xl[t], xh[t], yl[t], yh[t], -1, 1, 1, y);
        w0[t] = (int16_t)y[0];
        w1[t] = (int16_t)y[1];
        w2[t] = (int16_t)y[2];
        w3[t] = (int16_t)y[3];
    }
}
#endif

/* A dip's half-rate envelope per block (Q15, at its first frame and its step): down to 0 at the second block's last
 * frame, up from 0 at the third's first (the delays jump between them), 1 again after the fourth. */
static const int16_t k_env[4][2] = { { 32256, -512 }, { 15872, -512 }, { 0, 512 }, { 16384, 512 } };
/* The same at 44.1 kHz (the echoes). */
static const int16_t k_env1[4][2] = { { 32512, -256 }, { 16128, -256 }, { 0, 256 }, { 16384, 256 } };

/* In a dip: the half-rate tail start x the envelope (the plain path and the diffuser's input). */
static __attribute__((noinline)) void dip_tail(Scratch *x, int dip)
{
    int32_t e = k_env[dip - 1][0], de = k_env[dip - 1][1];
    for (int n = 0; n < HB; n++, e += de) {
        int32_t v = x->pk2[4 + n];
        x->pk2[4 + n] = pack2(((int16_t)v * e) >> 15, ((v >> 16) * e) >> 15);
    }
}

/* The dips' echo gains (Tabs), once. */
COLD void build_tabs(Tabs *tb)
{
    int32_t(*o)[2] = tb->echo[0][0];
    for (int sd = 0; sd < 8; sd++) {
        const int16_t *g = k_er_gain[sd >> 2], *v = k_env1[sd & 3];
        __asm__("" : "+r"(g));                               /* one loop for both sides (the slot is 10 KB) */
        for (int32_t t = 0, e = v[0]; t <= BLOCK; t++, e += v[1], o++) {
            (*o)[0] = pack2((g[0] * e) >> 15, (g[1] * e) >> 15);
            (*o)[1] = (g[2] * e) >> 15;
        }
    }
}

/* The blur blend into the tank's input (Q23): sqrt(1 - blur) / sqrt 2 x the tail start + sqrt(blur) x the diffused. */
#if ASM_ON(5)
/* 8 bundles per frame: channels 0, 1 and 2, 3 as pairs on the dual MAC (the tail start's L | R and two channels' v,
 * integer), each pair's second MAC out to a register pair; v's channels through I0 .. I3 (half loads take only I
 * registers), tin's through P2 .. P5. k = dv | plain. */
void space_blend(const int32_t *p, const int16_t *v, int32_t *o, int32_t k);
__asm__(".section .text.space_blend,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _space_blend, STT_FUNC\n"
        "_space_blend:\n"
        "\t[--SP] = (R7:4, P5:3);\n"
        "\tP1 = R0;\n"
        "\tI0 = R1;\n\tM0 = 64 (X);\n\tI1 = I0;\n\tI1 += M0;\n\tI2 = I1;\n\tI2 += M0;\n\tI3 = I2;\n\tI3 += M0;\n"
        "\tP2 = R2;\n\tP0 = 128 (X);\n\tP3 = P2 + P0;\n\tP4 = P3 + P0;\n\tP5 = P4 + P0;\n"
        "\tR5 = [SP + 40];\n"
        "\tP0 = 32 (X);\n"
        "\tMNOP || R0 = [P1++] || R1.L = W[I0++];\n"
        "\tMNOP || R1.H = W[I1++] || R4.L = W[I2++];\n"
        "\tR4.H = W[I3++];\n"
        "\tA1 = R5.L * R0.H, A0 = R5.L * R0.L (IS);\n"
        "\tLSETUP(1f, 2f) LC0 = P0;\n"
        "1:\tR2 = (A0 += R5.H * R1.L), R3 = (A1 += R5.H * R1.H) (IS) || R1.L = W[I0++] || NOP;\n"
        "\tA1 = R5.L * R0.H, A0 = R5.L * R0.L (IS) || R0 = [P1++] || R1.H = W[I1++];\n"
        "\tR6 = (A0 += R5.H * R4.L), R7 = (A1 += R5.H * R4.H) (IS) || R4.L = W[I2++] || NOP;\n"
        "\tR2 = R2 >>> 7 || R4.H = W[I3++] || NOP;\n"
        "\tR3 = R3 >>> 7 || [P2++] = R2 || NOP;\n"
        "\tR6 = R6 >>> 7 || [P3++] = R3 || NOP;\n"
        "\tR7 = R7 >>> 7 || [P4++] = R6 || NOP;\n"
        "2:\tA1 = R5.L * R0.H, A0 = R5.L * R0.L (IS) || [P5++] = R7 || NOP;\n"
        "\t(R7:4, P5:3) = [SP++];\n"
        "\tRTS;\n"
        "\t.size _space_blend, . - _space_blend\n"
        "\t.text\n");
#endif

static __attribute__((noinline)) void blend(Ctl *c, Scratch *x)
{
    const int32_t dv = c->k.diff_v, plain = c->k.plain;
#if ASM_ON(5)
    space_blend(x->pk2 + 4, x->v[0], x->tin[0], pack2(plain, dv));
#else
    for (int ch = 0; ch < N; ch++) {
        const int16_t *p = (const int16_t *)(x->pk2 + 4) + (ch & 1), *v = x->v[ch];
        int32_t *o = x->tin[ch];
        for (int t = 0; t < HB; t++) o[t] = (mul16i(plain, p[2 * t]) + mul16i(dv, v[t])) >> 7;
    }
#endif
}

static void step(Ctl *c, Scratch *x, int st)
{
    const Geo *g = &c->geo;
    const Lanes *k = &k_lanes[st];
    const int16_t *a[N];
    for (int ch = 0; ch < N; ch++) a[ch] = run_at(st ? &c->bank[st - 1][ch] : &c->bank0[ch & 1], g->diff[st][ch]);
    int16_t *w[N];
    for (int ch = 0; ch < N; ch++) w[ch] = st + 1 < STEPS ? run_w(&c->bank[st][ch]) : x->v[ch];
    const int px = k->px;
    int32_t env = 0, denv = 0;                               /* no envelope: denv 0 (a dip's steps are +-512) */
    if (c->dip) {
        const int16_t *e = k_env[c->dip - 1];
        env = pack2(e[0], e[0]);
        denv = pack2(e[1], e[1]);
    }
    dstep(a[k->xl], a[k->xh], a[k->yl], a[k->yh], w[px], w[1 ^ px], w[2 ^ px], w[3 ^ px], env, denv);
    if (st + 1 < STEPS)
        for (int ch = 0; ch < N; ch++) fixup(&c->bank[st][ch], HB);
}

/* The diffuser's steps (each step's reads dipped in a dip: its delays jump at the dip's bottom), then the blend. */
static __attribute__((noinline)) void stage_diffuser(Ctl *c, Scratch *x)
{
    for (int st = 0; st < STEPS; st++) step(c, x, st);
    blend(c, x);
}

/* 4-point Hermite (Catmull-Rom, de Soras' form) of Q23 frames p[-1] .. p[2] (newer at higher addresses), at f
 * (Q15) from p[0] towards p[1]. */
INLINE int32_t hermite(const int32_t *p, int32_t f)
{
    int32_t xm = p[-1], x0 = p[0], x1 = p[1], x2 = p[2];
    int32_t cc = x1 - xm, v = x0 - x1;                       /* all x 2 */
    int32_t w = cc + 2 * v, a = w + 2 * v + (x2 - x0), b = w + a;
    int32_t f2 = opz_mul16(f, f), f3 = opz_mul16(f2 >> 16, f);   /* f^2, f^3: Q15 in the high halves */
    return x0 + (dot3s(f, cc, f2, b, f3, a) >> 1);
}

/* A tank line's modulated reads through a block, into y: frame t at base + (q >> 16), q += dq per frame. */
#if ASM_ON(6)
/* 21 bundles per frame: the index into P2 (two pointer instructions), the four frames loaded beside f, f^2 and f^3
 * (their high halves truncated: opz_mul16's), the polynomial in integer MACs whose last shift (16) is the Hermite's
 * / 2; the frame goes out beside the next frame's index. */
void space_tank_read(const int32_t *base, int32_t q, int32_t dq, int32_t *y);
__asm__(".section .text.space_tank_read,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _space_tank_read, STT_FUNC\n"
        "_space_tank_read:\n"
        "\t[--SP] = (R7:4, P5:3);\n"
        "\t[--SP] = R2;\n"                                                  /* dq at [SP] */
        "\tP3 = R0;\n\tP3 += -4;\n"
        "\tR0 = R1;\n"
        "\tR1 = [SP + 44];\n\tI0 = R1;\n"
        "\tP1 = 32 (X);\n"
        "\tR1 = R0 >>> 16;\n"
        "\tLSETUP(1f, 2f) LC0 = P1;\n"
        "1:\tP2 = R1;\n"
        "\tP2 = P3 + (P2 << 2);\n"
        "\tR2.L = R0.L >> 1 || R4 = [P2] || NOP;\n"                         /* f; xm */
        "\tR2.H = R2.L * R2.L (T) || R5 = [P2 + 4] || NOP;\n"               /* f^2; x0 */
        "\tR3.H = R2.H * R2.L (T) || R6 = [P2 + 8] || NOP;\n"               /* f^3; x1 */
        "\tR4 = R6 - R4 (S) || R7 = [P2 + 12] || NOP;\n"                    /* cc = x1 - xm; x2 */
        "\tR6 = R5 - R6 (S);\n"                                             /* v = x0 - x1 */
        "\tR7 = R7 - R5 (S);\n"                                             /* x2 - x0 */
        "\tR6 = R6 << 1 (S);\n"                                             /* 2 v */
        "\tR1 = R4 + R6 (S);\n"                                             /* w = cc + 2 v */
        "\tR7 = R6 + R7 (S);\n"
        "\tR6 = R1 + R7 (S);\n"                                             /* a = w + 2 v + x2 - x0 */
        "\tR1 = R1 + R6 (S);\n"                                             /* b = w + a */
        "\tA1 = R2.L * R4.L (M), A0 = R2.L * R4.H (IS);\n"
        "\tA1 -= R2.H * R1.L (M), A0 -= R2.H * R1.H (IS);\n"
        "\tA1 += R3.H * R6.L (M), A0 += R3.H * R6.H (IS) || R1 = [SP] || NOP;\n"
        "\tA1 = A1 >>> 16;\n"
        "\tR4 = (A0 += A1);\n"
        "\tR0 = R0 + R1 (S);\n"                                             /* q += dq */
        "\tR4 = R4 + R5 (S);\n"
        "2:\tR1 = R0 >>> 16 || [I0++] = R4 || NOP;\n"
        "\tSP += 4;\n"
        "\t(R7:4, P5:3) = [SP++];\n"
        "\tRTS;\n"
        "\t.size _space_tank_read, . - _space_tank_read\n"
        "\t.text\n");
#define tank_read space_tank_read
#else
static void tank_read(const int32_t *base, int32_t q, int32_t dq, int32_t *y)
{
    for (int t = 0; t < HB; t++) {
        y[t] = hermite(base + (q >> 16), (int32_t)((uint32_t)q << 16 >> 17));
        q += dq;
    }
}
#endif

/* A tank line's allpass and filters through n (>= 1) frames where its allpass's read pointer doesn't wrap: y in, o out
 * (the same buffer). The asm reads the fields at fixed offsets. */
typedef struct Run {
    const int32_t *apr;             /* 0: the allpass's read and write pointers */
    int32_t *apw;                   /* 4 */
    const int32_t *y;               /* 8 */
    int32_t *o;                     /* 12 */
    int32_t z, lp, hp;              /* 16, 20, 24 */
    int32_t kg;                     /* 28: the allpass's g (Q15) | damp2r x g (high | low) */
    int32_t kd;                     /* 32: 1 - damp2 | damp2r (lo | hi) */
    int32_t ks;                     /* 36: the softening, SOFT2_A | SOFT2_B */
    int32_t kh;                     /* 40: the high-pass, 1 - h | h */
} Run;

/* Per frame: ws = A w0 + B z (the softened read; z the frame before it), w = y - g ws (into the allpass),
 * lp = (1 - d) lp + d r (ws + g w), hp = (1 - h) hp + h lp, o = lp - hp. */
#if ASM_ON(7)
/* 18 bundles per frame, software pipelined: z and w0 for the next frame come from the allpass (its read run is
 * contiguous: z is the frame before w0, the first frame's from the state), the coefficients reload beside the ALU, the
 * output goes out in the next frame's first bundle. Reads one frame of y and two of the allpass past the run (unused,
 * inside the pool). */
void space_tank_run(Run *r, int32_t n);
__asm__(".section .text.space_tank_run,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _space_tank_run, STT_FUNC\n"
        "_space_tank_run:\n"
        "\t[--SP] = (R7:4);\n"
        "\tP1 = R0;\n\tP2 = R1;\n"
        "\tR0 = [P1];\n\tI0 = R0;\n"
        "\tP0 = [P1 + 4];\n"
        "\tR0 = [P1 + 8];\n\tI1 = R0;\n"
        "\tR0 = [P1 + 12];\n\tI2 = R0;\n"
        "\tR3 = [P1 + 16];\n\tR0 = [P1 + 20];\n\tR1 = [P1 + 24];\n"
        "\tR6 = [P1 + 28];\n\tR7 = [P1 + 36];\n"
        "\tR2 = [I0];\n"
        "\tA1 = R7.L * R2.L (M), A0 = R7.L * R2.H || R5 = [I1++] || NOP;\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        "1:\tA1 += R7.H * R3.L (M), A0 += R7.H * R3.H || R7 = [P1 + 32] || NOP;\n"   /* ws = A w0 + B z */
        "\tA1 = A1 >>> 15;\n"
        "\tR4 = (A0 += A1);\n"
        "\tA1 = R6.H * R4.L (M), A0 = R6.H * R4.H;\n"                               /* w = y - g ws */
        "\tA1 = A1 >>> 15;\n"
        "\tR2 = (A0 += A1);\n"
        "\tR5 = R5 - R2 (S);\n"
        "\tA1 = R7.L * R0.L (M), A0 = R7.L * R0.H || [P0++] = R5 || R3 = [I0++];\n" /* lp */
        "\tA1 += R7.H * R4.L (M), A0 += R7.H * R4.H || R2 = [I0] || NOP;\n"
        "\tA1 += R6.L * R5.L (M), A0 += R6.L * R5.H || R7 = [P1 + 40] || NOP;\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR0 = (A0 += A1);\n"
        "\tA1 = R7.L * R1.L (M), A0 = R7.L * R1.H;\n"                               /* hp */
        "\tA1 += R7.H * R0.L (M), A0 += R7.H * R0.H || R7 = [P1 + 36] || NOP;\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR1 = (A0 += A1);\n"
        "\tR4 = R0 - R1 (S);\n"
        "2:\tA1 = R7.L * R2.L (M), A0 = R7.L * R2.H || R5 = [I1++] || [I2++] = R4;\n" /* the next frame; o out */
        "\tR2 = I0;\n\t[P1] = R2;\n"
        "\t[P1 + 4] = P0;\n"
        "\tR2 = I1;\n\tR2 += -4;\n\t[P1 + 8] = R2;\n"
        "\tR2 = I2;\n\t[P1 + 12] = R2;\n"
        "\t[P1 + 16] = R3;\n\t[P1 + 20] = R0;\n\t[P1 + 24] = R1;\n"
        "\t(R7:4) = [SP++];\n"
        "\tRTS;\n"
        "\t.size _space_tank_run, . - _space_tank_run\n"
        "\t.text\n");
#define tank_run space_tank_run
#else
static void tank_run(Run *r, int32_t n)
{
    const int32_t *apr = r->apr, *y = r->y;
    int32_t *apw = r->apw, *o = r->o;
    int32_t z = r->z, lp = r->lp, hp = r->hp;
    const int32_t kg = r->kg, kd = r->kd, ks = r->ks, kh = r->kh;
    for (int32_t t = 0; t < n; t++) {
        int32_t w0 = *apr++;
        int32_t ws = dot2(ks, w0, z);
        z = w0;
        int32_t w = *y++ - mulh(kg, ws);
        *apw++ = w;
        lp = dot3(kd, lp, ws, kg, w);
        hp = dot2(kh, hp, lp);
        *o++ = lp - hp;
    }
    r->apr = apr;
    r->apw = apw;
    r->y = y;
    r->o = o;
    r->z = z;
    r->lp = lp;
    r->hp = hp;
}
#endif

/* A tank line's allpass and filters through the block while the allpass's delay moves by one frame: the read at ds
 * (masked: the run may wrap) and the frame before it, w0 = e + g (pr - e), g (Q15) + dg per frame (from 0 up: the
 * delay grows from ds; from 31744 down: it shrinks to ds). C: it runs one line in a block at most. */
static __attribute__((noinline)) void tank_run_glide(Run *r, int32_t *ap, int32_t rd, int32_t g, int32_t dg)
{
    const int32_t *y = r->y;
    int32_t *apw = r->apw, *o = r->o;
    int32_t z = r->z, lp = r->lp, hp = r->hp;
    const int32_t kg = r->kg, kd = r->kd, ks = r->ks, kh = r->kh;
    int32_t pr = ap[(rd - 1) & AP_MASK];
    for (int32_t t = 0; t < HB; t++, g += dg) {
        int32_t e = ap[(rd + t) & AP_MASK];
        int32_t w0 = e + mulq(g, pr - e);
        pr = e;
        int32_t ws = dot2(ks, w0, z);
        z = w0;
        int32_t w = *y++ - mulh(kg, ws);
        *apw++ = w;
        lp = dot3(kd, lp, ws, kg, w);
        hp = dot2(kh, hp, lp);
        *o++ = lp - hp;
    }
    r->z = z;
    r->lp = lp;
    r->hp = hp;
}

/* A tank line through the block. Its delay (the glided size's, frames Q16) and its modulation both ramp across the
 * block: frame t reads d0 + t (d1 - d0) / 32 back, from a run starting b frames back, b past the furthest read and the
 * Hermite's older frame (never before the run, nor past its guard). The allpass's delay follows the glided size by
 * one frame per block at most, on `turn` (one line per block). */
static void tank_line(Ctl *c, Scratch *x, int ch, int32_t mod_end, int turn)
{
    int32_t l1 = c->lt[ch];
    int32_t d0 = c->ld[ch] + c->mod[ch], d1 = l1 + mod_end;
    const int32_t b = (maxi(d0, d1) >> 16) + 3;
    /* the reads go into o, the allpass then overwrites them */
    tank_read(run_at32(&c->tank[ch], b), (b << 16) - d0, 65536 - ((d1 - d0) >> 5), x->o[ch]);
    c->ld[ch] = l1;
    c->mod[ch] = mod_end;
    Run r;
    r.y = x->o[ch];
    int32_t *ap = c->ap + ch * AP_LEN;
    int32_t pos = c->ap_pos, d = c->apd[ch], to = c->apt[ch];
#if defined(SPACE_MODES)
    if (s_mode == 3) c->apd[ch] = d = to;
#endif
    r.apw = ap + pos;                                        /* pos is a multiple of HB: the writes never wrap */
    r.z = c->soft_ap[ch];
    r.lp = c->lp[ch];
    r.hp = c->hp[ch];
    r.o = x->o[ch];
    r.kg = pack2((c->k.damp2r * c->k.ap_g) >> 15, c->k.ap_g);
    r.kd = pack2(32768 - c->k.damp2, c->k.damp2r);
    r.ks = pack2(SOFT2_A, SOFT2_B);
    r.kh = pack2(32768 - HP2_A, HP2_A);
    if (turn && to != d) {
        if (to > d) {
            tank_run_glide(&r, ap, (pos - d) & AP_MASK, 0, 1024);
            c->apd[ch] = d + 1;
        } else {
            tank_run_glide(&r, ap, (pos - d + 1) & AP_MASK, 31744, -1024);
            c->apd[ch] = d - 1;
        }
    } else {
        int32_t rd = (pos - d) & AP_MASK;
        r.apr = ap + rd;
        int32_t n = AP_LEN - rd;                             /* the read pointer wraps after n frames */
        if (n < HB) {
            tank_run(&r, n);
            r.apr = ap;
            tank_run(&r, HB - n);
        } else {
            tank_run(&r, HB);
        }
    }
    c->soft_ap[ch] = r.z;
    c->lp[ch] = r.lp;
    c->hp[ch] = r.hp;
}

/* One allpass may move per block, not in a dip (its blocks cost more). */
static __attribute__((noinline)) void stage_tank(Ctl *c, Scratch *x, const int32_t *mod_end)
{
    const int turn = c->dip ? -1 : (c->ap_turn & 3);
    for (int ch = 0; ch < N; ch++) tank_line(c, x, ch, mod_end[ch], ch == turn);
}

/* The Householder feedback into the lines with the tank input: line c gets g_c o_c - (1/2) sum g o + tin_c. */
#if ASM_ON(8)
/* 32 bundles per frame: the four products (3 each), the sum, then per line - sum + tin and the saturation (2); o and
 * tin walk their channels (M0, M1), the lines' writes go through P0 .. P3. o3 is loaded in its own frame, the others
 * a frame ahead (one frame read past o, inside the pool); line 3's write goes out beside the next frame's first MAC.
 * k01 = g0 | g1, k23 = g2 | g3. */
void space_feedback(const int32_t *o, const int32_t *tin, int32_t *const *w, int32_t k01, int32_t k23);
__asm__(".section .text.space_feedback,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _space_feedback, STT_FUNC\n"
        "_space_feedback:\n"
        "\t[--SP] = (R7:4, P5:3);\n"
        "\tI0 = R0;\n\tI1 = R1;\n\tP5 = R2;\n"
        "\tP0 = [P5];\n\tP1 = [P5 + 4];\n\tP2 = [P5 + 8];\n\tP3 = [P5 + 12];\n"
        "\tR6 = [SP + 40];\n\tR7 = [SP + 44];\n"
        "\tM0 = 128 (X);\n\tM1 = -380 (X);\n\tP5 = 32 (X);\n"
        "\tR0 = [I0 ++ M0];\n\tR1 = [I0 ++ M0];\n\tR2 = [I0 ++ M0];\n"
        "\tA1 = R6.L * R0.L (M), A0 = R6.L * R0.H;\n"
        "\tLSETUP(1f, 2f) LC0 = P5;\n"
        "1:\tA1 = A1 >>> 15 || R3 = [I0 ++ M1] || NOP;\n"
        "\tR0 = (A0 += A1);\n"
        "\tA1 = R6.H * R1.L (M), A0 = R6.H * R1.H;\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR1 = (A0 += A1);\n"
        "\tA1 = R7.L * R2.L (M), A0 = R7.L * R2.H;\n"
        "\tA1 = A1 >>> 15 || R5 = [I1 ++ M0] || NOP;\n"
        "\tR2 = (A0 += A1);\n"
        "\tA1 = R7.H * R3.L (M), A0 = R7.H * R3.H;\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR3 = (A0 += A1);\n"
        "\tR4 = R0 + R1 (S);\n"                                              /* the sum / 2 */
        "\tR4 = R4 + R2 (S);\n"
        "\tR4 = R4 + R3 (S);\n"
        "\tR4 = R4 >>> 1;\n"
        "\tR0 = R0 - R4 (S);\n"
        "\tR0 = R0 + R5 (S) || R5 = [I1 ++ M0] || NOP;\n"
        "\tR0 = R0 << 5 (S);\n"
        "\tR0 = R0 >>> 5;\n"
        "\tR1 = R1 - R4 (S) || [P0++] = R0 || NOP;\n"
        "\tR1 = R1 + R5 (S) || R5 = [I1 ++ M0] || R0 = [I0 ++ M0];\n"
        "\tR1 = R1 << 5 (S);\n"
        "\tR1 = R1 >>> 5;\n"
        "\tR2 = R2 - R4 (S) || [P1++] = R1 || NOP;\n"
        "\tR2 = R2 + R5 (S) || R5 = [I1 ++ M1] || R1 = [I0 ++ M0];\n"
        "\tR2 = R2 << 5 (S);\n"
        "\tR2 = R2 >>> 5;\n"
        "\tR3 = R3 - R4 (S) || [P2++] = R2 || NOP;\n"
        "\tR3 = R3 + R5 (S) || R2 = [I0 ++ M0] || NOP;\n"
        "\tR3 = R3 << 5 (S);\n"
        "\tR3 = R3 >>> 5;\n"
        "2:\tA1 = R6.L * R0.L (M), A0 = R6.L * R0.H || [P3++] = R3 || NOP;\n"
        "\t(R7:4, P5:3) = [SP++];\n"
        "\tRTS;\n"
        "\t.size _space_feedback, . - _space_feedback\n"
        "\t.text\n");
#endif

/* ---- the twists, in the loop: the halo (keys 8 .. 23) and the grit (P2 above 128) ---- */

/* The halo's source: the tank's mixdown (o0 + o1 - o2 - o3) / 2 (one line's power) through two one-poles
 * (k1 = 1 - a | a / 2: the sum is not halved; k2 = 1 - a | a), into its line. */
#if ASM_ON(9)
/* 11 bundles per frame: o0, o1 through I0, o2, o3 through I1, the next frame's loads beside this one's products; a
 * frame's output goes out beside the next one's first add (into the frame before the run first: a spare word in the
 * layout, or the previous block's last frame, which holds it already). */
void space_halo_src(const int32_t *o, int32_t *d, int32_t *st, int32_t k1, int32_t k2);
__asm__(".section .text.space_halo_src,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _space_halo_src, STT_FUNC\n"
        "_space_halo_src:\n"
        "\t[--SP] = (R7:4);\n"
        "\tI0 = R0;\n\tR3 = 256 (X);\n\tR3 = R3 + R0;\n\tI1 = R3;\n"
        "\tP0 = R1;\n\tP0 += -4;\n\tP1 = R2;\n"
        "\tR6 = [SP + 28];\n\tR7 = [SP + 32];\n"
        "\tR4 = [P1];\n\tR5 = [P1 + 4];\n"
        "\tM0 = 128 (X);\n\tM1 = -124 (X);\n"
        "\tMNOP || R0 = [I0 ++ M0] || R2 = [I1 ++ M0];\n"
        "\tMNOP || R1 = [I0 ++ M1] || R3 = [I1 ++ M1];\n"
        "\tP2 = 32 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        "1:\tR0 = R0 + R1 (NS) || [P0++] = R5 || NOP;\n"
        "\tR2 = R2 + R3 (NS);\n"
        "\tR0 = R0 - R2 (NS) || R2 = [I1 ++ M0] || NOP;\n"
        "\tA1 = R6.H * R0.L (M), A0 = R6.H * R0.H || R0 = [I0 ++ M0] || R3 = [I1 ++ M1];\n"
        "\tA1 += R6.L * R4.L (M), A0 += R6.L * R4.H || R1 = [I0 ++ M1] || NOP;\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR4 = (A0 += A1);\n"
        "\tA1 = R7.L * R5.L (M), A0 = R7.L * R5.H;\n"
        "\tA1 += R7.H * R4.L (M), A0 += R7.H * R4.H;\n"
        "\tA1 = A1 >>> 15;\n"
        "2:\tR5 = (A0 += A1);\n"
        "\t[P0] = R5;\n"
        "\t[P1] = R4;\n\t[P1 + 4] = R5;\n"
        "\t(R7:4) = [SP++];\n"
        "\tRTS;\n"
        "\t.size _space_halo_src, . - _space_halo_src\n"
        "\t.text\n");
#else
static void space_halo_src(const int32_t *o, int32_t *d, int32_t *st, int32_t k1, int32_t k2)
{
    int32_t a = st[0], b = st[1];
    for (int t = 0; t < HB; t++) {
        a = dot2(k1, a, o[t] + o[HB + t] - o[2 * HB + t] - o[3 * HB + t]);
        b = dot2(k2, b, a);
        d[t] = b;
    }
    st[0] = a;
    st[1] = b;
}
#endif

/* The halo's heads, for head A's phase ga (head B's: half a grain on). Each head reads its run from GRAIN - g frames
 * back at twice the speed (up), or g / 2 back at half (down); per frame, its two reads summed (x + y: one frame twice,
 * or two neighbours: their midpoint x 2), y = (wb B + wa A) / 2^15, the windows (B | A) stepping by dwin. After even
 * and odd frames the reads step by m[] bytes (x: m0, m1; y: m2, m3). */
#if ASM_ON(10)
/* 7 bundles per frame, the next frame's reads beside this one's products. Reads one frame past each head's run (inside
 * the line's guard). */
void space_halo_heads(const Halo *h, int32_t *y);
__asm__(".section .text.space_halo_heads,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _space_halo_heads, STT_FUNC\n"
        "_space_halo_heads:\n"
        "\t[--SP] = (R7:4, P5:3);\n"
        "\tP1 = R0;\n\tP0 = R1;\n"
        "\tR3 = [P1 + 20];\n"                                 /* ga, gb */
        "\tR2 = 1024 (X);\n\tR2 = R2 + R3;\n\tR0 = 2047 (X);\n\tR2 = R2 & R0;\n"
        "\tR0 = [P1 + 12];\n\tCC = R0 == 1;\n"                /* up */
        "\tR0 = R3 >>> 1;\n\tR1 = R2 >>> 1;\n"                /* the delays */
        "\tR4 = 2048 (X);\n\tR5 = R4 - R3;\n\tR4 = R4 - R2;\n"
        "\tIF CC R0 = R5;\n\tIF CC R1 = R4;\n"
        "\tR4 = CC;\n"                                        /* the steps */
        "\tR5 = R4 << 3;\n\tM0 = R5;\n\tM3 = R5;\n"
        "\tR5 = R4 << 2;\n\tR5 += 4;\n\tM1 = R5;\n\tM2 = R5;\n"
        "\tR4 = [P1 + 8];\n\tR5 = [P1 + 4];\n\tP2 = [P1];\n"  /* the runs */
        "\tR0 = R4 - R0;\n\tR6 = R0 + R5;\n\tCC = R0 < 0;\n\tIF CC R0 = R6;\n"
        "\tP3 = R0;\n\tP3 = P2 + (P3 << 2);\n\tI0 = P3;\n\tI1 = P3;\n"
        "\tR1 = R4 - R1;\n\tR6 = R1 + R5;\n\tCC = R1 < 0;\n\tIF CC R1 = R6;\n"
        "\tP3 = R1;\n\tP3 = P2 + (P3 << 2);\n\tI2 = P3;\n\tI3 = P3;\n"
        "\tR6 = [P1 + 16];\n\tR7 = [P1 + 24];\n"              /* the windows */
        "\tP2 = 16 (X);\n"
        "\tMNOP || R0 = [I0 ++ M0] || R1 = [I1 ++ M2];\n"
        "\tMNOP || R2 = [I2 ++ M0] || R3 = [I3 ++ M2];\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        "1:\tR0 = R0 + R1 (NS);\n"                                                   /* even frame */
        "\tR2 = R2 + R3 (NS);\n"
        "\tA1 = R6.L * R2.L (M), A0 = R6.L * R2.H || R1 = [I1 ++ M3] || R3 = [I3 ++ M3];\n"
        "\tA1 += R6.H * R0.L (M), A0 += R6.H * R0.H;\n"
        "\tA1 = A1 >>> 15 || R0 = [I0 ++ M1] || R2 = [I2 ++ M1];\n"
        "\tR4 = (A0 += A1);\n"
        "\tR6 = R6 +|+ R7 || [P0++] = R4 || NOP;\n"
        "\tR0 = R0 + R1 (NS);\n"                                                     /* odd frame */
        "\tR2 = R2 + R3 (NS);\n"
        "\tA1 = R6.L * R2.L (M), A0 = R6.L * R2.H || R1 = [I1 ++ M2] || R3 = [I3 ++ M2];\n"
        "\tA1 += R6.H * R0.L (M), A0 += R6.H * R0.H;\n"
        "\tA1 = A1 >>> 15 || R0 = [I0 ++ M0] || R2 = [I2 ++ M0];\n"
        "\tR4 = (A0 += A1);\n"
        "2:\tR6 = R6 +|+ R7 || [P0++] = R4 || NOP;\n"
        "\t(R7:4, P5:3) = [SP++];\n"
        "\tRTS;\n"
        "\t.size _space_halo_heads, . - _space_halo_heads\n"
        "\t.text\n");
#else
static void space_halo_heads(const Halo *h, int32_t *y)
{
    const int32_t ga = h->ph, gb = (ga + GRAIN / 2) & (GRAIN - 1), up = h->mode == 1;
    const int32_t *xa = run_at32(&h->l, up ? GRAIN - ga : ga >> 1), *xb = run_at32(&h->l, up ? GRAIN - gb : gb >> 1);
    const int32_t *ya = xa, *yb = xb;
    const int32_t m[4] = { up << 3, 4 + (up << 2), 4 + (up << 2), up << 3 };
    int32_t win = h->win;
    for (int t = 0; t < HB; t++) {
        const int32_t a2 = *xa + *ya, b2 = *xb + *yb, mx = m[t & 1] >> 2, my = m[2 + (t & 1)] >> 2;
        xa += mx;
        xb += mx;
        ya += my;
        yb += my;
        y[t] = dot2(win, b2, a2);
        win = pack2(win + h->dwin, (win >> 16) + (h->dwin >> 16));
    }
}
#endif

/* One of the smear's allpasses, one multiply (rebonze's Schroeder allpass): y[n] = x[n - M] + g (y[n - M] - x[n]),
 * xd = x M frames back, yd = y M frames back. */
#if ASM_ON(11)
/* 5 bundles per frame, rotated: a frame's difference is formed beside the previous frame's store. Reads one frame past
 * the runs (inside the smear's lines). */
void space_halo_ap(const int32_t *x, const int32_t *xd, const int32_t *yd, int32_t *y, int32_t g);
__asm__(".section .text.space_halo_ap,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _space_halo_ap, STT_FUNC\n"
        "_space_halo_ap:\n"
        "\t[--SP] = R7;\n"
        "\tI0 = R0;\n\tI1 = R1;\n\tI2 = R2;\n"
        "\tP0 = [SP + 16];\n\tR7 = [SP + 20];\n"
        "\tMNOP || R0 = [I0++] || R2 = [I2++];\n"
        "\tR1 = [I1++];\n"
        "\tR2 = R2 - R0 (S);\n"
        "\tP1 = 32 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P1;\n"
        "1:\tA1 = R7.L * R2.L (M), A0 = R7.L * R2.H || R0 = [I0++] || R2 = [I2++];\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR3 = (A0 += A1);\n"
        "\tR3 = R1 + R3 (S) || R1 = [I1++] || NOP;\n"
        "2:\tR2 = R2 - R0 (S) || [P0++] = R3 || NOP;\n"
        "\tR7 = [SP++];\n"
        "\tRTS;\n"
        "\t.size _space_halo_ap, . - _space_halo_ap\n"
        "\t.text\n");
/* The smear's output into line 0's input: tin += y (2 bundles per frame). */
void space_halo_add(const int32_t *y, int32_t *tin);
__asm__(".section .text.space_halo_add,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _space_halo_add, STT_FUNC\n"
        "_space_halo_add:\n"
        "\tI0 = R0;\n\tI1 = R1;\n\tP0 = R1;\n"
        "\tMNOP || R0 = [I0++] || R1 = [I1++];\n"
        "\tP1 = 32 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P1;\n"
        "1:\tR2 = R0 + R1 (S) || R0 = [I0++] || R1 = [I1++];\n"
        "2:\tMNOP || [P0++] = R2 || NOP;\n"
        "\tRTS;\n"
        "\t.size _space_halo_add, . - _space_halo_add\n"
        "\t.text\n");
#else
static void space_halo_ap(const int32_t *x, const int32_t *xd, const int32_t *yd, int32_t *y, int32_t g)
{
    for (int t = 0; t < HB; t++) y[t] = xd[t] + mulL(g, yd[t] - x[t]);
}
static void space_halo_add(const int32_t *y, int32_t *tin)
{
    for (int t = 0; t < HB; t++) tin[t] += y[t];
}
#endif

/* The halo (keys 8 .. 23), after rebonze's modes (mono, without its splice search): the tank's mixdown, low-passed, an
 * octave up (mode 1) or down (2) by two heads half a grain apart (twice or half the speed) under power-complementary
 * windows (sin, |cos| of the grain's phase, x the injection: the grains are uncorrelated), smeared by three allpasses
 * (g = 0.45 + 0.3 blur, at most a ring as long as the RT60) and added into line 0's input. Each pass shifts again: a
 * one-way cascade, out through the loop's filters. The windows are exact at the blocks' ends, ramped across them; the
 * grain is a whole number of blocks, so the heads jump only between blocks. While it fills (no amount yet), the
 * smear's lines are cleared, 128 words a block. */
COLD void halo(Ctl *c, Scratch *x)
{
    Halo *h = &c->ha;
    const int32_t a = k_halo[h->mode - 1][0];
    space_halo_src(x->o[0], h->l.d + h->l.pos, h->lp, pack2(32768 - a, a >> 1), pack2(32768 - a, a));
    fixup32(&h->l);
    const int32_t g = mulq(h->amt, c->k.halo);
    const uint32_t p = (uint32_t)((h->ph + HB) & (GRAIN - 1)) << 20;
    const int32_t wa = mulq31(opz_sine(p), g) & -HB, wb = mulq31(absi(opz_sine(p + 0x40000000u)), g) & -HB;
    h->dwin = pack2((wb - (int16_t)h->win) >> 5, (wa - (h->win >> 16)) >> 5);  /* the ends on multiples of HB: exact */
    int32_t *s = h->sm + h->sm_pos;
    if (h->amt) {
        space_halo_heads(h, s);
        const int32_t sg = c->k.smear;
        for (int k = 1; k < 4; k++) {
            const int32_t r = h->sm_pos - k_smear[k - 1], o = (r < 0 ? r + SM_LEN : r) + (k - 1) * SM_LEN;
            space_halo_ap(s + (k - 1) * SM_LEN, h->sm + o, h->sm + o + SM_LEN, s + k * SM_LEN, sg);
        }
        space_halo_add(s + 3 * SM_LEN, x->tin[0]);
    } else if (h->fill > GRAIN / HB + 2 - SM_CLEARS) {
        clear32(h->sm + (GRAIN / HB + 2 - h->fill) * 2 * BLOCK, 2 * BLOCK);
    }
    h->win = pack2(wb, wa);
    advance32(&h->l);
    h->ph = (h->ph + HB) & (GRAIN - 1);
    h->sm_pos = h->sm_pos + HB < SM_LEN ? h->sm_pos + HB : 0;
}

/* The grit: the four lines' writes held between the wraps of one phase (a sample rate of 22.05 kHz x inc / 2^32), so
 * every pass through the loop folds the tail again. st: the phase, inc, the four held values. */
#if ASM_ON(12)
/* 10 bundles per frame: the phase's carry picks, per line, the new write or the held one. */
void space_hold(int32_t *const *w, uint32_t *st);
__asm__(".section .text.space_hold,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _space_hold, STT_FUNC\n"
        "_space_hold:\n"
        "\t[--SP] = (R7:4, P5:3);\n"
        "\tP5 = R0;\n\tP4 = R1;\n"
        "\tP0 = [P5];\n\tP1 = [P5 + 4];\n\tP2 = [P5 + 8];\n\tP3 = [P5 + 12];\n"
        "\tI0 = P0;\n\tI1 = P1;\n\tI2 = P2;\n\tI3 = P3;\n"
        "\tR4 = [P4];\n\tR5 = [P4 + 4];\n"
        "\tR0 = [P4 + 8];\n\tR1 = [P4 + 12];\n\tR2 = [P4 + 16];\n\tR3 = [P4 + 20];\n"
        "\tP5 = 32 (X);\n"
        "\tLSETUP(1f, 2f) LC0 = P5;\n"
        "1:\tR4 = R4 + R5 (NS) || R6 = [I0++] || R7 = [I1++];\n"
        "\tCC = AC0;\n"
        "\tIF CC R0 = R6;\n"
        "\tIF CC R1 = R7;\n"
        "\tMNOP || [P0++] = R0 || R6 = [I2++];\n"
        "\tMNOP || [P1++] = R1 || R7 = [I3++];\n"
        "\tIF CC R2 = R6;\n"
        "\tIF CC R3 = R7;\n"
        "\t[P2++] = R2;\n"
        "2:\t[P3++] = R3;\n"
        "\t[P4] = R4;\n"
        "\t[P4 + 8] = R0;\n\t[P4 + 12] = R1;\n\t[P4 + 16] = R2;\n\t[P4 + 20] = R3;\n"
        "\t(R7:4, P5:3) = [SP++];\n"
        "\tRTS;\n"
        "\t.size _space_hold, . - _space_hold\n"
        "\t.text\n");
#else
static void space_hold(int32_t *const *w, uint32_t *st)
{
    uint32_t ph = st[0];
    for (int t = 0; t < HB; t++) {
        const uint32_t q = ph + st[1];
        for (int ch = 0; ch < N; ch++) {
            if (q < ph) st[2 + ch] = (uint32_t)w[ch][t];
            w[ch][t] = (int32_t)st[2 + ch];
        }
        ph = q;
    }
    st[0] = ph;
}
#endif

/* Per block: the halo's mode and amount for a key bank (a change ramps it out, switches, refills a grain, ramps it
 * in), the grit's hold rate: P2 above 128 lowers it from 22.05 kHz to `grit_low` semitones below (a fixed rate: the
 * track's LFO on P2 moves it). */
COLD void twists(Ctl *c, int32_t bank)
{
    Halo *s = &c->ha;
    if (s->mode != bank) {
        if (s->amt > 0) {
            s->amt = maxi(s->amt - SH_STEP, 0);
        } else {
            s->mode = bank;
            s->fill = GRAIN / HB + 2;
        }
    } else if (bank) {
        if (s->fill)
            s->fill--;
        else
            s->amt = mini(s->amt + SH_STEP, 32767);
    }
    int32_t d = c->color_s - TONE_TOP;
    c->grit[1] = 0;
    if (d > 0) {
        uint32_t r = exp2q(-(int32_t)mulk((uint32_t)opz_tweak(OPZ_TWEAK_GRIT_LOW) * 5461u, (uint32_t)(2 * d + (d >> 7))));
        c->grit[1] = (r > 65535 ? 65535 : r) << 16;
    }
}

COLD void stage_feedback(Ctl *c, Scratch *x)
{
    int32_t *w[N];
    for (int ch = 0; ch < N; ch++) w[ch] = c->tank[ch].d + c->tank[ch].pos;
    const int32_t k01 = pack2(c->k.gain[0], c->k.gain[1]), k23 = pack2(c->k.gain[2], c->k.gain[3]);
#if ASM_ON(8)
    space_feedback(x->o[0], x->tin[0], w, k01, k23);
#else
    for (int t = 0; t < HB; t++) {
        int32_t f0 = mulL(k01, x->o[0][t]), f1 = mulh(k01, x->o[1][t]);
        int32_t f2 = mulL(k23, x->o[2][t]), f3 = mulh(k23, x->o[3][t]);
        int32_t sum = (f0 + f1 + f2 + f3) >> 1;
        w[0][t] = sat_tank(f0 - sum + x->tin[0][t]);
        w[1][t] = sat_tank(f1 - sum + x->tin[1][t]);
        w[2][t] = sat_tank(f2 - sum + x->tin[2][t]);
        w[3][t] = sat_tank(f3 - sum + x->tin[3][t]);
    }
#endif
    if (c->grit[1]) space_hold(w, c->grit);
    for (int ch = 0; ch < N; ch++) fixup32(&c->tank[ch]);
}

/* The output: the two rows of the lines / 4, back to 44.1 kHz (each half-rate frame, then the midpoint to the
 * next), plus the echoes, x the ramped gains. Returns a bound of the tail's peak (Q23), from four frames. */
#if ASM_ON(13)
/* 34 bundles per half-rate frame: o0 .. o3 through I0 (o0, o1) and I3 (o2, o3) and the echoes through I1 (L, R, L, R)
 * by their strides (M0 .. M3); st = row_l, row_r, dg_l, dg_r reloaded beside the ALU; the frame's last output goes
 * out in the next frame's first bundle. Reads one frame of o past the block (unused, inside the pool). */
void space_out(const int32_t *o, const int32_t *echo, fract32 *out, int32_t *st, int32_t gl, int32_t gr);
__asm__(".section .text.space_out,\"ax\",@progbits\n"
        "\t.align 4\n"
        "\t.type _space_out, STT_FUNC\n"
        "_space_out:\n"
        "\t[--SP] = (R7:4);\n"
        "\tI0 = R0;\n\tI1 = R1;\n\tP0 = R2;\n"
        "\tP1 = [SP + 28];\n\tR6 = [SP + 32];\n\tR7 = [SP + 36];\n"
        "\tM0 = 128 (X);\n\tM1 = -124 (X);\n\tM2 = 256 (X);\n\tM3 = -252 (X);\n"
        "\tI3 = I0;\n\tI3 += M2;\n"
        "\tP2 = 32 (X);\n"
        "\tMNOP || R0 = [I0 ++ M0] || R4 = [I3 ++ M0];\n"
        "\tMNOP || R1 = [I0 ++ M1] || R5 = [I3 ++ M1];\n"
        "\tR4 = R4 + R5, R5 = R4 - R5;\n"
        "\tLSETUP(1f, 2f) LC0 = P2;\n"
        "1:\tR2 = R0 + R1, R3 = R0 - R1 || R0 = [P1] || R1 = [I1 ++ M2];\n"       /* the rows */
        "\tR2 = R2 - R4 (S);\n"
        "\tR3 = R3 - R5 (S) || R4 = [P1 + 8] || R5 = [I1 ++ M3];\n"
        "\tR2 = R2 >>> 2;\n"
        "\tR3 = R3 >>> 2 || [P1] = R2 || NOP;\n"
        "\tR0 = R0 + R2 (S);\n"                                                    /* L, the midpoint */
        "\tR0 = R0 >>> 1;\n"
        "\tR0 = R0 + R1 (S);\n"
        "\tR6 = R6 + R4 (S) || R1 = [P1 + 4] || NOP;\n"
        "\tA1 = R6.H * R0.L (M), A0 = R6.H * R0.H || [P1 + 4] = R3 || NOP;\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR0 = (A0 += A1);\n"
        "\tR0 = R0 << 11 (S);\n"
        "\tR1 = R1 + R3 (S) || [P0++] = R0 || NOP;\n"                              /* R, the midpoint */
        "\tR1 = R1 >>> 1 || R4 = [P1 + 12] || NOP;\n"
        "\tR1 = R1 + R5 (S) || R5 = [I1 ++ M2] || NOP;\n"
        "\tR7 = R7 + R4 (S);\n"
        "\tA1 = R7.H * R1.L (M), A0 = R7.H * R1.H;\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR1 = (A0 += A1) || R4 = [P1 + 8] || NOP;\n"
        "\tR1 = R1 << 11 (S);\n"
        "\tR0 = R2 + R5 (S) || [P0++] = R1 || R5 = [I1 ++ M3];\n"                 /* L, the frame */
        "\tR6 = R6 + R4 (S) || R4 = [P1 + 12] || NOP;\n"
        "\tA1 = R6.H * R0.L (M), A0 = R6.H * R0.H;\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR0 = (A0 += A1);\n"
        "\tR0 = R0 << 11 (S);\n"
        "\tR1 = R3 + R5 (S) || [P0++] = R0 || NOP;\n"                              /* R, the frame */
        "\tR7 = R7 + R4 (S) || R0 = [I0 ++ M0] || R4 = [I3 ++ M0];\n"
        "\tA1 = R7.H * R1.L (M), A0 = R7.H * R1.H || R5 = [I3 ++ M1] || NOP;\n"
        "\tA1 = A1 >>> 15;\n"
        "\tR3 = (A0 += A1) || R1 = [I0 ++ M1] || NOP;\n"
        "\tR3 = R3 << 11 (S);\n"
        "2:\tR4 = R4 + R5, R5 = R4 - R5 || [P0++] = R3 || NOP;\n"
        "\t(R7:4) = [SP++];\n"
        "\tRTS;\n"
        "\t.size _space_out, . - _space_out\n"
        "\t.text\n");
#endif

static __attribute__((noinline)) int32_t stage_out(Ctl *c, Scratch *x, fract32 *out, int32_t gl, int32_t dgl,
                                                   int32_t gr, int32_t dgr)
{
#if ASM_ON(13)
    c->dg_l = dgl;
    c->dg_r = dgr;
    space_out(x->o[0], x->echo[0], out, &c->row_l, gl, gr);
#else
    int32_t pl = c->row_l, pr = c->row_r;
    const int32_t *el = x->echo[0], *er = x->echo[1];
    for (int n = 0; n < HB; n++) {
        int32_t o0 = x->o[0][n], o1 = x->o[1][n], o2 = x->o[2][n], o3 = x->o[3][n];
        int32_t rl = (o0 + o1 - o2 - o3) >> 2, rr = (o0 - o1 - o2 + o3) >> 2;
        gl += dgl;
        gr += dgr;
        out[0] = opz_shl_q31(mulh(gl, ((pl + rl) >> 1) + el[0]), 11);   /* Q23 x the wet gain / 8 -> Q31 */
        out[1] = opz_shl_q31(mulh(gr, ((pr + rr) >> 1) + er[0]), 11);
        gl += dgl;
        gr += dgr;
        out[2] = opz_shl_q31(mulh(gl, rl + el[1]), 11);
        out[3] = opz_shl_q31(mulh(gr, rr + er[1]), 11);
        out += 4;
        el += 2;
        er += 2;
        pl = rl;
        pr = rr;
    }
    c->row_l = pl;
    c->row_r = pr;
#endif
    int32_t pk = 0;
    for (int n = 0; n < HB; n += 8) {
        int32_t o0 = x->o[0][n], o1 = x->o[1][n], o2 = x->o[2][n], o3 = x->o[3][n];
        pk = maxi(pk, maxi(absi(o0 + o1 - o2 - o3), absi(o0 - o1 - o2 + o3)));
    }
    return pk;
}

static int32_t stage_mix(Ctl *c, Scratch *x, fract32 *out, int32_t gl, int32_t dgl, int32_t gr, int32_t dgr)
{
    stage_feedback(c, x);
    return stage_out(c, x, out, gl, dgl, gr, dgr);
}

/* ---- control --------------------------------------------------------------------------------------------------- */

static int32_t smooth(int32_t s, int32_t t) { return s + (((t - s) * PARAM_COEF) >> 16); }

/* The lines' modulation depth, half-rate frames Q16: (min + (1.6 ms - min) color^2 + 0.5 ms blur) x 22.05 kHz, min
 * `mod_depth` hundredths of a ms (tweak; rebonze's 0.25 ms). */
INLINE int32_t mod_depth(int32_t color, int32_t blur)
{
    const int32_t lo = opz_tweak(OPZ_TWEAK_MOD_DEPTH) * 14451;
    uint32_t c2 = mulu((uint32_t)color, (uint32_t)color);
    return lo + (int32_t)mulu(c2, (uint32_t)(2312110 - lo)) + (int32_t)mulu((uint32_t)blur, 722534u);
}

/* The halo's injection (Q14, full amount) and smear for the coefficients k was made for, in the block after them (20
 * cycles a sample). As rebonze's: k = min(0.9, share x (1 + grow x (space - 0.3) / 0.7)); the shifted signal brings
 * k^2 x the energy the lines lose per pass at min(RT60, 2.5 s) (line 0's: the shortest). Both capped so that their
 * loops decay as fast as the lines (short rooms). */
COLD void halo_coef(Coef *k)
{
    const int32_t hm = k->hm, lrt = k->lrt;
    k->halo = 0;
    if (!hm) return;
    const uint16_t *m = k_halo[hm - 1];
    const uint32_t v = (uint32_t)maxi(k->sp - 19661, 0);
    int32_t kq = (int32_t)(m[1] + mulu(m[2], (uint32_t)mini((int32_t)(v + mulk(v, 28087)), 65536)));
    const uint32_t e = mulu(mulu((uint32_t)k->size, exp2q(-mini(lrt, 86630))), k_gain_k[0]);
    const uint32_t loss = 65536 - exp2q(-(int32_t)(e << 1)), ir = exp2q(-lrt - CAL_RT);
    k->halo = mini((int32_t)(mulu((uint32_t)mini(kq, 58982), isqrt(loss << 16)) >> 1),
                   (int32_t)(exp2q(-(int32_t)mulu(ir, CAL_HALO)) >> 2));
    k->smear = mini(14746 + (int32_t)mulk((uint32_t)k->bl, 9830), (int32_t)(exp2q(-(int32_t)mulu(ir, CAL_SMEAR)) >> 1));
}

/* The coefficients for the smoothed parameters and the size. */
COLD void coefficients(Coef *k, int32_t sp, int32_t p2, int32_t bl, int32_t size, int32_t hm)
{
    k->sp = sp;
    k->co = p2;
    k->bl = bl;
    k->size = size;
    k->hm = hm;
    const int32_t cm = p2 < 32768 ? p2 << 1 : 65535;        /* the tone: P2 0 .. 128, its top above (the modulation) */
    const int32_t co = mini(cm, ((65535 - p2) * DARK_K) >> 12);   /* the filters': back to 0 from P2 192 to 255 */
    int32_t log2rt = LOG2_RT0_Q16 + (int32_t)mulu((uint32_t)sp, LOG2_RTK_Q16);
    int32_t cal = CAL_RT;
    k->damp = table33(k_damp, co);
    k->damp2 = table33(k_damp2, mini(co, 25 << 11));
    k->damp2r = table33(k_damp2r, co);
    /* The bright tone's and the grit's losses per pass given back in the gains (with the halo, the grit's only as dark
     * as the tone: in a bright tone the halo makes it up), the halo's lengthening taken off the RT60 (its injection:
     * halo_coef). */
    k->lrt = log2rt;
    const uint32_t g0 = (uint32_t)maxi(p2 - TONE_TOP, 0) << 1, s2 = mulu((uint32_t)sp, (uint32_t)sp);
    const uint32_t dk = g0 ? (uint32_t)(65535 - co) : 0, s4 = mulu(s2, s2), s8 = mulu(s4, s4);  /* the dark grit */
    const uint32_t d2 = mulu(dk, dk);
    uint32_t lg = mulk(g0, CAL_GRIT + mulk(s2, CAL_GRIT_SP));
    if (hm) {
        const uint16_t *m = k_halo[hm - 1] + 3;
        const int32_t in = (int32_t)(mulk(mulu(g0, g0), m[2]) + mulk(dk - d2, m[3])) - m[4];
        const int32_t give = m[0] + (int32_t)mulk((uint32_t)co, m[1]) + (((int32_t)(s8 >> 1) * in) >> 15);
        cal -= give;
        lg = mulk(lg, dk);                                   /* bright grit: none */
    } else {
        lg -= mulk(lg, mulk(s8, dk - d2));                    /* half dark: x (1 - d (1 - d) space^8) */
    }
    const int32_t boost = (int32_t)(mulk((uint32_t)co, CAL_TONE) + lg);
    uint32_t a = mulu((uint32_t)size, exp2q(-log2rt - cal)); /* 256 size / rt (half-rate frames) */
    for (int ch = 0; ch < N; ch++) {
        int32_t e = (int32_t)mulu(a, k_gain_k[ch]);
        int32_t g = (int32_t)exp2q(-e);
        g += ((g >> 4) * (boost >> 2)) >> 11;                   /* x (1 + boost / 2) */
        if (g > 65470) g = 65470;                            /* 0.999 */
        k->gain[ch] = g >> 1;
    }
    k->ap_g = (bl * 22938) >> 16;                            /* 0.7 blur */
    k->diff_v = (int32_t)isqrt((uint32_t)bl << 14);         /* bl < 65536: < 32768 */
    k->plain = (int32_t)((isqrt((uint32_t)(65536 - bl) << 14) * IN_NORM) >> 15);
    /* the echoes: 1, 0.66, 0.31 at keys 0, 1, 2 of a bank, none from 3 on (their kernel skipped), x min(1, 2 space) */
    int32_t echo = (int32_t)mulu((uint32_t)maxi(65536 - (int32_t)(((uint32_t)bl * 39322u) >> 14), 0),
                                 sp < 32768 ? (uint32_t)sp << 1 : 65536u);
    k->er_level = (echo * 19661) >> 16;                      /* 0.6 echo */
    /* the wet level: 2 max(1, rt / 2)^-0.1 (5 kHz / cutoff)^0.12 / sqrt(1 + 0.5 echo^2), Q16 */
    uint32_t n1 = exp2q(-(int32_t)(((uint32_t)maxi(0, log2rt - 65536) * 6554u) >> 16));
    uint32_t n2 = exp2q(10396 - (int32_t)(((uint32_t)co * 23593u) >> 16));
    int32_t n3 = k_echo_norm[echo >> 11];                    /* echo: 0 .. 65536 */
    uint32_t wet = (mulu(n1, n2) * (uint32_t)n3) >> 14;      /* x 2: Q16 */
    k->wet = (int32_t)(wet << 13);                           /* x 2 / 8, Q31 */
    k->depth = mod_depth(cm, bl);
    const int32_t rlo = opz_tweak(OPZ_TWEAK_MOD_RATE) * 65536 / 1000;    /* folded on the device */
    k->rate = (uint32_t)(rlo + (int32_t)mulk((uint32_t)cm, (uint32_t)(65536 - rlo)));   /* `mod_rate` .. 1 Hz, Q16 */
}

/* The smoothed parameters jump to their targets, the delays to theirs (no dip, no glide), the filters and LFOs from
 * rest. */
COLD void snap(Ctl *c, int32_t space, int32_t color, int32_t blur)
{
    c->tsz_space = space;
    c->room_t = room(space);
    c->space_g = c->space_p = space;
    geometry(&c->geo, space, blur);
    c->blur_g = blur;
    c->still = c->dip = c->gap = 0;
    c->tsz = c->gsz = size1_q8(c->room_t) << 7;
    c->space_s = space;
    c->color_s = color;
    c->blur_s = blur;
    coefficients(&c->k, space, color, blur, c->gsz >> 8, c->ha.amt ? c->ha.mode : 0);
    c->coef_skip = 1;                                        /* control: the halo's next */
    for (int ch = 0; ch < N; ch++) {
        c->lfo[ch] = k_lfo_phase[ch];
        c->mod[ch] = mulq31(c->k.depth, opz_sine(c->lfo[ch]));
    }
    clear32(c->lp, (int32_t)(c->er_hp + 2 - c->lp));        /* the filters and softenings */
    targets(c);
    for (int ch = 0; ch < N; ch++) {
        c->ld[ch] = c->lt[ch];
        c->apd[ch] = c->apt[ch];
    }
    c->gain_l = c->gain_r = -1;     /* the output gains start at their targets */
    c->row_l = c->row_r = 0;
    c->quiet = 0;
}

/* LFOs: each line's modulation at the end of the block (frames Q16), at most 8 frames from where it was. */
COLD void lfos(Ctl *c, int32_t *mod_end)
{
    for (int ch = 0; ch < N; ch++) {
        c->lfo[ch] += mulu((c->k.rate * k_lfo_mul[ch]) >> 15, LFO_HZ_INC);
        mod_end[ch] = clampi(mulq31(c->k.depth, opz_sine(c->lfo[ch])), c->mod[ch] - (8 << 16),
                             c->mod[ch] + (8 << 16));
    }
}

COLD void advance_all(Ctl *c)
{
    for (int i = 0; i < 4 + (STEPS - 1) * N; i++) advance(&c->lines[i], i < 2 ? BLOCK : HB);
    for (int ch = 0; ch < N; ch++) advance32(&c->tank[ch]);
    c->ap_pos = (c->ap_pos + HB) & AP_MASK;
}

/* The tank's size glides to its target: a one-pole of 200 ms, at most 24 semitones per second (per block). A
 * recirculating line resized carries its tail along: the tail's pitch follows the size (an octave down per doubling),
 * at most that fast. */
COLD void glide(Ctl *c, int32_t space_t)
{
    if (space_t != c->tsz_space) {
        c->room_t = room(space_t);
        c->tsz = size1_q8(c->room_t) << 7;
        c->tsz_space = space_t;
    }
    int32_t d = c->tsz - c->gsz, a = absi(d);
    if (!d) return;
    if (a > GLIDE_SNAP) {
        int32_t cap = maxi((int32_t)mulu((uint32_t)c->gsz, GLIDE_R), GLIDE_SNAP);
        a = clampi((int32_t)mulu((uint32_t)a, GLIDE_A), GLIDE_SNAP, cap);
    }
    c->gsz += d < 0 ? -a : a;
    targets(c);
}

/* Per block: the smoothed parameters, the tank's glide, the input side's dip (when blur moved, space moved by 1/8, or
 * rested off its delays' target; its delays jump at the dip's bottom), the coefficients (every other block while
 * they move), the output gains' targets (the wet level x level x balance, Q31: mulh reads their high half) and their
 * steps across the block. */
COLD void control(Ctl *c, const uint32_t *params, fract32 gain, int32_t space_t, int32_t color_t, int32_t blur_t)
{
    c->space_s = smooth(c->space_s, space_t);
    c->color_s = smooth(c->color_s, color_t);
    c->blur_s = smooth(c->blur_s, blur_t);
    glide(c, space_t);
    if (c->dip == 3) {
        geometry(&c->geo, space_t, blur_t);
        c->space_g = space_t;
        c->blur_g = blur_t;
    } else if (!c->dip) {
        if (c->gap) c->gap--;
        if (space_t != c->space_g || blur_t != c->blur_g) {
            if (space_t != c->space_p) c->still = 0;
            else if (c->still < REST_BLOCKS) c->still++;
            c->space_p = space_t;
            if (!c->gap && (blur_t != c->blur_g || absi(space_t - c->space_g) > DIP_SPACE || c->still >= REST_BLOCKS))
#if defined(SPACE_MODES)
                if (s_mode == 4) {
                    geometry(&c->geo, space_t, blur_t);
                    c->space_g = space_t;
                    c->blur_g = blur_t;
                    c->gap = DIP_GAP;
                } else
#endif
                c->dip = 1;
        }
    }
    Coef *k = &c->k;
    int32_t size = c->gsz >> 8, hm = c->ha.amt ? c->ha.mode : 0;
    if (c->coef_skip) halo_coef(k);                          /* the block after them */
    if ((k->sp != c->space_s || k->co != c->color_s || k->bl != c->blur_s || k->size != size || k->hm != hm) &&
        !c->coef_skip && !c->dip) {                          /* nor in a dip: its blocks cost more */
        coefficients(k, c->space_s, c->color_s, c->blur_s, size, hm);
        c->coef_skip = 1;
    } else {
        c->coef_skip = 0;
    }
    fract32 bal_l, bal_r;
    opz_balance(params[OPZ_P_PAN], &bal_l, &bal_r);
    fract32 wl = mulq31(k->wet, mulq31(opz_param_q31(params[OPZ_P_LEVEL]), gain));
    c->gl_to = mulq31(wl, bal_l);
    c->gr_to = mulq31(wl, bal_r);
    if (c->gain_l < 0) {
        c->gain_l = c->gl_to;
        c->gain_r = c->gr_to;
    }
    c->dg_l = (c->gl_to - c->gain_l) >> 6;
    c->dg_r = (c->gr_to - c->gain_r) >> 6;
}

/* After the block: the gains at their targets, the lines on, the dip's next block; sleep once silent longer than the
 * longest path (tail start + spread + 2.5 size + 0.25 s, at 44.1 kHz). */
COLD void finish(Ctl *c, int32_t loud, int32_t tail)
{
    c->gain_l = c->gl_to;
    c->gain_r = c->gr_to;
    advance_all(c);
    c->ap_turn++;
    if (c->dip && ++c->dip > 4) {
        c->dip = 0;
        c->gap = DIP_GAP;
    }
    if (!loud && tail <= QUIET_TAIL) {
        c->quiet += BLOCK;
        const Geo *g = &c->geo;
        int32_t path = ((g->late_q8 + 2 * g->spread + 5 * (c->gsz >> 8)) >> 8) + 11025;
#if defined(SPACE_NO_SLEEP)
        (void)path;
        if (0) {
#else
        if (c->quiet > path && !c->dip) {
#endif
            c->sleeping = 1;
            c->quiet = 0;
        }
    } else {
        c->quiet = 0;
    }
}


/* Clears the next CLEAR_BYTES of the pool (the effect stays silent meanwhile); the layout's size and where it starts
 * are multiples of 4 bytes. */
NO_LIBCALLS void clear_some(State *s, fract32 *dst)
{
    uint32_t end = s->cleared + CLEAR_BYTES;
    if (end > s->used) end = s->used;
    clear32(s->mem + s->cleared, (int32_t)(end - s->cleared) >> 2);
    s->cleared = end;
    silence(dst);
}

#if defined(SPACE_TRIP) && defined(__bfin__)
#define RENDER_FX render_block
static void render_block(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out,
                         fract32 gain);

/* The tripwire: a block slower than SPACE_TRIP cycles per sample beeps for 100 ms (high: it cleared the pool). */
SMALL void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    State *s = state;
    const int clearing = s->mem && (!s->c || s->cleared < s->used);
    uint32_t t0, t1;
    __asm__ volatile("%0 = CYCLES;" : "=d"(t0));
    render_block(params, pitchBend, state, in, out, gain);
    __asm__ volatile("%0 = CYCLES;" : "=d"(t1));
    if (!s->mem || !out) return;
    if (t1 - t0 > 64u * (SPACE_TRIP)) {
        s->beep = 69;
        s->beep_hi = clearing;
    }
    if (s->beep) {                                           /* the beep replaces the output */
        s->beep--;
        const int32_t m = s->beep_hi ? 8 : 32;               /* half periods of 8 or 32 frames */
        for (int32_t t = 0; t < BLOCK; t++) out[2 * t] = out[2 * t + 1] = (t & m) ? 0x10000000 : -0x10000000;
    }
}
#elif defined(SPACE_METER) && defined(__bfin__)
#define RENDER_FX render_block
static void render_block(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out,
                         fract32 gain);

/* The meter: renderFX timed with the cycle counter; the slowest block, per sample / 100, shown as the FX timing. */
void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    State *s = state;
    const int on = s->c && s->c->started;                    /* from the block after the pool's clearing and start */
    uint32_t t0, t1;
    __asm__ volatile("%0 = CYCLES;" : "=d"(t0));
    render_block(params, pitchBend, state, in, out, gain);
    __asm__ volatile("%0 = CYCLES;" : "=d"(t1));
    if (!on) return;
    if (t1 - t0 > s->meter_worst) s->meter_worst = t1 - t0;
    int32_t k = (int32_t)(s->meter_worst / (64 * 100));
    if (k > 23) k = 23;
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_HAS_FX_TIMING, s->track), 1);   /* every block: a track change clears it */
    if (k + 1 != s->meter_shown) {                           /* the pattern's byte: only on a change */
        s->meter_shown = k + 1;
        s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_FX_TIMING, s->track), k);
    }
}
#else
#define RENDER_FX renderFX
#endif

SMALL void RENDER_FX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out,
                     fract32 gain)
{
    (void)pitchBend;
    State *s = state;
    fract32 *dst = out ? out : (fract32 *)in;
    if (!s->mem) {                                           /* master or tape: the mix stays as it is */
        if (out)
            for (int i = 0; i < 2 * BLOCK; i++) out[i] = in[i];
        return;
    }
#if defined(SPACE_ARM)
    if (!s->armed) {
        silence(dst);
        return;
    }
#endif
    if (!s->c) {
        s->used = layout(s);
        s->c = (Ctl *)s->mem;
        s->cleared = (sizeof(Ctl) + 3) & ~3u;
    }
    Ctl *c = s->c;
    if (s->cleared < s->used) {                              /* the pool holds another plug's bytes: clear it first */
        clear_some(s, dst);
        return;
    }
    Scratch *x = (Scratch *)(s->mem + ((sizeof(Ctl) + 3) & ~3u));

    /* ---- the parameters' targets ---- */
    int32_t space_t = (int32_t)((params[OPZ_P_P1] & 0x7fffffffu) >> 15);
#if defined(SPACE_COLOR)
    int32_t color_t = (SPACE_COLOR) * 257;
#else
    int32_t color_t = (int32_t)((params[OPZ_P_P2] & 0x7fffffffu) >> 15);
#endif
#if defined(SPACE_MODES)
    if (s_mode == 2) {
        if (!s->space_a) s->space_a = space_t + 1;
        space_t = s->space_a - 1;
    }
#endif
#if defined(SPACE_KEY)
    int32_t key = SPACE_KEY;
#else
    int32_t key;
#if defined(SPACE_ARM)
    key = s->key;
    if (s->armed == 1)
#endif
    {
        key = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_FX_TIMING, s->track));
        if (key < 0 || key > 23) key = 5;
    }
#endif
    int32_t blur_t = k_blur[key & 7];
    if (!c->started) {                                       /* the dips' tables, the state from rest: silent */
        build_tabs(c->tabs);
        snap(c, space_t, color_t, blur_t);
        c->started = 1;
        silence(dst);
        return;
    }

    /* ---- the input into its lines; sleep while silent ---- */
    int32_t loud = stage_write(c, in);
    if (c->sleeping) {
        if (!loud) {
            for (int side = 0; side < 2; side++) advance(&c->in[side], BLOCK);
            silence(dst);
            return;
        }
        c->sleeping = 0;
        snap(c, space_t, color_t, blur_t);
    }

    control(c, params, gain, space_t, color_t, blur_t);
    twists(c, key >> 3);
    int32_t mod_end[N];
    lfos(c, mod_end);

    stage_sides(c, x, c->k.er_level != 0);
    decimate(x);
    if (c->dip) dip_tail(x, c->dip);
    stage_fir(c, x);
    stage_diffuser(c, x);
    stage_tank(c, x, mod_end);
    if (c->ha.mode) halo(c, x);
    int32_t tail = stage_mix(c, x, dst, c->gain_l, c->dg_l, c->gain_r, c->dg_r);
    finish(c, loud, tail);
}

OPZ_EXPORTS_FX();
