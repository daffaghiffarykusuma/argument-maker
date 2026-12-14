import type { ArgumentBoard } from "./argument-board";

export type StartingStep = "frame" | "gather" | "reason" | "preview";

const prompts: Record<keyof ArgumentBoard["scqa"], string> = {
  question: "Add the question you want your argument to answer.",
  answer: "Add a tentative claim or main answer when you are ready.",
  situation: "Describe the context your reader needs.",
  complication: "Explain what changed or makes this matter.",
};

export function suggestStartingStep(board: ArgumentBoard): StartingStep {
  if (!board.scqa.question.text.trim() && !board.scqa.answer.text.trim()) return "frame";
  if (board.gatheredFacts.length === 0) return "gather";
  if (!board.supportingArguments.some((a) => a.text.trim())) return "reason";
  return "preview";
}

export function narrativeGuidance(board: ArgumentBoard, field: keyof ArgumentBoard["scqa"]): string {
  return board.scqa[field].touched && !board.scqa[field].text.trim() ? prompts[field] : "";
}

export function hasOutlineContent(board: ArgumentBoard): boolean {
  return Object.values(board.scqa).some((s) => s.text.trim()) || board.supportingArguments.some((a) => a.text.trim());
}

export const hasStarted = (board: ArgumentBoard): boolean => hasOutlineContent(board) || board.gatheredFacts.length > 0;
