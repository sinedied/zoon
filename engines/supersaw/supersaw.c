/*
 * supersaw — a JP-8000-style supersaw for the OP-Z's synth tracks (bass, lead, arp, chord).
 *
 *   P1  detune  how far the side saws spread around the centre one: unison (0) .. `spread` cents for the outer pair
 *               (255), on a curve that keeps the bottom of the knob fine and the top wide
 *   P2  mix     the centre saw alone (0) .. the side saws over it (255), on the JP-8000's gain curves
 *
 * Up to 9 band-limited saws per voice: a centre saw and pairs of side saws at the JP-8000's relative offsets. The side
 * saws are split into two groups panned apart (width); a high-pass that follows the note takes the low beating mud out,
 * as on the original. The host's ADSR (updated every block), velocity, the track's gain, level and pan set the output,
 * as on TE's engines (opz_voice_gains: the OS applies neither level nor pan). P1, P2, the envelope knobs, level and pan
 * are read each block, so the OP-Z's LFO on any of them works; the filter is the OS's (no flag 0x04). The numbers
 * behind the two knobs are tweaks (plug.json "tweaks", dev/sdk/README.md § Tweaks): constants on the device, live
 * sliders in the workbench (npm run bench).
 *
 * CPU (opz cycles): about 145 Blackfin cycles per sample per voice with 7 saws, about 9 per saw: each saw renders the
 * block in a tight loop, the mix multiplies at 16 bits, the envelope keeps its exact 32-bit step.
 *
 * The offsets and the mix curves follow Adam Szabo's published measurements of the JP-8000 ("How to Emulate the Super
 * Saw", 2010). No Roland or teenage engineering code.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_env.h"
#include "opz_tweak.h"

#define MAX_SAWS  9
#define MAX_SIDE  4                     /* side saws per group: (MAX_SAWS - 1) / 2 */
#define PCT       21474836              /* 1 % in Q31 */
#define HALF_PCT  10737418              /* 0.5 % in Q31 */
#define CENTS_OCT 3579139u              /* cents -> octaves in Q16, times 2^16 (65536 / 1200 * 65536) */

/* JP-8000 mix (Szabo): centre gain 1 - 0.55366 m; side gain -0.73764 m^2 + 1.2841 m + 0.044372, halved here. */
#define GC_SLOPE  1188975797            /* 0.55366 */
#define GS_C0     47644072              /* 0.044372 / 2 */
#define GS_C1     1378791876            /* 1.2841 / 2 */
#define GS_C2     792034919             /* 0.73764 / 2 */

/*
 * The side saws' offsets relative to the outer one (JP-8000: -0.110, -0.063, -0.020, 0, +0.020, +0.062, +0.107 of the
 * frequency at full detune), Q15, in the order they are added as the voice count grows: the outer pair, the middle
 * pair, the inner pair, then a pair between inner and middle. Group A plays left of centre, group B right of it; each
 * pair gives one saw to each group, alternating which side gets the flat one.
 */
static const int16_t k_pos_a[MAX_SIDE] = { -32768, 18514, -5816, 12124 };
static const int16_t k_pos_b[MAX_SIDE] = { 32002, -18730, 5931, -12452 };
/* How many saws each group has for 1..9 saws (side saws are added in the order A0 B0 B1 A1 A2 B2 B3 A3). */
static const uint8_t k_count_a[MAX_SAWS + 1] = { 0, 0, 1, 1, 1, 2, 3, 3, 3, 4 };
static const uint8_t k_count_b[MAX_SAWS + 1] = { 0, 0, 0, 1, 2, 2, 2, 3, 4, 4 };

/* ---- per-voice state: the host does not clear it between notes, init() does ------------------------------------ */
typedef struct State {
    uint32_t saw[MAX_SAWS];     /* naive saw values, phase + 2^31 (Q32 turns): [0] centre, [1..4] group A, [5..8] B */
    fract32 lp_l, lp_r;         /* the low-pass the high-pass subtracts */
    fract32 track_gain;         /* TE's gain for the voice's track, from init */
    fract32 amp;                /* velocity x track gain, set at note-on */
    OpzGains gains;             /* the output gains (level, pan, key), ramped per sample */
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
    for (int k = 0; k < MAX_SAWS; k++, p += 0x9e3779b9u) s->saw[k] = p;
}

/* Velocity (x the track's gain, as TE's engines), the output gains restarting at their targets, and with the `phase`
 * tweak on "reset" every saw back to phase 0: the same hard attack on every note. Each store is one word, so render()
 * can run in the middle. Never store a frequency here (legato skips onNoteOn); params are not read (they are the
 * note's latched words, render gets every block's). */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)params;
    State *s = state;
    s->amp = opz_mul_q31(opz_velocity_q31(velocity), s->track_gain);
    s->gains.started = 0;
    if (opz_tweak(OPZ_TWEAK_PHASE))
        for (int k = 0; k < MAX_SAWS; k++) s->saw[k] = 0x80000000u;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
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
 * One band-limited saw (opz_saw's PolyBLEP, inlined so the loop needs no call) over the block, written into acc (the
 * first saw of a group) or added to it, at a sixteenth of full scale. `*saw` holds the naive saw's value, phase + 2^31:
 * the sample is the value itself. The two samples around each wrap (phase within one increment of it) are the values
 * just above INT32_MIN after the add, one signed compare against `th`; the rare path checks the exact zone (it differs
 * only above 11 kHz, where 2 inc passes 2^31) and subtracts the BLEP residual. Seven instructions a sample.
 */
static inline void saw_block(fract32 *acc, uint32_t *saw, uint32_t inc, uint32_t recip, int first)
{
    uint32_t s = *saw, two = inc << 1;
    int32_t th = two >= 0x80000000u ? INT32_MAX : (int32_t)(0x80000000u + two);
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        fract32 y = (fract32)s >> 4;
        s += inc;
#if defined(__bfin__)
        __asm__("" : "+d"(s)); /* no instruction: keeps GCC from holding the previous value for the rare path */
#endif
        if (__builtin_expect((int32_t)s < th, 0)) {
            uint32_t prev = s - inc, p = prev + 0x80000000u;   /* this sample's value and phase */
            if (s + 0x80000000u < two) {
                int32_t x, b;
                if (p < inc) {
                    x = (int32_t)opz_mul_u32_shr16(p, recip);
                    b = (int32_t)(2u * (uint32_t)x - 0x7fffffffu) - opz_mul_q31(x, x);
                } else {
                    x = (int32_t)opz_mul_u32_shr16(~p, recip);
                    b = (int32_t)(0x7fffffffu - 2u * (uint32_t)x) + opz_mul_q31(x, x);
                }
                y = opz_sub_q31((fract32)prev, b) >> 4;
            }
        }
        acc[i] = (first ? 0 : acc[i]) + y;
    }
    *saw = s;
}

/* Out of line, so each loop's rare block sits next to it: a short branch the common path never takes. */
__attribute__((noinline)) static void saw_set(fract32 *acc, uint32_t *saw, uint32_t inc, uint32_t recip)
{
    saw_block(acc, saw, inc, recip, 1);
}

__attribute__((noinline)) static void saw_add(fract32 *acc, uint32_t *saw, uint32_t inc, uint32_t recip)
{
    saw_block(acc, saw, inc, recip, 0);
}

typedef struct Mix {
    int32_t gc, gs, gw;    /* Q15 gains of the centre saw, the groups' sum and their difference */
    int32_t a;             /* Q15 high-pass coefficient */
} Mix;

/*
 * Pass 1: centre and groups to stereo, then the high-pass, written over the groups' scratch (left in [1], right in
 * [2]). The saws go through the gains at 16 bits: a 16 x 16 multiply is one Blackfin instruction, 32 x 32 six. Split
 * from pass 2 so that neither loop runs out of registers. `hp` is a constant at each call (two loops).
 */
static inline void stereo_block(const Mix *k, fract32 *lp, int hp)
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
        if (hp) {   /* the input minus a one-pole low-pass */
            lp_l = opz_add_q31(lp_l, mul16(opz_sub_q31(l, lp_l) >> 16, a));
            lp_r = opz_add_q31(lp_r, mul16(opz_sub_q31(r, lp_r) >> 16, a));
            l = opz_sub_q31(l, lp_l);
            r = opz_sub_q31(r, lp_r);
        }
        sa[i] = l;
        sb[i] = r;
    }
    lp[0] = lp_l;
    lp[1] = lp_r;
}

/*
 * Pass 2: the envelope and the output gains (level x velocity x track x key, balanced by pan: opz_voice_gains, ramped
 * per sample), ADD into the track buffer. Pass 1 leaves the mix at a quarter of the saws' scale, so the gains are
 * applied doubled (gl >> 15 is 2 gl in Q15; gl is at most 0.4). The level keeps its exact 32-bit step (opz_env.h);
 * `full` is a constant at each call: 0 decay and release (step 0, one multiply), 2 attack, sustain and fade (coef = 1.0:
 * coef x level is level - 1, as opz_mul_q31 floors it), 1 anything else.
 */
static inline fract32 env_block(fract32 *out, fract32 level, fract32 coef, fract32 step, OpzGains *gains, fract32 dl,
                                fract32 dr, int full)
{
    const fract32 *l = s_saws[1], *r = s_saws[2];
    fract32 gl = gains->l, gr = gains->r;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        int32_t e = level >> 16;
        int32_t el = mul16(e, gl >> 15) >> 16, er = mul16(e, gr >> 15) >> 16;
        out[2 * i] = opz_add_q31(out[2 * i], mul16(l[i] >> 16, el));
        out[2 * i + 1] = opz_add_q31(out[2 * i + 1], mul16(r[i] >> 16, er));
        gl = opz_add_q31(gl, dl);
        gr = opz_add_q31(gr, dr);
        if (full == 2) {
            fract32 rr = level - (level > 0);
            level = opz_add_q31(rr, opz_mul_q31(opz_sub_q31(OPZ_ONE, opz_mul_q31(opz_mul_q31(rr, rr), rr)), step));
        } else {
            level = full ? opz_env_tick(level, coef, step) : opz_env_tick0(level, coef);
        }
    }
    gains->l = gl;
    gains->r = gr;
    return level;
}

void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    State *s = state;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
    s_cb->updateParametersADSR(env, params[OPZ_P_ATTACK], params[OPZ_P_DECAY], params[OPZ_P_SUSTAIN],
                               params[OPZ_P_RELEASE]);

    /* ---- per block: tweaks, knobs, increments ------------------------------------------------------------- */
    int32_t saws = clampi(opz_tweak(OPZ_TWEAK_VOICES), 1, MAX_SAWS);
    int na = k_count_a[saws], nb = k_count_b[saws];

    /* pitch at the middle of the block (a glide moves in 1.5 ms steps), held below Nyquist */
    uint32_t inc = pitch + (uint32_t)(pitchSlope * (OPZ_BLOCK_FRAMES / 2));
    if (inc > 0x7fffffffu) inc = 0x7fffffffu;

    /* P1 -> detune: d = x + curve (x^3 - x), then the outer pair's offset in octaves (Q16) */
    fract32 x = opz_param_q31(params[OPZ_P_P1]);
    fract32 curve = clampi(opz_tweak(OPZ_TWEAK_DETUNE_CURVE), 0, 100) * PCT;
    fract32 d = opz_add_q31(x, opz_mul_q31(curve, opz_mul_q31(opz_mul_q31(x, x), x) - x));
    uint32_t spread = (uint32_t)clampi(opz_tweak(OPZ_TWEAK_SPREAD), 0, 600);
    int32_t outer = opz_mul_q31(d, (fract32)((spread * CENTS_OCT) >> 16));

    /* the saws: centre, then each group (an empty group is cleared: the scratch holds another voice's block). A side
     * saw's BLEP reciprocal is the centre's divided by its pitch ratio: one multiply instead of a reciprocal. */
    uint32_t r0 = opz_saw_recip(inc);
    saw_set(s_saws[0], &s->saw[0], inc, r0);
    for (int g = 0; g < 2; g++) {
        int n = g ? nb : na;
        const int16_t *pos = g ? k_pos_b : k_pos_a;
        uint32_t *saw = &s->saw[1 + g * MAX_SIDE];
        fract32 *acc = s_saws[1 + g];
        if (!n)
            for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) acc[i] = 0;
        for (int j = 0; j < n; j++) {
            int32_t oct = (pos[j] * outer) >> 15;
            uint32_t inc_j = opz_mul_u32_shr16_sat(inc, opz_exp2_q16(oct));
            uint32_t r_j = inc_j >= 0x7fffffffu ? opz_saw_recip(inc_j) : opz_mul_u32_shr16(r0, opz_exp2_q16(-oct));
            if (j) saw_add(acc, &saw[j], inc_j, r_j);
            else saw_set(acc, &saw[j], inc_j, r_j);
        }
    }

    /* P2 -> mix: the JP-8000's centre and side gains (halved), the side level and the stereo width */
    fract32 m = opz_param_q31(params[OPZ_P_P2]);
    fract32 gs = GS_C0 + opz_mul_q31(m, GS_C1) - opz_mul_q31(opz_mul_q31(m, m), GS_C2);
    gs = opz_shl_q31(opz_mul_q31(gs, clampi(opz_tweak(OPZ_TWEAK_SIDE_LEVEL), 0, 150) * HALF_PCT), 1);
    Mix k;
    k.gc = (OPZ_ONE - opz_mul_q31(m, GC_SLOPE)) >> 18;   /* a quarter: c16 is a full-scale saw */
    k.gs = gs >> 15;                                      /* the full side gain: the groups' sum is an eighth */
    k.gw = opz_mul_q31(gs, clampi(opz_tweak(OPZ_TWEAK_WIDTH), 0, 100) * PCT) >> 15;

    /* level x velocity x track x key, balanced by pan: the OS applies neither level nor pan */
    fract32 dl, dr;
    opz_voice_gains(&s->gains, params, s->amp, opz_key_gain(inc), &dl, &dr);

    /* the high-pass's corner: `hpf` % of the note's frequency (0: off) */
    int32_t hpf = clampi(opz_tweak(OPZ_TWEAK_HPF), 0, 200);
    k.a = hpf ? opz_onepole_coef(opz_mul_u32_shr16_sat(inc, (uint32_t)(hpf * 5243) >> 3)) >> 16 : 0;
    fract32 lp[2] = { hpf ? s->lp_l : 0, hpf ? s->lp_r : 0 };

    /* ---- per sample ------------------------------------------------------------------------------------------- */
    fract32 level = OPZ_ADSR_LEVEL(env), coef = OPZ_ADSR_COEF(env), step = OPZ_ADSR_STEP(env);
    if (hpf) stereo_block(&k, lp, 1);
    else stereo_block(&k, lp, 0);
    if (!step) level = env_block(out, level, coef, 0, &s->gains, dl, dr, 0);
    else if (coef == OPZ_ONE) level = env_block(out, level, coef, step, &s->gains, dl, dr, 2);
    else level = env_block(out, level, coef, step, &s->gains, dl, dr, 1);
    OPZ_ADSR_LEVEL(env) = level;
    s->lp_l = lp[0];
    s->lp_r = lp[1];
}

OPZ_EXPORTS_INSTRUMENT();
