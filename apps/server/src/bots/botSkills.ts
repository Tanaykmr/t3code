import {
  BOT_SKILL_NAME_MAX_LENGTH,
  type OrchestrationV2ConversationMessage,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { SqlClient } from "effect/sql/SqlClient";

type SkillIndexEntry = {
  readonly name: string;
  readonly description?: string | null | undefined;
};

export function botSkillIndexText(skills: ReadonlyArray<SkillIndexEntry>): string {
  if (skills.length === 0)
    return "No skills are enabled for you now. Ignore any you were given before.";
  return [
    "The user enabled the skills below. When a skill matches the current request, call t3_bot_skill with its name to read its current instructions before following it. Do not load unrelated skills or rely on instructions from earlier turns.",
    ...skills.map(({ name, description }) => {
      const label = name.replace(/\s+/gu, " ");
      return description ? `- ${label}: ${description}` : `- ${label}`;
    }),
  ].join("\n");
}

export const readEnabledBotSkill = Effect.fn("bots.readEnabledBotSkill")(function* (
  sql: SqlClient,
  botId: string,
  name: string,
) {
  const skills = yield* sql<{ skill_id: string; name: string }>`
    SELECT skill_id, name FROM bot_skills WHERE bot_id = ${botId} AND enabled = 1
  `;
  const exact = skills.filter((skill) => skill.name === name);
  const normalize = (value: string) =>
    value.trim().replace(/\s+/gu, " ").normalize("NFC").toLowerCase();
  const matches =
    exact.length > 0 ? exact : skills.filter((skill) => normalize(skill.name) === normalize(name));
  if (matches.length > 1) return { status: "ambiguous" } as const;
  if (matches[0] === undefined) return { status: "missing" } as const;
  const [skill] = yield* sql<{ name: string; instructions: string }>`
    SELECT name, instructions FROM bot_skills
    WHERE bot_id = ${botId} AND skill_id = ${matches[0].skill_id}
      AND name = ${matches[0].name} AND enabled = 1
  `;
  return skill === undefined
    ? ({ status: "missing" } as const)
    : ({ status: "found", ...skill } as const);
});

export const botSkillUnavailable = (name: string, status: "missing" | "ambiguous"): string =>
  status === "ambiguous"
    ? `More than one enabled skill matches ${JSON.stringify(name)}. Ask the user to give them distinct names.`
    : `No enabled skill named ${JSON.stringify(name)}.`;

const invokedSkillText = ({ name, instructions }: { name: string; instructions: string }) =>
  `\n\nThe user explicitly invoked ${JSON.stringify(name)} with /skill for this turn. Follow its current instructions below; no tool call is needed.\n\n${instructions}`;

export type BotSkillTurnMessage = Pick<
  OrchestrationV2ConversationMessage,
  "id" | "text" | "createdBy" | "scheduledTaskId" | "senderThreadId"
>;

const parseBotSkillCommand = (text: string): string | undefined => {
  const firstLine = text.trimStart().split(/\r\n|[\r\n\u2028\u2029]/u, 1)[0] ?? "";
  const match = /^\/skill(?:[ \t]+(.*))?$/iu.exec(firstLine.trimEnd());
  return match === null ? undefined : (match[1]?.trim() ?? "");
};

export const directBotSkillCommand = (message: BotSkillTurnMessage): string | undefined =>
  message.createdBy === "user" &&
  message.scheduledTaskId === undefined &&
  message.senderThreadId === undefined &&
  !message.id.startsWith("bot-delivery:")
    ? parseBotSkillCommand(message.text)
    : undefined;

export const botSkillPrompt = (text: string): string => `Bot skill command:\n${text}`;

const roomBotSkillCommand = (text: string): string | undefined =>
  parseBotSkillCommand(text.trimStart().replace(/^(?:@[\p{L}\p{N}_.-]+[ \t]+)+/u, ""));

export const botSkillInvocationText = Effect.fn("bots.botSkillInvocationText")(function* (
  sql: SqlClient,
  botId: string,
  message: BotSkillTurnMessage,
) {
  let name = directBotSkillCommand(message);
  if (message.createdBy === "user" && message.id.startsWith("bot-delivery:")) {
    const [delivery] = yield* sql<{ text: string }>`
      SELECT message.text FROM bot_deliveries AS delivery
      JOIN bot_messages AS message ON message.message_id = delivery.message_id
      WHERE delivery.delivery_id = ${message.id.slice("bot-delivery:".length)}
        AND delivery.target_bot_id = ${botId} AND message.sender_kind = 'user'
        AND message.sender_bot_id IS NULL
    `;
    if (delivery !== undefined) name = roomBotSkillCommand(delivery.text);
  }
  if (name === undefined) return "";
  if (name === "") {
    return "\n\nThe user wrote /skill without a name. Ask which enabled skill to use.";
  }
  if (name.length > BOT_SKILL_NAME_MAX_LENGTH) {
    return "\n\nThe name after /skill is too long. Ask the user for the exact skill name on the first line, followed by the request on a new line.";
  }
  const skill = yield* readEnabledBotSkill(sql, botId, name);
  if (skill.status !== "found") {
    return `\n\nThe user invoked /skill. ${botSkillUnavailable(name, skill.status)} Do not substitute another skill.`;
  }
  return invokedSkillText(skill);
});
