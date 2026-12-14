import type { ArgumentBoard, DataType, SupportMode } from "./argument-board";

export const exportFileContract = {
  appName: "Argument Maker",
  currentSchemaVersion: 2,
  extension: ".argument.json",
  mimeType: "application/json",
  defaultTitle: "untitled-argument",
} as const;
export type ExportFile = { name: string; mimeType: typeof exportFileContract.mimeType; contents: string };
export type ExportFileImportResult = { ok: true; board: ArgumentBoard } | { ok: false; message: string };

const dataTypes = new Set<unknown>(["", "fact", "observation", "example", "estimate"]);
const supportModes = new Set<unknown>(["reasoning", "evidence-backed"]);
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const optStr = (v: Record<string, unknown>, keys: string[]) => keys.every((k) => v[k] === undefined || typeof v[k] === "string");
const isSlot = (v: unknown): v is Record<string, unknown> & { id: string; text: string; touched: boolean } =>
  isRec(v) &&
  typeof v["id"] === "string" &&
  v["id"].trim().length > 0 &&
  typeof v["text"] === "string" &&
  typeof v["touched"] === "boolean";
const isFactSlot = (v: unknown): v is Record<string, unknown> & { id: string; text: string; touched: boolean; factIds: string[] } =>
  isSlot(v) && Array.isArray(v["factIds"]) && v["factIds"].every((id) => typeof id === "string");

export const createExportFile = (board: ArgumentBoard): ExportFile => ({
  name: createExportFileName(board.title),
  mimeType: exportFileContract.mimeType,
  contents: `${JSON.stringify(board, null, 2)}\n`,
});

export const createExportFileName = (title: string): string => {
  const slug = (title || exportFileContract.defaultTitle)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${slug || exportFileContract.defaultTitle}${exportFileContract.extension}`;
};

export function parseExportFile(contents: string): ExportFileImportResult {
  let v: unknown;
  try {
    v = JSON.parse(contents);
  } catch {
    return { ok: false, message: "This is not a readable Argument Board file." };
  }
  if (!isRec(v)) return { ok: false, message: "This Argument Board file is missing required data." };
  if (v["schemaVersion"] !== exportFileContract.currentSchemaVersion || v["appName"] !== exportFileContract.appName)
    return { ok: false, message: "Unsupported Argument Board file version." };
  return hasBoardShape(v) ? { ok: true, board: v } : { ok: false, message: "This Argument Board file is missing required data." };
}

function hasBoardShape(v: Record<string, unknown>): v is Record<string, unknown> & ArgumentBoard {
  const { scqa, gatheredFacts: facts, supportingArguments: args } = v;
  if (
    typeof v["title"] !== "string" ||
    typeof v["createdAt"] !== "string" ||
    typeof v["updatedAt"] !== "string" ||
    !optStr(v, ["audience", "intendedOutcome"]) ||
    !Array.isArray(facts) ||
    !Array.isArray(args) ||
    !isRec(scqa)
  )
    return false;
  for (const k of ["situation", "complication", "question", "answer"] as const) {
    const ok = k === "situation" || k === "complication" ? isFactSlot(scqa[k]) : isSlot(scqa[k]);
    if (!ok || (scqa[k] as { id: string }).id !== k) return false;
  }
  const allIds = new Set(["situation", "complication", "question", "answer"]);
  const factIds = new Set<string>();
  for (const f of facts) {
    if (
      !isSlot(f) ||
      typeof f["evidenceLink"] !== "string" ||
      !dataTypes.has(f["dataType"] as DataType) ||
      !optStr(f, ["descriptiveCitation", "sourceTitle", "sourceDate", "quotation"]) ||
      allIds.has(f.id)
    )
      return false;
    allIds.add(f.id);
    factIds.add(f.id);
  }
  const validRefs = (ids: string[]) => new Set(ids).size === ids.length && ids.every((id) => factIds.has(id));
  if (
    !validRefs((scqa["situation"] as { factIds: string[] }).factIds) ||
    !validRefs((scqa["complication"] as { factIds: string[] }).factIds)
  )
    return false;
  for (const a of args) {
    if (
      !isFactSlot(a) ||
      !supportModes.has(a["mode"] as SupportMode) ||
      !optStr(a, ["connection", "assumptions", "objection", "weakensClaim"]) ||
      allIds.has(a.id) ||
      !validRefs(a.factIds)
    )
      return false;
    allIds.add(a.id);
  }
  return true;
}
