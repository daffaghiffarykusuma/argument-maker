import {
  factCompleteness,
  indexFacts,
  isValidEvidenceLink,
  memoBy,
  type ArgumentBoard,
  type DataType,
  type FactIncompleteReason,
  type GatheredFact,
} from "./argument-board";

export type ArgumentPreviewFact = {
  id: string;
  text: string;
  label: string;
  evidenceLink: string;
  descriptiveCitation?: string;
  sourceReferenceStatus: "valid-link" | "citation-only" | "invalid-link" | "missing";
  dataType: DataType;
  formattedDataType: string;
  markers: string[];
};
export type ArgumentPreviewChainItem = { id: string; label: string; text: string; facts: ArgumentPreviewFact[] };
export type ArgumentPreviewArgument = ArgumentPreviewChainItem & { supportMode: string };
export type ArgumentPreviewEvidenceGroup = { id: string; label: string; facts: ArgumentPreviewFact[] };
export type WritingSection = {
  label: string;
  text: string;
  supportMode?: string;
  facts: Array<{ text: string; citation: number; markers: string[] }>;
  notes: Array<{ label: string; text: string }>;
};
export type WritingDocument = {
  title: string;
  sections: WritingSection[];
  sources: Array<GatheredFact & Pick<ArgumentPreviewFact, "sourceReferenceStatus" | "formattedDataType"> & { citation: number }>;
};
export type ArgumentPreviewProjection = {
  chain: ArgumentPreviewChainItem[];
  arguments: ArgumentPreviewArgument[];
  evidenceGroups: ArgumentPreviewEvidenceGroup[];
  mermaid: string;
  writing: WritingDocument;
};

const reasonMarkers: Record<FactIncompleteReason, string> = {
  "needs-text": "[Needs fact text]",
  "needs-link": "[Needs evidence link or descriptive citation]",
  "invalid-link": "[Invalid evidence link]",
};
const dataTypeLabels: Record<DataType, string> = {
  "": "Unspecified",
  fact: "Fact",
  observation: "Observation",
  example: "Example",
  estimate: "Estimate",
};
const noteFields = [
  ["connection", "How this supports the answer"],
  ["assumptions", "Assumptions"],
  ["objection", "Possible objection"],
  ["weakensClaim", "What would weaken the claim"],
] as const;
const reservedMermaidIds = "end graph flowchart subgraph direction style classdef class click linkstyle call href default".split(" ");
const factCache = new WeakMap<object, unknown>();
const projCache = new WeakMap<ArgumentBoard, { key: string; body: ReturnType<typeof projectBody>; proj: ArgumentPreviewProjection }>();
const bodyCache = new WeakMap<object, unknown>();
const escapeMermaid = (label: string) => label.replace(/["%<>&#`]|style|classDef/gi, (v) => `#${v.codePointAt(0)};${v.slice(1)}`);

const projectFact = (fact: GatheredFact): ArgumentPreviewFact =>
  memoBy(factCache, [fact], () => {
    const markers = factCompleteness(fact).map((r) => reasonMarkers[r]);
    const text = fact.text.trim();
    const content = text ? (markers.length ? `${text} ${markers.join(" ")}` : text) : markers.join(" ");
    const formattedDataType = dataTypeLabels[fact.dataType];
    const sourceReferenceStatus = isValidEvidenceLink(fact.evidenceLink)
      ? "valid-link"
      : fact.evidenceLink.trim()
        ? "invalid-link"
        : fact.descriptiveCitation?.trim()
          ? "citation-only"
          : "missing";
    return {
      id: fact.id,
      text: fact.text,
      label: fact.dataType ? `${formattedDataType}: ${content}` : content,
      evidenceLink: fact.evidenceLink,
      descriptiveCitation: fact.descriptiveCitation,
      sourceReferenceStatus,
      dataType: fact.dataType,
      formattedDataType,
      markers,
    };
  });

const projectBody = (board: ArgumentBoard) =>
  memoBy(bodyCache, [board.gatheredFacts, board.supportingArguments, board.scqa.situation.factIds, board.scqa.complication.factIds], () => {
    const { factsById } = indexFacts(board.gatheredFacts);
    const forIds = (ids: string[]) => ids.flatMap((id) => (factsById.has(id) ? [projectFact(factsById.get(id)!)] : []));
    const sitFacts = forIds(board.scqa.situation.factIds);
    const compFacts = forIds(board.scqa.complication.factIds);
    const argumentsView: ArgumentPreviewArgument[] = [];
    const evidenceGroups: ArgumentPreviewEvidenceGroup[] = [];
    const argSections: WritingSection[] = [];
    if (sitFacts.length) evidenceGroups.push({ id: "situation", label: "Situation", facts: sitFacts });
    if (compFacts.length) evidenceGroups.push({ id: "complication", label: "Complication", facts: compFacts });

    const sources: WritingDocument["sources"] = [];
    const citationById = new Map<string, number>();
    const cite = (fact: ArgumentPreviewFact) => {
      let citation = citationById.get(fact.id);
      if (citation === undefined) {
        citation = sources.length + 1;
        citationById.set(fact.id, citation);
        sources.push({
          ...factsById.get(fact.id)!,
          citation,
          sourceReferenceStatus: fact.sourceReferenceStatus,
          formattedDataType: fact.formattedDataType,
        });
      }
      return { text: fact.text, citation, markers: fact.markers };
    };
    const sitCitations = sitFacts.map(cite);
    const compCitations = compFacts.map(cite);
    board.supportingArguments.forEach((a, i) => {
      if (!a.text.trim() && !a.touched && !a.factIds.length) return;
      const facts = forIds(a.factIds);
      const label = `Supporting Argument ${i + 1}`;
      const supportMode = a.mode === "evidence-backed" ? "Evidence-backed" : "Reasoning / Interpretation";
      argumentsView.push({ id: a.id, label, text: a.text, supportMode, facts });
      if (facts.length) evidenceGroups.push({ id: a.id, label, facts });
      argSections.push({
        label,
        text: a.text,
        supportMode,
        facts: facts.map(cite),
        notes: noteFields.flatMap(([f, l]) => (a[f]?.trim() ? [{ label: l, text: a[f]! }] : [])),
      });
    });

    const tailLines: string[] = [];
    const scqa = ["situation", "complication", "question", "answer"];
    const entityIds = new Map(scqa.map((id) => [id, id]));
    const usedLower = new Set([...reservedMermaidIds, ...scqa]);
    const allocate = (raw: string) => {
      const base = raw.replace(/[^a-zA-Z0-9_]/g, "_");
      let id = base;
      for (let suffix = 2; usedLower.has(id.toLowerCase()); suffix++) id = `${base}_${suffix}`;
      usedLower.add(id.toLowerCase());
      return id;
    };
    const entityId = (id: string) => {
      let nodeId = entityIds.get(id);
      if (nodeId === undefined) {
        nodeId = allocate(id);
        entityIds.set(id, nodeId);
      }
      return nodeId;
    };
    const addFacts = (destId: string, facts: ArgumentPreviewFact[]) => {
      const parent = entityId(destId);
      facts.forEach((f, i) => {
        const placement = allocate(`${destId}-fact-${i + 1}-${f.id}`);
        tailLines.push(`  ${placement}["${escapeMermaid(f.label)}"]`, `  ${parent} --> ${placement}`);
      });
    };
    addFacts("situation", sitFacts);
    addFacts("complication", compFacts);
    for (const arg of argumentsView) {
      tailLines.push(`  ${entityId(arg.id)}["${escapeMermaid(arg.text || arg.label)}"]`, `  answer --> ${entityId(arg.id)}`);
      addFacts(arg.id, arg.facts);
    }
    return {
      sitFacts,
      compFacts,
      argumentsView,
      evidenceGroups,
      sources,
      sitCitations,
      compCitations,
      argSections,
      mermaidTail: tailLines.join("\n"),
    };
  });

export function projectArgumentPreview(board: ArgumentBoard): ArgumentPreviewProjection {
  const body = projectBody(board);
  const { situation, complication, question, answer } = board.scqa;
  const key = `${board.title}\0${situation.text}\0${complication.text}\0${question.text}\0${answer.text}`;
  const hit = projCache.get(board);
  if (hit && hit.body === body && hit.key === key) return hit.proj;
  const header = `flowchart TD\n  situation["${escapeMermaid(situation.text || "Situation")}"]\n  complication["${escapeMermaid(complication.text || "Complication")}"]\n  question["${escapeMermaid(question.text || "Question")}"]\n  answer["${escapeMermaid(answer.text || "Answer")}"]\n  situation --> complication\n  complication --> question\n  question --> answer`;
  const scqaRows = [
    ["situation", "Situation", situation.text, body.sitFacts, body.sitCitations],
    ["complication", "Complication", complication.text, body.compFacts, body.compCitations],
    ["question", "Question", question.text, [], []],
    ["answer", "Answer", answer.text, [], []],
  ] as const;
  const proj: ArgumentPreviewProjection = {
    chain: scqaRows.map(([id, label, text, facts]) => ({ id, label, text, facts: [...facts] })),
    arguments: body.argumentsView,
    evidenceGroups: body.evidenceGroups,
    mermaid: body.mermaidTail ? `${header}\n${body.mermaidTail}` : header,
    writing: {
      title: board.title.trim() || "Untitled argument",
      sections: [...scqaRows.map(([, label, text, , facts]) => ({ label, text, facts: [...facts], notes: [] })), ...body.argSections],
      sources: body.sources,
    },
  };
  projCache.set(board, { key, body, proj });
  return proj;
}
