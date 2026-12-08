import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { DraftId, markPromotedDraftThreadByRef, useComposerDraftStore } from "./composerDraftStore";
import { openDraftThreadBoard } from "./openThreadBoard";

const shellArrival = vi.hoisted(() => ({ resolve: (_arrived: boolean) => {} }));
const runAtomCommand = vi.hoisted(() => vi.fn());

vi.mock(import("./state/entities"), async (original) => ({
  ...(await original()),
  waitForThreadShell: () =>
    new Promise<boolean>((resolve) => {
      shellArrival.resolve = resolve;
    }),
}));
vi.mock(import("./state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));
vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  runAtomCommand,
}));

const environmentId = EnvironmentId.make("environment-board");
const threadId = ThreadId.make("thread-board");
const draftId = DraftId.make("draft-board");

afterEach(() => {
  useComposerDraftStore.getState().clearDraftThread(draftId);
  runAtomCommand.mockReset();
});

it("a draft whose first send is still creating its thread creates the board once the thread exists", async () => {
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(
      scopeProjectRef(environmentId, ProjectId.make("project-board")),
      draftId,
      { threadId },
    );
  markPromotedDraftThreadByRef(scopeThreadRef(environmentId, threadId));

  const opened = openDraftThreadBoard(draftId);
  await Promise.resolve();
  expect(runAtomCommand).not.toHaveBeenCalled();

  shellArrival.resolve(true);
  await opened;
  expect(runAtomCommand).toHaveBeenCalledOnce();
  expect(runAtomCommand.mock.calls[0]?.[2]).toEqual({ environmentId, input: { threadId } });
});
