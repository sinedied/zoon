/*
 * load_meter: a test effect for the master track, for OS 1.2.45 only. It reads how much of each 64-frame block the
 * OP-Z has spent when master's turn comes (from the audio interrupt's entry: the USB input, the instruments, the
 * tape, FX1, FX2 and the interrupts nested in them), whether a block came late and whether the sequencer task falls
 * behind, and beeps them every ~4 s. P1 burns a set load to find a pattern's headroom. The mix passes untouched
 * between the beeps. It keeps beeping through an overload (the audio interrupt still runs), not through a hang.
 *
 *   reading  every ~4 s, in this order, each only when it applies:
 *            - a long low tone: a block came late (the audio interrupt overran the block: two master calls over
 *              1.5 blocks apart, or the interrupt entered over 1/8 block late, or master's turn past the block)
 *            - a long high tone: the sequencer task fell 2 or more blocks behind (the tasks starve: the screen,
 *              the keys and the note-offs)
 *            - high beeps for the tens, a pause, low beeps for the units of the busiest block of the last 4 s, in
 *              hundredths of the block wall (580,499 cycles: 1 = 91 cycles per sample) (6 high, 3 low: 63)
 *            - a warble instead of the digits: the OS's interrupt time didn't read as one (not OS 1.2.45?)
 *   P1       a burn after the measure: under 16 none, else (P1 >> 4) x 100 cycles per sample (100 .. 1,500), timed
 *            on the cycle counter. Raised while a pattern plays, the first late block or freeze tells the headroom
 *            left at master's turn.
 *   P2       the OS's drive on master: never read
 *
 * OS 1.2.45 [code, dev/docs/cpu.md § The audio path]: the audio interrupt stores the cycle counter (u64) at
 * 0x81004CA4 on entry, before the USB input and the mix. The sequencer task pends on the audioCallback semaphore,
 * posted every block: its count (u32 at 0x819CC898) is how many blocks the task is behind. Both in DDR, read only.
 * Without the cycle counter (the simulator's host build, the lab) nothing is read and nothing beeps: the mix passes
 * bit for bit. CPU: ~3 cycles per sample, plus the burn.
 */
#include "opz_dsp.h"
#include "opz_engine.h"

#define PERIOD  580499u     /* cycles per 64-frame block at 400 MHz */
#define REPORT  2756u       /* blocks between reports, ~4 s */
#define SLOT    96u         /* blocks a beep slot, ~139 ms: a digit's beep its first BEEP */
#define BEEP    40u
#define LONG    4u          /* slots of a long tone (its last one ends early) */
#define HIGH    0x05000000u /* phase step per sample: ~1.7 kHz */
#define LOW     0x01400000u /* ~430 Hz */
#define LEVEL   0x08000000  /* -24 dBFS */

#if defined(__bfin__)
#define OS_ISR_ENTRY  ((const volatile uint32_t *)0x81004CA4u) /* the audio interrupt's entry, CYCLES (low word) */
#define OS_SEQ_BEHIND ((const volatile uint32_t *)0x819CC898u) /* the audioCallback semaphore's count */
#endif

typedef struct State {
    uint32_t prev;          /* the cycle counter at the last call */
    uint32_t entry;         /* the interrupt's entry at the last call */
    uint32_t busiest;       /* the busiest block since the last report, cycles from entry to master's turn */
    uint32_t late;          /* late blocks since the last report */
    uint32_t behind;        /* the sequencer's largest backlog since the last report */
    uint32_t valid;         /* blocks whose entry time read as one since the last report */
    uint32_t blocks;        /* blocks since the last report */
    uint32_t tens, units;   /* the report playing */
    uint32_t lateTone, starveTone, warble;
    uint32_t at;            /* blocks into it, REPORT: none */
    uint32_t phase;         /* the tone's phase */
    uint32_t started;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "the FX state must fit in OPZ_FX_STATE_BYTES");

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version; (void)cb;
    *memRequest = 0;
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)mem; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->at = REPORT;
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

/* The tone at the report's block `at`: 0 silent, else its phase step. */
static uint32_t tone_of(const State *s)
{
    uint32_t slot = s->at / SLOT, in = s->at - slot * SLOT;
    if (slot < s->lateTone) return slot + 1 < s->lateTone || in < BEEP ? LOW : 0;
    slot -= s->lateTone;
    if (slot < s->starveTone) return slot + 1 < s->starveTone || in < BEEP ? HIGH : 0;
    slot -= s->starveTone;
    if (slot < s->warble) return in < BEEP * 2 ? (in & 4u ? HIGH : LOW) : 0;
    slot -= s->warble;
    if (in >= BEEP) return 0;
    if (slot < s->tens) return HIGH;
    slot -= s->tens;
    if (!slot) return 0;                                /* a pause between tens and units */
    return slot - 1 < s->units ? LOW : 0;
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend; (void)gain;
    State *s = state;
    fract32 *x = out ? out : (fract32 *)in;
    if (out)
        for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) out[i] = in[i];
#if defined(__bfin__)
    uint32_t now;
    __asm__ volatile("%0 = CYCLES;" : "=d"(now));

    /* ---- the measure: master's turn from the interrupt's entry, the gaps, the sequencer's backlog ---- */
    uint32_t entry = *OS_ISR_ENTRY, busy = now - entry, behind = *OS_SEQ_BEHIND;
    if (busy < 2u * PERIOD) {
        s->valid++;
        if (busy > s->busiest) s->busiest = busy;
        if (busy > PERIOD) s->late++;
        if (s->started && entry - s->entry > PERIOD + PERIOD / 8u) s->late++;
    }
    if (s->started && now - s->prev > PERIOD + PERIOD / 2u) s->late++;
    if (behind > s->behind) s->behind = behind;
    s->prev = now;
    s->entry = entry;
    s->started = 1;

    /* ---- the report: every REPORT blocks ---- */
    if (++s->blocks >= REPORT) {
        uint32_t v = s->busiest / (PERIOD / 100u);
        if (v > 99u) v = 99u;
        s->tens = v / 10u;
        s->units = v - s->tens * 10u;
        s->lateTone = s->late ? LONG : 0;
        s->starveTone = s->behind >= 2u ? LONG : 0;
        s->warble = !s->valid;
        if (s->warble) s->tens = s->units = 0;
        s->at = 0;
        s->busiest = s->late = s->behind = s->valid = s->blocks = 0;
    }
    if (s->at < REPORT) {
        uint32_t step = tone_of(s), ph = s->phase;
        if (step)
            for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, ph += step) {
                fract32 t = (int32_t)ph < 0 ? -LEVEL : LEVEL;
                x[2 * i] = opz_add_q31(x[2 * i], t);
                x[2 * i + 1] = opz_add_q31(x[2 * i + 1], t);
            }
        s->phase = ph;
        s->at++;
    }

    /* ---- the burn, after the measure: P1's set load ---- */
    uint32_t b = params[OPZ_P_P1] >> 23;
    if (b >= 16u) {
        uint32_t need = (b >> 4) * 100u * OPZ_BLOCK_FRAMES, t;
        do __asm__ volatile("%0 = CYCLES;" : "=d"(t));
        while (t - now < need);
    }
#else
    (void)params; (void)s; (void)x; (void)tone_of;
#endif
}

OPZ_EXPORTS_FX();
