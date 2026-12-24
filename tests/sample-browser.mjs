import { chromium } from "playwright-core";
import assert from "node:assert/strict";

async function checkSample() {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage();
    let liveCalls = 0;
    await page.route("**/api/evaluate-live*", route => {
      liveCalls++;
      return route.abort();
    });
    await page.goto("http://127.0.0.1:3000/", { waitUntil: "networkidle" });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.getByText("contradicted", { exact: true }).waitFor({ timeout: 5000 });
    await page.getByRole("button", { name: /Correct the answer/ }).click();
    await page.getByText("supported", { exact: true }).waitFor();
    for (const theme of ["dark", "light"]) {
      await page.getByRole("button", { name: "Switch to " + theme + " theme" }).click();
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await page.getByRole("link", { name: "Open studio" }).click();
    await page.waitForURL("**/studio");
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole("button", { name: "Run sample evaluation" }).click();
    await page.getByText("Overall quality", { exact: true }).first().waitFor();
    assert.equal(liveCalls, 0);
    const report = page.getByRole("button", { name: "Export Report" });
    assert.ok(await report.isEnabled());
    await page.getByRole("tab", { name: /Evidence/i }).click();
    await page.locator("textarea:visible").first().fill("Revised evidence");
    await page.getByText("Inputs changed. Run again to refresh.").waitFor();
    assert.ok(await report.isDisabled());
  } finally {
    await browser.close();
  }
}

checkSample().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
