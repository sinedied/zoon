import { describe, expect, it } from "vitest";
import { setVerboseLog, VERBOSE_LOG_CONTROL } from "../src/flows/verbose-log.ts";
import { AppController } from "../src/state/app.ts";

describe("verbose log (dev server only)", () => {
  it("is offered only where Vite says it is a dev build", () => {
    expect(VERBOSE_LOG_CONTROL).toBe(import.meta.env.DEV);
  });

  it("sends the verbose-log text commands to the OP-Z and logs them", async () => {
    const app = new AppController();
    await app.connectDemo();
    const fake = app.demo!.fake;
    await setVerboseLog(app, true);
    expect(fake.verboseLog).toBe(true);
    await setVerboseLog(app, false);
    expect(fake.verboseLog).toBe(false);
    expect(fake.log.filter((l) => l.startsWith("text command"))).toEqual([
      "text command enable-verbose-log",
      "text command disable-verbose-log",
    ]);
    const lines = app.logLines.map((l) => l.replace(/^.*? {2}/, ""));
    expect(lines).toContain("text command: enable-verbose-log");
    expect(lines.some((l) => l.startsWith("sent enable-verbose-log"))).toBe(true);
    expect(lines).toContain("sent disable-verbose-log");
  });

  it("needs a connection", async () => {
    await expect(setVerboseLog(new AppController(), true)).rejects.toThrow(/Connect the OP-Z first/);
  });
});
