/*
 * host.h — opzsim, op-zoo's model of the OP-Z engine host (dev/sim/README.md).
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

/* ---- callbacks.c: the callback table, envelopes, sequencer, tables, samples ----------------------------------- */

typedef struct SimEnv {      /* the host's ADSR record as engines see it (opz_engine.h offsets) */
    int32_t attack_step;     /* +0 */
    int32_t level;           /* +4 */
    int32_t coef;            /* +8 */
    int32_t step;            /* +12 */
    int32_t stage;           /* +16 */
    uint8_t new_note;        /* +20 */
    uint8_t release;         /* +21 */
    uint8_t pad;
    uint8_t gate;            /* sim only: key held */
} SimEnv;

#define SIM_SAMPLE_PACK_ID 0x0a5a1e01u /* the pack id of `sample builtin` */

typedef struct SimSeq {
    double bpm;
    int playing, step, tick;
    int64_t origin, ticks;
    int fx_timing[SIM_TRACKS], fx_flag[SIM_TRACKS], ducker;
    int override_set[16], override_value[16];
} SimSeq;

extern SimSeq g_seq;
extern int g_sample_loaded;

void sim_callbacks_init(ModuleCallbackInterface *cb);
void sim_env_note_on(SimEnv *e);
void sim_env_note_off(SimEnv *e);
void sim_env_fade(SimEnv *e);
void sim_seq_transport(int play, int64_t t);
void sim_seq_clock(int64_t t);
double sim_sin(double x);   /* libm-free, deterministic across machines */
double sim_exp2(double x);

/* ---- scenario.c ---------------------------------------------------------------------------------------------- */

enum { EV_NOTE_ON, EV_NOTE_OFF, EV_PARAM, EV_BEND, EV_TRANSPORT };
enum { IN_SILENCE, IN_SINE, IN_SAW, IN_NOISE, IN_SWEEP, IN_IMPULSE, IN_EXTERNAL };
enum { EXP_SOUND, EXP_SILENCE, EXP_IDLE, EXP_UNCHANGED, EXP_PEAK_BELOW, EXP_VOICE_PEAK_BELOW };

typedef struct SimEvent {
    int64_t time;   /* frame */
    int order;      /* at the same frame: note-offs (0) before note-ons (1) */
    int seq;        /* file order */
    int type, track, note, velocity, id, index, value;
} SimEvent;

typedef struct SimSweep {
    int track, index, from, to;
    int64_t start, end;
} SimSweep;

typedef struct SimExpect {
    int type, line;
    int64_t from, to;
    double value;
} SimExpect;

typedef struct Scenario {
    char path[1024];
    double tempo, steps, tail, step_frames;
    int64_t frames;
    uint8_t params[SIM_TRACKS][OPZ_NUM_PARAMS]; /* bytes at the start, loaded unsmoothed */
    uint8_t used[SIM_TRACKS];
    int fx_track;                               /* the effect's track when the engine is an effect */
    int sample;                                 /* `sample builtin` on the instrument tracks */
    fract32 gain;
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
} Engine;

/* Resolve the exports (dlopen, or the linked-in symbols in the wasm build) and call initModule. 0 ok. */
int engine_load(Engine *e, const char *path, const ModuleCallbackInterface *cb);

/* ---- host.c -------------------------------------------------------------------------------------------------- */

typedef struct Voice {
    uint8_t *state;          /* OPZ_VOICE_STATE_BYTES + guard */
    SimEnv env;
    int active, initialized, note, id;
    int64_t started;
    uint32_t pitch;          /* pitch word at the start of the next block */
    int pending, pending_note, pending_id, pending_vel;
} Voice;

typedef struct Track {
    uint8_t bytes[OPZ_NUM_PARAMS];
    uint32_t target[OPZ_NUM_PARAMS], current[OPZ_NUM_PARAMS];
    int bend;                /* cents */
    int nvoices, max_used, held[16], nheld;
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

extern Track g_tracks[SIM_TRACKS];
extern HostStats g_host;

/* check_add: render each voice into probe buffers first (adds into out, no per-voice globals, voice peak). */
int host_setup(Engine *e, const Scenario *sc, int check_add);
void host_event(const Scenario *sc, const SimEvent *ev);
void host_set_param(int track, int index, int byte);
/* One block into l/r (zeroed by the caller; an effect's input when sc->input is IN_EXTERNAL). */
void host_block(const Scenario *sc, int64_t t0, fract32 *l, fract32 *r);

/* ---- wav.c --------------------------------------------------------------------------------------------------- */

int wav_write(const char *path, const fract32 *interleaved, int64_t frames);
double peak_dbfs(const fract32 *interleaved, int64_t from, int64_t to);
double rms_dbfs(const fract32 *interleaved, int64_t from, int64_t to);
double lin_dbfs(double x);

#endif /* OPZSIM_HOST_H */
