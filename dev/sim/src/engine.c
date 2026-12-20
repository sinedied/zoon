/*
 * engine.c — find an engine's five entry points and call initModule.
 *
 * Native: the engine is a dylib built freestanding (-nostdlib: a libc call fails the link, as on the device) and
 * opened with dlopen. WebAssembly (wasm/websim.c): the engine is linked into the module; weak references make a
 * missing export read as NULL, as dlsym does.
 */
#include <stdio.h>
#include <string.h>

#include "host.h"

#ifdef __wasm__
#pragma weak initModule
#pragma weak init
#pragma weak onNoteOn
#pragma weak onNoteOff
#pragma weak render
#pragma weak renderFX
#pragma weak opz_genome
extern volatile uint8_t opz_genome[];

/* Other engines are linked in with their entry points renamed (make wasm SOURCE_DIR=, FX1_DIR=, FX2_DIR=): a source
 * synth for an effect under test (opzsrc_*), zoon effects on FX1 (opzfx1_*) and FX2 (opzfx2_*) beside the engine
 * under test; engine_load(e, "source" | "fx1" | "fx2", ...) resolves them. */
#define LINKED(P)                                                                                                     \
    uint32_t P##_initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest);              \
    void P##_init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch);                              \
    void P##_onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params);                              \
    void P##_onNoteOff(int note, void *state);                                                                        \
    void P##_render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params,           \
                    ADSR *env);                                                                                       \
    void P##_renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out,       \
                      fract32 gain);
LINKED(opzsrc)
LINKED(opzfx1)
LINKED(opzfx2)
#pragma weak opzsrc_initModule
#pragma weak opzsrc_init
#pragma weak opzsrc_onNoteOn
#pragma weak opzsrc_onNoteOff
#pragma weak opzsrc_render
#pragma weak opzsrc_renderFX
#pragma weak opzfx1_initModule
#pragma weak opzfx1_init
#pragma weak opzfx1_onNoteOn
#pragma weak opzfx1_onNoteOff
#pragma weak opzfx1_render
#pragma weak opzfx1_renderFX
#pragma weak opzfx2_initModule
#pragma weak opzfx2_init
#pragma weak opzfx2_onNoteOn
#pragma weak opzfx2_onNoteOff
#pragma weak opzfx2_render
#pragma weak opzfx2_renderFX

#define RESOLVE(E, P)                                                                                                 \
    do {                                                                                                              \
        (E)->initModule = P##_initModule;                                                                             \
        (E)->init = P##_init;                                                                                         \
        (E)->onNoteOn = P##_onNoteOn;                                                                                 \
        (E)->onNoteOff = P##_onNoteOff;                                                                               \
        (E)->render = P##_render;                                                                                     \
        (E)->renderFX = P##_renderFX;                                                                                 \
        (E)->genome = NULL;                                                                                           \
    } while (0)

static int resolve(Engine *e, const char *path)
{
    if (!strcmp(path, "source")) RESOLVE(e, opzsrc);
    else if (!strcmp(path, "fx1")) RESOLVE(e, opzfx1);
    else if (!strcmp(path, "fx2")) RESOLVE(e, opzfx2);
    else {
        e->initModule = initModule;
        e->init = init;
        e->onNoteOn = onNoteOn;
        e->onNoteOff = onNoteOff;
        e->render = render;
        e->renderFX = renderFX;
        e->genome = opz_genome;
        return 0;
    }
    return e->initModule ? 0 : -1;
}

int engine_linked(const char *path)
{
    if (!strcmp(path, "source")) return opzsrc_initModule != NULL;
    if (!strcmp(path, "fx1")) return opzfx1_initModule != NULL;
    if (!strcmp(path, "fx2")) return opzfx2_initModule != NULL;
    return initModule != NULL;
}
#else
#include <dlfcn.h>

int engine_linked(const char *path) { (void)path; return 1; }

static int resolve(Engine *e, const char *path)
{
    void *h = dlopen(path, RTLD_NOW | RTLD_LOCAL);
    if (!h) {
        sim_error("cannot load %s: %s", path, dlerror());
        return -1;
    }
    *(void **)&e->initModule = dlsym(h, "initModule");
    *(void **)&e->init = dlsym(h, "init");
    *(void **)&e->onNoteOn = dlsym(h, "onNoteOn");
    *(void **)&e->onNoteOff = dlsym(h, "onNoteOff");
    *(void **)&e->render = dlsym(h, "render");
    *(void **)&e->renderFX = dlsym(h, "renderFX");
    e->genome = dlsym(h, "opz_genome");
    return 0;
}
#endif

const uint8_t *g_genome;

/* Write g_genome into the engine's genome block (marker "ZDNA", format 1, 3 pad bytes, the 32 bytes). */
static int write_genome(Engine *e)
{
    volatile uint8_t *b = e->genome;
    if (!g_genome) return 0;
    if (!b) {
        sim_error("%s: a genome was given, but the engine has no genome block (opz_genome.h)", e->name);
        return -1;
    }
    if (b[0] != 'Z' || b[1] != 'D' || b[2] != 'N' || b[3] != 'A' || b[4] != 1) {
        sim_error("%s: its genome block is not opz_genome.h's format 1", e->name);
        return -1;
    }
    for (int i = 0; i < 32; i++) b[8 + i] = g_genome[i];
    return 0;
}

int engine_load(Engine *e, const char *path, const ModuleCallbackInterface *cb)
{
    const char *base = strrchr(path, '/');
    snprintf(e->name, sizeof e->name, "%s", base ? base + 1 : path);
    char *dot = strrchr(e->name, '.');
    if (dot) *dot = 0;
    if (resolve(e, path)) return -1;

    const char *missing[4];
    int n = 0;
    if (!e->initModule) missing[n++] = "initModule";
    if (!e->init) missing[n++] = "init";
    if (!e->onNoteOn) missing[n++] = "onNoteOn";
    if (!e->onNoteOff) missing[n++] = "onNoteOff";
    for (int i = 0; i < n; i++) sim_error("%s: missing export %s (the OS refuses the engine)", e->name, missing[i]);
    if (e->render && e->renderFX) sim_error("%s: exports both render and renderFX", e->name);
    if (!e->render && !e->renderFX) sim_error("%s: exports neither render (instrument) nor renderFX (effect)", e->name);
    if (g_errors) return -1;
    e->is_fx = e->renderFX != NULL;
    if (write_genome(e)) return -1;

    uint32_t req = 0;
    g_call = "initModule";
    uint32_t ok = e->initModule(0, cb, &req);
    g_call = NULL;
    if (!ok) {
        sim_error("%s: initModule returned 0 (the OS reports \"Failed to initialize module\")", e->name);
        return -1;
    }
    e->mem_request = req;
    if (!e->is_fx && req) {
        sim_warning("%s: an instrument asked for %u bytes of buffer; instruments get none (use a static pool)", e->name,
                    req);
    }
    return 0;
}
