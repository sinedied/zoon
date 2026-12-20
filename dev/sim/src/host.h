/*
 * host.h — opzsim, zoon's model of the OP-Z engine host (dev/sim/README.md).
 *
 * Our own model of how the OS calls an engine: 44.1 kHz, 64-frame blocks, 18 parameter words smoothed per block,
 * voices per instrument track adding into one interleaved stereo buffer, effects on separate in/out buffers (master in
 * place, out = NULL), the host envelopes, the sequencer keys and the shared tables. No teenage engineering code.
 */
#ifndef OPZSIM_HOST_H
#define OPZSIM_HOST_H

#include <stddef.h>
#include <stdint.h>

#include "opz_engine.h"

#define SIM_TRACKS        12
#define SIM_INSTR_TRACKS  8
#define SIM_MAX_VOICES    6
#define SIM_GUARD_BYTES   256
#define SIM_SCRATCH_BYTES 4096
#define SIM_FULL          0x7fffffff
#define SIM_BLOCK_VALUES  (2 * OPZ_BLOCK_FRAMES)

/* ---- report (every check ends up here) ------------------------------------------------------------------------ */

void sim_error(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
void sim_warning(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
void sim_info(const char *tag, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
extern int g_errors, g_warnings, g_verbose;
/* The engine entry point running now, for the crash report (opzsim.c installs the signal handlers). */
extern const char *volatile g_call;
extern volatile int g_call_master;
/* 1 while an instrument's onNoteOn runs: it may call getSample, no other callback (callbacks.c reports it). */
extern volatile int g_call_note_on;

/* ---- callbacks.c: the callback table, envelopes, sequencer, tables, samples ----------------------------------- */

typedef struct SimEnv {      /* the host's ADSR record as engines see it (opz_engine.h offsets) */
    int32_t attack_step;     /* +0 */
    int32_t level;           /* +4 */
    int32_t coef;            /* +8 */
    int32_t step;            /* +12 */
    int32_t stage;           /* +16 */
    uint8_t gate;            /* +20: key held */
    uint8_t release;         /* +21: note-off request, consumed by updateParametersADSR */
    uint8_t pad[2];
} SimEnv;

#define SIM_SAMPLE_PACK_ID 0x0a5a1e01u /* the pack id of `sample builtin` and `sample file` */
#define SIM_SAMPLE_MAX_FRAMES 264591   /* an OP-Z synth sample's longest: 6 s (SYNTH_MAX_FRAMES in @zoon/core) */

/* Scenario.sample: where the instrument tracks' pack comes from. */
#define SIM_SAMPLE_NONE    0
#define SIM_SAMPLE_BUILTIN 1           /* `sample builtin` */
#define SIM_SAMPLE_FILE    2           /* `sample file PATH [FROM TO]` */
#define SIM_SAMPLE_SET     3           /* already in the store (the lab's ws_sample_data) */

typedef struct SimSeq {
    double bpm;
    int playing, step, tick;
    int64_t origin, ticks;
    int fx_timing[SIM_TRACKS], fx_flag[SIM_TRACKS], ducker;
    int swing;               /* the project's swing byte (127: none) */
    int override_set[16], override_value[16];
} SimSeq;

extern SimSeq g_seq;
extern int g_sample_loaded;
extern int g_env_calls;      /* updateParametersADSR/AHD calls, for the contract check */

void sim_callbacks_init(ModuleCallbackInterface *cb);
/* The pack's sample: the store (SIM_SAMPLE_MAX_FRAMES frames of 16-bit mono at 44.1 kHz) with its length set to
 * `frames` (clamped), its length, and the builtin sine written into it. */
int16_t *sim_sample_store(int frames);
int sim_sample_frames(void);
void sim_sample_builtin(void);
void sim_env_note_on(SimEnv *e);
void sim_env_note_off(SimEnv *e);
void sim_env_fade(SimEnv *e);
void sim_env_free(SimEnv *e);
const fract32 *sim_sine_table(void);           /* g_sine */
const fract32 *sim_klp_table(void);            /* k_lp_table */
const fract32 *const *sim_rf_tables(void);     /* rFilterCoeffs */
void sim_seq_transport(int play, int64_t t);
void sim_seq_clock(int64_t t);
double sim_sin(double x);   /* libm-free, deterministic across machines */
double sim_exp2(double x);

/* ---- scenario.c ---------------------------------------------------------------------------------------------- */

enum { EV_NOTE_ON, EV_NOTE_OFF, EV_PARAM, EV_BEND, EV_TRANSPORT };
enum { SIM_ALLOW_P1 = 1, SIM_ALLOW_P2 = 2, SIM_ALLOW_LEVEL = 4, SIM_ALLOW_PAN = 8, SIM_ALLOW_PITCH = 16,
       SIM_ALLOW_VELOCITY = 32, SIM_ALLOW_FILTER = 64, SIM_ALLOW_HOST = 128, SIM_ALLOW_ENV = 256 };
enum { IN_SILENCE, IN_SINE, IN_SAW, IN_NOISE, IN_SWEEP, IN_IMPULSE, IN_EXTERNAL };
enum { EXP_SOUND, EXP_SILENCE, EXP_IDLE, EXP_BUSY, EXP_UNCHANGED, EXP_PEAK_BELOW, EXP_VOICE_PEAK_BELOW, EXP_NOTE,
       EXP_NOTES, EXP_DUCKER };

typedef struct SimEvent {
    int64_t time;   /* frame */
    int order;      /* at the same frame: note-offs (0) before note-ons (1) */
    int seq;        /* file order */
    int type, track, note, velocity, id, index, value;
    int live;       /* a live key (the OS's voice layer 1), not a sequencer step: a legato note-off goes back to it */
} SimEvent;

typedef struct SimSweep {
    int track, index, from, to;
    int64_t start, end;
} SimSweep;

typedef struct SimExpect {
    int type, line, track, note, count;
    int64_t from, to;
    double value, value2;
} SimExpect;

typedef struct Scenario {
    char path[1024];
    double tempo, steps, tail, step_frames;
    int64_t frames;
    uint8_t params[SIM_TRACKS][OPZ_NUM_PARAMS]; /* bytes at the start, loaded unsmoothed */
    uint8_t used[SIM_TRACKS];
    uint8_t preset[SIM_TRACKS];      /* a `preset` line set the track's bytes */
    uint32_t param_set[SIM_TRACKS];  /* bytes a step-0 `param` line set (a bit per index) */
    int fx_track;                               /* the effect's track when the engine is an effect */
    int sample;                                 /* the instrument tracks' pack (SIM_SAMPLE_*) */
    char sample_path[1024];                     /* `sample file`: the file, resolved from the scenario's folder */
    double sample_from, sample_to;              /* `sample file`: its part in seconds, to 0 = the end */
    fract32 gain;
    int chain;                                  /* `chain on`: the OS's chain after the engines */
    int plug_flags;                             /* `flags N` (else --flags) */
    int mixer[4];                               /* `mixer drum|synth|punch|master BYTE`, -1 = default */
    int fx_model[2];                            /* `fx1 NAME`, `fx2 NAME` (SIM_FX_*), -1 = default */
    char source[256];                           /* `source DIR`: a synth engine playing into the effect under test */
    int note_length[SIM_TRACKS];                /* `note_length BYTE` per track, -1 = default (64) */
    int tape_mask;                              /* `tape TRACK...`: tracks marked for tape (bit n = track n) */
    int swing;                                  /* `swing BYTE`: the project's swing (127 = none) */
    int allow;                                  /* `allow ...`: contract checks to skip (SIM_ALLOW_*) */
    int input;
    double in_f0, in_f1, in_amp;
    SimEvent *events;
    int nevents, cap_events;
    SimSweep *sweeps;
    int nsweeps, cap_sweeps;
    SimExpect *expects;
    int nexpects, cap_expects;
} Scenario;

void scenario_defaults(Scenario *sc, int default_track);
int scenario_load(Scenario *sc, const char *path, int default_track);
/* 64 hex digits into a genome's 32 bytes: 0, or -1 if they are not. */
int genome_parse(const char *hex, uint8_t out[32]);
/* A scenario's `genome HEX` line (read before the engine loads, as initModule uses it): 1 found, 0 none, -1 bad. */
int scenario_genome(const char *path, uint8_t out[32]);
const char *track_name(int track);
int track_from_name(const char *s);

/* ---- engine.c ------------------------------------------------------------------------------------------------ */

typedef struct Engine {
    char name[256];
    int is_fx;
    uint32_t (*initModule)(uint32_t, const ModuleCallbackInterface *, uint32_t *);
    void (*init)(void *, uint32_t, uint32_t, void *, void *);
    void (*onNoteOn)(int, uint8_t, void *, const uint32_t *);
    void (*onNoteOff)(int, void *);
    void (*render)(fract32 *, uint32_t, int32_t, void *, const uint32_t *, ADSR *);
    void (*renderFX)(const uint32_t *, fract32, void *, const fract32 *, fract32 *, fract32);
    uint32_t mem_request;
    /* Its genome block (dev/sdk/include/opz_genome.h, 40 bytes), NULL if it has none. */
    volatile uint8_t *genome;
} Engine;

/* A genome (32 bytes) engine_load writes into the engine's genome block before its initModule (an error if it has
 * none): opzsim's --genome or a scenario's `genome` line, websim's ws_genome. NULL: the engine keeps its own (its
 * reference). Set for the engine under test only: cleared before a source or FX engine loads. */
extern const uint8_t *g_genome;

/* Resolve the exports (dlopen, or the linked-in symbols in the wasm build) and call initModule. 0 ok. */
int engine_load(Engine *e, const char *path, const ModuleCallbackInterface *cb);
/* In the wasm build: is the engine ("engine"), the source ("source") or an FX1/FX2 effect ("fx1", "fx2") linked in?
 * (Natively: 1.) */
int engine_linked(const char *path);

/* ---- lfo.c: the track LFO ------------------------------------------------------------------------------------ */

typedef struct SimLfo {
    uint32_t phase, msb;
    fract32 sh;              /* sample-and-hold value */
    uint8_t pan_flip, started;
} SimLfo;

/* out[0..17] = in with the LFO's destination rewritten, out[18] = the pitch word (0x3fffffff = no vibrato). */
void sim_lfo_render(SimLfo *l, const uint32_t *in, uint32_t *out);
void sim_lfo_note(SimLfo *l, const uint32_t *in, uint32_t *out);   /* at a voice start */
void sim_lfo_play(SimLfo *l, const uint32_t *in);                  /* at play start */
void sim_lfo_init(SimLfo *l);                                       /* as at boot */
void sim_lfo_seed(void);                                            /* the random generator as at boot */

/* ---- arp.c: the arp track's arpeggiator ----------------------------------------------------------------------- */

#define SIM_ARP_HELD    50          /* held input notes (the OS's table holds 50 notes) */
#define SIM_ARP_PLAYING 64          /* notes it plays at once */
#define SIM_ARP_ID_BASE 0x40000000  /* ids of the notes it plays */

typedef struct SimArpNote {
    uint8_t note, vel;
    int id;
} SimArpNote;

typedef struct SimArp {
    uint32_t style_step, pos, ties, clock, rng;
    int need_sync, empty_ticks, next_id;
    int nheld;
    SimArpNote held[SIM_ARP_HELD];   /* in note-on order */
    int nplaying;
    struct { int note, id, left; } playing[SIM_ARP_PLAYING];   /* left: ticks to its note-off */
} SimArp;

typedef struct SimArpIo {
    void (*note_on)(void *ctx, int note, int velocity, int id);
    void (*note_off)(void *ctx, int note, int id);
    void *ctx;
} SimArpIo;

void sim_arp_init(SimArp *a);
void sim_arp_play(SimArp *a);                                /* transport start: style and pattern from the top */
void sim_arp_key(SimArp *a, int note, int velocity, int id); /* a note-on on the track with the arp on: held */
int sim_arp_release(SimArp *a, int id);                      /* its note-off; 0 if it was not held */
/* One sequencer tick (tick = 0..23 of the sixteenth, before it advances; step = the global step, swing = the
 * project's swing byte, 127 none): note-offs, then maybe one note-on. */
void sim_arp_tick(SimArp *a, const uint8_t *bytes, int note_length, int tick, int step, int swing, int running,
                  const SimArpIo *io);
int sim_arp_swing_ticks(int swing);                          /* ticks a swung sixteenth's notes move, -10..10 */
/* The style's byte change for a note about to play on the track (every note, the arp on or off). */
void sim_arp_delta(const SimArp *a, uint8_t *bytes);
int sim_arp_speed_ticks(int byte13);                         /* ticks per arp step; the arp is off below 4 */
int sim_arp_pattern(int byte14);                             /* 0 manual, 1 up, 2 down, 3 up/down, 4 down/up, 5 random */
int sim_arp_style(int byte15);                               /* 0..5 */

/* ---- host.c -------------------------------------------------------------------------------------------------- */

#define SIM_VOICE_MEM_BYTES 8192 /* init's mem for instruments: a buffer per voice */

typedef struct Voice {
    uint8_t *state;          /* OPZ_VOICE_STATE_BYTES + guard */
    uint8_t *mem;            /* SIM_VOICE_MEM_BYTES */
    SimEnv env;
    int active, initialized, note, id, age, legato;
    int64_t started;
    uint32_t cur, target, last_end; /* pitch words: gliding, target, the end of the last block */
    int64_t glide;           /* (target - start) / 44100, per unit of rate */
    int pending, pending_note, pending_id, pending_vel;
} Voice;

typedef struct Track {
    uint8_t bytes[OPZ_NUM_PARAMS];
    uint32_t target[OPZ_NUM_PARAMS], current[OPZ_NUM_PARAMS];
    uint32_t mod[OPZ_NUM_PARAMS + 1];   /* the block's words after the LFO, + the pitch word */
    uint32_t note_params[OPZ_NUM_PARAMS + 1];
    int lfo_ok;              /* mod holds this block's words (else engines get current) */
    SimLfo lfo;
    int bend;                /* cents */
    uint8_t note_length;     /* the track's note length setting (the arpeggiator's gate; default 64 = 10 ticks) */
    int nvoices, max_used, held[16], held_id[16], held_live[16], nheld, last_note, idle_blocks;
    Voice voices[SIM_MAX_VOICES];
    fract32 buf[SIM_BLOCK_VALUES];
} Track;

typedef struct HostStats {
    int active;              /* voices sounding after the last block */
    int stolen;
    int unchanged;           /* effect output identical to its input so far */
    double voice_peak;       /* largest single-voice contribution, linear 0..1 */
    double inst_ns, fx_ns;
    int64_t voice_blocks, fx_blocks;
} HostStats;

/* The engine contract (dev/docs/host.md), checked by probe renders of a few voice-blocks: how many probes saw the
 * output change when a word changed. opzsim reports what never changed (or what should not have). */
typedef struct HostContract {
    int probes, synth_probes, vel_probes;
    int p1, p2, level, pan, pitch, filter, velocity;
    int host_param[OPZ_NUM_PARAMS];
    int64_t env_missing;     /* renders of a sounding voice that called neither envelope callback */
} HostContract;

extern Track g_tracks[SIM_TRACKS];
extern HostStats g_host;
extern HostContract g_contract;

/* check_add: render each voice into probe buffers first (adds into out, no per-voice globals, voice peak). */
/* e: the engine under test; source: an instrument that plays the instrument tracks when e is an effect (or NULL). */
int host_setup(Engine *e, Engine *source, const Scenario *sc, int check_add);
void host_event(const Scenario *sc, const SimEvent *ev);
void host_set_param(int track, int index, int byte); /* a byte of any track (FX1 8, FX2 9, master 11...), smoothed */
/* One block into l/r (zeroed by the caller; an effect's input when sc->input is IN_EXTERNAL). With the chain on,
 * l/r is the OP-Z's output after the master stage; else the engine's tracks summed (or the effect's output). */
void host_block(const Scenario *sc, int64_t t0, fract32 *l, fract32 *r);

/* The OS chain for the WebAssembly lab and tests (also set by scenario directives). */
void host_chain(int on);                        /* the OS's chain after the engines on/off (resets its state) */
void host_set_mixer(int group, int byte);       /* mixer levels: 0 drum, 1 synth, 2 punch, 3 master (default 128) */
void host_set_plug_flags(int flags);            /* the plug's flags (0x04 own filter, 0x20 squared FX sends) */
void host_set_tape_mask(int mask);              /* instrument tracks marked for tape (bit n = track n) */
void host_set_tempo(double bpm);                /* sequencer tempo (key 4, the LFO sync, the delay) */
void host_set_swing(int byte);                  /* the project's swing byte (127 none): the arpeggiator's swing */
void host_set_fx_timing(int track, int index);  /* FX timing of track 8/9 (0..23; default 5 = 3/16) */
int host_set_fx_model(int track, int plug);     /* FX1 (8) or FX2 (9) runs that model (SIM_FX_*), its tail cleared
                                                   and its bytes loaded (sim_fx_bytes, as picking the plug). 0, or
                                                   -1 if the OP-Z doesn't offer it there */
/* FX1 (8) or FX2 (9) runs `e`, a zoon effect beside the engine under test (websim's ws_fx_engine), with its plug
 * flags (0x20 squared sends): its state and its buffer (memRequest, capped at the track's pool as the OS does) start
 * again and init gets the track. The track keeps its bytes (the caller gives the engine's preset); host_set_fx_model
 * puts a model back. 0, or -1 (not FX1/FX2, the track of the engine under test, not an effect). */
int host_set_fx_engine(int track, Engine *e, int flags);
void host_fx_engines_restart(void);             /* the effects of host_set_fx_engine start again (panic: no tail) */
void host_set_note_length(int track, int byte); /* a track's note length (arp notes' gate; default 64 = 10 ticks) */
void host_tick(int tick, int64_t time);         /* one sequencer tick (sim_seq_clock): the arpeggiator */
extern SimArp g_arp;                            /* the arp track's arpeggiator */

typedef struct SimNoteOn {
    int64_t time;
    int track, note, velocity;
} SimNoteOn;
extern SimNoteOn *g_note_log;                   /* every note that sounded (arp input excluded) */
extern int g_note_log_count;
void host_note_log(int on);                     /* keep g_note_log (default on); off for a long-running host (websim) */

/* ---- chain.c, osdsp.c, fxmodel.c: the OS's chain after the engines ---------------------------------------------- */

typedef struct SimFilter {
    fract32 s1[2], s2[2], c[5], bass;
    uint8_t reset;           /* start from zero state with the target coefficients */
} SimFilter;

typedef struct SimDc {
    fract32 x1[2], y1[2];
} SimDc;

typedef struct SimMaster {
    SimFilter filter;
    SimDc dc;
    fract32 sum, env, held, thr, meter, ring[256];
    int idx, started;
    fract32 level_word[4];   /* the mixer bytes, smoothed */
} SimMaster;

typedef struct SimDelay {
    uint32_t pos;
    int32_t d;               /* delay in samples x 256, gliding */
    fract32 lp, g[2];
    int started;
} SimDelay;

typedef struct SimReverb {
    fract32 lf, hp, x1, glf[3], acc[3], total, lp[9], g[2];
    uint32_t idx[9];
    fract32 line[9][6912];
} SimReverb;

#define SIM_FDN_LINES 6
typedef struct SimFdn {
    fract32 hp, x1, lp[SIM_FDN_LINES], env, g[2];
    uint32_t pre, pos, ap_pos[SIM_FDN_LINES];
    fract32 line[SIM_FDN_LINES][6144], ap[SIM_FDN_LINES][512], ring[19880];
} SimFdn;

typedef struct SimDist {
    fract32 lp[2][4], y[2][4], u1[2][4], g[2];   /* per channel, per stage: low-pass, DC blocker; output gains */
} SimDist;

typedef struct SimCrush {
    int32_t phase[2];        /* the next grab, 16.16 samples from the block start */
    fract32 y[2], h[2], g[2];
} SimCrush;

#define SIM_CHORUS2_LEN 4096
typedef struct SimChorus2 {
    uint32_t w, phase;
    fract32 hp[2], x1[2], g[2], depth;
    fract32 line[2][SIM_CHORUS2_LEN];   /* 32 KB, TE's memRequest */
} SimChorus2;

#define SIM_CHORUS_LEN 2048
typedef struct SimChorus {
    uint32_t w;
    fract32 hp[2], x1[2], x[4], y[4];
    fract32 line[SIM_CHORUS_LEN];
} SimChorus;

/* The effects the chain can run on FX1/FX2 (zoon's models of TE's plugs), by TE's plug id; and the master's. */
enum { SIM_FX_CHORUS2 = 13, SIM_FX_DELAY = 34, SIM_FX_REVERB = 35, SIM_FX_CHORUS = 39, SIM_FX_FDNREVERB = 43,
       SIM_FX_DIST = 99, SIM_FX_CRUSH = 109 };
/* Whether the OP-Z offers `plug` on FX1 (track 8: delay, reverb, dist, crush, fdn reverb, chorus2) or FX2 (track 9:
 * the same without delay). */
int sim_fx_allowed(int track, int plug);
const char *sim_fx_name(int plug);               /* "delay", "fdnreverb", ...; NULL if not a model */
int sim_fx_from_name(const char *name);          /* a plug id, or -1 */
const uint8_t *sim_fx_bytes(int plug);           /* the model's 18 bytes in a project (send/return), or NULL */

typedef struct SimMixer {
    uint8_t level[4];        /* drum, synth, punch, master */
    int plug_flags;
    int fx_engine_track;     /* the effect under test's track (8-11), or -1 for an instrument */
    int fx_model[2];         /* FX1's and FX2's model (SIM_FX_*) */
    int fx_engine[2];        /* FX1/FX2 run a zoon effect instead of their model (host_set_fx_engine) */
    int fx_engine_flags[2];  /* its plug flags */
    int tape_mask;           /* instrument tracks marked for tape (bit n = track n): they feed an effect on tape */
} SimMixer;

typedef void (*SimFxRender)(int track, const uint32_t *params, fract32 *in, fract32 *out);

extern int g_chain;
extern SimMixer g_mixer;

void sim_filter_block(SimFilter *s, fract32 *buf, uint32_t f, uint32_t res, int bass);
void sim_dc_block(SimDc *s, fract32 *buf);
void sim_master_reset(SimMaster *m);
void sim_master_render(SimMaster *m, const uint32_t *params, fract32 *main_mix);
void sim_delay_reset(SimDelay *s);
void sim_delay_render(SimDelay *s, const uint32_t *params, int timing, fract32 bend, const fract32 *in, fract32 *out,
                      fract32 gain);
void sim_reverb_reset(SimReverb *s);
void sim_reverb_render(SimReverb *s, const uint32_t *params, fract32 bend, const fract32 *in, fract32 *out,
                       fract32 gain);
void sim_fdn_reset(SimFdn *s);
void sim_fdn_render(SimFdn *s, const uint32_t *params, int timing, const fract32 *in, fract32 *out, fract32 gain);
void sim_dist_reset(SimDist *s);
void sim_dist_render(SimDist *s, const uint32_t *params, fract32 bend, const fract32 *in, fract32 *out, fract32 gain);
void sim_crush_reset(SimCrush *s);
void sim_crush_render(SimCrush *s, const uint32_t *params, fract32 bend, const fract32 *in, fract32 *out, fract32 gain);
void sim_chorus2_reset(SimChorus2 *s);
void sim_chorus2_render(SimChorus2 *s, const uint32_t *params, const fract32 *in, fract32 *out, fract32 gain);
void sim_chorus_reset(SimChorus *s);
void sim_chorus_render(SimChorus *s, const uint32_t *params, fract32 *main_mix);   /* master, in place */

void chain_reset(void);
void chain_fx_reset(int k);   /* FX1's (k 0) or FX2's (k 1) model state only (its lines cleared) */
void chain_begin_block(void);
/* An instrument track's block (x: its voices' sum, in place); rendered: a voice rendered this block. */
void chain_track(int t, fract32 *x, const uint32_t *params, int rendered);
/* After every instrument track: buses, FX1, FX2 (render_fx runs the effect under test on its track, and the zoon
 * effects of host_set_fx_engine), master. */
void chain_end_block(fract32 *l, fract32 *r, SimFxRender render_fx);

/* ---- wav.c --------------------------------------------------------------------------------------------------- */

int wav_write(const char *path, const fract32 *interleaved, int64_t frames);
/* A WAV or AIFF file as 16-bit mono at 44.1 kHz into out (at most max frames): its channels averaged, the part from
 * `from` to `to` seconds (to 0: the end), resampled linearly. Returns the frames, or -1 (an error logged). */
int64_t sound_read(const char *path, double from, double to, int16_t *out, int64_t max);
double peak_dbfs(const fract32 *interleaved, int64_t from, int64_t to);
double rms_dbfs(const fract32 *interleaved, int64_t from, int64_t to);
double lin_dbfs(double x);

#endif /* OPZSIM_HOST_H */
