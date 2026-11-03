/*
 * host.c — the block loop: parameter smoothing, voices, instruments adding into a shared track buffer, the effect on
 * its FX track (separate in/out buffers, master in place), and the ABI checks around every engine call.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "host.h"

Track g_tracks[SIM_TRACKS];
HostStats g_host;
const char *volatile g_call;
volatile int g_call_master;

/* Voices per instrument track (kick, snare, perc, sample, bass, lead, arp, chord). */
static const int k_voices[SIM_INSTR_TRACKS] = { 2, 2, 2, 2, 2, 3, 2, 4 };
/* Large-buffer pools of FX1, FX2, tape, master. */
static const uint32_t k_pools[4] = { OPZ_FX1_POOL_BYTES, OPZ_FX2_POOL_BYTES, OPZ_TAPE_POOL_BYTES,
                                     OPZ_MASTER_POOL_BYTES };

#define STATE_FILL     0x5a       /* the OS does not clear state areas: start from a pattern */
#define MEM_FILL       0x5a
#define FX_OUT_FILL    0x5a5a5a5a
#define PROBE          0x01000000 /* the add check's probe buffers start at +PROBE and -PROBE */
#define INIT_MAX_BYTES 4096       /* an effect's init runs with interrupts masked */

static Engine *s_e;
static int s_check_add;
static uint8_t *s_fx_state;
static uint8_t *s_fx_mem;
static uint8_t s_scratch[SIM_SCRATCH_BYTES];
static uint32_t s_in_phase, s_in_inc, s_rng_l = 0x12345678u, s_rng_r = 0x9e3779b9u;
static fract32 s_in_amp;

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

static void check_guard(uint8_t *p, int bytes, const char *fn)
{
    for (int i = 0; i < SIM_GUARD_BYTES; i++)
        if (p[bytes + i] != (uint8_t)(0xc3 ^ i)) {
            ONCE_ERROR("%s: %s wrote byte %d of its state, past the %d-byte area (the OS's own data follows)", s_e->name,
                       fn, bytes + i, bytes);
            for (int k = 0; k < SIM_GUARD_BYTES; k++) p[bytes + k] = (uint8_t)(0xc3 ^ k);
            return;
        }
}

static uint32_t s_params_copy[OPZ_NUM_PARAMS];

static void params_before(const uint32_t *params) { memcpy(s_params_copy, params, sizeof s_params_copy); }

static void params_after(uint32_t *params, const char *fn)
{
    if (memcmp(s_params_copy, params, sizeof s_params_copy)) {
        ONCE_ERROR("%s: %s wrote into params (read-only: the OS reuses them for the next track)", s_e->name, fn);
        memcpy(params, s_params_copy, sizeof s_params_copy);
    }
}

/* ---- pitch ------------------------------------------------------------------------------------------------------ */

/* render's pitch word: Q32 phase increment at 44.1 kHz of the note bent by `cents`. Drum tracks: the unity rate
 * 1024, moved by the bend only. */
static uint32_t note_pitch(int track, int note, int cents)
{
    if (track < 4) return (uint32_t)(OPZ_DRUM_UNITY_PITCH * sim_exp2(cents / 1200.0) + 0.5);
    double inc = 440.0 * sim_exp2((note - 69) / 12.0 + cents / 1200.0) * 4294967296.0 / OPZ_SAMPLE_RATE + 0.5;
    return inc >= 4294967295.0 ? 0xffffffffu : (uint32_t)inc;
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

int host_setup(Engine *e, const Scenario *sc, int check_add)
{
    s_e = e;
    s_check_add = check_add;
    g_host.unchanged = 1;
    g_sample_loaded = sc->sample;
    s_in_amp = q31(sc->in_amp);
    s_in_inc = (uint32_t)(sc->in_f0 * 4294967296.0 / OPZ_SAMPLE_RATE + 0.5);

    for (int t = 0; t < SIM_TRACKS; t++) {
        Track *tr = &g_tracks[t];
        for (int i = 0; i < OPZ_NUM_PARAMS; i++) {
            tr->bytes[i] = sc->params[t][i];
            tr->target[i] = tr->current[i] = opz_param_from_byte(tr->bytes[i]);
        }
        if (!e->is_fx && t < SIM_INSTR_TRACKS && sc->used[t]) {
            tr->nvoices = k_voices[t];
            for (int v = 0; v < tr->nvoices; v++) tr->voices[v].state = alloc_state(OPZ_VOICE_STATE_BYTES);
        }
    }
    if (!e->is_fx) {
        for (int t = OPZ_TRACK_FX1; t < SIM_TRACKS; t++)
            if (sc->used[t]) sim_warning("track %s: the engine is an instrument; its lines are ignored", track_name(t));
        return 0;
    }
    for (int t = 0; t < SIM_INSTR_TRACKS; t++)
        if (sc->used[t]) sim_warning("track %s: the engine is an effect; its lines are ignored", track_name(t));
    if (sc->fx_track < OPZ_TRACK_FX1) {
        sim_error("an effect plays on fx1, fx2, tape or master, not %s", track_name(sc->fx_track));
        return -1;
    }
    uint32_t pool = k_pools[sc->fx_track - OPZ_TRACK_FX1], req = e->mem_request;
    if (req > pool) {
        sim_warning("%s: asks for %u bytes of buffer, more than the %s pool (%u): it gets %u", e->name, req,
                    track_name(sc->fx_track), pool, pool);
        req = pool;
    }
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
        sim_warning("%s: init wrote %u bytes of its buffer; the OS masks interrupts during an effect's init: clear "
                    "delay lines a piece per block in renderFX", e->name, touched);
    if (ns > 1e6) sim_warning("%s: init took %.0f us of host time with interrupts masked on the device", e->name, ns / 1e3);
    return 0;
}

void host_set_param(int track, int index, int byte)
{
    g_tracks[track].bytes[index] = (uint8_t)byte;
    g_tracks[track].target[index] = opz_param_from_byte((uint8_t)byte);
}

/* ---- voices ----------------------------------------------------------------------------------------------------- */

static void start_note(int t, Voice *v, int note, int id, int vel, int64_t time)
{
    Track *tr = &g_tracks[t];
    v->active = 1;
    v->note = note;
    v->id = id;
    v->started = time;
    v->pending = 0;
    v->pitch = note_pitch(t, note, tr->bend);
    sim_env_note_on(&v->env);
    params_before(tr->current);
    g_call = "onNoteOn";
    s_e->onNoteOn(note, (uint8_t)vel, v->state, tr->current);
    g_call = NULL;
    params_after(tr->current, "onNoteOn");
    check_guard(v->state, OPZ_VOICE_STATE_BYTES, "onNoteOn");
}

static Voice *alloc_voice(Track *tr)
{
    Voice *best = NULL;
    for (int i = 0; i < tr->nvoices; i++)
        if (!tr->voices[i].active) return &tr->voices[i];
    for (int i = 0; i < tr->nvoices; i++)          /* the oldest released voice */
        if (!tr->voices[i].env.gate && (!best || tr->voices[i].started < best->started)) best = &tr->voices[i];
    if (!best)
        for (int i = 0; i < tr->nvoices; i++)
            if (!best || tr->voices[i].started < best->started) best = &tr->voices[i];
    g_host.stolen++;
    return best;
}

static void instrument_note_on(const Scenario *sc, const SimEvent *ev)
{
    int t = ev->track;
    Track *tr = &g_tracks[t];
    int style = tr->bytes[OPZ_P_NOTE_STYLE];
    Voice *v;
    if (t >= OPZ_TRACK_BASS && style >= 171 && tr->voices[0].active && tr->voices[0].env.gate &&
        tr->voices[0].env.stage != OPZ_STAGE_IDLE) {
        /* legato: the sounding voice only moves to the new pitch; no onNoteOn, no new attack */
        tr->voices[0].note = ev->note;
        tr->voices[0].id = ev->id;
        return;
    }
    v = t >= OPZ_TRACK_BASS && style >= 86 ? &tr->voices[0] : alloc_voice(tr);   /* mono, legato: the first voice */
    if (!v->initialized) {                       /* the voice's first note on this plug */
        memset(s_scratch, 0xa5, sizeof s_scratch);
        uint32_t pack = sc->sample ? SIM_SAMPLE_PACK_ID : 0;
        g_call = "init";
        s_e->init(v->state, (uint32_t)t, pack, (void *)(uintptr_t)pack, s_scratch);
        g_call = NULL;
        check_guard(v->state, OPZ_VOICE_STATE_BYTES, "init");
        v->initialized = 1;
    }
    if (v->active && v->env.stage != OPZ_STAGE_IDLE) {
        sim_env_fade(&v->env);                   /* fade the busy voice; the note starts when it is idle */
        v->pending = 1;
        v->pending_note = ev->note;
        v->pending_id = ev->id;
        v->pending_vel = ev->velocity;
        v->started = ev->time;
    } else {
        start_note(t, v, ev->note, ev->id, ev->velocity, ev->time);
    }
    int used = 0;
    for (int i = 0; i < tr->nvoices; i++) used += tr->voices[i].active;
    if (used > tr->max_used) tr->max_used = used;
}

static void held_remove(Track *tr, int note)
{
    for (int i = 0; i < tr->nheld; i++)
        if (tr->held[i] == note) {
            memmove(&tr->held[i], &tr->held[i + 1], sizeof(int) * (size_t)(tr->nheld - i - 1));
            tr->nheld--;
            return;
        }
}

void host_event(const Scenario *sc, const SimEvent *ev)
{
    Track *tr = &g_tracks[ev->track];
    int fx_track = s_e->is_fx && ev->track == sc->fx_track;
    int inst_track = !s_e->is_fx && ev->track < SIM_INSTR_TRACKS && tr->nvoices;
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
        sim_seq_transport(ev->value, ev->time);
        break;
    case EV_NOTE_ON:
        if (!fx_track && !inst_track) break;
        memcpy(tr->current, tr->target, sizeof tr->current);   /* a note-on latches all 18 parameters */
        if (inst_track) {
            instrument_note_on(sc, ev);
        } else {
            if (tr->nheld < 16) tr->held[tr->nheld++] = ev->note;
            params_before(tr->current);
            g_call = "onNoteOn";
            s_e->onNoteOn(ev->note, (uint8_t)ev->velocity, s_fx_state, tr->current);
            g_call = NULL;
            params_after(tr->current, "onNoteOn");
            check_guard(s_fx_state, OPZ_FX_STATE_BYTES, "onNoteOn");
        }
        break;
    case EV_NOTE_OFF:
        if (inst_track) {
            for (int i = 0; i < tr->nvoices; i++) {
                Voice *v = &tr->voices[i];
                if (v->pending && v->pending_id == ev->id) v->pending = 0;
                if (v->active && v->id == ev->id) {
                    g_call = "onNoteOff";
                    s_e->onNoteOff(ev->note, v->state);
                    g_call = NULL;
                    check_guard(v->state, OPZ_VOICE_STATE_BYTES, "onNoteOff");
                    sim_env_note_off(&v->env);
                }
            }
        } else if (fx_track) {
            held_remove(tr, ev->note);
            if (tr->nheld) {   /* another note is still held: the OS re-sends it, velocity 0 and no params */
                g_call = "onNoteOn (re-sent held note, params = NULL)";
                s_e->onNoteOn(tr->held[tr->nheld - 1], 0, s_fx_state, NULL);
            } else {
                g_call = "onNoteOff";
                s_e->onNoteOff(ev->note, s_fx_state);
            }
            g_call = NULL;
            check_guard(s_fx_state, OPZ_FX_STATE_BYTES, "onNoteOn/onNoteOff");
        }
        break;
    }
}

/* ---- rendering -------------------------------------------------------------------------------------------------- */

static void call_render(fract32 *out, Voice *v, uint32_t pitch, int32_t slope, Track *tr)
{
    params_before(tr->current);
    g_call = "render";
    s_e->render(out, pitch, slope, v->state, tr->current, (ADSR *)&v->env);
    g_call = NULL;
    params_after(tr->current, "render");
}

static int saturated(fract32 x) { return x == INT32_MAX || x == INT32_MIN; }

static void render_voice(int t, Voice *v)
{
    Track *tr = &g_tracks[t];
    uint32_t end = note_pitch(t, v->note, tr->bend);
    int32_t slope = (int32_t)(end - v->pitch) >> 6;
    if (s_check_add) {
        /* Render from the same state into +PROBE and -PROBE buffers, then for real into the track buffer: an engine
         * that adds into out gives the same contribution three times. */
        static uint8_t save[OPZ_VOICE_STATE_BYTES + SIM_GUARD_BYTES];
        fract32 a[SIM_BLOCK_VALUES], b[SIM_BLOCK_VALUES], before[SIM_BLOCK_VALUES];
        SimEnv env = v->env;
        memcpy(save, v->state, sizeof save);
        for (int i = 0; i < SIM_BLOCK_VALUES; i++) a[i] = PROBE, b[i] = -PROBE;
        call_render(a, v, v->pitch, slope, tr);
        memcpy(v->state, save, sizeof save);
        v->env = env;
        call_render(b, v, v->pitch, slope, tr);
        memcpy(v->state, save, sizeof save);
        v->env = env;
        memcpy(before, tr->buf, sizeof before);
        double t0 = now_ns();
        call_render(tr->buf, v, v->pitch, slope, tr);
        g_host.inst_ns += now_ns() - t0;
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
                           "buffer)", s_e->name);
            else
                ONCE_ERROR("%s: render gave different output from the same state and envelope: keep per-voice data "
                           "in state, not in globals (one copy of the code serves every voice)", s_e->name);
        }
    } else {
        double t0 = now_ns();
        call_render(tr->buf, v, v->pitch, slope, tr);
        g_host.inst_ns += now_ns() - t0;
    }
    check_guard(v->state, OPZ_VOICE_STATE_BYTES, "render");
    v->pitch = end;
    if (v->env.stage == OPZ_STAGE_IDLE) {          /* the host frees the voice, or starts the note waiting for it */
        if (v->pending) start_note(t, v, v->pending_note, v->pending_id, v->pending_vel, v->started);
        else v->active = 0;
    }
}

static void smooth(Track *tr)
{
    /* params 0-11 move 1/64 of the way per block, 12-17 jump */
    for (int i = 0; i < OPZ_NUM_PARAMS; i++) {
        uint32_t w = tr->current[i], t = tr->target[i];
        tr->current[i] = i < 12 ? 63 * (w >> 6) + (t >> 6) + (t >> 25) : t;
    }
}

void host_block(const Scenario *sc, int64_t t0, fract32 *l, fract32 *r)
{
    for (int t = 0; t < SIM_TRACKS; t++) smooth(&g_tracks[t]);

    if (!s_e->is_fx) {
        int active = 0;
        for (int t = 0; t < SIM_INSTR_TRACKS; t++) {
            Track *tr = &g_tracks[t];
            if (!tr->nvoices) continue;
            memset(tr->buf, 0, sizeof tr->buf);
            for (int v = 0; v < tr->nvoices; v++)
                if (tr->voices[v].active) {
                    render_voice(t, &tr->voices[v]);
                    g_host.voice_blocks++;
                }
            for (int v = 0; v < tr->nvoices; v++) active += tr->voices[v].active;
            for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
                l[i] = opz_add_q31(l[i], tr->buf[2 * i]);
                r[i] = opz_add_q31(r[i], tr->buf[2 * i + 1]);
            }
        }
        g_host.active = active;
        return;
    }

    if (sc->input != IN_EXTERNAL) gen_input(sc, t0, l, r);
    Track *ft = &g_tracks[sc->fx_track];
    int master = sc->fx_track == OPZ_TRACK_MASTER;
    fract32 bend = ft->bend >= 200 ? SIM_FULL : (fract32)((int64_t)ft->bend * 2147483647 / 200);
    fract32 in[SIM_BLOCK_VALUES], copy[SIM_BLOCK_VALUES], out[SIM_BLOCK_VALUES];
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        in[2 * i] = l[i];
        in[2 * i + 1] = r[i];
    }
    memcpy(copy, in, sizeof copy);
    for (int i = 0; i < SIM_BLOCK_VALUES; i++) out[i] = (fract32)FX_OUT_FILL;
    params_before(ft->current);
    double ts = now_ns();
    g_call = "renderFX";
    g_call_master = master;
    s_e->renderFX(ft->current, bend, s_fx_state, in, master ? NULL : out, sc->gain);   /* master: in place */
    g_call = NULL;
    g_host.fx_ns += now_ns() - ts;
    g_host.fx_blocks++;
    params_after(ft->current, "renderFX");
    check_guard(s_fx_state, OPZ_FX_STATE_BYTES, "renderFX");
    const fract32 *res = master ? in : out;
    if (!master) {
        int unwritten = 0;
        for (int i = 0; i < SIM_BLOCK_VALUES; i++) unwritten += out[i] == (fract32)FX_OUT_FILL;
        if (unwritten)
            ONCE_ERROR("%s: renderFX left %d of the %d values of out unwritten; it must write all of them (out does "
                       "not hold the input)", s_e->name, unwritten, SIM_BLOCK_VALUES);
        if (memcmp(copy, in, sizeof copy)) ONCE_ERROR("%s: renderFX wrote into in (read-only on fx1, fx2 and tape)", s_e->name);
    }
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        l[i] = res[2 * i];
        r[i] = res[2 * i + 1];
    }
    if (memcmp(copy, res, sizeof copy)) g_host.unchanged = 0;
}
