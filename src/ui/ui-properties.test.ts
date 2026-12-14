import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { createExampleBoard } from "../board/example-board";
import { escapeAttr, escapeHtml, safeDomId } from "./html";
import { createWorkspaceController, type WorkspaceHost } from "./workspace-controller";
import { createWritingReviewGate, type WritingAction, type WritingGateEvent, type WritingLabel } from "./writing-review-gate";

const writingActions: WritingAction[] = ["copy-outline", "markdown", "text", "print"];
const writingLabels: WritingLabel[] = ["draft", "reviewed"];
const allGateEvents: WritingGateEvent[] = [
  ...writingActions.map((action): WritingGateEvent => ({ type: "request-export", action })),
  { type: "review-now" },
  ...writingLabels.map((label): WritingGateEvent => ({ type: "choose-label", label })),
  { type: "cancel-export" },
  { type: "toggle-draft-label" },
  { type: "leave" },
  { type: "reset" },
];

function createStubHost(overrides: Partial<WorkspaceHost> = {}) {
  const map = new Map<string, string>();
  const host: WorkspaceHost = {
    storage: {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, v),
      removeItem: (k) => void map.delete(k),
    },
    confirm: async () => true,
    copyText: async () => {},
    download: () => {},
    print: () => {},
    showShortcuts: () => {},
    onRender: () => {},
    ...overrides,
  };
  return { host, map };
}

describe("UI formal invariants & historical bug property tests", () => {
  // Bug #10 (commits 75d8bce, 0d5456b, 6afd912) + CE #1: Exhaustive FSM verification of WritingReviewGate
  test("Bugs 75d8bce/0d5456b/6afd912 + CE #1: exhaustive model check proves all WritingReviewGate invariants", () => {
    const visited = new Set<string>();
    const queue: WritingGateEvent[][] = [[]];
    const key = (v: ReturnType<ReturnType<typeof createWritingReviewGate>["view"]>) =>
      `${v.panel}|${v.label ?? "-"}|${v.draft}|${v.waiting ?? "-"}`;

    while (queue.length > 0) {
      const trace = queue.shift()!;
      const gate = createWritingReviewGate();
      for (const ev of trace) gate.send(ev);
      const view = gate.view();
      const k = key(view);
      if (visited.has(k)) continue;
      visited.add(k);

      // Formal invariants over every reachable state
      expect(view.draft).toBe(view.label !== "reviewed");
      if (view.panel === "invitation") {
        expect(view.label).toBeUndefined();
        expect(view.waiting).toBeUndefined();
      }
      if (view.waiting !== undefined) expect(view.panel).toBe("stage");

      // Involution of toggle-draft-label when label is set, no-op when unset
      const toggled = createWritingReviewGate();
      for (const ev of trace) toggled.send(ev);
      toggled.send({ type: "toggle-draft-label" });
      if (view.label === undefined) expect(toggled.view()).toEqual(view);
      else {
        expect(toggled.view().label).not.toBe(view.label);
        toggled.send({ type: "toggle-draft-label" });
        expect(toggled.view()).toEqual(view);
      }

      // Reset returns to exact initial state from every reachable state
      const afterReset = createWritingReviewGate();
      for (const ev of [...trace, { type: "reset" as const }]) afterReset.send(ev);
      expect(afterReset.view()).toEqual({ panel: "stage", label: undefined, draft: true, waiting: undefined });

      for (const ev of allGateEvents) {
        const next = createWritingReviewGate();
        for (const step of trace) next.send(step);
        next.send(ev);
        if (!visited.has(key(next.view()))) queue.push([...trace, ev]);
      }
    }
    expect(visited.size).toBeGreaterThanOrEqual(6);
  });

  // Bug #12 (commit d9c9ae3) + CE #9 + CE #10: WorkspaceController undo-notice, prototype safety, async copy races, board reset
  test("Bug d9c9ae3 + CE #9 + CE #10: WorkspaceController prevents phantom undo, prototype invocation, and stale copy races", async () => {
    // CE #10: Object.prototype keys must never invoke prototype methods
    const protoKeys = fc.constantFrom("toString", "constructor", "valueOf", "hasOwnProperty", "__proto__", "isPrototypeOf");
    await fc.assert(
      fc.asyncProperty(protoKeys, async (action) => {
        const { host } = createStubHost();
        const ctrl = createWorkspaceController(host);
        await expect(ctrl.dispatchAction(action)).resolves.toBeUndefined();
      }),
      { numRuns: 20 },
    );

    // CE #9: Missing delete-argument / detach-fact must never create a phantom undo notice
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 30 }).filter((s) => s.trim().length > 0),
        fc.string({ minLength: 1, maxLength: 20 }).filter((s) => s !== "argument-1" && s !== "situation" && s !== "complication"),
        async (title, missingId) => {
          const { host } = createStubHost();
          const ctrl = createWorkspaceController(host);
          const cleanTitle = title.replace(/\s*\n+\s*/g, " ");
          ctrl.applyFieldChange({ action: "title", value: title });
          await ctrl.dispatchAction("delete-argument", { argumentId: missingId });
          expect(ctrl.currentNotice()?.undo).toBeUndefined();
          await ctrl.dispatchAction("detach-fact", { destinationId: "situation", factId: missingId });
          expect(ctrl.currentNotice()?.undo).toBeUndefined();
          await ctrl.dispatchAction("undo-notice");
          expect(ctrl.session.snapshot().board.title).toBe(cleanTitle);
        },
      ),
      { numRuns: 40 },
    );

    // Async clipboard race: older copy settling AFTER newer copy must never overwrite newer notice
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.boolean(), async (firstSucceeds, secondSucceeds) => {
        const pending: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];
        const { host } = createStubHost({
          copyText: () =>
            new Promise<void>((resolve, reject) => {
              pending.push({ resolve, reject });
            }),
        });
        const ctrl = createWorkspaceController(host);
        const first = ctrl.dispatchAction("copy-mermaid");
        const second = ctrl.dispatchAction("copy-mermaid");
        expect(pending).toHaveLength(2);

        if (secondSucceeds) pending[1]!.resolve();
        else pending[1]!.reject(new Error("fail-2"));
        await second;
        const expected = secondSucceeds ? "Mermaid copied." : "Could not copy mermaid. Try Copy Mermaid again.";
        expect(ctrl.currentNotice()?.message).toBe(expected);

        if (firstSucceeds) pending[0]!.resolve();
        else pending[0]!.reject(new Error("fail-1"));
        await first;
        expect(ctrl.currentNotice()?.message).toBe(expected);
      }),
      { numRuns: 20 },
    );

    // Board replacement always resets WritingReviewGate
    const { host } = createStubHost();
    const ctrl = createWorkspaceController(host);
    await ctrl.dispatchAction("download-writing", { format: "markdown" });
    expect(ctrl.writing.view().panel).toBe("invitation");
    await ctrl.openBoardFile("example.argument.json", JSON.stringify(createExampleBoard()));
    expect(ctrl.writing.view()).toEqual({ panel: "stage", label: undefined, draft: true, waiting: undefined });
  });

  // CE #4 (html.ts): safeDomId injectivity, underscore-delimited composite ID injectivity, and HTML/attribute escaping
  test("CE #4: safeDomId and underscore-separated composite DOM IDs are injective across all strings, and HTML escaping is safe", () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), fc.string(), fc.string(), (a, b, c, d) => {
        expect(safeDomId(a)).toMatch(/^[0-9a-f-]*$/);
        expect(safeDomId(a) === safeDomId(b)).toBe(a === b);

        // Composite ID using "_" cannot collide because safeDomId output never contains "_"
        const comp1 = `attached-${safeDomId(a)}_${safeDomId(b)}-text`;
        const comp2 = `attached-${safeDomId(c)}_${safeDomId(d)}-text`;
        expect(comp1 === comp2).toBe(a === c && b === d);

        const escaped = escapeHtml(a);
        expect(escaped).not.toMatch(/[<>]/);
        const escapedAttr = escapeAttr(a);
        expect(escapedAttr).not.toMatch(/[<>"']/);
      }),
      { numRuns: 200 },
    );
  });
});
