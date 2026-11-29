import AxeBuilder from "@axe-core/playwright";
import assert from "node:assert/strict";
import type { Browser, Page } from "playwright";

/**
 * Automated WCAG 2.2 A/AA checks with axe-core on each main view of the production build. Axe finds
 * roughly a third of accessibility problems; keyboard and screen-reader flows still need the
 * scenarios that drive them. Serious and critical violations fail; lesser ones are printed.
 */
export async function verifyAccessibility(browser: Browser, appUrl: string) {
  const failures: string[] = [];
  for (const viewport of [
    { width: 1440, height: 1000 },
    { width: 390, height: 844 },
  ]) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    const audit = (view: string) => auditView(page, `${view} at ${viewport.width}px`, failures);
    try {
      await page.goto(appUrl);
      await page.getByRole("banner", { name: "Workspace commands" }).waitFor();
      await audit("empty Construct Argument");

      await page.getByRole("tab", { name: /Gather Facts/ }).click();
      await page.getByRole("button", { name: "Worked example", exact: true }).click();
      await page.getByRole("tab", { name: /Gather Facts/ }).click();
      await audit("Gather Facts with the worked example");

      await page.getByRole("tab", { name: "Construct Argument", exact: true }).click();
      await audit("Construct Argument with the worked example");

      await page.getByRole("tab", { name: "Review", exact: true }).click();
      await page.locator(".mermaid-diagram svg").waitFor();
      await audit("Review diagram");
      await page.getByRole("button", { name: "Readable outline", exact: true }).click();
      await audit("Review readable outline");

      await page.locator("#board-menu-toggle").click();
      await audit("open Board menu");
      await page.getByRole("button", { name: "Keyboard shortcuts", exact: true }).click();
      await page.getByRole("dialog").waitFor();
      await audit("keyboard shortcuts dialog");
    } finally {
      await context.close();
    }
  }
  assert.deepEqual(failures, [], "serious or critical accessibility violations");
  console.log("accessibility: axe found no serious or critical WCAG 2.2 A/AA violations");
}

async function auditView(page: Page, view: string, failures: string[]) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  for (const violation of violations) {
    const targets = violation.nodes.slice(0, 3).map((node) => node.target.join(" "));
    const line = `${view}: [${violation.impact}] ${violation.id}: ${violation.help} (${violation.nodes.length}x, e.g. ${targets.join(", ")})`;
    if (violation.impact === "serious" || violation.impact === "critical") failures.push(line);
    else console.log(`accessibility (${violation.impact ?? "minor"}): ${line}`);
  }
}
