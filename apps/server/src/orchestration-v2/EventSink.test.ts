import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";

import { BoatGuestActivity, makeBoatGuestActivity } from "../boat/BoatGuestActivity.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import { planProjectCommand } from "./ProjectCommands.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const layer = EventSink.layer.pipe(
  Layer.provideMerge(
    Layer.merge(
      EventStore.layer,
      ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
    ),
  ),
  Layer.provide(Sqlite.layerMemory),
);

it.effect("protects persisted agent work and rejects a run racing a Boat stop reservation", () => {
  let monotonicMs = 0;
  const activity = makeBoatGuestActivity(
    { load: () => null, reserve: () => {}, release: () => {} },
    () => monotonicMs,
  );
  return Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const at = yield* DateTime.now;
    const threadId = ThreadId.make("boat-thread");
    const providerInstanceId = ProviderInstanceId.make("codex");
    const run: OrchestrationV2Run = {
      id: RunId.make("boat-run"),
      threadId,
      ordinal: 1,
      providerInstanceId,
      modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
      providerThreadId: null,
      userMessageId: MessageId.make("boat-user-message"),
      rootNodeId: null,
      activeAttemptId: null,
      status: "running",
      requestedAt: at,
      startedAt: at,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    };
    const reserve = {
      kind: "reserve",
      id: "00000000-0000-4000-8000-000000000001",
      idleForMs: 100,
    } as const;
    yield* sink.write({
      events: [
        {
          id: EventId.make("boat-run-started"),
          threadId,
          occurredAt: at,
          type: "run.created",
          payload: run,
        },
      ],
    });
    activity.markReady();
    monotonicMs += 1_000;
    assert.deepEqual(yield* activity.report(reserve), {
      busy: true,
      idleForMs: 0,
      reserved: false,
    });

    yield* sink.write({
      events: [
        {
          id: EventId.make("boat-run-completed"),
          threadId,
          occurredAt: at,
          type: "run.updated",
          payload: { ...run, status: "completed", completedAt: at },
        },
      ],
    });
    assert.deepEqual(yield* activity.report(reserve), {
      busy: false,
      idleForMs: 0,
      reserved: false,
    });
    monotonicMs += 100;
    assert.deepEqual(yield* activity.report(reserve), {
      busy: false,
      idleForMs: 100,
      reserved: true,
    });
    const rejected = yield* sink
      .write({
        events: [
          {
            id: EventId.make("boat-second-run"),
            threadId,
            occurredAt: at,
            type: "run.created",
            payload: { ...run, id: RunId.make("boat-second-run"), ordinal: 2 },
          },
        ],
      })
      .pipe(Effect.flip);
    assert.equal(rejected._tag, "EventSinkWriteError");
  }).pipe(Effect.provide(layer.pipe(Layer.provide(Layer.succeed(BoatGuestActivity, activity)))));
});

it.effect("rejects a planned fork whose source was deleted before it committed", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const sourceId = ThreadId.make("fork-source");
    const targetId = ThreadId.make("fork-target");
    const providerInstanceId = ProviderInstanceId.make("codex");
    const source: OrchestrationV2AppThread = {
      id: sourceId,
      projectId: ProjectId.make("project"),
      title: "Source",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId,
      modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { rootThreadId: sourceId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      deletedAt: null,
      settledOverride: null,
      settledAt: null,
      snoozedUntil: null,
      snoozedAt: null,
      lastVisitedAt: null,
    };
    yield* sink.write({
      events: [
        {
          id: EventId.make("source-created"),
          type: "thread.created",
          threadId: sourceId,
          occurredAt: now,
          payload: source,
        },
      ],
    });
    const plannedFork = {
      commandId: CommandId.make("fork"),
      commandType: "thread.fork",
      threadId: targetId,
      acceptedAt: now,
      effects: [],
      events: [
        {
          id: EventId.make("fork-created"),
          type: "thread.created" as const,
          threadId: targetId,
          occurredAt: now,
          payload: {
            ...source,
            id: targetId,
            forkedFrom: { type: "run" as const, threadId: sourceId, runId: RunId.make("run") },
          },
        },
      ],
    };
    yield* sink.write({
      events: [
        {
          id: EventId.make("source-deleted"),
          type: "thread.deleted",
          threadId: sourceId,
          occurredAt: now,
          payload: { ...source, deletedAt: now },
        },
      ],
    });
    const rejected = yield* sink.commitCommand(plannedFork);
    assert.equal(rejected.receipt.status, "rejected");
    assert.isFalse(rejected.committed);
    const replayed = yield* sink.commitCommand(plannedFork);
    assert.deepEqual(replayed.receipt, rejected.receipt);
    assert.isFalse(replayed.committed);
    const missing = yield* projections.getThread(targetId).pipe(Effect.flip);
    assert.instanceOf(missing, ProjectionStore.ProjectionStoreThreadNotFoundError);
  }).pipe(Effect.provide(layer)),
);

it.effect("skips a project command's pre-commit write when a thread command owns its id", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const commandId = CommandId.make("shared-command");
    yield* sink.commitRejectedCommand({
      commandId,
      threadId: ThreadId.make("thread"),
      commandType: "thread.archive",
      rejectedAt: now,
      error: "rejected",
    });
    const projectId = ProjectId.make("project");
    const planned = planProjectCommand({
      command: { type: "project.create", commandId, projectId, title: "P", workspaceRoot: "/p" },
      state: { project: undefined, workspaceOwner: undefined },
      eventId: EventId.make("project-created"),
      now,
    });
    assert.isTrue(Result.isSuccess(planned));
    if (!Result.isSuccess(planned)) return;
    let wrote = false;
    yield* sink
      .commitProjectCommand({
        commandId,
        projectId,
        commandType: "project.create",
        acceptedAt: now,
        event: planned.success,
        beforeCommit: Effect.sync(() => {
          wrote = true;
        }),
      })
      .pipe(Effect.flip);
    assert.isFalse(wrote);
  }).pipe(Effect.provide(layer)),
);
