/**
 * Static cycle estimates of an engine binary from its disassembly (opz estimate): for engines the GNU simulator can't
 * run, such as TE's, which use Blackfin+ instructions. Ghidra (with the Blackfin+ extension) writes the listing
 * (packages/cli/ghidra/DumpListing.java); this module finds renderFX's hardware loops and counts issue slots: one per
 * instruction or parallel bundle, i.e. one cycle each, with no stalls (a floor, like `opz cycles`).
 */

export interface ListedInstruction {
  addr: number;
  length: number;
  text: string;
  flow: string;
}

/** A hardware loop (LSETUP) inside the analysed range. */
export interface HwLoop {
  /** Address of the LSETUP instruction. */
  setup: number;
  counter: string;
  /** The count as written: a number, or a register (unknown statically). */
  count: number | null;
  countText: string;
  start: number;
  end: number;
  /** Issue slots of the body, nested loops' bodies included once. */
  slots: number;
  /** Issue slots of the body without the bodies of loops nested in it. */
  ownSlots: number;
  children: HwLoop[];
  /** Issue slots per run of the loop: count x (own slots + nested loops' cost); null when a count is unknown. */
  cost: number | null;
}

export interface Estimate {
  instructions: number;
  slots: number;
  /** Issue slots outside every loop: run at most once per call. */
  outside: number;
  /** Top-level loops (nested ones in `children`). */
  loops: HwLoop[];
  /** Upper bound per call: everything outside the loops plus every top-level loop with a known count. */
  perCall: number;
}

/** Parse DumpListing.java's output. */
export function parseListing(text: string): ListedInstruction[] {
  const out: ListedInstruction[] = [];
  for (const line of text.split("\n")) {
    const m = /^([0-9a-f]{8}) (\d+) (.*) \| (\S+)\s*$/.exec(line);
    if (m) out.push({ addr: Number.parseInt(m[1]!, 16), length: Number(m[2]), text: m[3]!.trim(), flow: m[4]! });
  }
  return out;
}

/** One issue slot per instruction, none for the "_" sub-instructions of a parallel bundle. */
export const issueSlots = (xs: readonly ListedInstruction[]) => xs.filter((x) => !x.text.startsWith("_")).length;

const LSETUP = /LSETUP\s*\(\s*(?:0x([0-9a-f]+)\s*,\s*)?0x([0-9a-f]+)\s*\)\s*(LC\d)\s*=\s*([^|]+?)\s*$/i;

/** renderFX's (or render's) loops between `lo` and `hi` and the per-call estimate. */
export function estimate(ins: readonly ListedInstruction[], lo: number, hi: number): Estimate {
  const body = ins.filter((i) => i.addr >= lo && i.addr < hi);
  const all: HwLoop[] = [];
  for (const i of body) {
    const m = LSETUP.exec(i.text);
    if (!m) continue;
    const start = m[1] ? Number.parseInt(m[1], 16) : i.addr + i.length;
    const end = Number.parseInt(m[2]!, 16);
    const countText = m[4]!.trim();
    const n = /^(0x[0-9a-f]+|\d+)$/i.test(countText) ? Number(countText) : null;
    const inner = body.filter((x) => x.addr >= start && x.addr <= end);
    all.push({
      setup: i.addr,
      counter: m[3]!,
      count: n,
      countText,
      start,
      end,
      slots: issueSlots(inner),
      ownSlots: 0,
      children: [],
      cost: null,
    });
  }
  const inside = (outer: HwLoop, l: HwLoop) => l !== outer && l.setup >= outer.start && l.setup <= outer.end;
  const parent = new Map<HwLoop, HwLoop>();
  for (const l of all) {
    const outers = all.filter((o) => inside(o, l)).sort((a, b) => a.end - a.start - (b.end - b.start));
    if (outers[0]) {
      parent.set(l, outers[0]);
      outers[0].children.push(l);
    }
  }
  const cost = (l: HwLoop): number | null => {
    l.ownSlots = l.slots - l.children.reduce((n, c) => n + c.slots, 0);
    const kids = l.children.map(cost);
    if (l.count === null || kids.some((k) => k === null)) return (l.cost = null);
    return (l.cost = l.count * (l.ownSlots + kids.reduce<number>((n, k) => n + (k ?? 0), 0)));
  };
  const top = all.filter((l) => !parent.has(l));
  for (const l of top) cost(l);
  const covered = (a: number) => top.some((l) => a >= l.start && a <= l.end);
  const outside = issueSlots(body.filter((x) => !covered(x.addr)));
  return {
    instructions: body.length,
    slots: issueSlots(body),
    outside,
    loops: top,
    perCall: outside + top.reduce((n, l) => n + (l.cost ?? 0), 0),
  };
}
