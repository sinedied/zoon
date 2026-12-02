/*
 * osdsp.c — zoon's models of the OS's own DSP stages (dev/docs/host.md): the track filter (a 12 dB/oct biquad on
 * the rFilterCoeffs grid, bilinear in its coefficients, cubic state drive from the resonance, bass-track make-up
 * gain), the DC blocker, and the master stage (peak compressor driven by the mixer's punch level, master level gain
 * and drive). Written from the behaviour described in the docs; no teenage engineering code.
 */
#include <string.h>

#include "host.h"

static fract32 q(fract32 a, fract32 b) { return opz_mul_q31(a, b); }
static fract32 add(fract32 a, fract32 b) { return opz_add_q31(a, b); }
static fract32 sub(fract32 a, fract32 b) { return opz_sub_q31(a, b); }

/* ---- track filter --------------------------------------------------------------------------------------------- */

/* Target coefficients for a filter word and a resonance word: column f >> 25 (0-29 low-pass, 30-34 flat, 35-64
 * high-pass; 30 and 34 shape the blends into 29 and 35), row min(res >> 27, 7), bilinear in the coefficient values. */
static void filter_targets(const fract32 *const *rf, uint32_t f, uint32_t res, fract32 tgt[5])
{
    int col = (int)((f & 0x7fffffffu) >> 25);
    fract32 fc = (fract32)((f & 0x01ffffffu) << 6), ifc = sub(SIM_FULL, fc);
    uint32_t r = res & 0x7fffffffu;
    int row = (int)(r >> 27);
    if (row > 7) row = 7;
    uint32_t rc = r < 0x3fffffffu ? r : 0x3fffffffu;
    fract32 fr = (fract32)((rc & 0x07ffffffu) << 4), ifr = sub(SIM_FULL, fr);
    for (int k = 0; k < 5; k++) {
        const fract32 *t0 = rf[k] + row * OPZ_RF_COLS, *t1 = t0 + OPZ_RF_COLS;
        fract32 a = add(q(ifc, t0[col]), q(fc, t0[col + 1]));
        fract32 b = add(q(ifc, t1[col]), q(fc, t1[col + 1]));
        tgt[k] = add(q(ifr, a), q(fr, b));
    }
}

void sim_filter_block(SimFilter *s, fract32 *buf, uint32_t f, uint32_t res, int bass)
{
    fract32 tgt[5], d[5];
    filter_targets(sim_rf_tables(), f, res, tgt);
    fract32 r = (fract32)(res & 0x7fffffffu);
    fract32 k = q(r, q(r, q(r, r)));                       /* res^4: the cubic drive on the first state */
    int32_t bt = 0x1fffffff - (int32_t)(f & 0x7fffffffu);  /* bass: 4 max(0, 0.25 - f) */
    fract32 bass_tgt = bt > 0 ? bt << 2 : 0;
    if (s->reset) {
        memset(s->s1, 0, sizeof s->s1);
        memset(s->s2, 0, sizeof s->s2);
        memcpy(s->c, tgt, sizeof s->c);
        s->bass = bass_tgt;
        s->reset = 0;
    }
    for (int i = 0; i < 5; i++) d[i] = sub(tgt[i], s->c[i]) >> 8;  /* a quarter of the way per block */
    fract32 dbass = sub(bass_tgt, s->bass) >> 6;
    for (int n = 0; n < OPZ_BLOCK_FRAMES; n++) {
        for (int ch = 0; ch < 2; ch++) {
            fract32 x = buf[2 * n + ch];
            fract32 y = add(s->s1[ch], q(s->c[0], x));
            fract32 e = sub(q(s->c[1], x), q(s->c[3], y));    /* (b1/2) x - (a1/2) y, doubled below */
            fract32 s1 = add(e, add(s->s2[ch], e));
            s->s1[ch] = sub(s1, q(s1, q(s1, q(k, s1))));
            s->s2[ch] = sub(q(s->c[2], x), q(s->c[4], y));
            buf[2 * n + ch] = y;
        }
        for (int i = 0; i < 5; i++) s->c[i] = add(s->c[i], d[i]);
    }
    if (!bass) return;
    fract32 b = s->bass;
    for (int n = 0; n < OPZ_BLOCK_FRAMES; n++) {          /* x (1 + 3b), hard saturated */
        for (int ch = 0; ch < 2; ch++) {
            fract32 x = buf[2 * n + ch], bx = q(b, x);
            buf[2 * n + ch] = add(add(add(x, bx), bx), bx);
        }
        b = add(b, dbass);
    }
    s->bass = b;
}

/* ---- DC blocker: y = x - x1 + (1 - 2^-10) y1, -3 dB at 6.85 Hz ------------------------------------------------ */

void sim_dc_block(SimDc *s, fract32 *buf)
{
    for (int n = 0; n < OPZ_BLOCK_FRAMES; n++)
        for (int ch = 0; ch < 2; ch++) {
            fract32 x = buf[2 * n + ch];
            fract32 y = sub(add(sub(s->y1[ch], s->x1[ch]), x), q(0x00200000, s->y1[ch]));
            s->x1[ch] = x;
            s->y1[ch] = y;
            buf[2 * n + ch] = y;
        }
}

/* ---- master: filter, DC blocker, compressor, master level and drive ------------------------------------------- */

void sim_master_reset(SimMaster *m)
{
    memset(m, 0, sizeof *m);
    m->filter.reset = 1;
}

/* The compressor's release coefficient: a one-pole of time constant 13.03 s / BPM (about 0.22 beat); faster tempos
 * than 180 BPM keep 180's. (The OS interpolates a 20-BPM table of the same curve.) */
static fract32 release_coef(double bpm)
{
    if (bpm < 40) bpm = 40;
    if (bpm > 180) bpm = 180;
    double tau = 13.029 / bpm * OPZ_SAMPLE_RATE;
    return (fract32)(int64_t)(sim_exp2(-1.0 / (tau * 0.69314718055994530942)) * 2147483647.0);
}

static void compressor(SimMaster *m, fract32 *buf, fract32 punch, fract32 amt, fract32 atk, fract32 rel)
{
    fract32 theta = sub(SIM_FULL, m->thr);
    fract32 gr = 0;
    for (int n = 0; n < OPZ_BLOCK_FRAMES; n++) {
        fract32 l = buf[2 * n], r = buf[2 * n + 1];
        fract32 mx = l > r ? l : r;
        fract32 v = sub(opz_abs_q31(mx), theta);
        v = v > 0 ? v >> 8 : 0;
        m->sum = sub(add(m->sum, v), m->ring[(m->idx + 1) & 255]);   /* the last 255 frames */
        m->ring[m->idx] = v;
        m->idx = (m->idx + 1) & 255;
        fract32 kc = m->env < m->sum ? atk : rel;
        m->env = add(m->sum, q(kc, sub(m->env, m->sum)));
        gr = opz_shl_q31(q(m->env, amt), 2);
        fract32 held = q(m->held, 0x7fff583a);
        m->held = gr > held ? gr : held;
        fract32 g = sub(SIM_FULL, gr);
        buf[2 * n] = q(g, l);
        buf[2 * n + 1] = q(g, r);
    }
    /* the threshold follows itself so that the held gain reduction settles at the punch level (no floor: below 0
     * when a full-scale mix holds more reduction than punch asks) */
    m->thr = add(m->thr, q(0x0020c49c, sub(punch, m->held)));
    m->meter = gr > q(m->meter, 0x7f1a9fbe) ? gr : q(m->meter, 0x7f1a9fbe);
}

void sim_master_render(SimMaster *m, const uint32_t *params, fract32 *main_mix)
{
    sim_filter_block(&m->filter, main_mix, params[OPZ_P_FILTER], params[OPZ_P_RESONANCE], 0);
    sim_dc_block(&m->dc, main_mix);
    /* the compressor's amount and attack are the master track's bytes 14 and 15 (fixed in every project seen) */
    fract32 amt = (fract32)params[14];
    fract32 atk = add(0x734ec8aa, q((fract32)params[15], 0x0c8f040d));
    for (int g = 0; g < 4; g++) {
        uint32_t t = opz_param_from_byte(g_mixer.level[g]), w = (uint32_t)m->level_word[g];
        m->level_word[g] = m->started ? (fract32)(63 * (w >> 6) + (t >> 6) + (t >> 25)) : (fract32)t;
    }
    m->started = 1;
    compressor(m, main_mix, m->level_word[2], amt, atk, release_coef(g_seq.bpm));
    fract32 v = m->level_word[3], d = (fract32)params[OPZ_P_P2];
    fract32 g4 = add(q(q(v, v), 0x5fffffff), 0x20000000);   /* (1 + 3 v^2) / 4 */
    for (int i = 0; i < SIM_BLOCK_VALUES; i++) {
        fract32 y = opz_shl_q31(q(g4, main_mix[i]), 2);
        fract32 c = add(y, sub(y, q(y, q(y, y))) >> 1);       /* 1.5 y - 0.5 y^3 */
        main_mix[i] = add(q(sub(SIM_FULL, d), y), q(d, c));
    }
}
