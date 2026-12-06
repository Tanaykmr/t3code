import { BotId, MessageId, ScheduledTaskId, ThreadId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotKnowledgeService from "./BotKnowledgeService.ts";
import * as BotTurnContext from "./BotTurnContext.ts";
import type { BotSkillTurnMessage } from "./botSkills.ts";

const database = NodeSqliteClient.layer({ filename: ":memory:" });
const layers = Layer.mergeAll(BotKnowledgeService.layer, BotTurnContext.layer).pipe(
  Layer.provideMerge(database),
);
const botId = BotId.make("ada");
const otherBotId = BotId.make("bolt");
const dm = ThreadId.make("dm-ada");
const room = ThreadId.make("room-ada");
const peer = ThreadId.make("peer-ada");
const otherDm = ThreadId.make("dm-bolt");
const ordinary = ThreadId.make("ordinary");
const regularMessage = (text: string): BotSkillTurnMessage => ({
  id: MessageId.make("user-message"),
  text,
  createdBy: "user",
});
const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO bots (bot_id, name, title, avatar, persona, persona_revision, project_id,
      model_selection_json, dm_thread_id, peer_thread_id, created_at, updated_at, archived_at)
    VALUES
      (${botId}, 'Ada', '', 'bot', '', 1, 'p', '{}', ${dm}, ${peer}, 'now', 'now', NULL),
      (${otherBotId}, 'Bolt', '', 'bot', '', 1, 'p', '{}', ${otherDm}, NULL, 'now', 'now', NULL)
  `;
  yield* sql`
    INSERT INTO bot_room_threads (room_id, bot_id, thread_id) VALUES ('room', ${botId}, ${room})
  `;
});

const skillEntry = (entries: ReadonlyArray<BotTurnContext.BotTurnContextEntry>) =>
  entries.find(({ key }) => key === "t3_bot_skills")?.text ?? "";

it.effect("one long skill does not hide any later index entry or expose a body", () =>
  Effect.gen(function* () {
    yield* seed;
    const knowledge = yield* BotKnowledgeService.BotKnowledgeService;
    const context = yield* BotTurnContext.BotTurnContext;
    const long = "body".repeat(1_000);
    for (let index = 0; index < 21; index++) {
      yield* knowledge.saveSkill({
        botId,
        skillId: `skill-${index}`,
        name: `Skill ${index}`,
        description: `Use for case ${index}`,
        instructions: index === 0 ? long : "A different body",
        enabled: true,
      });
    }
    const ordinaryTurn = skillEntry(yield* context.forThread(dm));
    assert.include(ordinaryTurn, "- Skill 20: Use for case 20");
    assert.include(ordinaryTurn, "t3_bot_skill");
    assert.notInclude(ordinaryTurn, "body");
    assert.isBelow(ordinaryTurn.length, 1_200);
    const explicit = skillEntry(yield* context.forThread(dm, regularMessage("/skill Skill 0")));
    assert.include(explicit, long);
    assert.notInclude(explicit, "A different body");
    assert.equal(
      skillEntry(yield* context.forThread(dm, regularMessage("Unrelated"))),
      ordinaryTurn,
    );
  }).pipe(Effect.provide(layers)),
);

it.effect("only bot-owned conversations can read their enabled skill bodies", () =>
  Effect.gen(function* () {
    yield* seed;
    const knowledge = yield* BotKnowledgeService.BotKnowledgeService;
    yield* knowledge.saveSkill({
      botId: otherBotId,
      skillId: "other-release",
      name: "Release notes",
      instructions: "Instructions belonging to Bolt.",
      enabled: true,
    });
    const skill = {
      botId,
      skillId: "release",
      name: "Release notes",
      instructions: "Instructions belonging to Ada.",
    };
    yield* knowledge.saveSkill({ ...skill, enabled: true, description: "Describe changes." });
    for (const threadId of [dm, room, peer]) {
      assert.deepEqual(yield* knowledge.readSkillFromThread({ threadId, name: "release notes" }), {
        name: "Release notes",
        instructions: skill.instructions,
      });
    }
    const foreign = yield* knowledge.readSkillFromThread({ threadId: otherDm, name: skill.name });
    assert.equal(foreign.instructions, "Instructions belonging to Bolt.");
    const refused = yield* Effect.flip(
      knowledge.readSkillFromThread({ threadId: ordinary, name: skill.name }),
    );
    assert.include(refused.message, "Only a bot's own thread");
    const updated = yield* knowledge.saveSkill({ ...skill, enabled: false });
    assert.equal(updated.skills[0]?.description, "Describe changes.");
    const disabled = yield* Effect.flip(
      knowledge.readSkillFromThread({ threadId: dm, name: skill.name }),
    );
    assert.include(disabled.message, "No enabled skill");
    const context = yield* BotTurnContext.BotTurnContext;
    const explicit = skillEntry(
      yield* context.forThread(dm, regularMessage("/skill Release notes")),
    );
    assert.include(explicit, "No skills are enabled");
    assert.include(explicit, 'No enabled skill named "Release notes"');
    assert.notInclude(explicit, skill.instructions);
  }).pipe(Effect.provide(layers)),
);

it.effect(
  "explicit room invocation uses the current user delivery, not its transcript or a peer",
  () =>
    Effect.gen(function* () {
      yield* seed;
      const sql = yield* SqlClient.SqlClient;
      const knowledge = yield* BotKnowledgeService.BotKnowledgeService;
      const context = yield* BotTurnContext.BotTurnContext;
      const instructions = "Use the full instructions for the current turn only.";
      yield* knowledge.saveSkill({
        botId,
        skillId: "release",
        name: "Release notes",
        instructions,
        enabled: true,
      });
      const command = "@Ada /skill release notes\nUse only the latest changes.";
      for (const [id, kind, from, text] of [
        ["user", "user", null, command],
        ["peer", "bot", otherBotId, command],
        ["plain", "user", null, "What is new?"],
      ] as const) {
        yield* sql`
        INSERT INTO bot_messages (message_id, channel_key, sender_kind, sender_bot_id, text,
          mentions_json, created_at)
        VALUES (${id}, 'room:room', ${kind}, ${from}, ${text}, '[]', 'now')
      `;
        yield* sql`
        INSERT INTO bot_deliveries (delivery_id, message_id, target_bot_id, root_message_id, hop,
          expects_reply, status, thread_id, created_at, updated_at)
        VALUES (${id}, ${id}, ${botId}, ${id}, 1, 1, 'accepted', ${room}, 'now', 'now')
      `;
      }
      const delivered = (id: string) => ({
        ...regularMessage(`/skill Release notes\nRecent room messages:\n${command}`),
        id: MessageId.make(`bot-delivery:${id}`),
      });
      assert.include(skillEntry(yield* context.forThread(room, delivered("user"))), instructions);
      for (const id of ["peer", "plain", "missing"]) {
        assert.notInclude(skillEntry(yield* context.forThread(room, delivered(id))), instructions);
      }
      assert.notInclude(
        skillEntry(
          yield* context.forThread(dm, {
            ...regularMessage("/skill Release notes"),
            scheduledTaskId: ScheduledTaskId.make("routine"),
          }),
        ),
        instructions,
      );
      assert.deepEqual(
        yield* context.forThread(ordinary, regularMessage("/skill Release notes")),
        [],
      );
    }).pipe(Effect.provide(layers)),
);
