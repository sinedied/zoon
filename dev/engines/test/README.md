# Test engines

Engines that exist to test the host, not to play: they are never released or added to the app's release catalog (which reads only [engines/](../../../engines/README.md)), and are built and checked with the same `opz` commands as any engine (`npm run opz -- check|sim|crashcheck|cycles dev/engines/test/<name>`, `opz check` with no argument includes them). The dev server (`npm run dev`) lists their builds as "test" so one can be installed from the device page, on a spare project.

| Folder | What it tests |
|---|---|
| [host_probe](host_probe/README.md) | the hardware A/B's test instrument ([dev/docs/open-questions.md § Hardware A/B checklist](../../docs/open-questions.md#hardware-ab-checklist-host-fidelity)) |
| [param_probe](param_probe/README.md) | the extra-parameter routes of [the opz-engine skill](../../../.agents/skills/opz-engine/references/extra-params.md) (a drum engine with plug flag `0x04`) |
| [load_meter](load_meter/README.md) | how much of each block is spent when master runs, and a pattern's headroom (a master effect) |
| [slot_probe](slot_probe/README.md) | whether the unproven memory slots (91–255) run an engine and stay clean (H-16): in slot 255, a canary over its window and one over 91–254. It proved slot 90 [2026-12-19] |

## One identity for every test engine

An engine can't be removed from an OP-Z: removing its plug leaves its definition and its memory slot in use, and every engine listed loads at boot ([KB-5](../../docs/known-bugs.md#kb-5-removing-a-plug-never-frees-its-engines-memory-slot)). So every test engine uses **the probe identity** and replaces the last one installed instead of adding another:

| | |
|---|---|
| `name` (device path `engines/host_probe.engine`) | `host_probe` |
| `plug.name` (the installed plug name) | `host_probe` |
| Plug id | 62901 |
| Memory slot | 58 (5 KB: keep test engines small). `slot_probe` moves it to an unproven slot for H-16, then back |

- Don't run `opz new` for a test engine (it would allocate a new id and slot): copy a test engine's folder, keep the identity, change `kind`, `trackmask` and `flags` as the test needs.
- The OP-Z only re-imports a plug whose version increased: give the engine you install `engine_version` and `plug.version` **one more than the highest version given so far** (below), and update it here. Both stay below 128.
- Replacing an engine that is already loaded needs an OP-Z restart, before playing it: until then the old code runs, and a test engine of another kind hangs the OP-Z ([KB-4](../../docs/known-bugs.md#kb-4-a-replaced-engine-runs-its-old-code-until-a-restart)).
- Only the probe identity may take an unproven slot (91–255), to test one (`isProbeIdentity` in `packages/core`: `opz check`, `opz build`, the dev app's install). Moving it there and back is `buffer` v18's move ([memory-slots.md](../../sdk/memory-slots.md#windows)): the same path, both versions raised, a restart.

**Highest version given so far: 13** (`slot_probe` in slot 255 with the range canary, 12 back in slot 58, 11 in slot 90, `load_meter` has 10, `param_probe` 8, `host_probe` 1, the removed `rnd_probe` and `load_probe` had 7 and 5). The next install needs 14.

The slot's row in [dev/sdk/memory-slots.md](../../sdk/memory-slots.md) is the shared test identity.
