---
name: opz-engine-community
description: >-
  Use when making, moving or publishing a community engine for zoon-community (sinedied/zoon-community, cloned into
  zoon's community/ and linked as engines/<name>): starting one with opz new --community, turning an engine made
  among zoon's into a community one (made in the wrong folder), or publishing one through the checklist (verify,
  icon, doc, README, hardware test, release, screenshots, pull request). Triggers: "community engine", "make an
  engine for the community", "publish / share / contribute my engine", "open a PR to zoon-community", "make <engine>
  a community engine", "move <engine> to community", "my engine is in the wrong folder", "slot taken by another
  contribution", `npm run community`, `opz community move|verify`. Do not use for zoon's own or private engines
  (opz-engine), the DSP, scenarios, CPU and crash work itself (opz-engine, which this skill sends you to), or the
  app's engines page code.
compatibility: >-
  Node 24+, gh 2.99+ logged in, zoon's Blackfin and WebAssembly toolchains (dev/toolchain/setup.sh, wasi-sdk.sh);
  scripts/shot.mjs uses the repo's Playwright and the dev server (npm run dev).
---

# OP-Z community engine

Community engines live in [sinedied/zoon-community](https://github.com/sinedied/zoon-community), cloned into zoon's git-ignored `community/` and linked as `engines/<name>`, so every `opz` command, the lab and the app work on them as on zoon's. They take their slots and plug ids from the community's part of the range (`dev/sdk/memory-slots.md` § Community range), their rows go in `community/engines/README.md` and `community/memory-slots.md`. **Commit in `community/`** (`git -C community`), never in zoon. The contributor-facing guide and the rules a contribution follows are `community/start.md`.

## Setup (once)

1. `ls community/.git` or clone: a contributor forks first (`gh repo fork sinedied/zoon-community --clone=false`), then `npm run community -- --repo https://github.com/<you>/zoon-community.git`. The maintainer: `npm run community`. Again later to pull and relink.
2. In `community/`, `upstream` must point at `sinedied/zoon-community` (`git -C community remote add upstream https://github.com/sinedied/zoon-community.git` on a fork). Work on a branch per engine: `git -C community switch -c <name>`.
3. CI's WebAssembly toolchain: `dev/toolchain/wasi-sdk.sh` (into `~/opt/wasi-sdk`). `make -s -C dev/sim wasm-cc` must print that wasi-sdk's `bin/clang`: Homebrew's LLVM builds a `dist/<name>.wasm` CI won't match.

## Create

`npm run opz -- new <name> --community --kind synth|drum|fx [--tape|--master] --author <github handle>`, then the **opz-engine** skill from its step 2 (DSP, scenarios, sim, check, crashcheck, cycles, the lab). Without `internal/`, `opz new` makes a community engine by default and says so.

## Move (made in the wrong place)

An engine that `opz new` put among zoon's (`engines/<name>` is a real folder, its row in `dev/sdk/memory-slots.md`): `npm run opz -- community move engines/<name> --author <handle>`. It moves the folder, takes the community's next slot and plug id, moves its rows and raises both versions. Then `opz check` and `opz build`. zoon's tables lose its rows: if its `opz new` was committed in zoon, ask the user before committing the removal. If it was installed on an OP-Z: reinstall it from the app, restart, then clear the old plug from its slots.

## Publish

Gates, in order. Don't skip one, don't reorder.

1. **Played on the user's own OP-Z.** Ask them (ask_user): installed from the app (`npm run dev`, a backup first, opz-engine step 7), after a restart, every preset played. No: stop and tell them how. Never claim it for them.
2. **Icon.** No `icon.svg`: the **opz-engine-docs** icon procedure with **ten** concepts on one board. The user picks one or names what to refine, and refinement repeats until they choose.
3. **Doc.** No `"doc"` in `plug.json`: the opz-engine-docs doc procedure, its `check.ts` clean.
4. **README and changelog.** The **opz-engine-cleanup** short card, plus a credit line "by [@<handle>](https://github.com/<handle>)" and the license and credit of any ported DSP. `CHANGELOG.md`: a line per `plug.version`.
5. **Release.** zoon first, as CI has it: `git fetch origin`, then `git status -sb`. Behind `origin/main`: `git pull`. Ahead (unpushed zoon commits, the maintainer's case): ask the user (ask_user) to push zoon's main, never push it unasked: CI verifies with the pushed main. Then `npm run opz -- release engines/<name>`, its CPU from `opz cycles` in its `community/engines/README.md` row, then `opz build` and `opz catalog engines/<name>`.
6. **Verify.** `npm run opz -- community verify engines/<name>`: every step ok. A warning on `zoon` or `wasm` means CI won't get the same result (zoon not CI's main, another WebAssembly toolchain): fix it (step 5's sync, setup step 3, then `opz catalog`), never explain it away. Explain the other warnings to the user (a tight CPU, loops to review). Fix and run it again until it passes: it is what CI runs.
7. **Screenshots.** The dev server on (`lsof -iTCP:5190 -sTCP:LISTEN`, else `npm run dev`), then `node .agents/skills/opz-engine-community/scripts/shot.mjs <name> --out <session folder>`. It writes `<name>-docs.png` and `<name>-docs-dark.png`.
8. **Pull request.** In `community/`: `git add engines/<name> engines/README.md memory-slots.md`, `git commit -m "feat: add <name>"`, `git push -u origin <branch>`. Write the body in the session folder: one or two sentences on the sound, the output of `npm run -s opz -- community verify engines/<name> --markdown`, `![<name>](./<name>-docs.png)` and `![<name>, dark](./<name>-docs-dark.png)`, then `.github/pull_request_template.md`'s checklist ticked. From the session folder: `gh pr create -R sinedied/zoon-community --head <you>:<branch> --title "feat: add <name>" --body-file body.md --attach ./<name>-docs.png --attach ./<name>-docs-dark.png`. If the attach is refused (no push access on zoon-community), `node .agents/skills/opz-engine-community/scripts/upload.mjs --repo <you>/zoon-community <both pngs>` and put its Markdown in the body instead. Read the body back (`gh pr view --json body`): both images are `user-attachments` URLs. Once CI has run, an automated review approves the pull request or requests changes: show its findings to the user, fix them and push, it reviews each new push again. A maintainer merges.

An update of a published engine: set `sdk_version` to the current number if `opz catalog engines/<name> --list` reports an old pin, raise both OP-Z versions (< 128), add its CHANGELOG line, retest and follow steps 5–8 again, `fix: <name> v<n>` or `feat: <name> v<n>`.

## Gotchas

- **zoon's tables never hold a community row**, and a community engine never takes one of zoon's slots or ids: `opz new --community` and `opz community move` handle both. Hand edits are what verify's identity step catches.
- **A slot is forever** once an OP-Z loaded the engine. The one exception: verify says another engine took the slot (two pull requests at once, after a rebase on `upstream/main`): `npm run opz -- community move engines/<name>` gives it the next free one, both versions raised.
- **Release SDK:** `opz release` sets `sdk_version` on first release. `opz community verify` uses that snapshot, normal builds use the latest SDK. Never advance a pin or regenerate `dist/` just because the SDK changed. The `.engine` must match byte for byte. A historical `.wasm` can differ because the player host changed ([release SDKs](../../../dev/sdk/README.md#release-sdks)). Never edit or copy a `.engine` or `.wasm` by hand.
- **CI isn't your checkout**: it verifies with zoon's pushed main (`vars.ZOON_REPO`) and wasi-sdk on Linux. A local pass with unpushed zoon commits, a zoon behind main or another WebAssembly toolchain isn't CI's: verify's `zoon` and `wasm` steps say which.
- **The code step** accepts the SDK's `opz_*.h`, `stdint.h`, `stddef.h`, `stdbool.h`, `limits.h` and the engine's own files, asm only inside `#if defined(__bfin__)` (the host simulator runs the rest on the tester's machine), and no other files in the folder (notes and tools stay out).
- **No CPU budget exceptions** for community engines: over budget fails verify.
- **Original work** or GPL-compatible ported code with its credit, no teenage engineering material, no port of closed-source software: ask the user where any borrowed DSP comes from.
