# Product

<!-- impeccable:product-schema 1 -->

> Inferred from the owner's written brief (2026-11-03); the confirmation round got no answer. Facts marked *(inferred)* should be confirmed.

## Platform

web

## Users

OP-Z owners, starting with the project's owner and a closed group of beta testers (the app stays behind its intro until the beta code is typed), who use the app **on the go from a phone** plugged into the OP-Z over USB-C (Android Chrome, iOS via a Web MIDI browser) or linked over Bluetooth (Chrome, Edge, iOS via Bluefy), and also on tablets and desktops. The job is to keep the whole setup safe — projects, samples, settings and the synth/FX/sample selection — and to put it back in one tap when something goes wrong; later, to swap in curated custom synths and effects. *(inferred: other owners besides the author are expected, the app is published on GitHub Pages)*

## Product Purpose

A pocket companion for the OP-Z: one-tap backups and restores of the device, stored in the browser and exportable as a single zip with metadata; then installation of curated zoon engines with a clear view of which slots change and a way back to the current state; and effects on the tape and master tracks, in place of TE's tape and chorus. Success: the owner trusts it enough to make a backup before every session and to restore without fear.

## Positioning

The only OP-Z tool that treats the device's whole state (projects + plugs in slots + samples) as one restorable snapshot, built on documented, evidence-labelled research into the OP-Z's own file service, and that runs offline from a single HTML file on a phone.

## Operating Context

- Phone in one hand, OP-Z on a table or a lap, a USB-C cable between them; often in a hurry, sometimes in poor light or on stage. *(inferred)*
- Device modes matter: normal mode speaks MIDI (settings, slot map, projects); content mode (hold *track* at power-on) is a USB disk (samples, presets, config) and only desktop Chrome/Edge can read/write it.
- Teenage engineering's own app must be closed while zoon talks to the device.
- Writes to the device can lose the owner's work: every change is shown on the keys before it is applied, planned from the slot map read just before, verified by reading back and rolled back on a difference. zoon makes no automatic backup: backing up is the owner's one tap, and the first run asks for a full content-mode copy.

## Capabilities and Constraints

- Backup over Web MIDI: slot map, plugs and the zoon engines in use (seconds); "with projects" adds the 10 projects (about 5 minutes, over USB or Bluetooth; copying the content-mode disk is faster, and zoon says so). The last 10 backups live in IndexedDB: rename, download as a zip, add a zip back, delete.
- Restore: pick the slots and the projects, then it runs; verify and roll back.
- Slots: 16 tracks of which 12 have 10 slots each (kick, snare, perc, sample, bass, lead, arp, chord, fx 1, fx 2, tape, master), each holding a plug (an engine, a sample or a drum kit), shown as last read while the OP-Z is away; each slot offers only what fits it: curated engines, teenage engineering's engines and kits already on the OP-Z (named as TE's guide names them, each kit on its own drum track, with zoon's own drawings for icons), or clear; changed slots highlighted; reset to current; apply in one tap. Every device operation shows one progress bar that fills once.
- Engines: a guide to the released engines in the OP-Z guide's own form (icon, type, P1/P2, the knobs that differ from the OS, key maps), linked from the slot picker. Each one can be tried before installing it: an OP-Z docks under the page and plays the engine's own code (its WebAssembly build with zoon's model of the OP-Z host), played from its keys, the computer keyboard or the mouse, its dials paged with shift, track held with Caps Lock; an effect plays a lead synth or a built-in loop through it, a tape effect its own step sequence.
- Samples (dev server only, in progress): make OP-Z drum kits (24 keys, each a region of a sound with its pitch, gain, direction and play mode) and up to 40 synth samples (start, end, loop, root, gain, direction) from any sound file, an existing pack or a zip of them, as rows with every setting inline and an editor sheet for precise edits; shape and color them without changing the sound (fades, a loop crossfade, normalize, trim silence, compress, bit and rate reducers, lo-fi at 2×, 4× or 8× the length in the same memory), slice a sound onto keys (equal parts, at its hits or by hand) and find the note it plays; hear them as the OP-Z plays them, while their settings change too, save them (.aif, a .zip of every kit or synth sample, or one key or sample from the editor) to copy into the OP-Z's content-mode slot folders. The browser keeps up to 20 kits, picked from the kit's name. A kit zoon saved opens again as the named sounds it was made of.
- About: who makes zoon and how to support it, thanks to those whose work made it possible, the warning that zoon engines don't mix with other custom engines, and a short faq (the OS, the shared-track filter bug, a freeze and how to report it, going back to TE's plugs, where backups live, engine requests).
- A demo OP-Z (in-memory) lets anyone try everything without hardware. It is a sandbox: its backups live in memory only, labelled "demo" and gone on reload or when the demo is left; a demo backup is refused when added or restored on a real OP-Z, and ones older versions stored are removed.
- Beta gate: an intro (the logo's dials spin into place) stays until the beta code is typed (on phones, tap the logo for the keyboard), remembered in the browser; then a one-time disclaimer (unofficial, unsupported, at your own risk, copy everything first) with "I understand" or "take me out", shown again when it changes.
- One self-contained HTML file, offline; installable as a PWA on GitHub Pages. Lit web components.
- Terminology follows the OP-Z: track, slot (black key), plug, engine, project, pattern, content mode.

## Brand Commitments

- Name **zoon**: Greek for "living being", the root of "zoo": new life for the OP-Z, its "z" a nod to the OP-Z. The logo spells it in light geometric lowercase, the "oo" drawn as two OP-Z encoder dials (yellow, red); sources in `docs/icons/`.
- Must follow the **teenage engineering / OP-Z design language: minimal, esthetic and functional** (owner's explicit requirement).
- Mobile first; must work great on tablet and desktop.
- Independent project, not affiliated with teenage engineering; never ships TE assets, artwork or firmware.

## Evidence on Hand

- Initial third-party research notes (with proven/inferred labels), summarized alongside zoon's own findings in `dev/docs/`.
- No testimonials, users, screenshots or press yet. Do not fabricate any.

## Product Principles

1. **Nothing changes on the device without showing what will change first**, and a backup to go back is one tap away.
2. **One tap for the common path**, details one level down.
3. **Say what the device can and can't do on this browser**, plainly, instead of failing silently.
4. **Speak the OP-Z's language**: tracks, slots, colours and numbers the owner already knows from the device.

## Accessibility & Inclusion

Large touch targets for one-handed phone use, readable in dim light, keyboard operable on desktop, colour never the only carrier of meaning (track colours always paired with names/numbers). *(inferred)*
