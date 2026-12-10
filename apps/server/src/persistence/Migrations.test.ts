import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Ref from "effect/Ref";
import * as Logger from "effect/Logger";
import * as Console from "effect/Console";
import * as NodeUtil from "node:util";
import type { DatabaseMigrationProgress as Progress } from "@t3tools/contracts";
import {
  databaseMigrationProgress,
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
} from "@t3tools/shared/databaseMigrationLog";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";

import {
  hasPendingMigrations,
  migrationManifest,
  runMigrations,
  skippedV2Migrations,
} from "./Migrations.ts";
import { talosMigrationManifest } from "./TalosMigrations.ts";
import boatEnvironments from "./TalosMigrations/001_BoatEnvironments.ts";
import boatEnvironmentName from "./TalosMigrations/002_BoatEnvironmentName.ts";
import boatCleanupAccess from "./TalosMigrations/003_BoatCleanupAccess.ts";
import createBoards from "./TalosMigrations/004_Boards.ts";
import boatIdlePolicy from "./TalosMigrations/005_BoatIdlePolicy.ts";

const v2Migrations = migrationManifest.filter(([id]) => id >= 55);
const newerMigrationId = Math.max(...migrationManifest.map(([id]) => id)) + 1;

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const talosHistory = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly id: number; readonly name: string }>`
    SELECT migration_id AS id, name FROM talos_sql_migrations ORDER BY migration_id
  `;
  return rows.map(({ id, name }) => [id, name] as const);
});

const v2TableCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'orchestration_v2_%'
  `;
  return rows.length;
});

describe("runMigrations", () => {
  it.effect("upgrades the preview Boards migration without losing data or skipping Boat", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 111 });
      yield* createBoards;
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (112, 'Boards')
      `;
      yield* sql`
        INSERT INTO board (board_id, thread_id, scene_format_version, revision,
          order_revision, view_background_color, created_at, updated_at)
        VALUES ('board-1', 'thread-1', 1, 2, 1, '#fff', '', '')
      `;

      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id > 111),
      );
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.deepStrictEqual(yield* talosHistory, talosMigrationManifest);
      assert.deepStrictEqual(yield* sql`SELECT board_id, revision FROM board`, [
        { board_id: "board-1", revision: 2 },
      ]);
      assert.deepStrictEqual(yield* sql`SELECT * FROM boat_servers`, []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([
    { start: 112, count: 1 },
    { start: 112, count: 2 },
    { start: 112, count: 3 },
    { start: 112, count: 4 },
    { start: 120, count: 1 },
    { start: 120, count: 2 },
    { start: 120, count: 3 },
    { start: 120, count: 4 },
    { start: 120, count: 5 },
  ])(
    "preserves Boat and Board data when upgrading from legacy start $start, count $count",
    ({ start, count }) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: start - 1 });
        yield* sql`
          INSERT INTO peer_environment_links
            (environment_id, secret_name, label, urls_json, access, linked_at, expires_at, last_error)
          VALUES ('peer', 'fixture', 'Peer', '[]', 'read', '', '', 'Peer did not answer')
        `;
        yield* boatEnvironments;
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${start}, 'BoatEnvironments')`;
        yield* sql`
        INSERT INTO boat_servers (
          managed_id, account_id, display_name, size, ttl_seconds, lifecycle, retention, created_at
        ) VALUES ('machine', 'account', 'Boat machine', 'small', 3600, 'ready', 'retain', '2026-11-26')
      `;
        yield* sql`
        INSERT INTO boat_operations (
          request_id, managed_id, kind, payload_json, stage, created_at, updated_at
        ) VALUES ('request', 'machine', 'resume', '{}', 'pending', '2026-11-26', '2026-11-26')
      `;
        yield* sql`
        INSERT INTO boat_account (id, account_id, label, status, zero_data_retention)
        VALUES (1, 'account', 'Boat account', 'active', 1)
      `;
        if (count >= 2) {
          yield* boatEnvironmentName;
          yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${start + 1}, 'BoatEnvironmentName')`;
          yield* sql`UPDATE boat_servers SET boat_environment = 'machine-scope'`;
          yield* sql`UPDATE boat_account SET boat_environment = 'account-scope'`;
        }
        if (count >= 3) {
          yield* boatCleanupAccess;
          yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${start + 2}, 'BoatCleanupAccess')`;
          yield* sql`UPDATE boat_servers SET cleanup_denied = 1`;
        }

        if (count >= 4) {
          yield* createBoards;
          yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${start + 3}, 'Boards')`;
          yield* sql`
          INSERT INTO board (board_id, thread_id, scene_format_version, revision,
            order_revision, view_background_color, created_at, updated_at)
          VALUES ('board-1', 'thread-1', 1, 2, 1, '#fff', '', '')
        `;
          yield* sql`
            INSERT INTO board_file (board_id, file_id, mime_type, size, digest, created, bytes)
            VALUES ('board-1', 'file-1', 'image/png', 4, 'fixture', 1, X'89504E47')
          `;
        }
        if (count === 5) {
          yield* boatIdlePolicy;
          yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${start + 4}, 'BoatIdlePolicy')`;
          yield* sql`UPDATE boat_servers SET idle_timeout_seconds = NULL, last_activity_at = '2026-12-08'`;
        }
        assert.deepStrictEqual(
          skippedV2Migrations((yield* history).map(([id, name]) => ({ id, name }))),
          [],
        );

        const upstream = yield* runMigrations({ toMigrationInclusive: 119 });
        const rest = yield* runMigrations();
        assert.deepStrictEqual(
          [...upstream, ...rest],
          migrationManifest.filter(([id]) => id >= start),
        );
        assert.deepStrictEqual(yield* history, migrationManifest);
        assert.deepStrictEqual(yield* talosHistory, talosMigrationManifest);
        assert.deepStrictEqual(yield* sql`SELECT last_error FROM peer_environment_links`, [
          { last_error: null },
        ]);
        assert.deepStrictEqual(
          yield* sql`
            SELECT managed_id, boat_environment, cleanup_denied, idle_timeout_seconds, last_activity_at
            FROM boat_servers
          `,
          [
            {
              managed_id: "machine",
              boat_environment: count >= 2 ? "machine-scope" : null,
              cleanup_denied: count >= 3 ? 1 : 0,
              idle_timeout_seconds: count === 5 ? null : 900,
              last_activity_at: count === 5 ? "2026-12-08" : null,
            },
          ],
        );
        assert.deepStrictEqual(yield* sql`SELECT account_id, boat_environment FROM boat_account`, [
          { account_id: "account", boat_environment: count >= 2 ? "account-scope" : null },
        ]);
        assert.deepStrictEqual(yield* sql`SELECT request_id, stage FROM boat_operations`, [
          { request_id: "request", stage: "pending" },
        ]);
        assert.deepStrictEqual(
          yield* sql`SELECT board_id, revision FROM board`,
          count >= 4 ? [{ board_id: "board-1", revision: 2 }] : [],
        );
        assert.deepStrictEqual(
          yield* sql`SELECT file_id, hex(bytes) AS digest FROM board_file`,
          count >= 4 ? [{ file_id: "file-1", digest: "89504E47" }] : [],
        );
        assert.deepStrictEqual(yield* runMigrations(), []);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([0, 119, 120, 121, 122, 123, 124, 133])(
    "migrates a fresh or upstream-only database at %s without rewriting upstream history",
    (boundary) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        if (boundary > 0) {
          yield* runMigrations({ toMigrationInclusive: boundary });
          yield* sql`UPDATE effect_sql_migrations SET created_at = '2026-12-08'`;
        }
        assert.isTrue(yield* hasPendingMigrations());
        assert.deepStrictEqual(
          yield* runMigrations(),
          migrationManifest.filter(([id]) => id > boundary),
        );
        assert.deepStrictEqual(yield* history, migrationManifest);
        assert.deepStrictEqual(yield* talosHistory, talosMigrationManifest);
        if (boundary > 0) {
          assert.deepStrictEqual(
            yield* sql`
              SELECT DISTINCT created_at FROM effect_sql_migrations WHERE migration_id <= ${boundary}
            `,
            [{ created_at: "2026-12-08" }],
          );
        }
        assert.isFalse(yield* hasPendingMigrations());
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses a legacy Talos tail with an unexpected or missing migration", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 119 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (120, 'BoatEnvironments'), (122, 'BoatCleanupAccess'), (123, 'Unknown')
      `;
      const before = yield* history;
      assert.isNotEmpty(skippedV2Migrations(before.map(([id, name]) => ({ id, name }))));
      assert.isTrue(Exit.isFailure(yield* Effect.exit(runMigrations())));
      assert.deepStrictEqual(yield* history, before);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("retries after removing a legacy tail and committing only part of upstream", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 119 });
      yield* boatEnvironments;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (120, 'BoatEnvironments')`;
      yield* sql`
        INSERT INTO boat_account (id, account_id, label, status, zero_data_retention)
        VALUES (1, 'account', 'Boat account', 'active', 1)
      `;
      yield* sql`CREATE INDEX agent_feedback_problem_idx ON agent_feedback(subject)`;
      assert.isTrue(Exit.isFailure(yield* Effect.exit(runMigrations())));
      assert.deepStrictEqual((yield* history).at(-1), [120, "PeerLinkReachabilityErrors"]);
      yield* sql`DROP INDEX agent_feedback_problem_idx`;

      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id > 120),
      );
      assert.deepStrictEqual(yield* talosHistory, talosMigrationManifest);
      assert.deepStrictEqual(yield* sql`SELECT account_id FROM boat_account`, [
        { account_id: "account" },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses to start when another migration took a V2 id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (55, 'FutureMainMigration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 54 }), []);
      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "55_OrchestrationV2 (recorded: FutureMainMigration)");
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades a database at exactly 54, then rechecks it without a write lock", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      const current = yield* Ref.make<Progress | null>(null);
      const steps: Array<Progress | null> = [];
      const loggedSteps: Array<Progress | null> = [];
      let output = "";
      const pretty = Logger.consolePretty({ mode: "tty", colors: false });
      const logger = Logger.make((options) => {
        pretty.log(options);
        if (String(options.message).startsWith(DATABASE_MIGRATION_PROGRESS_MESSAGE)) {
          steps.push(Ref.getUnsafe(current));
          loggedSteps.push(databaseMigrationProgress(output.slice(-4_000)));
        }
      });
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
          Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
          Effect.provideService(Console.Console, {
            ...globalThis.console,
            log: (...args) => {
              output += `${NodeUtil.format(...args)}\n`;
            },
          }),
        ),
        v2Migrations,
      );
      assert.deepStrictEqual(
        steps,
        v2Migrations.map((_, index) => ({ current: index + 1, total: v2Migrations.length })),
      );
      assert.deepStrictEqual(loggedSteps, steps);
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
        [],
      );
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.isAbove(yield* v2TableCount, 0);

      // query_only rejects BEGIN IMMEDIATE, which CLI startup would otherwise take on the live database.
      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the migrations that finished before a later one failed", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 81 });
      yield* sql`CREATE TABLE orchestration_v2_projection_turn_item_counts (thread_id TEXT)`;

      const current = yield* Ref.make<Progress | null>(null);
      const exit = yield* Effect.exit(
        runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
      );

      assert.isTrue(Exit.isFailure(exit));
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* history,
        migrationManifest.filter(([id]) => id <= 84),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("still starts after a newer build recorded a later V2 migration", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'NewerV2Migration')
      `;

      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("strips image bytes stored before #49136 from tool rows with a viewedImagePath", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 131 });
      const data = "iVBORw0KGgo".padEnd(4096, "A");
      const payload = {
        id: "item-read",
        threadId: "thread-1",
        type: "dynamic_tool",
        status: "completed",
        toolName: "Read",
        viewedImagePath: "/repo/shot.png",
        input: { file_path: "/repo/shot.png" },
        output: {
          content: [{ type: "image", source: { type: "base64", data, media_type: "image/png" } }],
          structuredContent: { type: "image", file: { type: "image/png", sizeBytes: 3072 } },
        },
      };
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
        )
        VALUES (
          'item-read', 'thread-1', 1, 'dynamic_tool', 'completed',
          '2026-12-01T00:00:00.000Z', ${JSON.stringify(payload)}
        )
      `;
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json,
          application_event_version
        )
        VALUES (
          'event-read', 'thread', 'thread-1', 0, 'turn-item.updated', '2026-12-01T00:00:00.000Z',
          NULL, NULL, NULL, 'provider', ${JSON.stringify(payload)}, '{}', 2
        )
      `;

      yield* runMigrations();

      const [row] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_turn_items
        WHERE turn_item_id = 'item-read'
      `;
      const source = JSON.parse(row!.payload_json).output.content[0].source;
      assert.isUndefined(source.data);
      assert.strictEqual(source.sizeBytes, 3072);
      const [event] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_events WHERE event_id = 'event-read'
      `;
      assert.deepStrictEqual(JSON.parse(event!.payload_json), JSON.parse(row!.payload_json));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

// The npm launcher reads the highest migration id from these file names.
it.effect.each([
  { directory: "Migrations", manifest: migrationManifest },
  { directory: "TalosMigrations", manifest: talosMigrationManifest },
])("registers every $directory file", ({ directory, manifest }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(import.meta.dirname, directory);
    const files = (yield* fs.readDirectory(dir)).flatMap((name) => {
      const match = /^(\d+)_(\w+)\.ts$/.exec(name);
      return match ? [[Number(match[1]), match[2]] as const] : [];
    });
    assert.deepStrictEqual(
      files.toSorted(([a], [b]) => a - b),
      manifest,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
