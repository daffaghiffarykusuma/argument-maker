import { applyArgumentBoardCommand, createDefaultBoard, type ArgumentBoard, type ArgumentBoardCommand } from "./argument-board";
import { projectArgumentPreview } from "./argument-preview-projection";
import { createExportFile, parseExportFile } from "./export-file-contract";
import { reviewBoard } from "./review";
import { createWritingExport } from "./writing-export";

export type WorkflowStage = "gather" | "construct" | "preview";

export function createArgumentBoardSession(initialBoard = createDefaultBoard()) {
  let board = initialBoard;
  let stage: WorkflowStage = "construct";
  const undoStack: ArgumentBoard[] = [];
  const redoStack: ArgumentBoard[] = [];
  let editGroup: string | undefined;
  let reviewed: ArgumentBoard | undefined;
  let issues: ReturnType<typeof reviewBoard> = [];

  const commit = (next: ArgumentBoard, group?: string) => {
    if (next === board) return;
    if (!group || group !== editGroup) undoStack.push(board);
    editGroup = group;
    redoStack.length = 0;
    board = next;
  };
  const step = (from: ArgumentBoard[], to: ArgumentBoard[]) => {
    editGroup = undefined;
    const target = from.pop();
    if (!target) return;
    to.push(board);
    board = target;
  };

  return {
    snapshot() {
      if (reviewed !== board) {
        issues = reviewBoard(board);
        reviewed = board;
      }
      return { board, stage, canUndo: undoStack.length > 0, canRedo: redoStack.length > 0, issues };
    },
    setStage: (next: WorkflowStage) => {
      stage = next;
    },
    dispatch(command: ArgumentBoardCommand, group?: string) {
      commit(applyArgumentBoardCommand(board, command), group);
      return board;
    },
    finishEdit: () => {
      editGroup = undefined;
    },
    undo: () => step(undoStack, redoStack),
    redo: () => step(redoStack, undoStack),
    clear: () => commit(createDefaultBoard()),
    async importFile(contents: string, confirmReplacement: () => boolean | Promise<boolean>) {
      const result = parseExportFile(contents);
      if (!result.ok) return result;
      if (hasTouchedContent(board) && !(await confirmReplacement())) return;
      commit(result.board);
      return result;
    },
    exportFile: () => createExportFile(board),
    copyOutline: (o: { draft?: boolean } = {}) => createWritingExport(board, "text", { ...o, purpose: "outline" }).contents,
    exportWriting: (format: "markdown" | "text", o: { draft?: boolean } = {}) => createWritingExport(board, format, o),
    copyMermaid: () => projectArgumentPreview(board).mermaid,
    hasTouchedContent: () => hasTouchedContent(board),
  };
}
export type ArgumentBoardSession = ReturnType<typeof createArgumentBoardSession>;

export const hasTouchedContent = (b: ArgumentBoard): boolean =>
  [b.title, b.audience, b.intendedOutcome].some((s) => s?.trim()) ||
  b.gatheredFacts.length > 0 ||
  b.scqa.situation.factIds.length > 0 ||
  b.scqa.complication.factIds.length > 0 ||
  Object.values(b.scqa).some((s) => s.touched || s.text.trim().length > 0) ||
  b.supportingArguments.length !== 1 ||
  b.supportingArguments.some(
    (a) =>
      a.touched ||
      a.mode !== "reasoning" ||
      a.factIds.length > 0 ||
      [a.text, a.connection, a.assumptions, a.objection, a.weakensClaim].some((s) => s?.trim()),
  );
