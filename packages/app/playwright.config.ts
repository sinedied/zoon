import { defineConfig, devices } from "@playwright/test";

/** End-to-end tests on the built single-file app, driven against the demo OP-Z, in Chromium and WebKit. */
export default defineConfig({
  testDir: "./e2e",
  timeout: 150_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: "http://localhost:5191",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "phone", use: { ...devices["Pixel 7"] } },
    // WebKit: Safari, the iOS Web MIDI browser apps, the GitHub app's browser
    { name: "iphone", use: { ...devices["iPhone 15"] } },
    { name: "tablet", use: { ...devices["Desktop Chrome"], viewport: { width: 820, height: 1180 }, hasTouch: true } },
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1366, height: 900 } } },
  ],
  webServer: {
    command: "npm run build && npm run preview -- --strictPort",
    url: "http://localhost:5191",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
