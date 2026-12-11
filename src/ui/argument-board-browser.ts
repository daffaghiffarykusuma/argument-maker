import type { ArgumentBoard, SupportMode } from "../board/argument-board";
import type { ArgumentBoardSession, WorkflowStage } from "../board/argument-board-session";
import { hasStarted, narrativeGuidance, suggestStartingStep } from "../board/construction-guidance";
import { usedFactCount } from "../board/fact-library";
import { confirmAction, isModalOpen, showShortcuts } from "./app-dialog";
import { createArgumentPreview, preloadDiagramRenderer } from "./argument-preview";
import { createEditingPosition, isTyping } from "./editing-position";
import { createGatheredFactEditing } from "./gathered-fact-editing";
import { escapeAttr, escapeHtml, safeDomId } from "./html";
import { renderChecklistContent, renderReasoningPrompts, renderReviewStage, renderWritingInvitation } from "./reasoning-review";
import {
  createWorkspaceController,
  stageForShortcut,
  workflowStages,
  type FieldChange,
  type FocusTarget,
  type Notice,
  type RenderDirective,
} from "./workspace-controller";
import type { WritingLabel } from "./writing-review-gate";
import { renderCompactOutline, renderPrintDocument } from "./writing-view";

type IconName =
  | "copy"
  | "download"
  | "upload"
  | "undo"
  | "redo"
  | "trash"
  | "up"
  | "down"
  | "eye"
  | "eyeOff"
  | "keyboard"
  | "review"
  | "outline";

interface IconButtonOptions {
  action: string;
  label: string;
  icon: IconName;
  attrs?: string;
  active?: boolean;
  danger?: boolean;
  disabled?: boolean;
}

interface CommandDeskActionControl {
  action: string;
  label: string;
  icon: IconName;
  danger?: boolean;
  disabled?: boolean;
}

const commandDeskActions = {
  copyOutline: { action: "copy-outline", label: "Copy Outline", icon: "copy" },
  download: { action: "download", label: "Download editable board", icon: "download" },
  upload: { action: "upload", label: "Upload Board", icon: "upload" },
  undo: { action: "undo", label: "Undo", icon: "undo" },
  redo: { action: "redo", label: "Redo", icon: "redo" },
  clear: { action: "clear", label: "Clear Board", icon: "trash", danger: true },
  moveArgumentUp: { action: "move-argument", label: "Move Supporting Argument Up", icon: "up" },
  moveArgumentDown: { action: "move-argument", label: "Move Supporting Argument Down", icon: "down" },
  duplicateArgument: { action: "duplicate-argument", label: "Duplicate Supporting Argument", icon: "copy" },
  deleteArgument: { action: "delete-argument", label: "Delete Supporting Argument", icon: "trash", danger: true },
} as const satisfies Record<string, CommandDeskActionControl>;

const conflictActions =
  '<div class="conflict-actions"><button type="button" data-action="load-other-draft">Load other draft</button><button type="button" data-action="keep-this-draft">Keep saving this board</button></div>';

const mounts = new WeakMap<HTMLDivElement, () => void>();

/** Mounts the Argument Board browser adapter on `appRoot`, disposing any earlier mount on the same element. */
export function mountArgumentBoardApp(appRoot: HTMLDivElement, initialSession?: ArgumentBoardSession) {
  mounts.get(appRoot)?.();
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  let renderTimer: ReturnType<typeof setTimeout> | undefined;

  const cancelRender = () => {
    if (renderTimer) clearTimeout(renderTimer);
    renderTimer = undefined;
  };

  const preview = createArgumentPreview(appRoot);
  let facts: ReturnType<typeof createGatheredFactEditing>;
  let positions: ReturnType<typeof createEditingPosition>;

  const controller = createWorkspaceController(
    {
      storage: {
        getItem: (key) => window.localStorage.getItem(key),
        setItem: (key, value) => window.localStorage.setItem(key, value),
        removeItem: (key) => window.localStorage.removeItem(key),
      },
      confirm: confirmAction,
      copyText: (text) => navigator.clipboard.writeText(text),
      download: downloadFile,
      print: (board, draft) => {
        appRoot.querySelector(".print-document")!.outerHTML = renderPrintDocument(board, draft);
        window.print();
      },
      showShortcuts,
      platform: navigator.platform,
      onRender: applyRenderDirective,
      onDraftChange: updateDraftControls,
      onNoticeChange: () => syncNotice(controller.session.snapshot().board),
      onPreviewMode: (mode) => preview.setMode(mode),
      onPreviewZoom: (direction) => preview.zoom(direction),
      onFactCreated: (factId) => facts.beginFact(factId),
      onResetUi: (scope, options) => {
        facts.reset(scope);
        if (scope === "all") positions.reset();
        if (options?.collapseReadiness) positions.disclosures.set("readiness", false);
      },
    },
    initialSession,
  );

  const { session, draft, writing } = controller;
  positions = createEditingPosition(
    appRoot,
    () => session.snapshot().stage,
    (id) => facts.reveal(id),
  );
  facts = createGatheredFactEditing(appRoot, session, positions.disclosures);

  function resolveFocusId(target: FocusTarget): string {
    switch (target.kind) {
      case "id":
        return target.id;
      case "stage-heading":
        return `stage-heading-${target.stage}`;
      case "argument":
        return `argument-text-${safeDomId(target.argumentId)}`;
      case "scqa":
        return `scqa-${target.field}`;
      case "writing-menu":
        return "writing-menu-toggle";
      case "writing-invitation":
        return "writing-invitation-heading";
      case "fact":
      case "add-fact":
      case "attached-fact":
      case "attachment-picker":
        return facts.resolveFocusId(target);
    }
  }

  function applyRenderDirective(directive: RenderDirective) {
    switch (directive.mode) {
      case "render":
        if (directive.leftStage) positions.hold(directive.leftStage);
        render();
        if (directive.focus) positions.focus(resolveFocusId(directive.focus));
        return;
      case "rerender":
        positions.rerender(render);
        return;
      case "switch-stage": {
        if (directive.from !== directive.to) positions.hold(directive.from);
        const held = directive.from === directive.to || directive.focusTab ? undefined : positions.release(directive.to);
        render();
        if (directive.focusTab) appRoot.querySelector<HTMLButtonElement>(`[data-stage="${directive.to}"]`)?.focus();
        else positions.restoreStage(directive.to, held);
        return;
      }
      case "focus":
        document.getElementById(resolveFocusId(directive.target))?.focus();
        return;
    }
  }

  function render() {
    positions.disclosures.capture();
    draft.flush();
    const snapshot = session.snapshot();
    const writingView = writing.view();
    const notice = controller.currentNotice(snapshot.board);
    syncDocumentTitle(snapshot.board);

    appRoot.innerHTML = `
      <div class="app-shell">
        ${renderWorkspaceHeader(snapshot.canUndo, snapshot.canRedo, writingView.label)}
        <main class="desk-main">
          ${renderTopbar(snapshot.board)}
          <div class="draft-controls">${renderDraftControls(draft.snapshot())}</div>
          <div class="stage-bar${writingView.panel === "stage" ? "" : " stage-covered"}">
          ${renderStageNavigation(snapshot.stage)}
          ${snapshot.stage === "construct" && writingView.panel === "stage" ? `<div class="review-entry"><button type="button" id="view-outline" class="view-outline" data-action="open-outline" aria-haspopup="dialog" aria-controls="outline-panel">${renderIcon("outline")}View outline</button></div>` : ""}
          </div>
          ${writingView.panel === "invitation" ? renderWritingInvitation() : renderStage(snapshot.board, snapshot.stage, snapshot.issues)}
          ${renderPrintDocument(snapshot.board, writingView.draft)}
        </main>
        <div class="${noticeClass(notice)}" role="status" aria-label="Notifications" aria-live="polite" aria-atomic="true">${renderNotice(notice)}</div>
      </div>
    `;

    positions.disclosures.restore();
    void preview.sync();
    if (hasStarted(snapshot.board)) preloadDiagramRenderer({ idle: true });
  }

  function renderStage(board: ArgumentBoard, stage: WorkflowStage, issues: ReturnType<ArgumentBoardSession["snapshot"]>["issues"]): string {
    if (stage === "gather") return facts.renderLibrary(board);
    if (stage === "construct") return renderConstructStage(board, issues, facts);
    return renderReviewStage(board, issues, preview.render(board), writing.view().waiting);
  }

  function syncNotice(board: ArgumentBoard) {
    const region = appRoot.querySelector<HTMLElement>(".notice");
    if (!region) return;
    const notice = controller.currentNotice(board);
    const markup = renderNotice(notice);
    region.className = noticeClass(notice);
    // Leave unchanged content alone so a focused Undo button keeps focus.
    if (region.innerHTML !== markup) region.innerHTML = markup;
  }

  function updateDraftControls() {
    const region = appRoot.querySelector(".draft-controls");
    if (!region) return;
    const state = draft.snapshot();
    const checkbox = region.querySelector<HTMLInputElement>('[data-action="autosave"]');
    if (checkbox) checkbox.checked = state.enabled;
    const status = region.querySelector(".save-status");
    if (status) status.textContent = state.status;
    const existing = region.querySelector(".conflict-actions");
    if (state.conflict && !existing) region.insertAdjacentHTML("beforeend", conflictActions);
    else if (!state.conflict && existing) {
      const restoreFocus = existing.contains(document.activeElement);
      existing.remove();
      if (restoreFocus) checkbox?.focus({ preventScroll: true });
    }
  }

  /** Update the regions that summarize the board while an editor inside them keeps focus. */
  function refreshEditingState() {
    const { board, issues } = session.snapshot();
    syncDocumentTitle(board);
    syncNotice(board);
    // The live regions below belong to Construct Argument; elsewhere, searching a large page for them costs every keystroke.
    const construct = appRoot.querySelector("#stage-panel-construct");
    if (!construct) return;
    for (const section of ["context", "planning"] as const) {
      positions.replaceRegion(construct.querySelector(`[data-framing-summary="${section}"]`), renderFramingSummary(board, section));
    }
    for (const outline of construct.querySelectorAll(".construction-outline-content")) {
      positions.replaceRegion(outline, renderCompactOutline(board));
    }
    // The next-step strip sits above the editor; changing it mid-typing would push the field being typed in.
    if (!isTyping()) positions.replaceRegion(construct.querySelector(".starting-guidance"), renderStartingGuidance(board));
    positions.replaceRegion(construct.querySelector(".checklist"), renderChecklistContent(board, issues));
    for (const field of ["question", "answer", "situation", "complication"] as const) {
      const message = appRoot.querySelector<HTMLElement>(`#scqa-${field}-guidance`);
      if (message) {
        message.textContent = narrativeGuidance(board, field);
        message.hidden = !message.textContent;
      }
    }
  }

  async function uploadFile(file: File) {
    await controller.openBoardFile(file.name, await file.text());
  }

  // Bind DOM & window listeners with AbortController cleanup so remounts leak nothing.
  positions.watchWideOutline(signal);

  appRoot.addEventListener(
    "cancel",
    (event) => {
      if (event.target instanceof HTMLDialogElement && event.target.id === "outline-panel") {
        event.preventDefault();
        positions.closeOutline();
      }
    },
    { capture: true, signal },
  );

  // Pointing at or tabbing to Review signals the diagram is next; start fetching and drawing it before the click.
  for (const eventName of ["pointerover", "focusin"]) {
    appRoot.addEventListener(
      eventName,
      (event) => {
        if (!(event.target instanceof Element) || !event.target.closest('[data-stage="preview"], [data-action="review-writing"]')) return;
        preloadDiagramRenderer();
        if (session.snapshot().stage !== "preview") preview.prepare(session.snapshot().board);
      },
      { signal },
    );
  }

  // Record the writing location before moving to utility controls can scroll it away.
  for (const eventName of ["focusin", "input", "keyup", "pointerup"]) {
    appRoot.addEventListener(eventName, (event) => positions.track(event.target), { signal });
  }
  for (const eventName of ["wheel", "touchmove"]) {
    appRoot.addEventListener(
      eventName,
      () => {
        const active = document.activeElement;
        requestAnimationFrame(() => {
          if (active === document.activeElement) positions.track(active);
        });
      },
      { passive: true, signal },
    );
  }

  appRoot.addEventListener(
    "toggle",
    (event) => {
      if (facts.handleEvent(event) === "picker-opened") cancelRender();
      positions.syncDisclosure(event.target);
    },
    { capture: true, signal },
  );

  appRoot.addEventListener(
    "input",
    (event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
      const factOutcome = facts.handleEvent(event);
      if (factOutcome === "handled") return;
      if (target.type === "checkbox" || target.type === "radio" || target.type === "file") return;
      if (factOutcome === "ignored") {
        const change = readFieldChange(target);
        if (change) controller.applyFieldChange(change, target.id, false);
      }
      draft.scheduleSave();
      const snapshot = session.snapshot();
      for (const action of ["undo", "redo"] as const) {
        const button = appRoot.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
        if (button) button.disabled = action === "undo" ? !snapshot.canUndo : !snapshot.canRedo;
      }
      refreshEditingState();
      updateDraftControls();
    },
    { signal },
  );

  appRoot.addEventListener(
    "change",
    (event) => {
      const target = event.target;
      if (target instanceof HTMLInputElement && target.type === "file") {
        positions.closeMenus();
        const file = target.files?.[0];
        target.value = "";
        cancelRender();
        if (file) void uploadFile(file);
        return;
      }
      if (target instanceof HTMLInputElement && target.dataset.action === "autosave") {
        cancelRender();
        controller.setAutosave(target.checked);
        return;
      }
      const factOutcome = facts.handleEvent(event);
      if (factOutcome === "handled") return;
      if (factOutcome === "edited-rerender") {
        cancelRender();
        positions.rerender(render);
        return;
      }
      if (target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && target.type === "radio")) {
        cancelRender();
        session.finishEdit();
        const change = readFieldChange(target);
        if (change) controller.applyFieldChange(change, undefined, true);
      }
    },
    { signal },
  );

  appRoot.addEventListener(
    "focusout",
    (event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) || !target.dataset.action) return;
      if (["autosave", "upload", "mode-change"].includes(target.dataset.action)) return;
      const factOutcome = facts.handleEvent(event);
      if (factOutcome === "handled") return;
      session.finishEdit();
      cancelRender();
      // Let the browser finish Tab or the pointer click before replacing the DOM.
      renderTimer = setTimeout(() => {
        if (
          factOutcome === "fact-blur" ||
          document.activeElement?.matches("input, textarea, select, #view-outline") ||
          positions.isOutlineOpen() ||
          document.activeElement?.closest(".construction-disclosure > summary")
        ) {
          facts.reconcile();
          refreshEditingState();
          draft.flush();
          updateDraftControls();
        } else positions.rerender(render);
      }, 0);
    },
    { signal },
  );

  appRoot.addEventListener(
    "click",
    (event) => {
      positions.closeMenus({ exceptContaining: event.target as Node });
      if (facts.handleEvent(event) === "handled") {
        cancelRender();
        return;
      }
      const target = (event.target as HTMLElement).closest<HTMLElement>("[data-action]");
      if (target?.dataset.action === "open-outline" || target?.dataset.action === "close-outline") {
        cancelRender();
        session.finishEdit();
        if (target.dataset.action === "open-outline") positions.openOutline();
        else positions.closeOutline();
        return;
      }
      if (target?.matches("button")) {
        positions.closeMenuContaining(target, true);
        cancelRender();
        session.finishEdit();
        void controller.dispatchAction(target.dataset.action ?? "", { ...target.dataset });
      }
    },
    { signal },
  );

  appRoot.addEventListener(
    "keydown",
    (event) => {
      const target = event.target as HTMLElement;
      if (event.key === "Tab" && target.closest("#outline-panel[open]")) {
        event.preventDefault();
        appRoot.querySelector<HTMLButtonElement>('#outline-panel [data-action="close-outline"]')?.focus();
        return;
      }
      // The board title is one line of prose that wraps; Enter finishes it instead of breaking it.
      if (event.key === "Enter" && target.id === "board-title") {
        event.preventDefault();
        return;
      }
      if (facts.handleEvent(event) === "handled") return;
      if (event.key === "Escape" && positions.closeMenus({ focusSummary: true })) {
        event.preventDefault();
        return;
      }
      if (target.matches('[role="tab"]') && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        cancelRender();
        const tabs = [...appRoot.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
        const index = tabs.indexOf(target as HTMLButtonElement);
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
        controller.switchStage(tabs[next]!.dataset.stage as WorkflowStage, { focusTab: true });
      } else if (target.matches(".file-button") && ["Enter", " "].includes(event.key)) {
        event.preventDefault();
        target.querySelector<HTMLInputElement>('input[type="file"]')?.click();
      } else if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        ["z", "y"].includes(event.key.toLowerCase()) &&
        !target.matches('input, textarea, [contenteditable="true"]')
      ) {
        event.preventDefault();
        cancelRender();
        void controller.dispatchAction(event.shiftKey || event.key.toLowerCase() === "y" ? "redo" : "undo");
      }
    },
    { signal },
  );

  window.addEventListener(
    "beforeunload",
    (event) => {
      draft.flush();
      if (draft.snapshot().hasUnsavedChanges) {
        event.preventDefault();
        event.returnValue = "";
      }
    },
    { signal },
  );
  window.addEventListener("pagehide", () => draft.flush(), { signal });
  window.addEventListener("storage", (event) => draft.storageChanged(event.key), { signal });

  // Dropping a board file anywhere on the page opens it, like Upload Board.
  let dragDepth = 0;
  const carriesFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;
  const endDrag = () => {
    dragDepth = 0;
    appRoot.classList.remove("file-drop-active");
  };
  window.addEventListener(
    "dragenter",
    (event) => {
      if (!carriesFiles(event)) return;
      dragDepth += 1;
      appRoot.classList.add("file-drop-active");
    },
    { signal },
  );
  window.addEventListener(
    "dragleave",
    (event) => {
      if (!carriesFiles(event)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) endDrag();
    },
    { signal },
  );
  window.addEventListener(
    "dragover",
    (event) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = isModalOpen() ? "none" : "copy";
    },
    { signal },
  );
  window.addEventListener(
    "drop",
    (event) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      endDrag();
      const file = event.dataTransfer?.files[0];
      if (!file || isModalOpen()) return;
      cancelRender();
      session.finishEdit();
      void uploadFile(file);
    },
    { signal },
  );

  // Page-wide shortcuts work wherever focus is, including text fields.
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.defaultPrevented || isModalOpen()) return;
      const target = event.target instanceof HTMLElement ? event.target : document.body;
      const modifier = event.ctrlKey || event.metaKey;
      const typing = target.matches('input, textarea, select, [contenteditable="true"]');
      let command: [string, Record<string, string>?] | undefined;
      if (modifier && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s") command = ["download"];
      else if (event.altKey && !modifier && !event.shiftKey && /^Digit[1-9]$/.test(event.code)) {
        const stage = stageForShortcut(Number(event.code.slice(5)));
        if (stage) command = ["stage", { stage }];
      } else if (event.key === "?" && !modifier && !event.altKey && !typing) command = ["show-shortcuts"];
      if (!command) return;
      event.preventDefault();
      cancelRender();
      session.finishEdit();
      positions.closeMenus();
      void controller.dispatchAction(command[0], command[1]);
    },
    { signal },
  );

  const dispose = () => {
    cancelRender();
    lifecycle.abort();
    preview.dispose();
    if (mounts.get(appRoot) === dispose) mounts.delete(appRoot);
  };
  mounts.set(appRoot, dispose);

  render();
  return { dispose };
}

function readFieldChange(target: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): FieldChange | undefined {
  const action = target.dataset.action;
  const argumentId = target.dataset.argumentId;
  if (action === "title") return { action: "title", value: target.value };
  if (action === "planning-context" && (target.dataset.field === "audience" || target.dataset.field === "intendedOutcome")) {
    return { action: "planning-context", field: target.dataset.field, value: target.value };
  }
  if (action === "scqa" && target instanceof HTMLTextAreaElement) {
    return { action: "scqa", field: target.dataset.field as keyof ArgumentBoard["scqa"], value: target.value };
  }
  if (action === "argument-text" && argumentId && target instanceof HTMLTextAreaElement) {
    return { action: "argument-text", argumentId, value: target.value };
  }
  if (action === "mode-change" && argumentId && target instanceof HTMLInputElement) {
    return { action: "mode-change", argumentId, value: target.value as SupportMode };
  }
  if (action === "reasoning-note" && argumentId) {
    return {
      action: "reasoning-note",
      argumentId,
      field: target.dataset.field as "connection" | "assumptions" | "objection" | "weakensClaim",
      value: target.value,
    };
  }
}

function renderDraftControls(draft: { enabled: boolean; status: string; conflict: boolean }): string {
  return `<label class="autosave-label"><input id="autosave" type="checkbox" data-action="autosave" ${draft.enabled ? "checked" : ""}> Save draft in this browser</label>
    <span class="save-status" role="status">${escapeHtml(draft.status)}</span>
    ${draft.conflict ? conflictActions : ""}`;
}

function renderWorkspaceHeader(canUndo: boolean, canRedo: boolean, label: WritingLabel | undefined): string {
  return `
    <header class="workspace-header" aria-label="Workspace commands">
      <div class="workspace-brand"><svg class="brand-mark" aria-hidden="true" viewBox="4 4 56 56"><path class="brand-strut" d="M32 16 14 47h36z"/><circle class="brand-reason" cx="14" cy="47" r="7"/><circle class="brand-reason" cx="50" cy="47" r="7"/><circle class="brand-claim" cx="32" cy="16" r="9.5"/></svg><span>Argument Maker</span></div>
      <div class="workspace-actions">
        <details class="writing-menu" data-disclosure="writing-menu">
          <summary id="writing-menu-toggle">Export writing</summary>
          <div class="writing-menu-actions" aria-label="Writing formats">
            <button type="button" data-action="copy-outline">Copy</button>
            <button type="button" data-action="download-writing" data-format="markdown">Markdown</button>
            <button type="button" data-action="download-writing" data-format="text">Text</button>
            <button type="button" data-action="print">Print/PDF</button>
            ${label ? `<hr><button type="button" class="draft-label-toggle" data-action="toggle-draft-label" aria-pressed="${label === "draft"}">Label writing exports as Draft</button>` : ""}
          </div>
        </details>
        ${renderCommandButton({ ...commandDeskActions.undo, disabled: !canUndo })}
        ${renderCommandButton({ ...commandDeskActions.redo, disabled: !canRedo })}
        <details class="board-menu" data-disclosure="board-menu">
          <summary id="board-menu-toggle"><span class="desktop-label">Board</span><span class="mobile-label">More</span></summary>
          <div class="board-menu-actions" aria-label="Board file actions">
        ${renderCommandButton(commandDeskActions.download, 'aria-keyshortcuts="Control+S Meta+S"')}
        <label class="icon-button file-button" aria-label="${commandDeskActions.upload.label}" title="${commandDeskActions.upload.label}" data-tooltip="${commandDeskActions.upload.label}" tabindex="0">
          ${renderIcon(commandDeskActions.upload.icon)}<span class="tool-label">Upload Board</span>
          <input type="file" tabindex="-1" accept=".json,.argument.json,application/json" data-action="upload" />
        </label>
        <p>Portable editable file for reopening your board on any device. You can also drop a board file onto the page.</p>
        <hr>
        <button type="button" data-action="load-example">${renderIcon("outline")}Open worked example</button>
        <button type="button" data-action="show-shortcuts" aria-keyshortcuts="Shift+?">${renderIcon("keyboard")}Keyboard shortcuts</button>
        <hr>
        ${renderCommandButton(commandDeskActions.clear)}
          </div>
        </details>
      </div>
    </header>
  `;
}

function renderTopbar(board: ArgumentBoard): string {
  const usedCount = usedFactCount(board);
  return `
    <header class="topbar" aria-label="Argument board status">
      <div class="title-group">
        <textarea id="board-title" class="title-input" aria-label="Board title" rows="1" placeholder="Untitled argument" data-action="title">${escapeHtml(board.title)}</textarea>
      </div>
      <div class="desk-status">
        <div><strong>${board.gatheredFacts.length}</strong><span>${board.gatheredFacts.length === 1 ? "fact" : "facts"} gathered</span></div><div><strong>${usedCount}</strong><span>in your argument</span></div>
      </div>
    </header>
  `;
}

function renderStageNavigation(stage: WorkflowStage): string {
  return `
    <nav class="stage-tabs" role="tablist" aria-label="Argument workflow stages">
      ${workflowStages
        .map(
          ({ id, label }, index) => `
            <button
              type="button"
              role="tab"
              aria-selected="${stage === id}"
              id="stage-tab-${id}"
              tabindex="${stage === id ? 0 : -1}"
              aria-controls="stage-panel-${id}"
              aria-keyshortcuts="Alt+${index + 1}"
              data-action="stage"
              data-stage="${id}"
              class="${stage === id ? "active" : ""}"
            ><span>${label}</span></button>
          `,
        )
        .join("")}
    </nav>
  `;
}

function renderConstructStage(
  board: ArgumentBoard,
  issues: ReturnType<ArgumentBoardSession["snapshot"]>["issues"],
  facts: ReturnType<typeof createGatheredFactEditing>,
): string {
  return `
    <section id="stage-panel-construct" class="workflow-stage" role="tabpanel" aria-labelledby="stage-tab-construct">
      <h2 id="stage-heading-construct" class="stage-title" tabindex="-1">Construct Argument</h2>
      <div class="starting-guidance">${renderStartingGuidance(board)}</div>
      <div class="construction-layout"><div class="construction-editor">
      <aside class="checklist" aria-label="Review checklist">${renderChecklistContent(board, issues)}</aside>
      <section class="scqa-grid" aria-label="Argument frame">
        ${renderTextPanel(board, "question", "What question must this answer?", "Question", facts)}
        ${renderTextPanel(board, "answer", "What is your tentative claim or main answer?", "Answer", facts)}
      </section>
      <details class="construction-disclosure" data-disclosure="context">
        <summary>Context <span data-framing-summary="context">${renderFramingSummary(board, "context")}</span></summary>
      <section class="scqa-grid" aria-label="Context fields">
        ${renderTextPanel(board, "situation", "What is happening?", "Situation", facts)}
        ${renderTextPanel(board, "complication", "What changed or makes this matter?", "Complication", facts)}
      </section>
      </details>
      <details class="construction-disclosure" data-disclosure="planning">
        <summary>Planning <span data-framing-summary="planning">${renderFramingSummary(board, "planning")}</span></summary>
      <section class="scqa-grid" aria-label="Planning context">
        <article class="panel">
          <label for="planning-audience"><span class="panel-label">Audience (optional)</span></label>
          <textarea id="planning-audience" data-action="planning-context" data-field="audience" rows="2" placeholder="Who is this for?" aria-describedby="planning-privacy">${escapeHtml(board.audience ?? "")}</textarea>
        </article>
        <article class="panel">
          <label for="planning-outcome"><span class="panel-label">Intended outcome (optional)</span></label>
          <textarea id="planning-outcome" data-action="planning-context" data-field="intendedOutcome" rows="2" placeholder="What should they understand or do afterward?" aria-describedby="planning-privacy">${escapeHtml(board.intendedOutcome ?? "")}</textarea>
        </article>
      </section>
      <p id="planning-privacy" class="verification-note">Planning context stays in your editable board and is left out of writing exports.</p>
      </details>
      <section class="support-section" aria-label="Supporting argument structure">
        <div class="section-heading">
          <div>
            <h2 id="supporting-arguments" tabindex="-1">Supporting Arguments</h2>
          </div>
          <button type="button" data-action="add-argument">+ Argument</button>
        </div>
        <div class="argument-list">
          ${board.supportingArguments.map((argument, index) => renderArgument(board, argument, index, facts)).join("") || '<p class="empty-arguments">No supporting reasons yet. Add one to explain why someone should accept your Answer.</p>'}
        </div>
      </section>
      </div><aside class="construction-outline" aria-label="Live argument outline"><h3>Argument outline</h3><div class="construction-outline-content">${renderCompactOutline(board)}</div></aside></div>
      <dialog id="outline-panel" class="outline-panel" aria-labelledby="outline-panel-heading">
        <div class="section-heading"><h2 id="outline-panel-heading">Argument outline</h2><button type="button" data-action="close-outline">Close outline</button></div>
        <p class="verification-note">Read-only. Return to writing to make changes.</p>
        <div class="construction-outline-content">${renderCompactOutline(board)}</div>
      </dialog>
    </section>
  `;
}

function renderFramingSummary(board: ArgumentBoard, section: "context" | "planning"): string {
  const fields =
    section === "context"
      ? [
          ["Situation", board.scqa.situation.text],
          ["Complication", board.scqa.complication.text],
        ]
      : [
          ["Audience", board.audience],
          ["Intended outcome", board.intendedOutcome],
        ];
  const populated = fields.filter(([, text]) => text?.trim());
  return populated.length
    ? populated.map(([label, text]) => `<span>${label}: ${escapeHtml(text!.trim().replace(/\s+/g, " "))}</span>`).join("")
    : section === "context"
      ? "Add Situation and Complication when needed"
      : "Optional Audience and Intended outcome";
}

function renderStartingGuidance(board: ArgumentBoard): string {
  return {
    frame: `<p>Start with a question or a tentative claim. You can revise either as you learn.</p><button type="button" data-action="load-example">See a worked example</button>`,
    gather: `<p>Find material that supports or challenges your idea. You can also keep developing your reasoning here.</p><button type="button" data-action="stage" data-stage="gather">Gather supporting material</button>`,
    reason: `<p>Explain how your supporting material leads to your Answer.</p><button type="button" data-action="focus-framing" data-target-id="supporting-arguments">Develop a supporting reason</button>`,
    preview: `<p>Read your argument as a whole and look for gaps in its reasoning.</p><button type="button" data-action="stage" data-stage="preview">Review your argument</button>`,
  }[suggestStartingStep(board)];
}

function renderTextPanel(
  board: ArgumentBoard,
  field: keyof ArgumentBoard["scqa"],
  label: string,
  term: string,
  facts: ReturnType<typeof createGatheredFactEditing>,
): string {
  const slot = board.scqa[field];
  const destinationId = field === "situation" || field === "complication" ? field : undefined;
  const classes = ["panel", field === "answer" ? "answer-panel" : "", destinationId ? "evidence-panel" : ""].filter(Boolean).join(" ");

  return `
    <article class="${classes}">
      <label for="scqa-${field}">
        <span class="panel-label">${label}</span>
        <span class="term">${term}</span>
      </label>
      <textarea id="scqa-${field}" data-action="scqa" data-field="${field}" rows="4" aria-describedby="scqa-${field}-guidance" placeholder="${escapeAttr({ question: "What do you need to find out?", answer: "What do you think the answer might be?", situation: "Describe the context...", complication: "Explain what changed..." }[field])}">${escapeHtml(slot.text)}</textarea>
      <p id="scqa-${field}-guidance" class="narrative-guidance" ${narrativeGuidance(board, field) ? "" : "hidden"}>${narrativeGuidance(board, field)}</p>
      ${destinationId ? facts.renderAttachments(board, destinationId) : ""}
    </article>
  `;
}

function renderArgument(
  board: ArgumentBoard,
  argument: ArgumentBoard["supportingArguments"][number],
  index: number,
  facts: ReturnType<typeof createGatheredFactEditing>,
): string {
  return `
    <article class="argument-card">
      <div class="argument-header">
        <label for="argument-text-${safeDomId(argument.id)}">
          <span class="panel-label">Why should someone believe this?</span>
          <span class="term">Supporting Argument ${index + 1}</span>
          <textarea id="argument-text-${safeDomId(argument.id)}" data-action="argument-text" data-argument-id="${escapeAttr(argument.id)}" rows="2" placeholder="Write a reason...">${escapeHtml(argument.text)}</textarea>
        </label>
        <div class="card-controls" aria-label="Supporting Argument ${index + 1} controls">
          ${renderModeControl(argument.id, argument.mode)}
          ${
            board.supportingArguments.length > 1
              ? `${renderCommandButton({ ...commandDeskActions.moveArgumentUp, disabled: index === 0 }, `data-direction="up" data-argument-id="${escapeAttr(argument.id)}"`)}
          ${renderCommandButton({ ...commandDeskActions.moveArgumentDown, disabled: index === board.supportingArguments.length - 1 }, `data-direction="down" data-argument-id="${escapeAttr(argument.id)}"`)}`
              : ""
          }
          ${renderCommandButton(commandDeskActions.duplicateArgument, `data-argument-id="${escapeAttr(argument.id)}"`)}
          ${renderCommandButton(commandDeskActions.deleteArgument, `data-argument-id="${escapeAttr(argument.id)}"`)}
        </div>
      </div>
      ${facts.renderAttachments(board, argument.id)}
      ${renderReasoningPrompts(argument)}
    </article>
  `;
}

function renderModeControl(argumentId: string, mode: SupportMode): string {
  const safeId = safeDomId(argumentId);
  return `
    <fieldset class="segmented">
      <legend>Support Mode</legend>
      <span class="segmented-options"><label><input id="mode-${safeId}-reasoning" type="radio" name="mode-${safeId}" data-action="mode-change" data-argument-id="${escapeAttr(argumentId)}" value="reasoning" ${mode === "reasoning" ? "checked" : ""} /> Reasoning</label>
      <label><input id="mode-${safeId}-evidence" type="radio" name="mode-${safeId}" data-action="mode-change" data-argument-id="${escapeAttr(argumentId)}" value="evidence-backed" ${mode === "evidence-backed" ? "checked" : ""} /> Evidence-backed</label></span>
    </fieldset>
  `;
}

function downloadFile(file: { contents: string; mimeType: string; name: string }) {
  const blob = new Blob([file.contents], { type: file.mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function syncDocumentTitle(board: ArgumentBoard) {
  const title = board.title.trim();
  document.title = title ? `${title} · Argument Maker` : "Argument Maker";
}

function renderNotice(notice: Notice | undefined): string {
  const undo = notice?.undo
    ? `<button type="button" id="notice-undo" data-action="undo-notice">Undo<span class="sr-only"> ${escapeHtml(notice.undo.label)}</span></button>`
    : "";
  return `<span>${escapeHtml(notice?.message ?? "")}</span>${undo}`;
}

function noticeClass(notice: Notice | undefined): string {
  return notice?.tone === "error" ? "notice notice-error" : "notice";
}

function renderIconButton(options: IconButtonOptions): string {
  const classes = ["icon-button", options.active ? "active" : "", options.danger ? "danger" : ""].filter(Boolean).join(" ");
  return `
    <button
      type="button"
      class="${classes}"
      data-action="${options.action}"
      aria-label="${escapeAttr(options.label)}"
      title="${escapeAttr(options.label)}"
      data-tooltip="${escapeAttr(options.label)}"
      ${options.attrs ?? ""}
      ${options.disabled ? "disabled" : ""}
    >
      ${renderIcon(options.icon)}<span class="tool-label">${escapeHtml(options.label)}</span>
    </button>
  `;
}

function renderIcon(icon: IconName): string {
  const paths: Record<IconName, string> = {
    copy: '<rect x="8" y="8" width="10" height="10" rx="1.5"></rect><path d="M6 14H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v1"></path>',
    download: '<path d="M12 3v10"></path><path d="m8 9 4 4 4-4"></path><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"></path>',
    upload: '<path d="M12 21V11"></path><path d="m8 15 4-4 4 4"></path><path d="M4 7V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2"></path>',
    undo: '<path d="M9 14 4 9l5-5"></path><path d="M4 9h10a6 6 0 0 1 0 12h-2"></path>',
    redo: '<path d="m15 14 5-5-5-5"></path><path d="M20 9H10a6 6 0 0 0 0 12h2"></path>',
    trash:
      '<path d="M3 6h18"></path><path d="M8 6V4h8v2"></path><path d="M19 6l-1 14H6L5 6"></path><path d="M10 11v5"></path><path d="M14 11v5"></path>',
    up: '<path d="m6 15 6-6 6 6"></path>',
    keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"></rect><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"></path>',
    outline: '<path d="M8 6h12M8 12h12M8 18h12"></path><path d="M4 6h.01M4 12h.01M4 18h.01"></path>',
    review: '<path d="M4 5h11M4 10h7M4 15h5"></path><circle cx="16" cy="15" r="3.5"></circle><path d="m18.5 17.5 2.5 2.5"></path>',
    down: '<path d="m6 9 6 6 6-6"></path>',
    eye: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"></path><circle cx="12" cy="12" r="3"></circle>',
    eyeOff:
      '<path d="m3 3 18 18"></path><path d="M10.6 10.6A3 3 0 0 0 13.4 13.4"></path><path d="M9.9 5.2A10.6 10.6 0 0 1 12 5c6.5 0 10 7 10 7a17.9 17.9 0 0 1-3.1 4.1"></path><path d="M6.6 6.6C3.7 8.3 2 12 2 12s3.5 7 10 7a10.5 10.5 0 0 0 4.1-.8"></path>',
  };

  return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths[icon]}</svg>`;
}

function renderCommandButton(control: CommandDeskActionControl, attrs?: string): string {
  return renderIconButton({ ...control, attrs });
}
