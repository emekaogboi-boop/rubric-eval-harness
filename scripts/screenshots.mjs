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

  // Load sample suite and run deterministic evaluation
  await page.getByRole("button", { name: "Load Sample" }).click();
  await page.getByRole("button", { name: "Run Evaluation" }).click();
  await page.waitForTimeout(500);

  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${outDir}/dashboard-overview.png` });

  // Full-page view showing scorecard, claim trace, and judge-trust panel
  await page.screenshot({ path: `${outDir}/full-workflow.png`, fullPage: true });
} finally {
  await browser.close();
}
