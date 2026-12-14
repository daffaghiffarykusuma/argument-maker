import type { ArgumentBoard } from "./argument-board";
import { createArgumentBoardSession, type ArgumentBoardSession } from "./argument-board-session";
import { parseExportFile } from "./export-file-contract";

export const localDraftKey = "argument-maker.local-draft.v1";
export const localDraftOptOutKey = "argument-maker.local-draft.off";
type LocalDraftOptions = {
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  initialSession?: ArgumentBoardSession;
  onChange?: () => void;
  schedule?: (cb: () => void, delay: number) => () => void;
};
const msgs = {
  temp: "Not saving. Download your board to keep it.",
  ready: "Saves as you write. Stays in this browser only.",
  conflict: "Draft changed in another tab. Choose which board to keep saving.",
  unreadable: "No readable draft found. Download this board or keep saving it.",
};

export function createLocalDraft({ storage, initialSession, onChange = () => {}, schedule = scheduleTimeout }: LocalDraftOptions) {
  let enabled = false;
  let conflict = false;
  let persisted: string | null = null;
  let savedBoard: ArgumentBoard | undefined;
  let cancelSave: (() => void) | undefined;
  let status = msgs.temp;

  if (!initialSession) {
    try {
      persisted = storage.getItem(localDraftKey);
      if (persisted) {
        const res = parseExportFile(persisted);
        if (res.ok) {
          savedBoard = res.board;
          enabled = true;
          status = "Local draft restored.";
        } else status = "Saved draft could not be read. Download this board before enabling autosave.";
      } else if (storage.getItem(localDraftOptOutKey) === null) {
        enabled = true;
        status = msgs.ready;
      }
    } catch {
      status = "Browser storage unavailable. Download your board to keep it.";
    }
  }
  const session = initialSession ?? createArgumentBoardSession(savedBoard);
  const cancelPending = () => {
    cancelSave?.();
    cancelSave = undefined;
  };
  const emit = (nextStatus: string, ok = true) => {
    status = nextStatus;
    onChange();
    return ok;
  };
  const pause = (msg = msgs.conflict) => {
    cancelPending();
    conflict = true;
    savedBoard = undefined;
    return emit(msg, false);
  };
  const commitSaved = (
    nextContents: string | null,
    nextBoard: ArgumentBoard | undefined,
    nextEnabled: boolean,
    msg: string,
    writeOptOut?: boolean,
  ) => {
    persisted = nextContents;
    savedBoard = nextBoard;
    enabled = nextEnabled;
    conflict = false;
    if (writeOptOut) {
      try {
        if (nextEnabled) storage.removeItem(localDraftOptOutKey);
        else storage.setItem(localDraftOptOutKey, "true");
      } catch {}
    }
    return emit(msg);
  };
  function flush(): boolean {
    cancelPending();
    if (!enabled || conflict) return false;
    if (persisted === null && !session.hasTouchedContent()) return true;
    try {
      if (storage.getItem(localDraftKey) !== persisted) return pause();
      const board = session.snapshot().board;
      if (savedBoard === board) return status === "Saving locally..." ? emit("Saved in this browser.") : true;
      const contents = JSON.stringify(board);
      storage.setItem(localDraftKey, contents);
      return commitSaved(contents, board, true, "Saved in this browser.");
    } catch {
      return emit("Draft could not be saved. Download your board to keep it.", false);
    }
  }

  return {
    session,
    snapshot: () => ({
      enabled,
      conflict,
      status,
      hasUnsavedChanges: session.hasTouchedContent() && (!enabled || conflict || savedBoard !== session.snapshot().board),
    }),
    scheduleSave() {
      cancelPending();
      if (!enabled || conflict) return;
      if (savedBoard === session.snapshot().board) {
        if (status === "Saving locally...") emit("Saved in this browser.");
        return;
      }
      cancelSave = schedule(flush, 250);
      emit("Saving locally...");
    },
    flush,
    setEnabled(next: boolean): boolean {
      cancelPending();
      try {
        const board = session.snapshot().board;
        const contents = next ? JSON.stringify(board) : null;
        if (contents !== null) storage.setItem(localDraftKey, contents);
        else storage.removeItem(localDraftKey);
        return commitSaved(contents, next ? board : undefined, next, next ? "Saved in this browser." : msgs.temp, true);
      } catch {
        return emit("Draft could not be saved or removed. Download your board to keep it.", false);
      }
    },
    storageChanged: (key: string | null) => {
      if ((persisted !== null || session.hasTouchedContent()) && enabled && (key === localDraftKey || key === null)) pause();
    },
    async loadOther(confirmReplacement: () => boolean | Promise<boolean>): Promise<boolean> {
      cancelPending();
      let contents: string | null;
      try {
        contents = storage.getItem(localDraftKey);
      } catch {
        return pause(msgs.unreadable);
      }
      if (!contents) return pause(msgs.unreadable);
      const result = await session.importFile(contents, confirmReplacement);
      if (!result?.ok) return pause(result ? msgs.unreadable : msgs.conflict);
      return commitSaved(contents, session.snapshot().board, true, "Local draft restored.", true);
    },
  };
}
const scheduleTimeout = (cb: () => void, delay: number) => {
  const timer = setTimeout(cb, delay);
  return () => clearTimeout(timer);
};
export type LocalDraft = ReturnType<typeof createLocalDraft>;
