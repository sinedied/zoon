/**
 * Put one sample pack in a slot of the OP-Z's content-mode disk (`samplepacks/<n-track>/<slot>/`): the OP-Z imports
 * it as your own sample when the disk is ejected (dev/docs/content.md § Content-mode disk). Planned from the disk as
 * it is, shown before it runs, each file read back: the same rules as a restore's samples. A pack that would push one
 * of your samples out of every slot is refused (the OP-Z deletes it), another pack in the slot is replaced (it stays
 * on the OP-Z).
 */

import { bytesEqual, utf8 } from "../bytes.ts";
import { crc32 } from "../crc32.ts";
import type { ProgressFn } from "../device.ts";
import { type DiskDir, getDir, listDir, readDiskFile, removeDiskFile } from "../disk.ts";
import { fileStem, isUserSample, type PlugsFile } from "../formats/settings.ts";
import { type DiskRestorePlan, type DiskRestoreResult, runDiskRestore } from "../restore.ts";
import { tePack } from "../tesounds.ts";
import { SAMPLE_FOLDER_TRACKS, sampleSlotFolder } from "../trackrules.ts";
import { SLOTS_PER_TRACK, TRACKS } from "../tracks.ts";

export type PackKind = "drum" | "synth";

/** Who a pack in a slot folder belongs to: your sample, a pack that stays on the OP-Z (TE's or another's), or unknown. */
export type DiskPackOwner = "user" | "pack" | "unknown";

export interface DiskSlot {
  track: number;
  /** 1–10. */
  slot: number;
  /** The pack's file name (without a leading `~`), or null for an empty slot. */
  file: string | null;
  /** What it is called: TE's name for their packs, else the file's stem. */
  label: string;
  owner: DiskPackOwner | null;
  /** The pack sits in another slot too (the disk shows it here as a 0-byte `~name`). */
  pointer: boolean;
}

export interface DiskSamplePlan extends DiskRestorePlan {
  /** Where the pack goes. */
  path: string;
}

/** Tracks a kind of pack goes on: drum kits on kick … sample, synth samples on bass … chord. */
export function packTracks(kind: PackKind): number[] {
  return kind === "drum" ? [0, 1, 2, 3] : [4, 5, 6, 7];
}

/**
 * The pack's file name: its name made safe, then 6 hex digits of its CRC. A changed pack gets a new name, which the
 * OP-Z needs (a name it already has is assigned as it is, not imported again); the same pack keeps its name.
 */
export function diskSampleName(name: string, data: Uint8Array): string {
  const stem =
    name
      .normalize("NFKD")
      .replace(/[^A-Za-z0-9 _-]+/g, "-")
      .replace(/\s+/g, " ")
      .replace(/-{2,}/g, "-")
      .replace(/^[\s-]+|[\s-]+$/g, "")
      .slice(0, 40) || "zoon";
  return `${stem}-${crc32(data).toString(16).padStart(8, "0").slice(0, 6)}.aif`;
}

const userIdOf = (name: string) => crc32(utf8(`samplepacks/user/${name}`));

function ownerOf(name: string, plugs: PlugsFile | null): DiskPackOwner {
  if (plugs) {
    const id = userIdOf(name);
    if (plugs.plugs.some((p) => p.id === id && isUserSample(p))) return "user";
    if (plugs.plugs.some((p) => p.samples && !isUserSample(p) && p.samples.endsWith(`/${name}`))) return "pack";
    return "unknown";
  }
  return tePack(name) ? "pack" : "unknown";
}

async function folderFiles(disk: DiskDir, folder: string): Promise<string[]> {
  const dir = await getDir(disk, folder);
  if (dir === null) return [];
  return (await listDir(dir)).filter((e) => e.kind === "file" && !e.name.startsWith(".")).map((e) => e.name);
}

async function isOpzDisk(disk: DiskDir): Promise<boolean> {
  for (const folder of ["projects", "samplepacks", "config"]) if ((await getDir(disk, folder)) === null) return false;
  return true;
}

const notOpzDisk = (disk: DiskDir) =>
  `"${disk.name}" is not the OP-Z disk. Switch the OP-Z on while holding track (content mode), then pick its top folder, usually called OP-Z.`;

/** What the slots of the tracks a kind of pack goes on hold, as the disk shows them. */
export async function readDiskSlots(disk: DiskDir, kind: PackKind, plugs: PlugsFile | null): Promise<DiskSlot[]> {
  if (!(await isOpzDisk(disk))) throw new Error(notOpzDisk(disk));
  const slots: DiskSlot[] = [];
  for (const track of packTracks(kind)) {
    for (let slot = 1; slot <= SLOTS_PER_TRACK; slot++) {
      const files = await folderFiles(disk, sampleSlotFolder(track, slot));
      const raw = files[0] ?? null;
      const pointer = raw?.startsWith("~") ?? false;
      const file = raw === null ? null : pointer ? raw.slice(1) : raw;
      slots.push({
        track,
        slot,
        file,
        label: file === null ? "" : (tePack(file)?.name ?? fileStem(file)),
        owner: file === null ? null : ownerOf(file, plugs),
        pointer,
      });
    }
  }
  return slots;
}

/** A pack and the slot it goes in. */
export interface DiskSampleItem {
  track: number;
  /** 1–10. */
  slot: number;
  pack: { name: string; data: Uint8Array; kind: PackKind };
}

export interface DiskSamplesPlan extends DiskRestorePlan {
  /** Where each item goes, in their order. */
  paths: string[];
}

/**
 * Plan writing packs into slot folders, all at once. `plugs` is the plug list last read from this OP-Z (null if none:
 * every pack the app can't name is then taken for your own). Blocked when the disk isn't the OP-Z's, a track doesn't
 * take that kind of pack, two packs go in one slot, or a sample of yours would be left in no slot once every pack is
 * written (the OP-Z deletes it). Another pack in a slot is replaced (it stays on the OP-Z).
 */
export async function planDiskSamples(
  disk: DiskDir,
  items: DiskSampleItem[],
  plugs: PlugsFile | null,
): Promise<DiskSamplesPlan> {
  const targets = items.map((it) => {
    const folder = sampleSlotFolder(it.track, it.slot);
    return { ...it, folder, name: diskSampleName(it.pack.name, it.pack.data) };
  });
  const paths = targets.map((t) => `${t.folder}/${t.name}`);
  const plan: DiskSamplesPlan = { paths, writes: [], unchanged: [], warnings: [], blocked: [] };
  if (!(await isOpzDisk(disk))) {
    plan.blocked.push(notOpzDisk(disk));
    return plan;
  }
  const where = (t: { track: number; slot: number }) => `${TRACKS[t.track]!.label} slot ${t.slot}`;
  const folders = new Set<string>();
  for (const t of targets) {
    if (!packTracks(t.pack.kind).includes(t.track)) {
      plan.blocked.push(
        t.pack.kind === "drum"
          ? `A drum kit goes on kick, snare, perc or sample, not on ${TRACKS[t.track]!.label}.`
          : `A synth sample goes on bass, lead, arp or chord, not on ${TRACKS[t.track]!.label}.`,
      );
    }
    if (folders.has(t.folder)) plan.blocked.push(`Two samples go in ${where(t)}: pick one slot each.`);
    folders.add(t.folder);
  }
  if (plan.blocked.length) return plan;
  // a pack stays in a slot when its file sits in a folder this write leaves alone, or is written (`~name` pointers
  // don't count: the file they point to must stay)
  const survivors = new Set<string>(targets.map((t) => t.name));
  for (let t = 0; t < SAMPLE_FOLDER_TRACKS; t++) {
    for (let s = 1; s <= SLOTS_PER_TRACK; s++) {
      const other = sampleSlotFolder(t, s);
      if (folders.has(other)) continue;
      for (const n of await folderFiles(disk, other)) if (!n.startsWith("~")) survivors.add(n);
    }
  }
  for (const [i, t] of targets.entries()) {
    const path = paths[i]!;
    const names = await folderFiles(disk, t.folder);
    const others = names.filter((n) => n !== t.name);
    if (others.length === 0 && names.includes(t.name)) {
      const existing = await readDiskFile(disk, path);
      if (existing !== null && bytesEqual(existing, t.pack.data)) {
        plan.unchanged.push(path);
        continue;
      }
    }
    for (const other of others) {
      if (other.startsWith("~") || survivors.has(other)) continue;
      const owner = ownerOf(other, plugs);
      const label = tePack(other)?.name ?? fileStem(other);
      if (owner === "pack") {
        plan.warnings.push(`${where(t)}: "${label}" there is replaced. It stays on the OP-Z for another slot.`);
        continue;
      }
      plan.blocked.push(
        `${where(t)} holds ${owner === "user" ? "your sample" : "a sample zoon doesn't know,"} "${label}", in no ` +
          "other slot: the OP-Z would delete it. Pick another slot, or move it to a free one first.",
      );
    }
    plan.writes.push({ path, data: t.pack.data, kind: "user-sample", replaces: others.map((o) => `${t.folder}/${o}`) });
  }
  return plan;
}

/** Plan writing one pack into one slot folder: `planDiskSamples` for one item. */
export async function planDiskSample(
  disk: DiskDir,
  target: { track: number; slot: number },
  pack: { name: string; data: Uint8Array; kind: PackKind },
  plugs: PlugsFile | null,
): Promise<DiskSamplePlan> {
  const plan = await planDiskSamples(disk, [{ ...target, pack }], plugs);
  return { ...plan, path: plan.paths[0]! };
}

/**
 * Write planned packs, each read back (put back as it was on a difference: OpzVerifyError), then remove the
 * AppleDouble files macOS may leave beside them (the OP-Z would take one for a second pack in the slot).
 */
export async function writeDiskSamples(
  disk: DiskDir,
  plan: DiskRestorePlan,
  options: { onProgress?: ProgressFn } = {},
): Promise<DiskRestoreResult> {
  const result = await runDiskRestore(disk, plan, options);
  for (const w of plan.writes) {
    const folder = w.path.slice(0, w.path.lastIndexOf("/"));
    const shadow = `${folder}/._${w.path.slice(folder.length + 1)}`;
    if (await removeDiskFile(disk, shadow)) result.removed.push(shadow);
  }
  return result;
}

/** Write one planned pack: `writeDiskSamples`. */
export const writeDiskSample = writeDiskSamples;
