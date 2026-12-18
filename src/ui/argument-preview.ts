import type { ArgumentBoard } from "../board/argument-board";
import { projectArgumentPreview, type ArgumentPreviewFact } from "../board/argument-preview-projection";
import { hasOutlineContent } from "../board/construction-guidance";
import { usedFactCount } from "../board/fact-library";
import { escapeAttr, escapeHtml } from "./html";
import { renderWritingDocument } from "./writing-view";

type PreviewMode = "diagram" | "outline";
type DiagramRenderer = (id: string, source: string) => Promise<string>;
let nextDiagramId = 0;
let mermaidPromise: Promise<typeof import("mermaid")["default"]> | undefined;
let warmup: Promise<unknown> | undefined;
let idleWarmupScheduled = false;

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
    const boxEl = root.querySelector<HTMLDivElement>(".mermaid-diagram");
    const svg = boxEl?.querySelector<SVGSVGElement>("svg");
    const { width = 0, height = 0 } = svg?.viewBox.baseVal ?? {};
    if (!boxEl || !svg || boxEl.hidden || !width || !height) return;
    const maxH = Number.parseFloat(getComputedStyle(boxEl).maxHeight) || boxEl.clientHeight;
    const scale = Math.max(Math.min(1, (boxEl.clientWidth - 32) / width, (maxH - 32) / height), boxEl.clientWidth < 640 ? 0.7 : 0) * zoom;
    svg.style.maxWidth = "none";
    svg.style.width = `${Math.max(1, width * scale)}px`;
    svg.style.height = `${Math.max(1, height * scale)}px`;
    const output = root.querySelector(".zoom-status");
    if (output) output.textContent = `${Math.round(zoom * 100)}%`;
  }
  function request(requested: string) {
    if (diagram?.source !== requested) {
      const entry = {
        source: requested,
        svg: Promise.resolve().then(() => renderDiagram(`argument-preview-${++nextDiagramId}`, requested)),
      };
      entry.svg.catch(() => {
        if (diagram === entry) diagram = undefined;
      });
      diagram = entry;
    }
    return diagram;
  }

  return {
    render(board: ArgumentBoard): string {
      const p = projectArgumentPreview(board);
      source = p.mermaid;
      return renderPreviewStage(p, mode, zoom, !hasOutlineContent(board) && usedFactCount(board) === 0);
    },
    async sync(): Promise<void> {
      const gen = ++generation;
      const el = root.querySelector<HTMLDivElement>(".mermaid-diagram");
      if (disposed || !el || el.hidden || mode !== "diagram") return;
      try {
        const svg = await request(source).svg;
        if (gen !== generation || disposed) return;
        el.innerHTML = svg;
        const renderedSvg = el.querySelector("svg");
        if (renderedSvg) {
          renderedSvg.setAttribute("aria-hidden", "true");
          renderedSvg.removeAttribute("role");
        }
        sizeDiagram();
        el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
      } catch {
        if (gen === generation && !disposed)
          el.innerHTML = '<div class="mermaid-status error">The workflow could not be rendered. Check the Mermaid source below.</div>';
      }
    },
    prepare: (b: ArgumentBoard) => {
      if (!disposed && mode === "diagram") request(projectArgumentPreview(b).mermaid);
    },
    setMode: (m: PreviewMode) => {
      mode = m;
    },
    zoom(dir: "in" | "out" | "fit") {
      zoom = dir === "fit" ? 1 : Math.max(0.5, Math.min(6, zoom * (dir === "in" ? 1.25 : 0.8)));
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

const renderMermaid: DiagramRenderer = async (id, src) => (await (await loadMermaid()).render(id, src)).svg;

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
    .then(async (m) => {
      const el = Object.assign(document.createElement("div"), {
        style: "position:fixed;left:-10000px;top:0;width:640px;visibility:hidden;pointer-events:none",
      });
      el.setAttribute("aria-hidden", "true");
      document.body.append(el);
      try {
        await m.render("argument-preview-warmup", 'flowchart TD\n  warmup["Warmup"]', el);
      } finally {
        el.remove();
      }
    })
    .catch(() => {
      warmup = undefined;
    });
}

const copyMermaidBtn =
  '<button type="button" class="copy-mermaid" data-action="copy-mermaid"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="10" height="10" rx="1.5"></rect><path d="M6 14H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v1"></path></svg>Copy Mermaid</button>';
const evidenceSource = (f: ArgumentPreviewFact) => {
  const cit = f.descriptiveCitation?.trim() ? `<span>Descriptive citation: ${escapeHtml(f.descriptiveCitation)}</span>` : "";
  if (f.sourceReferenceStatus === "valid-link")
    return `${cit}<a href="${escapeAttr(f.evidenceLink)}" target="_blank" rel="noreferrer" aria-label="Open evidence source for ${escapeAttr(f.text || "fact needing text")}">Open evidence source</a>`;
  if (f.sourceReferenceStatus === "invalid-link") return `${cit}<span class="invalid-source">Evidence link is invalid</span>`;
  return f.sourceReferenceStatus === "citation-only"
    ? cit
    : '<span class="invalid-source">Evidence link or descriptive citation is missing</span>';
};
const renderPreviewStage = (p: ReturnType<typeof projectArgumentPreview>, mode: PreviewMode, zoom: number, empty: boolean) => {
  const dh = mode === "diagram" ? "" : "hidden";
  const groups = p.evidenceGroups.length
    ? p.evidenceGroups
        .map(
          (g) =>
            `<section class="evidence-group"><h4>${escapeHtml(g.label)}</h4><ol>${g.facts.map((f) => `<li><span>${escapeHtml(f.label)}</span>${evidenceSource(f)}</li>`).join("")}</ol></section>`,
        )
        .join("")
    : "<p>No facts are attached to the argument.</p>";
  return `<section class="review-section preview-view" aria-labelledby="review-read-heading"><h3 id="review-read-heading">Your argument</h3><div class="stage-intro"><div class="preview-tools" aria-label="Preview tools"><button type="button" id="preview-mode-diagram" data-action="preview-mode" data-mode="diagram" aria-pressed="${mode === "diagram"}">Diagram</button><button type="button" id="preview-mode-outline" data-action="preview-mode" data-mode="outline" aria-pressed="${mode === "outline"}">Readable outline</button></div><div class="zoom-tools" role="group" aria-label="Diagram zoom" ${dh}><button type="button" data-action="zoom" data-zoom="out" aria-label="Zoom out">−</button><output class="zoom-status" aria-live="polite">${Math.round(zoom * 100)}%</output><button type="button" data-action="zoom" data-zoom="in" aria-label="Zoom in">+</button><button type="button" data-action="zoom" data-zoom="fit">Fit to view</button></div>${empty ? "" : copyMermaidBtn}</div>${empty ? '<div class="starting-guidance"><p>Nothing written yet. This is the shape your argument will take.</p><button type="button" data-action="stage" data-stage="construct">Start writing</button></div>' : '<p class="verification-note">Link format checked; source quality and factual accuracy are not verified.</p>'}<div class="outline-preview" ${mode === "outline" ? "" : "hidden"}>${renderWritingDocument(p.writing)}</div><div class="mermaid-diagram" ${dh} role="img" aria-label="Rendered Argument Board workflow" tabindex="0"><div class="mermaid-status">Rendering workflow...</div></div><p class="diagram-hint" ${dh}>Zoom for detail, or use Readable outline for the full argument and citations.</p><section class="evidence-list" ${dh} aria-labelledby="evidence-list-heading"><h3 id="evidence-list-heading">Evidence by destination</h3>${groups}</section><details class="mermaid-source" data-disclosure="mermaid-source"><summary>Mermaid source</summary><pre class="mermaid-box">${escapeHtml(p.mermaid)}</pre></details></section>`;
};

function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid")
      .then(({ default: mermaid }) => {
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          layout: "dagre",
          theme: "base",
          flowchart: { wrappingWidth: 300, nodeSpacing: 36, rankSpacing: 40, padding: 14, curve: "rounded" },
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
      });
  }
  return mermaidPromise;
}
