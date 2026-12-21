/*
 * supasaw — a JP-8000-style supersaw with a drive, for the OP-Z's synth tracks (bass, lead, arp, chord).
 *
 *   P1   detune  0..128: how far the side saws spread around the centre one: unison (0) .. 100 cents for the outer
 *                pair (128), on a curve that keeps the bottom of the knob fine and the top wide; 129..255: the mix
 *                through a soft-clip drive (+24 dB, the loudness kept), the detune falling back to unison (255)
 *   P2   mix     0..128: the centre saw alone .. the side saws over it, on the JP-8000's gain curves;
 *                129..255: the same mix back down to the centre alone, the centre saw an octave lower; every mix at
 *                the loudness of the centre saw alone
 *   pan  width   the side saws' stereo width: mono (0), 70 % (centre), 150 % (255), at one loudness; the voice itself
 *                is not panned
 *
 * Seven band-limited saws per voice: a centre saw and three pairs of side saws at the JP-8000's relative offsets. The
 * side saws are split into two groups spread apart (width); a high-pass that follows the centre saw takes the low
 * beating mud out, as on the original. The host's ADSR (updated every block), velocity, the track's gain and level set
 * the output, as on TE's engines (the OS applies neither level nor pan). P1, P2, the envelope knobs, level and pan are
 * read each block, so the OP-Z's LFO on any of them works; the filter is the OS's (no flag 0x04).
 *
 * Loudness: P1's upper half (the drive, the detune falling back) within about 0.8 dB of 128's (at 255 the unison saws
 * partly cancel, as at P1 0); every P2 mix within about 0.6 dB of the centre saw alone from P1 80 up, 1 dB from 32
 * (below, the saws barely move apart and the mix reshapes one waveform). A voice peaks about -14 dBFS at velocity 127,
 * level 142 on the lead track (-11 at level 200); four voices on the chord track at level 255, velocity 127, up to
 * about -1 dBFS. The drive comes before the envelope: velocity, the envelope and level change its loudness, not its
 * grit. There is no oversampling: high driven notes alias.
 *
 * CPU (`opz cycles`, measured on version 9's code, chord C3-E4): 124 cycles per sample per voice, 140 under the drive;
 * worst block 181 at the top of the keyboard (budget: target 150, sustained 167, one block 188). About 87 of it is the
 * fixed part: the high-pass, the envelope and the output gains. Each saw is a branch-free naive pass (two saws per
 * loop) plus a PolyBLEP correction on the two samples around each wrap, found per block, never per sample: the cost
 * grows with the wraps, so the side saws fade out above 5.5 kHz (2.75 kHz under the drive) and every saw is silent
 * past Nyquist.
 *
 * Built with -mspecld-anomaly and -mcsync-anomaly (plug.json cflags, dev/docs/engines.md rule 10: no load in a
 * branch's shadow; the second changes nothing here). The same bits out, 2 cycles a sample more. A CSYNC after the
 * loops into s_saws and at render's end (rule 12, drain()), the same bits.
 *
 * The offsets and the mix curves follow Adam Szabo's published measurements of the JP-8000 ("How to Emulate the Super
 * Saw", 2010).
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_env.h"

#define SAWS      7
#define SIDE      3                     /* side saws per group: (SAWS - 1) / 2 */
#define PCT       21474836              /* 1 % in Q31 */
#define CURVE     (50 * PCT)            /* P1's curve: halfway between straight and cubic */
#define OUTER     5461                  /* 100 cents in octaves, Q16: the outer pair's detune at P1 = 255 */
#define P2_MID    33024                 /* opz_param_u16 between bytes 128 (32896) and 129 (33153) */
#define ZONE_UP   65281u                /* 2^31 / 32896: 0..1 over bytes 0..128 */
#define ZONE_DOWN 65795u                /* 2^31 / 32639: 1..0 over bytes 128..255 */

/* The drive's pre-gain (+24 dB, as a shift) and half its make-up gain, Q31: the pre-gain taken back out, and the
 * 12.1 dB the clipping takes off the loudness (measured on held chords) given back. */
#define DRIVE_SHIFT 4
#define DRIVE_POST  270258827
/* +3 dB on every voice (half of it, Q31, then doubled): at level 128 supasaw's presets play at TE's synths' median
 * loudness on their track (v7; the presets' levels came down as much). */
#define OUT_BOOST   1516700640
#define TOP_FADE  536870912u            /* 2^29: the side saws start fading (5.5 kHz) */
#define TOP_GONE  759250125u            /* 2^29.5: they are gone (7.8 kHz); 158217 = 2^31 / ((TOP_GONE - TOP_FADE) >> 14) */
#define TOP_FADE_B 268435456u           /* an octave lower in P1's upper half, which the drive costs (2.75 to 3.9 kHz); */
#define TOP_GONE_B 379625062u           /* 316457 = 2^31 / ((TOP_GONE_B - TOP_FADE_B) >> 14), floored to stay below 2^31 */

/* JP-8000 mix (Szabo): centre gain 1 - 0.55366 m; side gain -0.73764 m^2 + 1.2841 m + 0.044372, halved here. */
#define GC_SLOPE  1188975797            /* 0.55366 */
#define GS_C0     47644072              /* 0.044372 / 2 */
#define GS_C1     1378791876            /* 1.2841 / 2 */
#define GS_C2     792034919             /* 0.73764 / 2 */

/* Loudness (see render): the model's power of the centre saw alone (P2 0) at 70 % width, and the side saws' weight
 * with the centre an octave down, where the high-pass at its fundamental leaves more of their fundamentals (Q16). */
#define REF_POWER 269351395u
#define SUB_SIDES 91750u                /* 1.4 */

/*
 * The side saws' offsets relative to the outer one (JP-8000: -0.110, -0.063, -0.020, 0, +0.020, +0.062, +0.107 of the
 * frequency at full detune), Q15: the outer pair, the middle pair, the inner pair. Group A plays left of centre,
 * group B right of it; each pair gives one saw to each group, alternating which side gets the flat one.
 */
static const int16_t k_pos_a[SIDE] = { -32768, 18514, -5816 };
static const int16_t k_pos_b[SIDE] = { 32002, -18730, 5931 };

/* ---- per-voice state: the host does not clear it between notes, init() does ------------------------------------ */
typedef struct State {
    uint32_t saw[SAWS];         /* naive saw values, phase + 2^31 (Q32 turns): [0] centre, [1..3] group A, [4..6] B */
    fract32 lp_l, lp_r;         /* the low-pass the high-pass subtracts */
    fract32 track_gain;         /* TE's gain for the voice's track, from init */
    fract32 amp;                /* velocity x track gain, set at note-on */
    OpzGains gains;             /* the output gains (level, key), ramped per sample */
    int32_t driven;             /* the last block went through the drive */
} State;

_Static_assert(sizeof(State) <= OPZ_VOICE_STATE_BYTES, "the voice state must fit in OPZ_VOICE_STATE_BYTES");

static const ModuleCallbackInterface *s_cb;

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = 0;
    return 1;
}

/* Clear the state, keep the track's gain, and start the saws at scattered phases (free-running saws never line up). */
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2; (void)mem; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->track_gain = opz_track_gain(track);
    uint32_t p = 0;
    for (int k = 0; k < SAWS; k++, p += 0x9e3779b9u) s->saw[k] = p;
}

/* Velocity (x the track's gain, as TE's engines) and the output gains restarting at their targets; the saws run free
 * (every note different). Each store is one word, so render() can run in the middle. Never store a frequency here (legato skips onNoteOn); params are not read (they are the
 * note's latched words, render gets every block's). */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)params;
    State *s = state;
    s->amp = opz_mul_q31(opz_velocity_q31(velocity), s->track_gain);
    s->gains.started = 0;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/* CSYNC after a hardware loop that stores to s_saws (a static: the slot, external memory) and at render's end. A BF707
 * core can hang when an interrupt returns into a hardware loop storing to external memory, a CSYNC after it cures that,
 * a NOP doesn't (dev/docs/engines.md rule 12). The same bits. Also right after the loops GCC may place below render's
 * return, where the build's static check, which reads the listing in order, would miss render's own. */
static inline void drain(void)
{
#if defined(__bfin__)
    __asm__ volatile("CSYNC;" ::: "memory");
#endif
}

static inline int32_t clampi(int32_t v, int32_t lo, int32_t hi) { return v < lo ? lo : v > hi ? hi : v; }

/* 16 x 16 -> 32 fractional multiply, one Blackfin instruction (-1 x -1 saturates), the same bits on the host. */
#if defined(__bfin__)
static inline fract32 mul16(int32_t a, int32_t b) { return __builtin_bfin_mult_fr1x32((fract16)a, (fract16)b); }
#else
static inline fract32 mul16(int32_t a, int32_t b)
{
    int32_t p = (int32_t)(fract16)a * (fract16)b;
    return p == 0x40000000 ? INT32_MAX : p * 2;
}
#endif

/*
 * Scratch for one render call: the centre saw and the two side groups over the block, each saw at a sixteenth of full
 * scale. Shared by every voice, which is safe because the OS renders voices one after the other and every call rewrites
 * what it reads (what must survive a block stays in the voice's state).
 */
static fract32 s_saws[3][OPZ_BLOCK_FRAMES];

/*
 * The saws in two steps, so the per-sample loop has no branch and a saw costs the same at every pitch but for its
 * wraps. First the naive saws, one or two per pass, written into acc (the first of a group) or added to it, at a
 * sixteenth of full scale: `*sp` holds a saw's value, phase + 2^31, and the sample is the value itself.
 */
__attribute__((noinline)) static void saw1(fract32 *acc, uint32_t *sp, uint32_t inc, int first)
{
    uint32_t s = *sp;
    if (first)
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, s += inc) acc[i] = (fract32)s >> 4;
    else
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, s += inc) acc[i] += (fract32)s >> 4;
    *sp = s;
}

__attribute__((noinline)) static void saw2(fract32 *acc, uint32_t *sp, uint32_t inc1, uint32_t inc2, int first)
{
    uint32_t s1 = sp[0], s2 = sp[1];
    if (first)
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, s1 += inc1, s2 += inc2)
            acc[i] = ((fract32)s1 >> 4) + ((fract32)s2 >> 4);
    else
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, s1 += inc1, s2 += inc2)
            acc[i] += ((fract32)s1 >> 4) + ((fract32)s2 >> 4);
    sp[0] = s1;
    sp[1] = s2;
}

/* opz_saw's PolyBLEP residual next to a wrap, (1 - x)^2 with x the distance to the wrap in increments (Q15, from
 * dist >> sh times r16 = 2^30 / (inc >> sh); x <= 1 + 2^-14, so (1 - x)^2 needs no clamp), at the saws' sixteenth of
 * full scale: added just after the wrap, taken off just before it. 16-bit maths: within 2^-14 of the 32-bit residual
 * (renders move by -92 dBFS at most). */
static inline fract32 blep(uint32_t dist, int sh, uint32_t r16)
{
    int32_t u = 32767 - (int32_t)(opz_mul_u16(dist >> sh, r16) >> 15);   /* dist >> sh, r16 < 2^16 */
    return mul16(u, u) >> 4;
}

/*
 * Then the band-limiting: the two samples around each wrap of a saw that started the block at value s0 (phase within
 * one increment of the wrap). The first sample before a wrap comes from a 16-bit quotient (never above the true one,
 * at most three under: a few steps finish it), the next ones a whole number of periods later: m or m + 1 samples after
 * the last one's following sample, m = floor(2^32 / inc) - 1 (a 16-bit guess, one off at most: one product tells),
 * one compare each. Never writes past the block; at most 32 wraps. inc below 2^31, recip = opz_saw_recip(inc).
 */
__attribute__((noinline)) static void saw_wraps(fract32 *acc, uint32_t s0, uint32_t inc, uint32_t recip)
{
    uint32_t p = s0 ^ 0x80000000u, lim = 0u - inc;
    if (inc < 0x2000000u) {   /* below 340 Hz: a wrap in the block at most; none in most blocks (a shift, a compare) */
        if (!inc || (p >= inc && p < lim && lim - p > inc << 6)) return;
    }
    int sh = inc < 0x10000u ? 0 : 15 - opz_norm32((int32_t)inc);   /* inc >> sh in [2^15, 2^16) */
    uint32_t r16 = recip >> (17 - sh);                               /* 2^30 / (inc >> sh), Q15 */
    if (p < inc) acc[0] += blep(p, sh, r16);
    uint32_t k = 0, pk = p;
    if (p < lim) {
        uint32_t d = lim - p;
        if (d >> 6 >= inc) return;   /* the first wrap is a block away */
        k = opz_mul_u16(d >> (sh + 6), r16) >> 24;   /* d / inc: d >> (sh + 6) < 2^16 here */
        pk = p + k * inc;
        while (pk < lim && k < OPZ_BLOCK_FRAMES) pk += inc, k++;
        if (k >= OPZ_BLOCK_FRAMES) return;
    }
    uint32_t m = OPZ_BLOCK_FRAMES;   /* below 690 Hz the next wrap is a block away */
    if (inc >= 0x4000000u) {
        uint32_t f = 2;   /* floor(2^32 / inc), 2 above 2^32 / 3 */
        if (inc <= 0x55555555u) {
            f = r16 >> (sh - 2);
            uint32_t t = f * inc;   /* mod 2^32: (lim, 2^32) or 0 if right, (0, inc] one over, (lim - inc, lim] one under */
            if (t && t <= inc) f--;
            else if (t && t <= lim) f++;
        }
        m = f - 1;
    }
    uint32_t step = m * inc;   /* below 2^32 - inc */
    while (k < OPZ_BLOCK_FRAMES - 1) {
        /* the sample before the wrap sits x increments from it, the one after 1 - x (one LSB of the increment
         * aside): one product gives both residuals, (1 - x)^2 off the first and x^2 onto the second */
        fract32 *a = acc + k;
        int32_t x = (int32_t)(opz_mul_u16(~pk >> sh, r16) >> 15), u;
        x = x > 32767 ? 32767 : x;
        u = 32767 - x;
        uint32_t q = pk + inc + step;   /* below 2^32: the post sample's phase < inc, (m + 1) inc <= 2^32 */
        a[0] -= mul16(u, u) >> 4;
        a[1] += mul16(x, x) >> 4;
        uint32_t under = q < lim;   /* the period's remainder fell short: one sample more */
        k += 1 + m + under;
        pk = q + (inc & (0u - under));
    }
    if (k == OPZ_BLOCK_FRAMES - 1) acc[k] -= blep(~pk, sh, r16);   /* its post sample opens the next block */
}

typedef struct Mix {
    int32_t gc, gs, gw;    /* Q15 gains of the centre saw, the groups' sum and their difference */
    int32_t a;             /* Q15 high-pass coefficient */
} Mix;

/* P1's upper half: a quadratic soft clip, 2 x - x |x| of the input times 2^DRIVE_SHIFT, saturated (flat from full
 * scale on), at half scale (x - x |x| / 2: never above a half). Odd harmonics only. */
static inline fract32 soft_clip(fract32 v)
{
    fract32 x = opz_shl_q31(v, DRIVE_SHIFT);
    return x - (mul16(x >> 16, opz_abs_q31(x) >> 16) >> 1);
}

/*
 * Pass 1: centre and groups to stereo, then the high-pass, written over the groups' scratch (left in [1], right in
 * [2]). The saws go through the gains at 16 bits: a 16 x 16 multiply is one Blackfin instruction, 32 x 32 six. Split
 * from pass 2 so that neither loop runs out of registers. `drive` is a constant at each call (two loops): the drive
 * after the high-pass.
 */
static inline void stereo_block(const Mix *k, fract32 *lp, int drive)
{
    const fract32 *c = s_saws[0];
    fract32 *sa = s_saws[1], *sb = s_saws[2];
    int32_t gc = k->gc, gs = k->gs, gw = k->gw, a = k->a;
    fract32 lp_l = lp[0], lp_r = lp[1];
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        /* centre in Q15; groups' sum and difference: each group is at most a quarter scale, so neither overflows */
        fract32 centre = opz_add_q31(mul16(c[i] >> 12, gc), mul16((sa[i] + sb[i]) >> 15, gs));
        fract32 w = mul16((sa[i] - sb[i]) >> 15, gw);
        fract32 l = opz_add_q31(centre, w), r = opz_sub_q31(centre, w);
        /* the high-pass: the input minus a one-pole low-pass */
        lp_l = opz_add_q31(lp_l, mul16(opz_sub_q31(l, lp_l) >> 16, a));
        lp_r = opz_add_q31(lp_r, mul16(opz_sub_q31(r, lp_r) >> 16, a));
        l = opz_sub_q31(l, lp_l);
        r = opz_sub_q31(r, lp_r);
        if (drive) {
            l = soft_clip(l);
            r = soft_clip(r);
        }
        sa[i] = l;
        sb[i] = r;
    }
    lp[0] = lp_l;
    lp[1] = lp_r;
    drain();
}

/*
 * Pass 2: the envelope and the output gains (level x velocity x track x key x OUT_BOOST, balanced by pan:
 * opz_voice_gains, ramped per sample), ADD into the track buffer. Pass 1 leaves the mix at a quarter of the saws' scale,
 * so each product is doubled, saturating (the gains go in at 16 bits, gl >> 16: gl is at most 0.57, and a voice can
 * reach full scale at the top of the level knob). The level keeps the host's step (opz_env.h); `full`
 * is a constant at each call: 0 decay and release (step 0, one multiply), 2 attack and fade (coef = 1.0: coef x level
 * is level - 1, as opz_mul_q31 floors it), 1 anything else, 3 sustain: the same step as 2, its (1 - r^3) x step taken
 * once per block (`coef` is then that increment): the host aims the step at the sustain level every block, a 256th
 * of the way, so the level moves by a sixty-fourth of a percent of it within a block.
 */
static inline fract32 env_block(fract32 *out, fract32 level, fract32 coef, fract32 step, OpzGains *gains, fract32 dl,
                                fract32 dr, int full)
{
    const fract32 *l = s_saws[1], *r = s_saws[2];
    fract32 gl = gains->l, gr = gains->r;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        int32_t e = level >> 16;
        int32_t el = mul16(e, gl >> 16) >> 16, er = mul16(e, gr >> 16) >> 16;
        out[2 * i] = opz_add_q31(out[2 * i], opz_shl_q31(mul16(l[i] >> 16, el), 1));
        out[2 * i + 1] = opz_add_q31(out[2 * i + 1], opz_shl_q31(mul16(r[i] >> 16, er), 1));
        gl = opz_add_q31(gl, dl);
        gr = opz_add_q31(gr, dr);
        if (full == 3) {
            level = opz_add_q31(level, coef);
        } else if (full == 2) {
            fract32 rr = level - (level > 0);
            int32_t r16 = rr >> 16;   /* r^3 at 16 bits (2^-15 of the step), the step's product at 32 */
            level = opz_add_q31(rr, opz_mul_q31(OPZ_ONE - mul16(mul16(r16, r16) >> 16, r16), step));
        } else {
            level = full ? opz_env_tick(level, coef, step) : opz_env_tick0(level, coef);
        }
    }
    gains->l = gl;
    gains->r = gr;
    return level;
}

/* sqrt(num / den) in Q15, for num and den in [1, 2^30) and a ratio clamped to 0.3..1.7: the ratio through a
 * reciprocal (no division), the root by its series around 1 to the cube (within 1 % from 0.45, 3.5 % at 0.3). Per
 * block. */
static int32_t root_ratio_q15(uint32_t num, uint32_t den)
{
    int sh = opz_norm32((int32_t)den);                          /* den << sh in [2^30, 2^31) */
    fract32 h = opz_recip_q31((int32_t)(den << sh));            /* 1 / (2 den'), den' = (den << sh) / 2^31 */
    fract32 x = sh ? (fract32)(num << (sh - 1)) : (fract32)(num >> 1);
    int32_t r = opz_mul_q31(x, h);                              /* num / den, Q29 */
    r = clampi(r, 161061274, 912680550);                        /* 0.3 .. 1.7 */
    int32_t t = r - (1 << 29), t2 = opz_mul_q31(t, t) << 2, t3 = opz_mul_q31(t2, t) << 2;
    return ((1 << 29) + (t >> 1) - (t2 >> 3) + (t3 >> 4)) >> 14;
}

void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    State *s = state;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
    s_cb->updateParametersADSR(env, params[OPZ_P_ATTACK], params[OPZ_P_DECAY], params[OPZ_P_SUSTAIN],
                               params[OPZ_P_RELEASE]);

    /* ---- per block: the knobs, the increments ------------------------------------------------------------------ */
    /* pitch at the middle of the block (a glide moves in 1.5 ms steps), held below Nyquist; a slope that would carry it
     * past 0 or 2^32 (never the OS's: its pitches stay under 2^31) leaves the block's own pitch */
    int32_t half = pitchSlope * (OPZ_BLOCK_FRAMES / 2);
    uint32_t inc = pitch + (uint32_t)half;
    if (half < 0 ? inc > pitch : inc < pitch) inc = pitch;
    if (inc > 0x7fffffffu) inc = 0x7fffffffu;

    /* P1 -> detune: d = x + curve (x^3 - x), then the outer pair's offset in octaves (Q16); x rises over the knob's
     * lower half and falls back over its upper half, under the drive */
    int32_t u1 = opz_param_u16(params[OPZ_P_P1]);
    int drive = u1 > P2_MID;
    uint32_t xu = drive ? (uint32_t)(65535 - u1) * ZONE_DOWN : (uint32_t)u1 * ZONE_UP;
    fract32 x = xu > 0x7fffffffu ? OPZ_ONE : (fract32)xu;
    fract32 d = opz_add_q31(x, opz_mul_q31(CURVE, opz_mul_q31(opz_mul_q31(x, x), x) - x));
    int32_t outer = opz_mul_q31(d, OUTER);

    /* P2 -> the side mix m (0..1) and the centre's octave: up to byte 128 m rises with the knob, from 129 it falls
     * back, the centre saw an octave down */
    int32_t u2 = opz_param_u16(params[OPZ_P_P2]);
    int sub = u2 > P2_MID;
    uint32_t mu = sub ? (uint32_t)(65535 - u2) * 65795u : (uint32_t)u2 * 65281u;   /* 2^31 / 32639, 2^31 / 32896 */
    fract32 m = mu > 0x7fffffffu ? OPZ_ONE : (fract32)mu;

    /* the saws: the centre (an octave down in P2's upper half; silent at or past Nyquist, where a band-limited saw has
     * nothing left), then each group, two at a time. A saw's BLEP reciprocal is the note's divided by its pitch ratio:
     * one multiply instead of a reciprocal. */
    uint32_t r0 = opz_saw_recip(inc), c0 = s->saw[0];
    uint32_t ic = sub ? inc >> 1 : inc, rc = sub && r0 < 0x80000000u ? r0 << 1 : r0;
    if (ic < 0x7fffffffu) {
        saw1(s_saws[0], &s->saw[0], ic, 1);
        saw_wraps(s_saws[0], c0, ic, rc);
    } else {
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) s_saws[0][i] = 0;
        drain();
    }
    uint32_t incs[2][SIDE], recips[2][SIDE], top = 0;
    for (int g = 0; g < 2; g++) {
        const int16_t *pos = g ? k_pos_b : k_pos_a;
        for (int j = 0; j < SIDE; j++) {
            int32_t oct = (pos[j] * outer) >> 15;
            uint32_t i = opz_mul_u32_shr16_sat(inc, opz_exp2_q16(oct));
            incs[g][j] = i;
            recips[g][j] = i >= 0x7fffffffu ? opz_saw_recip(i) : opz_mul_u32_shr16(r0, opz_exp2_q16(-oct));
            if (i > top) top = i;
        }
    }
    /* The side saws fade out while the highest one goes from 5.5 to 7.8 kHz (inc 2^29 to 2^29.5, notes from about F8):
     * only their first three harmonics are below Nyquist by then, and their wraps (one every eight samples or more
     * often) would cost more than the OP-Z can give. Above, only the centre plays. Under the drive, which costs its
     * own share, an octave lower (2.75 to 3.9 kHz, notes from about F7). */
    uint32_t f0 = drive ? TOP_FADE_B : TOP_FADE, f1 = drive ? TOP_GONE_B : TOP_GONE;
    int32_t fade = top <= f0 ? 32767 : top >= f1 ? 0 : (int32_t)((((f1 - top) >> 14) * (drive ? 316457u : 158217u)) >> 16);
    for (int g = 0; g < 2; g++) {
        uint32_t *saw = &s->saw[1 + g * SIDE];
        fract32 *acc = s_saws[1 + g];
        if (!fade) {   /* the scratch holds another voice's block */
            for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) acc[i] = 0;
            drain();
            continue;
        }
        uint32_t a = saw[0], b = saw[1], c = saw[2];
        saw2(acc, &saw[0], incs[g][0], incs[g][1], 1);
        saw1(acc, &saw[2], incs[g][2], 0);
        saw_wraps(acc, a, incs[g][0], recips[g][0]);
        saw_wraps(acc, b, incs[g][1], recips[g][1]);
        saw_wraps(acc, c, incs[g][2], recips[g][2]);
    }

    /* the side mix -> the JP-8000's centre and side gains (halved) */
    fract32 gs = GS_C0 + opz_mul_q31(m, GS_C1) - opz_mul_q31(opz_mul_q31(m, m), GS_C2);
    int32_t gc = (OPZ_ONE - opz_mul_q31(m, GC_SLOPE)) >> 18;   /* a quarter: c16 is a full-scale saw */

    /* pan -> the stereo width, Q30: mono (0), 70 % (128), 150 % (255), linear on each side */
    int32_t u = opz_param_u16(params[OPZ_P_PAN]);
    int32_t width = u <= 32896 ? u * 22848 : 751619277 + (u - 32896) * 26318;

    /* The same loudness at every mix and width as the centre saw alone at 70 %: L^2 + R^2 = 2 (mid^2 + side^2), and
     * with uncorrelated saws of one energy, three to a group at an eighth of the centre's scale, mid^2 ~ 64 gc^2 +
     * 6 gs^2, side^2 ~ 6 gw^2; the sides weigh more with the centre an octave down. All three gains scale by
     * sqrt(that power / the power now). From the knobs only, before the fade at the top: the pitch never moves it. */
    int32_t gs15 = gs >> 15, gw15 = opz_mul_q31(gs, width) >> 14;
    uint32_t c2 = 64u * (uint32_t)((gc >> 2) * (gc >> 2)), s2 = 6u * (uint32_t)((gs15 >> 2) * (gs15 >> 2));
    uint32_t sides = s2 + 6u * (uint32_t)((gw15 >> 2) * (gw15 >> 2));
    if (sub) sides = opz_mul_u32_shr16(sides, SUB_SIDES);
    int32_t loud = root_ratio_q15(REF_POWER, c2 + sides + 1);

    /* faded at the top */
    gs = opz_mul_q31(gs, fade << 16);
    Mix k;
    k.gc = (gc * loud) >> 15;
    k.gs = ((gs >> 15) * loud) >> 15;                          /* the full side gain: the groups' sum is an eighth */
    k.gw = ((opz_mul_q31(gs, width) >> 14) * loud) >> 15;

    /* level x velocity x track x key x OUT_BOOST: the OS applies no level; pan is the width, so both sides get the same
     * gain */
    fract32 gain = opz_mul_q31(opz_mul_q31(opz_param_q31(params[OPZ_P_LEVEL]), s->amp), opz_key_gain(inc));
    gain = opz_shl_q31(opz_mul_q31(gain, OUT_BOOST), 1);
    /* the drive's make-up in the output gains, which jump to it at a note's start and when the drive switches (a ramp
     * would let the clipped mix through loud) */
    if (drive) gain = opz_shl_q31(opz_mul_q31(gain, DRIVE_POST), 1);
    if (!s->gains.started || drive != s->driven) {
        s->gains.l = gain;
        s->gains.r = gain;
        s->gains.started = 1;
        s->driven = drive;
    }
    fract32 dl = opz_sub_q31(gain, s->gains.l) >> 8, dr = opz_sub_q31(gain, s->gains.r) >> 8;

    /* the high-pass's corner at the centre saw's fundamental */
    k.a = opz_onepole_coef(ic) >> 16;
    fract32 lp[2] = { s->lp_l, s->lp_r };

    /* ---- per sample ------------------------------------------------------------------------------------------- */
    fract32 level = OPZ_ADSR_LEVEL(env), coef = OPZ_ADSR_COEF(env), step = OPZ_ADSR_STEP(env);
    if (drive)
        stereo_block(&k, lp, 1);
    else
        stereo_block(&k, lp, 0);
    if (!step) {
        level = env_block(out, level, coef, 0, &s->gains, dl, dr, 0);
    } else if (coef == OPZ_ONE && OPZ_ADSR_STAGE(env) == OPZ_STAGE_SUSTAIN) {
        int32_t r16 = (level - (level > 0)) >> 16;
        fract32 d = opz_mul_q31(OPZ_ONE - mul16(mul16(r16, r16) >> 16, r16), step) - (level > 0);
        level = env_block(out, level, d, step, &s->gains, dl, dr, 3);
        if (level < 0) level = 0;
    } else if (coef == OPZ_ONE) {
        level = env_block(out, level, coef, step, &s->gains, dl, dr, 2);
    } else {
        level = env_block(out, level, coef, step, &s->gains, dl, dr, 1);
    }
    OPZ_ADSR_LEVEL(env) = level;
    s->lp_l = lp[0];
    s->lp_r = lp[1];
    drain();
}

OPZ_EXPORTS_INSTRUMENT();
