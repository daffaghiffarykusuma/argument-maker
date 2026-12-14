import {
  factCompleteness,
  indexFacts,
  indexUsage,
  isGatheredFactComplete,
  readFactAttachments,
  type ArgumentBoard,
  type DataType,
  type FactDestinationId,
  type GatheredFact,
  type SupportMode,
} from "../board/argument-board";
import type { ArgumentBoardSession, WorkflowStage } from "../board/argument-board-session";
import { hasStarted, narrativeGuidance, suggestStartingStep } from "../board/construction-guidance";
import {
  attachmentAvailability,
  attachmentCandidates,
  describeFact,
  destinationNeedsCompleteFact,
  filterFacts,
  incompleteGuidance,
  usedFactCount,
  type FactFilter,
} from "../board/fact-library";
import { createArgumentPreview, preloadDiagramRenderer } from "./argument-preview";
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
import { renderCompactOutline, renderPrintDocument } from "./writing-view";

type Editor = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
type Pos = {
  stage: WorkflowStage;
  id: string;
  index: number;
  x: number;
  y: number;
  scrollTop: number;
  scrollLeft: number;
  sel?: [number | null, number | null, "forward" | "backward" | "none"];
};

const icons = {
  copy: '<rect x="8" y="8" width="10" height="10" rx="1.5"></rect><path d="M6 14H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v1"></path>',
  download: '<path d="M12 3v10"></path><path d="m8 9 4 4 4-4"></path><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"></path>',
  upload: '<path d="M12 21V11"></path><path d="m8 15 4-4 4 4"></path><path d="M4 7V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2"></path>',
  undo: '<path d="M9 14 4 9l5-5"></path><path d="M4 9h10a6 6 0 0 1 0 12h-2"></path>',
  redo: '<path d="m15 14 5-5-5-5"></path><path d="M20 9H10a6 6 0 0 0 0 12h2"></path>',
  trash:
    '<path d="M3 6h18"></path><path d="M8 6V4h8v2"></path><path d="M19 6l-1 14H6L5 6"></path><path d="M10 11v5"></path><path d="M14 11v5"></path>',
  up: '<path d="m6 15 6-6 6 6"></path>',
  down: '<path d="m6 9 6 6 6-6"></path>',
  keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"></rect><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"></path>',
  outline: '<path d="M8 6h12M8 12h12M8 18h12"></path><path d="M4 6h.01M4 12h.01M4 18h.01"></path>',
} as const;
const conflictHtml =
  '<div class="conflict-actions"><button type="button" data-action="load-other-draft">Load other draft</button><button type="button" data-action="keep-this-draft">Keep saving this board</button></div>';
const startPrompts = {
  frame:
    '<p>Start with a question or a tentative claim. You can revise either as you learn.</p><button type="button" data-action="load-example">See a worked example</button>',
  gather:
    '<p>Find material that supports or challenges your idea. You can also keep developing your reasoning here.</p><button type="button" data-action="stage" data-stage="gather">Gather supporting material</button>',
  reason:
    '<p>Explain how your supporting material leads to your Answer.</p><button type="button" data-action="focus-framing" data-target-id="supporting-arguments">Develop a supporting reason</button>',
  preview:
    '<p>Read your argument as a whole and look for gaps in its reasoning.</p><button type="button" data-action="stage" data-stage="preview">Review your argument</button>',
} as const;
const focusableSel = "button, input, textarea, select, summary, [tabindex]";
const menuSel = ".board-menu, .writing-menu";
const wideOutlineMQ = "(min-width: 1201px)";
const editorSuffixes = new Set("type text link citation citation-label source-help sourceTitle sourceDate quotation".split(" "));
const mounts = new WeakMap<HTMLDivElement, () => void>();
const isModalOpen = () => [...document.getElementsByTagName("dialog")].some((d) => d.open);
const isTyping = () => document.activeElement?.matches('textarea, input:not([type="checkbox"], [type="radio"], [type="file"])') ?? false;
const hasSel = (el: Element): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && ["text", "search", "url"].includes(el.type));
const reachable = (s: ParentNode) =>
  [...s.querySelectorAll<HTMLElement>(focusableSel)].filter((c) => !c.closest("details:not([open]) > :not(summary)"));

function openDialog(title: string, body: string, actions: string, focusVal: string, onClose?: (v: string) => void) {
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  const id = `app-dialog-${Math.random().toString(36).slice(2)}`;
  const d = Object.assign(document.createElement("dialog"), {
    className: "app-dialog",
    innerHTML: `<h2 id="${id}-title">${escapeHtml(title)}</h2>${body}<div class="app-dialog-actions">${actions}</div>`,
  });
  d.setAttribute("aria-labelledby", `${id}-title`);
  const settle = (v: string) => {
    if (!d.isConnected) return;
    if (d.open) d.close();
    d.remove();
    if (opener?.isConnected && (!document.activeElement || document.activeElement === document.body)) opener.focus();
    onClose?.(v);
  };
  d.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button");
    if (b) settle(b.value);
  });
  d.addEventListener("close", () => settle("cancel"));
  document.body.append(d);
  d.showModal();
  d.querySelector<HTMLButtonElement>(`button[value="${focusVal}"]`)?.focus();
}

export function mountArgumentBoardApp(appRoot: HTMLDivElement, initialSession?: ArgumentBoardSession) {
  mounts.get(appRoot)?.();
  const lifecycle = new AbortController();
  const on = (el: EventTarget, ev: string, fn: (e: Event) => void, capture?: boolean, passive?: boolean) =>
    el.addEventListener(ev, fn, { signal: lifecycle.signal, capture, passive });
  const qs = <T extends Element = HTMLElement>(s: string, root: ParentNode = appRoot) => root.querySelector<T>(s);
  let renderTimer: ReturnType<typeof setTimeout> | undefined;
  let currentPos: Pos | undefined;
  let pendingTrack: HTMLElement | undefined;
  let trackFrame = 0;
  let dragDepth = 0;
  const held = new Map<WorkflowStage | "outline", Pos>();
  const disclosures = new Map<string, boolean>();
  const written = new WeakMap<Element, string>();
  const search: { query: string; filter: FactFilter } = { query: "", filter: "all" };
  const untouched = new Set<string>();
  const preview = createArgumentPreview(appRoot);

  const cancelRender = () => {
    if (renderTimer) clearTimeout(renderTimer);
    renderTimer = undefined;
  };
  const syncDisclosures = (capture: boolean, scope: ParentNode = appRoot) => {
    for (const d of scope.querySelectorAll<HTMLDetailsElement>("details[data-disclosure]")) {
      const n = d.dataset.disclosure;
      if (n && capture) disclosures.set(n, d.open);
      else if (n && disclosures.has(n)) d.open = disclosures.get(n)!;
    }
  };
  const setDisclosure = (name: string, open: boolean) => {
    disclosures.set(name, open);
    const el = qs<HTMLDetailsElement>(`details[data-disclosure="${CSS.escape(name)}"]`);
    if (el) el.open = open;
  };
  const openFile = (f?: File) => {
    if (f) void f.text().then((txt) => controller.openBoardFile(f.name, txt));
  };

  const controller = createWorkspaceController(
    {
      storage: localStorage,
      confirm: (o) =>
        new Promise<boolean>((res) =>
          openDialog(
            o.title,
            `<p>${escapeHtml(o.message)}</p>`,
            `<button type="button" value="cancel">${escapeHtml(o.cancelLabel ?? "Cancel")}</button><button type="button" value="confirm" class="${o.danger ? "danger" : "primary"}">${escapeHtml(o.confirmLabel)}</button>`,
            o.danger ? "cancel" : "confirm",
            (v) => res(v === "confirm"),
          ),
        ),
      copyText: (t) => navigator.clipboard.writeText(t),
      download: (f) => {
        const url = URL.createObjectURL(new Blob([f.contents], { type: f.mimeType }));
        Object.assign(document.createElement("a"), { href: url, download: f.name }).click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      },
      print: (b, isDraft) => {
        qs(".print-document")!.outerHTML = renderPrintDocument(b, isDraft);
        window.print();
      },
      showShortcuts: (shortcuts) => {
        const combo = (k: string) =>
          k
            .split("+")
            .map((p) => `<kbd>${escapeHtml(p)}</kbd>`)
            .join("+");
        openDialog(
          "Keyboard shortcuts",
          `<dl class="shortcut-list">${shortcuts.map(([k, desc]) => `<dt>${k.split("|").map(combo).join(" <span>or</span> ")}</dt><dd>${escapeHtml(desc)}</dd>`).join("")}</dl>`,
          '<button type="button" value="close" class="primary">Close</button>',
          "close",
        );
      },
      platform: navigator.platform,
      onRender: applyDirective,
      onDraftChange: updateDraftControls,
      onNoticeChange: () => syncNotice(session.snapshot().board),
      onPreviewMode: (m) => preview.setMode(m),
      onPreviewZoom: (d) => preview.zoom(d),
      onFactCreated: (id) => void untouched.add(id),
      onResetUi: (scope, opts) => {
        search.query = "";
        search.filter = "all";
        if (scope === "all") {
          untouched.clear();
          settleTrack();
          currentPos = undefined;
          held.clear();
        }
        if (opts?.collapseReadiness) setDisclosure("readiness", false);
      },
    },
    initialSession,
  );
  const { session, draft, writing } = controller;
  const commit = () => {
    cancelRender();
    session.finishEdit();
  };

  const openEditor = (ed: HTMLDetailsElement) => {
    const kind = ed.dataset.lazy as "library" | "attached" | undefined;
    const factId = ed.closest<HTMLElement>(".fact-card, .attached-fact")?.dataset.factId;
    const fact = factId ? indexFacts(session.snapshot().board.gatheredFacts).factsById.get(factId) : undefined;
    if (!kind || !fact) return;
    delete ed.dataset.lazy;
    ed.insertAdjacentHTML("beforeend", renderEditorFields(kind, fact, ed.dataset.prefix!, factState(fact, untouched.has(fact.id))));
    syncDisclosures(false, ed);
  };
  const reveal = (id: string) => {
    for (const ed of appRoot.querySelectorAll<HTMLDetailsElement>(".fact-editor[data-lazy]")) {
      const p = ed.dataset.prefix!;
      if (id.startsWith(`${p}-`) && editorSuffixes.has(id.slice(p.length + 1))) {
        openEditor(ed);
        return document.getElementById(id);
      }
    }
    return null;
  };
  const capturePos = (t: HTMLElement, stage: WorkflowStage, scope: ParentNode): Pos => ({
    stage,
    id: t.id,
    index: t.id ? -1 : reachable(scope).indexOf(t),
    x: scrollX,
    y: scrollY,
    scrollTop: t.scrollTop,
    scrollLeft: t.scrollLeft,
    sel: hasSel(t) ? [t.selectionStart, t.selectionEnd, t.selectionDirection ?? "none"] : undefined,
  });
  const settleTrack = (stageOverride?: WorkflowStage) => {
    if (trackFrame) cancelAnimationFrame(trackFrame);
    trackFrame = 0;
    const t = pendingTrack;
    pendingTrack = undefined;
    const panel =
      t?.isConnected && !t.closest("#outline-panel, #view-outline") && t.matches(focusableSel) ? t.closest('[role="tabpanel"]') : null;
    if (panel && t) currentPos = capturePos(t, stageOverride ?? session.snapshot().stage, panel);
  };
  const holdPos = (key: WorkflowStage | "outline") => {
    const stage = key === "outline" ? session.snapshot().stage : key;
    settleTrack(stage);
    if (currentPos?.stage === stage) held.set(key, { ...currentPos });
    else held.delete(key);
  };
  const restorePos = (pos: Pos | undefined, fallback: HTMLElement | null, scope: ParentNode | null = qs('[role="tabpanel"]')) => {
    const target =
      (pos ? (pos.id ? (qs(`#${CSS.escape(pos.id)}`) ?? reveal(pos.id)) : scope ? reachable(scope)[pos.index] : undefined) : undefined) ??
      fallback;
    target?.focus({ preventScroll: true });
    if (!pos) return;
    if (target) {
      if (pos.sel && hasSel(target)) target.setSelectionRange(...pos.sel);
      target.scrollTop = pos.scrollTop;
      target.scrollLeft = pos.scrollLeft;
    }
    scrollTo(pos.x, pos.y);
    currentPos = pos;
  };
  const focusId = (id: string) => {
    const t = document.getElementById(id) ?? reveal(id);
    for (let anc = t?.parentElement; anc; anc = anc.parentElement) {
      if (anc instanceof HTMLDetailsElement && !(t?.tagName === "SUMMARY" && t.parentElement === anc)) {
        anc.open = true;
        if (anc.dataset.disclosure) disclosures.set(anc.dataset.disclosure, true);
      }
    }
    t?.focus();
  };
  const rerenderPreservingFocus = () => {
    settleTrack();
    const pos =
      document.activeElement instanceof HTMLElement ? capturePos(document.activeElement, session.snapshot().stage, appRoot) : undefined;
    const { scrollX: x, scrollY: y } = window;
    render();
    if (pos) restorePos(pos, null, appRoot);
    else scrollTo(x, y);
  };
  const closeMenus = (opts: { except?: Node | null; focus?: boolean; containing?: Element } = {}) => {
    let closed = false;
    const list = opts.containing
      ? [opts.containing.closest<HTMLDetailsElement>(menuSel)]
      : [...appRoot.querySelectorAll<HTMLDetailsElement>(menuSel)];
    for (const m of list) {
      if (!m?.open || (opts.except && m.contains(opts.except))) continue;
      m.open = false;
      if (m.dataset.disclosure) disclosures.set(m.dataset.disclosure, false);
      if (opts.focus) qs("summary", m)?.focus();
      closed = true;
    }
    return closed;
  };
  const closeOutline = () => {
    const panel = qs<HTMLDialogElement>("#outline-panel");
    if (!panel?.open) return;
    panel.close();
    const pos = held.get("outline");
    held.delete("outline");
    settleTrack();
    restorePos(pos, qs(matchMedia(wideOutlineMQ).matches ? "#stage-heading-construct" : "#view-outline"));
  };
  const replaceRegion = (region: Element | null, html: string) => {
    if (!region || written.get(region) === html) return;
    syncDisclosures(true, region);
    const active = document.activeElement;
    const fid = active instanceof HTMLElement && region.contains(active) ? active.id : undefined;
    region.innerHTML = html;
    written.set(region, html);
    syncDisclosures(false, region);
    if (fid) document.getElementById(fid)?.focus({ preventScroll: true });
  };
  const resolveFocus = (t: FocusTarget): string => {
    if (t.kind === "attached-fact") {
      if (t.openDestination) setDisclosure(`destination-${t.destinationId}`, true);
      return `attached-${safeDomId(t.destinationId)}_${safeDomId(t.factId)}-text`;
    }
    if (t.kind === "id") return t.id;
    if (t.kind === "stage-heading") return `stage-heading-${t.stage}`;
    if (t.kind === "scqa") return `scqa-${t.field}`;
    if (t.kind === "argument") return `argument-text-${safeDomId(t.argumentId)}`;
    if (t.kind === "fact") return `fact-${safeDomId(t.factId)}-text`;
    if (t.kind === "attachment-picker") return `attachment-picker-${safeDomId(t.destinationId)}`;
    return t.kind === "add-fact" ? "add-fact" : t.kind === "writing-menu" ? "writing-menu-toggle" : "writing-invitation-heading";
  };

  function applyDirective(d: RenderDirective) {
    if (d.mode === "focus") return void document.getElementById(resolveFocus(d.target))?.focus();
    if (d.mode === "rerender") return rerenderPreservingFocus();
    if (d.mode === "render") {
      if (d.leftStage) holdPos(d.leftStage);
      render();
      if (d.focus) focusId(resolveFocus(d.focus));
      return;
    }
    if (d.from !== d.to) holdPos(d.from);
    const pos = d.from === d.to || d.focusTab ? undefined : held.get(d.to);
    if (pos) held.delete(d.to);
    render();
    if (d.focusTab) qs<HTMLButtonElement>(`[data-stage="${d.to}"]`)?.focus();
    else if (pos?.id && document.getElementById(pos.id)) {
      settleTrack();
      restorePos(pos, document.getElementById(`stage-heading-${d.to}`));
    } else if (pos) {
      document.getElementById(`stage-heading-${d.to}`)?.focus({ preventScroll: true });
      scrollTo(pos.x, pos.y);
    } else focusId(`stage-heading-${d.to}`);
  }

  const renderFactBody = (kind: "library" | "attached", f: GatheredFact, prefix: string) => {
    const isUntouched = untouched.has(f.id);
    const st = factState(f, isUntouched);
    const open = disclosures.get(`editor-${prefix}`) ?? isUntouched;
    return {
      st,
      html: `<div class="fact-summary">${renderFactSummary(f)}</div><details class="fact-editor" data-disclosure="editor-${prefix}" ${open ? "open" : `data-lazy="${kind}" data-prefix="${prefix}"`}><summary>Edit fact</summary>${open ? renderEditorFields(kind, f, prefix, st) : ""}</details>`,
    };
  };
  const renderCard = (b: ArgumentBoard, f: GatheredFact) => {
    const { number, usage } = describeFact(b, f);
    const idAttr = escapeAttr(f.id);
    const { st, html } = renderFactBody("library", f, `fact-${safeDomId(f.id)}`);
    return `<article class="fact-card ${st.incomplete ? "incomplete" : ""}" data-fact-id="${idAttr}"><div class="fact-card-heading"><div><span class="term">Gathered Fact ${number}</span><strong class="fact-status" role="status">${st.status}</strong></div><div class="usage-block"><strong>${usage.length ? "Used in" : "Not used yet"}</strong>${usage.map((l) => `<span class="usage-badge">${escapeHtml(l)}</span>`).join("")}</div></div>${html}<div class="text-actions" aria-label="Gathered Fact ${number} controls">${moveBtns(`data-action="move-library-fact" data-fact-id="${idAttr}"`, number - 1, b.gatheredFacts.length)}<button type="button" data-action="another-fact-source" data-fact-id="${idAttr}">Another fact from this source</button>${usage.length > 1 ? '<span class="shared-warning">Edits update every use</span>' : ""}<button type="button" class="danger" data-action="delete-fact" data-fact-id="${idAttr}">Delete fact</button></div></article>`;
  };
  const renderDestFacts = (b: ArgumentBoard, destId: FactDestinationId) => {
    const { attachedFacts: facts, label } = readFactAttachments(b, destId);
    const safeDest = safeDomId(destId);
    const destAttr = escapeAttr(destId);
    const hasResearch = b.gatheredFacts.length > 0;
    const usageMap = indexUsage(b);
    const attached = facts
      .map((f, idx) => {
        const u = usageMap.get(f.id)?.length ?? 0;
        const idAttr = escapeAttr(f.id);
        const { st, html } = renderFactBody("attached", f, `attached-${safeDest}_${safeDomId(f.id)}`);
        return `<article class="attached-fact ${st.incomplete ? "incomplete" : ""}" data-fact-id="${idAttr}"><div class="attached-fact-heading"><strong>Fact ${idx + 1}</strong><span>Used in ${u} place${u === 1 ? "" : "s"}. Changes update all uses</span></div>${html}<div class="text-actions"><button type="button" data-action="open-fact" data-fact-id="${idAttr}">Open in Gathered Facts</button>${moveBtns(`data-action="move-attached-fact" data-destination-id="${destAttr}" data-fact-id="${idAttr}"`, idx, facts.length)}<button type="button" data-action="detach-fact" data-destination-id="${destAttr}" data-fact-id="${idAttr}">Remove from here</button></div></article>`;
      })
      .join("");
    const list = attached || (hasResearch ? '<p class="empty-attachment">No facts attached.</p>' : "");
    return `<details class="destination-facts" data-disclosure="destination-${destAttr}" data-destination-id="${destAttr}" aria-label="Facts supporting ${escapeAttr(label)}"><summary>Supporting Facts ${renderAttachedCount(b, destId, facts.length)}</summary><div class="destination-heading"><div><strong>Supporting Facts</strong><span>${facts.length} attached</span></div><div class="fact-picker"><details class="attachment-picker" data-destination-id="${destAttr}" ${hasResearch ? "" : "hidden"}><summary id="attachment-picker-${safeDest}">Choose Gathered Facts</summary><p>Attach to ${escapeHtml(label)}</p><label>Search facts to attach<input type="search" data-action="attachment-search" placeholder="Finding, source, date, or quotation"></label><div class="attachment-results"></div><button type="button" data-action="close-fact-picker">Close picker</button></details><button type="button" data-action="create-fact-here" data-destination-id="${destAttr}">Create new fact here</button></div></div><div id="attachment-guidance-${safeDest}" class="attachment-guidance" role="status" aria-live="polite">${renderAttachmentGuidance(attachmentAvailability(b, destId))}</div><div class="attached-list">${list}</div></details>`;
  };
  const renderPanel = (b: ArgumentBoard, field: keyof ArgumentBoard["scqa"], label: string, term: string, placeholder: string) => {
    const dest = field === "situation" || field === "complication" ? field : undefined;
    const g = narrativeGuidance(b, field);
    return `<article class="${["panel", field === "answer" ? "answer-panel" : "", dest ? "evidence-panel" : ""].filter(Boolean).join(" ")}"><label for="scqa-${field}"><span class="panel-label">${label}</span><span class="term">${term}</span></label><textarea id="scqa-${field}" data-action="scqa" data-field="${field}" rows="4" aria-describedby="scqa-${field}-guidance" placeholder="${escapeAttr(placeholder)}">${escapeHtml(b.scqa[field].text)}</textarea><p id="scqa-${field}-guidance" class="narrative-guidance" ${g ? "" : "hidden"}>${g}</p>${dest ? renderDestFacts(b, dest) : ""}</article>`;
  };

  function render() {
    syncDisclosures(true);
    draft.flush();
    const { board, stage, canUndo, canRedo, issues } = session.snapshot();
    const wv = writing.view();
    const d = draft.snapshot();
    const notice = controller.currentNotice(board);
    document.title = board.title.trim() ? `${board.title.trim()} · Argument Maker` : "Argument Maker";
    let stageHtml: string;
    if (wv.panel === "invitation") stageHtml = renderWritingInvitation();
    else if (stage === "gather") {
      const filtered = filterFacts(board, search.query, search.filter);
      const filters = Object.entries({ all: "All facts", unused: "Unused facts", incomplete: "Incomplete facts" })
        .map(([v, l]) => `<option value="${v}" ${search.filter === v ? "selected" : ""}>${l}</option>`)
        .join("");
      const body = !board.gatheredFacts.length
        ? '<div class="empty-state"><div class="empty-slip" aria-hidden="true"><p>A finding you can point to.</p><small>Its source: a link, a book passage, an interview</small></div><h3>No facts yet</h3><p>Add a finding and its source, or open a worked example to see how a finished board fits together.</p><button type="button" data-action="load-example">Worked example</button></div>'
        : filtered.length
          ? filtered.map((f) => renderCard(board, f)).join("")
          : '<p class="fact-no-results">No matching facts. Change the search or filter.</p>';
      stageHtml = `<section id="stage-panel-gather" class="workflow-stage" role="tabpanel" aria-labelledby="stage-tab-gather"><h2 id="stage-heading-gather" class="stage-title" tabindex="-1">Gather Facts</h2><div class="stage-intro"><p class="verification-note">Link format checked; source quality and factual accuracy are not verified.</p><button id="add-fact" type="button" data-action="add-fact">+ Add fact</button></div><div class="library-tools"><label>Search facts<input id="fact-search" type="search" data-action="fact-search" value="${escapeAttr(search.query)}" placeholder="Text, source, date, or quotation"></label><label>Show<select id="fact-filter" data-action="fact-filter">${filters}</select></label></div><p id="fact-results" role="status">${filtered.length} of ${board.gatheredFacts.length} facts</p><div class="fact-library">${body}</div></section>`;
    } else if (stage === "construct") {
      const outlineHtml = renderCompactOutline(board);
      const args =
        board.supportingArguments
          .map((a, i) => {
            const sid = safeDomId(a.id);
            const attr = escapeAttr(a.id);
            const move =
              board.supportingArguments.length > 1
                ? `${iconBtn("move-argument", "Move Supporting Argument Up", "up", { disabled: i === 0, attrs: `data-direction="up" data-argument-id="${attr}"` })}${iconBtn("move-argument", "Move Supporting Argument Down", "down", { disabled: i === board.supportingArguments.length - 1, attrs: `data-direction="down" data-argument-id="${attr}"` })}`
                : "";
            return `<article class="argument-card"><div class="argument-header"><label for="argument-text-${sid}"><span class="panel-label">Why should someone believe this?</span><span class="term">Supporting Argument ${i + 1}</span><textarea id="argument-text-${sid}" data-action="argument-text" data-argument-id="${attr}" rows="2" placeholder="Write a reason...">${escapeHtml(a.text)}</textarea></label><div class="card-controls" aria-label="Supporting Argument ${i + 1} controls"><fieldset class="segmented"><legend>Support Mode</legend><span class="segmented-options"><label><input id="mode-${sid}-reasoning" type="radio" name="mode-${sid}" data-action="mode-change" data-argument-id="${attr}" value="reasoning" ${a.mode === "reasoning" ? "checked" : ""} /> Reasoning</label><label><input id="mode-${sid}-evidence" type="radio" name="mode-${sid}" data-action="mode-change" data-argument-id="${attr}" value="evidence-backed" ${a.mode === "evidence-backed" ? "checked" : ""} /> Evidence-backed</label></span></fieldset>${move}${iconBtn("duplicate-argument", "Duplicate Supporting Argument", "copy", { attrs: `data-argument-id="${attr}"` })}${iconBtn("delete-argument", "Delete Supporting Argument", "trash", { danger: true, attrs: `data-argument-id="${attr}"` })}</div></div>${renderDestFacts(board, a.id)}${renderReasoningPrompts(a)}</article>`;
          })
          .join("") ||
        '<p class="empty-arguments">No supporting reasons yet. Add one to explain why someone should accept your Answer.</p>';
      stageHtml = `<section id="stage-panel-construct" class="workflow-stage" role="tabpanel" aria-labelledby="stage-tab-construct"><h2 id="stage-heading-construct" class="stage-title" tabindex="-1">Construct Argument</h2><div class="starting-guidance">${startPrompts[suggestStartingStep(board)]}</div><div class="construction-layout"><div class="construction-editor"><aside class="checklist" aria-label="Review checklist">${renderChecklistContent(board, issues)}</aside><section class="scqa-grid" aria-label="Argument frame">${renderPanel(board, "question", "What question must this answer?", "Question", "What do you need to find out?")}${renderPanel(board, "answer", "What is your tentative claim or main answer?", "Answer", "What do you think the answer might be?")}</section><details class="construction-disclosure" data-disclosure="context"><summary>Context <span data-framing-summary="context">${renderFramingSummary(board, "context")}</span></summary><section class="scqa-grid" aria-label="Context fields">${renderPanel(board, "situation", "What is happening?", "Situation", "Describe the context...")}${renderPanel(board, "complication", "What changed or makes this matter?", "Complication", "Explain what changed...")}</section></details><details class="construction-disclosure" data-disclosure="planning"><summary>Planning <span data-framing-summary="planning">${renderFramingSummary(board, "planning")}</span></summary><section class="scqa-grid" aria-label="Planning context"><article class="panel"><label for="planning-audience"><span class="panel-label">Audience (optional)</span></label><textarea id="planning-audience" data-action="planning-context" data-field="audience" rows="2" placeholder="Who is this for?" aria-describedby="planning-privacy">${escapeHtml(board.audience ?? "")}</textarea></article><article class="panel"><label for="planning-outcome"><span class="panel-label">Intended outcome (optional)</span></label><textarea id="planning-outcome" data-action="planning-context" data-field="intendedOutcome" rows="2" placeholder="What should they understand or do afterward?" aria-describedby="planning-privacy">${escapeHtml(board.intendedOutcome ?? "")}</textarea></article></section><p id="planning-privacy" class="verification-note">Planning context stays in your editable board and is left out of writing exports.</p></details><section class="support-section" aria-label="Supporting argument structure"><div class="section-heading"><div><h2 id="supporting-arguments" tabindex="-1">Supporting Arguments</h2></div><button type="button" data-action="add-argument">+ Argument</button></div><div class="argument-list">${args}</div></section></div><aside class="construction-outline" aria-label="Live argument outline"><h3>Argument outline</h3><div class="construction-outline-content">${outlineHtml}</div></aside></div><dialog id="outline-panel" class="outline-panel" aria-labelledby="outline-panel-heading"><div class="section-heading"><h2 id="outline-panel-heading">Argument outline</h2><button type="button" data-action="close-outline">Close outline</button></div><p class="verification-note">Read-only. Return to writing to make changes.</p><div class="construction-outline-content">${outlineHtml}</div></dialog></section>`;
    } else stageHtml = renderReviewStage(board, issues, preview.render(board), wv.waiting);
    const tabs = workflowStages
      .map(
        ({ id, label }, i) =>
          `<button type="button" role="tab" aria-selected="${stage === id}" id="stage-tab-${id}" tabindex="${stage === id ? 0 : -1}" aria-controls="stage-panel-${id}" aria-keyshortcuts="Alt+${i + 1}" data-action="stage" data-stage="${id}" class="${stage === id ? "active" : ""}"><span>${label}</span></button>`,
      )
      .join("");
    appRoot.innerHTML = `<div class="app-shell"><header class="workspace-header" aria-label="Workspace commands"><div class="workspace-brand"><svg class="brand-mark" aria-hidden="true" viewBox="4 4 56 56"><path class="brand-strut" d="M32 16 14 47h36z"/><circle class="brand-reason" cx="14" cy="47" r="7"/><circle class="brand-reason" cx="50" cy="47" r="7"/><circle class="brand-claim" cx="32" cy="16" r="9.5"/></svg><span>Argument Maker</span></div><div class="workspace-actions"><details class="writing-menu" data-disclosure="writing-menu"><summary id="writing-menu-toggle">Export writing</summary><div class="writing-menu-actions" aria-label="Writing formats"><button type="button" data-action="copy-outline">Copy</button><button type="button" data-action="download-writing" data-format="markdown">Markdown</button><button type="button" data-action="download-writing" data-format="text">Text</button><button type="button" data-action="print">Print/PDF</button>${wv.label ? `<hr><button type="button" class="draft-label-toggle" data-action="toggle-draft-label" aria-pressed="${wv.label === "draft"}">Label writing exports as Draft</button>` : ""}</div></details>${iconBtn("undo", "Undo", "undo", { disabled: !canUndo })}${iconBtn("redo", "Redo", "redo", { disabled: !canRedo })}<details class="board-menu" data-disclosure="board-menu"><summary id="board-menu-toggle"><span class="desktop-label">Board</span><span class="mobile-label">More</span></summary><div class="board-menu-actions" aria-label="Board file actions">${iconBtn("download", "Download editable board", "download", { attrs: 'aria-keyshortcuts="Control+S Meta+S"' })}<label class="icon-button file-button" aria-label="Upload Board" title="Upload Board" data-tooltip="Upload Board" tabindex="0">${icon("upload")}<span class="tool-label">Upload Board</span><input type="file" tabindex="-1" accept=".json,.argument.json,application/json" data-action="upload" /></label><p>Portable editable file for reopening your board on any device. You can also drop a board file onto the page.</p><hr><button type="button" data-action="load-example">${icon("outline")}Open worked example</button><button type="button" data-action="show-shortcuts" aria-keyshortcuts="Shift+?">${icon("keyboard")}Keyboard shortcuts</button><hr>${iconBtn("clear", "Clear Board", "trash", { danger: true })}</div></details></div></header><main class="desk-main"><header class="topbar" aria-label="Argument board status"><div class="title-group"><textarea id="board-title" class="title-input" aria-label="Board title" rows="1" placeholder="Untitled argument" data-action="title">${escapeHtml(board.title)}</textarea></div><div class="desk-status"><div><strong>${board.gatheredFacts.length}</strong><span>${board.gatheredFacts.length === 1 ? "fact" : "facts"} gathered</span></div><div><strong>${usedFactCount(board)}</strong><span>in your argument</span></div></div></header><div class="draft-controls"><label class="autosave-label"><input id="autosave" type="checkbox" data-action="autosave" ${d.enabled ? "checked" : ""}> Save draft in this browser</label><span class="save-status" role="status">${escapeHtml(d.status)}</span>${d.conflict ? conflictHtml : ""}</div><div class="stage-bar${wv.panel === "stage" ? "" : " stage-covered"}"><nav class="stage-tabs" role="tablist" aria-label="Argument workflow stages">${tabs}</nav>${stage === "construct" && wv.panel === "stage" ? `<div class="review-entry"><button type="button" id="view-outline" class="view-outline" data-action="open-outline" aria-haspopup="dialog" aria-controls="outline-panel">${icon("outline")}View outline</button></div>` : ""}</div>${stageHtml}${renderPrintDocument(board, wv.draft)}</main><div class="${notice?.tone === "error" ? "notice notice-error" : "notice"}" role="status" aria-label="Notifications" aria-live="polite" aria-atomic="true">${renderNotice(notice)}</div></div>`;
    syncDisclosures(false);
    void preview.sync();
    if (hasStarted(board)) preloadDiagramRenderer({ idle: true });
  }

  function syncNotice(board: ArgumentBoard) {
    const el = qs(".notice");
    if (!el) return;
    const notice = controller.currentNotice(board);
    const html = renderNotice(notice);
    el.className = notice?.tone === "error" ? "notice notice-error" : "notice";
    if (el.innerHTML !== html) el.innerHTML = html;
  }
  function updateDraftControls() {
    const region = qs(".draft-controls");
    if (!region) return;
    const st = draft.snapshot();
    const cb = qs<HTMLInputElement>('[data-action="autosave"]', region);
    if (cb) cb.checked = st.enabled;
    const label = qs(".save-status", region);
    if (label) label.textContent = st.status;
    const existing = qs(".conflict-actions", region);
    if (st.conflict && !existing) region.insertAdjacentHTML("beforeend", conflictHtml);
    else if (!st.conflict && existing) {
      const refocus = existing.contains(document.activeElement);
      existing.remove();
      if (refocus) cb?.focus({ preventScroll: true });
    }
  }
  function refreshEditingState() {
    const { board, issues } = session.snapshot();
    document.title = board.title.trim() ? `${board.title.trim()} · Argument Maker` : "Argument Maker";
    syncNotice(board);
    const construct = qs("#stage-panel-construct");
    if (!construct) return;
    for (const s of ["context", "planning"] as const)
      replaceRegion(qs(`[data-framing-summary="${s}"]`, construct), renderFramingSummary(board, s));
    const outlineHtml = renderCompactOutline(board);
    replaceRegion(qs(".construction-outline .construction-outline-content", construct), outlineHtml);
    if (qs("#outline-panel[open]")) replaceRegion(qs("#outline-panel .construction-outline-content", construct), outlineHtml);
    if (!isTyping()) replaceRegion(qs(".starting-guidance", construct), startPrompts[suggestStartingStep(board)]);
    replaceRegion(qs(".checklist", construct), renderChecklistContent(board, issues));
    for (const f of ["question", "answer", "situation", "complication"] as const) {
      const msg = qs(`#scqa-${f}-guidance`);
      if (!msg) continue;
      const text = narrativeGuidance(board, f);
      if (msg.textContent !== text) msg.textContent = text;
      msg.hidden = !text;
    }
  }
  function reconcileLibrary(board: ArgumentBoard, preserveEditor = true) {
    const library = qs(".fact-library");
    if (!library) return;
    const facts = filterFacts(board, search.query, search.filter);
    if (board.gatheredFacts.length) {
      const cards = new Map([...library.querySelectorAll<HTMLElement>(".fact-card")].map((c) => [c.dataset.factId!, c]));
      const active = preserveEditor ? document.activeElement?.closest<HTMLElement>(".fact-card") : null;
      const keep = new Set(facts.map((f) => f.id));
      if (active?.dataset.factId) keep.add(active.dataset.factId);
      for (const [id, card] of cards) {
        if (!keep.has(id)) {
          syncDisclosures(true, card);
          card.remove();
        }
      }
      let prev: HTMLElement | undefined;
      for (const fact of board.gatheredFacts) {
        if (!keep.has(fact.id)) continue;
        let card = cards.get(fact.id);
        if (!card) {
          if (prev) prev.insertAdjacentHTML("afterend", renderCard(board, fact));
          else library.insertAdjacentHTML("afterbegin", renderCard(board, fact));
          card = (prev ? prev.nextElementSibling : library.firstElementChild) as HTMLElement;
          syncDisclosures(false, card);
        }
        prev = card;
      }
      qs(".fact-no-results", library)?.remove();
      if (!qs(".fact-card", library)) library.innerHTML = '<p class="fact-no-results">No matching facts. Change the search or filter.</p>';
    }
    const status = qs("#fact-results");
    if (status) status.textContent = `${facts.length} of ${board.gatheredFacts.length} facts`;
  }
  function refreshFact(fact: GatheredFact, sourceCard?: HTMLElement | null, completenessChanged = true) {
    const state = factState(fact, untouched.has(fact.id));
    const fbHtml = renderFactFeedback(state);
    const sumHtml = renderFactSummary(fact);
    const { board, stage } = session.snapshot();
    const isGather = stage === "gather";
    const containers =
      isGather && sourceCard?.dataset.factId === fact.id
        ? [sourceCard]
        : [...appRoot.querySelectorAll<HTMLElement>(".fact-card, .attached-fact")].filter((el) => el.dataset.factId === fact.id);
    for (const c of containers) {
      c.classList.toggle("incomplete", state.incomplete);
      const st = qs(".fact-status", c);
      if (st && st.textContent !== state.status) st.textContent = state.status;
      const sum = qs(".fact-summary", c);
      if (sum) sum.innerHTML = sumHtml;
      const fb = qs(".fact-feedback", c);
      if (fb && fb.innerHTML !== fbHtml) fb.innerHTML = fbHtml;
      if (containers.length > 1) {
        for (const ed of c.querySelectorAll<Editor>("input[data-fact-id], textarea[data-fact-id], select[data-fact-id]")) {
          const field = ed === document.activeElement ? undefined : factField(ed);
          if (field && ed.value !== (fact[field] ?? "")) ed.value = fact[field] ?? "";
        }
      }
    }
    if (isGather) return;
    if (completenessChanged) {
      for (const cnt of appRoot.querySelectorAll<HTMLElement>(".destination-facts > summary > .attached-count")) {
        const html = renderAttachedCount(board, cnt.closest<HTMLElement>(".destination-facts")!.dataset.destinationId!);
        if (cnt.outerHTML !== html) cnt.outerHTML = html;
      }
    }
    for (const picker of appRoot.querySelectorAll<HTMLDetailsElement>(".attachment-picker")) {
      if (picker.open) refreshPicker(board, picker);
      if (completenessChanged) {
        const g = qs(".attachment-guidance", picker.closest(".destination-facts")!);
        const html = renderAttachmentGuidance(attachmentAvailability(board, picker.dataset.destinationId!));
        if (g && g.innerHTML !== html) g.innerHTML = html;
      }
    }
  }
  const refreshPicker = (b: ArgumentBoard, p: HTMLElement) => {
    qs(".attachment-results", p)!.innerHTML = renderAttachmentResults(
      b,
      p.dataset.destinationId!,
      qs<HTMLInputElement>("input", p)?.value ?? "",
    );
  };
  const editFact = (t: Editor) => {
    const field = factField(t);
    const factId = t.dataset.factId;
    if (!field || !factId) return false;
    const wasUntouched = untouched.delete(factId);
    const prev = indexFacts(session.snapshot().board.gatheredFacts).factsById.get(factId);
    const board = session.dispatch(
      { type: "update-gathered-fact", factId, changes: { [field]: t.value } },
      t instanceof HTMLSelectElement ? undefined : t.id,
    );
    const fact = indexFacts(board.gatheredFacts).factsById.get(factId);
    if (fact)
      refreshFact(
        fact,
        t.closest<HTMLElement>(".fact-card, .attached-fact"),
        wasUntouched || (prev ? isGatheredFactComplete(prev) : false) !== isGatheredFactComplete(fact),
      );
    if (search.query || search.filter !== "all") reconcileLibrary(board);
    return true;
  };
  const handleFilter = (t: Editor) => {
    if (t.dataset.action === "attachment-search") {
      refreshPicker(session.snapshot().board, t.closest<HTMLElement>(".attachment-picker")!);
      return true;
    }
    if (t.dataset.action === "fact-search" && t instanceof HTMLInputElement) search.query = t.value;
    else if (t.dataset.action === "fact-filter" && t instanceof HTMLSelectElement) search.filter = t.value as FactFilter;
    else return false;
    reconcileLibrary(session.snapshot().board, false);
    return true;
  };

  const wideMQ = matchMedia(wideOutlineMQ);
  const track = (target: EventTarget | null) => {
    if (!(target instanceof HTMLElement)) return;
    if (pendingTrack && pendingTrack !== target) settleTrack();
    pendingTrack = target;
    trackFrame ||= requestAnimationFrame(() => settleTrack());
  };
  on(wideMQ, "change", () => wideMQ.matches && closeOutline());
  on(
    appRoot,
    "cancel",
    (e) => {
      if (e.target instanceof HTMLDialogElement && e.target.id === "outline-panel") {
        e.preventDefault();
        closeOutline();
      }
    },
    true,
  );
  for (const ev of ["pointerover", "focusin"]) {
    on(appRoot, ev, (e) => {
      if (!(e.target instanceof Element) || !e.target.closest('[data-stage="preview"], [data-action="review-writing"]')) return;
      preloadDiagramRenderer();
      if (session.snapshot().stage !== "preview") preview.prepare(session.snapshot().board);
    });
  }
  for (const ev of ["focusin", "input", "keyup", "pointerup"]) on(appRoot, ev, (e) => track(e.target));
  for (const ev of ["wheel", "touchmove"]) on(appRoot, ev, () => requestAnimationFrame(() => track(document.activeElement)), false, true);
  const onToggle = (e: Event) => {
    const t = e.target;
    if (!(t instanceof HTMLDetailsElement)) return;
    if (t.open && t.matches(".fact-editor") && t.dataset.lazy) openEditor(t);
    else if (t.open && t.matches(".attachment-picker")) {
      refreshPicker(session.snapshot().board, t);
      qs<HTMLInputElement>("input", t)?.focus();
      cancelRender();
    }
    if (t.dataset.disclosure) disclosures.set(t.dataset.disclosure, t.open);
  };
  on(appRoot, "toggle", onToggle, true);
  on(appRoot, "input", (e) => {
    const t = e.target;
    if (
      !(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) ||
      handleFilter(t) ||
      ["checkbox", "radio", "file"].includes(t.type)
    )
      return;
    if (!editFact(t)) {
      const change = readFieldChange(t);
      if (change) controller.applyFieldChange(change, t.id, false);
    }
    draft.scheduleSave();
    const { canUndo, canRedo } = session.snapshot();
    for (const [act, disabled] of [
      ["undo", !canUndo],
      ["redo", !canRedo],
    ] as const) {
      const btn = qs<HTMLButtonElement>(`[data-action="${act}"]`);
      if (btn) btn.disabled = disabled;
    }
    refreshEditingState();
    updateDraftControls();
  });
  on(appRoot, "change", (e) => {
    const t = e.target;
    if (t instanceof HTMLInputElement && t.type === "file") {
      closeMenus();
      const file = t.files?.[0];
      t.value = "";
      cancelRender();
      openFile(file);
    } else if (t instanceof HTMLInputElement && t.dataset.action === "autosave") {
      cancelRender();
      controller.setAutosave(t.checked);
    } else if (t instanceof HTMLSelectElement && handleFilter(t)) return;
    else if (t instanceof HTMLSelectElement && factField(t) && t.dataset.factId) {
      commit();
      editFact(t);
      rerenderPreservingFocus();
    } else if (t instanceof HTMLSelectElement || (t instanceof HTMLInputElement && t.type === "radio")) {
      commit();
      const change = readFieldChange(t);
      if (change) controller.applyFieldChange(change, undefined, true);
    }
  });
  on(appRoot, "focusout", (e) => {
    const t = e.target;
    if (
      !(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) ||
      !t.dataset.action ||
      ["autosave", "upload", "mode-change", "attachment-search", "fact-search"].includes(t.dataset.action)
    )
      return;
    const isFactBlur = Boolean(t.dataset.factId && factField(t));
    if (isFactBlur && untouched.delete(t.dataset.factId!)) {
      const f = indexFacts(session.snapshot().board.gatheredFacts).factsById.get(t.dataset.factId!);
      if (f) refreshFact(f, t.closest<HTMLElement>(".fact-card, .attached-fact"), true);
    }
    commit();
    renderTimer = setTimeout(() => {
      if (
        isFactBlur ||
        document.activeElement?.matches("input, textarea, select, #view-outline") ||
        qs("#outline-panel[open]") ||
        document.activeElement?.closest(".construction-disclosure > summary")
      ) {
        if (search.query || search.filter !== "all") reconcileLibrary(session.snapshot().board);
        refreshEditingState();
        draft.flush();
        updateDraftControls();
      } else rerenderPreservingFocus();
    }, 0);
  });
  on(appRoot, "click", (e) => {
    const target = e.target as Element;
    closeMenus({ except: target });
    const ed = target.closest("summary")?.parentElement;
    if (ed instanceof HTMLDetailsElement && ed.matches(".fact-editor") && !ed.open && ed.dataset.lazy) openEditor(ed);
    const btn = target.closest<HTMLElement>("[data-action]");
    const action = btn?.dataset.action;
    if (action === "close-fact-picker" || action === "clear-attachment-search" || action === "show-attached-fact") {
      cancelRender();
      const picker = btn!.closest<HTMLDetailsElement>(".attachment-picker")!;
      if (action === "clear-attachment-search") {
        const input = qs<HTMLInputElement>("input", picker)!;
        input.value = "";
        handleFilter(input);
        input.focus();
      } else {
        picker.open = false;
        (action === "show-attached-fact"
          ? qs(`.attached-fact[data-fact-id="${CSS.escape(btn!.dataset.factId!)}"] summary`, picker.closest(".destination-facts")!)
          : qs("summary", picker)
        )?.focus();
      }
    } else if (action === "open-outline" || action === "close-outline") {
      commit();
      if (action === "close-outline") return closeOutline();
      const panel = qs<HTMLDialogElement>("#outline-panel");
      if (panel && !panel.open) {
        const slot = qs(".construction-outline-content", panel);
        if (slot) slot.innerHTML = renderCompactOutline(session.snapshot().board);
        holdPos("outline");
        panel.showModal();
        qs<HTMLButtonElement>("button", panel)?.focus({ preventScroll: true });
      }
    } else if (btn?.matches("button")) {
      closeMenus({ containing: btn, focus: true });
      commit();
      void controller.dispatchAction(action ?? "", { ...btn.dataset });
    }
  });
  on(window, "keydown", (ev) => {
    const e = ev as KeyboardEvent;
    const t = e.target instanceof HTMLElement ? e.target : document.body;
    if (appRoot.contains(t)) {
      if (e.key === "Tab" && t.closest("#outline-panel[open]")) {
        e.preventDefault();
        return void qs<HTMLButtonElement>('#outline-panel [data-action="close-outline"]')?.focus();
      }
      if (e.key === "Enter" && t.id === "board-title") return e.preventDefault();
      const picker = t.closest<HTMLDetailsElement>(".attachment-picker");
      if (e.key === "Escape" && picker?.open) {
        e.preventDefault();
        picker.open = false;
        return void qs("summary", picker)?.focus();
      }
      if (e.key === "Escape" && closeMenus({ focus: true })) return e.preventDefault();
      if (t.matches('[role="tab"]') && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
        e.preventDefault();
        cancelRender();
        const tabs = [...appRoot.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
        const next =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? tabs.length - 1
              : (tabs.indexOf(t as HTMLButtonElement) + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
        return controller.switchStage(tabs[next]!.dataset.stage as WorkflowStage, { focusTab: true });
      }
      if (t.matches(".file-button") && ["Enter", " "].includes(e.key)) {
        e.preventDefault();
        return void qs<HTMLInputElement>('input[type="file"]', t)?.click();
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        ["z", "y"].includes(e.key.toLowerCase()) &&
        !t.matches('input, textarea, [contenteditable="true"]')
      ) {
        e.preventDefault();
        cancelRender();
        return void controller.dispatchAction(e.shiftKey || e.key.toLowerCase() === "y" ? "redo" : "undo");
      }
    }
    if (e.defaultPrevented || isModalOpen()) return;
    const mod = e.ctrlKey || e.metaKey;
    const stage = e.altKey && !mod && !e.shiftKey && /^Digit[1-9]$/.test(e.code) ? stageForShortcut(Number(e.code.slice(5))) : undefined;
    const cmd: [string, Record<string, string>?] | undefined =
      mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "s"
        ? ["download"]
        : stage
          ? ["stage", { stage }]
          : e.key === "?" && !mod && !e.altKey && !t.matches('input, textarea, select, [contenteditable="true"]')
            ? ["show-shortcuts"]
            : undefined;
    if (!cmd) return;
    e.preventDefault();
    commit();
    closeMenus();
    void controller.dispatchAction(cmd[0], cmd[1]);
  });
  on(window, "beforeunload", (ev) => {
    draft.flush();
    if (draft.snapshot().hasUnsavedChanges) {
      ev.preventDefault();
      (ev as BeforeUnloadEvent).returnValue = "";
    }
  });
  on(window, "pagehide", () => draft.flush());
  on(window, "storage", (e) => draft.storageChanged((e as StorageEvent).key));
  for (const ev of ["dragenter", "dragleave", "dragover", "drop"]) {
    on(window, ev, (raw) => {
      const e = raw as DragEvent;
      if (!e.dataTransfer?.types.includes("Files")) return;
      if (ev === "dragenter") dragDepth += 1;
      else if (ev === "dragleave") dragDepth = Math.max(0, dragDepth - 1);
      else {
        e.preventDefault();
        if (ev === "dragover") {
          e.dataTransfer.dropEffect = isModalOpen() ? "none" : "copy";
          return;
        }
        dragDepth = 0;
        if (!isModalOpen()) {
          commit();
          openFile(e.dataTransfer.files[0]);
        }
      }
      appRoot.classList.toggle("file-drop-active", dragDepth > 0);
    });
  }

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

function factField(ed: Editor) {
  const { action, field } = ed.dataset;
  if (action === "fact-text") return "text";
  if (action === "fact-link") return "evidenceLink";
  if (action === "fact-citation") return "descriptiveCitation";
  if (action === "fact-data-type") return "dataType";
  if (action === "source-detail" && (field === "sourceTitle" || field === "sourceDate" || field === "quotation")) return field;
}
function readFieldChange(t: Editor): FieldChange | undefined {
  const { action, argumentId, field } = t.dataset;
  if (action === "title") return { action: "title", value: t.value };
  if (action === "planning-context" && (field === "audience" || field === "intendedOutcome")) return { action, field, value: t.value };
  if (action === "scqa" && t instanceof HTMLTextAreaElement) return { action, field: field as keyof ArgumentBoard["scqa"], value: t.value };
  if (action === "argument-text" && argumentId && t instanceof HTMLTextAreaElement) return { action, argumentId, value: t.value };
  if (action === "mode-change" && argumentId && t instanceof HTMLInputElement) return { action, argumentId, value: t.value as SupportMode };
  if (action === "reasoning-note" && argumentId)
    return { action, argumentId, field: field as "connection" | "assumptions" | "objection" | "weakensClaim", value: t.value };
}

const icon = (name: keyof typeof icons) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`;
const iconBtn = (
  action: string,
  label: string,
  name: keyof typeof icons,
  o: { attrs?: string; danger?: boolean; disabled?: boolean } = {},
) =>
  `<button type="button" class="icon-button${o.danger ? " danger" : ""}" data-action="${action}" aria-label="${escapeAttr(label)}" title="${escapeAttr(label)}" data-tooltip="${escapeAttr(label)}" ${o.attrs ?? ""} ${o.disabled ? "disabled" : ""}>${icon(name)}<span class="tool-label">${escapeHtml(label)}</span></button>`;
const moveBtns = (attrs: string, i: number, n: number) =>
  n < 2
    ? ""
    : `<button type="button" ${attrs} data-direction="up" ${i === 0 ? "disabled" : ""}>Move up</button><button type="button" ${attrs} data-direction="down" ${i === n - 1 ? "disabled" : ""}>Move down</button>`;
const renderNotice = (n: Notice | undefined) =>
  `<span>${escapeHtml(n?.message ?? "")}</span>${n?.undo ? `<button type="button" id="notice-undo" data-action="undo-notice">Undo<span class="sr-only"> ${escapeHtml(n.undo.label)}</span></button>` : ""}`;
const factState = (fact: GatheredFact, isUntouched: boolean) => {
  const r = factCompleteness(fact);
  return {
    untouched: isUntouched,
    incomplete: r.length > 0 && !isUntouched,
    status: isUntouched ? "Draft" : r.length ? "Incomplete" : "Complete",
    guidance: isUntouched ? [] : r.map(incompleteGuidance),
  };
};
const renderFactFeedback = (s: ReturnType<typeof factState>) =>
  s.untouched
    ? '<p class="fact-writing-prompt">Write a finding and identify its source when you are ready.</p>'
    : s.guidance.length
      ? `<ul class="field-guidance">${s.guidance.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ul>`
      : "";
const renderFactSummary = (f: GatheredFact) => {
  const src = [f.sourceTitle, f.descriptiveCitation, f.evidenceLink].filter((v) => v?.trim()).join(" · ");
  return `<p class="fact-finding${!f.text.trim() && !src ? " is-empty" : ""}">${escapeHtml(f.text.trim() || "No finding yet")}</p><p class="fact-source"><strong>Source reference</strong> ${escapeHtml(src || "No source yet")}</p>`;
};
const renderEditorFields = (kind: "library" | "attached", f: GatheredFact, prefix: string, state: ReturnType<typeof factState>) => {
  const lib = kind === "library";
  const idAttr = escapeAttr(f.id);
  const opts = (["", "fact", "observation", "example", "estimate"] as DataType[])
    .map(
      (v) => `<option value="${v}" ${f.dataType === v ? "selected" : ""}>${v ? v[0]!.toUpperCase() + v.slice(1) : "Unspecified"}</option>`,
    )
    .join("");
  const details = Object.entries({ sourceTitle: "Source title", sourceDate: "Source date", quotation: "Quotation" })
    .map(([k, l]) =>
      k === "quotation"
        ? `<label for="${prefix}-${k}">${l}<textarea id="${prefix}-${k}" data-action="source-detail" data-field="${k}" data-fact-id="${idAttr}" rows="2">${escapeHtml(f.quotation ?? "")}</textarea></label>`
        : `<label for="${prefix}-${k}">${l}<input id="${prefix}-${k}" type="text" data-action="source-detail" data-field="${k}" data-fact-id="${idAttr}" value="${escapeAttr(f[k as "sourceTitle" | "sourceDate"] ?? "")}" ${k === "sourceDate" ? 'placeholder="Publication date, if known"' : ""}></label>`,
    )
    .join("");
  return `<div class="${lib ? "fact-fields" : "attached-fields"}"><label for="${prefix}-type"><span>Data Type <small>(optional)</small></span><select id="${prefix}-type" data-action="fact-data-type" data-fact-id="${idAttr}">${opts}</select></label><label for="${prefix}-text"><span>Fact text</span><textarea id="${prefix}-text" data-action="fact-text" data-fact-id="${idAttr}" ${lib ? 'rows="3" placeholder="Write one fact, observation, example, or estimate..."' : 'rows="2"'}>${escapeHtml(f.text)}</textarea></label><label for="${prefix}-link"><span>Evidence Link</span><input id="${prefix}-link" data-action="fact-link" data-fact-id="${idAttr}" type="url" value="${escapeAttr(f.evidenceLink)}" ${lib ? 'placeholder="https://example.com/source" ' : ""}/></label><label class="citation-field" for="${prefix}-citation"><span id="${prefix}-citation-label">Descriptive citation</span><textarea id="${prefix}-citation" data-action="fact-citation" data-fact-id="${idAttr}" rows="2" aria-labelledby="${prefix}-citation-label" aria-describedby="${prefix}-source-help" placeholder="Book and passage, interview notes, or observation record">${escapeHtml(f.descriptiveCitation ?? "")}</textarea><small id="${prefix}-source-help">Provide an Evidence Link, a descriptive citation, or both.</small></label></div><details class="source-details" data-disclosure="source-${idAttr}"><summary>Source details</summary><div class="source-fields">${details}</div></details><div class="fact-feedback" aria-live="polite">${renderFactFeedback(state)}</div>`;
};
const renderAttachmentGuidance = (s: ReturnType<typeof attachmentAvailability>) =>
  `<p>${s.message}</p>${s.unfinished ? `<button type="button" data-action="open-fact" data-fact-id="${escapeAttr(s.unfinished.id)}">Complete a gathered fact</button>` : ""}`;
const renderAttachedCount = (b: ArgumentBoard, destId: FactDestinationId, count = readFactAttachments(b, destId).attachedFacts.length) =>
  destinationNeedsCompleteFact(b, destId)
    ? `<span class="attached-count needs-fact">${count ? `${count} attached, none complete` : "Needs a complete fact"}</span>`
    : `<span class="attached-count${count ? "" : " is-empty"}">${count} attached</span>`;
const renderAttachmentResults = (b: ArgumentBoard, destId: FactDestinationId, query: string) => {
  if (!b.gatheredFacts.length) return '<p role="status">No facts gathered yet. Create a fact here to start gathering evidence.</p>';
  const cands = attachmentCandidates(b, destId, query);
  if (!cands.length)
    return '<p role="status">No matching facts. Try another finding or source.</p><button type="button" data-action="clear-attachment-search">Clear search</button>';
  const destAttr = escapeAttr(destId);
  const labels = { attached: "Already attached here", incomplete: "Incomplete", available: "Available to attach" };
  const btnFor = (status: "attached" | "incomplete" | "available", idAttr: string) =>
    status === "attached"
      ? `<button type="button" data-action="show-attached-fact" data-fact-id="${idAttr}">View attached fact</button>`
      : status === "incomplete"
        ? `<button type="button" data-action="open-fact" data-fact-id="${idAttr}">Complete this fact</button>`
        : `<button type="button" data-action="attach-fact" data-fact-id="${idAttr}" data-destination-id="${destAttr}">Attach fact</button>`;
  return `<p role="status">${cands.length} matching fact${cands.length === 1 ? "" : "s"}</p>${cands.map(({ fact, number, usage, status, guidance }) => `<article class="attachment-result" aria-label="Gathered Fact ${number}">${renderFactSummary(fact)}<p class="pick-meta"><span class="pick-status pick-${status}">${labels[status]}</span> ${escapeHtml(usage.length ? `Used in ${usage.join(", ")}` : "Unused")}</p>${guidance.length ? `<p>${guidance.map(escapeHtml).join(" ")}</p>` : ""}${btnFor(status, escapeAttr(fact.id))}</article>`).join("")}`;
};
const renderFramingSummary = (b: ArgumentBoard, section: "context" | "planning") => {
  const pairs: Array<[string, string | undefined]> =
    section === "context"
      ? [
          ["Situation", b.scqa.situation.text],
          ["Complication", b.scqa.complication.text],
        ]
      : [
          ["Audience", b.audience],
          ["Intended outcome", b.intendedOutcome],
        ];
  const pop = pairs.filter(([, t]) => t?.trim());
  if (!pop.length) return section === "context" ? "Add Situation and Complication when needed" : "Optional Audience and Intended outcome";
  return pop.map(([l, t]) => `<span>${l}: ${escapeHtml(t!.trim().replace(/\s+/g, " "))}</span>`).join("");
};
