# zoon recovery

A page of the web app for when something goes wrong: a full dump of an OP-Z in update mode, saved as one .zip, and the engines tab (`#engines`, local only for now), which finds the engines that are neither teenage engineering's nor zoon's and removes them as a last resort. Same stack and design language as the app (Vite + Lit + TS, [DESIGN.md](../app/DESIGN.md#recovery-page)). Built into the app's `dist/recovery/index.html`, so the Pages deploy serves it at `/recovery/`, linked from nowhere.

```bash
npm run recovery       # http://localhost:5194
npm run build          # the app, then this page into packages/app/dist/recovery/
```

It needs Web Serial (Chrome or Edge) for the update-mode console. Elsewhere the page says so and its button stays disabled.

## The dump

1. Update mode: the OP-Z switched on while holding SCREEN.
2. **The console** (the browser's port chooser, USB 2367:000c): core's `fullDump` ([firmware/](../core/src/firmware/)): the bootloader's version texts and serial number (`0x02`, `0x35`, `0x07`: information only, no reply never stops the dump), the statistics, the listing, every listed file (sizes checked, the OS files against the known builds, a file cut short read again after a pause, up to 5 tries, the last after 10 s), `os.crc32` and `os.ldr` read again and compared, the statistics again. The port is opened with Chrome's largest read buffer, 16 MiB (with the default 255 bytes, os.ldr came short every time). While it reads, the page holds a screen wake lock (taken again when the tab shows): a computer nobody touches sleeps, and the browser slows a page it thinks is idle. A port is refused before any frame when an OP-Z MIDI port is present (the OS's own log port in debug mode). Only the read-only frames of core's whitelist: the same as `opz firmware`. The update-mode disk adds nothing: its `systeminfo/` logs and crash logs are `/yaffs2/tmp/`'s, its `how_to_upgrade.txt` is `user/readme/`'s, and its `version.txt` and `serial.txt` hold what `0x02`, `0x35` and `0x07` answer.
3. **The zip** (`dump-zip.ts`), in one folder named like it (`opz-dump-2026-12-11-1423/`): `version.txt`, `version-2.txt`, `serial.txt` (the bootloader's answers), `stats-before.txt`, `listing.txt`, `files/` (the `/yaffs2/` tree), `reread/`, `stats-after.txt`, `log.txt` (every frame sent, what came back) and `dump.json` (the checks, every file's size, CRC-32 and SHA-256, the names skipped, where it stopped). A dump that stopped can be saved as it is, or **retry**: the same port again (no chooser, unless the OP-Z came back as a new device), the listing and every file read kept, the statistics read again (they count from power-on), then on from the file it stopped on.

## The engines tab

Local only for now: `ENGINES_TOOL` in [src/components/rec-app.ts](src/components/rec-app.ts) (`__APP_DEV__`) shows it on the dev server and in local builds. The published page, built in CI, has no engines tab, and `#engines` opens the full dump.

Core's engine check and cleanup ([firmware.md § engine cleanup](../../dev/docs/firmware.md#the-engine-check-and-cleanup)), the same as `opz firmware check | stage | clean`:

1. **check** (update mode, Web Serial, read-only): `engineCheck` reads the versions, the OS, the listing, both `plugs.json`, the slot maps and every engine file, and lists each engine (unofficial, zoon's, official with another build or unreleased). When `system/content/` holds none, a factory reset (after a backup) is the safer fix. "save check .zip" keeps every file read, the report and the plan.
2. **stage** (normal mode, Web MIDI with SysEx): `stageCleanup` puts the plan's two edited `plugs.json` on the OP-Z as `settings/zoon-clean-*.json`.
3. **clean** (update mode again): `engineClean` checks the unit, the OS, the staged files and every file to delete against the plan, renames the staged files into place, deletes the unofficial engine files, and the page offers every file it changed as a .zip. It runs before H-U2 (the CLI's `clean` waits for it or `--experimental`): it is the recovery for units that need it now.

The plan is kept in this browser (`localStorage`) between the steps, since the OP-Z restarts between them. zoon's engine names come from `engines/` and `dev/engines/` at build time (`__ZOON_ENGINES__`).

## Layout

| Path | What |
|---|---|
| [src/run.ts](src/run.ts) | The dump's state and steps |
| [src/engines.ts](src/engines.ts) | The engines tab's state and steps (check, stage, clean), the plan kept between them |
| [src/services/](src/services/) | The Web Serial link, the OS-port check, the screen wake lock |
| [src/components/](src/components/) | `rec-app` (the navbar, the tools as tabs), `rec-dump` and `rec-engines` (the tools), `rec-styles` (what they share) |

## Tests

`npx vitest run --project recovery`. The dump, the engine check and the cleanup are tested in core (`test/firmware/full-dump.test.ts`, `test/firmware/clean.test.ts`, on the fake console).
