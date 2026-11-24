---
name: zoon
description: Field instrument for the OP-Z — the device's own grid, keys and dial colours as the interface.
colors:
  aluminium: "#e6e7e8"
  paper: "#f4f4f3"
  aluminium-deep: "#dcdddf"
  ink: "#111214"
  ink-2: "#44474c"
  ink-3: "#5f6268"
  rule: "#c3c5c8"
  key-off: "#cfd1d3"
  panel-black: "#0b0c0d"
  panel-surface: "#151618"
  dial-green: "#19b06a"
  dial-blue: "#3b7cf0"
  dial-yellow: "#f6c700"
  dial-red: "#e8392c"
  led-white: "#ffffff"
  led-green: "#19b06a"
  led-purple: "#8f5ce0"
  led-orange: "#ff8a1f"
typography:
  heading-xl:
    fontFamily: "Archivo, system-ui, sans-serif"
    fontSize: "2.125rem"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.015em"
  heading:
    fontFamily: "Archivo, system-ui, sans-serif"
    fontSize: "1.1875rem"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.015em"
  body:
    fontFamily: "Archivo, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "Archivo, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    letterSpacing: "0.04em"
  data:
    fontFamily: "ui-monospace, SF Mono, Roboto Mono, Menlo, monospace"
    fontSize: "0.8125rem"
rounded:
  key: "6px"
  pad: "8px"
  panel: "10px"
  sheet: "14px"
  round: "999px"
spacing:
  s1: "4px"
  s2: "8px"
  s3: "12px"
  s4: "16px"
  s5: "24px"
  s6: "32px"
  s7: "48px"
  s8: "64px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.key}"
    height: "44px"
    padding: "0 16px"
  button-outline:
    textColor: "{colors.ink}"
    rounded: "{rounded.key}"
    height: "44px"
    padding: "0 16px"
  button-danger:
    textColor: "{colors.dial-red}"
    rounded: "{rounded.key}"
    height: "44px"
  backup-key:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.round}"
    size: "136px"
  slot-key:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.pad}"
    height: "92px"
  slot-key-zoon:
    backgroundColor: "{colors.dial-green}"
    textColor: "{colors.ink}"
  slot-key-user-sample:
    backgroundColor: "{colors.dial-blue}"
    textColor: "#ffffff"
  chip:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.round}"
    height: "36px"
---

# Design System: zoon

## Overview

zoon is a field instrument for the OP-Z. It borrows teenage engineering's print language and the OP-Z hardware:
aluminium paper with black ink in light mode, a black panel with white ink in dark mode (following the system), 1px
hairlines, condensed lowercase legends, tabular numerals, and round and rounded-square keys. The device's own grid
(tracks × ten black keys) is the interface wherever sounds are shown. It refuses the cloud-dashboard look: no
gradient fields, no hero metrics, no stacks of identical cards. Mode: operate. Every screen serves one task on a
phone held next to the device.

## Colors

The palette is neutrals plus the OP-Z's four dial colours, and each dial colour carries exactly one meaning.

### Neutral
- **aluminium** (`--bg`) the page; **paper** (`--surface`) panels and sheets; **aluminium-deep** (`--surface-2`)
  hover and pressed fills; **rule** hairlines; **key-off** unlit step lights and TE slots.
- **ink / ink-2 / ink-3** text at three strengths; ink-3 is the floor for labels (≥ 4.5:1 on aluminium).
- Dark mode swaps to **panel-black** / **panel-surface** with white ink; keys invert (white keys on black).

### Named Rules
- **The Dial Rule:** green = kept / safe / zoon engine; blue = yours (your samples) / selected; yellow = will
  change; red = destructive or error. Never use a dial colour for decoration, and never without a word or label
  beside it.
- **The Knob Exception:** on the engines page a dial glyph wears its knob's colour on the OP-Z (green, blue, yellow,
  red: its place on its page), always beside the knob's name. That is the device's own legend, not a status.
- **The Page LED Exception:** on the engines page each group of knobs wears the LED colour its page lights on the
  OP-Z (`--led-white` sound, `--led-green` envelope, `--led-purple` lfo, `--led-orange` mix; `--key-off` for the
  knobs with no dial), always beside the page's name. Physical light: the same in both modes.
- **The Change Ring Rule:** anything a write would change wears a yellow ring or dot until applied or reset.

## Typography

One family: **Archivo** (variable, width axis), embedded as a single woff2 subset. Structure comes from width and
weight, not a second face. **ui-monospace** only for data (hashes, file paths, the activity log).

### Hierarchy
- Page titles: 87.5% width, 700, 2.125rem (`h1`), lowercase words ("backups", "sounds").
- Section headings: 87.5% width, 700, 1.1875–1.4375rem.
- Body: 100% width, 400, 1rem, measure ≤ 68ch.
- Labels (the printed legend): 75% width, 600, 0.75rem, lowercase, +0.04em, ink-3.
- Numbers are tabular everywhere.

## Layout

- Mobile first: sticky top bar (wordmark, connection chip), content, sticky bottom tab bar (backups, sounds, engines,
  device, about). At ≥ 900px the tab bar becomes a 208px left rail holding the wordmark and the chip; content max
  1120px.
- Backups home: device panel and ruled library list; side by side (panel sticky) at ≥ 900px.
- Slot keys: 5 × 2 on phones, 10 × 1 at ≥ 900px. Track tabs scroll horizontally, grouped drums / synths / effects.
- Spacing on a 4px grid (`--s1`…`--s8`); more space above a heading than below it.
- Touch targets ≥ 44px; safe-area insets respected top and bottom.

## Elevation & Depth

Flat by default: hairlines and fills separate things. Depth only where something is physical or modal: the round
back-up key (soft drop shadow plus a 6px halo ring), slot keys (a 2px bottom lip that collapses on press), sheets
(upward shadow), toasts.

## Shapes

- Rounded squares for keys and buttons (6px buttons, 8px slot keys), 10px panels, 14px sheets.
- Full circles for the primary key, chips and dots.
- Step lights: 10px bars, 2px radius, a row per job.

## Components

### Wordmark and icons
The logo spells **zoon**: light geometric monoline lowercase "z" and "n" around two OP-Z encoder dials as the "oo", each a
ring, a coloured bar across its full width and a coloured hub with a LEGO-axle "+" socket (yellow tilted 10°, red
almost upright). In the app (`oz-logo`, top bar and rail) letters, rings and the "+" follow the ink; in dark mode the
"+" is cut out of the hubs. The favicon is the yellow dial alone, light and dark in one SVG; the app icon is the same
dial with a white ring on panel-black, full bleed, inside the maskable safe zone. The two dial colours are identity
here, the one exception to the Dial Rule. Sources are in `docs/brand/`; `node packages/app/scripts/make-icons.ts` renders the
PNG icons.

### Buttons
Lowercase, 87.5% width, 600. Primary = ink fill; outline = 1px ink border; quiet = no border; danger = red text and
border, red fill when it is the confirming action. Disabled at 40% opacity. Active nudges 1px down.

### The back-up key (signature)
A 136px black circle with a 6px halo, label inside ("back up", "connect", "backing up"). It is the one-tap action
of the app and the only element at that scale.

### Step lights (signature)
Progress as the OP-Z shows it: one light per file or stage (slots, plugs, projects 1–10, engines…). Off = key-off,
active = blinking yellow, done = green, error = red, skipped = outlined. The phase sentence underneath says what is
happening in plain words; screen readers get the phase and count.

### Slot keys (signature)
Black keys numbered 1–10 with the sound's name. Your samples are blue with a lock and can't be picked; zoon
engines are green; a pending change gets the yellow ring and shows the old name struck through.

### Slot grid
The read-only overview of a backup: one ruled row per track with ten small keys; tap a row to list the names.

### Engine spec (engines page)
Each released engine as teenage engineering's OP-Z guide prints its own (reference § 24.1), in sections synths,
drums, fx, tape fx, master fx: a hairline ink-ruled spec (an ink name bar, the type line, the engine's icon, the green and blue
dials over P1's and P2's names), sticky beside its details at ≥ 640px: the summary, the knobs grouped by the page
they sit on in device order (sound, envelope, lfo, mix, then those with no dial), each page its LED dot by its name
and a 4px rail of that light down its knobs, then the key map. A knob is one compact ruled row: its 20px dial glyph,
the engine's name for it over its OP-Z name (when they differ), one line, and when its travel is split, a strip of
surface chips as wide as their share of 0–255, each a zone's name and range (names that don't fit end in an ellipsis;
every range drops under its name once one chip can't hold both; on a page narrower than 400px the strip runs under
the name too). An index of icons sits on top;
`#/engines/<name>` scrolls to one. Icons are one-colour SVGs drawn as a mask in the ink, abstract patterns of the
sound (never TE's art).

### Dial glyph and key map
The dial glyph is the logo's dial (ink ring, coloured bar and hub, "+" socket), always flat, at 20–44px; an empty dashed ring is
a knob with no dial on that track. The key map is the OP-Z's 24 keys in its two rows, black keys a half step up
between the white ones, each key's job printed on it vertically. Its keys keep their physical colours (paper white,
black) in both modes.

### Sheets
`<dialog>` sheets slide up from the bottom on phones and centre on wide screens. Used only where focus must be held:
connecting, picking a sound, confirming a write. Non-dismissible while a write runs.

### Navigation
Bottom tab bar with 24px line glyphs and condensed labels; the current tab gets a 2px ink bar. The rail keeps the
same items with a framed current item.

## Do's and Don'ts

### Do:
- Show every device write as before → after, and say a safety backup was made first.
- Say what this browser can't do in one plain sentence, next to the action it affects.
- Keep labels in the OP-Z's own words: track, slot, plug, engine, project, pattern.

### Don't:
- Don't add colour that isn't a dial meaning, gradients, or glass.
- Don't put kickers or section numbers above headings (numbers appear only where the sequence matters: wizard steps).
- Don't use monospace for anything but data.
- Don't open a sheet for anything that doesn't need held focus.
