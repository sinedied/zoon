/*
 * scenario.c — the `.scn` scenario format: one directive per line, `#` starts a comment. dev/sim/README.md has the
 * reference; steps are sixteenth notes at the scenario tempo and may be fractional.
 */
#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

#include "host.h"

static const char *k_tracks[SIM_TRACKS] = { "kick", "snare", "perc", "sample", "bass", "lead",
                                             "arp",  "chord", "fx1",  "fx2",    "tape", "master" };
static const char *k_params[OPZ_NUM_PARAMS] = { "p1",        "p2",       "attack",    "decay",      "sustain",
                                                 "release",   "fx1",      "fx2",       "filter",     "resonance",
                                                 "pan",       "level",    "portamento", "lfo_depth", "lfo_speed",
                                                 "lfo_target", "lfo_shape", "note_style" };

const char *track_name(int t) { return t >= 0 && t < SIM_TRACKS ? k_tracks[t] : "?"; }

int track_from_name(const char *s)
{
    for (int i = 0; i < SIM_TRACKS; i++)
        if (!strcasecmp(s, k_tracks[i])) return i;
    char *end;
    long n = strtol(s, &end, 10);
    return !*end && n >= 1 && n <= SIM_TRACKS ? (int)n - 1 : -1;
}

static int param_from_name(const char *s)
{
    for (int i = 0; i < OPZ_NUM_PARAMS; i++)
        if (!strcasecmp(s, k_params[i])) return i;
    char *end;
    long n = strtol(s, &end, 10);
    return !*end && n >= 0 && n < OPZ_NUM_PARAMS ? (int)n : -1;
}

/* MIDI note number or a name: C4 = 60, A#3, Eb2, C-1 = 0. */
static int note_from_name(const char *s)
{
    char *end;
    long n = strtol(s, &end, 10);
    if (!*end) return n >= 0 && n <= 127 ? (int)n : -1;
    static const int base[7] = { 9, 11, 0, 2, 4, 5, 7 };   /* A..G */
    int c = toupper((unsigned char)s[0]);
    if (c < 'A' || c > 'G') return -1;
    int v = base[c - 'A'];
    s++;
    if (*s == '#') { v++; s++; } else if (*s == 'b') { v--; s++; }
    long oct = strtol(s, &end, 10);
    if (end == s || *end) return -1;
    v += (int)(oct + 1) * 12;
    return v >= 0 && v <= 127 ? v : -1;
}

static int num(const char *s, double *out)
{
    char *end;
    *out = strtod(s, &end);
    return end != s && !*end;
}

static int byte(const char *s, int *out)
{
    double v;
    if (!num(s, &v) || v < 0 || v > 255 || v != (int)v) return -1;
    *out = (int)v;
    return 0;
}

static int64_t at_step(const Scenario *sc, double step) { return (int64_t)(step * sc->step_frames + 0.5); }

static void *grow(void *p, int *cap, int n, size_t size)
{
    if (n < *cap) return p;
    *cap = *cap ? *cap * 2 : 16;
    return realloc(p, size * (size_t)*cap);
}

static SimEvent *new_event(Scenario *sc, int type, int track, int64_t time, int order)
{
    sc->events = grow(sc->events, &sc->cap_events, sc->nevents, sizeof(SimEvent));
    SimEvent *e = &sc->events[sc->nevents];
    memset(e, 0, sizeof *e);
    e->seq = sc->nevents++;
    e->type = type;
    e->track = track;
    e->time = time;
    e->order = order;
    return e;
}

static int cmp_event(const void *a, const void *b)
{
    const SimEvent *x = a, *y = b;
    if (x->time != y->time) return x->time < y->time ? -1 : 1;
    if (x->order != y->order) return x->order - y->order;
    return x->seq - y->seq;
}

void scenario_defaults(Scenario *sc, int default_track)
{
    memset(sc, 0, sizeof *sc);
    sc->tempo = 120;
    sc->steps = 16;
    sc->tail = 1.0;
    sc->gain = SIM_FULL;
    sc->input = IN_SILENCE;
    sc->fx_track = default_track >= OPZ_TRACK_FX1 ? default_track : OPZ_TRACK_FX1;
    for (int g = 0; g < 4; g++) sc->mixer[g] = -1;
    sc->fx_model[0] = sc->fx_model[1] = -1;
    sc->tape_mask = (1 << SIM_INSTR_TRACKS) - 1;
    sc->swing = 127;
    for (int t = 0; t < SIM_TRACKS; t++) {
        sc->params[t][OPZ_P_SUSTAIN] = 255;
        sc->params[t][OPZ_P_FILTER] = 128;
        sc->params[t][OPZ_P_PAN] = 128;
        sc->params[t][OPZ_P_LEVEL] = 200;
        sc->params[t][OPZ_P_LFO_DEPTH] = 128;   /* TE's "no LFO": depth 128 (off), speed 100, target 255, shape 0 */
        sc->params[t][OPZ_P_LFO_SPEED] = 100;
        sc->params[t][OPZ_P_LFO_TARGET] = 255;
        sc->note_length[t] = -1;
    }
    /* the arp track's page is the arpeggiator: TE's arp sounds ship speed 127 (1/16), manual, style 1, range 0 */
    sc->params[OPZ_TRACK_ARP][OPZ_P_LFO_DEPTH] = 127;
    sc->params[OPZ_TRACK_ARP][OPZ_P_LFO_SPEED] = 0;
    sc->params[OPZ_TRACK_ARP][OPZ_P_LFO_TARGET] = 0;
    sc->params[OPZ_TRACK_ARP][OPZ_P_LFO_SHAPE] = 0;
    sc->step_frames = OPZ_SAMPLE_RATE * 15.0 / sc->tempo;
}

#define FAIL(...) do { fprintf(stderr, "error   %s:%d: ", path, line); fprintf(stderr, __VA_ARGS__); \
                       fputc('\n', stderr); ok = 0; goto done; } while (0)
#define NEED(n) do { if (argc != (n)) FAIL("%s takes %d argument(s)", argv[0], (n) - 1); } while (0)

int genome_parse(const char *hex, uint8_t out[32])
{
    if (strlen(hex) != 64) return -1;
    for (int i = 0; i < 64; i++) {
        char c = hex[i];
        int v = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
        if (v < 0) return -1;
        if (i & 1) out[i >> 1] = (uint8_t)(out[i >> 1] | v);
        else out[i >> 1] = (uint8_t)(v << 4);
    }
    return 0;
}

int scenario_genome(const char *path, uint8_t out[32])
{
    FILE *f = fopen(path, "r");
    if (!f) return 0;
    char buf[2048];
    int found = 0;
    while (fgets(buf, sizeof buf, f)) {
        char *hash = strchr(buf, '#'), *tok;
        if (hash) *hash = 0;
        if (!(tok = strtok(buf, " \t\r\n")) || strcmp(tok, "genome")) continue;
        tok = strtok(NULL, " \t\r\n");
        found = tok && !genome_parse(tok, out) ? 1 : -1;
    }
    fclose(f);
    return found;
}

int scenario_load(Scenario *sc, const char *path, int default_track)
{
    scenario_defaults(sc, default_track);
    snprintf(sc->path, sizeof sc->path, "%s", path);
    FILE *f = fopen(path, "r");
    if (!f) {
        fprintf(stderr, "error   cannot open scenario %s\n", path);
        return -1;
    }
    char **lines = NULL;
    int nlines = 0, cap = 0, ok = 1, line = 0;
    char buf[2048];
    while (fgets(buf, sizeof buf, f)) {
        lines = grow(lines, &cap, nlines, sizeof(char *));
        lines[nlines++] = strdup(buf);
    }
    fclose(f);

    /* the tempo first: every step position depends on it */
    for (int i = 0; i < nlines; i++) {
        double bpm;
        char tmp[2048], *tok;
        snprintf(tmp, sizeof tmp, "%s", lines[i]);
        if ((tok = strtok(tmp, " \t\r\n")) && !strcmp(tok, "tempo") && (tok = strtok(NULL, " \t\r\n")) &&
            num(tok, &bpm) && bpm >= 20 && bpm <= 400)
            sc->tempo = bpm;
    }
    sc->step_frames = OPZ_SAMPLE_RATE * 15.0 / sc->tempo;
    g_seq.bpm = sc->tempo;

    int track = default_track, explicit_track = 0, note_id = 0;
    for (line = 1; line <= nlines; line++) {
        char *s = lines[line - 1], *hash = strchr(s, '#');
        if (hash) *hash = 0;
        char *argv[32];
        int argc = 0;
        for (char *t = strtok(s, " \t\r\n"); t && argc < 32; t = strtok(NULL, " \t\r\n")) argv[argc++] = t;
        if (!argc) continue;
        const char *cmd = argv[0];
        double d = 0, d2 = 0, d3 = 0;
        int b0, b1;

        if (!strcmp(cmd, "tempo")) {
            NEED(2);
            if (!num(argv[1], &d) || d < 20 || d > 400) FAIL("tempo is 20..400 BPM");
        } else if (!strcmp(cmd, "steps")) {
            NEED(2);
            if (!num(argv[1], &d) || d <= 0 || d > 4096) FAIL("steps is 0..4096");
            sc->steps = d;
        } else if (!strcmp(cmd, "tail")) {
            NEED(2);
            if (!num(argv[1], &d) || d < 0 || d > 60) FAIL("tail is 0..60 seconds");
            sc->tail = d;
        } else if (!strcmp(cmd, "track")) {
            NEED(2);
            if ((track = track_from_name(argv[1])) < 0) FAIL("unknown track %s", argv[1]);
            sc->used[track] = 1;
            explicit_track = 1;
            if (track >= OPZ_TRACK_FX1) sc->fx_track = track;
        } else if (!strcmp(cmd, "preset")) {
            NEED(1 + OPZ_NUM_PARAMS);
            for (int i = 0; i < OPZ_NUM_PARAMS; i++) {
                if (byte(argv[1 + i], &b0)) FAIL("preset values are 18 bytes 0..255");
                sc->params[track][i] = (uint8_t)b0;
            }
            sc->preset[track] = 1;
            sc->param_set[track] = 0;
        } else if (!strcmp(cmd, "param")) {
            if (argc != 3 && argc != 4) FAIL("param NAME VALUE [STEP]");
            int idx = param_from_name(argv[1]);
            if (idx < 0) FAIL("unknown parameter %s", argv[1]);
            if (byte(argv[2], &b0)) FAIL("parameter values are bytes 0..255");
            if (argc == 4 && (!num(argv[3], &d) || d < 0)) FAIL("bad step %s", argv[3]);
            if (d == 0) {
                sc->params[track][idx] = (uint8_t)b0;   /* loaded with the project: no smoothing */
                sc->param_set[track] |= 1u << idx;
            } else {
                SimEvent *e = new_event(sc, EV_PARAM, track, at_step(sc, d), 0);
                e->index = idx;
                e->value = b0;
            }
        } else if (!strcmp(cmd, "sweep")) {
            NEED(6);
            int idx = param_from_name(argv[1]);
            if (idx < 0) FAIL("unknown parameter %s", argv[1]);
            if (byte(argv[2], &b0) || byte(argv[3], &b1)) FAIL("sweep values are bytes 0..255");
            if (!num(argv[4], &d) || !num(argv[5], &d2) || d < 0 || d2 <= d) FAIL("sweep NAME FROM TO START END (steps)");
            sc->sweeps = grow(sc->sweeps, &sc->cap_sweeps, sc->nsweeps, sizeof(SimSweep));
            SimSweep *w = &sc->sweeps[sc->nsweeps++];
            w->track = track;
            w->index = idx;
            w->from = b0;
            w->to = b1;
            w->start = at_step(sc, d);
            w->end = at_step(sc, d2);
            if (d == 0) sc->params[track][idx] = (uint8_t)b0;
        } else if (!strcmp(cmd, "note") || !strcmp(cmd, "key")) {
            if (argc != 4 && argc != 5) FAIL("%s STEP NOTE LENGTH [VELOCITY]", cmd);
            int n = note_from_name(argv[2]), vel = 100;
            if (!num(argv[1], &d) || d < 0) FAIL("bad step %s", argv[1]);
            if (n < 0) FAIL("bad note %s (0..127 or a name like C4, A#3, Eb2)", argv[2]);
            if (!num(argv[3], &d2) || d2 <= 0) FAIL("bad length %s", argv[3]);
            if (argc == 5) {
                if (!num(argv[4], &d3) || d3 < 1 || d3 > 127 || d3 != (int)d3) FAIL("velocity is 1..127");
                vel = (int)d3;
            }
            int live = cmd[0] == 'k';   /* a live key, not a sequencer step */
            SimEvent *on = new_event(sc, EV_NOTE_ON, track, at_step(sc, d), 1);
            on->note = n;
            on->velocity = vel;
            on->id = ++note_id;
            on->live = live;
            SimEvent *off = new_event(sc, EV_NOTE_OFF, track, at_step(sc, d + d2), 0);
            off->note = n;
            off->id = note_id;
            off->live = live;
        } else if (!strcmp(cmd, "bend")) {
            NEED(3);
            if (!num(argv[1], &d) || d < 0) FAIL("bad step %s", argv[1]);
            if (!num(argv[2], &d2) || d2 < -200 || d2 > 200) FAIL("bend is -200..200 cents");
            new_event(sc, EV_BEND, track, at_step(sc, d), 0)->value = (int)d2;
        } else if (!strcmp(cmd, "transport")) {
            NEED(3);
            if (!num(argv[1], &d) || d < 0) FAIL("bad step %s", argv[1]);
            if (strcmp(argv[2], "play") && strcmp(argv[2], "stop")) FAIL("transport STEP play|stop");
            new_event(sc, EV_TRANSPORT, track, at_step(sc, d), 0)->value = !strcmp(argv[2], "play");
        } else if (!strcmp(cmd, "gain")) {
            NEED(2);
            if (!num(argv[1], &d) || d < 0 || d > 1) FAIL("gain is 0..1");
            sc->gain = d >= 1 ? SIM_FULL : (fract32)(int64_t)(d * 2147483647.0 + 0.5);
        } else if (!strcmp(cmd, "input")) {
            if (argc < 2) FAIL("input silence|sine F AMP|saw F AMP|noise AMP|sweep F0 F1 AMP|impulse EVERY AMP");
            const char *k = argv[1];
            if (!strcmp(k, "silence")) {
                NEED(2);
                sc->input = IN_SILENCE;
            } else if (!strcmp(k, "sine") || !strcmp(k, "saw")) {
                NEED(4);
                if (!num(argv[2], &sc->in_f0) || !num(argv[3], &sc->in_amp) || sc->in_f0 <= 0) FAIL("input %s FREQ AMP", k);
                sc->input = k[1] == 'i' ? IN_SINE : IN_SAW;
            } else if (!strcmp(k, "noise")) {
                NEED(3);
                if (!num(argv[2], &sc->in_amp)) FAIL("input noise AMP");
                sc->input = IN_NOISE;
            } else if (!strcmp(k, "sweep")) {
                NEED(5);
                if (!num(argv[2], &sc->in_f0) || !num(argv[3], &sc->in_f1) || !num(argv[4], &sc->in_amp))
                    FAIL("input sweep F0 F1 AMP");
                sc->input = IN_SWEEP;
            } else if (!strcmp(k, "impulse")) {
                NEED(4);
                if (!num(argv[2], &sc->in_f0) || sc->in_f0 <= 0 || !num(argv[3], &sc->in_amp))
                    FAIL("input impulse EVERY_STEPS AMP");
                sc->input = IN_IMPULSE;
            } else {
                FAIL("unknown input %s", k);
            }
            if (sc->in_amp < 0 || sc->in_amp > 1) FAIL("input amplitude is 0..1");
        } else if (!strcmp(cmd, "genome")) {
            uint8_t g[32];
            NEED(2);
            if (genome_parse(argv[1], g)) FAIL("genome is 64 hex digits (32 bytes)");
        } else if (!strcmp(cmd, "chain")) {
            NEED(2);
            if (strcmp(argv[1], "on") && strcmp(argv[1], "off")) FAIL("chain on|off");
            sc->chain = !strcmp(argv[1], "on");
        } else if (!strcmp(cmd, "source")) {
            NEED(2);
            snprintf(sc->source, sizeof sc->source, "%s", argv[1]);
        } else if (!strcmp(cmd, "note_length")) {
            NEED(2);
            if (byte(argv[1], &b0)) FAIL("note_length is the track's note length byte 0..255");
            sc->note_length[track] = b0;
        } else if (!strcmp(cmd, "fx1") || !strcmp(cmd, "fx2")) {
            NEED(2);
            int fx_track = cmd[2] == '1' ? OPZ_TRACK_FX1 : OPZ_TRACK_FX2, m = sim_fx_from_name(argv[1]);
            if (!sim_fx_allowed(fx_track, m))
                FAIL("%s takes %s", cmd, fx_track == OPZ_TRACK_FX1 ? "delay|reverb|dist|crush|fdnreverb|chorus2"
                                                                   : "reverb|dist|crush|fdnreverb|chorus2");
            sc->fx_model[fx_track - OPZ_TRACK_FX1] = m;
        } else if (!strcmp(cmd, "tape")) {
            if (argc < 2) FAIL("tape TRACK... | all | none (the instrument tracks marked for tape)");
            int mask = 0;
            for (int a = 1; a < argc; a++) {
                int t = track_from_name(argv[a]);
                if (!strcmp(argv[a], "all")) mask = (1 << SIM_INSTR_TRACKS) - 1;
                else if (!strcmp(argv[a], "none")) mask = 0;
                else if (t < 0 || t >= SIM_INSTR_TRACKS) FAIL("tape: %s is not an instrument track", argv[a]);
                else mask |= 1 << t;
            }
            sc->tape_mask = mask;
        } else if (!strcmp(cmd, "swing")) {
            NEED(2);
            if (byte(argv[1], &b0)) FAIL("swing is the project's swing byte 0..255 (127 none)");
            sc->swing = b0;
        } else if (!strcmp(cmd, "flags")) {
            NEED(2);
            if (byte(argv[1], &b0)) FAIL("flags is the plug's flags byte 0..255");
            sc->plug_flags = b0;
        } else if (!strcmp(cmd, "mixer")) {
            static const char *groups[4] = { "drum", "synth", "punch", "master" };
            NEED(3);
            int g = -1;
            for (int i = 0; i < 4; i++)
                if (!strcmp(argv[1], groups[i])) g = i;
            if (g < 0) FAIL("mixer drum|synth|punch|master BYTE");
            if (byte(argv[2], &b0)) FAIL("mixer levels are bytes 0..255");
            sc->mixer[g] = b0;
        } else if (!strcmp(cmd, "allow")) {
            static const char *names[9] = { "p1", "p2", "level", "pan", "pitch", "velocity", "filter", "host", "env" };
            if (argc < 2) FAIL("allow p1|p2|level|pan|pitch|velocity|filter|host|env ...");
            for (int a = 1; a < argc; a++) {
                int k = -1;
                for (int i = 0; i < 9; i++)
                    if (!strcmp(argv[a], names[i])) k = i;
                if (k < 0) FAIL("allow: unknown contract check %s", argv[a]);
                sc->allow |= 1 << k;
            }
        } else if (!strcmp(cmd, "sample")) {
            if (argc >= 2 && !strcmp(argv[1], "builtin") && argc == 2) {
                sc->sample = SIM_SAMPLE_BUILTIN;
            } else if (!strcmp(argv[1], "file") && (argc == 3 || argc == 5)) {
                if (argc == 5 && (!num(argv[3], &d) || !num(argv[4], &d2) || d < 0 || d2 <= d))
                    FAIL("sample file PATH FROM TO: seconds of the file, FROM < TO");
                const char *slash = strrchr(path, '/');
                int dir = argv[2][0] == '/' || !slash ? 0 : (int)(slash - path) + 1;   /* from the scenario's folder */
                if (snprintf(sc->sample_path, sizeof sc->sample_path, "%.*s%s", dir, path, argv[2]) >=
                    (int)sizeof sc->sample_path)
                    FAIL("sample file: the path is too long");
                sc->sample = SIM_SAMPLE_FILE;
                sc->sample_from = argc == 5 ? d : 0;
                sc->sample_to = argc == 5 ? d2 : 0;
            } else {
                FAIL("sample builtin | sample file PATH [FROM TO]");
            }
        } else if (!strcmp(cmd, "seq")) {
            NEED(3);
            if (!num(argv[1], &d) || d < 0 || d > 15 || d != (int)d || !num(argv[2], &d2)) FAIL("seq ID VALUE (id 0..15)");
            g_seq.override_set[(int)d] = 1;
            g_seq.override_value[(int)d] = (int)d2;
        } else if (!strcmp(cmd, "expect")) {
            if (argc < 2) FAIL("expect sound|silence|idle|busy|unchanged|peak_below|voice_peak_below ...");
            sc->expects = grow(sc->expects, &sc->cap_expects, sc->nexpects, sizeof(SimExpect));
            SimExpect *x = &sc->expects[sc->nexpects];
            memset(x, 0, sizeof *x);
            x->line = line;
            const char *k = argv[1];
            if (!strcmp(k, "sound") || !strcmp(k, "silence")) {
                NEED(4);
                if (!num(argv[2], &d) || !num(argv[3], &d2) || d < 0 || d2 <= d) FAIL("expect %s FROM TO (steps)", k);
                x->type = k[1] == 'o' ? EXP_SOUND : EXP_SILENCE;
                x->from = at_step(sc, d);
                x->to = at_step(sc, d2);
            } else if (!strcmp(k, "idle") || !strcmp(k, "busy")) {
                NEED(3);
                if (!num(argv[2], &d) || d < 0) FAIL("expect %s STEP", k);
                x->type = k[0] == 'i' ? EXP_IDLE : EXP_BUSY;
                x->from = at_step(sc, d);
            } else if (!strcmp(k, "unchanged")) {
                NEED(2);
                x->type = EXP_UNCHANGED;
            } else if (!strcmp(k, "peak_below") || !strcmp(k, "voice_peak_below")) {
                x->type = k[0] == 'p' ? EXP_PEAK_BELOW : EXP_VOICE_PEAK_BELOW;
                if (argc != 3 && (argc != 5 || x->type != EXP_PEAK_BELOW)) NEED(3);
                if (!num(argv[2], &x->value)) FAIL("expect %s DBFS", k);
                x->to = INT64_MAX;
                if (argc == 5) {
                    if (!num(argv[3], &d) || !num(argv[4], &d2) || d < 0 || d2 <= d)
                        FAIL("expect peak_below DBFS [FROM TO] (steps)");
                    x->from = at_step(sc, d);
                    x->to = at_step(sc, d2);
                }
            } else if (!strcmp(k, "note")) {
                NEED(4);
                x->note = note_from_name(argv[3]);
                if (!num(argv[2], &d) || d < 0 || x->note < 0) FAIL("expect note STEP NOTE");
                x->type = EXP_NOTE;
                x->track = track;
                x->from = at_step(sc, d);
            } else if (!strcmp(k, "ducker")) {
                NEED(6);
                if (!num(argv[2], &d) || !num(argv[3], &d2) || d < 0 || d2 <= d || !num(argv[4], &x->value) ||
                    !num(argv[5], &x->value2) || x->value > x->value2)
                    FAIL("expect ducker FROM TO MIN MAX (steps; the tape ducker as a fraction, -1..1)");
                x->type = EXP_DUCKER;
                x->from = at_step(sc, d);
                x->to = at_step(sc, d2);
            } else if (!strcmp(k, "notes")) {
                NEED(5);
                if (!num(argv[2], &d) || !num(argv[3], &d2) || d < 0 || d2 <= d || !num(argv[4], &d3) || d3 < 0 ||
                    d3 != (int)d3)
                    FAIL("expect notes FROM TO COUNT (steps)");
                x->type = EXP_NOTES;
                x->track = track;
                x->from = at_step(sc, d);
                x->to = at_step(sc, d2);
                x->count = (int)d3;
            } else {
                FAIL("unknown expectation %s", k);
            }
            sc->nexpects++;
        } else {
            FAIL("unknown directive %s", cmd);
        }
    }

    if (!explicit_track && default_track >= 0) sc->used[default_track] = 1;
    for (int i = 0; i < sc->nevents; i++)   /* notes before the first `track` line play on the default track */
        if (sc->events[i].type == EV_NOTE_ON && sc->events[i].track >= 0 && sc->events[i].track < SIM_INSTR_TRACKS)
            sc->used[sc->events[i].track] = 1;
    qsort(sc->events, (size_t)sc->nevents, sizeof(SimEvent), cmp_event);
    double total = sc->steps * sc->step_frames + sc->tail * OPZ_SAMPLE_RATE;
    sc->frames = ((int64_t)(total + 0.5) + OPZ_BLOCK_FRAMES - 1) / OPZ_BLOCK_FRAMES * OPZ_BLOCK_FRAMES;
done:
    for (int i = 0; i < nlines; i++) free(lines[i]);
    free(lines);
    return ok ? 0 : -1;
}
