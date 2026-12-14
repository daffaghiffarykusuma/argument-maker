import { indexFacts, memoBy, type ArgumentBoard } from "../board/argument-board";
import { projectArgumentPreview, type WritingDocument } from "../board/argument-preview-projection";
import { hasOutlineContent } from "../board/construction-guidance";
import { escapeAttr, escapeHtml } from "./html";

const argOutlineCache = new WeakMap<object, unknown>();
const outlineItem = (label: string, text: string, count: number) =>
  `<div class="outline-item"><strong>${escapeHtml(label)}</strong><p>${escapeHtml(text || "Not written yet")}</p>${count ? `<span>${count} attached fact${count === 1 ? "" : "s"}</span>` : ""}</div>`;

export function renderWritingDocument(doc: WritingDocument, idPrefix = "outline", options: { draft?: boolean } = {}): string {
  const sections = doc.sections
    .map(
      (s) =>
        `<section><h3>${escapeHtml(s.label)}</h3><p>${escapeHtml(s.text || "[Not written]")}</p>${s.facts.length ? `<ul>${s.facts.map((f) => `<li>${escapeHtml(f.text || "[Needs fact text]")} <a href="#${escapeAttr(idPrefix)}-source-${f.citation}" aria-label="Source ${f.citation}">[${f.citation}]</a> ${escapeHtml(f.markers.join(" "))}</li>`).join("")}</ul>` : ""}${s.notes.map((n) => `<p class="reasoning-note"><strong>${escapeHtml(n.label)}</strong> ${escapeHtml(n.text)}</p>`).join("")}</section>`,
    )
    .join("");
  const sources = doc.sources.length
    ? `<ol>${doc.sources
        .map(
          (src) =>
            `<li id="${escapeAttr(idPrefix)}-source-${src.citation}"><strong>${escapeHtml(src.sourceTitle || src.text || "Untitled source")}</strong>${src.sourceReferenceStatus === "valid-link" ? `<a href="${escapeAttr(src.evidenceLink)}" target="_blank" rel="noreferrer">${escapeHtml(src.evidenceLink)}</a>` : src.sourceReferenceStatus !== "citation-only" ? "<span>Missing or invalid evidence link</span>" : ""}${src.descriptiveCitation?.trim() ? `<span>Descriptive citation: ${escapeHtml(src.descriptiveCitation)}</span>` : ""}${src.dataType ? `<span>Data Type: ${escapeHtml(src.formattedDataType)}</span>` : ""}${src.sourceDate ? `<span>Source date: ${escapeHtml(src.sourceDate)}</span>` : ""}${src.quotation ? `<blockquote>${escapeHtml(src.quotation)}</blockquote>` : ""}</li>`,
        )
        .join("")}</ol>`
    : "<p>No facts attached.</p>";
  return `<article class="writing-document">${options.draft ? '<p class="writing-status">Draft</p>\n' : ""}<h2>${escapeHtml(doc.title)}</h2>${sections}<section><h3>Sources</h3>${sources}</section><p class="verification-note">Link format checked; source quality and factual accuracy are not verified.</p></article>`;
}

export function renderCompactOutline(board: ArgumentBoard): string {
  if (!hasOutlineContent(board)) return "<p>Your outline will take shape as you write.</p>";
  const { factsById } = indexFacts(board.gatheredFacts);
  const count = (ids: string[]) => {
    let n = 0;
    for (let i = 0; i < ids.length; i++) if (factsById.has(ids[i]!)) n += 1;
    return n;
  };
  const { situation, complication, question, answer } = board.scqa;
  const argHtml = memoBy(argOutlineCache, [board.gatheredFacts, board.supportingArguments], () => {
    let out = "";
    for (let i = 0; i < board.supportingArguments.length; i++) {
      const a = board.supportingArguments[i]!;
      if (a.text.trim() || a.touched || a.factIds.length > 0) out += outlineItem(`Supporting Argument ${i + 1}`, a.text, count(a.factIds));
    }
    return out;
  });
  return (
    outlineItem("Situation", situation.text, count(situation.factIds)) +
    outlineItem("Complication", complication.text, count(complication.factIds)) +
    outlineItem("Question", question.text, 0) +
    outlineItem("Answer", answer.text, 0) +
    argHtml
  );
}

export const renderPrintDocument = (board: ArgumentBoard, draft = false): string =>
  `<div class="print-document">${renderWritingDocument(projectArgumentPreview(board).writing, "print", { draft })}</div>`;
