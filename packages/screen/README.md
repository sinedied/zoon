# zoon screen

The OP-Z's screen, away from it: a dev-only web app (not built or deployed) that follows an OP-Z live over USB or Bluetooth and shows what it plays, every track's 18 parameters named as its engine means them, zoon's engines included. It only reads ([dev/docs/protocol.md § The replica](../../dev/docs/protocol.md#the-replica-zoon)).

```bash
npm run screen   # http://localhost:5198
```

Connect over USB (Web MIDI with SysEx), Bluetooth (Web Bluetooth: press the OP-Z's Bluetooth button first) or try the demo (the fake OP-Z playing a script, zoon's released engines on some tracks). Close TE's OP-Z app and the zoon app first: the OP-Z serves one StateSync client.

## Concepts

Four directions on one live state, to pick one before the full screens (`?concept=`):

| Concept | What |
|---|---|
| `faithful` | TE's app's model: one screen following the device, the page you're on as four dials with its drawing (envelope, LFO), a held tempo, mixer, project or track button showing its screen |
| `dashboard` | Every track at once, its pages side by side, the active track and page lit, values flashing where they move |
| `twin` | The drawn OP-Z as it is now (dials, page LEDs, step lights, track and shift), a small screen above it |
| `stage` | Across the room: the knob just turned, huge, in its encoder's colour |
| `raw` | Every byte, named and raw, the device's state and the StateSync frames: what the concepts are checked against |

## Layout

| Path | What |
|---|---|
| `src/state/live.ts` | The store: the link, the live session (`@zoon/core`'s `LiveSession` over `splitStateSync`), plugs.json read once live, zoon's engines, what changed when |
| `src/components/oz-screen.ts` | The shell: the concepts as tabs, the link's state, the connect panel |
| `src/components/views/` | The concepts and the raw view |
| `src/components/parts/` | What the views share: what the device shows (`screen-state.ts`), the drawings (`draw.ts`), knobs and held screens (`knobs.ts`) |
| `scripts/engines-plugin.ts` | `virtual:zoon-engines`: every engine folder's plug.json, presets and icon (the private ones too), built or not |
| `PRODUCT.md` | The product brief the concepts follow; the visual world is the app's ([DESIGN.md](../app/DESIGN.md)), always the black panel |

The names come from `@zoon/core/play/naming.ts`, the same as `npm run opz -- live`.
