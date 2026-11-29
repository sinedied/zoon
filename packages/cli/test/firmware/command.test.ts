import { describe, expect, it } from "vitest";
import firmware, { runFirmware } from "../../src/commands/firmware.ts";
import { checkConsolePort, findOpzPort, TE_USB_VENDOR_ID } from "../../src/firmware/serial.ts";
import { testContext } from "./helpers.ts";

const ctx = () => testContext({ dumpRoot: "/zoon-nonexistent-test-root/dump" });

describe("opz firmware", () => {
  it("has a summary and a usage covering every subcommand", () => {
    expect(firmware.summary).toMatch(/OP-Z firmware/);
    for (const sub of ["decrypt", "read", "list", "stats", "ping", "frames"]) {
      expect(firmware.usage).toContain(`opz firmware ${sub}`);
    }
    expect(firmware.usage).toContain("--experimental-all");
    expect(firmware.usage).toContain("0x2367");
  });

  it("prints help for one subcommand, and refuses unknown ones", async () => {
    const c = ctx();
    expect(await runFirmware(["help", "decrypt"], c)).toBe(0);
    expect(c.io.lines.join("\n")).toMatch(/^opz firmware decrypt <file\.zfw> --key-file/);
    expect(await runFirmware(["help", "nope"], c)).toBe(2);
    expect(await runFirmware([], c)).toBe(2);
    expect(await runFirmware(["format"], c)).toBe(2);
    expect(c.io.errors.join("\n")).toContain("unknown subcommand");
  });

  it("only lets the command line choose among the allowed frames", async () => {
    const c = ctx();
    for (const args of [
      ["read", "settings/plugs.json", "--dry-run"],
      ["read", "../os.ldr", "--dry-run"],
      ["read", "os.ldr", "os.crc32", "--dry-run"],
      ["read", "os.ldr", "--experimental-all", "--dry-run"],
      ["read", "--type", "0x15", "--dry-run"],
      ["ping", "--out", "x", "--dry-run"],
      ["frames", "extra"],
    ]) {
      expect(await runFirmware(args, c), args.join(" ")).toBe(2);
    }
    expect(c.io.lines.filter((l) => l.startsWith("  >> "))).toEqual([]);
  });
});

describe("port discovery", () => {
  it("picks the one port with teenage engineering's vendor id, else asks for --port", async () => {
    expect(TE_USB_VENDOR_ID).toBe(0x2367);
    const other = { path: "/dev/cu.usbserial-1", vendorId: "0403", productId: "6001" };
    const opz = { path: "/dev/cu.usbmodem1101", vendorId: "2367", productId: "000c" };
    expect(await findOpzPort(async () => [other, opz])).toBe("/dev/cu.usbmodem1101");
    expect(await findOpzPort(async () => [{ ...opz, vendorId: "2367".toUpperCase() }])).toBe(opz.path);
    await expect(findOpzPort(async () => [other])).rejects.toThrow(/--port/);
    await expect(findOpzPort(async () => [opz, { ...opz, path: "/dev/cu.usbmodem2201" }])).rejects.toThrow(
      /2 serial ports.*--port/,
    );
    await expect(findOpzPort(async () => [{ path: "/dev/cu.x" }])).rejects.toThrow(/--port/);
  });

  it("refuses the OS's log port: 2367:000c while the OP-Z's MIDI ports are present", async () => {
    const opz = { path: "/dev/tty.usbmodem1101", vendorId: "2367", productId: "000c" };
    const ports = async () => [opz];
    const midi = async () => ["OP-Z", "IAC Driver Bus 1"];
    await expect(checkConsolePort("/dev/cu.usbmodem1101", ports, midi)).rejects.toThrow(/running its OS.*SCREEN/);
    await expect(checkConsolePort("/dev/cu.usbmodem1101", ports, async () => [])).resolves.toBeUndefined();
    const other = async () => [{ ...opz, productId: "0010" }];
    await expect(checkConsolePort("/dev/cu.usbmodem1101", other, midi)).resolves.toBeUndefined();
    await expect(checkConsolePort("/dev/cu.elsewhere", ports, midi)).resolves.toBeUndefined();
  });
});
