/*
 * opz_tweak.h — hidden "tweak" parameters: engine constants you tune by ear in the workbench (dev/bench).
 *
 * A real OP-Z engine has two knobs, P1 and P2. Tweaks are the numbers behind them (voice count, curves, ranges) that
 * you would otherwise edit and rebuild one at a time. List them in plug.json:
 *
 *     "tweaks": [ { "name": "voices", "default": 7, "min": 1, "max": 9, "unit": "saws" }, ... ]
 *
 * Integers only (int32); the dev CLI generates opz_tweak_defs.h from that list (OPZ_TWEAK_<NAME> indices,
 * OPZ_TWEAK_COUNT, OPZ_TWEAK_DEFAULTS) into the engine's build/gen/ for every build. Read a tweak with
 *
 *     int32_t n = opz_tweak(OPZ_TWEAK_VOICES);
 *
 *   - on the OP-Z and in opzsim it is the default from plug.json, a compile-time constant: the compiler folds it into
 *     the code, so a tweak costs no memory and no cycles, and golden renders stay deterministic;
 *   - in the workbench's WebAssembly build (OPZ_TWEAKS_LIVE) it reads a table the page writes while the engine plays
 *     (websim.c, ws_tweak), clamped to min..max.
 *
 * So read tweaks per block (or per note) and derive what the sample loop needs there: a live tweak is a memory load,
 * and anything you compute from it per sample (a division above all) is paid for on the device too. When the sound is
 * right, bake the values into plug.json (the workbench writes them) and they become the device's constants.
 *
 * MIT licence.
 */
#ifndef OPZ_TWEAK_H
#define OPZ_TWEAK_H

#include <stdint.h>

#if defined(__has_include)
#if __has_include("opz_tweak_defs.h")
#include "opz_tweak_defs.h"
#endif
#endif

#ifndef OPZ_TWEAK_COUNT
#error "opz_tweak_defs.h is missing: build with the dev CLI (npm run opz -- sim|build|wasm), which generates it from plug.json"
#endif

/* The size of the workbench's live table (packages/core MAX_TWEAKS). */
#define OPZ_TWEAK_MAX 32

#ifdef OPZ_TWEAKS_LIVE
extern int32_t opz_tweak_live[OPZ_TWEAK_MAX];
#define opz_tweak(i) (opz_tweak_live[(i)])
#else
__attribute__((unused)) static const int32_t opz_tweak_defaults_[OPZ_TWEAK_COUNT > 0 ? OPZ_TWEAK_COUNT : 1] =
    OPZ_TWEAK_DEFAULTS;
#define opz_tweak(i) (opz_tweak_defaults_[(i)])
#endif

#endif /* OPZ_TWEAK_H */
