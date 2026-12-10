import { BotId, BotRoomId, EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { botThreadParents, indexBotThreads } from "./sidebarBotThreads";

const environmentId = EnvironmentId.make("local");
const otherEnvironment = EnvironmentId.make("other");
const date = "2026-01-01T00:00:00.000Z";
const dm = ThreadId.make("atlas-dm");
const peer = ThreadId.make("atlas-peer");
const roomSeat = ThreadId.make("atlas-room-seat");
const botId = BotId.make("atlas");
const root = makeThreadFixture({ environmentId, id: dm });
const atlas = {
  environmentId,
  bot: {
    id: botId,
    name: "Atlas",
    title: "",
    avatar: "bot" as const,
    persona: "",
    personaRevision: 1,
    dmThreadId: dm,
    peerThreadId: peer,
    projectId: root.projectId,
    allowedProjectIds: [],
    createdAt: date,
    updatedAt: date,
    archivedAt: null,
  },
};
const room = {
  environmentId,
  room: {
    id: BotRoomId.make("demo-room"),
    name: "Demo room",
    memberBotIds: [botId],
    defaultBotId: botId,
    participants: [{ botId, threadId: roomSeat }],
    createdAt: date,
    updatedAt: date,
    archivedAt: null,
  },
};

function child(id: string, parent: ThreadId, activityAt = date) {
  const fixture = makeThreadFixture({
    environmentId,
    id: ThreadId.make(id),
    title: id,
    lineage: { rootThreadId: parent, parentThreadId: parent, relationshipToParent: "subagent" },
    latestRun: {
      runId: RunId.make(`run-${id}`),
      status: "completed",
      requestedAt: date,
      startedAt: date,
      completedAt: activityAt,
      assistantMessageId: null,
    },
  });
  return { ...fixture, source: { ...fixture.source, creationSource: "mcp" as const } };
}

it("groups direct MCP delegations across bot chats, keeps settled children, and leaves them out of Threads", () => {
  const anotherAtlas = { ...atlas, environmentId: otherEnvironment };
  const bots = [atlas, anotherAtlas];
  const parents = botThreadParents(bots, [room]);
  const dmChild = { ...child("DM child", dm), updatedAt: "2026-01-03T00:00:00.000Z" };
  const roomChild = child("Room child", roomSeat, "2026-01-02T00:00:00.000Z");
  const settled = {
    ...child("Settled child", peer),
    settledAt: date,
    settledOverride: "settled" as const,
  };
  const providerChild = child("Provider child", dm);
  const sideChat = child("Side chat", dm);
  const threads = [
    root,
    dmChild,
    { ...providerChild, source: { ...providerChild.source, creationSource: "provider" as const } },
    { ...sideChat, lineage: { ...sideChat.lineage, sideChat: true as const } },
    { ...child("Archived child", dm), archivedAt: date },
    { ...child("Deleted child", dm), deletedAt: date },
    child("Grandchild", dmChild.id),
    settled,
    roomChild,
    { ...dmChild, environmentId: otherEnvironment },
    { ...roomChild, environmentId: otherEnvironment },
  ];
  const index = indexBotThreads(parents, bots, threads);
  expect(index.get("local:atlas")?.map(({ thread }) => thread.title)).toEqual([
    "Room child",
    "DM child",
    "Settled child",
  ]);
  expect(index.get("other:atlas")?.map(({ thread }) => thread.title)).toEqual(["DM child"]);
  expect(filterVisibleThreadListThreads(threads.slice(1))).toEqual([]);
});
