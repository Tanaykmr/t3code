import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type BoardRevealEvent,
  type RunId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { msg } from "gt-react";
import { useEffect, useEffectEvent } from "react";

import { type DraftId, useComposerDraftStore } from "./composerDraftStore";
import { m } from "./i18n/messages";
import { useRightPanelStore } from "./rightPanelStore";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { boardEnvironment } from "./state/board";
import { waitForThreadShell } from "./state/entities";
import { readEnvironmentScope } from "./state/session";

const agentOpenedBoards = new Map<string, RunId>();

/** The run whose live drawing opened this thread's board, so that first batch is drawn in. */
export function agentOpenedBoardRun(threadRef: ScopedThreadRef): RunId | undefined {
  return agentOpenedBoards.get(scopedThreadKey(threadRef));
}

/** Opening the board from an explicit action creates it; reopening a closed panel does not. */
export function openThreadBoard(threadRef: ScopedThreadRef): void {
  useRightPanelStore.getState().open(threadRef, "excalidraw");
  if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
  // An older server without boards says so in the panel instead.
  void runAtomCommand(
    appAtomRegistry,
    boardEnvironment.create,
    { environmentId: threadRef.environmentId, input: { threadId: threadRef.threadId } },
    { reportFailure: false },
  );
}

export function threadStillStartingError(): Error {
  return new Error(m(msg("This thread is still starting. Try again in a moment.")));
}

type DraftThreadStarter = () => Promise<ScopedThreadRef | null>;

const draftThreadStarters = new Map<DraftId, DraftThreadStarter>();

/** The chat view showing a draft starts its thread with the settings its composer holds. */
export function registerDraftThreadStarter(
  draftId: DraftId,
  start: DraftThreadStarter,
): () => void {
  draftThreadStarters.set(draftId, start);
  return () => {
    if (draftThreadStarters.get(draftId) === start) draftThreadStarters.delete(draftId);
  };
}

/**
 * A board belongs to a thread, so a draft starts its thread first under the draft's reserved id
 * and hands its composer over, as a first send would.
 */
export async function openDraftThreadBoard(draftId: DraftId): Promise<void> {
  const threadRef =
    (await draftThreadStarters.get(draftId)?.()) ?? (await promotedDraftThread(draftId));
  if (threadRef) openThreadBoard(threadRef);
}

/** A first send still creating the draft's thread hands the draft over itself; wait for it. */
async function promotedDraftThread(draftId: DraftId): Promise<ScopedThreadRef | null> {
  const promotedTo = useComposerDraftStore.getState().getDraftSession(draftId)?.promotedTo;
  if (!promotedTo) return null;
  if (!(await waitForThreadShell(promotedTo, 30_000))) throw threadStillStartingError();
  return promotedTo;
}

export function useAgentBoardReveal(
  threadRef: ScopedThreadRef | null,
  activeRunId: RunId | null,
): void {
  const environmentId = threadRef?.environmentId;
  const threadId = threadRef?.threadId;
  const runningTurn = useEffectEvent(() => activeRunId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follows live board reveal requests for the viewed thread.
  useEffect(() => {
    if (!environmentId || !threadId) return;
    const ref: ScopedThreadRef = { environmentId, threadId };
    const key = scopedThreadKey(ref);
    let revealed: BoardRevealEvent | undefined;
    const stopReveals = appAtomRegistry.subscribe(
      boardEnvironment.reveals({ environmentId, input: { threadId } }),
      (event) => {
        if (
          event._tag !== "Success" ||
          (event.value.boardId === revealed?.boardId && event.value.runId === revealed.runId)
        )
          return;
        revealed = event.value;
        const panels = useRightPanelStore.getState();
        const opened = panels.openProactive(
          ref,
          { id: "excalidraw", kind: "excalidraw", turnId: event.value.runId },
          panels.getUserActionRevision(ref),
          true,
        );
        if (opened && event.value.runId !== undefined)
          agentOpenedBoards.set(key, event.value.runId);
      },
    );
    const stopCloses = useRightPanelStore.subscribe((next, previous) => {
      if (next.userActionRevisionByThreadKey[key] === previous.userActionRevisionByThreadKey[key])
        return;
      const turnId = runningTurn();
      if (turnId === null) return;
      const before = previous.byThreadKey[key];
      const after = next.byThreadKey[key];
      const removed =
        before?.surfaces.some((surface) => surface.kind === "excalidraw") &&
        !after?.surfaces.some((surface) => surface.kind === "excalidraw");
      const hidden = before?.activeSurfaceId === "excalidraw" && before.isOpen && !after?.isOpen;
      if (removed || hidden) next.dismissAgentBoard(ref, turnId);
    });
    return () => {
      stopCloses();
      stopReveals();
    };
  }, [environmentId, threadId]);
}
