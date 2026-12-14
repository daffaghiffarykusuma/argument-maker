import { beforeAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { join } from "node:path";
import * as fc from "fast-check";
import { applyArgumentBoardCommand, createDefaultBoard } from "../../src/board/argument-board";
import { createArgumentPreview } from "../../src/ui/argument-preview";
import { stopOwnedProcess } from "./process-lifecycle";
import type { ScenarioResult } from "./scenario-harness";
import { scenarioNames } from "./scenarios";

// One Node process starts Vite and Chromium once and reports each scenario back over IPC.
const results = new Map<string, ScenarioResult>();
let runError: Error | undefined;
const runTimeoutMs = Number(process.env.ARGUMENT_BROWSER_RUN_TIMEOUT ?? 30 * 60_000);

beforeAll(async () => {
  try {
    await runAllScenarios();
  } catch (error) {
    runError = error as Error;
  }
}, runTimeoutMs + 10_000);

for (const name of scenarioNames) {
  test(name, () => {
    if (runError && !results.has(name)) throw runError;
    const result = results.get(name);
    if (!result) throw new Error(`${name} did not run`);
    if (!result.ok) throw new Error(result.error);
    expect(result.ok).toBe(true);
  });
}

// Bug #2 (commits 876a2c2 & 5923b97): createArgumentPreview stale async races, failure cache eviction, and disposal safety
test("Bugs 876a2c2 & 5923b97: preview ignores stale async renders, evicts failed cache entries, and stops after dispose", async () => {
  const origRO = globalThis.ResizeObserver;
  const origGCS = globalThis.getComputedStyle;
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  globalThis.getComputedStyle = (() => ({ maxHeight: "500px" })) as unknown as typeof getComputedStyle;
  try {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.boolean(), async (firstFails, secondFails) => {
        const diagramEl = {
          hidden: false,
          innerHTML: "",
          clientWidth: 800,
          clientHeight: 500,
          scrollWidth: 800,
          scrollLeft: 0,
          querySelector: () => null,
        };
        const root = { querySelector: (sel: string) => (sel === ".mermaid-diagram" ? diagramEl : null) } as unknown as HTMLDivElement;
        const calls: Array<{ src: string; resolve: (svg: string) => void; reject: (e: Error) => void }> = [];
        const preview = createArgumentPreview(
          root,
          (_id, src) =>
            new Promise<string>((resolve, reject) => {
              calls.push({ src, resolve, reject });
            }),
        );

        const b1 = applyArgumentBoardCommand(createDefaultBoard(), { type: "update-scqa", field: "answer", text: "First" });
        const b2 = applyArgumentBoardCommand(createDefaultBoard(), { type: "update-scqa", field: "answer", text: "Second" });
        preview.render(b1);
        const p1 = preview.sync();
        preview.render(b2);
        const p2 = preview.sync();
        await Promise.resolve();
        expect(calls).toHaveLength(2);

        if (secondFails) calls[1]!.reject(new Error("boom-2"));
        else calls[1]!.resolve("<svg>2</svg>");
        await p2;
        const afterSecond = diagramEl.innerHTML;
        expect(afterSecond).toContain(secondFails ? "could not be rendered" : "<svg>2</svg>");

        if (firstFails) calls[0]!.reject(new Error("boom-1"));
        else calls[0]!.resolve("<svg>1</svg>");
        await p1;
        expect(diagramEl.innerHTML).toBe(afterSecond);

        if (secondFails) {
          const p3 = preview.sync();
          await Promise.resolve();
          expect(calls).toHaveLength(3);
          calls[2]!.resolve("<svg>2-retry</svg>");
          await p3;
          expect(diagramEl.innerHTML).toBe("<svg>2-retry</svg>");
        }

        const b3 = applyArgumentBoardCommand(createDefaultBoard(), { type: "update-scqa", field: "answer", text: "Third" });
        preview.render(b3);
        const p4 = preview.sync();
        await Promise.resolve();
        const beforeDispose = diagramEl.innerHTML;
        preview.dispose();
        calls.at(-1)!.resolve("<svg>3-stale</svg>");
        await p4;
        expect(diagramEl.innerHTML).toBe(beforeDispose);
      }),
      { numRuns: 20 },
    );
  } finally {
    globalThis.ResizeObserver = origRO;
    globalThis.getComputedStyle = origGCS;
  }
});

function runAllScenarios(): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("node", [join(import.meta.dir, "run-scenarios.ts")], {
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    child.on("message", (message: { type?: string; result?: ScenarioResult }) => {
      if (message.type === "result" && message.result) results.set(message.result.name, message.result);
    });
    let timedOut = false;
    let forceStop: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      // Let the Node runner close Chromium and Vite before falling back to its process tree.
      forceStop = setTimeout(() => {
        void stopOwnedProcess(child).catch(reject);
      }, 5_000);
      if (child.connected) child.send({ type: "shutdown" }, () => {});
      else void stopOwnedProcess(child).catch(reject);
    }, runTimeoutMs);
    const clearTimers = () => {
      clearTimeout(timer);
      clearTimeout(forceStop);
    };
    child.once("error", (error) => {
      clearTimers();
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimers();
      if (timedOut) reject(new Error("Browser scenarios timed out; their browser and server were stopped."));
      else if (code === 2) reject(new Error("Browser scenario runner rejected its arguments."));
      else resolve();
    });
  });
}
