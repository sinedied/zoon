import { describe, expect, it } from "vitest";
import { ddrLoops } from "../../src/engine/static-checks.ts";
import { auditFindings, mergeAudits, traceAudit } from "../../src/engine/trace-audit.ts";

const SLOT = { base: 0x81be0000, size: 0x2000 };

/** A listing as objdump prints it: `[address, instruction]` rows under each function. */
function listing(funcs: Record<string, Array<[number, string]>>): string {
  return Object.entries(funcs)
    .map(([name, rows]) =>
      [
        `${rows[0]![0].toString(16)} <_${name}>:`,
        ...rows.map(([a, t]) => `${a.toString(16)}:\t00 00       \t${t};`),
      ].join("\n"),
    )
    .join("\n\n");
}

/** A trace: numbers are executed instructions, `[reg, value]` the register writes after the one before. */
function trace(steps: Array<number | [string, number]>): string[] {
  return steps.map((s) =>
    typeof s === "number"
      ? `insn:      0x${s.toString(16)}                     -x`
      : `reg:      0x80000000                     -wrote ${s[0]} = 0x${s[1].toString(16)}`,
  );
}

function audit(lst: string, steps: Array<number | [string, number]>) {
  const a = traceAudit(lst, SLOT);
  for (const l of trace(steps)) a.line(l);
  return auditFindings(a.finish());
}

/* a loop storing through P1, then `after` before the return */
const loop = (after: string[]) =>
  listing({
    fill: [
      [0x81be1000, "P1.H = 0x81be"],
      [0x81be1004, "P1.L = 0x1800"],
      [0x81be1008, "LSETUP(0x81be100c <_fill+0xc>, 0x81be100e <_fill+0xe>) LC1 = P0"],
      [0x81be100c, "R0 = R0 + R1"],
      [0x81be100e, "[P1++] = R0"],
      ...after.map((t, i) => [0x81be1010 + 2 * i, t] as [number, string]),
    ],
  });
const loopRun = (base: number, after: number) => [
  0x81be1000,
  ["P1", base & 0xffff0000] as [string, number],
  0x81be1004,
  ["P1", base] as [string, number],
  0x81be1008,
  0x81be100c,
  0x81be100e,
  ["P1", base + 4] as [string, number],
  0x81be100c,
  0x81be100e,
  ["P1", base + 8] as [string, number],
  ...Array.from({ length: after }, (_, i) => 0x81be1010 + 2 * i),
  0x80001000, // back in the OS (the bench's driver)
];

describe("trace audit: DDR loops", () => {
  it("fails a loop that stores to the slot with no CSYNC before it returns to the OS", () => {
    const f = audit(loop(["RTS"]), loopRun(0x81be1800, 1));
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: "error", check: "DDR loop", function: "fill" });
    expect(f[0]!.detail).toContain("the engine's slot");
  });

  it("passes it with a CSYNC after the loop", () => {
    expect(audit(loop(["CSYNC", "RTS"]), loopRun(0x81be1800, 2))).toEqual([]);
  });

  it("passes a loop that stores to L1 or L2 (the bench's stack, state and buffers)", () => {
    expect(audit(loop(["RTS"]), loopRun(0x80001800, 1))).toEqual([]);
  });

  it("names the FX pool", () => {
    const f = audit(loop(["RTS"]), loopRun(0x81000100, 1));
    expect(f[0]!.detail).toContain("the FX pool");
  });

  it("takes the caller's CSYNC before it returns to the OS (otoh's render), not a return to it without one", () => {
    const lst = (tail: string) =>
      `${loop(["RTS"])}\n\n${listing({
        render: [
          [0x81be1100, "CALL 0x81be1000 <_fill>"],
          [0x81be1104, tail],
          [0x81be1106, "RTS"],
        ],
      })}`;
    const run = [0x81be1100, ...loopRun(0x81be1800, 1).slice(0, -1), 0x81be1104, 0x81be1106, 0x80001000];
    expect(audit(lst("CSYNC"), run)).toEqual([]);
    const f = audit(lst("R0 = 0x0 (X)"), run);
    expect(f).toHaveLength(1);
    expect(f[0]!.detail).toContain("RTS at 0x81be1106 returns to the OS");
  });
});

const branchy = listing({
  br: [
    [0x81be1100, "CC = R0 == 0x0"],
    [0x81be1102, "IF CC JUMP 0x81be1108 <_br+0x8>"],
    [0x81be1104, "R1 = [P2 + 0x4]"],
    [0x81be1106, "RTS"],
    [0x81be1108, "R1 = 0x0 (X)"],
    [0x81be110c, "RTS"],
  ],
});
const taken = (p2: number) => [["P2", p2] as [string, number], 0x81be1100, 0x81be1102, 0x81be1108, 0x81be110c];

describe("trace audit: speculative loads", () => {
  it("fails a load on a branch's wrong side into SPI2 (P2 at its centre)", () => {
    const f = audit(branchy, taken(0x40404040));
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: "error", check: "speculative load", function: "br" });
    expect(f[0]!.detail).toContain("0x40404044, in the SPI2 flash");
  });

  it("warns on one outside L1, L2 and DDR, and passes a valid address", () => {
    expect(audit(branchy, taken(0x00c265db))[0]).toMatchObject({ level: "warning" });
    expect(audit(branchy, taken(0x08000100))).toEqual([]);
  });

  it("walks a return to its previous call site when it goes elsewhere", () => {
    const lst = listing({
      f: [
        [0x81be1200, "R0 = 0x1 (X)"],
        [0x81be1204, "RTS"],
      ],
      a: [
        [0x81be1300, "CALL 0x81be1200 <_f>"],
        [0x81be1304, "R1 = [P5 + 0x58]"],
        [0x81be1306, "RTS"],
      ],
      b: [
        [0x81be1400, "CALL 0x81be1200 <_f>"],
        [0x81be1404, "R2 = R1"],
        [0x81be1406, "RTS"],
      ],
    });
    const steps: Array<number | [string, number]> = [
      ["P5", 0x08000000],
      0x81be1300,
      0x81be1200,
      0x81be1204,
      0x81be1304,
      0x81be1306,
      0x80001000,
      ["P5", 0x40000000],
      0x81be1400,
      0x81be1200,
      0x81be1204,
      0x81be1404,
      0x81be1406,
      0x80001000,
    ];
    const f = audit(lst, steps);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: "error", function: "a" });
    expect(f[0]!.detail).toContain("the return at 0x81be1204");
  });

  it("merges runs, counting each site once", () => {
    const run = () => {
      const a = traceAudit(branchy, SLOT);
      for (const l of trace(taken(0x40404040))) a.line(l);
      return a.finish();
    };
    const m = mergeAudits([run(), run()]);
    expect(m.branches).toBe(2);
    expect(auditFindings(m)).toHaveLength(1);
    expect(auditFindings(m)[0]!.detail).toContain("(2 times)");
  });
});

describe("static DDR loop warning", () => {
  it("warns on a loop that stores to the engine's statics with no CSYNC after it", () => {
    const f = ddrLoops(loop(["RTS"]), SLOT);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: "warning", check: "DDR loop", function: "fill" });
  });

  it("passes it with a CSYNC before the return, and a loop storing elsewhere", () => {
    expect(ddrLoops(loop(["CSYNC", "RTS"]), SLOT)).toEqual([]);
    expect(ddrLoops(loop(["RTS"]).replace("P1.H = 0x81be", "P1.H = 0x8000"), SLOT)).toEqual([]);
  });

  it("takes a CSYNC in every caller after the call (otoh's render), not in only one", () => {
    const caller = (name: string, at: number, tail: string) =>
      listing({
        [name]: [
          [at, "CALL 0x81be1000 <_fill>"],
          [at + 4, tail],
          [at + 6, "RTS"],
        ],
      });
    const both = `${loop(["RTS"])}\n\n${caller("render", 0x81be1100, "CSYNC")}\n\n${caller("init", 0x81be1200, "CSYNC")}`;
    expect(ddrLoops(both, SLOT)).toEqual([]);
    expect(ddrLoops(both.replace(/CSYNC;(?![\s\S]*CSYNC)/, "NOP;"), SLOT)).toHaveLength(1);
  });
});
