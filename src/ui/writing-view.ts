import type { ArgumentBoard } from "../board/argument-board";
import { hasOutlineContent } from "../board/construction-guidance";
import { projectArgumentPreview, type WritingDocument } from "../board/argument-preview-projection";
import { escapeAttr, escapeHtml } from "./html";

export function renderWritingDocument(doc: WritingDocument, idPrefix = "outline", options: { draft?: boolean } = {}): string {
  return `<article class="writing-document">
    ${options.draft ? '<p class="writing-status">Draft</p>' : ""}
    <h2>${escapeHtml(doc.title)}</h2>
    ${doc.sections
      .map(
        (section) => `<section>
      <h3>${escapeHtml(section.label)}</h3><p>${escapeHtml(section.text || "[Not written]")}</p>
      ${section.facts.length ? `<ul>${section.facts.map((fact) => `<li>${escapeHtml(fact.text || "[Needs fact text]")} <a href="#${escapeAttr(idPrefix)}-source-${fact.citation}" aria-label="Source ${fact.citation}">[${fact.citation}]</a> ${escapeHtml(fact.markers.join(" "))}</li>`).join("")}</ul>` : ""}
      ${section.notes.map((note) => `<p class="reasoning-note"><strong>${escapeHtml(note.label)}</strong> ${escapeHtml(note.text)}</p>`).join("")}
    </section>`,
      )
      .join("")}
    <section><h3>Sources</h3>${
      doc.sources.length
        ? `<ol>${doc.sources
            .map(
              (source) => `<li id="${escapeAttr(idPrefix)}-source-${source.citation}">
      <strong>${escapeHtml(source.sourceTitle || source.text || "Untitled source")}</strong>
      ${source.sourceReferenceStatus === "valid-link" ? `<a href="${escapeAttr(source.evidenceLink)}" target="_blank" rel="noreferrer">${escapeHtml(source.evidenceLink)}</a>` : source.sourceReferenceStatus !== "citation-only" ? `<span>Missing or invalid evidence link</span>` : ""}
      ${source.descriptiveCitation?.trim() ? `<span>Descriptive citation: ${escapeHtml(source.descriptiveCitation)}</span>` : ""}
      ${source.dataType ? `<span>Data Type: ${escapeHtml(source.formattedDataType)}</span>` : ""}
      ${source.sourceDate ? `<span>Source date: ${escapeHtml(source.sourceDate)}</span>` : ""}
      ${source.quotation ? `<blockquote>${escapeHtml(source.quotation)}</blockquote>` : ""}
    </li>`,
            )
            .join("")}</ol>`
        : "<p>No facts attached.</p>"
    }</section>
    <p class="verification-note">Link format checked; source quality and factual accuracy are not verified.</p>
  </article>`;
}

export function renderCompactOutline(board: ArgumentBoard): string {
  if (!hasOutlineContent(board)) return "<p>Your outline will take shape as you write.</p>";
  return projectArgumentPreview(board)
    .writing.sections.map(
      (section) =>
        `<div class="outline-item"><strong>${escapeHtml(section.label)}</strong><p>${escapeHtml(section.text || "Not written yet")}</p>${section.facts.length ? `<span>${section.facts.length} attached fact${section.facts.length === 1 ? "" : "s"}</span>` : ""}</div>`,
    )
    .join("");
}

export function renderPrintDocument(board: ArgumentBoard, draft = false): string {
  return `<div class="print-document">${renderWritingDocument(projectArgumentPreview(board).writing, "print", { draft })}</div>`;
}
