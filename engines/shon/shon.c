/*
 * shön — an SH-101-style synth for the OP-Z's synth tracks (bass, lead, arp, chord): one oscillator with a
 * sub-oscillator and noise, an MS-20-style filter, one envelope for the amplitude and the filter, an LFO in four
 * zones.
 *
 *   P1         wave       hard sync, the slave `sync_max` semitones over the note (0: 24, 12: an octave, the
 *                         octave-up saw) down to none (24: two saws in unison); the two detuned apart, up to
 *                         `detune_max` cents (36: 24, as loud as the saw), back to unison (48), the second fading out
 *                         (56: the saw). Then the SH-101's mixer, the saw and the pulse adding: the square in under
 *                         the saw (96: both), the pulse narrowing to `pw_min` % under it (160), the saw out (192: the
 *                         narrow pulse alone), the pulse widening back to the square (255). The square at
 *                         `square_level` % of the saw's peak (100: 4.8 dB over the saw's RMS, the SH-101's mixer 1.6
 *                         at 69), the narrowest pulse at `pulse_level` %, the pulse added under the saw taken
 *                         back by half its peak (as the sub's). Continuous: the OS's LFO on P1 sweeps it without a
 *                         jump (the sync's tearing sweep, the detune's chorus, PWM under the saw or alone)
 *   P2         env mod    bipolar (a centre cue at 128): how far the envelope turns the filter knob up (right of centre)
 *                         or down (left), squared, up to `env_span` bytes at either end; velocity scales it around 100
 *                         (100: the knob's depth, 127: `vel_depth` % more, softer: less)
 *   filter     resonance  an MS-20-style Sallen-Key (plug flag 0x04 skips the OS's filter), the Korg35's loop as the
 *                         later MS-20 limits it: two trapezoidal one-poles, the band-pass between them (from the
 *                         integrators' states, half a sample ahead) fed back through the resonance diodes' soft limit t
 *                         - t^3 / 3 (their knee at `knee` % of a saw's peak). The diodes sit in the feedback only: the
 *                         passband stays clean (the low-pass keeps its bass at any resonance), the band around the
 *                         cutoff distorts as it rings, and self-oscillation stays bounded, about as loud as an open
 *                         saw. On the OS's filter map: a 12 dB low-pass below byte 120 (25 Hz at 0, 1 kHz at 64, open
 *                         over 116..119), flat to 135, a 12 dB high-pass above (u - 2 y1 + y2, from flat at 136, 25 Hz
 *                         at 140, 20 kHz at 255). Resonance: x = r (2 - r) `reso_max` of the feedback that
 *                         self-oscillates (k = 2 x; 110: from 70 % of the knob), fading out over the open ends (the
 *                         low-pass's top column, the high-pass's bottom one and top two), and the level trimmed by 1 /
 *                         (1 + `reso_trim` x^2) (the 2-pole adds its peak to its passband). On the bass track the OS's
 *                         make-up as the low-pass closes, fading with the resonance. The envelope stays on the knob's
 *                         side: below the flat zone's middle it sweeps the low-pass (up to its open top, never into the
 *                         flat zone), above it the high-pass. A note's trim is the word it starts at's
 *   attack     drive      two halves, as fuse's. 0..127 the OS's attack index 0..76 (0.9 ms .. 6.1 s), for the
 *                         amplitude and the filter. 128..255 an instant attack and the drive, x1 .. x8 (exponential, to
 *                         `drive_max`, on the `drive` tweak's x1 .. x4), into the filter: the oscillators' mix through a soft curve
 *                         at `drive_in` % of a saw's peak over D (a cubic, biased by `drive_asym` % for its even
 *                         harmonics, its DC blocked), the diodes' knee over D too, so the filter plays as if fed D
 *                         times hotter: it rounds what the curve adds, and the resonance distorts harder, ringing a
 *                         little less over the hotter input (-6 dB of the total at x8, resonance 230, against -2
 *                         clean). D^m given back: m `drive_makeup` % (75) + 90 % x^2 / 4 before the low-pass and the
 *                         flat zone, 75 % + 74 % x^2 / 4 before the high-pass (its edges peak: more would clip them).
 *                         Through the low-pass louder as it drives, at any resonance, +1 to +3 dB over the clean level
 *                         at x1.3, +3 to +6.5 at x8, through the high-pass within 0 .. +2.2 dB of it. Eased an eighth of an octave a block
 *                         (a latch on a sounding note), set on a note's first block
 *   decay                 two halves, as fuse's. 0..127 a pluck: the OS's decay index 1..99 squared (41 ms .. 9 s), no
 *                         sustain, the release the same index, so a note decays while held and after the key alike,
 *                         the filter with it. 128..255 a gate (the SH-101's VCA switch): full sustain, the release the
 *                         OS's index 0..120 squared (5 ms .. 30 s), and the filter's own envelope, which follows the
 *                         OS's through the attack, then decays at the release's rate (index 1 at least, as the OS's
 *                         decay), the key down or up: the filter still sweeps on a held note
 *   (drift)               the pitch wanders as an analog oscillator's: towards a random target every 0.15..0.45 s,
 *                         eased over about 0.4 s, plus an offset drawn at each note (half as deep), +-`drift` cents,
 *                         each voice its own (a chord beats gently); and jitters, a random step of +-`jitter` tenths of
 *                         a cent every 12 ms
 *   sustain    LFO        the engine's LFO, at the speed and in the shape of the OS's LFO page (params[14], [16]: one
 *                         phase per track, in step with the OS's LFO while notes sound; on the arp track the lead
 *                         track's words), in four zones of 64 bytes, each its depth on one destination from none (the
 *                         zone's first byte) to full (its last), cubed for the pitch and the cutoff, squared for the
 *                         others: the pitch (0..63, +-`vib_max` cents), the cutoff (64..127, +-`wah_max` filter bytes,
 *                         on the knob's side as the envelope's push), the wave (128..191: what P1's zone moves, the
 *                         slave's ratio +-`sync_mod` semitones, the detune +-`detune_mod` cents through unison, the
 *                         pulse's width +-`pwm_max` % of the cycle within `pw_min` .. 100 - `pw_min`, nothing on the
 *                         saw alone), the volume (192..255, dips of `trem_max` %)
 *   release    sub/noise  three zones: no sub (0..85), the sub an octave down (86..170), two octaves down (171..255),
 *                         at `sub_level` % of the saw's peak (60: 0.4 dB over the saw's RMS, the SH-101's mixer -0.8
 *                         at 52). Across each, noise rises from 0 to `noise_max` % (squared, 90: 0.8 dB under the
 *                         saw's RMS, the SH-101's +0.5 at full, 100 lets a voice peak past TE's with the dark
 *                         noise): an analog generator's, rolling off from `noise_tone` at 12 dB an
 *                         octave (1.5 kHz: the SH-101's dark noise), Gaussian, at the white noise's loudness
 *
 * The voice in passes per block, into a scratch buffer at a quarter of full scale (room for the saws, sub and noise), a
 * sample late (the last block's last sample still open to the corrections): the naive saws, the noise, then the
 * PolyBLEP corrections around each saw wrap, found per block (supasaw's search), never per sample: on two samples each
 * side below 2.07 kHz (the 4-point B-spline's: `blep4`), on one each side above it; the subs, squares that only move at
 * the main saw's wraps, are filled in there between them, their steps band-limited with the saw's; the corrections past
 * the block's end carried into the next block's first two samples. The pulse is a saw minus another a width ahead: its
 * two edges are the two saws' wraps. Hard sync: the second saw (the slave) restarted at each of the main saw's wraps,
 * sample by sample, its edges (its wraps and its restarts, whose step is the fraction of its cycle it had reached)
 * band-limited over two samples; the slave capped at 2.7 kHz, the cap falling to the note from 750 Hz, no sync from 1.4
 * kHz (where the two saws play in unison, as at P1 24): it costs as the pulse's two saws do. The detune: the main saw
 * down by half of it, the second up by half, the second's offset left free (any pull towards it locks them), through
 * the fade after it. From 5 kHz the saws and subs play their partials below Nyquist from the host's sine table instead
 * (a cost that no longer grows with the pitch). The noise: one draw for two samples (held: the zero at Nyquist the two
 * draws' sum gave, its spectrum within 0.1 dB of it). The pitch, vibrato included, is held for the block at its middle;
 * P1's gains and the width ramp across it (P1's wave computed out of line, kept per voice until P1 or sustain's LFO on
 * it moves), the sub and noise gains by a bounded step (no click on a step lock), the mix taken down by half their peak
 * and the pulse's under the saw as they come in. Then per sample: the filter (its G for the filter's envelope at the
 * block's end, stepped per sub-block; one loop for every side, the flat zone the high-pass at its open end), the
 * envelope's gain (stepped per 8-sample sub-block as the host steps it, ramped within) and the output gains. Level,
 * pan, velocity and the track's gain as on TE's engines (the OS applies neither level nor pan), all after the filter:
 * its diodes see the oscillators' mix alone, and a ringing or self-oscillating filter falls silent with the envelope.
 * The filter at 44.1 kHz: its feedback from the integrators' states (s1 - s2) rather than a sample late, so the loop
 * self-oscillates at k = 2 on every row up to 21 kHz with no zero-delay solve (a solved loop cost 15 more a sample, a
 * sample late it stopped resonating above 7 kHz), G fitted per third octave so it does at the cutoff, the diodes' knee
 * per row so the self-oscillation is as loud on every row. CPU: 32 x 16 and 16 x 16 multiplies in one to three Blackfin
 * instructions where 16 bits of one operand are enough (the stages, the diodes, the drive, and per block the gains,
 * depths and coefficients), the diodes' two scales in one register's halves, 32 x 32 for the VCA's gain (its range
 * wide), the envelope's coefficients and the detune's pitch; the divisions by the Blackfin's DIVQ.
 *
 * Measured: P1's saw and pulse mix in phase (the pulse falls with the saw), so 96 is its own timbre, not a crossfade;
 * the loudness across the knob is the SH-101's (the saw; the sync within 0.4 dB of it, the detune within 1 dB, its
 * in-phase peaks 3 dB over the saw's as the pulse's are; saw and square 5.4 dB louder, saw and the narrowest pulse 2.3
 * dB under, the narrow pulse alone 5 dB under, the square 6.4 dB over), every peak within 3.3 dB of the saw's. Hard
 * sync aliases -32 dB of the harmonics at C4 (the slave 24 semitones up: -15 dB unfiltered), -28 dB at C5, -57 dB or
 * less below 5 kHz. Below 2.07 kHz the saws alias 7-10 dB less than the 2-point PolyBLEP did (A4: -43 dB of the
 * harmonics, A6 -38.5), their harmonic at 15 kHz 3.4 dB softer. The filter alone (an impulse, the float model)
 * self-oscillates within 4 cents of the cutoff from 25 Hz to 20 kHz, the low-pass's and the high-pass's alike; with a
 * held saw it rings on the saw's harmonic nearest the cutoff, -1 to 0 dB of an open saw. Without resonance its loudness
 * is within 1 dB of version 11's (the SH-101-style ladder) across the map but at the bottom (12 dB an octave: brighter
 * there). The presets' loudness within 0.3 dB of version 14's and their brightness within 6 % (shimmer's, the offset
 * saw's PWM now on saw and pulse, 18 % darker). The vibrato's depth: +-5 cents at sustain 10, +-28 at 18, +-3 semitones
 * at 40, an octave at 63; the gyro shape gives none (the engine can't read the tilt), and in silences the engine's LFO
 * waits while the OS's runs on. The noise is -10 dB from 10 to 15 kHz, -19 dB above; a full sub adds 2.2 dB (the mix's
 * make-up taking back half its peak). The drive at x8 on a held C2 saw, against version 14's (a clip after the filter):
 * above 8 kHz -40 dB of the total against -8 at filter 90 and resonance 230, -73 against -57 at filter 40; its
 * inharmonic (aliased) energy -23 against -8, the high-pass's -21 against -1 (version 14's clamp folded back); its DC
 * -50 dB or less but at filter 40 and resonance 150, -31 (version 14's -13). A lead voice at level 200 peaks about -11
 * dBFS; the loudest voices in the scenarios about -6 dBFS. Version 17's size pass against version 16: the loudness
 * within 0.04 dB in every scenario, the aliasing the same (within 0.1 dB, saw, square and pulse from C2 to C7); version
 * 20's against version 19 (rounding only): the loudness the same to 0.001 dB, the spectra within 0.04 dB, the aliasing
 * the same. It is 9,432 bytes (and 340 of .bss): 9,660 of its 10 KB slot's 10,240, 580 free (one voice loop for the
 * whole map, the mix at the filter's scale from the drive's pass or a pass of its own; the PolyBLEP in one function;
 * render's per-block code and the code run on a change built for size).
 *
 * Built with -mspecld-anomaly and -mcsync-anomaly (plug.json cflags: no load in a branch's shadow, dev/docs/engines.md
 * rule 10), the pitch word and sustain's destinations read from memory where they're used, the LFO's phase read after
 * the OS's calls: no such data in a pointer register across a call (version 21 froze the OP-Z, a constant beep, as
 * sustain turned, with sustain's depth in P5 across 9 calls). The same bits out, 0.7 cycle a sample more. A CSYNC at
 * render's end, after the passes' loops into s_x (rule 12), the same bits.
 *
 * CPU (`opz cycles`, per sample per voice): 138 in the costliest case, 150 in the worst block (version 24), every case
 * within the target (150, sustained 167, one block 188). Forced on copies of version 20 (resonance 200 with the sub
 * two octaves down and full noise, P2 at the centre): the filter at 40 147 (worst block 161), at 200 146 (161); with
 * the attack at 255 (x8) 160 (176) and 157 (172); in the flat zone, driven, 157 (172). P1 forced to hard sync (0),
 * driven: 162 (183) and 159 (179); to the widest detune (36), driven: 157 (175) and 154 (172); sustain's LFO on the
 * wave at full depth and its fastest rate, driven: on the sync 164 (184) and 160 (180), the detune 155 (172), saw and
 * pulse 160 (176) and 156 (173). The worst block is a chord just under the partials: so they start at 5 kHz, not 5.5 (2
 * more a sample there with the 4-point PolyBLEP's code in). The drive's pass costs 14 a sample before the low-pass (its
 * DC blocker moved every second sample), 10 before the high-pass. The voice loop in assembly, 7.6 a sample under GCC's
 * build of its C (SHON_NO_ASM, the same bits): one loop for the low-pass, the high-pass, the map's jumps and the flat
 * zone (which costs the filter's 30 a sample since), the mix halved before it in a pass of its own when the drive is
 * off. Hard sync sample by sample, its edges on the few samples that wrap. The saws read their phases biased once per
 * pass, a 16 x 16 multiply each. The noise's loop takes two samples a turn on one draw (4.4 a sample less than a draw
 * each), its gain held for the block (its slew moves it a few % a block) and packed with its coefficient in one
 * register, 6 less. P1's wave inlined in render cost the voice loop 4 a sample (its registers), out of line every block
 * 1.4: cached per voice. The mix's make-up, the resonance's trim and the saws' reciprocals divided every block by the
 * Blackfin's DIVQ (15 bits): cheaper than the reciprocal's Newton steps and their caches. Render's per-block code built
 * for size cost 4 a sample, the division gave 3 back (with -Os the helpers it calls forced inline: called, mul_hi cost
 * 9). The drift and the jitter refresh the pitch every 8 blocks (the jitter every block cost 3.5 a sample). The
 * envelope's levels once a block, the gain applied after them.
 */
#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_env.h"
#include "opz_tweak.h"

#define PCT      21474836               /* 1 % in Q31 */
#define QUARTER  0x20000000             /* a full-scale oscillator in the mix: a quarter, room for sub and noise */
#define U_SYNC   6168                   /* P1's zones, opz_param_u16 at byte 24: sync's end (two saws in unison) */
#define U_DET    12336                  /* 48: the detune's end (unison) */
#define U_FADE   14392                  /* 56: the second saw faded out (the saw) */
#define U_SQIN   24672                  /* 96: saw and square */
#define U_NAR    41120                  /* 160: saw and the narrowest pulse */
#define U_SOUT   49344                  /* 192: the narrowest pulse alone */
#define R_SYNC   348165u                /* 2^31 / 6168, the sync's and the detune's spans */
#define R_FADE   1044497u               /* 2^31 / 2056 */
#define R_SQIN   208899u                /* 2^31 / 10280 */
#define R_NAR    130564u                /* 2^31 / 16448 */
#define R_SOUT   261123u                /* 2^31 / 8224 */
#define R_WIDE   132637u                /* 2^31 / 16191 */
#define LP_TOP   0x3c000000             /* filter word at column 30: the low-pass's top (flat from there) */
#define HP_BOT   0x46000000             /* column 35: the high-pass's bottom (25 Hz) */
#define F_MID    0x41000000             /* the flat zone's middle: the envelope sweeps the low-pass below, the high-pass above */
#define G_TOP    2138893713             /* the low-pass's open end: G 0.996 */
#define SLEW     0x04000000             /* the sub's and the noise's largest step per block (about 9 ms full scale) */
#define BYTE_W   0x808080u              /* a knob byte as a parameter word */
#define HALF_W   0x40000000u            /* the decay knob's centre: pluck below, gate above */
#define PLUCK_IDX 100                   /* decay's pluck half: the OS's decay index 1 .. 99 */
#define GATE_IDX  120                   /* decay's gate half: the OS's release index 0 .. 120 */

/* ---- per-voice state: the host does not clear it between notes, init() does ------------------------------------ */
/* P1's wave (p1_wave): the saws' gains, the pulse's make-up input, the detune, psi's offset, sync's ratio */
typedef struct Wave {
    fract32 g1, g2, xp, dfr;
    uint32_t width, r16;
    int sync, det;
} Wave;

typedef struct State {
    uint32_t phi, psi;          /* the saws' phases (Q32): psi = phi + the pulse's width */
    uint32_t cnt;               /* phi's wraps: the subs (bit 0 an octave down, bit 1 two) */
    uint32_t seed;              /* the noise */
    fract32 ny1, ny2;           /* its two low-pass states */
    fract32 xl;                 /* the oscillators' last sample, played next block (the 4-point PolyBLEP's room) */
    fract32 spend, spend2;      /* the PolyBLEP's corrections past the block's end (SX[64], SX[65]): the next block's */
    fract32 s1, s2;             /* the filter's two trapezoidal integrators (at half the mix's scale) */
    fract32 g;                  /* level x velocity x track x key, TE's ramp */
    fract32 gl, gr;             /* pan's balance x the bass make-up / 4, at the last block's end */
    fract32 g1, g2;             /* the saws' gains (quarter scale) at the last block's end */
    fract32 gs1, gs2, gn;       /* the subs' and the noise's, before cmp */
    fract32 cmp;                /* the mix's make-up for the sub and the noise, at the last block's end */
    fract32 amp;                /* velocity x the track's gain, from onNoteOn */
    fract32 track_gain;
    int32_t vmod;               /* the env mod's velocity scale, Q29, from onNoteOn */
    uint32_t fword;             /* the filter word at the last block's end */
    uint32_t key_inc;           /* the key gain's cache: the increment it was computed at, the gain */
    fract32 key;
    fract32 fe;                 /* the filter's envelope at the last block's end */
    fract32 dr, dt, doff;       /* the drift: its wander, the wander's target (+-1) and the note's offset (+-1/2) */
    uint32_t dseed;             /* the drift's random draws */
    uint16_t dn;                /* blocks until the wander's next target */
    int32_t doct, poct;         /* the drift in octaves (Q16, refreshed every 8 blocks); the last pitch offset */
    uint32_t pmul;              /* 2^poct, Q16 */
    int32_t ld;                 /* the drive in octaves (Q16), easing towards the knobs' */
    fract32 dcm;                /* the drive's DC blocker: the curve's mean */
    uint8_t fatk;               /* the OS's envelope was in its attack at the last block's end (or a note starts) */
    uint8_t drv;                /* the drive was on in the last block (its blocker settled) */
    uint16_t seen;              /* the track's block count this voice last rendered in */
    uint8_t trk, bass;
    uint8_t started;            /* g holds a value (TE's gains start at their target) */
    Wave wv;                    /* P1's wave, for wu1 and wwm (P1's word, sustain's LFO on it) */
    int32_t wu1;
    fract32 wwm;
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

/* Scratch for one render call: the oscillator's block, a sample late (s_x[0] the last block's last sample, which the
 * 4-point PolyBLEP may still correct; SX the block itself). Shared by every voice: the OS renders them one after the
 * other and each call rewrites what it reads. */
static fract32 s_x[OPZ_BLOCK_FRAMES + 3];   /* and SX[64], SX[65]: the PolyBLEP's corrections past the block */
#define SX (s_x + 1)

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
 * either sign). A constant c is loaded as its high half alone: a 16-bit immediate instead of a 32-bit one. */
static __attribute__((always_inline)) inline int32_t mul_hi(int32_t d, int32_t c)
{
#if defined(__bfin__)
    int32_t r;
    if (__builtin_constant_p(c)) {
        __asm__("A1 = %h2 * %h1 (M), A0 = %h2 * %d1;\n\tA1 = A1 >>> 15;\n\t%0 = (A0 += A1);"
                : "=d"(r) : "d"(d), "d"(c >> 16) : "A0", "A1");
        return r;
    }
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
static __attribute__((always_inline)) inline fract32 mul32a(int32_t c, int32_t y)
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

/* a's high half over b's: two values in one register's halves, one instruction (PACK). */
static inline int32_t hh_pack(fract32 a, fract32 b)
{
#if defined(__bfin__)
    int32_t r;
    __asm__("%0 = PACK(%1.H, %2.H);" : "=d"(r) : "d"(a), "d"(b));
    return r;
#else
    return (int32_t)(((uint32_t)a & 0xffff0000u) | ((uint32_t)b >> 16));
#endif
}

/* (n << 15) / d for 0 <= n < d < 2^15: the Blackfin's DIVS and 15 DIVQ steps (a hardware loop), about 20 cycles where
 * the reciprocal's Newton steps took 60. The same quotient as the C (truncated). */
static inline int32_t div15(int32_t n, int32_t d)
{
#if defined(__bfin__)
    __asm__("P0 = 15 (X);\n\t"
            "%[n] <<= 16;\n\t"
            "DIVS (%[n], %[d]);\n\t"
            "LSETUP (1f, 1f) LC1 = P0;\n"
            "1: DIVQ (%[n], %[d]);\n\t"
            "%[n] = %[n].L (Z);"
            : [n] "+&d"(n)
            : [d] "d"(d)
            : "P0", "CC", "ASTAT", "LC1", "LT1", "LB1");
    return n;
#else
    return (int32_t)(((uint32_t)n << 15) / (uint32_t)d);
#endif
}

/* About 2^31 / inc, Q16 (opz_saw_recip's scale) from inc's top 16 bits, rounded up, so never over: the PolyBLEP's
 * wrap search and its distances need 15 bits. */
static inline uint32_t rec15(uint32_t inc)
{
    if (inc < 0x10000) inc = 0x10000;
    int n = opz_norm32((int32_t)inc);
    uint32_t d = ((inc << n) >> 16) + 1;
    uint32_t q = d == 32768 ? 16384 : (uint32_t)div15(16384, d);
    return q << (n + 2);
}

static inline int32_t clampi(int32_t x, int32_t lo, int32_t hi) { return x < lo ? lo : x > hi ? hi : x; }

/* A zone's position (its span's reciprocal times the distance in), 0 .. 1 Q31. */
static inline fract32 zone_t(uint32_t tu) { return tu > 0x7fffffffu ? OPZ_ONE : (fract32)tu; }

/* GCC's build hints (the lab's clang build ignores them): SMALL built for size, NOCLONE one copy whatever its callers
 * pass, COLD code run on a change or once, built for size. */
#if defined(__clang__)
#define SMALL
#define NOCLONE
#else
#define SMALL __attribute__((optimize("Os")))
#define NOCLONE __attribute__((noclone))
#endif
#define COLD __attribute__((cold)) SMALL

/* The drift's random draws (an LCG of full period), once per its few uses a block: out of line. */
__attribute__((noinline)) SMALL static uint32_t ddraw(uint32_t *seed) { return *seed = *seed * 1664525u + 1013904223u; }

/* opz_key_gain's: 0.8 up to C4, then 0.7 at C5 .. 0 from C10, by the squared fraction of the octave between two Cs.
 * Its table from C4 (below, 0.8), on a change of pitch only: built for size. */
__attribute__((noinline)) COLD static fract32 key_gain(uint32_t pitch)
{
    static const uint16_t g[7] = { 26214, 22938, 19661, 16384, 13107, 8192, 0 };
    const uint32_t c4 = 0x184cbbu << 4;   /* C0 (16.35 Hz) four octaves up */
    if (pitch < c4) return (fract32)g[0] << 16;
    /* the octaves above C4, from the bit lengths (no loop: a hardware loop left by a jump keeps LC1 set) */
    int o = opz_norm32((int32_t)c4) - opz_norm32((int32_t)pitch);
    if ((c4 << o) > pitch) o--;
    if (o >= 6) return 0;
    uint32_t f16 = (((pitch - (c4 << o)) >> (o + 9)) * 2697u) >> 11;   /* the fraction of the octave, 0..65535 */
    if (f16 > 65535) f16 = 65535;
    uint32_t sq = (f16 * f16) >> 16;
    int32_t a = g[o], b = g[o + 1];
    return (fract32)(a + (((b - a) * (int32_t)sq) >> 16)) << 16;
}

COLD uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = 0;
    return 1;
}

COLD void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2; (void)mem; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->track_gain = opz_track_gain(track);
    s->trk = (uint8_t)(track & 3);
    s->bass = track == OPZ_TRACK_BASS;
    s->seed = s_seeds += 0x9e3779b9u;
    s->dseed = s->seed ^ 0x5bd1e995u;
}

/* A new note (never on legato). Each store leaves a state render can use; the note's states are reset by render on
 * its first block, from `fresh`, stored last. */
COLD void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)params;
    State *s = state;
    int32_t v = velocity > 127 ? 127 : velocity;
    int32_t depth = opz_tweak(OPZ_TWEAK_VEL_DEPTH);
    s->amp = mul_hi(opz_velocity_q31(velocity), s->track_gain);
    s->vmod = v <= 100 ? v * 5368709 : (1 << 29) + (v - 100) * depth * 198841;   /* 2^29 / 100, 2^29 / 2700 */
    s->started = 0;
    s->fresh = 1;
}

COLD void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/* ---- the LFO -------------------------------------------------------------------------------------------------- */

static int lfo_shape(uint32_t w) { return (int)((((w & 0x7fffffffu) >> 16) * 6) >> 14); }

/* 15 levels, never the same twice running (the OS's sample and hold). Called on a new level only: out of line. */
__attribute__((noinline)) COLD static fract32 sh_draw(fract32 prev)
{
    fract32 r;
    do {
        s_sh_seed = s_sh_seed * 0x0bb38435u + 0x3619636bu;
        r = ((int32_t)(((s_sh_seed >> 16) * 15u) >> 16) - 7) * (1 << 28);
    } while (r == prev);
    return r;
}

/* One block on: the phase at the speed word's rate (from render only: it reads the sequencer). Once a block per track:
 * built for size. */
__attribute__((noinline)) SMALL static void lfo_advance(Lfo *l, const uint32_t *params, int k)
{
    uint32_t sw = params[OPZ_P_LFO_SPEED] & 0x7fffffffu, inc;
    int playing = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_PLAYING, 0)) > 0;
    if (sw < 0x3fffffffu) {
        int32_t bpm = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TEMPO, 0));
        if (bpm < 20 || bpm > 400) bpm = 120;
        uint32_t i = sw >> 27;
        inc = (uint32_t)bpm * (1654784u >> i);   /* 256 >> i x 6464: 4 bars .. 1/32 (sw >> 27 is at most 7) */
    } else {
        uint32_t x = (sw - 0x3fffffffu) >> 23;
        x *= x;
        inc = 2u * x * x + 100000u;
    }
    uint32_t ph = l->phase;   /* read after the OS's calls, stored before sh_draw: no phase held across a call */
    if (k == 11 && inc > ~ph) ph = ~0u;   /* saw (single) stops at its end */
    else ph += inc;
    if (sw < 0x3fffffffu && k < 6 && playing && !l->playing) ph = 0;   /* synced, free-running: play restarts it */
    l->playing = (uint8_t)playing;
    l->phase = ph;
    if ((k == 4 || k == 10) && (ph >> 31) != l->msb) {   /* sample and hold: a new value twice per cycle */
        l->msb = (uint8_t)(ph >> 31);
        l->sh = sh_draw(l->sh);
    }
    l->blk++;
}

/* The wave at the block's phase, Q31: bipolar but saw (single), which falls from 1 to 0 (the OS's pitch waves). */
static fract32 lfo_value(const Lfo *l, int k)
{
    uint32_t ph = l->phase;
    if (k == 11) return (fract32)(~ph >> 1);
    if (k >= 6) k -= 6;   /* the restarting shapes as the free ones */
    if (k == 0) return s_cb->g_sine[ph >> 19];
    if (k == 1) return opz_shl_q31(opz_abs_q31((fract32)(ph + 0x40000000u)) - 0x40000000, 1);   /* triangle */
    if (k == 2) return (int32_t)ph >= 0 ? OPZ_ONE : (fract32)0x80000000u;                       /* square */
    if (k == 3) return (fract32)ph;                                                              /* saw */
    return k == 4 ? l->sh : 0;   /* sample and hold; gyro: the unit's tilt, which an engine can't read */
}

/* ---- the filter: an MS-20-style Sallen-Key ------------------------------------------------------------------- */

/* The filter by rows: row 0 the high-pass's open end (G 0: only the input passes), rows 1..30 the columns 0..29 of the
 * OS's filter map (25 Hz x 2^(c/3), to 20.3 kHz), row 31 the low-pass's open end (G_TOP). G, each trapezoidal
 * one-pole's gain, fitted so the loop (its feedback from the integrators' states, half a sample ahead) self-oscillates
 * at the row's frequency, at k = 2 on every row (within 4 cents, the diodes adding no phase). k_nf: the diodes' knee
 * per row (Q15), so the self-oscillation is as loud on every row (the states' band-pass grows with G against the
 * low-pass's output), its inverse divided in svf_at. */
static const int32_t k_g[32] = {
    0, 3824555, 4818636, 6071098, 7649098, 9637248, 12142147, 15298099, 19274302, 24283907, 30595422, 38547050,
    48564708, 61184634, 77081680, 97104576, 122319591, 154064018, 194010505, 244242007, 307334067, 386434273,
    485314355, 608340906, 760252410, 945517704, 1166842885, 1422033595, 1697875851, 1959138460, 2131171929, G_TOP };
static const int16_t k_nf[32] = {
    32767, 32767, 32767, 32767, 32767, 32767, 32767, 32767, 32767, 32767, 32767, 32658, 32521, 32350, 32137, 31873,
    31546, 31144, 30651, 30053, 29331, 28468, 27450, 26266, 24914, 23406, 21867, 20455, 18236, 17481, 17190, 17190 };

/* The filter at a word: its side of the map (1 low-pass, 3 high-pass, 2 flat: columns 30..33), and G, the resonance's
 * share kf (1, fading out over the low-pass's top column and the high-pass's bottom one, so both open ends are the flat
 * zone's: the Sallen-Key's Q is 1 / (2 - k) at any cutoff; and over the high-pass's top two), the knee factor nf,
 * interpolated between the rows (the low-pass from row 1, the high-pass from row 0 at column 34), and its inverse
 * ni. */
typedef struct Svf {
    fract32 g, kf, nf, ni;
} Svf;

static int svf_at(uint32_t f, Svf *v)
{
    int col = (int)((f & 0x7fffffffu) >> 25), row;
    if (col < 30) row = col + 1;
    else if (col < 34) return 2;
    else row = col - 34;
    fract32 fr = (fract32)((f & 0x01ffffffu) << 6);
    v->g = k_g[row] + mul_hi(k_g[row + 1] - k_g[row], fr);
    v->nf = (k_nf[row] << 16) + mul_hi((k_nf[row + 1] - k_nf[row]) << 16, fr);
    v->ni = div15(16384, v->nf >> 16) << 16;   /* 1 / nf, Q30: nf is over a half */
    v->kf = OPZ_ONE;
    if (col == 29) {
        v->kf = mul_hi(OPZ_ONE - fr, OPZ_ONE - fr);
    } else if (col == 34) {
        v->kf = mul_hi(fr, fr);
    } else if (col >= 62) {   /* the high-pass's top two columns: no whistle at 20 kHz for a clipped edge to ring */
        fract32 r = OPZ_ONE - (fract32)(((uint32_t)(col - 62) << 30) + ((uint32_t)fr >> 1));
        v->kf = mul_hi(r, r);
    }
    return col < 30 ? 1 : 3;
}

/* The filter word with the envelope's push (mod, in words), kept on the knob's side of the flat zone. */
static uint32_t cutoff(uint32_t f, int32_t mod)
{
    f &= 0x7fffffffu;
    if (!mod) return f;
    if (f <= F_MID) {   /* from the low-pass, up to its top column's transparent end: never into the flat zone */
        fract32 w = opz_add_q31(f < LP_TOP ? (fract32)f : LP_TOP, mod);
        return (uint32_t)clampi(w, 0, f < LP_TOP ? LP_TOP - 1 : LP_TOP);
    }
    fract32 w = opz_add_q31(f > HP_BOT ? (fract32)f : HP_BOT, mod);
    return (uint32_t)(w < HP_BOT ? HP_BOT : w);
}

/* ---- pass 1: the naive oscillator ----------------------------------------------------------------------------- */

typedef struct Mix {
    fract32 g1, d1, g2, d2;     /* the saws' gains and their steps per sample */
    fract32 a1, da1, a2, da2;   /* the subs' */
} Mix;

/* The naive saws into s_x: the saw at phase phi times g1, the saw at psi times g2 (negative: the pulse). */
__attribute__((noinline)) static void osc_saws(State *s, const Mix *m, uint32_t inc, uint32_t incp)
{
    uint32_t phi = s->phi ^ 0x80000000u, psi = s->psi ^ 0x80000000u;
    fract32 g1 = m->g1, g2 = m->g2, d1 = m->d1, d2 = m->d2;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        SX[i] = mulhh((int32_t)phi, g1) + mulhh((int32_t)psi, g2);
        phi += inc;
        psi += incp;
        g1 += d1;
        g2 += d2;
    }
    s->phi = phi ^ 0x80000000u;
    s->psi = psi ^ 0x80000000u;
}

/*
 * The noise, an analog generator's rather than a bare LCG's: white draws through a zero at Nyquist and two one-pole
 * low-passes, so its top rolls off at 12 dB an octave from `noise_tone` (-3 dB) to nothing at Nyquist and, filtered,
 * its levels spread as a transistor's do (Gaussian, not a flat spread). Its loudness is the white noise's: the make-up
 * restores the RMS the filter takes. Rows: a (Q31), the make-up (Q27, with the draws' quarter and the held draw's 1 /
 * sqrt 2); from the -3 dB frequency, computed offline. No sound at the top that the OS's filter or the envelope would
 * not shape anyway.
 */
static const int32_t k_tone[8][2] = {
    { 608412986, 660771005 }, { 771842178, 573508233 }, { 1052305482, 471215740 }, { 1282241306, 411466810 },
    { 1472183550, 371704400 }, { 1630515436, 343147910 }, { 1878362572, 304475938 }, { 2147483647, 268435456 } };

__attribute__((noinline)) static void osc_noise(State *s, fract32 n)
{
    int t = clampi(opz_tweak(OPZ_TWEAK_NOISE_TONE), 0, 7);
    uint32_t seed = s->seed;
    fract32 y1 = s->ny1, y2 = s->ny2;
    /* n, the gain at the block's middle (its slew moves it a few % a block: no ramp on noise), with the make-up x 16
     * for the output, < 0.9; packed with the low-passes' coefficient in one register (its high half, read by mulhh;
     * the gain by mulhl) */
    fract32 gn = mul_hi(n, k_tone[t][1]) * 16;
    int32_t ag = hh_pack(k_tone[t][0], gn);
    uint32_t mul = 1664525u;
#if defined(__bfin__)
    __asm__("" : "+d"(mul));   /* kept in a register, not rebuilt every sample */
#endif
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i += 2) {   /* a draw for two samples: held, its zero at Nyquist */
        seed = seed * mul + 1u;   /* an LCG of full period: any odd increment */
        fract32 r = (int32_t)seed >> 1;   /* within +-0.5: the states never overflow */
        y1 += mulhh(r - y1, ag);
        y2 += mulhh(y1 - y2, ag);
        SX[i] += mulhl(y2, ag);
        y1 += mulhh(r - y1, ag);
        y2 += mulhh(y1 - y2, ag);
        SX[i + 1] += mulhl(y2, ag);
    }
    s->seed = seed;
    s->ny1 = y1;
    s->ny2 = y2;
}

/*
 * From 5 kHz (inc 0x1d000000) the saws play their partials below Nyquist instead of being band-limited: their
 * fundamentals (-2/pi sin) and, below 11 kHz, their second harmonics (-1/pi sin 2x; the third, from 15 kHz, is left
 * out: below 5.5 kHz too since version 13, the worst block's BLEP cost under the budget with the 4-point's); the
 * subs their fundamentals (4/pi sin, at phi >> 1 with cnt's bit 0 on top, phi >> 2 with its two low bits). From the
 * host's sine table (its high halves: Q15). A cost that no longer grows with the pitch. The noise is added after.
 */
#define TOP_INC  0x1d000000u            /* 5 kHz: from here the partials */
#define TWO_PI_R 0x517cc1b7             /* 2/pi */

/* A sine partial from its phase q (Q32) and increment dq, at a (ramping by da) times 2/pi, added in: a sub's
 * fundamental (4/pi of its square: a doubled); with h2 a saw's fundamental and its second harmonic, half as loud, in
 * one multiply (the second's phase 2 q). */
__attribute__((noinline)) static void sub_top(uint32_t q, uint32_t dq, fract32 a, fract32 da, int h2)
{
    const fract32 *sine = s_cb->g_sine;
    a = mul_hi(a, TWO_PI_R);
    da = mul_hi(da, TWO_PI_R);
    if (h2) {
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
            SX[i] += mulhh((sine[q >> 19] >> 1) + (sine[(q << 1) >> 19] >> 2), a) << 1;
            q += dq;
            a += da;
        }
        return;
    }
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        SX[i] += mulhh(sine[q >> 19], a);
        q += dq;
        a += da;
    }
}

__attribute__((noinline)) static void osc_top(State *s, const Mix *m, uint32_t inc, uint32_t incp)
{
    uint32_t p0 = s->phi, cnt = s->cnt;
    int h2 = inc < 0x40000000u;   /* the second harmonics below 11 kHz */
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) ((volatile fract32 *)SX)[i] = 0;   /* no memset (no libc) */
    /* the saws, then the subs, each from phi and its wrap count at the block's start (phi >> 1 with cnt's bit 0 on
     * top, phi >> 2 with its two low bits): one pass each, the subs only while release crosses a zone */
    sub_top(p0, inc, -m->g1, -m->d1, h2);
    if (m->g2 | m->d2) sub_top(s->psi, incp, -m->g2, -m->d2, h2);
    if (m->a1 | m->da1) sub_top((p0 >> 1) | (cnt << 31), inc >> 1, m->a1 * 2, m->da1 * 2, 0);
    if (m->a2 | m->da2) sub_top((p0 >> 2) | (cnt << 30), inc >> 2, m->a2 * 2, m->da2 * 2, 0);
    s->phi = p0 + (inc << 6);
    s->psi += incp << 6;
    s->cnt = cnt + (inc >> 26) + (s->phi < p0);   /* phi's wraps over the block: 64 inc */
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
        SX[i] += v;
        v += dv;
    }
}

/* The 4-point (cubic B-spline) PolyBLEP: for a step of 2h, x (Q15) the earlier sample's distance to it, h (1 - x)^4 /
 * 12 and h P(x) onto the two samples before it, -h P(1 - x) and -h x^4 / 12 onto the two after, P(v) = 1 - 4/3 v +
 * 2/3 v^3 - v^4 / 4: aliases 10 dB under the 2-point's, the top octave 3 dB softer. Below INC4 (2.07 kHz: three wraps
 * a block at most, so it costs no more than the 2-point just under 5 kHz). P / 2 here (P(0) = 1), v2 = v^2 (Q31). */
#define INC4     0x0C000000u
#define SYNC_TOP 0x0e800000u            /* 2.7 kHz: hard sync's slave capped there */
#define SYNC_OFF 0x07800000u            /* 1.4 kHz: the cap falling to the note from 750 Hz, no sync from there */
static inline fract32 bs_half(int32_t v, fract32 v2)
{
    return 0x40000000 - mulhh(v << 16, 0x55555555 - mulhh(v2, 0x2aaaaaab - (v << 13)));
}

/*
 * A saw's PolyBLEP over the block, from phase p at sample 0 with a constant increment inc (below 2^31; recip =
 * rec15(inc)): at each wrap a step of 2h, h (1 - x)^2 onto the sample before it and -h x^2 onto the one after,
 * x the earlier sample's distance to the wrap in increments. h at sample k is h0 + k dh (the saw's gain ramps). On
 * phi's wraps (sub) the subs too: their squares between the wraps (constant but for the ramp: a fill) and their steps
 * at them; cnt, the wrap count at sample 0, comes back counted. supasaw's search: the first wrap from a 16-bit
 * quotient, the next ones a whole number of periods on (m or m + 1 samples), one compare each. The corrections past
 * the block's end land in SX[64] and SX[65], added to the next block's first two samples: a wrap's step is band-limited
 * at its own block's gain and pitch. Below INC4 the 4-point PolyBLEP. One function for every case (phi's with or
 * without the subs, psi's), the choices made at run time: one copy of its code. k = 64 is the block's end: the subs are
 * filled up to each wrap and, once more, to it. rec15 is never over, so floor(2^32 / inc) is m or m + 1.
 */
__attribute__((noinline)) NOCLONE static uint32_t saw_blep(uint32_t p, uint32_t inc, uint32_t recip, fract32 h0,
                                                            fract32 dh, const Mix *mx, uint32_t cnt, const int sub)
{
    int four = inc < INC4 && opz_tweak(OPZ_TWEAK_BLEP4);
    uint32_t lim = 0u - inc;
    int kf = 0;   /* the first sample without its sub yet */
    int sh = 15 - opz_norm32((int32_t)(inc | 0x10000u));   /* inc >> sh in [2^15, 2^16) */
    uint32_t r16 = recip >> (17 - sh), k = 64, pk = 0, m = 64;   /* r16: 2^30 / (inc >> sh), Q15 */
    if ((~p >> 6) < inc) {   /* a wrap in the block: the first from the quotient */
        k = opz_mul_u16(~p >> (sh + 6), r16) >> 24;
        pk = p + k * inc;
        while (pk < lim && k < OPZ_BLOCK_FRAMES) pk += inc, k++;
    }
    if (inc >= 0x4000000u) {   /* from 690 Hz m samples between wraps (below, 64: the next is a block away) */
        m = recip >> 15;
        uint32_t t = m * inc;
        if (t && t <= lim) m++;
    }
    uint32_t step = m * inc;
    for (;;) {
        if (sub && kf < 64) {
            sub_fill(mx, kf, k >= 64 ? 63 : (int)k, cnt);
            kf = (int)k + 1;
        }
        if (k >= 64) break;
        int32_t x = (int32_t)(opz_mul_u16(~pk >> sh, r16) >> 15);
        fract32 h = h0 + (int32_t)k * dh;
        cnt++;
        if (sub) h += sub_step(cnt, mx->a1 + (int32_t)k * mx->da1, mx->a2 + (int32_t)k * mx->da2);
        int32_t u = 32767 - x;
        if (four) {   /* two samples each side (the one before sample 0: the last block's, still to play) */
            fract32 x2 = mul16(x, x), u2 = mul16(u, u);
            SX[(int)k - 1] += mul_hi(h, mulhl(mulhh(u2, u2), 2731));
            SX[k] += mul_hi(h, bs_half(x, x2)) << 1;
            SX[k + 1] -= mul_hi(h, bs_half(u, u2)) << 1;
            SX[k + 2] -= mul_hi(h, mulhl(mulhh(x2, x2), 2731));
        } else {
            SX[k] += mul_hi(h, mul16(u, u));
            SX[k + 1] -= mul_hi(h, mul16(x, x));
        }
        uint32_t q = pk + step;
        uint32_t under = q < lim;   /* the period's remainder fell short: one sample more */
        k += m + under;
        pk = q + (inc & (0u - under));
    }
    return cnt;
}

/* x, Q15: from phase p at a sample to its wrap, in increments (q, sh: as saw_blep's r16 and sh) */
static inline int32_t wrap_x(uint32_t p, int sh, uint32_t q)
{
    int32_t x = (int32_t)(opz_mul_u16(~p >> sh, q) >> 15);
    return x > 32767 ? 32767 : x;
}

/* The 2-point PolyBLEP of a step 2h at x (Q15) after sample k (SX[64]: the next block's first) */
__attribute__((noinline)) static void sync_edge(int k, int32_t x, fract32 h)
{
    int32_t u = 32767 - x;
    SX[k] += mul_hi(h, mul16(u, u));
    SX[k + 1] -= mul_hi(h, mul16(x, x));
}

/*
 * Hard sync, psi the slave at incs restarted at each of phi's wraps (r16: its rate over phi's, Q16), sample by
 * sample: the naive slave, and on the rare sample where phi or psi wraps (the slave is under 2.7 kHz, phi under 1.4
 * kHz: a few a block, a cost that doesn't grow with the pitch) the 2-point PolyBLEP of its edges: its own wrap, a step
 * of -2 g2, and its restart, a step of -2 g2 times the fraction of its cycle it had reached (psi wrapping first if it
 * did before the restart, within the sample), restarted at (phi since its wrap) r16 on; the edge's sample after carried
 * into the next. phi's saw added after, only while it fades (the block coming into sync). rec, recs: rec15 of inc and
 * incs. Built for size.
 */
__attribute__((noinline)) SMALL static void osc_sync(State *s, const Mix *m, uint32_t inc, uint32_t incs, uint32_t r16,
                                                     uint32_t rec, uint32_t recs)
{
    int sh = 15 - opz_norm32((int32_t)(inc | 0x10000u));
    int ss = 15 - opz_norm32((int32_t)(incs | 0x10000u));
    uint32_t q = rec >> (17 - sh), qs = recs >> (17 - ss);
    uint32_t phi = s->phi, psi = s->psi;
    fract32 g2 = m->g2, d2 = m->d2;
    uint32_t p = phi;
    fract32 carry = 0;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        SX[i] = mulhh(psi ^ 0x80000000u, g2) + carry;
        carry = 0;
        uint32_t next = psi + incs;
        if (__builtin_expect(p + inc < p || next < psi, 0)) {
            SX[i + 1] = 0;
            uint32_t end = next;
            if (p + inc < p) {
                int32_t x = wrap_x(p, sh, q);
                end = psi + (incs >> 15) * (uint32_t)x;
                sync_edge(i, x, -mul_hi(g2, (fract32)(end >> 1)));
                next = opz_mul_u32_shr16_sat(p + inc, r16);   /* under 2^29: never saturated */
            }
            if (end < psi) sync_edge(i, wrap_x(psi, ss, qs), -g2);
            carry = SX[i + 1];
        }
        psi = next;
        p += inc;
        g2 += d2;
    }
    if (m->g1 | m->d1) {
        fract32 g1 = m->g1, d1 = m->d1;
        uint32_t p = phi ^ 0x80000000u;
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
            SX[i] += mulhh((int32_t)p, g1);
            p += inc;
            g1 += d1;
        }
    }
    s->phi = phi + (inc << 6);
    s->psi = psi;
}

/* ---- pass 3: envelope, gains, filter, output ------------------------------------------------------------------ */

#define SUBS 8                          /* sub-blocks: the filter's coefficients and the gains step 8 times a block */
#define SUBN (OPZ_BLOCK_FRAMES / SUBS)

/*
 * The envelope over the block as the host steps it, at each sub-block's end: decay and release (no step) by coef^8,
 * sustain by the host's step as one increment a block (supasaw's: it moves the level by a 256th of the way), the
 * attack by its formula over the sub-block (level + 8 step (1 - level^3)), the OS's fades sample by sample. ev[j] is
 * the level at sub-block j's start, ev[SUBS] at the block's end (render applies the gain). Returns the level at the
 * block's end.
 */
/* A sub-block's step on the attack's or the sustain's polynomial: 8 step (1 - (lv - d)^3) - 8 d. */
static inline fract32 env_s8(fract32 lv, fract32 step, int32_t d)
{
    int32_t r16 = (lv - d) >> 16;
    return opz_shl_q31(mul_hi(step, OPZ_ONE - mul16(mul16(r16, r16) >> 16, r16)) - d, 3);
}

__attribute__((noinline)) static fract32 env_steps(fract32 *ev, fract32 lv, fract32 coef, fract32 step, int sustain)
{
    fract32 c8 = coef, s8 = 0;
    if (!step) {
        for (int n = 0; n < 3; n++) c8 = opz_mul_q31(c8, c8);   /* coef^8 */
    } else if (coef == OPZ_ONE && sustain) {
        s8 = env_s8(lv, step, lv > 0);
    }
    ev[0] = lv;
    for (int j = 1; j <= SUBS; j++) {
        if (!step) {
            lv = opz_mul_q31(lv, c8);
        } else if (coef == OPZ_ONE) {
            lv = opz_add_q31(lv, sustain ? s8 : env_s8(lv, step, 0));
        } else {
            for (int i = 0; i < SUBN; i++) lv = opz_env_tick(lv, coef, step);
        }
        if (lv < 0) lv = 0;
        ev[j] = lv;
    }
    return lv;
}

typedef struct Out {
    fract32 g, dg;              /* G at the first sub-block's middle, its step */
    fract32 kl, dkl;            /* the diodes' output into the loop: k knee nf (Q15 in the high half) */
    fract32 cq, dcq;            /* their input scale 1 / knee / 256 */
    fract32 w, dw;              /* the tap: y2 + w (y2 - h), 0 the low-pass, -1 the high-pass; ramping on a map jump */
    fract32 gl, dl8, gr, dr8;   /* the balance x the make-up / 4 at the first sub-block's middle */
    fract32 ev[SUBS + 1];       /* the envelope x the gain at the sub-blocks' edges */
} Out;

/*
 * Per sample the filter, an MS-20-style Sallen-Key (the Korg35's loop as the later MS-20's): the oscillators' mix (at
 * the filter's scale: halved by clean_shift or the drive's pass), plus the band-pass (stage 1's state less stage 2's:
 * half a sample ahead) through the resonance's diodes, t - t^3 / 3 at their knee, times k knee (2 knee at
 * self-oscillation), into two trapezoidal one-poles (y = s + G (u - s), s' = 2 y - s). The diodes sit in the feedback
 * only: the passband stays clean (the low-pass's gain at DC is 1 at any resonance), the band around the cutoff distorts
 * as it rings, and self-oscillation stays bounded. Then the envelope's gain (the VCA, ramping across each sub-block, 32
 * x 32) and the output gains (16 bits, left and right in one register's halves). G, the diodes' two scales packed in
 * one register's halves, all at 16 x 16 (one instruction each). One loop for every side of the map: the output y2 + w
 * (y2 - h), y2 the low-pass (stage 2), h the 12 dB high-pass (u - 2 y1 + y2), w 0 for the low-pass and -1 for the
 * high-pass (both exact), ramping between them on a jump across the map; the flat zone is the high-pass at its open
 * end, G 0 from empty states: the input exactly (render leaves its states as an open low-pass's, its input). On the
 * Blackfin each sub-block's 8 samples in assembly (a hardware loop, its parallel loads and stores; SHON_NO_ASM builds
 * the C below, the same bits): w's high half packed with G's, the C's wrapping sums as its plain adds.
 */
__attribute__((noinline)) static void voice_block(fract32 *out, State *s, const Out *o)
{
    fract32 s1 = s->s1, s2 = s->s2, gl = o->gl, gr = o->gr, e = o->ev[0], w = o->w, gq = o->g, kl = o->kl, cq = o->cq;
    const fract32 *x = s_x;
    for (int j = 0; j < SUBS; j++) {
        fract32 de = (o->ev[j + 1] - e) >> 3;
        int32_t glr = hh_pack(gl, gr);
        int32_t cc = hh_pack(kl, cq);
#if defined(__bfin__) && !defined(SHON_NO_ASM)
        int32_t gw0 = hh_pack(w, gq);
        __asm__ volatile(
            "P0 = 8 (X);\n\t"
            "LSETUP (1f, 2f) LC1 = P0;\n"
            "1: R0 = %[s1] - %[s2];\n\t"
            "R0 = R0.H * %[cc].L;\n\t"
            "R0 = R0 << 8 (S);\n\t"
            "R1 = 0x2aab (X);\n\t"
            "R2 = R0.H * R0.H;\n\t"
            "R2 = R2.H * R1.L || R1 = [%[x]++] || NOP;\n\t"
            "R2 = R2.H * R0.H;\n\t"
            "R0 = R0 - R2;\n\t"
            "R0 = R0.H * %[cc].H;\n\t"
            "R0 = R0 + R1 (S);\n\t"
            "R1 = R0 - %[s1] (S);\n\t"
            "R1 = R1.H * %[gw].L;\n\t"
            "R2 = %[s1] + R1;\n\t"
            "%[s1] = R2 + R1;\n\t"
            "R1 = R2 - %[s2] (S);\n\t"
            "R1 = R1.H * %[gw].L;\n\t"
            "R0 = R0 - R2 (S);\n\t"
            "%[s2] = %[s2] + R1;\n\t"
            "R2 = %[s2] - R2 (S);\n\t"
            "R0 = R0 + R2 (S);\n\t"
            "R2 = %[s2];\n\t"
            "%[s2] = %[s2] + R1;\n\t"
            "R0 = R2 - R0;\n\t"
            "A1 = %[gw].H * R0.L (M), A0 = %[gw].H * R0.H;\n\t"
            "A1 = A1 >>> 15;\n\t"
            "R0 = (A0 += A1);\n\t"
            "R0 = R0 + R2;\n\t"
            "A1 = %[e].H * R0.L (M), A0 = %[e].H * R0.H;\n\t"
            "A1 += R0.H * %[e].L (M);\n\t"
            "A1 = A1 >>> 15;\n\t"
            "R0 = (A0 += A1);\n\t"
            "R0 = R0 << 6 (S);\n\t"
            "R2 = %[glr];\n\t"
            "R1 = R0.H * R2.H, R0 = R0.H * R2.L || R2 = [%[out]] || NOP;\n\t"
            "R1 = R1 << 3 (S);\n\t"
            "R1 = R2 + R1 (S) || R2 = [%[out] + 4] || NOP;\n\t"
            "R0 = R0 << 3 (S) || [%[out]++] = R1 || NOP;\n\t"
            "R0 = R2 + R0 (S);\n\t"
            "R1 = %[de];\n\t"
            "2: %[e] = %[e] + R1 (S) || [%[out]++] = R0 || NOP;\n\t"
            : [s1] "+&d"(s1), [s2] "+&d"(s2), [e] "+&d"(e), [out] "+&a"(out), [x] "+&a"(x)
            : [cc] "d"(cc), [gw] "d"(gw0), [glr] "b"(glr), [de] "b"(de)
            : "R0", "R1", "R2", "P0", "ASTAT", "A0", "A1", "LC1", "LT1", "LB1", "memory");
#else
        for (int i = 0; i < SUBN; i++) {
            fract32 xin = *x++;
            fract32 t = opz_shl_q31(mulhl(s1 - s2, cc), 8);   /* the band-pass at the diodes: +-1 at the knee */
            t -= mulhh(mulhl(mulhh(t, t), 0x2aab), t);        /* their soft limit t - t^3 / 3 */
            fract32 u = opz_add_q31(xin, mulhh(t, cc));       /* plus k knee / D of it */
            fract32 v = mulhh(opz_sub_q31(u, s1), gq);
            fract32 y1 = s1 + v;
            s1 = y1 + v;
            v = mulhh(opz_sub_q31(y1, s2), gq);
            fract32 y2 = s2 + v;
            s2 = y2 + v;
            fract32 h = opz_add_q31(opz_sub_q31(u, y1), opz_sub_q31(y2, y1));
            fract32 y = (fract32)((uint32_t)y2 + (uint32_t)mul_hi((fract32)((uint32_t)y2 - (uint32_t)h), w));
            v = opz_shl_q31(mul32a(e, y), 6);
            out[0] = opz_add_q31(out[0], opz_shl_q31(mulhh(v, glr), 3));
            out[1] = opz_add_q31(out[1], opz_shl_q31(mulhl(v, glr), 3));
            out += 2;
            e += de;
        }
#endif
        e = o->ev[j + 1];
        gl += o->dl8;
        gr += o->dr8;
        w = (fract32)((uint32_t)w + (uint32_t)o->dw);
        gq += o->dg;
        kl += o->dkl;
        cq += o->dcq;
    }
    s->s1 = s1;
    s->s2 = s2;
}

/*
 * The drive, on the oscillators' mix into the filter (whose diodes' knee is over D too: the filter as if fed D times
 * hotter): c = D x / knee + b (the bias: the asymmetry, its even harmonics), held within +-1, then c - c^3 / 3 (no hard
 * edge: its slope 0 at +-1, and no kink at 0 as t - t |t| / 2 had, which added high odd harmonics at any level), back
 * at the filter's scale (s_x halved, as clean_shift's without the drive); its DC (the bias's, growing with the
 * level) blocked by a one-pole at 3.4 Hz (s->dcm, starting at the curve's value at rest) but before the high-pass,
 * which blocks it itself. The mix's high halves: the oscillators always near a quarter of full scale, 13 bits (after
 * the filter, as version 14's, a quiet signal's high half kept 10 at the knee: grit). Before the filter, not in it:
 * between its stages it clipped the resonance's ringing (larger in there than the signal) and the resonance died, even
 * at x1.3; in the voice loop its registers cost 15 a sample.
 */
__attribute__((always_inline)) static inline void drive_curve(State *s, int32_t dr, fract32 db, const int dc)
{
    fract32 m = s->dcm;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i += 2) {   /* two samples a turn: the blocker's mean moved once for both */
        fract32 c = opz_shl_q31(mulhh(s_x[i], dr) + db, 6), d = opz_shl_q31(mulhh(s_x[i + 1], dr) + db, 6);
        c -= mulhh(mulhl(mulhh(c, c), 0x2aab), c);
        d -= mulhh(mulhl(mulhh(d, d), 0x2aab), d);
        c = mulhl(c, dr);
        d = mulhl(d, dr);
        if (dc) {
            c -= m;
            d -= m;
            m += (c + d) >> 11;
        }
        s_x[i] = c;
        s_x[i + 1] = d;
    }
    if (dc) s->dcm = m;
}

/* Before the low-pass and the flat zone, its DC blocked; before the high-pass, left to it (a sample a turn: no
 * mean to move). */
__attribute__((noinline)) static void drive_lp(State *s, int32_t dr, fract32 db) { drive_curve(s, dr, db, 1); }
__attribute__((noinline)) static void drive_hp(int32_t dr, fract32 db)
{
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        fract32 c = opz_shl_q31(mulhh(s_x[i], dr) + db, 6);
        c -= mulhh(mulhl(mulhh(c, c), 0x2aab), c);
        s_x[i] = mulhl(c, dr);
    }
}

/* Without the drive, the mix to the filter's scale in a pass of its own: one voice loop for both. */
__attribute__((noinline)) static void clean_shift(void)
{
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) s_x[i] >>= 1;
}

/* ---- render --------------------------------------------------------------------------------------------------- */

static inline fract32 slew(fract32 cur, fract32 tgt)
{
    fract32 d = tgt - cur;
    return cur + clampi(d, -SLEW, SLEW);
}

/* The mix's make-up as the sub and the noise (x, their gains' sum) come in: a quarter / (a quarter + x / 2), so a full
 * sub adds weight without pushing a voice's peak far past TE's (half the extra peak taken back). Every block, from the
 * hardware division (15 bits). */
static inline fract32 makeup(fract32 x)
{
    uint32_t den = 8192u + ((uint32_t)x >> 17);
    return den <= 8192 ? OPZ_ONE : div15(8192, den) << 16;
}

/* Step 4's P1 (render's comment): the saws' gains, psi's offset, sync's ratio, the detune, the pulse's make-up input.
 * Out of line (inlined, its live values cost the voice loop's registers 4 cycles a sample), cached per voice. */
__attribute__((noinline)) COLD static void p1_wave(Wave *w, int32_t u1, fract32 wm)
{
    w->xp = w->dfr = 0;
    w->width = 0x80000000u;
    w->r16 = 65536;
    w->sync = w->det = 0;
    fract32 sq4 = opz_tweak(OPZ_TWEAK_SQUARE_LEVEL) * (PCT >> 2), pl4 = opz_tweak(OPZ_TWEAK_PULSE_LEVEL) * (PCT >> 2);
    fract32 half = 0x40000000, wmin = opz_tweak(OPZ_TWEAK_PW_MIN) * PCT, g1t, g2t;
    if (u1 < U_SYNC) {
        w->sync = 1;
        fract32 t = zone_t((uint32_t)(U_SYNC - u1) * R_SYNC);
        int32_t st = mul_hi(opz_tweak(OPZ_TWEAK_SYNC_MAX) * 5461, t);   /* semitones / 12, Q16 */
        if (wm) st = clampi(st + mul_hi(opz_tweak(OPZ_TWEAK_SYNC_MOD) * 5461, wm), 0,
                            (opz_tweak(OPZ_TWEAK_SYNC_MAX) + opz_tweak(OPZ_TWEAK_SYNC_MOD)) * 5461);
        w->r16 = opz_exp2_q16(st);   /* 2^(st / 12), Q16 */
        g1t = 0;
        g2t = QUARTER;
        w->width = 0;
    } else if (u1 < U_DET) {
        fract32 t = zone_t((uint32_t)(u1 - U_SYNC) * R_SYNC);
        fract32 dtn = mul_hi(t, OPZ_ONE - t) << 2;   /* 4 t (1 - t) */
        w->dfr = mul_hi(opz_tweak(OPZ_TWEAK_DETUNE_MAX) * 620212, dtn);   /* ln 2 / 2400 a cent */
        if (wm) w->dfr += mul_hi(opz_tweak(OPZ_TWEAK_DETUNE_MOD) * 620212, wm);
        g1t = g2t = (QUARTER >> 1) + mul_hi(0x06a09e66, dtn);   /* x sqrt 2 at the widest: the saw's loudness */
        w->width = 0;
        w->det = 1;
    } else if (u1 < U_FADE) {
        fract32 t = zone_t((uint32_t)(u1 - U_DET) * R_FADE);
        g1t = (QUARTER >> 1) + (mul_hi(t, QUARTER) >> 1);
        g2t = QUARTER - g1t;
        w->width = 0;
        w->det = 1;
    } else {
        fract32 a4 = QUARTER, b4;   /* a quarter of each: the saw's, the pulse's */
        if (u1 < U_SQIN) {
            b4 = mul_hi(sq4, zone_t((uint32_t)(u1 - U_FADE) * R_SQIN));
        } else if (u1 < U_NAR) {
            fract32 t = zone_t((uint32_t)(u1 - U_SQIN) * R_NAR);
            b4 = sq4 + mul_hi(pl4 - sq4, t);
            w->width = (uint32_t)(half - mul_hi(half - wmin, t)) << 1;
        } else if (u1 < U_SOUT) {
            a4 = QUARTER - mul_hi(zone_t((uint32_t)(u1 - U_NAR) * R_SOUT), QUARTER);
            b4 = pl4;
            w->width = (uint32_t)wmin << 1;
        } else {
            fract32 t = zone_t((uint32_t)(u1 - U_SOUT) * R_WIDE);
            a4 = 0;
            b4 = pl4 + mul_hi(sq4 - pl4, t);
            w->width = (uint32_t)(wmin + mul_hi(half - wmin, t)) << 1;
        }
        if (wm) {   /* the LFO on the width, within pw_min .. 100 - pw_min % */
            fract32 v = (fract32)(w->width >> 1) + mul_hi(opz_tweak(OPZ_TWEAK_PWM_MAX) * PCT, wm);
            w->width = (uint32_t)clampi(v, wmin, OPZ_ONE - wmin) << 1;
        }
        g1t = a4 + b4;
        g2t = -b4;
        /* the pulse's peak over the saw's, (1 + |1 - 2 w|) b (its spike up or, past half, down), as much as the saw
         * is in */
        if (a4 && b4) {
            fract32 d = opz_abs_q31((fract32)(0x80000000u - w->width));
            w->xp = mul_hi(opz_shl_q31(a4, 2), mul_hi(b4, 0x40000000 + (d >> 1)) << 1);
        }
    }
    w->g1 = g1t;
    w->g2 = g2t;
}

/* Built for size: its per-block code runs once a block, the per-sample passes it calls are built for speed. */
SMALL void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env)
{
    State *s = state;
    if (OPZ_ADSR_STAGE(env) == OPZ_STAGE_IDLE) return;
    /* The pitch word and sustain's four destinations kept in memory, read where they're used: GCC kept them in
     * pointer registers across calls, data a wrong-path load could take for an address (dev/docs/engines.md rule
     * 10, shön v21 froze the OP-Z as sustain turned). */
    volatile struct {
        uint32_t pitch;
        fract32 wm, wah, tg;
    } vm;
    vm.pitch = pitch;

    /* 1. The envelope: below the decay knob's centre a pluck (decay and release alike), above it a gate (full sustain,
     *    the knob the release, the filter's envelope decaying at its rate in step 7). Squared within each half. */
    uint32_t dw = params[OPZ_P_DECAY] & 0x7fffffffu;
    int gate = dw >= HALF_W;
    fract32 df = (fract32)((gate ? dw - HALF_W : dw) << 1);
    fract32 df2 = mul_hi(df, df);
    uint32_t idx = gate ? ((uint32_t)mul_hi(df2, GATE_IDX << 16) + 0x8000u) >> 16
                        : 1u + (((uint32_t)mul_hi(df2, (PLUCK_IDX - 1) << 16) + 0x8000u) >> 16);
    /*    The attack knob: below its centre the OS's attack index 0..76 (0.9 ms .. 6.1 s, as fuse's), above it an
     *    instant attack and the drive, at (step 6). */
    uint32_t aw = params[OPZ_P_ATTACK] & 0x7fffffffu;
    fract32 at = aw >= HALF_W ? (fract32)((aw - HALF_W) << 1) : 0;
    uint32_t ai = aw >= HALF_W ? 0 : (((aw >> 15) & 0x7fffu) * 77u) >> 15;
    s_cb->updateParametersADSR(env, ai << 24, idx << 24, gate ? 0x7fffffffu : 0, idx << 24);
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
    uint32_t inc = vm.pitch;
    int32_t slope = pitchSlope;
    if (inc > 0x7fffffffu || inc + ((uint32_t)slope << 6) > 0x7fffffffu) {
        inc = inc > 0x7fffffffu ? 0x7fffffffu : inc;
        slope = 0;
    }
    inc += (uint32_t)slope << 5;
    if (inc != s->key_inc) {
        s->key = key_gain(inc);
        s->key_inc = inc;
    }
    fract32 key = s->key;
    /*    The drift, an analog oscillator's: the pitch wanders towards a random target drawn every 0.15..0.45 s, eased at
     *    1/256 a block (0.37 s), plus an offset drawn at each note, half as deep; +-`drift` cents. With it every 12 ms
     *    the jitter, a random step of +-`jitter` tenths of a cent. */
    if (!s->dn--) {
        uint32_t r = ddraw(&s->dseed);
        s->dt = (fract32)r;
        s->dn = (uint16_t)(103u + (((r >> 24) * 207u) >> 8));
    }
    s->dr += (s->dt >> 8) - (s->dr >> 8);
    if (fresh) s->doff = (fract32)ddraw(&s->dseed) >> 1;
    if (fresh || !(s->dn & 7)) {   /* every 8 blocks (0.25 cent steps at most): one exp2 a block only with vibrato */
        s->doct = mul_hi((opz_tweak(OPZ_TWEAK_DRIFT) * 3495) >> 6, opz_add_q31(s->dr, s->doff));   /* Q16 */
        /* and the jitter: a random step, +-`jitter` 0.1 cents */
        s->doct += ((int32_t)ddraw(&s->dseed) >> 20) * opz_tweak(OPZ_TWEAK_JITTER) * 2796 >> 20;
    }
    int32_t oct = s->doct;
    /*    Sustain: four zones of 64 bytes, each the LFO's depth (cubed or squared, 0 at the zone's first byte, full at
     *    its last) on one destination: the pitch (here), the cutoff (step 7), the wave (step 4), the volume (step 6). */
    uint32_t sb = (params[OPZ_P_SUSTAIN] & 0x7fffffffu) >> 23;
    int mode = (int)(sb >> 6);
    fract32 dz = (fract32)((sb & 63u) * 34087042u);   /* (byte in the zone) / 63 */
    fract32 dep = mul_hi(dz, dz);
    if (mode < 2) dep = mul_hi(dep, dz);   /* cubed for the pitch and the cutoff: finer small depths */
    fract32 lw = dep ? lfo_value(l, shape) : 0, lv = mul_hi(lw, dep);
    if (mode == 0 && lv) oct += mul_hi((opz_tweak(OPZ_TWEAK_VIB_MAX) * 3495) >> 6, lv);   /* cents -> Q16 */
    vm.wm = mode == 2 ? lv : 0;   /* sustain's third zone: the LFO on the wave */
    vm.wah = mode == 1 ? mul_hi(opz_tweak(OPZ_TWEAK_WAH_MAX) * (fract32)BYTE_W, lv) : 0;
    /* the tremolo: down from full by the depth as the LFO falls (TE's ramp smooths it), 0: none (never 0 else) */
    vm.tg = mode == 3 && dep ? OPZ_ONE - mul_hi(mul_hi(opz_tweak(OPZ_TWEAK_TREM_MAX) * PCT, dep),
                                                (OPZ_ONE >> 1) - (lw >> 1))
                             : 0;
    if (oct) {
        if (oct != s->poct || !s->pmul) {
            s->pmul = opz_exp2_q16(oct);
            s->poct = oct;
        }
        inc = opz_mul_u32_shr16_sat(inc, s->pmul);
    }

    /* 4. P1, in zones joined where both sides sound alike: the saws' gains g1 (phase phi) and g2 (psi), at a quarter,
     *    and psi's offset from phi (width, Q32). 0..24 hard sync: psi the slave, restarted at phi's wraps and r times
     *    as fast, from +`sync_max` semitones to 1 (two saws in unison); 24..48 the two detuned apart and back, up to
     *    `detune_max` cents at 36 (phi down half of it, psi up half); 48..56 the second faded out (the saw), psi's
     *    offset left free over both. Then the SH-101's mixer, a saw + b pulse (the pulse: the saw less itself a width
     *    ahead, so it falls with the saw and they add): 56..96 the square in under the saw, 96..160 its width narrowing
     *    to pw_min, 160..192 the saw out (the narrow pulse alone), 192..255 the pulse widening back to the square. The
     *    square at `square_level` % of the saw's peak (100: +4.8 dB RMS), the narrowest pulse at
     *    `pulse_level` % (its spike's peak within a voice's); the pulse added under the saw counts in the mix's make-up
     *    (xp: half its peak taken back, as the sub's and noise's). Sustain's third zone moves what the zone moves: the
     *    slave's ratio (+-`sync_mod` semitones), the detune (+-`detune_mod` cents), the width elsewhere. */
    int32_t u1 = opz_param_u16(params[OPZ_P_P1]);
    if (fresh || u1 != s->wu1 || vm.wm != s->wwm) {
        p1_wave(&s->wv, u1, vm.wm);
        s->wu1 = u1;
        s->wwm = vm.wm;
    }
    fract32 g1t = s->wv.g1, g2t = s->wv.g2, xp = s->wv.xp, dfr = s->wv.dfr;
    uint32_t width = s->wv.width, r16 = s->wv.r16;
    int sync = s->wv.sync, det = s->wv.det;
    if (sync && inc >= SYNC_OFF) {   /* from 1.4 kHz the slave's cap is the note: no sync, the two saws in unison */
        sync = 0;
        g1t = g2t = QUARTER >> 1;
    }

    /* 5. Release: the sub's zone, the noise across it */
    uint32_t z3 = (uint32_t)opz_param_u16(params[OPZ_P_RELEASE]) * 3u, zone = z3 >> 16, zf = z3 & 0xffffu;
    fract32 subg = opz_tweak(OPZ_TWEAK_SUB_LEVEL) * (PCT >> 2);
    fract32 st1 = zone == 1 ? subg : 0, st2 = zone == 2 ? subg : 0;
    fract32 nt = mul_hi((fract32)((zf * zf) >> 1), opz_tweak(OPZ_TWEAK_NOISE_MAX) * (PCT >> 2));

    /* 6. The envelope over the block, times TE's level x velocity x track x key (ramping a quarter of the way per
     *    block): the VCA's gain after the filter (x 2: the filter runs at half the mix's scale), for the last block's
     *    filter word. The resonance knob r: x = r (2 - r) `reso_max` of the feedback that self-oscillates (110: from
     *    70 % of the knob), k = 2 x. The 2-pole keeps its passband at any resonance and adds its peak to it: the level
     *    trimmed by 1 / (1 + `reso_trim` x^2), so a saw through full resonance stays near a voice's peak. */
    /*    The drive D = 2^((drive + drive_max at) / 2) (x1 .. x8 over the attack knob's upper half at `drive_max` 6, on
     *    `drive`'s x1 .. x4): its
     *    curve's knee and the diodes' over D (steps 7, 11), as the signal times D would hit them, its level kept
     *    below them, then D^m after the filter. Eased at an eighth of an octave a block (a latch's jump on a sounding
     *    note), from its value on a note's first block. */
    int32_t ldt = opz_tweak(OPZ_TWEAK_DRIVE) * 32768 + ((opz_tweak(OPZ_TWEAK_DRIVE_MAX) * (at >> 15)) >> 1);
    if (fresh) s->ld = ldt;
    else s->ld += clampi(ldt - s->ld, -8192, 8192);
    int32_t ld = s->ld;
    fract32 dm = 1 << 30, di = OPZ_ONE;   /* D's mantissa / 2, 1 / D */
    int de = 1;
    if (ld) {
        uint32_t e2 = opz_exp2_q16(-ld);
        dm = (fract32)(opz_exp2_q16(ld & 0xffff) << 14);
        de = (ld >> 16) + 1;
        di = e2 >= 65536u ? OPZ_ONE : (fract32)(e2 << 15);
    }
    fract32 al = opz_param_q31(params[OPZ_P_RESONANCE]);
    /* x / 2 */
    fract32 xr = mul_hi(opz_tweak(OPZ_TWEAK_RESO_MAX) * (PCT >> 1), al + mul_hi(al, OPZ_ONE - al));
    uint32_t fw = params[OPZ_P_FILTER];
    fract32 p2 = opz_param_bipolar(params[OPZ_P_P2]);
    fract32 span = mul_hi(opz_tweak(OPZ_TWEAK_ENV_SPAN) * (fract32)BYTE_W, mul_hi(p2, opz_abs_q31(p2)));
    span = opz_shl_q31(mul_hi(span, s->vmod), 2);   /* the push at full envelope, in words */
    Out o;
    /*    The envelope's levels over the block, then the filter word at the block's end: the knob, pushed by the
     *    filter's envelope (P2, velocity). The filter's envelope is the OS's, but in the gate: there, from the block
     *    after the attack's end, it decays at the release's rate (coef^64 a block), key down or up. A note starts
     *    from the block's end (its attack from silence) and its trim is that word's, not the last note's. */
    fract32 lend = env_steps(o.ev, OPZ_ADSR_LEVEL(env), OPZ_ADSR_COEF(env), OPZ_ADSR_STEP(env),
                             OPZ_ADSR_STAGE(env) == OPZ_STAGE_SUSTAIN);
    int atk = OPZ_ADSR_STAGE(env) == OPZ_STAGE_ATTACK;
    fract32 fl = lend;
    if (gate && !fresh && !s->fatk && !atk) {
        fract32 c = s_cb->releaseTable[idx ? idx : 1];
        for (int n = 0; n < 6; n++) c = opz_mul_q31(c, c);   /* coef^64 */
        fl = opz_mul_q31(s->fe, c);
    }
    s->fe = fl;
    s->fatk = (uint8_t)atk;
    uint32_t fend = cutoff(fw, opz_add_q31(mul_hi(span, fl), vm.wah));
    if (fresh) {
        s->fword = fend;
        for (int i = 0; i <= SUBS; i++) o.ev[i] = mul_hi(o.ev[i], OPZ_ONE);   /* a first block's levels: times 1 */
    }
    Svf v0 = { 0, 0, OPZ_ONE, 1 << 30 }, v1 = v0;
    int side0 = svf_at(s->fword, &v0);
    fract32 ex = 1 << 27;   /* x 1 / 32 at half scale */
    fract32 x2 = 0;         /* x^2 / 4 (its share kf) */
    if (side0 != 2) {       /* / (1 + trim x^2) */
        x2 = mul_hi(mul_hi(xr, xr), v0.kf);
        uint32_t den = 65536u + (uint32_t)(mul_hi(opz_tweak(OPZ_TWEAK_RESO_TRIM) * PCT, x2) >> 13);
        if ((den >> 4) > 4096u) ex = div15(4096, den >> 4) << 12;
    }
    int post = side0 != 3;  /* the low-pass or the flat zone, against the high-pass */
    if (ld) {   /* the drive's make-up, D^(m / 100), m: drive_makeup + 90 % x^2 / 4 into the low-pass and the flat zone;
                 * into the high-pass 75 % + 74 % x^2 / 4 (its passband takes the curve's harmonics, the fundamental's
                 * loss is the level's, and its edges peak: more would clip them) */
        int32_t mp = post ? opz_tweak(OPZ_TWEAK_DRIVE_MAKEUP) + ((x2 >> 16) * 90 >> 15) : 75 + ((x2 >> 16) * 74 >> 15);
        int32_t me = ((ld >> 4) * ((mp > 0 ? mp : 0) * 655)) >> 12;   /* octaves, Q16: past x8 its Q16 gain overflowed */
        ex = opz_shl_q31(mul_hi(ex, (fract32)(opz_exp2_q16(me & 0xffff) << 14)), (me >> 16) + 1);
    }
    fract32 gt = mul_hi(mul_hi(mul_hi(s->amp, opz_param_q31(params[OPZ_P_LEVEL])), key), ex);
    if (vm.tg) gt = mul_hi(gt, vm.tg);
    if (fresh || !s->started) {   /* a note's first block (TE's gains start at their target) */
        s->g = gt;
        s->started = 1;
    }
    fract32 g = s->g, dg8 = (gt - g) >> 5;   /* the gain over the block: a quarter of the way to gt */
    for (int j = 0; j <= SUBS; j++) {
        o.ev[j] = mul_hi(o.ev[j], g);
        g += dg8;
    }
    s->g += dg8 * 8;

    /* 7. The coefficients at the block's two ends (the last block's filter word and this one's), ramping across it. */
    int side1 = svf_at(fend, &v1);
    s->fword = fend;
    if (side0 == 2 && side1 != 2) {   /* from the flat zone: from the other side's open end */
        side0 = side1;
        v0 = v1;
        v0.g = side1 == 1 ? G_TOP : 0;
        v0.kf = 0;
        if (side1 == 3) s->s1 = s->s2 = 0;   /* the high-pass's open end: empty (the flat zone left a low-pass's) */
    } else if (side1 == 2 && side0 != 2) {
        side1 = side0;
        v1 = v0;
        v1.g = side0 == 1 ? G_TOP : 0;
        v1.kf = 0;
    }
    int fwd = side0 == side1 ? side0 : 0;
    /*    G at both ends, ramping across the sub-blocks, and the diodes' scales: their input 1 / (knee nf) / 256, their
     *    output k knee nf (k = 4 xr kf; the knee `knee` % of a saw's peak, at half scale: knee / 800), over D when
     *    driven. */
    if (fwd == 2) s->s1 = s->s2 = 0;   /* the flat zone: the high-pass at its open end (G 0), from empty states */
    {
        fract32 kn = opz_tweak(OPZ_TWEAK_KNEE) * (PCT >> 3);   /* the knee, half scale */
        fract32 cqd = (fract32)((0x80000000u / (uint32_t)opz_tweak(OPZ_TWEAK_KNEE)) * 25u >> 3);
        fract32 kld = opz_shl_q31(mul_hi(xr, kn), 2);
        fract32 q0 = opz_shl_q31(mul_hi(cqd, v0.ni), 1), q1 = opz_shl_q31(mul_hi(cqd, v1.ni), 1);
        fract32 l0 = mul_hi(mul_hi(kld, v0.kf), v0.nf), l1 = mul_hi(mul_hi(kld, v1.kf), v1.nf);
        if (ld) {   /* the drive: the diodes' knee over D too, as the stages' (the filter as if fed D times hotter) */
            q0 = opz_shl_q31(mul_hi(q0, dm), de);
            q1 = opz_shl_q31(mul_hi(q1, dm), de);
            l0 = mul_hi(l0, di);
            l1 = mul_hi(l1, di);
        }
        o.dg = (v1.g - v0.g) >> 3;
        o.g = v0.g + (o.dg >> 1);
        o.dcq = (q1 - q0) >> 3;
        o.cq = q0 + (o.dcq >> 1);
        o.dkl = (l1 - l0) >> 3;
        o.kl = l0 + (o.dkl >> 1);
    }
    o.dw = fwd ? 0 : side0 == 1 ? -(OPZ_ONE >> 3) : OPZ_ONE >> 3;
    o.w = (side0 == 1 ? (fwd ? 0 : -1) : INT32_MIN) + (o.dw >> 1);   /* Q31: 0 low-pass, -1 high-pass and flat */

    /* 8. After the filter: pan's balance and on the bass track the OS's make-up as the low-pass closes, x (1 + 3 b), b
     * = 4 max(0, 1/4 - f) (here over 4), fading out as the resonance rises (1 - x): a self-oscillating filter would go
     * far past a voice's peak with it. */
    fract32 bl, br;
    opz_balance(params[OPZ_P_PAN], &bl, &br);
    fract32 mk = QUARTER;
    if (s->bass) {
        int32_t bt = 0x1fffffff - (int32_t)fend;
        fract32 x = xr < (OPZ_ONE >> 1) ? xr << 1 : OPZ_ONE;
        if (bt > 0) mk += mul_hi(mul_hi(bt << 2, 0x60000000), OPZ_ONE - x);
    }
    fract32 tl = mul_hi(bl, mk), tr = mul_hi(br, mk);
    if (fresh) {
        s->gl = tl;
        s->gr = tr;
    }
    o.dl8 = (tl - s->gl) >> 3;
    o.dr8 = (tr - s->gr) >> 3;
    o.gl = s->gl + (o.dl8 >> 1);
    o.gr = s->gr + (o.dr8 >> 1);
    s->gl = tl;
    s->gr = tr;

    /* 9. A note's first block: the oscillator's states from zero (here, not in onNoteOn, which render can interrupt) */
    if (fresh) {
        s->phi = 0x80000000u;   /* the saw from 0 */
        s->cnt = 0;
        s->psi = 0x80000000u + width;
        s->s1 = s->s2 = 0;
        s->xl = 0;
        s->spend = s->spend2 = 0;
        s->drv = 0;
        s->gs1 = st1;
        s->gs2 = st2;
        s->gn = nt;
        s->fresh = 0;
    }

    /* 10. The oscillator: the gains ramp across the block (sub and noise by a bounded step), the whole mix taken down
     *     as they come in (cmp); the pulse's width too, its saw's increment kept within inc / 2 .. 2 inc so its wraps
     *     stay countable */
    Mix m;
    fract32 ns1 = slew(s->gs1, st1), ns2 = slew(s->gs2, st2), nn = slew(s->gn, nt);
    fract32 c1 = makeup(ns1 + ns2 + nn + xp);
    g1t = mul_hi(g1t, c1);
    g2t = mul_hi(g2t, c1);
    if (fresh) {   /* a note's first block: the saws' and the make-up's ramps start at their targets */
        s->cmp = c1;
        s->g1 = g1t;
        s->g2 = g2t;
    }
    fract32 c0 = s->cmp;
    m.g1 = s->g1;
    m.d1 = (g1t - s->g1) >> 6;
    m.g2 = s->g2;
    m.d2 = (g2t - s->g2) >> 6;
    m.a1 = mul_hi(s->gs1, c0);
    m.da1 = (mul_hi(ns1, c1) - m.a1) >> 6;
    m.a2 = mul_hi(s->gs2, c0);
    m.da2 = (mul_hi(ns2, c1) - m.a2) >> 6;
    uint32_t incf = inc, incp;   /* phi's increment, psi's */
    int capped = 0;
    if (sync) {
        incp = opz_mul_u32_shr16_sat(inc, r16);
        uint32_t cap = 3 * SYNC_OFF - 2 * inc;   /* its edges and phi's a few a block */
        if (cap > SYNC_TOP) cap = SYNC_TOP;
        if (incp > cap) incp = cap, capped = 1;
    } else {
        int32_t dd = (int32_t)(width - (s->psi - s->phi)) >> 6;
        dd = clampi(dd, -(int32_t)(inc >> 1), (int32_t)inc);
        uint32_t dh = 0;
        if (det) {   /* the detune: phi down half of it, psi up half, psi's offset free (any ease would lock them) */
            dh = (uint32_t)mul32a((fract32)inc, dfr);
            dd = 0;
        }
        incf = inc - dh;
        incp = inc + dh + (uint32_t)dd;
        if (incp > 0x7fffffffu) incp = 0x7fffffffu;
    }
    uint32_t phi0 = s->phi, psi0 = s->psi, cnt0 = s->cnt;
    int sub = (s->gs1 | ns1 | s->gs2 | ns2) != 0, noise = (s->gn | nn) != 0;
    s_x[0] = s->xl;
    SX[OPZ_BLOCK_FRAMES] = SX[OPZ_BLOCK_FRAMES + 1] = 0;   /* the PolyBLEP's corrections past the block */
    if (inc >= TOP_INC) {
        osc_top(s, &m, incf, incp);
    } else {
        uint32_t rec = rec15(incf), recp = rec15(incp);   /* every block: the division is cheaper than a cache */
        if (sync) {   /* psi's rate over phi's as it is (under the cap) for its restarts */
            uint32_t r16c = capped ? (incp >> 16) * (rec >> 15) : r16;
            osc_sync(s, &m, incf, incp, r16c, rec, recp);
        } else {
            osc_saws(s, &m, incf, incp);
        }
        s->cnt = saw_blep(phi0, incf, rec, -m.g1, -m.d1, &m, cnt0, sub);   /* phi's: the saw's drop, the subs' steps */
        if (!sync && (m.g2 | g2t)) saw_blep(psi0, incp, recp, -m.g2, -m.d2, 0, 0, 0);   /* the pulse's rising edge */
    }
    if (noise) osc_noise(s, (mul_hi(s->gn, c0) + mul_hi(nn, c1)) >> 1);   /* its gain at the block's middle */
    SX[0] += s->spend;
    SX[1] += s->spend2;
    s->spend = SX[OPZ_BLOCK_FRAMES];
    s->spend2 = SX[OPZ_BLOCK_FRAMES + 1];
    s->xl = SX[OPZ_BLOCK_FRAMES - 1];
    s->g1 = g1t;
    s->g2 = g2t;
    s->gs1 = ns1;
    s->gs2 = ns2;
    s->gn = nn;
    s->cmp = c1;

    /* 11. The drive's pass on the mix (its knee at half scale drive_in / 800 / D, its input scale on the mix D / knee /
     * 128 = D 6.25 / drive_in), then envelope, gains, filter, output. */
    if (ld) {
        uint32_t kin = (uint32_t)opz_tweak(OPZ_TWEAK_DRIVE_IN);
        fract32 ci = opz_shl_q31(mul_hi((fract32)((0x80000000u / kin) * 25u >> 2), dm), de);   /* s_x: x 1/2 */
        fract32 lo = mul_hi((fract32)kin * (PCT >> 3), di);
        int32_t dr = hh_pack(ci, lo);
        fract32 b = opz_tweak(OPZ_TWEAK_DRIVE_ASYM) * PCT;   /* the bias, of the knee */
        if (!s->drv) {   /* settled: the curve at rest, b - b^3 / 3 as mulhh and mulhl take it (a constant) */
            int32_t bh = b >> 16, b2 = (bh * bh * 2) >> 16, b2k = (b2 * 0x2aab * 2) >> 16;
            s->dcm = mulhl(b - b2k * bh * 2, dr);
        }
        s->drv = 1;
        if (fwd == 3) drive_hp(dr, b >> 6);
        else drive_lp(s, dr, b >> 6);
    } else {
        s->drv = 0;
        clean_shift();
    }
    voice_block(out, s, &o);
    if (fwd == 2) s->s1 = s->s2 = s_x[OPZ_BLOCK_FRAMES - 1];   /* the flat zone's: an open low-pass's, its input */
    OPZ_ADSR_LEVEL(env) = lend;
    /* After the passes' loops into s_x (a static: the slot, external memory) and before returning to the OS: CSYNC. A
     * BF707 core can hang when an interrupt returns into a hardware loop storing to external memory, a CSYNC after it
     * cures that, a NOP doesn't (dev/docs/engines.md rule 12). The same bits. */
#if defined(__bfin__)
    __asm__ volatile("CSYNC;" ::: "memory");
#endif
}

OPZ_EXPORTS_INSTRUMENT();
