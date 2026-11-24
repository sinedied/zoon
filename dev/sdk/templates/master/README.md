# my_engine

<!-- Made from zoon's master template by `opz new --master`. This page is the engine's one-page manual: the app shows
its first paragraph in the catalog. Rewrite it as the engine becomes yours; keep the table's rows up to date. -->

A stereo widener for the master track: P1 widens the whole mix, from untouched at 0 to its sides doubled at 255.

| | |
|---|---|
| Kind | master effect (`"master": true`, `trackmask` 2048 = 0x800), flags 0. Experimental: master effects run on an OP-Z (`push`, 2026-11-24) |
| Slot | @SLOT@ (@SLOT_CLASS@) |
| Plug id | @PLUG_ID@ |
| P1 **width** | 0 = the mix as it is, bit for bit (as TE's chorus at 0); 255 = the side signal doubled |
| P2 **drive** | the OP-Z's own master drive, after the engine: the engine never reads it |
| Filter, resonance | the OP-Z's own master filter, after the engine |
| Memory | none (`memRequest` 0; master's pool is 16 KB) |
| CPU | `opz cycles`: keep it under TE's chorus, ~116 cycles per sample, which every project runs on master today |

Preset ([presets.json](presets.json)): `default`, P1 0 and the master bytes most projects hold (drive 0, filter
open, the OS compressor's bytes 14 and 15 at 182 and 232), so choosing the plug changes nothing until P1 turns.
Master applies only slot 0, index 0, when the plug is chosen; its other bytes are the OS's master settings.

Tests ([tests/](tests/)): `basic` (a stereo saw, width swept up and back down), `bypass` (P1 0: the mix passes bit for
bit, P2 moving).

## How it works

- On master `renderFX` gets `out` = NULL: it reads and writes `in`, the main mix, in place. There is no wet/dry: what
  it leaves in `in` is the mix.
- P1 0 returns before touching the mix, so choosing the plug changes nothing until P1 turns; the side gain ramps
  across each block from where the last one ended.
