/**
 * What the screen shows, derived from the live state the way TE's app decides it (UISynthNavigator,
 * UISynthMainPanel): a held tempo, mixer or project button shows its screen, a held track shows the track page;
 * otherwise the active track's dials page. Pure helpers over the store.
 */

import { TRACKS } from "@zoon/core";
import { type PageView, pageFor, type TrackView, trackPages } from "@zoon/core/play/naming.ts";
import type { LiveStore } from "../../state/live.ts";

export type ScreenKind =
  | "none"
  | "tempo"
  | "mixer"
  | "project"
  | "microphone"
  | "sampling"
  | "input"
  | "components"
  | "performance"
  | "track"
  | "page";

export interface Screen {
  kind: ScreenKind;
  track: number | null;
  view: TrackView | null;
  /** The page on show (the dials' page, or the track page while track is held). */
  page: PageView | null;
}

const PERFORM = 12;
const MODULE = 13;

/**
 * What the screen shows, the way TE's app decides it: its navigator's panels first (the sampling and microphone modes,
 * a held tempo, project or mixer button, which the mic mode ignores: its keys are the mic's), then its main panel's
 * (shift held with a step selected shows the step components, shift held long on an instrument track or the perform
 * track the punch-in effects, on the module track its input), then the track's.
 */
export function screenOf(store: LiveStore): Screen {
  const m = store.model;
  const track = m.activeTrack;
  const view = track === null ? null : store.view(track);
  // the OP-Z sends its UI state when it changes: until then, page 1 and nothing held
  const ui = m.ui ?? {
    page: 0,
    tempo: false,
    mixer: false,
    project: false,
    track: false,
    shift: false,
    stop: false,
    selectedStep: null,
    clearProgress: 0,
  };
  const at = (kind: ScreenKind, page: PageView | null = null): Screen => ({ kind, track, view, page });
  if (!view) return at("none");
  if (store.sampling()) return at("sampling");
  if (m.synth?.micMode) return at("microphone");
  if (ui.tempo) return at("tempo");
  if (ui.project) return at("project");
  if (ui.mixer) return at("mixer");
  const clearing = ui.clearProgress > 0 || (m.samplerUi?.create ?? 0) > 0;
  if (ui.shift && ui.selectedStep !== null && !clearing) return at("components");
  const instrument = track !== null && track < 8;
  if (track === PERFORM || (instrument && store.shiftLong() && !ui.track && !ui.stop && !clearing)) {
    return at("performance");
  }
  if (track === MODULE && store.shiftLong() && !ui.track) return at("input");
  if (ui.track) return at("track", trackPages(view).find((p) => p.key === "track") ?? null);
  return at("page", pageFor(view, ui.page));
}

/** The OP-Z's four dial colours, in page order. */
export const DIALS = ["green", "blue", "yellow", "red"] as const;
export type Dial = (typeof DIALS)[number];

export function trackLabel(track: number | null): string {
  return track === null ? "" : TRACKS[track]!.label;
}

/** The mixer's group names (TE's words). */
export const GROUPS = ["drums", "synths", "punch", "master"] as const;

/** Swing as TE's tempo screen shows it: −50 … 50. */
export function swingText(swing: number): string {
  const v = Math.round(((swing - 127) * 50) / 128);
  return v > 0 ? `+${v}` : String(v);
}
