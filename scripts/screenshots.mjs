import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const baseUrl = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const outDir = "docs/screenshots";

await mkdir(outDir, { recursive: true });

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });

try {
  const page = await context.newPage();
  await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });

  await page.screenshot({ path: `${outDir}/home.png` });
  await page.goto(`${baseUrl}/studio`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Run sample evaluation" }).click();
  await page.getByText("Overall quality", { exact: true }).first().waitFor();
  await page.evaluate(() => document.fonts.ready);

  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${outDir}/dashboard-overview.png` });

  // Full-page view showing scorecard, claim trace, and judge-trust panel
  await page.screenshot({ path: `${outDir}/full-workflow.png`, fullPage: true });
} finally {
  await browser.close();
}
