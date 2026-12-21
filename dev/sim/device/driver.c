/*
 * driver.c — the device bench: one engine's Blackfin build run bare-metal in the GNU Blackfin simulator
 * (bfin-elf-run) for `opz crashcheck` and `opz cycles` (dev/sim/README.md, "The device bench").
 *
 * `opz` generates bench.h (the cases, the engine's layout, the OS tables) and image.c (the engine's slot image, byte
 * for byte at the slot base). Like the OS, the driver finds the entry points through the export table at the slot
 * base, zero-fills the engine's .bss, calls initModule once, then per case: init and onNoteOn for each voice, render
 * or renderFX for N blocks (with knob sweeps, parameter and pitch streams, retriggers and note-offs, effects' pools
 * zeroed without init as the OS does), and reads the CYCLES counter around every call.
 *
 * Every engine call goes through bench_call (checks.S) on a painted stack of its own per entry point, with L0-L3,
 * LC0/LC1 = 0 and known callee-saved registers. After each call: registers, guards after the state areas (280/200
 * bytes), the output buffer, the envelope records and the FX buffer, params and the FX input unchanged; after each
 * case: the engine's code and constants unchanged, the slot window past the engine untouched, scratch use. The
 * simulator itself stops on misaligned accesses, the NULL page, unmapped memory and illegal instructions.
 *
 * Output, one line each through the simulator's write call: M (initModule), C (case starts), F (finding),
 * T/U (renders on half-written states begin/end), R (case results), K (stack and scratch high-water marks), D (done),
 * E (fatal). GPL-3.0-or-later licence.
 */
#include "opz_engine.h"

#define MAX_VOICES   24
#define Q31_ONE      0x7fffffff
#define STREAM_WORDS (OPZ_NUM_PARAMS + 2)

typedef struct BenchRange {
    uint32_t addr, len;
} BenchRange;

typedef struct BenchCase {
    uint8_t params[OPZ_NUM_PARAMS]; /* parameter bytes */
    uint8_t track, velocity, nvoices;
    uint8_t raw;                    /* 1: P1 and P2 are the words p_raw, not bytes */
    uint8_t notes[MAX_VOICES];      /* one per voice; effects: notes on the FX track, 255 = none */
    uint32_t pitch[MAX_VOICES];     /* render's pitch word per voice */
    uint16_t blocks, warmup;        /* blocks before `warmup` are left out of the steady mean */
    uint16_t release_at;            /* block of the note-offs (0: never) */
    uint16_t knobs;                 /* > 0: P1 and P2 sweep 0..255..0 every `knobs` blocks (from warmup) */
    uint16_t retrigger;             /* > 0: every N blocks the next voice is struck again (FX: the next note, then
                                       the OS's re-send onNoteOn(note, 0, state, NULL) halfway) */
    uint16_t stream_rows;           /* > 0: from warmup, block b takes row (b - warmup) % rows of `stream`: 18 params,
                                       then the pitch at the block's start and end (instruments) or the bend (FX) */
    uint8_t double_off;             /* note-off twice (what the OS does under CPU overload) */
    uint8_t fx_key;                 /* effects: the FX track's timing (sequencer key 2) at the start; 255: the default 5 */
    uint16_t quiet_every, quiet_for;   /* > 0: from warmup, the last `quiet_for` of every `quiet_every` blocks get a
                                          silent input (an effect sleeping and waking) */
    uint8_t loud;                   /* effects: a full-scale input (master's whole mix) instead of the -12 dBFS one */
    uint8_t wipe_steps;             /* effects, > 0: from block wipe_at, the pool zeroed without init, front to back
                                       over wipe_steps blocks, the zeroed part doubling each block (1: all at once) */
    uint16_t wipe_at;
    uint16_t reinit;                /* effects, > 0: from warmup, every `reinit` blocks the plug is selected again
                                       while it plays: another plug's leftovers in its state and pool, then init and
                                       onNoteOn(OPZ_NOTE_PLUG_SWITCH), as the OS's FX plug switch */
    uint32_t p_raw[2];
    const uint32_t *stream;
    uint32_t soak_seed;             /* > 0: a soak case (run_soak): `blocks` blocks of random events from this seed */
    uint8_t soak_track[MAX_VOICES]; /* a soak case's track for each of its nvoices voices */
} BenchCase;

#include "bench.h"

#ifndef SOAK_DEEP /* 0: opz crashcheck --soak without --deep, sampled tears and no output hash */
#define SOAK_DEEP 1
#endif

/* ---- simulator I/O: libgloss system calls (EXCPT 0, P0 = number, R0 -> argument block) ----------------------- */

static int sim_syscall(int nr, uint32_t *args)
{
    register int r0 __asm__("R0") = (int)args;
    register int p0 __asm__("P0") = nr;
    __asm__ volatile("EXCPT 0;" : "+r"(r0), "+r"(p0) : : "R1", "R2", "R3", "P1", "P2", "cc", "memory");
    return r0;
}

void bench_exit(int code)
{
    uint32_t args[1] = { (uint32_t)code };
    sim_syscall(1, args);
}

static char s_line[256];
static uint32_t s_len;

static void flush(void)
{
    uint32_t args[3] = { 1, (uint32_t)s_line, s_len };
    sim_syscall(5, args);
    s_len = 0;
}

static void put(const char *s)
{
    while (*s) {
        if (s_len == sizeof s_line) flush();
        s_line[s_len++] = *s++;
    }
}

static void put_u(uint64_t v)
{
    char buf[24];
    int i = sizeof buf - 1;
    buf[i] = 0;
    do {
        buf[--i] = (char)('0' + v % 10);
        v /= 10;
    } while (v);
    put(buf + i);
}

static void kv(const char *k, uint64_t v)
{
    put(" ");
    put(k);
    put("=");
    put_u(v);
}

static void line_end(void)
{
    put("\n");
    flush();
}

/* BENCH_DUMP (opz cycles --dump): each rendered block's 128 output values as an "A" line of hex words, printed after
 * the timed calls (it slows the run, not the counts). */
static void put_hex(uint32_t v)
{
    static const char digits[] = "0123456789abcdef";
    char buf[10];
    buf[0] = ' ';
    for (int i = 0; i < 8; i++) buf[1 + i] = digits[(v >> (28 - 4 * i)) & 15];
    buf[9] = 0;
    put(buf);
}

/* ---- cycles ----------------------------------------------------------------------------------------------------- */

static inline uint32_t cycles(void)
{
    uint32_t c;
    __asm__ volatile("%0 = CYCLES;" : "=d"(c));
    return c;
}

typedef struct Stat {
    uint32_t n, min, max;
    uint64_t sum;
} Stat;

static void stat_reset(Stat *s)
{
    s->n = 0;
    s->min = 0xffffffffu;
    s->max = 0;
    s->sum = 0;
}

static void stat_add(Stat *s, uint32_t v)
{
    s->n++;
    s->sum += v;
    if (v < s->min) s->min = v;
    if (v > s->max) s->max = v;
}

static void put_stat(const char *prefix, const Stat *s)
{
    char k[24];
    const char *tail[4] = { "_n", "_min", "_max", "_sum" };
    uint64_t val[4] = { s->n, s->n ? s->min : 0, s->max, s->sum };
    for (int t = 0; t < 4; t++) {
        int i = 0;
        for (const char *p = prefix; *p; p++) k[i++] = *p;
        for (const char *p = tail[t]; *p; p++) k[i++] = *p;
        k[i] = 0;
        kv(k, val[t]);
    }
}

/* ---- the host: envelopes (the same model as dev/sim/src/callbacks.c), sequencer, tables -------------------------- */

typedef struct Env {
    int32_t attack_step, level, coef, step, stage;
    uint8_t gate, release, pad[2];   /* +20 key held, +21 note-off request (opz_engine.h) */
} Env;

#define ENV_THRESHOLD   0x0010624E
#define ENV_ATTACK_DONE 0x7EB851EC
#define ENV_IDLE_COEF   0x70000000

static uint32_t s_cb_cycles;

static int32_t fade_limit(int32_t level) { return (int32_t)(((uint64_t)(uint32_t)level * 0x4D7A786Cu) >> 37); }

static int fade_step(Env *e)
{
    if (e->level < ENV_THRESHOLD) return 0;
    int32_t lim = fade_limit(e->level);
    int32_t st = e->step == INT32_MIN ? Q31_ONE : (e->step < 0 ? -e->step : e->step);
    e->step = -(st < lim ? st : lim);
    return 1;
}

static void env_idle(Env *e)
{
    e->stage = OPZ_STAGE_IDLE;
    e->coef = ENV_IDLE_COEF;
    e->step = 0;
}

/* An instrument's onNoteOn may call getSample only (dev/docs/engines.md, rule 6): the callbacks report any other. */
static int s_in_note_on;
static void note_on_call(uint32_t which);

static void update_adsr(ADSR *env, uint32_t a, uint32_t d, uint32_t s, uint32_t r)
{
    note_on_call(2);
    uint32_t t0 = cycles();
    Env *e = (Env *)env;
    int32_t sustain = (int32_t)(s & 0x7fffffff);
    int32_t decay = bench_decay_coef[(d >> 24) & 127], rel = bench_decay_coef[(r >> 24) & 127];
    if (decay < bench_decay_coef[1]) decay = bench_decay_coef[1];
    e->attack_step = bench_attack_step[(a >> 24) & 127];
    if (e->release) {   /* note-off: release from any stage, fades included */
        if (e->stage != OPZ_STAGE_IDLE) {
            e->coef = rel;
            e->step = 0;
            e->stage = OPZ_STAGE_RELEASE;
        }
        e->release = 0;
    }
    switch (e->stage) {
    case OPZ_STAGE_ATTACK:
        if (e->level < ENV_ATTACK_DONE) {
            e->coef = Q31_ONE;
            e->step = e->attack_step;
            goto done;
        }
        e->stage = OPZ_STAGE_DECAY;
        /* fall through */
    case OPZ_STAGE_DECAY:
        if (e->level > sustain) {
            e->coef = decay;
            e->step = 0;
        } else {
            e->stage = OPZ_STAGE_SUSTAIN;   /* the decay's coefficient runs one more block */
        }
        goto done;
    case OPZ_STAGE_SUSTAIN:
        e->coef = Q31_ONE;
        e->step = (int32_t)(((int64_t)sustain - e->level) >> 8);
        goto done;
    case OPZ_STAGE_RELEASE:
        if (e->level >= ENV_THRESHOLD) {
            e->coef = rel;
            e->step = 0;
            goto done;
        }
        break;
    case OPZ_STAGE_FADE:
    case OPZ_STAGE_FADE2:
        if (fade_step(e)) goto done;
        break;
    default:
        goto done;
    }
    env_idle(e);
done:
    s_cb_cycles += cycles() - t0;
}

static int32_t mul_q31(int64_t a, int64_t b)
{
    int64_t p = a * b;
    return p == ((int64_t)1 << 62) ? Q31_ONE : (int32_t)(p >> 31);
}

static void update_ahd(ADSR *env, uint32_t pos, uint32_t ae, uint32_t he, uint32_t de, fract32 coef, fract32 shape)
{
    note_on_call(3);
    uint32_t t0 = cycles();
    Env *e = (Env *)env;
    e->release = 0;
    switch (e->stage) {
    case OPZ_STAGE_ATTACK:
        if (ae > pos) {
            e->coef = Q31_ONE;
            e->step = (int32_t)(0x7fffffffu / (ae - pos));
            goto done;
        }
        e->stage = OPZ_STAGE_HOLD;
        /* fall through */
    case OPZ_STAGE_HOLD:
        if (pos < he) {
            e->level = Q31_ONE;
            e->coef = Q31_ONE;
            e->step = 0;
            goto done;
        }
        e->stage = OPZ_STAGE_RELEASE;
        /* fall through */
    case OPZ_STAGE_RELEASE: {
        if (de <= pos) break;
        uint32_t left = de - pos;
        int32_t span = (int32_t)(de - he);
        int64_t f = (int64_t)(int32_t)left * ((int64_t)1 << 31) / (span ? span : 1);
        if (f > Q31_ONE) f = Q31_ONE;
        if (f < INT32_MIN) f = INT32_MIN;
        int32_t t = mul_q31(mul_q31(mul_q31(f, shape), shape), shape);
        int64_t d = (int64_t)Q31_ONE - t;
        uint32_t u = (uint32_t)(d > Q31_ONE ? Q31_ONE : d < INT32_MIN ? INT32_MIN : d);
        uint64_t u4 = (uint64_t)u * u >> 31;
        u4 = (u4 * u) >> 31;
        u4 = (uint32_t)((u4 * u) >> 31);
        int32_t lin = -(e->level / (int32_t)(left > OPZ_BLOCK_FRAMES ? left : OPZ_BLOCK_FRAMES));
        e->coef = coef;
        e->step = (int32_t)(((int64_t)u4 * lin) >> 31);
        goto done;
    }
    case OPZ_STAGE_FADE:
        if (fade_step(e)) goto done;
        break;
    case OPZ_STAGE_FADE2:
        e->coef = Q31_ONE;
        if (e->level >= ENV_THRESHOLD) {
            e->step = -fade_limit(e->level);
            goto done;
        }
        break;
    default:
        goto done;
    }
    env_idle(e);
done:
    s_cb_cycles += cycles() - t0;
}

/* A sequencer that moves: per case a tempo of 120, 40 or 200 BPM, playing 24 blocks in 32 (stopped in
 * the fourth, where the step jumps back as the OS's stop does), the step and tick advancing at the tempo, the FX
 * timings and the tape ducker kept as the engine writes them (any value: the OS saturates the ducker). */
static uint32_t s_seq_bpm = 120, s_seq_blocks, s_seq_ticks_q16;
static int s_seq_timing[16], s_seq_flag[16], s_seq_ducker;

static void seq_reset(int idx)
{
    static const uint8_t bpm[3] = { 120, 40, 200 };
    s_seq_bpm = bpm[idx % 3];
    s_seq_blocks = 0;
    s_seq_ticks_q16 = 0;
    for (int i = 0; i < 16; i++) s_seq_timing[i] = 5, s_seq_flag[i] = 0;
}

static int seq_playing(void) { return ((s_seq_blocks >> 3) & 3) != 3; }

/* After each block: ticks += 64 frames * bpm * 96 / (60 * 44100) (= bpm * 0.0023220 ticks, 152.18 in Q16). */
static void seq_advance(void)
{
    s_seq_blocks++;
    s_seq_ticks_q16 += s_seq_bpm * 152u;
}

static void seq_set(int key, int value)
{
    note_on_call(0);
    int id = key & 0xffff, index = (key >> 16) & 15;
    if (id == OPZ_SEQ_TAPE_DUCKER) s_seq_ducker = value;
    else if (id == OPZ_SEQ_FX_TIMING) s_seq_timing[index] = value & 0x1f;
    else if (id == OPZ_SEQ_HAS_FX_TIMING) s_seq_flag[index] = value > 0;
}

static int seq_get(int key)
{
    note_on_call(1);
    int index = (key >> 16) & 15;
    uint32_t ticks = s_seq_ticks_q16 >> 16;
    switch (key & 0xffff) {
    case OPZ_SEQ_FX_TIMING: return s_seq_timing[index];
    case OPZ_SEQ_HAS_FX_TIMING: return s_seq_flag[index];
    case OPZ_SEQ_TEMPO: return (int)s_seq_bpm;
    case OPZ_SEQ_PLAYING: return seq_playing();
    case OPZ_SEQ_STEP: return seq_playing() ? (int)((ticks / 24) & 15) : 0;
    case OPZ_SEQ_TICK: return (int)(ticks % 24);
    case 8: return 0;
    default: return -1;
    }
}

/* The bench's sample pack, init's arg2 for instruments: one 32,768-frame slice (0.74 s) of a 220 Hz triangle with
 * noise and loop points over its middle half, served for every note but every eighth call (NULL, as for a pack the OS
 * hasn't loaded), so an engine's sample path is checked and timed. Instruments that ignore arg2 see no change. */
#define BENCH_PACK          0x0a5a1e01u
#define BENCH_SAMPLE_FRAMES 32768u
static int16_t s_sample[BENCH_SAMPLE_FRAMES];
static OpzSampleSlice s_slice;
static uint32_t s_sample_calls;

static void sample_init(void)
{
    uint32_t ph = 0, seed = 0x51a3e1u;
    for (uint32_t i = 0; i < BENCH_SAMPLE_FRAMES; i++) {
        int32_t tri = (int32_t)(ph >> 15) - 65536;   /* -65536..65535 */
        tri = (tri < 0 ? -tri : tri) - 32768;           /* the triangle, -32768..32767 */
        seed = seed * 1664525u + 1013904223u;
        int32_t v = (tri >> 1) + ((int32_t)seed >> 20);
        s_sample[i] = (int16_t)(v > 32767 ? 32767 : v < -32768 ? -32768 : v);
        ph += 21426800u;                                /* 220 Hz: 220 * 2^32 / 44100 */
    }
    s_slice.data = s_sample;
    s_slice.frames = BENCH_SAMPLE_FRAMES;
    s_slice.knobs = 8192;
    s_slice.rate = OPZ_SLICE_RATE_UNITY;
    s_slice.loopStart = BENCH_SAMPLE_FRAMES / 4u;
    s_slice.loopEnd = BENCH_SAMPLE_FRAMES / 4u * 3u;
}

static const void *get_sample(int pack, uint8_t note)
{
    (void)note;
    if ((uint32_t)pack != BENCH_PACK || (++s_sample_calls & 7u) == 0) return 0;
    return &s_slice;
}

static const fract32 *const s_rf[5] = { bench_rf0, bench_rf1, bench_rf2, bench_rf3, bench_rf4 };

static const ModuleCallbackInterface s_cb = {
    seq_set, seq_get, bench_klp, bench_sine, bench_sine16, s_rf, bench_release, update_adsr, update_ahd, get_sample,
    0, 0, 0,
};

/* ---- the engine: entry points through the export table, as the OS loader finds them ----------------------------- */

typedef uint32_t (*InitModuleFn)(uint32_t, const ModuleCallbackInterface *, uint32_t *);

static int str_eq(const char *a, const char *b)
{
    while (*a && *a == *b) a++, b++;
    return *a == *b;
}

static const void *find_export(const char *name)
{
    const uint32_t *t = (const uint32_t *)ENGINE_BASE;
    if (t[0] != OPZ_EXPORT_MAGIC0 || t[1] != OPZ_EXPORT_MAGIC1) return 0;
    for (t += 2; t[0]; t += 2)
        if (str_eq((const char *)t[0], name)) return (const void *)t[1];
    return 0;
}

static const void *f_init_module, *f_init, *f_note_on, *f_note_off, *f_render;

/* ---- buffers and checks ----------------------------------------------------------------------------------------- */

#define GUARD_WORDS 16
#define PAINT       0xa5c3e1f0u
#define STATE_WORDS (STATE_LIMIT / 4)
#define TORN        MAX_VOICES          /* the state slot of the renders on half-written states */
#define FX_MEM      ((uint32_t *)0x81000000u)
#define FX_MEM_MAX  OPZ_FX1_POOL_BYTES
#define STACK_WORDS 2048                /* 8 KB per entry point */
#define STACK_PAINT 0x5ca1ab1eu
#define SCRATCH_PAINT 0x3c3c5a5au
#ifndef ENGINE_ON_TAPE
#define ENGINE_ON_TAPE 0                /* the plug is offered on the tape track (trackmask bit 10) */
#endif
/* TE's tape keeps its place in the step at state offset 0x18 and reads it after a plug switch, before writing it:
 * a tape effect leaves that word 0 (dev/docs/known-bugs.md, KB-8). */
#define TAPE_STEP_WORD (0x18 / 4)

static uint32_t s_state[MAX_VOICES + 1][STATE_WORDS + GUARD_WORDS];
static struct { Env e; uint32_t guard[GUARD_WORDS]; } s_env[MAX_VOICES + 1];
static struct { uint32_t pre[GUARD_WORDS]; fract32 v[2 * OPZ_BLOCK_FRAMES]; uint32_t post[GUARD_WORDS]; } s_outb;
#define s_out (s_outb.v)
/* The input between guards: on master it is the main mix, written in place, with OS data around it. */
static struct { uint32_t pre[GUARD_WORDS]; fract32 v[2 * OPZ_BLOCK_FRAMES]; uint32_t post[GUARD_WORDS]; } s_inb;
#define s_in (s_inb.v)
static fract32 s_in_copy[2 * OPZ_BLOCK_FRAMES];
static uint32_t s_params[OPZ_NUM_PARAMS], s_params_copy[OPZ_NUM_PARAMS];
static uint32_t s_pitch[MAX_VOICES];
static uint8_t s_pending[MAX_VOICES];
static uint32_t s_scratch[1024 / 4];
static uint32_t s_seed = 1;
static uint32_t s_junk = 0x9e3779b9u;  /* another plug's leftovers (the reinit cases), apart from the input noise */
static uint32_t s_fx_guard, s_fx_mem, s_fx_len;
static int s_master;                    /* the case runs on master (track 11): renderFX gets out = NULL, works in place */

enum { E_MODULE, E_INIT, E_ON, E_OFF, E_RENDER, E_COUNT, E_CASE = E_COUNT };
enum { F_LREG = 1, F_LC, F_CALLEE, F_SP, F_STATE, F_OUT, F_ENV, F_PARAMS, F_INPUT, F_FXMEM, F_CODE, F_TAIL, F_STACK,
       F_SCRATCH, F_NOTE_ON_CALL, F_IN_GUARD, F_TAPE_STEP };

typedef struct CallRegs { uint32_t ret, l[4], lc[2], saved[8], sp; } CallRegs;
extern CallRegs bench_regs;
uint32_t bench_call(const void *fn, const uint32_t *args, uint32_t *stack_top);
void bench_nop(void);

static uint32_t s_stack[E_COUNT][STACK_WORDS];
static uint32_t s_call_overhead, s_overhead;
static uint32_t s_case = 0xffff;
static uint32_t s_reported[E_COUNT + 1];
static uint32_t s_ro_sum, s_scratch_max;
static const uint32_t k_saved[8] = { 0x0bad0004u, 0x0bad0005u, 0x0bad0006u, 0x0bad0007u,
                                     0x0bad0013u, 0x0bad0014u, 0x0bad0015u, 0x0bad00ffu };

/* Word stores where it can: the soak wipes whole FX pools. Volatile, so GCC doesn't turn it into a memset call. */
static void zero(void *p, uint32_t n)
{
    volatile uint8_t *b = p;
    while (n && ((uint32_t)b & 3)) *b++ = 0, n--;
    volatile uint32_t *w = (volatile uint32_t *)b;
    for (; n >= 4; n -= 4) *w++ = 0;
    b = (volatile uint8_t *)w;
    while (n--) *b++ = 0;
}

static void paint(uint32_t *p, uint32_t words, uint32_t v)
{
    while (words--) *p++ = v;
}

static int first_changed(const uint32_t *p, uint32_t words, uint32_t v)
{
    for (uint32_t i = 0; i < words; i++)
        if (p[i] != v) return (int)i;
    return -1;
}

static void finding(int code, int entry, uint32_t a, uint32_t b)
{
    if (s_reported[entry] & (1u << code)) return;  /* once per case, check and entry point */
    s_reported[entry] |= 1u << code;
    put("F");
    kv("case", s_case);
    kv("code", (uint64_t)code);
    kv("entry", (uint64_t)entry);
    kv("a", a);
    kv("b", b);
    line_end();
}

static void note_on_call(uint32_t which)
{
    if (s_in_note_on) finding(F_NOTE_ON_CALL, E_ON, which, 0);
}

static void check_after(int e, int voice, int fx_render)
{
    int i;
    if (voice >= 0 && (i = first_changed(&s_state[voice][STATE_WORDS], GUARD_WORDS, PAINT)) >= 0) {
        finding(F_STATE, e, (uint32_t)voice, (uint32_t)(STATE_LIMIT + 4 * i));
        paint(&s_state[voice][STATE_WORDS], GUARD_WORDS, PAINT);
    }
    if (voice >= 0 && !ENGINE_IS_FX && (i = first_changed(s_env[voice].guard, GUARD_WORDS, PAINT)) >= 0) {
        finding(F_ENV, e, (uint32_t)voice, (uint32_t)(sizeof(Env) + 4 * i));
        paint(s_env[voice].guard, GUARD_WORDS, PAINT);
    }
    if (ENGINE_IS_FX && ENGINE_ON_TAPE && voice >= 0 && s_state[voice][TAPE_STEP_WORD])
        finding(F_TAPE_STEP, e, s_state[voice][TAPE_STEP_WORD], 0);
    if ((i = first_changed(s_outb.pre, GUARD_WORDS, PAINT)) >= 0) finding(F_OUT, e, 0, (uint32_t)i);
    if ((i = first_changed(s_outb.post, GUARD_WORDS, PAINT)) >= 0) finding(F_OUT, e, 1, (uint32_t)i);
    if ((i = first_changed(s_inb.pre, GUARD_WORDS, PAINT)) >= 0) {
        finding(F_IN_GUARD, e, 0, (uint32_t)(GUARD_WORDS - i));
        paint(s_inb.pre, GUARD_WORDS, PAINT);
    }
    if ((i = first_changed(s_inb.post, GUARD_WORDS, PAINT)) >= 0) {
        finding(F_IN_GUARD, e, 1, (uint32_t)i);
        paint(s_inb.post, GUARD_WORDS, PAINT);
    }
    for (i = 0; i < OPZ_NUM_PARAMS; i++)
        if (s_params[i] != s_params_copy[i]) {
            finding(F_PARAMS, e, (uint32_t)i, s_params[i]);
            s_params[i] = s_params_copy[i];
        }
    if (fx_render) {
        for (i = 0; i < 2 * OPZ_BLOCK_FRAMES && !s_master; i++)
            if (s_in[i] != s_in_copy[i]) {
                finding(F_INPUT, e, (uint32_t)i, 0);
                break;
            }
        if ((i = first_changed((const uint32_t *)s_fx_guard, GUARD_WORDS, PAINT)) >= 0) {
            finding(F_FXMEM, e, (uint32_t)(4 * i), 0);
            paint((uint32_t *)s_fx_guard, GUARD_WORDS, PAINT);
        }
    }
}

/* One engine call through checks.S; dt gets the cycles of the call itself (the trampoline is calibrated out). */
static uint32_t call(int e, const void *fn, uint32_t a0, uint32_t a1, uint32_t a2, uint32_t a3, uint32_t a4,
                     uint32_t a5, int voice, uint32_t *dt)
{
    uint32_t args[6] = { a0, a1, a2, a3, a4, a5 };
    uint32_t *top = s_stack[e] + STACK_WORDS;
    for (int i = 0; i < OPZ_NUM_PARAMS; i++) s_params_copy[i] = s_params[i];
    s_in_note_on = e == E_ON && !ENGINE_IS_FX;
    uint32_t t0 = cycles();
    uint32_t r = bench_call(fn, args, top);
    uint32_t t = cycles() - t0 - s_call_overhead;
    s_in_note_on = 0;
    if (dt) *dt = t;
    for (int i = 0; i < 4; i++)
        if (bench_regs.l[i]) finding(F_LREG, e, (uint32_t)i, bench_regs.l[i]);
    for (int i = 0; i < 2; i++)
        if (bench_regs.lc[i]) finding(F_LC, e, (uint32_t)i, bench_regs.lc[i]);
    for (int i = 0; i < 8; i++)
        if (bench_regs.saved[i] != k_saved[i]) finding(F_CALLEE, e, (uint32_t)i, bench_regs.saved[i]);
    if (bench_regs.sp != (uint32_t)top - 24) finding(F_SP, e, bench_regs.sp, (uint32_t)top - 24);
    check_after(e, voice, ENGINE_IS_FX && e == E_RENDER);
    return r;
}

static uint32_t ro_sum(void)
{
    uint32_t h = 0;
    for (unsigned k = 0; k < sizeof bench_ro / sizeof bench_ro[0]; k++) {
        const uint32_t *p = (const uint32_t *)bench_ro[k].addr;
        for (uint32_t i = 0; i < bench_ro[k].len / 4; i++) h = ((h << 5) | (h >> 27)) ^ p[i];
    }
    return h;
}

static void check_case(void)
{
    int i;
    uint32_t sum = ro_sum();
    if (sum != s_ro_sum) {
        finding(F_CODE, E_CASE, 0, 0);
        s_ro_sum = sum;
    }
    if (TAIL_WORDS && (i = first_changed((const uint32_t *)TAIL_START, TAIL_WORDS, PAINT)) >= 0) {
        finding(F_TAIL, E_CASE, TAIL_START + 4 * (uint32_t)i, 0);
        paint((uint32_t *)TAIL_START, TAIL_WORDS, PAINT);
    }
    uint32_t used = 0;
    for (i = (int)(sizeof s_scratch / 4) - 1; i >= 0; i--)
        if (s_scratch[i] != SCRATCH_PAINT) {
            used = 4 * (uint32_t)(i + 1);
            break;
        }
    if (used > s_scratch_max) s_scratch_max = used;
    if (used > 256) finding(F_SCRATCH, E_CASE, used, 0);
}

static void report_stacks(void)
{
    static const char *const key[E_COUNT] = { "module", "init", "on", "off", "render" };
    put("K");
    for (int e = 0; e < E_COUNT; e++) {
        int i = first_changed(s_stack[e], STACK_WORDS, STACK_PAINT);
        uint32_t below = i < 0 ? 0 : 4 * (STACK_WORDS - (uint32_t)i);
        uint32_t used = below > 24 ? below - 24 : 0;   /* minus the trampoline's argument frame */
        if (i == 0) finding(F_STACK, e, used, 0);
        kv(key[e], used);
    }
    kv("scratch", s_scratch_max);
    line_end();
}

/* ---- the host's side of a note --------------------------------------------------------------------------------- */

static void host_note_on(int v)
{
    Env *e = &s_env[v].e;
    zero(e, sizeof *e);
    e->stage = OPZ_STAGE_ATTACK;
    e->coef = Q31_ONE;
    e->attack_step = bench_attack_step[(s_params[OPZ_P_ATTACK] >> 24) & 127];
    e->step = e->attack_step;
    e->gate = 1;
}

static void fill_input(int block, int loud)
{
    /* a -12 dBFS saw at ~345 Hz plus a little noise, interleaved stereo; loud: the saw at -1.2 dBFS (7/8 of full
     * scale) plus the noise 6 dB up, peaks at -0.9 dBFS */
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
        uint32_t ph = (uint32_t)(block * OPZ_BLOCK_FRAMES + i) * 33554432u;
        s_seed = s_seed * 1664525u + 1013904223u;
        int32_t x = loud ? ((int32_t)ph - ((int32_t)ph >> 3)) + ((int32_t)s_seed >> 5)
                         : ((int32_t)ph >> 2) + ((int32_t)s_seed >> 6);
        s_in[2 * i] = x;
        s_in[2 * i + 1] = -x;
    }
}

static uint8_t triangle(int b, int period)
{
    int t = b % period, half = period / 2;
    if (half < 1) half = 1;
    int v = t <= half ? t * 255 / half : (period - t) * 255 / (period - half);
    return (uint8_t)(v > 255 ? 255 : v);
}

/* ---- renders on half-written states ------------------------------------------------------------------------------
 * The OS starts a voice before it calls onNoteOn from a task, and the audio interrupt can render it in between. After
 * a case's first note-on (and a retrigger at its end), render runs on mixes of the state before and after onNoteOn:
 * the changed words as a prefix, a suffix, all but one and only one. The soak renders every mix with --deep
 * (SOAK_DEEP), else TORN_SAMPLES of them at random, drawn from a generator of their own so its events stay the same. */

#define TORN_SAMPLES 4

static uint32_t s_before[STATE_WORDS];
static uint32_t s_trng = 1;

static uint32_t trnd(void)   /* xorshift32, seeded from the soak's case */
{
    uint32_t x = s_trng;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    return s_trng = x;
}

__attribute__((noinline)) static void torn_render(const BenchCase *c)
{
    uint32_t *st = s_state[TORN];
    if (ENGINE_IS_FX) {
        fill_input(0, c->loud);
        for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) s_in_copy[i] = s_in[i];
        call(E_RENDER, f_render, (uint32_t)s_params, 0, (uint32_t)st, (uint32_t)s_in, s_master ? 0 : (uint32_t)s_out,
             Q31_ONE, TORN, 0);
        return;
    }
    host_note_on(TORN);
    paint(s_env[TORN].guard, GUARD_WORDS, PAINT);
    zero(s_out, sizeof s_out);
    call(E_RENDER, f_render, (uint32_t)s_out, c->pitch[0], 0, (uint32_t)st, (uint32_t)s_params,
         (uint32_t)&s_env[TORN].e, TORN, 0);
}

/* Mix `mode` (a prefix, a suffix, all but one, only one) at changed word k, rendered. */
static void torn_mix(const BenchCase *c, const uint32_t *after, const int *idx, int n, int mode, int k)
{
    uint32_t *st = s_state[TORN];
    for (int i = 0; i < STATE_WORDS; i++) st[i] = mode == 2 ? after[i] : s_before[i];
    for (int j = 0; j < n; j++) {
        int use_after;
        switch (mode) {
        case 0: use_after = j <= k; break;
        case 1: use_after = j >= k; break;
        case 2: use_after = j != k; break;
        default: use_after = j == k; break;
        }
        st[idx[j]] = use_after ? after[idx[j]] : s_before[idx[j]];
    }
    paint(&st[STATE_WORDS], GUARD_WORDS, PAINT);
    torn_render(c);
}

__attribute__((noinline)) static void torn_states(const BenchCase *c, const uint32_t *after, int phase)
{
    int idx[STATE_WORDS], n = 0;
    for (int i = 0; i < STATE_WORDS; i++)
        if (s_before[i] != after[i]) idx[n++] = i;
    put("T");
    kv("case", s_case);
    kv("phase", (uint64_t)phase);
    kv("words", (uint64_t)n);
    line_end();
    if (phase != 2 || SOAK_DEEP)
        for (int mode = 0; mode < 4; mode++)
            for (int k = 0; k < n; k++) torn_mix(c, after, idx, n, mode, k);
    else
        for (int q = 0; n && q < TORN_SAMPLES; q++) {
            uint32_t r = trnd();
            torn_mix(c, after, idx, n, (int)(r & 3), (int)(((uint64_t)(r >> 2) * (uint32_t)n) >> 30));
        }
    put("U");
    line_end();
}

/* ---- one case --------------------------------------------------------------------------------------------------- */

/* FNV-1a over every rendered block's output (outside the timed calls): two builds of an engine that agree on every
 * case's hash render the same bits, e.g. its inline asm against a copy with the asm turned off. The soak hashes only
 * with --deep (SOAK_DEEP): opz crashcheck doesn't read it. */
static uint32_t s_out_hash;

static void hash_out(void)
{
    uint32_t h = s_out_hash;
    for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) {
        uint32_t v = (uint32_t)s_out[i];
        for (int k = 0; k < 4; k++, v >>= 8) h = (h ^ (v & 0xffu)) * 16777619u;
    }
    s_out_hash = h;
}

__attribute__((noinline)) static void run_case(int idx, const BenchCase *c)
{
    Stat all, steady, block, on, off, ini;
    stat_reset(&all);
    stat_reset(&steady);
    stat_reset(&block);
    stat_reset(&on);
    stat_reset(&off);
    stat_reset(&ini);
    uint32_t active_blocks = 0, dt;
    s_case = (uint32_t)idx;
    s_out_hash = 2166136261u;
    seq_reset(idx);
    if (ENGINE_IS_FX && c->fx_key != 255) s_seq_timing[c->track & 15] = c->fx_key;
    s_master = ENGINE_IS_FX && c->track == OPZ_TRACK_MASTER;
    if (ENGINE_IS_FX) {   /* the pool ends where the track's pool ends when it is smaller than the request */
        uint32_t pool = c->track == OPZ_TRACK_MASTER ? OPZ_MASTER_POOL_BYTES
                        : c->track == OPZ_TRACK_FX2  ? OPZ_FX2_POOL_BYTES
                                                     : OPZ_FX1_POOL_BYTES;
        s_fx_len = ((s_fx_mem < pool ? s_fx_mem : pool) + 3) & ~3u;
        uint32_t guard = (uint32_t)FX_MEM + s_fx_len;
        if (guard != s_fx_guard) {
            s_fx_guard = guard;
            paint((uint32_t *)s_fx_guard, GUARD_WORDS, PAINT);
        }
    }
    for (int e = 0; e <= E_COUNT; e++) s_reported[e] = 0;
    put("C");
    kv("case", (uint64_t)idx);
    line_end();

    for (int i = 0; i < OPZ_NUM_PARAMS; i++) s_params[i] = opz_param_from_byte(c->params[i]);
    if (c->raw) {
        s_params[OPZ_P_P1] = c->p_raw[0];
        s_params[OPZ_P_P2] = c->p_raw[1];
    }
    int nv = ENGINE_IS_FX ? 1 : c->nvoices;
    s_cb_cycles = 0;
    paint(s_scratch, sizeof s_scratch / 4, SCRATCH_PAINT);
    zero(s_pending, sizeof s_pending);

    for (int v = 0; v < nv; v++) {
        zero(s_state[v], 4 * STATE_WORDS);
        paint(&s_state[v][STATE_WORDS], GUARD_WORDS, PAINT);
        zero(&s_env[v].e, sizeof(Env));
        paint(s_env[v].guard, GUARD_WORDS, PAINT);
        call(E_INIT, f_init, (uint32_t)s_state[v], c->track, ENGINE_IS_FX ? 0 : BENCH_PACK,
             ENGINE_IS_FX ? (uint32_t)FX_MEM : 0,
             (uint32_t)s_scratch, 0, v, &dt);
        stat_add(&ini, dt);
        if (!ENGINE_IS_FX) host_note_on(v);
        else {                                    /* selecting an FX plug: init, then this note (OPZ_NOTE_PLUG_SWITCH) */
            call(E_ON, f_note_on, OPZ_NOTE_PLUG_SWITCH, c->velocity, (uint32_t)s_state[v], (uint32_t)s_params, 0, 0, v,
                 &dt);
            stat_add(&on, dt);
        }
        if (c->notes[v] != 255) {
            if (BENCH_TORN && v == 0)
                for (int i = 0; i < STATE_WORDS; i++) s_before[i] = s_state[0][i];
            call(E_ON, f_note_on, c->notes[v], c->velocity, (uint32_t)s_state[v], (uint32_t)s_params, 0, 0, v, &dt);
            stat_add(&on, dt);
            if (BENCH_TORN && v == 0) torn_states(c, s_state[0], 0);
        }
    }
    for (int v = 0; v < nv; v++) s_pitch[v] = c->pitch[v];
    int nnotes = 0;
    while (nnotes < MAX_VOICES && c->notes[nnotes] != 255) nnotes++;

    for (int b = 0; b < c->blocks; b++) {
        if (b) seq_advance();
        int run = b >= c->warmup;
        const uint32_t *row = c->stream_rows && run ? c->stream + (uint32_t)((b - c->warmup) % c->stream_rows) * STREAM_WORDS : 0;
        if (row)
            for (int i = 0; i < OPZ_NUM_PARAMS; i++) s_params[i] = row[i];
        if (c->knobs && run) {
            s_params[OPZ_P_P1] = opz_param_from_byte(triangle(b - c->warmup, c->knobs));
            s_params[OPZ_P_P2] = opz_param_from_byte(triangle(b - c->warmup + c->knobs / 3, 3 * c->knobs / 2 + 1));
        }
        if (ENGINE_IS_FX && c->reinit && run && (b - c->warmup) % c->reinit == c->reinit - 1u) {
            /* the plug switch (0x8012ced0): the FX record's 200-byte state and the pool keep what the plug before
             * left there; init, then onNoteOn(255), interrupts masked, between two renders */
            for (int i = 0; i < STATE_WORDS; i++) s_state[0][i] = s_junk = s_junk * 1664525u + 1013904223u;
            for (uint32_t i = 0; i < s_fx_len / 4; i++) FX_MEM[i] = s_junk = s_junk * 1664525u + 1013904223u;
            call(E_INIT, f_init, (uint32_t)s_state[0], c->track, 0, (uint32_t)FX_MEM, (uint32_t)s_scratch, 0, 0, &dt);
            stat_add(&ini, dt);
            call(E_ON, f_note_on, OPZ_NOTE_PLUG_SWITCH, c->velocity, (uint32_t)s_state[0], (uint32_t)s_params, 0, 0, 0,
                 &dt);
            stat_add(&on, dt);
        }
        if (ENGINE_IS_FX && c->retrigger && run && nnotes) {
            int k = (b - c->warmup) % c->retrigger, n = c->notes[((b - c->warmup) / c->retrigger) % nnotes];
            if (k == 0) {
                call(E_ON, f_note_on, (uint32_t)n, c->velocity, (uint32_t)s_state[0], (uint32_t)s_params, 0, 0, 0, &dt);
                stat_add(&on, dt);
            } else if (k == c->retrigger / 2) {     /* the OS re-sends a held note: velocity 0, no params */
                call(E_ON, f_note_on, (uint32_t)n, 0, (uint32_t)s_state[0], 0, 0, 0, 0, &dt);
                stat_add(&on, dt);
            }
        }
        if (!ENGINE_IS_FX && c->retrigger && run && (b - c->warmup) % c->retrigger == 0) {
            int v = ((b - c->warmup) / c->retrigger) % nv;
            Env *e = &s_env[v].e;
            if (e->stage != OPZ_STAGE_IDLE) {          /* a busy voice fades first (stage 5) */
                e->stage = OPZ_STAGE_FADE;
                e->coef = 0x7f000000;
                e->step = -(int32_t)(((int64_t)(e->level < 0 ? 0 : e->level) * 8388607) >> 31);
                e->release = 0;
                e->gate = 0;
            }
            s_pending[v] = 1;
        }
        for (int v = 0; v < nv && !ENGINE_IS_FX; v++) {
            if (!s_pending[v] || s_env[v].e.stage != OPZ_STAGE_IDLE) continue;
            host_note_on(v);
            call(E_ON, f_note_on, c->notes[v], c->velocity, (uint32_t)s_state[v], (uint32_t)s_params, 0, 0, v, &dt);
            stat_add(&on, dt);
            s_pending[v] = 0;
        }
        if (c->release_at && b == c->release_at)
            for (int v = 0; v < nv; v++)
                for (int k = 0; k < (c->double_off ? 2 : 1); k++) {
                    if (!ENGINE_IS_FX) s_env[v].e.release = 1, s_env[v].e.gate = 0;
                    call(E_OFF, f_note_off, c->notes[v] == 255 ? 60 : c->notes[v], (uint32_t)s_state[v], 0, 0, 0, 0, v, &dt);
                    stat_add(&off, dt);
                }

        uint32_t total = 0;
        int any = 0;
        if (ENGINE_IS_FX) {
            /* the OS's pool clear on a third STOP press (dev/docs/host.md): a memset of every FX pool in the
             * sequencer task, front to back, between renders, and no init */
            if (c->wipe_steps && b >= c->wipe_at && b - c->wipe_at < c->wipe_steps)
                zero(FX_MEM, (s_fx_len >> (c->wipe_steps - 1 - (b - c->wipe_at))) & ~3u);
            fill_input(b, c->loud);
            if (c->quiet_every && run && (b - c->warmup) % c->quiet_every >= c->quiet_every - c->quiet_for)
                zero(s_in, sizeof s_in);
            for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) s_in_copy[i] = s_in[i];
            call(E_RENDER, f_render, (uint32_t)s_params, row ? row[OPZ_NUM_PARAMS] : 0, (uint32_t)s_state[0],
                 (uint32_t)s_in, s_master ? 0 : (uint32_t)s_out, Q31_ONE, 0, &dt);
            if (s_master)   /* in place: the mix the engine left in `in` is its output */
                for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) s_out[i] = s_in[i];
            stat_add(&all, dt);
            if (run) stat_add(&steady, dt);
            total = dt;
            any = 1;
        } else {
            zero(s_out, sizeof s_out);
            for (int v = 0; v < nv; v++) {
                if (s_env[v].e.stage == OPZ_STAGE_IDLE) continue;   /* the host skips free voices */
                uint32_t p = s_pitch[v];
                int32_t slope = 0;
                if (row && (row[OPZ_NUM_PARAMS] | row[OPZ_NUM_PARAMS + 1])) {
                    uint32_t p0 = row[OPZ_NUM_PARAMS], p1 = row[OPZ_NUM_PARAMS + 1];
                    p = p0 - (uint32_t)v * (p0 >> 5);
                    slope = (int32_t)(p1 - (uint32_t)v * (p1 >> 5) - p) >> 6;
                }
                call(E_RENDER, f_render, (uint32_t)s_out, p, (uint32_t)slope, (uint32_t)s_state[v], (uint32_t)s_params,
                     (uint32_t)&s_env[v].e, v, &dt);
                stat_add(&all, dt);
                if (run) stat_add(&steady, dt);
                total += dt;
                any = 1;
            }
        }
        if (BENCH_DUMP && (any || c->retrigger)) {   /* a gap between retriggers is silence */
            put("A");
            for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) put_hex((uint32_t)s_out[i]);
            line_end();
        }
        if (!any) {
            if (c->retrigger) continue;               /* every voice has ended: wait for the next retrigger */
            break;
        }
        hash_out();
        active_blocks++;
        stat_add(&block, total);
    }
    if (BENCH_TORN && c->velocity && !ENGINE_IS_FX) {   /* a new note on a voice that has been playing */
        int note = c->notes[0] == 255 ? 60 : (c->notes[0] + 5) & 127;
        for (int i = 0; i < STATE_WORDS; i++) s_before[i] = s_state[0][i];
        call(E_ON, f_note_on, (uint32_t)note, c->velocity, (uint32_t)s_state[0], (uint32_t)s_params, 0, 0, 0, 0);
        torn_states(c, s_state[0], 1);
    }
    check_case();

    put("R");
    kv("case", (uint64_t)idx);
    kv("voices", (uint64_t)nv);
    kv("blocks", active_blocks);
    put_stat("render", &all);
    put_stat("steady", &steady);
    put_stat("block", &block);
    put_stat("on", &on);
    put_stat("off", &off);
    put_stat("init", &ini);
    kv("cb", s_cb_cycles);
    kv("out", s_out_hash);
    line_end();
}

/* ---- the soak (opz crashcheck --soak) ---------------------------------------------------------------------------
 * A case of random events drawn from its seed, so a seed replays exactly: latches (all 18 bytes at once), single bytes,
 * raw words anywhere in 0..0x7FFFFFFF (the LFO), knobs turning at any speed (sustain one time in four), note-ons on
 * random voices (a busy one fades first, as the OS's steal: the note starts once it is idle, from a task before the
 * next block or from inside the faded voice's render, before the other voices'; one in 64 on another plug's leftovers,
 * init first), note-offs (some doubled), glides without a note-on and pitch words up to 0xB66E2BE5 with any slope; one note-on in eight also
 * renders TORN_SAMPLES of its half-written states (every one with --deep). Instruments play on one track or several
 * (their voices share the engine's statics, as on the OP-Z). Effects: notes and the OS's re-sends, the bend, a loud
 * or silent input, plug re-selects and pool wipes. Every check of a case runs on every call; a "P" line every 256
 * blocks tells where a hang stopped, the "S" line the costliest call and block. */

static uint32_t s_rng = 1;

static uint32_t rnd(void)   /* xorshift32 */
{
    uint32_t x = s_rng;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    return s_rng = x;
}

static uint32_t rnd_n(uint32_t n) { return (uint32_t)(((uint64_t)rnd() * n) >> 32); }

/* A byte, one time in four 0 or 255. */
static uint32_t rnd_byte(void)
{
    uint32_t x = rnd();
    return (x & 3) ? (x >> 8) & 255u : (x & 4) ? 255u : 0u;
}

/* render's pitch word for a note: notes 120..131 shifted down by octaves. */
static uint32_t note_pitch(uint32_t n)
{
    static const uint32_t top[12] = { 815363807u,  863847862u,  915214929u,  969636441u,  1027294024u, 1088380105u,
                                      1153098554u, 1221665363u, 1294309365u, 1371273005u, 1452813141u, 1539201906u };
    n &= 127;
    return top[n % 12] >> (10 - n / 12);
}

typedef struct KnobTurn {
    uint8_t on, param;
    int16_t value, speed;
    uint16_t left;
} KnobTurn;

static uint8_t s_vnote[MAX_VOICES], s_vvel[MAX_VOICES], s_vglide[MAX_VOICES];
static int32_t s_vslope[MAX_VOICES];

static void soak_params(uint32_t r, KnobTurn *turn)
{
    if ((r & 127) == 0)
        for (int i = 0; i < OPZ_NUM_PARAMS; i++) s_params[i] = opz_param_from_byte((uint8_t)rnd_byte());
    else if ((r & 15) == 1) s_params[rnd_n(OPZ_NUM_PARAMS)] = opz_param_from_byte((uint8_t)rnd_byte());
    if (((r >> 7) & 31) == 0) s_params[rnd_n(12)] = rnd() & 0x7fffffffu;
    for (int k = 0; k < 2; k++) {
        KnobTurn *t = &turn[k];
        if (!t->on) {
            if (((r >> 12) & 31) != (uint32_t)k) continue;
            t->on = 1;
            t->param = (rnd() & 3) == 0 ? OPZ_P_SUSTAIN : (uint8_t)rnd_n(12);
            t->value = (int16_t)((s_params[t->param] >> 23) & 255);
            t->speed = (int16_t)(1 + rnd_n(40));
            if (rnd() & 1) t->speed = (int16_t)-t->speed;
            t->left = (uint16_t)(8 + rnd_n(200));
        }
        int v = t->value + t->speed;
        if (v < 0 || v > 255) {
            t->speed = (int16_t)-t->speed;
            v = v < 0 ? -v : 510 - v;
        }
        t->value = (int16_t)v;
        s_params[t->param] = opz_param_from_byte((uint8_t)v);
        if (!--t->left) t->on = 0;
    }
}

/* A note-on, renders on its half-written states one time in eight. */
static void soak_note_on(const BenchCase *c, int v, uint32_t note, uint32_t vel, const uint32_t *params, Stat *on,
                         uint32_t *torn)
{
    uint32_t dt;
    int tear = BENCH_TORN && (rnd() & 7) == 0;
    if (tear)
        for (int i = 0; i < STATE_WORDS; i++) s_before[i] = s_state[v][i];
    call(E_ON, f_note_on, note, vel, (uint32_t)s_state[v], (uint32_t)params, 0, 0, v, &dt);
    stat_add(on, dt);
    if (tear) {
        torn_states(c, s_state[v], 2);
        (*torn)++;
    }
}

/* An instrument note starting on voice v: one time in 64 the voice last played another plug, so the OS calls init on
 * that plug's leftovers first (its voice note-on, 0x8012d39c); then onNoteOn. */
static void soak_start(const BenchCase *c, int v, int drum, Stat *on, Stat *ini, uint32_t *torn, uint32_t *reinits)
{
    uint32_t dt;
    if ((rnd() & 63) == 0) {
        for (int i = 0; i < STATE_WORDS; i++) s_state[v][i] = s_junk = s_junk * 1664525u + 1013904223u;
        call(E_INIT, f_init, (uint32_t)s_state[v], c->soak_track[v], BENCH_PACK, 0, (uint32_t)s_scratch, 0, v, &dt);
        stat_add(ini, dt);
        (*reinits)++;
    }
    host_note_on(v);
    s_pitch[v] = drum ? OPZ_DRUM_UNITY_PITCH : note_pitch(s_vnote[v]);
    s_vslope[v] = 0;
    s_vglide[v] = 0;
    soak_note_on(c, v, s_vnote[v], s_vvel[v], s_params, on, torn);
    s_pending[v] = 0;
}

__attribute__((noinline)) static void run_soak(int idx, const BenchCase *c)
{
    Stat all, block, on, off, ini;
    stat_reset(&all);
    stat_reset(&block);
    stat_reset(&on);
    stat_reset(&off);
    stat_reset(&ini);
    uint32_t dt, active_blocks = 0, notes = 0, steals = 0, torn = 0, reinits = 0, isr_notes = 0;
    uint32_t rmax = 0, rblock = 0, rvoice = 0, bmax = 0, bblock = 0, bvoices = 0, rwords[OPZ_NUM_PARAMS];
    s_case = (uint32_t)idx;
    s_out_hash = 2166136261u;
    s_rng = c->soak_seed * 2654435761u ^ 0x9e3779b9u;
    if (!s_rng) s_rng = 1;
    for (int i = 0; i < 8; i++) rnd();
    s_trng = c->soak_seed * 2246822519u ^ 0x2545f491u;
    if (!s_trng) s_trng = 1;
    seq_reset((int)(c->soak_seed % 3));
    s_master = ENGINE_IS_FX && c->track == OPZ_TRACK_MASTER;
    if (ENGINE_IS_FX) {
        uint32_t pool = c->track == OPZ_TRACK_MASTER ? OPZ_MASTER_POOL_BYTES
                        : c->track == OPZ_TRACK_FX2  ? OPZ_FX2_POOL_BYTES
                                                     : OPZ_FX1_POOL_BYTES;
        s_fx_len = ((s_fx_mem < pool ? s_fx_mem : pool) + 3) & ~3u;
        uint32_t guard = (uint32_t)FX_MEM + s_fx_len;
        if (guard != s_fx_guard) {
            s_fx_guard = guard;
            paint((uint32_t *)s_fx_guard, GUARD_WORDS, PAINT);
        }
    }
    for (int e = 0; e <= E_COUNT; e++) s_reported[e] = 0;
    put("C");
    kv("case", (uint64_t)idx);
    line_end();

    for (int i = 0; i < OPZ_NUM_PARAMS; i++) s_params[i] = opz_param_from_byte(c->params[i]);
    for (int i = 0; i < OPZ_NUM_PARAMS; i++) rwords[i] = s_params[i];
    int nv = ENGINE_IS_FX ? 1 : c->nvoices;
    s_cb_cycles = 0;
    paint(s_scratch, sizeof s_scratch / 4, SCRATCH_PAINT);
    zero(s_pending, sizeof s_pending);
    for (int v = 0; v < nv; v++) {
        zero(s_state[v], 4 * STATE_WORDS);
        paint(&s_state[v][STATE_WORDS], GUARD_WORDS, PAINT);
        zero(&s_env[v].e, sizeof(Env));
        env_idle(&s_env[v].e);
        paint(s_env[v].guard, GUARD_WORDS, PAINT);
        call(E_INIT, f_init, (uint32_t)s_state[v], ENGINE_IS_FX ? c->track : c->soak_track[v],
             ENGINE_IS_FX ? 0 : BENCH_PACK,
             ENGINE_IS_FX ? (uint32_t)FX_MEM : 0,
             (uint32_t)s_scratch, 0, v, &dt);
        stat_add(&ini, dt);
        if (ENGINE_IS_FX) {
            call(E_ON, f_note_on, OPZ_NOTE_PLUG_SWITCH, 100, (uint32_t)s_state[v], (uint32_t)s_params, 0, 0, v, &dt);
            stat_add(&on, dt);
        }
        s_pitch[v] = note_pitch(60);
        s_vslope[v] = 0;
        s_vglide[v] = 0;
    }

    KnobTurn turn[2] = { { 0 } };
    uint32_t bend = 0, fx_note = 60;
    int loud = 0, quiet = 0, wipe_left = 0;
    for (int b = 0; b < c->blocks; b++) {
        if (b) seq_advance();
        if (b && (b & 255) == 0) {
            put("P");
            kv("case", (uint64_t)idx);
            kv("block", (uint64_t)b);
            line_end();
        }
        if ((b & 1023) == 1023) check_case();
        uint32_t r = rnd();
        soak_params(r, turn);
        uint32_t total = 0, nact = 0;

        if (ENGINE_IS_FX) {
            uint32_t r2 = rnd();
            if (((r >> 17) & 15) == 0) {   /* a note on the FX track */
                fx_note = rnd() & 127;
                soak_note_on(c, 0, fx_note, 1 + rnd_n(127), s_params, &on, &torn);
                notes++;
            }
            if (((r >> 21) & 15) == 0) {   /* the OS re-sends a held note: velocity 0, no params */
                call(E_ON, f_note_on, fx_note, 0, (uint32_t)s_state[0], 0, 0, 0, 0, &dt);
                stat_add(&on, dt);
            }
            if (((r >> 25) & 31) == 0) {
                call(E_OFF, f_note_off, fx_note, (uint32_t)s_state[0], 0, 0, 0, 0, 0, &dt);
                stat_add(&off, dt);
            }
            if ((r2 & 511) == 0) {   /* the plug selected again: another plug's leftovers, init, onNoteOn(255) */
                for (int i = 0; i < STATE_WORDS; i++) s_state[0][i] = s_junk = s_junk * 1664525u + 1013904223u;
                for (uint32_t i = 0; i < s_fx_len / 4; i++) FX_MEM[i] = s_junk = s_junk * 1664525u + 1013904223u;
                call(E_INIT, f_init, (uint32_t)s_state[0], c->track, 0, (uint32_t)FX_MEM, (uint32_t)s_scratch, 0, 0,
                     &dt);
                stat_add(&ini, dt);
                call(E_ON, f_note_on, OPZ_NOTE_PLUG_SWITCH, 100, (uint32_t)s_state[0], (uint32_t)s_params, 0, 0, 0,
                     &dt);
                stat_add(&on, dt);
            }
            if (!wipe_left && ((r2 >> 9) & 1023) == 0) wipe_left = 1 + (int)rnd_n(4);
            if (wipe_left) {   /* the OS's pool clear, front to back over 1..4 blocks */
                zero(FX_MEM, (s_fx_len >> (wipe_left - 1)) & ~3u);
                wipe_left--;
            }
            if (((r2 >> 19) & 63) == 0) loud = !loud;
            if (!quiet && ((r2 >> 25) & 31) == 0) quiet = 1 + (int)rnd_n(64);
            if ((r2 >> 30) == 0 && (rnd() & 7) == 0) {
                uint32_t x = rnd();
                bend = (x & 3) == 0 ? 0x80000000u : (x & 3) == 1 ? 0x7fffffffu : (x & 3) == 2 ? 0 : rnd();
            }
            fill_input(b, loud);
            if (quiet) {
                zero(s_in, sizeof s_in);
                quiet--;
            }
            for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) s_in_copy[i] = s_in[i];
            call(E_RENDER, f_render, (uint32_t)s_params, bend, (uint32_t)s_state[0], (uint32_t)s_in,
                 s_master ? 0 : (uint32_t)s_out, Q31_ONE, 0, &dt);
            if (s_master)
                for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) s_out[i] = s_in[i];
            stat_add(&all, dt);
            total = dt;
            nact = 1;
            if (dt > rmax) {
                rmax = dt, rblock = (uint32_t)b, rvoice = 0;
                for (int i = 0; i < OPZ_NUM_PARAMS; i++) rwords[i] = s_params[i];
            }
        } else {
            int drum = c->track < 4;
            if (((r >> 17) & 7) == 0) {   /* a note-on: a free voice now, a busy one after its fade (a steal) */
                int v = (int)rnd_n((uint32_t)nv);
                uint32_t x = rnd();
                s_vnote[v] = (uint8_t)((x & 3) ? 36 + (x >> 8) % 61 : (x >> 8) & 127);
                s_vvel[v] = (uint8_t)(((x >> 16) & 3) == 0 ? 127 : ((x >> 16) & 3) == 1 ? 100 : 1 + (x >> 20) % 127);
                Env *e = &s_env[v].e;
                if (e->stage != OPZ_STAGE_IDLE && !s_pending[v]) {
                    e->stage = OPZ_STAGE_FADE;
                    e->coef = 0x7f000000;
                    e->step = -(int32_t)(((int64_t)(e->level < 0 ? 0 : e->level) * 8388607) >> 31);
                    e->release = 0;
                    e->gate = 0;
                    steals++;
                }
                s_pending[v] = 1;
            }
            if (((r >> 20) & 7) == 0) {   /* a note-off, now and then twice (the OS under overload) */
                int v = (int)rnd_n((uint32_t)nv);
                if (s_env[v].e.gate)
                    for (int k = 0; k < ((rnd() & 7) == 0 ? 2 : 1); k++) {
                        s_env[v].e.release = 1, s_env[v].e.gate = 0;
                        call(E_OFF, f_note_off, s_vnote[v], (uint32_t)s_state[v], 0, 0, 0, 0, v, &dt);
                        stat_add(&off, dt);
                    }
            }
            if (((r >> 23) & 15) == 0) {   /* a glide (legato: no note-on) or an extreme pitch */
                int v = (int)rnd_n((uint32_t)nv);
                uint32_t target = (rnd() & 7) == 0 ? rnd_n(0xB66E2BE5u) : drum ? 408u + rnd_n(2158) : note_pitch(rnd_n(128));
                s_vglide[v] = (uint8_t)(1 + rnd_n(32));
                s_vslope[v] = (int32_t)(((int64_t)target - (int64_t)s_pitch[v]) / (64 * (int32_t)s_vglide[v]));
                if ((rnd() & 3) == 0) s_pitch[v] = target, s_vslope[v] = (int32_t)rnd() >> (8 + rnd_n(24));
            }
            for (int v = 0; v < nv; v++) {   /* from a task, before the block */
                if (!s_pending[v] || s_env[v].e.stage != OPZ_STAGE_IDLE) continue;
                soak_start(c, v, drum, &on, &ini, &torn, &reinits);
                notes++;
            }
            zero(s_out, sizeof s_out);
            for (int v = 0; v < nv; v++) {
                if (s_env[v].e.stage == OPZ_STAGE_IDLE) continue;
                call(E_RENDER, f_render, (uint32_t)s_out, s_pitch[v], (uint32_t)s_vslope[v], (uint32_t)s_state[v],
                     (uint32_t)s_params, (uint32_t)&s_env[v].e, v, &dt);
                stat_add(&all, dt);
                total += dt;
                nact++;
                if (dt > rmax) {
                    rmax = dt, rblock = (uint32_t)b, rvoice = (uint32_t)v;
                    for (int i = 0; i < OPZ_NUM_PARAMS; i++) rwords[i] = s_params[i];
                }
                if (s_pending[v] && s_env[v].e.stage == OPZ_STAGE_IDLE && (rnd() & 1)) {
                    /* the steal's fade ended in this render: the OS starts the note from inside it (Voice::render,
                     * in the audio interrupt), between this voice's render and the next voice's */
                    soak_start(c, v, drum, &on, &ini, &torn, &reinits);
                    notes++;
                    isr_notes++;
                }
                if (s_vglide[v]) {
                    int64_t p = (int64_t)s_pitch[v] + (int64_t)s_vslope[v] * OPZ_BLOCK_FRAMES;
                    s_pitch[v] = p < 0 ? 0u : p > 0xB66E2BE5LL ? 0xB66E2BE5u : (uint32_t)p;
                    if (!--s_vglide[v]) s_vslope[v] = 0;
                }
            }
        }
        if (nact) {
            if (SOAK_DEEP) hash_out();
            active_blocks++;
            stat_add(&block, total);
            if (total > bmax) bmax = total, bblock = (uint32_t)b, bvoices = nact;
        }
    }
    check_case();

    put("S");
    kv("case", (uint64_t)idx);
    kv("seed", c->soak_seed);
    kv("blocks", (uint64_t)c->blocks);
    kv("notes", notes);
    kv("steals", steals);
    kv("torn", torn);
    kv("reinits", reinits);
    kv("isr", isr_notes);
    kv("rmax", rmax);
    kv("rblock", rblock);
    kv("rvoice", rvoice);
    kv("rtrack", ENGINE_IS_FX ? c->track : c->soak_track[rvoice]);
    kv("bmax", bmax);
    kv("bblock", bblock);
    kv("bvoices", bvoices);
    for (int i = 0; i < OPZ_NUM_PARAMS; i++) {
        char k[4] = { 'w', (char)('a' + i), 0, 0 };
        kv(k, rwords[i]);
    }
    line_end();
    put("R");
    kv("case", (uint64_t)idx);
    kv("voices", (uint64_t)nv);
    kv("blocks", active_blocks);
    put_stat("render", &all);
    put_stat("steady", &all);
    put_stat("block", &block);
    put_stat("on", &on);
    put_stat("off", &off);
    put_stat("init", &ini);
    kv("cb", s_cb_cycles);
    kv("out", s_out_hash);
    line_end();
}

int main(void)
{
    sample_init();
    for (unsigned i = 0; i < sizeof bench_fills / sizeof bench_fills[0]; i++)
        zero((void *)bench_fills[i].addr, bench_fills[i].len);   /* the engine's .bss, as the loader's FILL blocks */

    uint32_t a = cycles(), b = cycles();
    s_overhead = b - a;
    {   /* the trampoline's own cost: bench_call(nop) against a direct call of the same nop */
        uint32_t args[6] = { 0 }, best_t = 0xffffffffu, best_d = 0xffffffffu;
        void (*volatile nop)(void) = bench_nop;
        for (int k = 0; k < 3; k++) {
            uint32_t t0 = cycles();
            bench_call((const void *)bench_nop, args, s_stack[E_MODULE] + STACK_WORDS);
            uint32_t t1 = cycles();
            nop();
            uint32_t t2 = cycles();
            if (t1 - t0 < best_t) best_t = t1 - t0;
            if (t2 - t1 < best_d) best_d = t2 - t1;
        }
        s_call_overhead = best_t - best_d + s_overhead;
    }
    for (int e = 0; e < E_COUNT; e++) paint(s_stack[e], STACK_WORDS, STACK_PAINT);
    paint(s_outb.pre, GUARD_WORDS, PAINT);
    paint(s_outb.post, GUARD_WORDS, PAINT);
    paint(s_inb.pre, GUARD_WORDS, PAINT);
    paint(s_inb.post, GUARD_WORDS, PAINT);
    if (TAIL_WORDS) paint((uint32_t *)TAIL_START, TAIL_WORDS, PAINT);
    s_ro_sum = ro_sum();

    f_init_module = find_export("initModule");
    f_init = find_export("init");
    f_note_on = find_export("onNoteOn");
    f_note_off = find_export("onNoteOff");
    f_render = find_export(ENGINE_IS_FX ? "renderFX" : "render");
    if (!f_init_module || !f_init || !f_note_on || !f_note_off || !f_render) {
        put("E missing export");
        line_end();
        return 2;
    }

    uint32_t mem = 0, dt;
    uint32_t ok = call(E_MODULE, f_init_module, 0, (uint32_t)&s_cb, (uint32_t)&mem, 0, 0, 0, -1, &dt);
    put("M");
    kv("ok", ok != 0);
    kv("mem", mem);
    kv("cycles", dt);
    line_end();
    if (!ok || mem > FX_MEM_MAX) {
        put(ok ? "E memRequest larger than the FX1 pool" : "E initModule returned 0");
        line_end();
        return 3;
    }
    s_fx_mem = mem;
    s_fx_guard = (uint32_t)FX_MEM + ((mem + 3) & ~3u);
    paint((uint32_t *)s_fx_guard, GUARD_WORDS, PAINT);

    for (unsigned i = 0; i < sizeof bench_cases / sizeof bench_cases[0]; i++) {
        if (bench_cases[i].soak_seed) run_soak((int)i, &bench_cases[i]);
        else run_case((int)i, &bench_cases[i]);
    }
    report_stacks();
    put("D");
    line_end();
    return 0;
}
