---
name: opz-engine-docs
description: >-
  Use when writing or revising the engines-page entry of an OP-Z engine in the zoon repo: its plug.json "doc" block
  (type line, P1/P2, knob, key map and notes texts), its catalog "summary", or its icon.svg (icon concepts, refining
  chosen variants, comparing with the other engine icons). Triggers: "add the <engine> doc", "engine doc", "type
  line", "catalog summary", "new icon for <engine>", "icon concepts", "refine these icons", "compare with the other
  icons". Do not use for an engine's DSP, presets, scenarios, build, CPU or release steps (opz-engine), its README or
  source comments (opz-engine-cleanup), the engines page's app code (packages/app), or the zoon logo and app icons
  (docs/icons).
compatibility: >-
  Node 24+; scripts/board.mjs and scripts/shapes.mjs use the repo's Playwright and pathkit-wasm (npm install).
---

# OP-Z engine doc and icon

The engines page shows each engine as TE's guide shows its own: an icon, a type line, P1, P2, the knobs that differ and a key map. The format is in [references/doc-format.md](references/doc-format.md). The user wants it terse: every draft that explained more came back cut.

## Doc

1. Learn what each control does from `plug.json` and the engine's `.c` header and code, then read [references/doc-format.md](references/doc-format.md) (the fields and how the page draws them) and [references/doc-examples.md](references/doc-examples.md) (the user's cuts and the accepted docs).
2. Draft the minimum, then cut it by the rules below.
3. `node .agents/skills/opz-engine-docs/scripts/check.ts <name>`: no errors. Fix every warning, unless the flagged detail is the one thing that would surprise a player.
4. Preview at `http://localhost:5190/#/engines/<name>` (`npm run dev` unless port 5190 already answers); the app reads `plug.json` and `icon.svg` live. Notes stay folded until their title is clicked.
5. Commit `docs(engines): add <name> doc`.

Rules:

- **summary**: one evocative line, no leading article, not a feature list ("Singing monk transcending time and space."). At most one well-known lineage, only here ("JP-8000-style supersaw…").
- **type**: two to four lowercase words with character, not a category: "astral formants", "elastic void reverb".
- **Texts**: a noun phrase or one short sentence, two at most (a key map: one sentence per octave page it names, plus one): "Filter envelope depth.", "Voice release time."
- **Never** units or ranges (Hz, ms, cents, octaves), brands or models, how it's built, or trivia ("A change glides.", "Replaces the track filter."). A knob value (0, 128, 255) only where something happens there.
- **Knobs**: only those that work differently from the OS's; a knob that does what TE's does gets no row.
- **Names**, of knobs and zones: plain words ("release", not "linger"; "infinite", not "runaway").
- **Zones** say where a knob is off or changes job, so the text needn't: `{ "to": 128, "name": "off" }`; "+ x" for something added on top.
- **Detail** only what would surprise a player (rebound's P1 at 254 and 255).
- **Notes** only for what no row can hold; prefer none, never a table of every key or sound, unless P1 and P2 mean something else on each key: then one table of plain words ("time", "feedback"), no ranges (buffer).
- **Unused**: `"p2": false`, `"keys": false`.

## Icon

1. **Concepts**: six to ten numbered ideas on one board. An abstract or metaphorical picture of the sound or the name, like the shipped ones (bonze: a monk's head; fuse: a glass fuse; orbit: a ringed planet; nioh: a drum machine's knobs). For hardware, work from reference photos (ask the user), not memory. Draw them with [scripts/shapes.mjs](scripts/shapes.mjs) from a generator script in the session folder, then show `node .agents/skills/opz-engine-docs/scripts/board.mjs --out concepts.png a.svg b.svg …`.
2. **Refine exactly what the user names.** List the next round back first: kept variants unchanged, none dropped.
3. **Compare** the finalists with the shipped icons of the same kind (`board.mjs --engine <name> --out cmp.png a.svg …`), then recommend one.
4. **Ship** it as `engines/<name>/icon.svg`, run `check.ts <name>`, preview, commit `docs(engines): add <name> icon`. A released engine's new icon also changes the README's engines art: run `node packages/app/scripts/make-engines-art.ts` and commit `docs/images/engines*.svg` with it (a test fails when they're stale).

Rules: `viewBox="0 0 120 120"`, `<title>` the engine's name, full ink plus at most two greys (`fill-opacity` 0.72 and 0.4), no text, at most 16 KB. It must read at 32 px on the board: whatever blurs there goes. Keep line widths when resizing a shape (redraw it, don't scale it).

## Gotchas

- The app draws the icon as a one-colour mask: colours are ignored and overlapping greys add up into darker seams. Cut the shades apart with `stack()`. Never an inner `<mask>` (Safari pixelates it).
- Concepts, boards and generator scripts stay in the session folder; only `icon.svg` goes into the repo.
- Changing a variant the user kept, or dropping one they didn't mention, is the mistake that costs the most rounds.
