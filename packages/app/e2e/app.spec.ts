import { expect, type Page, test } from "@playwright/test";

/** The chip is in the top bar on phones and in the rail on wide screens: use whichever is visible. */
function chip(page: Page) {
  return page.getByRole("button", { name: /^connection:/ }).filter({ visible: true });
}

async function connectDemo(page: Page) {
  await chip(page).click();
  await page.getByRole("button", { name: "try the demo op-z" }).click();
  await expect(chip(page)).toHaveAccessibleName("connection: demo op-z");
}

async function backUp(page: Page) {
  await page.getByRole("button", { name: "back up", exact: true }).click();
  await expect(page.getByText("Backup saved.")).toBeVisible({ timeout: 45_000 });
}

test("first visit: empty library and a way to connect", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "backups" })).toBeVisible();
  await expect(page.getByText("Nothing kept yet")).toBeVisible();
  await expect(page.getByRole("button", { name: "connect", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "about" }).filter({ visible: true }).click();
  await expect(page.getByRole("heading", { name: "what a backup holds" })).toBeVisible();
});

test("engines: the guide lists released engines only", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "engines" }).filter({ visible: true }).click();
  await expect(page.getByRole("heading", { name: "engines", exact: true })).toBeVisible();
  await expect(page.getByText("in development")).toHaveCount(0);
  await expect(page.getByText("experimental")).toHaveCount(0);
});

test("demo: back up, inspect, restore finds nothing to change", async ({ page }) => {
  await page.goto("/");
  await connectDemo(page);
  await backUp(page);
  await page.getByRole("link", { name: "open it" }).click();
  await expect(page.getByRole("heading", { name: "sound slots" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "projects" })).toBeVisible();
  await page.getByRole("button", { name: "restore…" }).click();
  await page.getByRole("button", { name: "check what changes" }).click();
  await expect(page.getByText("already matches this backup")).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "cancel" }).click();
});

test("demo: change a sound, then restore the backup to undo it", async ({ page }) => {
  await page.goto("/");
  await connectDemo(page);
  await backUp(page);

  await page.getByRole("link", { name: "sounds" }).filter({ visible: true }).click();
  await page.getByRole("tab", { name: "bass" }).click();
  await page.getByRole("button", { name: /^slot 3:/ }).click();
  await page.getByRole("button", { name: /drift/ }).click();
  await expect(page.getByText("1 slot will change")).toBeVisible();
  await page.getByRole("button", { name: "reset to current" }).click();
  await expect(page.getByText("1 slot will change")).toBeHidden();

  await page.getByRole("button", { name: /^slot 3:/ }).click();
  await page.getByRole("button", { name: /drift/ }).click();
  await page.getByRole("button", { name: "review & apply" }).click();
  await expect(page.getByRole("heading", { name: "review the changes" })).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "apply", exact: true }).click();
  await expect(page.getByText("Installed and read back.")).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "done", exact: true }).click();
  await expect(page.getByRole("button", { name: /^slot 3: drift/ })).toBeVisible();

  await page.getByRole("link", { name: "backups" }).filter({ visible: true }).click();
  await page.getByRole("link").filter({ hasNotText: "auto" }).filter({ hasText: "quick" }).last().click();
  await page.getByRole("button", { name: "restore…" }).click();
  await page.getByRole("button", { name: "check what changes" }).click();
  await expect(page.getByRole("heading", { name: "review the changes" })).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "restore", exact: true }).click();
  await expect(page.getByText("Restored and read back")).toBeVisible({ timeout: 45_000 });
});

test("demo: each slot offers what fits it, TE's sounds by name, and a slot can be cleared", async ({ page }) => {
  await page.goto("/");
  await connectDemo(page);
  await page.getByRole("link", { name: "sounds" }).filter({ visible: true }).click();
  await page.getByRole("tab", { name: "fx 2" }).click();
  await expect(page.getByRole("button", { name: /^slot 1: rymd/ })).toBeVisible();
  await page.getByRole("button", { name: /^slot 7:/ }).click();
  const te = page.getByRole("region", { name: "teenage engineering sounds" });
  await expect(te.getByRole("button", { name: /^reverb/ })).toBeVisible();
  await expect(te.getByRole("button", { name: /^delay/ })).toHaveCount(0);
  await page.getByRole("button", { name: "close" }).click();

  await page.getByRole("button", { name: /^slot 1:/ }).click();
  await page.getByRole("button", { name: /^clear/ }).click();
  await expect(page.getByRole("button", { name: /^slot 1: empty, replaces rymd/ })).toBeVisible();
  await page.getByRole("tab", { name: "bass" }).click();
  await page.getByRole("button", { name: /^slot 3:/ }).click();
  await page.getByRole("region", { name: "teenage engineering sounds" }).getByRole("button", { name: /^saw/ }).click();
  await expect(page.getByText("2 slots will change")).toBeVisible();
  await page.getByRole("button", { name: "review & apply" }).click();
  await expect(page.getByText("fx 2 1 · rymd → empty")).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "apply", exact: true }).click();
  await expect(page.getByText("Installed and read back.")).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "done", exact: true }).click();
  await expect(page.getByRole("button", { name: /^slot 3: saw/ })).toBeVisible();
});

test("demo: away from the OP-Z, the sounds show the slots last seen", async ({ page }) => {
  await page.goto("/");
  await connectDemo(page);
  await backUp(page);
  await page.reload();
  await page.getByRole("link", { name: "sounds" }).filter({ visible: true }).click();
  await expect(page.getByText(/from your backup of/)).toBeVisible();
  await page.getByRole("tab", { name: "bass" }).click();
  await expect(page.getByRole("button", { name: /^slot 1: analog/ })).toBeVisible();
  await page.getByRole("button", { name: /^slot 3:/ }).click();
  const te = page.getByRole("region", { name: "teenage engineering sounds" });
  await expect(te.getByRole("button", { name: /^saw/ })).toBeVisible();
  await page.getByRole("button", { name: "close" }).click();

  // the layout follows the backups: none left, nothing to show
  await page.getByRole("link", { name: "backups" }).filter({ visible: true }).click();
  await page.getByRole("link").filter({ hasText: "quick" }).first().click();
  await page.getByRole("button", { name: "delete" }).click();
  await page.getByRole("button", { name: "delete" }).last().click();
  await page.getByRole("link", { name: "sounds" }).filter({ visible: true }).click();
  await expect(page.getByRole("heading", { name: "Your slots appear here" })).toBeVisible();
});

test("demo: a new engine's presets are kept after a restart, with a full safety backup first", async ({ page }) => {
  await page.goto("/");
  await connectDemo(page);
  await page.getByRole("link", { name: "sounds" }).filter({ visible: true }).click();
  await page.getByRole("tab", { name: "bass" }).click();
  await page.getByRole("button", { name: /^slot 3:/ }).click();
  await page.getByRole("button", { name: /drift/ }).click();
  await page.getByRole("button", { name: "review & apply" }).click();
  await expect(page.getByRole("heading", { name: "review the changes" })).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "apply", exact: true }).click();
  await expect(page.getByText("Installed and read back.")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText(/Presets of drift last until the OP-Z restarts/)).toBeVisible();
  await page.getByRole("button", { name: "keep presets after a restart" }).click();
  await page.getByRole("button", { name: "pick the OP-Z disk…" }).click({ timeout: 45_000 });
  await expect(page.getByText("drift: 4 presets kept after a restart.")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText(/full safety backup with the OP-Z's preset store/)).toBeVisible();
  await page.getByRole("button", { name: "write to the disk" }).click();
  await expect(page.getByText("The demo OP-Z took the presets and restarted.")).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "done", exact: true }).click();

  await page.getByRole("link", { name: "backups" }).filter({ visible: true }).click();
  await expect(page.getByRole("link").filter({ hasText: "full" }).filter({ hasText: "auto" })).toHaveCount(1);
});

test("demo: with the safety backup off, changes save no backup and the choice is remembered", async ({ page }) => {
  await page.goto("/");
  await connectDemo(page);
  await backUp(page);
  await page.getByRole("link", { name: "device" }).filter({ visible: true }).click();
  const safety = page.getByRole("checkbox", { name: "back up the OP-Z before every change" });
  await expect(safety).toBeChecked();
  await safety.uncheck();

  await page.reload();
  await expect(page.getByRole("checkbox", { name: "back up the OP-Z before every change" })).not.toBeChecked();
  await connectDemo(page);

  await page.getByRole("link", { name: "sounds" }).filter({ visible: true }).click();
  await page.getByRole("tab", { name: "bass" }).click();
  await page.getByRole("button", { name: /^slot 3:/ }).click();
  await page.getByRole("button", { name: /drift/ }).click();
  await page.getByRole("button", { name: "review & apply" }).click();
  await expect(page.getByText("No safety backup (turned off on the Device page).")).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "apply", exact: true }).click();
  await expect(page.getByText("Installed and read back.")).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "done", exact: true }).click();

  await page.getByRole("link", { name: "backups" }).filter({ visible: true }).click();
  await page.getByRole("link").filter({ hasText: "quick" }).last().click();
  await page.getByRole("button", { name: "restore…" }).click();
  await page.getByRole("button", { name: "check what changes" }).click();
  await expect(page.getByText(/No safety backup .* the backup's copy/)).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "restore", exact: true }).click();
  await expect(page.getByText("Restored and read back")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "done", exact: true }).click();

  await page.getByRole("link", { name: "← backups" }).click();
  await expect(page.getByRole("link").filter({ hasText: "quick" })).toHaveCount(1);
  await expect(page.getByRole("link").filter({ hasText: "auto" })).toHaveCount(0);
});

test("demo: a downloaded backup comes back in as the same backup", async ({ page }) => {
  await page.goto("/");
  await connectDemo(page);
  await backUp(page);
  await page.getByRole("link", { name: "open it" }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "download .zip" }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^zoon-.*\.zip$/);
  const file = await download.path();
  await page.getByRole("link", { name: "← backups" }).click();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "add a .zip" }).click(),
  ]);
  await chooser.setFiles(file);
  await expect(page.getByText("That backup is already here")).toBeVisible();
});

test("demo: full backup through disk mode, then the disk restore plan", async ({ page }) => {
  await page.goto("/");
  await connectDemo(page);
  await page.getByRole("link", { name: "device" }).filter({ visible: true }).click();
  await page.getByRole("button", { name: "start", exact: true }).click();
  await expect(page.locator("li[data-state=now]").getByText("switch the OP-Z to disk mode").first()).toBeVisible({
    timeout: 45_000,
  });
  await page.getByRole("button", { name: "the disk is there" }).click();
  await page.getByRole("link", { name: "open the full backup" }).click({ timeout: 45_000 });
  await expect(page.getByText("full backup", { exact: false }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "your samples" })).toBeVisible();

  await page.getByRole("link", { name: "device" }).filter({ visible: true }).click();
  await page.getByRole("button", { name: "back up first" }).click();
  await expect(page.getByRole("button", { name: "pick the OP-Z disk…" })).toBeVisible({ timeout: 45_000 });
  await expect(page.locator("li[data-state=now]").getByText("switch the OP-Z to disk mode")).toBeVisible({
    timeout: 45_000,
  });
  await page.getByRole("button", { name: "pick the OP-Z disk…" }).click();
  await expect(page.getByText(/already match|Nothing to write/).first()).toBeVisible({ timeout: 45_000 });
});

test("demo: the disk restore plan with the safety backup off reads the settings only", async ({ page }) => {
  await page.goto("/");
  await connectDemo(page);
  await page.getByRole("link", { name: "device" }).filter({ visible: true }).click();
  await page.getByRole("button", { name: "start", exact: true }).click();
  await page.getByRole("button", { name: "the disk is there" }).click({ timeout: 45_000 });
  await expect(page.getByRole("link", { name: "open the full backup" })).toBeVisible({ timeout: 45_000 });

  await page.getByRole("checkbox", { name: "back up the OP-Z before every change" }).uncheck();
  await expect(page.getByText("read the op-z over usb")).toBeVisible();
  await page.getByRole("button", { name: "read it first" }).click();
  await expect(page.locator("li[data-state=now]").getByText("switch the OP-Z to disk mode")).toBeVisible({
    timeout: 45_000,
  });
  await page.getByRole("button", { name: "pick the OP-Z disk…" }).click();
  await expect(page.getByText(/already match|Nothing to write/).first()).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "cancel" }).click();

  await page.getByRole("link", { name: "backups" }).filter({ visible: true }).click();
  await expect(page.getByRole("link").filter({ hasText: "full" })).toHaveCount(1);
  await expect(page.getByRole("link").filter({ hasText: "auto" })).toHaveCount(0);
});
