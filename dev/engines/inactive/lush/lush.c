/*
 * lush — a wide six-line reverb for FX1 and FX2: a long stereo allpass bloom feeds six unequal, modulated tank lines
 * at half rate, each with its own decay gain and tone damper, closed by a Householder matrix. 24 keys take it from
 * distinct early reflections to a full multistage bloom.
 *
 *   P1      space: the six lines' lengths and feedback together, 5 .. 93 ms for the shortest line (x 1.84 for the
 *           longest), an RT60 of 0.2 .. 30 s; at a dark tone the feedback rises further with the space
 *   P2      tone: the tank's damper in five steps (a one-pole, about 2.4 kHz at 0 to nearly open at 255); the tank's
 *           modulation faster (0.25 .. 1 Hz) and deeper as it opens; the tail 6 dB down from 128
 *   keys    notes 53..76 store blur 0..23 as the track's FX timing (sequencer keys 2/3), saved with the pattern: a
 *           fresh pattern holds 5. Other notes and velocity are ignored
 *   attack  (the LFO's attack target) the tank's modulation deeper, up to 15 frames
 *   pan, level: TE's balance x level x gain x 0.9 on the wet return
 *   filter, resonance: the OS's, after the return. The output is wet only: the OS adds the dry signal
 *
 * Blur: the input goes through a long stereo allpass (up to 186 ms), then a quarter-rate delay and permutation stage
 * with a mid/side rotation, both sized from the space and lengthened by blur. A constant-power blend trades the
 * direct input for that diffused one and the allpass's early-reflection taps fade out, so the level and the RT60
 * hold; blur also deepens the tank's modulation (up to 14 frames). The rows spend more steps in the dense upper half.
 *
 * A reduced form of a multichannel diffuser (four eight-channel delay, permutation and Hadamard stages and an
 * allpass per tank line, too heavy for the OP-Z): it keeps the serial spreading, the orthogonal mixing, the blur
 * macro, the early-reflection trade and the power-preserving blend.
 *
 * The tank runs at 22.05 kHz (input frames averaged in pairs), its output linearly interpolated back to 44.1 kHz.
 * The lines aren't cleared: the tail starts once they have filled.
 *
 * CPU, measured on version 1's code: about 290 cycles per sample settled, 299 at the worst with the parameters
 * moving: over the effect budget (150, 200 at the worst). Memory: about 72 KB (six 4,096-frame Q15 lines and two
 * stereo diffusion banks), within FX2's 256 KB.
 */

#include "opz_dsp.h"
#include "opz_engine.h"
#include "opz_shape.h"

#define CHANNELS 6
#define DIFF_STAGES 2
#define LINE_FRAMES 4096
#define LINE_MASK (LINE_FRAMES - 1)
#define DIFF0_FRAMES 4096
#define DIFF0_SAMPLES (DIFF0_FRAMES * 2)
#define DIFF1_FRAMES 2048
#define DIFF1_SAMPLES (DIFF1_FRAMES * 2)
#define PLAN_SAMPLES 64
#define TANK_SAMPLES (CHANNELS * LINE_FRAMES)
#define MEM_SAMPLES (DIFF0_SAMPLES + DIFF1_SAMPLES + TANK_SAMPLES + PLAN_SAMPLES)

#define INV_SQRT2 23170

static const uint16_t k_size[33] = {
    220, 241, 264, 289, 316, 346, 379, 415,
    454, 497, 544, 596, 652, 713, 781, 855,
    936, 1024, 1121, 1227, 1343, 1470, 1608, 1760,
    1927, 2109, 2308, 2527, 2765, 3027, 3313, 3626,
    3969,
};

static const uint16_t k_gain[CHANNELS][33] = {
    {27428, 27742, 28040, 28321, 28587, 28838, 29076, 29299, 29510, 29709, 29896,
     30072, 30238, 30394, 30541, 30679, 30809, 30931, 31045, 31153, 31254, 31349,
     31438, 31522, 31600, 31674, 31743, 31807, 31868, 31925, 31978, 32028, 32075},
    {26865, 27209, 27535, 27844, 28136, 28413, 28673, 28920, 29152, 29372, 29578,
     29773, 29957, 30129, 30292, 30445, 30589, 30724, 30851, 30970, 31082, 31188,
     31287, 31380, 31467, 31549, 31625, 31697, 31765, 31828, 31887, 31943, 31995},
    {26178, 26558, 26918, 27259, 27583, 27889, 28179, 28453, 28711, 28955, 29186,
     29403, 29608, 29801, 29983, 30154, 30315, 30467, 30609, 30743, 30869, 30987,
     31099, 31203, 31301, 31393, 31479, 31560, 31636, 31708, 31775, 31837, 31896},
    {25465, 25880, 26274, 26649, 27004, 27341, 27660, 27962, 28248, 28518, 28773,
     29014, 29241, 29455, 29657, 29847, 30027, 30195, 30354, 30503, 30643, 30775,
     30899, 31016, 31125, 31228, 31324, 31415, 31500, 31580, 31654, 31725, 31790},
    {24685, 25138, 25568, 25978, 26368, 26738, 27089, 27421, 27736, 28034, 28316,
     28582, 28834, 29071, 29295, 29506, 29705, 29892, 30069, 30235, 30391, 30538,
     30676, 30806, 30928, 31043, 31151, 31252, 31347, 31436, 31520, 31598, 31672},
    {23847, 24338, 24806, 25253, 25678, 26083, 26467, 26832, 27178, 27506, 27816,
     28110, 28387, 28650, 28897, 29131, 29352, 29559, 29755, 29940, 30114, 30277,
     30431, 30575, 30711, 30839, 30959, 31072, 31178, 31278, 31371, 31459, 31541},
};

static const int16_t k_direct_gain[24] = {
    32767, 32475, 31655, 30392, 28774, 26881, 24793, 22578,
    20299, 18012, 15762, 13588, 11521, 9587, 7805, 6190,
    4751, 3496, 2430, 1556, 876, 389, 97, 0,
};
static const int16_t k_diffuse_gain[24] = {
    0, 4365, 8465, 12247, 15676, 18737, 21424, 23747,
    25722, 27372, 28727, 29817, 30675, 31333, 31824, 32177,
    32421, 32580, 32677, 32730, 32755, 32765, 32767, 32767,
};
static const uint16_t k_blur_q15[24] = {
    0, 2787, 5451, 7990, 10406, 12698, 14866, 16910,
    18830, 20626, 22299, 23847, 25272, 26573, 27750, 28803,
    29732, 30537, 31218, 31776, 32210, 32519, 32705, 32767,
};
static const int16_t k_early_gain[24] = {
    19661, 17989, 16390, 14867, 13417, 12042, 10741, 9515,
    8362, 7285, 6281, 5352, 4497, 3717, 3010, 2379,
    1821, 1338, 929, 595, 334, 149, 37, 0,
};
static const int16_t k_ap_gain[24] = {
    0, 1951, 3816, 5594, 7285, 8889, 10407, 11838,
    13182, 14439, 15610, 16694, 17691, 18602, 19426, 20163,
    20813, 21377, 21854, 22244, 22548, 22765, 22895, 22938,
};
static const uint8_t k_blur_mod[24] = {
    0, 1, 2, 3, 4, 5, 6, 7,
    8, 9, 10, 10, 11, 11, 12, 12,
    13, 13, 13, 14, 14, 14, 14, 14,
};
static const uint16_t k_tank_mul[CHANNELS] = {33751, 37683, 42598, 47841, 53740, 60293};
static const uint16_t k_diff_frac[DIFF_STAGES][2] = {
    {17408, 28672},
    {20480, 30720},
};


typedef struct State {
    int16_t *mem;
    uint32_t tank_pos;
    uint32_t filled;
    uint32_t diff_pos[DIFF_STAGES];
    uint32_t mod_phase;
    int32_t damp[CHANNELS];
    int32_t prev_wet[2];
    int32_t quarter_prev[2];
    int32_t quarter_hold[2];
    uint16_t diff_age[DIFF_STAGES];
    uint32_t last_p1;
    uint32_t last_p2;
    uint32_t last_attack;
    uint8_t track;
    uint8_t last_choice;
    uint8_t plan_valid;
    uint8_t timing_set;
    uint8_t quarter_phase;
} State;

_Static_assert(sizeof(State) <= 200, "FX state exceeds the host limit");
_Static_assert(MEM_SAMPLES * 2 <= 256 * 1024, "FX memory request exceeds FX2 memory");

typedef struct Plan {
    uint16_t delay[CHANNELS];
    uint16_t gain[CHANNELS];
    uint16_t diff_delay[DIFF_STAGES][2];
    uint16_t max_delay;
    uint16_t base_max_delay;
    uint16_t size;
    uint16_t mod_depth;
    uint16_t base_mod_depth;
    int16_t direct_gain;
    int16_t diffuse_gain;
    int16_t early_gain;
    int16_t ap_gain;
    uint32_t mod_inc;
    uint8_t blur;
    uint8_t damp_shift;
    uint8_t output_shift;
    uint8_t tone;
} Plan;

_Static_assert(sizeof(Plan) <= PLAN_SAMPLES * 2, "cached plan exceeds reserved external memory");

static const ModuleCallbackInterface *s_cb;

#define MEM_DIFF0(s) ((s)->mem)
#define MEM_DIFF1(s) (MEM_DIFF0(s) + DIFF0_SAMPLES)
#define MEM_TANK(s) (MEM_DIFF1(s) + DIFF1_SAMPLES)
#define MEM_PLAN(s) ((Plan *)(MEM_TANK(s) + TANK_SAMPLES))

static inline __attribute__((always_inline)) int32_t mul15(int32_t a, int32_t b)
{
    return opz_mul16((int16_t)a, (int16_t)b) >> 16;
}

static inline __attribute__((always_inline)) int32_t mul_delta15(int32_t coefficient, int32_t delta)
{
#if defined(__bfin__)
    fract32 r;
    fract32 c = coefficient << 16;
    fract32 d = delta * 32768;
    __asm__("A1 = %1.H * %2.L (M), A0 = %1.H * %2.H;\n\tA1 = A1 >>> 15;\n\t%0 = (A0 += A1);"
            : "=d"(r) : "d"(c), "d"(d) : "A0", "A1");
    return r >> 15;
#else
    return (coefficient * delta) >> 15;
#endif
}

static inline __attribute__((always_inline)) int32_t mul14(int32_t a, int32_t b)
{
    return opz_mul16((int16_t)a, (int16_t)b) >> 15;
}

static inline __attribute__((always_inline)) int16_t sat16(int32_t x)
{
    return (int16_t)(opz_shl_q31(x, 16) >> 16);
}

static inline __attribute__((always_inline)) int32_t clampi(int32_t x, int32_t lo, int32_t hi)
{
    return x < lo ? lo : x > hi ? hi : x;
}

static inline __attribute__((always_inline)) int32_t div3(int32_t x)
{
    return mul_delta15(10923, x);
}

static void set_blur(Plan *p, uint8_t blur)
{
    static const uint16_t diff_caps[DIFF_STAGES] = {DIFF0_FRAMES - 2, 1534};
    p->blur = blur;
    p->direct_gain = k_direct_gain[blur];
    p->diffuse_gain = k_diffuse_gain[blur];
    p->early_gain = k_early_gain[blur];
    p->ap_gain = k_ap_gain[blur];
    p->mod_depth = p->base_mod_depth + k_blur_mod[blur];
    p->max_delay = p->base_max_delay + p->mod_depth + 2;
    uint32_t base = p->size >> 2;
    if (base < 4) base = 4;
    for (int st = 0; st < DIFF_STAGES; st++) {
        uint32_t stage_base = st == 0 ? base : base >> 2;
        if (stage_base < 2) stage_base = 2;
        uint32_t range = stage_base
                         + ((uint32_t)(diff_caps[st] - stage_base) * k_blur_q15[blur] >> 15);
        p->diff_delay[st][0] = (uint16_t)(1 + (range * k_diff_frac[st][0] >> 15));
        p->diff_delay[st][1] = (uint16_t)(1 + (range * k_diff_frac[st][1] >> 15));
    }
}

static void make_plan(Plan *p, const uint32_t *params, uint8_t blur)
{
    uint8_t space = (uint8_t)((params[OPZ_P_P1] & 0x7fffffffu) >> 23);
    uint8_t tone = (uint8_t)((params[OPZ_P_P2] & 0x7fffffffu) >> 23);
    uint8_t attack = (uint8_t)((params[OPZ_P_ATTACK] & 0x7fffffffu) >> 23);
    uint32_t row = space >> 3;
    uint32_t frac = (space & 7) << 12;
    uint16_t size = (uint16_t)(k_size[row]
                               + (((int32_t)k_size[row + 1] - k_size[row]) * (int32_t)frac >> 15))
                    >> 1;
    p->size = size;
    p->tone = tone;
    p->damp_shift = (uint8_t)(1 + ((uint32_t)tone * 5 >> 8));
    p->output_shift = tone < 128 ? 1 : 2;
    p->mod_inc = (24348 + ((uint32_t)tone * 73331 >> 8)) << 1;
    p->base_mod_depth = (uint16_t)(2 + ((uint32_t)tone * tone * 30 >> 16) + (attack >> 4));
    p->base_max_delay = 0;
    for (int c = 0; c < CHANNELS; c++) {
        p->delay[c] = (uint16_t)(((uint32_t)size * k_tank_mul[c]) >> 15);
        uint16_t gain = (uint16_t)(k_gain[c][row]
                                   + (((int32_t)k_gain[c][row + 1] - k_gain[c][row])
                                      * (int32_t)frac
                                      >> 15));
        gain = (gain + 1) >> 1;
        gain += (uint16_t)(((uint32_t)(16350 - gain) * space * (255 - tone)) >> 16);
        p->gain[c] = gain;
    }
    p->base_max_delay = p->delay[CHANNELS - 1];
    set_blur(p, blur);
}
uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = MEM_SAMPLES * 2;
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)arg2;
    (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->track = (uint8_t)track;
    if (track != OPZ_TRACK_MASTER) s->mem = mem;
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)velocity;
    (void)params;
    State *s = state;
    if (note < 53 || note > 76) return;
    s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_FX_TIMING, s->track), note - 53);
}

void onNoteOff(int note, void *state)
{
    (void)note;
    (void)state;
}

static inline __attribute__((always_inline)) void delay_pair(
    int16_t *base, uint32_t mask, uint32_t write, uint16_t age,
    uint16_t delay_l, uint16_t delay_r,
    int32_t left, int32_t right, int32_t *out_l, int32_t *out_r)
{
    *out_l = age > delay_l ? base[(write - delay_l) & mask] : 0;
    *out_r = age > delay_r ? base[(mask + 1) + ((write - delay_r) & mask)] : 0;
    base[write] = sat16(left);
    base[(mask + 1) + write] = sat16(right);
}

static inline __attribute__((always_inline)) void diffuse(
    State *s, const Plan *p, uint32_t pos[DIFF_STAGES], uint16_t age[DIFF_STAGES],
    uint8_t *quarter_phase, int32_t quarter_prev[2], int32_t quarter_hold[2],
    int32_t left, int32_t right, int32_t out[CHANNELS], int32_t *early_l, int32_t *early_r)
{
    int16_t *base = MEM_DIFF0(s);
    uint32_t write = pos[0];
    int32_t dl = age[0] > p->diff_delay[0][0]
                     ? base[(write - p->diff_delay[0][0]) & (DIFF0_FRAMES - 1)]
                     : 0;
    int32_t dr = age[0] > p->diff_delay[0][1]
                     ? base[DIFF0_FRAMES + ((write - p->diff_delay[0][1]) & (DIFF0_FRAMES - 1))]
                     : 0;
    *early_l = dl;
    *early_r = dr;
    int32_t yl = dl - mul15(p->ap_gain, left);
    int32_t yr = dr - mul15(p->ap_gain, right);
    base[write] = sat16(left + mul15(p->ap_gain, yl));
    base[DIFF0_FRAMES + write] = sat16(right + mul15(p->ap_gain, yr));
    left = mul14((yl + yr) >> 1, INV_SQRT2);
    right = mul14((yl - yr) >> 1, INV_SQRT2);
    pos[0] = (write + 1) & (DIFF0_FRAMES - 1);
    if (age[0] < DIFF0_FRAMES) age[0]++;

    if (*quarter_phase == 0) {
        quarter_prev[0] = left;
        quarter_prev[1] = right;
        *quarter_phase = 1;
    } else {
        left = (left + quarter_prev[0]) >> 1;
        right = (right + quarter_prev[1]) >> 1;
        delay_pair(MEM_DIFF1(s), DIFF1_FRAMES - 1, pos[1], age[1],
                   p->diff_delay[1][0], p->diff_delay[1][1],
                   left, right, &yl, &yr);
        pos[1] = (pos[1] + 1) & (DIFF1_FRAMES - 1);
        if (age[1] < DIFF1_FRAMES) age[1]++;
        left = mul14((yl - yr) >> 1, INV_SQRT2);
        right = mul14((yl + yr) >> 1, INV_SQRT2);
        quarter_hold[0] = left;
        quarter_hold[1] = right;
        *quarter_phase = 0;
    }

    left = quarter_hold[0];
    right = quarter_hold[1];
    int32_t l = left >> 1;
    int32_t r = right >> 1;
    out[0] = l;
    out[1] = r;
    out[2] = -r;
    out[3] = l;
    out[4] = -l;
    out[5] = r;
}

static inline __attribute__((always_inline)) void inject(int32_t line[CHANNELS], int32_t left, int32_t right)
{
    int32_t l = left >> 1;
    int32_t r = right >> 1;
    line[0] += l;
    line[1] += r;
    line[2] += l;
    line[3] += r;
    line[4] += l;
    line[5] += r;
}

static inline __attribute__((always_inline)) void prepare_input(
    const Plan *p, State *s, uint32_t diff_pos[DIFF_STAGES], uint16_t diff_age[DIFF_STAGES],
    uint8_t *quarter_phase, int32_t quarter_prev[2], int32_t quarter_hold[2],
    int32_t left, int32_t right, int32_t line[CHANNELS], int32_t *early_l, int32_t *early_r)
{
    int32_t diff[CHANNELS];
    diffuse(s, p, diff_pos, diff_age, quarter_phase, quarter_prev, quarter_hold,
            left, right, diff, early_l, early_r);
    left = mul15(left, p->direct_gain);
    right = mul15(right, p->direct_gain);
    inject(line, left, right);
    if (p->diffuse_gain) {
        int32_t dl = mul15(diff[0], p->diffuse_gain);
        int32_t dr = mul15(diff[1], p->diffuse_gain);
        line[0] += dl;
        line[1] += dr;
        line[2] -= dr;
        line[3] += dl;
        line[4] -= dl;
        line[5] += dr;
    }
    *early_l = mul15(*early_l, p->early_gain);
    *early_r = mul15(*early_r, p->early_gain);
}

static void fill(const Plan *p, State *s, uint32_t tank_pos, uint32_t diff_pos[DIFF_STAGES],
                 uint16_t diff_age[DIFF_STAGES], uint8_t *quarter_phase,
                 int32_t quarter_prev[2], int32_t quarter_hold[2],
                 int32_t left, int32_t right, int32_t *wet_l, int32_t *wet_r)
{
    int32_t line[CHANNELS] = {0};
    prepare_input(p, s, diff_pos, diff_age, quarter_phase, quarter_prev, quarter_hold,
                  left, right, line, wet_l, wet_r);
    int16_t *tank = MEM_TANK(s);
    for (int c = 0; c < CHANNELS; c++) {
        tank[c * LINE_FRAMES + tank_pos] = sat16(mul15(line[c], 24576));
    }
}

static void run(const Plan *p, State *s, uint32_t tank_pos, uint32_t diff_pos[DIFF_STAGES],
                uint16_t diff_age[DIFF_STAGES], uint8_t *quarter_phase,
                int32_t quarter_prev[2], int32_t quarter_hold[2],
                int32_t damp[CHANNELS], const uint16_t delay[CHANNELS],
                int32_t left, int32_t right, int32_t *wet_l, int32_t *wet_r)
{
    int32_t input[CHANNELS] = {0};
    int32_t early_l = 0;
    int32_t early_r = 0;
    prepare_input(p, s, diff_pos, diff_age, quarter_phase, quarter_prev, quarter_hold,
                  left, right, input, &early_l, &early_r);
    int16_t *tank_mem = MEM_TANK(s);
    int32_t value[CHANNELS] = {
        tank_mem[(tank_pos - delay[0]) & LINE_MASK],
        tank_mem[LINE_FRAMES + ((tank_pos - delay[1]) & LINE_MASK)],
        tank_mem[2 * LINE_FRAMES + ((tank_pos - delay[2]) & LINE_MASK)],
        tank_mem[3 * LINE_FRAMES + ((tank_pos - delay[3]) & LINE_MASK)],
        tank_mem[4 * LINE_FRAMES + ((tank_pos - delay[4]) & LINE_MASK)],
        tank_mem[5 * LINE_FRAMES + ((tank_pos - delay[5]) & LINE_MASK)],
    };
    int32_t v0 = value[0];
    int32_t v1 = value[1];
    int32_t v2 = value[2];
    int32_t v3 = value[3];
    int32_t v4 = value[4];
    int32_t v5 = value[5];
    int32_t d0 = v0 - damp[0];
    int32_t d1 = v1 - damp[1];
    int32_t d2 = v2 - damp[2];
    int32_t d3 = v3 - damp[3];
    int32_t d4 = v4 - damp[4];
    int32_t d5 = v5 - damp[5];
    damp[0] += d0 - (d0 >> p->damp_shift);
    damp[1] += d1 - (d1 >> p->damp_shift);
    damp[2] += d2 - (d2 >> p->damp_shift);
    damp[3] += d3 - (d3 >> p->damp_shift);
    damp[4] += d4 - (d4 >> p->damp_shift);
    damp[5] += d5 - (d5 >> p->damp_shift);

    int32_t tank[CHANNELS];
    tank[0] = mul14(damp[0], p->gain[0]);
    tank[1] = mul14(damp[1], p->gain[1]);
    tank[2] = mul14(damp[2], p->gain[2]);
    tank[3] = mul14(damp[3], p->gain[3]);
    tank[4] = mul14(damp[4], p->gain[4]);
    tank[5] = mul14(damp[5], p->gain[5]);
    int32_t feedback_sum = tank[0] + tank[1] + tank[2] + tank[3] + tank[4] + tank[5];
    int32_t out_l = damp[0] + damp[1] - damp[2] + damp[3] - damp[4] - damp[5];
    int32_t out_r = damp[0] - damp[1] + damp[2] - damp[3] - damp[4] + damp[5];

    int32_t tail_l = sat16(out_l >> p->output_shift) + early_l;
    int32_t tail_r = sat16(out_r >> p->output_shift) + early_r;

    int32_t feedback_mean2 = div3(feedback_sum);
    int32_t line[CHANNELS];
    line[0] = tank[0] - feedback_mean2;
    line[1] = tank[1] - feedback_mean2;
    line[2] = tank[2] - feedback_mean2;
    line[3] = tank[3] - feedback_mean2;
    line[4] = tank[4] - feedback_mean2;
    line[5] = tank[5] - feedback_mean2;
    for (int c = 0; c < CHANNELS; c++) line[c] += input[c];
    tank_mem[tank_pos] = sat16(line[0]);
    tank_mem[LINE_FRAMES + tank_pos] = sat16(line[1]);
    tank_mem[2 * LINE_FRAMES + tank_pos] = sat16(line[2]);
    tank_mem[3 * LINE_FRAMES + tank_pos] = sat16(line[3]);
    tank_mem[4 * LINE_FRAMES + tank_pos] = sat16(line[4]);
    tank_mem[5 * LINE_FRAMES + tank_pos] = sat16(line[5]);

    *wet_l = tail_l;
    *wet_r = tail_r;
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend;
    State *s = state;
    fract32 *dst = out ? out : (fract32 *)in;
    if (!s->mem) {
        if (out)
            for (int i = 0; i < 2 * OPZ_BLOCK_FRAMES; i++) out[i] = in[i];
        return;
    }
    if (!s->timing_set) {
        s_cb->sequencerSetValue(OPZ_SEQ_KEY(OPZ_SEQ_HAS_FX_TIMING, s->track), 1);
        s->timing_set = 1;
    }

    int32_t choice = clampi(s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_FX_TIMING, s->track)), 0, 23);
    Plan *cached = MEM_PLAN(s);
    uint32_t p1 = params[OPZ_P_P1];
    uint32_t p2 = params[OPZ_P_P2];
    uint32_t attack = params[OPZ_P_ATTACK];
    if (!s->plan_valid || s->last_p1 != p1 || s->last_p2 != p2) {
        make_plan(cached, params, (uint8_t)choice);
        s->last_p1 = p1;
        s->last_p2 = p2;
        s->plan_valid = 1;
    } else if (s->last_choice != choice || s->last_attack != attack) {
        if (s->last_choice != choice) {
            set_blur(cached, (uint8_t)choice);
        }
        if (s->last_attack != attack) {
            uint8_t attack_byte = (uint8_t)((attack & 0x7fffffffu) >> 23);
            cached->base_mod_depth = (uint16_t)(2 + ((uint32_t)cached->tone * cached->tone * 30 >> 16)
                                                + (attack_byte >> 4));
            cached->mod_depth = cached->base_mod_depth + k_blur_mod[cached->blur];
            cached->max_delay = cached->base_max_delay + cached->mod_depth + 2;
        }
    }
    s->last_choice = (uint8_t)choice;
    s->last_attack = attack;
    Plan local_plan = *cached;
    Plan *p = &local_plan;

    fract32 bl;
    fract32 br;
    opz_balance(params[OPZ_P_PAN], &bl, &br);
    fract32 level = opz_mul_q31(opz_mul_q31(opz_param_q31(params[OPZ_P_LEVEL]), gain), 0x73333333);
    int32_t gl_to = opz_mul_q31(level, bl) >> 16;
    int32_t gr_to = opz_mul_q31(level, br) >> 16;
    int32_t previous_l = s->prev_wet[0];
    int32_t previous_r = s->prev_wet[1];
    uint32_t tank_pos = s->tank_pos;
    uint32_t mod_phase = s->mod_phase;
    uint32_t diff_pos[DIFF_STAGES];
    uint16_t diff_age[DIFF_STAGES];
    uint8_t quarter_phase = s->quarter_phase;
    int32_t quarter_prev[2] = {s->quarter_prev[0], s->quarter_prev[1]};
    int32_t quarter_hold[2] = {s->quarter_hold[0], s->quarter_hold[1]};
    int32_t damp[CHANNELS];
    for (int st = 0; st < DIFF_STAGES; st++) {
        diff_pos[st] = s->diff_pos[st];
        diff_age[st] = s->diff_age[st];
    }
    for (int c = 0; c < CHANNELS; c++) damp[c] = s->damp[c];
    int32_t sine = s_cb->g_sineTable[mod_phase >> 24];
    int32_t cosine = s_cb->g_sineTable[((mod_phase >> 24) + 64) & 255];
    int32_t m0 = mul15(sine, p->mod_depth);
    int32_t m1 = mul15((sine + cosine) >> 1, p->mod_depth);
    int32_t m2 = mul15((cosine - sine) >> 1, p->mod_depth);
    uint16_t delay[CHANNELS] = {
        (uint16_t)(p->delay[0] + m0), (uint16_t)(p->delay[1] + m1),
        (uint16_t)(p->delay[2] + m2), (uint16_t)(p->delay[3] - m0),
        (uint16_t)(p->delay[4] - m1), (uint16_t)(p->delay[5] - m2),
    };

    for (int i = 0; i < OPZ_BLOCK_FRAMES; i += 2) {
        int32_t left = (in[i * 2] >> 17) + (in[i * 2 + 2] >> 17);
        int32_t right = (in[i * 2 + 1] >> 17) + (in[i * 2 + 3] >> 17);
        int32_t wet_l;
        int32_t wet_r;
        if (s->filled < p->max_delay) {
            fill(p, s, tank_pos, diff_pos, diff_age, &quarter_phase, quarter_prev, quarter_hold,
                 left, right, &wet_l, &wet_r);
        } else {
            run(p, s, tank_pos, diff_pos, diff_age, &quarter_phase, quarter_prev, quarter_hold,
                damp, delay,
                left, right, &wet_l, &wet_r);
        }

        dst[i * 2] = sat16((previous_l + wet_l) >> 1) * gl_to * 2;
        dst[i * 2 + 1] = sat16((previous_r + wet_r) >> 1) * gr_to * 2;
        dst[i * 2 + 2] = sat16(wet_l) * gl_to * 2;
        dst[i * 2 + 3] = sat16(wet_r) * gr_to * 2;
        previous_l = wet_l;
        previous_r = wet_r;

        tank_pos = (tank_pos + 1) & LINE_MASK;
        if (s->filled < LINE_FRAMES) s->filled++;
    }

    s->prev_wet[0] = previous_l;
    s->prev_wet[1] = previous_r;
    s->tank_pos = tank_pos;
    s->mod_phase = mod_phase;
    s->mod_phase += p->mod_inc * (OPZ_BLOCK_FRAMES / 2);
    for (int st = 0; st < DIFF_STAGES; st++) {
        s->diff_pos[st] = diff_pos[st];
        s->diff_age[st] = diff_age[st];
    }
    s->quarter_phase = quarter_phase;
    s->quarter_prev[0] = quarter_prev[0];
    s->quarter_prev[1] = quarter_prev[1];
    s->quarter_hold[0] = quarter_hold[0];
    s->quarter_hold[1] = quarter_hold[1];
    for (int c = 0; c < CHANNELS; c++) s->damp[c] = damp[c];
}

OPZ_EXPORTS_FX();
