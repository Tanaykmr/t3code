import { BotId, ThreadId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotKnowledgeService from "./BotKnowledgeService.ts";
import * as BotTurnContext from "./BotTurnContext.ts";

const botId = BotId.make("ada");
const dm = ThreadId.make("dm-ada");
const database = NodeSqliteClient.layer({ filename: ":memory:" });
const layer = it.layer(
  Layer.mergeAll(BotKnowledgeService.layer, BotTurnContext.layer).pipe(
    Layer.provideMerge(database),
  ),
);

const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT OR IGNORE INTO bots (bot_id, name, title, avatar, persona, persona_revision, project_id,
      model_selection_json, dm_thread_id, peer_thread_id, created_at, updated_at, archived_at)
    VALUES (${botId}, 'Ada', '', 'bot', '', 1, 'p', '{}', ${dm}, 'peer-ada', 'now', 'now', NULL)
  `;
  yield* sql`DELETE FROM bot_memories`;
  yield* sql`
    CREATE TABLE IF NOT EXISTS orchestration_v2_projection_runs (
      run_id TEXT PRIMARY KEY, thread_id TEXT, ordinal INTEGER, status TEXT, payload_json TEXT
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, role TEXT, payload_json TEXT
    )
  `;
  yield* sql`
    INSERT OR IGNORE INTO orchestration_v2_projection_runs VALUES
      ('r1', ${dm}, 1, 'running', '{"userMessageId":"user-msg"}')
  `;
  yield* sql`
    INSERT OR IGNORE INTO orchestration_v2_projection_messages VALUES
      ('user-msg', ${dm}, 'r1', 'user', '{"text":"remember this","createdBy":"user"}')
  `;
  const knowledge = yield* BotKnowledgeService.BotKnowledgeService;
  const context = yield* BotTurnContext.BotTurnContext;
  const memoryContext = context
    .forThread(dm)
    .pipe(Effect.map((entries) => entries.find((entry) => entry.key === "t3_bot_memory")?.text));
  return { knowledge, memoryContext };
});

layer("Bot memory upkeep", (it) => {
  it.effect("fits whole newest entries and identifies the omitted ones in the overview", () =>
    Effect.gen(function* () {
      const { knowledge, memoryContext } = yield* setup;
      const bodies = [1, 2, 3, 4, 5].map((number) => `${number}`.repeat(1_000));
      for (const [index, text] of bodies.entries()) {
        yield* TestClock.adjust(1);
        yield* knowledge.saveMemory({ botId, memoryId: `m${index}`, text });
      }
      const prompt = (yield* memoryContext) ?? "";
      assert.isAtMost(prompt.length, 4_000);
      assert.deepEqual(prompt.split("\n").slice(1), [
        `- [m4] ${bodies[4]}`,
        `- [m3] ${bodies[3]}`,
        `- [m2] ${bodies[2]}`,
      ]);
      const overview = yield* knowledge.subscribe(botId).pipe(Stream.runHead);
      assert.deepEqual(
        Option.getOrThrow(overview).memories.map(({ id, contextStatus }) => [id, contextStatus]),
        [
          ["m4", "included"],
          ["m3", "included"],
          ["m2", "included"],
          ["m1", "omitted"],
          ["m0", "omitted"],
        ],
      );
    }),
  );

  it.effect(
    "expires after the inclusive UTC date and can be restored without losing provenance",
    () =>
      Effect.gen(function* () {
        const { knowledge, memoryContext } = yield* setup;
        const text = "On leave through Friday.";
        yield* TestClock.setTime(Date.parse("2026-12-04T23:59:59.999Z"));
        const { memoryId } = yield* knowledge.rememberFromThread({
          threadId: dm,
          text,
          expiresOn: "2026-12-04",
        });
        assert.include(yield* memoryContext, text);
        yield* TestClock.adjust(1);
        assert.match((yield* memoryContext) ?? "", /remember nothing/);

        const overview = yield* knowledge.subscribe(botId).pipe(Stream.runHead);
        assert.deepInclude(Option.getOrThrow(overview).memories[0], {
          expiresOn: "2026-12-04",
          contextStatus: "expired",
        });
        const edit = yield* knowledge.saveMemory({ botId, memoryId, text });
        assert.equal(edit.memories[0]?.contextStatus, "expired");
        const restored = yield* knowledge.saveMemory({ botId, memoryId, text, expiresOn: null });
        assert.deepInclude(restored.memories[0], {
          source: "bot",
          sourceThreadId: dm,
          expiresOn: null,
          contextStatus: "included",
        });
        assert.include(yield* memoryContext, text);
      }),
  );
});
