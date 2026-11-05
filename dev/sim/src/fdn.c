/*
 * fdn.c — op-zoo's own FX2 "fdn reverb" for the simulator's OS chain, built to behave like TE's `fdnreverb` plug
 * (43; dev/docs/host.md "FX tracks"): the same network, parameter laws, pre-delay and output convention (wet only,
 * pan = left/right balance, level x gain). Our own code; the line lengths and signs are the values the OS's network
 * gets (data, listed in host.md).
 *
 * Per sample: the mono input x 0.1/g, a one-pole high-pass whose pole and gain are c (P2), the pre-delay (the FX
 * timing t: 32 t^2 + 128 t samples), then six delay lines, each followed by a 0.618 allpass inside its loop; the
 * feedback s_k (S/3 - y_k) (a sign-flipped Householder mix, S = the six allpass outputs summed) x g (P1) through a
 * unity-gain one-pole low-pass (d, P2), plus the input, into every line; out L = S - y4, R = S - y5, through a gain
 * control 0.1 / (env + 0.1) that follows |S|.
 */
#include <string.h>

#include "host.h"

static fract32 q(fract32 a, fract32 b) { return opz_mul_q31(a, b); }
static fract32 add(fract32 a, fract32 b) { return opz_add_q31(a, b); }
static fract32 sub(fract32 a, fract32 b) { return opz_sub_q31(a, b); }

#define N        SIM_FDN_LINES
#define LINE_LEN 6144u                  /* each line's ring (139 ms) */
#define AP_LEN   512u                   /* each allpass's ring */
#define PRE_LEN  19880u                 /* the pre-delay ring: 32 t^2 + 128 t <= 19872 samples for t <= 23 */
#define AP_GAIN  0x4f1a9fbe             /* 0.618 */
#define THIRD    0x2aaaaaa8             /* 1/3 */
#define TENTH    0x0ccccccd             /* 0.1 */
#define ENV_UP   0x0147ae14             /* the gain control follows |S| up at 0.01 per sample, */
#define ENV_DOWN 0x0020c49c             /* down at 0.001 */

/* The OS's network: line k's delay and allpass lengths, in the k-th seventh of 6144 and 512 samples from the k+1-th,
 * and the sign of its feedback. */
static const uint16_t k_delay[N] = { 1370, 2177, 3165, 4204, 5067, 5941 };
static const uint16_t k_allpass[N] = { 119, 216, 262, 301, 393, 459 };
static const int8_t k_sign[N] = { 1, 1, -1, 1, -1, -1 };

static fract32 s_line[N][LINE_LEN];
static fract32 s_ap[N][AP_LEN];
static fract32 s_pre[PRE_LEN];

void sim_fdn_reset(SimFdn *s)
{
    memset(s, 0, sizeof *s);
    memset(s_line, 0, sizeof s_line);
    memset(s_ap, 0, sizeof s_ap);
    memset(s_pre, 0, sizeof s_pre);
}

/* 0.1 / x in Q31, at most 1.0 (x > 0). */
static fract32 tenth_over(fract32 x)
{
    if (x <= 0) return SIM_FULL;
    int64_t r = ((int64_t)TENTH << 31) / x;
    return r > SIM_FULL ? SIM_FULL : (fract32)r;
}

void sim_fdn_render(SimFdn *s, const uint32_t *params, int timing, const fract32 *in, fract32 *out, fract32 gain)
{
    fract32 p1 = (fract32)(params[OPZ_P_P1] & 0x7fffffffu), p2 = (fract32)(params[OPZ_P_P2] & 0x7fffffffu);
    fract32 g = add(q(p1, 0x2f5c28f6), 0x4ccccccd);                 /* 0.6 + 0.37 P1: feedback */
    fract32 c = sub(0x7f1a9fbe, q(q(p2, p2), 0x13333333));          /* 0.993 - 0.15 P2^2: high-pass pole and gain */
    fract32 d = add(q(p2, 0x66666666), 0x1999999a);                 /* 0.2 + 0.8 P2: damping, flat at 1 */
    fract32 keep = sub(SIM_FULL, d), gd = q(g, sub(SIM_FULL, keep));
    fract32 in_gain = tenth_over(g);                                /* 0.1 / g */
    fract32 a[N], b[N];
    for (int k = 0; k < N; k++) {
        a[k] = q(gd, k_sign[k] > 0 ? 0x7fffffff : (fract32)0x80000001);
        b[k] = q(a[k], THIRD);
    }
    int t = timing < 0 ? 0 : timing > 23 ? 23 : timing;
    uint32_t pre = (uint32_t)(32 * t * t + 128 * t);

    fract32 lvl = q(gain, (fract32)params[OPZ_P_LEVEL]), pan = (fract32)params[OPZ_P_PAN];
    fract32 tl = q(lvl, opz_shl_q31(sub(SIM_FULL, pan), 1)), tr = q(lvl, opz_shl_q31(pan, 1));
    fract32 il = sub(tl, s->g[0]) >> 8, ir = sub(tr, s->g[1]) >> 8;

    for (int n = 0; n < OPZ_BLOCK_FRAMES; n++) {
        fract32 x = add(q(in_gain, in[2 * n]), q(in_gain, in[2 * n + 1]));
        s->hp = q(c, sub(add(x, s->hp), s->x1));
        s->x1 = x;
        s_pre[s->pre] = s->hp;
        fract32 xp = s_pre[s->pre >= pre ? s->pre - pre : s->pre + PRE_LEN - pre];
        s->pre = s->pre + 1 == PRE_LEN ? 0 : s->pre + 1;

        fract32 y[N], sum = 0;
        for (int k = 0; k < N; k++) {
            fract32 xr = s_line[k][s->pos >= k_delay[k] ? s->pos - k_delay[k] : s->pos + LINE_LEN - k_delay[k]];
            fract32 *ap = &s_ap[k][s->ap_pos[k]], z = *ap;
            fract32 v = sub(xr, q(z, AP_GAIN));
            *ap = v;
            y[k] = add(z, q(v, AP_GAIN));
            s->ap_pos[k] = s->ap_pos[k] + 1 == k_allpass[k] ? 0 : s->ap_pos[k] + 1;
            sum = add(sum, y[k]);
        }
        for (int k = 0; k < N; k++) {
            s->lp[k] = add(sub(q(b[k], sum), q(a[k], y[k])), q(keep, s->lp[k]));
            s_line[k][s->pos] = add(s->lp[k], xp);
        }
        s->pos = s->pos + 1 == LINE_LEN ? 0 : s->pos + 1;

        fract32 mag = sum == INT32_MIN ? SIM_FULL : sum < 0 ? -sum : sum;
        s->env = add(s->env, q(s->env < mag ? ENV_UP : ENV_DOWN, sub(mag, s->env)));
        fract32 agc = tenth_over(add(s->env, TENTH));
        out[2 * n] = q(s->g[0], q(agc, sub(sum, y[4])));
        out[2 * n + 1] = q(s->g[1], q(agc, sub(sum, y[5])));
        s->g[0] = add(s->g[0], il);
        s->g[1] = add(s->g[1], ir);
    }
}
