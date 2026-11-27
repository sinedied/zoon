import { demoState, FakeOpz, Opz } from "@zoon/core";
import { describe, expect, it } from "vitest";
import command, { sendVerboseLog } from "../../src/commands/verbose-log.ts";

describe("opz verbose-log", () => {
  it("sends the whitelisted text command and nothing else", async () => {
    const fake = new FakeOpz(demoState(), { latencyMs: 0 });
    const opz = new Opz(fake.transport());
    expect(await sendVerboseLog(opz, true)).toMatch(/^sent enable-verbose-log/);
    expect(fake.verboseLog).toBe(true);
    expect(await sendVerboseLog(opz, false)).toBe("sent disable-verbose-log");
    expect(fake.verboseLog).toBe(false);
    expect(fake.log.filter((l) => l.startsWith("text command"))).toEqual([
      "text command enable-verbose-log",
      "text command disable-verbose-log",
    ]);
  });

  it("asks for on or off before opening anything", async () => {
    expect(await command.run([])).toBe(2);
    expect(await command.run(["maybe"])).toBe(2);
  });
});
