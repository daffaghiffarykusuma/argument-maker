import { type ArgumentBoard, createDefaultBoard } from "./argument-board";

export function createExampleBoard(): ArgumentBoard {
  const b = createDefaultBoard();
  b.title = "Worked example: keyboard-friendly tabs";
  Object.assign(b.scqa.situation, { text: "Our editor has three workflow tabs.", touched: true });
  Object.assign(b.scqa.complication, {
    text: "People using a keyboard need a predictable way to move between them.",
    touched: true,
    factIds: ["fact-1"],
  });
  Object.assign(b.scqa.question, { text: "How should keyboard navigation work?", touched: true });
  Object.assign(b.scqa.answer, { text: "Use the standard tab keyboard pattern and preserve focus during editing.", touched: true });
  b.gatheredFacts = [
    {
      id: "fact-1",
      text: "The W3C tabs pattern describes Left and Right Arrow navigation for horizontal tabs.",
      evidenceLink: "https://www.w3.org/WAI/ARIA/apg/patterns/tabs/",
      dataType: "fact",
      touched: true,
      sourceTitle: "W3C WAI: Tabs pattern",
      sourceDate: "",
      quotation: "",
    },
  ];
  Object.assign(b.supportingArguments[0]!, {
    text: "Standard controls give keyboard users a familiar navigation pattern.",
    touched: true,
    mode: "evidence-backed",
    factIds: ["fact-1"],
    connection: "Arrow navigation lets users reach another workflow stage without stepping through every control.",
    assumptions: "Users may navigate the editor with a keyboard.",
    objection: "A pattern alone does not prove that the whole editor is usable.",
    weakensClaim: "Usability checks show that focus is lost or navigation remains confusing.",
  });
  return b;
}
