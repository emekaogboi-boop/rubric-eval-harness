import { readFile } from "node:fs/promises";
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
    await page.screenshot({path:"preview/home.png"});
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
    await page.screenshot({path:"preview/mobile.png"});
    const nav = page.getByRole("button",{name:"Toggle navigation labels"});
    await nav.click();
    assert.equal(await nav.getAttribute("aria-expanded"),"false");
    await nav.click();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole("button", { name: "Run sample evaluation" }).click();
    await page.getByText("Overall quality", { exact: true }).first().waitFor();
    await page.locator(".bars button").first().click();
    await page.screenshot({path:"preview/studio.png"});
    await page.getByRole("link",{name:"Evidence",exact:true}).click();
    await page.locator(".rc-filters button").nth(1).click();
    await page.locator(".claim summary").first().click();
    await page.locator(".claim[open] .claim__detail").first().waitFor();
    await page.screenshot({path:"preview/trace.png"});
    const editor=page.locator(".claim[open]").first();
    await editor.getByRole("button",{name:"Accept verdict"}).click();
    const choice=editor.getByLabel("Reviewer verdict");
    const original=await choice.inputValue();
    const corrected=original==="supported"?"contradicted":"supported";
    await choice.selectOption(corrected);
    const save=editor.getByRole("button",{name:"Save correction"});
    assert.ok(await save.isDisabled());
    await editor.getByLabel("Review note").fill("Checked the passage");
    await save.click();

    await page.getByText("Compare outputs · Regression check",{exact:true}).click();
    const compare=page.getByRole("button",{name:"Export comparison JSON"});
    const threshold=page.getByLabel("Allowed score drop");
    await threshold.fill("-1");
    assert.ok(await compare.isDisabled());
    await threshold.fill("100");
    await page.getByLabel("Allowed additional unsupported claims").fill("999");
    await page.getByText("Within limits",{exact:true}).waitFor();
    await page.getByRole("button",{name:"Swap baseline"}).click();
    const file=page.waitForEvent("download");
    await compare.click();
    const comparison=JSON.parse(await readFile(await (await file).path(),"utf8"));
    assert.equal(comparison.baseline.label,"Output B");
    assert.equal(comparison.rows[0].delta,comparison.candidate.evaluation.overallQualityScore-comparison.baseline.evaluation.overallQualityScore);
    assert.equal(comparison.regression,false);
    const exportReview=page.getByRole("button",{name:"Export review JSON"});
    const download=page.waitForEvent("download");
    await exportReview.click();
    const payload=JSON.parse(await readFile(await (await download).path(),"utf8"));
    const row=payload.outputs[0].entries.find(e=>e.history.length);
    assert.equal(row.original.verdict,original);
    assert.equal(row.reviewedVerdict,corrected);
    assert.equal(row.history.length,2);
    assert.notEqual(payload.outputs[0].originalScores.weighted,payload.outputs[0].reviewedScores.weighted);
    await page.screenshot({path:"preview/review.png"});
    assert.equal(liveCalls, 0);
    const report = page.getByRole("button", { name: "Export Report" });
    assert.ok(await report.isEnabled());
    await page.getByRole("tab", { name: /Evidence/i }).click();
    await page.locator("textarea:visible").first().fill("Revised evidence");
    await page.getByText("Inputs changed. Run again to refresh.").waitFor();
    assert.ok(await report.isDisabled());
    assert.ok(await exportReview.isDisabled());
    assert.ok(await compare.isDisabled());
    await page.getByRole("link",{name:"Batch",exact:true}).click();
    const fileInput=page.getByLabel("Dataset file");
    const upload=(name,text)=>fileInput.setInputFiles({name,mimeType:"text/plain",buffer:Buffer.from(text)});
    const sample={evidence:"Revenue increased by 12%.",answer:"Revenue increased by 21%.",candidate:"Revenue increased by 12%."};
    await upload("demo.csv",'evidence,answer\r\n"Hello, world","Hello\nworld"');
    await page.getByText(/demo.csv · 1 valid/).waitFor();
    await upload("bad.json","[");
    await page.getByText(/Invalid JSON\./).waitFor();
    await upload("demo.json",JSON.stringify([sample]));
    await page.getByText(/demo.json · 1 valid/).waitFor();
    await upload("mixed.jsonl",[JSON.stringify(sample),"{",JSON.stringify({...sample,candidate:""})].join("\n"));
    await page.getByText(/mixed.jsonl · 2 valid · 1 invalid/).waitFor();
    await page.getByRole("button",{name:"Run batch",exact:true}).click();
    await page.getByText(/2 completed · 0 unfinished/).waitFor();
    const batchDownload=page.waitForEvent("download");
    await page.getByRole("button",{name:"Export batch JSON"}).click();
    const batch=JSON.parse(await readFile(await (await batchDownload).path(),"utf8"));
    assert.equal(batch.summary.paired,1);
    assert.equal(batch.summary.invalid,1);
    await page.getByText("Saved workspaces · Local profiles").click();
    const login=async()=>{
      await page.getByLabel("Profile name").fill("test");
      await page.getByLabel(/Local password/).fill("temporary-test-profile");
    };
    await login();
    await page.getByRole("button",{name:"Create profile"}).click();
    await page.getByLabel("Workspace title").fill("Sample snapshot");
    await page.getByRole("button",{name:"Save workspace"}).click();
    await page.getByText("Workspace saved.").waitFor();
    await page.getByRole("button",{name:"Lock and clear"}).click();
    await page.reload({waitUntil:"networkidle"});
    await page.getByText("Saved workspaces · Local profiles").click();
    await login();
    await page.getByRole("button",{name:"Unlock profile"}).click();
    await page.getByRole("button",{name:"Open saved workspace"}).click();
    await page.getByText("Workspace opened.").waitFor();
    await page.getByRole("link",{name:"Batch",exact:true}).click();
    await page.getByText(/mixed.jsonl · 2 valid/).waitFor();
    assert.equal(await page.locator("select").first().locator("option").count(),6);
    assert.equal(batch.summary.meanChange,batch.rows[0].candidate.overallQualityScore-batch.rows[0].baseline.overallQualityScore);
    assert.equal(liveCalls,0);
  } finally {
    await browser.close();
  }
}

checkSample().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
