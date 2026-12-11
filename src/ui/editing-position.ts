import type { WorkflowStage } from "../board/argument-board-session";

export interface EditingPosition {
  stage: WorkflowStage;
  id: string;
  index: number;
  x: number;
  y: number;
  scrollTop: number;
  scrollLeft: number;
  selection?: [number | null, number | null, "forward" | "backward" | "none"];
}

/** A place the author steps away from and returns to: a workflow stage they left, or the outline dialog. */
export type Excursion = WorkflowStage | "outline";

/** Single authority over open `details[data-disclosure]` state across renders and partial updates. */
export interface DisclosureStore {
  get(name: string): boolean | undefined;
  set(name: string, open: boolean): void;
  capture(scope?: ParentNode): void;
  restore(scope?: ParentNode): void;
}

const focusable = "button, input, textarea, select, summary, [tabindex]";
const menuSelector = ".board-menu, .writing-menu";
const wideOutlineQuery = "(min-width: 1201px)";

/** Whether the author is typing in a text field, when regions above it should hold still. */
export function isTyping(): boolean {
  return document.activeElement?.matches('textarea, input:not([type="checkbox"], [type="radio"], [type="file"])') ?? false;
}

/**
 * The controls in `scope` an author can reach, in order. Controls inside a closed disclosure are left out: some
 * are only rendered once it opens, so counting them would shift a remembered place between renders.
 */
function reachable(scope: ParentNode): HTMLElement[] {
  return [...scope.querySelectorAll<HTMLElement>(focusable)].filter((control) => !control.closest("details:not([open]) > :not(summary)"));
}

function hasTextSelection(element: Element): element is HTMLInputElement | HTMLTextAreaElement {
  return (
    element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && ["text", "search", "url"].includes(element.type))
  );
}

/**
 * Owns DOM-surface preservation for one mounted app: open disclosures, unchanged-HTML
 * region patching, menu/outline dismissal, and editing-position (focus, selection, scroll)
 * tracking across renders and stage excursions.
 */
export function createEditingPosition(
  root: HTMLDivElement,
  currentStage: () => WorkflowStage,
  /** Brings a control that is not rendered until needed, such as a closed fact editor's field, into the page. */
  reveal: (id: string) => HTMLElement | null = () => null,
) {
  let current: EditingPosition | undefined;
  const held = new Map<Excursion, EditingPosition>();
  const disclosureState = new Map<string, boolean>();
  // The markup each region last received, so a refresh that changes nothing leaves the region untouched.
  const writtenRegions = new WeakMap<Element, string>();

  function capture(scope: ParentNode = root) {
    for (const details of scope.querySelectorAll<HTMLDetailsElement>("details[data-disclosure]")) {
      const name = details.dataset.disclosure;
      if (name) disclosureState.set(name, details.open);
    }
  }

  function restoreDisclosures(scope: ParentNode = root) {
    for (const details of scope.querySelectorAll<HTMLDetailsElement>("details[data-disclosure]")) {
      const name = details.dataset.disclosure;
      if (name && disclosureState.has(name)) details.open = disclosureState.get(name)!;
    }
  }

  function setDisclosure(name: string, open: boolean) {
    disclosureState.set(name, open);
    const element = root.querySelector<HTMLDetailsElement>(`details[data-disclosure="${CSS.escape(name)}"]`);
    if (element) element.open = open;
  }

  const disclosures: DisclosureStore = {
    get: (name) => disclosureState.get(name),
    set: setDisclosure,
    capture,
    restore: restoreDisclosures,
  };

  function find(position: EditingPosition): HTMLElement | undefined {
    if (position.id) return root.querySelector<HTMLElement>(`#${CSS.escape(position.id)}`) ?? reveal(position.id) ?? undefined;
    const panel = root.querySelector('[role="tabpanel"]');
    return panel ? reachable(panel)[position.index] : undefined;
  }

  // Reading scroll offsets forces layout. Measure once the frame lays out anyway, not once per keystroke event.
  let pending: HTMLElement | undefined;
  let frame = 0;

  function measure(target: HTMLElement, stage = currentStage()) {
    if (target.closest("#outline-panel, #view-outline")) return;
    const panel = target.closest('[role="tabpanel"]');
    if (!panel || !target.matches(focusable)) return;
    current = {
      stage,
      id: target.id,
      // An id finds the control again; only an unnamed control needs its place among the panel's controls.
      index: target.id ? -1 : reachable(panel).indexOf(target),
      x: window.scrollX,
      y: window.scrollY,
      scrollTop: target.scrollTop,
      scrollLeft: target.scrollLeft,
      selection: hasTextSelection(target) ? [target.selectionStart, target.selectionEnd, target.selectionDirection ?? "none"] : undefined,
    };
  }

  /** Take the pending measurement now, before anything reads or replaces the current place. */
  function settle(stageOverride?: WorkflowStage) {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    const target = pending;
    pending = undefined;
    if (target?.isConnected) measure(target, stageOverride);
  }

  function hold(excursion: Excursion, anchorId?: string) {
    const stage = excursion === "outline" ? currentStage() : excursion;
    settle(stage);
    if (current?.stage === stage) held.set(excursion, { ...current });
    else if (anchorId)
      held.set(excursion, { stage, id: anchorId, index: -1, x: window.scrollX, y: window.scrollY, scrollTop: 0, scrollLeft: 0 });
    else held.delete(excursion);
  }

  function release(excursion: Excursion): EditingPosition | undefined {
    const position = held.get(excursion);
    held.delete(excursion);
    return position;
  }

  function restore(position: EditingPosition | undefined, fallback: HTMLElement | null) {
    settle();
    const target = (position && find(position)) ?? fallback;
    target?.focus({ preventScroll: true });
    if (!position) return;
    if (target) {
      if (position.selection && hasTextSelection(target)) target.setSelectionRange(...position.selection);
      target.scrollTop = position.scrollTop;
      target.scrollLeft = position.scrollLeft;
    }
    window.scrollTo(position.x, position.y);
    current = position;
  }

  function focus(id: string | undefined) {
    if (!id) return;
    const target = document.getElementById(id) ?? reveal(id);
    for (let ancestor = target?.parentElement; ancestor; ancestor = ancestor.parentElement) {
      // A <details>'s own <summary> is already visible when closed; only open disclosures hiding descendants.
      if (ancestor instanceof HTMLDetailsElement && !(target?.tagName === "SUMMARY" && target.parentElement === ancestor)) {
        ancestor.open = true;
        if (ancestor.dataset.disclosure) disclosureState.set(ancestor.dataset.disclosure, true);
      }
    }
    target?.focus();
  }

  function closeMenus(options: { exceptContaining?: Node | null; focusSummary?: boolean } = {}): boolean {
    let closed = false;
    for (const menu of root.querySelectorAll<HTMLDetailsElement>(menuSelector)) {
      if (!menu.open) continue;
      if (options.exceptContaining && menu.contains(options.exceptContaining)) continue;
      menu.open = false;
      if (menu.dataset.disclosure) disclosureState.set(menu.dataset.disclosure, false);
      if (options.focusSummary) menu.querySelector<HTMLElement>("summary")?.focus();
      closed = true;
    }
    return closed;
  }

  function closeMenuContaining(target: Element, focusSummary = false) {
    const menu = target.closest<HTMLDetailsElement>(menuSelector);
    if (!menu) return;
    menu.open = false;
    if (menu.dataset.disclosure) disclosureState.set(menu.dataset.disclosure, false);
    if (focusSummary) menu.querySelector<HTMLElement>("summary")?.focus();
  }

  function openOutline() {
    const panel = root.querySelector<HTMLDialogElement>("#outline-panel");
    if (!panel || panel.open) return;
    hold("outline");
    panel.showModal();
    panel.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }

  function closeOutline() {
    const panel = root.querySelector<HTMLDialogElement>("#outline-panel");
    if (!panel?.open) return;
    panel.close();
    const fallback = root.querySelector<HTMLElement>(
      window.matchMedia(wideOutlineQuery).matches ? "#stage-heading-construct" : "#view-outline",
    );
    restore(release("outline"), fallback);
  }

  return {
    disclosures,
    /** Sync a single toggled disclosure into the map. */
    syncDisclosure(target: EventTarget | null) {
      if (target instanceof HTMLDetailsElement && target.dataset.disclosure) {
        disclosureState.set(target.dataset.disclosure, target.open);
      }
    },
    /**
     * Replace one region of the app with fresh markup from that region's only
     * renderer, keeping open disclosures and the focused control.
     */
    replaceRegion(region: Element | null, html: string) {
      if (!region || writtenRegions.get(region) === html) return;
      capture(region);
      const active = document.activeElement;
      const focusedId = active instanceof HTMLElement && region.contains(active) ? active.id : undefined;
      region.innerHTML = html;
      writtenRegions.set(region, html);
      restoreDisclosures(region);
      if (focusedId) document.getElementById(focusedId)?.focus({ preventScroll: true });
    },
    closeMenus,
    closeMenuContaining,
    openOutline,
    closeOutline,
    isOutlineOpen(): boolean {
      return Boolean(root.querySelector("#outline-panel[open]"));
    },
    /** Keep the outline modal closed once the viewport widens to show the side outline. */
    watchWideOutline(signal: AbortSignal) {
      const wideOutline = window.matchMedia(wideOutlineQuery);
      wideOutline.addEventListener(
        "change",
        () => {
          if (wideOutline.matches) closeOutline();
        },
        { signal },
      );
    },
    /** Record a writing control as the author's place; utility controls outside a stage panel are ignored. */
    track(target: EventTarget | null) {
      if (!(target instanceof HTMLElement)) return;
      // Moving to another control must not drop the place still waiting to be measured in the last one.
      if (pending && pending !== target) settle();
      pending = target;
      frame ||= requestAnimationFrame(() => settle());
    },
    hold,
    release,
    restore,
    /**
     * Show a stage where the author left it: the same control, caret and scroll. A control that no longer
     * exists, such as a next-step button that has since changed, keeps only the scroll and focuses the heading.
     */
    restoreStage(stage: WorkflowStage, position: EditingPosition | undefined) {
      const heading = document.getElementById(`stage-heading-${stage}`);
      if (position?.id && document.getElementById(position.id)) restore(position, heading);
      else if (position) {
        heading?.focus({ preventScroll: true });
        window.scrollTo(position.x, position.y);
      } else focus(`stage-heading-${stage}`);
    },
    /** Replace the app's markup without moving focus, caret or scroll. */
    rerender(render: () => void) {
      settle();
      const active = document.activeElement as HTMLElement | null;
      const id = active?.id;
      const index = active && !id ? reachable(root).indexOf(active) : -1;
      const selection = active && hasTextSelection(active) ? ([active.selectionStart, active.selectionEnd] as const) : undefined;
      const x = window.scrollX,
        y = window.scrollY;
      render();
      const replacement = id ? document.getElementById(id) : reachable(root)[index];
      replacement?.focus({ preventScroll: true });
      if (selection && replacement && hasTextSelection(replacement)) replacement.setSelectionRange(selection[0], selection[1]);
      window.scrollTo(x, y);
    },
    focus,
    /** Forget every place, for a replaced or cleared board. */
    reset() {
      settle();
      current = undefined;
      held.clear();
    },
  };
}

export type EditingPositionTracker = ReturnType<typeof createEditingPosition>;
