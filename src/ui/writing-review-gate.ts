export type WritingAction = "copy-outline" | "markdown" | "text" | "print";
export type WritingPanel = "stage" | "invitation";
export type WritingLabel = "draft" | "reviewed";
export type WritingGateEvent =
  | { type: "request-export"; action: WritingAction }
  | { type: "choose-label"; label: WritingLabel }
  | { type: "review-now" | "cancel-export" | "toggle-draft-label" | "leave" | "reset" };
export type WritingGateView = { panel: WritingPanel; label?: WritingLabel; draft: boolean; waiting?: WritingAction };
export type WritingGateOutcome = { perform?: { action: WritingAction; draft: boolean }; settled?: WritingAction };

export function createWritingReviewGate() {
  let panel: WritingPanel = "stage";
  let label: WritingLabel | undefined;
  let pending: WritingAction | undefined;
  const draft = () => label !== "reviewed";

  return {
    view: (): WritingGateView => ({ panel, label, draft: draft(), waiting: panel === "stage" ? pending : undefined }),
    send(e: WritingGateEvent): WritingGateOutcome {
      if (e.type === "request-export") {
        if (label) return { perform: { action: e.action, draft: draft() } };
        pending = e.action;
        panel = "invitation";
      } else if (e.type === "review-now") {
        label = "reviewed";
        panel = "stage";
      } else if (e.type === "choose-label" && pending) {
        const action = pending;
        label = e.label;
        pending = undefined;
        panel = "stage";
        return { perform: { action, draft: draft() }, settled: action };
      } else if (e.type === "cancel-export") {
        const settled = pending;
        pending = undefined;
        panel = "stage";
        return { settled };
      } else if (e.type === "toggle-draft-label" && label) {
        label = label === "draft" ? "reviewed" : "draft";
      } else if (e.type === "leave") {
        if (panel === "invitation") pending = undefined;
        panel = "stage";
      } else if (e.type === "reset") {
        panel = "stage";
        label = undefined;
        pending = undefined;
      }
      return {};
    },
  };
}
export type WritingReviewGate = ReturnType<typeof createWritingReviewGate>;
