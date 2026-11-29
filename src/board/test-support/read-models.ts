import { readFactAttachments, type ArgumentBoard } from "../argument-board";
import { hasTouchedContent } from "../argument-board-session";
import { projectArgumentPreview } from "../argument-preview-projection";
import { hasOutlineContent, narrativeGuidance, suggestStartingStep } from "../construction-guidance";
import { createExportFile } from "../export-file-contract";
import {
  attachmentAvailability,
  attachmentCandidates,
  describeFact,
  factDeletionImpact,
  filterFacts,
  usedFactCount,
} from "../fact-library";
import { reviewBoard } from "../review";
import { createWritingExport } from "../writing-export";

/** Runs every board read model the UI and exports rely on, so a test can assert that none of them throws. */
export function readEveryModel(board: ArgumentBoard) {
  const destinations = ["situation", "complication", ...board.supportingArguments.map(({ id }) => id)];
  const projection = projectArgumentPreview(board);
  return {
    projection,
    issues: reviewBoard(board),
    exports: [
      createWritingExport(board, "markdown"),
      createWritingExport(board, "text"),
      createWritingExport(board, "markdown", { draft: true }),
      createWritingExport(board, "text", { purpose: "outline" }),
    ],
    file: createExportFile(board),
    guidance: [
      suggestStartingStep(board),
      hasOutlineContent(board),
      hasTouchedContent(board),
      ...(["situation", "complication", "question", "answer"] as const).map((field) => narrativeGuidance(board, field)),
    ],
    library: [
      filterFacts(board, "", "all"),
      filterFacts(board, "a", "unused"),
      filterFacts(board, "", "incomplete"),
      usedFactCount(board),
      ...board.gatheredFacts.map((fact) => [describeFact(board, fact), factDeletionImpact(board, fact.id)]),
    ],
    attachments: destinations.map((id) => [
      readFactAttachments(board, id),
      attachmentCandidates(board, id, ""),
      attachmentAvailability(board, id),
    ]),
  };
}
