import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import type { ArgumentBoard } from "./argument-board";
import { createExportFile, parseExportFile } from "./export-file-contract";
import { createLocalDraft, localDraftKey } from "./local-draft";
import { reachableBoard } from "./test-support/board-arbitraries";
import { readEveryModel } from "./test-support/read-models";

// Fuzz tests: a .argument.json file or a stored draft can hold anything. Opening one must never
// throw, and any board the importer accepts must render, review, export and save.

const rejections = new Set([
  "This is not a readable Argument Board file.",
  "This Argument Board file is missing required data.",
  "Unsupported Argument Board file version.",
]);

function openUntrusted(contents: string) {
  const result = parseExportFile(contents);
  if (!result.ok) {
    expect(rejections.has(result.message)).toBe(true);
    return result;
  }
  readEveryModel(result.board);
  const saved = createExportFile(result.board).contents;
  expect(parseExportFile(saved)).toEqual(result);
  return result;
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Mutation = { path: number[]; kind: "delete" | "replace" | "duplicate" | "swap"; value: Json };

const mutation: fc.Arbitrary<Mutation> = fc.record({
  path: fc.array(fc.nat(), { minLength: 1, maxLength: 5 }),
  kind: fc.constantFrom("delete", "replace", "duplicate", "swap"),
  value: fc.oneof(
    fc.jsonValue() as fc.Arbitrary<Json>,
    fc.constantFrom<Json>("", " ", "situation", "fact-1", "argument-1", "__proto__", "reasoning", "evidence-backed", "fact", true, 2),
  ),
});

/** Follows positions through objects and arrays, then damages the value it reaches. */
function mutate(root: Json, { path, kind, value }: Mutation): Json {
  const copy = structuredClone(root);
  let parent: Json = copy;
  for (let depth = 0; depth < path.length; depth++) {
    if (parent === null || typeof parent !== "object") return copy;
    const keys: Array<string | number> = Array.isArray(parent) ? parent.map((_, index) => index) : Object.keys(parent);
    if (!keys.length) return copy;
    const key = keys[path[depth]! % keys.length]!;
    const container = parent as Record<string | number, Json>;
    const child = container[key]!;
    const last = depth === path.length - 1 || child === null || typeof child !== "object";
    if (!last) {
      parent = child;
      continue;
    }
    if (kind === "delete") {
      if (Array.isArray(parent)) parent.splice(key as number, 1);
      else delete container[key];
    } else if (kind === "duplicate" && Array.isArray(parent)) {
      parent.splice(key as number, 0, structuredClone(child));
    } else if (kind === "swap" && keys.length > 1) {
      const other = keys[(path[depth]! + 1) % keys.length]!;
      [container[key], container[other]] = [container[other]!, child];
    } else {
      container[key] = value;
    }
    return copy;
  }
  return copy;
}

describe("opening an untrusted board file", () => {
  test("never throws on arbitrary text", () => {
    fc.assert(fc.property(fc.string({ unit: "binary", maxLength: 200 }), (contents) => void openUntrusted(contents)));
  });

  test("never throws on arbitrary JSON", () => {
    fc.assert(fc.property(fc.jsonValue(), (value) => void openUntrusted(JSON.stringify(value))));
  });

  test("never throws on JSON with the right version but random contents", () => {
    const shaped = fc.record({
      schemaVersion: fc.constant(2),
      appName: fc.constant("Argument Maker"),
      title: fc.oneof(fc.string(), fc.jsonValue()),
      createdAt: fc.oneof(fc.string(), fc.jsonValue()),
      updatedAt: fc.string(),
      gatheredFacts: fc.oneof(fc.array(fc.jsonValue()), fc.jsonValue()),
      scqa: fc.jsonValue(),
      supportingArguments: fc.oneof(fc.array(fc.jsonValue()), fc.jsonValue()),
    });
    fc.assert(fc.property(shaped, (value) => void openUntrusted(JSON.stringify(value))));
  });

  test("a damaged saved board either opens cleanly or is rejected with a message", () => {
    fc.assert(
      fc.property(reachableBoard, fc.array(mutation, { minLength: 1, maxLength: 4 }), (board, mutations) => {
        const damaged = mutations.reduce<Json>((json, change) => mutate(json, change), JSON.parse(createExportFile(board).contents));
        openUntrusted(JSON.stringify(damaged));
      }),
      { numRuns: 500 },
    );
  });

  test("a valid board with hand-written ids opens and renders a diagram whose nodes stay distinct", () => {
    const handWrittenId = fc.oneof(
      fc.string({ minLength: 1, maxLength: 12 }).filter((id) => id.trim().length > 0),
      fc.constantFrom("a-b", "a_b", "a b", "situation-fact-1-fact-1", "answer", "end", "__proto__", "constructor", "日本"),
    );
    fc.assert(
      fc.property(reachableBoard, fc.uniqueArray(handWrittenId, { minLength: 40, maxLength: 40 }), (board, ids) => {
        const reserved = new Set(["situation", "complication", "question", "answer"]);
        const pool = ids.filter((id) => !reserved.has(id));
        const renamed = new Map<string, string>();
        const rename = (id: string) => {
          if (!renamed.has(id)) renamed.set(id, pool[renamed.size] ?? `${id}-spare`);
          return renamed.get(id)!;
        };
        const hostile: ArgumentBoard = {
          ...board,
          gatheredFacts: board.gatheredFacts.map((fact) => ({ ...fact, id: rename(fact.id) })),
          scqa: {
            ...board.scqa,
            situation: { ...board.scqa.situation, factIds: board.scqa.situation.factIds.map(rename) },
            complication: { ...board.scqa.complication, factIds: board.scqa.complication.factIds.map(rename) },
          },
          supportingArguments: board.supportingArguments.map((argument) => ({
            ...argument,
            id: rename(argument.id),
            factIds: argument.factIds.map(rename),
          })),
        };
        const result = openUntrusted(JSON.stringify(hostile));
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const nodeIds = [...readEveryModel(result.board).projection.mermaid.matchAll(/^ {2}(\w+)\["/gm)].map(([, id]) => id);
        expect(new Set(nodeIds).size).toBe(nodeIds.length);
      }),
    );
  });
});

describe("restoring a local draft", () => {
  const storedValue = fc.oneof(
    fc.constant(null),
    fc.string({ maxLength: 100 }),
    fc.jsonValue().map((value) => JSON.stringify(value)),
    reachableBoard.map((board) => createExportFile(board).contents),
  );

  test("never throws, whatever the browser has stored", () => {
    fc.assert(
      fc.property(storedValue, fc.boolean(), (stored, storageThrows) => {
        const storage = {
          getItem: (key: string) => {
            if (storageThrows) throw new Error("SecurityError");
            return key === localDraftKey ? stored : null;
          },
          setItem: () => {},
          removeItem: () => {},
        };
        const draft = createLocalDraft({ storage, schedule: () => () => {} });
        readEveryModel(draft.session.snapshot().board);
        expect(typeof draft.snapshot().status).toBe("string");
      }),
    );
  });
});
