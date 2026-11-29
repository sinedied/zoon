import { describe, expect, it } from "vitest";
import { estimate, issueSlots, parseListing } from "../../src/engine/estimate.ts";

// A renderFX in Ghidra's listing: setup, a 64-iteration loop holding a 4-iteration loop, a loop counted by a register,
// and a parallel bundle (its "_" sub-instructions issue with the 32-bit one).
const LISTING = `
81000000 2 LINK 0x0 | FALL_THROUGH
81000002 4 LoopSetup LSETUP (0x81000016) LC1 = 0x40 | FALL_THROUGH
81000006 4 NOP32 | FALL_THROUGH
8100000a 2 _LdM32bitToDreg R0 = [P0] | FALL_THROUGH
8100000c 2 _LdM32bitToDreg R1 = [P1] | FALL_THROUGH
8100000e 4 LoopSetup LSETUP (0x81000014) LC0 = 0x4 | FALL_THROUGH
81000012 2 AddSub32 R0 = R0 + R1 | FALL_THROUGH
81000014 2 Mult R2 = R0 * R1 | FALL_THROUGH
81000016 2 StDregToM32bit [P2++] = R2 | CONDITIONAL_COMPUTED_JUMP
81000018 4 LoopSetup LSETUP(0x8100001c,0x8100001e) LC0 = P1 | FALL_THROUGH
8100001c 2 StDregToM32bit [P3++] = R0 | FALL_THROUGH
8100001e 2 StDregToM32bit [P3++] = R1 | CONDITIONAL_COMPUTED_JUMP
81000020 2 RTS | TERMINATOR
81000100 2 RTS | TERMINATOR
`;

describe("estimate", () => {
  const ins = parseListing(LISTING);

  it("reads the listing and counts a bundle as one issue slot", () => {
    expect(ins).toHaveLength(14);
    expect(issueSlots(ins.slice(2, 5))).toBe(1);
  });

  it("multiplies nested loops and leaves register counts out", () => {
    const e = estimate(ins, 0x81000000, 0x81000100);
    expect(e.loops.map((l) => l.countText)).toEqual(["0x40", "P1"]);
    const [outer, cleared] = e.loops;
    expect(outer!.children).toHaveLength(1);
    expect(outer!.children[0]!.cost).toBe(4 * 2);
    // own: NOP32 bundle 1, the inner LSETUP 1, the store 1 = 3, plus the inner loop's 8, 64 times
    expect(outer!.ownSlots).toBe(3);
    expect(outer!.cost).toBe(64 * (3 + 8));
    expect(cleared!.cost).toBeNull();
    // outside: LINK, the outer LSETUP, the register loop's LSETUP, RTS
    expect(e.outside).toBe(4);
    expect(e.perCall).toBe(4 + 64 * 11);
  });

  it("ignores what lies outside the range", () => {
    expect(estimate(ins, 0x81000100, 0x81000200).loops).toEqual([]);
  });
});
