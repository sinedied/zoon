# zoon screen

The OP-Z's screen, away from it: a dev-only web app (not built or deployed) that follows an OP-Z live over USB or Bluetooth and shows what it plays, every track's 18 parameters named as its engine means them, zoon's engines included. It only reads ([dev/docs/protocol.md § The replica](../../dev/docs/protocol.md#the-replica-zoon)).

```bash
npm run screen   # http://localhost:5198
```

Connect over USB (Web MIDI with SysEx), Bluetooth (Web Bluetooth: press the OP-Z's Bluetooth button first) or try the demo (the fake OP-Z playing a script, zoon's released engines on some tracks). Close TE's OP-Z app and the zoon app first: the OP-Z serves one StateSync client.

## Concepts

TE's app shows the active track's **every parameter at once**: the page the dials are on framed and lit in the encoders' colours (green, blue, yellow, red), the others grey, the sequencer under them. Two variations of that overview (`?concept=`), both in TE's grid language (hairline cells, uppercase legends, its "+" dial glyph) on zoon's black panel:

| Concept | What |
|---|---|
| `faithful` | TE's overview to the unit (its layout measured from the app's Unity scene): sound, envelope, LFO or arp, mix and track columns, the sequencer and its scale line. FX1/FX2 as TE's FX panel (timing, dry level, the sends into it from every track and the tape). The tape and master with every page at once, the tracks marked into the tape or transposed by master, master's mixer, a zoon engine's 24 keys. zoon's engine and the knob being turned where TE has its touch pad |
| `pages` | The OP-Z's model laid flat: every page a row, every encoder a column, each row's drawing beside it, the track settings, the knob being turned and the sequencer under them |
| `raw` | Every byte, named and raw, the device's state and the StateSync frames: what the concepts are checked against |

A held tempo, mixer or project button shows its screen in the grid, a held track lights the track settings, a held step shows its locks (a red dot) and its note.

Both **fill the screen with no scrolling**, from a phone in landscape (844 × 390, Safari's bars included) to a 1920 × 1080 desktop, and in portrait (a phone, an iPad) with their own arrangement once the view is about as tall as wide. The grid's columns follow the width and its rows the height, in TE's proportions. The cells' text, dials and frames scale with the tighter of the two (`--u`, in TE's canvas units). **Full screen** (the corner button or `F`) hides the bar and asks the browser for full screen where it can (not on an iPhone, where it only hides the bar): `F`, Esc or the corner button leave it. `raw` scrolls.

## Layout

| Path | What |
|---|---|
| `src/state/live.ts` | The store: the link, the live session (`@zoon/core`'s `LiveSession` over `splitStateSync`), plugs.json read once live, zoon's engines, what changed when |
| `src/components/oz-screen.ts` | The shell: the concepts as tabs, the link's state, the connect panel |
| `src/components/views/` | The concepts and the raw view |
| `src/components/parts/` | What the views share: what the device shows (`screen-state.ts`), the active track's overview (`overview.ts`), TE's drawings (`te-draw.ts`: the dial glyph, ADSR and SAHD envelopes, LFO preview, the arpeggiator's run), the grid's cells and tiles (`te-grid.ts`), TE's board layout (`te-board.ts`), a knob's names and zones and the engine's icon (`knobs.ts`) |
| `scripts/engines-plugin.ts` | `virtual:zoon-engines`: every engine folder's plug.json, presets and icon (the private ones too), built or not |
| `PRODUCT.md` | The product brief the concepts follow. The visual world is the app's ([DESIGN.md](../app/DESIGN.md)), always the black panel |

The names come from `@zoon/core/play/naming.ts`, the same as `npm run opz -- live`.
