import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE boat_servers ADD COLUMN idle_timeout_seconds INTEGER DEFAULT 900`;
  yield* sql`ALTER TABLE boat_servers ADD COLUMN last_activity_at TEXT`;
});
