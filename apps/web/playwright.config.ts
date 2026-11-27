import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.TUTTI_WEB_PLAYWRIGHT_PORT ?? 4382);

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.playwright.ts",
  fullyParallel: false,
  reporter: "list",
  timeout: 30_000,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: "retain-on-failure",
  },
  webServer: {
    command: `TUTTI_WEB_PORT=${port} npm run dev -- --host 127.0.0.1 --port ${port}`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: process.env.CI !== "true",
    timeout: 120_000,
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
