import { describe, expect, it } from "vitest";
import { midiLabel } from "../src/model/midi.ts";
import { benchStatus } from "../src/model/status.ts";
import { listenAll, type MidiInputLike, sortInputs } from "../src/services/midi.ts";

class FakeInput implements MidiInputLike {
  listeners = new Set<(e: MIDIMessageEvent) => void>();
  state = "connected";
  readonly id: string;
  readonly name: string;
  constructor(id: string, name: string) {
    this.id = id;
    this.name = name;
  }
  addEventListener(_: "midimessage", l: (e: MIDIMessageEvent) => void): void {
    this.listeners.add(l);
  }
  removeEventListener(_: "midimessage", l: (e: MIDIMessageEvent) => void): void {
    this.listeners.delete(l);
  }
  send(bytes: number[]): void {
    for (const l of this.listeners) l({ data: new Uint8Array(bytes) } as MIDIMessageEvent);
  }
}

function fakeAccess(...inputs: FakeInput[]) {
  const map = new Map(inputs.map((i) => [i.id, i]));
  const access = { inputs: map, onstatechange: null as ((e: Event) => void) | null };
  const plug = (i: FakeInput) => {
    map.set(i.id, i);
    access.onstatechange?.(new Event("statechange"));
  };
  const unplug = (i: FakeInput) => {
    i.state = "disconnected";
    access.onstatechange?.(new Event("statechange"));
  };
  return { access, plug, unplug };
}

describe("MIDI", () => {
  it("listens to every input at once, and to devices plugged in later", () => {
    const keys = new FakeInput("1", "Keystation");
    const { access, plug, unplug } = fakeAccess(keys);
    const events: unknown[] = [];
    const changes: string[][] = [];
    const midi = listenAll(
      access,
      (e) => events.push(e),
      (names) => changes.push(names),
    );
    expect(changes).toEqual([["Keystation"]]);
    keys.send([0x95, 60, 100]);
    expect(events).toEqual([{ type: "note", channel: 5, note: 60, velocity: 100 }]);

    const opz = new FakeInput("2", "OP-Z");
    plug(opz);
    expect(midi.names()).toEqual(["OP-Z", "Keystation"]);
    opz.send([0xb5, 1, 64]);
    expect(events.at(-1)).toEqual({ type: "cc", channel: 5, cc: 1, value: 64 });

    unplug(keys);
    expect(changes.at(-1)).toEqual(["OP-Z"]);
    expect(keys.listeners.size).toBe(0);
    keys.send([0x95, 61, 100]);
    expect(events).toHaveLength(2);

    midi.close();
    expect(opz.listeners.size).toBe(0);
    expect(access.onstatechange).toBeNull();
  });

  it("puts an OP-Z first and says what is connected in a few words", () => {
    expect(sortInputs(["b keys", "OP-Z", "a pad"])).toEqual(["OP-Z", "a pad", "b keys"]);
    expect(midiLabel("off", [])).toBe("midi…");
    expect(midiLabel("on", [])).toBe("no midi");
    expect(midiLabel("on", ["OP-Z"])).toBe("midi: OP-Z");
    expect(midiLabel("on", ["OP-Z", "a pad"])).toBe("midi: OP-Z +1");
    expect(midiLabel("denied", [])).toBe("midi blocked");
    expect(midiLabel("unsupported", [])).toBe("no web midi");
  });
});

describe("the nav bar's status", () => {
  const ok = { engine: "x", ok: true, version: 2, log: "", ms: 900 };
  const base = { building: false, build: ok, abiErrors: 0, abiWarnings: 0, contract: 0 };

  it("is red for what breaks, yellow for what to look at, green otherwise", () => {
    expect(benchStatus(base)).toEqual({ tone: "green", text: "ok" });
    expect(benchStatus({ ...base, building: true })).toEqual({ tone: "", text: "building…" });
    expect(benchStatus({ ...base, build: null })).toEqual({ tone: "", text: "not built" });
    expect(benchStatus({ ...base, build: { ...ok, ok: false } })).toEqual({ tone: "red", text: "build failed" });
    expect(benchStatus({ ...base, build: { ...ok, ok: false, missing: "wasm-ld" } }).text).toBe("no toolchain");
    expect(benchStatus({ ...base, crash: "unreachable" }).tone).toBe("red");
    expect(benchStatus({ ...base, benchError: "TypeError: x" })).toEqual({ tone: "red", text: "bench error" });
    expect(benchStatus({ ...base, crash: "unreachable", benchError: "TypeError: x" }).text).toBe("crashed");
    expect(benchStatus({ ...base, abiErrors: 2, contract: 1 })).toEqual({ tone: "red", text: "2 ABI errors" });
    expect(benchStatus({ ...base, contract: 1, abiWarnings: 3 })).toEqual({
      tone: "yellow",
      text: "1 contract warning",
    });
    expect(benchStatus({ ...base, abiWarnings: 3 })).toEqual({ tone: "yellow", text: "3 ABI warnings" });
  });
});
