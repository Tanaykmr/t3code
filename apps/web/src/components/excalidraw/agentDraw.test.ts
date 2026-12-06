import type { BoardElement } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  AGENT_DRAW_BUDGET_MS,
  AGENT_DRAW_MAX_ANIMATED,
  agentDrawCandidates,
  agentRunRecords,
  planAgentDraw,
  resolveBoardDrawEffect,
} from "./agentDraw";
import type { ReadyBoardView } from "./boardController";

const element = (id: string, type = "rectangle", isDeleted = false): BoardElement => ({
  id,
  type,
  index: `a${id}`,
  version: 1,
  versionNonce: 1,
  isDeleted,
});

const view = (
  elements: ReadonlyArray<BoardElement>,
  changed: ReadyBoardView["changed"],
  mutationId: string | null = "agent-batch",
): ReadyBoardView => ({
  status: "ready",
  board: {
    boardId: "board",
    threadId: "thread",
    sceneFormatVersion: 1,
    revision: 3,
    orderRevision: 3,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
  } as ReadyBoardView["board"],
  elements,
  settings: { viewBackgroundColor: "#ffffff" },
  files: [],
  changed,
  mutationId,
});

const candidates = (
  next: ReadyBoardView,
  options: { agentActive?: boolean; own?: string; shown?: ReadonlyArray<string> } = {},
) =>
  agentDrawCandidates({
    view: next,
    agentActive: options.agentActive ?? true,
    isOwnMutation: (id) => id === options.own,
    isShown: (id) => options.shown?.includes(id) ?? false,
  }).map((record) => record.id);

describe("agentDrawCandidates", () => {
  it("animates records another writer created in a live delta during the agent's run", () => {
    const next = view([element("1"), element("2"), element("3")], new Set(["2", "3"]));
    expect(candidates(next, { shown: ["1"] })).toEqual(["2", "3"]);
  });

  it("never animates snapshots, which also carry imports and reconnect catch-up", () => {
    expect(candidates(view([element("1")], "all", null))).toEqual([]);
  });

  it("never animates our own batches or edits made while no agent is running", () => {
    const next = view([element("1")], new Set(["1"]), "mine");
    expect(candidates(next, { own: "mine" })).toEqual([]);
    expect(candidates(view([element("1")], new Set(["1"])), { agentActive: false })).toEqual([]);
  });

  it("leaves edits to shown records and deletions alone", () => {
    const next = view([element("1"), element("2", "rectangle", true)], new Set(["1", "2"]));
    expect(candidates(next, { shown: ["1"] })).toEqual([]);
  });
});

describe("agentRunRecords", () => {
  it("picks the live records the current run stamped, for a board its drawing opened", () => {
    const records = [
      { ...element("old"), updated: 100 },
      { ...element("new"), updated: 2_000 },
      { ...element("gone", "rectangle", true), updated: 2_000 },
      element("unstamped"),
    ];
    expect(agentRunRecords(records, 1_000).map((record) => record.id)).toEqual(["new"]);
  });
});

describe("resolveBoardDrawEffect", () => {
  it("turns the effect off under reduced motion", () => {
    expect(resolveBoardDrawEffect("draw-on", { reducedMotion: true })).toBe("off");
    expect(resolveBoardDrawEffect("stagger", { reducedMotion: false })).toBe("stagger");
  });
});

describe("planAgentDraw", () => {
  const batch = (count: number, type = "rectangle") =>
    Array.from({ length: count }, (_, i) => ({ id: String(i), type }));

  it("plans nothing when the effect is off", () => {
    expect(planAgentDraw("off", batch(3))).toEqual([]);
  });

  it("staggers elements in drawing order and types text out", () => {
    const steps = planAgentDraw("stagger", [
      { id: "box", type: "rectangle" },
      { id: "label", type: "text" },
    ]);
    expect(steps.map((step) => [step.id, step.kind])).toEqual([
      ["box", "appear"],
      ["label", "type"],
    ]);
    expect(steps[0]!.endMs).toBe(steps[0]!.startMs);
    expect(steps[1]!.startMs).toBeGreaterThan(steps[0]!.startMs);
  });

  it("traces shapes, arrows, lines and freedraw, and drops other types in", () => {
    const types = ["rectangle", "diamond", "ellipse", "arrow", "line", "freedraw", "text", "image"];
    const steps = planAgentDraw(
      "draw-on",
      types.map((type) => ({ id: type, type })),
    );
    expect(Object.fromEntries(steps.map((step) => [step.id, step.kind]))).toEqual({
      rectangle: "trace",
      diamond: "trace",
      ellipse: "trace",
      arrow: "trace",
      line: "trace",
      freedraw: "trace",
      text: "type",
      image: "appear",
    });
  });

  it.each(["stagger", "draw-on"] as const)(
    "caps a large %s batch and lands it within the budget",
    (effect) => {
      const steps = planAgentDraw(effect, batch(120));
      expect(steps).toHaveLength(AGENT_DRAW_MAX_ANIMATED);
      expect(Math.max(...steps.map((step) => step.endMs))).toBeLessThanOrEqual(
        AGENT_DRAW_BUDGET_MS,
      );
      const texts = planAgentDraw(effect, batch(AGENT_DRAW_MAX_ANIMATED, "text"));
      expect(Math.max(...texts.map((step) => step.endMs))).toBeLessThanOrEqual(
        AGENT_DRAW_BUDGET_MS,
      );
    },
  );
});
