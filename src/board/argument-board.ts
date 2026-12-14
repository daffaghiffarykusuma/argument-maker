export type SupportMode = "reasoning" | "evidence-backed";
export type DataType = "" | "fact" | "observation" | "example" | "estimate";
export type FactIncompleteReason = "needs-text" | "needs-link" | "invalid-link";
export type FactDestinationId = "situation" | "complication" | string;
export type TextSlot = { id: string; text: string; touched: boolean };
export type FactTextSlot = TextSlot & { factIds: string[] };
export type GatheredFact = TextSlot & {
  evidenceLink: string;
  dataType: DataType;
  descriptiveCitation?: string;
  sourceTitle?: string;
  sourceDate?: string;
  quotation?: string;
};
export type SupportingArgument = FactTextSlot & {
  mode: SupportMode;
  connection?: string;
  assumptions?: string;
  objection?: string;
  weakensClaim?: string;
};
export type ArgumentBoard = {
  schemaVersion: 2;
  appName: "Argument Maker";
  title: string;
  audience?: string;
  intendedOutcome?: string;
  createdAt: string;
  updatedAt: string;
  gatheredFacts: GatheredFact[];
  scqa: { situation: FactTextSlot; complication: FactTextSlot; question: TextSlot; answer: TextSlot };
  supportingArguments: SupportingArgument[];
};
export type ArgumentBoardCommand =
  | { type: "update-title"; title: string }
  | { type: "update-planning-context"; field: "audience" | "intendedOutcome"; text: string }
  | { type: "update-scqa"; field: keyof ArgumentBoard["scqa"]; text: string }
  | {
      type: "update-supporting-argument";
      argumentId: string;
      changes: Partial<Pick<SupportingArgument, "text" | "mode" | "connection" | "assumptions" | "objection" | "weakensClaim">>;
    }
  | { type: "add-supporting-argument" }
  | { type: "delete-supporting-argument" | "duplicate-supporting-argument"; argumentId: string }
  | { type: "move-supporting-argument"; argumentId: string; direction: "up" | "down" }
  | { type: "create-gathered-fact"; evidenceLink?: string; destinationId?: FactDestinationId }
  | { type: "reuse-fact-source" | "delete-gathered-fact"; factId: string }
  | {
      type: "update-gathered-fact";
      factId: string;
      changes: Partial<
        Pick<GatheredFact, "text" | "evidenceLink" | "dataType" | "descriptiveCitation" | "sourceTitle" | "sourceDate" | "quotation">
      >;
    }
  | { type: "move-gathered-fact"; factId: string; direction: "up" | "down" }
  | { type: "attach-fact" | "detach-fact"; destinationId: FactDestinationId; factId: string }
  | { type: "move-attached-fact"; destinationId: FactDestinationId; factId: string; direction: "up" | "down" };

const slot = (id: string): TextSlot => ({ id, text: "", touched: false });
const factSlot = (id: string): FactTextSlot => ({ ...slot(id), factIds: [] });
const supportingArg = (id: string): SupportingArgument => ({ ...factSlot(id), mode: "reasoning" });
const newFact = (id: string, evidenceLink: string): GatheredFact => ({ id, text: "", touched: true, evidenceLink, dataType: "" });
const touch = (b: ArgumentBoard, now: Date): ArgumentBoard => ({ ...b, updatedAt: now.toISOString() });
const removeAt = <T>(arr: T[], idx = -1) => (idx < 0 || idx >= arr.length ? arr : arr.toSpliced(idx, 1));
const moveAt = <T>(arr: T[], idx = -1, dir: "up" | "down" = "up") => {
  const to = dir === "up" ? idx - 1 : idx + 1;
  if (idx < 0 || to < 0 || to >= arr.length) return arr;
  const next = arr.slice();
  [next[idx], next[to]] = [next[to]!, next[idx]!];
  return next;
};
const patchItem = <T extends TextSlot>(arr: T[], idx: number | undefined, changes: Partial<NoInfer<T>>): T[] => {
  const cur = idx === undefined ? undefined : arr[idx];
  if (!cur) return arr;
  for (const [k, v] of Object.entries(changes)) if (v !== cur[k as keyof T]) return arr.with(idx!, { ...cur, ...changes, touched: true });
  return cur.touched ? arr : arr.with(idx!, { ...cur, ...changes, touched: true });
};

export function createDefaultBoard(now = new Date()): ArgumentBoard {
  const ts = now.toISOString();
  return {
    schemaVersion: 2,
    appName: "Argument Maker",
    title: "",
    createdAt: ts,
    updatedAt: ts,
    gatheredFacts: [],
    scqa: { situation: factSlot("situation"), complication: factSlot("complication"), question: slot("question"), answer: slot("answer") },
    supportingArguments: [supportingArg("argument-1")],
  };
}

export function applyArgumentBoardCommand(board: ArgumentBoard, cmd: ArgumentBoardCommand, now = new Date()): ArgumentBoard {
  const withArgs = (supportingArguments: SupportingArgument[]) =>
    supportingArguments === board.supportingArguments ? board : touch({ ...board, supportingArguments }, now);
  const withFacts = (gatheredFacts: GatheredFact[]) =>
    gatheredFacts === board.gatheredFacts ? board : touch({ ...board, gatheredFacts }, now);
  if (cmd.type === "update-title") return board.title === cmd.title ? board : touch({ ...board, title: cmd.title }, now);
  if (cmd.type === "update-planning-context")
    return board[cmd.field] === cmd.text ? board : touch({ ...board, [cmd.field]: cmd.text }, now);
  if (cmd.type === "update-scqa") {
    const cur = board.scqa[cmd.field];
    return cur.text === cmd.text && cur.touched
      ? board
      : touch({ ...board, scqa: { ...board.scqa, [cmd.field]: { ...cur, text: cmd.text, touched: true } } }, now);
  }
  if (cmd.type === "update-supporting-argument")
    return withArgs(patchItem(board.supportingArguments, indexArgs(board.supportingArguments).get(cmd.argumentId), cmd.changes));
  if (cmd.type === "add-supporting-argument") return withArgs([...board.supportingArguments, supportingArg(nextId("argument", board))]);
  if (cmd.type === "delete-supporting-argument")
    return withArgs(removeAt(board.supportingArguments, indexArgs(board.supportingArguments).get(cmd.argumentId)));
  if (cmd.type === "move-supporting-argument")
    return withArgs(moveAt(board.supportingArguments, indexArgs(board.supportingArguments).get(cmd.argumentId), cmd.direction));
  if (cmd.type === "duplicate-supporting-argument") {
    const idx = indexArgs(board.supportingArguments).get(cmd.argumentId);
    if (idx === undefined) return board;
    const orig = board.supportingArguments[idx]!;
    return withArgs(board.supportingArguments.toSpliced(idx + 1, 0, { ...orig, id: copyId(orig.id, board), factIds: [...orig.factIds] }));
  }
  if (cmd.type === "create-gathered-fact") {
    if (cmd.destinationId !== undefined && !getDestFactIds(board, cmd.destinationId)) return board;
    const id = nextId("fact", board);
    const next = { ...board, gatheredFacts: [...board.gatheredFacts, newFact(id, cmd.evidenceLink ?? "")] };
    return touch(cmd.destinationId === undefined ? next : patchDest(next, cmd.destinationId, (ids) => [...ids, id]), now);
  }
  if (cmd.type === "reuse-fact-source") {
    const src = indexFacts(board.gatheredFacts).factsById.get(cmd.factId);
    if (!src) return board;
    const fact: GatheredFact = newFact(nextId("fact", board), src.evidenceLink);
    for (const k of ["sourceTitle", "sourceDate", "descriptiveCitation"] as const) if (src[k] !== undefined) fact[k] = src[k];
    return withFacts([...board.gatheredFacts, fact]);
  }
  if (cmd.type === "update-gathered-fact")
    return withFacts(patchItem(board.gatheredFacts, indexFacts(board.gatheredFacts).factPos.get(cmd.factId), cmd.changes));
  if (cmd.type === "move-gathered-fact")
    return withFacts(moveAt(board.gatheredFacts, indexFacts(board.gatheredFacts).factPos.get(cmd.factId), cmd.direction));
  if (cmd.type === "delete-gathered-fact") {
    const gatheredFacts = removeAt(board.gatheredFacts, indexFacts(board.gatheredFacts).factPos.get(cmd.factId));
    if (gatheredFacts === board.gatheredFacts) return board;
    const drop = (ids: string[]) => (ids.includes(cmd.factId) ? ids.filter((id) => id !== cmd.factId) : ids);
    const sit = drop(board.scqa.situation.factIds);
    const comp = drop(board.scqa.complication.factIds);
    const scqa =
      sit === board.scqa.situation.factIds && comp === board.scqa.complication.factIds
        ? board.scqa
        : {
            ...board.scqa,
            situation: { ...board.scqa.situation, factIds: sit },
            complication: { ...board.scqa.complication, factIds: comp },
          };
    return touch(
      {
        ...board,
        gatheredFacts,
        scqa,
        supportingArguments: board.supportingArguments.map((a) => {
          const factIds = drop(a.factIds);
          return factIds === a.factIds ? a : { ...a, factIds };
        }),
      },
      now,
    );
  }
  if (cmd.type === "attach-fact")
    return indexFacts(board.gatheredFacts).completeIds.has(cmd.factId)
      ? touchDest(board, cmd.destinationId, (ids) => (ids.includes(cmd.factId) ? ids : [...ids, cmd.factId]), now)
      : board;
  if (cmd.type === "detach-fact") return touchDest(board, cmd.destinationId, (ids) => removeAt(ids, ids.indexOf(cmd.factId)), now);
  if (cmd.type === "move-attached-fact")
    return touchDest(board, cmd.destinationId, (ids) => moveAt(ids, ids.indexOf(cmd.factId), cmd.direction), now);
  return board;
}

const completenessCache = new WeakMap<object, readonly FactIncompleteReason[]>();
export function factCompleteness(fact: Pick<GatheredFact, "text" | "evidenceLink" | "descriptiveCitation">): FactIncompleteReason[] {
  let cached = completenessCache.get(fact);
  if (!cached) {
    const reasons: FactIncompleteReason[] = [];
    if (!fact.text.trim()) reasons.push("needs-text");
    if (!fact.evidenceLink.trim()) {
      if (!fact.descriptiveCitation?.trim()) reasons.push("needs-link");
    } else if (!isValidEvidenceLink(fact.evidenceLink)) reasons.push("invalid-link");
    cached = reasons;
    completenessCache.set(fact, cached);
  }
  return [...cached];
}
export const isGatheredFactComplete = (f: Pick<GatheredFact, "text" | "evidenceLink" | "descriptiveCitation">) =>
  factCompleteness(f).length === 0;

const linkValidity = new Map<string, boolean>();
export function isValidEvidenceLink(value: string): boolean {
  let valid = linkValidity.get(value);
  if (valid === undefined) {
    try {
      const { protocol } = new URL(value);
      valid = protocol === "http:" || protocol === "https:";
    } catch {
      valid = false;
    }
    if (linkValidity.size >= 2000) linkValidity.clear();
    linkValidity.set(value, valid);
  }
  return valid;
}

export function memoBy<T>(root: WeakMap<object, unknown>, keys: readonly object[], compute: () => T): T {
  let map = root;
  for (let i = 0; i < keys.length - 1; i++) {
    let next = map.get(keys[i]!) as WeakMap<object, unknown> | undefined;
    if (!next) {
      next = new WeakMap();
      map.set(keys[i]!, next);
    }
    map = next;
  }
  const last = keys[keys.length - 1]!;
  let value = map.get(last) as T | undefined;
  if (value === undefined) {
    value = compute();
    map.set(last, value);
  }
  return value;
}

const factsCache = new WeakMap<object, unknown>();
const argIndexCache = new WeakMap<object, unknown>();
const usageCache = new WeakMap<object, unknown>();

export const indexFacts = (facts: GatheredFact[]) =>
  memoBy(factsCache, [facts], () => {
    const factsById = new Map<string, GatheredFact>();
    const factPos = new Map<string, number>();
    const completeFacts: GatheredFact[] = [];
    const incompleteFacts: GatheredFact[] = [];
    const completeIds = new Set<string>();
    for (let i = 0; i < facts.length; i++) {
      const f = facts[i]!;
      if (!factsById.has(f.id)) {
        factsById.set(f.id, f);
        factPos.set(f.id, i);
      }
      if (isGatheredFactComplete(f)) {
        completeFacts.push(f);
        completeIds.add(f.id);
      } else incompleteFacts.push(f);
    }
    return { factsById, factPos, completeFacts, incompleteFacts, completeIds };
  });

export const indexArgs = (args: SupportingArgument[]) =>
  memoBy(argIndexCache, [args], () => {
    const map = new Map<string, number>();
    for (let i = 0; i < args.length; i++) if (!map.has(args[i]!.id)) map.set(args[i]!.id, i);
    return map;
  });

export const indexUsage = (board: ArgumentBoard) =>
  memoBy(usageCache, [board.supportingArguments, board.scqa.situation.factIds, board.scqa.complication.factIds], () => {
    const usage = new Map<string, string[]>();
    const add = (label: string, ids: string[]) => {
      const seen = ids.length > 1 ? new Set<string>() : undefined;
      for (const id of ids) {
        if (seen) {
          if (seen.has(id)) continue;
          seen.add(id);
        }
        const list = usage.get(id);
        if (list) list.push(label);
        else usage.set(id, [label]);
      }
    };
    add("Situation", board.scqa.situation.factIds);
    add("Complication", board.scqa.complication.factIds);
    for (let i = 0; i < board.supportingArguments.length; i++) add(`Supporting Argument ${i + 1}`, board.supportingArguments[i]!.factIds);
    return usage;
  });

export function getDestFactIds(board: ArgumentBoard, destId: FactDestinationId): string[] | undefined {
  if (destId === "situation" || destId === "complication") return board.scqa[destId].factIds;
  const pos = indexArgs(board.supportingArguments).get(destId);
  return pos === undefined ? undefined : board.supportingArguments[pos]!.factIds;
}
export function readFactAttachments(board: ArgumentBoard, destinationId: FactDestinationId) {
  const factIds = getDestFactIds(board, destinationId);
  const label = destinationLabel(board, destinationId);
  if (!factIds) return { label, attachedFacts: [] as GatheredFact[], attachableFacts: [] as GatheredFact[] };
  const attachedIds = new Set(factIds);
  const { factsById, completeFacts } = indexFacts(board.gatheredFacts);
  return {
    label,
    attachedFacts: factIds.flatMap((id) => (factsById.has(id) ? [factsById.get(id)!] : [])),
    attachableFacts: completeFacts.filter((f) => !attachedIds.has(f.id)),
  };
}
export function destinationLabel(board: ArgumentBoard, destinationId: FactDestinationId): string {
  if (destinationId === "situation") return "Situation";
  if (destinationId === "complication") return "Complication";
  const pos = indexArgs(board.supportingArguments).get(destinationId);
  return pos === undefined ? destinationId : `Supporting Argument ${pos + 1}`;
}
export const factUsageLabels = (board: ArgumentBoard, factId: string): string[] => [...(indexUsage(board).get(factId) ?? [])];

function patchDest(board: ArgumentBoard, destId: FactDestinationId, fn: (ids: string[]) => string[]): ArgumentBoard {
  if (destId === "situation" || destId === "complication") {
    const cur = board.scqa[destId];
    const factIds = fn(cur.factIds);
    return factIds === cur.factIds ? board : { ...board, scqa: { ...board.scqa, [destId]: { ...cur, factIds } } };
  }
  const idx = indexArgs(board.supportingArguments).get(destId);
  if (idx === undefined) return board;
  const arg = board.supportingArguments[idx]!;
  const factIds = fn(arg.factIds);
  return factIds === arg.factIds ? board : { ...board, supportingArguments: board.supportingArguments.with(idx, { ...arg, factIds }) };
}
const touchDest = (b: ArgumentBoard, dest: FactDestinationId, fn: (ids: string[]) => string[], now: Date) => {
  const next = patchDest(b, dest, fn);
  return next === b ? b : touch(next, now);
};

const scqaIds = new Set(["situation", "complication", "question", "answer"]);
const hasBoardId = (b: ArgumentBoard, id: string) =>
  scqaIds.has(id) || indexFacts(b.gatheredFacts).factsById.has(id) || indexArgs(b.supportingArguments).has(id);
function nextId(prefix: string, b: ArgumentBoard): string {
  let i = 1;
  while (hasBoardId(b, `${prefix}-${i}`)) i += 1;
  return `${prefix}-${i}`;
}
function copyId(base: string, b: ArgumentBoard): string {
  let candidate = `${base}-copy`;
  for (let i = 2; hasBoardId(b, candidate); i += 1) candidate = `${base}-copy-${i}`;
  return candidate;
}
