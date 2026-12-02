/*
 * arp.c — zoon's own arpeggiator for the arp track, built to behave like the OP-Z's (dev/docs/host.md
 * "Arpeggiator"): with byte 13 at 4 or more, the notes played on the track are held as its input; on every
 * sequencer tick (24 per sixteenth, also while stopped) the arpeggiator picks a note from them by the pattern
 * (byte 14), the style's step (byte 15) and the range (byte 16), every 96, 48, 32, 24, 16, 12, 8 or 6 ticks
 * (byte 13 >> 5), and plays it through the host's normal note path for its note length. Our own code and step
 * tables; deterministic (RANDOM uses its own generator).
 */
#include <string.h>

#include "host.h"

enum { K_ARP, K_LOW, K_HIGH, K_ABOVE_LOW, K_BELOW_HIGH };   /* which note a style step plays */

typedef struct Step {
    uint8_t kind, semitones, level, ties;
    int8_t advance, param;   /* pattern position moved after the step; a sound byte the step changes (-1 none) */
} Step;

/* The six styles, step by step. level 0-9 picks a velocity (5 = the key's) or, with param, a byte delta. */
#define S(kind, semi, adv) { kind, semi, 5, 0, adv, -1 }
static const Step k_style1[] = { S(K_ARP, 0, 1) };
static const Step k_style2[] = { S(K_ARP, 0, 1), S(K_HIGH, 12, 0), S(K_ARP, 0, 1), S(K_ARP, 0, 1),
                                 S(K_HIGH, 12, 0), S(K_ARP, 0, 1), S(K_ARP, 0, 1), S(K_HIGH, 12, 0) };
static const Step k_style3[] = { S(K_LOW, 0, 0), S(K_ABOVE_LOW, 0, 1), S(K_LOW, 0, 0), S(K_LOW, 0, 0),
                                 S(K_ABOVE_LOW, 0, 1), S(K_LOW, 0, 0), S(K_LOW, 0, 0), S(K_ABOVE_LOW, 0, 1) };
static const Step k_style4[] = { S(K_LOW, 0, 0), S(K_ABOVE_LOW, 0, 1), S(K_LOW, 12, 0), S(K_LOW, 0, 0),
                                 S(K_ABOVE_LOW, 0, 1), S(K_LOW, 12, 0), S(K_LOW, 0, 0), S(K_ABOVE_LOW, 0, 1) };
static const Step k_style5[] = { S(K_ARP, 0, 1), S(K_ARP, 7, 1), S(K_ARP, 12, 1) };
static const Step k_style6[] = { { K_LOW, 0, 7, 0, 0, OPZ_P_P2 }, { K_ARP, 0, 4, 1, 1, -1 } };
#undef S
static const Step *const k_styles[6] = { k_style1, k_style2, k_style3, k_style4, k_style5, k_style6 };
static const uint8_t k_style_len[6] = { 1, 8, 8, 8, 3, 2 };

static const uint8_t k_speed[8] = { 96, 48, 32, 24, 16, 12, 8, 6 };          /* ticks per arp step */
static const uint16_t k_note_len[8] = { 3, 6, 10, 24, 48, 96, 192, 384 };    /* ticks, by note length >> 5 */
static const uint8_t k_vel[10] = { 4, 8, 16, 32, 64, 100, 108, 114, 120, 127 };
static const int8_t k_delta[10] = { -60, -48, -36, -24, -12, 12, 24, 36, 48, 60 };

int sim_arp_speed_ticks(int byte13) { return k_speed[(byte13 & 255) >> 5]; }
int sim_arp_pattern(int byte14) { return ((byte14 & 255) * 3) >> 7; }
int sim_arp_style(int byte15) { return ((byte15 & 255) * 3) >> 7; }

static void reset(SimArp *a, int kill, const SimArpIo *io)
{
    a->style_step = a->pos = a->ties = 0;
    a->need_sync = 1;
    while (kill && a->nplaying) {
        a->nplaying--;
        if (io) io->note_off(io->ctx, a->playing[a->nplaying].note, a->playing[a->nplaying].id);
    }
}

void sim_arp_init(SimArp *a)
{
    memset(a, 0, sizeof *a);
    a->need_sync = 1;
    a->empty_ticks = 23;
    a->rng = 0x2545f491u;
    a->next_id = SIM_ARP_ID_BASE;
}

void sim_arp_play(SimArp *a) { reset(a, 0, NULL); }

void sim_arp_key(SimArp *a, int note, int velocity, int id)
{
    if (a->nheld >= SIM_ARP_HELD) return;
    a->held[a->nheld].note = (uint8_t)note;
    a->held[a->nheld].vel = (uint8_t)velocity;
    a->held[a->nheld++].id = id;
}

int sim_arp_release(SimArp *a, int id)
{
    for (int i = 0; i < a->nheld; i++)
        if (a->held[i].id == id) {
            memmove(&a->held[i], &a->held[i + 1], sizeof a->held[0] * (size_t)(a->nheld - i - 1));
            a->nheld--;
            return 1;
        }
    return 0;
}

void sim_arp_delta(const SimArp *a, uint8_t *bytes)
{
    int s = sim_arp_style(bytes[OPZ_P_LFO_TARGET]);
    const Step *r = &k_styles[s][a->style_step % k_style_len[s]];
    if (r->param < 0) return;
    int v = bytes[r->param] + k_delta[r->level];
    bytes[r->param] = (uint8_t)(v < 0 ? 0 : v > 255 ? 255 : v);
}

static uint32_t rng(SimArp *a)
{
    a->rng ^= a->rng << 13;
    a->rng ^= a->rng >> 17;
    a->rng ^= a->rng << 5;
    return a->rng;
}

/* A stable sort by note, rising (sign 1) or falling (-1). */
static void sort(SimArpNote *n, int count, int sign)
{
    for (int i = 1; i < count; i++) {
        SimArpNote x = n[i];
        int j = i;
        while (j > 0 && sign * (n[j - 1].note - x.note) > 0) {
            n[j] = n[j - 1];
            j--;
        }
        n[j] = x;
    }
}

static int fold(int note)
{
    while (note > 127) note -= 12;
    while (note < 0) note += 12;
    return note;
}

/* The pattern's note from `list` (n notes): octave copies by the range first, then the order and the position. */
static SimArpNote pick(SimArp *a, const SimArpNote *list, int n, int pattern, int range)
{
    if (pattern == 5) return list[rng(a) % (uint32_t)n];   /* random: the held notes only, repeats allowed */
    SimArpNote m[SIM_ARP_HELD * 4];
    int count = n, extra = (range * 3 * n) >> 8;
    memcpy(m, list, sizeof m[0] * (size_t)n);
    for (int i = 0; i < extra && count < (int)(sizeof m / sizeof m[0]); i++) {
        int note = fold(list[i % n].note + 12 * (i / n + 1)), dup = 0;
        for (int k = 0; k < count && !dup; k++) dup = m[k].note == note;
        if (dup) continue;
        m[count].note = (uint8_t)note;
        m[count].vel = 100;
        m[count++].id = 0;
    }
    if (pattern == 1 || pattern == 3) sort(m, count, 1);
    else if (pattern == 2 || pattern == 4) sort(m, count, -1);
    uint32_t i;
    if (pattern == 3 || pattern == 4) {   /* ping-pong, the end notes once */
        uint32_t span = count > 1 ? (uint32_t)(2 * count - 2) : 1;
        i = a->pos % span;
        if (i >= (uint32_t)count) i = span - i;
    } else {
        i = a->pos % (uint32_t)count;
    }
    return m[i];
}

/* One arp step: the style's next step picks the note; returns 0 for a tie. */
static int arp_step(SimArp *a, const uint8_t *bytes, int note_length, int *note, int *vel, int *len)
{
    if (a->ties) {
        a->ties--;
        return 0;
    }
    int s = sim_arp_style(bytes[OPZ_P_LFO_TARGET]), pattern = sim_arp_pattern(bytes[OPZ_P_LFO_SPEED]);
    const Step *r = &k_styles[s][a->style_step % k_style_len[s]];
    a->style_step++;
    SimArpNote list[SIM_ARP_HELD], chosen;
    int n = a->nheld;
    memcpy(list, a->held, sizeof list[0] * (size_t)n);
    switch (r->kind) {
    case K_LOW:
    case K_HIGH:
        sort(list, n, r->kind == K_LOW ? 1 : -1);
        chosen = list[0];
        break;
    case K_ABOVE_LOW:
    case K_BELOW_HIGH:
        sort(list, n, r->kind == K_ABOVE_LOW ? -1 : 1);   /* the extreme note last, dropped if others remain */
        chosen = pick(a, list, n > 1 ? n - 1 : n, pattern, bytes[OPZ_P_LFO_SHAPE]);
        break;
    default:
        chosen = pick(a, list, n, pattern, bytes[OPZ_P_LFO_SHAPE]);
        break;
    }
    *note = fold(chosen.note + r->semitones);
    int v = r->param < 0 ? k_vel[r->level] : 100;
    *vel = v == 100 ? chosen.vel : v;
    int L = sim_arp_speed_ticks(bytes[OPZ_P_LFO_DEPTH]);
    int legato = ((bytes[OPZ_P_NOTE_STYLE] * 3) >> 8) == 2;
    *len = legato ? L * (r->ties + 2) - 1 : k_note_len[(note_length & 255) >> 5];
    a->pos += (uint32_t)(int32_t)r->advance;
    a->ties += r->ties;
    return 1;
}

/* The project's swing byte as the ticks a swung sixteenth moves: none within 4 of 127, else 1 to 10 ticks, late
 * above 127 and early below (the OS's step groove for the arp track: 10 at most). */
int sim_arp_swing_ticks(int swing)
{
    int b = swing & 255, d = b > 126 ? b - 127 : 127 - b, g = 0;
    if (d > 4) {
        g = 10 * (d - 4) / 123;
        g = g < 10 ? g + 1 : 10;
    }
    return b > 126 ? g : -g;
}

void sim_arp_tick(SimArp *a, const uint8_t *bytes, int note_length, int tick, int step, int swing, int running,
                  const SimArpIo *io)
{
    /* 1. the notes it played end by their countdown */
    for (int i = 0; i < a->nplaying;) {
        if (--a->playing[i].left > 0) {
            i++;
            continue;
        }
        int note = a->playing[i].note, id = a->playing[i].id;
        a->playing[i] = a->playing[--a->nplaying];
        io->note_off(io->ctx, note, id);
    }
    /* 2. 25 ticks without a held note: back to the style's first step and the pattern's first note */
    if (!a->nheld) {
        if (a->empty_ticks == 0) reset(a, 1, io);
        if (a->empty_ticks > -1000) a->empty_ticks--;
    } else {
        a->empty_ticks = 24;
    }
    /* 3. while the sequencer plays, the grid stays on the sixteenths; after a reset it starts at the next tick */
    if (running && !a->need_sync && (a->clock + 24) % 24 != (uint32_t)(tick % 24)) a->need_sync = 1;
    int now = 0;
    if (a->need_sync && a->nheld) {
        if (!running) a->clock = 0;
        else if (tick < 10) a->clock = (uint32_t)tick, now = tick < 4;
        else a->clock = (uint32_t)(tick - 24);
        a->need_sync = 0;
    }
    /* fire on the grid in even sixteenths (of the free-running global step), g ticks off it in odd ones: g early
     * is a phase of L + g; a phase past the grid (g >= L, or L + g < 0) never comes and those notes are dropped */
    uint32_t L = (uint32_t)sim_arp_speed_ticks(bytes[OPZ_P_LFO_DEPTH]), phase = (a->clock + L) % L;
    int g = sim_arp_swing_ticks(swing), at = tick + 24 * step;
    uint32_t swung = (uint32_t)((g < 0 ? (int)L : 0) + g);
    int fire = now || (phase == 0 && (at / 24) % 2 == 0) || (phase == swung && ((at - g) / 24) % 2 == 1);
    a->clock++;
    if (!fire || !a->nheld) return;
    /* 4. one arp step */
    int note, vel, len;
    if (!arp_step(a, bytes, note_length, &note, &vel, &len)) return;
    int id = a->next_id++;
    if (a->next_id < SIM_ARP_ID_BASE) a->next_id = SIM_ARP_ID_BASE;
    if (a->nplaying == SIM_ARP_PLAYING) {   /* never more than a few: the oldest ends now */
        io->note_off(io->ctx, a->playing[0].note, a->playing[0].id);
        memmove(&a->playing[0], &a->playing[1], sizeof a->playing[0] * (SIM_ARP_PLAYING - 1));
        a->nplaying--;
    }
    a->playing[a->nplaying].note = note;
    a->playing[a->nplaying].id = id;
    a->playing[a->nplaying++].left = len;
    io->note_on(io->ctx, note, vel, id);
}
