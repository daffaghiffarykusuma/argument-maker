import type { ArgumentBoard } from "../board/argument-board";
import { hasStarted } from "../board/construction-guidance";
import type { ReviewIssue } from "../board/review";
import { escapeAttr, escapeHtml, safeDomId } from "./html";
import type { WritingAction } from "./writing-review-gate";

const actionLabels: Record<WritingAction, string> = {
  "copy-outline": "Copy Outline",
  markdown: "Markdown",
  text: "Text",
  print: "Print / PDF",
};
const reasoningFields = [
  ["connection", "How does this reason support your answer?"],
  ["assumptions", "What are you assuming?"],
  ["objection", "What might someone object to?"],
  ["weakensClaim", "What evidence would weaken this claim?"],
] as const;
const issueList = (issues: ReviewIssue[], tag: "span" | "p") =>
  `<ul>${issues.map((i) => `<li><button type="button" class="issue-link" data-action="open-issue" data-target-id="${escapeAttr(i.targetId)}">${escapeHtml(i.message)}</button>${i.fieldMessages?.map((m) => `<${tag}>${escapeHtml(m)}</${tag}>`).join("") ?? ""}</li>`).join("")}</ul>`;

export function renderReasoningPrompts(argument: ArgumentBoard["supportingArguments"][number], expanded = false): string {
  const sid = safeDomId(argument.id);
  const content = `<p>These notes help you review your reasoning. They do not verify accuracy. Consider an important objection and what could change your conclusion.</p>${reasoningFields.map(([f, label]) => `<label for="reasoning-${sid}-${f}">${label}<textarea id="reasoning-${sid}-${f}" data-action="reasoning-note" data-argument-id="${escapeAttr(argument.id)}" data-field="${f}" rows="2">${escapeHtml(argument[f] ?? "")}</textarea></label>`).join("")}`;
  return expanded
    ? `<div class="reasoning-prompts">${content}</div>`
    : `<details class="reasoning-prompts" data-disclosure="reasoning-${escapeAttr(argument.id)}"><summary>Challenge this reason <span>optional</span></summary>${content}</details>`;
}
export function renderChecklistContent(board: ArgumentBoard, issues: ReviewIssue[]): string {
  if (!hasStarted(board))
    return '<div class="checks-row checks-idle"><span class="checks-title">Structural checks</span><span class="checks-count">Appear as you write</span><span class="checks-note">They find missing parts, not weak reasoning.</span></div>';
  if (!issues.length)
    return '<div class="checks-row checks-ok"><span class="checks-title">Structural checks</span><span class="checks-count">No structural gaps</span><span class="checks-note">Checks find missing parts, not weak reasoning.</span></div>';
  return `<details data-disclosure="readiness"><summary class="checks-row"><span class="checks-title">Structural checks</span><span class="checks-count">${issues.length} gap${issues.length === 1 ? "" : "s"} to fill</span></summary><p class="checks-note">Checks find missing parts whenever you are ready. They do not assess your reasoning.</p>${issueList(issues, "span")}</details>`;
}
export const renderExportWaiting = (action: WritingAction): string =>
  `<div class="review-export-actions export-waiting" role="group" aria-labelledby="export-waiting-text"><p id="export-waiting-text">Your ${actionLabels[action]} export is waiting. Review below, then continue when you are ready.</p><button type="button" data-action="continue-writing">Continue to export</button></div>`;
export function renderReviewChecks(issues: ReviewIssue[], started: boolean): string {
  const body = !started
    ? '<p class="review-idle">Checks appear as you write.</p>'
    : issues.length
      ? issueList(issues, "p")
      : '<p class="review-clear">No structural gaps. You decide whether the reasoning is convincing.</p>';
  return `<section class="review-section review-checks" aria-labelledby="review-structure-heading"><h3 id="review-structure-heading">Structural checks</h3><p>Checks find missing parts. They do not establish truth or reasoning quality.</p>${body}</section>`;
}
export function renderReviewReasoning(board: ArgumentBoard): string {
  const rows: Array<[string, string | undefined, string]> = [
    ["Audience", board.audience, "Audience not set (optional)"],
    ["Intended outcome", board.intendedOutcome, "Intended outcome not set (optional)"],
    ["Question", board.scqa.question.text, "Question not written yet"],
    ["Answer", board.scqa.answer.text, "Answer not written yet"],
  ];
  const purpose = rows
    .map(([dt, text, unset]) => `<dt>${dt}</dt>${text?.trim() ? `<dd>${escapeHtml(text.trim())}</dd>` : `<dd class="unset">${unset}</dd>`}`)
    .join("");
  const args =
    board.supportingArguments
      .map(
        (a, i) =>
          `<article class="argument-card"><h4>Supporting Argument ${i + 1}</h4><p>${escapeHtml(a.text.trim() || "Reason not written yet")}</p>${renderReasoningPrompts(a, true)}</article>`,
      )
      .join("") || "<p>No Supporting Arguments yet. Add a reason in Construct Argument.</p>";
  return `<section class="review-section review-reasoning" aria-labelledby="review-reasoning-heading"><h3 id="review-reasoning-heading">Test your reasoning</h3><p>Consider whether your evidence and reasoning support your Answer. Every reflection is optional, and notes also appear under each reason in Construct Argument.</p><article class="panel review-purpose" aria-labelledby="review-purpose-heading"><h4 id="review-purpose-heading">Purpose and Answer</h4><dl>${purpose}</dl><p>Does your explanation help this Audience understand or do what you intend?</p></article>${args}</section>`;
}
export const renderReviewStage = (board: ArgumentBoard, issues: ReviewIssue[], previewHtml: string, waiting?: WritingAction): string =>
  `<section id="stage-panel-preview" class="workflow-stage review-stage" role="tabpanel" aria-labelledby="stage-tab-preview"><h2 id="stage-heading-preview" class="stage-title" tabindex="-1">Review</h2>${waiting ? renderExportWaiting(waiting) : ""}${renderReviewChecks(issues, hasStarted(board))}${previewHtml}${renderReviewReasoning(board)}</section>`;
export const renderWritingInvitation = (): string =>
  '<section class="workflow-stage writing-invitation panel" aria-labelledby="writing-invitation-heading"><h2 id="writing-invitation-heading" tabindex="-1">Before you share</h2><p>Review how your evidence and reasoning support the Answer, or share an unfinished draft for feedback.</p><p>Review is optional. A draft includes a visible Draft label in the writing you export.</p><div class="review-export-actions"><button type="button" data-action="review-writing">Review now</button><button type="button" data-action="export-draft">Export draft</button><button type="button" data-action="cancel-writing">Cancel export</button></div></section>';
