import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";
import BoatEnvironments from "./TalosMigrations/001_BoatEnvironments.ts";
import BoatEnvironmentName from "./TalosMigrations/002_BoatEnvironmentName.ts";
import BoatCleanupAccess from "./TalosMigrations/003_BoatCleanupAccess.ts";
import Boards from "./TalosMigrations/004_Boards.ts";
import BoatIdlePolicy from "./TalosMigrations/005_BoatIdlePolicy.ts";

const migrations = [
  [1, "BoatEnvironments", BoatEnvironments],
  [2, "BoatEnvironmentName", BoatEnvironmentName],
  [3, "BoatCleanupAccess", BoatCleanupAccess],
  [4, "Boards", Boards],
  [5, "BoatIdlePolicy", BoatIdlePolicy],
] as const;

export const talosMigrationManifest = migrations.map(([id, name]) => [id, name] as const);

const table = "talos_sql_migrations";
const latestId = migrations.at(-1)![0];

export const hasPendingTalosMigrations = Effect.fn("hasPendingTalosMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [ledger] = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${table}
  `;
  if (!ledger) return true;
  const [row] = yield* sql<{ readonly id: number | null }>`
    SELECT MAX(migration_id) AS id FROM ${sql(table)}
  `;
  return (row?.id ?? 0) < latestId;
});

export const runTalosMigrations = Migrator.make({})({
  table,
  loader: Migrator.fromRecord(
    Object.fromEntries(migrations.map(([id, name, migration]) => [`${id}_${name}`, migration])),
  ),
});
