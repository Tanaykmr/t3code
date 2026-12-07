// @effect-diagnostics nodeBuiltinImport:off -- The Unix socket and its synchronous reservation marker form one admission boundary.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { ServerConfig } from "../config.ts";

const SOCKET_PATH = "/run/t3-boat/activity.sock";
const RESERVATION_PATH = "/run/t3-boat/activity-reservation";
const RESERVATION_ID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
export const BOAT_GUEST_TERMINAL_ENV = "T3_BOAT_TERMINAL_PROCESS";

type ActivityRequest =
  | { readonly kind: "read" }
  | { readonly kind: "reserve"; readonly idleForMs: number; readonly id: string }
  | { readonly kind: "release"; readonly id: string };

interface ReservationStore {
  readonly load: () => string | null;
  readonly reserve: (id: string) => void;
  readonly release: () => void;
}

class BoatGuestReservationStorageError extends Schema.TaggedError<BoatGuestReservationStorageError>()(
  "BoatGuestReservationStorageError",
  {},
) {}

class BoatGuestReservationConflict extends Schema.TaggedError<BoatGuestReservationConflict>()(
  "BoatGuestReservationConflict",
  {},
) {}

const processGone = (error: unknown) =>
  error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ESRCH");

// A disowned terminal child or a user scope can outlive both its PTY and the server process.
export const hasBoatGuestTerminalProcesses = async (proc = "/proc"): Promise<boolean> => {
  const uid = process.getuid?.();
  if (uid === undefined) return true;
  for (const pid of await NodeFS.promises.readdir(proc)) {
    if (!/^\d+$/.test(pid)) continue;
    const entry = `${proc}/${pid}`;
    try {
      if ((await NodeFS.promises.stat(entry)).uid !== uid) continue;
      const env = await NodeFS.promises.readFile(`${entry}/environ`, "utf8");
      if (env.split("\0").includes(`${BOAT_GUEST_TERMINAL_ENV}=1`)) return true;
    } catch (error) {
      if (!processGone(error)) throw error;
    }
  }
  return false;
};

export const makeBoatGuestActivity = (
  store?: ReservationStore,
  now: () => number = () => performance.now(),
) => {
  let reservation: string | null = null;
  let storageHealthy = true;
  try {
    reservation = store?.load() ?? null;
  } catch {
    storageHealthy = false;
  }

  let ready = false;
  let checkedBusy = false;
  let active = 0;
  let revision = 0;
  let activityRevision = 0;
  let lastActive = now();
  const checks: Array<Effect.Effect<boolean>> = [];

  const note = () => {
    revision++;
    activityRevision++;
    lastActive = now();
  };

  const stopping = () => reservation !== null || !storageHealthy;

  const hold = () => {
    active++;
    revision++;
    return () => {
      active--;
      revision++;
    };
  };

  const trackResource = () => {
    if (store === undefined) return () => {};
    const finish = hold();
    let finished = false;
    note();
    return () => {
      if (finished) return;
      finished = true;
      finish();
      note();
    };
  };

  const admit =
    <E>(onStopping: () => E) =>
    <A, E2, R>(effect: Effect.Effect<A, E2, R>): Effect.Effect<A, E | E2, R> =>
      store === undefined
        ? effect
        : Effect.acquireUseRelease(
            Effect.suspend(() => {
              if (stopping()) return Effect.fail(onStopping());
              note();
              return Effect.succeed(hold());
            }),
            () => effect,
            (finish) =>
              Effect.sync(() => {
                finish();
                note();
              }),
          );

  const track = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    store === undefined
      ? effect
      : Effect.acquireUseRelease(
          Effect.sync(() => {
            const before = activityRevision;
            const finish = hold();
            return () => {
              finish();
              if (before !== activityRevision) note();
            };
          }),
          () => effect,
          (finish) => Effect.sync(finish),
        );

  const release = (id: string) => {
    if (!storageHealthy) return true;
    if (reservation === null) {
      note();
      return true;
    }
    if (reservation !== id) return false;
    try {
      store?.release();
      reservation = null;
      note();
    } catch {
      storageHealthy = false;
    }
    return true;
  };

  const reserve = (id: string, idle: boolean) => {
    if (!storageHealthy) return false;
    if (reservation === id) return true;
    if (reservation !== null || !idle) return false;
    try {
      store?.reserve(id);
      reservation = id;
      return true;
    } catch {
      storageHealthy = false;
      return false;
    }
  };

  const report = Effect.fn("BoatGuestActivity.report")(function* (request: ActivityRequest) {
    if (request.kind === "release" && !release(request.id)) {
      return yield* new BoatGuestReservationConflict();
    }

    // Recheck synchronous admissions after the authoritative asynchronous reads.
    const before = revision;
    let foundBusy = !ready || !storageHealthy || active > 0;
    for (const check of checks) {
      if (foundBusy) break;
      foundBusy = yield* check.pipe(Effect.catchCause(() => Effect.succeed(true)));
    }
    const busy = foundBusy || active > 0 || before !== revision || !storageHealthy;
    if (busy || checkedBusy) note();
    checkedBusy = busy;
    const idleForMs = Math.max(0, Math.floor(now() - lastActive));
    const reserved =
      request.kind === "reserve" && reserve(request.id, !busy && idleForMs >= request.idleForMs);
    if (!storageHealthy) return yield* new BoatGuestReservationStorageError();
    return { idleForMs, busy, reserved };
  });

  return {
    enabled: store !== undefined,
    note: () => {
      if (store !== undefined) note();
    },
    stopping,
    admit,
    track,
    trackResource,
    report,
    registerCheck: (check: Effect.Effect<boolean>) => {
      if (store !== undefined) checks.push(check);
    },
    markReady: () => {
      ready = true;
      checkedBusy = false;
      note();
    },
  };
};

export class BoatGuestActivity extends Context.Reference<ReturnType<typeof makeBoatGuestActivity>>(
  "t3/boat/BoatGuestActivity",
  { defaultValue: () => makeBoatGuestActivity() },
) {}

export const noteBoatGuestPresence = Effect.map(BoatGuestActivity, (activity) => activity.note());

export const reservationFile = (file: string): ReservationStore => ({
  load: () => {
    try {
      const id = NodeFS.readFileSync(file, "utf8");
      if (!RESERVATION_ID.test(id)) throw new Error("Invalid Boat stop reservation");
      return id;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    }
  },
  reserve: (id) => NodeFS.writeFileSync(file, id, { flag: "wx", mode: 0o600, flush: true }),
  release: () => NodeFS.unlinkSync(file),
});

const parseRequest = (request: NodeHttp.IncomingMessage): ActivityRequest | null => {
  if (request.method !== "POST" || request.url === undefined) return null;
  if (request.url === "/activity") return { kind: "read" };
  const reserve = /^\/activity\?reserveIdleForMs=(\d{1,16})&reservationId=([^&]+)$/.exec(
    request.url,
  );
  if (reserve?.[1] !== undefined && reserve[2] !== undefined && RESERVATION_ID.test(reserve[2])) {
    const idleForMs = Number(reserve[1]);
    return Number.isSafeInteger(idleForMs) ? { kind: "reserve", idleForMs, id: reserve[2] } : null;
  }
  const release = /^\/activity\?releaseReservationId=([^&]+)$/.exec(request.url);
  return release?.[1] !== undefined && RESERVATION_ID.test(release[1])
    ? { kind: "release", id: release[1] }
    : null;
};

class BoatGuestSocketError extends Schema.TaggedError<BoatGuestSocketError>()(
  "BoatGuestSocketError",
  { cause: Schema.Defect() },
) {}

export const startBoatGuestActivitySocket = (
  socketPath: string,
  activity: ReturnType<typeof makeBoatGuestActivity>,
) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        NodeFS.rmSync(socketPath, { force: true });
        const server = NodeHttp.createServer({ requestTimeout: 5_000 }, (request, response) => {
          const command = parseRequest(request);
          if (command === null) {
            response.writeHead(400).end();
            return;
          }
          void Effect.runPromise(activity.report(command)).then(
            (report) => {
              response.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
              response.end(JSON.stringify(report));
            },
            () => {
              response.writeHead(503).end();
            },
          );
        });
        return new Promise<NodeHttp.Server>((resolve, reject) => {
          server.once("error", reject);
          server.listen(socketPath, () => {
            try {
              NodeFS.chmodSync(socketPath, 0o600);
              resolve(server);
            } catch (error) {
              server.close();
              reject(error);
            }
          });
        });
      },
      catch: (cause) => new BoatGuestSocketError({ cause }),
    }),
    (server) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
          }),
      ),
  );

export const configuredSocketPath = (config: ServerConfig["Service"]) =>
  process.env.T3_BOAT_ACTIVITY_SOCKET === SOCKET_PATH &&
  config.baseDir === "/home/t3/.t3" &&
  config.mode === "web" &&
  config.host === "127.0.0.1" &&
  config.port === 3773
    ? SOCKET_PATH
    : undefined;

export const layer = Layer.effect(
  BoatGuestActivity,
  Effect.map(ServerConfig, (config) =>
    makeBoatGuestActivity(
      configuredSocketPath(config) === undefined ? undefined : reservationFile(RESERVATION_PATH),
    ),
  ),
);
