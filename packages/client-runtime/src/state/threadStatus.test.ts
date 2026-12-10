import { expect, it } from "vite-plus/test";
import { RunId } from "@t3tools/contracts";

import type { EnvironmentThreadShell } from "./models.ts";
import { hasUnseenCompletion } from "./threadStatus.ts";

it("does not make a completed quiet bot routine unread", () => {
  const latestRun = {
    runId: RunId.make("run"),
    status: "completed",
    requestedAt: null,
    startedAt: null,
    completedAt: "2026-12-10T11:00:00Z",
    assistantMessageId: null,
  } satisfies NonNullable<EnvironmentThreadShell["latestRun"]>;
  const lastVisitedAt = "2026-12-10T10:00:00Z";

  expect(hasUnseenCompletion({ lastVisitedAt, latestRun })).toBe(true);
  expect(
    hasUnseenCompletion({ lastVisitedAt, latestRun: { ...latestRun, quietRoutine: true } }),
  ).toBe(false);
});
