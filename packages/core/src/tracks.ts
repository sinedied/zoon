/**
 * The OP-Z's 16 tracks, zero-based as the OS and the settings files number them.
 * Slots (the 10 black keys, each holding a plug) exist on tracks 0–11; perform, module, lights and motion have none.
 */

export type TrackKind = "drum" | "synth" | "fx" | "tape" | "master" | "control";

export interface TrackInfo {
  index: number;
  key: string;
  label: string;
  kind: TrackKind;
  /** Has the 10 slots of the slot map. */
  slots: boolean;
}

export const TRACKS: readonly TrackInfo[] = [
  { index: 0, key: "kick", label: "kick", kind: "drum", slots: true },
  { index: 1, key: "snare", label: "snare", kind: "drum", slots: true },
  { index: 2, key: "perc", label: "perc", kind: "drum", slots: true },
  { index: 3, key: "sample", label: "sample", kind: "drum", slots: true },
  { index: 4, key: "bass", label: "bass", kind: "synth", slots: true },
  { index: 5, key: "lead", label: "lead", kind: "synth", slots: true },
  { index: 6, key: "arp", label: "arp", kind: "synth", slots: true },
  { index: 7, key: "chord", label: "chord", kind: "synth", slots: true },
  { index: 8, key: "fx1", label: "fx 1", kind: "fx", slots: true },
  { index: 9, key: "fx2", label: "fx 2", kind: "fx", slots: true },
  { index: 10, key: "tape", label: "tape", kind: "tape", slots: true },
  { index: 11, key: "master", label: "master", kind: "master", slots: true },
  { index: 12, key: "perform", label: "perform", kind: "control", slots: false },
  { index: 13, key: "module", label: "module", kind: "control", slots: false },
  { index: 14, key: "lights", label: "lights", kind: "control", slots: false },
  { index: 15, key: "motion", label: "motion", kind: "control", slots: false },
];

export const TRACK_TAPE = 10;
export const TRACK_MASTER = 11;
export const SLOTS_PER_TRACK = 10;
export const PROJECT_COUNT = 10;
export const PATTERNS_PER_PROJECT = 16;

export function trackByKey(key: string): TrackInfo | undefined {
  return TRACKS.find((t) => t.key === key);
}
