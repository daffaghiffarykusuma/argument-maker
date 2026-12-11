import { describe, expect, test } from "bun:test";
import { createDefaultBoard } from "../board/argument-board";
import { createArgumentBoardSession } from "../board/argument-board-session";
import { createExampleBoard } from "../board/example-board";
import { createExportFile } from "../board/export-file-contract";
import { localDraftKey } from "../board/local-draft";
import {
  createWorkspaceController,
  keyboardShortcuts,
  stageForShortcut,
  type ConfirmOptions,
  type RenderDirective,
  type WorkspaceHost,
} from "./workspace-controller";

function createTestHost(overrides: Partial<WorkspaceHost> = {}) {
  const storageMap = new Map<string, string>();
  const storage = {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storageMap.set(key, value);
    },
    removeItem: (key: string) => {
      storageMap.delete(key);
    },
  };
  const directives: RenderDirective[] = [];
  const confirms: ConfirmOptions[] = [];
  const downloads: Array<{ contents: string; mimeType: string; name: string }> = [];
  const prints: Array<{ title: string; draft: boolean }> = [];
  const copied: string[] = [];
  const resets: Array<{ scope: "search" | "all"; collapseReadiness?: boolean }> = [];
  const createdFacts: string[] = [];
  const previewModes: Array<"diagram" | "outline"> = [];
  const previewZooms: Array<"in" | "out" | "fit"> = [];
  let shortcutsShown: Array<[string, string]> | undefined;
  let noticeChanges = 0;
  let draftChanges = 0;

  const host: WorkspaceHost = {
    storage,
    confirm: async (options) => {
      confirms.push(options);
      return true;
    },
    copyText: async (text) => {
      copied.push(text);
    },
    download: (file) => downloads.push(file),
    print: (board, draft) => prints.push({ title: board.title, draft }),
    showShortcuts: (shortcuts) => {
      shortcutsShown = shortcuts;
    },
    platform: "Win32",
    onRender: (directive) => directives.push(directive),
    onDraftChange: () => {
      draftChanges += 1;
    },
    onNoticeChange: () => {
      noticeChanges += 1;
    },
    onPreviewMode: (mode) => previewModes.push(mode),
    onPreviewZoom: (direction) => previewZooms.push(direction),
    onFactCreated: (factId) => createdFacts.push(factId),
    onResetUi: (scope, options) => resets.push({ scope, collapseReadiness: options?.collapseReadiness }),
    ...overrides,
  };

  return {
    host,
    storageMap,
    directives,
    confirms,
    downloads,
    prints,
    copied,
    resets,
    createdFacts,
    previewModes,
    previewZooms,
    get shortcutsShown() {
      return shortcutsShown;
    },
    get noticeChanges() {
      return noticeChanges;
    },
    get draftChanges() {
      return draftChanges;
    },
  };
}

describe("Workspace Controller", () => {
  test("board replacement and clear consistently reset UI state, writing gate, and async confirmation seam", async () => {
    let allowConfirm = false;
    const env = createTestHost({
      confirm: async (options) => {
        env.confirms.push(options);
        return allowConfirm;
      },
    });
    const controller = createWorkspaceController(env.host);

    // Invalid file never prompts and reports error notice.
    controller.applyFieldChange({ action: "title", value: "Current\nBoard" });
    expect(controller.session.snapshot().board.title).toBe("Current Board");
    await controller.openBoardFile("broken.json", "{bad");
    expect(env.confirms).toHaveLength(0);
    expect(controller.currentNotice()).toMatchObject({ tone: "error", message: expect.stringContaining("Could not open broken.json") });

    // Valid file prompts on touched content; cancelling keeps board and does not reset UI.
    const validContents = createExportFile(createExampleBoard()).contents;
    await controller.openBoardFile("good.argument.json", validContents);
    expect(env.confirms).toHaveLength(1);
    expect(controller.session.snapshot().board.title).toBe("Current Board");
    expect(env.resets).toHaveLength(0);

    // Accepting openBoardFile resets writing gate + all UI state and moves to Gather Facts.
    await controller.dispatchAction("download-writing", { format: "markdown" });
    expect(controller.writing.view().panel).toBe("invitation");
    allowConfirm = true;
    await controller.openBoardFile("good.argument.json", validContents);
    expect(controller.writing.view().panel).toBe("stage");
    expect(env.resets.at(-1)).toEqual({ scope: "all", collapseReadiness: undefined });
    expect(controller.session.snapshot().stage).toBe("gather");
    expect(env.directives.at(-1)).toEqual({ mode: "render", focus: { kind: "stage-heading", stage: "gather" } });

    // Load worked example cancels when declined, resets when accepted.
    allowConfirm = false;
    await controller.dispatchAction("load-example");
    expect(controller.session.snapshot().stage).toBe("gather");
    allowConfirm = true;
    await controller.dispatchAction("load-example");
    expect(controller.session.snapshot().stage).toBe("construct");
    expect(env.resets.at(-1)).toEqual({ scope: "all", collapseReadiness: undefined });

    // Clear board respects confirmation cancel, then resets + collapses readiness + offers Undo.
    allowConfirm = false;
    await controller.dispatchAction("clear");
    expect(controller.session.snapshot().board.gatheredFacts.length).toBeGreaterThan(0);
    allowConfirm = true;
    await controller.dispatchAction("clear");
    expect(controller.session.snapshot().board.gatheredFacts).toHaveLength(0);
    expect(env.resets.at(-1)).toEqual({ scope: "all", collapseReadiness: true });
    expect(controller.currentNotice()?.message).toBe("Board cleared.");
    expect(controller.currentNotice()?.undo?.focus).toEqual({ kind: "id", id: "board-title" });
  });

  test("load-other-draft validates before prompting and catches mid-dialog storage conflicts", async () => {
    const env = createTestHost();
    const controller = createWorkspaceController(env.host);
    controller.applyFieldChange({ action: "title", value: "Local work" });
    controller.draft.setEnabled(true);

    // Corrupt other-tab draft must NOT ask for confirmation.
    env.storageMap.set(localDraftKey, "{corrupt");
    await controller.dispatchAction("load-other-draft");
    expect(env.confirms).toHaveLength(0);
    expect(env.resets).toHaveLength(0);

    // Valid other-tab draft prompts; a write while the dialog is open is caught on flush.
    env.storageMap.set(localDraftKey, JSON.stringify({ ...createExampleBoard(), title: "Chosen draft" }));
    let resolveDialog!: (accepted: boolean) => void;
    env.host.confirm = (options) => {
      env.confirms.push(options);
      return new Promise<boolean>((resolve) => {
        resolveDialog = resolve;
      });
    };
    const loading = controller.dispatchAction("load-other-draft");
    env.storageMap.set(localDraftKey, JSON.stringify({ ...createExampleBoard(), title: "Newer tab write" }));
    resolveDialog(true);
    await loading;

    expect(env.confirms).toHaveLength(1);
    expect(controller.session.snapshot().board.title).toBe("Chosen draft");
    expect(env.resets.at(-1)).toEqual({ scope: "all", collapseReadiness: undefined });
    expect(controller.draft.flush()).toBe(false);
    expect(controller.draft.snapshot().conflict).toBe(true);

    // Keeping this draft resolves conflict and rerenders.
    await controller.dispatchAction("keep-this-draft");
    expect(controller.draft.snapshot().conflict).toBe(false);
    expect(env.directives.at(-1)).toEqual({ mode: "rerender" });
  });

  test("notices, undo-offers, and clipboard copy races behave deterministically", async () => {
    let resolveFirstCopy!: () => void;
    let rejectSecondCopy!: (reason?: unknown) => void;
    let copyCall = 0;
    const env = createTestHost({
      copyText: () => {
        copyCall += 1;
        if (copyCall === 1)
          return new Promise<void>((resolve) => {
            resolveFirstCopy = resolve;
          });
        if (copyCall === 2)
          return new Promise<void>((_, reject) => {
            rejectSecondCopy = reject;
          });
        return Promise.resolve();
      },
    });
    const controller = createWorkspaceController(env.host, createArgumentBoardSession(createExampleBoard()));

    // Start two concurrent copies: the second failure must NOT be overwritten when the first later resolves.
    await controller.dispatchAction("copy-mermaid");
    expect(controller.currentNotice()?.message).toBe("Copying mermaid…");
    await controller.dispatchAction("copy-mermaid");
    rejectSecondCopy(new Error("denied"));
    await Promise.resolve();
    await Promise.resolve();
    expect(controller.currentNotice()?.message).toContain("Could not copy mermaid");
    resolveFirstCopy();
    await Promise.resolve();
    expect(controller.currentNotice()?.message).toContain("Could not copy mermaid");

    // Successful copy updates notice.
    await controller.dispatchAction("copy-mermaid");
    await Promise.resolve();
    expect(controller.currentNotice()?.message).toBe("Mermaid copied.");

    // Delete argument -> undo-notice restores it; editing expires an undo offer.
    const argId = controller.session.snapshot().board.supportingArguments[0]!.id;
    await controller.dispatchAction("delete-argument", { argumentId: argId });
    expect(controller.currentNotice()?.undo?.label).toBe("deletion");
    await controller.dispatchAction("undo-notice");
    expect(controller.currentNotice()?.message).toBe("Restored.");
    expect(controller.session.snapshot().board.supportingArguments.some((arg) => arg.id === argId)).toBe(true);
    // Repeated undo-notice is a no-op once consumed.
    await controller.dispatchAction("undo-notice");

    // Undo offer expires as soon as another edit happens.
    await controller.dispatchAction("delete-argument", { argumentId: argId });
    expect(controller.currentNotice()?.undo).toBeDefined();
    controller.applyFieldChange({ action: "title", value: "Changed" });
    expect(controller.currentNotice()).toBeUndefined();
  });

  test("Writing review gate actions coordinate invitation, review, exports, print, and draft toggle", async () => {
    const env = createTestHost();
    const controller = createWorkspaceController(env.host, createArgumentBoardSession(createExampleBoard()));

    await controller.dispatchAction("download-writing", { format: "markdown" });
    expect(controller.writing.view().panel).toBe("invitation");
    expect(env.directives.at(-1)).toEqual({ mode: "render", focus: { kind: "writing-invitation" } });

    await controller.dispatchAction("cancel-writing");
    expect(controller.writing.view().panel).toBe("stage");
    expect(env.directives.at(-1)).toEqual({ mode: "render", focus: { kind: "writing-menu" } });
    // Cancelling with nothing waiting does not steal focus.
    await controller.dispatchAction("cancel-writing");
    expect(env.directives.at(-1)).toEqual({ mode: "render", focus: undefined });
    // Choosing label with nothing pending is a no-op.
    await controller.dispatchAction("export-draft");

    // Request text export -> Review now -> Continue to export (reviewed, no Draft label).
    await controller.dispatchAction("download-writing", { format: "text" });
    await controller.dispatchAction("review-writing");
    expect(controller.session.snapshot().stage).toBe("preview");
    expect(controller.writing.view().waiting).toBe("text");
    await controller.dispatchAction("continue-writing");
    expect(env.downloads.at(-1)?.mimeType).toBe("text/plain");
    expect(env.downloads.at(-1)?.contents).not.toContain("\nDraft\n");

    // Toggle draft label on -> print and copy-outline run immediately with Draft label.
    await controller.dispatchAction("toggle-draft-label");
    await controller.dispatchAction("print");
    expect(env.prints.at(-1)?.draft).toBe(true);
    await controller.dispatchAction("copy-outline");
    await Promise.resolve();
    expect(env.copied.at(-1)).toContain("Draft");

    // Export draft directly from a fresh controller.
    const freshEnv = createTestHost();
    const fresh = createWorkspaceController(freshEnv.host, createArgumentBoardSession(createExampleBoard()));
    await fresh.dispatchAction("download-writing", { format: "markdown" });
    await fresh.dispatchAction("export-draft");
    expect(freshEnv.downloads.at(-1)?.contents).toContain("\nDraft\n");
  });

  test("dispatches fact, argument, attachment, field, stage, issue, preview, and shortcut commands", async () => {
    let confirmDelete = false;
    const env = createTestHost({
      platform: "MacIntel",
      confirm: async (options) => {
        env.confirms.push(options);
        return confirmDelete;
      },
    });
    const controller = createWorkspaceController(env.host, createArgumentBoardSession(createDefaultBoard()));

    // Field changes across all editable kinds.
    controller.applyFieldChange({ action: "planning-context", field: "audience", value: "Board" });
    controller.applyFieldChange({ action: "scqa", field: "question", value: "Why?" });
    const firstArg = controller.session.snapshot().board.supportingArguments[0]!.id;
    controller.applyFieldChange({ action: "argument-text", argumentId: firstArg, value: "Because" });
    controller.applyFieldChange({ action: "mode-change", argumentId: firstArg, value: "evidence-backed" }, undefined, true);
    controller.applyFieldChange({ action: "reasoning-note", argumentId: firstArg, field: "objection", value: "Counter" });
    expect(controller.session.snapshot().board.supportingArguments[0]!.objection).toBe("Counter");

    // Fact lifecycle: add, reuse source, move, create here, attach, move attached, detach, delete (cancel + accept + unused).
    await controller.dispatchAction("add-fact");
    const fact1 = controller.session.snapshot().board.gatheredFacts[0]!.id;
    expect(env.createdFacts).toContain(fact1);
    controller.session.dispatch({
      type: "update-gathered-fact",
      factId: fact1,
      changes: { text: "Complete finding", evidenceLink: "https://example.com/1" },
    });
    await controller.dispatchAction("another-fact-source", { factId: fact1 });
    await controller.dispatchAction("another-fact-source", { factId: "missing" });
    const fact2 = controller.session.snapshot().board.gatheredFacts[1]!.id;
    await controller.dispatchAction("move-library-fact", { factId: fact2, direction: "up" });
    await controller.dispatchAction("move-library-fact", {});
    await controller.dispatchAction("open-fact", { factId: fact1 });

    await controller.dispatchAction("create-fact-here", { destinationId: "situation" });
    const fact3 = controller.session.snapshot().board.gatheredFacts[2]!.id;
    await controller.dispatchAction("attach-fact", { destinationId: "situation", factId: fact1 });
    await controller.dispatchAction("move-attached-fact", { destinationId: "situation", factId: fact1, direction: "up" });
    await controller.dispatchAction("move-attached-fact", {});
    await controller.dispatchAction("detach-fact", { destinationId: "situation", factId: fact1 });
    expect(controller.currentNotice()?.message).toBe("Fact removed from Situation.");

    // Delete used fact (cancelled, then confirmed) + delete unused fact (no prompt).
    await controller.dispatchAction("delete-fact", { factId: fact3 });
    expect(env.confirms).toHaveLength(1);
    expect(controller.session.snapshot().board.gatheredFacts.some((fact) => fact.id === fact3)).toBe(true);
    confirmDelete = true;
    await controller.dispatchAction("delete-fact", { factId: fact3 });
    expect(controller.currentNotice()?.message).toContain("Fact deleted and removed from Situation.");
    await controller.dispatchAction("delete-fact", { factId: fact2 });
    expect(controller.currentNotice()?.message).toBe("Fact deleted.");
    await controller.dispatchAction("delete-fact", { factId: "missing" });

    // Supporting argument add, duplicate, move, undo/redo.
    await controller.dispatchAction("add-argument");
    const addedArg = controller.session.snapshot().board.supportingArguments.at(-1)!.id;
    await controller.dispatchAction("duplicate-argument", { argumentId: addedArg });
    await controller.dispatchAction("move-argument", { argumentId: addedArg, direction: "down" });
    await controller.dispatchAction("undo");
    await controller.dispatchAction("redo");
    expect(env.directives.at(-1)).toEqual({ mode: "rerender" });

    // Typed open-issue routing across all 4 ReviewIssueTarget kinds.
    await controller.dispatchAction("create-fact-here", { destinationId: "complication" });
    const incompleteFactId = controller.session.snapshot().board.gatheredFacts.at(-1)!.id;
    await controller.dispatchAction("open-issue", { targetId: incompleteFactId });
    expect(env.directives.at(-1)).toMatchObject({ mode: "render", focus: { kind: "fact", factId: incompleteFactId } });
    await controller.dispatchAction("open-issue", { targetId: "answer" });
    expect(env.directives.at(-1)).toMatchObject({ mode: "render", focus: { kind: "scqa", field: "answer" } });
    await controller.dispatchAction("open-issue", { targetId: firstArg });
    expect(env.directives.at(-1)).toMatchObject({ mode: "render", focus: { kind: "argument", argumentId: firstArg } });
    // Clear all argument text so missing-supporting-argument issue appears.
    for (const arg of controller.session.snapshot().board.supportingArguments) {
      controller.session.dispatch({ type: "update-supporting-argument", argumentId: arg.id, changes: { text: "" } });
    }
    await controller.dispatchAction("open-issue", { targetId: "supporting-arguments" });
    expect(env.directives.at(-1)).toMatchObject({ mode: "render", focus: { kind: "id", id: "supporting-arguments" } });
    await controller.dispatchAction("open-issue", { targetId: "nonexistent" });

    // Stage switch, focus helpers, preview controls, autosave, download, shortcuts.
    controller.switchStage("preview", { focusTab: true });
    expect(env.directives.at(-1)).toEqual({ mode: "switch-stage", from: "construct", to: "preview", focusTab: true });
    await controller.dispatchAction("stage", { stage: "construct" });
    await controller.dispatchAction("focus-framing", { targetId: "supporting-arguments" });
    await controller.dispatchAction("focus-attached-fact", { focusId: "attached-1" });
    await controller.dispatchAction("preview-mode", { mode: "outline" });
    await controller.dispatchAction("preview-mode", { mode: "diagram" });
    expect(env.previewModes).toEqual(["outline", "diagram"]);
    await controller.dispatchAction("zoom", { zoom: "in" });
    await controller.dispatchAction("zoom", { zoom: "out" });
    await controller.dispatchAction("zoom", { zoom: "fit" });
    expect(env.previewZooms).toEqual(["in", "out", "fit"]);
    controller.setAutosave(false);
    expect(controller.draft.snapshot().enabled).toBe(false);
    await controller.dispatchAction("download");
    expect(env.downloads).toHaveLength(1);
    await controller.dispatchAction("show-shortcuts");
    expect(env.shortcutsShown?.[0]?.[0]).toBe("⌘+S");
    expect(keyboardShortcuts("Win32")[0]?.[0]).toBe("Ctrl+S");
    expect(stageForShortcut(1)).toBe("construct");
    expect(stageForShortcut(3)).toBe("preview");
    expect(stageForShortcut(9)).toBeUndefined();
  });
});
