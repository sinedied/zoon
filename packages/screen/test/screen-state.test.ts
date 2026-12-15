import { FakeOpz, LiveSession, liveDemoState, pickDemoEngines, VirtualClock } from "@zoon/core";
import { describe, expect, it } from "vitest";
import { screenOf } from "../src/components/parts/screen-state.ts";
import { LiveStore } from "../src/state/live.ts";

async function setup() {
  const store = new LiveStore();
  const clock = new VirtualClock();
  const fake = new FakeOpz(liveDemoState(pickDemoEngines(store.engines)), { clock, latencyMs: 0 });
  const session = new LiveSession(fake.transport(), { clock });
  await session.run(3);
  store.model = session.model;
  store.plugs = fake.plugs().plugs;
  return { store, fake, session };
}

describe("what the screen shows", () => {
  it("follows the device: the track's page, a held button's screen, the track page", async () => {
    const { store, fake, session } = await setup();
    fake.liveTrack(5);
    fake.liveUi({ page: 1 });
    await session.run(0.2);
    expect(screenOf(store)).toMatchObject({ kind: "page", track: 5, page: { key: "envelope" } });

    fake.liveHold("tempo", true);
    await session.run(0.2);
    expect(screenOf(store).kind).toBe("tempo");

    fake.liveHold("tempo", false);
    fake.liveHold("track", true);
    await session.run(0.2);
    const s = screenOf(store);
    expect(s.kind).toBe("track");
    expect(s.page?.knobs.map((k) => k.label)).toEqual(["note", "note style", "quantize", "portamento"]);
  });

  it("names a zoon engine from its manifest and wraps a two-page track's pages", async () => {
    const { store, fake, session } = await setup();
    const supasaw = store.engines.find((e) => e.manifest.name === "supasaw");
    expect(supasaw).toBeDefined();
    expect(store.view(5)!.plug).toMatchObject({ name: "supasaw", source: "zoon" });
    fake.liveTrack(10);
    fake.liveUi({ page: 3 });
    await session.run(0.2);
    // the tape has two pages: page 4 of the dials wraps to its mix page
    expect(screenOf(store)).toMatchObject({ kind: "page", track: 10, page: { key: "mix" } });
  });
});

describe("before the OP-Z sends its UI state", () => {
  it("shows the active track's first page", async () => {
    const { store } = await setup();
    expect(store.model.ui).toBeNull();
    expect(screenOf(store)).toMatchObject({ kind: "page", page: { key: "sound" } });
  });
});
