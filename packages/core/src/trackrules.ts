/**
 * Track helpers on top of `tracks.ts`: content-mode sample folders and which sound may go in which slot.
 */

import { type EngineManifest, TRACKMASK } from "./engine/index.ts";
import { type DevicePlug, fileStem, isUserSample } from "./formats/settings.ts";
import { SLOTS_PER_TRACK, TRACK_MASTER, TRACK_TAPE, TRACKS, type TrackKind } from "./tracks.ts";

/** Tracks with a sample folder on the content-mode disk: kick … chord. */
export const SAMPLE_FOLDER_TRACKS = 8;

/** Content-mode folder of a track's samples: `1-kick` … `8-chord`. */
export function sampleTrackFolder(track: number): string {
  if (!Number.isInteger(track) || track < 0 || track >= SAMPLE_FOLDER_TRACKS)
    throw new RangeError("track must be 0..7");
  return `${track + 1}-${TRACKS[track].key}`;
}

/** `samplepacks/1-kick/01` for track 0 slot 1. */
export function sampleSlotFolder(track: number, slot: number): string {
  if (!Number.isInteger(slot) || slot < 1 || slot > SLOTS_PER_TRACK) throw new RangeError("slot must be 1..10");
  return `samplepacks/${sampleTrackFolder(track)}/${String(slot).padStart(2, "0")}`;
}

/** Track and slot of a content-mode slot folder path (`samplepacks/4-sample/04[/file]`), or null. */
export function parseSampleSlotPath(path: string): { track: number; slot: number } | null {
  const m = /^samplepacks\/(\d)-([a-z]+)\/(\d\d)(?:\/|$)/.exec(path);
  if (!m) return null;
  const track = Number(m[1]) - 1;
  const slot = Number(m[3]);
  if (track < 0 || track >= SAMPLE_FOLDER_TRACKS || TRACKS[track].key !== m[2] || slot < 1 || slot > SLOTS_PER_TRACK) {
    return null;
  }
  return { track, slot };
}

export function trackKind(track: number): TrackKind {
  return TRACKS[track]?.kind ?? "control";
}

export function trackmaskHas(mask: number, track: number): boolean {
  return ((mask >> track) & 1) === 1;
}

const TE_FX_ENGINES = new Set(["delay", "reverb", "fdnreverb", "chorus2", "dist", "crush"]);

/** The kind of sound a device plug most likely is (plugs.json has no trackmask). */
export function plugKind(plug: DevicePlug): "drum" | "synth" | "fx" | "tape" | "master" {
  const engine = fileStem(plug.engine);
  if (engine === "sampleplayergain") return "drum";
  if (engine === "tapetwo") return "tape";
  if (engine === "chorus") return "master";
  if (TE_FX_ENGINES.has(engine)) return "fx";
  return "synth";
}

function where(track: number, slot: number): string {
  return `${TRACKS[track]?.label ?? `track ${track}`} slot ${slot}`;
}

/** Why a slot is off limits for any edit (null: it may change). */
export function lockedSlot(track: number, slot: number): string | null {
  if (!Number.isInteger(track) || track < 0 || track > TRACK_MASTER) return `track ${track} has no sound slots`;
  if (!Number.isInteger(slot) || slot < 1 || slot > SLOTS_PER_TRACK) return `slot ${slot} does not exist (1 to 10)`;
  if (track === TRACK_MASTER && slot === 1) return "master slot 1 keeps teenage engineering's chorus";
  if (track === TRACK_TAPE && slot === 1) return "tape slot 1 keeps teenage engineering's tape";
  return null;
}

/** An effect made for master alone: it processes in place and has no business on fx 1, fx 2 or tape. */
function masterOnly(manifest: EngineManifest): boolean {
  return manifest.master === true && ((manifest.plug?.trackmask ?? 0) & (TRACKMASK.fx | TRACKMASK.tape)) === 0;
}

/**
 * Why a zoon engine may not go in this slot (null: allowed). Synth engines on synth tracks and drum engines on
 * drum tracks their trackmask names; effects on fx1/fx2 (trackmask), on tape slots 2–10 when they are effects or
 * declare `tape`, and on master slots 2–10 only when they declare `master` (in place, out = NULL).
 */
export function engineSlotProblem(manifest: EngineManifest, track: number, slot: number): string | null {
  const locked = lockedSlot(track, slot);
  if (locked) return locked;
  const kind = trackKind(track);
  const name = manifest.plug?.name || manifest.name;
  if (kind === "master") {
    return manifest.kind === "fx" && manifest.master === true ? null : `${name} is not made for the master track`;
  }
  if (masterOnly(manifest)) return `${name} is made for the master track`;
  if (kind === "tape") {
    return manifest.kind === "fx" || manifest.tape
      ? null
      : `${name} is not an effect, so it can't go on the tape track`;
  }
  const mask = manifest.plug?.trackmask ?? 0;
  if (manifest.kind === "fx") {
    if (kind !== "fx") return `${name} is an effect: it goes on fx 1 or fx 2`;
    return trackmaskHas(mask, track) ? null : `${name} is not made for ${where(track, slot)}`;
  }
  if (manifest.kind === "synth" && kind !== "synth") return `${name} is a synth: it goes on bass, lead, arp or chord`;
  if (manifest.kind === "drum" && kind !== "drum")
    return `${name} is a drum sound: it goes on kick, snare, perc or sample`;
  if (!trackmaskHas(mask, track)) return `${name} is not made for the ${TRACKS[track].label} track`;
  return null;
}

/** Why an installed plug may not go in this slot (null: allowed). */
export function plugSlotProblem(
  plug: DevicePlug,
  track: number,
  slot: number,
  manifest?: EngineManifest,
): string | null {
  if (manifest) return engineSlotProblem(manifest, track, slot);
  const locked = lockedSlot(track, slot);
  if (locked) return locked;
  const kind = trackKind(track);
  const guess = plugKind(plug);
  const name = fileStem(plug.samples || plug.engine);
  if (isUserSample(plug)) {
    const wants = guess === "drum" ? "drum" : "synth";
    return kind === wants ? null : `your sample "${name}" belongs on a ${wants} track`;
  }
  if (kind === "master") return guess === "master" ? null : `${name} can't go on the master track`;
  if (guess === "master") return `${name} only goes on the master track`;
  if (kind === "tape") return guess === "fx" || guess === "tape" ? null : `${name} can't go on the tape track`;
  if (guess === "tape") return `${name} only goes on the tape track`;
  if (guess === "fx") return kind === "fx" ? null : `${name} is an effect: it goes on fx 1 or fx 2`;
  if (kind === "fx") return `${name} is not an effect`;
  if (guess === "drum" && kind !== "drum") return `${name} is a drum sound: it goes on kick, snare, perc or sample`;
  if (guess === "synth" && kind !== "synth") return `${name} is a synth: it goes on bass, lead, arp or chord`;
  return null;
}
