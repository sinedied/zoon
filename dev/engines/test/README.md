# Test engines

Engines that exist to test the host, not to play: they are never released or added to the app's release catalog (which reads only [engines/](../../../engines/README.md)), and are built and checked with the same `opz` commands as any engine (`npm run opz -- check|sim|crashcheck|cycles dev/engines/test/<name>`; `opz check` with no argument includes them). The dev server (`npm run dev`) lists their builds as "test" so one can be installed from the device page, on a spare project.

| Folder | What it tests |
|---|---|
| [host_probe](host_probe/README.md) | the hardware A/B's test instrument ([dev/docs/open-questions.md § Hardware A/B checklist](../../docs/open-questions.md#hardware-ab-checklist-host-fidelity)) |
| [load_probe](load_probe/README.md) | an effect's CPU ceiling on the OP-Z: a load set by its keys (k × 50 cycles per sample) and memory traffic (P2) |
| [param_probe](param_probe/README.md) | the extra-parameter routes of [the opz-engine skill](../../../.agents/skills/opz-engine/references/extra-params.md) (a drum engine with plug flag `0x04`) |
| [rnd_probe](rnd_probe/README.md) | how the OP-Z rounds a tie in an engine's context (`ASTAT`'s `RND_MOD`, Q-Z19): it beeps the answer |

## One identity for every test engine

A plug can't be removed from an OP-Z: removing it leaves its definition and its memory slot in use, and every engine listed loads at boot. So every test engine uses **the probe identity** and replaces the last one installed instead of adding another:

| | |
|---|---|
| `name` (device path `engines/host_probe.engine`) | `host_probe` |
| `plug.name` (the installed plug name) | `host_probe` |
| Plug id | 62901 |
| Memory slot | 58 (5 KB: keep test engines small) |

- Don't run `opz new` for a test engine (it would allocate a new id and slot): copy a test engine's folder, keep the identity, change `kind`, `trackmask` and `flags` as the test needs.
- The OP-Z only re-imports a plug whose version increased: give the engine you install `engine_version` and `plug.version` **one more than the highest version given so far** (below), and update it here. Both stay below 128.
- Replacing an engine that is already loaded needs an OP-Z restart.

**Highest version given so far: 8** (`param_probe`; `rnd_probe` has 7, `load_probe` 5, `host_probe` 1). The next install needs 9.

The slot's row in [dev/sdk/memory-slots.md](../../sdk/memory-slots.md) is the shared test identity.
