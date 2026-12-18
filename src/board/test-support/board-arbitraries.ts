import * as fc from "fast-check";
import { applyArgumentBoardCommand, createDefaultBoard, type ArgumentBoard, type ArgumentBoardCommand } from "../argument-board";

/**
 * Generators for property-based and fuzz tests. A Command Recipe picks its
 * targets by position when it runs, so recipes stay valid as the board changes
 * and fast-check can shrink a failing sequence to the few steps that matter.
 */

/** Author text, weighted toward characters that exports, Markdown and Mermaid treat specially. */
export const authorText = fc.oneof(
  { weight: 3, arbitrary: fc.string({ maxLength: 40 }) },
  { weight: 2, arbitrary: fc.string({ unit: "grapheme", maxLength: 20 }) },
  {
    weight: 2,
    arbitrary: fc.constantFrom(
      "",
      "   ",
      '"quoted" & <tag> 50% #1',
      "line one\nline two",
      'x"]\ninjected["y',
      "style classDef %%{init: {}}%%",
      "# Heading *bold* _em_ [link](https://example.com) `code`",
      "<img src=x onerror=alert(1)>",
      "__proto__",
      "café 日本語 🙂",
    ),
  },
);

export const evidenceLinkText = fc.oneof(
  { weight: 3, arbitrary: fc.webUrl({ withFragments: true, withQueryParameters: true }) },
  { weight: 1, arbitrary: fc.constantFrom("", "not a link", "javascript:alert(1)", "ftp://example.com/file", "https://", "http://[::1]/") },
  { weight: 1, arbitrary: fc.string({ maxLength: 20 }) },
);

const dataType = fc.constantFrom("" as const, "fact" as const, "observation" as const, "example" as const, "estimate" as const);
const direction = fc.constantFrom("up" as const, "down" as const);
const scqaField = fc.constantFrom("situation" as const, "complication" as const, "question" as const, "answer" as const);
/** Chooses an item by position, usually one that exists; positions past the end name an item that does not exist. */
const pick = fc.oneof({ weight: 9, arbitrary: fc.nat({ max: 3 }) }, { weight: 1, arbitrary: fc.nat({ max: 12 }) });

export type CommandRecipe =
  | { type: "update-title"; title: string }
  | { type: "update-planning-context"; field: "audience" | "intendedOutcome"; text: string }
  | { type: "update-scqa"; field: "situation" | "complication" | "question" | "answer"; text: string }
  | { type: "update-supporting-argument"; argument: number; changes: Record<string, string> }
  | { type: "add-supporting-argument" }
  | { type: "delete-supporting-argument"; argument: number }
  | { type: "move-supporting-argument"; argument: number; direction: "up" | "down" }
  | { type: "duplicate-supporting-argument"; argument: number }
  | { type: "create-gathered-fact"; evidenceLink?: string; destination?: number }
  | { type: "complete-gathered-fact"; text: string; evidenceLink: string }
  | { type: "reuse-fact-source"; fact: number }
  | { type: "update-gathered-fact"; fact: number; changes: Record<string, string> }
  | { type: "move-gathered-fact"; fact: number; direction: "up" | "down" }
  | { type: "delete-gathered-fact"; fact: number }
  | { type: "attach-fact"; destination: number; fact: number }
  | { type: "detach-fact"; destination: number; fact: number }
  | { type: "move-attached-fact"; destination: number; fact: number; direction: "up" | "down" };

export const commandRecipe: fc.Arbitrary<CommandRecipe> = fc.oneof(
  fc.record({ type: fc.constant("update-title" as const), title: authorText }),
  fc.record({
    type: fc.constant("update-planning-context" as const),
    field: fc.constantFrom("audience" as const, "intendedOutcome" as const),
    text: authorText,
  }),
  fc.record({ type: fc.constant("update-scqa" as const), field: scqaField, text: authorText }),
  fc.record({
    type: fc.constant("update-supporting-argument" as const),
    argument: pick,
    changes: fc.record(
      {
        text: authorText,
        mode: fc.constantFrom("reasoning", "evidence-backed"),
        connection: authorText,
        assumptions: authorText,
        objection: authorText,
        weakensClaim: authorText,
      },
      { requiredKeys: [] },
    ),
  }),
  { weight: 2, arbitrary: fc.record({ type: fc.constant("add-supporting-argument" as const) }) },
  fc.record({ type: fc.constant("delete-supporting-argument" as const), argument: pick }),
  fc.record({ type: fc.constant("move-supporting-argument" as const), argument: pick, direction }),
  fc.record({ type: fc.constant("duplicate-supporting-argument" as const), argument: pick }),
  fc.record(
    { type: fc.constant("create-gathered-fact" as const), evidenceLink: evidenceLinkText, destination: pick },
    { requiredKeys: ["type"] },
  ),
  // Attaching needs complete facts, which random field edits rarely produce on their own.
  {
    weight: 3,
    arbitrary: fc.record({
      type: fc.constant("complete-gathered-fact" as const),
      text: fc.string({ minLength: 1, maxLength: 20 }),
      evidenceLink: fc.webUrl(),
    }),
  },
  fc.record({ type: fc.constant("reuse-fact-source" as const), fact: pick }),
  fc.record({
    type: fc.constant("update-gathered-fact" as const),
    fact: pick,
    changes: fc.record(
      {
        text: authorText,
        evidenceLink: evidenceLinkText,
        dataType,
        descriptiveCitation: authorText,
        sourceTitle: authorText,
        sourceDate: authorText,
        quotation: authorText,
      },
      { requiredKeys: [] },
    ),
  }),
  fc.record({ type: fc.constant("move-gathered-fact" as const), fact: pick, direction }),
  fc.record({ type: fc.constant("delete-gathered-fact" as const), fact: pick }),
  { weight: 5, arbitrary: fc.record({ type: fc.constant("attach-fact" as const), destination: pick, fact: pick }) },
  fc.record({ type: fc.constant("detach-fact" as const), destination: pick, fact: pick }),
  fc.record({ type: fc.constant("move-attached-fact" as const), destination: pick, fact: pick, direction }),
);

export const commandRecipes = fc.array(commandRecipe, { maxLength: 60, size: "medium" });

/** Destinations in board order: Situation, Complication, then each Supporting Argument. One past the end is unknown. */
function destinationAt(board: ArgumentBoard, position: number): string {
  const destinations = ["situation", "complication", ...board.supportingArguments.map(({ id }) => id)];
  return destinations[position] ?? `missing-destination-${position}`;
}

function factAt(board: ArgumentBoard, position: number): string {
  return board.gatheredFacts[position]?.id ?? `missing-fact-${position}`;
}

function argumentAt(board: ArgumentBoard, position: number): string {
  return board.supportingArguments[position]?.id ?? `missing-argument-${position}`;
}

/** Turns a recipe into the command it names on this board. */
export function resolveRecipe(board: ArgumentBoard, recipe: CommandRecipe): ArgumentBoardCommand {
  switch (recipe.type) {
    case "update-supporting-argument":
      return { type: recipe.type, argumentId: argumentAt(board, recipe.argument), changes: recipe.changes };
    case "delete-supporting-argument":
    case "duplicate-supporting-argument":
      return { type: recipe.type, argumentId: argumentAt(board, recipe.argument) };
    case "move-supporting-argument":
      return { type: recipe.type, argumentId: argumentAt(board, recipe.argument), direction: recipe.direction };
    case "create-gathered-fact":
      return {
        type: recipe.type,
        evidenceLink: recipe.evidenceLink,
        destinationId: recipe.destination === undefined ? undefined : destinationAt(board, recipe.destination),
      };
    case "complete-gathered-fact":
      return { type: "create-gathered-fact", evidenceLink: recipe.evidenceLink };
    case "reuse-fact-source":
    case "delete-gathered-fact":
      return { type: recipe.type, factId: factAt(board, recipe.fact) };
    case "update-gathered-fact":
      return { type: recipe.type, factId: factAt(board, recipe.fact), changes: recipe.changes };
    case "move-gathered-fact":
      return { type: recipe.type, factId: factAt(board, recipe.fact), direction: recipe.direction };
    case "attach-fact":
    case "detach-fact":
      return { type: recipe.type, destinationId: destinationAt(board, recipe.destination), factId: factAt(board, recipe.fact) };
    case "move-attached-fact":
      return {
        type: recipe.type,
        destinationId: destinationAt(board, recipe.destination),
        factId: factAt(board, recipe.fact),
        direction: recipe.direction,
      };
    default:
      return recipe;
  }
}

/** Applies one recipe, including the follow-up edit that completes a new fact. */
export function applyRecipe(board: ArgumentBoard, recipe: CommandRecipe, now: Date): ArgumentBoard {
  const next = applyArgumentBoardCommand(board, resolveRecipe(board, recipe), now);
  if (recipe.type !== "complete-gathered-fact") return next;
  const created = next.gatheredFacts.at(-1)!;
  return applyArgumentBoardCommand(next, { type: "update-gathered-fact", factId: created.id, changes: { text: recipe.text } }, now);
}

const fixedClock = new Date("2026-11-29T09:00:00.000Z");

export function buildBoard(recipes: CommandRecipe[]): ArgumentBoard {
  return recipes.reduce((board, recipe) => applyRecipe(board, recipe, fixedClock), createDefaultBoard(fixedClock));
}

/** Boards an author can reach by editing in the app. */
export const reachableBoard = commandRecipes.map(buildBoard);
