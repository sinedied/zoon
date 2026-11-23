# Memory slots

Every engine is linked for one fixed address window, chosen by its `memoryslot`, and only runs there. The OS loads
**every** engine listed on the unit at boot, so two engines in one slot overwrite each other and crash the OP-Z, and a
slot used once on a unit stays used. This file is zoon's allocation record: `npm run opz -- new` reads it and
appends to it, `opz catalog` checks against it, and `packages/core/src/engine/slots.ts` holds the same tables as
constants (a test keeps them equal).

## Windows

| Slots | Class | Base address of slot *n* | Window |
|---|---|---|---|
| 0–7 | 50 KB | `0x81B00000 + n × 0xC800` | `0xC800` |
| 8–57 | 10 KB | `0x81B64000 + (n − 8) × 0x2800` | `0x2800` |
| 58–89 | 5 KB | `0x81BE1000 + (n − 58) × 0x1400` | `0x1400` |
| 90–255 | 5 KB, same formula | `0x81BE1000 + (n − 58) × 0x1400` | `0x1400` |

The OS keeps the slot in one byte: 256 and up wrap round to 0–255, and a definition without `memoryslot` lands in
slot 0. Everything of an engine (export table, code, constants, data, `.bss`) must fit its window; `opz build` prints
how much it uses.

## Slots that are never ours

| Owner | Slots |
|---|---|
| teenage engineering | 4 `ep`; 9 `tapetwo`, 10 `sampleplayergain`, 13 `fm003b`, 16 `saw013a`, 18 `organ`, 27 `analoga`; 59 `chord`, 60 `chorus`, 61 `delay`, 62 `digital`, 66 `reverb`, 68 `synthsampler`, 70 `volt`, 77 `electric`, 78 `dist`, 79 `crush`, 82 `ministringshort`, 83 `cluster`, 88 `chorus2`, 89 `fdnreverb` |
| op-free (its engines and the rest of its allocation range, which it fills top down) | 3, 5, 6, 7; 28–57; 63, 64, 65, 67, 69, 71–76, 80, 81, 84–87 |
| nobody | 0 (where a definition without a slot lands); 90–255 (not proven safe on hardware); 256 and up (alias 0–255) |

A unit can carry op-free's engines and zoon's at the same time, so zoon avoids every slot op-free uses or will
use, not only the ones it has released (op-free's `sdk/docs/memory-slots.md`, 2026-11-03). One exception: when
zoon's range ran out (2026-11-23), slot 2, the last 50 KB slot op-free would fill (top down), moved to zoon. A unit
carrying an op-free engine in slot 2 can't carry the zoon engine there.

## zoon's range

What is left, allocated top down in each class. `opz new` takes the 5 KB class first, then 10 KB when it is full;
`--size 10` or `--size 50` asks for a bigger window, `--slot N` for a specific free one.

| Class | Slots, in allocation order | Count |
|---|---|---|
| 5 KB | 58 | 1 |
| 10 KB | 26, 25, 24, 23, 22, 21, 20, 19, 17, 15, 14, 12, 11, 8 | 14 |
| 50 KB | 2, 1 | 2 |

That is 17 engines. Slots 90–255 (166 more 5 KB windows) open only after a hardware test proves them; aim new engines
at 5 KB or 10 KB, and keep 50 KB for engines that need big tables.

## Allocations

One row per zoon engine, added by `opz new` in the same change that adds the engine. Removing an engine from the
repository does not free its slot if it was ever installed on a unit: mark the row `retired` instead of deleting it.
Status: `scaffolded` (not released yet), `released` (in the catalog; same plug id as before: an engine keeps the
one `opz new` gave it for life), `test` (a test engine in [dev/test-engines](../test-engines/README.md): the shared
probe identity, never released), `retired`.

| Slot | Class | Engine | Plug id | Kind | Status |
|---|---|---|---|---|---|
| 26 | 10 KB | `supersaw` | 62900 | synth | retired: renamed `supasaw` (installed on a unit) |
| 58 | 5 KB | `host_probe` | 62901 | any | test: the identity every test engine shares ([dev/test-engines](../test-engines/README.md)) |
| 25 | 10 KB | `pingpong` | 62902 | fx | scaffolded |
| 24 | 10 KB | `tonic` | 62903 | drum | scaffolded |
| 23 | 10 KB | `thump` | 62904 | drum | scaffolded |
| 22 | 10 KB | `kicklab` | 62905 | drum | scaffolded |
| 21 | 10 KB | `gater` | 62906 | fx | scaffolded |
| 20 | 10 KB | `supasaw` | 62907 | synth | released |
| 19 | 10 KB | `orbit` | 62908 | fx | scaffolded |
| 17 | 10 KB | `grit` | 62909 | fx | scaffolded |
| 1 | 50 KB | `bonze` | 62910 | synth | scaffolded |
| 15 | 10 KB | `ph3` | 62911 | synth | released |
| 14 | 10 KB | `mf2` | 62912 | synth | scaffolded |
| 12 | 10 KB | `shon` | 62913 | synth | scaffolded |
| 11 | 10 KB | `space` | 62914 | fx | scaffolded (developed as `spaced`, then `espace` shown as e/space, never installed under either; the slot and plug id of an earlier `space`, never installed) |
| 8 | 10 KB | `lush` | 62915 | fx | scaffolded |
| 2 | 50 KB | `buffer` | 62916 | fx | scaffolded |
