import type { BoardView } from "@t3tools/client-runtime/state/board";
import type { BoardElement } from "@t3tools/contracts";
import type { BoardDrawEffect } from "@t3tools/contracts/settings";

/** Elements one agent batch animates; the rest of the batch appears at once. */
export const AGENT_DRAW_MAX_ANIMATED = 24;
/** Every animated element of a batch is on the canvas within this time. */
export const AGENT_DRAW_BUDGET_MS = 1_600;
const STAGGER_MAX_GAP_MS = 120;
const TRACE_MAX_GAP_MS = 250;
const TRACE_MS = 600;
const TYPE_MS = 400;

const TRACED_TYPES = new Set(["rectangle", "diamond", "ellipse", "arrow", "line", "freedraw"]);

export interface AgentDrawStep {
  readonly id: string;
  /** `appear` drops the element in at its start; the others draw it on an overlay first. */
  readonly kind: "appear" | "trace" | "type";
  readonly startMs: number;
  /** When the element joins the canvas and its overlay goes away. */
  readonly endMs: number;
}

/**
 * The OS reduced-motion preference turns the effect off. Panel animations do not: they default
 * to off to spare layout work on resizing panels, which this one-shot overlay does not do.
 */
export function resolveBoardDrawEffect(
  setting: BoardDrawEffect,
  input: { readonly reducedMotion: boolean },
): BoardDrawEffect {
  return input.reducedMotion ? "off" : setting;
}

/**
 * Records a live agent batch created, in drawing order. The protocol does not name a delta's
 * author, so another writer's delta during this thread's run counts as the agent's. Snapshots,
 * which also carry imports and reconnect catch-up, our own batches, and edits to records the
 * editor already shows never animate.
 */
export function agentDrawCandidates(input: {
  readonly view: Extract<BoardView, { status: "ready" }>;
  readonly agentActive: boolean;
  readonly isOwnMutation: (mutationId: string) => boolean;
  readonly isShown: (id: string) => boolean;
}): ReadonlyArray<BoardElement> {
  const { view } = input;
  if (
    !input.agentActive ||
    view.changed === "all" ||
    view.mutationId === null ||
    input.isOwnMutation(view.mutationId)
  ) {
    return [];
  }
  const changed = view.changed;
  return view.elements.filter(
    (element) => changed.has(element.id) && !element.isDeleted && !input.isShown(element.id),
  );
}

/**
 * Records the agent's run created or changed, for a board its drawing just opened: the editor
 * mounts from a snapshot, so the batch that opened it is told apart by each record's
 * server-stamped `updated` time against the run's start on the same clock.
 */
export function agentRunRecords(
  elements: ReadonlyArray<BoardElement>,
  runStartedAt: number,
): ReadonlyArray<BoardElement> {
  return elements.filter(
    (element) =>
      !element.isDeleted && typeof element.updated === "number" && element.updated >= runStartedAt,
  );
}

/** When each element of a batch starts and lands; elements without a step appear at once. */
export function planAgentDraw(
  effect: BoardDrawEffect,
  elements: ReadonlyArray<Pick<BoardElement, "id" | "type">>,
): ReadonlyArray<AgentDrawStep> {
  if (effect === "off" || elements.length === 0) return [];
  const animated = elements.slice(0, AGENT_DRAW_MAX_ANIMATED);
  const count = animated.length;
  if (effect === "stagger") {
    const gap = Math.min(STAGGER_MAX_GAP_MS, (AGENT_DRAW_BUDGET_MS - TYPE_MS) / count);
    return animated.map((element, i) => {
      const startMs = Math.round(i * gap);
      return element.type === "text"
        ? { id: element.id, kind: "type", startMs, endMs: startMs + TYPE_MS }
        : { id: element.id, kind: "appear", startMs, endMs: startMs };
    });
  }
  const gap = Math.min(
    TRACE_MAX_GAP_MS,
    (AGENT_DRAW_BUDGET_MS - TRACE_MS) / Math.max(1, count - 1),
  );
  return animated.map((element, i) => {
    const startMs = Math.round(i * gap);
    if (element.type === "text") {
      return { id: element.id, kind: "type", startMs, endMs: startMs + TYPE_MS };
    }
    if (TRACED_TYPES.has(element.type)) {
      return { id: element.id, kind: "trace", startMs, endMs: startMs + TRACE_MS };
    }
    return { id: element.id, kind: "appear", startMs, endMs: startMs };
  });
}
