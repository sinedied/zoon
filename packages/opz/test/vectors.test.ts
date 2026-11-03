/**
 * Conformance with op-free's recorded transcripts (test/vectors/, see README there). The device side of each
 * file-service transcript is replayed against op-zoo's FileSession: a recorded device frame is released once the host
 * has sent the same significant frames that preceded it (adverts, requests, file parts, closes, sync-active changes;
 * keep-alive counts and timing may differ). Host file parts are compared after inflating (fflate compresses
 * differently from the recorder's zlib).
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { concat, fromHex, fromUtf8, readU16le, readU32le, toHex, utf8 } from "../src/bytes.ts";
import { crc32 } from "../src/crc32.ts";
import { OpzProtocolError } from "../src/errors.ts";
import { defaultGlobal, defaultPattern } from "../src/formats/project.ts";
import { parseUserPresets } from "../src/formats/userpresets.ts";
import { sha256Hex } from "../src/hash.ts";
import { FileSession, type UploadFile } from "../src/session.ts";
import { decodePlayState } from "../src/statesync.ts";
import { decodeFrame, frame } from "../src/sysex.ts";
import type { Clock, Transport } from "../src/transport.ts";
import { inflate } from "../src/zlib.ts";

type VectorEvent = { send: string } | { recv: string | null; timeout: number; repeat?: number };

interface Vector {
  name: string;
  description: string;
  device: {
    variant: string;
    client_id: number;
    files_before: Record<string, string>;
    files_after: Record<string, string>;
  };
  result: Record<string, unknown>;
  events: VectorEvent[];
}

function load<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(`./vectors/${name}.json`, import.meta.url), "utf8")) as T;
}

const FILE_SERVICE = [
  "session-pull",
  "install",
  "install-slot",
  "assign",
  "remove",
  "restore",
  "restore-touch",
  "restore-unchanged",
  "presets-push",
  "presets-push-kept",
  "presets-persist",
  "presets-persist-off",
];

/** The significant part of a host frame, or null for keep-alives (hello after the first, unchanged $52). */
class Keyer {
  private hellos = 0;
  private active: number | null = null;

  key(raw: Uint8Array): string | null {
    const { id, payload } = decodeFrame(raw);
    switch (id) {
      case 0x00:
        return this.hellos++ === 0 ? "00" : null;
      case 0x51:
        return "51";
      case 0x55:
        return "55";
      case 0x52: {
        const active = payload[2];
        if (active === this.active) return null;
        this.active = active;
        return `52:${active}`;
      }
      case 0x35:
        return `35:${readU32le(payload, 2)}:${readU16le(payload, 6)}`;
      case 0x53:
        return `53:${readU32le(payload, 2)}:${readU16le(payload, 6)}:${payload[8]}:${toHex(inflate(payload.subarray(9)))}`;
      default:
        return `other:${id}`;
    }
  }
}

/** Plays the recorded device frames back as the host reaches the same significant frames. */
class SemanticReplay implements Transport {
  readonly expected: string[] = [];
  private readonly device: { data: Uint8Array; after: number }[] = [];
  private next = 0;
  matched = 0;
  mismatch: string | null = null;
  private readonly keyer = new Keyer();
  private t = 0;
  readonly clock: Clock = { now: () => this.t, sleep: async (ms) => void (this.t += ms / 1000) };

  constructor(events: VectorEvent[]) {
    const keyer = new Keyer();
    for (const e of events) {
      if ("send" in e) {
        const k = keyer.key(fromHex(e.send));
        if (k !== null) this.expected.push(k);
      } else if (e.recv !== null) {
        this.device.push({ data: fromHex(e.recv), after: this.expected.length });
      }
    }
  }

  send(message: Uint8Array): void {
    const k = this.keyer.key(message);
    if (k === null) return;
    if (this.mismatch === null && this.expected[this.matched] !== k) {
      this.mismatch = `host frame ${this.matched}: sent ${k.slice(0, 60)}, recorded ${this.expected[this.matched]?.slice(0, 60)}`;
    }
    this.matched += 1;
  }

  async receive(timeoutMs: number): Promise<Uint8Array | null> {
    const d = this.device[this.next];
    if (d !== undefined && d.after <= this.matched) {
      this.next += 1;
      this.t += 0.001;
      return d.data;
    }
    this.t += timeoutMs / 1000;
    return null;
  }

  /** Device frames never delivered, other than hello replies. */
  get undelivered(): string[] {
    return this.device
      .slice(this.next)
      .map((d) => decodeFrame(d.data).id)
      .filter((id) => id !== 0x01)
      .map((id) => id.toString(16));
  }
}

type Op =
  | { op: "open" }
  | { op: "close" }
  | { op: "pull"; fid: number; content: Uint8Array }
  | { op: "push"; files: UploadFile[]; remove: number[]; requested: string[] };

/** What the recorded host did, as session calls, with the contents the device and host exchanged. */
function script(v: Vector): Op[] {
  const ops: Op[] = [];
  const known: Uint8Array[] = [...Object.values(v.device.files_before), ...Object.values(v.device.files_after)].map(
    fromHex,
  );
  const keyer = new Keyer();
  let open = false;
  let pull: { fid: number; parts: Map<number, Uint8Array> } | null = null;
  let push: { parts: Map<number, Map<number, Uint8Array>>; requested: number[] } | null = null;
  const endPull = () => {
    if (pull === null) return;
    const parts = [...pull.parts.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c);
    const content = concat(...parts);
    if (parts.length) known.push(content);
    ops.push({ op: "pull", fid: pull.fid, content });
    pull = null;
  };
  const endPush = () => {
    if (push === null) return;
    const assemble = (fid: number) => {
      const m = push!.parts.get(fid)!;
      return concat(...[...m.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c));
    };
    const job = JSON.parse(fromUtf8(assemble(2))).files as {
      fileId?: number;
      path?: string;
      crc?: number;
      size?: number;
      plugId?: number;
    }[];
    const files: UploadFile[] = [];
    const remove: number[] = [];
    for (const e of job) {
      if (e.plugId !== undefined) {
        remove.push(e.plugId);
        continue;
      }
      let data = push.parts.has(e.fileId!) ? assemble(e.fileId!) : undefined;
      data ??= known.find((k) => k.length === e.size && crc32(k) === e.crc);
      if (data === undefined) throw new Error(`${v.name}: no content for ${e.path}`);
      files.push({ path: e.path!, data });
    }
    const requested = job
      .filter((e) => e.fileId !== undefined && push!.requested.includes(e.fileId))
      .map((e) => e.path!);
    ops.push({ op: "push", files, remove, requested });
    push = null;
  };
  for (const e of v.events) {
    if ("send" in e) {
      const raw = fromHex(e.send);
      const k = keyer.key(raw);
      if (k === null) continue;
      if (k === "51" && !open) {
        open = true;
        ops.push({ op: "open" });
      } else if (k.startsWith("35:")) {
        const [, fid, part] = k.split(":").map(Number);
        if (pull === null || pull.fid !== fid) {
          endPull();
          pull = { fid, parts: new Map() };
        }
        void part;
      } else if (k === "52:1") {
        endPull();
        push = { parts: new Map(), requested: [] };
      } else if (k.startsWith("53:") && push !== null) {
        const p = decodeFrame(raw).payload;
        const fid = readU32le(p, 2);
        if (!push.parts.has(fid)) push.parts.set(fid, new Map());
        push.parts.get(fid)!.set(readU16le(p, 6), inflate(p.subarray(9)));
      } else if (k === "52:0") {
        endPush();
      } else if (k === "55") {
        endPull();
        endPush();
        ops.push({ op: "close" });
        open = false;
      }
    } else if (e.recv !== null) {
      const f = decodeFrame(fromHex(e.recv));
      if (f.id === 0x53 && pull !== null && readU32le(f.payload, 2) === pull.fid) {
        pull.parts.set(readU16le(f.payload, 6), inflate(f.payload.subarray(9)));
      }
      if (f.id === 0x35 && push !== null) push.requested.push(readU32le(f.payload, 2));
    }
  }
  return ops;
}

const PATHS = ["settings/slotConfiguration.json", "settings/plugs.json", "engines/crush.engine"];
const pathOf = (fid: number) =>
  fid === 0 ? PATHS[0] : fid === 1 ? PATHS[1] : PATHS.find((p) => crc32(utf8(p.toLowerCase())) === fid)!;

describe("op-free vectors: every recorded frame", () => {
  it("decodes and re-encodes byte for byte", () => {
    let n = 0;
    for (const name of [...FILE_SERVICE, "watch"]) {
      for (const e of load<Vector>(name).events) {
        const hex = "send" in e ? e.send : e.recv;
        if (hex === null) continue;
        const f = decodeFrame(fromHex(hex));
        expect(toHex(frame(f.id, f.payload))).toBe(hex);
        if (f.id === 0x53) expect(inflate(f.payload.subarray(9)).length).toBeLessThanOrEqual(200);
        n++;
      }
    }
    expect(n).toBeGreaterThan(1200);
  });
});

describe("op-free vectors: FileSession replays the recorded device", () => {
  for (const name of FILE_SERVICE) {
    it(name, async () => {
      const v = load<Vector>(name);
      const ops = script(v);
      const t = new SemanticReplay(v.events);
      const session = new FileSession(t, { clock: t.clock });
      let pulls = 0;
      for (const op of ops) {
        if (op.op === "open") await session.open();
        else if (op.op === "close") await session.close();
        else if (op.op === "pull") {
          const path = pathOf(op.fid);
          if (op.content.length === 0) {
            await expect(session.pull(path)).rejects.toThrow(OpzProtocolError);
          } else {
            expect(toHex(await session.pull(path))).toBe(toHex(op.content));
            pulls++;
          }
        } else {
          const result = await session.push(op.files, { remove: op.remove });
          expect(result.requested).toEqual(op.requested);
        }
        expect(t.mismatch).toBeNull();
      }
      expect(t.matched).toBe(t.expected.length);
      expect(t.undelivered).toEqual([]);
      expect(pulls).toBeGreaterThan(0);
      if (name === "session-pull") {
        const pulled = ops.filter((o) => o.op === "pull" && o.content.length) as { content: Uint8Array }[];
        expect(toHex(pulled[0].content)).toBe(v.result.plugs);
        expect(toHex(pulled[1].content)).toBe(v.result.slots);
      }
    });
  }
});

describe("op-free vectors: formats", () => {
  it("reads the recorded play state (project 9, pattern 3)", () => {
    const v = load<Vector>("watch");
    const raw = v.events.find((e) => "recv" in e && e.recv?.startsWith("f000207601070"));
    const state = decodePlayState(decodeFrame(fromHex((raw as { recv: string }).recv)).payload);
    expect(state).toEqual({ project: 9, pattern: 3 });
  });

  it("builds the OS's default pattern and global block", async () => {
    const v = load<{ default_global_sha256: string; default_pattern_sha256: string }>("project");
    expect(await sha256Hex(defaultPattern())).toBe(v.default_pattern_sha256);
    expect(await sha256Hex(defaultGlobal())).toBe(v.default_global_sha256);
  });

  it("refuses the preset stores op-free refused and reads the others", () => {
    type Sparse = { size: number; runs: [number, string][] };
    const expand = (s: Sparse) => {
      const out = new Uint8Array(s.size);
      for (const [at, hex] of s.runs) out.set(fromHex(hex), at);
      return out;
    };
    const v = load<{ cases: { name: string; before: Sparse; restore: Sparse | null; logs: string[] }[] }>(
      "userpresets",
    );
    let refused = 0;
    for (const c of v.cases) {
      const first = c.logs[0];
      if (first.startsWith("error:")) {
        const why = first.replace(/^error: +config\/userPresets\.dat: /, "").replace(/\. Nothing written\.$/, "");
        expect(() => parseUserPresets(expand(c.before)), c.name).toThrow(why);
        refused++;
      } else {
        expect(() => parseUserPresets(expand(c.before)), c.name).not.toThrow();
      }
      if (c.name === "restore-bad") expect(() => parseUserPresets(expand(c.restore!))).toThrow();
    }
    expect(refused).toBe(4);
  });
});
