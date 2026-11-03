/*
 * wav.c — 32-bit stereo WAV output (what golden hashes are computed on) and level measurements.
 */
#include <math.h>
#include <stdio.h>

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
