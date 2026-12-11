import { describe, expect, test } from "bun:test";
import { applyArgumentBoardCommand, createDefaultBoard } from "../board/argument-board";
import { createExampleBoard } from "../board/example-board";
import { reviewBoard } from "../board/review";
import {
  renderChecklistContent,
  renderExportWaiting,
  renderReasoningPrompts,
  renderReviewChecks,
  renderReviewReasoning,
  renderReviewStage,
  renderWritingInvitation,
} from "./reasoning-review";

describe("Review and Structural checks views", () => {
  test("renderChecklistContent handles untouched, incomplete and complete boards", () => {
    const empty = createDefaultBoard();
    expect(renderChecklistContent(empty, reviewBoard(empty))).toContain("Appear as you write");

    let partial = applyArgumentBoardCommand(empty, { type: "update-scqa", field: "question", text: "What next?" });
    partial = applyArgumentBoardCommand(partial, { type: "create-gathered-fact", destinationId: "situation" });
    const partialHtml = renderChecklistContent(partial, reviewBoard(partial));
    expect(partialHtml).toContain("gaps to fill");
    expect(partialHtml).toContain('data-action="open-issue"');
    expect(partialHtml).toContain("<span>Add fact text.</span>");

    const singleGap = applyArgumentBoardCommand(createExampleBoard(), { type: "update-scqa", field: "answer", text: "" });
    expect(renderChecklistContent(singleGap, reviewBoard(singleGap))).toContain("1 gap to fill");

    const complete = createExampleBoard();
    expect(renderChecklistContent(complete, reviewBoard(complete))).toContain("No structural gaps");
  });

  test("renderReviewStage and renderReviewChecks cover idle, gaps, clear, waiting export and invitation", () => {
    const empty = createDefaultBoard();
    expect(renderReviewChecks(reviewBoard(empty), false)).toContain("Checks appear as you write.");

    let started = applyArgumentBoardCommand(empty, { type: "update-scqa", field: "question", text: "Why?" });
    started = applyArgumentBoardCommand(started, { type: "create-gathered-fact", destinationId: "situation" });
    const withGaps = renderReviewStage(started, reviewBoard(started), '<section class="preview-view"></section>', "markdown");
    expect(withGaps).toContain("Your Markdown export is waiting.");
    expect(withGaps).toContain("<p>Add fact text.</p>");
    expect(withGaps).toContain('class="preview-view"');

    const complete = createExampleBoard();
    const clearStage = renderReviewStage(complete, reviewBoard(complete), "<section></section>");
    expect(clearStage).toContain("No structural gaps.");
    expect(clearStage).not.toContain("export-waiting");

    expect(renderExportWaiting("print")).toContain("Print / PDF");
    expect(renderWritingInvitation()).toContain('data-action="review-writing"');
  });

  test("renderReviewReasoning and renderReasoningPrompts handle populated, empty and zero-argument boards", () => {
    const example = applyArgumentBoardCommand(createExampleBoard(), {
      type: "update-planning-context",
      field: "audience",
      text: "Reviewers <team>",
    });
    const populated = renderReviewReasoning(example);
    expect(populated).toContain("<dd>Reviewers &lt;team&gt;</dd>");
    expect(populated).toContain('class="reasoning-prompts"');

    const collapsed = renderReasoningPrompts(example.supportingArguments[0]!, false);
    expect(collapsed).toContain('<details class="reasoning-prompts"');

    const noArgs = applyArgumentBoardCommand(createDefaultBoard(), {
      type: "delete-supporting-argument",
      argumentId: createDefaultBoard().supportingArguments[0]!.id,
    });
    const emptyReasoning = renderReviewReasoning(noArgs);
    expect(emptyReasoning).toContain("Audience not set (optional)");
    expect(emptyReasoning).toContain("No Supporting Arguments yet.");
  });
});
