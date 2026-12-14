import {
  destinationLabel,
  type ArgumentBoard,
  type ArgumentBoardCommand,
  type FactDestinationId,
  type SupportMode,
} from "../board/argument-board";
import type { ArgumentBoardSession, WorkflowStage } from "../board/argument-board-session";
import { createExampleBoard } from "../board/example-board";
import { factDeletionImpact } from "../board/fact-library";
import { createLocalDraft, type LocalDraft } from "../board/local-draft";
import { createWritingReviewGate, type WritingAction, type WritingLabel } from "./writing-review-gate";

export type ConfirmOptions = { title: string; message: string; confirmLabel: string; cancelLabel?: string; danger?: boolean };
export type FocusTarget =
  | { kind: "id"; id: string }
  | { kind: "stage-heading"; stage: WorkflowStage }
  | { kind: "fact"; factId: string }
  | { kind: "add-fact" | "writing-menu" | "writing-invitation" }
  | { kind: "attached-fact"; destinationId: FactDestinationId; factId: string; openDestination?: boolean }
  | { kind: "attachment-picker"; destinationId: FactDestinationId }
  | { kind: "argument"; argumentId: string }
  | { kind: "scqa"; field: keyof ArgumentBoard["scqa"] };
export type RenderDirective =
  | { mode: "render"; focus?: FocusTarget; leftStage?: WorkflowStage }
  | { mode: "rerender" }
  | { mode: "switch-stage"; from: WorkflowStage; to: WorkflowStage; focusTab?: boolean }
  | { mode: "focus"; target: FocusTarget };
export type Notice = {
  message: string;
  request: symbol;
  tone?: "error";
  undo?: { board: ArgumentBoard; focus: FocusTarget; label: string };
};
export type ActionData = Readonly<Record<string, string | undefined>>;
export type FieldChange =
  | { action: "title"; value: string }
  | { action: "planning-context"; field: "audience" | "intendedOutcome"; value: string }
  | { action: "scqa"; field: keyof ArgumentBoard["scqa"]; value: string }
  | { action: "argument-text"; argumentId: string; value: string }
  | { action: "mode-change"; argumentId: string; value: SupportMode }
  | { action: "reasoning-note"; argumentId: string; field: "connection" | "assumptions" | "objection" | "weakensClaim"; value: string };
export type WorkspaceHost = {
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  schedule?: (cb: () => void, delay: number) => () => void;
  confirm(o: ConfirmOptions): Promise<boolean>;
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
};

export const workflowStages: ReadonlyArray<{ id: WorkflowStage; label: string }> = [
  { id: "construct", label: "Construct Argument" },
  { id: "gather", label: "Gather Facts" },
  { id: "preview", label: "Review" },
];
export const stageForShortcut = (digit: number): WorkflowStage | undefined => workflowStages[digit - 1]?.id;
export const keyboardShortcuts = (platform = ""): Array<[keys: string, description: string]> => {
  const m = /Mac|iPhone|iPad/.test(platform) ? "⌘" : "Ctrl";
  return [
    [`${m}+S`, "Download editable board"],
    [`${m}+Z`, "Undo board change (outside text fields)"],
    [`${m}+Shift+Z|Ctrl+Y`, "Redo board change (outside text fields)"],
    ...workflowStages.map(({ label }, i): [string, string] => [`Alt+${i + 1}`, `Go to ${label}`]),
    ["←|→|Home|End", "Move between workflow tabs"],
    ["Esc", "Close a menu, fact picker, or dialog"],
    ["?", "Show keyboard shortcuts"],
  ];
};

const listFormat = new Intl.ListFormat("en");
const dir = (d: ActionData) => (d.direction === "up" ? "up" : "down");

export function createWorkspaceController(host: WorkspaceHost, initialSession?: ArgumentBoardSession) {
  const draft: LocalDraft = createLocalDraft({
    storage: host.storage,
    initialSession,
    schedule: host.schedule,
    onChange: () => host.onDraftChange?.(),
  });
  const { session } = draft;
  const writing = createWritingReviewGate();
  let notice: Notice | undefined;

  const go = (focus?: FocusTarget, leftStage?: WorkflowStage) => host.onRender({ mode: "render", leftStage, focus });
  const rerender = () => host.onRender({ mode: "rerender" });
  const thenRerender = (fn: (d: ActionData) => void) => (d: ActionData) => {
    fn(d);
    rerender();
  };
  const focusEl = (id?: string) => {
    if (id) host.onRender({ mode: "focus", target: { kind: "id", id } });
  };
  const ask = (title: string, message: string, confirmLabel: string, danger?: boolean) =>
    host.confirm({ title, message, confirmLabel, ...(danger ? { danger } : {}) });
  const currentNotice = (board = session.snapshot().board) => {
    if (notice?.undo && notice.undo.board !== board) notice = undefined;
    return notice;
  };
  const setNotice = (next: Notice) => {
    notice = next;
    host.onNoticeChange?.();
  };
  const offerUndo = (message: string, label: string, focus: FocusTarget) => {
    notice = { message, request: Symbol(), undo: { board: session.snapshot().board, focus, label } };
  };
  const resetBoard = (opts?: { collapseReadiness?: boolean }) => {
    writing.send({ type: "reset" });
    host.onResetUi?.("all", opts);
  };
  const leaveTo = (next: WorkflowStage) => {
    const from = session.snapshot().stage;
    session.setStage(next);
    return from !== next ? from : undefined;
  };
  const focusFact = (factId: string) => {
    host.onResetUi?.("search");
    go({ kind: "fact", factId }, leaveTo("gather"));
  };
  const switchStage = (stage: WorkflowStage, opts: { focusTab?: boolean } = {}) => {
    writing.send({ type: "leave" });
    const from = session.snapshot().stage;
    session.setStage(stage);
    host.onRender({ mode: "switch-stage", from, to: stage, focusTab: opts.focusTab });
  };
  const copyOutput = async (contents: string, label: "Outline" | "Mermaid") => {
    const request = Symbol();
    setNotice({ message: `Copying ${label.toLowerCase()}…`, request });
    try {
      await host.copyText(contents);
      if (notice?.request === request) setNotice({ message: `${label} copied.`, request });
    } catch {
      if (notice?.request === request) setNotice({ message: `Could not copy ${label.toLowerCase()}. Try Copy ${label} again.`, request });
    }
  };
  const performWriting = ({ action, draft: isDraft }: { action: WritingAction; draft: boolean }) => {
    if (action === "copy-outline") void copyOutput(session.copyOutline({ draft: isDraft }), "Outline");
    else if (action === "print") host.print(session.snapshot().board, isDraft);
    else host.download(session.exportWriting(action, { draft: isDraft }));
  };
  const requestWriting = (action: WritingAction) => {
    const { perform } = writing.send({ type: "request-export", action });
    if (perform) performWriting(perform);
    else go({ kind: "writing-invitation" });
  };
  const chooseLabel = (label: WritingLabel) => {
    const { perform } = writing.send({ type: "choose-label", label });
    if (!perform) return;
    go({ kind: "writing-menu" });
    performWriting(perform);
  };
  const createFact = (cmd: ArgumentBoardCommand, onDone: (id: string) => void) => {
    const before = session.snapshot().board;
    const next = session.dispatch(cmd);
    if (next === before) return;
    const id = next.gatheredFacts.at(-1)!.id;
    host.onFactCreated?.(id);
    onDone(id);
  };
  const dispatchAndGo = (cmd: ArgumentBoardCommand, focus: FocusTarget) => {
    session.dispatch(cmd);
    go(focus);
  };
  const replaceWith = async (contents: string, prompt: [string, string, string], stage: WorkflowStage, fileName?: string) => {
    const res = await session.importFile(contents, () => ask(...prompt));
    if (!res) return;
    if (!res.ok)
      return fileName ? setNotice({ message: `Could not open ${fileName}. ${res.message}`, request: Symbol(), tone: "error" }) : undefined;
    resetBoard();
    session.setStage(stage);
    go({ kind: "stage-heading", stage });
  };

  const actions: Record<string, (d: ActionData) => void | Promise<void>> = {
    "review-writing": () => {
      writing.send({ type: "review-now" });
      go({ kind: "stage-heading", stage: "preview" }, leaveTo("preview"));
    },
    "export-draft": () => chooseLabel("draft"),
    "continue-writing": () => chooseLabel("reviewed"),
    "cancel-writing": () => go(writing.send({ type: "cancel-export" }).settled ? { kind: "writing-menu" } : undefined),
    "toggle-draft-label": thenRerender(() => writing.send({ type: "toggle-draft-label" })),
    "load-example": () =>
      replaceWith(
        JSON.stringify(createExampleBoard()),
        ["Replace this board with the worked example?", "Your current board will be replaced. You can undo this.", "Use worked example"],
        "construct",
      ),
    "preview-mode": thenRerender((d) => host.onPreviewMode?.(d.mode === "outline" ? "outline" : "diagram")),
    zoom: (d) => host.onPreviewZoom?.(d.zoom === "fit" ? "fit" : d.zoom === "in" ? "in" : "out"),
    "download-writing": (d) => requestWriting(d.format === "markdown" ? "markdown" : "text"),
    print: () => requestWriting("print"),
    "copy-outline": () => requestWriting("copy-outline"),
    "copy-mermaid": () => void copyOutput(session.copyMermaid(), "Mermaid"),
    "keep-this-draft": thenRerender(() => draft.setEnabled(true)),
    "load-other-draft": async () => {
      if (
        !(await draft.loadOther(() =>
          ask("Load the other tab's draft?", "The board in this tab will be replaced. You can undo this replacement.", "Load other draft"),
        ))
      )
        return;
      resetBoard();
      rerender();
    },
    "focus-framing": ({ targetId }) => focusEl(targetId),
    "focus-attached-fact": ({ focusId }) => focusEl(focusId),
    stage: (d) => switchStage(d.stage as WorkflowStage),
    "add-fact": () => createFact({ type: "create-gathered-fact" }, focusFact),
    "another-fact-source": ({ factId }) => (factId ? createFact({ type: "reuse-fact-source", factId }, focusFact) : undefined),
    "create-fact-here": ({ destinationId }) =>
      destinationId
        ? createFact({ type: "create-gathered-fact", destinationId }, (factId) =>
            go({ kind: "attached-fact", destinationId, factId, openDestination: true }),
          )
        : undefined,
    "open-fact": ({ factId }) => (factId ? focusFact(factId) : undefined),
    "move-library-fact": (d) => {
      if (d.factId) {
        session.dispatch({ type: "move-gathered-fact", factId: d.factId, direction: dir(d) });
        focusFact(d.factId);
      }
    },
    "delete-fact": async ({ factId }) => {
      const impact = factId ? factDeletionImpact(session.snapshot().board, factId) : undefined;
      if (!impact) return;
      const usage = listFormat.format(impact.usage);
      if (usage && !(await ask("Delete this fact?", `It will be removed from ${usage}. You can undo this.`, "Delete fact", true))) return;
      session.dispatch({ type: "delete-gathered-fact", factId: factId! });
      offerUndo(usage ? `Fact deleted and removed from ${usage}.` : "Fact deleted.", "deletion", { kind: "fact", factId: factId! });
      go(impact.nextFocusFactId ? { kind: "fact", factId: impact.nextFocusFactId } : { kind: "add-fact" });
    },
    "add-argument": () =>
      go({ kind: "argument", argumentId: session.dispatch({ type: "add-supporting-argument" }).supportingArguments.at(-1)!.id }),
    "move-argument": (d) =>
      d.argumentId
        ? dispatchAndGo(
            { type: "move-supporting-argument", argumentId: d.argumentId, direction: dir(d) },
            { kind: "argument", argumentId: d.argumentId },
          )
        : undefined,
    "duplicate-argument": ({ argumentId }) => {
      if (!argumentId) return;
      const beforeIds = new Set(session.snapshot().board.supportingArguments.map(({ id }) => id));
      const copy = session
        .dispatch({ type: "duplicate-supporting-argument", argumentId })
        .supportingArguments.find(({ id }) => !beforeIds.has(id));
      go(copy ? { kind: "argument", argumentId: copy.id } : undefined);
    },
    "delete-argument": ({ argumentId }) => {
      const before = session.snapshot().board;
      const idx = argumentId ? before.supportingArguments.findIndex(({ id }) => id === argumentId) : -1;
      if (idx < 0 || session.dispatch({ type: "delete-supporting-argument", argumentId: argumentId! }) === before) return;
      offerUndo(`Supporting Argument ${idx + 1} deleted.`, "deletion", { kind: "argument", argumentId: argumentId! });
      go({ kind: "id", id: "supporting-arguments" });
    },
    "attach-fact": ({ factId, destinationId }) =>
      factId && destinationId
        ? dispatchAndGo({ type: "attach-fact", destinationId, factId }, { kind: "attachment-picker", destinationId })
        : undefined,
    "move-attached-fact": (d) =>
      d.factId && d.destinationId
        ? dispatchAndGo(
            { type: "move-attached-fact", destinationId: d.destinationId, factId: d.factId, direction: dir(d) },
            { kind: "attached-fact", destinationId: d.destinationId, factId: d.factId },
          )
        : undefined,
    "detach-fact": ({ factId, destinationId }) => {
      const before = session.snapshot().board;
      if (!factId || !destinationId || session.dispatch({ type: "detach-fact", destinationId, factId }) === before) return;
      offerUndo(`Fact removed from ${destinationLabel(before, destinationId)}.`, "removal", {
        kind: "attached-fact",
        destinationId,
        factId,
      });
      go({ kind: "stage-heading", stage: "construct" });
    },
    "open-issue": ({ targetId }) => {
      if (!targetId) return;
      writing.send({ type: "leave" });
      const issue = session.snapshot().issues.find((i) => i.targetId === targetId);
      if (!issue) return;
      if (issue.target.kind === "gathered-fact") return focusFact(issue.target.factId);
      const t = issue.target;
      go(
        t.kind === "supporting-arguments"
          ? { kind: "id", id: "supporting-arguments" }
          : t.kind === "supporting-argument"
            ? { kind: "argument", argumentId: t.argumentId }
            : { kind: "scqa", field: t.field },
        leaveTo("construct"),
      );
    },
    download: () => host.download(session.exportFile()),
    clear: async () => {
      if (
        session.hasTouchedContent() &&
        !(await ask("Clear this board?", "Download it first if you want to keep it. You can undo clearing.", "Clear board", true))
      )
        return;
      session.clear();
      resetBoard({ collapseReadiness: true });
      offerUndo("Board cleared.", "clearing", { kind: "id", id: "board-title" });
      session.setStage("construct");
      go({ kind: "stage-heading", stage: "construct" });
    },
    undo: thenRerender(() => session.undo()),
    redo: thenRerender(() => session.redo()),
    "undo-notice": () => {
      const undo = notice?.undo;
      if (!undo || undo.board !== session.snapshot().board) return;
      session.undo();
      notice = { message: "Restored.", request: Symbol() };
      go(undo.focus);
    },
    "show-shortcuts": () => host.showShortcuts(keyboardShortcuts(host.platform)),
  };

  return {
    session,
    draft,
    writing,
    currentNotice,
    switchStage,
    openBoardFile: (name: string, contents: string) =>
      replaceWith(
        contents,
        ["Replace this board?", "Download it first if you want to keep it. You can undo this replacement.", "Open board"],
        "gather",
        name,
      ),
    setAutosave: (enabled: boolean) => {
      draft.setEnabled(enabled);
      rerender();
    },
    applyFieldChange(c: FieldChange, editGroup?: string, shouldRerender = false) {
      const cmd: ArgumentBoardCommand =
        c.action === "title"
          ? { type: "update-title", title: c.value.replace(/\s*\n+\s*/g, " ") }
          : c.action === "planning-context"
            ? { type: "update-planning-context", field: c.field, text: c.value }
            : c.action === "scqa"
              ? { type: "update-scqa", field: c.field, text: c.value }
              : {
                  type: "update-supporting-argument",
                  argumentId: c.argumentId,
                  changes:
                    c.action === "argument-text"
                      ? { text: c.value }
                      : c.action === "mode-change"
                        ? { mode: c.value }
                        : { [c.field]: c.value },
                };
      session.dispatch(cmd, editGroup);
      if (shouldRerender) rerender();
    },
    async dispatchAction(action: string, data: ActionData = {}) {
      if (Object.hasOwn(actions, action)) await actions[action]!(data);
    },
  };
}
export type WorkspaceController = ReturnType<typeof createWorkspaceController>;
