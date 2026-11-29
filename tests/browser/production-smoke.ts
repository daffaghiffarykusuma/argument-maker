import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Browser } from "playwright";
import { parseExportFile } from "../../src/board/export-file-contract.ts";

/**
 * Smoke test for the bundle Vercel deploys. The other scenarios run against the development server,
 * so they cannot see a missing chunk, a broken asset path, or code that only fails once minified.
 */
export async function verifyProductionSmoke(browser: Browser, appUrl: string) {
  const origin = new URL(appUrl).origin;
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const problems: string[] = [];
  // The app promises everything stays in the browser, so any request off this origin is a failure.
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    problems.push(`external request: ${route.request().url()}`);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`console error: ${message.text()}`);
  });
  page.on("requestfailed", (request) => problems.push(`failed request: ${request.url()} ${request.failure()?.errorText}`));
  page.on("response", (response) => {
    if (response.status() >= 400) problems.push(`HTTP ${response.status()}: ${response.url()}`);
  });

  try {
    await page.goto(appUrl);
    await page.getByRole("banner", { name: "Workspace commands" }).waitFor();
    assert.equal(await page.title(), "Argument Maker");

    const fonts = await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts].filter((font) => font.status === "loaded").map((font) => font.family);
    });
    assert.ok(
      fonts.some((family) => /Atkinson/.test(family)),
      `bundled UI font loads (loaded: ${fonts.join(", ") || "none"})`,
    );

    await page.locator("#board-menu-toggle").click();
    await page.getByRole("button", { name: "Open worked example", exact: true }).click();
    const title = await page.getByRole("textbox", { name: "Board title", exact: true }).inputValue();
    assert.ok(title, "the worked example has a title");
    await page.getByRole("tab", { name: "Review", exact: true }).click();
    // Mermaid loads as its own chunk the first time Review opens.
    const diagram = page.locator(".mermaid-diagram svg");
    await diagram.waitFor();
    assert.ok((await diagram.locator(".node").count()) > 4, "the diagram renders the example's nodes");

    await page.locator("#board-menu-toggle").click();
    const pending = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download editable board", exact: true }).click();
    const download = await pending;
    assert.match(download.suggestedFilename(), /\.argument\.json$/);
    const saved = parseExportFile(await readFile((await download.path())!, "utf8"));
    assert.ok(saved.ok, "the downloaded board reopens");
    assert.equal(saved.board.title, title);

    // Drafts save as you write; a reload must bring the example back from browser storage.
    await page.reload();
    await page.getByRole("tab", { name: "Construct Argument", exact: true }).click();
    assert.equal(await page.getByRole("textbox", { name: "Board title", exact: true }).inputValue(), title);

    assert.deepEqual(problems, [], "the production build runs without errors, failed requests or external requests");
    console.log("production-smoke: bundle, fonts, diagram chunk, download and draft restore passed");
  } catch (error) {
    // A missing chunk usually surfaces as a timeout; the requests seen so far say why.
    if (!problems.length) throw error;
    throw new Error(`${error instanceof Error ? error.message : String(error)}\nObserved:\n${problems.join("\n")}`, { cause: error });
  } finally {
    await context.close();
  }
}
