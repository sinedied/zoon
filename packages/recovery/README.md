# zoon recovery

A page of the web app for when something goes wrong: a full dump of an OP-Z in update mode, saved as one .zip. Same stack and design language as the app (Vite + Lit + TS, [DESIGN.md](../app/DESIGN.md#recovery-page)). Built into the app's `dist/recovery/index.html`, so the Pages deploy serves it at `/recovery/`. Nothing links to it.

```bash
npm run recovery       # http://localhost:5194
npm run build          # the app, then this page into packages/app/dist/recovery/
```

It needs Web Serial (Chrome or Edge) for the update-mode console. Elsewhere the page says so and its button stays disabled.

## The dump

1. Update mode: the OP-Z switched on while holding SCREEN.
2. **The console** (the browser's port chooser, USB 2367:000c): core's `fullDump` ([firmware/](../core/src/firmware/)): the bootloader's version texts and serial number (`0x02`, `0x35`, `0x07`: information only, no reply never stops the dump), the statistics, the listing, every listed file (sizes checked, the OS files against the known builds, a file cut short read again after a pause, up to 5 tries, the last after 10 s), `os.crc32` and `os.ldr` read again and compared, the statistics again. The port is opened with Chrome's largest read buffer, 16 MiB (with the default 255 bytes, os.ldr came short every time). While it reads, the page holds a screen wake lock (taken again when the tab shows): a computer nobody touches sleeps, and the browser slows a page it thinks is idle. A port is refused before any frame when an OP-Z MIDI port is present (the OS's own log port in debug mode). Only the read-only frames of core's whitelist: the same as `opz firmware`. The update-mode disk adds nothing: its `systeminfo/` logs and crash logs are `/yaffs2/tmp/`'s, its `how_to_upgrade.txt` is `user/readme/`'s, and its `version.txt` and `serial.txt` hold what `0x02`, `0x35` and `0x07` answer.
3. **The zip** (`dump-zip.ts`), in one folder named like it (`opz-dump-2026-12-11-1423/`): `version.txt`, `version-2.txt`, `serial.txt` (the bootloader's answers), `stats-before.txt`, `listing.txt`, `files/` (the `/yaffs2/` tree), `reread/`, `stats-after.txt`, `log.txt` (every frame sent, what came back) and `dump.json` (the checks, every file's size, CRC-32 and SHA-256, the names skipped, where it stopped). A dump that stopped can be saved as it is, or **retry**: the same port again (no chooser, unless the OP-Z came back as a new device), the listing and every file read kept, the statistics read again (they count from power-on), then on from the file it stopped on.

## Layout

| Path | What |
|---|---|
| [src/run.ts](src/run.ts) | The dump's state and steps |
| [src/services/](src/services/) | The Web Serial link, the OS-port check, the screen wake lock |
| [src/components/](src/components/) | `rec-app` (the navbar, later tools as tabs) and `rec-dump` (the page) |

## Tests

`npx vitest run --project recovery`. The dump itself is tested in core (`test/firmware/full-dump.test.ts`, on the fake console).
