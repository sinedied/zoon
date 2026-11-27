#include "opz_dsp.h"
#include "opz_tweak.h"

#define RING 4094u
#define HOP_FRAMES(ms) ((ms) * OPZ_SAMPLE_RATE / 2000u)
#define WINDOW 1024
#define MARK 0x66727a65u

typedef struct Pool {
    uint32_t first;
    int16_t line[RING][2];
    uint32_t last;
} Pool;

typedef struct State {
    Pool *pool;
    uint32_t write, filled, head[2], offset[2], rng, tick;
    uint32_t remaining, fade, fade_step;
    fract32 mix;
    uint8_t front, started;
} State;

_Static_assert(sizeof(State) <= OPZ_FX_STATE_BYTES, "FX state too large");
_Static_assert(sizeof(Pool) <= 16 * 1024, "master effect pool too large");

static const ModuleCallbackInterface *s_cb;

uint32_t initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest)
{
    (void)version;
    s_cb = cb;
    *memRequest = sizeof(Pool);
    return 1;
}

void init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch)
{
    (void)track; (void)arg2; (void)scratch;
    State *s = state;
    opz_clear(s, sizeof(State));
    s->pool = mem;
    s->pool->first = s->pool->last = MARK;
    s->rng = 0x9e3779b9u;
}

void onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params)
{
    (void)note; (void)velocity; (void)state; (void)params;
}

void onNoteOff(int note, void *state)
{
    (void)note; (void)state;
}

static uint32_t wrap(uint32_t i)
{
    return i >= RING ? i - RING : i;
}

/* Per-block grain placement, in frames: the lags of the two alternating grains, the random extra and the right
 * channel's extra lag. */
typedef struct Placement {
    uint32_t lag[2], scatter, stereo;
} Placement;

/* Hundredths of a millisecond to frames, rounded. */
static uint32_t frames(int32_t hundredths)
{
    return ((uint32_t)hundredths * 441u + 500u) / 1000u;
}

static uint32_t grain_start(State *s, const Placement *p)
{
    uint32_t lag = p->lag[s->front];
    if (p->scatter) lag += ((uint32_t)opz_noise(&s->rng) >> 16) * p->scatter >> 16;
    /* Read only frames already written, the right channel's included. */
    int32_t limit = (int32_t)(s->filled < RING ? s->filled : RING) - 2 - (int32_t)p->stereo;
    if ((int32_t)lag > limit) lag = (uint32_t)limit;
    if ((int32_t)lag < 2) lag = 2u;
    /* Each grain keeps its stereo offset, so moving it never jumps a sounding read head. */
    s->offset[s->front] = p->stereo;
    return wrap(s->write + RING - lag);
}

void renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out, fract32 gain)
{
    (void)pitchBend; (void)out; (void)gain;
    State *s = state;
    Pool *pool = s->pool;
    if (pool->first != MARK || pool->last != MARK) {
        /* Third STOP clears the pool front to back without init. Don't read it mid-clear. */
        opz_clear(s, sizeof(State));
        s->pool = pool;
        if (!pool->first && !pool->last) pool->first = pool->last = MARK;
        return;
    }

    fract32 amount = opz_param_q31(params[OPZ_P_P1]);
    fract32 mix = s->mix;
    if (!amount && !mix) {
        s->filled = s->remaining = 0;
        s->started = 0;
        return;
    }
    fract32 wet = opz_tweak(OPZ_TWEAK_MIX) * (OPZ_ONE / 100);
    fract32 target = s->started ? opz_mul_q31(amount, wet) : 0;
    fract32 change = target - mix;
    fract32 move = change > -128 && change < 128 ? change : change / 6;
    fract32 step = move / OPZ_BLOCK_FRAMES;
    s->mix = mix + move;

    /* Macro: below full P1, pull Grain Time toward 60 ms and Scatter and Stereo toward 0. */
    fract32 calm = opz_mul_q31(opz_tweak(OPZ_TWEAK_MACRO) * (OPZ_ONE / 100), OPZ_ONE - amount);
    uint32_t scatter = frames(opz_tweak(OPZ_TWEAK_SCATTER)), stereo = frames(opz_tweak(OPZ_TWEAK_STEREO));
    Placement place;
    place.lag[1] = frames(opz_tweak(OPZ_TWEAK_DELAY));
    place.lag[0] = place.lag[1] + frames(opz_tweak(OPZ_TWEAK_ALTERNATE));
    place.scatter = scatter - (uint32_t)opz_mul_q31((fract32)scatter, calm);
    place.stereo = stereo - (uint32_t)opz_mul_q31((fract32)stereo, calm);
    /* Join once the whole buffer is recorded, or once the longest lag a grain can read is. */
    uint32_t need = RING;
    if (opz_tweak(OPZ_TWEAK_READY)) {
        need = place.lag[0] + scatter + stereo + 2u;
        if (need > RING) need = RING;
    }

    uint32_t hop;
    int sync = opz_tweak(OPZ_TWEAK_SYNC), boundary = 0;
    if (sync) {
        int32_t bpm = s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TEMPO, 0));
        if (bpm < 40) bpm = 40;
        if (bpm > 240) bpm = 240;
        /* A grain lasts the note, and a new one starts every half: 2,646,000 / BPM frames to a quarter note. */
        hop = 2646000u / ((uint32_t)bpm << (2 + sync));
        if (s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_PLAYING, 0)) > 0) {
            /* The tick key is the next tick to play (24 to a sixteenth): a new one means its predecessor just
             * played. New grains are due every 12, 6 or 3 ticks. */
            uint32_t tick = (uint32_t)s_cb->sequencerGetValue(OPZ_SEQ_KEY(OPZ_SEQ_TICK, 0)) % 24u;
            boundary = s->tick && tick + 1u != s->tick && (tick + 23u) % 24u % (24u >> sync) == 0;
            s->tick = tick + 1u;
        } else {
            s->tick = 0;
        }
    } else {
        uint32_t longest = HOP_FRAMES(60u), shortest = HOP_FRAMES((uint32_t)opz_tweak(OPZ_TWEAK_GRAIN_TIME));
        hop = shortest + (uint32_t)opz_mul_q31((fract32)(longest - shortest), calm);
        s->tick = 0;
    }
    if (boundary && s->started && s->remaining) {
        if (s->fade >= (uint32_t)WINDOW << 15) {
            /* Late for the grid: finish this crossfade within the block, so the next grain starts on it. */
            if (s->remaining > OPZ_BLOCK_FRAMES) s->remaining = OPZ_BLOCK_FRAMES;
        } else {
            /* Early: stretch this crossfade so the next grain starts a hop after the grid line. */
            s->remaining = hop;
        }
        s->fade_step = (((uint32_t)WINDOW << 16) - s->fade) / s->remaining;
    }

    uint32_t fade_step = (WINDOW << 16) / hop;
    fract32 feedback = opz_tweak(OPZ_TWEAK_FEEDBACK) * (OPZ_ONE / 100);
    fract32 *x = (fract32 *)in;
    for (int i = 0; i < OPZ_BLOCK_FRAMES; i++, x += 2) {
        mix += step;
        uint32_t slot = s->write;
        pool->line[slot][0] = (int16_t)(x[0] >> 16);
        pool->line[slot][1] = (int16_t)(x[1] >> 16);
        s->write = wrap(slot + 1u);
        if (s->filled < RING) s->filled++;
        if (!s->started) {
            if (s->filled < need) continue;
            s->started = 1;
            s->front = 1;
            s->head[1] = grain_start(s, &place);
            continue;
        }
        /* Swap at a window boundary so changing grain time never jumps a sounding read head. */
        if (!s->remaining) {
            s->front ^= 1u;
            s->head[s->front] = grain_start(s, &place);
            s->remaining = hop;
            s->fade = 0;
            s->fade_step = fade_step;
        }
        uint32_t a = s->head[s->front], b = s->head[s->front ^ 1u];
        int32_t w = (int32_t)(s->fade >> 16);
        if (mix || feedback) {
            for (int ch = 0; ch < 2; ch++) {
                /* The right channel's grains can trail the left's for width. */
                uint32_t ra = ch ? wrap(a + RING - s->offset[s->front]) : a;
                uint32_t rb = ch ? wrap(b + RING - s->offset[s->front ^ 1u]) : b;
                fract32 grain = (pool->line[ra][ch] * w + pool->line[rb][ch] * (WINDOW - w)) * 64;
                /* Feed the grains back in after reading, so a grain never hears itself in the same frame. */
                if (feedback) pool->line[slot][ch] = (int16_t)(opz_add_q31(x[ch], opz_mul_q31(grain, feedback)) >> 16);
                if (mix) x[ch] = opz_add_q31(opz_mul_q31(x[ch], OPZ_ONE - mix), opz_mul_q31(grain, mix));
            }
        }
        s->head[s->front] = wrap(a + 1u);
        s->head[s->front ^ 1u] = wrap(b + 1u);
        s->fade += s->fade_step;
        --s->remaining;
    }
}

OPZ_EXPORTS_FX();
