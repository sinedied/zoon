# Inactive engines

Engine source retained for possible later work, but not part of the active catalog, allocation table, lab, or default `opz check` run. This is a parking area, not a second catalog: move an engine here only while its active allocation is safe to release (it has never been installed on an OP-Z).

To keep the source useful, retain its `plug.json`, scenarios, goldens, and build history. Its old `memoryslot` and plug id are only build hints, not reserved: an active engine may reuse them (today `grit`'s plug id 62909 is `otoh`'s and `thump`'s 62904 is `push`'s, and `grains`, `stryk` and `whirl` share 62920, the next id `opz new` hands out). Before moving an engine back to `engines/`, give it a free plug id and slot (`npm run opz -- new <name> --kind <kind> --dry-run` prints the next free pair), update its manifest and README, and add matching rows to `dev/sdk/memory-slots.md` and `engines/README.md`.

Explicit CLI commands can still target a parked folder:

```bash
npm run opz -- check dev/engines/inactive/<name>
```
