/*
 * callbacks.c — opzsim's ModuleCallbackInterface: sequencer keys and clock, the host envelopes (ADSR and drum AHD),
 * the five shared tables in the device formats, and sample access.
 *
 * The envelope stage machines follow the OS's (dev/docs/host.md "Envelope"); the attack and decay/release tables
 * and the shared tables are generated from formulas that reproduce the device's to 1 LSB, never copied.
 * All maths that feeds audio is libm-free and built with -ffp-contract=off, so renders are the same on every machine.
 */
#include <stdio.h>
#include <string.h>

#include "host.h"

int g_env_calls;
SimSeq g_seq = { .bpm = 120, .playing = 1, .fx_timing = { 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5 }, .swing = 127 };
int g_sample_loaded;

#define PI  3.14159265358979323846
#define LN2 0.69314718055994530942

/* ---- deterministic maths -------------------------------------------------------------------------------------- */

double sim_sin(double x)
{
    double turns = x / (2.0 * PI);
    int64_t k = (int64_t)(turns + (turns >= 0 ? 0.5 : -0.5));
    x -= (double)k * 2.0 * PI;                       /* [-pi, pi] */
    if (x > PI / 2) x = PI - x;
    if (x < -PI / 2) x = -PI - x;                    /* [-pi/2, pi/2] */
    double term = x, sum = x, x2 = x * x;
    for (int n = 1; n < 20; n++) {
        term = -term * x2 / (double)((2 * n) * (2 * n + 1));
        sum += term;
    }
    return sum;
}

static double sim_cos(double x) { return sim_sin(x + PI / 2); }

double sim_exp2(double x)
{
    int64_t n = (int64_t)x;
    if ((double)n > x) n--;                          /* floor */
    double f = (x - (double)n) * LN2, term = 1.0, sum = 1.0;
    for (int i = 1; i < 30; i++) {
        term = term * f / (double)i;
        sum += term;
    }
    for (; n > 0; n--) sum *= 2.0;
    for (; n < 0; n++) sum *= 0.5;
    return sum;
}

static double sim_exp(double x) { return sim_exp2(x / LN2); }

static double sim_sqrt(double a)
{
    if (a <= 0) return 0;
    double x = a > 1 ? a : 1;
    for (int i = 0; i < 200; i++) {
        double y = 0.5 * (x + a / x);
        if (y >= x) break;
        x = y;
    }
    return x;
}

static fract32 q31(double x)
{
    double v = x * 2147483648.0;
    if (v >= 2147483647.0) return SIM_FULL;
    if (v <= -2147483648.0) return INT32_MIN;
    return (fract32)(int64_t)(v + (v >= 0 ? 0.5 : -0.5));
}

/* ---- shared tables (device formats, from the formulas below: dev/docs/host.md "Envelope" and "The instrument track
 * after the engine" describe the OS's, dev/docs/engines.md "Callbacks" their layout) ------------------------------ */

static fract32 s_klp[OPZ_KLP_LEN];
static fract32 s_sine[OPZ_SINE_LEN + 1];
static int16_t s_sine16[OPZ_SINE16_LEN];
static fract32 s_rf[5][OPZ_RF_ROWS * OPZ_RF_COLS];
static const fract32 *s_rf_ptr[5];
static fract32 s_release[OPZ_RELEASE_LEN];
static fract32 s_attack[128];

static void rf_column(int col, int row, double c[5])
{
    static const double freqs[30] = { 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800,
                                      1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500,
                                      16000, 20000 };
    static const double q_lp[9] = { 0.2, 0.4, 0.6, 0.8, 1.0, 4.0, 8.0, 16.0, 16.0 };
    static const double q_hp[9] = { 0.2, 0.4, 0.6, 0.8, 1.0, 2.0, 3.0, 4.0, 4.0 };
    if (col >= 30 && col <= 34) {                    /* flat; 30 and 34 with cancelling poles and zeros, as TE's */
        static const double edge[2][4] = { { 0.25, 0.5, 0.25, 0.5 }, { -0.75, 0.5, -0.75, 0.5 } };
        c[0] = 1;
        c[1] = c[2] = c[3] = c[4] = 0;
        if (col == 30 || col == 34)                  /* the blends into 29 and 35 go through these */
            for (int k = 0; k < 4; k++) c[1 + k] = edge[col == 34][k];
        return;
    }
    int lp = col < 30;
    double f = freqs[lp ? col : col - 35], q = lp ? q_lp[row] : q_hp[row];
    double w = 2 * PI * f / OPZ_SAMPLE_RATE, cw = sim_cos(w), al = sim_sin(w) / (2 * q), a0 = 1 + al;
    double b0 = lp ? (1 - cw) / 2 : (1 + cw) / 2;
    c[0] = b0 / a0;
    c[1] = (lp ? (1 - cw) : -(1 + cw)) / 2 / a0;
    c[2] = b0 / a0;
    c[3] = -cw / a0;
    c[4] = (1 - al) / a0;
}

static void tables_init(void)
{
    const double ln2000 = 7.6009024595420822, g2 = 0.70710678118654752440;
    for (int i = 0; i < OPZ_KLP_LEN; i++) {         /* two one-poles in series, -3 dB at 10 Hz * 2000^(i/128) */
        double w = 2 * PI * (10.0 * sim_exp(i / 128.0 * ln2000)) / OPZ_SAMPLE_RATE;
        double a = (1 - g2 * sim_cos(w)) / (1 - g2);
        s_klp[i] = q31(1 - (a - sim_sqrt(a * a - 1)));
    }
    for (int i = 0; i <= OPZ_SINE_LEN; i++) {
        double v = OPZ_SINE_PEAK * sim_sin(2 * PI * i / OPZ_SINE_LEN);
        s_sine[i] = (fract32)(int64_t)(v + (v >= 0 ? 0.5 : -0.5));
    }
    for (int k = 0; k < OPZ_SINE16_LEN; k++) {
        double v = 32768 * sim_sin(2 * PI * k / OPZ_SINE16_LEN);
        int64_t r = (int64_t)(v + (v >= 0 ? 0.5 : -0.5));
        s_sine16[k] = (int16_t)(r > 32767 ? 32767 : r < -32768 ? -32768 : r);
    }
    for (int row = 0; row < OPZ_RF_ROWS; row++)
        for (int col = 0; col < OPZ_RF_COLS; col++) {
            double c[5];
            rf_column(col, row, c);
            for (int k = 0; k < 5; k++) s_rf[k][row * OPZ_RF_COLS + col] = q31(c[k]);
        }
    for (int k = 0; k < 5; k++) s_rf_ptr[k] = s_rf[k];
    for (int i = 0; i < OPZ_RELEASE_LEN; i++) {   /* decay/release: e^(-1/tau), tau in samples */
        double tau = i == 0 ? 33.6471095 : 0.957620 + 248.822678 * i + 11.724448 * sim_exp(10.1 * i / 127.0);
        s_release[i] = q31(sim_exp(-1.0 / tau));
    }
    for (int i = 1; i < 128; i++)                    /* attack step per sample: 2.017 / step samples to 0.99 */
        s_attack[i] = q31(0.00574198125 * sim_exp(-11.1 * i / 127.0));
    s_attack[0] = 10 * s_attack[1] - 4;
}

const fract32 *sim_sine_table(void) { return s_sine; }
const fract32 *sim_klp_table(void) { return s_klp; }
const fract32 *const *sim_rf_tables(void) { return s_rf_ptr; }

/* An instrument's onNoteOn runs in a task, or inside a stolen voice's render: it may call getSample and nothing else
 * of the OS (ph3 v1 read the sequencer there and hung the OP-Z twice; dev/docs/engines.md, rule 6). Reported once per
 * callback. Effects are exempt: TE's delay and reverbs set the sequencer from theirs. */
static void note_on_call(const char *name, int bit)
{
    static int reported;
    if (!g_call_note_on || (reported & bit)) return;
    reported |= bit;
    sim_error("onNoteOn calls %s: an instrument's onNoteOn may call getSample only; read the sequencer and drive the "
              "envelope from render (dev/docs/engines.md, rule 6)", name);
}

/* ---- sequencer ------------------------------------------------------------------------------------------------ */

static void seq_set(int key, int value)
{
    int id = key & 0xffff, index = (key >> 16) & 0xffff;
    note_on_call("sequencerSetValue", 1);
    if (g_verbose) sim_info("cb", "sequencerSetValue(id %d, index %d, %d)", id, index, value);
    if (id == 1) g_seq.ducker = value;
    else if (id == 2 && index < SIM_TRACKS) g_seq.fx_timing[index] = value & 0x1f;
    else if (id == 3 && index < SIM_TRACKS) g_seq.fx_flag[index] = value > 0;
}

static int seq_get(int key)
{
    int id = key & 0xffff, index = (key >> 16) & 0xffff, v;
    note_on_call("sequencerGetValue", 2);
    if (id < 16 && g_seq.override_set[id]) v = g_seq.override_value[id];
    else if (id == 2) v = index < SIM_TRACKS ? g_seq.fx_timing[index] : 0;
    else if (id == 3) v = index < SIM_TRACKS ? g_seq.fx_flag[index] : 0;
    else if (id == 4) v = (int)(g_seq.bpm + 0.5);
    else if (id == 5) v = g_seq.playing;
    else if (id == 6) v = g_seq.step;
    else if (id == 7) v = g_seq.tick;
    else if (id == 8) v = 0;
    else v = -1;
    if (g_verbose) sim_info("cb", "sequencerGetValue(id %d, index %d) = %d", id, index, v);
    return v;
}

/* Play from (0, 0), or stop as the OS does: the step jumps to 0 (tick < 8) or to the pattern's last step. */
void sim_seq_transport(int play, int64_t t)
{
    if (play) {
        g_seq.playing = 1;
        g_seq.step = g_seq.tick = 0;
        g_seq.origin = t;
        g_seq.ticks = 0;
    } else if (g_seq.playing) {
        g_seq.step = g_seq.tick < 8 ? 0 : 15;
        g_seq.playing = 0;
    }
}

/* 24 ticks per sixteenth (96 per beat), tick k due at k * 44100 * 60 / (96 * BPM) frames, run between blocks; the
 * counter runs while stopped and the global step wraps at 16. A block reads the tick after the one just played. */
void sim_seq_clock(int64_t t)
{
    while ((double)g_seq.ticks * 27562.5 <= (double)(t - g_seq.origin) * g_seq.bpm) {
        host_tick(g_seq.tick, t);   /* the arpeggiator, before the tick advances (as the OS's tick) */
        if (++g_seq.tick == 24) {
            g_seq.tick = 0;
            if (++g_seq.step >= 16) g_seq.step = 0;
        }
        g_seq.ticks++;
    }
}

/* ---- envelopes (dev/docs/host.md "Envelope") ------------------------------------------------------------------ */

#define ENV_THRESHOLD   0x0010624D   /* -66 dB: release and fades end at or below it, the voice is freed */
#define ENV_ATTACK_DONE 0x7EB851EC   /* 0.99 */
#define ENV_IDLE_COEF   0x70000000
#define ENV_FADE_LIMIT  0x4D7A786C   /* 0.6053: a fade loses at most level * 0.6053 / 64 per sample */

static void env_idle(SimEnv *e)
{
    e->stage = OPZ_STAGE_IDLE;
    e->step = 0;
    e->coef = ENV_IDLE_COEF;
}

/* stages 5 and 6 of both callbacks: the step can only shrink, coef is left as it is */
static int fade_step(SimEnv *e)
{
    if (e->level <= ENV_THRESHOLD) return 0;
    int32_t lim = opz_mul_q31(e->level, ENV_FADE_LIMIT) >> 6, cur = opz_sub_q31(0, e->step);
    e->step = opz_sub_q31(0, cur < lim ? cur : lim);
    return 1;
}

static void update_adsr(ADSR *env, uint32_t a, uint32_t d, uint32_t s, uint32_t r)
{
    note_on_call("updateParametersADSR", 4);
    SimEnv *e = (SimEnv *)env;
    g_env_calls++;
    int32_t sustain = (int32_t)(s & 0x7fffffff);
    int32_t dcoef = s_release[(d >> 24) & 127], rcoef = s_release[(r >> 24) & 127];
    if (dcoef < s_release[1]) dcoef = s_release[1];          /* decay is never faster than index 1 */
    e->attack_step = s_attack[(a >> 24) & 127];
    if (e->release) {                                        /* note-off: release from any stage */
        if (e->stage != OPZ_STAGE_IDLE) {
            e->coef = rcoef;
            e->step = 0;
            e->stage = OPZ_STAGE_RELEASE;
        }
        e->release = 0;
    }
    switch (e->stage) {
    case OPZ_STAGE_ATTACK:
        if (e->level < ENV_ATTACK_DONE) {
            e->step = e->attack_step;
            e->coef = SIM_FULL;
            return;
        }
        e->stage = OPZ_STAGE_DECAY;
        /* fall through */
    case OPZ_STAGE_DECAY:
        if (e->level > sustain) {
            e->coef = dcoef;
            e->step = 0;
        } else {
            e->stage = OPZ_STAGE_SUSTAIN;                     /* the decay's coef runs one more block */
        }
        return;
    case OPZ_STAGE_SUSTAIN:
        e->step = opz_sub_q31(sustain, e->level) >> 8;
        e->coef = SIM_FULL;
        return;
    case OPZ_STAGE_RELEASE:
        if (e->level > ENV_THRESHOLD) {
            e->coef = rcoef;
            e->step = 0;
            return;
        }
        break;
    case OPZ_STAGE_FADE:
    case OPZ_STAGE_FADE2:
        if (fade_step(e)) return;
        break;
    default:
        return;
    }
    env_idle(e);
}

/* The drum envelope: positions along the sound, stage 1 attack, 7 hold, 4 decay, 0 done; note-off is ignored (its
 * release flag stays set). */
static void update_ahd(ADSR *env, uint32_t pos, uint32_t attack_end, uint32_t hold_end, uint32_t decay_end,
                       fract32 coef, fract32 shape)
{
    note_on_call("updateParametersAHD", 8);
    SimEnv *e = (SimEnv *)env;
    g_env_calls++;
    switch (e->stage) {
    case OPZ_STAGE_ATTACK:
        if (attack_end > pos) {
            e->coef = SIM_FULL;
            e->step = (int32_t)(0x7fffffffu / (attack_end - pos));
            return;
        }
        e->stage = OPZ_STAGE_HOLD;
        /* fall through */
    case OPZ_STAGE_HOLD:
        if (pos < hold_end) {
            e->level = SIM_FULL;
            e->coef = SIM_FULL;
            e->step = 0;
            return;
        }
        e->stage = OPZ_STAGE_RELEASE;
        /* fall through */
    case OPZ_STAGE_RELEASE: {
        if (decay_end <= pos) break;
        uint32_t left = decay_end - pos;
        int32_t span = (int32_t)(decay_end - hold_end);
        int64_t f = (int64_t)(int32_t)left * ((int64_t)1 << 31) / (span ? span : 1);
        if (f > SIM_FULL) f = SIM_FULL;
        if (f < INT32_MIN) f = INT32_MIN;
        fract32 u = opz_sub_q31(SIM_FULL, opz_mul_q31(opz_mul_q31(opz_mul_q31(shape, (fract32)f), shape), shape));
        fract32 u4 = opz_mul_q31(u, opz_mul_q31(u, opz_mul_q31(u, u)));
        int32_t lin = -(e->level / (int32_t)(left > OPZ_BLOCK_FRAMES ? left : OPZ_BLOCK_FRAMES));
        e->coef = coef;
        e->step = opz_mul_q31(u4, lin);
        return;
    }
    case OPZ_STAGE_FADE:
        if (fade_step(e)) return;
        break;
    case OPZ_STAGE_FADE2:
        e->coef = SIM_FULL;
        if (e->level > ENV_THRESHOLD) {
            e->step = -(opz_mul_q31(e->level, ENV_FADE_LIMIT) >> 6);
            return;
        }
        break;
    default:
        return;
    }
    env_idle(e);
}

/* A voice starts: level 0, attack with the last attack step, gate on. */
void sim_env_note_on(SimEnv *e)
{
    e->level = 0;
    e->coef = SIM_FULL;
    e->step = e->attack_step;
    e->stage = OPZ_STAGE_ATTACK;
    e->gate = 1;
    e->release = 0;
}

/* Note-off: the next updateParametersADSR moves the envelope to its release. */
void sim_env_note_off(SimEnv *e)
{
    e->release = 1;
    e->gate = 0;
}

/* A voice is stolen or killed: stage 5, about -level/256 per sample, ~7 ms to idle. */
void sim_env_fade(SimEnv *e)
{
    e->stage = OPZ_STAGE_FADE;
    e->coef = 0x7f000000;
    e->step = -opz_mul_q31(e->level, 0x007fffff);
    e->gate = 0;
    e->release = 0;
}

/* The voice is freed. */
void sim_env_free(SimEnv *e)
{
    e->level = 0;
    e->coef = 0;
    e->step = 0;
    e->stage = OPZ_STAGE_IDLE;
    e->gate = 0;
    e->release = 0;
}

/* ---- samples, presets, IIR ------------------------------------------------------------------------------------ */

static int16_t s_sample[SIM_SAMPLE_MAX_FRAMES];
static OpzSampleSlice s_slice;

/* The pack's one sample, served for every note: `sample builtin`, `sample file` or the lab's (ws_sample_data). */
static const void *get_sample(int pack, uint8_t note)
{
    if (g_verbose) sim_info("cb", "getSample(0x%08x, %d)", (unsigned)pack, note);
    return g_sample_loaded && (uint32_t)pack == SIM_SAMPLE_PACK_ID ? &s_slice : NULL;
}

int16_t *sim_sample_store(int frames)
{
    s_slice.data = s_sample;
    s_slice.frames = frames < 0 ? 0 : frames > SIM_SAMPLE_MAX_FRAMES ? SIM_SAMPLE_MAX_FRAMES : frames;
    s_slice.knobs = 8192;
    s_slice.rate = OPZ_SLICE_RATE_UNITY;
    return s_sample;
}

int sim_sample_frames(void) { return (int)s_slice.frames; }

/* `sample builtin`: one second of a decaying 440 Hz sine at -6 dBFS. */
void sim_sample_builtin(void)
{
    int16_t *x = sim_sample_store(OPZ_SAMPLE_RATE);
    for (int i = 0; i < OPZ_SAMPLE_RATE; i++) {
        double v = 0.5 * sim_exp2(-4.0 * i / OPZ_SAMPLE_RATE) * sim_sin(2 * PI * 440.0 * i / OPZ_SAMPLE_RATE);
        x[i] = (int16_t)(int32_t)(v * 32767.0 + (v >= 0 ? 0.5 : -0.5));
    }
}

static int get_preset_data(int a, int b, void *out)
{
    note_on_call("getPresetData", 16);
    (void)a; (void)b; (void)out;
    return 0;
}

static void iir_peak(IIRFilter *f, uint16_t freq, uint8_t gain)
{
    note_on_call("IIRFilter_updateCoefficientsPeak", 32);
    (void)f; (void)freq; (void)gain;
    static int warned;
    if (!warned++) sim_warning("IIRFilter_updateCoefficientsPeak is not modelled (no TE engine uses it)");
}

static void iir_filter(IIRFilter *f, fract16 *buf, uint8_t n)
{
    note_on_call("IIRFilter_filter", 64);
    (void)f; (void)buf; (void)n;
}

void sim_callbacks_init(ModuleCallbackInterface *cb)
{
    tables_init();
    memset(cb, 0, sizeof *cb);
    cb->sequencerSetValue = seq_set;
    cb->sequencerGetValue = seq_get;
    cb->k_lp_table = s_klp;
    cb->g_sine = s_sine;
    cb->g_sineTable = s_sine16;
    cb->rFilterCoeffs = s_rf_ptr;
    cb->releaseTable = s_release;
    cb->updateParametersADSR = update_adsr;
    cb->updateParametersAHD = update_ahd;
    cb->getSample = get_sample;
    cb->getPresetData = get_preset_data;
    cb->IIRFilter_updateCoefficientsPeak = iir_peak;
    cb->IIRFilter_filter = iir_filter;
}
