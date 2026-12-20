import { readFileSync } from "node:fs";
import { join } from "node:path";
import catalog from "virtual:zoon-catalog";
import { type CatalogEntry, type EngineManifest, genomeFromSerial, genomeHex, type Preset } from "@zoon/core";
import { WHITE_KEYS } from "@zoon/core/play/keys.ts";
import { P, TRACK } from "@zoon/core/play/params.ts";
import { describe, expect, it } from "vitest";
import { GrooveLoop, grooveGain } from "../src/audio/loop.ts";
import type { ToPlayer } from "../src/audio/player-messages.ts";
import { instantiate, loopInput, renderBlock } from "../src/audio/websim.ts";
import { isDoubleTap } from "../src/components/knob-gesture.ts";
import { base64ToBytes } from "../src/services/catalog.ts";
import {
  engineTrack,
  noteStyleLed,
  pageDials,
  pagesOf,
  playerSetup,
  presetAt,
  presetLeds,
  ShiftTap,
  stepLeds,
  toggleStep,
  trackInfo,
} from "../src/services/player.ts";
import { type FetchWasm, LOOP_PEAK_DB, Player } from "../src/state/player.ts";

const ENGINES = join(import.meta.dirname, "../../../engines");
const entry = (name: string) => catalog.find((e) => e.manifest.name === name)!;
const manifest = (name: string) => JSON.parse(readFileSync(join(ENGINES, name, "plug.json"), "utf8")) as EngineManifest;
/** An entry of engines/<name> with an empty (valid) module: the player's logic without its audio. */
const fake = (name: string, extra: Partial<CatalogEntry> = {}): CatalogEntry => ({
  manifest: manifest(name),
  presets: JSON.parse(readFileSync(join(ENGINES, name, "presets.json"), "utf8")) as Preset[],
  engine: "",
  sha256: name,
  wasm: "AGFzbQEAAAA=",
  ...extra,
});

/** A player on its own audio: what it sends. */
function player(entries: readonly CatalogEntry[] = catalog, fetchWasm?: FetchWasm) {
  const sent: ToPlayer[] = [];
  const p = new Player(entries, { start: async () => {}, send: (m) => sent.push(m), suspend: () => {} }, fetchWasm);
  const of = <T extends ToPlayer["type"]>(type: T) =>
    sent.filter((m): m is Extract<ToPlayer, { type: T }> => m.type === type);
  return { p, sent, of };
}

describe("the player's model", () => {
  it("plays a synth on the lead, a drum on the kick, an effect on its track", () => {
    expect(engineTrack(entry("supasaw"))).toBe(TRACK.lead);
    expect(engineTrack(entry("space"))).toBe(TRACK.fx1);
    expect(engineTrack(entry("push"))).toBe(TRACK.master);
    expect(engineTrack(fake("gater"))).toBe(TRACK.tape);
    expect(engineTrack(fake("nioh"))).toBe(0);
    const fx2 = fake("space");
    fx2.manifest.plug.trackmask = 1 << TRACK.fx2;
    expect(engineTrack(fx2)).toBe(TRACK.fx2);
  });

  it("feeds an effect from the source synth's lead, its send to the effect full; the tape and master from the loop", () => {
    const setup = playerSetup(entry("space"), entry("supasaw"));
    expect(setup.tracks).toEqual([TRACK.fx1, TRACK.lead]);
    expect(setup.source).toBe("lead");
    const lead = setup.bytes[TRACK.lead]!;
    expect([lead[P.fx1], lead[P.fx2], lead[P.p1]]).toEqual([255, 0, entry("supasaw").presets[4]!.values[P.p1]]);
    expect(playerSetup(entry("push"), entry("supasaw")).source).toBe("loop");
    expect(playerSetup(fake("gater"), entry("supasaw")).source).toBe("loop");
    expect(playerSetup(entry("supasaw")).source).toBeNull();
    expect(playerSetup(entry("supasaw")).bytes[TRACK.lead]).toEqual(
      entry("supasaw").presets.find((p) => p.slot === 1 && p.index === 0)!.values,
    );
  });

  it("has the OP-Z's pages per track, the page's colour on every dial's LED", () => {
    expect(pagesOf("synth")).toEqual(["sound", "envelope", "lfo", "mix"]);
    expect(pagesOf("fx")).toEqual(["sound", "lfo"]);
    expect(pagesOf("tape fx")).toEqual(["sound", "mix"]);
    expect(pagesOf("master fx")).toEqual(["sound"]);
    const setup = playerSetup(entry("supasaw"));
    const info = trackInfo(setup, TRACK.lead, entry("supasaw"));
    const sound = pageDials("sound", info, setup.bytes[TRACK.lead]!);
    expect(sound.map((d) => d.label)).toEqual(["detune", "mix", "filter", "reso"]);
    expect(sound.map((d) => d.byte)).toEqual([P.p1, P.p2, P.filter, P.resonance]);
    expect(new Set(sound.map((d) => d.led))).toEqual(new Set(["var(--led-white)"]));
    expect(sound[0]!.format(128)).toBe("0");
    expect(pageDials("envelope", info, []).map((d) => d.led)).toEqual(Array(4).fill("var(--led-green)"));
    const push = playerSetup(entry("push"));
    expect(pageDials("sound", trackInfo(push, TRACK.master, entry("push")), [])[1]!.label).toBe("drive");
  });

  it("turns note style and portamento while track is held, note style's LED in its mode's colour", () => {
    const setup = playerSetup(entry("supasaw"));
    const info = trackInfo(setup, TRACK.lead, entry("supasaw"));
    const dials = pageDials("track", info, [...Array(17).fill(0), 255]);
    expect(dials.map((d) => d.byte)).toEqual([null, P.noteStyle, null, P.portamento]);
    expect(dials.map((d) => d.led)).toEqual([null, "var(--yellow-fill)", null, null]);
    expect(noteStyleLed(0)).toBe("var(--green-fill)");
    expect(noteStyleLed(100, "drum")).toBe("var(--blue-fill)");
    expect(noteStyleLed(255, "drum")).toBe("var(--red-fill)");
    expect([64, 128, 255].map((b) => noteStyleLed(b, "tape"))).toEqual([
      "var(--green-fill)",
      "var(--blue-fill)",
      "var(--yellow-fill)",
    ]);
    const tape = playerSetup(fake("gater"));
    const tapeDials = pageDials("track", trackInfo(tape, TRACK.tape, fake("gater")), []);
    expect(tapeDials.map((d) => [d.byte, d.label])).toEqual([
      [null, "length"],
      [P.noteStyle, "play mode"],
      [null, "quantize"],
      [P.portamento, "dry level"],
    ]);
    const space = playerSetup(entry("space"));
    expect(pageDials("track", trackInfo(space, TRACK.fx1, entry("space")), []).every((d) => d.byte === null)).toBe(
      true,
    );
  });

  it("lights a white key per preset, the loaded one blinking", () => {
    const presets = entry("space").presets;
    const leds = presetLeds(presets, 1);
    expect(leds[WHITE_KEYS[0]!]).toBe("on");
    expect(leds[WHITE_KEYS[1]!]).toBe("blink");
    expect(Object.keys(leds)).toHaveLength(presets.length);
    expect(presetAt(presets, WHITE_KEYS[2]!)?.index).toBe(2);
    expect(presetAt(presets, 1)).toBeUndefined();
  });

  it("lights the step keys: the tracks while track is held, else the tape's steps and the playhead", () => {
    const held = stepLeds({ trackHeld: true, focus: TRACK.fx1, tracks: [TRACK.fx1, TRACK.lead], grid: null, step: 3 });
    expect(held[TRACK.fx1]).toBe("var(--led-white)");
    expect(held[TRACK.lead]).toMatch(/rgb/);
    expect(held.filter(Boolean)).toHaveLength(2);
    const grid = [0, -1, 3, 5, ...Array(12).fill(-1)];
    // the steps holding a key red, as the OP-Z lights its sequence; the playhead white, over a step or not
    const tape = stepLeds({ trackHeld: false, focus: TRACK.tape, tracks: [], grid, step: 1 });
    expect(tape.slice(0, 5)).toEqual([
      "var(--red-fill)",
      "var(--led-white)",
      "var(--red-fill)",
      "var(--red-fill)",
      null,
    ]);
    expect(stepLeds({ trackHeld: false, focus: TRACK.tape, tracks: [], grid, step: 2 })[2]).toBe("var(--led-white)");
    expect(toggleStep(grid, 1, 7).slice(0, 3)).toEqual([0, 7, 3]);
    expect(toggleStep(grid, 0, 7)[0]).toBe(-1);
  });

  it("resets a knob on a double tap: two taps close in time and place", () => {
    expect(isDoubleTap(200, 5, 5)).toBe(true);
    expect(isDoubleTap(400, 0, 0)).toBe(false);
    expect(isDoubleTap(100, 30, 0)).toBe(false);
  });

  it("tells a shift tap from shift held while playing", () => {
    const tap = new ShiftTap();
    tap.down();
    expect(tap.up()).toBe(true);
    tap.down();
    tap.cancel();
    expect(tap.up()).toBe(false);
    expect(tap.up()).toBe(false);
  });
});

describe("the player", () => {
  it("loads the engine on its track and plays the keys at 100, 127 with shift", async () => {
    const { p, of } = player();
    await p.open("supasaw");
    const [load] = of("load");
    expect(load).toMatchObject({ track: TRACK.lead, tempo: 120, fxTiming: [5, 4] });
    expect(load!.module).toBeInstanceOf(WebAssembly.Module);
    p.keyDown(0);
    p.keyDown(2, 127);
    p.keyUp(0);
    expect(of("note")).toEqual([
      { type: "note", track: TRACK.lead, note: 53, velocity: 100 },
      { type: "note", track: TRACK.lead, note: 55, velocity: 127 },
      { type: "note", track: TRACK.lead, note: 53, velocity: 0 },
    ]);
    expect(p.store.value.held).toEqual([55]);
  });

  it("turns the page on a shift tap, not when shift accented a key", async () => {
    const { p, of } = player();
    await p.open("supasaw");
    expect(p.page).toBe("sound");
    p.shiftDown();
    p.shiftUp();
    expect(p.page).toBe("envelope");
    p.shiftDown();
    p.keyDown(4);
    p.shiftUp();
    expect(p.page).toBe("envelope");
    expect(of("note")[0]!.velocity).toBe(127);
    p.dial(0, 300);
    expect(of("param").at(-1)).toEqual({ type: "param", track: TRACK.lead, index: P.attack, value: 255 });
    for (let i = 0; i < 3; i++) p.nextPage();
    expect(p.page).toBe("sound");
  });

  it("holds track with Caps Lock: the track page on the dials, the presets on the white keys", async () => {
    const { p, of } = player();
    await p.open("supasaw");
    p.setCapsLock(true);
    expect(p.page).toBe("track");
    expect(p.keyLeds[WHITE_KEYS[0]!]).toBe("blink");
    p.keyDown(WHITE_KEYS[2]!);
    expect(of("note")).toEqual([]);
    const hard = entry("supasaw").presets.find((x) => x.slot === 1 && x.index === 2)!;
    expect(of("param").map((m) => m.value)).toEqual(hard.values);
    expect(p.store.value.presets[TRACK.lead]).toBe(2);
    p.dial(1, 255);
    expect(of("param").at(-1)).toMatchObject({ index: P.noteStyle, value: 255 });
    p.setCapsLock(false);
    expect(p.page).toBe("sound");
  });

  it("plays an effect from the lead on the keys; track and step 6 put the lead on the dials", async () => {
    const { p, of } = player();
    await p.open("space");
    expect(of("load")[0]).toMatchObject({ track: TRACK.fx1, source: { track: TRACK.lead } });
    p.keyDown(0);
    expect(of("note")[0]).toMatchObject({ track: TRACK.lead });
    expect(p.dials.map((d) => d.label)).toEqual(["space", "tone", "filter", "reso"]);
    p.setTrackKey(true);
    p.step(TRACK.lead);
    p.setTrackKey(false);
    expect(p.store.value.focus).toBe(TRACK.lead);
    expect(p.dials.map((d) => d.label)).toEqual(["detune", "mix", "filter", "reso"]);
    // a lead preset keeps feeding the effect
    p.setTrackKey(true);
    p.keyDown(WHITE_KEYS[1]!);
    expect(p.store.value.bytes[TRACK.lead]![P.fx1]).toBe(255);
  });

  it("plays the loop from its start with the sequencer: picked, play and stop; stop stopped is panic", async () => {
    const { p, of, sent } = player();
    await p.open("space");
    p.setSource("loop");
    expect(p.store.value.playing).toBe(true);
    expect(of("transport").at(-1)).toEqual({ type: "transport", playing: true });
    expect(of("loop").at(-1)).toEqual({ type: "loop", on: true, gain: grooveGain(LOOP_PEAK_DB) });
    p.stop();
    expect(of("loop").at(-1)!.on).toBe(false);
    sent.length = 0;
    p.stop();
    expect(of("panic")).toHaveLength(1);
    p.toggle();
    expect(of("loop").at(-1)!.on).toBe(true);
    p.setSource("lead");
    expect(of("loop").at(-1)!.on).toBe(false);
    expect(p.store.value.playing).toBe(true);
  });

  it("plays a genome engine's specimen: the connected OP-Z's own, a random one, back to its own", async () => {
    const { p, of } = player([fake("helix"), entry("supasaw")]);
    await p.open("supasaw");
    expect(p.store.value.specimen).toBeNull();
    expect(of("load").at(-1)!.genome).toBeUndefined();

    await p.open("helix");
    const random = of("load").at(-1)!.genome!;
    expect(random).toHaveLength(32);
    expect(p.store.value.specimen).toEqual({ mine: false, label: genomeHex(Uint8Array.from(random)).slice(0, 8) });
    p.newSpecimen();
    expect(of("load").at(-1)!.genome).not.toEqual(random);

    const mine = Array.from(await genomeFromSerial("F0000001"));
    await p.setSerial("F0000001");
    expect(p.store.value.canMine).toBe(true);
    expect(p.store.value.specimen!.mine).toBe(false);
    p.mySpecimen();
    expect(of("load").at(-1)!.genome).toEqual(mine);
    expect(p.store.value.specimen!.mine).toBe(true);
    await p.setSerial(undefined);
    expect(p.store.value.specimen!.mine).toBe(true);

    p.close();
    await p.open("helix");
    expect(of("load").at(-1)!.genome).toEqual(mine);
    await p.setSerial("F0000002");
    expect(of("load").at(-1)!.genome).toEqual(Array.from(await genomeFromSerial("F0000002")));
  });

  it("plays along once the engine is there when play was pressed before it loaded", async () => {
    const { p, sent } = player();
    const opening = p.open("push");
    p.play();
    await opening;
    const load = sent.findIndex((m) => m.type === "load");
    expect(sent.slice(load + 1)).toEqual(
      expect.arrayContaining([
        { type: "transport", playing: true },
        { type: "loop", on: true, gain: grooveGain(LOOP_PEAK_DB) },
      ]),
    );
  });

  it("edits the tape's grid on the step keys with the last tape key, and plays it as notes", async () => {
    const { p, of } = player([fake("gater"), entry("supasaw")]);
    await p.open("gater");
    expect(p.store.value.source).toBe("loop");
    expect(of("load")[0]!.tapeSteps.slice(0, 4)).toEqual([53, 53, 55, -1]);
    // gater's own pattern (plug.json), its steps lit red (12: every fourth is empty), no playhead while stopped
    expect(p.stepLeds.filter((c) => c === "var(--red-fill)")).toHaveLength(12);
    expect(p.stepLeds.filter((c) => c === "var(--led-white)")).toHaveLength(0);
    p.keyDown(5);
    expect(of("note")[0]).toMatchObject({ track: TRACK.tape, note: 58 });
    p.keyUp(5);
    // with the lead on the tape, the keys play the synth (the tape effect gets it)
    p.setSource("lead");
    p.keyDown(0);
    expect(of("note").at(-1)).toMatchObject({ track: TRACK.lead, note: 53, velocity: 100 });
    p.keyUp(0);
    p.setSource("loop");
    p.step(2);
    p.step(1);
    expect(of("tapeSteps").at(-1)!.steps.slice(0, 3)).toEqual([53, -1, -1]);
    p.step(1);
    expect(of("tapeSteps").at(-1)!.steps.slice(0, 3)).toEqual([53, 58, -1]);
  });

  it("starts a tape effect without a pattern on an empty grid", async () => {
    const orbit = fake("orbit");
    expect(orbit.manifest.pattern).toBeUndefined();
    const { p, of } = player([orbit, entry("supasaw")]);
    await p.open("orbit");
    expect(of("load")[0]!.tapeSteps).toEqual(Array(16).fill(-1));
    expect(p.stepLeds.filter(Boolean)).toEqual([]);
  });

  it("shows one octave when compact: − and + pick a drum kit's half, a synth's octave", async () => {
    const { p, of } = player([fake("nioh"), ...catalog]);
    p.setCompact(true);
    await p.open("nioh");
    expect(p.fixedKeys).toBe(true);
    p.octave(1);
    expect([p.keyBase, p.marks.plus]).toEqual([12, true]);
    p.keyDown(12 + 3);
    expect(of("note")[0]).toMatchObject({ track: 0, note: 68 });
    p.octave(-1);
    expect(p.keyBase).toBe(0);
    await p.open("supasaw");
    p.octave(1);
    expect([p.keyBase, p.store.value.octave, p.marks.plus]).toEqual([0, 1, true]);
  });

  it("names an engine as the page does, by the name the OP-Z shows, not its file's", async () => {
    const rebound = fake("rebound", { manifest: { ...manifest("rebound"), name: "pingpong" } });
    expect([rebound.manifest.name, rebound.manifest.plug.name]).toEqual(["pingpong", "rebound"]);
    const { p, of } = player([rebound, entry("supasaw")]);
    expect(p.playable("rebound")).toBe(true);
    expect(p.playable("pingpong")).toBe(false);
    await p.open("rebound");
    expect(of("load")).toHaveLength(1);
    expect(p.store.value.name).toBe("rebound");
  });

  it("plays every engine on the dev server, built from its source when tried, each try again", async () => {
    const asked: string[] = [];
    const bytes = base64ToBytes(entry("supasaw").wasm!);
    const fetchWasm: FetchWasm = async (e) => {
      asked.push(e.manifest.name);
      if (e.manifest.name === "otoh") throw new Error("otoh.c:12: error: expected ';'");
      return bytes.slice().buffer;
    };
    const nioh = { ...fake("nioh"), wasm: undefined };
    const probe = { ...fake("otoh"), wasm: undefined, label: "test engine host_probe" };
    const { p, of } = player([nioh, { ...fake("otoh"), wasm: undefined }], fetchWasm);
    expect(p.playable("nioh")).toBe(true);
    expect(player([probe], fetchWasm).p.playable("otoh")).toBe(false);
    expect(player([nioh]).p.playable("nioh")).toBe(false);
    await p.open("nioh");
    await p.open("nioh");
    expect(asked).toEqual(["nioh", "nioh"]);
    expect(of("load")).toHaveLength(2);
    await p.open("otoh");
    expect(p.store.value.message).toBe("otoh could not load: otoh.c:12: error: expected ';'");
    expect(p.store.value.loading).toBe(false);
  });

  it("stops every sound on panic (Esc): the sequencer, the loop, the notes and the tails", async () => {
    const { p, of, sent } = player();
    await p.open("space");
    p.setSource("loop");
    p.keyDown(0);
    sent.length = 0;
    p.panic();
    expect(sent.map((m) => m.type)).toEqual(["note", "transport", "loop", "panic"]);
    expect(of("transport")[0]!.playing).toBe(false);
    expect(of("loop")[0]!.on).toBe(false);
    expect(p.store.value).toMatchObject({ playing: false, step: -1, held: [] });
  });

  it("gives a dial back the value of the preset loaded last on its track", async () => {
    const { p } = player();
    await p.open("supasaw");
    const first = entry("supasaw").presets.find((x) => x.slot === 1 && x.index === 0)!;
    expect(p.startBytes(TRACK.lead)).toEqual(first.values);
    p.setTrackKey(true);
    p.keyDown(WHITE_KEYS[3]!);
    const sub = entry("supasaw").presets.find((x) => x.slot === 1 && x.index === 3)!;
    expect(p.startBytes(TRACK.lead)).toEqual(sub.values);
    await p.open("supasaw");
    expect(p.startBytes(TRACK.lead)).toEqual(first.values);
  });

  it("loads the engine again on the next note after it crashed", async () => {
    const { p, of } = player();
    await p.open("supasaw");
    p.fromWorklet({ type: "stopped", kind: "engine", message: "RuntimeError: unreachable" });
    expect(p.store.value.message).toMatch(/crashed: RuntimeError/);
    p.keyDown(0);
    expect(of("load")).toHaveLength(2);
    expect(p.store.value.message).toBe("");
  });

  it("sends the module's bytes to a worklet that can't take a compiled module", async () => {
    const { p, of } = player();
    await p.open("supasaw");
    p.fromWorklet({ type: "moduleRefused" });
    expect(of("load").at(-1)!.module).toBeInstanceOf(ArrayBuffer);
  });
});

describe("every engine of the catalog", () => {
  const playable = catalog.filter((e) => e.wasm);

  it("has its WebAssembly build", () => {
    expect(playable.map((e) => e.manifest.name).sort()).toEqual(catalog.map((e) => e.manifest.name).sort());
  });

  it.each(playable.map((e) => [e.manifest.name, e] as const))("%s plays", (_name, e) => {
    const source = e.wasmSource ? entry(e.wasmSource) : undefined;
    const setup = playerSetup(e, source);
    const tracks = { ...setup.bytes };
    delete tracks[setup.track];
    const ws = instantiate(base64ToBytes(e.wasm!), {
      track: setup.track,
      params: setup.bytes[setup.track]!,
      tracks,
      source: source ? { track: TRACK.lead, params: setup.bytes[TRACK.lead]! } : undefined,
      chain: { on: true, plugFlags: e.manifest.plug.flags, tempo: 120 },
    });
    const loop = setup.source === "loop" ? new GrooveLoop(120) : null;
    ws.ws_track_note(setup.source ? TRACK.lead : setup.track, 60, 100);
    let peak = 0;
    for (let b = 0; b < 400; b++) {
      if (loop) loop.fill(loopInput(ws), grooveGain(LOOP_PEAK_DB));
      for (const v of renderBlock(ws)) peak = Math.max(peak, Math.abs(v));
    }
    expect(ws.ws_errors()).toBe(0);
    expect(peak / 2 ** 31).toBeGreaterThan(0.01);
  });
});
