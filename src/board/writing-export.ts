import type { ArgumentBoard } from "./argument-board";
import { projectArgumentPreview } from "./argument-preview-projection";
import { createExportFileName } from "./export-file-contract";

export type { WritingDocument, WritingSection } from "./argument-preview-projection";

export function createWritingExport(
  board: ArgumentBoard,
  format: "markdown" | "text",
  options: { draft?: boolean; purpose?: "outline" } = {},
) {
  const doc = projectArgumentPreview(board).writing;
  const md = format === "markdown";
  const esc = (v: string) => (md ? v.replace(/[\\`*_{}[\]<>#!|~]/g, "\\$&") : v);
  const lines = [md ? `# ${esc(doc.title)}` : doc.title, ""];
  if (options.draft) lines.push("Draft", "");
  for (const s of doc.sections) {
    lines.push(md ? `## ${s.label}` : s.label, esc(s.text || "[Not written]"));
    if (options.purpose === "outline" && s.supportMode) lines.push(`Support Mode: ${s.supportMode}`);
    for (const f of s.facts) lines.push(`- ${esc(f.text || "[Needs fact text]")} [${f.citation}] ${f.markers.join(" ")}`.trimEnd());
    if (options.purpose !== "outline") for (const n of s.notes) lines.push(`${n.label}: ${esc(n.text)}`);
    lines.push("");
  }
  lines.push(md ? "## Sources" : "Sources");
  if (!doc.sources.length) lines.push("No facts attached.");
  for (const src of doc.sources) {
    lines.push(`[${src.citation}] ${esc(src.sourceTitle?.trim() || src.text || "Untitled source")}`);
    if (src.sourceReferenceStatus === "valid-link") lines.push(md ? `<${new URL(src.evidenceLink).href}>` : src.evidenceLink);
    else if (src.sourceReferenceStatus !== "citation-only") lines.push("[Missing or invalid evidence link]");
    if (src.descriptiveCitation?.trim()) lines.push(`Descriptive citation: ${esc(src.descriptiveCitation)}`);
    if (src.dataType) lines.push(`Data Type: ${src.formattedDataType}`);
    if (src.sourceDate) lines.push(`Source date: ${esc(src.sourceDate)}`);
    if (src.quotation) lines.push(`Quotation: ${esc(src.quotation)}`);
    lines.push("");
  }
  lines.push("Link format checked; source quality and factual accuracy are not verified.");
  return {
    name: createExportFileName(board.title).replace(/\.argument\.json$/, md ? ".md" : ".txt"),
    mimeType: md ? "text/markdown" : "text/plain",
    contents: `${lines.join("\n")}\n`,
  };
}
