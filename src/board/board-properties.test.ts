import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { applyArgumentBoardCommand, isGatheredFactComplete, type ArgumentBoard } from "./argument-board";
import { createArgumentBoardSession } from "./argument-board-session";
import { createExportFile, parseExportFile } from "./export-file-contract";
import { buildBoard, commandRecipe, commandRecipes, reachableBoard, resolveRecipe } from "./test-support/board-arbitraries";
import { readEveryModel } from "./test-support/read-models";

// Property tests: for any sequence of author edits, these rules must hold. A failure prints the
// shrunk command sequence and a seed; replay it with fc.assert(..., { seed, path }).

const clock = new Date("2026-11-29T10:00:00.000Z");

function allIds(board: ArgumentBoard): string[] {
  return [
    ...Object.values(board.scqa).map(({ id }) => id),
    ...board.gatheredFacts.map(({ id }) => id),
    ...board.supportingArguments.map(({ id }) => id),
  ];
}

function attachmentLists(board: ArgumentBoard): string[][] {
  return [board.scqa.situation.factIds, board.scqa.complication.factIds, ...board.supportingArguments.map(({ factIds }) => factIds)];
}

describe("board edits keep the board valid", () => {
  test("ids stay unique and every attachment names one existing fact once", () => {
    fc.assert(
      fc.property(reachableBoard, (board) => {
        const ids = allIds(board);
        expect(new Set(ids).size).toBe(ids.length);
        const factIds = new Set(board.gatheredFacts.map(({ id }) => id));
        for (const attached of attachmentLists(board)) {
          expect(new Set(attached).size).toBe(attached.length);
          for (const id of attached) expect(factIds.has(id)).toBe(true);
        }
      }),
    );
  });

  test("every board an author can make saves and reopens unchanged", () => {
    fc.assert(
      fc.property(reachableBoard, (board) => {
        const file = createExportFile(board);
        const reopened = parseExportFile(file.contents);
        expect(reopened).toEqual({ ok: true, board });
        if (reopened.ok) expect(createExportFile(reopened.board).contents).toBe(file.contents);
      }),
    );
  });

  test("every read model, review and export works for any board", () => {
    fc.assert(
      fc.property(reachableBoard, (board) => {
        const { projection, exports } = readEveryModel(board);
        const attachedIds = new Set(attachmentLists(board).flat());
        expect(projection.writing.sources.length).toBe(attachedIds.size);
        for (const writing of exports) expect(writing.contents.length).toBeGreaterThan(0);
      }),
    );
  });

  test("Mermaid labels stay inert and every node gets its own id", () => {
    fc.assert(
      fc.property(reachableBoard, (board) => {
        const { mermaid } = readEveryModel(board).projection;
        const nodes = [...mermaid.matchAll(/^ {2}(\w+)\["(.*?)"\]$/gms)];
        const nodeIds = nodes.map(([, id]) => id);
        expect(new Set(nodeIds).size).toBe(nodeIds.length);
        for (const [, , label] of nodes) {
          expect(label).not.toMatch(/["<>%]|style|classDef/);
          // A literal & or # only appears as the start of an entity the escaper wrote.
          expect(label!.replace(/#\d+;/g, "")).not.toMatch(/[&#]/);
        }
      }),
    );
  });
});

describe("commands", () => {
  test("a command naming a missing item returns the same board", () => {
    const missing = fc.constantFrom(
      (id: string) => ({ type: "delete-gathered-fact" as const, factId: id }),
      (id: string) => ({ type: "update-gathered-fact" as const, factId: id, changes: { text: "x" } }),
      (id: string) => ({ type: "move-gathered-fact" as const, factId: id, direction: "up" as const }),
      (id: string) => ({ type: "reuse-fact-source" as const, factId: id }),
      (id: string) => ({ type: "attach-fact" as const, destinationId: "situation", factId: id }),
      (id: string) => ({ type: "detach-fact" as const, destinationId: id, factId: id }),
      (id: string) => ({ type: "delete-supporting-argument" as const, argumentId: id }),
      (id: string) => ({ type: "duplicate-supporting-argument" as const, argumentId: id }),
      (id: string) => ({ type: "move-supporting-argument" as const, argumentId: id, direction: "down" as const }),
      (id: string) => ({ type: "update-supporting-argument" as const, argumentId: id, changes: { text: "x" } }),
    );
    fc.assert(
      fc.property(reachableBoard, missing, fc.string(), (board, command, suffix) => {
        expect(applyArgumentBoardCommand(board, command(`missing-${suffix}`), clock)).toBe(board);
      }),
    );
  });

  test("deleting a fact removes it everywhere and changes nothing else", () => {
    fc.assert(
      fc.property(reachableBoard, fc.nat(), (board, position) => {
        fc.pre(board.gatheredFacts.length > 0);
        const fact = board.gatheredFacts[position % board.gatheredFacts.length]!;
        const next = applyArgumentBoardCommand(board, { type: "delete-gathered-fact", factId: fact.id }, clock);
        expect(next.gatheredFacts).toEqual(board.gatheredFacts.filter(({ id }) => id !== fact.id));
        expect(attachmentLists(next)).toEqual(attachmentLists(board).map((ids) => ids.filter((id) => id !== fact.id)));
        expect(next.supportingArguments.map(({ factIds, ...rest }) => rest)).toEqual(
          board.supportingArguments.map(({ factIds, ...rest }) => rest),
        );
      }),
    );
  });

  test("only complete facts can be attached", () => {
    fc.assert(
      fc.property(reachableBoard, commandRecipe, (board, recipe) => {
        fc.pre(recipe.type === "attach-fact");
        const command = resolveRecipe(board, recipe);
        if (command.type !== "attach-fact") return;
        const fact = board.gatheredFacts.find(({ id }) => id === command.factId);
        const next = applyArgumentBoardCommand(board, command, clock);
        if (!fact || !isGatheredFactComplete(fact)) expect(next).toBe(board);
      }),
    );
  });

  test("a successful move followed by the opposite move restores the order", () => {
    fc.assert(
      fc.property(reachableBoard, fc.nat(), fc.constantFrom("up" as const, "down" as const), (board, position, direction) => {
        fc.pre(board.supportingArguments.length > 1);
        const argumentId = board.supportingArguments[position % board.supportingArguments.length]!.id;
        const moved = applyArgumentBoardCommand(board, { type: "move-supporting-argument", argumentId, direction }, clock);
        fc.pre(moved !== board);
        const back = applyArgumentBoardCommand(
          moved,
          { type: "move-supporting-argument", argumentId, direction: direction === "up" ? "down" : "up" },
          clock,
        );
        expect(back.supportingArguments).toEqual(board.supportingArguments);
      }),
    );
  });
});

describe("undo and redo", () => {
  test("any mix of edits, undo and redo matches a simple history model", () => {
    const step = fc.oneof(
      { weight: 3, arbitrary: commandRecipe.map((recipe) => ({ kind: "edit" as const, recipe })) },
      { weight: 1, arbitrary: fc.constant({ kind: "undo" as const }) },
      { weight: 1, arbitrary: fc.constant({ kind: "redo" as const }) },
    );
    fc.assert(
      fc.property(commandRecipes, fc.array(step, { maxLength: 60 }), (setup, steps) => {
        const session = createArgumentBoardSession(buildBoard(setup));
        // Model: boards behind the current one, and boards undone ahead of it.
        const past: ArgumentBoard[] = [];
        let future: ArgumentBoard[] = [];
        let current = session.snapshot().board;
        const edit = (command: Parameters<typeof session.dispatch>[0]) => {
          const next = session.dispatch(command);
          if (next === current) return;
          past.push(current);
          future = [];
          current = next;
        };

        for (const action of steps) {
          if (action.kind === "undo") {
            session.undo();
            if (past.length) {
              future.push(current);
              current = past.pop()!;
            }
          } else if (action.kind === "redo") {
            session.redo();
            if (future.length) {
              past.push(current);
              current = future.pop()!;
            }
          } else {
            edit(resolveRecipe(current, action.recipe));
            if (action.recipe.type === "complete-gathered-fact") {
              const created = current.gatheredFacts.at(-1)!;
              edit({ type: "update-gathered-fact", factId: created.id, changes: { text: action.recipe.text } });
            }
          }
          const snapshot = session.snapshot();
          expect(snapshot.board).toBe(current);
          expect(snapshot.canUndo).toBe(past.length > 0);
          expect(snapshot.canRedo).toBe(future.length > 0);
        }
      }),
    );
  });

  test("grouped typing undoes as one step", () => {
    fc.assert(
      fc.property(reachableBoard, fc.array(fc.string({ minLength: 1 }), { minLength: 1, maxLength: 10 }), (start, keystrokes) => {
        const session = createArgumentBoardSession(start);
        let typed = "";
        for (const key of keystrokes) {
          typed += key;
          session.dispatch({ type: "update-title", title: typed }, "title");
        }
        session.finishEdit();
        expect(session.snapshot().board.title).toBe(typed);
        session.undo();
        expect(session.snapshot().board).toBe(start);
      }),
    );
  });
});
