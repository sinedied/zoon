/*
 * shön — an SH-101-style synth for the OP-Z's synth tracks (bass, lead, arp, chord): one oscillator with a
 * sub-oscillator and noise, one envelope for the amplitude and the filter, an LFO on the pitch, and the OP-Z's own
 * filter, copied into the engine so the envelope can sweep it.
 *
 *   P1         wave       saw (0), saw and square (64), square (128), then the pulse narrows to `pw_min` % (255).
 *                         Continuous: the OS's LFO on P1 sweeps it without a jump (on the upper half: PWM)
 *   P2         env mod    bipolar (a centre cue at 128): how far the envelope turns the filter knob up (right of centre)
 *                         or down (left), squared, up to `env_span` bytes at either end; velocity scales it around 100
 *                         (100: the knob's depth, 127: `vel_depth` % more, softer: less)
 *   filter     resonance  the OS's track filter (plug flag 0x04 skips the OS's): its 12 dB biquad on the OS's own
 *                         coefficient grid (cb->rFilterCoeffs), bilinear in the coefficients, low-pass below byte 120,
 *                         flat to 139, high-pass above; resonance drives its first state as the OS's does, and on the
 *                         bass track its make-up gain as the low-pass closes. The envelope stays on the knob's side:
 *                         below the flat zone's middle it sweeps the low-pass (up to open), above it the high-pass
 *   attack                the OS's attack, for the amplitude and the filter
 *   decay                 two halves, as fuse's. 0..127 a pluck: the OS's decay index 1..99 squared (41 ms .. 9 s), no
 *                         sustain, the release the same index, so a note decays while held and after the key alike,
 *                         the filter with it. 128..255 a gate (the SH-101's VCA switch): full sustain, the release the
 *                         OS's index 0..120 squared (5 ms .. 30 s), and the filter's own envelope, which follows the
 *                         OS's through the attack, then decays at the release's rate (index 1 at least, as the OS's
 *                         decay), the key down or up: the filter still sweeps on a held note
 *   sustain    LFO        the engine's LFO, at the speed and in the shape of the OS's LFO page (params[14], [16]: one
 *                         phase per track, in step with the OS's LFO while notes sound; on the arp track the lead
 *                         track's words), in four zones of 64 bytes, each its depth on one destination from none (the
 *                         zone's first byte) to full (its last), squared: the pitch (0..63, +-`vib_max` cents), the
 *                         cutoff (64..127, +-`wah_max` filter bytes, on the knob's side as the envelope's push), the
 *                         width (128..191, +-`pwm_max` % of the cycle within `pw_min` .. 100 - `pw_min`: the pulse's,
 *                         and the square's in the saw and square blend), the volume (192..255, dips of `trem_max` %)
 *   release    sub/noise  three zones: no sub (0..85), the sub an octave down (86..170), two octaves down (171..255);
 *                         across each, noise rises from 0 to `noise_max` % (squared): an analog generator's, rolling
 *                         off from `noise_tone` at 12 dB an octave, Gaussian, at the white noise's loudness
 *
 * The voice in passes per block, into a scratch buffer at a quarter of full scale (room for the saws, sub and noise):
 * the naive saws, the noise, then the PolyBLEP corrections on the two samples around each saw wrap, found per block
 * (supasaw's search), never per sample; the subs, squares that only move at the main saw's wraps, are filled in there
 * between them, their steps band-limited with the saw's. The pulse is a saw minus another a width ahead: its two edges
 * are the two saws' wraps. From 5.5 kHz the saws and subs play their partials below Nyquist from the host's sine table
 * instead (a cost that no longer grows with the pitch). The pitch, vibrato included, is held for the block at its
 * middle; P1's gains and the width ramp across it, the sub and noise gains by a bounded step (no click on a step lock),
 * the mix taken down by half their peak as they come in. Then per sample the envelope's gain (stepped per 8-sample
 * sub-block as the host steps it, ramped within), the filter (its coefficients for the envelope's level at the block's
 * end, stepped per sub-block; a flat zone skips it) and the output gains. Level, pan, velocity and the track's gain as
 * on TE's engines (the OS applies neither level nor pan): level before the filter, whose drive then sees the OS's
 * levels, pan after. Once the key is up the output also follows the envelope below -30 dB after the filter, so a
 * resonant tail fades with the voice. CPU: 32 x 16 and 16 x 16 multiplies in one to three Blackfin instructions where
 * 16 bits of one operand are enough, 32 x 32 for the filter's feedback and the drive's t^2 (a low cutoff's poles and
 * resonance multiply their errors a thousandfold).
 *
 * Measured: P1's saw and square mix in phase (the square falls with the saw), so 64 is its own timbre, and the
 * loudness stays within about 3.5 dB across the knob (a narrow pulse sounds thinner). The filter reaches Q 16 as a
 * low-pass, 4 as a high-pass (by resonance 112; above, the knob drives it); with P2 at the centre it is the stock
 * filter: against a float model of the OS's on the same input, within -29 dB at a 125 Hz cutoff with full resonance and
 * drive, -45 to -73 dB elsewhere, at the same loudness. The vibrato's depth: +-5 cents at sustain 4, +-30 at 10, +-3
 * semitones at 32, an octave at 63; the gyro shape gives none (the engine can't read the tilt), and in silences the engine's LFO waits
 * while the OS's runs on. The noise is -10 dB from 10 to 15 kHz, -19 dB above; a full sub adds about 2 dB, not 5. Below
 * 5.5 kHz the saws are PolyBLEP (C7: aliases 28 dB under the harmonics, near Nyquist). A lead voice at level 200 peaks
 * about -11 dBFS; on the bass track at level 200 a resonant low-pass below 1 kHz with its make-up gain reaches -3 dBFS,
 * as the OS's own filter does. Version 3 is 10,996 bytes, 756 over its 10 KB slot: a size pass is due before its next
 * build for an OP-Z (`opz crashcheck` and `opz cycles` measure it linked for slot 0 meanwhile, `--slot 0`).
 *
 * CPU (`opz cycles`, measured on version 3's code; per sample per voice): 86-88 with the filter flat, 123-126
 * filtering (the noise on; about 12 less without), 143 in the worst block, every case within the target (150,
 * sustained 167, one block 188). Forced on copies: a resonant low-pass or high-pass with the sub and noise 132-135
 * (worst block 145); a filter that never opens, with the sub and noise, up to 153 at the top of the keyboard (worst
 * block 175; both on version 1's code).
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_env.h"
#include "opz_tweak.h"

#define PCT      21474836               /* 1 % in Q31 */
#define QUARTER  0x20000000             /* a full-scale oscillator in the mix: a quarter, room for sub and noise */
#define U_MIX    16448                  /* opz_param_u16 at byte 64: saw and square */
#define U_SQ     32896                  /* at byte 128: the square */
#define R_MIX    130564u                /* 2^31 / 16448 */
#define R_PULSE  65795u                 /* 2^31 / 32639 */
#define LP_TOP   0x3c000000             /* filter word at column 30: the low-pass's top (flat from there) */
#define HP_BOT   0x46000000             /* column 35: the high-pass's bottom (25 Hz) */
#define F_MID    0x41000000             /* the flat zone's middle: the envelope sweeps the low-pass below, the high-pass above */
#define L_FREE   0x0010624d             /* the level at which the OS frees a voice (-66 dB) */
#define SLEW     0x04000000             /* the sub's and the noise's largest step per block (about 9 ms full scale) */
#define BYTE_W   0x808080u              /* a knob byte as a parameter word */
#define HALF_W   0x40000000u            /* the decay knob's centre: pluck below, gate above */
#define PLUCK_IDX 100                   /* decay's pluck half: the OS's decay index 1 .. 99 */
#define GATE_IDX  120                   /* decay's gate half: the OS's release index 0 .. 120 */

/* ---- per-voice state: the host does not clear it between notes, init() does ------------------------------------ */
typedef struct State {
    uint32_t phi, psi;          /* the saws' phases (Q32): psi = phi + the pulse's width */
    uint32_t cnt;               /* phi's wraps: the subs (bit 0 an octave down, bit 1 two) */
    uint32_t seed;              /* the noise */
    fract32 nr, ny1, ny2;       /* its last draw (a quarter) and its two low-pass states */
    fract32 s1, s2;             /* the filter's states */
    fract32 c[5];               /* its coefficients (b0, b1/2, b2, a1/2, a2) at the last block's end */
    fract32 g;                  /* level x velocity x track x key, TE's ramp */
    fract32 gl, gr;             /* pan's balance x the bass make-up / 4, at the last block's end */
    fract32 tf;                 /* the tail's factor applied at the last block's end (1 while the key is down) */
    fract32 g1, g2;             /* the saws' gains (quarter scale) at the last block's end */
    fract32 gs1, gs2, gn;       /* the subs' and the noise's, before cmp */
    fract32 cmp;                /* the mix's make-up for the sub and the noise, at the last block's end */
    fract32 amp;                /* velocity x the track's gain, from onNoteOn */
    fract32 track_gain;
    int32_t vmod;               /* the env mod's velocity scale, Q29, from onNoteOn */
    uint32_t fword;             /* the filter word of the coefficients in c */
    uint32_t f_last, r_last;    /* the filter and resonance words c was found for (a cache) */
    uint32_t key_inc, r_inc, rp_inc;   /* caches: the key gain's, the saws' reciprocals' increments */
    fract32 key;
    uint32_t r_rec, rp_rec;
    fract32 cmp_in;             /* the make-up's input */
    fract32 fe;                 /* the filter's envelope at the last block's end */
    uint8_t fatk;               /* the OS's envelope was in its attack at the last block's end (or a note starts) */
    uint16_t seen;              /* the track's block count this voice last rendered in */
    uint8_t trk, bass;
    uint8_t started;            /* g holds a value (TE's gains start at their target) */
    uint8_t fresh;              /* stored last by onNoteOn: render starts the note from it */
} State;

_Static_assert(sizeof(State) <= OPZ_VOICE_STATE_BYTES, "the voice state must fit in OPZ_VOICE_STATE_BYTES");

/*
 * The LFO, one per synth track (bass .. chord), as the OS runs its own (dev/sim/src/lfo.c, the pitch destination):
 * the phase moves once per block by the speed word (synced: the tempo's rate, restarted at play start; free: 2 x^4 +
 * 100000) and the shape word picks the wave; shapes from 128 restart on each note (not on legato). The first of the
 * track's voices to render in a block moves it (it saw no other since its last block); the others read it. A voice
 * reads only what it doesn't write (a block rendered twice from one state moves it once), and only render calls the
 * sequencer (onNoteOn runs in a task or inside a stolen voice's render, and may call nothing).
 */
typedef struct Lfo {
    uint32_t phase;             /* for the block `blk` */
    fract32 sh;                 /* sample and hold */
    uint16_t blk;               /* the track's block count */
    uint16_t restart;           /* the block of its last restart */
    uint8_t msb, playing;
} Lfo;
static Lfo s_lfo[4];
static uint32_t s_sh_seed = 0x2545f491u;
static uint32_t s_seeds;                /* each voice's noise starts elsewhere (the same seed, chords: one noise) */
static const uint16_t k_sync[8] = { 256, 128, 64, 32, 16, 8, 4, 2 };

/* Scratch for one render call: the oscillator's block. Shared by every voice: the OS renders them one after the
 * other and each call rewrites what it reads. */
static fract32 s_x[OPZ_BLOCK_FRAMES];

static const ModuleCallbackInterface *s_cb;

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

/* (d * (c >> 16)) >> 15: a 32-bit d times c's high half, a dual multiply and two more instructions on the Blackfin
 * where GCC's 32 x 32 takes six (ph3's; the same bits as the C, checked in bfin-elf-run on 200,000 random pairs of
 * either sign). */
static inline int32_t mul_hi(int32_t d, int32_t c)
{
#if defined(__bfin__)
    int32_t r;
    __asm__("A1 = %d2 * %h1 (M), A0 = %d2 * %d1;\n\tA1 = A1 >>> 15;\n\t%0 = (A0 += A1);"
            : "=d"(r) : "d"(d), "d"(c) : "A0", "A1");
    return r;
#else
    return (int32_t)(((int64_t)d * (c >> 16)) >> 15);
#endif
}

/* (a >> 16) * (b >> 16) * 2, the high halves' fractional product: one instruction (-1 x -1 saturates). */
static inline fract32 mulhh(int32_t a, int32_t b)
{
#if defined(__bfin__)
    int32_t r;
    __asm__("%0 = %1.H * %2.H;" : "=d"(r) : "d"(a), "d"(b));
    return r;
#else
    int32_t p = (a >> 16) * (b >> 16);
    return p == 0x40000000 ? INT32_MAX : p * 2;
#endif
}

/* (a >> 16) * (int16_t)b * 2, a's high half times b's low half: one instruction (checked likewise). */
static inline fract32 mulhl(int32_t a, int32_t b)
{
#if defined(__bfin__)
    int32_t r;
    __asm__("%0 = %1.H * %2.L;" : "=d"(r) : "d"(a), "d"(b));
    return r;
#else
    int32_t p = (a >> 16) * (int16_t)b;
    return p == 0x40000000 ? INT32_MAX : p * 2;
#endif
}

/* (c * y) >> 31 without the low halves' product (within 2 LSB): four instructions where GCC's takes six. The same bits
 * as the C (checked in bfin-elf-run on 200,000 random pairs and the -1 corners). */
static inline fract32 mul32a(int32_t c, int32_t y)
{
#if defined(__bfin__)
    int32_t r;
    __asm__("A1 = %d1 * %h2 (M), A0 = %d1 * %d2;\n\tA1 += %d2 * %h1 (M);\n\tA1 = A1 >>> 15;\n\t%0 = (A0 += A1);"
            : "=d"(r) : "d"(c), "d"(y) : "A0", "A1");
    return r;
#else
    int32_t ch = c >> 16, yh = y >> 16;
    int64_t a1 = (int64_t)ch * (y & 0xffff) + (int64_t)yh * (c & 0xffff);
    int64_t a0 = ch == -32768 && yh == -32768 ? INT32_MAX : 2 * (int64_t)ch * yh;
    return opz_sat32(a0 + (a1 >> 15));
#endif
}

static inline int32_t clampi(int32_t x, int32_t lo, int32_t hi) { return x < lo ? lo : x > hi ? hi : x; }

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = 0;
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2; (void)mem; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->track_gain = opz_track_gain(track);
    s->trk = (uint8_t)(track & 3);
    s->bass = track == OPZ_TRACK_BASS;
    s->seed = s_seeds += 0x9e3779b9u;
}

/* A new note (never on legato). Each store leaves a state render can use; the note's states are reset by render on
 * its first block, from `fresh`, stored last. */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)params;
    State *s = state;
    int32_t v = velocity > 127 ? 127 : velocity;
    int32_t depth = opz_tweak(OPZ_TWEAK_VEL_DEPTH);
    s->amp = opz_mul_q31(opz_velocity_q31(velocity), s->track_gain);
    s->vmod = v <= 100 ? v * 5368709 : (1 << 29) + (v - 100) * depth * 198841;   /* 2^29 / 100, 2^29 / 2700 */
    s->started = 0;
    s->fresh = 1;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/* ---- the LFO -------------------------------------------------------------------------------------------------- */

static int lfo_shape(uint32_t w) { return (int)((((w & 0x7fffffffu) >> 16) * 6) >> 14); }

/* 15 levels, never the same twice running (the OS's sample and hold). */
static fract32 sh_draw(fract32 prev)
{
    fract32 r;
    do {
        s_sh_seed = s_sh_seed * 0x0bb38435u + 0x3619636bu;
        r = ((int32_t)(((s_sh_seed >> 16) * 15u) >> 16) - 7) * (1 << 28);
    } while (r == prev);
    return r;
}

/* One block on: the phase at the speed word's rate (from render only: it reads the sequencer). */
static void lfo_advance(Lfo *l, const uint32_t *params, int k)
{
    uint32_t sw = params[OPZ_P_LFO_SPEED] & 0x7fffffffu, inc;
    int playing = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_PLAYING, 0)) > 0;
    uint32_t ph = l->phase;
    if (sw < 0x3fffffffu) {
        int32_t bpm = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TEMPO, 0));
        if (bpm < 20 || bpm > 400) bpm = 120;
        uint32_t i = sw >> 27;
        inc = (uint32_t)bpm * k_sync[i > 7 ? 7 : i] * 6464u;
    } else {
        uint32_t x = (sw - 0x3fffffffu) >> 23;
        inc = 2u * x * x * x * x + 100000u;
    }
    if (k == 11 && inc > 0xffffffffu - ph) ph = 0xffffffffu;   /* saw (single) stops at its end */
    else ph += inc;
    if (sw < 0x3fffffffu && k < 6 && playing && !l->playing) ph = 0;   /* synced, free-running: play restarts it */
    l->playing = (uint8_t)playing;
    if ((k == 4 || k == 10) && (ph >> 31) != l->msb) {   /* sample and hold: a new value twice per cycle */
        l->msb = (uint8_t)(ph >> 31);
        l->sh = sh_draw(l->sh);
    }
    l->phase = ph;
    l->blk++;
}

/* The wave at the block's phase, Q31: bipolar but saw (single), which falls from 1 to 0 (the OS's pitch waves). */
static fract32 lfo_value(const Lfo *l, int k)
{
    uint32_t ph = l->phase;
    switch (k) {
    case 0: case 6: return s_cb->g_sine[ph >> 19];
    case 1: case 7:
        return opz_shl_q31(opz_sub_q31(opz_abs_q31(opz_sub_q31((fract32)((ph + 0xc0000000u) >> 1), 0x3fffffff)),
                                       0x1fffffff), 2);
    case 2: case 8: return ph < 0x80000000u ? OPZ_ONE : (fract32)0x80000000u;
    case 3: case 9: return opz_shl_q31(opz_sub_q31((fract32)((ph + 0x80000000u) >> 1), 0x3fffffff), 1);
    case 4: case 10: return l->sh;
    case 11: return (fract32)((0xffffffffu - ph) >> 1);
    default: return 0;   /* gyro: the unit's tilt, which an engine can't read */
    }
}

/* ---- the filter: the OS's track filter ------------------------------------------------------------------------ */

/* The coefficients for a filter word and a resonance word on the OS's grid: column f >> 25 (0-29 low-pass, 30-34
 * flat, 35-63 high-pass), row min(res >> 27, 7), bilinear in the coefficients (dev/docs/host.md, the track filter),
 * the fractions at 15 bits. */
static void filter_coefs(uint32_t f, uint32_t res, fract32 c[5])
{
    const fract32 *const *rf = s_cb->rFilterCoeffs;
    int col = (int)((f & 0x7fffffffu) >> 25);
    fract32 fc = (fract32)((f & 0x01ffffffu) << 6);
    uint32_t r = res & 0x7fffffffu;
    int row = (int)(r >> 27);
    if (row > 7) row = 7;
    uint32_t rc = r < 0x3fffffffu ? r : 0x3fffffffu;
    fract32 fr = (fract32)((rc & 0x07ffffffu) << 4);
    for (int k = 0; k < 5; k++) {
        const fract32 *t0 = rf[k] + row * OPZ_RF_COLS, *t1 = t0 + OPZ_RF_COLS;
        fract32 a = t0[col] + (mul_hi((t0[col + 1] >> 1) - (t0[col] >> 1), fc) << 1);
        fract32 b = t1[col] + (mul_hi((t1[col + 1] >> 1) - (t1[col] >> 1), fc) << 1);
        c[k] = a + (mul_hi((b >> 1) - (a >> 1), fr) << 1);
    }
}

/* The filter word with the envelope's push (mod, in words), kept on the knob's side of the flat zone. */
static uint32_t cutoff(uint32_t f, int32_t mod)
{
    f &= 0x7fffffffu;
    if (!mod) return f;
    if (f <= F_MID) {
        fract32 w = opz_add_q31(f < LP_TOP ? (fract32)f : LP_TOP, mod);
        return (uint32_t)clampi(w, 0, LP_TOP);
    }
    fract32 w = opz_add_q31(f > HP_BOT ? (fract32)f : HP_BOT, mod);
    return (uint32_t)(w < HP_BOT ? HP_BOT : w);
}

/* ---- the envelope ---------------------------------------------------------------------------------------------- */

/* Once the key is up: 1 above -30 dB, falling to 0 at the level the OS frees the voice at. */
static fract32 tail(fract32 level)
{
    fract32 d = level - L_FREE;
    return d <= 0 ? 0 : opz_shl_q31(d, 5);
}

/* ---- pass 1: the naive oscillator ----------------------------------------------------------------------------- */

typedef struct Mix {
    fract32 g1, d1, g2, d2;     /* the saws' gains and their steps per sample */
    fract32 a1, da1, a2, da2;   /* the subs' */
    fract32 n, dn;              /* the noise's */
} Mix;

/* The naive saws into s_x: the saw at phase phi times g1, the saw at psi times g2 (negative: the pulse). */
__attribute__((noinline)) static void osc_saws(State *s, const Mix *m, uint32_t inc, uint32_t incp)
{
    uint32_t phi = s->phi, psi = s->psi;
    fract32 g1 = m->g1, g2 = m->g2, d1 = m->d1, d2 = m->d2;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        s_x[i] = mul16((int32_t)(phi ^ 0x80000000u) >> 16, g1 >> 16) +
                 mul16((int32_t)(psi ^ 0x80000000u) >> 16, g2 >> 16);
        phi += inc;
        psi += incp;
        g1 += d1;
        g2 += d2;
    }
    s->phi = phi;
    s->psi = psi;
}

/*
 * The noise, an analog generator's rather than a bare LCG's: white draws through a zero at Nyquist and two one-pole
 * low-passes, so its top rolls off at 12 dB an octave from `noise_tone` (-3 dB) to nothing at Nyquist and, filtered,
 * its levels spread as a transistor's do (Gaussian, not a flat spread). Its loudness is the white noise's: the make-up
 * restores the RMS the filter takes. Rows: a (Q31), the make-up (Q27, with the draws' quarter); from the -3 dB
 * frequency, computed offline. No sound at the top that the OS's filter or the envelope would not shape anyway.
 */
static const int32_t k_tone[8][2] = {
    { 608412986, 934471277 }, { 771842178, 811063124 }, { 1052305482, 666399693 }, { 1282241306, 581901949 },
    { 1472183550, 525669404 }, { 1630515436, 485284431 }, { 1878362572, 430594000 }, { 2147483647, 379625062 } };

__attribute__((noinline)) static void osc_noise(State *s, const Mix *m)
{
    int t = clampi(opz_tweak(OPZ_TWEAK_NOISE_TONE), 0, 7);
    fract32 a = k_tone[t][0], mk = k_tone[t][1];
    uint32_t seed = s->seed;
    fract32 r0 = s->nr, y1 = s->ny1, y2 = s->ny2;
    fract32 gn = opz_mul_q31(m->n, mk), dn = opz_mul_q31(m->dn, mk);
    uint32_t mul = 1664525u;
#if defined(__bfin__)
    __asm__("" : "+d"(mul));   /* kept in a register, not rebuilt every sample */
#endif
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        seed = seed * mul + 1u;   /* an LCG of full period: any odd increment */
        fract32 r = (int32_t)seed >> 2;   /* (r + r0) / 4 within +-0.5: the states never overflow */
        y1 += mulhh(r + r0 - y1, a);
        y2 += mulhh(y1 - y2, a);
        r0 = r;
        s_x[i] += mulhh(y2, gn) << 4;
        gn += dn;
    }
    s->seed = seed;
    s->nr = r0;
    s->ny1 = y1;
    s->ny2 = y2;
}

/*
 * From 5.5 kHz (inc 2^29) the saws play their partials below Nyquist instead of being band-limited: their fundamentals
 * (-2/pi sin) and, below 11 kHz, their second harmonics (-1/pi sin 2x; the third, from 16.5 kHz, is left out); the
 * subs their fundamentals (4/pi sin, at phi >> 1 with cnt's bit 0 on top, phi >> 2 with its two low bits). From the
 * host's sine table (its high halves: Q15). A cost that no longer grows with the pitch. The noise is added after.
 */
#define TOP_INC  0x20000000u            /* 5.5 kHz: from here the partials */
#define TWO_PI_R 0x517cc1b7             /* 2/pi */

/* One sub's fundamental (4/pi of its square, as 2/pi doubled) from its phase q (Q32) and increment dq, added in. */
__attribute__((noinline)) static void sub_top(uint32_t q, uint32_t dq, fract32 a, fract32 da)
{
    const fract32 *sine = s_cb->g_sine;
    a = opz_mul_q31(a, TWO_PI_R);
    da = opz_mul_q31(da, TWO_PI_R);
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        s_x[i] += mulhh(sine[q >> 19], a) << 1;
        q += dq;
        a += da;
    }
}

__attribute__((noinline)) static void osc_top(State *s, const Mix *m, uint32_t inc, uint32_t incp)
{
    const fract32 *sine = s_cb->g_sine;
    uint32_t phi = s->phi, psi = s->psi, cnt = s->cnt;
    fract32 g1 = -opz_mul_q31(m->g1, TWO_PI_R), d1 = -opz_mul_q31(m->d1, TWO_PI_R);
    fract32 g2 = -opz_mul_q31(m->g2, TWO_PI_R), d2 = -opz_mul_q31(m->d2, TWO_PI_R);
    int h2 = inc < 0x40000000u ? 1 : 31;   /* the second harmonics' gain: half, or none above 11 kHz */
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        s_x[i] = mulhh(sine[phi >> 19], g1) + mulhh(sine[psi >> 19], g2) +
                 ((mulhh(sine[(phi << 1) >> 19], g1) + mulhh(sine[(psi << 1) >> 19], g2)) >> h2);
        phi += inc;
        psi += incp;
        g1 += d1;
        g2 += d2;
    }
    /* the subs, each from phi and its wrap count at the block's start (phi >> 1 with cnt's bit 0 on top, phi >> 2
     * with its two low bits): one pass each, both only while release crosses a zone */
    uint32_t p0 = s->phi;
    if (m->a1 | m->da1) sub_top((p0 >> 1) | (cnt << 31), inc >> 1, m->a1, m->da1);
    if (m->a2 | m->da2) sub_top((p0 >> 2) | (cnt << 30), inc >> 2, m->a2, m->da2);
    s->phi = phi;
    s->psi = psi;
    s->cnt = cnt + (inc >> 26) + (p0 + (inc << 6) < p0);   /* phi's wraps over the block: 64 inc */
}

/* ---- pass 2: the band-limiting -------------------------------------------------------------------------------- */

/* The subs' share of the step at a wrap of phi, halved: cnt the count after it (bit 0 flips every wrap, bit 1 every
 * second), a1 and a2 their gains there. Branch-free. */
static inline fract32 sub_step(uint32_t c, fract32 a1, fract32 a2)
{
    int32_t m1 = -(int32_t)(c & 1), m2 = -(int32_t)((c >> 1) & 1);
    a2 &= (int32_t)(c & 1) - 1;   /* bit 1 only moves on even counts */
    return ((a1 ^ m1) - m1) + ((a2 ^ m2) - m2);
}

/* The subs over samples a..b (inclusive) for the wrap count c: +-a1 by c's bit 0, +-a2 by its bit 1, ramping. */
static inline void sub_fill(const Mix *mx, int a, int b, uint32_t c)
{
    int32_t m1 = -(int32_t)(c & 1), m2 = -(int32_t)((c >> 1) & 1);
    fract32 v = (((mx->a1 + a * mx->da1) ^ m1) - m1) + (((mx->a2 + a * mx->da2) ^ m2) - m2);
    fract32 dv = ((mx->da1 ^ m1) - m1) + ((mx->da2 ^ m2) - m2);
    for (int i = a; i <= b; i++) {
        s_x[i] += v;
        v += dv;
    }
}

/*
 * A saw's PolyBLEP over the block, from phase p at sample 0 with a constant increment inc (below 2^31; recip =
 * opz_saw_recip(inc)): at each wrap a step of 2h, h (1 - x)^2 onto the sample before it and -h x^2 onto the one after,
 * x the earlier sample's distance to the wrap in increments. h at sample k is h0 + k dh (the saw's gain ramps). On
 * phi's wraps (sub) the subs too: their squares between the wraps (constant but for the ramp: a fill) and their steps
 * at them; cnt, the wrap count at sample 0, comes back counted. supasaw's search: the first wrap from a 16-bit
 * quotient, the next ones a whole number of periods on (m or m + 1 samples), one compare each.
 */
__attribute__((always_inline)) static inline uint32_t saw_blep(uint32_t p, uint32_t inc, uint32_t recip, fract32 h0,
                                                               fract32 dh, const Mix *mx, uint32_t cnt, const int sub)
{
    uint32_t lim = 0u - inc;
    int kf = 0;   /* the first sample without its sub yet */
    if (inc < 0x2000000u) {   /* below 340 Hz: a wrap in the block at most; none in most blocks */
        if (!inc || (p >= inc && p < lim && lim - p > inc << 6)) goto done;
    }
    int sh = inc < 0x10000u ? 0 : 15 - opz_norm32((int32_t)inc);   /* inc >> sh in [2^15, 2^16) */
    uint32_t r16 = recip >> (17 - sh);                               /* 2^30 / (inc >> sh), Q15 */
    if (p < inc) {   /* the last block's wrap (cnt counts it): sample 0 is the one after it */
        int32_t x = 32767 - (int32_t)(opz_mul_u16(p >> sh, r16) >> 15);
        fract32 h = h0 + (sub ? sub_step(cnt, mx->a1, mx->a2) : 0);
        x = x < 0 ? 0 : x;
        s_x[0] -= mul_hi(h, mul16(x, x));
    }
    uint32_t k = 0, pk = p;
    if (p < lim) {
        uint32_t d = lim - p;
        if (d >> 6 >= inc) goto done;   /* the first wrap is a block away */
        k = opz_mul_u16(d >> (sh + 6), r16) >> 24;
        pk = p + k * inc;
        while (pk < lim && k < OPZ_BLOCK_FRAMES) pk += inc, k++;
        if (k >= OPZ_BLOCK_FRAMES) goto done;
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
    uint32_t step = m * inc;
    for (;;) {
        int32_t x = (int32_t)(opz_mul_u16(~pk >> sh, r16) >> 15);
        x = x > 32767 ? 32767 : x;
        fract32 h = h0 + (int32_t)k * dh;
        if (sub) {
            sub_fill(mx, kf, (int)k, cnt);
            kf = (int)k + 1;
        }
        cnt++;
        if (sub) h += sub_step(cnt, mx->a1 + (int32_t)k * mx->da1, mx->a2 + (int32_t)k * mx->da2);
        int32_t u = 32767 - x;
        s_x[k] += mul_hi(h, mul16(u, u));
        if (k >= OPZ_BLOCK_FRAMES - 1) break;   /* its sample after opens the next block */
        s_x[k + 1] -= mul_hi(h, mul16(x, x));
        uint32_t q = pk + inc + step;
        uint32_t under = q < lim;   /* the period's remainder fell short: one sample more */
        k += 1 + m + under;
        if (k > OPZ_BLOCK_FRAMES - 1) break;
        pk = q + (inc & (0u - under));
    }
done:
    if (sub && kf < OPZ_BLOCK_FRAMES) sub_fill(mx, kf, OPZ_BLOCK_FRAMES - 1, cnt);
    return cnt;
}

/* phi's wraps: the saw's drop (-2 g1), with the subs or without (their count kept); psi's: the pulse's rising edge
 * (g2 is negative). They return phi's wrap count at the block's end. */
__attribute__((noinline)) static uint32_t blep_phi_sub(const Mix *m, uint32_t p, uint32_t inc, uint32_t recip,
                                                       uint32_t cnt)
{
    return saw_blep(p, inc, recip, -m->g1, -m->d1, m, cnt, 1);
}

__attribute__((noinline)) static uint32_t blep_saw(fract32 g, fract32 d, uint32_t p, uint32_t inc, uint32_t recip,
                                                   uint32_t cnt)
{
    return saw_blep(p, inc, recip, -g, -d, 0, cnt, 0);
}

/* ---- pass 3: envelope, gains, filter, output ------------------------------------------------------------------ */

#define SUBS 8                          /* sub-blocks: the filter's coefficients and the gains step 8 times a block */
#define SUBN (OPZ_BLOCK_FRAMES / SUBS)

/*
 * The envelope over the block as the host steps it, at each sub-block's end: decay and release (no step) by coef^8,
 * sustain by the host's step as one increment a block (supasaw's: it moves the level by a 256th of the way), the
 * attack by its formula over the sub-block (level + 8 step (1 - level^3)), the OS's fades sample by sample. ev[j] is
 * the level times the gain g (ramping by dg8 a sub-block) at sub-block j's start, ev[SUBS] at the block's end.
 * Returns the level at the block's end.
 */
__attribute__((noinline)) static fract32 env_steps(fract32 *ev, fract32 lv, fract32 coef, fract32 step, int sustain,
                                                   fract32 g, fract32 dg8)
{
    fract32 c8 = coef, s8 = 0;
    if (!step) {
        c8 = opz_mul_q31(c8, c8);
        c8 = opz_mul_q31(c8, c8);
        c8 = opz_mul_q31(c8, c8);
    } else if (coef == OPZ_ONE && sustain) {
        int32_t r16 = (lv - (lv > 0)) >> 16;
        s8 = opz_shl_q31(opz_mul_q31(OPZ_ONE - mul16(mul16(r16, r16) >> 16, r16), step) - (lv > 0), 3);
    }
    ev[0] = mulhh(lv, g);
    for (int j = 1; j <= SUBS; j++) {
        if (!step) {
            lv = opz_mul_q31(lv, c8);
        } else if (coef == OPZ_ONE) {
            if (sustain) {
                lv = opz_add_q31(lv, s8);
            } else {
                int32_t r16 = lv >> 16;
                lv = opz_add_q31(lv, opz_shl_q31(opz_mul_q31(OPZ_ONE - mul16(mul16(r16, r16) >> 16, r16), step), 3));
            }
        } else {
            for (int i = 0; i < SUBN; i++) lv = opz_env_tick(lv, coef, step);
        }
        if (lv < 0) lv = 0;
        g += dg8;
        ev[j] = mulhh(lv, g);
    }
    return lv;
}

typedef struct Out {
    fract32 c[5], d[5];         /* the filter's coefficients for the first sub-block (at its middle), their steps */
    fract32 k;                  /* its drive, res^4 */
    fract32 gl, dl8, gr, dr8;   /* the balance x the make-up / 4 (x the tail) at the first sub-block's middle */
    fract32 ev[SUBS + 1];       /* the envelope x the gain at the sub-blocks' edges */
} Out;

/*
 * Per sample the envelope's gain (ramping across each sub-block) on the oscillator, the OS's biquad (transposed direct
 * form II, the resonance driving the first state, s1 - k s1^3) with its input at 16 bits and its feedback at 32 (a low
 * cutoff's poles need them), then the output gains (16 bits, left and right in one register's halves). fwd: 1 a
 * low-pass column (b1/2 = b2 = b0: one product), 3 a high-pass (b1/2 = -b0), 0 any (the flat zone's edges), 2 the
 * flat zone (b0 = 1, the rest 0: no filter).
 */
__attribute__((always_inline)) static inline void voice_block(fract32 *out, State *s, const Out *o, const int fwd)
{
    fract32 s1 = s->s1, s2 = s->s2, gl = o->gl, gr = o->gr, e = o->ev[0];
    fract32 c0 = o->c[0], c1 = o->c[1], c2 = o->c[2], c3 = o->c[3], c4 = o->c[4];
    const fract32 *x = s_x;
    for (int j = 0; j < SUBS; j++) {
        fract32 de = (o->ev[j + 1] - e) >> 3;
        int32_t glr = (int32_t)(((uint32_t)gl & 0xffff0000u) | ((uint32_t)gr >> 16));
        for (int i = 0; i < SUBN; i++) {
            fract32 v = opz_shl_q31(mul_hi(*x++, e), 2), y;
            if (fwd == 2) {
                y = v;
            } else {
                fract32 h, p2;
                if (fwd == 1 || fwd == 3) {
                    fract32 p = mul_hi(c0, v);
                    y = opz_add_q31(s1, p);
                    h = fwd == 1 ? opz_sub_q31(p, mul32a(c3, y)) : opz_sub_q31(0, opz_add_q31(p, mul32a(c3, y)));
                    p2 = p;
                } else {
                    y = opz_add_q31(s1, mul_hi(c0, v));
                    h = opz_sub_q31(mul_hi(c1, v), mul32a(c3, y));
                    p2 = mul_hi(c2, v);
                }
                fract32 t = opz_add_q31(h, opz_add_q31(s2, h));
                /* t^2 at 32 bits: at a low cutoff the resonance multiplies the drive's error a thousandfold, and the
                 * high halves alone keep 8 bits of t^2 (-3 dB off the OS's filter at 125 Hz, full resonance) */
                s1 = opz_sub_q31(t, mul_hi(mul_hi(mul32a(t, t), t), o->k));
                s2 = opz_sub_q31(p2, mul32a(c4, y));
            }
            out[0] = opz_add_q31(out[0], opz_shl_q31(mulhh(y, glr), 2));
            out[1] = opz_add_q31(out[1], opz_shl_q31(mulhl(y, glr), 2));
            out += 2;
            e += de;
        }
        e = o->ev[j + 1];
        gl += o->dl8;
        gr += o->dr8;
        if (fwd != 2) {
            c0 += o->d[0];
            c1 += o->d[1];
            c2 += o->d[2];
            c3 += o->d[3];
            c4 += o->d[4];
        }
    }
    s->s1 = fwd == 2 ? 0 : s1;
    s->s2 = fwd == 2 ? 0 : s2;
}

/* ---- render --------------------------------------------------------------------------------------------------- */

static inline fract32 slew(fract32 cur, fract32 tgt)
{
    fract32 d = tgt - cur;
    return d > SLEW ? cur + SLEW : d < -SLEW ? cur - SLEW : tgt;
}

/* The mix's make-up as the sub and the noise (x, their gains' sum) come in: a quarter / (a quarter + x / 2), so a full
 * sub adds weight without pushing a voice's peak far past TE's (half the extra peak taken back). */
static fract32 makeup(fract32 x)
{
    if (x <= 0) return OPZ_ONE;
    return opz_shl_q31((fract32)opz_div_one_by((uint32_t)(QUARTER + (x >> 1)) >> 16), 13);
}

void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    State *s = state;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;

    /* 1. The envelope: below the decay knob's centre a pluck (decay and release alike), above it a gate (full sustain,
     *    the knob the release, the filter's envelope decaying at its rate in step 7). Squared within each half. */
    uint32_t dw = params[OPZ_P_DECAY] & 0x7fffffffu;
    int gate = dw >= HALF_W;
    fract32 df = (fract32)((gate ? dw - HALF_W : dw) << 1);
    fract32 df2 = opz_mul_q31(df, df);
    uint32_t idx = gate ? ((uint32_t)opz_mul_q31(df2, GATE_IDX << 16) + 0x8000u) >> 16
                        : 1u + (((uint32_t)opz_mul_q31(df2, (PLUCK_IDX - 1) << 16) + 0x8000u) >> 16);
    s_cb->updateParametersADSR(env, params[OPZ_P_ATTACK], idx << 24, gate ? 0x7fffffffu : 0, idx << 24);
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;   /* freed this block: nothing more to play */
    int fresh = s->fresh;

    /* 2. The LFO: moved by the track's first voice in the block, restarted by a note's first block. */
    Lfo *l = &s_lfo[s->trk & 3];
    int shape = lfo_shape(params[OPZ_P_LFO_SHAPE]);
    if (s->seen == l->blk) lfo_advance(l, params, shape);
    s->seen = l->blk;
    if (fresh && shape >= 6 && l->restart != l->blk) {
        l->phase = 0;
        l->msb = 0;
        l->sh = sh_draw(l->sh);
        l->restart = l->blk;
    }

    /* 3. The pitch, held for the block at its middle, below Nyquist; the vibrato on it. */
    uint32_t inc = pitch;
    int32_t slope = pitchSlope;
    if (inc > 0x7fffffffu || inc + ((uint32_t)slope << 6) > 0x7fffffffu) {
        inc = inc > 0x7fffffffu ? 0x7fffffffu : inc;
        slope = 0;
    }
    inc += (uint32_t)slope << 5;
    if (inc != s->key_inc) {
        s->key = opz_key_gain(inc);
        s->key_inc = inc;
    }
    fract32 key = s->key;
    /*    Sustain: four zones of 64 bytes, each the LFO's depth (squared, 0 at the zone's first byte, full at its
     *    last) on one destination: the pitch (here), the cutoff (step 7), the width (step 4), the volume (step 6). */
    uint32_t sb = (params[OPZ_P_SUSTAIN] & 0x7fffffffu) >> 23;
    int mode = (int)(sb >> 6);
    fract32 dep = (fract32)((sb & 63u) * 34087042u);   /* (byte in the zone) / 63 */
    dep = opz_mul_q31(dep, dep);
    fract32 lw = dep ? lfo_value(l, shape) : 0, lv = opz_mul_q31(lw, dep);
    if (mode == 0 && lv) {
        int32_t vib = (opz_tweak(OPZ_TWEAK_VIB_MAX) * 3495) >> 6;             /* cents -> octaves, Q16 */
        inc = opz_mul_u32_shr16_sat(inc, opz_exp2_q16(opz_mul_q31(lv, vib)));
    }

    /* 4. P1: the saw's gain a, the pulse's b, its width (Q32) */
    int32_t u1 = opz_param_u16(params[OPZ_P_P1]);
    fract32 mix = opz_tweak(OPZ_TWEAK_MIX_LEVEL) * PCT, sq = opz_tweak(OPZ_TWEAK_SQUARE_LEVEL) * PCT, a, b;
    uint32_t width = 0x80000000u;
    if (u1 < U_SQ) {
        uint32_t tu = (uint32_t)(u1 < U_MIX ? u1 : u1 - U_MIX) * R_MIX;
        fract32 t = tu > 0x7fffffffu ? OPZ_ONE : (fract32)tu;
        if (u1 < U_MIX) {
            a = OPZ_ONE - opz_mul_q31(t, OPZ_ONE - mix);
            b = opz_mul_q31(t, mix);
        } else {
            a = opz_mul_q31(mix, OPZ_ONE - t);
            b = mix + opz_mul_q31(t, sq - mix);
        }
    } else {
        uint32_t tu = (uint32_t)(u1 - U_SQ) * R_PULSE;
        fract32 t = tu > 0x7fffffffu ? OPZ_ONE : (fract32)tu;
        a = 0;
        b = sq + opz_mul_q31(t, opz_tweak(OPZ_TWEAK_PULSE_LEVEL) * PCT - sq);
        fract32 half = 0x40000000, wmin = opz_tweak(OPZ_TWEAK_PW_MIN) * PCT;
        width = (uint32_t)(half - opz_mul_q31(t, half - wmin)) << 1;
    }
    if (mode == 2 && lv) {   /* the LFO on the width, within pw_min .. 100 - pw_min % */
        fract32 wmin = opz_tweak(OPZ_TWEAK_PW_MIN) * PCT;
        fract32 w = (fract32)(width >> 1) + opz_mul_q31(lv, opz_tweak(OPZ_TWEAK_PWM_MAX) * PCT);
        width = (uint32_t)clampi(w, wmin, OPZ_ONE - wmin) << 1;
    }
    fract32 g1t = (a >> 2) + (b >> 2), g2t = -(b >> 2);   /* a saw + b (saw - saw ahead), at a quarter */

    /* 5. Release: the sub's zone, the noise across it */
    uint32_t z3 = (uint32_t)opz_param_u16(params[OPZ_P_RELEASE]) * 3u, zone = z3 >> 16, zf = z3 & 0xffffu;
    fract32 subg = opz_tweak(OPZ_TWEAK_SUB_LEVEL) * (PCT >> 2);
    fract32 st1 = zone == 1 ? subg : 0, st2 = zone == 2 ? subg : 0;
    fract32 nt = opz_mul_q31((fract32)((zf * zf) >> 1), opz_tweak(OPZ_TWEAK_NOISE_MAX) * (PCT >> 2));

    /* 6. The envelope over the block, times TE's level x velocity x track x key (ramping a quarter of the way per
     *    block): the gain before the filter */
    fract32 gt = opz_mul_q31(opz_mul_q31(opz_param_q31(params[OPZ_P_LEVEL]), s->amp), key);
    if (mode == 3 && dep)   /* the tremolo: down from full by the depth as the LFO falls (TE's ramp smooths it) */
        gt = opz_mul_q31(gt, OPZ_ONE - opz_mul_q31(opz_mul_q31(dep, opz_tweak(OPZ_TWEAK_TREM_MAX) * PCT),
                                                     (OPZ_ONE >> 1) - (lw >> 1)));
    if (!s->started) {
        s->g = gt;
        s->started = 1;
    }
    fract32 level = OPZ_ADSR_LEVEL(env);
    Out o;
    fract32 dg8 = opz_sub_q31(gt, s->g) >> 5;
    fract32 lend = env_steps(o.ev, level, OPZ_ADSR_COEF(env), OPZ_ADSR_STEP(env),
                             OPZ_ADSR_STAGE(env) == OPZ_STAGE_SUSTAIN, s->g, dg8);
    s->g += dg8 << 3;

    /* 7. The filter word at the block's end: the knob, pushed by the filter's envelope (P2, velocity); the coefficients
     *    there, ramping from the last block's across this one. The filter's envelope is the OS's, but in the gate:
     *    there, from the block after the attack's end, it decays at the release's rate (coef^64 a block), key down or
     *    up. */
    int atk = OPZ_ADSR_STAGE(env) == OPZ_STAGE_ATTACK;
    fract32 fl = lend;
    if (gate && !fresh && !s->fatk && !atk) {
        fract32 c = s_cb->releaseTable[idx ? idx : 1];
        c = opz_mul_q31(c, c);
        c = opz_mul_q31(c, c);
        c = opz_mul_q31(c, c);
        c = opz_mul_q31(c, c);
        c = opz_mul_q31(c, c);
        fl = opz_mul_q31(s->fe, opz_mul_q31(c, c));
    }
    s->fe = fl;
    s->fatk = (uint8_t)atk;
    uint32_t fw = params[OPZ_P_FILTER], res = params[OPZ_P_RESONANCE];
    fract32 p2 = opz_param_bipolar(params[OPZ_P_P2]);
    fract32 span = opz_mul_q31(opz_mul_q31(p2, opz_abs_q31(p2)), opz_tweak(OPZ_TWEAK_ENV_SPAN) * (fract32)BYTE_W);
    span = opz_shl_q31(opz_mul_q31(span, s->vmod), 2);   /* the push at full envelope, in words */
    fract32 push = opz_mul_q31(span, fl);
    if (mode == 1) push = opz_add_q31(push, opz_mul_q31(lv, opz_tweak(OPZ_TWEAK_WAH_MAX) * (fract32)BYTE_W));
    uint32_t fend = cutoff(fw, push);
    fract32 tgt[5];
    if (fresh || fend != s->f_last || res != s->r_last) {   /* else the coefficients are already there */
        filter_coefs(fend, res, tgt);
        s->f_last = fend;
        s->r_last = res;
    } else {
        for (int k = 0; k < 5; k++) tgt[k] = s->c[k];
    }
    if (fresh) {   /* a note starts from the block's end (its attack starts from silence) */
        for (int k = 0; k < 5; k++) s->c[k] = tgt[k];
        s->fword = fend;
    }
    for (int k = 0; k < 5; k++) {
        fract32 d = (tgt[k] >> 3) - (s->c[k] >> 3);   /* shifted first: a coefficient may cross zero */
        o.c[k] = s->c[k] + (d >> 1);
        o.d[k] = d;
        s->c[k] = tgt[k];
    }
    int col0 = (int)(s->fword >> 25), col1 = (int)(fend >> 25);
    int fwd = col0 <= 28 && col1 <= 28 ? 1 : col0 >= 35 && col1 >= 35 ? 3 : col0 >= 30 && col0 <= 33 &&
              col1 >= 30 && col1 <= 33 ? 2 : 0;
    s->fword = fend;
    fract32 r = opz_param_q31(res);
    o.k = opz_mul_q31(opz_mul_q31(r, r), opz_mul_q31(r, r));

    /* 8. After the filter: pan's balance and on the bass track the OS's make-up as the low-pass closes, x (1 + 3 b),
     *    b = 4 max(0, 1/4 - f) (here over 4). Once the key is up the output also follows the envelope below -30 dB,
     *    so a resonant tail fades with the voice instead of stopping when the OS frees it. */
    fract32 bl, br;
    opz_balance(params[OPZ_P_PAN], &bl, &br);
    fract32 mk = QUARTER;
    if (s->bass) {
        int32_t bt = 0x1fffffff - (int32_t)fend;
        if (bt > 0) mk += opz_mul_q31(bt << 2, 0x60000000);
    }
    fract32 tl = opz_mul_q31(bl, mk), tr = opz_mul_q31(br, mk);
    if (fresh) {
        s->gl = tl;
        s->gr = tr;
        s->tf = OPZ_ONE;
    }
    /* from the factor applied at the last block's end: a key let go below -30 dB ramps down, never steps */
    fract32 f0 = s->tf, f1 = OPZ_ADSR_GATE(env) ? OPZ_ONE : tail(lend);
    s->tf = f1;
    fract32 gl0 = opz_mul_q31(s->gl, f0), gr0 = opz_mul_q31(s->gr, f0);
    o.dl8 = (opz_mul_q31(tl, f1) - gl0) >> 3;
    o.dr8 = (opz_mul_q31(tr, f1) - gr0) >> 3;
    o.gl = gl0 + (o.dl8 >> 1);
    o.gr = gr0 + (o.dr8 >> 1);
    s->gl = tl;
    s->gr = tr;

    /* 9. A note's first block: the oscillator's states from zero (here, not in onNoteOn, which render can interrupt) */
    if (fresh) {
        s->phi = 0x80000000u;   /* the saw from 0 */
        s->cnt = 0;
        s->psi = 0x80000000u + width;
        s->s1 = s->s2 = 0;
        s->gs1 = st1;
        s->gs2 = st2;
        s->gn = nt;
        s->cmp_in = st1 + st2 + nt;
        s->cmp = makeup(s->cmp_in);
        s->g1 = opz_mul_q31(g1t, s->cmp);
        s->g2 = opz_mul_q31(g2t, s->cmp);
        s->fresh = 0;
    }

    /* 10. The oscillator: the gains ramp across the block (sub and noise by a bounded step), the whole mix taken down
     *     as they come in (cmp); the pulse's width too, its saw's increment kept within inc / 2 .. 2 inc so its wraps
     *     stay countable */
    Mix m;
    fract32 ns1 = slew(s->gs1, st1), ns2 = slew(s->gs2, st2), nn = slew(s->gn, nt), c0 = s->cmp, c1 = s->cmp;
    if (ns1 + ns2 + nn != s->cmp_in) {
        s->cmp_in = ns1 + ns2 + nn;
        c1 = makeup(s->cmp_in);
    }
    g1t = opz_mul_q31(g1t, c1);
    g2t = opz_mul_q31(g2t, c1);
    m.g1 = s->g1;
    m.d1 = (g1t - s->g1) >> 6;
    m.g2 = s->g2;
    m.d2 = (g2t - s->g2) >> 6;
    m.a1 = opz_mul_q31(s->gs1, c0);
    m.da1 = (opz_mul_q31(ns1, c1) - m.a1) >> 6;
    m.a2 = opz_mul_q31(s->gs2, c0);
    m.da2 = (opz_mul_q31(ns2, c1) - m.a2) >> 6;
    m.n = opz_mul_q31(s->gn, c0);
    m.dn = (opz_mul_q31(nn, c1) - m.n) >> 6;
    int32_t dd = (int32_t)(width - (s->psi - s->phi)) >> 6;
    dd = clampi(dd, -(int32_t)(inc >> 1), (int32_t)inc);
    uint32_t incp = inc + (uint32_t)dd;
    if (incp > 0x7fffffffu) incp = 0x7fffffffu;
    uint32_t phi0 = s->phi, psi0 = s->psi, cnt0 = s->cnt;
    int sub = (s->gs1 | ns1 | s->gs2 | ns2) != 0, noise = (s->gn | nn) != 0;
    if (inc >= TOP_INC) {
        osc_top(s, &m, inc, incp);
        if (noise) osc_noise(s, &m);
    } else {
        osc_saws(s, &m, inc, incp);
        if (noise) osc_noise(s, &m);
        if (inc != s->r_inc) {
            s->r_rec = opz_saw_recip(inc);
            s->r_inc = inc;
        }
        s->cnt = sub ? blep_phi_sub(&m, phi0, inc, s->r_rec, cnt0) : blep_saw(m.g1, m.d1, phi0, inc, s->r_rec, cnt0);
        if (m.g2 | g2t) {
            if (incp != s->rp_inc) {
                s->rp_rec = opz_saw_recip(incp);
                s->rp_inc = incp;
            }
            blep_saw(m.g2, m.d2, psi0, incp, s->rp_rec, 0);
        }
    }
    s->g1 = g1t;
    s->g2 = g2t;
    s->gs1 = ns1;
    s->gs2 = ns2;
    s->gn = nn;
    s->cmp = c1;

    /* 11. Envelope, gains, filter, output */
    if (fwd == 2) voice_block(out, s, &o, 2);
    else if (fwd == 1) voice_block(out, s, &o, 1);
    else if (fwd == 3) voice_block(out, s, &o, 3);
    else voice_block(out, s, &o, 0);
    OPZ_ADSR_LEVEL(env) = lend;
}

OPZ_EXPORTS_INSTRUMENT();
