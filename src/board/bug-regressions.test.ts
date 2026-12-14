import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import {
  applyArgumentBoardCommand,
  createDefaultBoard,
  factCompleteness,
  isGatheredFactComplete,
  readFactAttachments,
  type ArgumentBoard,
  type DataType,
  type GatheredFact,
} from "./argument-board";
import { createArgumentBoardSession, hasTouchedContent } from "./argument-board-session";
import { projectArgumentPreview } from "./argument-preview-projection";
import { parseExportFile } from "./export-file-contract";
import { attachmentAvailability, attachmentCandidates, filterFacts, type FactFilter } from "./fact-library";
import { createLocalDraft, localDraftKey, localDraftOptOutKey } from "./local-draft";
import { buildBoard, commandRecipes, reachableBoard } from "./test-support/board-arbitraries";
import { createWritingExport } from "./writing-export";

const prop = { numRuns: 100 };
const nonEmptyText = fc.string({ minLength: 1, maxLength: 40 }).filter((s) => s.trim().length > 0);
const validUrl = fc
  .tuple(
    fc.constantFrom("http://", "https://"),
    fc.stringMatching(/^[a-z0-9]{1,10}$/),
    fc.constantFrom(".com", ".org", ".edu"),
    fc.stringMatching(/^(\/[a-z0-9_-]{1,8})?$/),
  )
  .map((parts) => parts.join(""));
const invalidUrl = fc.constantFrom("ftp://example.com/a", "javascript:alert(1)", "not-a-url", "mailto:a@b.com", "http://");
const dataTypeArb = fc.constantFrom<DataType>("", "fact", "observation", "example", "estimate");

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    storage: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    },
  };
}

function declaredMermaidNodes(mermaid: string): string[] {
  const ids: string[] = [];
  for (const line of mermaid.split("\n")) {
    const match = /^\s+([A-Za-z0-9_]+)\[/.exec(line);
    if (match?.[1]) ids.push(match[1]);
  }
  return ids;
}

describe("Historical bug regression & invariant property tests", () => {
  // Bug #1 (commit 876a2c2): ID reuse gaps and global uniqueness after arbitrary deletes/adds/duplicates
  test("Bug 876a2c2: IDs remain globally unique across all create/add/duplicate/delete sequences", () => {
    fc.assert(
      fc.property(commandRecipes, (recipes) => {
        const board = buildBoard(recipes);
        const ids = [
          board.scqa.situation.id,
          board.scqa.complication.id,
          board.scqa.question.id,
          board.scqa.answer.id,
          ...board.gatheredFacts.map((f) => f.id),
          ...board.supportingArguments.map((a) => a.id),
        ];
        expect(new Set(ids).size).toBe(ids.length);

        const withArg = applyArgumentBoardCommand(board, { type: "add-supporting-argument" });
        const addedArgId = withArg.supportingArguments.at(-1)!.id;
        expect(ids.includes(addedArgId)).toBe(false);

        const withFact = applyArgumentBoardCommand(board, { type: "create-gathered-fact" });
        const addedFactId = withFact.gatheredFacts.at(-1)!.id;
        expect(ids.includes(addedFactId)).toBe(false);

        if (board.supportingArguments.length > 0) {
          const duped = applyArgumentBoardCommand(board, {
            type: "duplicate-supporting-argument",
            argumentId: board.supportingArguments[0]!.id,
          });
          const dupIds = duped.supportingArguments.map((a) => a.id);
          expect(new Set(dupIds).size).toBe(dupIds.length);
        }
      }),
      prop,
    );
  });

  // Bug #3 (commit 9dbb6ae): Session initial stage must always be "construct" (never "preview")
  test("Bug 9dbb6ae: every new session starts on the construct stage", () => {
    fc.assert(
      fc.property(reachableBoard, (board) => {
        expect(createArgumentBoardSession(board).snapshot().stage).toBe("construct");
        expect(createArgumentBoardSession().snapshot().stage).toBe("construct");
      }),
      { numRuns: 50 },
    );
  });

  // Bug #4 (commit 25f33f8): Local draft cross-tab conflict detection, untouched non-claim, opt-out & timer recovery
  test("Bug 25f33f8: local draft never overwrites external tab writes and respects untouched boards & opt-out", async () => {
    await fc.assert(
      fc.asyncProperty(nonEmptyText, nonEmptyText, async (localTitle, externalTitle) => {
        // Untouched board never claims storage slot on flush
        const untouchedEnv = createMemoryStorage();
        const untouchedDraft = createLocalDraft({ storage: untouchedEnv.storage });
        expect(untouchedDraft.flush()).toBe(true);
        expect(untouchedEnv.map.has(localDraftKey)).toBe(false);

        // External write before flush pauses with conflict and never overwrites external data
        const env = createMemoryStorage();
        const draft = createLocalDraft({ storage: env.storage });
        draft.session.dispatch({ type: "update-title", title: localTitle });
        expect(draft.flush()).toBe(true);

        const otherBoard = applyArgumentBoardCommand(createDefaultBoard(), { type: "update-title", title: externalTitle });
        const otherJson = JSON.stringify(otherBoard);
        env.map.set(localDraftKey, otherJson);

        draft.session.dispatch({ type: "update-title", title: `${localTitle}-2` });
        expect(draft.flush()).toBe(false);
        expect(draft.snapshot().conflict).toBe(true);
        expect(env.map.get(localDraftKey)).toBe(otherJson);

        // Opt-out key is cleared when loading the other draft
        env.map.set(localDraftOptOutKey, "true");
        const loaded = await draft.loadOther(() => true);
        expect(loaded).toBe(true);
        expect(draft.snapshot().conflict).toBe(false);
        expect(draft.session.snapshot().board.title).toBe(externalTitle);
        expect(env.map.has(localDraftOptOutKey)).toBe(false);

        // scheduleSave + undo back to savedBoard clears "Saving locally..."
        draft.session.dispatch({ type: "update-title", title: `${externalTitle}-temp` });
        draft.scheduleSave();
        expect(draft.snapshot().status).toBe("Saving locally...");
        draft.session.undo();
        draft.scheduleSave();
        expect(draft.snapshot().status).toBe("Saved in this browser.");
      }),
      { numRuns: 50 },
    );

    // Default scheduleTimeout path flushes cleanly
    const env = createMemoryStorage();
    const draft = createLocalDraft({ storage: env.storage });
    draft.session.dispatch({ type: "update-title", title: "Timed save" });
    draft.scheduleSave();
    expect(draft.snapshot().status).toBe("Saving locally...");
    await new Promise((r) => setTimeout(r, 280));
    expect(draft.snapshot().status).toBe("Saved in this browser.");
    expect(env.map.has(localDraftKey)).toBe(true);
  });

  // Bug #5 (commit 25f33f8): Fact filter & search agrees with exact logical spec across all 7 fields
  test("Bug 25f33f8: filterFacts preserves order and matches all 7 searchable fields and filter predicates", () => {
    fc.assert(
      fc.property(
        reachableBoard,
        fc.oneof(fc.constant(""), fc.constant("   "), fc.string({ maxLength: 16 })),
        fc.constantFrom<FactFilter>("all", "unused", "incomplete"),
        (board, query, filter) => {
          const used = new Set([
            ...board.scqa.situation.factIds,
            ...board.scqa.complication.factIds,
            ...board.supportingArguments.flatMap((a) => a.factIds),
          ]);
          const terms = query.trim() ? query.trim().toLocaleLowerCase().split(/\s+/) : [];
          const expected = board.gatheredFacts.filter((f) => {
            if (filter === "unused" && used.has(f.id)) return false;
            if (filter === "incomplete" && isGatheredFactComplete(f)) return false;
            if (!terms.length) return true;
            const hay = [f.text, f.evidenceLink, f.descriptiveCitation, f.sourceTitle, f.sourceDate, f.quotation, f.dataType]
              .filter(Boolean)
              .join(" ")
              .toLocaleLowerCase();
            return terms.every((t) => hay.includes(t));
          });
          expect(filterFacts(board, query, filter)).toEqual(expected);
        },
      ),
      prop,
    );
  });

  // Bug #6 (commits 4aac43c & e4f903d): Citation-only facts are complete & export cleanly; invalid URL overrides citation
  test("Bugs 4aac43c & e4f903d: citation-only facts are complete and never emit missing-link markers; invalid URLs stay invalid", () => {
    fc.assert(
      fc.property(nonEmptyText, nonEmptyText, invalidUrl, dataTypeArb, (text, citation, badUrl, dataType) => {
        let board = createDefaultBoard();
        board = applyArgumentBoardCommand(board, { type: "create-gathered-fact" });
        const factId = board.gatheredFacts[0]!.id;
        board = applyArgumentBoardCommand(board, {
          type: "update-gathered-fact",
          factId,
          changes: { text, descriptiveCitation: citation, evidenceLink: "", dataType },
        });
        expect(factCompleteness(board.gatheredFacts[0]!)).toEqual([]);
        expect(isGatheredFactComplete(board.gatheredFacts[0]!)).toBe(true);

        board = applyArgumentBoardCommand(board, { type: "attach-fact", destinationId: "situation", factId });
        expect(board.scqa.situation.factIds).toContain(factId);

        const proj = projectArgumentPreview(board);
        expect(proj.writing.sources[0]!.sourceReferenceStatus).toBe("citation-only");
        expect(createWritingExport(board, "markdown").contents).not.toContain("[Missing or invalid evidence link]");
        expect(createWritingExport(board, "text").contents).not.toContain("[Missing or invalid evidence link]");

        // Malformed non-empty URL must still be flagged invalid-link even with descriptive citation
        const badBoard = applyArgumentBoardCommand(board, {
          type: "update-gathered-fact",
          factId,
          changes: { evidenceLink: badUrl },
        });
        expect(factCompleteness(badBoard.gatheredFacts[0]!)).toContain("invalid-link");
        expect(projectArgumentPreview(badBoard).writing.sources[0]!.sourceReferenceStatus).toBe("invalid-link");
      }),
      prop,
    );
  });

  // Bug #7 (commit 844f1fb) + CE #7: reuse-fact-source copies provenance, clears finding/type/quotation, preserves strict JSON keys
  test("Bug 844f1fb + CE #7: reuse-fact-source copies provenance cleanly with zero undefined own-keys", () => {
    fc.assert(
      fc.property(
        nonEmptyText,
        fc.oneof(fc.constant(""), validUrl),
        fc.option(nonEmptyText, { nil: undefined }),
        fc.option(nonEmptyText, { nil: undefined }),
        fc.option(nonEmptyText, { nil: undefined }),
        fc.option(nonEmptyText, { nil: undefined }),
        dataTypeArb,
        (text, evidenceLink, sourceTitle, sourceDate, descriptiveCitation, quotation, dataType) => {
          let board = applyArgumentBoardCommand(createDefaultBoard(), { type: "create-gathered-fact" });
          const origId = board.gatheredFacts[0]!.id;
          const changes: Partial<GatheredFact> = { text, evidenceLink, dataType };
          if (sourceTitle !== undefined) changes.sourceTitle = sourceTitle;
          if (sourceDate !== undefined) changes.sourceDate = sourceDate;
          if (descriptiveCitation !== undefined) changes.descriptiveCitation = descriptiveCitation;
          if (quotation !== undefined) changes.quotation = quotation;
          board = applyArgumentBoardCommand(board, { type: "update-gathered-fact", factId: origId, changes });

          const next = applyArgumentBoardCommand(board, { type: "reuse-fact-source", factId: origId });
          expect(next.gatheredFacts).toHaveLength(2);
          expect(next.gatheredFacts[0]).toEqual(board.gatheredFacts[0]);

          const reused = next.gatheredFacts[1]!;
          expect(reused.text).toBe("");
          expect(reused.dataType).toBe("");
          expect(reused.quotation).toBeUndefined();
          expect(reused.evidenceLink).toBe(evidenceLink);
          expect(reused.sourceTitle).toBe(sourceTitle);
          expect(reused.sourceDate).toBe(sourceDate);
          expect(reused.descriptiveCitation).toBe(descriptiveCitation);

          // Strict JSON key round-trip (CE #7)
          const roundTripped = JSON.parse(JSON.stringify(reused)) as Record<string, unknown>;
          expect(Object.keys(reused).sort()).toEqual(Object.keys(roundTripped).sort());
        },
      ),
      prop,
    );
  });

  // Bug #8 (commit 3f8e76a): Copy Outline retains Support Mode & omits Reasoning notes; Markdown/Text include notes & hide private planning
  test("Bug 3f8e76a: Copy Outline and Markdown/Text exports enforce Support Mode, Reasoning notes, Draft label, and planning privacy", () => {
    const token = fc.stringMatching(/^[A-Za-z]{6,12}$/);
    fc.assert(
      fc.property(
        token,
        token,
        token,
        token,
        fc.constantFrom("reasoning" as const, "evidence-backed" as const),
        fc.boolean(),
        (argText, noteText, audienceToken, outcomeToken, mode, draft) => {
          fc.pre(audienceToken !== argText && audienceToken !== noteText && outcomeToken !== argText && outcomeToken !== noteText);
          let board = createDefaultBoard();
          board = applyArgumentBoardCommand(board, { type: "update-planning-context", field: "audience", text: `AUD${audienceToken}` });
          board = applyArgumentBoardCommand(board, {
            type: "update-planning-context",
            field: "intendedOutcome",
            text: `OUT${outcomeToken}`,
          });
          board = applyArgumentBoardCommand(board, {
            type: "update-supporting-argument",
            argumentId: "argument-1",
            changes: { text: `ARG${argText}`, mode, objection: `OBJ${noteText}` },
          });

          const outline = createWritingExport(board, "text", { draft, purpose: "outline" }).contents;
          const md = createWritingExport(board, "markdown", { draft }).contents;
          const txt = createWritingExport(board, "text", { draft }).contents;

          const expectedMode = mode === "evidence-backed" ? "Evidence-backed" : "Reasoning / Interpretation";
          expect(outline).toContain(`Support Mode: ${expectedMode}`);
          expect(outline).not.toContain(`OBJ${noteText}`);
          expect(md).toContain(`OBJ${noteText}`);
          expect(txt).toContain(`OBJ${noteText}`);
          for (const out of [outline, md, txt]) {
            expect(out).not.toContain(`AUD${audienceToken}`);
            expect(out).not.toContain(`OUT${outcomeToken}`);
            if (draft) expect(out.split("\n")).toContain("Draft");
            else expect(out.split("\n")).not.toContain("Draft");
          }
        },
      ),
      prop,
    );
  });

  // Bug #9 (commit f3b365a) + CE #3: Mermaid escaping protects against directives, quotes, backticks, HTML, style/classDef (any case)
  test("Bug f3b365a + CE #3: Mermaid node labels escape all hazardous characters and directives case-insensitively", () => {
    const adversarial = fc
      .array(fc.constantFrom('"', "%", "<", ">", "&", "#", "`", "style", "STYLE", "classDef", "CLASSDEF", "%%{init:1}%%", "a", " "), {
        minLength: 1,
        maxLength: 12,
      })
      .map((parts) => parts.join(""));
    fc.assert(
      fc.property(adversarial, (evil) => {
        const board = applyArgumentBoardCommand(createDefaultBoard(), { type: "update-scqa", field: "answer", text: evil });
        const { mermaid } = projectArgumentPreview(board);
        const answerLine = mermaid.split("\n").find((l) => l.trimStart().startsWith('answer["'))!;
        expect(answerLine).toBeDefined();
        const inner = answerLine.slice(answerLine.indexOf('["') + 2, -2);
        expect(inner).not.toMatch(/["%<>`]/);
        expect(inner).not.toMatch(/style|classdef/i);
      }),
      prop,
    );
  });

  // Bug #11 (commit f7cb49c) + CE #2 + CE #3: Mermaid node IDs are case-insensitively unique and never reserved keywords
  test("Bug f7cb49c + CE #2 + CE #3: Mermaid node IDs never collide (including placement IDs) or emit reserved keywords", () => {
    const reserved = new Set("end graph flowchart subgraph direction style classdef class click linkstyle call href default".split(" "));
    const trickyId = fc.constantFrom(
      "end",
      "END",
      "Subgraph",
      "CLASSDEF",
      "call",
      "href",
      "default",
      "a-b",
      "a_b",
      "situation-fact-1-fact-1",
      "complication-fact-1-fact-1",
    );
    fc.assert(
      fc.property(fc.uniqueArray(trickyId, { minLength: 1, maxLength: 6 }), (argIds) => {
        const board: ArgumentBoard = {
          ...createDefaultBoard(),
          gatheredFacts: [{ id: "fact-1", text: "Fact", evidenceLink: "https://example.com", dataType: "fact", touched: true }],
          scqa: {
            situation: { id: "situation", text: "Sit", touched: true, factIds: ["fact-1"] },
            complication: { id: "complication", text: "Comp", touched: true, factIds: ["fact-1"] },
            question: { id: "question", text: "Q", touched: true },
            answer: { id: "answer", text: "A", touched: true },
          },
          supportingArguments: argIds.map((id) => ({
            id,
            text: `Reason ${id}`,
            touched: true,
            mode: "reasoning",
            factIds: ["fact-1"],
          })),
        };
        expect(parseExportFile(JSON.stringify(board)).ok).toBe(true);
        const nodes = declaredMermaidNodes(projectArgumentPreview(board).mermaid);
        const lower = nodes.map((n) => n.toLowerCase());
        expect(new Set(lower).size).toBe(lower.length);
        for (const id of lower) expect(reserved.has(id)).toBe(false);
      }),
      prop,
    );
  });

  // CE #5 & CE #6: Missing destinationId rejected uniformly across create-gathered-fact, attach-fact, readFactAttachments, candidates, availability
  test("CE #5 & CE #6: non-existent destinationId is rejected consistently across write and read APIs", () => {
    fc.assert(
      fc.property(
        reachableBoard,
        fc.string({ minLength: 1, maxLength: 20 }).filter((s) => s !== "situation" && s !== "complication"),
        (board, rawId) => {
          const missingDest = board.supportingArguments.some((a) => a.id === rawId) ? `missing-${rawId}` : rawId;
          expect(applyArgumentBoardCommand(board, { type: "create-gathered-fact", destinationId: missingDest })).toBe(board);
          expect(readFactAttachments(board, missingDest)).toEqual({ label: missingDest, attachedFacts: [], attachableFacts: [] });
          expect(attachmentCandidates(board, missingDest, "")).toEqual([]);
          expect(attachmentAvailability(board, missingDest).available).toEqual([]);
          for (const f of board.gatheredFacts) {
            expect(applyArgumentBoardCommand(board, { type: "attach-fact", destinationId: missingDest, factId: f.id })).toBe(board);
          }
        },
      ),
      prop,
    );
  });

  // CE #8: hasTouchedContent reflects structural argument add/delete and reasoning notes even if touched is false
  test("CE #8: hasTouchedContent detects structural argument changes and non-empty reasoning notes", () => {
    const noteField = fc.constantFrom("connection" as const, "assumptions" as const, "objection" as const, "weakensClaim" as const);
    fc.assert(
      fc.property(noteField, nonEmptyText, (field, text) => {
        const fresh = createDefaultBoard();
        expect(hasTouchedContent(fresh)).toBe(false);
        expect(hasTouchedContent(applyArgumentBoardCommand(fresh, { type: "add-supporting-argument" }))).toBe(true);
        expect(hasTouchedContent(applyArgumentBoardCommand(fresh, { type: "delete-supporting-argument", argumentId: "argument-1" }))).toBe(
          true,
        );
        const withNote: ArgumentBoard = {
          ...fresh,
          supportingArguments: [{ ...fresh.supportingArguments[0]!, touched: false, [field]: text }],
        };
        expect(hasTouchedContent(withNote)).toBe(true);
      }),
      { numRuns: 40 },
    );
  });

  // CE #12: No-op update-* commands return identical board reference and preserve undo/redo stacks
  test("CE #12: no-op update commands preserve board identity and never wipe redo stack", () => {
    fc.assert(
      fc.property(nonEmptyText, nonEmptyText, (v1, v2) => {
        fc.pre(v1 !== v2);
        const session = createArgumentBoardSession();
        session.dispatch({ type: "update-title", title: v1 });
        session.dispatch({ type: "update-planning-context", field: "audience", text: v1 });
        session.dispatch({ type: "update-scqa", field: "question", text: v1 });
        session.dispatch({ type: "update-supporting-argument", argumentId: "argument-1", changes: { text: v1 } });
        session.dispatch({ type: "create-gathered-fact" });
        const fid = session.snapshot().board.gatheredFacts[0]!.id;
        session.dispatch({ type: "update-gathered-fact", factId: fid, changes: { text: v1 } });
        session.dispatch({ type: "update-title", title: v2 });
        session.undo();
        expect(session.snapshot().canRedo).toBe(true);
        const before = session.snapshot().board;

        session.dispatch({ type: "update-title", title: v1 });
        session.dispatch({ type: "update-planning-context", field: "audience", text: v1 });
        session.dispatch({ type: "update-scqa", field: "question", text: v1 });
        session.dispatch({ type: "update-supporting-argument", argumentId: "argument-1", changes: { text: v1 } });
        session.dispatch({ type: "update-gathered-fact", factId: fid, changes: { text: v1 } });

        expect(session.snapshot().board).toBe(before);
        expect(session.snapshot().canRedo).toBe(true);
      }),
      { numRuns: 50 },
    );
  });
});
