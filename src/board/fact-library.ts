import {
  factCompleteness,
  factUsageLabels,
  getDestFactIds,
  indexArgs,
  indexFacts,
  indexUsage,
  type ArgumentBoard,
  type FactDestinationId,
  type FactIncompleteReason,
  type GatheredFact,
} from "./argument-board";

export type FactFilter = "all" | "unused" | "incomplete";
export type AttachmentCandidateStatus = "attached" | "incomplete" | "available";

const guidanceText: Record<FactIncompleteReason, string> = {
  "needs-text": "Add fact text.",
  "needs-link": "Add an evidence link or descriptive citation.",
  "invalid-link": "Use a valid http:// or https:// evidence link.",
};
const searchCache = new WeakMap<GatheredFact, string>();
const haystack = (f: GatheredFact) => {
  let t = searchCache.get(f);
  if (t === undefined) {
    t = [f.text, f.evidenceLink, f.descriptiveCitation, f.sourceTitle, f.sourceDate, f.quotation, f.dataType]
      .filter(Boolean)
      .join(" ")
      .toLocaleLowerCase();
    searchCache.set(f, t);
  }
  return t;
};

export function filterFacts(board: ArgumentBoard, query: string, filter: FactFilter): GatheredFact[] {
  const trimmed = query.trim();
  if (!trimmed && filter === "all") return board.gatheredFacts.slice();
  const terms = trimmed ? trimmed.toLocaleLowerCase().split(/\s+/) : [];
  const usage = filter === "unused" ? indexUsage(board) : undefined;
  const completeIds = filter === "incomplete" ? indexFacts(board.gatheredFacts).completeIds : undefined;
  return board.gatheredFacts.filter(
    (f) => !usage?.has(f.id) && !completeIds?.has(f.id) && (!terms.length || terms.every((t) => haystack(f).includes(t))),
  );
}
export const incompleteGuidance = (reason: FactIncompleteReason): string => guidanceText[reason];
export const usedFactCount = (board: ArgumentBoard): number => indexUsage(board).size;
export function destinationNeedsCompleteFact(board: ArgumentBoard, destinationId: FactDestinationId): boolean {
  const pos = indexArgs(board.supportingArguments).get(destinationId);
  const arg = pos === undefined ? undefined : board.supportingArguments[pos];
  return arg?.mode === "evidence-backed" && !arg.factIds.some((id) => indexFacts(board.gatheredFacts).completeIds.has(id));
}
export function describeFact(board: ArgumentBoard, fact: GatheredFact) {
  const incomplete = factCompleteness(fact);
  const pos = indexFacts(board.gatheredFacts).factPos.get(fact.id);
  return {
    number: (pos !== undefined && board.gatheredFacts[pos] === fact ? pos : board.gatheredFacts.indexOf(fact)) + 1,
    usage: factUsageLabels(board, fact.id),
    incomplete,
    guidance: incomplete.map(incompleteGuidance),
  };
}
export function attachmentCandidates(board: ArgumentBoard, destinationId: FactDestinationId, query: string) {
  const destIds = getDestFactIds(board, destinationId);
  if (!destIds) return [];
  const attached = new Set(destIds);
  return filterFacts(board, query, "all").map((fact) => {
    const desc = describeFact(board, fact);
    const status: AttachmentCandidateStatus = attached.has(fact.id) ? "attached" : desc.incomplete.length ? "incomplete" : "available";
    return { fact, status, ...desc };
  });
}
export function attachmentAvailability(board: ArgumentBoard, destinationId: FactDestinationId) {
  const destIds = getDestFactIds(board, destinationId);
  const { completeFacts, incompleteFacts, completeIds } = indexFacts(board.gatheredFacts);
  const attachedIds = new Set(destIds ?? []);
  let attachedComplete = 0;
  for (const id of attachedIds) if (completeIds.has(id)) attachedComplete += 1;
  const availableCount = destIds ? completeFacts.length - attachedComplete : 0;
  const unfinished = incompleteFacts.find((f) => !attachedIds.has(f.id));
  const allCompleteAttached = availableCount === 0 && attachedComplete > 0;
  const message = unfinished
    ? `${allCompleteAttached ? "All complete facts are already attached here. " : ""}Finish an incomplete fact to attach it.`
    : !board.gatheredFacts.length
      ? "No facts gathered yet. Create a fact here to start gathering evidence."
      : availableCount > 0
        ? "Choose a gathered fact to attach it here."
        : allCompleteAttached
          ? "All complete facts are already attached here."
          : "The gathered facts are already attached here. Complete them below or create another fact.";
  return {
    get available() {
      return destIds ? completeFacts.filter((f) => !attachedIds.has(f.id)) : [];
    },
    message,
    unfinished,
  };
}
export function factDeletionImpact(board: ArgumentBoard, factId: string) {
  const index = indexFacts(board.gatheredFacts).factPos.get(factId);
  return index === undefined
    ? undefined
    : { usage: factUsageLabels(board, factId), nextFocusFactId: board.gatheredFacts[index + 1]?.id ?? board.gatheredFacts[index - 1]?.id };
}
