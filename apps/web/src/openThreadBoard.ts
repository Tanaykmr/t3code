import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type BoardId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useEffect } from "react";

import { useRightPanelStore } from "./rightPanelStore";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { boardEnvironment } from "./state/board";
import { readEnvironmentScope } from "./state/session";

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

export function useAgentBoardReveal(threadRef: ScopedThreadRef | null): void {
  const environmentId = threadRef?.environmentId;
  const threadId = threadRef?.threadId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follows live board reveal requests for the viewed thread.
  useEffect(() => {
    if (!environmentId || !threadId) return;
    const ref: ScopedThreadRef = { environmentId, threadId };
    let revealed: BoardId | undefined;
    return appAtomRegistry.subscribe(
      boardEnvironment.reveals({ environmentId, input: { threadId } }),
      (event) => {
        if (event._tag !== "Success" || event.value.boardId === revealed) return;
        revealed = event.value.boardId;
        const panels = useRightPanelStore.getState();
        panels.openProactive(
          ref,
          { id: "excalidraw", kind: "excalidraw" },
          panels.getUserActionRevision(ref),
          true,
        );
      },
    );
  }, [environmentId, threadId]);
}
