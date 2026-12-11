import { destinationLabel, type ArgumentBoard, type FactDestinationId, type SupportMode } from "../board/argument-board";
import type { ArgumentBoardSession, WorkflowStage } from "../board/argument-board-session";
import { createExampleBoard } from "../board/example-board";
import { factDeletionImpact } from "../board/fact-library";
import { createLocalDraft, type LocalDraft } from "../board/local-draft";
import { createWritingReviewGate, type WritingAction, type WritingLabel } from "./writing-review-gate";

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
}

export type FocusTarget =
  | { kind: "id"; id: string }
  | { kind: "stage-heading"; stage: WorkflowStage }
  | { kind: "fact"; factId: string }
  | { kind: "add-fact" }
  | { kind: "attached-fact"; destinationId: FactDestinationId; factId: string; openDestination?: boolean }
  | { kind: "attachment-picker"; destinationId: FactDestinationId }
  | { kind: "argument"; argumentId: string }
  | { kind: "scqa"; field: keyof ArgumentBoard["scqa"] }
  | { kind: "writing-menu" }
  | { kind: "writing-invitation" };

export type RenderDirective =
  | { mode: "render"; focus?: FocusTarget; leftStage?: WorkflowStage }
  | { mode: "rerender" }
  | { mode: "switch-stage"; from: WorkflowStage; to: WorkflowStage; focusTab?: boolean }
  | { mode: "focus"; target: FocusTarget };

/** Transient status in the notice region. An undo offer expires once the board changes. */
export interface Notice {
  message: string;
  request: symbol;
  tone?: "error";
  undo?: { board: ArgumentBoard; focus: FocusTarget; label: string };
}

export type ActionData = Readonly<Record<string, string | undefined>>;

export type FieldChange =
  | { action: "title"; value: string }
  | { action: "planning-context"; field: "audience" | "intendedOutcome"; value: string }
  | { action: "scqa"; field: keyof ArgumentBoard["scqa"]; value: string }
  | { action: "argument-text"; argumentId: string; value: string }
  | { action: "mode-change"; argumentId: string; value: SupportMode }
  | { action: "reasoning-note"; argumentId: string; field: "connection" | "assumptions" | "objection" | "weakensClaim"; value: string };

export interface WorkspaceHost {
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  schedule?: (callback: () => void, delay: number) => () => void;
  confirm(options: ConfirmOptions): Promise<boolean>;
  copyText(text: string): Promise<void>;
  download(file: { contents: string; mimeType: string; name: string }): void;
  print(board: ArgumentBoard, draft: boolean): void;
  showShortcuts(shortcuts: Array<[keys: string, description: string]>): void;
  platform?: string;
  onRender(directive: RenderDirective): void;
  onDraftChange?(): void;
  onNoticeChange?(): void;
  onPreviewMode?(mode: "diagram" | "outline"): void;
  onPreviewZoom?(direction: "in" | "out" | "fit"): void;
  onFactCreated?(factId: string): void;
  onResetUi?(scope: "search" | "all", options?: { collapseReadiness?: boolean }): void;
}

export const workflowStages: ReadonlyArray<{ id: WorkflowStage; label: string }> = [
  { id: "construct", label: "Construct Argument" },
  { id: "gather", label: "Gather Facts" },
  { id: "preview", label: "Review" },
];

export function stageForShortcut(digit: number): WorkflowStage | undefined {
  return workflowStages[digit - 1]?.id;
}

export function keyboardShortcuts(platform = ""): Array<[keys: string, description: string]> {
  const mod = /Mac|iPhone|iPad/.test(platform) ? "⌘" : "Ctrl";
  return [
    [`${mod}+S`, "Download editable board"],
    [`${mod}+Z`, "Undo board change (outside text fields)"],
    [`${mod}+Shift+Z|Ctrl+Y`, "Redo board change (outside text fields)"],
    ...workflowStages.map(({ label }, index): [string, string] => [`Alt+${index + 1}`, `Go to ${label}`]),
    ["←|→|Home|End", "Move between workflow tabs"],
    ["Esc", "Close a menu, fact picker, or dialog"],
    ["?", "Show keyboard shortcuts"],
  ];
}

const direction = (data: ActionData) => (data.direction === "up" ? "up" : "down");

/**
 * DOM-free controller for the Argument Board workspace. Owns the session,
 * Local draft, Writing review gate, Notice/Undo-offer expiry, unified command
 * dispatch, board-replacement reset invariants, and typed Structural check routing.
 */
export function createWorkspaceController(host: WorkspaceHost, initialSession?: ArgumentBoardSession) {
  const draft: LocalDraft = createLocalDraft({
    storage: host.storage,
    initialSession,
    schedule: host.schedule,
    onChange: () => host.onDraftChange?.(),
  });
  const session = draft.session;
  const writing = createWritingReviewGate();
  let notice: Notice | undefined;

  function currentNotice(board = session.snapshot().board): Notice | undefined {
    if (notice?.undo && notice.undo.board !== board) notice = undefined;
    return notice;
  }

  function setNotice(next: Notice) {
    notice = next;
    host.onNoticeChange?.();
  }

  function offerUndo(message: string, label: string, focus: FocusTarget) {
    notice = { message, request: Symbol(), undo: { board: session.snapshot().board, focus, label } };
  }

  function resetBoardState(options?: { collapseReadiness?: boolean }) {
    writing.send({ type: "reset" });
    host.onResetUi?.("all", options);
  }

  function leaveToStage(nextStage: WorkflowStage): WorkflowStage | undefined {
    const from = session.snapshot().stage;
    session.setStage(nextStage);
    return from !== nextStage ? from : undefined;
  }

  function focusCanonicalFact(factId: string) {
    host.onResetUi?.("search");
    const leftStage = leaveToStage("gather");
    host.onRender({ mode: "render", leftStage, focus: { kind: "fact", factId } });
  }

  function switchStage(stage: WorkflowStage, options: { focusTab?: boolean } = {}) {
    writing.send({ type: "leave" });
    const from = session.snapshot().stage;
    session.setStage(stage);
    host.onRender({ mode: "switch-stage", from, to: stage, focusTab: options.focusTab });
  }

  async function copyOutput(contents: string, label: "Outline" | "Mermaid") {
    const request = Symbol();
    setNotice({ message: `Copying ${label.toLowerCase()}…`, request });
    try {
      await host.copyText(contents);
      if (notice?.request === request) setNotice({ message: `${label} copied.`, request });
    } catch {
      if (notice?.request === request) setNotice({ message: `Could not copy ${label.toLowerCase()}. Try Copy ${label} again.`, request });
    }
  }

  function performWritingAction({ action, draft: isDraft }: { action: WritingAction; draft: boolean }) {
    if (action === "copy-outline") void copyOutput(session.copyOutline({ draft: isDraft }), "Outline");
    else if (action === "print") host.print(session.snapshot().board, isDraft);
    else host.download(session.exportWriting(action, { draft: isDraft }));
  }

  function requestWritingAction(action: WritingAction) {
    const { perform } = writing.send({ type: "request-export", action });
    if (perform) performWritingAction(perform);
    else host.onRender({ mode: "render", focus: { kind: "writing-invitation" } });
  }

  function chooseWritingLabel(label: WritingLabel) {
    const { perform } = writing.send({ type: "choose-label", label });
    if (!perform) return;
    host.onRender({ mode: "render", focus: { kind: "writing-menu" } });
    performWritingAction(perform);
  }

  async function deleteFact(factId: string) {
    const impact = factDeletionImpact(session.snapshot().board, factId);
    if (!impact) return;
    const usage = new Intl.ListFormat("en").format(impact.usage);
    if (
      usage &&
      !(await host.confirm({
        title: "Delete this fact?",
        message: `It will be removed from ${usage}. You can undo this.`,
        confirmLabel: "Delete fact",
        danger: true,
      }))
    )
      return;

    session.dispatch({ type: "delete-gathered-fact", factId });
    offerUndo(usage ? `Fact deleted and removed from ${usage}.` : "Fact deleted.", "deletion", { kind: "fact", factId });
    host.onRender({
      mode: "render",
      focus: impact.nextFocusFactId ? { kind: "fact", factId: impact.nextFocusFactId } : { kind: "add-fact" },
    });
  }

  function openIssue(targetId: string) {
    writing.send({ type: "leave" });
    const issue = session.snapshot().issues.find((item) => item.targetId === targetId);
    if (!issue) return;
    switch (issue.target.kind) {
      case "gathered-fact":
        focusCanonicalFact(issue.target.factId);
        return;
      case "supporting-arguments": {
        const leftStage = leaveToStage("construct");
        host.onRender({ mode: "render", leftStage, focus: { kind: "id", id: "supporting-arguments" } });
        return;
      }
      case "supporting-argument": {
        const leftStage = leaveToStage("construct");
        host.onRender({ mode: "render", leftStage, focus: { kind: "argument", argumentId: issue.target.argumentId } });
        return;
      }
      case "scqa": {
        const leftStage = leaveToStage("construct");
        host.onRender({ mode: "render", leftStage, focus: { kind: "scqa", field: issue.target.field } });
        return;
      }
    }
  }

  async function openBoardFile(name: string, contents: string) {
    const result = await session.importFile(contents, () =>
      host.confirm({
        title: "Replace this board?",
        message: "Download it first if you want to keep it. You can undo this replacement.",
        confirmLabel: "Open board",
      }),
    );
    if (!result) return;
    if (!result.ok) {
      setNotice({ message: `Could not open ${name}. ${result.message}`, request: Symbol(), tone: "error" });
      return;
    }
    resetBoardState();
    session.setStage("gather");
    host.onRender({ mode: "render", focus: { kind: "stage-heading", stage: "gather" } });
  }

  async function clearBoard() {
    if (
      session.hasTouchedContent() &&
      !(await host.confirm({
        title: "Clear this board?",
        message: "Download it first if you want to keep it. You can undo clearing.",
        confirmLabel: "Clear board",
        danger: true,
      }))
    )
      return;
    session.clear();
    resetBoardState({ collapseReadiness: true });
    offerUndo("Board cleared.", "clearing", { kind: "id", id: "board-title" });
    session.setStage("construct");
    host.onRender({ mode: "render", focus: { kind: "stage-heading", stage: "construct" } });
  }

  const actions: Record<string, (data: ActionData) => void | Promise<void>> = {
    "review-writing": () => {
      writing.send({ type: "review-now" });
      const leftStage = leaveToStage("preview");
      host.onRender({ mode: "render", leftStage, focus: { kind: "stage-heading", stage: "preview" } });
    },
    "export-draft": () => chooseWritingLabel("draft"),
    "continue-writing": () => chooseWritingLabel("reviewed"),
    "cancel-writing": () => {
      const { settled } = writing.send({ type: "cancel-export" });
      host.onRender({ mode: "render", focus: settled ? { kind: "writing-menu" } : undefined });
    },
    "toggle-draft-label": () => {
      writing.send({ type: "toggle-draft-label" });
      host.onRender({ mode: "rerender" });
    },
    "load-example": async () => {
      const result = await session.importFile(JSON.stringify(createExampleBoard()), () =>
        host.confirm({
          title: "Replace this board with the worked example?",
          message: "Your current board will be replaced. You can undo this.",
          confirmLabel: "Use worked example",
        }),
      );
      if (!result?.ok) return;
      resetBoardState();
      session.setStage("construct");
      host.onRender({ mode: "render", focus: { kind: "stage-heading", stage: "construct" } });
    },
    "preview-mode": (data) => {
      host.onPreviewMode?.(data.mode === "outline" ? "outline" : "diagram");
      host.onRender({ mode: "rerender" });
    },
    zoom: (data) => host.onPreviewZoom?.(data.zoom === "fit" ? "fit" : data.zoom === "in" ? "in" : "out"),
    "download-writing": (data) => requestWritingAction(data.format === "markdown" ? "markdown" : "text"),
    print: () => requestWritingAction("print"),
    "copy-outline": () => requestWritingAction("copy-outline"),
    "copy-mermaid": () => void copyOutput(session.copyMermaid(), "Mermaid"),
    "keep-this-draft": () => {
      draft.setEnabled(true);
      host.onRender({ mode: "rerender" });
    },
    "load-other-draft": async () => {
      const loaded = await draft.loadOther(() =>
        host.confirm({
          title: "Load the other tab's draft?",
          message: "The board in this tab will be replaced. You can undo this replacement.",
          confirmLabel: "Load other draft",
        }),
      );
      if (!loaded) return;
      resetBoardState();
      host.onRender({ mode: "rerender" });
    },
    "focus-framing": (data) => {
      if (data.targetId) host.onRender({ mode: "focus", target: { kind: "id", id: data.targetId } });
    },
    stage: (data) => switchStage(data.stage as WorkflowStage),
    "add-fact": () => {
      const board = session.dispatch({ type: "create-gathered-fact" });
      const factId = board.gatheredFacts.at(-1)!.id;
      host.onFactCreated?.(factId);
      focusCanonicalFact(factId);
    },
    "move-library-fact": (data) => {
      if (!data.factId) return;
      session.dispatch({ type: "move-gathered-fact", factId: data.factId, direction: direction(data) });
      focusCanonicalFact(data.factId);
    },
    "another-fact-source": ({ factId }) => {
      if (!factId || !session.snapshot().board.gatheredFacts.some((fact) => fact.id === factId)) return;
      const board = session.dispatch({ type: "reuse-fact-source", factId });
      const createdId = board.gatheredFacts.at(-1)!.id;
      host.onFactCreated?.(createdId);
      focusCanonicalFact(createdId);
    },
    "delete-fact": async ({ factId }) => {
      if (factId) await deleteFact(factId);
    },
    "add-argument": () => {
      const board = session.dispatch({ type: "add-supporting-argument" });
      host.onRender({ mode: "render", focus: { kind: "argument", argumentId: board.supportingArguments.at(-1)!.id } });
    },
    "move-argument": (data) => {
      if (!data.argumentId) return;
      session.dispatch({ type: "move-supporting-argument", argumentId: data.argumentId, direction: direction(data) });
      host.onRender({ mode: "render", focus: { kind: "argument", argumentId: data.argumentId } });
    },
    "duplicate-argument": ({ argumentId }) => {
      if (!argumentId) return;
      const beforeIds = new Set(session.snapshot().board.supportingArguments.map(({ id }) => id));
      const board = session.dispatch({ type: "duplicate-supporting-argument", argumentId });
      const copy = board.supportingArguments.find(({ id }) => !beforeIds.has(id));
      host.onRender({ mode: "render", focus: copy ? { kind: "argument", argumentId: copy.id } : undefined });
    },
    "delete-argument": ({ argumentId }) => {
      if (!argumentId) return;
      const index = session.snapshot().board.supportingArguments.findIndex(({ id }) => id === argumentId);
      session.dispatch({ type: "delete-supporting-argument", argumentId });
      offerUndo(`Supporting Argument ${index + 1} deleted.`, "deletion", { kind: "argument", argumentId });
      host.onRender({ mode: "render", focus: { kind: "id", id: "supporting-arguments" } });
    },
    "attach-fact": ({ factId, destinationId }) => {
      if (!factId || !destinationId) return;
      session.dispatch({ type: "attach-fact", destinationId, factId });
      host.onRender({ mode: "render", focus: { kind: "attachment-picker", destinationId } });
    },
    "create-fact-here": ({ destinationId }) => {
      if (!destinationId) return;
      const board = session.dispatch({ type: "create-gathered-fact", destinationId });
      const newFact = board.gatheredFacts.at(-1)!;
      host.onFactCreated?.(newFact.id);
      host.onRender({
        mode: "render",
        focus: { kind: "attached-fact", destinationId, factId: newFact.id, openDestination: true },
      });
    },
    "focus-attached-fact": ({ focusId }) => {
      if (focusId) host.onRender({ mode: "focus", target: { kind: "id", id: focusId } });
    },
    "open-fact": ({ factId }) => {
      if (factId) focusCanonicalFact(factId);
    },
    "move-attached-fact": (data) => {
      const { factId, destinationId } = data;
      if (!factId || !destinationId) return;
      session.dispatch({ type: "move-attached-fact", destinationId, factId, direction: direction(data) });
      host.onRender({ mode: "render", focus: { kind: "attached-fact", destinationId, factId } });
    },
    "detach-fact": ({ factId, destinationId }) => {
      if (!factId || !destinationId) return;
      const label = destinationLabel(session.snapshot().board, destinationId);
      session.dispatch({ type: "detach-fact", destinationId, factId });
      offerUndo(`Fact removed from ${label}.`, "removal", { kind: "attached-fact", destinationId, factId });
      host.onRender({ mode: "render", focus: { kind: "stage-heading", stage: "construct" } });
    },
    "open-issue": ({ targetId }) => {
      if (targetId) openIssue(targetId);
    },
    download: () => host.download(session.exportFile()),
    clear: () => clearBoard(),
    undo: () => {
      session.undo();
      host.onRender({ mode: "rerender" });
    },
    redo: () => {
      session.redo();
      host.onRender({ mode: "rerender" });
    },
    "undo-notice": () => {
      const undo = notice?.undo;
      if (!undo || undo.board !== session.snapshot().board) return;
      session.undo();
      notice = { message: "Restored.", request: Symbol() };
      host.onRender({ mode: "render", focus: undo.focus });
    },
    "show-shortcuts": () => host.showShortcuts(keyboardShortcuts(host.platform)),
  };

  return {
    session,
    draft,
    writing,
    currentNotice,
    switchStage,
    openBoardFile,
    setAutosave(enabled: boolean) {
      draft.setEnabled(enabled);
      host.onRender({ mode: "rerender" });
    },
    applyFieldChange(change: FieldChange, editGroup?: string, rerender = false) {
      switch (change.action) {
        case "title":
          session.dispatch({ type: "update-title", title: change.value.replace(/\s*\n+\s*/g, " ") }, editGroup);
          break;
        case "planning-context":
          session.dispatch({ type: "update-planning-context", field: change.field, text: change.value }, editGroup);
          break;
        case "scqa":
          session.dispatch({ type: "update-scqa", field: change.field, text: change.value }, editGroup);
          break;
        case "argument-text":
          session.dispatch(
            { type: "update-supporting-argument", argumentId: change.argumentId, changes: { text: change.value } },
            editGroup,
          );
          break;
        case "mode-change":
          session.dispatch(
            { type: "update-supporting-argument", argumentId: change.argumentId, changes: { mode: change.value } },
            editGroup,
          );
          break;
        case "reasoning-note":
          session.dispatch(
            { type: "update-supporting-argument", argumentId: change.argumentId, changes: { [change.field]: change.value } },
            editGroup,
          );
          break;
      }
      if (rerender) host.onRender({ mode: "rerender" });
    },
    async dispatchAction(action: string, data: ActionData = {}) {
      await actions[action]?.(data);
    },
  };
}

export type WorkspaceController = ReturnType<typeof createWorkspaceController>;
