import { defineConfig, devices } from "@playwright/test";

/** Smoke test of the workbench on its dev server: it builds an engine's WebAssembly module, so it needs the toolchain. */
export default defineConfig({
  testDir: "./e2e",
  timeout: 120_000,
  expect: { timeout: 60_000 },
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: "http://localhost:5192",
    trace: "retain-on-failure",
    launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] },
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1366, height: 1000 } } },
    // the phone's nav menu in WebKit too (Safari, the app's embedded browser): the tests tagged @menu
    // after desktop: both create temporary engines in engines/, and the menu test counts them
    {
      name: "webkit",
      use: { ...devices["Desktop Safari"], viewport: { width: 390, height: 844 } },
      grep: /@menu/,
      dependencies: ["desktop"],
    },
  ],
  webServer: {
    command: "npm run dev -- --strictPort",
    url: "http://localhost:5192",
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
