import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{
    readonly name: string;
  }>`SELECT name FROM pragma_table_info('boat_servers')`;
  if (!columns.some(({ name }) => name === "idle_timeout_seconds")) {
    yield* sql`ALTER TABLE boat_servers ADD COLUMN idle_timeout_seconds INTEGER DEFAULT 900`;
  }
  if (!columns.some(({ name }) => name === "last_activity_at")) {
    yield* sql`ALTER TABLE boat_servers ADD COLUMN last_activity_at TEXT`;
  }
});
