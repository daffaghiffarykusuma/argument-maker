import type { ArgumentBoard } from "../board/argument-board";
import { hasOutlineContent } from "../board/construction-guidance";
import { usedFactCount } from "../board/fact-library";
import { projectArgumentPreview, type ArgumentPreviewFact } from "../board/argument-preview-projection";
import { escapeAttr, escapeHtml } from "./html";
import { renderWritingDocument } from "./writing-view";

type PreviewMode = "diagram" | "outline";
type DiagramRenderer = (id: string, source: string) => Promise<string>;
let nextDiagramId = 0;
let mermaidPromise: Promise<typeof import("mermaid")["default"]> | undefined;

/** Owns one app's preview. Call sync after every replacement of the app's markup. */
export function createArgumentPreview(root: HTMLDivElement, renderDiagram: DiagramRenderer = renderMermaid) {
  let mode: PreviewMode = "diagram";
  let zoom = 1;
  let source = "";
  let generation = 0;
  let disposed = false;
  let diagram: { source: string; svg: Promise<string> } | undefined;
  const observer = new ResizeObserver(sizeDiagram);
  observer.observe(root);

  function sizeDiagram() {
    if (disposed) return;
    const container = root.querySelector<HTMLDivElement>(".mermaid-diagram");
    const svg = container?.querySelector<SVGSVGElement>("svg");
    if (!container || !svg || container.hidden) return;
    const box = svg.viewBox.baseVal;
    if (!box.width || !box.height) return;
    // The canvas grows with the diagram up to its max-height, so fit against that cap rather than the current height.
    const padding = 32;
    const maxHeight = Number.parseFloat(getComputedStyle(container).maxHeight) || container.clientHeight;
    const fit = Math.min(1, (container.clientWidth - padding) / box.width, (maxHeight - padding) / box.height);
    // On a phone, fitting a wide diagram would shrink its labels below reading size; scroll sideways instead.
    const readable = container.clientWidth < 640 ? 0.7 : 0;
    const scale = Math.max(fit, readable) * zoom;
    svg.style.width = `${Math.max(1, box.width * scale)}px`;
    svg.style.height = `${Math.max(1, box.height * scale)}px`;
    const output = root.querySelector(".zoom-status");
    if (output) output.textContent = `${Math.round(zoom * 100)}%`;
  }

  /** The one retained diagram for `requested`, started if it is not already pending or done. */
  function request(requested: string) {
    if (diagram?.source !== requested) {
      const id = `argument-preview-${++nextDiagramId}`;
      const entry = { source: requested, svg: Promise.resolve().then(() => renderDiagram(id, requested)) };
      // A failed render is evicted so a later visit retries, but an older failure must not evict newer work.
      entry.svg.catch(() => {
        if (diagram === entry) diagram = undefined;
      });
      diagram = entry;
    }
    return diagram;
  }

  return {
    render(board: ArgumentBoard): string {
      const projection = projectArgumentPreview(board);
      source = projection.mermaid;
      // Before anything is written or attached the diagram is only the empty frame, with nothing worth copying.
      const empty = !hasOutlineContent(board) && usedFactCount(board) === 0;
      return renderPreviewStage(projection, mode, zoom, empty);
    },
    async sync(): Promise<void> {
      const currentGeneration = ++generation;
      const container = root.querySelector<HTMLDivElement>(".mermaid-diagram");
      if (disposed || !container || container.hidden || mode !== "diagram") return;
      // Retain just the latest source, including pending work across stage changes.
      const requestedDiagram = request(source);
      try {
        const svg = await requestedDiagram.svg;
        if (currentGeneration === generation && !disposed) {
          container.innerHTML = svg;
          sizeDiagram();
          // A diagram wider than a phone opens on its centred top, where the chain of claims starts.
          container.scrollLeft = (container.scrollWidth - container.clientWidth) / 2;
        }
      } catch {
        if (currentGeneration === generation && !disposed) {
          container.innerHTML =
            '<div class="mermaid-status error">The workflow could not be rendered. Check the Mermaid source below.</div>';
        }
      }
    },
    /** Start rendering this board's diagram ahead of a likely visit to Review; the visit then reuses it. */
    prepare(board: ArgumentBoard) {
      if (disposed || mode !== "diagram") return;
      request(projectArgumentPreview(board).mermaid);
    },
    setMode(nextMode: PreviewMode) {
      mode = nextMode;
    },
    zoom(direction: "in" | "out" | "fit") {
      zoom = direction === "fit" ? 1 : Math.max(0.5, Math.min(6, zoom * (direction === "in" ? 1.25 : 0.8)));
      sizeDiagram();
    },
    dispose() {
      disposed = true;
      generation += 1;
      diagram = undefined;
      observer.disconnect();
    },
  };
}

export type ArgumentPreview = ReturnType<typeof createArgumentPreview>;

async function renderMermaid(id: string, source: string): Promise<string> {
  const mermaid = await loadMermaid();
  return (await mermaid.render(id, source)).svg;
}

let warmup: Promise<unknown> | undefined;
let idleWarmupScheduled = false;

/**
 * Fetch Mermaid and its flowchart code before the author opens Review, so the first diagram does not wait on a
 * chain of downloads. `idle` waits for a quiet moment and is scheduled at most once; otherwise it starts now.
 */
export function preloadDiagramRenderer({ idle = false } = {}) {
  if (warmup || (idle && idleWarmupScheduled)) return;
  if (idle) {
    idleWarmupScheduled = true;
    const start = () => preloadDiagramRenderer();
    if ("requestIdleCallback" in window) requestIdleCallback(start, { timeout: 5000 });
    else setTimeout(start, 2000);
    return;
  }
  warmup = loadMermaid()
    .then(async (mermaid) => {
      // Lay out one node out of sight: that also fetches the layout engine and readies the render path.
      const scratch = document.createElement("div");
      scratch.setAttribute("aria-hidden", "true");
      scratch.style.cssText = "position:fixed;left:-10000px;top:0;width:640px;visibility:hidden;pointer-events:none";
      document.body.append(scratch);
      try {
        await mermaid.render("argument-preview-warmup", 'flowchart TD\n  warmup["Warmup"]', scratch);
      } finally {
        scratch.remove();
      }
    })
    .catch(() => {
      // A failed warmup is retried by the next signal of intent; Review reports real render failures itself.
      warmup = undefined;
    });
}

const copyMermaidButton =
  '<button type="button" class="copy-mermaid" data-action="copy-mermaid"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="10" height="10" rx="1.5"></rect><path d="M6 14H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v1"></path></svg>Copy Mermaid</button>';

function renderPreviewStage(preview: ReturnType<typeof projectArgumentPreview>, mode: PreviewMode, zoom: number, empty: boolean): string {
  return `
    <section class="review-section preview-view" aria-labelledby="review-read-heading">
      <h3 id="review-read-heading">Your argument</h3>
      <div class="stage-intro">
        <div class="preview-tools" aria-label="Preview tools">
          <button type="button" id="preview-mode-diagram" data-action="preview-mode" data-mode="diagram" aria-pressed="${mode === "diagram"}">Diagram</button>
          <button type="button" id="preview-mode-outline" data-action="preview-mode" data-mode="outline" aria-pressed="${mode === "outline"}">Readable outline</button>
        </div>
        ${renderZoomTools(mode, zoom)}
        ${empty ? "" : copyMermaidButton}
      </div>
      ${
        empty
          ? '<div class="starting-guidance"><p>Nothing written yet. This is the shape your argument will take.</p><button type="button" data-action="stage" data-stage="construct">Start writing</button></div>'
          : '<p class="verification-note">Link format checked; source quality and factual accuracy are not verified.</p>'
      }
      <div class="outline-preview" ${mode === "outline" ? "" : "hidden"}>${renderWritingDocument(preview.writing)}</div>
      <!-- Focusable so keyboard users can scroll the canvas when it is zoomed or wider than a phone. -->
      <div class="mermaid-diagram" ${mode === "diagram" ? "" : "hidden"} role="img" aria-label="Rendered Argument Board workflow" tabindex="0">
        <div class="mermaid-status">Rendering workflow...</div>
      </div>
      <p class="diagram-hint" ${mode === "diagram" ? "" : "hidden"}>Zoom for detail, or use Readable outline for the full argument and citations.</p>
      <section class="evidence-list" ${mode === "diagram" ? "" : "hidden"} aria-labelledby="evidence-list-heading">
        <h3 id="evidence-list-heading">Evidence by destination</h3>
        ${
          preview.evidenceGroups.length === 0
            ? "<p>No facts are attached to the argument.</p>"
            : preview.evidenceGroups.map(renderEvidenceGroup).join("")
        }
      </section>
      <details class="mermaid-source" data-disclosure="mermaid-source">
        <summary>Mermaid source</summary>
        <pre class="mermaid-box">${escapeHtml(preview.mermaid)}</pre>
      </details>
    </section>
  `;
}

function renderEvidenceGroup(group: ReturnType<typeof projectArgumentPreview>["evidenceGroups"][number]): string {
  return `
    <section class="evidence-group">
      <h4>${escapeHtml(group.label)}</h4>
      <ol>
        ${group.facts
          .map(
            (fact) => `
              <li>
                <span>${escapeHtml(fact.label)}</span>
                ${renderEvidenceSource(fact)}
              </li>
            `,
          )
          .join("")}
      </ol>
    </section>
  `;
}

function renderEvidenceSource(fact: ArgumentPreviewFact): string {
  const citation = fact.descriptiveCitation?.trim() ? `<span>Descriptive citation: ${escapeHtml(fact.descriptiveCitation)}</span>` : "";
  if (fact.sourceReferenceStatus === "valid-link") {
    return `${citation}<a href="${escapeAttr(fact.evidenceLink)}" target="_blank" rel="noreferrer" aria-label="Open evidence source for ${escapeAttr(fact.text || "fact needing text")}">Open evidence source</a>`;
  }
  if (fact.sourceReferenceStatus === "invalid-link") return `${citation}<span class="invalid-source">Evidence link is invalid</span>`;
  return fact.sourceReferenceStatus === "citation-only"
    ? citation
    : '<span class="invalid-source">Evidence link or descriptive citation is missing</span>';
}

function renderZoomTools(mode: PreviewMode, zoom: number): string {
  return `<div class="zoom-tools" role="group" aria-label="Diagram zoom" ${mode === "diagram" ? "" : "hidden"}><button type="button" data-action="zoom" data-zoom="out" aria-label="Zoom out">−</button><output class="zoom-status" aria-live="polite">${Math.round(zoom * 100)}%</output><button type="button" data-action="zoom" data-zoom="in" aria-label="Zoom in">+</button><button type="button" data-action="zoom" data-zoom="fit">Fit to view</button></div>`;
}

function loadMermaid() {
  // biome-ignore lint/suspicious/noAssignInExpressions: memoize the single lazy Mermaid import.
  return (mermaidPromise ??= import("mermaid")
    .then(({ default: mermaid }) => {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        // Mermaid 12 lays flowcharts out with ELK by default, a further 1.5 MB download. Dagre places this one-way tree just as well.
        layout: "dagre",
        theme: "base",
        // Wider labels keep each claim to a few lines, so the chart stays legible at Fit.
        flowchart: { wrappingWidth: 300, nodeSpacing: 36, rankSpacing: 40, padding: 14, curve: "rounded" },
        // Mermaid needs literal colours: these mirror the --sunken, --surface-2, --surface, --ink, --line-strong and --edge tokens in styles.css.
        themeVariables: {
          background: "#070709",
          primaryColor: "#17171b",
          primaryTextColor: "#f0eff4",
          darkMode: true,
          textColor: "#f0eff4",
          primaryBorderColor: "#45454f",
          lineColor: "#6e6d7a",
          secondaryColor: "#0f0f12",
          tertiaryColor: "#0f0f12",
          fontFamily: '"Atkinson Hyperlegible Next Variable", "Segoe UI", system-ui, sans-serif',
          fontSize: "15px",
        },
      });
      return mermaid;
    })
    .catch((error) => {
      mermaidPromise = undefined;
      throw error;
    }));
}
