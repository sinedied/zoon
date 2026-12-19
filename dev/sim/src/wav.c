/*
 * wav.c — 32-bit stereo WAV output (what golden hashes are computed on), level measurements, and the sound files
 * `sample file` reads (WAV, AIFF, AIFF-C).
 */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "host.h"

static void le32(FILE *f, uint32_t v)
{
    uint8_t b[4] = { (uint8_t)v, (uint8_t)(v >> 8), (uint8_t)(v >> 16), (uint8_t)(v >> 24) };
    fwrite(b, 1, 4, f);
}

static void le16(FILE *f, uint16_t v)
{
    uint8_t b[2] = { (uint8_t)v, (uint8_t)(v >> 8) };
    fwrite(b, 1, 2, f);
}

int wav_write(const char *path, const fract32 *x, int64_t frames)
{
    FILE *f = fopen(path, "wb");
    if (!f) return -1;
    uint32_t data = (uint32_t)(frames * 2 * 4);
    fwrite("RIFF", 1, 4, f);
    le32(f, 36 + data);
    fwrite("WAVEfmt ", 1, 8, f);
    le32(f, 16);
    le16(f, 1);                                  /* PCM */
    le16(f, 2);
    le32(f, OPZ_SAMPLE_RATE);
    le32(f, OPZ_SAMPLE_RATE * 2 * 4);
    le16(f, 2 * 4);
    le16(f, 32);
    fwrite("data", 1, 4, f);
    le32(f, data);
    for (int64_t i = 0; i < frames * 2; i++) le32(f, (uint32_t)x[i]);
    return fclose(f) ? -1 : 0;
}

double lin_dbfs(double x) { return x > 0 ? 20.0 * log10(x) : -200.0; }

double peak_dbfs(const fract32 *x, int64_t from, int64_t to)
{
    double peak = 0;
    for (int64_t i = from * 2; i < to * 2; i++) {
        double v = x[i] < 0 ? -(double)x[i] : (double)x[i];
        if (v > peak) peak = v;
    }
    return lin_dbfs(peak / 2147483648.0);
}

double rms_dbfs(const fract32 *x, int64_t from, int64_t to)
{
    double sum = 0;
    for (int64_t i = from * 2; i < to * 2; i++) sum += ((double)x[i] / 2147483648.0) * ((double)x[i] / 2147483648.0);
    return to > from ? lin_dbfs(sqrt(sum / (double)((to - from) * 2))) : -200.0;
}

/* ---- reading: `sample file` ---------------------------------------------------------------------------------- */

static uint32_t get_le32(const uint8_t *p) { return (uint32_t)p[0] | p[1] << 8 | p[2] << 16 | (uint32_t)p[3] << 24; }
static uint32_t get_be32(const uint8_t *p) { return (uint32_t)p[0] << 24 | p[1] << 16 | p[2] << 8 | p[3]; }
static unsigned get_le16(const uint8_t *p) { return p[0] | p[1] << 8; }
static unsigned get_be16(const uint8_t *p) { return p[0] << 8 | p[1]; }

/* AIFF's sample rate, an 80-bit extended float. */
static double get_ext80(const uint8_t *p)
{
    int e = ((p[0] & 0x7f) << 8 | p[1]) - 16383 - 63;
    double m = 0;
    for (int i = 2; i < 10; i++) m = m * 256 + p[i];
    for (; e > 0; e--) m *= 2;
    for (; e < 0 && m > 0; e++) m /= 2;
    return p[0] & 0x80 ? -m : m;
}

typedef struct {
    const uint8_t *data;
    int64_t frames;
    int channels, bytes, is_float, big;
    double rate;
} Pcm;

static double pcm_at(const Pcm *s, int64_t i)
{
    double sum = 0;
    for (int c = 0; c < s->channels; c++) {
        const uint8_t *p = s->data + (i * s->channels + c) * s->bytes;
        if (s->is_float) {
            uint32_t u = s->big ? get_be32(p) : get_le32(p);
            float f;
            memcpy(&f, &u, 4);
            sum += f;
            continue;
        }
        uint32_t u = 0;
        for (int k = 0; k < s->bytes; k++) u = u << 8 | p[s->big ? k : s->bytes - 1 - k];
        u <<= 32 - 8 * s->bytes;
        if (s->bytes == 1 && !s->big) u ^= 0x80000000u;   /* WAV's 8-bit is unsigned */
        sum += (double)(int32_t)u / 2147483648.0;
    }
    return sum / s->channels;
}

static const char *parse_wav(const uint8_t *b, size_t n, Pcm *s)
{
    int format = -1;
    for (size_t at = 12; at + 8 <= n;) {
        uint32_t size = get_le32(b + at + 4);
        const uint8_t *c = b + at + 8;
        size_t room = n - at - 8 < size ? n - at - 8 : size;
        if (!memcmp(b + at, "fmt ", 4) && room >= 16) {
            format = (int)get_le16(c);
            if (format == 0xfffe && room >= 26) format = (int)get_le16(c + 24);   /* WAVE_FORMAT_EXTENSIBLE */
            s->channels = (int)get_le16(c + 2);
            s->rate = get_le32(c + 4);
            s->bytes = (int)(get_le16(c + 14) + 7) / 8;
        } else if (!memcmp(b + at, "data", 4)) {
            if (format < 0) return "no fmt chunk before the data";
            s->data = c;
            s->frames = s->channels && s->bytes ? (int64_t)(room / (size_t)(s->channels * s->bytes)) : 0;
        }
        at += 8 + (size_t)size + (size & 1);
    }
    if (format != 1 && format != 3) return "not PCM or float WAV";
    s->is_float = format == 3;
    if (s->is_float && s->bytes != 4) return "float WAV that is not 32-bit";
    return s->data ? NULL : "no data chunk";
}

static const char *parse_aiff(const uint8_t *b, size_t n, Pcm *s)
{
    int aifc = !memcmp(b + 8, "AIFC", 4), comm = 0;
    s->big = 1;
    for (size_t at = 12; at + 8 <= n;) {
        uint32_t size = get_be32(b + at + 4);
        const uint8_t *c = b + at + 8;
        size_t room = n - at - 8 < size ? n - at - 8 : size;
        if (!memcmp(b + at, "COMM", 4) && room >= 18) {
            comm = 1;
            s->channels = (int)get_be16(c);
            s->bytes = (int)(get_be16(c + 6) + 7) / 8;
            s->rate = get_ext80(c + 8);
            if (aifc && room >= 22) {
                if (!memcmp(c + 18, "sowt", 4)) s->big = 0;
                else if (!memcmp(c + 18, "fl32", 4) || !memcmp(c + 18, "FL32", 4)) s->is_float = 1;
                else if (memcmp(c + 18, "NONE", 4) && memcmp(c + 18, "twos", 4)) return "a compressed AIFF-C";
            }
        } else if (!memcmp(b + at, "SSND", 4) && room >= 8) {
            if (!comm) return "no COMM chunk before the sound";
            uint32_t offset = get_be32(c);
            s->data = c + 8 + offset;
            size_t bytes = room >= 8 + (size_t)offset ? room - 8 - offset : 0;
            s->frames = s->channels && s->bytes ? (int64_t)(bytes / (size_t)(s->channels * s->bytes)) : 0;
        }
        at += 8 + (size_t)size + (size & 1);
    }
    if (s->is_float && s->bytes != 4) return "float AIFF-C that is not 32-bit";
    return s->data ? NULL : "no SSND chunk";
}

int64_t sound_read(const char *path, double from, double to, int16_t *out, int64_t max)
{
    FILE *f = fopen(path, "rb");
    if (!f) {
        sim_error("sample file %s: cannot open it", path);
        return -1;
    }
    fseek(f, 0, SEEK_END);
    long len = ftell(f);
    fseek(f, 0, SEEK_SET);
    uint8_t *b = len > 12 ? malloc((size_t)len) : NULL;
    size_t n = b ? fread(b, 1, (size_t)len, f) : 0;
    fclose(f);
    Pcm s = { 0 };
    const char *why = "not a WAV or AIFF file";
    if (n > 12 && !memcmp(b, "RIFF", 4) && !memcmp(b + 8, "WAVE", 4)) why = parse_wav(b, n, &s);
    else if (n > 12 && !memcmp(b, "FORM", 4) && (!memcmp(b + 8, "AIFF", 4) || !memcmp(b + 8, "AIFC", 4)))
        why = parse_aiff(b, n, &s);
    if (!why && (s.channels < 1 || s.bytes < 1 || s.bytes > 4 || s.rate < 1000 || s.rate > 384000))
        why = "an unusual format (channels, bits or rate)";
    int64_t i0 = (int64_t)(from * s.rate), i1 = to > 0 ? (int64_t)(to * s.rate) : s.frames;
    if (!why && (i0 < 0 || i1 > s.frames || i1 <= i0)) why = "FROM TO outside the sound";
    if (why) {
        sim_error("sample file %s: %s", path, why);
        free(b);
        return -1;
    }
    double step = s.rate / OPZ_SAMPLE_RATE;
    int64_t frames = 0;
    for (; frames < max; frames++) {
        double x = (double)i0 + (double)frames * step;
        int64_t j = (int64_t)x;
        if (j >= i1) break;
        double t = x - (double)j, v = pcm_at(&s, j);
        if (t > 0 && j + 1 < i1) v += (pcm_at(&s, j + 1) - v) * t;
        v = v * 32768.0 + (v >= 0 ? 0.5 : -0.5);
        out[frames] = (int16_t)(v > 32767 ? 32767 : v < -32768 ? -32768 : v);
    }
    double seconds = (double)(i1 - i0) / s.rate;
    sim_info("sample", "%s: %.3f s, %d ch, %d-bit%s, %.0f Hz: %lld frames at 44.1 kHz%s", path, seconds, s.channels,
             s.bytes * 8, s.is_float ? " float" : "", s.rate, (long long)frames,
             frames == max && (double)frames * step < (double)(i1 - i0) ? " (cut: an OP-Z sample holds 6 s)" : "");
    free(b);
    return frames;
}
