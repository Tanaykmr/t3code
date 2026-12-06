import type { RunId, ThreadId } from "@t3tools/contracts";
import type { ProviderAdapterV2Event } from "@t3tools/provider-core/server/ProviderAdapter";

export const botRoutineReplyInstruction = {
  key: "t3_bot_routine_reply",
  text: "For this bot routine run only: if there is nothing worth reporting under the routine's instructions, reply with NOTHING NEW on its own final line. This keeps the run out of the chat and sends no completion notification. If there is a result to report, a problem, or a question for the user, reply normally without that line.",
};

export function isQuietBotRoutineReply(text: string): boolean {
  return /(?:^|[\r\n])[^\S\r\n]*nothing[^\S\r\n]+new$/i.test(text.trimEnd());
}

export function makeBotRoutineReplyBuffer(threadId: ThreadId, runId: RunId) {
  const events = new Map<string, ProviderAdapterV2Event>();
  const texts = new Map<string, string>();
  const finalIds = new Set<string>();
  const nonReplies = new Set<string>();
  let quietResult: boolean | undefined;
  return {
    capture(event: ProviderAdapterV2Event): boolean {
      if (quietResult === false) return false;
      if (
        event.type === "message.updated" &&
        event.message.threadId === threadId &&
        event.message.runId === runId &&
        event.message.role === "assistant"
      ) {
        if (quietResult === undefined) {
          events.set(`message:${event.message.id}`, event);
          texts.set(event.message.id, event.message.text);
        }
        return true;
      }
      if (
        event.type === "turn_item.updated" &&
        event.turnItem.threadId === threadId &&
        event.turnItem.runId === runId &&
        (event.turnItem.type === "assistant_message" || event.turnItem.type === "reasoning")
      ) {
        if (quietResult === undefined) {
          events.set(`item:${event.turnItem.id}`, event);
          if (event.turnItem.type === "assistant_message") {
            const { messageId, phase, delivery, text } = event.turnItem;
            if (phase === "commentary" || delivery === "async") {
              nonReplies.add(messageId);
            } else {
              nonReplies.delete(messageId);
              texts.set(messageId, text);
              if (phase === "final_answer") finalIds.add(messageId);
            }
          }
        }
        return true;
      }
      if (
        event.type === "node.updated" &&
        event.node.threadId === threadId &&
        event.node.runId === runId &&
        event.node.kind === "assistant_message"
      ) {
        if (quietResult === undefined) events.set(`node:${event.node.id}`, event);
        return true;
      }
      return false;
    },
    finish(completed: boolean) {
      const replies = [...texts];
      const finalReply =
        replies.findLast(
          ([id, text]) =>
            !nonReplies.has(id) && (finalIds.size === 0 || finalIds.has(id)) && text.trim() !== "",
        )?.[1] ?? "";
      const quiet = completed && isQuietBotRoutineReply(finalReply);
      quietResult = quiet;
      const toPublish = quiet ? [] : [...events.values()];
      events.clear();
      texts.clear();
      finalIds.clear();
      nonReplies.clear();
      return { quiet, events: toPublish };
    },
  };
}
