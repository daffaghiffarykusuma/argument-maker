import { factCompleteness, factUsageLabels, type ArgumentBoard, type SupportingArgument } from "./argument-board";
import { destinationNeedsCompleteFact, incompleteGuidance } from "./fact-library";

export type ReviewIssueCode =
  | "missing-situation"
  | "missing-complication"
  | "missing-question"
  | "missing-answer"
  | "missing-supporting-argument"
  | "empty-touched-item"
  | "needs-complete-fact"
  | "incomplete-attached-fact";

export type ReviewIssueTarget =
  | { kind: "scqa"; field: keyof ArgumentBoard["scqa"] }
  | { kind: "supporting-arguments" }
  | { kind: "supporting-argument"; argumentId: string }
  | { kind: "gathered-fact"; factId: string };

export interface ReviewIssue {
  code: ReviewIssueCode;
  message: string;
  targetId: string;
  target: ReviewIssueTarget;
  fieldMessages?: string[];
}

export function reviewBoard(board: ArgumentBoard): ReviewIssue[] {
  const issues: ReviewIssue[] = [];

  addMissingScqaIssue(issues, board, "situation", "missing-situation", "Add what is happening.");
  addMissingScqaIssue(issues, board, "complication", "missing-complication", "Add what changed or makes this matter.");
  addMissingScqaIssue(issues, board, "question", "missing-question", "Add the question this argument must answer.");
  addMissingScqaIssue(issues, board, "answer", "missing-answer", "Add your main answer.");

  if (!board.supportingArguments.some((argument) => hasText(argument.text))) {
    issues.push({
      code: "missing-supporting-argument",
      message: "Add at least one reason someone should believe the answer.",
      targetId: "supporting-arguments",
      target: { kind: "supporting-arguments" },
    });
  }

  for (const argument of board.supportingArguments) {
    addTouchedEmptyIssue(issues, argument);

    if (hasText(argument.text) && destinationNeedsCompleteFact(board, argument.id)) {
      issues.push({
        code: "needs-complete-fact",
        message: "Attach at least one complete fact to this evidence-backed reason.",
        targetId: argument.id,
        target: { kind: "supporting-argument", argumentId: argument.id },
      });
    }
  }

  for (const fact of board.gatheredFacts) {
    const usageLabels = factUsageLabels(board, fact.id);
    const incompleteReasons = factCompleteness(fact);

    if (usageLabels.length === 0 || incompleteReasons.length === 0) {
      continue;
    }

    issues.push({
      code: "incomplete-attached-fact",
      message: `Complete this fact; it is used in ${new Intl.ListFormat("en").format(usageLabels)}.`,
      targetId: fact.id,
      target: { kind: "gathered-fact", factId: fact.id },
      fieldMessages: incompleteReasons.map(incompleteGuidance),
    });
  }

  return issues;
}

function addMissingScqaIssue(
  issues: ReviewIssue[],
  board: ArgumentBoard,
  field: keyof ArgumentBoard["scqa"],
  code: ReviewIssueCode,
  message: string,
) {
  const slot = board.scqa[field];
  if (!hasText(slot.text)) {
    issues.push({ code, message, targetId: slot.id, target: { kind: "scqa", field } });
  }
}

function addTouchedEmptyIssue(issues: ReviewIssue[], item: SupportingArgument) {
  if (item.touched && !hasText(item.text)) {
    issues.push({
      code: "empty-touched-item",
      message: "Remove this item or add content.",
      targetId: item.id,
      target: { kind: "supporting-argument", argumentId: item.id },
    });
  }
}

function hasText(value: string): boolean {
  return value.trim().length > 0;
}
