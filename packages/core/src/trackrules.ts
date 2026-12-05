/**
 * Track helpers on top of `tracks.ts`: content-mode sample folders and which plug may go in which slot.
 */

import { type EngineManifest, TRACKMASK } from "./engine/index.ts";
import { type DevicePlug, fileStem, isUserSample, plugName, TE_PLUG_LIMIT } from "./formats/settings.ts";
import { kitTracks, type TeSoundKind, teSound } from "./tesounds.ts";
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

/** The kind of plug a device plug most likely is (plugs.json has no trackmask): TE's engines are known, others synths. */
export function plugKind(plug: DevicePlug): TeSoundKind {
  return teSound(plug.engine)?.kind ?? "synth";
}

function where(track: number, slot: number): string {
  return `${TRACKS[track]?.label ?? `track ${track}`} slot ${slot}`;
}

/** Why a slot is off limits for any edit (null: it may change). */
export function lockedSlot(track: number, slot: number): string | null {
  if (!Number.isInteger(track) || track < 0 || track > TRACK_MASTER) return `track ${track} has no slots`;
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
 * drum tracks their trackmask names; effects on fx1/fx2 (trackmask), on tape slots 2–10 when they declare `tape` or
 * the tape track in their trackmask, and on master slots 2–10 only when they declare `master` (in place, out = NULL).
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
  const mask = manifest.plug?.trackmask ?? 0;
  if (kind === "tape") {
    if (manifest.kind !== "fx") return `${name} is not an effect, so it can't go on the tape track`;
    return manifest.tape === true || (mask & TRACKMASK.tape) !== 0 ? null : `${name} is not made for the tape track`;
  }
  if (manifest.kind === "fx") {
    if (kind !== "fx") return `${name} is an effect: it goes on fx 1 or fx 2`;
    return trackmaskHas(mask, track) ? null : `${name} is not made for ${where(track, slot)}`;
  }
  if (manifest.kind === "synth" && kind !== "synth") return `${name} is a synth: it goes on bass, lead, arp or chord`;
  if (manifest.kind === "drum" && kind !== "drum")
    return `${name} is a drum engine: it goes on kick, snare, perc or sample`;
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
  const te = teSound(plug.engine);
  const guess = te?.kind ?? "synth";
  const name = isUserSample(plug) ? fileStem(plug.samples) : plugName(plug.id, plug);
  if (isUserSample(plug)) {
    const wants = guess === "drum" ? "drum" : "synth";
    return kind === wants ? null : `your sample "${name}" belongs on a ${wants} track`;
  }
  if (kind === "master") return guess === "master" ? null : `${name} can't go on the master track`;
  if (guess === "master") return `${name} only goes on the master track`;
  if (kind === "tape" && guess !== "fx" && guess !== "tape") return `${name} can't go on the tape track`;
  if (guess === "tape" && kind !== "tape") return `${name} only goes on the tape track`;
  if (guess === "fx" && kind !== "fx" && kind !== "tape") return `${name} is an effect: it goes on fx 1 or fx 2`;
  if (kind === "fx" && guess !== "fx") return `${name} is not an effect`;
  if (guess === "drum" && kind !== "drum") return `${name} is a drum kit: it goes on kick, snare, perc or sample`;
  const home = guess === "drum" && plug.samples && plug.id < TE_PLUG_LIMIT ? kitTracks(plug.samples) : null;
  if (home !== null && !trackmaskHas(home, track)) {
    const labels = TRACKS.filter((t) => trackmaskHas(home, t.index)).map((t) => t.label);
    if (labels.length === 1) return `${name} is a ${labels[0]} kit: it goes on the ${labels[0]} track`;
    return `${name} goes on the ${labels.join(" or ")} track`;
  }
  if (guess === "synth" && kind !== "synth") return `${name} is a synth: it goes on bass, lead, arp or chord`;
  if (te && !trackmaskHas(te.tracks, track)) {
    return `${name} can't go on ${TRACKS[track].label}${te.limit ? `: ${te.limit}` : ""}`;
  }
  return null;
}
