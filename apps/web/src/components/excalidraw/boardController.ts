import { CaptureUpdateAction, restoreElements } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";
import type { BoardView } from "@t3tools/client-runtime/state/board";
import type { BoardDrawEffect } from "@t3tools/contracts/settings";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  BOARD_GET_FILES_MAX,
  type BoardElement,
  type BoardId,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";

import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { boardEnvironment } from "../../state/board";
import {
  type AgentDrawStep,
  agentDrawCandidates,
  agentRunRecords,
  planAgentDraw,
} from "./agentDraw";
import { type AgentDrawOverlay, createAgentDrawOverlay } from "./agentDrawOverlay";
import {
  acknowledge,
  copyWithFreshIds,
  createBoardSession,
  editorStamp,
  hasUnsavedWork,
  markApplied,
  observeEditor,
  reconcile,
  rejectPending,
  seedScene,
  takeBatch,
} from "./boardSync";

export type ReadyBoardView = Extract<BoardView, { status: "ready" }>;
export type SaveState = "saved" | "saving" | "retrying" | "conflict" | "rejected";

interface BoardRejection {
  readonly kind: "conflict" | "rejected";
  readonly canKeepCopy: boolean;
}

interface BoardTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly boardId: BoardId;
}

const RETRY_MS = 2_000;
const COALESCE_MS = 150;
const OWN_MUTATIONS_KEPT = 64;
/** Steps landing this close together share one editor update. */
const LAND_WINDOW_MS = 100;

export interface BoardIntroInput {
  readonly effect: BoardDrawEffect;
  readonly runId: string;
  /** Epoch milliseconds on the server's clock, like each record's `updated`. */
  readonly runStartedAt: number;
}

export interface BoardDrawInput {
  readonly effect: BoardDrawEffect;
  /** Whether this thread's agent is running, so another writer's delta is its drawing. */
  readonly agentActive: boolean;
}

const boardFailureTag = (failure: unknown) =>
  failure !== null && typeof failure === "object" && "_tag" in failure ? failure._tag : null;

const isPermanentBoardFailure = (tag: unknown, cause: Cause.Cause<unknown>) =>
  (typeof tag === "string" && tag.startsWith("Board") && tag !== "BoardStorageError") ||
  tag === "EnvironmentAuthorizationError" ||
  Cause.hasDies(cause);

const asEditorElements = (elements: ReadonlyArray<BoardElement>) =>
  restoreElements(elements as unknown as ExcalidrawElement[], null, {
    refreshDimensions: false,
    repairBindings: false,
  });

/** Ids an unfinished gesture or text edit is changing, or null when nothing is in progress. */
function gestureIds(
  appState: AppState,
  composing: boolean,
  elements: ReadonlyArray<ExcalidrawElement>,
): ReadonlySet<string> | null {
  const active =
    composing ||
    appState.cursorButton === "down" ||
    appState.newElement !== null ||
    appState.multiElement !== null ||
    appState.editingTextElement !== null ||
    appState.isResizing ||
    appState.isRotating;
  if (!active) return null;
  const ids = new Set(
    [
      ...Object.keys(appState.selectedElementIds),
      appState.newElement?.id,
      appState.multiElement?.id,
      appState.editingTextElement?.id,
    ].filter((id) => id !== undefined),
  );
  // Dragging a shape also moves its labels and attached arrows, a frame moves its children,
  // and an arrow's ends move with it, so those records are part of the gesture too.
  for (const element of elements) {
    if (element.frameId !== null && ids.has(element.frameId)) ids.add(element.id);
  }
  for (const element of elements) {
    if (!ids.has(element.id)) continue;
    for (const bound of element.boundElements ?? []) ids.add(bound.id);
    if ("startBinding" in element && element.startBinding) ids.add(element.startBinding.elementId);
    if ("endBinding" in element && element.endBinding) ids.add(element.endBinding.elementId);
  }
  return ids;
}

/**
 * Bridges one board to the imperative editor. It outlives the mounted editor, so a closed panel
 * keeps unsaved drafts and an unacknowledged batch keeps its mutation id for retry.
 */
export class BoardController {
  private readonly session = createBoardSession();
  private api: ExcalidrawImperativeAPI | null = null;
  /** What a newly mounted editor zooms to once it has a size, drawings still to land included. */
  private fitInitialScene: ReadonlyArray<ExcalidrawElement> | null = null;
  /** The agent batch that opened this editor, drawn once the overlay is mounted. */
  private pendingIntro: {
    readonly runId: string;
    readonly steps: ReadonlyArray<AgentDrawStep>;
    readonly records: ReadonlyArray<BoardElement>;
  } | null = null;
  /** The run whose opening batch was already drawn, so a remount in that run shows it at once. */
  private introducedRun: string | null = null;
  private view: ReadyBoardView | null = null;
  private held: ReadonlySet<string> = new Set();
  /** The editor's image bytes, kept so unsent images still save after the panel closes. */
  private files: BinaryFiles = {};
  private readonly fetching = new Set<string>();
  private flushTimer: number | null = null;
  private retryTimer: number | null = null;
  private fileRetryTimer: number | null = null;
  /** True while a batch is on the wire, so a stream update cannot send it a second time. */
  private sending = false;
  private saveState: SaveState = "saved";
  private readonly listeners = new Set<() => void>();
  /** Our recent batches, so their deltas are never mistaken for an agent drawing. */
  private readonly ownMutations = new Set<string>();
  /** New agent records kept off the canvas until their step of the drawing effect lands. */
  private revealing = new Set<string>();
  private revealSteps: ReadonlyArray<AgentDrawStep> = [];
  private revealActive = false;
  private revealTimer: number | null = null;
  private overlay: AgentDrawOverlay | null = null;
  private overlayHost: HTMLElement | null = null;

  constructor(private readonly target: BoardTarget) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSaveState = () => this.saveState;

  /** Closed, fully saved, and with no rejected edit waiting for the user. */
  isIdle() {
    return (
      this.api === null && !this.sending && this.rejection === null && !hasUnsavedWork(this.session)
    );
  }

  private rejection: BoardRejection | null = null;
  readonly getRejection = () => this.rejection;

  private setRejection(next: BoardRejection | null) {
    if (next === this.rejection) return;
    this.rejection = next;
    for (const listener of this.listeners) listener();
  }

  private setSaveState(next: SaveState) {
    if (next === this.saveState) return;
    this.saveState = next;
    for (const listener of this.listeners) listener();
  }

  /**
   * The scene a newly mounted editor starts from: committed records under local drafts. When an
   * agent's drawing opened the board, records that run created are drawn in instead of shown.
   */
  initialScene(view: ReadyBoardView, intro?: BoardIntroInput) {
    const { session } = this;
    this.view = view;
    const seed = seedScene(session, {
      revision: view.board.revision,
      elements: view.elements,
      orderRevision: view.board.orderRevision,
      viewBackgroundColor: view.settings.viewBackgroundColor,
    });
    const restored = asEditorElements(seed.elements);
    const visible = restored.filter((element) => !element.isDeleted);
    this.fitInitialScene = visible.length > 0 ? visible : null;
    if (!this.revealActive) {
      this.pendingIntro = null;
      this.revealing = new Set();
      this.planIntro(view, intro);
    }
    const elements = restored.filter((element) => !this.revealing.has(element.id));
    const stamps = new Map(elements.map((element) => [element.id, editorStamp(element)]));
    markApplied(
      session,
      seed.canonical.filter((record) => !this.revealing.has(record.id)),
      stamps,
      view.board,
    );
    for (const record of seed.acknowledged) {
      session.baseline.set(record.id, stamps.get(record.id) ?? editorStamp(record));
    }
    // Until the stream reaches our own background commit, the acknowledged color is current.
    if (view.board.revision >= session.backgroundRevision || session.shownBackground === null) {
      session.shownBackground = view.settings.viewBackgroundColor;
    }
    return {
      elements,
      viewBackgroundColor:
        session.draftBackground ??
        session.pending?.settings?.viewBackgroundColor ??
        session.shownBackground,
    };
  }

  readonly attach = (api: ExcalidrawImperativeAPI) => {
    this.api = api;
    // Images saved locally but not yet sent come back with the remounted editor.
    const cached = Object.values(this.files).filter((file) => file !== undefined);
    if (cached.length > 0) api.addFiles(cached);
    this.sync();
    if (hasUnsavedWork(this.session) && this.flushTimer === null) this.send();
    if (this.overlayHost !== null) this.beginIntro();
  };

  /** The editor may attach before or after its overlay mounts; the intro starts with both. */
  setOverlayHost(host: HTMLElement | null) {
    this.overlayHost = host;
    this.beginIntro();
  }

  private beginIntro() {
    const intro = this.pendingIntro;
    if (intro === null || this.api === null) return;
    this.pendingIntro = null;
    this.introducedRun = intro.runId;
    this.beginReveal(this.api, intro.steps, intro.records);
  }

  private planIntro(view: ReadyBoardView, intro: BoardIntroInput | undefined) {
    if (
      intro === undefined ||
      intro.effect === "off" ||
      intro.runId === this.introducedRun ||
      document.visibilityState === "hidden"
    ) {
      return;
    }
    const records = agentRunRecords(view.elements, intro.runStartedAt).filter(
      (record) => !this.session.drafts.has(record.id) && !this.session.shown.has(record.id),
    );
    const steps = planAgentDraw(intro.effect, records);
    if (steps.length === 0) return;
    this.revealing = new Set(steps.map((step) => step.id));
    this.pendingIntro = { runId: intro.runId, steps, records };
  }

  detach() {
    // A drawing that has not started yet survives React remounting the editor's effects.
    if (this.revealActive) this.stopReveal();
    this.api = null;
    this.overlayHost = null;
    this.held = new Set();
    if (this.fileRetryTimer !== null) window.clearTimeout(this.fileRetryTimer);
    this.fileRetryTimer = null;
    if (this.flushTimer === null) return;
    window.clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.send();
  }

  setView(view: ReadyBoardView, draw?: BoardDrawInput) {
    const fresh = view !== this.view;
    this.view = view;
    if (fresh && draw !== undefined) this.startReveal(view, draw);
    this.sync();
  }

  private startReveal(view: ReadyBoardView, draw: BoardDrawInput) {
    // A newer view lands the rest of the previous drawing at once; the caller repaints after.
    this.stopReveal();
    const { api } = this;
    if (api === null || draw.effect === "off" || document.visibilityState === "hidden") return;
    const shown = new Set(
      api
        .getSceneElementsIncludingDeleted()
        .filter((element) => !element.isDeleted)
        .map((element) => element.id),
    );
    const candidates = agentDrawCandidates({
      view,
      agentActive: draw.agentActive,
      isOwnMutation: (id) => this.ownMutations.has(id),
      isShown: (id) => shown.has(id),
    });
    const steps = planAgentDraw(draw.effect, candidates);
    if (steps.length === 0) return;
    this.beginReveal(api, steps, candidates);
  }

  private beginReveal(
    api: ExcalidrawImperativeAPI,
    steps: ReadonlyArray<AgentDrawStep>,
    candidates: ReadonlyArray<BoardElement>,
  ) {
    this.revealing = new Set(steps.map((step) => step.id));
    this.revealSteps = steps.toSorted((a, b) => a.endMs - b.endMs);
    const startedAt = performance.now();
    this.revealActive = true;
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    if (this.overlayHost !== null && steps.some((step) => step.kind !== "appear")) {
      const elements = new Map(
        asEditorElements(candidates.filter((record) => this.revealing.has(record.id))).map(
          (element) => [element.id, element],
        ),
      );
      this.overlay = createAgentDrawOverlay({
        host: this.overlayHost,
        api,
        steps,
        elements,
        startedAt,
      });
    }
    this.scheduleReveal(startedAt);
  }

  private scheduleReveal(startedAt: number) {
    const next = this.revealSteps[0];
    if (next === undefined) {
      this.stopReveal();
      return;
    }
    // Every landing repaints the whole scene, so nearby steps land together. A finished
    // drawing stays on the overlay until then.
    const landAt = next.endMs + LAND_WINDOW_MS;
    const wait = startedAt + landAt - performance.now();
    this.revealTimer = window.setTimeout(
      () => {
        this.revealTimer = null;
        const due = this.revealSteps.filter((step) => step.endMs <= landAt);
        this.revealSteps = this.revealSteps.slice(due.length);
        this.land(due.map((step) => step.id));
        this.scheduleReveal(startedAt);
      },
      Math.max(0, wait),
    );
  }

  private land(ids: ReadonlyArray<string>) {
    if (ids.length === 0) return;
    const revealing = new Set(this.revealing);
    for (const id of ids) revealing.delete(id);
    this.revealing = revealing;
    this.showCanonical();
    this.overlay?.remove(ids);
  }

  private readonly onVisibilityChange = () => {
    if (document.visibilityState !== "hidden") return;
    this.stopReveal();
    this.showCanonical();
  };

  /** Ends the drawing effect; records it was holding land on the next repaint. */
  private stopReveal() {
    this.pendingIntro = null;
    if (!this.revealActive) {
      this.revealing = new Set();
      return;
    }
    this.revealActive = false;
    if (this.revealTimer !== null) window.clearTimeout(this.revealTimer);
    this.revealTimer = null;
    this.revealSteps = [];
    this.revealing = new Set();
    this.overlay?.dispose();
    this.overlay = null;
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
  }

  onChange(
    elements: ReadonlyArray<ExcalidrawElement>,
    appState: AppState,
    files: BinaryFiles,
    input: { readonly composing: boolean; readonly canEdit: boolean },
  ) {
    if (
      this.fitInitialScene !== null &&
      this.api !== null &&
      !appState.isLoading &&
      appState.width > 0
    ) {
      const fit = this.fitInitialScene;
      this.fitInitialScene = null;
      this.api.scrollToContent(fit, { fitToViewport: true, viewportZoomFactor: 0.82 });
    }
    // A remounted editor starts without the bytes of images that are still unsent.
    this.files = { ...this.files, ...files };
    const gesture = gestureIds(appState, input.composing, elements);
    const wasHeld = this.held.size > 0;
    this.held = gesture ?? new Set();
    if (gesture !== null || this.api === null) return;
    const edited =
      input.canEdit &&
      observeEditor(
        this.session,
        elements as ReadonlyArray<BoardElement>,
        appState.viewBackgroundColor,
        this.revealing,
      );
    // A change to drafts can release records that were held behind them.
    if (wasHeld || edited) this.showCanonical();
    // A draft waiting for its image bytes goes out once the editor has loaded them.
    const waiting =
      !edited && this.session.pending === null && this.session.drafts.size > 0 && input.canEdit;
    if (!edited && !waiting) return;
    if (this.flushTimer !== null) window.clearTimeout(this.flushTimer);
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = null;
      this.send();
    }, COALESCE_MS);
  }

  keepRejectedAsCopy() {
    const { api, session } = this;
    if (api === null || session.rejected === null) return;
    const copies = asEditorElements(copyWithFreshIds(session.rejected, randomUUID));
    session.rejected = null;
    this.setRejection(null);
    api.updateScene({
      elements: [...api.getSceneElementsIncludingDeleted(), ...copies],
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    this.setSaveState(hasUnsavedWork(session) ? "saving" : "saved");
  }

  discardRejected() {
    this.session.rejected = null;
    this.setRejection(null);
    this.setSaveState(hasUnsavedWork(this.session) ? "saving" : "saved");
  }

  private sync() {
    if (this.api === null || this.view === null) return;
    this.showCanonical();
    this.loadFiles();
    if (this.session.pending !== null && this.retryTimer === null && !this.sending) this.send();
  }

  private showCanonical() {
    const { api, view, session } = this;
    if (api === null || view === null) return;
    const next = reconcile(
      session,
      {
        revision: view.board.revision,
        elements: view.elements,
        orderRevision: view.board.orderRevision,
        viewBackgroundColor: view.settings.viewBackgroundColor,
      },
      api.getSceneElementsIncludingDeleted(),
      this.revealing.size === 0 ? this.held : new Set([...this.held, ...this.revealing]),
    );
    const background = view.settings.viewBackgroundColor;
    // While our own color is saving, the stream's older color must not replace it.
    const backgroundChanged =
      session.draftBackground === null &&
      session.pending?.settings === undefined &&
      session.shownBackground !== background &&
      view.board.revision >= session.backgroundRevision;
    if (next === null && !backgroundChanged) return;
    const restored = new Map(
      asEditorElements(next?.applied ?? []).map((element) => [element.id, element]),
    );
    api.updateScene({
      ...(next === null
        ? {}
        : {
            elements: next.elements.map(
              (element) => restored.get(element.id) ?? (element as ExcalidrawElement),
            ),
          }),
      ...(backgroundChanged ? { appState: { viewBackgroundColor: background } } : {}),
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    if (backgroundChanged) session.shownBackground = background;
    if (next !== null) {
      const versions = new Map(
        api.getSceneElementsIncludingDeleted().map((element) => [element.id, editorStamp(element)]),
      );
      markApplied(session, next.applied, versions, view.board);
    }
  }

  private loadFiles() {
    const { api, view } = this;
    if (api === null || view === null || this.fileRetryTimer !== null) return;
    const loaded = api.getFiles();
    const missing = view.files
      .filter((ref) => !loaded[ref.id] && !this.fetching.has(ref.id))
      .slice(0, BOARD_GET_FILES_MAX);
    if (missing.length === 0) return;
    for (const ref of missing) this.fetching.add(ref.id);
    const created = new Map(missing.map((ref) => [ref.id, ref.created]));
    void runAtomCommand(
      appAtomRegistry,
      boardEnvironment.getFiles,
      {
        environmentId: this.target.environmentId,
        input: {
          threadId: this.target.threadId,
          boardId: this.target.boardId,
          fileIds: missing.map((ref) => ref.id),
        },
      },
      { reportFailure: false },
    ).then((files) => {
      for (const ref of missing) this.fetching.delete(ref.id);
      if (this.api === null) return;
      if (files._tag !== "Success") {
        if (
          isPermanentBoardFailure(boardFailureTag(squashAtomCommandFailure(files)), files.cause)
        ) {
          return;
        }
        this.fileRetryTimer ??= window.setTimeout(() => {
          this.fileRetryTimer = null;
          this.loadFiles();
        }, RETRY_MS);
        return;
      }
      if (files.value.length === 0) return;
      this.api.addFiles(
        files.value.map((file): BinaryFileData => ({
          id: file.id as BinaryFileData["id"],
          dataURL: file.dataURL as BinaryFileData["dataURL"],
          mimeType: file.mimeType,
          created: created.get(file.id) ?? Date.now(),
        })),
      );
      this.loadFiles();
    });
  }

  private send() {
    const { session, view } = this;
    if (view === null || this.sending) return;
    let committed: Map<string, BoardElement> | undefined;
    const batch =
      session.pending ??
      takeBatch(session, {
        committedFileIds: new Set(view.files.map((file) => file.id)),
        editorFiles: { ...this.files, ...this.api?.getFiles() },
        mutationId: randomUUID(),
        committedRecord: (id) =>
          (committed ??= new Map(view.elements.map((e) => [e.id, e]))).get(id),
      });
    if (batch === null) {
      // Drafts that cannot go yet, such as an image whose bytes are still loading, wait for
      // the next edit or reopen.
      if (!hasUnsavedWork(session)) this.files = {};
      this.setSaveState(hasUnsavedWork(session) ? "retrying" : "saved");
      return;
    }
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.sending = true;
    this.ownMutations.add(batch.mutationId);
    for (const oldest of this.ownMutations) {
      if (this.ownMutations.size <= OWN_MUTATIONS_KEPT) break;
      this.ownMutations.delete(oldest);
    }
    this.setSaveState("saving");
    void runAtomCommand(
      appAtomRegistry,
      boardEnvironment.apply,
      {
        environmentId: this.target.environmentId,
        input: {
          threadId: this.target.threadId,
          boardId: this.target.boardId,
          mutationId: batch.mutationId,
          operations: batch.operations,
          ...(batch.expectedOrderRevision === undefined
            ? {}
            : { expectedOrderRevision: batch.expectedOrderRevision }),
          ...(batch.settings === undefined ? {} : { settings: batch.settings }),
          ...(batch.files.length === 0 ? {} : { files: batch.files }),
        },
      },
      { reportFailure: false },
    ).then((outcome) => {
      this.sending = false;
      if (session.pending?.mutationId !== batch.mutationId) return;
      if (outcome._tag === "Success") {
        acknowledge(session, outcome.value);
        this.showCanonical();
        this.send();
        return;
      }
      const tag = boardFailureTag(squashAtomCommandFailure(outcome));
      if (isPermanentBoardFailure(tag, outcome.cause)) {
        rejectPending(session);
        this.showCanonical();
        const kind = tag === "BoardConflictError" ? "conflict" : "rejected";
        this.setRejection({ kind, canKeepCopy: session.rejected !== null });
        this.setSaveState(kind);
        return;
      }
      // The receipt may have been lost after commit, so the same mutation id is retried.
      this.setSaveState("retrying");
      this.retryTimer = window.setTimeout(() => this.send(), RETRY_MS);
    });
  }
}

const controllers = new Map<string, BoardController>();

export function boardController(key: string, target: BoardTarget): BoardController {
  let controller = controllers.get(key);
  if (controller === undefined) {
    // Boards closed with nothing left to save are dropped so their scenes and images are freed.
    for (const [other, existing] of controllers) if (existing.isIdle()) controllers.delete(other);
    controller = new BoardController(target);
    controllers.set(key, controller);
  }
  return controller;
}
