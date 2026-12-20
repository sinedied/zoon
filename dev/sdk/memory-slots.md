# Memory slots

Every engine is linked for one fixed address window, chosen by its `memoryslot`, and only runs there (no relocation). The OS loads **every** engine listed on the unit at boot, so two engines in one slot overwrite each other and crash the OP-Z, and a slot used once on a unit stays used. This file is zoon's active allocation record: `npm run opz -- new` reads it and appends to it, `opz catalog` checks against it, and `packages/core/src/engine/slots.ts` holds the same slot classes and allocation order as constants (a test keeps them equal). Source parked under `dev/engines/inactive/` has no row here.

## Windows

| Slots | Class | Base address of slot *n* | Window |
|---|---|---|---|
| 0–7 | 50 KB | `0x81B00000 + n × 0xC800` | `0xC800` |
| 8–57 | 10 KB | `0x81B64000 + (n − 8) × 0x2800` | `0x2800` |
| 58–255 | 5 KB | `0x81BE1000 + (n − 58) × 0x1400` | `0x1400` |

The OS picks the window from the definition's `memoryslot` (`FUN_800fb556`) and keeps the slot in one byte [code]: 256 and up wrap round to 0–255, and a definition without `memoryslot` lands in slot 0. `FUN_800fb556` has three branches (below 8, below 58, the rest) and no upper bound, so every slot 58–255 is a 5 KB window. The boot loader (`FUN_800fff1c`) passes it the byte at definition `+0x29`, and the LDR parser (`FUN_8002ac00`) refuses any block below the window's start or past its end (`0x8002acbc`, "Bad address %08x-%08x (%08x-%08x)") [code, OS 1.2.45]: an engine can't spill into the next slot. Everything of an engine (export table, code, constants, data, `.bss`) must fit its window. `opz build` prints how much it uses.

**One engine per slot, forever** [code]: every engine definition in `plugs.json` loads at boot, alphabetical by path, so of two engines in one slot the later path overwrites the earlier, whose function pointers then jump into foreign code. Removing a plug deletes the plug, not the engine file or its definition, and these orphan definitions still load at every boot ([known-bugs.md](../docs/known-bugs.md) KB-5).

**Moving a released engine** (`buffer` v18, from slot 2 to 5): the same path re-imported with another `memoryslot` and both versions raised. The import overwrites the registration's slot and version in place [code `0x800ff348`], the running OS keeps the old code until a restart, and the next boot loads the engine in its new window. A build for the new slot under a registration still on the old one fails the loader's address check ("Bad address") rather than run anywhere [code]. The old slot needs no reservation: on a unit that never updated, the install check refuses another engine there until it does (`slotClash`). Slot 2 is free again, under `dxfm`'s rule ([§ TE's unreleased engines](#tes-unreleased-engines)). [proven 2026-12-12: `buffer` v17 updated to v18 on a unit, the install's read-back showing slot 5, and it plays after the restart].

## Slots that are never ours

| Owner | Slots |
|---|---|
| teenage engineering | 4 `ep` · 9 `tapetwo`, 10 `sampleplayergain`, 13 `fm003b`, 16 `saw013a`, 18 `organ`, 27 `analoga` · 59 `chord`, 60 `chorus`, 61 `delay`, 62 `digital`, 66 `reverb`, 68 `synthsampler`, 70 `volt`, 77 `electric`, 78 `dist`, 79 `crush`, 82 `ministringshort`, 83 `cluster`, 88 `chorus2`, 89 `fdnreverb` |
| nobody | 0 (where a definition without a slot lands), 256 and up (alias 0–255) |

## TE's unreleased engines

Some units carry engines of teenage engineering's that no release has: registered in `system/content/settings/plugs.json` (so a factory reset copies them back to `user/`) and `user/settings/plugs.json`, their plugs on TE's unused ids (empty records in TE's `plugPresets.dat`) and in no slot of the slot map. Seen on a 1.2.45 unit, not on the reference unit [data, 2026-12-11 dump]. `dxfm` and `lead` are built like TE's `ep` (the same opening bytes and envelope state strings), each inside its own window [data]. `TE_UNRELEASED_SLOTS` in `slots.ts` holds the registered ones.

| Slot | Class | Engine | Plug | On the unit seen | zoon there |
|---|---|---|---|---|---|
| 1 | 50 KB | `bode` | 42 | registered, no file (boot log: "Can't open file") | `bonze`: sorts after `bode`, works |
| 2 | 50 KB | `dxfm` | 15 | registered, file (24,180 B) | `buffer` until v17 (sorts before `dxfm`, **overwritten on those units**), slot 5 from v18 |
| 3 | 50 KB | `lead` | 16 | registered, file (23,876 B) | none (op-free's `kit` is there, overwritten too) |
| 17 | 10 KB | `fmedit2` | 67 | registered, no file | none |
| 90 | 5 KB | `swirl` | none | file only, never loads | the community's (proven 2026-12-19 with [`slot_probe`](../engines/test/slot_probe/README.md)): a unit that registers `swirl` there refuses the install (`slotClash`) |

**Sharing one of these slots** [code]: every registered engine loads at boot in the order of its path, and the later one keeps the window. A zoon engine there works only if its path sorts **after** the TE engine's (`bonze` after `bode`): it loads last and keeps the window, and the TE plug, which sits in no slot, is never played. One that sorts before (`buffer` before `dxfm`) is overwritten and runs foreign code when played: a crash. `buffer` moved to slot 5 in v18 for it. An engine with no file (`bode`, `fmedit2`) fails to load and overwrites nothing, but don't count on it: the order rule covers a unit that has the file.

**Avoid these slots when another one is free.** They come last in zoon's allocation order, and `opz new` refuses one (or skips it when picking) for a name that sorts before the TE engine's (`sharedSlotProblem`).

**zoon counts them as TE's** when registered in their own slot: they don't block a unit (`unknownEngines`), and the install, slot and restore checks (`slotClash`) let a zoon engine share one of these slots only when its path sorts after the TE engine's. zoon never uses their names (`TE_ENGINE_NAMES`, `swirl` included). The recovery page's engine check lists them as teenage engineering's and never removes them. Registered in another slot, the name is taken as another tool's engine.

## zoon's range

Every proven slot not owned by teenage engineering, allocated top down in each class, the slots TE's unreleased engines share last. A part of it is the community's ([§ Community range](#community-range)): zoon's own engines (the private ones too) never take those. `opz new` takes the 5 KB class first, then 10 KB when it is full. `--size 10` or `--size 50` asks for a bigger window, `--slot N` for a specific free one.

| Class | Slots, in allocation order | Count |
|---|---|---|
| 5 KB | 87, 86, 85, 84, 81, 80, 76, 75, 74, 73, 72, 58 | 12 |
| 10 KB | 57, 56, 55, 54, 53, 52, 51, 50, 49, 48, 47, 46, 45, 44, 26, 25, 24, 23, 22, 21, 20, 19, 15, 14, 12, 11, 8, 17 | 28 |
| 50 KB | 7, 6, 5, 3, 2, 1 | 6 |

With the community's 188, that is 234 engine windows. Every slot is proven: TE's engines run in 0–89, and [`slot_probe`](../engines/test/slot_probe/README.md) booted and played in slots 90 and 255, its canaries intact through long sessions, heavy patterns and restarts, one of them over all of 91–254 (H-16, 2026-12-18 and 2026-12-19). Aim new engines at 5 KB or 10 KB, and keep 50 KB for engines that need big tables.

## Community range

The engines of [zoon-community](https://github.com/sinedied/zoon-community), allocated there (its own `memory-slots.md`, by `opz new --community` and `opz community move`), bottom up in each class, and plug ids 62500–62899 (`COMMUNITY_PLUG_IDS`). The split lets each repository allocate without seeing the other's work in progress: zoon never takes one of these, the community nothing else. Both are zoon's range on a unit (the app, the install and the engine check count them as zoon's). `COMMUNITY_SLOTS` in `slots.ts` holds the same list.

| Class | Slots, in allocation order | Count |
|---|---|---|
| 5 KB | 63, 64, 65, 67, 69, 71, 90–255 | 172 |
| 10 KB | 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43 | 16 |
| 50 KB | none | 0 |

## Sample plugs

Plug ids 62950–62999 (`SAMPLE_PLUG_IDS`) are never an engine's own: each is a plug zoon adds on an installed engine's file to give it a sample the user picked (`Opz.installEngineSamples`), its pack in `samplepacks/<file>.aif`. No memory slot: the plug runs its engine's. `opz new` skips them and the checks refuse them as an engine's id. 62999 is the test probe's ([`sample_probe`](../engines/test/sample_probe/README.md)).

## Allocations

One row per reserved zoon engine identity, added by `opz new` in the same change that adds the engine. Removing source that was never installed can release its repository allocation: move that source to `dev/engines/inactive/` and remove its row. Removing an engine that was ever installed on a unit does not free that unit's slot: mark the row `retired` instead. Status (`opz new` writes `scaffolded`, `opz release` `released`): `scaffolded` (active, not released yet: `in development` or `experimental` in the status table of [engines/README.md](../../engines/README.md#status)), `released` (in the catalog, and an installed engine keeps the plug id `opz new` gave it), `test` (a test engine in [dev/engines/test](../engines/test/README.md): the shared probe identity, never released), `retired`.

| Slot | Class | Engine | Plug id | Kind | Status |
|---|---|---|---|---|---|
| 26 | 10 KB | `supersaw` | 62900 | synth | retired: renamed `supasaw` (installed on a unit) |
| 58 | 5 KB | `host_probe` | 62901 | any | test: the identity every test engine shares ([dev/engines/test](../engines/test/README.md)) |
| 25 | 10 KB | `rebound` | 62902 | fx | released |
| 24 | 10 KB | `tonic` | 62903 | drum | scaffolded |
| 21 | 10 KB | `gater` | 62906 | fx | released |
| 20 | 10 KB | `supasaw` | 62907 | synth | released |
| 19 | 10 KB | `orbit` | 62908 | fx | released |
| 1 | 50 KB | `bonze` | 62910 | synth | released |
| 15 | 10 KB | `ph3` | 62911 | synth | released |
| 14 | 10 KB | `fuse` | 62912 | synth | released |
| 12 | 10 KB | `shon` | 62913 | synth | scaffolded |
| 11 | 10 KB | `space` | 62914 | fx | released |
| 5 | 50 KB | `buffer` | 62916 | fx | released (from v18) |
| 87 | 5 KB | `push` | 62904 | fx | released |
| 7 | 50 KB | `nioh` | 62905 | drum | released |
| 6 | 50 KB | `otoh` | 62909 | drum | released |
| 86 | 5 KB | `overdone` | 62915 | fx | released |
| 85 | 5 KB | `stripes` | 62917 | fx | released |
| 84 | 5 KB | `stage` | 62918 | fx | released |
| 81 | 5 KB | `vinyl` | 62919 | fx | released |
| 56 | 10 KB | `fume` | 62921 | drum | scaffolded |
| 57 | 10 KB | `nori` | 62920 | synth | scaffolded |
| 55 | 10 KB | `finalizer` | 62922 | fx | scaffolded |
| 54 | 10 KB | `helix` | 62923 | synth | scaffolded |
