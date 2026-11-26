import { expect, type Page, test } from "@playwright/test";

/** Past the beta gate and the disclaimer, as a returning tester. */
async function open(page: Page, path = "/") {
  await page.addInitScript(() => {
    localStorage.setItem("zoon:unlocked", "yes");
    localStorage.setItem("zoon:disclaimer", "accepted");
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
  await page.getByRole("button", { name: /^(last backup|your backups)/ }).click();
  await expect(page.getByRole("heading", { name: "backups" })).toBeVisible();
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
  if (info.project.name === "phone") {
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

test("demo: back up the sound setup, then with the projects", async ({ page }) => {
  await open(page);
  await expect(page.getByText("none yet")).toBeVisible();
  await connectDemo(page);
  await backUp(page);
  await expect(job(page)).not.toContainText("with the 10 projects");

  const projects = page.getByRole("switch", { name: "with projects" });
  await projects.check();
  await expect(page.getByText(/takes 5 minutes or more/)).toBeVisible();
  await backUp(page);
  await expect(job(page)).toContainText("backed up, with the 10 projects");

  await openBackups(page);
  await expect(page.getByRole("button", { name: /with projects/ })).toHaveCount(1);
  await expect(page.getByRole("button", { name: /sound setup.*sounds/ })).toHaveCount(1);
  await page.getByRole("button", { name: "done" }).click();

  await page.reload();
  await expect(page.getByRole("switch", { name: "with projects" })).toBeChecked();
});

test("demo: change a sound in one tap, then restore the backup to undo it", async ({ page }) => {
  await open(page);
  await connectDemo(page);
  await backUp(page);

  await pick(page, "bass", 3, /drift/);
  await expect(page.getByText("1 slot will change")).toBeVisible();
  await page.getByRole("button", { name: "reset to current" }).click();
  await expect(page.getByText("1 slot will change")).toBeHidden();

  await pick(page, "bass", 3, /drift/);
  await page.getByRole("button", { name: "apply", exact: true }).click();
  await expect(job(page)).toContainText("sounds changed and checked", { timeout: 45_000 });
  await expect(page.getByText("1 slot will change")).toBeHidden();
  await expect(page.getByRole("button", { name: /^slot 3: drift/ })).toBeVisible();

  await openBackups(page);
  await page.getByRole("button", { name: /sound setup/ }).click();
  await page.getByRole("button", { name: "restore…" }).click();
  await page.getByRole("button", { name: "restore", exact: true }).click();
  await expect(job(page)).toContainText("restored and checked", { timeout: 45_000 });
  await expect(page.getByRole("button", { name: /^slot 3: uranus/ })).toBeVisible();
});

test("demo: each slot offers what fits it, TE's sounds by name, and a slot can be cleared", async ({ page }) => {
  await open(page);
  await connectDemo(page);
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
  await pick(page, "bass", 3, /^saw/, "teenage engineering sounds");
  await expect(page.getByText("2 slots will change")).toBeVisible();
  await page.getByRole("button", { name: "apply", exact: true }).click();
  await expect(job(page)).toContainText("sounds changed and checked", { timeout: 45_000 });
  await expect(page.getByRole("button", { name: /^slot 3: saw/ })).toBeVisible();
  await page.getByRole("tab", { name: "fx 2" }).click();
  await expect(page.getByRole("button", { name: "slot 1: —" })).toBeVisible();
});

test("demo: away from the OP-Z, the sounds show the slots last seen", async ({ page }) => {
  await open(page);
  await connectDemo(page);
  await backUp(page);
  await page.reload();
  await expect(page.getByText(/from your backup of/)).toBeVisible();
  await page.getByRole("tab", { name: "bass" }).click();
  await expect(page.getByRole("button", { name: /^slot 1: analog/ })).toBeVisible();
  await page.getByRole("button", { name: /^slot 3:/ }).click();
  const te = page.getByRole("region", { name: "teenage engineering sounds" });
  await expect(te.getByRole("button", { name: /^saw/ })).toBeVisible();
  await page.getByRole("button", { name: "close" }).click();

  // the layout follows the backups: none left, nothing to show
  await openBackups(page);
  await page.getByRole("button", { name: /sound setup/ }).click();
  await page.getByRole("button", { name: "delete" }).click();
  await page.getByRole("button", { name: "delete" }).click();
  await expect(page.getByText("Nothing kept yet")).toBeVisible();
  await page.getByRole("button", { name: "done" }).click();
  await expect(page.getByRole("heading", { name: "Your slots appear here" })).toBeVisible();
});

test("demo: rename a backup, and a downloaded one comes back in as the same backup", async ({ page }) => {
  await open(page);
  await connectDemo(page);
  await backUp(page);
  await openBackups(page);
  await page.getByRole("button", { name: /sound setup/ }).click();
  await page.getByRole("button", { name: "rename" }).click();
  await page.getByRole("textbox", { name: "name" }).fill("before the gig");
  await page.getByRole("button", { name: "save" }).click();
  await expect(page.getByRole("button", { name: /before the gig/ })).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "download .zip" }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^zoon-.*-before-the-gig\.zip$/);
  const file = await download.path();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "add a .zip" }).click(),
  ]);
  await chooser.setFiles(file);
  await expect(page.getByText("That backup is already here")).toBeVisible();
});

test("demo: an engine with a newer version in zoon updates in one tap", async ({ page }) => {
  await open(page);
  await connectDemo(page);
  await page.getByRole("button", { name: "update tick" }).click();
  await expect(job(page)).toContainText("sounds changed and checked", { timeout: 45_000 });
  await expect(job(page)).toContainText("switch the OP-Z off and on");
  await expect(page.getByRole("region", { name: "engine updates" })).toHaveCount(0);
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
  await expect(page.getByRole("button", { name: /sound setup/ })).toHaveCount(10);
});
