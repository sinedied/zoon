import { expect, type Page, test } from "@playwright/test";
import { demoState, FakeOpz } from "@zoon/core";

/** Past the beta gate and the disclaimer, as a returning tester. */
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

test("the beta gate: the code opens zoon, then the disclaimer once", async ({ page }, info) => {
  await page.goto("/");
  await expect(page.getByText("new life for your OP-Z")).toBeVisible();
  await expect(page.getByRole("link", { name: "engines" })).toHaveCount(0);
  if (info.project.name === "phone" || info.project.name === "iphone") {
    // no keyboard on a phone: tapping the logo brings one up
    await page.getByRole("button", { name: /type the beta code/ }).click();
    await expect(page.getByRole("textbox", { name: "beta code" })).toBeFocused();
    await page.getByRole("textbox", { name: "beta code" }).pressSequentially("zoonbeta");
  } else {
    await page.keyboard.type("zoonbeta");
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

test("engines: the guide lists released engines only", async ({ page }) => {
  await open(page);
  await page.getByRole("link", { name: "engines" }).click();
  await expect(page.getByRole("heading", { name: "engines", exact: true })).toBeVisible();
  await expect(page.getByText("in development")).toHaveCount(0);
  await expect(page.getByText("experimental")).toHaveCount(0);
});

test("demo: back up the slots, then with the projects", async ({ page }) => {
  await open(page);
  await expect(page.getByText("none yet")).toBeVisible();
  await connectDemo(page);
  await backUp(page);
  await expect(job(page)).not.toContainText("with the 10 projects");

  const projects = page.getByRole("switch", { name: "with projects" });
  await projects.check();
  await expect(page.getByText(/can take 5 minutes or more/)).toBeVisible();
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
  await expect(te.getByRole("button", { name: /^TeKicks/ })).toBeVisible();
  await expect(te.getByRole("button", { name: /^TeSnares/ })).toHaveCount(0);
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
  await expect(page.getByText("No demo backup yet")).toBeVisible();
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
async function bluetoothOpz(page: Page) {
  const device = new FakeOpz(demoState(), { latencyMs: 0 }).transport();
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
    stop: async () => {
      running = false;
      await pump;
    },
  };
}

test("bluetooth: connect, read the slots, back up, and notice the OP-Z going away", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "the Bluetooth API is mocked: one browser is enough");
  const opz = await bluetoothOpz(page);
  await open(page);
  await chip(page).click();
  const bluetooth = page.getByRole("switch", { name: "bluetooth" });
  await expect(bluetooth).not.toBeChecked();
  await bluetooth.check();
  await expect(page.getByRole("button", { name: "connect over usb" })).toHaveCount(0);
  await page.getByRole("button", { name: "connect over bluetooth" }).click();
  await expect(chip(page)).toHaveAccessibleName("connection: op-z over bluetooth");
  await expect(page.getByRole("button", { name: "slot 4: saw" })).toBeVisible();
  await backUp(page);
  await expect(page.getByText("last backup")).toBeVisible();
  await page.evaluate(() => (window as unknown as { __opzDrop(): void }).__opzDrop());
  await expect(page.getByText("OP-Z disconnected")).toBeVisible();
  await expect(chip(page)).toHaveAccessibleName("connection: not connected");
  // the way used last comes first
  await page.reload();
  await chip(page).click();
  await expect(page.getByRole("switch", { name: "bluetooth" })).toBeChecked();
  await opz.stop();
});
