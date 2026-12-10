import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentBot, EnvironmentBotRoom } from "@t3tools/client-runtime/state/bots";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import type { ThreadId } from "@t3tools/contracts";

export const BOT_THREAD_PREVIEW_COUNT = 5;

export interface BotThreadRow {
  readonly thread: EnvironmentThreadShell;
  readonly timestamp: string | null;
}

export function botThreadParents(
  bots: ReadonlyArray<EnvironmentBot>,
  rooms: ReadonlyArray<EnvironmentBotRoom>,
) {
  const parentsByBot = new Map<string, ThreadId[]>();
  for (const { environmentId, bot } of bots) {
    parentsByBot.set(`${environmentId}:${bot.id}`, [
      bot.dmThreadId,
      ...(bot.peerThreadId === null ? [] : [bot.peerThreadId]),
    ]);
  }
  for (const { environmentId, room } of rooms) {
    for (const { botId, threadId } of room.participants) {
      parentsByBot.get(`${environmentId}:${botId}`)?.push(threadId);
    }
  }
  return parentsByBot;
}

export function indexBotThreads(
  parentsByBot: ReadonlyMap<string, ReadonlyArray<ThreadId>>,
  bots: ReadonlyArray<EnvironmentBot>,
  threads: ReadonlyArray<EnvironmentThreadShell>,
) {
  const ownerByParent = new Map<string, string>();
  for (const { environmentId, bot } of bots) {
    const key = `${environmentId}:${bot.id}`;
    for (const threadId of parentsByBot.get(key) ?? []) {
      ownerByParent.set(scopedThreadKey({ environmentId, threadId }), key);
    }
  }
  const childrenByBot = new Map<string, BotThreadRow[]>();
  for (const thread of threads) {
    const { parentThreadId, relationshipToParent, sideChat, workflowStep } = thread.lineage;
    if (
      parentThreadId === null ||
      relationshipToParent !== "subagent" ||
      sideChat === true ||
      workflowStep === true ||
      thread.source.creationSource !== "mcp" ||
      thread.archivedAt !== null ||
      thread.deletedAt !== null
    )
      continue;
    const botKey = ownerByParent.get(
      scopedThreadKey({
        environmentId: thread.environmentId,
        threadId: parentThreadId,
      }),
    );
    if (botKey === undefined) continue;
    const item = { thread, timestamp: resolveThreadActivityTimestamp(thread) };
    const children = childrenByBot.get(botKey);
    if (children === undefined) childrenByBot.set(botKey, [item]);
    else children.push(item);
  }
  for (const children of childrenByBot.values()) {
    children.sort(
      (a, b) =>
        (b.timestamp === null ? 0 : Date.parse(b.timestamp)) -
          (a.timestamp === null ? 0 : Date.parse(a.timestamp)) ||
        a.thread.id.localeCompare(b.thread.id),
    );
  }
  return childrenByBot;
}
