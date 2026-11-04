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

/* Pitch bend of the engine's track in cents, -200..200. */
WS_EXPORT("ws_bend") void ws_bend(int cents)
{
    g_tracks[s_track].bend = cents < -200 ? -200 : cents > 200 ? 200 : cents;
}

/* An effect's `gain` (Q31). */
WS_EXPORT("ws_gain") void ws_gain(int gain) { s_sc.gain = gain; }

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
