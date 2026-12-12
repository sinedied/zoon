/*
 * opz pool: an effect's traffic to its pool, counted on the host. The engine is compiled with clang's (or GCC's)
 * -fsanitize=thread instrumentation and no sanitizer runtime: every load and store it makes calls one of the
 * __tsan_* functions below, which count the accesses that land in the pool given to init, and the distinct 32-byte
 * lines (the Blackfin data cache's line) they touch, per renderFX call. The device keeps the pool in external
 * memory, which the Blackfin simulator doesn't time: this is the number behind that gap. The engine runs its C
 * references here (no Blackfin asm): the same data, the asm may keep a little more in registers.
 *
 *   pool KEY TRACK BLOCKS WARMUP   one JSON line: per settled block, the accesses and lines (median, max); the bytes
 *                                  of distinct 32-byte lines written per block over every block, the first ones after
 *                                  init included (median, max and its block), and those init wrote
 *
 * After the counted blocks the pool is zeroed, as the OS does without init on a third STOP press (dev/docs/host.md),
 * and WIPE_BLOCKS more blocks render: their writes count with the others (an effect rebuilding after it).
 *
 * The lines written catch a bulk clear or copy in renderFX: external memory's writes cost several times what the
 * Blackfin simulator counts (space clearing 64 KB a block took over 1,000 cycles per sample on the OP-Z). Distinct
 * lines, not bytes: a buffer rewritten every block stays in the data cache.
 *
 * The case: the effect at FX key KEY on TRACK (8 FX1, 10 tape), P1 and P2 sweeping (periods 40 and 61 blocks) after
 * 8 blocks, the bench's input (a -12 dBFS saw and a little noise); blocks before WARMUP are left out.
 */
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "opz_engine.h"

static uintptr_t s_lo, s_hi;
static uint64_t s_acc, s_written;                            /* s_written: distinct lines written, x 32 bytes */
static uint8_t *s_seen, *s_wseen;
static uint32_t s_lines;

static void hit(const void *p, size_t n)
{
    uintptr_t a = (uintptr_t)p;
    if (a < s_lo || a >= s_hi || !n) return;
    s_acc++;
    for (uintptr_t l = (a - s_lo) >> 5, e = (a + n - 1 - s_lo) >> 5; l <= e; l++)
        if (!s_seen[l]) s_seen[l] = 1, s_lines++;
}

/* A store: also the lines it writes inside the pool, once each. */
static void store(const void *p, size_t n)
{
    uintptr_t a = (uintptr_t)p, e = a + n;
    if (a < s_lo) a = s_lo;
    if (e > s_hi) e = s_hi;
    if (a < e)
        for (uintptr_t l = (a - s_lo) >> 5, z = (e - 1 - s_lo) >> 5; l <= z; l++)
            if (!s_wseen[l]) s_wseen[l] = 1, s_written += 32;
    hit(p, n);
}

#define RW(n)                                                                                                          \
    void __tsan_read##n(void *p) { hit(p, n); }                                                                        \
    void __tsan_write##n(void *p) { store(p, n); }                                                                     \
    void __tsan_unaligned_read##n(void *p) { hit(p, n); }                                                              \
    void __tsan_unaligned_write##n(void *p) { store(p, n); }                                                           \
    void __tsan_volatile_read##n(void *p) { hit(p, n); }                                                               \
    void __tsan_volatile_write##n(void *p) { store(p, n); }
RW(1)
RW(2)
RW(4)
RW(8)
RW(16)
void __tsan_read_range(void *p, size_t n) { hit(p, n); }
void __tsan_write_range(void *p, size_t n) { store(p, n); }
void *__tsan_memcpy(void *d, const void *s, size_t n)
{
    store(d, n);
    hit(s, n);
    return memcpy(d, s, n);
}
void *__tsan_memmove(void *d, const void *s, size_t n)
{
    store(d, n);
    hit(s, n);
    return memmove(d, s, n);
}
void *__tsan_memset(void *d, int c, size_t n)
{
    store(d, n);
    return memset(d, c, n);
}
void __tsan_func_entry(void *pc) { (void)pc; }
void __tsan_func_exit(void) {}
void __tsan_init(void) {}

static int s_key = 5;
static void seq_set(int key, int value)
{
    if ((key & 0xffff) == OPZ_SEQ_FX_TIMING) s_key = value & 0x1f;
}
static int seq_get(int key)
{
    int id = key & 0xffff;
    return id == OPZ_SEQ_FX_TIMING ? s_key : id == OPZ_SEQ_TEMPO ? 120 : id == OPZ_SEQ_PLAYING ? 1 : 0;
}
static uint32_t word(int b) { return (uint32_t)b * 0x808080u + (uint32_t)(b >> 1); }
static int tri(int b, int period)
{
    int t = b % period, h = period / 2, v = t <= h ? t * 255 / h : (period - t) * 255 / (period - h);
    return v > 255 ? 255 : v;
}
#define WIPE_BLOCKS 8

static int cmp(const void *a, const void *b)
{
    uint64_t x = *(const uint64_t *)a, y = *(const uint64_t *)b;
    return x < y ? -1 : x > y;
}

int main(int argc, char **argv)
{
    if (argc != 5) {
        fprintf(stderr, "usage: pool KEY TRACK BLOCKS WARMUP\n");
        return 2;
    }
    int key = atoi(argv[1]), track = atoi(argv[2]), blocks = atoi(argv[3]), warm = atoi(argv[4]);
    if (blocks <= warm || blocks > 100000) return 2;
    static ModuleCallbackInterface cb;
    static fract32 sine[OPZ_SINE_LEN + 1], klp[OPZ_KLP_LEN];
    static int16_t sine16[OPZ_SINE16_LEN];
    for (int i = 0; i < OPZ_KLP_LEN; i++) {                  /* opzsim's: two one-poles, -3 dB at 10 Hz * 2000^(i/128) */
        double w = 2 * M_PI * 10.0 * pow(2000.0, i / 128.0) / OPZ_SAMPLE_RATE, a = (1 - M_SQRT1_2 * cos(w)) / (1 - M_SQRT1_2);
        klp[i] = (fract32)lrint(2147483647.0 * (1 - (a - sqrt(a * a - 1))));
    }
    for (int i = 0; i <= OPZ_SINE_LEN; i++) sine[i] = (fract32)lrint(OPZ_SINE_PEAK * sin(2 * M_PI * i / OPZ_SINE_LEN));
    for (int i = 0; i < OPZ_SINE16_LEN; i++) {
        long v = lrint(32768 * sin(2 * M_PI * i / OPZ_SINE16_LEN));
        sine16[i] = (int16_t)(v > 32767 ? 32767 : v);
    }
    cb.sequencerSetValue = seq_set;
    cb.sequencerGetValue = seq_get;
    cb.k_lp_table = klp;
    cb.g_sine = sine;                                        /* the OS's sine tables, as opzsim's (outside the pool) */
    cb.g_sineTable = sine16;
    uint32_t req = 0;
    initModule(0, &cb, &req);
    static uint32_t state[64];
    static fract32 in[2 * OPZ_BLOCK_FRAMES], out[2 * OPZ_BLOCK_FRAMES];
    static uint32_t params[OPZ_NUM_PARAMS];
    uint8_t *pool = calloc(1, req ? req : 4);
    s_seen = calloc(1, (req >> 5) + 2);
    s_wseen = calloc(1, (req >> 5) + 2);
    uint64_t *acc = calloc((size_t)blocks, sizeof *acc), *lines = calloc((size_t)blocks, sizeof *lines);
    const int total = blocks + WIPE_BLOCKS;
    uint64_t *wr = calloc((size_t)total, sizeof *wr);
    if (!pool || !s_seen || !s_wseen || !acc || !lines || !wr) return 1;
    s_lo = (uintptr_t)pool;
    s_hi = s_lo + req;
    s_written = 0;
    init(state, (uint32_t)track, 0, req ? pool : 0, 0);
    const uint64_t init_written = s_written;
    s_key = key;
    static const uint8_t bytes[OPZ_NUM_PARAMS] = { 128, 128, 0, 64, 200, 64, 0, 0, 128, 0, 128, 200, 0, 0, 64, 0, 0, 0 };
    uint32_t seed = 1;
    for (int b = 0; b < total; b++) {
        if (b == blocks) memset(pool, 0, req);               /* the OS's clear: not the engine's writes */
        for (int i = 0; i < OPZ_NUM_PARAMS; i++) params[i] = word(bytes[i]);
        if (b >= 8) {
            params[OPZ_P_P1] = word(tri(b - 8, 40));
            params[OPZ_P_P2] = word(tri(b - 8 + 13, 61));
        }
        for (int i = 0; i < OPZ_BLOCK_FRAMES; i++) {
            uint32_t ph = (uint32_t)(b * OPZ_BLOCK_FRAMES + i) * 33554432u;
            seed = seed * 1664525u + 1013904223u;
            int32_t x = ((int32_t)ph >> 2) + ((int32_t)seed >> 6);
            in[2 * i] = x;
            in[2 * i + 1] = -x;
        }
        s_acc = 0;
        s_lines = 0;
        s_written = 0;
        memset(s_seen, 0, (req >> 5) + 2);
        memset(s_wseen, 0, (req >> 5) + 2);
        renderFX(params, 0, state, in, out, 0x7fffffff);
        if (b < blocks) {
            acc[b] = s_acc;
            lines[b] = s_lines;
        }
        wr[b] = s_written;
    }
    int wmax = 0;                                            /* every block, the first ones and the wipe's included */
    for (int b = 1; b < total; b++)
        if (wr[b] > wr[wmax]) wmax = b;
    const uint64_t wpeak = wr[wmax];
    qsort(wr, (size_t)total, sizeof *wr, cmp);
    int n = blocks - warm;
    qsort(acc + warm, (size_t)n, sizeof *acc, cmp);
    qsort(lines + warm, (size_t)n, sizeof *lines, cmp);
    printf("{\"key\":%d,\"blocks\":%d,\"memRequest\":%u,\"accesses\":{\"median\":%llu,\"max\":%llu},"
           "\"lines\":{\"median\":%llu,\"max\":%llu},"
           "\"written\":{\"median\":%llu,\"max\":%llu,\"maxBlock\":%d},\"initWritten\":%llu}\n",
           key, n, req, (unsigned long long)acc[warm + n / 2], (unsigned long long)acc[blocks - 1],
           (unsigned long long)lines[warm + n / 2], (unsigned long long)lines[blocks - 1],
           (unsigned long long)wr[total / 2], (unsigned long long)wpeak, wmax, (unsigned long long)init_written);
    return 0;
}
