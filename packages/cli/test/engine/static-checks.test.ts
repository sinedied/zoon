import { describe, expect, it } from "vitest";
import { POOL_WRITE_MAX, poolLine, poolWriteOver } from "../../src/commands/cycles.ts";
import { crashCases, cycleCases, notePitch, paramWord } from "../../src/engine/cases.ts";
import { DEFINE_RE } from "../../src/engine/device.ts";
import type { PoolTraffic } from "../../src/engine/sim.ts";
import { HANG_TRAP_MAX, hangTraps, parseListing, staticChecks } from "../../src/engine/static-checks.ts";

const listing = `
build/x.elf:     file format elf32-bfin

Disassembly of section .text:

81be1038 <_render>:
81be1038:\t00 e8 03 00 \tLINK 0xc;\t\t/* (12) */
81be103c:\ted 05       \t[--SP] = (R7:5, P5:5);
81be103e:\t00 e3 10 00 \tCALL 0x81be105e <_helper>;
81be1042:\t42 e1 00 00 \tR2.H = 0x0;
81be1046:\t01 e8 00 00 \tUNLINK;
81be104a:\t10 00       \tRTS;

81be105e <_helper>:
81be105e:\tc4 04       \t[--SP] = (P5:4);
81be1060:\t00 e3 08 00 \tCALL 0x81be1070 <___divsi3>;
81be1064:\t00 e1 00 00 \tL0 = R0;
81be1068:\t10 00       \tRTS;

81be1070 <___divsi3>:
81be1070:\t10 00       \tRTS;

81be1072 <_onNoteOn>:
81be1072:\t11 00       \tEXCPT 0x1;
81be1074:\t10 00       \tRTS;
`;

describe("static checks", () => {
  it("parses the functions of a listing", () => {
    const f = parseListing(listing);
    expect([...f.keys()]).toEqual(["render", "helper", "__divsi3", "onNoteOn"]);
    expect(f.get("render")).toHaveLength(6);
  });

  it("finds forbidden instructions, L writes, divisions and the stack per entry point", () => {
    const r = staticChecks(listing);
    expect(r.stack.render).toBe(12 + 8 + 4 * 4 + 2 * 4); // LINK 12 (+ RETS, FP), four registers, then helper's two
    expect(r.stack.onNoteOn).toBe(0);
    expect(r.divisions).toEqual({ helper: ["__divsi3"] });
    expect(r.findings.find((f) => f.check === "instruction")?.function).toBe("onNoteOn");
    expect(r.findings.find((f) => f.check === "L register")?.level).toBe("warning");
  });
});

/** A function's listing: `pre`, then a hardware loop over `loop`, then RTS, 4 bytes an instruction. */
function loopListing(pre: string[], loop: string[]): string {
  const base = 0x81b58000;
  const hex = (k: number) => (base + 4 * k).toString(16);
  const start = pre.length + 1;
  const insns = [
    ...pre,
    `LSETUP(0x${hex(start)} <_f+0x${(4 * start).toString(16)}>, 0x${hex(start + loop.length - 1)} <_f>) LC1 = P1;`,
    ...loop,
    "RTS;",
  ];
  return [`${base.toString(16)} <_f>:`, ...insns.map((x, k) => `${hex(k)}:\t00 00 00 00 \t${x}`)].join("\n");
}

describe("hang trap", () => {
  const slot7 = { base: 0x81b57000, size: 0xc800 };
  const stackStore = ["P3 = SP;", "P3 += 0xc;"];
  // nioh v12's 3-bit levels: a table in the slot scaled into a local array
  const levels = ["R0.L = W[I2++];", "R0 = R0.L * R6.L;", "R0 >>>= 0x11;", "W[P3++] = R0;"];
  const table = ["I2.H = 0x81b6;", "I2.L = 0x377c;"];

  it("finds a short table loop with a multiply that ends on a store to the stack", () => {
    const f = hangTraps(loopListing([...table, ...stackStore], levels), slot7);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: "error", check: "hang trap", function: "f" });
  });

  it("follows a table's base through an index, to a pointer argument", () => {
    // fuse v11's fx_point: P2 = the table + an index, P5 = the caller's array
    const pre = ["P1.H = 0x81b6;", "P1.L = 0x5604;", "P2 = P1 + (P2 << 0x2);", "P5 = P0;", "P1 = 0x6 (X);"];
    const loop = ["R2 = W[P2++] (X);", "R0 = W[P2 + 0xa] (X);", "R0 = R0 - R2;", "R0 *= R1;", "[P5++] = R0;"];
    expect(hangTraps(loopListing(pre, loop), slot7)).toHaveLength(1);
  });

  it("leaves the loops that play: stores in parallel, into the slot, from the stack, long ones", () => {
    const parallel = [
      "R2 = (A0 = R0.H * R6.L) || R1 = [I1++] || R0 = [I2++];",
      "R6 = R6 + R2 (S) || [I3++] = R6 || NOP;",
    ];
    const intoSlot = ["P3.H = 0x81b6;", "P3.L = 0x3c70;"];
    const fromStack = ["R0 = W[P3--] (X);", "R0 = R0.L * R0.L;", "R0 >>= 0x10;", "W[P3] = R0;"];
    const long = [...Array(HANG_TRAP_MAX - levels.length + 1).fill("R1 = R1 + R1;"), ...levels];
    for (const [pre, loop] of [
      [[...table, "I3 = R0;"], parallel],
      [[...table, ...intoSlot], levels],
      [stackStore, fromStack],
      [[...table, ...stackStore], long],
      [[...table, ...stackStore], levels.filter((x) => !x.includes("*"))],
    ])
      expect(hangTraps(loopListing(pre!, loop!), slot7), loop!.join(" ")).toEqual([]);
  });
});

describe("bench cases", () => {
  it("computes pitch and parameter words as the OS does", () => {
    expect(notePitch(60)).toBe(0x184cbb7);
    expect(paramWord(0)).toBe(0);
    expect(paramWord(255)).toBe(0x7fffffff);
    expect(paramWord(128)).toBe(0x40404040);
  });

  it("builds well-formed cases for each kind", () => {
    for (const kind of ["synth", "drum", "fx"] as const) {
      const cases = [
        ...cycleCases(kind),
        ...crashCases(kind, [{ slot: 0, index: 0, name: "p", values: new Array(18).fill(0) }]),
      ];
      for (const c of cases) {
        expect(c.params, c.name).toHaveLength(18);
        expect(c.pitch).toHaveLength(c.notes.length);
        expect(c.notes.length).toBeLessThanOrEqual(24);
        expect(c.blocks).toBeGreaterThan(c.warmup);
        for (const row of c.stream ?? []) expect(row).toHaveLength(20);
        if (kind === "fx") expect(c.track).toBe(8);
        if (kind === "drum") expect(c.pitch.every((p) => p === 1024)).toBe(true);
      }
      expect(cases.some((c) => c.group === "presets")).toBe(true);
      expect(cases.some((c) => c.group === "streams")).toBe(true);
      expect(cases.some((c) => c.group === "pitch")).toBe(kind === "synth");
    }
  });

  it("times effects at every FX key, on a random walk and waking from sleep", () => {
    for (const cases of [cycleCases("fx"), crashCases("fx", [])]) {
      const keys = cases.filter((c) => c.group === "keys").map((c) => c.fxKey);
      expect(keys).toEqual([...Array(24).keys()]);
      expect(cases.some((c) => c.group === "random" && (c.stream?.length ?? 0) > 0)).toBe(true);
      const wake = cases.find((c) => c.group === "wake")!;
      const [every, quiet] = wake.quiet!;
      expect(quiet).toBeGreaterThanOrEqual(1000); // a reverb's tail must die and the effect sleep before the next sound
      expect(quiet).toBeLessThan(every);
      expect(every).toBeLessThan(65536); // uint16_t in the device driver
    }
    for (const kind of ["synth", "drum"] as const)
      expect(cycleCases(kind).some((c) => c.fxKey !== undefined)).toBe(false);
  });

  it("zeroes an effect's pool under it near the end, front to back and at once, as a third STOP press does", () => {
    for (const cases of [cycleCases("fx"), cycleCases("fx", false, 11), crashCases("fx", [])]) {
      const wipes = cases.slice(-4, -2); // near the end: the input noise runs on across cases, the others keep theirs
      expect(wipes.map((c) => c.wipe?.[1])).toEqual([13, 1]);
      for (const c of wipes) {
        const [at, steps] = c.wipe!;
        expect(at).toBeGreaterThanOrEqual(c.warmup);
        expect(at + steps + 16).toBeLessThan(c.blocks); // renders after it: the rebuild and the sound coming back
      }
      expect([...cases.slice(0, -4), ...cases.slice(-2)].some((c) => c.wipe)).toBe(false);
    }
    expect([...cycleCases("synth"), ...cycleCases("drum")].some((c) => c.wipe)).toBe(false);
  });

  it("selects an effect's plug again while it plays, last, as switching plugs on a playing track does", () => {
    for (const [cases, master] of [
      [cycleCases("fx"), false],
      [cycleCases("fx", false, 11), true],
      [crashCases("fx", []), false],
    ] as const) {
      const switches = cases.slice(-2);
      for (const c of switches) {
        expect(c.reinit).toBeGreaterThan(0);
        expect(Math.floor((c.blocks - c.warmup) / c.reinit!)).toBeGreaterThanOrEqual(3); // several switches, renders after
        expect(c.loud ?? false).toBe(master);
      }
      expect(cases.slice(0, -2).some((c) => c.reinit)).toBe(false);
    }
    expect([...cycleCases("synth"), ...cycleCases("drum")].some((c) => c.reinit)).toBe(false);
  });

  it("fails an effect whose block writes a bulk of its pool, not one clearing it in init", () => {
    const pool = (max: number, init: number): PoolTraffic => ({
      key: 10,
      blocks: 64,
      memRequest: 262144,
      accesses: { median: 4650, max: 4729 },
      lines: { median: 381, max: 386 },
      written: { median: 6144, max, maxBlock: max > 20000 ? 0 : 1 },
      initWritten: init,
    });
    const clearing = pool(66432, 0); // space v9: 64 KB of its pool cleared in its first blocks
    const cleared = pool(8704, 249736); // space v10: cleared in init
    expect(poolWriteOver(clearing)).toBe(true);
    expect(poolWriteOver(cleared)).toBe(false);
    expect(poolWriteOver(pool(POOL_WRITE_MAX, 0))).toBe(false);
    expect(poolLine(clearing)).toMatch(/64\.9 KB at most in one block \(block 0 after init.*OVER/);
    expect(poolLine(cleared)).toMatch(/243\.9 KB in init; at most 16\.0 KB a block: ok/);
  });

  it("accepts only plain preprocessor defines", () => {
    for (const d of ["SPACE_METER", "SPACE_KEY=5", "X=-1"]) expect(DEFINE_RE.test(d), d).toBe(true);
    for (const d of ["", "1X", "A B", "A=$(rm)", "A=1 -DB", "-DA"]) expect(DEFINE_RE.test(d), d).toBe(false);
  });

  it("plays synths up to the top notes and past Nyquist", () => {
    const pitch = cycleCases("synth").filter((c) => c.group === "pitch");
    expect(Math.max(...pitch.flatMap((c) => c.notes))).toBe(127);
    expect(pitch.some((c) => c.pitch.some((p) => p > 0x7fffffff))).toBe(true);
    expect(pitch.some((c) => c.stream?.some((r) => r[18] !== r[19]))).toBe(true);
  });
});
