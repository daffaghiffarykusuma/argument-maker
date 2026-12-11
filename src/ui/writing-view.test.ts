import { describe, expect, test } from "bun:test";
import { applyArgumentBoardCommand, createDefaultBoard } from "../board/argument-board";
import { projectArgumentPreview } from "../board/argument-preview-projection";
import { createExampleBoard } from "../board/example-board";
import { renderCompactOutline, renderPrintDocument, renderWritingDocument } from "./writing-view";

describe("writing views", () => {
  test("renderWritingDocument formats draft status, sections, sources, metadata and escaping", () => {
    let board = createExampleBoard();
    board = applyArgumentBoardCommand(board, { type: "update-title", title: 'Case <1> & "Notes"' });
    board = applyArgumentBoardCommand(board, { type: "create-gathered-fact", destinationId: "situation" });
    const incompleteId = board.gatheredFacts.at(-1)!.id;
    board = applyArgumentBoardCommand(board, {
      type: "create-gathered-fact",
      destinationId: "complication",
    });
    const citationOnlyId = board.gatheredFacts.at(-1)!.id;
    board = applyArgumentBoardCommand(board, {
      type: "update-gathered-fact",
      factId: citationOnlyId,
      changes: {
        text: "Interview finding",
        descriptiveCitation: "Field interview",
        sourceDate: "2026-09",
        quotation: "Direct quote",
        dataType: "observation",
      },
    });
    const doc = projectArgumentPreview(board).writing;
    const html = renderWritingDocument(doc, "outline", { draft: true });

    expect(html).toContain('<p class="writing-status">Draft</p>');
    expect(html).toContain("Case &lt;1&gt; &amp; &quot;Notes&quot;");
    expect(html).toContain("Missing or invalid evidence link");
    expect(html).toContain("Descriptive citation: Field interview");
    expect(html).toContain("Data Type: Observation");
    expect(html).toContain("Source date: 2026-09");
    expect(html).toContain("<blockquote>Direct quote</blockquote>");
    expect(html).toContain("reasoning-note");
    expect(incompleteId).toBeTruthy();

    const emptyHtml = renderWritingDocument(projectArgumentPreview(createDefaultBoard()).writing);
    expect(emptyHtml).not.toContain('class="writing-status"');
    expect(emptyHtml).toContain("[Not written]");
    expect(emptyHtml).toContain("<p>No facts attached.</p>");
  });

  test("renderCompactOutline and renderPrintDocument reflect board state and draft label", () => {
    const empty = createDefaultBoard();
    expect(renderCompactOutline(empty)).toBe("<p>Your outline will take shape as you write.</p>");

    const example = createExampleBoard();
    const outline = renderCompactOutline(example);
    expect(outline).toContain('class="outline-item"');
    expect(outline).toContain("attached fact");

    const draftPrint = renderPrintDocument(example, true);
    expect(draftPrint).toContain('<div class="print-document">');
    expect(draftPrint).toContain('<p class="writing-status">Draft</p>');
    expect(draftPrint).toContain('id="print-source-1"');

    const finalPrint = renderPrintDocument(example, false);
    expect(finalPrint).not.toContain('<p class="writing-status">Draft</p>');
  });
});
