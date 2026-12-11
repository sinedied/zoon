import { escapeBytes, FrameReader } from "@zoon/core/firmware/protocol.ts";
import { describe, expect, it } from "vitest";
import { CrashNotes } from "../../src/oslog/crash.ts";
import { decodeLogFrame, formatLine, parseLine } from "../../src/oslog/line.ts";
import { type ListenDeps, listen, symbolize } from "../../src/oslog/run.ts";
import { type EngineSymbols, Symbolizer, slotAt, symbolAt } from "../../src/oslog/symbols.ts";

/** A log frame as the OS sends it: C0, escaped 1E type u32-BE-length, escaped payload (uptime LE, text, NUL). */
function osFrame(text: string, uptimeUs: number | null = 1_234_567, type = 0x04): Uint8Array {
  const body = new TextEncoder().encode(`${text}\0`);
  const payload = new Uint8Array((uptimeUs === null ? 0 : 4) + body.length);
  if (uptimeUs !== null) new DataView(payload.buffer).setUint32(0, uptimeUs, true);
  payload.set(body, uptimeUs === null ? 0 : 4);
  const head = new Uint8Array(6);
  head[0] = 0x1e;
  head[1] = type;
  new DataView(head.buffer).setUint32(2, payload.length, false);
  return Uint8Array.from([0xc0, ...escapeBytes(head), ...escapeBytes(payload)]);
}

const SPACE: EngineSymbols = {
  name: "space",
  slot: 11,
  symbols: [
    { name: "_space_write", value: 0x81b6b838, size: 0x40, type: 2 },
    { name: "_renderFX", value: 0x81b6b900, size: 0x100, type: 2 },
  ],
  instructions: new Map([[0x81b6b866, "R6 = MAX (R6, R2) (V) || W[P0++] = R2 || NOP;"]]),
  source: "space: names from engines/space/build/space.elf",
};

const DUMP = [
  "[34-08-23 02:35:40] main: exception caught iid: 0x00130026, arg: 0x00000000",
  "[34-08-23 02:35:40] main: exc reason: ADI_EXC_DATA_CPLB_MISS",
  "[34-08-23 02:35:40] main: DCPLB_FAULT_ADDR: 0x00000000.",
  "[34-08-23 02:35:40] main: L1DM_DSTAT: 0x00030000.",
  "[34-08-23 02:35:40] callstack: RETX: 0x81b6b866",
  "[34-08-23 02:35:40] callstack: 0x8002c438",
];

const notes = () => new CrashNotes(new Symbolizer([SPACE]));

describe("the OS's log frames", () => {
  it("decode uptime, clock, module and text, escapes included", () => {
    const r = new FrameReader();
    // 0x7dc0 in the uptime: both bytes go out escaped
    const frame = osFrame("[17-12-31 00:00:00] main: initialize [usb]: took 271 ms\n", 0x00c07d10);
    r.feed(frame.subarray(0, 5));
    r.feed(frame.subarray(5));
    const [line] = r.take().map(decodeLogFrame);
    expect(line).toEqual({
      type: 0x04,
      uptimeUs: 0x00c07d10,
      clock: "17-12-31 00:00:00",
      module: "main",
      text: "initialize [usb]: took 271 ms",
      line: "[17-12-31 00:00:00] main: initialize [usb]: took 271 ms",
    });
    expect(formatLine(line!)).toBe("   12.615   main: initialize [usb]: took 271 ms");
  });

  it("decode lines whose uptime bytes hold '[' or 0 (seen on a unit), and text without a clock", () => {
    const r = new FrameReader();
    r.feed(osFrame("[17-12-31 00:00:00] usbcontrol: init device driver: 1", 0x0030475b));
    r.feed(osFrame("MODULE> [01] Set up filters @ 59 Hz", 0x00478500));
    r.feed(osFrame("MODULE> [02] Power on amplifier", null));
    const lines = r.take().map(decodeLogFrame);
    expect(lines[0]).toMatchObject({ uptimeUs: 0x0030475b, module: "usbcontrol", text: "init device driver: 1" });
    expect(lines[1]).toMatchObject({ uptimeUs: 0x00478500, module: null, text: "MODULE> [01] Set up filters @ 59 Hz" });
    expect(lines[2]).toMatchObject({ uptimeUs: null, text: "MODULE> [02] Power on amplifier" });
  });

  it("decode a payload without uptime, and mark error lines", () => {
    const [line] = (() => {
      const r = new FrameReader();
      r.feed(osFrame("[00-01-00 00:00:00] dlm: Bad header", null, 0x0d));
      return r.take().map(decodeLogFrame);
    })();
    expect(line).toMatchObject({ uptimeUs: null, module: "dlm", text: "Bad header", type: 0x0d });
    expect(formatLine(line!)).toMatch(/^ {9} E dlm: Bad header$/);
    expect(parseLine("MODULE> [01] Set up filters")).toEqual({
      clock: null,
      module: null,
      text: "MODULE> [01] Set up filters",
    });
  });
});

describe("crash notes", () => {
  it("name the engine, function and instruction of RETX, once with the build's source", () => {
    const n = notes();
    const got = DUMP.map((l) => {
      const { module, text } = parseLine(l);
      return n.annotate(module, text);
    });
    expect(got[0]).toEqual(["a CPU exception (EXCAUSE 0x26): the OP-Z restarts after this dump"]);
    expect(got[1]![0]).toMatch(/no memory is mapped/);
    expect(got[2]).toEqual(["data address 0x00000000: a NULL pointer"]);
    expect(got[3]).toEqual([]);
    expect(got[4]).toEqual([
      "faulting instruction 0x81b6b866: space space_write+0x2e: R6 = MAX (R6, R2) (V) || W[P0++] = R2 || NOP; (slot 11 + 0x66)",
      SPACE.source,
    ]);
    expect(got[5]).toEqual(["return address 0x8002c438: the OS's exception handler (its own frame, not a caller)"]);
    expect(n.annotate("callstack", "RETX: 0x81b6b904")).toEqual([
      "faulting instruction 0x81b6b904: space renderFX+0x4 (slot 11 + 0x104)",
    ]);
  });

  it("place other addresses: TE slots, unused slots, the stack, the pools", () => {
    const s = new Symbolizer([SPACE]);
    expect(slotAt(0x81be1000 + 2 * 0x1400 + 8)).toEqual({ slot: 60, offset: 8 });
    expect(slotAt(0x81cd8800)).toBeNull();
    expect(s.describe(0x81be1000 + 2 * 0x1400)[0]!.text).toMatch(/teenage engineering's chorus engine \(slot 60/);
    expect(s.describe(0x81b64000 + 3 * 0x2800)[0]!.text).toBe("0x81b6b800: space (slot 11 + 0x0)");
    expect(s.describe(0x81b64000 + 5 * 0x2800)[0]!.text).toBe(
      "0x81b70800: teenage engineering's fm003b engine (slot 13 + 0x0)",
    );
    expect(s.describe(0x81b64000 + 6 * 0x2800)[0]!.text).toBe(
      "0x81b73000: slot 14 + 0x0, no engine of this repository uses that slot",
    );
    expect(s.describe(0x117ffff0)[0]!.text).toMatch(/stack overflow/);
    expect(s.describe(0x8132b300)[0]!.text).toMatch(/FX2 pool/);
    expect(symbolAt(SPACE.symbols!, 0x81b6b8f0)).toEqual({ name: "space_write", offset: 0xb8 });
  });

  it("explain engine load errors and the overload killer", () => {
    const n = notes();
    expect(n.annotate("dlm", "Bad address 81b64000-81b67000 (81b64000-81b66800)")[0]).toMatch(/slot window/);
    expect(n.annotate("synth", "cpu overload: kill notes 3")[0]).toMatch(/not a crash/);
    expect(n.annotate("main", "initialize [usb]: took 271 ms")).toEqual([]);
  });
});

describe("opz log --symbolize", () => {
  it("keeps the dump and annotated lines, with line numbers", () => {
    const text = ["[34-08-23 02:35:33] smx_usb: Speaker Started.", ...DUMP, "\0"].join("\n");
    const out = symbolize(text, notes());
    expect(out[0]).toBe(`     2: ${DUMP[0]}`);
    expect(out.filter((l) => /^ +\d+: /.test(l))).toHaveLength(DUMP.length);
    expect(out.join("\n")).toContain("space space_write+0x2e");
    expect(symbolize("[17-12-31 00:00:00] main: hello", notes())).toEqual([
      "no crash dump and no engine error in this log",
    ]);
  });
});

describe("opz log listening", () => {
  function fakeDeps(script: Array<Uint8Array | null>, verbose: { sent: number; debug?: number } = { sent: 0 }) {
    const out: string[] = [];
    const status: string[] = [];
    const saved: string[] = [];
    let t = 0;
    let finds = 0;
    const d: ListenDeps = {
      findPort: async () => (finds++ === 0 ? null : "/dev/cu.usbmodem1101"),
      portListed: async () => true,
      open: async () => ({
        read: async () => (script.length ? script.shift()! : new Uint8Array(0)),
        close: async () => {},
      }),
      sendVerbose: async () => {
        verbose.sent++;
        return "sent enable-verbose-log";
      },
      sendDebug: async () => {
        verbose.debug = (verbose.debug ?? 0) + 1;
        return "sent enable-debug";
      },
      out: (l) => out.push(l),
      status: (l) => status.push(l),
      save: (l) => saved.push(l),
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
      stopped: () => script.length === 0,
    };
    return { d, out, status, saved };
  }

  it("waits for the port, prints lines with notes, survives a restart and asks for verbose each time", async () => {
    const retx = osFrame("[34-08-23 02:35:40] callstack: RETX: 0x81b6b866");
    const verbose = { sent: 0 };
    const { d, out, status, saved } = fakeDeps(
      [retx.subarray(0, 7), retx.subarray(7), null, osFrame("[17-12-31 00:00:00] main: back", 5)],
      verbose,
    );
    await listen({ raw: false, json: false, verbose: true }, d, notes());
    expect(status[0]).toMatch(/waiting for the OP-Z's log port/);
    expect(status.some((s) => /listening on \/dev\/cu\.usbmodem1101/.test(s))).toBe(true);
    expect(status.some((s) => /port is gone/.test(s))).toBe(true);
    expect(status.some((s) => /back on/.test(s))).toBe(true);
    expect(verbose.sent).toBe(2);
    expect(out[0]).toBe("    1.235   callstack: RETX: 0x81b6b866");
    expect(out[1]).toMatch(/→ faulting instruction 0x81b6b866: space space_write\+0x2e/);
    expect(out.at(-1)).toBe("    0.000   main: back");
    expect(saved).toEqual(["[34-08-23 02:35:40] callstack: RETX: 0x81b6b866", "[17-12-31 00:00:00] main: back"]);
  });

  it("with --debug, sends enable-debug while no port shows, at most every 5 s, and again after a restart", async () => {
    const counts = { sent: 0, debug: 0 };
    const { d, status } = fakeDeps(
      [osFrame("[17-12-31 00:00:00] main: a"), null, osFrame("[17-12-31 00:00:00] main: b")],
      counts,
    );
    let finds = 0;
    d.findPort = async () =>
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13].includes(finds++) ? null : "/dev/cu.usbmodem1101";
    await listen({ raw: false, json: false, verbose: false, debug: true }, d, notes());
    // 11 misses × 500 ms: sent at 0 s and 5 s; after the restart (2 misses), at once
    expect(counts.debug).toBe(3);
    expect(status[0]).toMatch(/debug mode/);
    expect(counts.sent).toBe(0);
  });

  it("prints JSON lines with their notes", async () => {
    const { d, out } = fakeDeps([osFrame("[34-08-23 02:35:40] main: DCPLB_FAULT_ADDR: 0x00000000.")]);
    await listen({ raw: false, json: true, verbose: false }, d, notes());
    expect(JSON.parse(out[0]!)).toMatchObject({
      module: "main",
      uptimeUs: 1_234_567,
      notes: [expect.stringMatching(/NULL/)],
    });
  });
});
