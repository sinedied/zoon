/*
 * websim.c — the host model with one engine linked in, as a WebAssembly reactor for an in-browser preview
 * (make -C dev/sim wasm). The page calls ws_setup once, then per 64-frame block: ws_note / ws_param for what the
 * player did, ws_block to render, and reads 128 interleaved Q31 values from the returned pointer. Effects read their
 * input from ws_input() (fill it before ws_block).
 */
#include <stdarg.h>
#include <stdio.h>
#include <string.h>

#include "host.h"

#if defined(__wasm__)
#define WS_EXPORT(name) __attribute__((export_name(name)))
#else
#define WS_EXPORT(name)
#endif

int g_errors, g_warnings, g_verbose;

void sim_error(const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    fputs("error   ", stderr);
    vfprintf(stderr, fmt, ap);
    fputc('\n', stderr);
    va_end(ap);
    g_errors++;
}

void sim_warning(const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    fputs("warning ", stderr);
    vfprintf(stderr, fmt, ap);
    fputc('\n', stderr);
    va_end(ap);
    g_warnings++;
}

void sim_info(const char *tag, const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    fprintf(stderr, "%-7s ", tag);
    vfprintf(stderr, fmt, ap);
    fputc('\n', stderr);
    va_end(ap);
}

static ModuleCallbackInterface s_cb;
static Engine s_engine;
static Scenario s_sc;
static int64_t s_time;
static int s_track;
static fract32 s_out[SIM_BLOCK_VALUES], s_in[SIM_BLOCK_VALUES];

/* Load the engine on `track` (0-11) with the 18 starting parameter bytes. Returns 0, or the opzsim exit code. */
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

/* A parameter byte (index 0-17), smoothed from the next block on. */
WS_EXPORT("ws_param") void ws_param(int index, int value)
{
    if (index >= 0 && index < OPZ_NUM_PARAMS) host_set_param(s_track, index, value & 255);
}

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

/* Errors so far (ABI checks): the page shows them. */
WS_EXPORT("ws_errors") int ws_errors(void) { return g_errors; }
