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
  on-yellow: "#111214"
  grey-fill: "#a4a7ab"
  on-grey: "#111214"
  led-white: "#ffffff"
  led-green: "#19b06a"
  led-purple: "#e05ae6"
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
  switch:
    backgroundColor: "{colors.key-off}"
    textColor: "{colors.ink}"
    rounded: "{rounded.round}"
    height: "22px"
  dock:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sheet}"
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

zoon is a field instrument for the OP-Z. It borrows teenage engineering's print language and the OP-Z hardware: aluminium paper with black ink in light mode, a black panel with white ink in dark mode (following the system), 1px hairlines, condensed lowercase legends, tabular numerals, and round and rounded-square keys. The device's own grid (tracks × ten black keys) is the interface wherever plugs are shown. It refuses the cloud-dashboard look: no gradient fields, no hero metrics, no stacks of identical cards. Mode: operate. Every screen serves one task on a phone held next to the device.

## Colors

The palette is neutrals plus the OP-Z's four dial colours, and each dial colour carries exactly one meaning.

### Neutral
- **aluminium** (`--bg`) the page; **paper** (`--surface`) panels and sheets; **aluminium-deep** (`--surface-2`) hover and pressed fills; **rule** hairlines; **key-off** unlit step lights and TE slots.
- **ink / ink-2 / ink-3** text at three strengths; ink-3 is the floor for labels (≥ 4.5:1 on aluminium).
- Dark mode swaps to **panel-black** / **panel-surface** with white ink; keys invert (white keys on black).

### Named Rules
- **The Dial Rule:** green = kept / safe; blue = selected / info; yellow = will change; red = destructive or error. Never use a dial colour for decoration, and never without a word or label beside it. Where a plug comes from (a zoon engine, your own sample) is said in words, not colour.
- **The Knob Exception:** on the engines page (and the samples page's knobs and waveform markers) a dial glyph wears its knob's colour on the OP-Z (green, blue, yellow, red: its place on its page), always beside the knob's name. That is the device's own legend, not a status.
- **The Page LED Exception:** on the engines page each group of knobs wears the LED colour its page lights on the OP-Z (`--led-white` sound, `--led-green` envelope, `--led-purple` lfo, `--led-orange` mix; `--key-off` for the hold-track page and the knobs with no dial), always beside the page's name. Physical light: the same in both modes.
- **The Change Ring Rule:** anything a write would change wears a yellow ring or dot until applied or reset.
- **The Warn Rule:** a caution in words (what this browser can't do, what a backup left out, "dev server") keeps its text in ink, fully readable, beside a 16px yellow warning sign (`--warn-sign`, `.note.warn`); a caution badge is solid `--yellow-fill` with `--on-yellow` (ink) text in both themes, as the device's own yellow. Never yellow text. An "in development" badge (engines page, dev server only) is the same pill in solid `--grey-fill` with ink text.
- **Focus:** keyboard focus is a 2px `--yellow-fill` ring with a 2px gap (`--focus`), the same in both themes.

## Typography

One family: **Archivo** (variable, width axis), embedded as a single woff2 subset. Structure comes from width and weight, not a second face. **ui-monospace** only for data (hashes, file paths, the activity log).

### Hierarchy
- Page titles: 87.5% width, 700, 2.125rem (`h1`), lowercase words ("engines").
- Section headings: 87.5% width, 700, 1.1875–1.4375rem.
- Body: 100% width, 400, 1rem, measure ≤ 68ch.
- Labels (the printed legend): 75% width, 600, 0.75rem, lowercase, +0.04em, ink-3.
- Numbers are tabular everywhere.

## Layout

- Mobile first: one sticky top navbar at every width (wordmark, the tabs device, engines and about, the connection status dot), content max 1120px, the dock fixed at the bottom while something runs or is pending, the player above it while an engine is tried.
- Device home: the backup strip (last backup, the "with projects" switch, back up) over a 1px ink rule, then the slots.
- Slot keys: 5 × 2 on phones, 10 × 1 at ≥ 900px. Track tabs scroll horizontally, grouped drums / synths / effects; when they don't fit, the row fades out at the edge where more tracks sit (56px right, 32px left), and not at all once it reaches that end.
- Spacing on a 4px grid (`--s1`…`--s8`); more space above a heading than below it.
- Touch targets ≥ 44px; safe-area insets respected top and bottom.

## Elevation & Depth

Flat by default: hairlines and fills separate things. Depth only where something is physical or modal: slot keys (a 2px bottom lip that collapses on press), sheets and the dock (upward shadow), toasts.

## Shapes

- Rounded squares for keys and buttons (6px buttons, 8px slot keys), 10px panels, 14px sheets.
- Full circles for chips, dots and the switch.
- Step lights: 8px bars, 2px radius, the OP-Z's 16 steps, evenly spaced.

## Components

### Wordmark and icons
The logo spells **zoon**: light geometric monoline lowercase "z" and "n" around two OP-Z encoder dials as the "oo", each a ring, a coloured bar across its full width and a coloured hub with a LEGO-axle "+" socket (yellow tilted 10°, red almost upright). In the app (`oz-logo`, the navbar and the intro) letters, rings and the "+" follow the ink; in dark mode the "+" is cut out of the hubs. The favicon is the yellow dial alone, light and dark in one SVG; the app icon is the same dial with a white ring on panel-black, full bleed, inside the maskable safe zone. The two dial colours are identity here, the one exception to the Dial Rule. Sources are in `docs/icons/`; `node packages/app/scripts/make-icons.ts` renders the PNG icons. The link preview card (`public/og.png`, 1200×630) is the intro on panel-black: the dark wordmark, "new life for your OP-Z" in ink-2, and a row of six engine icons (supasaw, ph3, gater, bonze, fuse, rebound) in #d4d5d8, between the tagline and the wordmark; `node packages/app/scripts/make-og.ts` renders it.

### Intro and gate (signature)
The first screen, alone on the page colour: the wordmark centred, its rings drawing from the top while the dials spin into their detent (yellow clockwise, red the other way, a slight overshoot as an encoder settles), then "z" and "n" slide out from them, then "new life for your OP-Z" under it, a yellow "beta" sticker slapped over the "n" and a primary "enter" button, 48px tall (from Dec 1 to Jan 6, a Santa hat also falls onto the first "o"). It stays until "enter" is pressed, or Return anywhere: hovering or focusing the button turns the dials one detent (the hat wobbles), pressing it whirls them a full turn while the wordmark flies onto the navbar's (a FLIP of the same SVG, so it lands exactly) and the page fades in under it. Reduced motion: plain fades, no spin, no flight. Once entered it never plays again in that browser.

### Disclaimer
Once per browser, right after the gate, and again whenever its text changes: a sheet that only its two buttons close ("take me out" leaves for DuckDuckGo, "I understand" stays). Unofficial, unsupported, at your own risk; copy the content-mode disk first. Custom engines aren't mentioned: zoon refuses to change an OP-Z that has some and says why on the device page.

### Buttons
Lowercase, 87.5% width, 600. Primary = ink fill; outline = 1px ink border; quiet = no border; danger = red text and border, red fill when it is the confirming action. Disabled at 40% opacity. Active nudges 1px down.

### Backup strip
The top of the device page: "last backup" (label) over its date at section-heading size with a chevron (it opens the backups sheet: the last 10, newest first, each row opening to restore, download, rename or delete), and on the right the "with projects" switch beside the primary "back up" button ("connect" while away). With projects on, one plain sentence under it says it takes minutes and that content mode is faster. A 1px ink rule closes it. On phones the date and the actions take a row each. On the demo OP-Z it reads "last demo backup", and the sheet "demo backups" with a warn note: they stay in the page only. In the sheet, the list starts right under the header line and its rows run to the sheet's edges, as the slot picker's do: a mouse hover and the open backup (its row and its actions together) wear the same faint tint, over the hairlines around them.

### Switch
A 36 × 22px pill: key-off with a paper knob when off, key (ink) with a key-ink knob when on. Never a dial colour: it is a setting, not a status. Its label sits beside it in the condensed legend weight; for a choice of two (usb ◯ bluetooth), a word on each side.

### The dock (signature)
Fixed at the bottom, content width, paper with the sheet's upward shadow and 14px top corners. Two rows, either alone:
- **The job**: what runs ("changing slots", "restoring", "backing up") and what the OP-Z does now in plain words ("sending drift", "reading project 6", "checking the slot map"), the percent on the right, then the OP-Z's 16 step lights, evenly spaced, filled left to right **once** and never going back (one progress value per job, its stages planned in advance). The lights are green for every job (yellow is for what will change, not for progress); the leading one blinks. Done: every light green, one result line with a green dot, gone after 5 s unless it carries a note (a restart to make, what a backup left out), each beside the warning sign. Stopped: the lights stay where they were, the one it stopped on red, the reason in red, dismissable. Screen readers get the phase and the percent.
- **The changes picked** (device page): a 2px yellow line on top (square corners when it's the dock's only row), "2 slots will change · 1 engine will update", "reset to current" and the primary "apply". Apply runs at once: the yellow rings were the review.

### Slot keys (signature)
Black keys numbered 1–10 with the plug's name and its 30px icon top right, every key the same black. A zoon engine says "zoon" above its name and your own sample or kit "yours", on a finely hatched key (10px condensed, the key's ink at 70%); a pending change gets a 3px yellow ring flush with the key and shows the old name struck through. On an OP-Z with engines zoon doesn't know, a warn note above the tabs says why zoon won't change it, the keys only show (disabled, unchanged look), and apply and restore are disabled; backing up still works.

### Slot picker
A sheet, dense enough that most slots fit a phone without scrolling. On top, side by side: the plug in the slot ("as it is now") and "clear" ("an empty slot"), framed choices. Under them, one section per source (zoon, teenage engineering, other plugs on your OP-Z): its name and count in a full-width surface-2 band that sticks to the top while its plugs scroll under it, so it never reads as an option; sections follow each other with no gap, the rows' own height spacing the bands. Each plug is one 44px row as wide as the band (its 22px icon, its name, its type line in ink-3 on the same line), hairlines only between rows; the band names only the source, on every track, and a type every row of a section shares ("drum kit") is left out of its rows. On the dev server each zoon engine's type line also gives its version ("v13"). The picked row is a full-width ink band (`--key`, light text, a check at its end) and a mouse hover a faint tint, both covering the hairlines around them. The last slot holding your own sample opens with a warn note: back it up in content mode first, as the OP-Z deletes a sample in no slot there.

### Engine spec (engines page)
Each released engine as teenage engineering's OP-Z guide prints its own (reference § 24.1), in sections synths, drums, fx, tape fx, master fx: a hairline ink-ruled spec (an ink name bar, the type line, the engine's icon, the green and blue dials over P1's and P2's names), sticky beside its details at ≥ 640px: the summary, the knobs grouped by the page they sit on in device order (sound, envelope, lfo, mix, hold track, then those with no dial), each page its LED dot by its name and a 4px rail of that light down its knobs, then the key map. A knob is one compact ruled row: its 20px dial glyph, the engine's name for it over its OP-Z name (when they differ), one line, and when its travel is split, a strip of surface chips as wide as their share of 0–255, each a zone's name and range (a play mode: its dial LED's colour dot and its name; every range drops under its name once one chip can't hold both, and always shows whole: a chip is never narrower than its range, nor than its name while the strip has room for every name, a name ending in an ellipsis only when it hasn't; a strip whose ranges can't all fit on one line wraps them in even columns; on a page narrower than 400px the strip runs under the name too). An index of icons sits on top; `#/engines/<name>` scrolls to one. Community engines (zoon-community) show only while the **community** switch beside the page title is on: their pills right under zoon's, after a quiet "community" label (the label type in ink-3) and a hairline to the edge, and their specs in their own part after zoon's (a 3px ink rule, a "community" title, one line on where they come from, then their kinds); while it's off, one line after zoon's last engine, under a hairline, invites to show them. The author signs a community engine's icon panel: "@handle" in its bottom-right corner (the label size, condensed, ink-3, ink on hover), a link to their GitHub profile. Icons are one-colour SVGs drawn as a mask in the ink, abstract patterns of the sound (never TE's art). The name bar ends with **try it**, part of the bar (no outline: its right end, a play triangle, a faint tint on hover), that end filled in the bar's colours inverted, "playing" with a stop square, while that engine is tried: a second press closes the player.

### The player (engines page, signature)
Trying an engine docks an OP-Z on the window's bottom edge, centred, no panel around it, with the sheet's upward shadow, above the job dock when both show; leaving the engines page closes it. On top of it, as wide as it, a square title bar in the inverted key colours (`--key` and `--key-ink`: black in light mode, light in dark): the engine's name, its kind, for a genome engine one pill, "genome" in the dimmed ink then its specimen in full ink (its first 8 hex digits in the data font, or "your OP-Z"), with "another" (and "yours") as quiet buttons on the same baseline, a line of keyboard help in kbd chips on wide pointer screens, a status or an error in words beside a red dot, close ×. The OP-Z is drawn as in the lab (TE's top view, dark grey in both modes) no taller than a third of the window: it is all there is, no other control. Its lights behave as the device's, each lit LED a glow around a bright core so every colour reads on the dark body: each encoder's LED in its page's colour (white sound, green envelope, magenta lfo, orange mix), unlit on the hold-track page but note style's in its mode's dial colour; with track held, the presets' white keys lit (the loaded one blinking) and the current track's step key (an effect's lead dim beside it); on the tape, its steps holding a key lit red as the OP-Z lights a sequence, the playhead running over the step keys in white while the sequencer plays; a held key lit; − and + marks lit off octave 0; play lit while playing. An effect gets a lead | loop switch printed in the band left of the encoders (the source playing lit white). Under 700px of window the OP-Z is its compact half: one octave (− and + pick a drum kit's or the tape's half), the 16 step keys squeezed over the top row, a smaller switch.

### Samples page
`#/samples`, for making OP-Z sample packs, as plain as a list can be. Under the title a **drum ◯ synth** switch, then the pack line over an ink rule: the kit's name with a chevron (the **kit menu**, below), its length as the 16 step lights (ink-2, red and "too long" past 12 s; for synth samples the 24 MB of your samples) and "4.0 s of 12 s", then import (quiet) and the primary save .aif (save .zip of every synth sample), on the right (under 600px on a line of their own, still on the right). The drum ◯ synth switch keeps its 44px tap height without making the title's row taller, so "samples" sits as the other pages' titles. While files are read, "reading kick.wav (2 of 5)…" takes the length's place. Then the rows, right under that ink rule (it is the list's top: no second line), no header, 44px, hairlines only, in two columns at ≥ 900px (a kit's 24 keys one octave a column; synth samples, up to 40, filling the first column first). A row: its **round play key** (30px, white or black as the OP-Z key it is on, physical colours in both themes, a white key with a 1px rule edge; a synth sample's neutral, a rule ring), pressed and held to play, a playing key a step lighter and 1px down; its name (drag it to move the row, the rows between shift, a 2px ink line where it lands; double-click to rename); its waveform (drawn at the screen's resolution and anti-aliased: a 1.25px line through the samples when there are fewer than about one and a half a device pixel, else its outline, each device pixel's lowest and highest sample joined to the next, filled with a hairline edge; the stretch that plays in ink, as it plays (its processing rendered, lo-fi drawn back at the sound's rate), and the rest faint, start a green line and end a blue one with a small grip, drag them to trim, its length in the corner; a synth sample's loop a faint ink band between dashed green and blue lines; a 1px ink playhead while it sounds; double-click it for the editor). A waveform shows its whole sound, but a sound several keys play (an opened kit, a split sound) shows only the key's part, edge to edge; the view holds still while a line is dragged, so it can be dragged on past the edge. Pitch (`+2 st`) or root (`C4`) and gain (`−6 dB`), dragged up or down or clicked to type, grey at their default (a lo-fi key's or sample's length and pitch, or root, wear a `--yellow-fill` background reaching 4px past the text without moving it, 30 % for X2, 65 % for X4, solid for X8, as the sound is stored changed: the Dial Rule's yellow, and its pitch or root stops where lo-fi's compensation leaves the OP-Z's range); then 28px icons in ink-3, filled ink when not at their default: play mode (trigger → gate → loop, one icon cycling) or loop, direction (→, ← when reversed), the editor, clear. Clear takes two presses: the first fills it `--red-fill` with a white × ("press again to clear"), the same size so nothing moves, until the mouse leaves it, focus moves, Esc or 3 s. An empty key: its key and a quiet "drop a sound, or click to load" centred in the row (ink-3 at 70%, ink under the pointer), no box. Under 600px a row takes two lines, the waveform full width under the rest. Dropping files anywhere on the page opens them, on a row puts them there: files dragged over a key light the keys they will fill (one a file, from that key) in `--yellow-fill` with ink numbers, their rows tinted with 14% of it (dropping changes them); in synth mode the row they go in at. Over the rest of the page the pack line takes the same tint, the ink rule its bottom edge. Whatever the page has to say (opened, saved, a sound left out, a file it can't read) is the app's toast, as short as it can be ("Saved kick.aif."). A zip opens as the files in it: its kits join the kits, its synth samples the synth list, its other sounds a new kit named after it (one a key, in name order) in drum mode or the synth list in synth mode.

The **kit menu** drops from the kit's name, 380px of surface with a rule ring and a soft shadow, square to the name's left: "kits in this browser" (label) and "3 of 20", then the kits this browser keeps, the last changed first, each a 40px row: a dot on the open one only, its name (bold when open, double-click the open one to rename it), its length as 16 small lights (red past 12 s) and its seconds, then duplicate and delete (shown on hover, always on the open one; delete takes two presses as a row's clear, Esc disarming it without closing the menu). Pressing a kit opens it. Under a rule, "+ new kit" and "save all .zip" (a pack per kit) as quiet small buttons. A press outside or Esc closes it. Deleting a kit leaves the menu open, the open kit's row taking the focus (its ring drawn inside the row), and a toast with "undo". Opening a pack never replaces the open kit: it joins the kits and opens. An empty kit goes once another opens.

The **editor** is the row at full size in a wide sheet that only close (or Esc) closes, never a click outside: its key, name (double-click to rename) and length (under the name on a phone, with the rows' lo-fi background), then quiet small "slice" (drum keys) and "save .aif" (a synth sample's pack, a drum key as it plays: its processing, direction, gain and pitch in a plain AIFF), ‹ › to the previous or next row (disabled, greyed, at the first or last), close; the waveform (square, its ruler, start and end flags, zoom with ctrl + wheel or a pinch), its stretch drawn as it plays (fades, normalize, crossfade, color and lo-fi rendered, at the sound's own rate), under it the whole sound with the view's window (drag it, or press beside it); under that the **pages** as the navbar's tabs (play · shape · color, ink-3, the open one ink with a 2px ink underline on the bar's hairline) and − + fit all on the right of the same row; the playhead of the key or sample shown, wherever it was played from. Space plays it (a synth sample at its default note) and stops it, a trigger key early, a gate or loop key or a synth sample when pressed again, but not while a name or a value is typed. Then the page's four knobs as the OP-Z's (the logo's dial turned to its value, its value under it to drag or type, its name, a hint line under it, kept empty so every page is one height): green, blue, yellow, red, with a column of switches beside them. The page stays from key to key. **play:** start, end, pitch (or root), gain, then mode over direction as icon choices, the picked one filled ink. Under pitch the note the key sounds ("sounds ≈ A#2"), under root the note found and "use" (underlined) to set the root to it exactly. **shape:** fade in, fade out (ms, each up to half the stretch), the loop's crossfade (synth samples: 0–100 % of the loop, "before / after" under it, where the audio it mixes in comes from), then normalize (a switch) and trim silence (a small button). On this page each fade is a straight 1.5px ink line from silence at the stretch's edge to full volume where it ends, the triangle under it darkened (ink at 10 %, what the fade leaves), the one over it lightened (surface at 60 %, what it takes away), with a 9px ink grip on the bottom edge where the fade ends (5px inside the start or end line at 0). The crossfade hatches both stretches at the same weight, the one it fades one way and the audio it mixes in the other. **color:** compress (one amount), bit reducer (off, then 15 bits down to 2, its steps across the sound's own peak), rate reducer (off, then 31k down to 1k, turning in octaves), each turning up its effect from `off`, and lo-fi (off, `X2 (−12 st)`, `X4 (−24 st)`, `X8 (−36 st)`, a synth sample's `X2 (root +12)`, and under it the first mode its root can't take, "X8: root over C5"). A knob a page doesn't use is its ring dashed in `--rule-strong`, as the device leaves one unused (gone on a phone, where the knobs go two by two). Every one of these is a setting kept with the key or sample: the sound itself never changes, and what is drawn, heard and saved is it rendered. A sound playing while a setting changes goes on with its new sound from where it is, crossing over in 8 ms.

The **slice view** takes the editor's place ("slice" and the sound's name in its head, "back" returns): the key's whole sound with its slices as numbered ink lines (dashed and unnumbered past key 24), the modes (equal · transients · manual) as tabs where the editor's pages are. Under it a pad per slice, the key it lands on as a play key, pressed to hear it, its playhead on the wave. Then the knobs: slices (green, 2–24) or sensitivity (green, "12 found" under it), onto key (blue, "keys 5–12" under it), two unused rings, and the primary "slice onto n keys" with "replaces n sounds" under it when it does. A click on the wave adds a slice, a drag moves one, a double-click removes it: on equal or transient slices, this goes on from them by hand (manual). Slicing makes one key per slice from the shared sound, named "<sound> 1…n", returns to the editor on the first and leaves a toast with "undo".

### Dial glyph and key map
The dial glyph is the logo's dial (ink ring, coloured bar and hub, "+" socket), always flat, at 20–44px; an empty dashed ring is a knob with no dial on that track. The key map is the OP-Z's 24 keys in its two rows, black keys a half step up between the white ones, each key's job printed on it vertically. Its keys keep their physical colours (paper white, black) in both modes.

### About
One short column: the lede "Made with ♥ by sinedied." (the heart in ink), the support buttons (outline), then "thanks", "compatibility" and "faq" ruled like the engines page's sections. Compatibility is a warn note: no zoon engines alongside other custom engines, factory reset when switching. The faq is always open: each question in semibold ink, its one- or two-line answer under it. Text links are ink, underlined. At the bottom, under a light hairline, the build in xs ink-3: "version" and the short commit in the data font, linked to it on GitHub, with a `-dev` suffix unless built in GitHub Actions.

### Recovery page
`/recovery/`, its own page (`packages/recovery`), linked from nowhere, with the app's navbar: the wordmark back to the app, "recovery" in the legend weight after a hairline, its tools as tabs ("full dump", "engines"), the console's status dot (the active tool's link). The full dump is the zip's own table of contents: one line for update mode with a `screen` key chip (the key's rectangle print, as the OP-Z drawing has it, before its name), then "your op-z", its heading, the browser's question in ink-3 and its button ("connect and read"), over an ink rule, then its rows (versions, stats before, listing, files, re-read, stats after): a step light (unlit, blinking green while read, green, red where it stopped, an empty ring when not read), the part's name, what it holds in ink-3, and its value on the right once read (the bootloader's first version line, "53 page writes", "285 files · 31 folders", "53 · nothing written" in green). While the files are read their row shows the one being read in the data font and the count. Under an ink rule the zip line: "zip file", its name in the data font, its size, the percent, the 16 step lights (the whole dump's one progress, filled once), and "save .zip" on the right. The next thing to do is always the one ink button (connect and read, then save .zip). Stopped: "start again" (quiet), "save what was read" and the primary "retry" (on from the file it stopped on, the rows read kept), the reason in red ending in "Then retry." A browser without Web Serial gets one warn line and a disabled button.

The engines tab (`#engines`, local builds only for now) has the same intro and key chip, then "check" (its heading, the browser's question with "Nothing is written.", "connect and check", later "check again") over an ink rule. While it reads: the file in the data font, the percent and the 16 step lights. Then its rows: the unit's serial with its OS and "nothing written" in green, one row per unofficial engine (a red light, its name, where its files are, its slot and plugs, "unofficial" on the right, its notes under it), zoon's engines (green), one "official" row (the count, the other builds named, "kept"), the verdict as a note (warn when `system/content/` holds some: a factory reset copies them back, else the plain factory reset suggested), refusals in red, "save check .zip". Then "cleanup" with its own question line ("A last resort…"), the plan as a plain list (each `plugs.json` and what it loses, each file deleted, paths in the data font), and two step rows, "stage" (normal mode, "connect and stage") and "clean" (holding `screen`, "connect and clean"), each lit green once done, the one primary key the next step. "clean" is enabled once "stage" is done. After it: what was done in green, anything unexpected in red, "Done. Switch the OP-Z off with the knob, then on normally.", and the files before the cleanup as a .zip.

### Toasts
One at a time, centred under the header: a dark pill (`--key`, `--key-ink` text) with the soft shadow, a dial-colour dot for its tone (green done, blue info, yellow a caution, red an error) and one short line, gone after 4.2 s. A toast may carry one action ("undo") as a small outlined button in the pill's colours: it stays 8 s.

### Sheets
`<dialog>` sheets slide up from the bottom on phones and centre on wide screens. Used only where focus must be held: connecting, picking a plug, the backups list, the disclaimer.

### Connection sheet
"connect your op-z", with one ink-3 line under the title for both ways ("Keep the OP-Z app closed.", the sheet's `subheading`). Then the backup strip's switch between two words, **usb ◯ bluetooth** (on = bluetooth, the way in use in ink, the other ink-3), set to the way used last if this browser can use it, else bluetooth (no cable), else usb. Under it, that way's numbered steps, its error, the one sentence on what this browser can't do, and one primary "connect over usb" / "connect over bluetooth". The demo sits under a hairline ("no op-z at hand?"). Once connected: the device, the link, "read again" and "disconnect".

### Navigation
The top navbar: the wordmark (home), then the tabs as condensed labels (device, engines, samples, about), the connection status on the right: a 10px dot alone in a 44px round target (green connected, blinking yellow connecting, red error, a hollow ink-3 ring when away), its state in its accessible name and tooltip. Tapping it opens the connection sheet; the device page's own button connects. The current tab is ink with a 2px ink bar on the navbar's bottom hairline; the others ink-3. Under 420px the gaps tighten (8px around the tabs, 6px inside each) so the four labels still fit beside the status. Under 370px, where they don't, each tab is a 20px-high monoline icon in a 44px target (the OP-Z with its encoders and keys, a dial, a waveform, an "i" in a ring), its label kept for screen readers and as its tooltip.

## Do's and Don'ts

### Do:
- Show every pending change on the keys (yellow ring, the old name struck through) before it is applied, then apply in one tap.
- Show a device operation as one bar that only moves forward, and say what the OP-Z is doing in words.
- Say what this browser can't do in one plain sentence, next to the action it affects.
- Keep labels in the OP-Z's own words: track, slot, plug, engine, project, pattern.

### Don't:
- Don't add colour that isn't a dial meaning, gradients, or glass.
- Don't put kickers or section numbers above headings (numbers appear only where the sequence matters: wizard steps).
- Don't use monospace for anything but data.
- Don't open a sheet for anything that doesn't need held focus.
