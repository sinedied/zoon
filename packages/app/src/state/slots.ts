/**
 * The slots as they are now (live from the OP-Z when connected, else as last seen: a read kept in this browser or the
 * newest backup) and what each slot may take: the rules of `@zoon/core`'s install plan, so the picker only offers
 * what an install accepts.
 */

import {
  type CatalogEntry,
  type DevicePlug,
  engineSlotProblem,
  isHiddenTePack,
  isUserSample,
  isZoonPlugId,
  isZoonSamplePlug,
  lockedSlot,
  outdatedEngines,
  type PlugsFile,
  plugName,
  plugOrigin,
  plugSlotProblem,
  type SlotMap,
  SUPPORTED_FIRMWARE,
  slotGrid,
  teDisplayName,
  teSound,
  unknownEnginesProblem,
} from "@zoon/core";
import type { KeyCell } from "../components/oz-slot-keys.ts";
import { teIcon } from "../services/te-icons.ts";
import type { AppState } from "./app.ts";

export interface CurrentSlots {
  cells: Map<number, KeyCell[]>;
  /** Read from the OP-Z now; else as last seen. */
  live: boolean;
  /** Where they were read: the OP-Z or a backup. */
  from: "opz" | "backup";
  at: string;
  /** The plug list that goes with them (null: only a backup's summary). */
  plugs: PlugsFile | null;
}

/** A plug already on the OP-Z that may go in a slot: one of TE's engines or kits. */
export interface SoundOption {
  plugId: number;
  name: string;
  /** TE's type line, or what kind of pack it is. */
  type: string;
  /** teenage engineering's, or another pack on the OP-Z. */
  origin: "te" | "other";
  icon?: string;
}

export interface SlotOptions {
  /** The slot holds something it may lose. */
  clear: boolean;
  /** zoon engines made for this slot. */
  engines: CatalogEntry[];
  /** Community engines made for this slot (listed only when the community engines are shown). */
  community: CatalogEntry[];
  /** Plugs on the OP-Z that may go here, other than the one in it: engines first, then kits. */
  sounds: SoundOption[];
  /** The slot is the last one holding the user's own sample: content mode deletes a sample left in no slot. */
  lastOfSample?: boolean;
}

/**
 * Why zoon won't write to this OP-Z: engines on it zoon doesn't know (another tool's), as last read from
 * it. Null when nothing is in the way. Backups are still fine.
 */
export function writeBlock(state: AppState): string | null {
  const plugs =
    state.device?.settings.plugsFile ?? (state.lastSetup?.from === "opz" ? state.lastSetup.plugsFile : null);
  return plugs ? unknownEnginesProblem(plugs) : null;
}

/**
 * A warning when the connected OP-Z runs another OS than the one zoon is checked against (null otherwise, and until
 * it said which). Warn only: everything still works.
 */
export function firmwareNote(state: AppState): string | null {
  const { status, firmware } = state.connection;
  if (status !== "on" || !firmware || firmware === SUPPORTED_FIRMWARE) return null;
  return (
    `Your OP-Z runs OS ${firmware}. zoon is made and checked for ${SUPPORTED_FIRMWARE}, so some things may not work ` +
    "as described. Make a backup before changing anything."
  );
}

export function currentSlots(state: AppState, catalog: readonly CatalogEntry[]): CurrentSlots | null {
  if (state.device) {
    const { slotMap, plugsFile } = state.device.settings;
    return slotsOf(slotMap, plugsFile, catalog, { live: true, from: "opz", at: state.device.readAt });
  }
  if (state.lastSetup) {
    const { slotMap, plugsFile, from, at } = state.lastSetup;
    return slotsOf(slotMap, plugsFile, catalog, { live: false, from, at });
  }
  const latest = state.backups[0];
  if (!latest) return null;
  const cells = new Map<number, KeyCell[]>();
  for (const t of latest.manifest.summary.tracks)
    cells.set(
      t.index,
      t.cells.map((c) => ({ ...c, name: c.origin === "te" ? teDisplayName(c.name) : c.name })),
    );
  return { cells, live: false, from: "backup", at: latest.createdAt, plugs: null };
}

function slotsOf(
  slotMap: SlotMap,
  plugsFile: PlugsFile,
  catalog: readonly CatalogEntry[],
  seen: Pick<CurrentSlots, "live" | "from" | "at">,
): CurrentSlots {
  const entry = (id: number) => catalog.find((e) => e.manifest.plug.id === id);
  const grid = slotGrid(slotMap, plugsFile, (id) => entry(id)?.manifest);
  const updates = new Map(
    seen.live
      ? outdatedEngines(plugsFile, catalog).map((o) => [o.entry.manifest.plug.id, { from: o.from, to: o.to }])
      : [],
  );
  const cells = new Map<number, KeyCell[]>();
  grid.forEach((row, track) => {
    cells.set(
      track,
      row.map((c) => {
        const update = c.plugId === null ? undefined : updates.get(c.plugId);
        const icon =
          c.plugId === null ? undefined : (entry(c.plugId)?.icon ?? (c.plug ? teIcon(c.plug.engine) : undefined));
        return {
          slot: c.slot,
          plugId: c.plugId,
          name: c.name,
          origin: c.origin,
          ...(icon ? { icon } : {}),
          ...(update ? { update } : {}),
        };
      }),
    );
  });
  return { ...seen, cells, plugs: plugsFile };
}

/**
 * What one slot may take: clear it, a zoon or community engine made for it, or a plug already on the OP-Z that fits
 * it.
 */
export function slotOptions(
  track: number,
  slot: number,
  current: CurrentSlots | null,
  catalog: readonly CatalogEntry[],
): SlotOptions {
  const cell = current?.cells.get(track)?.find((c) => c.slot === slot) ?? null;
  if (lockedSlot(track, slot)) return { clear: false, engines: [], community: [], sounds: [] };
  const holders =
    cell?.origin === "user-sample"
      ? [...(current?.cells.values() ?? [])].flat().filter((c) => c.plugId === cell.plugId).length
      : 0;
  return {
    clear: cell !== null && cell.plugId !== null,
    engines: catalog.filter((e) => !e.community && engineSlotProblem(e.manifest, track, slot) === null),
    community: catalog.filter((e) => e.community && engineSlotProblem(e.manifest, track, slot) === null),
    sounds: current?.plugs ? deviceSounds(track, slot, cell?.plugId ?? null, current, current.plugs) : [],
    ...(holders === 1 ? { lastOfSample: true } : {}),
  };
}

/**
 * TE's engines (one per engine) and kits (one per file) that may go in the slot, each kit on the drum track it is made
 * for, but for the packs TE's app hides too, and the samples zoon gave its engines (sample plugs). The tape and master
 * plugs stay in their slot 1, your own samples where they are, zoon engines come from the catalog.
 */
function deviceSounds(
  track: number,
  slot: number,
  hereId: number | null,
  current: CurrentSlots,
  plugs: PlugsFile,
): SoundOption[] {
  const used = new Set([...current.cells.values()].flatMap((row) => row.map((c) => c.plugId)));
  const key = (p: DevicePlug) => (p.samples ? `pack:${p.samples}` : `engine:${teSound(p.engine)?.engine}`);
  const here = plugs.plugs.find((p) => p.id === hereId);
  const picked = new Map<string, DevicePlug>();
  for (const p of plugs.plugs) {
    const te = teSound(p.engine);
    const zoonSample = isZoonSamplePlug(p);
    if (!zoonSample && (!te || te.kind === "tape" || te.kind === "master" || isUserSample(p) || isZoonPlugId(p.id)))
      continue;
    if (isHiddenTePack(p.samples)) continue;
    if (plugSlotProblem(p, track, slot) !== null || (here && key(here) === key(p))) continue;
    const other = picked.get(key(p));
    // one per engine or pack: the plug the OP-Z already uses, else the first listed
    if (!other || (used.has(p.id) && !used.has(other.id))) picked.set(key(p), p);
  }
  const options = [...picked.values()].map((p) => {
    const te = teSound(p.engine);
    const icon = teIcon(p.engine);
    const option: SoundOption = {
      plugId: p.id,
      name: plugName(p.id, p),
      type: p.samples ? (te?.kind === "drum" ? "drum kit" : "sample") : (te?.type ?? ""),
      origin: plugOrigin(p.id, p) === "te" ? "te" : "other",
      ...(icon ? { icon } : {}),
    };
    return { option, pack: p.samples !== "" };
  });
  options.sort((a, b) => Number(a.pack) - Number(b.pack) || a.option.name.localeCompare(b.option.name));
  return options.map((o) => o.option);
}
