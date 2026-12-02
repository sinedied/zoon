import { createHash } from "node:crypto";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";

const ROOT = resolve(import.meta.dirname, "../../..");
const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

/** Picks an engine: in the nav bar's picker, or in its menu's list on a narrow screen. */
async function pick(page: Page, engine: string): Promise<void> {
  const menu = page.getByRole("button", { name: "menu" });
  if (await menu.isVisible()) {
    await menu.click();
    await page.locator(`[role="option"][data-id="${engine}"]`).click();
    return;
  }
  await page.getByRole("combobox", { name: "engine" }).selectOption(engine);
}

async function open(page: Page, engine = "engines/supasaw"): Promise<void> {
  await page.goto("/");
  await expect(
    page.getByRole("combobox", { name: "engine" }).or(page.getByRole("button", { name: "menu" })),
  ).toBeVisible();
  await pick(page, engine);
  await expect(page.getByRole("button", { name: /^build and checks: ok/ })).toBeVisible();
}

/** Loads supasaw, plays a note from the computer keyboard and waits for the meters to move. */
test("plays a note and the meters move", async ({ page }) => {
  await open(page);
  // the engine's status (its row in engines/README.md) by its name, its version (plug.json) among its facts
  const row = /\|\s*`supasaw`\s*\|[^|]*\|\s*([^|]+?)\s*\|/.exec(readFileSync(join(ROOT, "engines/README.md"), "utf8"));
  const facts = page.getByRole("region", { name: "engine" });
  await expect(facts.locator("h1 .state")).toHaveText(row![1]!);
  const plug = JSON.parse(readFileSync(join(ROOT, "engines/supasaw/plug.json"), "utf8"));
  await expect(facts.locator('[data-fact="version"]')).toHaveText(String(plug.engine_version));
  const peak = page.getByRole("meter", { name: "left peak" });
  await expect(peak).toHaveAttribute("aria-valuenow", "-60");
  await page.keyboard.down("KeyA");
  await expect
    .poll(async () => Number(await peak.getAttribute("aria-valuenow")), { timeout: 10_000 })
    .toBeGreaterThan(-40);
  // the scope is normalized: its gain beside its name
  await expect(page.locator("lab-scope #scope-gain")).toHaveText(/^(0|\+\d+) dB$/);
  await expect(page.getByRole("button", { name: /^key F3/ })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.up("KeyA");
  await expect(page.getByRole("button", { name: /^key F3/ })).toHaveAttribute("aria-pressed", "false");
  // the meters' details: the highest sample and the loudness, until reset (after panic: silence)
  const detail = (name: string) => page.locator(`lab-scope [data-level="${name}"]`);
  await expect(detail("peak")).toHaveText(/-\d+\.\d dBFS/);
  await expect(detail("integrated")).toHaveText(/i-\d+\.\d/);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "reset", exact: true }).click();
  await expect(detail("peak")).toHaveText("−∞ dBFS");
  await expect(detail("rms")).toHaveText("−∞ dBFS");
  await expect(detail("integrated")).toHaveText("i–");
  // the checks live in the nav bar's status popover
  await page.getByRole("button", { name: /^build and checks/ }).click();
  await expect(page.getByText("ABI checks: 0 errors")).toBeVisible();
});

test("the desktop engine picker groups send, tape, and master FX", async ({ page }) => {
  await open(page);
  const picker = page.getByRole("combobox", { name: "engine", exact: true });
  await expect(picker.locator('optgroup[label="fx"] option[value="engines/space"]')).toHaveText("space");
  await expect(picker.locator('optgroup[label="tape fx"] option[value="engines/gater"]')).toHaveText("gater");
  await expect(picker.locator('optgroup[label="master fx"] option[value="engines/push"]')).toHaveText("push");
  await picker.selectOption("engines/push");
  await expect(picker).toHaveValue("engines/push");
});

test("an FX key table follows the selected tape key", async ({ page }) => {
  await open(page, "engines/gater");
  const tape = page.getByRole("region", { name: "tape · gater" });
  const rows = page.getByRole("group", { name: "table keys" }).getByRole("combobox", { name: "keys row" });
  await expect(rows).toHaveValue("0");
  await tape.getByRole("button", { name: "tape black key 3, hold 50 %" }).click();
  await expect(rows).toHaveValue("5");
  await tape.getByRole("button", { name: "tape black key 4, 2nd half 50 %" }).click();
  await expect(rows).toHaveValue("8");
});

test("has no audio, rebuild, monitor or MIDI-connect controls: keys start the audio, MIDI connects by itself", async ({
  page,
}) => {
  await open(page);
  // all well: the status is its green dot alone (its name still says it)
  const status = page.getByRole("button", { name: "build and checks: ok" });
  await expect(status).not.toContainText("ok");
  expect((await status.boundingBox())!.width).toBeLessThanOrEqual(36);
  await expect(page.getByRole("button", { name: /start audio|audio on|rebuild|connect midi/ })).toHaveCount(0);
  await page.locator("summary", { hasText: "global" }).click();
  await expect(page.getByRole("region", { name: "midi" })).toBeVisible();
  await expect(page.getByRole("slider", { name: "monitor" })).toHaveCount(0);
  await expect(page.getByText(/^(midi…|no midi|midi blocked|no web midi|midi: .+)$/)).toBeVisible();
  await expect(page.getByRole("button", { name: "panic" })).toBeVisible();
});

test("the keys play whatever has the focus: a knob, the engine picker", async ({ page }) => {
  await open(page);
  const attack = page.getByRole("slider", { name: "attack", exact: true });
  await attack.focus();
  const before = await attack.getAttribute("aria-valuenow");
  await page.keyboard.down("KeyA");
  await expect(page.getByRole("button", { name: /^key F3/ })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.up("KeyA");
  await expect(attack).toHaveAttribute("aria-valuenow", before!);
  await expect(attack).toBeFocused();
  // the knob still turns with its own keys
  await page.keyboard.press("ArrowUp");
  await expect(attack).toHaveAttribute("aria-valuenow", String(Math.min(255, Number(before) + 1)));

  const picker = page.getByRole("combobox", { name: "engine" });
  await picker.focus();
  await page.keyboard.down("KeyS");
  await expect(page.getByRole("button", { name: /^key G3/ })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.up("KeyS");
  await expect(picker).toHaveValue("engines/supasaw");
});

test("keys play at the velocity knob's 100, at 127 with shift (keyboard and pointer)", async ({ page }) => {
  // record the notes the page sends to the worklet
  await page.addInitScript(() => {
    const notes: number[] = [];
    (window as unknown as { notes: number[] }).notes = notes;
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (this: MessagePort, m: unknown, ...rest: unknown[]) {
      const n = m as { type?: string; velocity?: number };
      if (n?.type === "note" && n.velocity) notes.push(n.velocity);
      return (post as (...a: unknown[]) => void).call(this, m, ...rest);
    };
  });
  await open(page);
  const notes = () => page.evaluate(() => (window as unknown as { notes: number[] }).notes);
  await page.keyboard.down("KeyA");
  await expect.poll(notes).toEqual([100]);
  await page.keyboard.up("KeyA");
  await page.keyboard.down("Shift");
  await page.keyboard.down("KeyS");
  await page.keyboard.up("KeyS");
  await page.keyboard.up("Shift");
  await expect.poll(notes).toEqual([100, 127]);
  const key = page.getByRole("button", { name: /^key G3$/ });
  await key.click({ modifiers: ["Shift"] });
  await expect.poll(notes).toEqual([100, 127, 127]);
  await key.click();
  await expect.poll(notes).toEqual([100, 127, 127, 100]);
});

test("A plays F, the black keys sit on W E R · Y U, Z and X change the octave", async ({ page }) => {
  await open(page);
  const pressed = (name: string) => page.getByRole("button", { name: new RegExp(`^key ${name}$`) });
  for (const [code, note] of [
    ["KeyA", "F3"],
    ["KeyW", "F#3"],
    ["KeyG", "C4"],
    ["KeyY", "C#4"],
    ["Quote", "B4"],
  ] as const) {
    await page.keyboard.down(code);
    await expect(pressed(note)).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.up(code);
  }
  await page.keyboard.press("KeyX");
  await page.keyboard.down("KeyA");
  await expect(pressed("F4")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.up("KeyA");
  await page.keyboard.press("KeyZ");
  await page.keyboard.press("KeyZ");
  await page.keyboard.down("KeyA");
  await expect(pressed("F2")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.up("KeyA");
  await expect(page.getByRole("button", { name: /^octave down \(octave -1\)/ })).toBeVisible();
});

test("the encoders and the knobs set the engine track's bytes", async ({ page }) => {
  await open(page);
  const p1 = page.getByRole("slider", { name: /^green encoder/ });
  await p1.focus();
  const before = Number(await p1.getAttribute("aria-valuenow"));
  await page.keyboard.press("ArrowUp");
  await expect(p1).toHaveAttribute("aria-valuenow", String(Math.min(255, before + 1)));

  await page.locator("summary", { hasText: "global" }).click();
  const style = page.getByRole("slider", { name: "note style" });
  await style.focus();
  await page.keyboard.press("Home");
  await expect(style).toHaveAttribute("aria-valuetext", "poly");
  await page.keyboard.press("ArrowUp");
  await expect(style).toHaveAttribute("aria-valuetext", "mono");
  const shape = page.getByRole("slider", { name: "shape", exact: true });
  await shape.focus();
  await page.keyboard.press("End");
  await expect(shape).toHaveAttribute("aria-valuetext", "saw (single)");
});

test("FX before GLOBAL: FX1 and FX2 pick their effect from the OP-Z's lists, each reset gives its default back", async ({
  page,
}) => {
  await open(page);
  const titles = await page.locator("details > summary h2").allTextContents();
  expect(titles.map((t) => t.toLowerCase())).toEqual(["presets", "fx", "global", "output"]);
  await page.locator("summary", { hasText: "fx" }).click();
  const fx1 = page.getByRole("region", { name: "fx 1", exact: true });
  const fx2 = page.getByRole("region", { name: "fx 2", exact: true });
  const pick1 = page.getByRole("combobox", { name: "fx 1 effect" });
  const pick2 = page.getByRole("combobox", { name: "fx 2 effect" });
  await expect(pick1).toHaveValue("34");
  await expect(pick2).toHaveValue("43");
  // TE's effects, then zoon's effects for that track (never a tape-only one)
  expect(await pick1.locator(":scope > option").allTextContents()).toEqual([
    "delay",
    "reverb",
    "dist",
    "crush",
    "fdn reverb",
    "chorus",
  ]);
  expect(await pick2.locator(":scope > option").allTextContents()).toEqual([
    "reverb",
    "dist",
    "crush",
    "fdn reverb",
    "chorus",
  ]);
  for (const p of [pick1, pick2]) {
    const ours = await p.locator('optgroup[label="zoon"] option').allTextContents();
    expect(ours).toContain("pingpong");
    expect(ours).not.toContain("gater");
  }
  await expect(fx1.getByRole("slider", { name: "timing" })).toHaveAttribute("aria-valuetext", "3/16");
  await expect(fx2.getByRole("slider", { name: "pre-delay" })).toHaveAttribute("aria-valuetext", "33 ms");
  await expect(fx2.getByRole("slider", { name: "decay" })).toHaveAttribute("aria-valuenow", "114");
  // the OS pins FX tracks' pan and level: no knobs for them; the dry level and the track's LFO are there
  for (const fx of [fx1, fx2]) {
    for (const name of ["pan", "balance", "level"])
      await expect(fx.getByRole("slider", { name, exact: true })).toHaveCount(0);
    await expect(fx.getByRole("slider", { name: "dry level" })).toBeVisible();
    await expect(fx.getByRole("group", { name: /lfo$/ }).getByRole("slider")).toHaveCount(4);
  }
  // another effect: its knob names, its bytes; FX timing only for the effects that use it
  await pick1.selectOption("99");
  await expect(fx1.getByRole("slider", { name: "amount", exact: true })).toHaveAttribute("aria-valuenow", "0");
  await expect(fx1.getByRole("slider", { name: "cutoff", exact: true })).toHaveAttribute("aria-valuenow", "127");
  await expect(fx1.getByRole("slider", { name: "timing" })).toHaveCount(0);
  // a zoon effect: linked into the module, its preset and names, at most FX2's pool (known once it plays: a key
  // starts the audio)
  await page.keyboard.press("KeyA");
  await pick2.selectOption("engines/rebound");
  await expect(page.getByRole("button", { name: /^build and checks: ok/ })).toBeVisible({ timeout: 30_000 });
  await expect(fx2.getByRole("slider", { name: "feedback" })).toHaveAttribute("aria-valuenow", "130");
  await expect(fx2.getByRole("slider", { name: "width", exact: true })).toBeVisible();
  await expect(fx2.getByText("buffer 256 KB (asks 2 MB: fx 2's pool)")).toBeVisible({ timeout: 15_000 });
  await pick2.selectOption("13");
  await expect(fx2.getByRole("slider", { name: "depth", exact: true }).first()).toHaveAttribute("aria-valuenow", "255");
  await expect(fx2.getByText(/^buffer/)).toHaveCount(0);
  // kept in this browser (saved a moment after a change)
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("zoon-lab:v2") ?? "{}").chain?.fxModels))
    .toEqual([99, 13]);
  await page.reload();
  await expect(page.getByRole("button", { name: /^build and checks: ok/ })).toBeVisible();
  // the open sections are remembered too
  if (!(await pick1.isVisible())) await page.locator("summary", { hasText: "fx" }).click();
  await expect(pick1).toHaveValue("99");
  await expect(pick2).toHaveValue("13");
  // no intro line, no shared reset: each track has its own, muted, after its picker
  await expect(page.locator("lab-fx").getByText(/sends feed them/)).toHaveCount(0);
  await expect(page.locator("lab-fx").getByRole("button", { name: "reset", exact: true })).toHaveCount(0);
  const reset1 = fx1.getByRole("button", { name: "reset fx 1" });
  await expect(reset1).toHaveClass(/quiet/);
  await reset1.click();
  await expect(pick1).toHaveValue("34");
  await expect(pick2).toHaveValue("13");
  await expect(fx1.getByRole("slider", { name: "feedback" })).toHaveAttribute("aria-valuenow", "160");
  await fx2.getByRole("button", { name: "reset fx 2" }).click();
  await expect(pick2).toHaveValue("43");
  await page.locator("summary", { hasText: "global" }).click();
  const global = page.locator("lab-global");
  await expect(global.getByRole("region", { name: "fx 1" })).toHaveCount(0);
  // the master's chorus: off by default
  await expect(global.getByRole("region", { name: "master" }).getByRole("slider", { name: "chorus" })).toHaveAttribute(
    "aria-valuetext",
    "off",
  );
  // MIDI keeps only its channel knob
  await expect(page.getByRole("region", { name: "midi" }).locator("p")).toHaveCount(0);
});

test("the output's viewers turn on and off, and it docks at the bottom of the window, remembered", async ({ page }) => {
  await open(page);
  const tools = page.getByRole("toolbar", { name: "output viewers" });
  // scope, spectrum and meters at first; the envelopes off
  for (const [name, on] of [
    ["scope", "true"],
    ["spectrum", "true"],
    ["envelopes", "false"],
    ["meters", "true"],
  ] as const) {
    await expect(tools.getByRole("button", { name, exact: true })).toHaveAttribute("aria-pressed", on);
  }
  await expect(page.getByLabel("envelope levels")).toHaveCount(0);
  await tools.getByRole("button", { name: "envelopes" }).click();
  await expect(page.getByLabel("envelope levels")).toBeVisible();
  await tools.getByRole("button", { name: "scope" }).click();
  await expect(page.getByLabel("oscilloscope")).toHaveCount(0);

  await tools.getByRole("button", { name: "dock" }).click();
  await expect(page.locator("summary", { hasText: "output" })).toHaveCount(0);
  const dock = page.getByRole("complementary", { name: "output" });
  const box = (await dock.boundingBox())!;
  expect(box.y + box.height).toBeCloseTo(1000, 0);
  // its viewers 16 % of the window's height (160 px here), the toolbar and padding 53 px more; at most 180 px
  expect(box.height).toBeCloseTo(213, -1);
  await page.setViewportSize({ width: 1366, height: 1600 });
  expect((await dock.boundingBox())!.height).toBeCloseTo(233, -1);
  await page.setViewportSize({ width: 1366, height: 1000 });
  // once the page has saved (300 ms after a change)
  await page.waitForTimeout(600);
  await page.reload();
  await expect(dock.getByLabel("envelope levels")).toBeVisible();
  await expect(dock.getByLabel("oscilloscope")).toHaveCount(0);
  const peak = dock.getByRole("meter", { name: "left peak" });
  await page.keyboard.down("KeyA");
  await expect
    .poll(async () => Number(await peak.getAttribute("aria-valuenow")), { timeout: 10_000 })
    .toBeGreaterThan(-40);
  await page.keyboard.up("KeyA");

  await dock.getByRole("button", { name: "undock" }).click();
  await expect(dock).toHaveCount(0);
  await expect(page.locator("summary", { hasText: "output" })).toBeVisible();
});

test("the tweaks and the tables fold, under the engine and above the OP-Z; none, no section", async ({ page }) => {
  // supasaw has neither: no tweaks section, no tables section
  await open(page);
  await expect(page.locator("summary", { hasText: "tweaks" })).toHaveCount(0);
  await expect(page.locator("summary", { hasText: "tables" })).toHaveCount(0);

  // tonic has both: the tweaks fold right under the engine, the tables under them, above the OP-Z, folding too
  await pick(page, "engines/tonic");
  await expect(page.getByRole("button", { name: /^build and checks: ok/ })).toBeVisible();
  const tweakFold = page.locator("summary", { hasText: "tweaks" });
  await tweakFold.click();
  await expect(page.getByRole("slider", { name: "bursts" })).toHaveCount(0);
  await tweakFold.click();
  await expect(page.getByRole("slider", { name: "bursts" })).toBeVisible();
  const engineBox = (await page.getByRole("region", { name: "engine" }).boundingBox())!;
  expect((await tweakFold.boundingBox())!.y).toBeGreaterThanOrEqual(engineBox.y + engineBox.height - 1);
  const tweaks = (await page.getByRole("region", { name: "tweaks" }).boundingBox())!;
  const tables = page.locator("summary", { hasText: "tables" });
  const device = (await page.getByRole("region", { name: "op-z" }).boundingBox())!;
  const top = (await tables.boundingBox())!.y;
  expect(top).toBeGreaterThanOrEqual(tweaks.y + tweaks.height - 1);
  expect(top).toBeLessThan(device.y);
  await tables.click();
  await expect(page.getByRole("combobox", { name: /kit/ })).toHaveCount(0);
  await tables.click();
  await expect(page.locator("lab-tables")).toBeVisible();

  // gater has a table but no tweaks: no tweaks label, knobs or blurb; its table right under the engine
  await pick(page, "engines/gater");
  await expect(page.getByRole("button", { name: /^build and checks: ok/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "tweaks" })).toHaveCount(0);
  await expect(page.locator("summary", { hasText: "tweaks" })).toHaveCount(0);
  await expect(page.getByText(/no tweaks/i)).toHaveCount(0);
  const engine = (await page.getByRole("region", { name: "engine" }).boundingBox())!;
  const gaterTables = (await page.locator("summary", { hasText: "tables" }).boundingBox())!;
  const tape = (await page.getByRole("region", { name: "tape · gater" }).boundingBox())!;
  expect(gaterTables.y).toBeGreaterThanOrEqual(engine.y + engine.height - 1);
  expect(gaterTables.y).toBeLessThan(tape.y);
});

test.describe("an effect under test", () => {
  test("comes first, its source after the presets; the FX1/FX2 switch moves it", async ({ page }) => {
    await open(page, "engines/rebound");
    const titles = await page.locator("details > summary h2").allTextContents();
    expect(titles.map((t) => t.toLowerCase())).toEqual(["tweaks", "presets", "synth", "global", "output"]);
    const fx = page.getByRole("region", { name: "fx", exact: true });
    const presets = page.locator("summary", { hasText: "presets" });
    expect((await fx.boundingBox())!.y).toBeLessThan((await presets.boundingBox())!.y);
    // no "FX" title, no intro line, no shared reset
    await expect(fx.getByRole("heading", { name: "fx", exact: true })).toHaveCount(0);
    await expect(fx.getByText(/under test, fed by/)).toHaveCount(0);
    const under = page.getByRole("region", { name: "fx 1 · pingpong" });
    // the engine's track: the blue dot instead of a reset; the other track keeps its picker and reset
    await expect(under.getByRole("img", { name: "the engine under test plays here" })).toBeVisible();
    await expect(under.getByRole("button", { name: /^reset/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "reset fx 2" })).toBeVisible();
    await expect(under.getByRole("slider", { name: "feedback" })).toHaveAttribute("aria-valuenow", "130");
    await expect(page.getByRole("combobox", { name: "fx 1 effect" })).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "fx 2 effect" })).toBeVisible();
    await under.getByRole("button", { name: "fx 2" }).click();
    const moved = page.getByRole("region", { name: "fx 2 · pingpong" });
    await expect(moved.getByRole("slider", { name: "feedback" })).toHaveAttribute("aria-valuenow", "130");
    await expect(page.getByRole("combobox", { name: "fx 1 effect" })).toHaveValue("34");
    await expect(page.getByRole("combobox", { name: "fx 2 effect" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^build and checks: ok/ })).toBeVisible();
  });

  test("plays from a synth on the keys or from the loop, started and stopped", async ({ page }) => {
    await open(page, "engines/rebound");
    const peak = page.getByRole("meter", { name: "left peak" });
    const level = async () => Number(await peak.getAttribute("aria-valuenow"));
    await expect(page.getByRole("combobox", { name: "source engine" })).toHaveValue("engines/supasaw");
    await expect(page.locator("oz-opz")).toHaveCount(1);
    await page.keyboard.down("KeyA");
    await expect.poll(level, { timeout: 10_000 }).toBeGreaterThan(-40);
    await page.keyboard.up("KeyA");

    await page.getByRole("group", { name: "source" }).getByRole("button", { name: "loop" }).click();
    await expect(page.locator("oz-opz")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^build and checks: ok/ })).toBeVisible();
    // one line: play, the loop picked, a file to choose, the gain and the lead's mix
    const source = page.locator("lab-source");
    await expect(source.getByRole("region", { name: "mix" })).toBeVisible();
    await expect(source.getByRole("slider", { name: "gain" })).toBeVisible();
    await expect(source.getByRole("button", { name: "file…" })).toBeVisible();
    await expect(source.getByText(/its sends feed/)).toHaveCount(0);
    const play = source.getByRole("button", { name: "play", exact: true });
    const knob = (await source.getByRole("slider", { name: "level", exact: true }).boundingBox())!;
    expect(Math.abs(knob.y - (await play.boundingBox())!.y)).toBeLessThan(knob.height);
    await source.getByRole("combobox", { name: "loop" }).selectOption("groove");
    await expect.poll(level, { timeout: 15_000 }).toBeLessThan(-59);
    await play.click();
    await expect.poll(level, { timeout: 10_000 }).toBeGreaterThan(-30);
    await page.getByRole("button", { name: "stop", exact: true }).click();
    await expect.poll(level, { timeout: 15_000 }).toBeLessThan(-59);
    // Space plays and stops it too, whatever has the focus (here the loop's picker, which Space would open)
    await source.getByRole("combobox", { name: "loop" }).focus();
    await page.keyboard.press("Space");
    await expect(source.getByRole("button", { name: "stop", exact: true })).toBeVisible();
    await expect.poll(level, { timeout: 10_000 }).toBeGreaterThan(-30);
    await page.keyboard.press("Space");
    await expect(play).toBeVisible();
    await expect.poll(level, { timeout: 15_000 }).toBeLessThan(-59);

    await page.getByRole("group", { name: "source" }).getByRole("button", { name: "synth" }).click();
    await expect(page.locator("oz-opz")).toHaveCount(1);
    // with the synth, Space is the focused control's again (the synth button: nothing changes), no loop plays
    await page.keyboard.press("Space");
    await expect(page.locator("oz-opz")).toHaveCount(1);
    await expect.poll(level, { timeout: 15_000 }).toBeLessThan(-59);
  });

  test("panic and Escape stop the playing loop", async ({ page }) => {
    await open(page, "engines/vinyl");
    const source = page.locator("lab-source");
    await source.getByRole("group", { name: "source" }).getByRole("button", { name: "loop" }).click();
    await source.getByRole("combobox", { name: "loop" }).selectOption("groove");
    const play = source.getByRole("button", { name: "play", exact: true });
    const peak = page.getByRole("meter", { name: "left peak" });
    const level = async () => Number(await peak.getAttribute("aria-valuenow"));

    for (const panic of ["button", "Escape"]) {
      await play.click();
      await expect.poll(level, { timeout: 10_000 }).toBeGreaterThan(-30);
      if (panic === "button") await page.getByRole("button", { name: "panic" }).click();
      else await page.keyboard.press("Escape");
      await expect(play).toBeVisible({ timeout: 3_000 });
      await expect.poll(level, { timeout: 5_000 }).toBeLessThan(-59);
    }
  });

  test("Vinyl crackles only while the master loop is playing", async ({ page }) => {
    await open(page, "engines/vinyl");
    const source = page.locator("lab-source");
    await source.getByRole("group", { name: "source" }).getByRole("button", { name: "loop" }).click();
    for (const name of ["wear", "crackle", "density"]) {
      await page.getByRole("slider", { name, exact: true }).press("End");
    }

    // A silent, 16-bit mono loop isolates Vinyl's crackle from any audio or FX tails.
    const wav = Buffer.alloc(44 + 128);
    wav.write("RIFF", 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(44_100, 24);
    wav.writeUInt32LE(88_200, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(wav.length - 44, 40);
    await source.locator("input[type=file]").setInputFiles({ name: "silence.wav", mimeType: "audio/wav", buffer: wav });
    await expect(source.getByRole("combobox", { name: "loop" })).toHaveValue("dropped");

    const play = source.getByRole("button", { name: "play", exact: true });
    const peak = page.getByRole("meter", { name: "left peak" });
    const level = async () => Number(await peak.getAttribute("aria-valuenow"));
    await play.click();
    await expect.poll(level, { intervals: [20], timeout: 10_000 }).toBeGreaterThan(-50);
    await source.getByRole("button", { name: "stop", exact: true }).click();
    await expect.poll(level).toBe(-60);
    // A single quiet meter update could be a gap between crackles.
    const stoppedPeak = await peak.evaluate(
      (meter) =>
        new Promise<number>((resolve) => {
          let max = Number(meter.getAttribute("aria-valuenow"));
          const observer = new MutationObserver(
            () => (max = Math.max(max, Number(meter.getAttribute("aria-valuenow")))),
          );
          observer.observe(meter, { attributeFilter: ["aria-valuenow"] });
          window.setTimeout(() => {
            observer.disconnect();
            resolve(max);
          }, 500);
        }),
    );
    expect(stoppedPeak).toBe(-60);
    await play.click();
    await expect.poll(level, { intervals: [20], timeout: 10_000 }).toBeGreaterThan(-50);
  });

  test("on the master: its block on top, FX1 and FX2 in their own folding section after the synth", async ({
    page,
  }) => {
    await open(page, "engines/vinyl");
    const master = page.getByRole("region", { name: "master · vinyl" });
    await expect(master.getByRole("slider", { name: "wear" })).toBeVisible();
    const titles = await page.locator("details > summary h2").allTextContents();
    expect(titles.map((t) => t.toLowerCase())).toEqual(["tweaks", "presets", "synth", "fx", "global", "output"]);
    const fxTop = page.getByRole("region", { name: "fx", exact: true });
    await expect(fxTop.getByRole("combobox", { name: "fx 1 effect" })).toHaveCount(0);
    const fold = page.locator("details", { has: page.locator("summary", { hasText: "fx" }) });
    await expect(fold).not.toHaveAttribute("open");
    await fold.locator("summary").click();
    await expect(fold.getByRole("combobox", { name: "fx 1 effect" })).toBeVisible();
    await expect(fold.getByRole("combobox", { name: "fx 2 effect" })).toBeVisible();
    await expect(fold.getByRole("region", { name: "master · vinyl" })).toHaveCount(0);
    // the switch's two halves touch: no gap between them
    await page.getByRole("group", { name: "source" }).getByRole("button", { name: "loop" }).click();
    const halves = page.getByRole("group", { name: "source" }).getByRole("button");
    const [a, b] = [(await halves.nth(0).boundingBox())!, (await halves.nth(1).boundingBox())!];
    expect(Math.abs(b.x - (a.x + a.width))).toBeLessThanOrEqual(1);
  });

  test("loops the files of packages/lab/loops (the first at first, updated live) or one dropped on the source's line", async ({
    page,
  }) => {
    const file = join(ROOT, "packages/lab/loops/zz-e2e loop.wav");
    // a second of a loud 220 Hz tone, 16-bit mono
    const frames = 44_100;
    const wav = Buffer.alloc(44 + 2 * frames);
    wav.write("RIFF", 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(44_100, 24);
    wav.writeUInt32LE(88_200, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(2 * frames, 40);
    for (let i = 0; i < frames; i++)
      wav.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / 44_100) * 16_000), 44 + 2 * i);
    try {
      await open(page, "engines/rebound");
      const source = page.locator("lab-source");
      // a file dropped on the line while the synth plays: the loop, playing that file
      const drop = await page.evaluateHandle(
        (bytes) => {
          const dt = new DataTransfer();
          dt.items.add(new File([new Uint8Array(bytes)], "dropped.wav", { type: "audio/wav" }));
          return dt;
        },
        [...wav],
      );
      await source.dispatchEvent("dragenter", { dataTransfer: drop });
      await expect(source.getByText("drop a WAV or AIFF file to loop it")).toBeVisible();
      await source.dispatchEvent("drop", { dataTransfer: drop });
      await expect(source.getByText("drop a WAV or AIFF file to loop it")).toHaveCount(0);
      const picker = source.getByRole("combobox", { name: "loop" });
      await expect(picker).toHaveValue("dropped");
      await expect(picker.locator('optgroup[label="dropped"] option')).toHaveText("dropped.wav");

      // a file saved into the folder shows up in the picker; picked, it plays
      writeFileSync(file, wav);
      const folder = picker.locator('optgroup[label="packages/lab/loops"] option');
      await expect(folder.filter({ hasText: "zz-e2e loop.wav" })).toHaveCount(1, { timeout: 10_000 });
      await picker.selectOption("zz-e2e loop.wav");
      const peak = page.getByRole("meter", { name: "left peak" });
      const level = async () => Number(await peak.getAttribute("aria-valuenow"));
      await source.getByRole("button", { name: "play", exact: true }).click();
      await expect.poll(level, { timeout: 10_000 }).toBeGreaterThan(-30);
      await source.getByRole("button", { name: "stop", exact: true }).click();

      // a fresh page with nothing picked plays the folder's first file (once the page's own save has gone by)
      await page.waitForTimeout(600);
      await page.evaluate(() => {
        const saved = JSON.parse(localStorage.getItem("zoon-lab:v2") ?? "{}");
        saved.source.loop = null;
        localStorage.setItem("zoon-lab:v2", JSON.stringify(saved));
      });
      await page.reload();
      await expect(picker).toHaveValue((await folder.first().getAttribute("value"))!);

      rmSync(file);
      await expect(folder.filter({ hasText: "zz-e2e loop.wav" })).toHaveCount(0, { timeout: 10_000 });
    } finally {
      rmSync(file, { force: true });
    }
  });
});

test.describe("an effect for the tape track", () => {
  test("plays on tape only: its two pages, the sequencer, the ducker, the keys and the step grid", async ({ page }) => {
    await open(page, "engines/gater");
    const tape = page.getByRole("region", { name: "tape · gater" });
    await expect(tape).toBeVisible();
    await expect(page.getByRole("combobox", { name: "engine", exact: true })).toHaveValue("engines/gater");
    // The engine heading identifies the track even with the picker closed.
    await expect(page.getByRole("region", { name: "engine" }).locator("h1 .pill")).toHaveText("tape");
    // tape only: FX1 and FX2 keep their built-in effects, in their own folding section after the synth; no track switch
    const titles = await page.locator("details > summary h2").allTextContents();
    expect(titles.map((t) => t.toLowerCase())).toEqual(["tables", "presets", "synth", "fx", "global", "output"]);
    const fx1 = page.getByRole("region", { name: "fx 1", exact: true });
    await expect(fx1).toHaveCount(0);
    await page.locator("summary", { hasText: "fx" }).click();
    expect((await tape.boundingBox())!.y).toBeLessThan((await fx1.boundingBox())!.y);
    await expect(page.getByRole("combobox", { name: "fx 1 effect" })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "fx 2 effect" })).toBeVisible();
    await expect(tape.getByRole("group", { name: "the engine plays on" })).toHaveCount(0);
    // the tape's pages: P1, P2, filter, reso; its sends, pan and level; no LFO, no dry level
    for (const name of ["length", "shape", "filter", "reso", "fx 1", "fx 2", "pan", "level"]) {
      await expect(tape.getByRole("slider", { name, exact: true })).toBeVisible();
    }
    // P2 bipolar by the engine's flags (signed around the centre), P1 not; the preset's play mode
    await expect(tape.getByRole("slider", { name: "length" })).toHaveAttribute("aria-valuetext", "128");
    await expect(tape.getByRole("slider", { name: "shape" })).toHaveAttribute("aria-valuetext", "0");
    await expect(tape.getByRole("slider", { name: "play mode" })).toHaveAttribute("aria-valuetext", "mono");
    await expect(tape.getByRole("slider", { name: "dry level" })).toHaveCount(0);
    // the tape's keys, named by the engine's 24-row keys table
    const keys = tape.getByRole("group", { name: "tape keys" }).getByRole("button");
    await expect(keys).toHaveCount(24);
    await expect(tape.getByRole("button", { name: "tape white key 1, 1/2" })).toBeVisible();
    await expect(tape.getByRole("button", { name: "tape white key 3, hold" })).toBeVisible();
    await expect(tape.getByRole("button", { name: "tape black key 3, hold 50 %" })).toBeVisible();
    await expect(tape.getByRole("button", { name: "tape white key 8, 1/2 left" })).toBeVisible();
    await expect(tape.getByRole("button", { name: "tape black key 9, 3/2 right 50 %" })).toBeVisible();
    // the grid: gater's plug.json pattern at first, a trance gate (1/2, 1/2, 3/2, an empty step for the 3/2's extra
    // half, four times), the playhead moving while the sequencer plays; nothing to reset or save while it is the pattern
    const steps = tape.getByRole("group", { name: "tape steps" }).getByRole("button");
    await expect(steps).toHaveCount(16);
    for (const k of [0, 4, 8, 12]) {
      for (const [j, name] of ["1/2", "1/2", "3/2"].entries()) {
        await expect(steps.nth(k + j)).toHaveAccessibleName(`step ${k + j + 1}: ${name}`);
      }
      await expect(steps.nth(k + 3)).toHaveAccessibleName(`step ${k + 4}`);
    }
    const save = tape.getByRole("button", { name: "save steps as default" });
    await expect(save).toBeDisabled();
    await expect(tape.getByRole("button", { name: "reset steps" })).toBeDisabled();
    // the source synth plays into it and the gate sets the ducker
    const peak = page.getByRole("meter", { name: "left peak" });
    await page.keyboard.down("KeyA");
    await expect
      .poll(async () => Number(await peak.getAttribute("aria-valuenow")), { timeout: 10_000 })
      .toBeGreaterThan(-40);
    await expect(tape.getByText(/ducker 100 %/)).toBeVisible();
    await expect(tape.locator(".steps button.playing")).toHaveCount(1);
    await page.keyboard.up("KeyA");
    // a tapped key goes into the step clicked; a second click empties it
    await tape.getByRole("button", { name: "tape black key 1, 1/2 50 %" }).click();
    await steps.nth(2).click();
    await expect(steps.nth(2)).toHaveAccessibleName("step 3: 1/2 50 %");
    await steps.nth(2).click();
    await expect(steps.nth(2)).toHaveAttribute("aria-pressed", "false");
    await tape.getByRole("button", { name: "clear" }).click();
    await expect(tape.locator('.steps button[aria-pressed="true"]')).toHaveCount(0);
    await expect(save).toBeEnabled();
    await tape.getByRole("button", { name: "reset steps" }).click();
    await expect(tape.locator('.steps button[aria-pressed="true"]')).toHaveCount(12);
    await expect(steps.nth(2)).toHaveAccessibleName("step 3: 3/2");
    await expect(save).toBeDisabled();
    const transport = tape.getByRole("button", { name: "sequencer plays" });
    await expect(transport).toHaveAttribute("aria-pressed", "true");
    await transport.click();
    await expect(transport).toHaveAttribute("aria-pressed", "false");
    await expect(tape.locator(".steps button.playing")).toHaveCount(0);
    // the lead is always marked for tape: no setting for it
    await expect(tape.getByRole("checkbox")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^build and checks: ok/ })).toBeVisible();
  });
});

test("on the arp track the lfo row is the arpeggiator, and a held key repeats", async ({ page }) => {
  await open(page);
  await page.locator("summary", { hasText: "global" }).click();
  const track = page.getByRole("slider", { name: "track" });
  await track.focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(track).toHaveAttribute("aria-valuetext", "arp");

  const rows = page.locator("lab-rows");
  await expect(rows.getByRole("heading", { name: "arp", exact: true })).toBeVisible();
  await expect(rows.getByRole("heading", { name: "lfo", exact: true })).toHaveCount(0);
  // TE's arp bytes 127, 0, 0, 0, as supasaw's arp preset holds them
  const knobs = { speed: "1/16", pattern: "manual", style: "1 plain", range: "1 oct" } as const;
  for (const [name, text] of Object.entries(knobs)) {
    await expect(rows.getByRole("slider", { name, exact: true })).toHaveAttribute("aria-valuetext", text);
  }
  const pattern = rows.getByRole("slider", { name: "pattern", exact: true });
  await pattern.focus();
  await page.keyboard.press("ArrowUp");
  await expect(pattern).toHaveAttribute("aria-valuetext", "up");
  await page.keyboard.press("ArrowDown");

  // count voice (re)starts while one key is held: the arpeggiator plays it every sixteenth
  await page.evaluate(async () => {
    // the page's own module instance: after a hot update Vite serves it as /src/lab.ts?t=…
    const loaded = performance.getEntriesByType("resource").find((e) => /\/src\/lab\.ts(\?|$)/.test(e.name));
    const url = loaded?.name ?? "/src/lab.ts";
    const { lab } = (await import(/* @vite-ignore */ url)) as typeof import("../src/lab.ts");
    const w = window as unknown as { starts: number };
    w.starts = 0;
    const last: number[] = [];
    lab.onMeter((m) => {
      m.voices.forEach((v, i) => {
        const was = last[i] ?? 0;
        if ((was === 0 || was >= 4) && v.stage >= 1 && v.stage <= 3) w.starts++;
        last[i] = v.stage;
      });
    });
  });
  await page.locator("body").click({ position: { x: 2, y: 2 } });
  await page.keyboard.down("KeyA");
  await page.waitForTimeout(1500);
  await page.keyboard.up("KeyA");
  const starts = await page.evaluate(() => (window as unknown as { starts: number }).starts);
  expect(starts).toBeGreaterThanOrEqual(4);
});

test("an exception in the worklet that is no WebAssembly trap is the lab's, and the engine plays on", async ({
  page,
}) => {
  await open(page);
  const peak = page.getByRole("meter", { name: "left peak" });
  await page.keyboard.down("KeyA");
  await expect.poll(async () => Number(await peak.getAttribute("aria-valuenow"))).toBeGreaterThan(-40);
  await page.keyboard.up("KeyA");
  // a BigInt where the module takes an i32: a TypeError inside the worklet, as a detached buffer was
  await page.evaluate(async () => {
    const loaded = performance.getEntriesByType("resource").find((e) => /\/src\/lab\.ts(\?|$)/.test(e.name));
    const { lab } = (await import(/* @vite-ignore */ loaded?.name ?? "/src/lab.ts")) as typeof import("../src/lab.ts");
    lab.audio.send({ type: "tweak", index: 1n as unknown as number, value: 1 });
  });
  const status = page.getByRole("button", { name: /^build and checks/ });
  await expect(status).toHaveAccessibleName("build and checks: lab error");
  await status.click();
  await expect(page.getByText(/^\s*The lab hit an error \(TypeError: .*\): not your engine/)).toBeVisible();
  await expect(page.getByText(/reboots the unit/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  // the lab loaded the engine again: it plays
  await expect
    .poll(async () => Number(await peak.getAttribute("aria-valuenow")), { timeout: 10_000 })
    .toBeLessThan(-59);
  await page.keyboard.down("KeyA");
  await expect
    .poll(async () => Number(await peak.getAttribute("aria-valuenow")), { timeout: 10_000 })
    .toBeGreaterThan(-40);
  await page.keyboard.up("KeyA");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("keeps the nav bar on one line, its menu a compact list of the engines and MIDI @menu", async ({ page }) => {
    // at least six engines in the list: copies of supasaw (synths) up to six, at least one
    const engines = readdirSync(join(ROOT, "engines")).filter((f) => existsSync(join(ROOT, "engines", f, "plug.json")));
    const copies = Array.from({ length: Math.max(1, 6 - engines.length) }, (_, k) => `zz-e2e-menu-${process.pid}-${k}`);
    for (const id of copies) {
      cpSync(join(ROOT, "engines/supasaw"), join(ROOT, "engines", id), {
        recursive: true,
        filter: (f) => !/[/\\](build|dist)([/\\]|$)/.test(f),
      });
    }
    try {
      await open(page);
      const nav = page.locator("header.top");
      const brand = (await page.getByRole("img", { name: "zoon" }).first().boundingBox())!;
      for (const name of [/^build and checks/, /^panic$/, /^menu$/]) {
        const box = (await nav.getByRole("button", { name }).boundingBox())!;
        expect(Math.abs(box.y + box.height / 2 - (brand.y + brand.height / 2)), String(name)).toBeLessThan(14);
        expect(box.x + box.width).toBeLessThanOrEqual(390);
      }
      // the status is its dot alone (the words stay for screen readers); no picker in the nav itself
      const statusButton = nav.getByRole("button", { name: /^build and checks/ });
      const status = (await statusButton.boundingBox())!;
      expect(status.width).toBeGreaterThanOrEqual(32);
      expect(status.width).toBeLessThanOrEqual(36);
      // the dot sits right after "lab", about as far as "lab" from the logo
      const word = (await nav.locator(".brand .word").boundingBox())!;
      const dot = (await statusButton.locator(".dot").boundingBox())!;
      const space = dot.x - (word.x + word.width);
      expect(space).toBeGreaterThanOrEqual(8);
      expect(space).toBeLessThanOrEqual(16);
      await expect(page.getByRole("combobox", { name: "engine" })).toHaveCount(0);

      const burger = page.getByRole("button", { name: "menu" });
      await burger.click();
      const list = page.getByRole("listbox", { name: "engine" });
      await expect(list).toBeVisible();
      const options = list.getByRole("option");
      expect(await options.count()).toBe(engines.length + copies.length);
      // a compact sheet under the burger, right-aligned to it, as tall as its content
      const sheet = (await page.locator("#menu").boundingBox())!;
      const b = (await burger.boundingBox())!;
      // six entries fit in half the screen; more real engines grow it, still on screen
      expect(sheet.height).toBeLessThan(engines.length + copies.length <= 6 ? 844 / 2 : 844);
      expect(sheet.y).toBeGreaterThanOrEqual(b.y + b.height);
      expect(Math.abs(sheet.x + sheet.width - (b.x + b.width))).toBeLessThanOrEqual(2);
      for (const o of await options.all()) expect((await o.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      // the same ordered groups as the desktop picker, with tape and master FX under their own labels
      const groups = await list.getByRole("group").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
      expect(groups).toEqual(["synth", "drum", "fx", "tape fx", "master fx"]);
      await expect(list.getByRole("group", { name: "tape fx" }).getByRole("option", { name: "gater" })).toBeVisible();
      await expect(list.getByRole("group", { name: "master fx" }).getByRole("option", { name: "push" })).toBeVisible();
      // the current engine is marked and has the focus; the foot says what MIDI is doing
      const current = list.locator('[aria-selected="true"]');
      await expect(current).toHaveCount(1);
      await expect(current).toHaveAttribute("data-id", "engines/supasaw");
      await expect(current).toBeFocused();
      await expect(page.locator("#menu .foot .label")).toHaveText(
        /^(midi…|no midi|midi blocked|no web midi|midi: .+)$/,
      );

      // keys move through the list, Enter picks
      await page.keyboard.press("Home");
      await expect(options.first()).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(options.nth(1)).toBeFocused();
      // Escape closes it
      await page.keyboard.press("Escape");
      await expect(list).toBeHidden();

      // a tap picks an engine and closes the menu
      await burger.click();
      await list.locator(`[data-id="engines/${copies[0]}"]`).click();
      await expect(list).toBeHidden();
      await expect(page.getByRole("region", { name: "engine" })).toContainText(`engines/${copies[0]}`);
      await burger.click();
      await expect(list.locator('[aria-selected="true"]')).toHaveAttribute("data-id", `engines/${copies[0]}`);
      await page.keyboard.press("Escape");
    } finally {
      for (const id of copies) rmSync(join(ROOT, "engines", id), { recursive: true, force: true });
      // a build the dev server started meanwhile can recreate a copy's build/: remove them once more
      await page.waitForTimeout(300);
      for (const id of copies) rmSync(join(ROOT, "engines", id), { recursive: true, force: true });
    }
  });

  test("keeps the encoders in view, never scrolls sideways, and stacks everything in one column", async ({ page }) => {
    await open(page);
    for (const colour of ["green", "blue", "yellow", "red"]) {
      const box = (await page.getByRole("slider", { name: new RegExp(`^${colour} encoder`) }).boundingBox())!;
      expect(box.x, colour).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, colour).toBeLessThanOrEqual(390);
    }
    const attack = (await page.getByRole("slider", { name: "attack", exact: true }).boundingBox())!;
    expect(attack.x).toBeGreaterThanOrEqual(0);
    const engine = (await page.getByRole("region", { name: "engine" }).boundingBox())!;
    const device = (await page.getByRole("region", { name: "op-z" }).boundingBox())!;
    expect(device.y).toBeGreaterThanOrEqual(engine.y + engine.height - 1);

    await page.locator("summary", { hasText: "fx" }).click();
    await page.locator("summary", { hasText: "global" }).click();
    const boxes = [];
    for (const name of ["fx 1", "fx 2", "play", "tempo and mixer", "master", "midi"]) {
      boxes.push((await page.getByRole("region", { name, exact: true }).boundingBox())!);
    }
    for (let i = 1; i < boxes.length; i++) {
      expect(boxes[i]!.x).toBeCloseTo(boxes[0]!.x, 0);
      expect(boxes[i]!.y).toBeGreaterThan(boxes[i - 1]!.y + boxes[i - 1]!.height - 1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});

test.describe("on a copy of an effect", () => {
  const id = `zz-e2e-fx-${process.pid}`;
  const dir = join(ROOT, "engines", id);
  const real = join(ROOT, "engines/rebound");
  const realSums: string[] = [];

  test.beforeAll(() => {
    realSums.push(sha(join(real, "presets.json")), sha(join(real, "plug.json")));
    cpSync(real, dir, { recursive: true, filter: (f) => !/[/\\](build|dist)([/\\]|$)/.test(f) });
  });
  test.afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    expect([sha(join(real, "presets.json")), sha(join(real, "plug.json"))]).toEqual(realSums);
  });

  test("its presets are slot 0's, index 0 the one the OP-Z uses; write mode writes them", async ({ page }) => {
    const file = join(dir, "presets.json");
    await open(page, `engines/${id}`);
    await page.locator("summary", { hasText: "presets" }).click();
    await expect(page.locator("lab-presets").getByText(/^fx1 · slot 0 · 4 of 14$/)).toBeVisible();
    const first = page.getByRole("button", { name: /^load preset 0 rebound/ });
    await expect(first).toContainText("default");
    await expect(page.getByRole("button", { name: /^load preset 1 / })).not.toContainText("default");
    await expect(page.locator("lab-presets").getByRole("button", { name: "export all" })).toHaveClass(/quiet/);
    // turn the effect's feedback, write it over preset 0
    const feedback = page.getByRole("region", { name: `fx 1 · pingpong` }).getByRole("slider", { name: "feedback" });
    await feedback.focus();
    await page.keyboard.press("End");
    const write = page.getByRole("button", { name: "write mode" });
    await write.click();
    await page.getByRole("button", { name: /^write over preset 0 / }).click();
    await expect(page.getByRole("status").filter({ hasText: /^wrote "rebound"/ })).toBeVisible();
    await expect(write).toHaveAttribute("aria-pressed", "false");
    const saved = JSON.parse(readFileSync(file, "utf8")) as Array<{ slot: number; index: number; values: number[] }>;
    expect(saved.find((x) => x.slot === 0 && x.index === 0)!.values[0]).toBe(255);
  });
});

/** A copy of `engine` in engines/ for the tests of a describe block; the real engine's files must not change. */
function engineCopy(engine: string, id: string): void {
  const dir = join(ROOT, "engines", id);
  const real = join(ROOT, "engines", engine);
  const realSums: string[] = [];
  test.beforeAll(() => {
    realSums.push(sha(join(real, "presets.json")), sha(join(real, "plug.json")));
    cpSync(real, dir, { recursive: true, filter: (f) => !/[/\\](build|dist)([/\\]|$)/.test(f) });
  });
  test.afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    expect([sha(join(real, "presets.json")), sha(join(real, "plug.json"))]).toEqual(realSums);
  });
}

test.describe("on a copy of an engine with tweaks", () => {
  const id = `zz-e2e-tw-${process.pid}`;
  engineCopy("tonic", id);

  test("the tweaks' action line stays put when a tweak changes", async ({ page }) => {
    await open(page, `engines/${id}`);
    const line = page.getByRole("group", { name: "tweak actions" });
    const save = line.getByRole("button", { name: "save as defaults" });
    const boxes = async () => [await line.boundingBox(), await save.boundingBox()];
    const before = await boxes();
    await expect(save).toBeDisabled();
    await expect(line.getByText("0 changes")).toBeVisible();
    const bursts = page.getByRole("slider", { name: "bursts" });
    await bursts.focus();
    await page.keyboard.press("ArrowUp");
    await expect(line.getByText("1 change", { exact: true })).toBeVisible();
    await expect(save).toBeEnabled();
    expect(await boxes()).toEqual(before);
    await line.getByRole("button", { name: "reset", exact: true }).click();
    await expect(line.getByText("0 changes")).toBeVisible();
    expect(await boxes()).toEqual(before);
  });

  test("the snapshots menu keeps, loads and deletes the tweaks, in lowercase", async ({ page }) => {
    await open(page, `engines/${id}`);
    const line = page.getByRole("group", { name: "tweak actions" });
    const menu = line.getByRole("button", { name: /^snapshots/ });
    const bursts = page.getByRole("slider", { name: "bursts" });
    const original = await bursts.getAttribute("aria-valuenow");
    await expect(menu).toHaveText("snapshots");

    // + keeps the current tweaks under a name (a default one is offered); names are lowercase as they are typed
    await menu.click();
    await page.getByRole("button", { name: "new snapshot" }).click();
    const name = page.getByRole("textbox", { name: "snapshot name" });
    await expect(name).toHaveValue("snapshot 1");
    await name.fill("Wide");
    await expect(name).toHaveValue("wide");
    await name.press("Enter");
    await expect(menu).toHaveText("wide");
    await expect(page.getByRole("list", { name: "snapshots" })).toBeHidden();

    // change a tweak, keep it as a second one: the current snapshot
    await bursts.focus();
    await page.keyboard.press("ArrowUp");
    await expect(bursts).not.toHaveAttribute("aria-valuenow", original!);
    await menu.click();
    await page.getByRole("button", { name: "new snapshot" }).click();
    await name.fill("");
    await name.pressSequentially("Bright PAD");
    await expect(name).toHaveValue("bright pad");
    await name.press("Enter");
    await expect(menu).toHaveText("bright pad");

    // the current one has the blue dot only; × shows on the hovered row alone, never on the others
    await menu.click();
    const items = page.getByRole("list", { name: "snapshots" }).getByRole("listitem");
    await expect(items).toHaveText(["bright pad", "wide"]);
    await expect(page.getByRole("button", { name: "bright pad", exact: true })).toHaveAttribute("aria-current", "true");
    await page.locator("#snapshots .group").hover();
    await expect(page.getByRole("button", { name: "delete bright pad" })).toBeHidden();
    await expect(page.getByRole("button", { name: "delete wide" })).toBeHidden();
    await items.filter({ hasText: "wide" }).hover();
    await expect(page.getByRole("button", { name: "delete wide" })).toBeVisible();
    await expect(page.getByRole("button", { name: "delete bright pad" })).toBeHidden();

    // a click loads one back
    await page.getByRole("button", { name: "wide", exact: true }).click();
    await expect(bursts).toHaveAttribute("aria-valuenow", original!);
    await expect(line.getByText("0 changes")).toBeVisible();
    await expect(menu).toHaveText("wide");

    // × deletes them
    await menu.click();
    await items.filter({ hasText: "wide" }).hover();
    await page.getByRole("button", { name: "delete wide" }).click();
    await items.filter({ hasText: "bright pad" }).hover();
    await page.getByRole("button", { name: "delete bright pad" }).click();
    await expect(page.getByText("no snapshots yet")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveText("snapshots");
    // no export here any more
    await expect(page.getByRole("button", { name: "export", exact: true })).toHaveCount(0);
  });
});

test.describe("on a copy of a synth", () => {
  const id = `zz-e2e-${process.pid}`;
  const dir = join(ROOT, "engines", id);
  engineCopy("supasaw", id);

  test("write mode writes the sound over a preset and adds a new one to presets.json, then turns off", async ({
    page,
  }) => {
    type Saved = { slot: number; index: number; name: string; default_octave: number; values: number[] };
    const file = join(dir, "presets.json");
    const read = () => JSON.parse(readFileSync(file, "utf8")) as Saved[];
    // the lead slot's first free index (the copy may hold more presets than the repository's)
    const taken = new Set(
      read()
        .filter((p) => p.slot === 1)
        .map((p) => p.index),
    );
    let next = 0;
    while (taken.has(next)) next++;

    await open(page, `engines/${id}`);
    await page.locator("summary", { hasText: "presets" }).click();
    const attack = page.getByRole("slider", { name: "attack", exact: true });
    await attack.focus();
    await page.keyboard.press("End");
    await page.keyboard.press("KeyX");

    const write = page.getByRole("button", { name: "write mode" });
    await write.click();
    await expect(write).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: /^write over preset 0 / }).click();
    await expect(page.getByRole("status").filter({ hasText: /^wrote "trance lead"/ })).toBeVisible();
    // one write per arming: write mode is off again, and the preset just written is the current one
    await expect(write).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByRole("button", { name: /^load preset 0 / })).toHaveAttribute("aria-pressed", "true");
    const lead = read().find((p) => p.slot === 1 && p.index === 0)!;
    expect(lead.name).toBe("trance lead");
    expect(lead.values[2]).toBe(255);
    expect(lead.default_octave).toBe(1);

    await write.click();
    await page.getByRole("button", { name: "new preset" }).click();
    await page.getByRole("textbox", { name: "new preset name" }).fill("e2e wide pad xyz");
    await page.getByRole("textbox", { name: "new preset name" }).press("Enter");
    await expect(page.getByRole("status").filter({ hasText: /^saved "e2e wide pa"/ })).toBeVisible();
    await expect(write).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByRole("button", { name: "new preset" })).toHaveCount(0);
    const added = page.getByRole("button", { name: new RegExp(`^load preset ${next} e2e wide pa$`) });
    await expect(added).toHaveAttribute("aria-pressed", "true");
    expect(read().find((p) => p.slot === 1 && p.index === next)?.name).toBe("e2e wide pa");
    expect(readFileSync(file, "utf8")).toMatch(/"default_octave": 1,\n {4}"values": \[/);

    // the chips are one line, 32 px tall
    expect((await added.boundingBox())!.height).toBe(32);
    // loading marks a preset current; a knob moving the sound clears it
    const unison = page.getByRole("button", { name: /^load preset 1 / });
    await unison.click();
    await expect(unison).toHaveAttribute("aria-pressed", "true");
    await attack.focus();
    await page.keyboard.press("ArrowUp");
    await expect(unison).toHaveAttribute("aria-pressed", "false");

    // another engine: write mode is off again
    await write.click();
    await expect(write).toHaveAttribute("aria-pressed", "true");
    await pick(page, "engines/supasaw");
    await expect(page.getByRole("button", { name: "write mode" })).toHaveAttribute("aria-pressed", "false");
  });
});
