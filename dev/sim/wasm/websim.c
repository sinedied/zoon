/*
 * websim.c — the host model with one engine linked in, as a WebAssembly reactor for the engine workbench (dev/bench)
 * and other in-browser previews (make -C dev/sim wasm). Same host code as opzsim, so the audio is bit-identical.
 *
 * The page calls _initialize, optionally ws_tweak for the tweak values, then ws_setup once; then per 64-frame block
 * ws_note / ws_param / ws_track_param / ws_bend for what the player did, ws_block to render, and reads 128
 * interleaved Q31 values from the returned pointer. Effects read their input from ws_input() (fill it before
 * ws_block). Errors and warnings (the ABI checks) go to a text log: ws_log, ws_log_clear.
 */
#include <stdarg.h>
#include <stdio.h>
#include <string.h>

#include "host.h"

/* The engine's tweak list (generated from plug.json by the dev CLI into GEN_DIR), when it has one. */
#if defined(__has_include)
#if __has_include("opz_tweak_defs.h")
#include "opz_tweak_defs.h"
#endif
#endif
#ifndef OPZ_TWEAK_COUNT
#define OPZ_TWEAK_COUNT 0
#define OPZ_TWEAK_DEFAULTS { 0 }
#endif

#if defined(__wasm__)
#define WS_EXPORT(name) __attribute__((export_name(name)))
#else
#define WS_EXPORT(name)
#endif

#define WS_TWEAK_MAX 32 /* OPZ_TWEAK_MAX in opz_tweak.h */

int g_errors, g_warnings, g_verbose;

/* What opz_tweak() reads in this build (OPZ_TWEAKS_LIVE): plug.json's defaults until the page sets them. */
int32_t opz_tweak_live[WS_TWEAK_MAX] = OPZ_TWEAK_DEFAULTS;

/* ---- the log: what opzsim prints on stderr ------------------------------------------------------------------- */

static char s_log[16384];
static int s_log_len;

static void log_line(const char *tag, const char *fmt, va_list ap)
{
    int room = (int)sizeof s_log - s_log_len;
    if (room < 2) return;
    int n = snprintf(s_log + s_log_len, (size_t)room, "%-7s ", tag);
    if (n > 0) s_log_len += n < room ? n : room - 1;
    room = (int)sizeof s_log - s_log_len;
    n = vsnprintf(s_log + s_log_len, (size_t)room, fmt, ap);
    if (n > 0) s_log_len += n < room ? n : room - 1;
    if (s_log_len < (int)sizeof s_log - 1) s_log[s_log_len++] = '\n';
    s_log[s_log_len] = 0;
}

void sim_error(const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    log_line("error", fmt, ap);
    va_end(ap);
    g_errors++;
}

void sim_warning(const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    log_line("warning", fmt, ap);
    va_end(ap);
    g_warnings++;
}

void sim_info(const char *tag, const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    log_line(tag, fmt, ap);
    va_end(ap);
}

/* The log so far, NUL-terminated (errors, warnings, info lines). */
WS_EXPORT("ws_log") const char *ws_log(void) { return s_log; }

WS_EXPORT("ws_log_clear") void ws_log_clear(void)
{
    s_log_len = 0;
    s_log[0] = 0;
}

static ModuleCallbackInterface s_cb;
static Engine s_engine;
static Scenario s_sc;
static int64_t s_time;
static int s_track;
static fract32 s_out[SIM_BLOCK_VALUES], s_in[SIM_BLOCK_VALUES];

/* Load the engine on `track` (0-11) with the 18 starting parameter bytes (or NULL for the scenario defaults).
 * Returns 0, or the opzsim exit code (2 engine refused, 1 setup error). Call once per instance. */
WS_EXPORT("ws_setup") int ws_setup(int track, const uint8_t *params)
{
    sim_callbacks_init(&s_cb);
    if (engine_load(&s_engine, "engine", &s_cb)) return 2;
    if (track < 0 || track >= SIM_TRACKS) track = s_engine.is_fx ? OPZ_TRACK_FX1 : OPZ_TRACK_LEAD;
    s_track = track;
    scenario_defaults(&s_sc, track);
    s_sc.used[track] = 1;
    s_sc.fx_track = s_engine.is_fx ? track : OPZ_TRACK_FX1;
    s_sc.input = IN_EXTERNAL;
    if (params) memcpy(s_sc.params[track], params, OPZ_NUM_PARAMS);
    /* no note log: only scenarios' `expect note` read it, and in a session it would grow (and grow memory) forever */
    host_note_log(0);
    return host_setup(&s_engine, &s_sc, 1) ? 1 : 0;
}

/* 1 for an effect (renderFX), 0 for an instrument; valid after ws_setup. */
WS_EXPORT("ws_is_fx") int ws_is_fx(void) { return s_engine.is_fx; }

/* The engine's track after ws_setup (the default when the page asked for an impossible one). */
WS_EXPORT("ws_track") int ws_track(void) { return s_track; }

/* ---- tweaks -------------------------------------------------------------------------------------------------- */

WS_EXPORT("ws_tweak_count") int ws_tweak_count(void) { return OPZ_TWEAK_COUNT; }

/* Set tweak i (the page clamps it to plug.json's min..max). The engine reads it at its next opz_tweak(). */
WS_EXPORT("ws_tweak") void ws_tweak(int i, int value)
{
    if (i >= 0 && i < WS_TWEAK_MAX) opz_tweak_live[i] = value;
}

WS_EXPORT("ws_tweak_get") int ws_tweak_get(int i) { return i >= 0 && i < WS_TWEAK_MAX ? opz_tweak_live[i] : 0; }

/* ---- what the player does ------------------------------------------------------------------------------------- */

/* A note on (velocity > 0) or off (velocity 0) on the engine's track, at the next block. */
WS_EXPORT("ws_note") void ws_note(int note, int velocity)
{
    SimEvent ev;
    memset(&ev, 0, sizeof ev);
    ev.time = s_time;
    ev.track = s_track;
    ev.note = note & 127;
    ev.velocity = velocity > 127 ? 127 : velocity;
    ev.type = velocity > 0 ? EV_NOTE_ON : EV_NOTE_OFF;
    ev.id = note + 1;   /* one sounding note per key */
    host_event(&s_sc, &ev);
}

/* A parameter byte (index 0-17) of the engine's track, smoothed from the next block on. */
WS_EXPORT("ws_param") void ws_param(int index, int value)
{
    if (index >= 0 && index < OPZ_NUM_PARAMS) host_set_param(s_track, index, value & 255);
}

/* A parameter byte of any track (0-11): FX1/FX2 for the send effects, master, ... */
WS_EXPORT("ws_track_param") void ws_track_param(int track, int index, int value)
{
    if (track >= 0 && track < SIM_TRACKS && index >= 0 && index < OPZ_NUM_PARAMS)
        host_set_param(track, index, value & 255);
}

/* The current (smoothed) parameter word of a track, as the engine sees it in the next block. */
WS_EXPORT("ws_param_word") uint32_t ws_param_word(int track, int index)
{
    if (track < 0 || track >= SIM_TRACKS || index < 0 || index >= OPZ_NUM_PARAMS) return 0;
    return g_tracks[track].current[index];
}

/* The word the engine got in the last block: after the LFO (dev/docs/host.md § LFO), else the smoothed one. */
WS_EXPORT("ws_engine_word") uint32_t ws_engine_word(int track, int index)
{
    if (track < 0 || track >= SIM_TRACKS || index < 0 || index >= OPZ_NUM_PARAMS) return 0;
    const Track *tr = &g_tracks[track];
    return tr->lfo_ok ? tr->mod[index] : tr->current[index];
}

/* Silence now: every voice of every track freed (no release), the held notes forgotten (the arpeggiator's too), and
 * the OS chain's state
 * (delay and reverb lines, filters, master) cleared, so no tail rings on. The engine's own state is left alone. */
WS_EXPORT("ws_panic") void ws_panic(void)
{
    for (int t = 0; t < SIM_TRACKS; t++) {
        Track *tr = &g_tracks[t];
        for (int v = 0; v < SIM_MAX_VOICES; v++) {
            Voice *vo = &tr->voices[v];
            sim_env_free(&vo->env);
            vo->active = 0;
            vo->legato = 0;
            vo->pending = 0;
        }
        tr->nheld = 0;
    }
    sim_arp_init(&g_arp);   /* the arpeggiator's held keys and the notes it plays */
    host_chain(g_chain);
}

/* Pitch bend of the engine's track in cents, -200..200. */
WS_EXPORT("ws_bend") void ws_bend(int cents)
{
    g_tracks[s_track].bend = cents < -200 ? -200 : cents > 200 ? 200 : cents;
}

/* An effect's `gain` (Q31). */
WS_EXPORT("ws_gain") void ws_gain(int gain) { s_sc.gain = gain; }

/* ---- the OS chain after the engine (host.h; call after ws_setup) ------------------------------------------------ */

/* On: track filter, mixer, sends, FX1 delay, FX2 fdn reverb (or reverb) and master; ws_block then returns the OP-Z's output. Off: the
 * engine's tracks summed (or the effect's output). Switching resets the chain's state. */
WS_EXPORT("ws_chain") void ws_chain(int on)
{
    s_sc.chain = on != 0;
    host_chain(on);
}

/* Mixer levels: 0 drum, 1 synth, 2 punch, 3 master (bytes, default 128, punch 48). */
WS_EXPORT("ws_mixer") void ws_mixer(int group, int byte) { host_set_mixer(group, byte); }

/* The plug's flags (0x04 the engine filters, the track filter is skipped; 0x20 squared FX sends). */
WS_EXPORT("ws_plug_flags") void ws_plug_flags(int flags)
{
    s_sc.plug_flags = flags & 0xff;
    host_set_plug_flags(flags);
}

/* Sequencer tempo in BPM (the tempo key, the LFO's sync, the delay). */
WS_EXPORT("ws_tempo") void ws_tempo(int bpm)
{
    s_sc.tempo = bpm;
    host_set_tempo(bpm);
}

/* FX timing of FX1 (8) or FX2 (9): 0..23, default 5 (3/16). FX1's delay time; FX2's pre-delay (fdn reverb). */
WS_EXPORT("ws_fx_timing") void ws_fx_timing(int track, int index) { host_set_fx_timing(track, index); }

/*
 * The engine contract (dev/docs/host.md), as the probe renders saw it so far: a bit per problem opzsim warns about.
 * 1 render skipped updateParametersADSR, 2 velocity changed nothing, 4 P1 never changed the sound, 8 P2 never did,
 * 16 level did nothing, 32 pan did nothing, 64 pitch was ignored, 128 the filter knobs were read without flag 0x04,
 * 256 flag 0x04 but the filter knobs did nothing. 0 until a few voices have played (ws_contract_probes).
 */
WS_EXPORT("ws_contract") int ws_contract(void)
{
    const HostContract *c = &g_contract;
    int bits = 0, flags = s_sc.plug_flags;
    if (c->env_missing) bits |= 1;
    if (c->vel_probes && !c->velocity) bits |= 2;
    if (!c->probes) return bits;
    if (!c->p1) bits |= 4;
    if (!c->p2) bits |= 8;
    if (!c->level) bits |= 16;
    if (!c->pan) bits |= 32;
    if (c->synth_probes && !c->pitch) bits |= 64;
    if (c->filter && !(flags & 0x04)) bits |= 128;
    if (!c->filter && (flags & 0x04)) bits |= 256;
    return bits;
}

/* Probe renders so far, and the parameters (bit i = params[i]) render read that the OS handles itself. */
WS_EXPORT("ws_contract_probes") int ws_contract_probes(void) { return g_contract.probes; }

WS_EXPORT("ws_contract_host") int ws_contract_host(void)
{
    int bits = 0;
    for (int i = 0; i < OPZ_NUM_PARAMS; i++)
        if (g_contract.host_param[i]) bits |= 1 << i;
    return bits;
}

/* ---- rendering ------------------------------------------------------------------------------------------------ */

/* The effect's input for the next block: 128 interleaved values. */
WS_EXPORT("ws_input") fract32 *ws_input(void) { return s_in; }

/* Render one block; returns 128 interleaved Q31 values. */
WS_EXPORT("ws_block") const fract32 *ws_block(void)
{
    fract32 l[OPZ_BLOCK_FRAMES], r[OPZ_BLOCK_FRAMES];
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        l[i] = s_engine.is_fx ? s_in[2 * i] : 0;
        r[i] = s_engine.is_fx ? s_in[2 * i + 1] : 0;
    }
    sim_seq_clock(s_time);
    host_block(&s_sc, s_time, l, r);
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        s_out[2 * i] = l[i];
        s_out[2 * i + 1] = r[i];
    }
    s_time += OPZ_BLOCK_FRAMES;
    return s_out;
}

/* ---- what the page shows -------------------------------------------------------------------------------------- */

/* Errors and warnings so far (ABI checks; the text is in ws_log). */
WS_EXPORT("ws_errors") int ws_errors(void) { return g_errors; }
WS_EXPORT("ws_warnings") int ws_warnings(void) { return g_warnings; }

/* Voices of the engine's track (the host's count: 2 bass, 3 lead, 2 arp, 4 chord ...), and those sounding. */
WS_EXPORT("ws_voice_count") int ws_voice_count(void) { return g_tracks[s_track].nvoices; }
WS_EXPORT("ws_voices_active") int ws_voices_active(void) { return g_host.active; }

/* Voice v of the engine's track: envelope level (Q31), stage (0 idle .. 5 fade), note; -1 when out of range. */
WS_EXPORT("ws_voice_level") int ws_voice_level(int v)
{
    return v >= 0 && v < g_tracks[s_track].nvoices ? g_tracks[s_track].voices[v].env.level : -1;
}

WS_EXPORT("ws_voice_stage") int ws_voice_stage(int v)
{
    const Voice *x = v >= 0 && v < g_tracks[s_track].nvoices ? &g_tracks[s_track].voices[v] : NULL;
    return x ? (x->active ? x->env.stage : 0) : -1;
}

WS_EXPORT("ws_voice_note") int ws_voice_note(int v)
{
    const Voice *x = v >= 0 && v < g_tracks[s_track].nvoices ? &g_tracks[s_track].voices[v] : NULL;
    return x && x->active ? x->note : -1;
}

/* Frames rendered so far. */
WS_EXPORT("ws_time") double ws_time(void) { return (double)s_time; }
