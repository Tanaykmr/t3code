export const BOT_MEMORY_CONTEXT_ENTRIES = 20;

const MAX_CHARS = 4_000;
const INTRO =
  "What you remember about the user, newest first. Forget an entry by its id when the user asks.";

export function selectBotMemoryContext(
  newestFirst: Iterable<{ readonly memory_id: string; readonly text: string }>,
) {
  const ids = new Set<string>();
  const lines = [INTRO];
  let chars = INTRO.length;
  for (const memory of newestFirst) {
    if (ids.size === BOT_MEMORY_CONTEXT_ENTRIES) break;
    const entry = `- [${memory.memory_id}] ${memory.text}`;
    if (chars + 1 + entry.length > MAX_CHARS) {
      if (ids.size === 0) {
        return { ids, text: "No memories fit in the current context. Disregard earlier memories." };
      }
      break;
    }
    chars += 1 + entry.length;
    ids.add(memory.memory_id);
    lines.push(entry);
  }
  return {
    ids,
    text:
      ids.size === 0
        ? "You remember nothing about the user now. Disregard earlier memories."
        : lines.join("\n"),
  };
}
