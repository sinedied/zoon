/*
 * Self-tests of the arpeggiator model (src/arp.c) against the OP-Z's (dev/docs/host.md "Arpeggiator"): each
 * pattern's order, the speeds, the six styles' steps, the range, the note lengths, the first note and the reset,
 * the grid while the sequencer plays and the project's swing. Exit 1 on a failure.
 */
#include <stdio.h>
#include <string.h>

#include "host.h"

static int s_failed;

typedef struct Rec {
    int on[256], vel[256], at[256], p2[256], n;
    int off_at[256], noffs;
    const uint8_t *bytes;
    SimArp *arp;
    int tick;
} Rec;

static void on(void *ctx, int note, int vel, int id)
{
    (void)id;
    Rec *r = ctx;
    if (r->n == 256) return;
    uint8_t b[OPZ_NUM_PARAMS];
    memcpy(b, r->bytes, sizeof b);
    sim_arp_delta(r->arp, b);
    r->on[r->n] = note, r->vel[r->n] = vel, r->at[r->n] = r->tick, r->p2[r->n++] = b[OPZ_P_P2];
}

static void off(void *ctx, int note, int id)
{
    (void)note, (void)id;
    Rec *r = ctx;
    if (r->noffs < 256) r->off_at[r->noffs++] = r->tick;
}

static void bytes_for(uint8_t *b, int speed, int pattern, int style, int range, int note_style)
{
    memset(b, 0, OPZ_NUM_PARAMS);
    b[OPZ_P_P2] = 100;
    b[OPZ_P_LFO_DEPTH] = (uint8_t)speed;
    b[OPZ_P_LFO_SPEED] = (uint8_t)pattern;
    b[OPZ_P_LFO_TARGET] = (uint8_t)style;
    b[OPZ_P_LFO_SHAPE] = (uint8_t)range;
    b[OPZ_P_NOTE_STYLE] = (uint8_t)note_style;
}

/* One tick at absolute tick t from the start (the global step runs with it), no swing. */
static void tick_at(SimArp *a, const uint8_t *b, int t, int running, const SimArpIo *io)
{
    sim_arp_tick(a, b, 64, t % 24, t / 24 % 16, 127, running, io);
}

/* One bar playing (16 sixteenths of the global step) with C4 held from tick 0, at a speed and the project's swing. */
static void swing_bar(Rec *r, uint8_t *b, int speed, int swing)
{
    static SimArp a;
    bytes_for(b, speed, 0, 0, 0, 0);
    memset(r, 0, sizeof *r);
    sim_arp_init(&a);
    r->bytes = b;
    r->arp = &a;
    SimArpIo io = { on, off, r };
    sim_arp_key(&a, 60, 100, 1);
    for (r->tick = 0; r->tick < 16 * 24; r->tick++) sim_arp_tick(&a, b, 64, r->tick % 24, r->tick / 24, swing, 1, &io);
}

/* Held notes pressed in order (velocity 90 + index), `ticks` ticks from tick 0, stopped. */
static void run(Rec *r, const uint8_t *b, const int *notes, int n, int ticks)
{
    static SimArp a;
    memset(r, 0, sizeof *r);
    sim_arp_init(&a);
    r->bytes = b;
    r->arp = &a;
    SimArpIo io = { on, off, r };
    for (int i = 0; i < n; i++) sim_arp_key(&a, notes[i], 90 + i, i + 1);
    for (r->tick = 0; r->tick < ticks; r->tick++) tick_at(&a, b, r->tick, 0, &io);
}

static void expect_notes(const char *what, const Rec *r, const int *want, int n)
{
    int ok = r->n >= n;
    for (int i = 0; i < n && ok; i++) ok = r->on[i] == want[i];
    printf("%s %s:", ok ? "ok     " : "FAILED ", what);
    for (int i = 0; i < r->n && i < n + 2; i++) printf(" %d", r->on[i]);
    if (!ok) {
        printf("  (want");
        for (int i = 0; i < n; i++) printf(" %d", want[i]);
        printf(")");
    }
    printf("\n");
    s_failed += !ok;
}

static void check(int ok, const char *what)
{
    printf("%s %s\n", ok ? "ok     " : "FAILED ", what);
    s_failed += !ok;
}

int main(void)
{
    static const int ecg[3] = { 64, 60, 67 };   /* E4 C4 G4 pressed in that order */
    uint8_t b[OPZ_NUM_PARAMS];
    Rec r;

    /* patterns at 1/16 (byte 13 = 127: 24 ticks), style 1, range 0 */
    static const struct { int byte; const char *name; int want[8]; } k_pat[] = {
        { 0, "manual (press order)", { 64, 60, 67, 64, 60, 67, 64, 60 } },
        { 43, "up", { 60, 64, 67, 60, 64, 67, 60, 64 } },
        { 86, "down", { 67, 64, 60, 67, 64, 60, 67, 64 } },
        { 128, "up/down (no repeated ends)", { 60, 64, 67, 64, 60, 64, 67, 64 } },
        { 171, "down/up", { 67, 64, 60, 64, 67, 64, 60, 64 } },
    };
    for (size_t i = 0; i < sizeof k_pat / sizeof k_pat[0]; i++) {
        bytes_for(b, 127, k_pat[i].byte, 0, 0, 0);
        run(&r, b, ecg, 3, 24 * 8);
        char what[64];
        snprintf(what, sizeof what, "pattern %s", k_pat[i].name);
        expect_notes(what, &r, k_pat[i].want, 8);
    }
    bytes_for(b, 127, 255, 0, 255, 0);
    run(&r, b, ecg, 3, 24 * 48);
    int held_only = r.n == 48, seen[128] = { 0 }, distinct = 0;
    for (int i = 0; i < r.n; i++) {
        held_only &= r.on[i] == 60 || r.on[i] == 64 || r.on[i] == 67;
        distinct += !seen[r.on[i]]++;
    }
    check(held_only && distinct == 3, "pattern random: 48 notes, only the held ones (range ignored), all three heard");

    /* speeds: ticks between notes (24 per sixteenth) */
    static const int k_ticks[8] = { 96, 48, 32, 24, 16, 12, 8, 6 };
    for (int s = 0; s < 8; s++) {
        int byte = s ? 32 * s : 4;
        bytes_for(b, byte, 43, 0, 0, 0);
        run(&r, b, ecg, 3, 96 * 4);
        int ok = r.n == 4 * 96 / k_ticks[s] && r.at[0] == 0;
        for (int i = 1; i < r.n && ok; i++) ok = r.at[i] - r.at[i - 1] == k_ticks[s];
        char what[96];
        snprintf(what, sizeof what, "speed byte %d: a note every %d ticks (%d in a bar, from the first tick)", byte,
                 k_ticks[s], r.n);
        check(ok, what);
    }
    check(sim_arp_speed_ticks(255) == 6 && sim_arp_speed_ticks(31) == 96, "speed table ends: 255 = 1/64, 4..31 = 1/4");

    /* styles at 1/16, pattern up: C E G (pressed E C G) */
    static const struct { int byte; const char *name; int n; int want[9]; } k_style[] = {
        { 0, "1 (plain)", 6, { 60, 64, 67, 60, 64, 67 } },
        { 43, "2 (top +12 on 2, 5, 8)", 8, { 60, 79, 64, 67, 79, 60, 64, 79 } },
        { 86, "3 (bass, arp above it)", 8, { 60, 64, 60, 60, 67, 60, 60, 64 } },
        { 128, "4 (as 3, bass +12 on 3, 6)", 8, { 60, 64, 72, 60, 67, 72, 60, 64 } },
        { 171, "5 (+0, +7, +12)", 6, { 60, 71, 79, 60, 71, 79 } },
        { 214, "6 (bass, soft note, tie)", 6, { 60, 60, 60, 64, 60, 67 } },
    };
    for (size_t i = 0; i < sizeof k_style / sizeof k_style[0]; i++) {
        bytes_for(b, 127, 43, k_style[i].byte, 0, 0);
        run(&r, b, ecg, 3, 24 * 9);
        char what[64];
        snprintf(what, sizeof what, "style %s", k_style[i].name);
        expect_notes(what, &r, k_style[i].want, k_style[i].n);
    }
    bytes_for(b, 127, 43, 214, 0, 0);
    run(&r, b, ecg, 3, 24 * 6);
    check(r.n == 4 && r.at[1] == 24 && r.at[2] == 72 && r.vel[0] == 91 && r.vel[1] == 64,
          "style 6: three arp steps per loop (the third a tie), the soft note at velocity 64, the bass at the key's");
    check(r.p2[0] == 100 && r.p2[1] == 136, "style 6: P2 +36 lands on the soft note (the next step's change)");

    /* range */
    static const int c4[1] = { 60 };
    static const struct { int byte; int n; int want[10]; const int *held; int nheld; } k_range[] = {
        { 85, 3, { 60, 60, 60 }, c4, 1 },
        { 86, 4, { 60, 72, 60, 72 }, c4, 1 },
        { 171, 6, { 60, 72, 84, 60, 72, 84 }, c4, 1 },
        { 255, 4, { 60, 72, 84, 60 }, c4, 1 },
        { 100, 6, { 60, 64, 67, 72, 76, 79 }, ecg, 3 },
        { 200, 10, { 60, 64, 67, 72, 76, 79, 84, 88, 91, 100 }, ecg, 3 },
    };
    for (size_t i = 0; i < sizeof k_range / sizeof k_range[0]; i++) {
        bytes_for(b, 127, 43, 0, k_range[i].byte, 0);
        run(&r, b, k_range[i].held, k_range[i].nheld, 24 * k_range[i].n);
        char what[64];
        snprintf(what, sizeof what, "range %d, %d note(s) held", k_range[i].byte, k_range[i].nheld);
        expect_notes(what, &r, k_range[i].want, k_range[i].n);
    }
    bytes_for(b, 127, 43, 0, 100, 0);
    run(&r, b, ecg, 3, 24 * 6);
    check(r.vel[3] == 100 && r.vel[0] == 91, "range: octave copies play at velocity 100, held notes at the key's");

    /* note length: poly the track's (64 → 10 ticks), legato two steps less a tick */
    bytes_for(b, 127, 43, 0, 0, 0);
    run(&r, b, c4, 1, 24 * 3);
    check(r.noffs >= 2 && r.off_at[0] == 10 && r.off_at[1] == 34, "note length (poly, byte 64): 10 ticks");
    bytes_for(b, 127, 43, 0, 0, 255);
    run(&r, b, c4, 1, 24 * 4);
    check(r.noffs >= 1 && r.off_at[0] == 47, "note length (legato): 2 steps - 1 tick, the notes overlap");

    /* first note, release and reset: stopped, it plays on the first tick after the keys; after 25 ticks without
     * a key it starts over, sooner it carries on */
    {
        static SimArp a;
        Rec q;
        memset(&q, 0, sizeof q);
        bytes_for(b, 127, 43, 0, 0, 0);
        q.bytes = b, q.arp = &a;
        SimArpIo io = { on, off, &q };
        sim_arp_init(&a);
        for (q.tick = 0; q.tick < 7; q.tick++) tick_at(&a, b, q.tick, 0, &io);
        for (int i = 0; i < 3; i++) sim_arp_key(&a, ecg[i], 100, i + 1);
        for (; q.tick < 7 + 48; q.tick++) tick_at(&a, b, q.tick, 0, &io);   /* 60 at 7, 64 at 31 */
        for (int i = 0; i < 3; i++) sim_arp_release(&a, i + 1);
        for (; q.tick < 7 + 48 + 20; q.tick++) tick_at(&a, b, q.tick, 0, &io);
        for (int i = 0; i < 3; i++) sim_arp_key(&a, ecg[i], 100, i + 1);   /* back within 24 ticks: 67 next */
        for (; q.tick < 7 + 48 + 20 + 24; q.tick++) tick_at(&a, b, q.tick, 0, &io);
        for (int i = 0; i < 3; i++) sim_arp_release(&a, i + 1);
        for (; q.tick < 200; q.tick++) tick_at(&a, b, q.tick, 0, &io);
        for (int i = 0; i < 3; i++) sim_arp_key(&a, ecg[i], 100, i + 1);   /* after the reset: 60 again, at once */
        int t_again = q.tick;
        for (; q.tick < 210; q.tick++) tick_at(&a, b, q.tick, 0, &io);
        check(q.n == 4 && q.at[0] == 7 && q.on[0] == 60 && q.at[1] == 31 && q.on[1] == 64 && q.on[2] == 67 &&
                  q.at[2] == 79 && q.on[3] == 60 && q.at[3] == t_again,
              "stopped: first note on the key's tick; a quick re-press continues, after 25 empty ticks it restarts");
    }

    /* playing: the grid stays on the sixteenths; after a reset a key in ticks 0-3 plays at once, later ones wait */
    {
        static SimArp a;
        Rec q;
        bytes_for(b, 127, 43, 0, 0, 0);
        for (int late = 0; late < 2; late++) {
            memset(&q, 0, sizeof q);
            q.bytes = b, q.arp = &a;
            SimArpIo io = { on, off, &q };
            sim_arp_init(&a);
            int key = late ? 24 + 12 : 24 + 2;
            for (q.tick = 0; q.tick < 96; q.tick++) {
                if (q.tick == key) sim_arp_key(&a, 60, 100, 1);
                tick_at(&a, b, q.tick, 1, &io);
            }
            int want = late ? 48 : key, next = late ? 72 : 48;
            check(q.n >= 2 && q.at[0] == want && q.at[1] == next,
                  late ? "playing: a key at tick 12 of a sixteenth waits for the next one"
                       : "playing: a key at tick 2 of a sixteenth plays at once, then on the grid");
        }
    }

    /* swing: notes in odd sixteenths move by g ticks (1-10, late above 127, early below); a swung tick the grid never
     * reaches drops them (1/64 at g >= 6 or g <= -7), g = -L merges one per odd sixteenth */
    {
        Rec q;
        check(sim_arp_swing_ticks(127) == 0 && sim_arp_swing_ticks(131) == 0 && sim_arp_swing_ticks(132) == 1 &&
                  sim_arp_swing_ticks(193) == 6 && sim_arp_swing_ticks(255) == 10 && sim_arp_swing_ticks(0) == -10,
              "swing byte: none within 4 of 127, then 1..10 ticks late (above) or early (below)");
        swing_bar(&q, b, 255, 127);
        check(q.n == 64, "swing none, 1/64: 64 notes a bar");
        swing_bar(&q, b, 255, 170);
        check(q.n == 64 && q.at[3] == 18 && q.at[4] == 28 && q.at[8] == 48,
              "swing 170 (4 ticks), 1/64: every note, those of odd sixteenths 4 ticks late");
        swing_bar(&q, b, 255, 255);
        int even = 1;
        for (int i = 0; i < q.n; i++) even &= (q.at[i] / 24) % 2 == 0;
        check(q.n == 32 && even, "swing 255 (10 ticks), 1/64: the odd sixteenths' notes are dropped (32 a bar)");
        swing_bar(&q, b, 255, 55);
        check(q.n == 56, "swing 55 (-6 ticks = -L), 1/64: one note merged per odd sixteenth (56 a bar)");
        swing_bar(&q, b, 127, 255);
        check(q.n == 16 && q.at[0] == 0 && q.at[1] == 34 && q.at[2] == 48,
              "swing 255, 1/16: every note, odd sixteenths 10 ticks late");
    }

    /* the style change reaches every note on the track, the arp off too (style 6: P2 +36) */
    {
        SimArp a;
        sim_arp_init(&a);
        bytes_for(b, 0, 0, 214, 0, 0);
        sim_arp_delta(&a, b);
        check(b[OPZ_P_P2] == 136, "arp off, style 6: a note still gets P2 +36 (as the OS's playNote)");
        bytes_for(b, 0, 0, 0, 0, 0);
        sim_arp_delta(&a, b);
        check(b[OPZ_P_P2] == 100, "arp off, style 1: nothing changes");
    }

    printf("arp model: %s\n", s_failed ? "FAILED" : "ok");
    return s_failed ? 1 : 0;
}
