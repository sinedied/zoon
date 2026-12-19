/**
 * One progress value per job that only moves forward. A job is a list of stages known in advance (from its plan),
 * each weighted by roughly how long it takes; the device's transfer events (`@zoon/core` Progress) are matched to the
 * stages in order, so a step the device repeats (the slot map is read before and after every write) lands on the next
 * stage instead of sending the bar back. Events that match no stage ahead (a rollback, an extra read) change nothing.
 */

import { PLUGS, type Progress, projectPath, SLOT_CONFIGURATION } from "@zoon/core";

export interface Stage {
  /** Roughly how long it takes, in seconds over USB. */
  weight: number;
  /** Whether the event belongs to this stage. */
  match: (p: Progress) => boolean;
  /** How far into the stage the event is, 0..1 (1 ends it: the next matching event starts a later stage). */
  at: (p: Progress) => number;
}

/** Rough durations (seconds over USB MIDI): what weighs the stages against each other. */
export const WEIGHT = {
  settings: 2,
  engine: 4,
  slotMap: 1,
  /** Reading one project, or writing and checking it. */
  project: 30,
  /** Sending one MB of sample packs (a project's 343 KB pushed in 16.5 s, 2026-12-09). */
  packMegabyte: 48,
} as const;

const finished = (p: Progress) => p.total > 0 && p.done >= p.total;
const fraction = (p: Progress) => (p.total > 0 ? Math.min(1, p.done / p.total) : 0);

/** The slot map and the plug list, read in that order: plugs.json, then slotConfiguration.json. */
export function settingsStage(phase: "read-settings" | "verify" = "read-settings"): Stage {
  return {
    weight: WEIGHT.settings,
    match: (p) => p.phase === phase && (p.file === PLUGS || p.file === SLOT_CONFIGURATION),
    at: (p) => (p.file === PLUGS ? 0.5 * Number(finished(p)) : 0.5 + 0.5 * fraction(p)),
  };
}

/** One push of files: progress is the bytes of the whole push. */
export function sendStage(phase: "install" | "packs" | "samples" | "write", weight: number, file?: string): Stage {
  return {
    weight,
    match: (p) => p.phase === phase && (file === undefined || p.file === file || p.file === ""),
    at: fraction,
  };
}

/** A project written in a restore: its share for the write, the rest for the check (the skip probe). */
const WRITE_SHARE = 0.8;

/**
 * `count` projects, each read (`kind` "read": a backup) or compared, written then checked (`kind` "write": a restore,
 * where a project the OP-Z skips as identical counts as done at once). The order of the projects doesn't matter.
 */
export function projectsStage(count: number, kind: "read" | "write"): Stage {
  const at = (p: Progress) => {
    if (kind === "read") return p.phase === "read-project" ? fraction(p) : -1;
    if (p.phase === "compare") return 0;
    if (p.phase === "write") return WRITE_SHARE * fraction(p);
    return p.phase === "verify" ? WRITE_SHARE + (1 - WRITE_SHARE) * fraction(p) : -1;
  };
  const paths = new Set(Array.from({ length: 10 }, (_, i) => projectPath(i + 1)));
  let current = "";
  let completed = -1;
  return {
    weight: WEIGHT.project * count,
    match: (p) => paths.has(p.file ?? "") && at(p) >= 0,
    at: (p) => {
      if (p.file !== current) {
        current = p.file ?? "";
        completed += 1;
      }
      return Math.min(1, (completed + at(p)) / Math.max(1, count));
    },
  };
}

/** Follows a job's stages over `[from, to]` of the whole bar. */
export class Tracker {
  readonly #stages: Stage[];
  readonly #from: number;
  readonly #to: number;
  readonly #total: number;
  #index = 0;
  #value: number;

  constructor(stages: Stage[], from = 0, to = 1) {
    this.#stages = stages;
    this.#from = from;
    this.#to = to;
    this.#total = stages.reduce((n, s) => n + s.weight, 0);
    this.#value = from;
  }

  /** The whole bar, 0..1. */
  get value(): number {
    return this.#value;
  }

  /** Feeds one device event; returns whether the value moved. */
  feed(p: Progress): boolean {
    const i = this.#stages.findIndex((s, n) => n >= this.#index && s.match(p));
    if (i < 0) return false;
    const stage = this.#stages[i];
    const at = Math.max(0, Math.min(1, stage.at(p)));
    this.#index = at >= 1 ? i + 1 : i;
    const before = this.#stages.slice(0, i).reduce((n, s) => n + s.weight, 0);
    const share = this.#total > 0 ? (before + stage.weight * at) / this.#total : 1;
    const next = Math.max(this.#value, this.#from + (this.#to - this.#from) * share);
    if (next === this.#value) return false;
    this.#value = next;
    return true;
  }
}

/** A plain line for what the device is doing: "reading project 3", "sending drift", "checking the slot map". */
export function phaseLine(p: Progress): string {
  const verb =
    p.phase === "verify" || p.phase === "compare"
      ? "checking"
      : p.phase === "rollback"
        ? "putting back"
        : /read|pull|backup/.test(p.phase)
          ? "reading"
          : /write|push|install|send|restore/.test(p.phase)
            ? "sending"
            : p.phase;
  const file = p.file ?? "";
  if (!file) return verb === "sending" ? "sending…" : verb === p.phase ? p.phase : `${verb}…`;
  const f = file.toLowerCase();
  const project = f.match(/project(\d\d)\.opz/);
  const engine = f.match(/^engines\/(.+)\.engine$/);
  const what = f.includes("slotconfiguration")
    ? "the slot map"
    : f.includes("plugs.json")
      ? "the plug list"
      : f.includes("patch.json")
        ? "the install list"
        : project
          ? `project ${Number(project[1])}`
          : engine
            ? engine[1]
            : (file.split("/").pop() ?? file);
  return `${verb} ${what}`;
}
