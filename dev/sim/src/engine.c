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

/* A second engine (a source synth for an effect under test) is linked in with its entry points renamed opzsrc_*
 * (make wasm SOURCE_DIR=...); engine_load(e, "source", ...) resolves those. */
uint32_t opzsrc_initModule(uint32_t version, const ModuleCallbackInterface *cb, uint32_t *memRequest);
void opzsrc_init(void *state, uint32_t track, uint32_t arg2, void *mem, void *scratch);
void opzsrc_onNoteOn(int note, uint8_t velocity, void *state, const uint32_t *params);
void opzsrc_onNoteOff(int note, void *state);
void opzsrc_render(fract32 *out, uint32_t pitch, int32_t pitchSlope, void *state, const uint32_t *params, ADSR *env);
void opzsrc_renderFX(const uint32_t *params, fract32 pitchBend, void *state, const fract32 *in, fract32 *out,
                     fract32 gain);
#pragma weak opzsrc_initModule
#pragma weak opzsrc_init
#pragma weak opzsrc_onNoteOn
#pragma weak opzsrc_onNoteOff
#pragma weak opzsrc_render
#pragma weak opzsrc_renderFX

static int resolve(Engine *e, const char *path)
{
    if (!strcmp(path, "source")) {
        e->initModule = opzsrc_initModule;
        e->init = opzsrc_init;
        e->onNoteOn = opzsrc_onNoteOn;
        e->onNoteOff = opzsrc_onNoteOff;
        e->render = opzsrc_render;
        e->renderFX = opzsrc_renderFX;
        return e->initModule ? 0 : -1;
    }
    e->initModule = initModule;
    e->init = init;
    e->onNoteOn = onNoteOn;
    e->onNoteOff = onNoteOff;
    e->render = render;
    e->renderFX = renderFX;
    return 0;
}

int engine_linked(const char *path) { return strcmp(path, "source") ? initModule != NULL : opzsrc_initModule != NULL; }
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
    return 0;
}
#endif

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
