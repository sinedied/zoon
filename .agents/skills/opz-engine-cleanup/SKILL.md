---
name: opz-engine-cleanup
description: >-
  Use when reworking an existing zoon OP-Z engine's README.md and source comments to the short-card convention
  (engines/bonze is the model): cutting a long engine README down to icon, title, status badge, description and
  credit line; moving what only it holds (CPU figures, design notes, version history) to the engine's .c header,
  a CHANGELOG.md, the status table, the dev docs or a skill; removing .c comments that repeat plug.json or
  presets.json. Triggers: "rework/clean up the <engine> readme", "minimal readme for <engine>", "tidy <engine>'s
  comments", "do the same as bonze for <engine>", "changelog for <engine>". Do not use for a new engine, DSP,
  presets, builds or releases (opz-engine), the plug.json doc block, catalog summary or icon (opz-engine-docs), or
  the app's engines page code.
---

# OP-Z engine cleanup

Rework one engine's README.md and `.c` comments on `engines/bonze`'s model (its README.md, CHANGELOG.md and the
header of bonze.c). Docs and comments only: the engine must still build to the same bytes. One engine per run.
**When in doubt, ask the user** (ask_user); never guess what to keep.

## One place for each thing (copies drift)

| What | Where |
|---|---|
| Names (`parameter_names`, the `doc` block), flags, trackmask, slot, plug id, versions, a tweak's short meaning | `plug.json` |
| Presets | `presets.json` |
| Status, CPU headline | the engine's row of the status table in `engines/README.md` |
| Per OS parameter what the code does (in the code's own words), numbers, formulas, a few lines of "why this design", known deviations, the CPU breakdown ("measured on version N's code"), budget exceptions | the `.c` header |
| What a player hears changed, per `plug.version` | `CHANGELOG.md` |
| Why each version | git log |
| Device facts / reusable techniques | `dev/docs` / opz-engine `references/` (grep first: often already there) |
| Icon, title, status badge, description, credit line | `README.md` |

The README, top to bottom (the icon line only if `icon.svg` exists; never the icon or badge in or beside the title):

```md
<img src="icon.svg" width="80" alt="">

# <name>

![status: experimental](https://img.shields.io/badge/status-experimental-orange)

One or two sentences: what it is, on which tracks. The catalog's description.

The credit line, only in the user's words.
```

The badge mirrors the status row: `status-in%20development-lightgrey`, `status-experimental-orange`,
`status-released-brightgreen` (alt text `status: <status>`).

## Procedure

1. **Read** the README, the `.c` header and every comment that repeats it, `plug.json`, `presets.json`, the
   scenario headers (`tests/*.scn`), the engine's status row, `git log --oneline -- engines/<name>`, and what links
   into the README: `grep -rn "engines/<name>/README.md" --include=*.md --include=*.c --include=*.ts .`. Record
   `shasum -a 256 engines/<name>/build/<name>.engine` (run `npm run opz -- check engines/<name>` first if missing).
2. **Inventory** every README item in a table: the item, where it already lives (checked, not assumed), your
   proposal (keep, `.c` header, CHANGELOG, status row, dev docs, skill reference, `doc` via opz-engine-docs, drop).
   Check each against `plug.json` and the code: READMEs drift (bonze's knob names had). Add the `.c` comments that
   repeat `plug.json` or `presets.json`, or use stale names.
3. **Credits, references and licenses: always ask.** Quote each one verbatim, from the README and the `.c`
   ("after X", "inspired by", ports, papers, books, URLs, licence lines, "no X code"), and ask what to keep, where
   (README credit line, `.c` header, nowhere) and in what words. Never add, reword, move or drop one on your own.
4. **Ask** about every other doubtful item in the same ask_user form (your proposals as defaults); show the
   inventory with it. Edit only after the answers.
5. **Apply:**
   - `.c` header: knob rows by OS parameter (P1, P2, attack…) in the code's vocabulary, never by `plug.json`'s
     names; no flags, trackmask, versions, preset facts or tweak labels; the CPU paragraph; ≤ 120 columns. Elsewhere
     in the file touch only comments that repeat `plug.json`/`presets.json` or are stale.
   - `plug.json`: only tweak and table `description`s, cut to their meaning where they repeat the code's numbers.
   - `CHANGELOG.md`, only once the engine has played on an OP-Z (experimental or released): `# <name> changelog`,
     a one-line intro, then `- **N**: …` per `plug.version`, newest first, brief, what a player hears; internal-only
     builds folded in. Sources: the README's history and each version commit:
     `for c in $(git log --reverse --format=%h -- engines/<name>/plug.json); do echo "$c $(git show $c:engines/<name>/plug.json | node -pe 'JSON.parse(require("fs").readFileSync(0)).plug.version') $(git log -1 --format=%s $c)"; done`
   - The status row's CPU headline, if empty; shared knowledge where the user decided.
   - The README in the form above; fix the links found in step 1 (section anchors vanish).
   - User-facing facts the `doc` lacks (an own-track warning, a key map): propose them; write them with
     opz-engine-docs only if the user agrees.
6. **Validate:** `npm run opz -- check engines/<name>`: every golden matches and the `.engine` hash equals step 1's;
   no badge warning. The description still parses:
   `node -e "import('./packages/core/src/engine/readme.ts').then(m => console.log(m.readmeDescription(require('fs').readFileSync('engines/<name>/README.md', 'utf8'))))"`.
   Open the lab on the engine: `http://localhost:5192/?engine=<name>` (`npm run lab` if port 5192 doesn't answer).
7. **Commit** only these files (the user's own uncommitted edits to them included):
   `docs(engines): minimal <name> README, …`.

## Gotchas

- A comment moves the binary only through `__LINE__` or `__FILE__`: grep the engine for them; the hash check
  catches the rest. Tweak and table descriptions aren't compiled; their names, defaults, ranges and labels are.
- Nothing here changes the sound: never run `opz golden` or raise versions.
- The description must be a paragraph of text: blocks starting with `<`, `![`, `#`, `|` or `>` are skipped.
- CPU figures name the version they were measured on, not today's.
- `dev/docs/cpu.md` links effect READMEs from its tables: the link stays valid; a `#section` anchor doesn't.
