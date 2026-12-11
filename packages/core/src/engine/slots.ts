/**
 * OP-Z memory slots: the fixed address windows engines are linked into. Policy and evidence:
 * dev/sdk/memory-slots.md (a test keeps the tables there equal to the constants here).
 */

export type SlotClassKb = 50 | 10 | 5;

export interface SlotWindow {
  slot: number;
  /** First byte of the window (the export table goes there). */
  base: number;
  /** Window size in bytes. */
  size: number;
  classKb: SlotClassKb;
}

/** The OS's three slot classes. The 5 KB formula continues past 89 (one byte: 0–255), which is not proven safe. */
export const SLOT_CLASSES: ReadonlyArray<{ first: number; last: number; base: number; size: number; kb: SlotClassKb }> =
  [
    { first: 0, last: 7, base: 0x81b00000, size: 0xc800, kb: 50 },
    { first: 8, last: 57, base: 0x81b64000, size: 0x2800, kb: 10 },
    { first: 58, last: 255, base: 0x81be1000, size: 0x1400, kb: 5 },
  ];

/** Slots above this one have never run an engine on hardware: never allocate them. */
export const MAX_SAFE_SLOT = 89;

/** Slots taken by teenage engineering's engines (by device file name). Never use them. */
export const TE_SLOTS: Readonly<Record<number, string>> = {
  4: "ep",
  9: "tapetwo",
  10: "sampleplayergain",
  13: "fm003b",
  16: "saw013a",
  18: "organ",
  27: "analoga",
  59: "chord",
  60: "chorus",
  61: "delay",
  62: "digital",
  66: "reverb",
  68: "synthsampler",
  70: "volt",
  77: "electric",
  78: "dist",
  79: "crush",
  82: "ministringshort",
  83: "cluster",
  88: "chorus2",
  89: "fdnreverb",
};

/**
 * teenage engineering's unreleased engines, registered on some units only (seen on a 1.2.45 unit, in
 * system/content/ too, so a factory reset puts them back). Shared with zoon only when unavoidable: see
 * sharedSlotProblem.
 */
export const TE_UNRELEASED_SLOTS: Readonly<Record<number, string>> = { 1: "bode", 2: "dxfm", 3: "lead", 17: "fmedit2" };

/**
 * Why engine `name` must not share `slot` with a TE unreleased engine, or null. Registered engines load at boot in
 * the order of their paths and the later one keeps the window [code]: a zoon engine whose path sorts before the TE
 * engine's is overwritten by it.
 */
export function sharedSlotProblem(slot: number, name: string): string | null {
  const te = TE_UNRELEASED_SLOTS[slot];
  if (te === undefined || `engines/${name}.engine` > `engines/${te}.engine`) return null;
  return (
    `memory slot ${slot} holds teenage engineering's unreleased ${te} on some units: it loads after ${name} and ` +
    `overwrites it. Pick another slot, or a name that sorts after ${te}`
  );
}

/** zoon's own slots per class, in allocation order (top down): the slots TE_UNRELEASED_SLOTS shares come last. */
export const ZOON_SLOTS: Readonly<Record<SlotClassKb, readonly number[]>> = {
  50: [7, 6, 5, 3, 2, 1],
  10: [
    57, 56, 55, 54, 53, 52, 51, 50, 49, 48, 47, 46, 45, 44, 43, 42, 41, 40, 39, 38, 37, 36, 35, 34, 33, 32, 31, 30, 29,
    28, 26, 25, 24, 23, 22, 21, 20, 19, 15, 14, 12, 11, 8, 17,
  ],
  5: [87, 86, 85, 84, 81, 80, 76, 75, 74, 73, 72, 71, 69, 67, 65, 64, 63, 58],
};

export function slotClassOf(slot: number): SlotClassKb {
  return slot <= 7 ? 50 : slot <= 57 ? 10 : 5;
}

/** The address window of a slot (0–255). Throws a RangeError for anything else. */
export function slotWindow(slot: number): SlotWindow {
  if (!Number.isInteger(slot) || slot < 0 || slot > 255) {
    throw new RangeError(`memory slot ${slot}: must be an integer 0–255 (256 and up alias 0–255 on the device)`);
  }
  const c = SLOT_CLASSES.find((k) => slot <= k.last)!;
  return { slot, base: c.base + (slot - c.first) * c.size, size: c.size, classKb: c.kb };
}

/** The slot (0–89) whose window holds every [address, length] range, preferring one whose base is the lowest address. */
export function inferSlot(ranges: ReadonlyArray<readonly [number, number]>): number | null {
  if (ranges.length === 0) return null;
  const lo = Math.min(...ranges.map(([a]) => a));
  const hi = Math.max(...ranges.map(([a, n]) => a + n));
  let best: number | null = null;
  for (let slot = 0; slot <= MAX_SAFE_SLOT; slot++) {
    const w = slotWindow(slot);
    if (w.base <= lo && hi <= w.base + w.size) {
      if (w.base === lo) return slot;
      best ??= slot;
    }
  }
  return best;
}

/**
 * Why zoon must not put an engine in this slot, or null when the slot is one zoon may use. Only safety rules
 * (TE, unproven or aliasing slots, slot 0); the allocation table decides which zoon engine owns it.
 */
export function slotProblem(slot: number): string | null {
  if (!Number.isInteger(slot) || slot < 0) return `memory slot ${slot} is not a slot number`;
  if (slot > 255) return `memory slot ${slot} aliases slot ${slot % 256} on the device (one byte)`;
  if (slot > MAX_SAFE_SLOT) return `memory slot ${slot} is above ${MAX_SAFE_SLOT}: not proven safe on hardware`;
  if (slot === 0) return "memory slot 0 is where a definition without a memory slot lands: never use it";
  const te = TE_SLOTS[slot];
  if (te) return `memory slot ${slot} is used by teenage engineering's ${te} engine`;
  return null;
}
