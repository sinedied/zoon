/*
 * host.c — the block loop: parameter smoothing, the track LFOs, voices and their pitch (portamento, bend,
 * vibrato), instruments adding into a shared track buffer, the effect on its FX track (separate in/out buffers,
 * master in place), the OS chain after them when it is on (chain.c), and the ABI checks around every engine call.
 * The behaviour modelled is the OS's as documented in dev/docs/host.md.
 */
#ifndef _POSIX_C_SOURCE
#define _POSIX_C_SOURCE 199309L   /* clock_gettime under -std=c11, natively and with wasi-libc */
#endif
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "host.h"

Track g_tracks[SIM_TRACKS];
HostStats g_host;
SimArp g_arp;
SimNoteOn *g_note_log;
int g_note_log_count;
static int s_note_log_cap;
static int s_note_log_on = 1;
static const Scenario *s_scn;   /* the scenario of host_setup, for the notes the arpeggiator plays */
HostContract g_contract;
const char *volatile g_call;
volatile int g_call_master;
volatile int g_call_note_on;

/* Voices per instrument track (kick, snare, perc, sample, bass, lead, arp, chord). */
static const int k_voices[SIM_INSTR_TRACKS] = { 2, 2, 2, 2, 2, 3, 2, 4 };
/* Large-buffer pools of FX1, FX2, tape, master. */
static const uint32_t k_pools[4] = { OPZ_FX1_POOL_BYTES, OPZ_FX2_POOL_BYTES, OPZ_TAPE_POOL_BYTES,
                                     OPZ_MASTER_POOL_BYTES };
/* With the chain on, the tracks the scenario leaves alone get the bytes a project has: FX1/FX2 their model's
 * (sim_fx_bytes: send/return, dry level 255), master without drive or chorus, its compressor bytes as in every
 * project. */
static const uint8_t k_master_bytes[OPZ_NUM_PARAMS] = { 0, 0, 127, 127, 127, 255, 127, 127, 127,
                                                       0, 127, 128, 0, 127, 182, 232, 128, 0 };

#define STATE_FILL     0x5a       /* the OS does not clear state areas: start from a pattern */
#define MEM_FILL       0x5a
#define FX_OUT_FILL    0x5a5a5a5a
#define PROBE          0x01000000 /* the add check's probe buffers start at +PROBE and -PROBE */
#define INIT_MAX_BYTES OPZ_FX2_POOL_BYTES   /* init runs with interrupts masked: TE's FX2 reverbs clear up to 239 KB */

static Engine *s_e;      /* the engine under test */
static Engine *s_inst;   /* the engine of the instrument tracks: s_e, or the source synth an effect under test gets */
static int s_check_add;  /* the probe renders, on the engine under test's voices only */
static uint8_t *s_fx_state;
static uint8_t *s_fx_mem;
/* zoon effects on FX1/FX2 beside the engine under test (host_set_fx_engine): only with the chain on */
typedef struct FxSlot {
    Engine *e;
    uint8_t *state, *mem;
    uint32_t mem_bytes;
} FxSlot;
static FxSlot s_slot[2];
static Engine *s_cur_fx;  /* the effect being called, for messages: the engine under test or one of FX1/FX2's */
static uint8_t s_scratch[SIM_SCRATCH_BYTES];
static uint32_t s_in_phase, s_in_inc, s_rng_l = 0x12345678u, s_rng_r = 0x9e3779b9u;
static fract32 s_in_amp;
static fract32 s_fx_gain;

static double now_ns(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return ts.tv_sec * 1e9 + ts.tv_nsec;
}

/* Report a problem once per kind. */
#define ONCE_ERROR(...) do { static int once_; if (!once_++) sim_error(__VA_ARGS__); else g_errors++; } while (0)
#define ONCE_WARNING(...) do { static int once_; if (!once_++) sim_warning(__VA_ARGS__); } while (0)

/* ---- state areas and read-only inputs ------------------------------------------------------------------------- */

static uint8_t *alloc_state(int bytes)
{
    uint8_t *p = malloc((size_t)bytes + SIM_GUARD_BYTES);
    memset(p, STATE_FILL, (size_t)bytes);
    for (int i = 0; i < SIM_GUARD_BYTES; i++) p[bytes + i] = (uint8_t)(0xc3 ^ i);
    return p;
}

/* The engine a voice state (instrument) or the effect's state belongs to, for messages. */
static const char *owner(int bytes)
{
    if (bytes == OPZ_VOICE_STATE_BYTES && s_inst) return s_inst->name;
    return s_cur_fx ? s_cur_fx->name : s_e->name;
}

static void check_guard(uint8_t *p, int bytes, const char *fn)
{
    for (int i = 0; i < SIM_GUARD_BYTES; i++)
        if (p[bytes + i] != (uint8_t)(0xc3 ^ i)) {
            ONCE_ERROR("%s: %s wrote byte %d of its state, past the %d-byte area (the OS's own data follows)",
                       owner(bytes), fn, bytes + i, bytes);
            for (int k = 0; k < SIM_GUARD_BYTES; k++) p[bytes + k] = (uint8_t)(0xc3 ^ k);
            return;
        }
}

static uint32_t s_params_copy[OPZ_NUM_PARAMS];

static void params_before(const uint32_t *params) { memcpy(s_params_copy, params, sizeof s_params_copy); }

static void params_after(uint32_t *params, const char *fn, int voice)
{
    if (memcmp(s_params_copy, params, sizeof s_params_copy)) {
        ONCE_ERROR("%s: %s wrote into params (read-only: the OS reuses them for the next track)",
                   owner(voice ? OPZ_VOICE_STATE_BYTES : OPZ_FX_STATE_BYTES), fn);
        memcpy(params, s_params_copy, sizeof s_params_copy);
    }
}

static void probe_velocity(int t, Voice *v, int note, uint32_t *params);

/* ---- pitch ------------------------------------------------------------------------------------------------------ */

/* A note's target pitch word: round(2^32 * 440 * 2^((note - 69) / 12) / 44100); drum tracks: the unity rate. */
static uint32_t note_target(int track, int note)
{
    if (track < OPZ_TRACK_BASS) return OPZ_DRUM_UNITY_PITCH;
    double inc = 440.0 * sim_exp2((note - 69) / 12.0) * 4294967296.0 / OPZ_SAMPLE_RATE + 0.5;
    return inc >= 4294967295.0 ? 0xffffffffu : (uint32_t)inc;
}

static uint32_t detune(uint32_t p, double cents)
{
    if (cents == 0) return p;
    double v = (double)p * sim_exp2(cents / 1200.0) + 0.5;
    return v >= 4294967295.0 ? 0xffffffffu : (uint32_t)v;
}

/* The portamento step of a glide from start to target: (target - start) / 44100 per unit of rate and block. */
static int64_t glide_step(uint32_t start, uint32_t target)
{
    int64_t d = (int64_t)target - (int64_t)start, g = (d * 0x2f8df18f) >> 45;
    return d < 0 ? g + 1 : g;
}

/* ---- effect input ----------------------------------------------------------------------------------------------- */

static fract32 q31(double v)
{
    double s = v * 2147483647.0;
    return s >= 2147483647.0 ? SIM_FULL : s <= -2147483648.0 ? INT32_MIN : (fract32)(int64_t)(s + (s >= 0 ? 0.5 : -0.5));
}

static uint32_t xorshift(uint32_t *s)
{
    uint32_t x = *s;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    return *s = x;
}

static void gen_input(const Scenario *sc, int64_t t0, fract32 *l, fract32 *r)
{
    const double turn = 6.283185307179586 / 4294967296.0, active = sc->steps * sc->step_frames;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        int64_t t = t0 + i;
        fract32 a = 0, b = 0;
        switch (sc->input) {
        case IN_SWEEP: {
            double f = sc->in_f0 + (sc->in_f1 - sc->in_f0) * (t < active ? t / active : 1.0);
            s_in_inc = (uint32_t)(f * 4294967296.0 / OPZ_SAMPLE_RATE + 0.5);
        }
            /* fall through */
        case IN_SINE:
            a = opz_mul_q31(s_in_amp, q31(sim_sin(s_in_phase * turn)));
            b = opz_mul_q31(s_in_amp, q31(sim_sin((uint32_t)(s_in_phase + 0x40000000u) * turn)));
            s_in_phase += s_in_inc;
            break;
        case IN_SAW:
            a = opz_mul_q31(s_in_amp, (fract32)s_in_phase);
            b = opz_mul_q31(s_in_amp, (fract32)(s_in_phase + 0x40000000u));
            s_in_phase += s_in_inc;
            break;
        case IN_NOISE:
            a = opz_mul_q31(s_in_amp, (fract32)xorshift(&s_rng_l));
            b = opz_mul_q31(s_in_amp, (fract32)xorshift(&s_rng_r));
            break;
        case IN_IMPULSE: {
            int64_t every = (int64_t)(sc->in_f0 * sc->step_frames + 0.5);
            if (every > 0 && t % every == 0) a = b = s_in_amp;
            break;
        }
        default:
            break;
        }
        l[i] = a;
        r[i] = b;
    }
}

/* ---- setup ------------------------------------------------------------------------------------------------------ */

/* A byte's target word. FX1/FX2 have no mix page: the OS pins their pan and level targets to centre and full after
 * every byte change (only the LFO, on the block's copy, and a note's latch move them). */
static uint32_t target_word(int t, int i, uint8_t b)
{
    if (t == OPZ_TRACK_FX1 || t == OPZ_TRACK_FX2) {
        if (i == OPZ_P_PAN) return 0x3fffffff;
        if (i == OPZ_P_LEVEL) return 0x7fffffff;
    }
    return opz_param_from_byte(b);
}

static void load_bytes(Track *tr, const uint8_t *bytes)
{
    int t = (int)(tr - g_tracks);
    for (int i = 0; i < OPZ_NUM_PARAMS; i++) {
        tr->bytes[i] = bytes[i];
        tr->target[i] = tr->current[i] = target_word(t, i, bytes[i]);
    }
}

int host_setup(Engine *e, Engine *source, const Scenario *sc, int check_add)
{
    if (source && (!e->is_fx || source->is_fx)) {
        sim_error("a source engine is an instrument that plays into an effect under test");
        return -1;
    }
    s_e = e;
    s_cur_fx = NULL;
    s_inst = e->is_fx ? source : e;
    s_scn = sc;
    s_check_add = check_add && !e->is_fx;
    sim_arp_init(&g_arp);
    g_note_log_count = 0;
    g_host.unchanged = 1;
    g_sample_loaded = 0;
    if (sc->sample == SIM_SAMPLE_BUILTIN) sim_sample_builtin();
    if (sc->sample == SIM_SAMPLE_FILE) {
        int64_t n = sound_read(sc->sample_path, sc->sample_from, sc->sample_to, sim_sample_store(0),
                               SIM_SAMPLE_MAX_FRAMES);
        if (n <= 0) return -1;
        sim_sample_store((int)n);
    }
    g_sample_loaded = sc->sample != SIM_SAMPLE_NONE;
    s_in_amp = q31(sc->in_amp);
    s_in_inc = (uint32_t)(sc->in_f0 * 4294967296.0 / OPZ_SAMPLE_RATE + 0.5);
    s_fx_gain = sc->gain;
    g_chain = sc->chain;
    g_mixer.plug_flags = sc->plug_flags;
    g_mixer.fx_engine_track = e->is_fx ? sc->fx_track : -1;
    g_mixer.tape_mask = sc->tape_mask;
    g_seq.ducker = 0;                                         /* the OS clears it only at boot */
    g_seq.swing = sc->swing;
    for (int k = 0; k < 2; k++) {
        int m = sc->fx_model[k];
        g_mixer.fx_engine[k] = 0;
        g_mixer.fx_model[k] = m >= 0 && sim_fx_allowed(OPZ_TRACK_FX1 + k, m) ? m : k ? SIM_FX_FDNREVERB : SIM_FX_DELAY;
    }
    static const uint8_t k_mixer[4] = { 128, 128, 48, 128 };   /* drum, synth, punch (typical), master */
    for (int g = 0; g < 4; g++) g_mixer.level[g] = (uint8_t)(sc->mixer[g] >= 0 ? sc->mixer[g] : k_mixer[g]);

    sim_lfo_seed();
    for (int t = 0; t < SIM_TRACKS; t++) {
        Track *tr = &g_tracks[t];
        sim_lfo_init(&tr->lfo);
        load_bytes(tr, sc->params[t]);
        tr->note_length = (uint8_t)(sc->note_length[t] >= 0 ? sc->note_length[t] : 64);
        const uint8_t *model = t == OPZ_TRACK_FX1 || t == OPZ_TRACK_FX2 ? sim_fx_bytes(g_mixer.fx_model[t - OPZ_TRACK_FX1])
                               : t == OPZ_TRACK_MASTER                 ? k_master_bytes
                                                                       : NULL;
        /* FX1/FX2's model and the master: a project's bytes unless a `preset` line gives them (`param` lines apply on
         * top); the effect under test's track keeps the scenario's */
        if (model && !sc->preset[t] && t != g_mixer.fx_engine_track) {
            uint8_t bytes[OPZ_NUM_PARAMS];
            for (int i = 0; i < OPZ_NUM_PARAMS; i++) bytes[i] = sc->param_set[t] >> i & 1 ? sc->params[t][i] : model[i];
            load_bytes(tr, bytes);
        }
        if (s_inst && t < SIM_INSTR_TRACKS && sc->used[t]) {
            tr->nvoices = k_voices[t];
            for (int v = 0; v < tr->nvoices; v++) {
                tr->voices[v].state = alloc_state(OPZ_VOICE_STATE_BYTES);
                tr->voices[v].mem = malloc(SIM_VOICE_MEM_BYTES);
                memset(tr->voices[v].mem, MEM_FILL, SIM_VOICE_MEM_BYTES);
                tr->voices[v].note = -1;
            }
        }
    }
    chain_reset();
    if (!e->is_fx) {
        for (int t = OPZ_TRACK_FX1; t < SIM_TRACKS; t++)
            if (sc->used[t] && !g_chain)
                sim_warning("track %s: the engine is an instrument; its lines are ignored (without `chain on`)",
                            track_name(t));
        return 0;
    }
    for (int t = 0; t < SIM_INSTR_TRACKS; t++)
        if (sc->used[t] && !s_inst && !(g_chain && t == OPZ_TRACK_LEAD))
            sim_warning("track %s: the engine is an effect; its lines are ignored (no source engine)", track_name(t));
    if (sc->fx_track < OPZ_TRACK_FX1) {
        sim_error("an effect plays on fx1, fx2, tape or master, not %s", track_name(sc->fx_track));
        return -1;
    }
    uint32_t pool = k_pools[sc->fx_track - OPZ_TRACK_FX1], req = e->mem_request;
    /* The device hands out fixed pools: an effect requests what FX1 allows and clamps by init's `track`. Above the
     * largest pool no track can serve it. Only the pool is allocated, so a missing clamp still overruns. */
    if (req > OPZ_FX1_POOL_BYTES)
        sim_warning("%s: asks for %u bytes of buffer, more than the largest pool (FX1, tape: %u): %s gets %u",
                    e->name, req, OPZ_FX1_POOL_BYTES, track_name(sc->fx_track), pool);
    else if (req > pool && g_verbose)
        sim_info("mem", "%s asks for %u bytes; the %s pool gives %u (clamp by init's track)", e->name, req,
                 track_name(sc->fx_track), pool);
    if (req > pool) req = pool;
    s_fx_mem = req ? malloc(req) : NULL;
    if (s_fx_mem) memset(s_fx_mem, MEM_FILL, req);
    s_fx_state = alloc_state(OPZ_FX_STATE_BYTES);
    memset(s_scratch, 0xa5, sizeof s_scratch);
    double t0 = now_ns();
    g_call = "init";
    e->init(s_fx_state, (uint32_t)sc->fx_track, 0, s_fx_mem, s_scratch);
    g_call = NULL;
    double ns = now_ns() - t0;
    check_guard(s_fx_state, OPZ_FX_STATE_BYTES, "init");
    uint32_t touched = 0;
    for (uint32_t i = 0; i < req; i++) touched += s_fx_mem[i] != MEM_FILL;
    if (touched > INIT_MAX_BYTES)
        sim_warning("%s: init wrote %u bytes of its buffer, more than an FX2 pool, with interrupts masked (TE's "
                    "fdnreverb clears 239 KB there): read lines lazily until written instead", e->name, touched);
    if (ns > 1e6) sim_warning("%s: init took %.0f us of host time with interrupts masked on the device", e->name, ns / 1e3);
    return 0;
}

void host_set_param(int track, int index, int byte)
{
    if (track < 0 || track >= SIM_TRACKS || index < 0 || index >= OPZ_NUM_PARAMS) return;
    g_tracks[track].bytes[index] = (uint8_t)byte;
    g_tracks[track].target[index] = target_word(track, index, (uint8_t)byte);
}

void host_chain(int on)
{
    g_chain = on != 0;
    chain_reset();
}

void host_set_mixer(int group, int byte)
{
    if (group >= 0 && group < 4) g_mixer.level[group] = (uint8_t)(byte < 0 ? 0 : byte > 255 ? 255 : byte);
}

void host_set_plug_flags(int flags) { g_mixer.plug_flags = flags & 0xff; }

void host_set_tape_mask(int mask) { g_mixer.tape_mask = mask & ((1 << SIM_INSTR_TRACKS) - 1); }

void host_set_tempo(double bpm) { g_seq.bpm = bpm < 20 ? 20 : bpm > 400 ? 400 : bpm; }

void host_set_swing(int byte) { g_seq.swing = byte < 0 ? 0 : byte > 255 ? 255 : byte; }

void host_set_fx_timing(int track, int index)
{
    if (track >= 0 && track < SIM_TRACKS) g_seq.fx_timing[track] = index & 0x1f;
}

void host_set_note_length(int track, int byte)
{
    if (track >= 0 && track < SIM_TRACKS) g_tracks[track].note_length = (uint8_t)(byte < 0 ? 0 : byte > 255 ? 255 : byte);
}

int host_set_fx_model(int track, int plug)
{
    if (!sim_fx_allowed(track, plug)) return -1;
    int k = track - OPZ_TRACK_FX1;
    g_mixer.fx_model[k] = plug;
    g_mixer.fx_engine[k] = 0;
    chain_fx_reset(k);
    if (g_mixer.fx_engine_track != track) load_bytes(&g_tracks[track], sim_fx_bytes(plug));   /* as picking the plug */
    return 0;
}

/* The effect on a track: the engine under test on its own, a zoon effect on FX1/FX2 (host_set_fx_engine), or
 * NULL; *state gets its state. */
static Engine *fx_on(int track, uint8_t **state)
{
    if (s_e->is_fx && track == g_mixer.fx_engine_track) {
        *state = s_fx_state;
        return s_e;
    }
    int k = track - OPZ_TRACK_FX1;
    if ((k == 0 || k == 1) && g_mixer.fx_engine[k] && s_slot[k].e) {
        *state = s_slot[k].state;
        return s_slot[k].e;
    }
    *state = NULL;
    return NULL;
}

static void fx_slot_start(int k)
{
    FxSlot *f = &s_slot[k];
    memset(f->state, STATE_FILL, OPZ_FX_STATE_BYTES);
    if (f->mem) memset(f->mem, MEM_FILL, f->mem_bytes);
    g_tracks[OPZ_TRACK_FX1 + k].nheld = 0;
    s_cur_fx = f->e;
    g_call = "init";
    f->e->init(f->state, (uint32_t)(OPZ_TRACK_FX1 + k), 0, f->mem, s_scratch);
    g_call = NULL;
    check_guard(f->state, OPZ_FX_STATE_BYTES, "init");
}

int host_set_fx_engine(int track, Engine *e, int flags)
{
    int k = track - OPZ_TRACK_FX1;
    if (k < 0 || k > 1 || track == g_mixer.fx_engine_track || !e || !e->is_fx || !e->renderFX) return -1;
    FxSlot *f = &s_slot[k];
    if (f->e != e) {   /* its state and pool once: the OS's are fixed, an effect requests FX1's and clamps by track */
        static const uint32_t pools[2] = { OPZ_FX1_POOL_BYTES, OPZ_FX2_POOL_BYTES };
        free(f->state);
        free(f->mem);
        f->e = e;
        f->state = alloc_state(OPZ_FX_STATE_BYTES);
        f->mem_bytes = e->mem_request < pools[k] ? e->mem_request : pools[k];
        f->mem = f->mem_bytes ? malloc(f->mem_bytes) : NULL;
        if (e->mem_request > OPZ_FX1_POOL_BYTES)
            sim_warning("%s: asks for %u bytes of buffer, more than the largest pool: %s gets %u", e->name,
                        e->mem_request, track_name(track), f->mem_bytes);
    }
    g_mixer.fx_engine[k] = 1;
    g_mixer.fx_engine_flags[k] = flags & 0xff;
    fx_slot_start(k);
    return 0;
}

void host_fx_engines_restart(void)
{
    for (int k = 0; k < 2; k++)
        if (g_mixer.fx_engine[k] && s_slot[k].e) fx_slot_start(k);
}

/* ---- voices ----------------------------------------------------------------------------------------------------- */

/* The note's parameter words for onNoteOn: the latched words with the LFO evaluated at the voice start (which
 * restarts note-triggered shapes); the arp track has no LFO. */
static const uint32_t *note_params(int t)
{
    Track *tr = &g_tracks[t];
    if (t == OPZ_TRACK_ARP) {
        memcpy(tr->note_params, tr->current, sizeof tr->current);
        tr->note_params[OPZ_NUM_PARAMS] = 0x3fffffff;
    } else {
        sim_lfo_note(&tr->lfo, tr->current, tr->note_params);
    }
    return tr->note_params;
}

/* A free voice starts a note: a glide from the track's previous note, the envelope's attack, onNoteOn with
 * `params` (note_params, or the block's words for a stolen voice's waiting note). */
static void start_note(int t, Voice *v, int note, int id, int vel, int64_t time, uint32_t *params)
{
    Track *tr = &g_tracks[t];
    uint32_t start = note_target(t, tr->last_note);
    tr->last_note = note;
    v->active = 1;
    v->note = note;
    v->id = id;
    v->started = time;
    v->age = 0;
    v->pending = 0;
    v->legato = 0;
    v->target = note_target(t, note);
    v->cur = start;
    v->last_end = v->target;           /* as the OS: the first block's slope runs from the target */
    v->glide = glide_step(start, v->target);
    sim_env_note_on(&v->env);
    if (s_check_add && g_contract.vel_probes < 8) probe_velocity(t, v, note, params);
    params_before(params);
    g_call = "onNoteOn";
    g_call_note_on = 1;
    s_inst->onNoteOn(note, (uint8_t)vel, v->state, params);
    g_call_note_on = 0;
    g_call = NULL;
    params_after(params, "onNoteOn", 1);
    check_guard(v->state, OPZ_VOICE_STATE_BYTES, "onNoteOn");
}

/* Legato: the sounding voice glides to the new note; no onNoteOn, no new attack. The track's last note (a glide's
 * start) stays the last note that started a voice. */
static void legato_to(int t, Voice *v, int note, int id)
{
    v->target = note_target(t, note);
    v->glide = glide_step(v->cur, v->target);
    v->note = note;
    v->id = id;
    v->legato = 1;
}

/* A voice is stolen or killed: it fades (stage 5, ~7 ms); a stolen voice starts its new note when idle. */
static void kill_voice(Voice *v, int call_off)
{
    sim_env_fade(&v->env);
    v->pending = 0;
    if (call_off) {
        g_call = "onNoteOff";
        s_inst->onNoteOff(v->note, v->state);
        g_call = NULL;
        check_guard(v->state, OPZ_VOICE_STATE_BYTES, "onNoteOff");
    }
}

/* Poly: the same note again > the last free voice > the oldest released > the oldest held. */
static Voice *alloc_voice(Track *tr, int note)
{
    Voice *best = &tr->voices[0];
    uint32_t best_score = 0;
    for (int i = 0; i < tr->nvoices; i++) {
        Voice *v = &tr->voices[i];
        if (v->active && !v->pending && v->note == note) return v;
        if (!v->active) {
            best = v;
            best_score = 0x40000000u;
            continue;
        }
        uint32_t score = (!v->env.gate && !v->pending ? 0x20000000u : 0) + (uint32_t)v->age;
        if (score > best_score) {
            best = v;
            best_score = score;
        }
    }
    if (best->active) g_host.stolen++;
    return best;
}

/* The note-style mode: 0 poly, 1 legato, 2 mono (bass: poly is mono; drums 64-127 mono). */
static int note_mode(int t)
{
    int b = g_tracks[t].bytes[OPZ_P_NOTE_STYLE];
    if (t < OPZ_TRACK_BASS) return b >= 64 && b < 128 ? 2 : 0;
    int m = (b * 3) >> 8;
    m = m == 0 ? 0 : m == 1 ? 2 : 1;
    return t == OPZ_TRACK_BASS && m == 0 ? 2 : m;
}

static void held_add(Track *tr, int note, int id, int live)
{
    if (tr->nheld < 16) {
        tr->held[tr->nheld] = note;
        tr->held_live[tr->nheld] = live;
        tr->held_id[tr->nheld++] = id;
    }
}

static void held_remove_id(Track *tr, int id)
{
    for (int i = 0; i < tr->nheld; i++)
        if (tr->held_id[i] == id) {
            size_t n = sizeof(int) * (size_t)(tr->nheld - i - 1);
            memmove(&tr->held[i], &tr->held[i + 1], n);
            memmove(&tr->held_id[i], &tr->held_id[i + 1], n);
            memmove(&tr->held_live[i], &tr->held_live[i + 1], n);
            tr->nheld--;
            return;
        }
}

/* The most recent live key still held on the track, or -1. */
static int held_live_last(const Track *tr)
{
    for (int i = tr->nheld - 1; i >= 0; i--)
        if (tr->held_live[i]) return i;
    return -1;
}

static void instrument_note_on(const Scenario *sc, const SimEvent *ev)
{
    int t = ev->track, mode = note_mode(t);
    Track *tr = &g_tracks[t];
    held_add(tr, ev->note, ev->id, ev->live);
    if (mode == 1)                                   /* legato on a held voice */
        for (int i = 0; i < tr->nvoices; i++) {
            Voice *v = &tr->voices[i];
            if (v->active && v->env.gate && v->env.stage != OPZ_STAGE_IDLE && !v->pending) {
                legato_to(t, v, ev->note, ev->id);
                return;
            }
        }
    if (t < OPZ_TRACK_BASS)                          /* drums: the key's previous hit fades first */
        for (int i = 0; i < tr->nvoices; i++)
            if (tr->voices[i].active && !tr->voices[i].pending && tr->voices[i].note == ev->note &&
                tr->voices[i].env.stage != OPZ_STAGE_FADE)
                kill_voice(&tr->voices[i], 1);
    Voice *v = mode ? &tr->voices[0] : alloc_voice(tr, ev->note);
    if (mode && v->active) g_host.stolen++;
    if (!v->initialized) {                           /* the voice's first note on this plug */
        memset(s_scratch, 0xa5, sizeof s_scratch);
        uint32_t pack = sc->sample ? SIM_SAMPLE_PACK_ID : 0;
        g_call = "init";
        s_inst->init(v->state, (uint32_t)t, pack, v->mem, s_scratch);
        g_call = NULL;
        check_guard(v->state, OPZ_VOICE_STATE_BYTES, "init");
        v->initialized = 1;
    }
    if (v->active && v->env.stage != OPZ_STAGE_IDLE) {
        sim_env_fade(&v->env);                       /* steal: fade, the note starts when the voice is idle */
        v->pending = 1;
        v->pending_note = ev->note;
        v->pending_id = ev->id;
        v->pending_vel = ev->velocity;
        v->age = 0;
    } else {
        start_note(t, v, ev->note, ev->id, ev->velocity, ev->time, (uint32_t *)note_params(t));
    }
    int used = 0;
    for (int i = 0; i < tr->nvoices; i++) used += tr->voices[i].active;
    if (used > tr->max_used) tr->max_used = used;
}

static void instrument_note_off(const SimEvent *ev)
{
    int t = ev->track;
    Track *tr = &g_tracks[t];
    held_remove_id(tr, ev->id);
    for (int i = 0; i < tr->nvoices; i++) {
        Voice *v = &tr->voices[i];
        if (v->pending && v->pending_id == ev->id) {   /* the waiting note is cancelled: the fade becomes a release */
            v->pending = 0;
            g_call = "onNoteOff";
            s_inst->onNoteOff(v->note, v->state);      /* the voice's sounding (old) note, as Voice::noteOff */
            g_call = NULL;
            check_guard(v->state, OPZ_VOICE_STATE_BYTES, "onNoteOff");
            sim_env_note_off(&v->env);
        } else if (v->active && !v->pending && v->id == ev->id) {
            /* legato style, a live key's note-off: back to the most recent live key still held, by legato (the
             * sequencer's note-offs never return; mono releases) */
            int k = note_mode(t) == 1 && ev->live ? held_live_last(tr) : -1;
            if (k >= 0) {
                legato_to(t, v, tr->held[k], tr->held_id[k]);
                continue;
            }
            g_call = "onNoteOff";
            s_inst->onNoteOff(ev->note, v->state);
            g_call = NULL;
            check_guard(v->state, OPZ_VOICE_STATE_BYTES, "onNoteOff");
            sim_env_note_off(&v->env);
        }
    }
}

static void fx_held_remove(Track *tr, int note)
{
    for (int i = 0; i < tr->nheld; i++)
        if (tr->held[i] == note) {
            memmove(&tr->held[i], &tr->held[i + 1], sizeof(int) * (size_t)(tr->nheld - i - 1));
            tr->nheld--;
            return;
        }
}

/* A note's latch: all 18 words of its track jump to the bytes (on FX1/FX2 pan and level too, then glide back to their
 * pinned targets); on the arp track, with the style's byte change (the OS's playNote applies it to every note there,
 * the arpeggiator on or off). */
static void latch(int t)
{
    Track *tr = &g_tracks[t];
    for (int i = 0; i < OPZ_NUM_PARAMS; i++) tr->current[i] = opz_param_from_byte(tr->bytes[i]);
    if (t != OPZ_TRACK_ARP) return;
    uint8_t b[OPZ_NUM_PARAMS];
    memcpy(b, tr->bytes, sizeof b);
    sim_arp_delta(&g_arp, b);
    for (int i = 0; i < OPZ_NUM_PARAMS; i++)
        if (b[i] != tr->bytes[i]) tr->current[i] = opz_param_from_byte(b[i]);
}

/* A note reaches the chain's model on FX1/FX2 as TE's plug's onNoteOn: delay and fdnreverb set key 3 of the track at
 * every note and take notes 53-76 as its FX timing (key 2 = note - 53); the others ignore notes. */
static void model_note_on(int t, int note)
{
    int m = g_mixer.fx_model[t - OPZ_TRACK_FX1];
    if (m != SIM_FX_DELAY && m != SIM_FX_FDNREVERB) return;
    g_seq.fx_flag[t] = 1;
    if (note >= 53 && note <= 76) g_seq.fx_timing[t] = note - 53;
}

/* A note on FX1/FX2 (not 255, a plug switch) restarts the track's LFO after onNoteOn, as a voice start does: its
 * note-triggered shapes restart and it advances a block (FxManager::noteOn). */
static void fx_note_lfo(int t, int note)
{
    uint32_t words[OPZ_NUM_PARAMS + 1];
    if ((t == OPZ_TRACK_FX1 || t == OPZ_TRACK_FX2) && note != 255)
        sim_lfo_note(&g_tracks[t].lfo, g_tracks[t].current, words);
}

void host_note_log(int on)
{
    s_note_log_on = on;
    if (!on) {
        free(g_note_log);
        g_note_log = NULL;
        g_note_log_count = s_note_log_cap = 0;
    }
}

/* Every note that sounds, for `expect note` and `expect notes`. */
static void log_note(int t, int64_t time, int note, int velocity)
{
    if (!s_note_log_on) return;
    if (g_note_log_count == s_note_log_cap) {
        int cap = s_note_log_cap ? 2 * s_note_log_cap : 256;
        SimNoteOn *n = realloc(g_note_log, sizeof *n * (size_t)cap);
        if (!n) return;
        g_note_log = n;
        s_note_log_cap = cap;
    }
    g_note_log[g_note_log_count++] = (SimNoteOn){ time, t, note, velocity };
}

void host_event(const Scenario *sc, const SimEvent *ev)
{
    Track *tr = &g_tracks[ev->track];
    uint8_t *fx_state;
    Engine *fx = fx_on(ev->track, &fx_state);
    int fx_track = fx != NULL;
    int inst_track = s_inst && ev->track < SIM_INSTR_TRACKS && tr->nvoices;
    int model_track = !fx && g_chain && (ev->track == OPZ_TRACK_FX1 || ev->track == OPZ_TRACK_FX2);
    if (g_verbose && ev->type != EV_PARAM)
        sim_info("event", "%8lld %-6s %s note %d vel %d value %d", (long long)ev->time, track_name(ev->track),
                 ev->type == EV_NOTE_ON ? "on" : ev->type == EV_NOTE_OFF ? "off" : ev->type == EV_BEND ? "bend" : "transport",
                 ev->note, ev->velocity, ev->value);
    switch (ev->type) {
    case EV_PARAM:
        host_set_param(ev->track, ev->index, ev->value);
        break;
    case EV_BEND:
        tr->bend = ev->value;
        break;
    case EV_TRANSPORT:
        if (ev->value && !g_seq.playing) {
            for (int t = 0; t <= OPZ_TRACK_FX2; t++) sim_lfo_play(&g_tracks[t].lfo, g_tracks[t].current);
            sim_arp_play(&g_arp);
        }
        sim_seq_transport(ev->value, ev->time);
        break;
    case EV_NOTE_ON:
        if (!fx_track && !inst_track && !model_track) break;
        if (inst_track && ev->track == OPZ_TRACK_ARP && tr->bytes[OPZ_P_LFO_DEPTH] >= 4) {
            sim_arp_key(&g_arp, ev->note, ev->velocity, ev->id);   /* the arpeggiator's input: held, not played */
            break;
        }
        latch(ev->track);
        if (inst_track) {
            log_note(ev->track, ev->time, ev->note, ev->velocity);
            instrument_note_on(sc, ev);
        } else if (model_track) {
            if (tr->nheld < 16) tr->held[tr->nheld++] = ev->note;
            model_note_on(ev->track, ev->note);
            fx_note_lfo(ev->track, ev->note);
        } else {
            if (tr->nheld < 16) tr->held[tr->nheld++] = ev->note;
            params_before(tr->current);
            s_cur_fx = fx;
            g_call = "onNoteOn";
            fx->onNoteOn(ev->note, (uint8_t)ev->velocity, fx_state, tr->current);
            g_call = NULL;
            params_after(tr->current, "onNoteOn", 0);
            check_guard(fx_state, OPZ_FX_STATE_BYTES, "onNoteOn");
            fx_note_lfo(ev->track, ev->note);
        }
        break;
    case EV_NOTE_OFF:
        if (inst_track) {
            if (ev->track == OPZ_TRACK_ARP && sim_arp_release(&g_arp, ev->id)) break;
            instrument_note_off(ev);
        } else if (fx_track) {
            fx_held_remove(tr, ev->note);
            s_cur_fx = fx;
            if (tr->nheld) {   /* another note is still held: the OS re-sends it, velocity 0 and no params */
                g_call = "onNoteOn (re-sent held note, params = NULL)";
                fx->onNoteOn(tr->held[tr->nheld - 1], 0, fx_state, NULL);
            } else {
                g_call = "onNoteOff";
                fx->onNoteOff(ev->note, fx_state);
            }
            g_call = NULL;
            check_guard(fx_state, OPZ_FX_STATE_BYTES, "onNoteOn/onNoteOff");
        } else if (model_track) {
            fx_held_remove(tr, ev->note);
            if (tr->nheld) model_note_on(ev->track, tr->held[tr->nheld - 1]);   /* the OS's re-sent held note */
        }
        break;
    }
}

/* ---- the arpeggiator's notes ------------------------------------------------------------------------------------ */

static int64_t s_tick_time;

static void arp_note_on(void *ctx, int note, int velocity, int id)
{
    (void)ctx;
    SimEvent ev = { .time = s_tick_time, .type = EV_NOTE_ON, .track = OPZ_TRACK_ARP, .note = note,
                    .velocity = velocity, .id = id };
    if (g_verbose) sim_info("arp", "%8lld note %d vel %d", (long long)s_tick_time, note, velocity);
    latch(OPZ_TRACK_ARP);
    log_note(OPZ_TRACK_ARP, s_tick_time, note, velocity);
    instrument_note_on(s_scn, &ev);
}

static void arp_note_off(void *ctx, int note, int id)
{
    (void)ctx;
    SimEvent ev = { .time = s_tick_time, .type = EV_NOTE_OFF, .track = OPZ_TRACK_ARP, .note = note, .id = id };
    instrument_note_off(&ev);
}

void host_tick(int tick, int64_t time)
{
    Track *tr = &g_tracks[OPZ_TRACK_ARP];
    if (!s_inst || !tr->nvoices) return;
    static const SimArpIo io = { arp_note_on, arp_note_off, NULL };
    s_tick_time = time;
    sim_arp_tick(&g_arp, tr->bytes, tr->note_length, tick, g_seq.step, g_seq.swing, g_seq.playing, &io);
}

/* ---- the engine contract: probe renders --------------------------------------------------------------------- */

#define PROBE_VOICES 24
static uint8_t s_probe_state[2][OPZ_VOICE_STATE_BYTES + SIM_GUARD_BYTES];

/* init's per-voice buffer, saved around the extra renders: an engine may keep voice data there. */
static uint8_t s_mem_save[SIM_VOICE_MEM_BYTES];
static void mem_save(const Voice *v) { if (v->mem) memcpy(s_mem_save, v->mem, SIM_VOICE_MEM_BYTES); }
static void mem_restore(Voice *v) { if (v->mem) memcpy(v->mem, s_mem_save, SIM_VOICE_MEM_BYTES); }

static int differs(const fract32 *a, const fract32 *b)
{
    return memcmp(a, b, SIM_BLOCK_VALUES * sizeof(fract32)) != 0;
}

/* Two notes from the same state, velocity 127 and 20, one block each at full envelope level: they must differ. */
static void probe_velocity(int t, Voice *v, int note, uint32_t *params)
{
    static const uint8_t vels[2] = { 127, 20 };
    fract32 out[2][SIM_BLOCK_VALUES];
    mem_save(v);
    for (int k = 0; k < 2; k++) {
        memcpy(s_probe_state[k], v->state, sizeof s_probe_state[k]);
        SimEnv e = v->env;
        e.level = SIM_FULL;
        e.stage = OPZ_STAGE_SUSTAIN;
        uint32_t words[OPZ_NUM_PARAMS];
        memcpy(words, params, sizeof words);
        g_call = "onNoteOn";
        g_call_note_on = 1;
        s_inst->onNoteOn(note, vels[k], s_probe_state[k], words);
        g_call_note_on = 0;
        memset(out[k], 0, sizeof out[k]);
        g_call = "render";
        s_inst->render(out[k], v->target, 0, s_probe_state[k], words, (ADSR *)&e);
        g_call = NULL;
        mem_restore(v);
    }
    (void)t;
    g_contract.vel_probes++;
    g_contract.velocity += differs(out[0], out[1]);
}

/* One block from the voice's state with one word moved across its range (or the pitch doubled): does the output
 * change? Run on a few voices a few blocks into their notes. */
static void probe_voice(int t, Voice *v, const uint32_t *params, uint32_t pitch, int32_t slope)
{
    static uint8_t save[OPZ_VOICE_STATE_BYTES + SIM_GUARD_BYTES];
    fract32 base[SIM_BLOCK_VALUES], out[SIM_BLOCK_VALUES];
    SimEnv env = v->env;
    uint32_t words[OPZ_NUM_PARAMS];
    memcpy(save, v->state, sizeof save);
    mem_save(v);
    #define PROBE_RENDER(BUF, PITCH, SLOPE)                                                                    \
        do {                                                                                                   \
            memset(BUF, 0, sizeof BUF);                                                                        \
            g_call = "render";                                                                                 \
            s_inst->render(BUF, PITCH, SLOPE, v->state, words, (ADSR *)&v->env);                                  \
            g_call = NULL;                                                                                     \
            memcpy(v->state, save, sizeof save);                                                               \
            mem_restore(v);                                                                                    \
            v->env = env;                                                                                      \
        } while (0)
    memcpy(words, params, sizeof words);
    PROBE_RENDER(base, pitch, slope);
    static const int8_t k_probe[] = { OPZ_P_P1, OPZ_P_P2, OPZ_P_LEVEL, OPZ_P_PAN, OPZ_P_FILTER, OPZ_P_RESONANCE,
                                      OPZ_P_FX1_SEND, OPZ_P_FX2_SEND, OPZ_P_PORTAMENTO, OPZ_P_LFO_DEPTH,
                                      OPZ_P_LFO_SPEED, OPZ_P_LFO_TARGET, OPZ_P_LFO_SHAPE, OPZ_P_NOTE_STYLE };
    int filter = 0;
    for (size_t k = 0; k < sizeof k_probe; k++) {
        int i = k_probe[k];
        memcpy(words, params, sizeof words);
        words[i] = (params[i] & 0x7fffffffu) < 0x40000000u ? 0x7fffffffu : 0;
        PROBE_RENDER(out, pitch, slope);
        int changed = differs(base, out);
        if (i == OPZ_P_P1) g_contract.p1 += changed;
        else if (i == OPZ_P_P2) g_contract.p2 += changed;
        else if (i == OPZ_P_LEVEL) g_contract.level += changed;
        else if (i == OPZ_P_PAN) g_contract.pan += changed;
        else if (i == OPZ_P_FILTER || i == OPZ_P_RESONANCE) filter |= changed;
        else g_contract.host_param[i] += changed;
    }
    g_contract.filter += filter;
    if (t >= OPZ_TRACK_BASS) {
        memcpy(words, params, sizeof words);
        uint32_t p2 = pitch > 0x40000000u ? pitch >> 1 : pitch << 1;
        PROBE_RENDER(out, p2, slope);
        g_contract.synth_probes++;
        g_contract.pitch += differs(base, out);
    }
    #undef PROBE_RENDER
    g_contract.probes++;
}

/* ---- rendering -------------------------------------------------------------------------------------------------- */

static void call_render(fract32 *out, Voice *v, uint32_t pitch, int32_t slope, uint32_t *params)
{
    params_before(params);
    g_call = "render";
    s_inst->render(out, pitch, slope, v->state, params, (ADSR *)&v->env);
    g_call = NULL;
    params_after(params, "render", 1);
}

static int saturated(fract32 x) { return x == INT32_MAX || x == INT32_MIN; }

/* The voice's pitch for this block (Voice::render): the target from the note, the portamento glide (64 / rate
 * seconds whatever the interval; legato without portamento: 16 ms), then bend and vibrato. */
static uint32_t voice_pitch_end(int t, Voice *v, const uint32_t *params)
{
    Track *tr = &g_tracks[t];
    v->target = note_target(t, v->note);
    uint32_t porta = params[OPZ_P_PORTAMENTO] & 0x7fffffffu;
    int64_t rate = 0;
    if (porta) rate = 32 + ((((0x7fffffffu - porta) >> 16) * 0xcccdu) >> 20);
    else if (v->legato) rate = 4000;
    else v->cur = v->target;
    if (rate) {
        int64_t c = (int64_t)v->cur + rate * v->glide;
        if (v->glide > 0) c = c < (int64_t)v->target ? c : v->target;
        else c = c > (int64_t)v->target ? c : v->target;
        v->cur = c < 0 ? 0 : c > 0xffffffffLL ? 0xffffffffu : (uint32_t)c;
    }
    int64_t vib = ((int64_t)(int32_t)params[OPZ_NUM_PARAMS] - 0x3fffffff) * 2;   /* the LFO's pitch word */
    if (vib > SIM_FULL) vib = SIM_FULL;
    if (vib < INT32_MIN) vib = INT32_MIN;
    int64_t cents = (vib * 400) >> 31;                    /* whole cents, floored: +/-400 per full-scale word */
    return detune(detune(v->cur, tr->bend), (double)cents);
}

static void render_voice(int t, Voice *v, uint32_t *params)
{
    Track *tr = &g_tracks[t];
    uint32_t end = voice_pitch_end(t, v, params);
    int32_t slope = (int32_t)(end - v->last_end) >> 6;
    if (s_check_add && v->age == 3 && g_contract.probes < PROBE_VOICES && v->env.stage >= OPZ_STAGE_ATTACK &&
        v->env.stage <= OPZ_STAGE_SUSTAIN)
        probe_voice(t, v, params, v->last_end, slope);
    if (s_check_add) {
        /* Render from the same state into +PROBE and -PROBE buffers, then for real into the track buffer: an engine
         * that adds into out gives the same contribution three times. */
        static uint8_t save[OPZ_VOICE_STATE_BYTES + SIM_GUARD_BYTES];
        fract32 a[SIM_BLOCK_VALUES], b[SIM_BLOCK_VALUES], before[SIM_BLOCK_VALUES];
        SimEnv env = v->env;
        memcpy(save, v->state, sizeof save);
        mem_save(v);
        for (int i = 0; i < SIM_BLOCK_VALUES; i++) a[i] = PROBE, b[i] = -PROBE;
        call_render(a, v, v->last_end, slope, params);
        memcpy(v->state, save, sizeof save);
        mem_restore(v);
        v->env = env;
        call_render(b, v, v->last_end, slope, params);
        memcpy(v->state, save, sizeof save);
        mem_restore(v);
        v->env = env;
        memcpy(before, tr->buf, sizeof before);
        int sounding = v->env.stage != OPZ_STAGE_IDLE;
        g_env_calls = 0;
        double t0 = now_ns();
        call_render(tr->buf, v, v->last_end, slope, params);
        g_host.inst_ns += now_ns() - t0;
        if (sounding && !g_env_calls) g_contract.env_missing++;
        int overwrite = 1, probes_differ = 0, real_differs = 0, any = 0;
        for (int i = 0; i < SIM_BLOCK_VALUES; i++) {
            if (saturated(a[i]) || saturated(b[i]) || saturated(tr->buf[i])) continue;
            int64_t ca = (int64_t)a[i] - PROBE, cb = (int64_t)b[i] + PROBE, cr = (int64_t)tr->buf[i] - before[i];
            double mag = (ca < 0 ? -ca : ca) / 2147483648.0;
            if (mag > g_host.voice_peak) g_host.voice_peak = mag;
            any = 1;
            if (a[i] != b[i]) overwrite = 0;
            if (ca != cb) probes_differ = 1;
            if (ca != cr) real_differs = 1;
        }
        if (any && (probes_differ || real_differs)) {
            if (overwrite)
                ONCE_ERROR("%s: render overwrites out; it must ADD into it (every voice of the track shares the "
                           "buffer)", s_inst->name);
            else
                ONCE_ERROR("%s: render gave different output from the same state and envelope: keep per-voice data "
                           "in state, not in globals (one copy of the code serves every voice)", s_inst->name);
        }
    } else {
        double t0 = now_ns();
        call_render(tr->buf, v, v->last_end, slope, params);
        g_host.inst_ns += now_ns() - t0;
    }
    check_guard(v->state, OPZ_VOICE_STATE_BYTES, "render");
    v->last_end = end;
    v->age++;
    if (v->env.stage == OPZ_STAGE_IDLE) {          /* the host frees the voice, or starts the note waiting for it */
        sim_env_free(&v->env);
        v->active = 0;
        v->legato = 0;
        if (v->pending) {
            /* the waiting note starts as any voice does (Voice::noteOn): the LFO restarts its note-triggered
             * shapes and is evaluated into the block's words, which the track's later voices render with too */
            if (t != OPZ_TRACK_ARP) sim_lfo_note(&tr->lfo, tr->current, params);
            memcpy(tr->note_params, params, sizeof tr->note_params);
            start_note(t, v, v->pending_note, v->pending_id, v->pending_vel, v->started, tr->note_params);
        }
    }
}

static void smooth(Track *tr)
{
    /* params 0-11 move 1/64 of the way per block (a word already at its target stays), 12-17 jump */
    for (int i = 0; i < OPZ_NUM_PARAMS; i++) {
        uint32_t w = tr->current[i], t = tr->target[i];
        tr->current[i] = i < 12 && w != t ? 63 * (w >> 6) + (t >> 6) + (t >> 25) : t;
    }
}

/* The block's words of a track: the LFO on the smoothed words; the arp track has none and keeps the previous
 * track's (lead's) words 14-17. */
static void track_lfo(int t)
{
    Track *tr = &g_tracks[t];
    if (t == OPZ_TRACK_ARP) {
        memcpy(tr->mod, tr->current, 14 * sizeof(uint32_t));
        memcpy(tr->mod + 14, g_tracks[OPZ_TRACK_LEAD].mod + 14, 4 * sizeof(uint32_t));
        tr->mod[OPZ_NUM_PARAMS] = 0x3fffffff;
    } else {
        sim_lfo_render(&tr->lfo, tr->current, tr->mod);
    }
    tr->lfo_ok = 1;
}

/* Run the effect on its track (the engine under test, or a zoon effect on FX1/FX2: full gain, no stats), with the
 * ABI checks: in read-only and out fully written (fx1, fx2, tape), or in place with out = NULL (master). */
static void run_effect(int track, const uint32_t *params, fract32 *in, fract32 *out)
{
    Track *ft = &g_tracks[track];
    int master = out == NULL;
    uint8_t *state;
    Engine *e = fx_on(track, &state);
    if (!e) {
        if (!master) memset(out, 0, sizeof(fract32) * SIM_BLOCK_VALUES);
        return;
    }
    int tested = e == s_e;
    fract32 bend = ft->bend >= 200 ? SIM_FULL : (fract32)((int64_t)ft->bend * 2147483647 / 200);
    fract32 copy[SIM_BLOCK_VALUES];
    uint32_t words[OPZ_NUM_PARAMS];
    memcpy(words, params, sizeof words);
    memcpy(copy, in, sizeof copy);
    if (!master)
        for (int i = 0; i < SIM_BLOCK_VALUES; i++) out[i] = (fract32)FX_OUT_FILL;
    params_before(words);
    double ts = now_ns();
    s_cur_fx = e;
    g_call = "renderFX";
    g_call_master = master;
    e->renderFX(words, bend, state, in, out, !tested || track == OPZ_TRACK_MASTER ? SIM_FULL : s_fx_gain);
    g_call = NULL;
    if (tested) {
        g_host.fx_ns += now_ns() - ts;
        g_host.fx_blocks++;
    }
    params_after(words, "renderFX", 0);
    check_guard(state, OPZ_FX_STATE_BYTES, "renderFX");
    if (!master) {
        int unwritten = 0;
        for (int i = 0; i < SIM_BLOCK_VALUES; i++) unwritten += out[i] == (fract32)FX_OUT_FILL;
        if (unwritten)
            ONCE_ERROR("%s: renderFX left %d of the %d values of out unwritten; it must write all of them (out does "
                       "not hold the input)", e->name, unwritten, SIM_BLOCK_VALUES);
        if (memcmp(copy, in, sizeof copy)) ONCE_ERROR("%s: renderFX wrote into in (read-only on fx1, fx2 and tape)", e->name);
    }
    if (tested && memcmp(copy, master ? in : out, sizeof copy)) g_host.unchanged = 0;
}

/* An instrument track's voices into its buffer; returns whether any voice rendered. */
static int render_track(int t, int *active)
{
    Track *tr = &g_tracks[t];
    memset(tr->buf, 0, sizeof tr->buf);
    int rendered = 0;
    for (int v = 0; v < tr->nvoices; v++)
        if (tr->voices[v].active) {
            render_voice(t, &tr->voices[v], tr->mod);
            g_host.voice_blocks++;
            rendered = 1;
        }
    for (int v = 0; v < tr->nvoices; v++) *active += tr->voices[v].active;
    return rendered;
}

void host_block(const Scenario *sc, int64_t t0, fract32 *l, fract32 *r)
{
    for (int t = 0; t < SIM_TRACKS; t++) {
        smooth(&g_tracks[t]);
        g_tracks[t].lfo_ok = 0;
    }
    for (int t = 0; t < SIM_INSTR_TRACKS; t++) track_lfo(t);
    for (int t = OPZ_TRACK_FX1; t <= OPZ_TRACK_FX2; t++) track_lfo(t);

    int active = 0;
    if (!s_e->is_fx) {
        /* l/r arrive holding external audio in the lead's place (websim's ws_loop_input; silence in opzsim). Without
         * the chain it stays in the mix; with it, it joins the lead's voices before the lead's filter and sends. */
        fract32 loop[SIM_BLOCK_VALUES];
        int has_loop = 0;
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
            loop[2 * i] = l[i];
            loop[2 * i + 1] = r[i];
            has_loop |= l[i] | r[i];
        }
        has_loop = has_loop && g_chain;
        if (g_chain) chain_begin_block();
        for (int t = 0; t < SIM_INSTR_TRACKS; t++) {
            Track *tr = &g_tracks[t];
            if (!tr->nvoices) continue;
            int rendered = render_track(t, &active);
            if (has_loop && t == OPZ_TRACK_LEAD) {
                for (int i = 0; i < SIM_BLOCK_VALUES; i++) tr->buf[i] = opz_add_q31(tr->buf[i], loop[i]);
                rendered = 1;
                has_loop = 0;
            }
            if (g_chain) {
                chain_track(t, tr->buf, tr->mod, rendered);
                continue;
            }
            for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
                l[i] = opz_add_q31(l[i], tr->buf[2 * i]);
                r[i] = opz_add_q31(r[i], tr->buf[2 * i + 1]);
            }
        }
        g_host.active = active;
        if (has_loop) chain_track(OPZ_TRACK_LEAD, loop, g_tracks[OPZ_TRACK_LEAD].mod, 1);   /* no lead voices */
        if (g_chain) chain_end_block(l, r, run_effect);
        return;
    }

    /* An effect under test. Its input (the scenario's `input`, or the external audio of websim's ws_loop_input) is
     * the lead track's sound; a source synth plays its own tracks, the lead's adding to the input. With the chain
     * on, every track reaches the effect through its sends; without it, the effect processes their sum. */
    if (sc->input != IN_EXTERNAL) gen_input(sc, t0, l, r);
    fract32 in[SIM_BLOCK_VALUES], out[SIM_BLOCK_VALUES];
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        in[2 * i] = l[i];
        in[2 * i + 1] = r[i];
    }
    if (g_chain) chain_begin_block();
    int lead_done = 0;
    for (int t = 0; s_inst && t < SIM_INSTR_TRACKS; t++) {
        Track *tr = &g_tracks[t];
        if (!tr->nvoices) continue;
        int rendered = render_track(t, &active);
        if (t == OPZ_TRACK_LEAD) {
            for (int i = 0; i < SIM_BLOCK_VALUES; i++) tr->buf[i] = opz_add_q31(tr->buf[i], in[i]);
            rendered = lead_done = 1;
        }
        if (g_chain) chain_track(t, tr->buf, tr->mod, rendered);
        else if (t != OPZ_TRACK_LEAD)
            for (int i = 0; i < SIM_BLOCK_VALUES; i++) in[i] = opz_add_q31(in[i], tr->buf[i]);
        else memcpy(in, tr->buf, sizeof in);
    }
    g_host.active = active;
    if (g_chain) {
        if (!lead_done) chain_track(OPZ_TRACK_LEAD, in, g_tracks[OPZ_TRACK_LEAD].mod, 1);
        chain_end_block(l, r, run_effect);
        return;
    }
    int track = sc->fx_track, master = track == OPZ_TRACK_MASTER;
    const uint32_t *params = g_tracks[track].lfo_ok ? g_tracks[track].mod : g_tracks[track].current;
    run_effect(track, params, in, master ? NULL : out);
    const fract32 *res = master ? in : out;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        l[i] = res[2 * i];
        r[i] = res[2 * i + 1];
    }
}
