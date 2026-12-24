import { defineConfig } from "@playwright/test";
import { IS_CI } from "./e2e/env";
import { VIEWPORTS } from "./e2e/viewports";

/**
 * Runs the mobile app's files (`dist-native/`) in Chromium the way the Android
 * app does: at `https://localhost`, with a stand-in for the app shell, against
 * a real server at another address (e2e/native/support.ts). Nothing serves
 * that page address, so there is no web server to start: build first with
 * `npm run build:native`.
 */
export default defineConfig({
  testDir: "./e2e/native",
  fullyParallel: true,
  forbidOnly: IS_CI,
  retries: IS_CI ? 2 : 0,
  workers: IS_CI ? 2 : undefined,
  reporter: IS_CI
    ? [["github"], ["html", { open: "never" }], ["list"]]
    : [["html", { open: "never" }], ["list"]],
  outputDir: "test-results-native",
  globalSetup: "./e2e/global-setup.ts",

  use: {
    baseURL: "https://localhost",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    timezoneId: "America/Los_Angeles",
    locale: "en-US",
  },

  projects: [
    {
      name: "chromium",
      use: { browserName: "chromium", viewport: VIEWPORTS.mobile },
    },
  ],
});
