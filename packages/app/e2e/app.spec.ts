import { expect, type Page, test } from "@playwright/test";
import {
  demoState,
  FakeOpz,
  type FakeState,
  parsePlugs,
  parseSlotMap,
  serializePlugs,
  serializeSlotMap,
  setCell,
} from "@zoon/core";

/** Past the intro and the disclaimer, as a returning visitor. */
async function open(page: Page, path = "/") {
  await page.addInitScript(() => {
    localStorage.setItem("zoon:unlocked", "yes");
    localStorage.setItem("zoon:disclaimer", "accepted-2");
  });
  await page.goto(path);
}

function chip(page: Page) {
  return page.getByRole("button", { name: /^connection:/ });
}

async function connectDemo(page: Page) {
  await chip(page).click();
  await page.getByRole("button", { name: "try the demo op-z" }).click();
  await expect(chip(page)).toHaveAccessibleName("connection: demo op-z");
}

/** What the dock says about the job that ran last. */
function job(page: Page) {
  return page.locator("oz-dock section.job");
}

async function backUp(page: Page) {
  await page.getByRole("button", { name: "back up", exact: true }).click();
  await expect(job(page)).toContainText(/^\s*backed up/, { timeout: 45_000 });
}

async function openBackups(page: Page) {
  await page.getByRole("button", { name: /^(last (demo )?backup|(demo )?backups: none yet)/ }).click();
  await expect(page.getByRole("heading", { name: /backups$/ })).toBeVisible();
}

async function pick(page: Page, track: string, slot: number, sound: RegExp, region?: string) {
  await page.getByRole("tab", { name: track }).click();
  await page.getByRole("button", { name: new RegExp(`^slot ${slot}:`) }).click();
  const scope = region ? page.getByRole("region", { name: region }) : page;
  await scope.getByRole("button", { name: sound }).click();
}

test("the gate: enter opens zoon, then the disclaimer once", async ({ page }, info) => {
  await page.goto("/");
  await expect(page.getByText("new life for your OP-Z")).toBeVisible();
  await expect(page.getByRole("button", { name: "enter" })).toBeVisible();
  await expect(page.getByRole("link", { name: "engines" })).toHaveCount(0);
  if (info.project.name === "phone" || info.project.name === "iphone") {
    await page.getByRole("button", { name: "enter" }).click();
  } else {
    // Return anywhere enters too
    await page.keyboard.press("Enter");
  }
  await expect(page.getByRole("heading", { name: "before you start" })).toBeVisible();
  await expect(page.getByRole("link", { name: "take me out" })).toHaveAttribute("href", "https://duckduckgo.com/");
  await page.getByRole("button", { name: "I understand" }).click();
  await expect(page.getByRole("heading", { name: "before you start" })).toBeHidden();
  await expect(page.getByText("last backup")).toBeVisible();

  await page.reload();
  await expect(page.getByRole("link", { name: "engines" })).toBeVisible();
  await expect(page.getByText("new life for your OP-Z")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "before you start" })).toBeHidden();
});

test("the page has its title and a link preview card", async ({ page }) => {
  await open(page);
  await expect(page).toHaveTitle("zoon · new life for your OP-Z");
  const image = await page.locator('meta[property="og:image"]').getAttribute("content");
  expect(image).toBe("https://sinedied.github.io/zoon/og.png");
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute("content", "summary_large_image");
  const card = await page.request.get("og.png");
  expect(card.ok()).toBe(true);
  expect(card.headers()["content-type"]).toBe("image/png");
});

test("about: one-off donations, no GitHub sponsorships yet, a faq, the build", async ({ page }) => {
  await open(page);
  await page.getByRole("link", { name: "about", exact: true }).click();
  await expect(page.getByRole("heading", { name: "about", exact: true })).toBeVisible();
  const coffee = page.getByRole("link", { name: "buy me a coffee", exact: true });
  await expect(coffee).toBeVisible();
  await expect(coffee).toHaveAttribute("href", "https://ko-fi.com/sinedied");
  await expect(coffee).toHaveAttribute("target", "_blank");
  await expect(coffee).toHaveAttribute("rel", "noreferrer");
  await expect(page.getByRole("link", { name: "sponsor on github", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "faq", exact: true })).toBeVisible();
  await expect(page.getByText("My OP-Z froze with a loud constant beep!")).toBeVisible();
  await expect(page.getByRole("link", { name: "GitHub", exact: true })).toHaveAttribute(
    "href",
    "https://github.com/sinedied/zoon/issues/new",
  );
  // the build: its short commit (a -dev suffix unless built in GitHub Actions), linked to it
  const build = page.locator("oz-about-view .build a");
  await expect(build).toHaveText(/^[0-9a-f]{7}(-dev)?$/);
  await expect(build).toHaveAttribute("href", /^https:\/\/github\.com\/sinedied\/zoon-private\/commit\/[0-9a-f]{40}$/);
});

test("engines: the guide lists released engines only", async ({ page }) => {
  await open(page);
  await page.getByRole("link", { name: "engines" }).click();
  await expect(page.getByRole("heading", { name: "engines", exact: true })).toBeVisible();
  await expect(page.getByText("in development")).toHaveCount(0);
  await expect(page.getByText("experimental")).toHaveCount(0);
});

test("engines: the community switch lists the community engines after its notice, and the picker follows", async ({
  page,
}) => {
  await open(page, "/#/engines");
  await expect(page.getByRole("heading", { name: "engines", exact: true })).toBeVisible();
  const toggle = page.locator("oz-engines-view").getByRole("switch", { name: "community" });
  // only a build with community engines (npm run community) has the switch: zoon's CI has none
  test.skip((await toggle.count()) === 0, "no community engines in this build");
  await expect(page.getByRole("heading", { name: "community", exact: true })).toHaveCount(0);
  await toggle.click();
  await expect(page.getByRole("heading", { name: "community engines" })).toBeVisible();
  await page.getByRole("button", { name: "cancel" }).click();
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await page.getByRole("button", { name: "show them" }).click();
  await expect(toggle).toBeChecked();
  await expect(page.getByRole("heading", { name: "community", exact: true })).toBeVisible();
  await expect(page.locator("oz-engines-view").getByRole("list", { name: "community engines" })).toBeVisible();
  await expect(page.locator("oz-engines-view .spec .sig").first()).toHaveText(/^@[\w-]+$/);

  await page.getByRole("link", { name: "device" }).click();
  await connectDemo(page);
  await page.getByRole("tab", { name: "bass" }).click();
  await page.getByRole("button", { name: /^slot 10:/ }).click();
  const band = page.getByRole("region", { name: "community engines" });
  await expect(band.getByRole("listitem").first()).toBeVisible();
  await band.getByRole("switch", { name: "show" }).click();
  await expect(band.getByRole("listitem")).toHaveCount(0);
  await expect(band.getByRole("switch", { name: "show" })).not.toBeChecked();
});

/** The OP-Z docked under the engines page while an engine is tried. */
function dock(page: Page) {
  return page.locator("oz-player section.device");
}

test("engines: try a synth on the docked OP-Z, its pages on shift, its presets with track held", async ({ page }) => {
  await open(page, "/#/engines/supasaw");
  await page.locator("#engine-supasaw").getByRole("button", { name: "try it" }).click();
  await expect(dock(page)).toBeVisible();
  await expect(dock(page).locator("header")).toContainText("supasaw");
  const wide = (page.viewportSize()?.width ?? 0) >= 760;
  // two octaves when the window has room for them, else one; the 16 step keys always
  await expect(dock(page).getByRole("button", { name: /^key / })).toHaveCount(wide ? 24 : 12);
  await expect(dock(page).getByRole("button", { name: /^step / })).toHaveCount(16);
  await expect(page.getByRole("slider", { name: "green encoder: detune" })).toBeVisible();

  await page.keyboard.down("KeyA");
  await expect(page.getByRole("button", { name: "key F3" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.up("KeyA");
  await expect(page.getByRole("button", { name: "key F3" })).toHaveAttribute("aria-pressed", "false");
  await expect(dock(page).getByRole("alert")).toHaveCount(0);

  await page.keyboard.press("Shift");
  await expect(page.getByRole("slider", { name: "green encoder: attack" })).toBeVisible();

  // Space plays and stops, also with a key of the OP-Z focused, which doesn't take it too
  const up = page.getByRole("button", { name: /^octave up/ });
  await up.focus();
  await page.keyboard.press("Space");
  await expect(dock(page).getByRole("button", { name: "play", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(up).toHaveAccessibleName("octave up (octave 0)");
  await page.keyboard.press("Space");
  await expect(dock(page).getByRole("button", { name: "play", exact: true })).toHaveAttribute("aria-pressed", "false");

  const track = dock(page).getByRole("button", { name: "track", exact: true });
  const box = (await track.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(page.getByRole("slider", { name: "blue encoder: style" })).toBeVisible();
  await expect(dock(page).locator(".key.white .led.blink")).toHaveCount(1);
  await expect(dock(page).locator(".enc .light")).toHaveCount(1);
  await page.mouse.up();
  await expect(page.getByRole("slider", { name: "green encoder: attack" })).toBeVisible();

  await page.getByRole("button", { name: "close the player" }).click();
  await expect(dock(page)).toHaveCount(0);
});

test("engines: try an effect from the lead or the loop, which plays with the sequencer", async ({ page }) => {
  await open(page, "/#/engines/space");
  await page.locator("#engine-space").getByRole("button", { name: "try it" }).click();
  await expect(page.getByRole("radio", { name: "lead" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("slider", { name: "green encoder: space" })).toBeVisible();
  const play = dock(page).getByRole("button", { name: "play", exact: true });
  await expect(play).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("radio", { name: "loop" }).click();
  await expect(page.getByRole("radio", { name: "loop" })).toHaveAttribute("aria-checked", "true");
  await expect(play).toHaveAttribute("aria-pressed", "true");
  // the playhead runs on the step keys
  await expect(dock(page).locator(".key.ctl .light")).toHaveCount(1);
  // Esc stops every sound: the loop and the sequencer too
  await page.keyboard.press("Escape");
  await expect(play).toHaveAttribute("aria-pressed", "false");
  await expect(dock(page).locator(".key.ctl .light")).toHaveCount(0);
  await play.click();
  await expect(play).toHaveAttribute("aria-pressed", "true");
  await dock(page).getByRole("button", { name: "stop", exact: true }).click();
  await expect(play).toHaveAttribute("aria-pressed", "false");
  // leaving the engines page closes the player
  await page.getByRole("link", { name: "about" }).click();
  await expect(dock(page)).toHaveCount(0);
});

test("demo: back up the slots, then with the projects", async ({ page }) => {
  await open(page);
  await expect(page.getByText("none yet")).toBeVisible();
  await connectDemo(page);
  await backUp(page);
  await expect(job(page)).not.toContainText("with the 10 projects");

  const projects = page.getByRole("switch", { name: "with projects" });
  await projects.check();
  await expect(page.getByText(/takes about 4 minutes/)).toBeVisible();
  await backUp(page);
  await expect(job(page)).toContainText("backed up, with the 10 projects");

  await openBackups(page);
  await expect(page.getByRole("button", { name: /with projects/ })).toHaveCount(1);
  await expect(page.getByRole("button", { name: /slots only/ })).toHaveCount(1);
  await page.getByRole("button", { name: "done" }).click();

  await page.reload();
  await expect(page.getByRole("switch", { name: "with projects" })).toBeChecked();
});

test("demo: change a sound in one tap, then restore the backup to undo it", async ({ page }) => {
  await open(page);
  await connectDemo(page);
  await backUp(page);

  await pick(page, "bass", 3, /supasaw/);
  await expect(page.getByText("1 slot will change")).toBeVisible();
  await page.getByRole("button", { name: "reset to current" }).click();
  await expect(page.getByText("1 slot will change")).toBeHidden();

  await pick(page, "bass", 3, /supasaw/);
  await page.getByRole("button", { name: "apply", exact: true }).click();
  await expect(job(page)).toContainText("slots changed and checked", { timeout: 45_000 });
  await expect(page.getByText("1 slot will change")).toBeHidden();
  await expect(page.getByRole("button", { name: /^slot 3: supasaw/ })).toBeVisible();

  await openBackups(page);
  await page.getByRole("button", { name: /slots only/ }).click();
  await page.getByRole("button", { name: "restore…" }).click();
  await page.getByRole("button", { name: "restore", exact: true }).click();
  await expect(job(page)).toContainText("restored and checked", { timeout: 45_000 });
  await expect(page.getByRole("button", { name: /^slot 3: uranus/ })).toBeVisible();
});

test("demo: each slot offers what fits it, TE's plugs by name, and a slot can be cleared", async ({ page }) => {
  await open(page);
  await connectDemo(page);
  await page.getByRole("tab", { name: "fx 2" }).click();
  await expect(page.getByRole("button", { name: /^slot 1: rymd/ })).toBeVisible();
  await page.getByRole("button", { name: /^slot 7:/ }).click();
  const te = page.getByRole("region", { name: "teenage engineering plugs" });
  await expect(te.getByRole("button", { name: /^reverb/ })).toBeVisible();
  await expect(te.getByRole("button", { name: /^delay/ })).toHaveCount(0);
  await page.getByRole("button", { name: "close" }).click();

  // TE's kits only on their own drum track, as TE's app offers them
  await page.getByRole("tab", { name: "kick" }).click();
  await page.getByRole("button", { name: /^slot 4:/ }).click();
  await expect(te.getByRole("button", { name: /^te-kicks/ })).toBeVisible();
  await expect(te.getByRole("button", { name: /^te-snares/ })).toHaveCount(0);
  await page.getByRole("button", { name: "close" }).click();
  await page.getByRole("tab", { name: "fx 2" }).click();

  await page.getByRole("button", { name: /^slot 1:/ }).click();
  await page.getByRole("button", { name: /^clear/ }).click();
  await expect(page.getByRole("button", { name: /^slot 1: empty, replaces rymd/ })).toBeVisible();
  await pick(page, "bass", 3, /^saw/, "teenage engineering plugs");
  await expect(page.getByText("2 slots will change")).toBeVisible();
  await page.getByRole("button", { name: "apply", exact: true }).click();
  await expect(job(page)).toContainText("slots changed and checked", { timeout: 45_000 });
  await expect(page.getByRole("button", { name: /^slot 3: saw/ })).toBeVisible();
  await page.getByRole("tab", { name: "fx 2" }).click();
  await expect(page.getByRole("button", { name: "slot 1: —" })).toBeVisible();
});

test("demo: its backups stay in the page, apart from a real OP-Z's", async ({ page }) => {
  await open(page);
  await connectDemo(page);
  await backUp(page);
  await expect(page.getByText("last demo backup")).toBeVisible();
  await openBackups(page);
  await expect(page.getByRole("heading", { name: "demo backups" })).toBeVisible();
  await expect(page.getByText("Demo OP-Z backups are gone after a refresh.")).toBeVisible();
  await page.getByRole("button", { name: /slots only/ }).click();
  await page.getByRole("button", { name: "delete" }).click();
  await page.getByRole("button", { name: "delete" }).click();
  await expect(page.getByText("Nothing here yet")).toBeVisible();
  await page.getByRole("button", { name: "done" }).click();

  await backUp(page);
  await page.reload();
  await expect(page.getByText("none yet")).toBeVisible();
  await expect(page.getByText("Connect the OP-Z to see and manage your plugs.")).toBeVisible();
});

test("demo: rename a backup, and a downloaded one comes back in as the same backup", async ({ page }) => {
  await open(page);
  await connectDemo(page);
  await backUp(page);
  await openBackups(page);
  await page.getByRole("button", { name: /slots only/ }).click();
  await page.getByRole("button", { name: "rename" }).click();
  await page.getByRole("textbox", { name: "name" }).fill("before the gig");
  await page.getByRole("button", { name: "save" }).click();
  await expect(page.getByRole("button", { name: /before the gig/ })).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "download .zip" }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^zoon-demo-.*-before-the-gig\.zip$/);
  const file = await download.path();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "add a .zip" }).click(),
  ]);
  await chooser.setFiles(file);
  await expect(page.getByText("That backup is already here")).toBeVisible();
  await page.getByRole("button", { name: "done" }).click();

  // away from the demo, its backup is refused
  await chip(page).click();
  await page.getByRole("button", { name: "disconnect" }).click();
  await openBackups(page);
  const [again] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "add a .zip" }).click(),
  ]);
  await again.setFiles(file);
  await expect(page.getByText(/Not added: this is a backup of the demo OP-Z/)).toBeVisible();
});

test("demo: only the last 10 backups are kept", async ({ page }) => {
  await open(page);
  await connectDemo(page);
  for (let i = 0; i < 11; i++) {
    await backUp(page);
    await page.locator("oz-dock").getByRole("button", { name: "dismiss" }).click();
    await expect(job(page)).toHaveCount(0);
  }
  await openBackups(page);
  await expect(page.getByRole("button", { name: /slots only/ })).toHaveCount(10);
});

/** The page's side of a Bluetooth OP-Z: `navigator.bluetooth` with one BLE-MIDI device, bridged to Node. */
function mockBluetooth() {
  type Listener = (event: Event) => void;
  const w = window as unknown as Record<string, unknown>;
  const write = (value: Uint8Array) => (w.__opzWrite as (packet: number[]) => Promise<void>)([...value]);
  const valueListeners = new Set<Listener>();
  const deviceListeners = new Set<Listener>();
  const io = {
    properties: { writeWithoutResponse: true },
    value: undefined as DataView | undefined,
    addEventListener: (_: string, l: Listener) => valueListeners.add(l),
    removeEventListener: (_: string, l: Listener) => valueListeners.delete(l),
    readValue: async () => new DataView(new ArrayBuffer(0)),
    startNotifications: async () => io,
    writeValueWithoutResponse: write,
    writeValueWithResponse: write,
  };
  const server = { getPrimaryService: async () => ({ getCharacteristic: async () => io }) };
  const device = {
    name: "OP-Z",
    gatt: {
      connected: false,
      async connect() {
        this.connected = true;
        return server;
      },
      disconnect() {
        if (!this.connected) return;
        this.connected = false;
        for (const l of [...deviceListeners]) l(new Event("gattserverdisconnected"));
      },
    },
    addEventListener: (_: string, l: Listener) => deviceListeners.add(l),
    removeEventListener: (_: string, l: Listener) => deviceListeners.delete(l),
  };
  w.__opzNotify = (packets: number[][]) => {
    for (const p of packets) {
      io.value = new DataView(Uint8Array.from(p).buffer);
      for (const l of [...valueListeners]) l(new Event("characteristicvaluechanged"));
    }
  };
  w.__opzDrop = () => device.gatt.disconnect();
  Object.defineProperty(navigator, "bluetooth", { configurable: true, value: { requestDevice: async () => device } });
}

/**
 * A fake OP-Z behind the mocked Bluetooth, packets cut and joined as the OP-Z's radio and OS do (dev/docs/protocol.md
 * § Over Bluetooth): it sends `header timestamp message` with no timestamp before `F7`, and drops the byte before the
 * `F7` it receives.
 */
async function bluetoothOpz(page: Page, state: FakeState = demoState()) {
  const fake = new FakeOpz(state, { latencyMs: 0 });
  const device = fake.transport();
  let buffer: number[] = [];
  await page.exposeFunction("__opzWrite", (packet: number[]) => {
    buffer.push(...packet.slice(buffer.length === 0 ? 2 : 1));
    if (buffer.at(-1) === 0xf7) {
      buffer.splice(buffer.length - 2, 1);
      device.send(Uint8Array.from(buffer));
      buffer = [];
    }
  });
  await page.addInitScript(mockBluetooth);
  let running = true;
  const pump = (async () => {
    while (running) {
      const message = await device.receive(20);
      if (message === null) continue;
      const body = [...message];
      const packets: number[][] = [];
      for (let first = true; body.length > 0; first = false) {
        const head = first ? [0x80, 0x80] : [0x80];
        packets.push([...head, ...body.splice(0, 20 - head.length)]);
      }
      await page
        .evaluate((ps) => (window as unknown as { __opzNotify(p: number[][]): void }).__opzNotify(ps), packets)
        .catch(() => {});
    }
  })();
  return {
    fake,
    stop: async () => {
      running = false;
      await pump;
    },
  };
}

/** The demo OP-Z with an older supasaw (v1) in lead slot 3, as one that installed it long ago. */
function withOldSupasaw(): FakeState {
  const state = demoState();
  const files = state.files as Map<string, Uint8Array>;
  const plugs = parsePlugs(files.get("settings/plugs.json")!);
  plugs.engines.push({ path: "engines/supasaw.engine", memoryslot: 20, version: 1 });
  plugs.plugs.push({ id: 62907, engine: "engines/supasaw.engine", samples: "", flags: 0, version: 1 });
  files.set("settings/plugs.json", serializePlugs(plugs));
  const map = parseSlotMap(files.get("settings/slotConfiguration.json")!);
  files.set("settings/slotConfiguration.json", serializeSlotMap(setCell(map, 5, 3, 62907)));
  return state;
}

test("bluetooth: connect, read the slots, back up, and notice the OP-Z going away", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "the Bluetooth API is mocked: one browser is enough");
  const opz = await bluetoothOpz(page);
  await open(page);
  await chip(page).click();
  // Bluetooth comes first
  await expect(page.getByRole("switch", { name: "bluetooth" })).toBeChecked();
  await expect(page.getByRole("button", { name: "connect over usb" })).toHaveCount(0);
  await page.getByRole("button", { name: "connect over bluetooth" }).click();
  await expect(chip(page)).toHaveAccessibleName("connection: op-z over bluetooth");
  await expect(page.getByRole("button", { name: "slot 4: saw" })).toBeVisible();
  await backUp(page);
  await expect(page.getByText("last backup")).toBeVisible();
  await page.evaluate(() => (window as unknown as { __opzDrop(): void }).__opzDrop());
  await expect(page.getByText("OP-Z disconnected")).toBeVisible();
  await expect(chip(page)).toHaveAccessibleName("connection: not connected");
  // the way picked last comes first
  await chip(page).click();
  await page.getByRole("switch", { name: "bluetooth" }).uncheck();
  await page.reload();
  await chip(page).click();
  await expect(page.getByRole("switch", { name: "bluetooth" })).not.toBeChecked();
  await expect(page.getByRole("button", { name: "connect over usb" })).toBeVisible();
  await opz.stop();
});

test("an engine update is queued with the other changes, then applied in one go", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "the Bluetooth API is mocked: one browser is enough");
  const opz = await bluetoothOpz(page, withOldSupasaw());
  await open(page);
  await chip(page).click();
  await page.getByRole("button", { name: "connect over bluetooth" }).click();
  const updates = page.getByRole("region", { name: "engine updates" });
  await expect(updates).toContainText(/supasaw\s+v1 → v\d+/);
  const synced = opz.fake.syncCount;
  await updates.getByRole("button", { name: "update supasaw" }).click();
  await expect(updates).toHaveCount(0);
  await expect(page.getByText("1 engine will update")).toBeVisible();
  await pick(page, "bass", 3, /^saw/, "teenage engineering plugs");
  await expect(page.getByText("1 slot will change · 1 engine will update")).toBeVisible();
  expect(opz.fake.syncCount).toBe(synced); // nothing sent before apply
  await page.getByRole("button", { name: "apply", exact: true }).click();
  await expect(job(page)).toContainText("slots changed and checked", { timeout: 120_000 });
  expect(opz.fake.plugs().plugs.find((p) => p.id === 62907)?.version).toBeGreaterThan(1);
  await expect(page.getByRole("button", { name: /^slot 3: saw/ })).toBeVisible();
  await opz.stop();
});
