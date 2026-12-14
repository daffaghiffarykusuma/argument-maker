import { factCompleteness, indexFacts, indexUsage, memoBy, type ArgumentBoard } from "./argument-board";
import { incompleteGuidance } from "./fact-library";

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
export type ReviewIssue = { code: ReviewIssueCode; message: string; targetId: string; target: ReviewIssueTarget; fieldMessages?: string[] };

const listFormat = new Intl.ListFormat("en");
const scqaChecks: ReadonlyArray<[keyof ArgumentBoard["scqa"], ReviewIssueCode, string]> = [
  ["situation", "missing-situation", "Add what is happening."],
  ["complication", "missing-complication", "Add what changed or makes this matter."],
  ["question", "missing-question", "Add the question this argument must answer."],
  ["answer", "missing-answer", "Add your main answer."],
];
const tailCache = new WeakMap<object, unknown>();

const tailIssues = (board: ArgumentBoard): ReviewIssue[] =>
  memoBy(tailCache, [board.gatheredFacts, board.supportingArguments, board.scqa.situation.factIds, board.scqa.complication.factIds], () => {
    const out: ReviewIssue[] = [];
    const { completeIds, incompleteFacts } = indexFacts(board.gatheredFacts);
    let hasReason = false;
    for (const arg of board.supportingArguments) {
      const target: ReviewIssueTarget = { kind: "supporting-argument", argumentId: arg.id };
      if (arg.text.trim()) {
        hasReason = true;
        if (arg.mode === "evidence-backed" && !arg.factIds.some((id) => completeIds.has(id)))
          out.push({
            code: "needs-complete-fact",
            message: "Attach at least one complete fact to this evidence-backed reason.",
            targetId: arg.id,
            target,
          });
      } else if (arg.touched) {
        out.push({ code: "empty-touched-item", message: "Remove this item or add content.", targetId: arg.id, target });
      }
    }
    if (!hasReason)
      out.unshift({
        code: "missing-supporting-argument",
        message: "Add at least one reason someone should believe the answer.",
        targetId: "supporting-arguments",
        target: { kind: "supporting-arguments" },
      });
    if (incompleteFacts.length) {
      const usage = indexUsage(board);
      for (const fact of incompleteFacts) {
        const labels = usage.get(fact.id);
        if (!labels?.length) continue;
        out.push({
          code: "incomplete-attached-fact",
          message: `Complete this fact; it is used in ${listFormat.format(labels)}.`,
          targetId: fact.id,
          target: { kind: "gathered-fact", factId: fact.id },
          fieldMessages: factCompleteness(fact).map(incompleteGuidance),
        });
      }
    }
    return out;
  });

export function reviewBoard(board: ArgumentBoard): ReviewIssue[] {
  const issues: ReviewIssue[] = [];
  for (const [field, code, message] of scqaChecks) {
    const slot = board.scqa[field];
    if (!slot.text.trim()) issues.push({ code, message, targetId: slot.id, target: { kind: "scqa", field } });
  }
  const tail = tailIssues(board);
  return issues.length ? issues.concat(tail) : tail.slice();
}
