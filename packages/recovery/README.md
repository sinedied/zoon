# zoon recovery

A page of the web app for when something goes wrong: a full dump of an OP-Z in update mode, saved as one .zip. Same stack and design language as the app (Vite + Lit + TS, [DESIGN.md](../app/DESIGN.md#recovery-page)). Built into the app's `dist/recovery/index.html`, so the Pages deploy serves it at `/recovery/`. Nothing links to it.

```bash
npm run recovery       # http://localhost:5194
npm run build          # the app, then this page into packages/app/dist/recovery/
```

It needs Chrome or Edge on a computer: Web Serial for the update-mode console, the folder picker for the OP-Z disk. Elsewhere the page says so and its buttons stay disabled.

## The dump

1. Update mode: the OP-Z switched on while holding SCREEN.
2. **The OP-Z disk** (the browser's folder picker): every file of the disk named OP-Z, macOS metadata left out. The disk's root or its `systeminfo/` folder may be picked, any other folder is refused.
3. **The console** (the browser's port chooser, USB 2367:000c): core's `fullDump` ([firmware/](../core/src/firmware/)): the statistics, the listing, every listed file (sizes checked, the OS files against the known builds, a file cut short read again after a pause, up to 5 tries, the last after 10 s), `os.crc32` and `os.ldr` read again and compared, the statistics again. The port is opened with Chrome's largest read buffer, 16 MiB (with the default 255 bytes, os.ldr came short every time). A port is refused before any frame when an OP-Z MIDI port is present (the OS's own log port in debug mode). Only ping, statistics, listing and read frames, through core's whitelist: the same as `opz firmware`.
4. **The zip** (`dump-zip.ts`), in one folder named like it (`opz-dump-2026-12-11-1423/`): `boot-disk/`, `stats-before.txt`, `listing.txt`, `files/` (the `/yaffs2/` tree), `reread/`, `stats-after.txt`, `log.txt` (every frame sent, what came back) and `dump.json` (the checks, every file's size, CRC-32 and SHA-256, the names skipped, where it stopped). A dump that stopped can be saved as it is, or **retry**: the same port again (no chooser, unless the OP-Z came back as a new device), the listing and every file read kept, the statistics read again (they count from power-on), then on from the file it stopped on.

## Layout

| Path | What |
|---|---|
| [src/run.ts](src/run.ts) | The dump's state and steps |
| [src/services/](src/services/) | The Web Serial link, the OP-Z disk, the OS-port check |
| [src/components/](src/components/) | `rec-app` (the navbar, later tools as tabs) and `rec-dump` (the page) |

## Tests

`npx vitest run --project recovery`. The dump itself is tested in core (`test/firmware/full-dump.test.ts`, on the fake console).
