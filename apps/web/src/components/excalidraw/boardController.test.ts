import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { BoardId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("@excalidraw/excalidraw", () => ({
  CaptureUpdateAction: { IMMEDIATELY: "IMMEDIATELY", NEVER: "NEVER" },
  restoreElements: (elements: unknown) => elements,
}));
vi.mock("../../rpc/atomRegistry", () => ({ appAtomRegistry: {} }));
vi.mock("../../state/board", () => ({
  boardEnvironment: { apply: "apply", getFiles: "getFiles" },
}));
const { command } = vi.hoisted(() => ({ command: vi.fn() }));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  runAtomCommand: command,
  squashAtomCommandFailure: (failure: { error: unknown }) => failure.error,
}));

const { overlay } = vi.hoisted(() => ({
  overlay: { create: vi.fn(), remove: vi.fn(), dispose: vi.fn() },
}));
vi.mock("./agentDrawOverlay", () => ({
  createAgentDrawOverlay: (input: unknown) => {
    overlay.create(input);
    return { remove: overlay.remove, dispose: overlay.dispose };
  },
}));

const { boardController } = await import("./boardController");
import type { ReadyBoardView } from "./boardController";

const target = (boardId: string) => ({
  environmentId: "env" as EnvironmentId,
  threadId: "thread" as ThreadId,
  boardId: boardId as BoardId,
});
const editor = { addFiles: () => {} } as unknown as ExcalidrawImperativeAPI;

const ready = (key: string): ReadyBoardView => ({
  status: "ready",
  board: {
    ...target(key),
    sceneFormatVersion: 1,
    revision: 0,
    orderRevision: 0,
    createdAt: "2026-11-24T00:00:00.000Z",
    updatedAt: "2026-11-24T00:00:00.000Z",
  },
  elements: [],
  settings: { viewBackgroundColor: "#ffffff" },
  files: [],
  changed: "all",
  mutationId: null,
});

const retryingEditor = () => ({
  addFiles: vi.fn(),
  getFiles: () => ({}),
  getSceneElementsIncludingDeleted: (): ReadonlyArray<ExcalidrawElement> => [],
  updateScene: vi.fn(),
});

describe("boardController", () => {
  it("frees a closed, saved board once another board opens, but keeps an open one", () => {
    const open = boardController("open", target("open"));
    open.attach(editor);
    const closed = boardController("closed", target("closed"));
    closed.attach(editor);
    closed.detach();

    boardController("next", target("next"));

    expect(boardController("open", target("open"))).toBe(open);
    expect(boardController("closed", target("closed"))).not.toBe(closed);
  });

  it("hydrates images after a transient failure without another board event", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    const board = boardController("hydrate", target("hydrate"));
    const api = retryingEditor();
    const file = { id: "image", mimeType: "image/png", dataURL: "data:image/png;base64,AA==" };
    const addFiles = api.addFiles.mockImplementation(() => {
      api.getFiles = () => ({ [file.id]: file });
    });
    command
      .mockReset()
      .mockResolvedValueOnce({ _tag: "Failure", cause: Cause.fail(new Error("disconnected")) })
      .mockResolvedValueOnce({ _tag: "Success", value: [file] });
    try {
      const view = {
        ...ready("hydrate"),
        files: [
          { id: file.id, mimeType: "image/png" as const, size: 1, digest: "digest", created: 1 },
        ],
      };
      board.initialScene(view);
      board.attach(api as unknown as ExcalidrawImperativeAPI);
      await Promise.resolve();
      await vi.runOnlyPendingTimersAsync();
      expect(command).toHaveBeenCalledTimes(2);
      expect(addFiles).toHaveBeenCalledExactlyOnceWith([{ ...file, created: 1 }]);
    } finally {
      board.detach();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("retries a failed storage write with the original mutation id", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    const board = boardController("retry-write", target("retry-write"));
    const api = retryingEditor();
    command
      .mockReset()
      .mockResolvedValueOnce({
        _tag: "Failure",
        cause: Cause.fail({ _tag: "BoardStorageError" }),
        error: { _tag: "BoardStorageError" },
      })
      .mockResolvedValueOnce({
        _tag: "Success",
        value: { revision: 1, orderRevision: 0, elements: [] },
      });
    try {
      board.initialScene(ready("retry-write"));
      board.attach(api as unknown as ExcalidrawImperativeAPI);
      board.onChange(
        [],
        {
          cursorButton: "up",
          newElement: null,
          multiElement: null,
          editingTextElement: null,
          viewBackgroundColor: "#000000",
        } as AppState,
        {},
        { composing: false, canEdit: true },
      );
      await vi.runOnlyPendingTimersAsync();
      expect(board.getSaveState()).toBe("retrying");
      await vi.runOnlyPendingTimersAsync();
      expect(command).toHaveBeenCalledTimes(2);
      expect(command.mock.calls[1]?.[2]).toEqual(command.mock.calls[0]?.[2]);
      expect(board.getRejection()).toBeNull();
      expect(board.getSaveState()).toBe("saved");
    } finally {
      board.detach();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it.each(["omitted", "tombstoned"])(
    "reports a rejected deletion with the element %s and offers no copy",
    async (representation) => {
      vi.useFakeTimers();
      vi.stubGlobal("window", globalThis);
      const board = boardController("delete-conflict", target("delete-conflict"));
      const api = retryingEditor();
      const error = { _tag: "BoardConflictError" };
      command
        .mockReset()
        .mockResolvedValueOnce({ _tag: "Failure", cause: Cause.fail(error), error });
      try {
        let elements: ReadonlyArray<ExcalidrawElement> = board.initialScene({
          ...ready("delete-conflict"),
          elements: [
            {
              id: "shape",
              type: "rectangle",
              index: "a0",
              version: 1,
              versionNonce: 1,
              isDeleted: false,
            },
          ],
        }).elements;
        api.getSceneElementsIncludingDeleted = () => elements;
        api.updateScene.mockImplementation(
          (scene: { elements?: ReadonlyArray<ExcalidrawElement> }) => {
            elements = scene.elements ?? elements;
          },
        );
        board.attach(api as unknown as ExcalidrawImperativeAPI);
        elements =
          representation === "omitted"
            ? []
            : elements.map((element) => ({ ...element, version: 2, isDeleted: true }));
        board.onChange(
          elements,
          {
            cursorButton: "up",
            newElement: null,
            multiElement: null,
            editingTextElement: null,
            viewBackgroundColor: "#ffffff",
          } as AppState,
          {},
          { composing: false, canEdit: true },
        );
        await vi.runOnlyPendingTimersAsync();
        expect(command.mock.calls[0]?.[2]).toMatchObject({
          input: { operations: [{ type: "delete", id: "shape" }] },
        });
        expect(elements[0]?.isDeleted).toBe(false);
        expect(board.getRejection()).toEqual({ kind: "conflict", canKeepCopy: false });
        board.discardRejected();
        expect(board.getRejection()).toBeNull();
      } finally {
        board.detach();
        vi.unstubAllGlobals();
        vi.useRealTimers();
      }
    },
  );
});

describe("boardController agent drawing", () => {
  const shape = (id: string, type = "rectangle") => ({
    id,
    type,
    index: `a${id}`,
    version: 1,
    versionNonce: 1,
    isDeleted: false,
  });

  /** An editor over a board showing `existing`; returns the ids it currently shows. */
  const open = (key: string, existing: ReadonlyArray<ReturnType<typeof shape>>) => {
    const board = boardController(key, target(key));
    let elements: ReadonlyArray<ExcalidrawElement> = board.initialScene({
      ...ready(key),
      elements: existing,
    }).elements;
    const api = {
      ...retryingEditor(),
      getSceneElementsIncludingDeleted: () => elements,
      getAppState: () => ({ scrollX: 0, scrollY: 0, zoom: { value: 1 }, theme: "light" }),
      onScrollChange: () => () => {},
    };
    api.updateScene.mockImplementation((scene: { elements?: ReadonlyArray<ExcalidrawElement> }) => {
      elements = scene.elements ?? elements;
    });
    board.attach(api as unknown as ExcalidrawImperativeAPI);
    return { board, shown: () => elements.map((element) => element.id) };
  };

  const delta = (
    key: string,
    elements: ReadonlyArray<ReturnType<typeof shape>>,
    changed: ReadonlyArray<string>,
    mutationId = "agent",
  ): ReadyBoardView => ({
    ...ready(key),
    board: { ...ready(key).board, revision: 1 },
    elements,
    changed: new Set(changed),
    mutationId,
  });

  let visibility: "visible" | "hidden" = "visible";
  const listeners = new Set<() => void>();
  const withDom = async (run: () => Promise<void> | void) => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => setTimeout(callback, 0));
    vi.stubGlobal("document", {
      get visibilityState() {
        return visibility;
      },
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    });
    overlay.create.mockReset();
    overlay.remove.mockReset();
    overlay.dispose.mockReset();
    try {
      await run();
    } finally {
      visibility = "visible";
      listeners.clear();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  };

  it("keeps an agent's new shapes off the canvas until each stagger step lands", () =>
    withDom(async () => {
      const { board, shown } = open("stagger", [shape("0")]);
      board.setView(delta("stagger", [shape("0"), shape("1"), shape("2")], ["1", "2"]), {
        effect: "stagger",
        agentActive: true,
      });
      expect(shown()).toEqual(["0"]);
      await vi.advanceTimersByTimeAsync(100);
      expect(shown()).toEqual(["0", "1"]);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(shown()).toEqual(["0", "1", "2"]);
      expect(listeners.size).toBe(0);
      board.detach();
    }));

  it.each([
    ["no agent is running", { effect: "draw-on", agentActive: false }, "agent"],
    ["the effect is off", { effect: "off", agentActive: true }, "agent"],
  ] as const)("shows a delta at once when %s", (_, draw, mutationId) =>
    withDom(() => {
      const { board, shown } = open(`instant-${draw.effect}`, []);
      board.setView(delta(`instant-${draw.effect}`, [shape("1")], ["1"], mutationId), draw);
      expect(shown()).toEqual(["1"]);
      board.detach();
    }),
  );

  it("shows its own saved batch at once", () =>
    withDom(async () => {
      const { board } = open("own", []);
      command.mockReset().mockResolvedValue({
        _tag: "Success",
        value: {
          revision: 1,
          orderRevision: 0,
          elements: [{ id: "1", version: 1, versionNonce: 1, index: "a1" }],
        },
      });
      board.onChange(
        [shape("1") as unknown as ExcalidrawElement],
        {
          cursorButton: "up",
          newElement: null,
          multiElement: null,
          editingTextElement: null,
          viewBackgroundColor: "#ffffff",
        } as AppState,
        {},
        { composing: false, canEdit: true },
      );
      await vi.runOnlyPendingTimersAsync();
      const sent = (command.mock.calls[0]![2] as { input: { mutationId: string } }).input;
      board.setView(delta("own", [shape("1")], ["1"], sent.mutationId), {
        effect: "draw-on",
        agentActive: true,
      });
      expect(overlay.create).not.toHaveBeenCalled();
      board.detach();
    }));

  it("draws in the batch whose live reveal opened the board, once per run", () =>
    withDom(async () => {
      const board = boardController("intro", target("intro"));
      const view = {
        ...ready("intro"),
        elements: [
          { ...shape("0"), updated: 100 },
          { ...shape("1"), updated: 2_000 },
        ],
      };
      const intro = { effect: "stagger", runId: "run", runStartedAt: 1_000 } as const;
      // React development mode runs the initializer and the mount effect twice.
      board.initialScene(view, intro);
      let elements: ReadonlyArray<ExcalidrawElement> = board.initialScene(view, intro).elements;
      expect(elements.map((element) => element.id)).toEqual(["0"]);
      const api = {
        ...retryingEditor(),
        getSceneElementsIncludingDeleted: () => elements,
      };
      api.updateScene.mockImplementation(
        (scene: { elements?: ReadonlyArray<ExcalidrawElement> }) => {
          elements = scene.elements ?? elements;
        },
      );
      // The overlay mounts before the editor attaches here; either order starts the drawing.
      board.setOverlayHost({} as HTMLElement);
      board.detach();
      board.setOverlayHost({} as HTMLElement);
      board.attach(api as unknown as ExcalidrawImperativeAPI);
      board.setView(view, { effect: "stagger", agentActive: true });
      expect(overlay.create).not.toHaveBeenCalled();
      expect(elements.map((element) => element.id)).toEqual(["0"]);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(elements.map((element) => element.id)).toEqual(["0", "1"]);
      board.detach();
      // Reopening the board later in the same run shows everything at once.
      expect(board.initialScene(view, intro).elements.map((element) => element.id)).toEqual([
        "0",
        "1",
      ]);
    }));

  it("keeps a drawing it already showed when the board reopens in the same run", () =>
    withDom(async () => {
      const key = "reopen-shown";
      const { board, shown } = open(key, []);
      const drawn = { ...shape("1"), updated: 2_000 };
      const view = delta(key, [drawn], ["1"]);
      board.setView(view, { effect: "stagger", agentActive: true });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(shown()).toEqual(["1"]);
      board.detach();
      command.mockReset().mockReturnValue(new Promise(() => {}));
      const intro = { effect: "stagger", runId: "run", runStartedAt: 1_000 } as const;
      const elements = board.initialScene(view, intro).elements;
      board.attach({
        ...retryingEditor(),
        getSceneElementsIncludingDeleted: () => elements,
      } as unknown as ExcalidrawImperativeAPI);
      board.setOverlayHost({} as HTMLElement);
      board.onChange(
        elements,
        {
          cursorButton: "up",
          newElement: null,
          multiElement: null,
          editingTextElement: null,
          viewBackgroundColor: "#ffffff",
        } as AppState,
        {},
        { composing: false, canEdit: true },
      );
      await vi.advanceTimersByTimeAsync(2_000);
      expect(command).not.toHaveBeenCalled();
      expect(elements.map((element) => element.id)).toEqual(["1"]);
      board.detach();
    }));

  it("skips the effect while the page is hidden", () =>
    withDom(() => {
      visibility = "hidden";
      const { board, shown } = open("hidden", []);
      board.setView(delta("hidden", [shape("1")], ["1"]), { effect: "draw-on", agentActive: true });
      expect(shown()).toEqual(["1"]);
      board.detach();
    }));

  it("traces on an overlay, then lands each element and drops its drawing", () =>
    withDom(async () => {
      const { board, shown } = open("trace", []);
      board.setOverlayHost({} as HTMLElement);
      board.setView(delta("trace", [shape("1"), shape("2", "text")], ["1", "2"]), {
        effect: "draw-on",
        agentActive: true,
      });
      expect(overlay.create).toHaveBeenCalledOnce();
      expect(shown()).toEqual([]);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(shown()).toEqual(["1", "2"]);
      expect(overlay.remove.mock.calls.flat(2)).toEqual(["1", "2"]);
      expect(overlay.dispose).toHaveBeenCalledOnce();
      board.detach();
    }));

  it.each([
    ["the agent deletes an element it is drawing", "delete"],
    ["a snapshot replaces the scene", "snapshot"],
  ] as const)("stops the drawing and shows the latest scene when %s", (_, update) =>
    withDom(() => {
      const key = `supersede-${update}`;
      const { board, shown } = open(key, []);
      board.setOverlayHost({} as HTMLElement);
      board.setView(delta(key, [shape("1"), shape("2")], ["1", "2"]), {
        effect: "draw-on",
        agentActive: true,
      });
      expect(shown()).toEqual([]);
      const next =
        update === "delete"
          ? delta(key, [{ ...shape("1"), version: 2, isDeleted: true }, shape("2")], ["1"])
          : { ...delta(key, [shape("2")], []), changed: "all" as const, mutationId: null };
      board.setView(
        { ...next, board: { ...ready(key).board, revision: 2 } },
        { effect: "draw-on", agentActive: true },
      );
      expect(overlay.dispose).toHaveBeenCalledOnce();
      expect(listeners.size).toBe(0);
      expect(shown()).toEqual(update === "delete" ? ["1", "2"] : ["2"]);
      board.detach();
    }),
  );

  it.each([
    ["a newer batch arrives", "batch"],
    ["the page is hidden", "hidden"],
    ["the panel closes", "detach"],
  ] as const)("lands the rest of a drawing at once when %s", (_, interruption) =>
    withDom(() => {
      const key = `interrupt-${interruption}`;
      const { board, shown } = open(key, []);
      board.setOverlayHost({} as HTMLElement);
      const first = [shape("1"), shape("2")];
      board.setView(delta(key, first, ["1", "2"]), { effect: "draw-on", agentActive: true });
      expect(shown()).toEqual([]);
      if (interruption === "batch") {
        board.setView(
          {
            ...delta(key, [...first, shape("3")], ["3"]),
            board: { ...ready(key).board, revision: 2 },
          },
          { effect: "draw-on", agentActive: true },
        );
        expect(shown()).toEqual(["1", "2"]);
      } else if (interruption === "hidden") {
        visibility = "hidden";
        for (const listener of listeners) listener();
        expect(shown()).toEqual(["1", "2"]);
      } else {
        board.detach();
        expect(listeners.size).toBe(0);
      }
      expect(overlay.dispose).toHaveBeenCalledOnce();
      board.detach();
    }),
  );
});
