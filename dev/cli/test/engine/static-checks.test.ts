import { describe, expect, it } from "vitest";
import { crashCases, cycleCases, notePitch, paramWord } from "../../src/engine/cases.ts";
import { parseListing, staticChecks } from "../../src/engine/static-checks.ts";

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

  it("plays synths up to the top notes and past Nyquist", () => {
    const pitch = cycleCases("synth").filter((c) => c.group === "pitch");
    expect(Math.max(...pitch.flatMap((c) => c.notes))).toBe(127);
    expect(pitch.some((c) => c.pitch.some((p) => p > 0x7fffffff))).toBe(true);
    expect(pitch.some((c) => c.stream?.some((r) => r[18] !== r[19]))).toBe(true);
  });
});
