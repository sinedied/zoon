/*
 * opzsim — run a zoon engine (built for the host) the way the OP-Z OS calls it, from a scenario.
 *
 *   opzsim -e build/sim/NAME.dylib [-o out.wav] [-j report.json] [--track NAME] scenario.scn
 *
 * Exit codes: 0 ok, 1 usage, I/O or scenario error, 2 engine refused (a missing export, render and renderFX both or
 * neither, initModule returned 0), 3 an expectation failed, 4 an ABI rule was broken or the engine crashed (and
 * warnings with --werror). -j writes the levels, expectations, errors and warnings as JSON. dev/sim/README.md.
 */
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "host.h"

int g_errors, g_warnings, g_verbose;

#define MAX_MESSAGES 32
static char s_messages[MAX_MESSAGES][512];
static int s_message_error[MAX_MESSAGES], s_nmessages;
static Engine s_engine;

static void message(int error, const char *fmt, va_list ap)
{
    char buf[512];
    vsnprintf(buf, sizeof buf, fmt, ap);
    fprintf(stderr, "%s %s\n", error ? "error  " : "warning", buf);
    if (s_nmessages < MAX_MESSAGES) {
        snprintf(s_messages[s_nmessages], sizeof s_messages[0], "%s", buf);
        s_message_error[s_nmessages++] = error;
    }
}

void sim_error(const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    message(1, fmt, ap);
    va_end(ap);
    g_errors++;
}

void sim_warning(const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    message(0, fmt, ap);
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

/* A crash inside the engine is what reboots an OP-Z: report where and stop. */
static void on_crash(int sig)
{
    const char *what = sig == SIGSEGV ? "invalid memory access" : sig == SIGBUS ? "misaligned or invalid access"
                       : sig == SIGILL ? "illegal instruction" : sig == SIGFPE ? "arithmetic exception" : "signal";
    const char *hint = "";
    const char *call = g_call;
    if (call && !strcmp(call, "renderFX") && g_call_master) hint = ": on master out is NULL, process in place into in";
    else if (call && strstr(call, "params = NULL")) hint = ": params can be NULL in an effect's onNoteOn, never read it there";
    fprintf(stderr, "error   %s: crashed in %s (%s)%s; on the device this reboots the OP-Z\n", s_engine.name,
            call ? call : "the host", what, hint);
    _exit(4);
}

static void usage(FILE *f)
{
    fprintf(f, "usage: opzsim -e ENGINE.dylib [options] SCENARIO.scn\n"
               "  -e, --engine PATH   the engine, built for the host (make -C dev/sim engine)\n"
               "  -o, --out PATH      write the render as a 32-bit stereo WAV (44.1 kHz)\n"
               "  -j, --json PATH     write a JSON report\n"
               "  -t, --track NAME    track for scenarios that name none (default: lead, or fx1 for effects)\n"
               "      --trackmask M   the plug's trackmask: warn about tracks outside it\n"
               "      --chain         the OS's chain after the engine (as `chain on`): filter, mixer, FX, master\n"
               "      --flags N       the plug's flags (filter skip 0x04, squared FX sends 0x20) unless `flags`\n"
               "      --source DYLIB  a synth engine playing the instrument tracks into the effect under test (the\n"
               "                      engine a scenario's `source DIR` names, built for the host)\n"
               "      --fx1 MODEL     FX1's model in the chain unless `fx1`: delay (default), reverb, dist, crush,\n"
               "                      fdnreverb, chorus2\n"
               "      --fx2 MODEL     FX2's, unless `fx2`: fdnreverb (default), reverb, dist, crush, chorus2\n"
               "      --genome HEX    a genome engine's 32 bytes (64 hex digits), over a scenario's `genome` line\n"
               "      --no-check-add  skip the probe renders (adds into out, per-voice globals, voice peak)\n"
               "      --werror        warnings fail the run (exit 4)\n"
               "  -v, --verbose       log events and callbacks\n");
}

/* The engine contract (dev/docs/host.md "The engine contract"): what the probe renders never (or wrongly) saw. */
static void contract_report(const Scenario *sc)
{
    const HostContract *c = &g_contract;
    const char *n = s_engine.name;
    int allow = sc->allow, flags = sc->plug_flags;
    static const char *k_names[OPZ_NUM_PARAMS] = { "P1", "P2", "attack", "decay", "sustain", "release", "FX1 send",
                                                   "FX2 send", "filter", "resonance", "pan", "level", "portamento",
                                                   "LFO depth", "LFO speed", "LFO target", "LFO shape", "note style" };
    if (c->env_missing && !(allow & SIM_ALLOW_ENV))
        sim_warning("%s: render returned %lld time(s) on a sounding voice without calling updateParametersADSR: "
                    "note-offs and the envelope knobs never reach the voice", n, (long long)c->env_missing);
    if (c->vel_probes && !c->velocity && !(allow & SIM_ALLOW_VELOCITY))
        sim_warning("%s: velocity changed nothing (onNoteOn): scale the voice by it (opz_velocity_q31)", n);
    if (!c->probes) return;
    sim_info("contract", "%d probe render(s): P1 %d, P2 %d, level %d, pan %d, filter %d, pitch %d/%d changed the sound",
             c->probes, c->p1, c->p2, c->level, c->pan, c->filter, c->pitch, c->synth_probes);
    if (!c->p1 && !(allow & SIM_ALLOW_P1))
        sim_warning("%s: P1 (params[0]) never changed the sound in render: read it every block, or knob moves on "
                    "held notes, the LFO and step locks do nothing", n);
    if (!c->p2 && !(allow & SIM_ALLOW_P2))
        sim_warning("%s: P2 (params[1]) never changed the sound in render: read it every block", n);
    if (!c->level && !(allow & SIM_ALLOW_LEVEL))
        sim_warning("%s: level (params[11]) changed nothing: the OS never applies it, the engine must "
                    "(opz_voice_gains)", n);
    if (!c->pan && !(allow & SIM_ALLOW_PAN))
        sim_warning("%s: pan (params[10]) changed nothing: the OS never applies it, the engine must (opz_voice_gains)",
                    n);
    if (c->synth_probes && !c->pitch && !(allow & SIM_ALLOW_PITCH))
        sim_warning("%s: render ignores pitch: portamento, legato, bend and vibrato do nothing", n);
    if (!(allow & SIM_ALLOW_FILTER)) {
        if (c->filter && !(flags & 0x04))
            sim_warning("%s: render reads the filter knobs (params[8]/[9]) without plug flag 0x04: the OS filters the "
                        "track as well", n);
        if (!c->filter && (flags & 0x04))
            sim_warning("%s: plug flag 0x04 (the engine filters) but params[8]/[9] change nothing: the filter page is "
                        "dead", n);
    }
    if (!(allow & SIM_ALLOW_HOST))
        for (int i = 0; i < OPZ_NUM_PARAMS; i++)
            if (c->host_param[i])
                sim_warning("%s: render reads params[%d] (%s), which the OS handles: leave it to the OS", n, i,
                            k_names[i]);
}

static void json_str(FILE *f, const char *s)
{
    fputc('"', f);
    for (; *s; s++) {
        if (*s == '"' || *s == '\\') fprintf(f, "\\%c", *s);
        else if ((unsigned char)*s < 0x20) fprintf(f, "\\u%04x", *s);
        else fputc(*s, f);
    }
    fputc('"', f);
}

int main(int argc, char **argv)
{
    const char *engine = NULL, *out = NULL, *json = NULL, *scenario = NULL, *track_arg = NULL, *source = NULL;
    const char *genome_arg = NULL;
    int trackmask = -1, check_add = 1, werror = 0, chain = 0, flags = -1, fx[2] = { -1, -1 };
    for (int i = 1; i < argc; i++) {
        const char *a = argv[i];
#define VALUE() (i + 1 < argc ? argv[++i] : (usage(stderr), exit(1), ""))
        if (!strcmp(a, "-e") || !strcmp(a, "--engine")) engine = VALUE();
        else if (!strcmp(a, "-o") || !strcmp(a, "--out")) out = VALUE();
        else if (!strcmp(a, "-j") || !strcmp(a, "--json")) json = VALUE();
        else if (!strcmp(a, "-t") || !strcmp(a, "--track")) track_arg = VALUE();
        else if (!strcmp(a, "--trackmask")) trackmask = (int)strtol(VALUE(), NULL, 0);
        else if (!strcmp(a, "--no-check-add")) check_add = 0;
        else if (!strcmp(a, "--chain")) chain = 1;
        else if (!strcmp(a, "--source")) source = VALUE();
        else if (!strcmp(a, "--genome")) genome_arg = VALUE();
        else if (!strcmp(a, "--flags")) flags = (int)strtol(VALUE(), NULL, 0) & 0xff;
        else if (!strcmp(a, "--fx1") || !strcmp(a, "--fx2")) {
            int k = a[4] == '1' ? 0 : 1, m = sim_fx_from_name(VALUE());
            if (!sim_fx_allowed(OPZ_TRACK_FX1 + k, m)) {
                fprintf(stderr, "error   %s is not on the OP-Z's %s list\n", argv[i], k ? "FX2" : "FX1");
                return 1;
            }
            fx[k] = m;
        }
        else if (!strcmp(a, "--werror")) werror = 1;
        else if (!strcmp(a, "-v") || !strcmp(a, "--verbose")) g_verbose = 1;
        else if (!strcmp(a, "-h") || !strcmp(a, "--help")) { usage(stdout); return 0; }
        else if (a[0] == '-') { fprintf(stderr, "error   unknown option %s\n", a); usage(stderr); return 1; }
        else scenario = a;
#undef VALUE
    }
    if (!engine || !scenario) {
        usage(stderr);
        return 1;
    }
    signal(SIGSEGV, on_crash);
    signal(SIGBUS, on_crash);
    signal(SIGILL, on_crash);
    signal(SIGFPE, on_crash);

    static uint8_t genome[32];
    if (genome_arg) {
        if (genome_parse(genome_arg, genome)) {
            fprintf(stderr, "error   --genome is 64 hex digits (32 bytes)\n");
            return 1;
        }
        g_genome = genome;
    } else {
        int found = scenario_genome(scenario, genome);
        if (found < 0) {
            fprintf(stderr, "error   %s: genome is 64 hex digits (32 bytes)\n", scenario);
            return 1;
        }
        if (found) g_genome = genome;
    }

    static ModuleCallbackInterface cb;
    sim_callbacks_init(&cb);
    if (engine_load(&s_engine, engine, &cb)) return 2;
    g_genome = NULL;

    int default_track = s_engine.is_fx ? OPZ_TRACK_FX1 : OPZ_TRACK_LEAD;
    if (track_arg && (default_track = track_from_name(track_arg)) < 0) {
        fprintf(stderr, "error   unknown track %s\n", track_arg);
        return 1;
    }
    static Scenario sc;
    if (scenario_load(&sc, scenario, default_track)) return 1;
    if (chain) sc.chain = 1;
    if (flags >= 0 && !sc.plug_flags) sc.plug_flags = flags;
    for (int k = 0; k < 2; k++)
        if (fx[k] >= 0 && sc.fx_model[k] < 0) sc.fx_model[k] = fx[k];
    if (trackmask >= 0)
        for (int t = 0; t < SIM_TRACKS; t++)
            if (sc.used[t] && !(trackmask & (1 << t)) && !(source && t < SIM_INSTR_TRACKS))   /* the source's */
                sim_warning("%s: track %s is outside the plug's trackmask 0x%x", s_engine.name, track_name(t), trackmask);
    static Engine src;
    if (sc.source[0] && !source) {
        fprintf(stderr, "error   %s plays a source engine (source %s): pass it built for the host, opzsim --source "
                        "DYLIB (opz sim does)\n", scenario, sc.source);
        return 1;
    }
    if (source && engine_load(&src, source, &cb)) return 2;
    if (host_setup(&s_engine, source ? &src : NULL, &sc, check_add)) return 1;

    int64_t frames = sc.frames, nblocks = frames / OPZ_BLOCK_FRAMES;
    fract32 *buf = calloc((size_t)frames * 2, sizeof(fract32));
    int *active = calloc((size_t)nblocks + 1, sizeof(int));
    int *ducker = calloc((size_t)nblocks + 1, sizeof(int));   /* the tape ducker each block left */
    int ev = 0;
    for (int64_t b = 0; b < nblocks; b++) {
        int64_t t0 = b * OPZ_BLOCK_FRAMES;
        for (; ev < sc.nevents && sc.events[ev].time <= t0; ev++) host_event(&sc, &sc.events[ev]);
        sim_seq_clock(t0);
        for (int s = 0; s < sc.nsweeps; s++) {
            const SimSweep *w = &sc.sweeps[s];
            if (t0 < w->start || t0 >= w->end + OPZ_BLOCK_FRAMES) continue;
            int64_t pos = t0 < w->end ? t0 : w->end;
            double x = w->from + (double)(w->to - w->from) * (double)(pos - w->start) / (double)(w->end - w->start);
            host_set_param(w->track, w->index, (int)(x + 0.5));
        }
        fract32 l[OPZ_BLOCK_FRAMES] = { 0 }, r[OPZ_BLOCK_FRAMES] = { 0 };
        host_block(&sc, t0, l, r);
        active[b] = g_host.active;
        ducker[b] = g_seq.ducker;
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
            buf[(t0 + i) * 2] = l[i];
            buf[(t0 + i) * 2 + 1] = r[i];
        }
    }
    int active_end = nblocks ? active[nblocks - 1] : 0;

    double peak = peak_dbfs(buf, 0, frames), rms = rms_dbfs(buf, 0, frames), vpeak = lin_dbfs(g_host.voice_peak);
    sim_info("render", "%s: %lld frames (%.2f s), peak %.1f dBFS, rms %.1f dBFS", sc.path, (long long)frames,
             (double)frames / OPZ_SAMPLE_RATE, peak, rms);

    /* expectations */
    int failed = 0;
    char results[64][160];
    int result_ok[64], nresults = 0;
    for (int i = 0; i < sc.nexpects; i++) {
        const SimExpect *x = &sc.expects[i];
        int64_t from = x->from < frames ? x->from : frames, to = x->to < frames ? x->to : frames;
        char what[160];
        int ok = 1;
        double v;
        switch (x->type) {
        case EXP_SOUND:
            v = rms_dbfs(buf, from, to);
            ok = v > -60.0;
            snprintf(what, sizeof what, "sound in frames %lld-%lld (rms %.1f dBFS > -60)", (long long)from, (long long)to, v);
            break;
        case EXP_SILENCE:
            v = peak_dbfs(buf, from, to);
            ok = v < -90.0;
            snprintf(what, sizeof what, "silence in frames %lld-%lld (peak %.1f dBFS < -90)", (long long)from, (long long)to, v);
            break;
        case EXP_IDLE:
        case EXP_BUSY: {
            int64_t blk = (x->from + OPZ_BLOCK_FRAMES - 1) / OPZ_BLOCK_FRAMES;
            int n = active[blk > nblocks ? nblocks - 1 : blk ? blk - 1 : 0];
            if (x->type == EXP_IDLE) {
                ok = s_engine.is_fx || n == 0;
                snprintf(what, sizeof what, "every voice free by frame %lld (%d active)", (long long)x->from, n);
            } else {
                ok = !s_engine.is_fx && n > 0;
                snprintf(what, sizeof what, "a voice still sounding at frame %lld (%d active)", (long long)x->from, n);
            }
            break;
        }
        case EXP_UNCHANGED:
            ok = s_engine.is_fx && g_host.unchanged;
            snprintf(what, sizeof what, "effect output identical to its input");
            break;
        case EXP_PEAK_BELOW:
            v = x->from == 0 && to == frames ? peak : peak_dbfs(buf, from, to);
            ok = v < x->value;
            if (x->from == 0 && to == frames)
                snprintf(what, sizeof what, "peak %.1f dBFS below %.1f", v, x->value);
            else
                snprintf(what, sizeof what, "peak %.1f dBFS below %.1f in frames %lld-%lld", v, x->value,
                         (long long)from, (long long)to);
            break;
        case EXP_VOICE_PEAK_BELOW:
            ok = !s_engine.is_fx && check_add && vpeak < x->value;
            snprintf(what, sizeof what, "voice peak %.1f dBFS below %.1f", vpeak, x->value);
            break;
        case EXP_NOTE: {   /* events and arp ticks act at the first block boundary at or after their time */
            int64_t got = -1;
            for (int n = 0; n < g_note_log_count && got < 0; n++) {
                const SimNoteOn *o = &g_note_log[n];
                if (o->track == x->track && o->note == x->note && o->time >= x->from - 1 &&
                    o->time <= x->from + OPZ_BLOCK_FRAMES)
                    got = o->time;
            }
            ok = got >= 0;
            snprintf(what, sizeof what, "note %d on %s at frame %lld (%s)", x->note, track_name(x->track),
                     (long long)x->from, ok ? "played" : "not played");
            break;
        }
        case EXP_DUCKER: {   /* the value each block in FROM..TO left (it acts on the next block) */
            double lo = 2, hi = -2;
            for (int64_t b = from / OPZ_BLOCK_FRAMES; b < nblocks && b * OPZ_BLOCK_FRAMES < to; b++) {
                double d = ducker[b] / 2147483648.0;
                lo = d < lo ? d : lo;
                hi = d > hi ? d : hi;
            }
            ok = lo <= hi && lo >= x->value && hi <= x->value2;
            snprintf(what, sizeof what, "tape ducker in frames %lld-%lld: %.3f..%.3f (want %.3f..%.3f)", (long long)from,
                     (long long)to, lo, hi, x->value, x->value2);
            break;
        }
        case EXP_NOTES: {
            int n = 0;
            for (int k = 0; k < g_note_log_count; k++)
                n += g_note_log[k].track == x->track && g_note_log[k].time >= x->from && g_note_log[k].time < x->to;
            ok = n == x->count;
            snprintf(what, sizeof what, "%d notes on %s in frames %lld-%lld (want %d)", n, track_name(x->track),
                     (long long)x->from, (long long)x->to, x->count);
            break;
        }
        }
        sim_info("expect", "line %d: %s: %s", x->line, what, ok ? "ok" : "FAILED");
        failed += !ok;
        if (nresults < 64) {
            snprintf(results[nresults], sizeof results[0], "line %d: %s", x->line, what);
            result_ok[nresults++] = ok;
        }
    }

    /* report */
    if (!s_engine.is_fx) {
        for (int t = 0; t < SIM_INSTR_TRACKS; t++)
            if (g_tracks[t].nvoices) {
                int n = 0;
                for (int v = 0; v < g_tracks[t].nvoices; v++) n += g_tracks[t].voices[v].active;
                sim_info("voices", "%s: %d of %d used at most, %d active at the end", track_name(t), g_tracks[t].max_used,
                         g_tracks[t].nvoices, n);
            }
        if (g_host.stolen) sim_info("voices", "%d note(s) took a busy voice (faded first)", g_host.stolen);
        if (active_end)
            sim_warning("%s: %d voice(s) still sounding at the end: the envelope must reach stage 0 (or add tail)",
                        s_engine.name, active_end);
        if (check_add) {
            sim_info("level",
                     "loudest single voice %.1f dBFS (a full-scale oscillator through TE's gains: -8 dBFS at level 255, "
                     "velocity 127, bass)", vpeak);
            if (g_host.voice_peak > 0.5)
                sim_warning("%s: one voice reaches %.1f dBFS, 2 dB over a full-scale oscillator through TE's gains "
                            "(-8 dBFS): apply level, velocity and the track's gain (opz_voice_gains)", s_engine.name, vpeak);
            contract_report(&sc);
        }
        double ns = g_host.voice_blocks ? g_host.inst_ns / ((double)g_host.voice_blocks * OPZ_BLOCK_FRAMES) : 0;
        sim_info("time", "%.1f ns per sample per voice (host CPU; opz cycles measures Blackfin cycles)", ns);
    } else {
        double ns = g_host.fx_blocks ? g_host.fx_ns / ((double)g_host.fx_blocks * OPZ_BLOCK_FRAMES) : 0;
        sim_info("time", "%.1f ns per sample (host CPU; opz cycles measures Blackfin cycles)", ns);
    }

    int rc = 0;
    if (out && wav_write(out, buf, frames)) {
        fprintf(stderr, "error   cannot write %s\n", out);
        rc = 1;
    }
    if (!rc) rc = g_errors || (werror && g_warnings) ? 4 : failed ? 3 : 0;
    if (json) {
        FILE *f = fopen(json, "w");
        if (!f) {
            fprintf(stderr, "error   cannot write %s\n", json);
            return 1;
        }
        fprintf(f, "{\n  \"engine\": ");
        json_str(f, s_engine.name);
        fprintf(f, ",\n  \"kind\": \"%s\",\n  \"scenario\": ", s_engine.is_fx ? "effect" : "instrument");
        json_str(f, sc.path);
        fprintf(f, ",\n  \"exit\": %d,\n  \"frames\": %lld,\n  \"peak_dbfs\": %.2f,\n  \"rms_dbfs\": %.2f,\n", rc,
                (long long)frames, peak, rms);
        if (!s_engine.is_fx && check_add) fprintf(f, "  \"voice_peak_dbfs\": %.2f,\n", vpeak);
        if (s_engine.is_fx && sc.fx_track == OPZ_TRACK_TAPE)
            fprintf(f, "  \"tape_ducker_at_end\": %.4f,\n", (nblocks ? ducker[nblocks - 1] : 0) / 2147483648.0);
        fprintf(f, "  \"voices_active_at_end\": %d,\n  \"expectations\": [", active_end);
        for (int i = 0; i < nresults; i++) {
            fprintf(f, "%s\n    { \"ok\": %s, \"what\": ", i ? "," : "", result_ok[i] ? "true" : "false");
            json_str(f, results[i]);
            fprintf(f, " }");
        }
        fprintf(f, "%s],\n  \"errors\": [", nresults ? "\n  " : "");
        int first = 1;
        for (int i = 0; i < s_nmessages; i++)
            if (s_message_error[i]) {
                fprintf(f, "%s", first ? "" : ", ");
                json_str(f, s_messages[i]);
                first = 0;
            }
        fprintf(f, "],\n  \"warnings\": [");
        first = 1;
        for (int i = 0; i < s_nmessages; i++)
            if (!s_message_error[i]) {
                fprintf(f, "%s", first ? "" : ", ");
                json_str(f, s_messages[i]);
                first = 0;
            }
        fprintf(f, "]\n}\n");
        fclose(f);
    }
    return rc;
}
