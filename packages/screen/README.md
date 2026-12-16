# zoon screen

The OP-Z's screen, away from it: a dev-only web app (not built or deployed) that follows an OP-Z live over USB or Bluetooth and shows what it plays as teenage engineering's OP-Z app does, every track's parameters named as its engine means them, zoon's engines included. It only reads ([dev/docs/protocol.md § The replica](../../dev/docs/protocol.md#the-replica-zoon)).

```bash
npm run screen   # http://localhost:5198
```

Connect over USB (Web MIDI with SysEx), Bluetooth (Web Bluetooth: press the OP-Z's Bluetooth button first) or try the demo (the fake OP-Z playing a script through every screen, zoon's released engines on some tracks). Close TE's OP-Z app and the zoon app first: the OP-Z serves one StateSync client. For the raw bytes while debugging, `npm run opz -- live` prints them.

## What it shows

TE's full-track overview, its layout measured from TE's app's Unity scene, in TE's grid language (hairline cells, uppercase legends, its "+" dial glyph) on zoon's black panel: every parameter of the active track at once, the page the dials are on framed and lit in the encoders' colours (green, blue, yellow, red), the others grey, the sequencer under them. zoon's engine and the knob being turned sit where TE has its touch pad. The screen changes as TE's app's does ([screen-state.ts](src/components/parts/screen-state.ts)):

| When | Screen |
|---|---|
| A track | Its overview: sound, envelope, LFO or arp, mix and track columns, the sequencer and scale line (track + shift frames the sequencer). FX1/FX2 as TE's FX panel. The tape and master with no sequencer, as in TE's app: the tape's tracks marked into it, master's one page and its chord clock |
| Master | The **chord clock**: the key of the tracks marked on master and the key and mode its notes move them to, computed as TE's app does ([host.md § The master chord](../../dev/docs/host.md#the-master-chord), `@zoon/core` `live/chord.ts`) |
| The module and motion tracks | TE's I/O panel: its four rows of dials, the module fitted (`$14`) and the LFO's wave. Shift held long on the module track: its inputs |
| The lights track | Its 16 units in the colours the OP-Z's lights engine gives them, zoon's port of it playing the synced pattern ([host.md § Lights track](../../dev/docs/host.md#lights-track), `live/lights.ts`) |
| The perform track, or shift held long on an instrument | The punch-in effects: the one played large, the two octaves of keys, from the perform track's MIDI notes (channel 13) |
| Shift and a step | The step's components: the 14 in TE's three groups, their settings, the last one set named |
| Tempo, project or mixer held | TE's tempo panel (its metronome), project panel (the song, the playing slot), mixer (the groups, nine faders and their mutes) |
| Mic mode | The FX the mic goes into and its level |
| The sampler | The slice, pitch, gain, the whole pack's picture and the sample's (`$15`–`$18`), direction, play mode, the input and its level, a recording's progress |

It **fills the screen with no scrolling**, from a phone in landscape (844 × 390, Safari's bars included) to a 1920 × 1080 desktop, and in portrait (a phone, an iPad) with its own arrangement once the view is about as tall as wide. The grid's columns follow the width and its rows the height, in TE's proportions. The cells' text, dials and frames scale with the tighter of the two (`--u`, in TE's canvas units). **Full screen** (the corner button or `F`) hides the bar and asks the browser for full screen where it can (not on an iPhone, where it only hides the bar): `F`, Esc or the corner button leave it.

## Layout

| Path | What |
|---|---|
| `src/state/live.ts` | The store: the link, the live session (`@zoon/core`'s `LiveSession` over `splitStateSync`), plugs.json read once live, zoon's engines, what changed when, the punch-in notes, the lights engine and the chord |
| `src/components/oz-screen.ts` | The shell: the bar, the link's state, the connect panel, full screen |
| `src/components/views/oz-faithful.ts` | The screen |
| `src/components/parts/` | What the device shows (`screen-state.ts`), the active track's overview (`overview.ts`), TE's drawings (`te-draw.ts`: the dial glyph, envelopes, LFO preview, the arpeggiator's run, the step components' glyphs), the grid's cells and tiles (`te-grid.ts`), the board per track and screen (`te-board.ts`), TE's other panels (`te-panels.ts`), the chord clock (`te-chord.ts`), a knob's names and zones and the engine's icon (`knobs.ts`) |
| `scripts/engines-plugin.ts` | `virtual:zoon-engines`: every engine folder's plug.json, presets and icon (the private ones too), built or not |
| `PRODUCT.md` | The product brief. The visual world is the app's ([DESIGN.md](../app/DESIGN.md)), always the black panel |

The names come from `@zoon/core/play/naming.ts`, the same as `npm run opz -- live`.
