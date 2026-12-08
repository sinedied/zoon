/*
 * opz_engine.h — the OP-Z engine ABI (OS 1.2.x) for zoon engines.
 *
 * An engine is a freestanding C module linked into a fixed memory slot. The OS looks up five functions by name in
 * the export table at the slot base and calls them from its audio path: 44.1 kHz, 64-frame blocks of interleaved
 * stereo Q31. The same header compiles for the Blackfin (bfin-elf-gcc, __bfin__) and for the host simulator
 * (dev/sim): its fixed-point helpers give the same bits on both. The ABI in prose: dev/docs/engines.md.
 *
 * GPL-3.0-or-later licence. Our own description of the interface; no teenage engineering code.
 */
#ifndef OPZ_ENGINE_H
#define OPZ_ENGINE_H

#include <stdint.h>

#if defined(__bfin__) && defined(OPZ_DIAG_OS)
/* A diagnostic build of an engine whose slot is full: everything at -Os, to make room for a wrapper below. */
#pragma GCC optimize("Os")
#endif

#ifdef __cplusplus
extern "C" {
#endif

typedef int32_t fract32; /* Q31: 0x7fffffff = +1.0 */
typedef int16_t fract16; /* Q15 */

#define OPZ_SAMPLE_RATE  44100
#define OPZ_BLOCK_FRAMES 64      /* frames per render call; buffers hold 128 values (L, R, L, R, ...) */
#define OPZ_NUM_PARAMS   18
#define OPZ_CPU_HZ       400000000

/* A typical voice's peak: -12 dBFS (calibrated on hardware against TE's saw). With TE's gains (opz_voice_gains in
 * opz_dsp.h: level x velocity x track x key) a full-scale oscillator peaks at -8 dBFS at most (level 255, velocity
 * 127, bass or arp, up to C4), about -12 to -14 dBFS for a lead at level 200. */
#define OPZ_VOICE_PEAK 0x20000000

/* State areas the OS gives an engine. Bytes past them belong to the OS (portamento, FX pitch bend, plug id). */
#define OPZ_VOICE_STATE_BYTES 280 /* per voice (instruments) */
#define OPZ_FX_STATE_BYTES    200 /* per FX track (effects) */

/* Large buffer pools for an effect's memRequest, per FX track. Instruments get none. */
#define OPZ_FX1_POOL_BYTES    0x200000u
#define OPZ_FX2_POOL_BYTES    0x040000u
#define OPZ_TAPE_POOL_BYTES   0x200000u
#define OPZ_MASTER_POOL_BYTES 0x004000u

/* On drum tracks render's pitch is this fixed unity rate (scaled by the global tuning), not a note frequency. */
#define OPZ_DRUM_UNITY_PITCH 1024u
/* The 24 keys of a drum track send MIDI 53..76; each octave press adds or removes 24. */
#define OPZ_DRUM_FIRST_KEY 53

/* Indices into params[] (onNoteOn, render, renderFX). The engine reads P1 and P2 every block, hands attack..release to
 * updateParametersADSR every block and applies LEVEL and PAN itself (the OS never does); filter/resonance are the OS's
 * track filter (unless plug flag 0x04); sends, portamento, LFO and note style are the OS's (never read them).
 * dev/docs/host.md "The engine contract". */
enum {
    OPZ_P_P1 = 0, OPZ_P_P2, OPZ_P_ATTACK, OPZ_P_DECAY, OPZ_P_SUSTAIN, OPZ_P_RELEASE, OPZ_P_FX1_SEND,
    OPZ_P_FX2_SEND, OPZ_P_FILTER, OPZ_P_RESONANCE, OPZ_P_PAN, OPZ_P_LEVEL, OPZ_P_PORTAMENTO, OPZ_P_LFO_DEPTH,
    OPZ_P_LFO_SPEED, OPZ_P_LFO_TARGET, OPZ_P_LFO_SHAPE, OPZ_P_NOTE_STYLE
};

/* Tracks (init's track argument; bit n of a plug's trackmask). */
enum {
    OPZ_TRACK_KICK = 0, OPZ_TRACK_SNARE, OPZ_TRACK_PERC, OPZ_TRACK_SAMPLE, OPZ_TRACK_BASS, OPZ_TRACK_LEAD,
    OPZ_TRACK_ARP, OPZ_TRACK_CHORD, OPZ_TRACK_FX1, OPZ_TRACK_FX2, OPZ_TRACK_TAPE, OPZ_TRACK_MASTER
};

/* ---- the host's envelope ------------------------------------------------------------------------------------- */

/* Owned by the host, stepped by the engine (opz_env.h). Layout: +0 attack step, +4 level (Q31), +8 coefficient,
 * +12 step, +16 stage, +20 gate (key held), +21 release request (consumed by updateParametersADSR). The host frees
 * the voice when stage is 0 after render. */
typedef struct ADSR ADSR;
#define OPZ_ADSR_LEVEL(env) (*(volatile fract32 *)((uint8_t *)(env) + 4))
#define OPZ_ADSR_COEF(env)  (*(volatile int32_t *)((uint8_t *)(env) + 8))
#define OPZ_ADSR_STEP(env)  (*(volatile int32_t *)((uint8_t *)(env) + 12))
#define OPZ_ADSR_STAGE(env) (*(volatile int32_t *)((uint8_t *)(env) + 16))
/* Read only: 1 while the key is held (the OS clears it at note-off, steal, kill and free). */
#define OPZ_ADSR_GATE(env)  (*(volatile const uint8_t *)((const uint8_t *)(env) + 20))
enum {
    OPZ_STAGE_IDLE = 0, OPZ_STAGE_ATTACK, OPZ_STAGE_DECAY, OPZ_STAGE_SUSTAIN, OPZ_STAGE_RELEASE, OPZ_STAGE_FADE,
    OPZ_STAGE_FADE2, OPZ_STAGE_HOLD /* drums */
};

typedef struct IIRFilter IIRFilter;

/* ---- the callback table passed to initModule (13 pointer-sized entries) --------------------------------------- */

typedef struct ModuleCallbackInterface {
    void (*sequencerSetValue)(int key, int value);                                    /* +0x00 */
    int (*sequencerGetValue)(int key);                                                /* +0x04 */
    const fract32 *k_lp_table;        /* +0x08 129 x Q31 one-pole coefficients, 10 Hz * 2000^(i/128) */
    const fract32 *g_sine;            /* +0x0C 8,193 x Q31 sine cycle, peak 0x7FFF0000, index phase >> 19 */
    const int16_t *g_sineTable;       /* +0x10 256 x int16 sine cycle, index phase >> 24 */
    const fract32 *const *rFilterCoeffs; /* +0x14 5 pointers (b0, b1/2, b2, a1/2, a2) to [9][65] Q31 biquads */
    const fract32 *releaseTable;      /* +0x18 128 x Q31 per-sample decay multipliers */
    /* Once per block with params[2..5]: moves the envelope between stages and sets its coefficient and step. */
    void (*updateParametersADSR)(ADSR *env, uint32_t a, uint32_t d, uint32_t s, uint32_t r);   /* +0x1C */
    /* Drum envelope, once per block: positions in frames along the sound (opz_env.h). */
    void (*updateParametersAHD)(ADSR *env, uint32_t pos, uint32_t attack_end, uint32_t hold_end,
                                uint32_t decay_end, fract32 coef, fract32 shape);              /* +0x20 */
    /* Sample access (device only): the plug's pack id (init's arg2) and a note -> OpzSampleSlice or NULL. */
    const void *(*getSample)(int packId, uint8_t note);                                        /* +0x24 */
    int (*getPresetData)(int a, int b, void *out);                                             /* +0x28 */
    void (*IIRFilter_updateCoefficientsPeak)(IIRFilter *f, uint16_t freq, uint8_t gain);       /* +0x2C */
    void (*IIRFilter_filter)(IIRFilter *f, fract16 *buf, uint8_t n);                           /* +0x30 */
} ModuleCallbackInterface;

#define OPZ_SINE_LEN    8192 /* g_sine has OPZ_SINE_LEN + 1 entries (guard point) */
#define OPZ_SINE_PEAK   0x7FFF0000
#define OPZ_SINE16_LEN  256
#define OPZ_KLP_LEN     129
#define OPZ_RF_ROWS     9
#define OPZ_RF_COLS     65
#define OPZ_RELEASE_LEN 128

/* What getSample returns: one key of a loaded drum pack or the one slice of a synth sample (32 bytes). */
typedef struct OpzSampleSlice {
    const int16_t *data;   /* first frame: 16-bit mono, 44.1 kHz */
    uint32_t frames;       /* length in frames */
    uint32_t knobs;        /* volume in bits 0-15 (8192 = 1.0), play mode and reverse in the high bytes */
    uint32_t rate;         /* speed, OPZ_SLICE_RATE_UNITY = original */
    uint32_t loopStart;    /* synth samples: loop points in frames */
    uint32_t loopEnd;
    int32_t pitch;
    uint8_t editable;
    uint8_t pad[3];
} OpzSampleSlice;
#define OPZ_SLICE_RATE_UNITY (1u << 27)

/* Sequencer keys: key = (index << 16) | id. Get: 2 FX timing of track index (0..23), 3 has-FX-timing flag,
 * 4 tempo (whole BPM 40..200), 5 playing, 6 global step, 7 tick in the step (0..23, 96 per beat).
 * Set: 0 tape freeze byte (TE's tape writes !playing every block), 1 tape ducker (Q31: the tape-marked tracks' dry
 * and sends x (1 - v) from the next block on; reset only at boot, so a tape engine writes it every block), 2 FX
 * timing of track index (saved with the current pattern), 3 has-FX-timing flag. Unknown ids get -1.
 * dev/docs/host.md "Tape track". */
#define OPZ_SEQ_KEY(id, index) ((int)(((uint32_t)(index) << 16) | (uint32_t)(id)))
enum { OPZ_SEQ_FX_TIMING = 2, OPZ_SEQ_HAS_FX_TIMING = 3, OPZ_SEQ_TEMPO = 4, OPZ_SEQ_PLAYING = 5, OPZ_SEQ_STEP = 6,
       OPZ_SEQ_TICK = 7, OPZ_SEQ_TAPE_DUCKER = 1, OPZ_SEQ_TAPE_FREEZE = 0 };

/* Selecting a plug on an FX or the tape track calls init, then onNoteOn with this note: not a key, ignore it. */
#define OPZ_NOTE_PLUG_SWITCH 0xff

/* ---- the five entry points ----------------------------------------------------------------------------------- */

/* Once when the OS loads the engine at boot. Keep cb; write the large-buffer size an effect needs to *memRequest
 * (instruments: 0); return non-zero ("Failed to initialize module" otherwise). */
uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest);

/* When a voice (instruments: on its first note with this plug) or an FX track switches to the plug. Clear the state
 * here: it holds the previous plug's bytes. Instruments: arg2 = the plug's sample-pack id; mem = a per-voice 8 KB
 * buffer by the OS's code, not yet tested on a device (dev/docs/open-questions.md Q-Z4): don't rely on it. Effects:
 * track is 8 FX1, 9 FX2, 10 tape, 11 master; mem = the buffer (memRequest, capped by the track's pool, not cleared).
 * The OS masks interrupts around an effect's init: keep it short. scratch: a host buffer, don't keep data in it. */
void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch);

/* A note starts. render may run before this returns (the OS starts the voice first): leave every intermediate state
 * safe to render. With the legato note style new notes never come here: read pitch in render every block.
 * Effects: params may be NULL (a held note re-sent with velocity 0). */
void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params);

/* A note ends. May be called again on a released voice, from the audio interrupt (CPU overload): keep it idempotent. */
void onNoteOff(int note, void *state);

/* Instruments, once per sounding voice per block. ADD into out (64 interleaved stereo frames, shared by every voice
 * of the track) with saturation, never overwrite. pitch: Q32 phase increment per sample at 44.1 kHz (drum tracks:
 * OPZ_DRUM_UNITY_PITCH); add pitchSlope every sample to glide. params: 18 smoothed Q31 words, any value
 * 0..0x7fffffff: read P1/P2 and apply level and pan (opz_voice_gains) every block. env: call
 * cb->updateParametersADSR once, step the level per sample, the voice ends at stage 0. */
void render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env);

/* Effects, once per FX track per block. in: 64 interleaved stereo frames (read-only). out: write all 128 values,
 * the wet signal only (the OS adds the dry by the FX track's byte 12): level (params[11]) x gain, pan (params[10]) as
 * the left/right balance (opz_balance). On master out is NULL: process in place into in, keeping the mix. gain: the
 * FX track's mixer gain and mute (Q31). */
void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain);

/* ---- export table (placed at the slot base by dev/sdk/ld/engine.ld.in) --------------------------------------- */

#define OPZ_EXPORT_MAGIC0 0xfeed0ad1u
#define OPZ_EXPORT_MAGIC1 0xad1facefu

typedef struct OpzExport {
    const char *name;
    const void *target;
} OpzExport;

typedef struct OpzExportTable {
    uint32_t magic0, magic1;
    OpzExport entries[5];
    OpzExport end; /* {0, 0} */
} OpzExportTable;

/* The last line of every engine: OPZ_EXPORTS_INSTRUMENT(); or OPZ_EXPORTS_FX();. Expands to nothing on the host. */
#if defined(__bfin__)
#define OPZ_EXPORT_TABLE_(INIT, NAME, FN)                                                                        \
    __attribute__((section(".opz_exports"), used)) const OpzExportTable opz_exports = {                        \
        OPZ_EXPORT_MAGIC0, OPZ_EXPORT_MAGIC1,                                                                    \
        { { "initModule", (const void *)initModule }, { "init", (const void *)INIT },                            \
          { "onNoteOn", (const void *)onNoteOn }, { "onNoteOff", (const void *)onNoteOff },                      \
          { NAME, (const void *)FN } },                                                                          \
        { 0, 0 } }
#else
#define OPZ_EXPORT_TABLE_(INIT, NAME, FN) typedef int opz_exports_unused_
#endif
#define OPZ_EXPORTS_INSTRUMENT() OPZ_EXPORT_TABLE_(init, "render", OPZ_INSTRUMENT_RENDER_)
#define OPZ_EXPORTS_FX()         OPZ_EXPORT_TABLE_(OPZ_FX_INIT_, "renderFX", OPZ_FX_RENDER_)

/* ---- fixed-point helpers: one to six Blackfin instructions each, the same bits on the host ------------------- */

/* The word the OS delivers for a parameter byte b (knobs, presets, MIDI). */
static inline uint32_t opz_param_from_byte(uint8_t b) { return (uint32_t)b * 0x808080u + (b >> 1); }

/* Saturate a 64-bit value to Q31. 10+ instructions with branches on the Blackfin: not per sample. */
static inline fract32 opz_sat32(int64_t x) { return x > INT32_MAX ? INT32_MAX : x < INT32_MIN ? INT32_MIN : (fract32)x; }

#if defined(__bfin__)
/* floor(a * b / 2^31), saturated (only -1 * -1 overflows). */
static inline fract32 opz_mul_q31(fract32 a, fract32 b) { return __builtin_bfin_mult_fr1x32x32(a, b); }
static inline fract32 opz_add_q31(fract32 a, fract32 b) { return __builtin_bfin_add_fr1x32(a, b); }
static inline fract32 opz_sub_q31(fract32 a, fract32 b) { return __builtin_bfin_sub_fr1x32(a, b); }
/* x * 2^n saturated, 0 <= n <= 31 */
static inline fract32 opz_shl_q31(fract32 x, int n) { return __builtin_bfin_shl_fr1x32(x, n); }
/* Redundant sign bits (x > 0: leading zeros - 1). */
static inline int opz_norm32(int32_t x) { return __builtin_bfin_norm_fr1x32(x); }
static inline fract32 opz_abs_q31(fract32 x) { return __builtin_bfin_abs_fr1x32(x); }
#else
static inline fract32 opz_mul_q31(fract32 a, fract32 b) { return opz_sat32(((int64_t)a * b) >> 31); }
static inline fract32 opz_add_q31(fract32 a, fract32 b) { return opz_sat32((int64_t)a + b); }
static inline fract32 opz_sub_q31(fract32 a, fract32 b) { return opz_sat32((int64_t)a - b); }
static inline fract32 opz_shl_q31(fract32 x, int n) { return opz_sat32((int64_t)x * ((int64_t)1 << n)); }
static inline int opz_norm32(int32_t x)
{
    if (x == 0 || x == -1) return 31;
    return __builtin_clz((uint32_t)(x < 0 ? ~x : x)) - 1;
}
static inline fract32 opz_abs_q31(fract32 x) { return x < 0 ? (x == INT32_MIN ? INT32_MAX : -x) : x; }
#endif

/* Low 16 bits of a times low 16 bits of b, unsigned: one instruction. */
static inline uint32_t opz_mul_u16(uint32_t a, uint32_t b) { return (uint32_t)(uint16_t)a * (uint16_t)b; }

/* Clear a state area. volatile keeps the compiler from turning the loop into a memset call (there is no libc). */
static inline void opz_clear(void *p, uint32_t bytes)
{
    volatile uint8_t *b = (volatile uint8_t *)p;
    for (uint32_t i = 0; i < bytes; i++) b[i] = 0;
}

#ifdef __cplusplus
}
#endif

/* ---- diagnostic builds (opz build --define NAME[=V]; dev/sdk/README.md § Diagnostic builds) --------------------- */

#if defined(__bfin__) && defined(OPZ_DIAG_BYPASS)
/* The plug is there and does nothing: init and renderFX return at once (out silent; on master the mix untouched). */
static void opz_diag_init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)state; (void)track; (void)arg2; (void)mem; (void)scratch;
}

static void opz_diag_render(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out,
                            fract32 gain)
{
    (void)params; (void)pitchBend; (void)state; (void)in; (void)gain;
    if (out)
        for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) out[i] = 0;
}
#define OPZ_FX_INIT_   opz_diag_init
#define OPZ_FX_RENDER_ opz_diag_render
#elif defined(__bfin__) && (defined(OPZ_DIAG_TRIP) || defined(OPZ_DIAG_STACK))
/* The engine as built, watched; the first call that trips sets the beeps, a group every 5.4 s until the OP-Z restarts:
 * an effect stops (as at P1 0: the mix passes) and beeps while its plug is selected; an instrument plays on, its
 * voices adding the beeps while they sound.
 * - OPZ_DIAG_TRIP=N: each render or renderFX timed; over N cycles per sample: low beeps, one per 100 cycles per sample.
 * - OPZ_DIAG_STACK=N: the bottom N bytes of the OS's interrupt stack painted before each call and read back after it
 *   (nested interrupts during the call included); a word of them used, or the call starting within them: high
 *   beeps, one per 256 bytes left, at least one. */
#define OPZ_DIAG_ISR_STACK_ 0x11800000u /* the bottom of the OS's interrupt stack (top 0x11801ff8, L1 data) */

static uint32_t opz_diag_trip_;

/* Before the call: paints the stack's bottom and returns its end, or trips (*trip) when the call starts within it. */
static inline __attribute__((always_inline)) uint32_t *opz_diag_begin_(uint32_t *trip)
{
#if defined(OPZ_DIAG_STACK)
    uint32_t sp, *p = (uint32_t *)OPZ_DIAG_ISR_STACK_, *end = p + (OPZ_DIAG_STACK) / 4;
    __asm__ volatile("%0 = SP;" : "=d"(sp));
    sp -= OPZ_DIAG_ISR_STACK_;
    if (sp < (OPZ_DIAG_STACK) + 64u) *trip = 32u + (sp >> 8) + 1u; /* starting within them: nothing painted */
    if (*trip || sp > 0x2000u) end = p;                            /* or not on the interrupt stack: no watch */
    while (p < end) *(volatile uint32_t *)p++ = 0x51ac5eedu;
    return end;
#else
    (void)trip;
    return 0;
#endif
}

/* The cycle counter before the call (OPZ_DIAG_TRIP). */
static inline __attribute__((always_inline)) uint32_t opz_diag_t0_(void)
{
    uint32_t t0 = 0;
#if defined(OPZ_DIAG_TRIP)
    __asm__ volatile("%0 = CYCLES;" : "=d"(t0));
#endif
    return t0;
}

/* After the call (t0: the cycle counter before it): the trip, 0 for none. */
static inline __attribute__((always_inline)) uint32_t opz_diag_end_(uint32_t *end, uint32_t t0)
{
    uint32_t trip = 0;
#if defined(OPZ_DIAG_TRIP)
    uint32_t c;
    __asm__ volatile("%0 = CYCLES;" : "=d"(c));
    c = (c - t0) >> 6;
    if (c > (OPZ_DIAG_TRIP)) trip = (c = c * 41u >> 12) > 15u ? 15u : c ? c : 1u; /* hundreds, 1 to 15 */
#else
    (void)t0;
#endif
#if defined(OPZ_DIAG_STACK)
    uint32_t *p = (uint32_t *)OPZ_DIAG_ISR_STACK_;
    while (p < end && *(volatile uint32_t *)p == 0x51ac5eedu) p++;
    if (!trip && p < end) trip = 32u + (((uint32_t)p - OPZ_DIAG_ISR_STACK_) >> 8) + 1u;
#else
    (void)end;
#endif
    return trip;
}

/* The beeps, timed by the cycle counter (400 MHz): a group of up to 15 of 0.17 s, 0.34 s apart, every 5.4 s; low
 * (689 Hz) for a trip, high (2.8 kHz) for the stack. 0 between beeps, else +-a for sample pair i. */
static inline __attribute__((always_inline)) fract32 opz_diag_beep_(uint32_t trip, fract32 a)
{
    uint32_t c;
    __asm__ volatile("%0 = CYCLES;" : "=d"(c));
    return (c >> 27 & 15u) < (trip & 31u) && !(c & 1u << 26) ? a : 0;
}
#define OPZ_DIAG_SQUARE_(trip, i, a) (((i) >> 1) & ((trip) & 32u ? 8u : 32u) ? (a) : -(a))

__attribute__((noinline, optimize("Os"), unused)) static void opz_diag_render(const uint32_t *params,
                                                                              fract32 pitchBend, void *state,
                                                                              const fract32 *in, fract32 *out,
                                                                              fract32 gain)
{
    uint32_t trip = opz_diag_trip_, t0;
    if (!trip) {
        uint32_t *end = opz_diag_begin_(&trip);
        if (!trip) {
            t0 = opz_diag_t0_();
            renderFX(params, pitchBend, state, in, out, gain);
            trip = opz_diag_end_(end, t0);
        }
        if (!trip) return;
        opz_diag_trip_ = trip;
    }
    /* Tripped: the effect is off (on master the mix passes); a beep replaces the mix (master) or is the return (FX1,
     * FX2, tape: silent between). */
    fract32 a = opz_diag_beep_(trip, 0x0c000000), *x = out ? out : (fract32 *)in;
    if (a || out)
        for (uint32_t i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) x[i] = OPZ_DIAG_SQUARE_(trip, i, a);
}

__attribute__((noinline, optimize("Os"), unused)) static void opz_diag_irender(fract32 *out, uint32_t pitch,
                                                                               int32_t pitchSlope, void *state,
                                                                               const uint32_t *params, ADSR *env)
{
    uint32_t trip = opz_diag_trip_, t0;
    if (trip) {
        render(out, pitch, pitchSlope, state, params, env);
    } else {
        uint32_t *end = opz_diag_begin_(&trip);
        t0 = opz_diag_t0_();
        render(out, pitch, pitchSlope, state, params, env);
        if (!trip) trip = opz_diag_end_(end, t0);
        if (!trip) return;
        opz_diag_trip_ = trip;
    }
    /* Tripped: the voice plays on and adds the beeps (each voice sounding adds its own: -30 dBFS a voice). */
    fract32 a = opz_diag_beep_(trip, 0x04000000);
    if (a)
        for (uint32_t i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) out[i] = opz_add_q31(out[i], OPZ_DIAG_SQUARE_(trip, i, a));
}
#define OPZ_INSTRUMENT_RENDER_ opz_diag_irender
#define OPZ_FX_INIT_   init
#define OPZ_FX_RENDER_ opz_diag_render
#else
#define OPZ_FX_INIT_   init
#define OPZ_FX_RENDER_ renderFX
#endif
#ifndef OPZ_INSTRUMENT_RENDER_
#define OPZ_INSTRUMENT_RENDER_ render
#endif

#endif /* OPZ_ENGINE_H */
