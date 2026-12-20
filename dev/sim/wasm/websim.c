/*
 * websim.c — the host model with one engine linked in, as a WebAssembly reactor for the engine lab (packages/lab)
 * and other in-browser previews (make -C dev/sim wasm). Same host code as opzsim, so the audio is bit-identical.
 *
 * The page calls _initialize, optionally ws_tweak and ws_table for the tweaks and tables, then ws_setup once; then per
 * 64-frame block ws_note / ws_param / ws_track_param / ws_bend for what the player did, ws_block to render, and reads
 * 128 interleaved Q31 values from the returned pointer. Effects read their input from ws_input() (fill it before
 * ws_block). Errors and warnings (the ABI checks) go to a text log: ws_log, ws_log_clear.
 *
 * An instrument's sample pack, when it plays one: ws_sample_data before ws_setup. A genome engine's specimen: ws_genome
 * before ws_setup.
 *
 * Call the reactor's _initialize first. Of the WASI imports only clock_time_get matters (host timing stats): the
 * others can be stubs returning ENOSYS (52), as the host prints nothing and reads no file in this build.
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
#ifndef OPZ_TABLE_COUNT
#define OPZ_TABLE_CELLS 0
#define OPZ_TABLE_DEFAULTS { 0 }
#endif

#if defined(__wasm__)
#define WS_EXPORT(name) __attribute__((export_name(name)))
#else
#define WS_EXPORT(name)
#endif

#define WS_TWEAK_MAX 32 /* OPZ_TWEAK_MAX in opz_tweak.h */

int g_errors, g_warnings, g_verbose;

/* What opz_tweak() and opz_table() read in this build (OPZ_TWEAKS_LIVE): plug.json's values until the page sets
 * them. The tables are one array, each table at its OPZ_TABLE_<NAME>_OFFSET, row by row. */
int32_t opz_tweak_live[WS_TWEAK_MAX] = OPZ_TWEAK_DEFAULTS;
int32_t opz_table_live[OPZ_TABLE_CELLS > 0 ? OPZ_TABLE_CELLS : 1] = OPZ_TABLE_DEFAULTS;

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
static int s_sample_frames;          /* the page's sample (ws_sample_data), 0 none */
static Engine s_engine;
static Scenario s_sc;
static int64_t s_time;
static int s_track;                  /* the engine under test's track */
static Engine s_source;              /* a synth playing into the effect under test (make wasm SOURCE_DIR=...) */
static int s_src_track = -1;         /* its track, or -1 */
static uint8_t s_src_params[OPZ_NUM_PARAMS];
static int s_src_params_set;
#ifndef WS_FX1_NAME
#define WS_FX1_NAME "fx1"
#endif
#ifndef WS_FX2_NAME
#define WS_FX2_NAME "fx2"
#endif
static Engine s_fx[2];               /* zoon effects linked for FX1 and FX2 (make wasm FX1_DIR=... FX2_DIR=...) */
static int s_fx_loaded[2];

/* The track the player's notes, knobs and bend reach, and the voices the page shows: the source synth's when one
 * plays, else the engine's. */
static int play_track(void) { return s_src_track >= 0 && s_engine.is_fx ? s_src_track : s_track; }
static fract32 s_out[SIM_BLOCK_VALUES], s_in[SIM_BLOCK_VALUES];

/* Load the engine on `track` (0-11) with the 18 starting parameter bytes (or NULL for the scenario defaults).
 * Returns 0, or the opzsim exit code (2 engine refused, 1 setup error). Call once per instance. */
WS_EXPORT("ws_setup") int ws_setup(int track, const uint8_t *params)
{
    sim_callbacks_init(&s_cb);
    if (engine_load(&s_engine, "engine", &s_cb)) return 2;
    g_genome = NULL;
    if (track < 0 || track >= SIM_TRACKS) track = s_engine.is_fx ? OPZ_TRACK_FX1 : OPZ_TRACK_LEAD;
    s_track = track;
    scenario_defaults(&s_sc, track);
    s_sc.used[track] = 1;
    s_sc.fx_track = s_engine.is_fx ? track : OPZ_TRACK_FX1;
    s_sc.input = IN_EXTERNAL;
    s_sc.sample = s_sample_frames ? SIM_SAMPLE_SET : SIM_SAMPLE_NONE;
    if (params) memcpy(s_sc.params[track], params, OPZ_NUM_PARAMS);
    Engine *source = NULL;
    if (s_engine.is_fx && s_src_track >= 0) {
        if (engine_load(&s_source, "source", &s_cb)) return 2;
        source = &s_source;
        s_sc.used[s_src_track] = 1;
        if (s_src_params_set) memcpy(s_sc.params[s_src_track], s_src_params, OPZ_NUM_PARAMS);
    }
    /* no note log: only scenarios' `expect note` read it, and in a session it would grow (and grow memory) forever */
    host_note_log(0);
    return host_setup(&s_engine, source, &s_sc, 1) ? 1 : 0;
}

/* Before ws_setup: a genome engine's 32 bytes (dev/sdk/include/opz_genome.h), which the page writes at the returned
 * pointer; ws_setup writes them into the engine's genome block before its initModule (and fails, 2, when it has
 * none). Not called: the engine plays its reference genome. */
static uint8_t s_genome[32];
WS_EXPORT("ws_genome") uint8_t *ws_genome(void)
{
    g_genome = s_genome;
    return s_genome;
}

/* 1 when the engine under test has a genome block, valid after ws_setup. */
WS_EXPORT("ws_has_genome") int ws_has_genome(void) { return s_engine.genome != NULL; }

/* Before ws_setup: the instrument tracks' sample pack, `frames` of 16-bit mono at 44.1 kHz (at most 6 s, the rest
 * dropped) the page writes at the returned pointer, served by getSample as `sample file` is; 0 frames: no pack. */
WS_EXPORT("ws_sample_data") int16_t *ws_sample_data(int frames)
{
    int16_t *x = sim_sample_store(frames);
    s_sample_frames = sim_sample_frames();
    return s_sample_frames ? x : NULL;
}

/* The frames of that sample (after the 6 s cap), 0 none. */
WS_EXPORT("ws_sample_frames") int ws_sample_frames(void) { return s_sample_frames; }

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

/* ---- tables -------------------------------------------------------------------------------------------------- */

/* The cells of every table (plug.json "tables"), the size of the live table. */
WS_EXPORT("ws_table_cells") int ws_table_cells(void) { return OPZ_TABLE_CELLS; }

/* Set one cell: `cell` = the table's offset + row x columns + column (the page computes it and clamps the value to the
 * column's min..max). The engine reads it at its next opz_table(). */
WS_EXPORT("ws_table") void ws_table(int cell, int value)
{
    if (cell >= 0 && cell < OPZ_TABLE_CELLS) opz_table_live[cell] = value;
}

WS_EXPORT("ws_table_get") int ws_table_get(int cell)
{
    return cell >= 0 && cell < OPZ_TABLE_CELLS ? opz_table_live[cell] : 0;
}

/* ---- what the player does ------------------------------------------------------------------------------------- */

static void track_note(int track, int note, int velocity, int live)
{
    if (track < 0 || track >= SIM_TRACKS) return;
    SimEvent ev;
    memset(&ev, 0, sizeof ev);
    ev.time = s_time;
    ev.track = track;
    ev.note = note & 127;
    ev.velocity = velocity > 127 ? 127 : velocity < 0 ? 0 : velocity;
    ev.type = ev.velocity > 0 ? EV_NOTE_ON : EV_NOTE_OFF;
    ev.id = track * 128 + (note & 127) + 1;   /* one sounding note per key and track */
    ev.live = live;
    host_event(&s_sc, &ev);
}

/* A note on (velocity > 0) or off (velocity 0) on any track (0-11), at the next block, as a live key: on FX1/FX2 an
 * effect's notes (TE's delay and fdn reverb take them as the FX timing). */
WS_EXPORT("ws_track_note") void ws_track_note(int track, int note, int velocity)
{
    track_note(track, note, velocity, 1);
}

/* ---- the tape's step grid (the lab's 16 steps) ------------------------------------------------------------- */

/* A note per step (-1 none) played on the tape track while the sequencer runs: each step's note starts with the step
 * and ends with it, as a one-step note of the OP-Z's sequencer. */
static int s_grid[16] = { -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1 };
static int s_grid_step = -1, s_grid_note = -1;

WS_EXPORT("ws_tape_step") void ws_tape_step(int step, int note)
{
    if (step >= 0 && step < 16) s_grid[step] = note >= 0 && note < 128 ? note : -1;
}

/* The step the sequencer plays (0-15), or -1 while it is stopped. */
WS_EXPORT("ws_seq_step") int ws_seq_step(void) { return g_seq.playing ? g_seq.step : -1; }

static void grid_block(void)
{
    int step = g_seq.playing ? g_seq.step : -1;
    if (step == s_grid_step) return;
    if (s_grid_note >= 0) track_note(OPZ_TRACK_TAPE, s_grid_note, 0, 0);
    s_grid_note = step >= 0 ? s_grid[step] : -1;
    if (s_grid_note >= 0) track_note(OPZ_TRACK_TAPE, s_grid_note, 100, 0);
    s_grid_step = step;
}

/* A note on the engine's track, or the source synth's when one plays. */
WS_EXPORT("ws_note") void ws_note(int note, int velocity) { ws_track_note(play_track(), note, velocity); }

/* A parameter byte (index 0-17) of the engine's track (or the source synth's), smoothed from the next block on. */
WS_EXPORT("ws_param") void ws_param(int index, int value)
{
    if (index >= 0 && index < OPZ_NUM_PARAMS) host_set_param(play_track(), index, value & 255);
}

/* A synth engine linked into this module (make wasm SOURCE_DIR=..., opz wasm --source) plays `track` (bass, lead,
 * arp or chord: 4-7) with these 18 bytes (or NULL for the defaults) into the effect under test: its sends feed
 * FX1/FX2, its dry sound the mix, as on the OP-Z. Call before ws_setup. 0, -1 without a linked source, -2 for
 * another track. */
WS_EXPORT("ws_source") int ws_source(int track, const uint8_t *params)
{
    if (!engine_linked("source")) return -1;
    if (track < OPZ_TRACK_BASS || track > OPZ_TRACK_CHORD) return -2;
    s_src_track = track;
    s_src_params_set = params != NULL;
    if (params) memcpy(s_src_params, params, OPZ_NUM_PARAMS);
    return 0;
}

/* The source synth's track, or -1 when none plays. */
WS_EXPORT("ws_source_track") int ws_source_track(void) { return s_engine.is_fx ? s_src_track : -1; }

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
 * the OS chain's state (delay and reverb lines, filters, master) cleared, so no tail rings on. The engine's own state
 * (an effect under test's buffer) is left alone. */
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
    if (s_grid_note >= 0) track_note(OPZ_TRACK_TAPE, s_grid_note, 0, 0);   /* the tape grid starts its step again */
    s_grid_note = s_grid_step = -1;
    host_chain(g_chain);
    host_fx_engines_restart();   /* the zoon effects on FX1/FX2 start again: no tail either */
}

/* Pitch bend of any track in cents, -200..200: FX1/FX2's reaches their effect (delay, reverb, dist and crush read
 * it). */
WS_EXPORT("ws_track_bend") void ws_track_bend(int track, int cents)
{
    if (track >= 0 && track < SIM_TRACKS) g_tracks[track].bend = cents < -200 ? -200 : cents > 200 ? 200 : cents;
}

/* Pitch bend of the engine's track (or the source synth's) in cents, -200..200. */
WS_EXPORT("ws_bend") void ws_bend(int cents)
{
    g_tracks[play_track()].bend = cents < -200 ? -200 : cents > 200 ? 200 : cents;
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

/* The instrument tracks marked for tape (bit n = track n, default all): they feed an effect under test on tape, and
 * its ducker ducks their dry signal and sends (with the chain on). */
WS_EXPORT("ws_tape_mask") void ws_tape_mask(int mask)
{
    s_sc.tape_mask = mask & 0xff;
    host_set_tape_mask(mask);
}

/* The tape ducker the effect under test left (Q31, as sequencerSetValue(1) got it). */
WS_EXPORT("ws_tape_ducker") int ws_tape_ducker(void) { return g_seq.ducker; }

/* The sequencer's transport: play from the first step (1) or stop (0), as the OS's play key; ws_playing reads it. */
WS_EXPORT("ws_transport") void ws_transport(int play) { sim_seq_transport(play != 0, s_time); }
WS_EXPORT("ws_playing") int ws_playing(void) { return g_seq.playing; }

/* Sequencer tempo in BPM (the tempo key, the LFO's sync, the delay). */
WS_EXPORT("ws_tempo") void ws_tempo(int bpm)
{
    s_sc.tempo = bpm;
    host_set_tempo(bpm);
}

/* The project's swing byte (127 none): the arpeggiator's notes in odd sixteenths. */
WS_EXPORT("ws_swing") void ws_swing(int byte)
{
    s_sc.swing = byte;
    host_set_swing(byte);
}

/* The effect FX1 (8) or FX2 (9) runs, by TE's plug id: FX1 34 delay (default), 35 reverb, 99 dist, 109 crush,
 * 43 fdn reverb, 13 chorus2; FX2 the same without delay (default 43). Its tail is cleared and the track gets the
 * model's bytes (ws_fx_model_bytes), as picking the plug on the OP-Z applies its preset; ws_track_param after it to
 * change them. 0, or -1 when the OP-Z does not offer it there (nothing changes). Call after ws_setup. */
WS_EXPORT("ws_fx_model") int ws_fx_model(int track, int plug)
{
    int r = host_set_fx_model(track, plug);
    if (!r) s_sc.fx_model[track - OPZ_TRACK_FX1] = plug;
    return r;
}

/* FX1 (8) or FX2 (9) runs the zoon effect linked for it (make wasm FX1_DIR=/FX2_DIR=, opz wasm --fx1/--fx2)
 * instead of its model, with its plug flags (0x20 squared sends): init with the track, its buffer capped at the
 * track's pool. The track keeps its bytes: give it the engine's preset with ws_track_param. ws_fx_model puts a
 * model back. Call after ws_setup. 0, -1 when no effect is linked for that track, -2 for another track or the
 * engine under test's, -3 when the linked engine is refused (ws_log). */
WS_EXPORT("ws_fx_engine") int ws_fx_engine(int track, int flags)
{
    if (track != OPZ_TRACK_FX1 && track != OPZ_TRACK_FX2) return -2;
    int k = track - OPZ_TRACK_FX1;
    if (!engine_linked(k ? "fx2" : "fx1")) return -1;
    if (!s_fx_loaded[k]) {
        if (engine_load(&s_fx[k], k ? "fx2" : "fx1", &s_cb) || !s_fx[k].is_fx) return -3;
        snprintf(s_fx[k].name, sizeof s_fx[k].name, "%s", k ? WS_FX2_NAME : WS_FX1_NAME);
        s_fx_loaded[k] = 1;
    }
    return host_set_fx_engine(track, &s_fx[k], flags) ? -2 : 0;
}

/* The buffer the zoon effect on FX1 (8) or FX2 (9) asked for (memRequest, bytes; it got at most the track's pool),
 * or -1 when the track runs a model. */
WS_EXPORT("ws_fx_engine_mem") int ws_fx_engine_mem(int track)
{
    if (track != OPZ_TRACK_FX1 && track != OPZ_TRACK_FX2) return -1;
    int k = track - OPZ_TRACK_FX1;
    return g_mixer.fx_engine[k] && s_fx_loaded[k] ? (int)s_fx[k].mem_request : -1;
}

/* The 18 bytes that effect starts with on FX1/FX2 (a project's, or TE's preset for dist and crush), or NULL for a
 * plug that is not a model. A pointer: the page reads them into its knobs, and a reset calls ws_fx_model again. */
WS_EXPORT("ws_fx_model_bytes") const uint8_t *ws_fx_model_bytes(int plug) { return sim_fx_bytes(plug); }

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

/* External audio (a loop) for the next block: 128 interleaved Q31 values the page fills before each ws_block. It
 * plays in the lead track's place, added to the lead's voices (the engine's, or a source synth's): with the chain on
 * through the lead's filter, sends to FX1/FX2, pan and level as a track on the OP-Z; without it, an effect under test
 * processes it and an instrument's output adds it. Cleared after each block, so a loop that stops goes silent. The
 * same buffer as ws_input. */
WS_EXPORT("ws_loop_input") fract32 *ws_loop_input(void) { return s_in; }

/* Render one block; returns 128 interleaved Q31 values. */
WS_EXPORT("ws_block") const fract32 *ws_block(void)
{
    fract32 l[OPZ_BLOCK_FRAMES], r[OPZ_BLOCK_FRAMES];
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        l[i] = s_in[2 * i];
        r[i] = s_in[2 * i + 1];
    }
    memset(s_in, 0, sizeof s_in);
    sim_seq_clock(s_time);
    grid_block();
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
WS_EXPORT("ws_voice_count") int ws_voice_count(void) { return g_tracks[play_track()].nvoices; }
WS_EXPORT("ws_voices_active") int ws_voices_active(void) { return g_host.active; }

/* Voice v of the engine's track: envelope level (Q31), stage (0 idle .. 5 fade), note; -1 when out of range. */
WS_EXPORT("ws_voice_level") int ws_voice_level(int v)
{
    return v >= 0 && v < g_tracks[play_track()].nvoices ? g_tracks[play_track()].voices[v].env.level : -1;
}

WS_EXPORT("ws_voice_stage") int ws_voice_stage(int v)
{
    const Voice *x = v >= 0 && v < g_tracks[play_track()].nvoices ? &g_tracks[play_track()].voices[v] : NULL;
    return x ? (x->active ? x->env.stage : 0) : -1;
}

WS_EXPORT("ws_voice_note") int ws_voice_note(int v)
{
    const Voice *x = v >= 0 && v < g_tracks[play_track()].nvoices ? &g_tracks[play_track()].voices[v] : NULL;
    return x && x->active ? x->note : -1;
}

