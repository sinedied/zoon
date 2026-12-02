/*
 * chain.c — the OS's audio chain after the engines, opt-in (`chain on`, `--chain`, host_chain): per instrument track
 * the track filter (unless plug flag 0x04), the DC blocker, the group and track gains, the FX1/FX2/tape sends and the
 * dry crossfade; the drum and synth buses and their soft clip; FX1 and FX2 run zoon's models of TE's effects
 * (default FX1 delay, FX2 fdn reverb; `fx1`/`fx2`, host_set_fx_model), a zoon effect (host_set_fx_engine) or the
 * effect under test on its track, each followed by its track filter and DC blocker; tape (only the effect under
 * test); the master plug (zoon's model of TE's chorus, or the effect under test) and the master stage.
 * dev/docs/host.md describes the OS behaviour this models; the code is our own.
 *
 * Integer Q31 maths on interleaved stereo blocks, like the engines, so renders are the same on every machine.
 */
#include <string.h>

#include "host.h"

int g_chain;
SimMixer g_mixer = { .level = { 128, 128, 48, 128 }, .plug_flags = 0, .fx_engine_track = -1,
                     .fx_model = { SIM_FX_DELAY, SIM_FX_FDNREVERB } };

static fract32 s_bus[2][SIM_BLOCK_VALUES];          /* drum (tracks 1-4) and synth (5-8) buses */
static fract32 s_fxin[3][SIM_BLOCK_VALUES];         /* FX1, FX2 and tape inputs */
static fract32 s_main[SIM_BLOCK_VALUES];
static SimDc s_dc[SIM_TRACKS];
static SimFilter s_filter[SIM_TRACKS];
static fract32 s_dry[SIM_TRACKS];                   /* the dry (bus) gain, ramped per value */
static uint8_t s_dry_init[SIM_TRACKS];
static fract32 s_group[2];                          /* smoothed drum/synth level words */
static SimDelay s_delay;             /* FX1 only (its 2 MB line fits FX1's pool only) */
static SimReverb s_reverb[2];         /* one per FX track */
static SimFdn s_fdn[2];
static SimDist s_dist[2];
static SimCrush s_crush[2];
static SimChorus2 s_chorus2[2];
static SimChorus s_chorus;            /* the master plug */
static SimMaster s_master;

static fract32 q(fract32 a, fract32 b) { return opz_mul_q31(a, b); }
static fract32 add(fract32 a, fract32 b) { return opz_add_q31(a, b); }
static fract32 sub(fract32 a, fract32 b) { return opz_sub_q31(a, b); }

/* The mixer's drum/synth level w, applied x8: 0.1 w + 0.0125 up to the middle, then 0.9375 (w - 0.5) + 0.0625. */
static fract32 group_gain(fract32 w)
{
    if (w <= 0x40000000) return add(q(w, 0x0ccccccd), 0x0199999a);
    return add(q(add(w, (fract32)0xc0000000), 0x78000000), 0x08000000);
}

void chain_reset(void)
{
    memset(s_dc, 0, sizeof s_dc);
    memset(s_filter, 0, sizeof s_filter);
    for (int t = 0; t < SIM_TRACKS; t++) s_filter[t].reset = 1;
    memset(s_dry_init, 0, sizeof s_dry_init);
    for (int g = 0; g < 2; g++) s_group[g] = (fract32)opz_param_from_byte(g_mixer.level[g]);
    chain_fx_reset(0);
    chain_fx_reset(1);
    sim_chorus_reset(&s_chorus);
    sim_master_reset(&s_master);
}

/* ---- the effects on FX1/FX2: TE's plug ids, the OP-Z's slot lists, a project's bytes for each ---------------- */

/* Each effect's memRequest as TE's plug asks it; a track offers it only if it fits that track's pool. Bytes: a
 * project's (delay, reverb, fdn reverb, chorus2) or TE's preset (dist, crush: dry level 0, insert-like), LFO off. */
static const struct {
    int plug;
    const char *name;
    uint8_t fx1, fx2;            /* in the OP-Z's slot list of FX1 / FX2 */
    uint32_t mem;
    uint8_t bytes[OPZ_NUM_PARAMS];
} k_fx[] = {
    { SIM_FX_DELAY, "delay", 1, 0, 0x200000,
      { 160, 200, 0, 127, 127, 127, 0, 0, 127, 0, 127, 255, 255, 128, 100, 255, 0, 0 } },
    { SIM_FX_REVERB, "reverb", 1, 1, 0x1c740,
      { 179, 127, 0, 127, 127, 255, 0, 0, 127, 0, 127, 255, 255, 128, 100, 255, 0, 0 } },
    { SIM_FX_DIST, "dist", 1, 1, 0, { 0, 127, 0, 0, 0, 0, 0, 0, 127, 0, 127, 255, 0, 128, 100, 255, 0, 0 } },
    { SIM_FX_CRUSH, "crush", 1, 1, 0, { 90, 136, 0, 0, 0, 0, 0, 0, 127, 0, 127, 255, 0, 128, 100, 255, 0, 0 } },
    { SIM_FX_FDNREVERB, "fdnreverb", 1, 1, 0x3a6c4,
      { 114, 52, 0, 0, 0, 0, 0, 0, 112, 0, 127, 255, 255, 128, 100, 255, 0, 0 } },
    { SIM_FX_CHORUS2, "chorus2", 1, 1, 0x8000,
      { 20, 255, 0, 0, 0, 0, 0, 0, 127, 0, 127, 255, 255, 128, 100, 255, 0, 0 } },
};

static int fx_index(int plug)
{
    for (int i = 0; i < (int)(sizeof k_fx / sizeof k_fx[0]); i++)
        if (k_fx[i].plug == plug) return i;
    return -1;
}

int sim_fx_allowed(int track, int plug)
{
    int i = fx_index(plug);
    if (i < 0) return 0;
    if (track == OPZ_TRACK_FX1) return k_fx[i].fx1 && k_fx[i].mem <= OPZ_FX1_POOL_BYTES;
    if (track == OPZ_TRACK_FX2) return k_fx[i].fx2 && k_fx[i].mem <= OPZ_FX2_POOL_BYTES;
    return 0;
}

const char *sim_fx_name(int plug)
{
    int i = fx_index(plug);
    return i >= 0 ? k_fx[i].name : NULL;
}

int sim_fx_from_name(const char *name)
{
    if (!strcmp(name, "fdn")) name = "fdnreverb";
    for (int i = 0; i < (int)(sizeof k_fx / sizeof k_fx[0]); i++)
        if (!strcmp(k_fx[i].name, name)) return k_fx[i].plug;
    return -1;
}

const uint8_t *sim_fx_bytes(int plug)
{
    int i = fx_index(plug);
    return i >= 0 ? k_fx[i].bytes : NULL;
}

void chain_fx_reset(int k)
{
    switch (g_mixer.fx_model[k]) {
    case SIM_FX_DELAY: sim_delay_reset(&s_delay); break;
    case SIM_FX_REVERB: sim_reverb_reset(&s_reverb[k]); break;
    case SIM_FX_FDNREVERB: sim_fdn_reset(&s_fdn[k]); break;
    case SIM_FX_DIST: sim_dist_reset(&s_dist[k]); break;
    case SIM_FX_CRUSH: sim_crush_reset(&s_crush[k]); break;
    case SIM_FX_CHORUS2: sim_chorus2_reset(&s_chorus2[k]); break;
    default: break;
    }
}

void chain_begin_block(void)
{
    memset(s_bus, 0, sizeof s_bus);
    memset(s_fxin, 0, sizeof s_fxin);
    memset(s_main, 0, sizeof s_main);
    for (int g = 0; g < 2; g++) {   /* the mixer bytes are smoothed like params 0-11 */
        uint32_t t = opz_param_from_byte(g_mixer.level[g]), w = (uint32_t)s_group[g];
        s_group[g] = (fract32)(63 * (w >> 6) + (t >> 6) + (t >> 25));
    }
}

/* A send to FX1/FX2 is squared for TE's delay (plug 34, hard-coded) and for plugs with flag 0x20 (none of TE's other
 * effects has it). */
static int send_squared(int fx_track)
{
    int k = fx_track - OPZ_TRACK_FX1;
    if (g_mixer.fx_engine_track == fx_track) return (g_mixer.plug_flags & 0x20) != 0;
    if (g_mixer.fx_engine[k]) return (g_mixer.fx_engine_flags[k] & 0x20) != 0;
    return g_mixer.fx_model[k] == SIM_FX_DELAY;
}

static const uint32_t *fx_words(int track)
{
    return g_tracks[track].lfo_ok ? g_tracks[track].mod : g_tracks[track].current;
}

void chain_track(int t, fract32 *x, const uint32_t *params, int rendered)
{
    Track *tr = &g_tracks[t];
    tr->idle_blocks = rendered ? 0 : tr->idle_blocks < 1000 ? tr->idle_blocks + 1 : 1000;
    if (tr->idle_blocks >= 1000) return;                 /* 1.45 s without a voice: the track is skipped */
    if (rendered && !(g_mixer.plug_flags & 0x04))
        sim_filter_block(&s_filter[t], x, params[OPZ_P_FILTER], params[OPZ_P_RESONANCE], t == OPZ_TRACK_BASS);
    else
        s_filter[t].reset = 1;
    sim_dc_block(&s_dc[t], x);

    fract32 s1 = (fract32)params[OPZ_P_FX1_SEND], s2 = (fract32)params[OPZ_P_FX2_SEND];
    if (send_squared(OPZ_TRACK_FX1)) s1 = q(s1, s1);
    if (send_squared(OPZ_TRACK_FX2)) s2 = q(s2, s2);
    fract32 nd1 = sub(SIM_FULL, (fract32)g_tracks[OPZ_TRACK_FX1].current[OPZ_P_PORTAMENTO]);
    fract32 nd2 = sub(SIM_FULL, (fract32)g_tracks[OPZ_TRACK_FX2].current[OPZ_P_PORTAMENTO]);
    fract32 keep1 = sub(SIM_FULL, q(s1, nd1)), keep2 = sub(SIM_FULL, q(s2, nd2));
    fract32 g1 = s1, g2 = q(s2, keep1);                   /* FX2 gets what FX1's crossfade left */
    int marked = g_mixer.tape_mask >> t & 1;
    fract32 tape = marked && g_mixer.fx_engine_track == OPZ_TRACK_TAPE ? SIM_FULL : 0;
    /* the tape ducker as an effect left it last block (read before the tape renders; key 1 is the tape's ducker
     * whichever track's effect writes it): a marked track's FX sends x (1 - v) as constants for the block, its dry
     * bus gain ramped to the ducked target across the block (saturating: v <= 0 ducks nothing); the tape input is
     * never ducked */
    fract32 duck = marked ? sub(SIM_FULL, (fract32)g_seq.ducker) : SIM_FULL;
    if (duck != SIM_FULL) {
        g1 = q(g1, duck);
        g2 = q(g2, duck);
    }
    fract32 dry = q(keep1, keep2);
    if (duck != SIM_FULL) dry = q(duck, dry);
    fract32 group = group_gain(s_group[t >= OPZ_TRACK_BASS]);
    if (!s_dry_init[t]) {
        s_dry[t] = dry;
        s_dry_init[t] = 1;
    }
    fract32 m = s_dry[t], step = sub(dry, m) >> 7;        /* reaches the new dry gain by the end of the block */
    fract32 *bus = s_bus[t >= OPZ_TRACK_BASS];
    for (int i = 0; i < SIM_BLOCK_VALUES; i++) {
        fract32 y = opz_shl_q31(q(group, x[i]), 3);         /* x the track's gain byte, 255 = 1 */
        s_fxin[0][i] = add(s_fxin[0][i], q(g1, y));
        s_fxin[1][i] = add(s_fxin[1][i], q(g2, y));
        s_fxin[2][i] = add(s_fxin[2][i], q(tape, y));
        bus[i] = add(bus[i], q(m, y));
        m = add(m, step);
    }
    s_dry[t] = dry;
}

/* An FX track's timing as the sequencer gives it (key 2, index 8 or 9; `seq 2 N` overrides it). */
static int fx_timing(int track)
{
    return g_seq.override_set[2] ? g_seq.override_value[2] : g_seq.fx_timing[track];
}

/* An FX track's return: its filter and DC blocker, then into the main mix at unity. */
static void fx_return(int track, fract32 *out)
{
    const uint32_t *p = fx_words(track);
    sim_filter_block(&s_filter[track], out, p[OPZ_P_FILTER], p[OPZ_P_RESONANCE], 0);
    sim_dc_block(&s_dc[track], out);
    for (int i = 0; i < SIM_BLOCK_VALUES; i++) s_main[i] = add(s_main[i], out[i]);
}

/* FX1's or FX2's model on its input (the gain byte x mute is 255: gain 1). delay, reverb, dist and crush read the
 * track's bend (MIDI pitch bend on its channel), +/-200 cents as +/-1.0. */
static void fx_model_render(int k, int track, const uint32_t *p, const fract32 *in, fract32 *out)
{
    int cents = g_tracks[track].bend;
    fract32 bend = cents >= 200 ? SIM_FULL : (fract32)((int64_t)cents * 2147483647 / 200);
    switch (g_mixer.fx_model[k]) {
    case SIM_FX_DELAY: sim_delay_render(&s_delay, p, fx_timing(track), bend, in, out, SIM_FULL); break;
    case SIM_FX_REVERB: sim_reverb_render(&s_reverb[k], p, bend, in, out, SIM_FULL); break;
    case SIM_FX_FDNREVERB: sim_fdn_render(&s_fdn[k], p, fx_timing(track), in, out, SIM_FULL); break;
    case SIM_FX_DIST: sim_dist_render(&s_dist[k], p, bend, in, out, SIM_FULL); break;
    case SIM_FX_CRUSH: sim_crush_render(&s_crush[k], p, bend, in, out, SIM_FULL); break;
    case SIM_FX_CHORUS2: sim_chorus2_render(&s_chorus2[k], p, in, out, SIM_FULL); break;
    default: memset(out, 0, sizeof(fract32) * SIM_BLOCK_VALUES); break;
    }
}

void chain_end_block(fract32 *l, fract32 *r, SimFxRender render_fx)
{
    fract32 out[SIM_BLOCK_VALUES];
    for (int i = 0; i < SIM_BLOCK_VALUES; i++) {          /* the buses: y = x + (x - x^3) / 2 on their sum */
        fract32 x = add(s_bus[0][i], s_bus[1][i]);
        s_main[i] = add(x, sub(x, q(x, q(x, x))) >> 1);
    }
    if (g_mixer.fx_engine_track == OPZ_TRACK_TAPE) {      /* tape: only an effect under test plays there */
        const uint32_t *p = g_tracks[OPZ_TRACK_TAPE].current;
        render_fx(OPZ_TRACK_TAPE, p, s_fxin[2], out);
        sim_filter_block(&s_filter[OPZ_TRACK_TAPE], out, p[OPZ_P_FILTER], p[OPZ_P_RESONANCE], 0);
        sim_dc_block(&s_dc[OPZ_TRACK_TAPE], out);
        fract32 t1 = (fract32)p[OPZ_P_FX1_SEND], t2 = (fract32)p[OPZ_P_FX2_SEND], dry = sub(SIM_FULL, t2);
        for (int i = 0; i < SIM_BLOCK_VALUES; i++) {
            s_main[i] = add(s_main[i], q(dry, out[i]));
            s_fxin[0][i] = add(s_fxin[0][i], q(t1, out[i]));
            s_fxin[1][i] = add(s_fxin[1][i], q(t2, out[i]));
        }
    }
    for (int k = 0; k < 2; k++) {
        int track = OPZ_TRACK_FX1 + k;
        const uint32_t *p = fx_words(track);
        if (g_mixer.fx_engine_track == track || g_mixer.fx_engine[k]) render_fx(track, p, s_fxin[k], out);
        else fx_model_render(k, track, p, s_fxin[k], out);
        fx_return(track, out);
    }
    if (g_mixer.fx_engine_track == OPZ_TRACK_MASTER)       /* the master plug, in place on the main mix */
        render_fx(OPZ_TRACK_MASTER, g_tracks[OPZ_TRACK_MASTER].current, s_main, NULL);
    else
        sim_chorus_render(&s_chorus, g_tracks[OPZ_TRACK_MASTER].current, s_main);
    sim_master_render(&s_master, g_tracks[OPZ_TRACK_MASTER].current, s_main);
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        l[i] = s_main[2 * i];
        r[i] = s_main[2 * i + 1];
    }
}
