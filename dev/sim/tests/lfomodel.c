/*
 * Self-tests of the track LFO model (src/lfo.c) for the note-triggered shapes (dev/docs/host.md "LFO"): the one-shot
 * "saw (single)" is one linear fall of the parameter word over one LFO period that then holds the knob's value. A
 * voice start restarts it (and bell, triangle, square, saw and random), a block does not. Bell is the sine wave and
 * the triggered saw the free saw, restarted at each note, and random draws a level at its first evaluation. Exit 1 on
 * a failure.
 */
#include <math.h>
#include <stdio.h>
#include <string.h>

#include "host.h"

/* what lfo.c and callbacks.c need from the rest of the host */
int g_verbose;
void sim_info(const char *tag, const char *fmt, ...) { (void)tag, (void)fmt; }
void sim_warning(const char *fmt, ...) { (void)fmt; }
void sim_error(const char *fmt, ...) { (void)fmt; }
volatile int g_call_note_on;
void host_tick(int tick, int64_t time) { (void)tick, (void)time; }

static int s_failed;

static void check(int ok, const char *what)
{
    printf("%s %s\n", ok ? "ok     " : "FAILED ", what);
    s_failed += !ok;
}

static uint32_t word(int b) { return (uint32_t)b * 0x808080u + ((uint32_t)b >> 1); }

static void words(uint32_t *w, int target, int shape, int speed, int depth, int level)
{
    for (int i = 0; i < OPZ_NUM_PARAMS; i++) w[i] = 0;
    w[OPZ_P_LEVEL] = word(level);
    w[OPZ_P_LFO_DEPTH] = word(depth);
    w[OPZ_P_LFO_SPEED] = word(speed);
    w[OPZ_P_LFO_TARGET] = word(target);
    w[OPZ_P_LFO_SHAPE] = word(shape);
}

static double q31(uint32_t w) { return w / 2147483648.0; }

int main(void)
{
    static ModuleCallbackInterface cb;
    sim_callbacks_init(&cb);   /* builds g_sine */
    g_seq.bpm = 120;
    uint32_t in[OPZ_NUM_PARAMS], out[OPZ_NUM_PARAMS + 1];
    const double pos2 = pow(2.0 * (0x7fffffff - 0x41800000) / 2147483648.0, 2);   /* depth 255 */
    const double inc = 120.0 * 64 * 6464;                                           /* speed 32: K 64 */
    const int blocks = (int)ceil(4294967296.0 / inc);

    /* one-shot on level, knob at 0, depth 255, synced speed 32 (one period = 1.004 sixteenths at 120 BPM) */
    SimLfo l;
    memset(&l, 0, sizeof l);
    words(in, 224, 255, 32, 255, 0);
    sim_lfo_note(&l, in, out);
    double worst = 0, first = q31(out[OPZ_P_LEVEL]);
    for (int n = 1; n < blocks; n++) {
        sim_lfo_render(&l, in, out);
        double want = pos2 * (1.0 - n * inc / 4294967296.0);
        worst = fmax(worst, fabs(q31(out[OPZ_P_LEVEL]) - want));
    }
    check(fabs(first - pos2) < 1e-6, "one-shot: starts at the top (knob + 95.4 % of the range at depth 255)");
    check(worst < 1e-6, "one-shot: a straight line down to the knob's value over one LFO period (not exponential)");
    int held = 1;
    for (int n = 0; n < 200; n++) {
        sim_lfo_render(&l, in, out);
        held &= out[OPZ_P_LEVEL] == in[OPZ_P_LEVEL];
    }
    check(held, "one-shot: then holds the knob's value, block after block");
    sim_lfo_note(&l, in, out);
    check(fabs(q31(out[OPZ_P_LEVEL]) - pos2) < 1e-6, "one-shot: a voice start restarts it from the top");

    /* the same with depth below 128: from the bottom up to the knob */
    memset(&l, 0, sizeof l);
    words(in, 224, 255, 32, 0, 200);
    sim_lfo_note(&l, in, out);
    double lo = q31(out[OPZ_P_LEVEL]);
    for (int n = 0; n < blocks + 4; n++) sim_lfo_render(&l, in, out);
    check(lo < 0.1 * q31(word(200)) && out[OPZ_P_LEVEL] == in[OPZ_P_LEVEL],
          "one-shot, negative depth: rises from near 0 back to the knob's value");

    /* on pitch: unipolar and not halved, up to +381 cents */
    memset(&l, 0, sizeof l);
    words(in, 160, 255, 32, 255, 0);
    sim_lfo_note(&l, in, out);
    double cents = (q31(out[OPZ_NUM_PARAMS]) - 0.5) * 2 * 400;
    check(fabs(cents - 381.5) < 1.0, "one-shot on pitch: starts 381 cents up and glides down to the note");

    /* bell = the sine restarted at each note: on level it rises from the knob to the top and back (1 - cos) / 2 */
    SimLfo b, s;
    memset(&b, 0, sizeof b);
    memset(&s, 0, sizeof s);
    uint32_t bin[OPZ_NUM_PARAMS], sin_[OPZ_NUM_PARAMS], bout[OPZ_NUM_PARAMS + 1], sout[OPZ_NUM_PARAMS + 1];
    words(bin, 224, 128, 32, 255, 0);
    words(sin_, 224, 0, 32, 255, 0);
    sim_lfo_note(&b, bin, bout);
    sim_lfo_note(&s, sin_, sout);   /* free-running: not restarted (here: its first evaluation) */
    int same = 1;
    double peak = 0;
    for (int n = 0; n < blocks; n++) {
        sim_lfo_render(&b, bin, bout);
        sim_lfo_render(&s, sin_, sout);
        same &= bout[OPZ_P_LEVEL] == sout[OPZ_P_LEVEL];
        peak = fmax(peak, q31(bout[OPZ_P_LEVEL]));
    }
    check(same && fabs(peak - pos2) < 0.01, "bell: the sine's wave (from the knob up to the top and back)");
    for (int n = 0; n < blocks / 3; n++) sim_lfo_render(&b, bin, bout), sim_lfo_render(&s, sin_, sout);
    sim_lfo_note(&b, bin, bout);
    sim_lfo_note(&s, sin_, sout);
    check(q31(bout[OPZ_P_LEVEL]) < 1e-4 && q31(sout[OPZ_P_LEVEL]) > 0.01,
          "bell restarts at a voice start (from the knob's value); the free sine runs on");

    /* the triggered saw is the free saw (rising), restarted */
    memset(&b, 0, sizeof b);
    words(bin, 224, 200, 32, 255, 0);
    for (int n = 0; n < 20; n++) sim_lfo_render(&b, bin, bout);
    sim_lfo_note(&b, bin, bout);
    uint32_t a0 = bout[OPZ_P_LEVEL];
    sim_lfo_render(&b, bin, bout);
    check(a0 == bin[OPZ_P_LEVEL] && bout[OPZ_P_LEVEL] > a0, "triggered saw: restarts at the knob and rises");

    /* random, free-running and slow: the OS's LFO starts with no value drawn, so the first evaluation draws one
     * instead of holding the centre for half a cycle; the generator starts from the OS's seed at every setup */
    SimLfo r1, r2, centre;
    words(bin, 224, 96, 128, 255, 0);
    memset(&centre, 0, sizeof centre);   /* a value (0: the centre) and a half already drawn */
    centre.started = 1;
    sim_lfo_render(&centre, bin, bout);
    uint32_t mid = bout[OPZ_P_LEVEL];
    sim_lfo_seed();
    sim_lfo_init(&r1);
    sim_lfo_render(&r1, bin, bout);
    uint32_t drawn = bout[OPZ_P_LEVEL];
    sim_lfo_seed();
    sim_lfo_init(&r2);
    sim_lfo_render(&r2, bin, bout);
    check(drawn != mid && bout[OPZ_P_LEVEL] == drawn, "random: a level drawn at the first evaluation, each setup the same");

    printf("lfo model: %s\n", s_failed ? "FAILED" : "ok");
    return s_failed ? 1 : 0;
}
