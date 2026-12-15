/**
 * What the screen shows, derived from the live state the way TE's app decides it (UISynthNavigator,
 * UISynthMainPanel): a held tempo, mixer or project button shows its screen, a held track shows the track page;
 * otherwise the active track's dials page. Pure helpers over the store.
 */

import { TRACKS } from "@zoon/core";
import { type KnobView, type PageView, pageFor, type TrackView, trackPages } from "@zoon/core/play/naming.ts";
import type { LiveStore } from "../../state/live.ts";

export type ScreenKind = "none" | "tempo" | "mixer" | "project" | "track" | "page";

export interface Screen {
  kind: ScreenKind;
  track: number | null;
  view: TrackView | null;
  /** The page on show (the dials' page, or the track page while track is held). */
  page: PageView | null;
}

export function screenOf(store: LiveStore): Screen {
  const m = store.model;
  const track = m.activeTrack;
  const view = track === null ? null : store.view(track);
  // the OP-Z sends its UI state when it changes: until then, page 1 and nothing held
  const ui = m.ui ?? { page: 0, tempo: false, mixer: false, project: false, track: false };
  if (!view) return { kind: "none", track, view, page: null };
  if (ui.tempo) return { kind: "tempo", track, view, page: null };
  if (ui.mixer) return { kind: "mixer", track, view, page: null };
  if (ui.project) return { kind: "project", track, view, page: null };
  if (ui.track) {
    const page = trackPages(view).find((p) => p.key === "track") ?? null;
    return { kind: "track", track, view, page };
  }
  return { kind: "page", track, view, page: pageFor(view, ui.page) };
}

/** The OP-Z's four dial colours, in page order. */
export const DIALS = ["green", "blue", "yellow", "red"] as const;
export type Dial = (typeof DIALS)[number];

/** The LED colour a page lights on the OP-Z (DESIGN.md: the Page LED exception). */
export function pageLed(key: PageView["key"]): string {
  switch (key) {
    case "sound":
      return "var(--led-white)";
    case "envelope":
      return "var(--led-green)";
    case "lfo":
    case "arp":
      return "var(--led-purple)";
    case "mix":
      return "var(--led-orange)";
    default:
      return "var(--key-off)";
  }
}

/** The OP-Z's word for a page. */
export function pageName(key: PageView["key"]): string {
  return { sound: "sound", envelope: "envelope", lfo: "lfo", arp: "arp", mix: "mix", track: "track" }[key];
}

export function trackLabel(track: number | null): string {
  return track === null ? "" : TRACKS[track]!.label;
}

/** A knob's value as the screen prints it: the OS's reading, the byte when it says nothing more. */
export function valueText(k: KnobView): string {
  return k.inert ? "unused" : k.display;
}

/** The most recently changed byte, over every track (the stage's spotlight). */
export function lastChange(store: LiveStore): { track: number; index: number; age: number } | null {
  let best: { track: number; index: number; age: number } | null = null;
  for (const [key, at] of store.changedAt) {
    const age = performance.now() - at;
    if (best === null || age < best.age) {
      const [t, i] = key.split(":").map(Number);
      best = { track: t!, index: i!, age };
    }
  }
  return best;
}

/** The held buttons, in words. */
export function heldWords(store: LiveStore): string[] {
  const ui = store.model.ui;
  if (!ui) return [];
  const out: string[] = [];
  for (const b of ["shift", "tempo", "mixer", "screen", "stop", "record", "track", "project"] as const) {
    if (ui[b]) out.push(b);
  }
  if (ui.heldStep !== null) out.push(`step ${ui.heldStep + 1}`);
  return out;
}

/** The mixer's group names (TE's words). */
export const GROUPS = ["drums", "synths", "punch", "master"] as const;

/** Swing as TE's tempo screen shows it: −50 … 50. */
export function swingText(swing: number): string {
  const v = Math.round(((swing - 127) * 50) / 128);
  return v > 0 ? `+${v}` : String(v);
}
