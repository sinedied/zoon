# Doc format

The app's **engines** tab documents the released engines the way teenage engineering's OP-Z guide documents its own (guide § 24.1 synth engines): grouped as synths, drums, fx, tape fx and master fx, each group in the status table's order (`engines/README.md`), each engine with its icon, a type line, P1 (green) and P2 (blue), the knobs that do something else than on TE's engines, a key map and notes. It reads plug.json's `doc` (`EngineDoc` in `packages/core/src/engine/manifest.ts`, checked by `validateManifest`). What to write in it: SKILL.md § Doc.

```jsonc
"doc": {
  "type": "seven-saw supersaw",
  "p1": { "text": "…", "zones": [{ "to": 128, "name": "detune" }, { "to": 255, "name": "drive" }] },
  "p2": { "text": "…" },                                    // false: unused
  "knobs": { "pan": { "name": "width", "text": "…" } },     // keyed by DOC_KNOBS
  "keys": { "name": "gate", "text": "…", "names": "keys" }, // false: none
  "notes": [{ "title": "p1 and p2 by effect", "text": "…", "keys": true, "columns": ["p1", "p2"], "rows": [["…", "…"]] }]
}
```

- **Knobs** (`p1`, `p2`, each of `knobs`): a row each, its dial, `name` and one-line `text`. P1 and P2 are named by `plug.parameter_names`, the other knobs by the OP-Z unless `name` is set. `p1` or `p2` `false`: a knob the engine doesn't use (push's P2, the OS's master drive), drawn as an empty dial, with no row.
- **zones** (optional, any knob, 2–8): split the knob's 0–255 travel where it changes job, each up to its `to` (from the previous one's `to` + 1), down to a single value; the last ends at 255. Note style's modes (play mode) are drawn by the app, each with its dial LED's colour.
- **keys**: a row like a knob's (a key cap, `name`, `text`) over the 24 keys drawn as on the OP-Z (F to E twice, the black keys numbered 1 to 0), each with its name: the rows of the table `names` names, else of the table with `"follow": "key"`, or `names` itself as 24 names when no table drives the keys (rebound's delay times). `false`: no key map; an engine whose table follows the key needs one or the other.
- **notes** (optional, 1–8): pages under the key map, each folded under its `title` (by an unlit LED, a caret) until pressed, holding a paragraph (`text`), a table (`columns`, then `rows` of one string per column, `""` for none) or both. A column header that names a knob (`p1`, `p2`, `level`…) shows its dial. `"keys": true`: the 24 rows are the keys, F to E twice, each starting with its key's name from the key map (buffer: each effect's P1 and P2).
- **try it**, on each entry's name bar: an OP-Z docks under the page and plays the engine's `dist/<name>.wasm` (a synth on the lead, a drum on the kick, an effect on its track with supasaw's lead or a built-in loop playing into it). A tape effect's 16 steps start as plug.json's `"pattern"`, empty without one.
- The dev server (`npm run dev`) also shows unreleased engines that have a doc, with their status, at `#/engines/<name>`, and plays every engine from its current source.
