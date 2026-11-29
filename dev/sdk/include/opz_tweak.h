/*
 * opz_tweak.h — hidden "tweak" parameters: engine constants you tune by ear in the workbench (packages/lab).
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
 * Tables are the same for rows of values (one sound per key, a waypoint per model…): plug.json "tables" lists each
 * table's row labels, its columns (as tweaks, without a default) and the values. Read a cell with
 *
 *     int32_t hz = opz_table(KIT, key, HZ);              // table "kit", column "hz"; OPZ_TABLE_KIT_ROWS rows
 *     int32_t v = opz_table_at(KIT, key, OPZ_COL_KIT_HZ); // the same with the column as a number (a loop)
 *
 *   - on the OP-Z and in opzsim a constant array (int16_t when every column's range fits, else int32_t) in the slot;
 *   - in the workbench a live table the page edits (ws_table), like the tweaks.
 * The row is not checked: keep it below OPZ_TABLE_<NAME>_ROWS (render() can run while onNoteOn is half done). Read
 * tables per note or per block, as tweaks.
 *
 * GPL-3.0-only licence.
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

/* A header generated before tables existed has none. */
#ifndef OPZ_TABLE_COUNT
#define OPZ_TABLE_COUNT 0
#define OPZ_TABLE_CELLS 0
#define OPZ_TABLE_DEFAULTS { 0 }
#endif

#ifdef OPZ_TWEAKS_LIVE
extern int32_t opz_tweak_live[OPZ_TWEAK_MAX];
extern int32_t opz_table_live[];
#define opz_tweak(i) (opz_tweak_live[(i)])
#define opz_table_at(T, row, col) (opz_table_live[OPZ_TABLE_##T##_OFFSET + (row) * OPZ_TABLE_##T##_COLS + (col)])
#else
__attribute__((unused)) static const int32_t opz_tweak_defaults_[OPZ_TWEAK_COUNT > 0 ? OPZ_TWEAK_COUNT : 1] =
    OPZ_TWEAK_DEFAULTS;
#define opz_tweak(i) (opz_tweak_defaults_[(i)])
#define opz_table_at(T, row, col) ((int32_t)opz_table_##T##_[(row) * OPZ_TABLE_##T##_COLS + (col)])
#endif
#define opz_table(T, row, COL) opz_table_at(T, row, OPZ_COL_##T##_##COL)

#endif /* OPZ_TWEAK_H */
