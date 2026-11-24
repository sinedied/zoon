# Inactive engines

Engine source retained for possible later work, but not part of the active catalog, allocation table, workbench, or
default `opz check` run. This is a parking area, not a second catalog: move an engine here only while its active
allocation is safe to release (it has never been installed on an OP-Z).

To keep the source useful, retain its `plug.json`, scenarios, goldens, and build history. Its old `memoryslot` is only a
build hint and is not reserved: an active engine may reuse it. Before moving an engine back to `engines/`, choose a
currently free slot, update its manifest and README, and add matching rows to `dev/sdk/memory-slots.md` and
`engines/README.md`.

Explicit CLI commands can still target a parked folder:

```bash
npm run opz -- check dev/engines/inactive/<name>
```
