// Owns the lifecycle of Boat machines this server created. Every accepted request is a durable
// operation row; one worker per machine runs them in order, so a phone may disconnect as soon as
// a request is accepted and a restart picks up where it stopped.
import {
  BOAT_DEFAULT_IDLE_TIMEOUT_SECONDS,
  type BoatAccountStatus,
  boatAllowedActions,
  type BoatCreateInput,
  BoatError,
  type BoatErrorCode,
  type BoatForgetInput,
  type BoatFailureCode,
  type BoatLifecycle,
  type BoatLifecycleInput,
  BoatManagedId,
  type BoatOperationKind,
  type BoatPairInput,
  type BoatPairResult,
  type BoatOperationReceipt,
  type BoatOperationStage,
  type BoatRate,
  BoatRequestId,
  BoatServer,
  type BoatSetApiKeyInput,
  type BoatSetApiKeyResult,
  type BoatSetIdleTimeoutInput,
  type BoatSnapshot,
  BoatUsageSample,
  type EnvironmentId,
} from "@t3tools/contracts";
import { PRODUCT_NAME } from "@t3tools/shared/productBrand";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import type * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { telemetryChannel } from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import {
  BOAT_LOGIN_ACCOUNT_ID_PREFIX,
  BoatApi,
  type BoatAccount,
  BoatApiError,
  type BoatBootstrapError,
  BoatGuestBootstrap,
  type BoatGuestIdleFence,
  type BoatKey,
  type BoatSandbox,
  isLiveState,
} from "./BoatApi.ts";
import { makeFakeBoat } from "./BoatApiFake.ts";
import * as BoatGuest from "./BoatGuest.ts";
import { BOAT_GUEST_RELEASE } from "./BoatGuestRelease.ts";
import * as BoatHttpApi from "./BoatHttpApi.ts";

const API_KEY_SECRET = "boat-api-key";
const RECOVERY_KEY_SECRET = "boat-recovery-key";
/** Boat keeps create idempotency keys for 24 hours; stop trusting ours a little before. */
const IDEMPOTENCY_WINDOW_MS = 23 * 60 * 60 * 1000;
/** How long label discovery keeps looking for a create that may have reached Boat. */
const DISCOVERY_GRACE_MS = IDEMPOTENCY_WINDOW_MS + 60 * 60 * 1000;
const POLL_INTERVAL = "3 seconds";
/** About ten minutes of polling before an operation waits for the next reconcile. */
const POLL_ATTEMPTS = 200;
const CLEANUP_ACCESS = { lookup: 1, stop: 2, delete: 4, retention: 8 } as const;
const IDLE_STOP_PAYLOAD = "idle-stop";

// Boat's published list prices on the date below; usage samples carry Boat's own figures.
const RATES: ReadonlyArray<BoatRate> = [
  { size: "small", usdPerHour: 0.018, asOf: "2026-11-23" },
  { size: "default", usdPerHour: 0.036, asOf: "2026-11-23" },
];

interface ServerRow {
  readonly managed_id: string;
  readonly account_id: string;
  readonly display_name: string;
  readonly size: BoatCreateInput["size"];
  readonly ttl_seconds: number;
  readonly idle_timeout_seconds: BoatSetIdleTimeoutInput["idleTimeoutSeconds"];
  readonly last_activity_at: string | null;
  readonly lifecycle: BoatLifecycle;
  readonly sandbox_id: string | null;
  readonly guest_environment_id: string | null;
  readonly origin: string | null;
  readonly observed_power: string | null;
  readonly observed_at: string | null;
  readonly auto_stop_at: string | null;
  readonly retention: BoatServer["retention"];
  readonly usage_json: string | null;
  readonly created_at: string;
  readonly last_started_at: string | null;
  readonly last_stopped_at: string | null;
  readonly boat_environment: string | null;
  readonly cleanup_denied: number;
}

interface OperationRow {
  readonly request_id: string;
  readonly managed_id: string;
  readonly kind: BoatOperationKind;
  readonly payload_json: string;
  readonly stage: BoatOperationStage;
  readonly provider_operation_id: string | null;
  readonly failure: BoatFailureCode | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface AccountRow {
  readonly account_id: string;
  readonly boat_environment: string | null;
  readonly label: string;
  readonly status: BoatAccountStatus;
  readonly zero_data_retention: number;
}

const decodeServer = Schema.decodeUnknownOption(BoatServer);
/** Marks a stop or resume Boat acknowledged, so later passes only confirm it. */
const ACKNOWLEDGED = "acknowledged";
const NO_ALLOCATION = "no-allocation";
const CREATE_SENT_AT = "create-sent-at:";
const IDLE_FENCING = "idle-fencing";
const SENDING = "sending:";
const SENT = "stop:";
const isBoatError = Schema.is(BoatError);
const UsageJson = Schema.fromJsonString(BoatUsageSample);
const decodeUsage = Schema.decodeUnknownOption(UsageJson);
const encodeUsage = Schema.encodeEffect(UsageJson);

/** Raised before anything reached Boat; settles the operation without cleanup. */
class OperationRefused extends Schema.TaggedError<OperationRefused>()("OperationRefused", {
  code: Schema.Literals(["bootstrap-unavailable", "provider-rejected", "provider-unavailable"]),
}) {}

/** Raised inside a run to settle its operation as failed with a safe code. */
class OperationFailed extends Schema.TaggedError<OperationFailed>()("OperationFailed", {
  code: Schema.String,
}) {}

function failureCode(error: BoatApiError | BoatBootstrapError): BoatFailureCode {
  if (error._tag === "BoatBootstrapError") return "bootstrap-failed";
  switch (error.category) {
    case "unauthorized":
      return "unauthorized";
    case "quota-exceeded":
      return "quota-exceeded";
    case "rate-limited":
    case "unavailable":
      return "provider-unavailable";
    case "not-found":
      return "not-found";
    case "snapshot-expired":
      return "snapshot-expired";
    case "conflict":
    case "forbidden":
    case "rejected":
      return "provider-rejected";
  }
}

/** Live again although our own stop (by Boat's ID) is over: started outside T3. */
const startedAfterStop = (sandbox: BoatSandbox, ourStopId: string | null) =>
  ourStopId !== null &&
  sandbox.stopId === ourStopId &&
  isLiveState(sandbox.state) &&
  (sandbox.stopStatus === "completed" || sandbox.stopStatus === "superseded");

const isTransient = (error: BoatApiError) =>
  error.category === "rate-limited" ||
  error.category === "unavailable" ||
  (error.category === "conflict" && error.code === "idempotency_in_progress");

const isRejectedKey = (error: BoatApiError) =>
  error.category === "unauthorized" ||
  error.code === "api_key_expired" ||
  error.code === "api_key_revoked";

const isHiddenMachine = (error: BoatApiError) =>
  error.category === "not-found" || error.category === "forbidden";
const isBoatApiError = Schema.is(BoatApiError);

const ProviderRead = Context.Reference<((observed: boolean) => void) | null>(
  "t3/boat/ProviderRead",
  { defaultValue: () => null },
);

const trackProvider = <A>(
  request: Effect.Effect<A, BoatApiError>,
  hasEvidence: (value: A) => boolean = () => true,
) =>
  Effect.flatMap(ProviderRead, (record) =>
    record === null
      ? request
      : request.pipe(
          Effect.tap((value) =>
            Effect.sync(() => {
              if (hasEvidence(value)) record(true);
            }),
          ),
          Effect.tapError((error) =>
            Effect.sync(() => {
              if (isTransient(error) || isRejectedKey(error) || error.code === "decode") {
                record(false);
              }
            }),
          ),
        ),
  );

const isUnsentCreate = (server: ServerRow, operation: OperationRow | null) =>
  server.sandbox_id === null &&
  operation?.kind === "create" &&
  operation.stage === "queued" &&
  operation.provider_operation_id === null;

const hasNoAllocation = (server: ServerRow, create: OperationRow | null) =>
  server.sandbox_id === null &&
  (create?.provider_operation_id === NO_ALLOCATION || isUnsentCreate(server, create));

const retryTransient = <A, R>(effect: Effect.Effect<A, BoatApiError, R>) =>
  effect.pipe(
    Effect.retry({ schedule: Schedule.exponential("1 second"), times: 4, while: isTransient }),
  );

const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

const fail = (code: BoatErrorCode, message: string) =>
  Effect.fail(new BoatError({ code, message }));

const providerUnavailable = () =>
  new BoatError({ code: "provider-unavailable", message: "Could not reach Boat." });

/** Request payloads compared on a repeated request ID; fixed field order keeps them stable. */
const idleTimeoutForCreate = (input: BoatCreateInput) =>
  input.idleTimeoutSeconds === undefined
    ? BOAT_DEFAULT_IDLE_TIMEOUT_SECONDS
    : input.idleTimeoutSeconds;
const createPayload = (input: BoatCreateInput) => {
  const fields = [input.displayName, input.size, String(input.ttlSeconds)];
  const idleTimeout = idleTimeoutForCreate(input);
  if (idleTimeout !== BOAT_DEFAULT_IDLE_TIMEOUT_SECONDS) fields.push(String(idleTimeout));
  return fields.join("\u0000");
};

export class BoatService extends Context.Service<
  BoatService,
  {
    readonly snapshots: Stream.Stream<BoatSnapshot>;
    readonly create: (input: BoatCreateInput) => Effect.Effect<BoatOperationReceipt, BoatError>;
    readonly stop: (input: BoatLifecycleInput) => Effect.Effect<BoatOperationReceipt, BoatError>;
    readonly resume: (input: BoatLifecycleInput) => Effect.Effect<BoatOperationReceipt, BoatError>;
    readonly wake: (input: BoatLifecycleInput) => Effect.Effect<void, BoatError>;
    readonly setIdleTimeout: (input: BoatSetIdleTimeoutInput) => Effect.Effect<void, BoatError>;
    readonly delete: (input: BoatLifecycleInput) => Effect.Effect<BoatOperationReceipt, BoatError>;
    readonly forget: (input: BoatForgetInput) => Effect.Effect<void, BoatError>;
    /** A one-time credential for the guest, only for the caller; never stored or published. */
    readonly pair: (input: BoatPairInput) => Effect.Effect<BoatPairResult, BoatError>;
    readonly setApiKey: (
      input: BoatSetApiKeyInput,
    ) => Effect.Effect<BoatSetApiKeyResult, BoatError>;
    /** Runs every outstanding operation and refreshes provider observations. */
    readonly reconcile: Effect.Effect<void>;
  }
>()("t3/boat/BoatService") {}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const api = yield* BoatApi;
  const bootstrap = yield* BoatGuestBootstrap;
  const random = yield* SecureRandom.SecureRandom;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const controllerId = yield* (yield* ServerEnvironment).getEnvironmentId;
  const scope = yield* Effect.scope;
  const readSandbox = (key: BoatKey, sandboxId: string) =>
    trackProvider(retryTransient(api.get(key, sandboxId)));

  const persistence = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Effect.logError("Boat persistence failed.").pipe(
          Effect.annotateLogs({ cause }),
          Effect.andThen(fail("persistence", "Could not save the Boat machine state.")),
        ),
      ),
    );

  const readAccount = sql<AccountRow>`SELECT * FROM boat_account WHERE id = 1`.pipe(
    Effect.map((rows) => rows[0] ?? null),
  );
  const readServers = sql<ServerRow>`
    SELECT * FROM boat_servers WHERE deleted_at IS NULL ORDER BY created_at, rowid
  `;
  const readServer = (managedId: string) =>
    sql<ServerRow>`
      SELECT * FROM boat_servers WHERE managed_id = ${managedId} AND deleted_at IS NULL
    `.pipe(Effect.map((rows) => rows[0] ?? null));
  const readOperation = (requestId: string) =>
    sql<OperationRow>`SELECT * FROM boat_operations WHERE request_id = ${requestId}`.pipe(
      Effect.map((rows) => rows[0] ?? null),
    );
  const readCreate = (managedId: string) =>
    sql<OperationRow>`
      SELECT * FROM boat_operations WHERE managed_id = ${managedId} AND kind = 'create'
    `.pipe(Effect.map((rows) => rows[0] ?? null));
  // Insertion order breaks timestamp ties; later rows win.
  const latestOperation = (managedId: string) =>
    sql<OperationRow>`
    SELECT * FROM boat_operations WHERE managed_id = ${managedId}
    ORDER BY created_at DESC, rowid DESC LIMIT 1
  `.pipe(Effect.map((rows) => rows[0]));
  const latestOperations = sql<OperationRow>`
    SELECT op.* FROM boat_servers AS server
    JOIN boat_operations AS op ON op.rowid = (
      SELECT rowid FROM boat_operations WHERE managed_id = server.managed_id
      ORDER BY created_at DESC, rowid DESC LIMIT 1
    )
    WHERE server.deleted_at IS NULL
  `.pipe(Effect.map((rows) => new Map(rows.map((row) => [row.managed_id, row]))));
  const nextPending = (managedId: string) =>
    sql<OperationRow>`
      SELECT * FROM boat_operations
      WHERE managed_id = ${managedId} AND stage NOT IN ('completed', 'failed')
      ORDER BY created_at, rowid LIMIT 1
    `.pipe(Effect.map((rows) => rows[0] ?? null));
  const hasPendingStop = (managedId: string) =>
    sql<{ readonly n: number }>`
      SELECT COUNT(*) AS n FROM boat_operations
      WHERE managed_id = ${managedId} AND kind = 'stop' AND stage NOT IN ('completed', 'failed')
    `.pipe(Effect.map((rows) => (rows[0]?.n ?? 0) > 0));

  let providerStale = true;
  let reconcilePass = 0;
  const buildSnapshot = Effect.gen(function* () {
    const [account, rows, operations] = yield* Effect.all([
      readAccount,
      readServers,
      latestOperations,
    ]);
    const servers = rows.flatMap((row) => {
      const operation = operations.get(row.managed_id);
      const decoded = decodeServer({
        managedId: row.managed_id,
        displayName: row.display_name,
        size: row.size,
        ttlSeconds: row.ttl_seconds,
        idleTimeoutSeconds: row.idle_timeout_seconds,
        lastActivityAt: row.last_activity_at,
        lifecycle: row.lifecycle,
        operation:
          operation === undefined
            ? null
            : {
                kind: operation.kind,
                requestId: operation.request_id,
                stage: operation.stage,
                failure: operation.failure,
                updatedAt: operation.updated_at,
              },
        sandboxId: row.sandbox_id,
        guestEnvironmentId: row.guest_environment_id,
        origin: row.origin,
        observedPower: row.observed_power,
        observedAt: row.observed_at,
        autoStopAt: row.auto_stop_at,
        retention: row.retention,
        usage: row.usage_json === null ? null : Option.getOrNull(decodeUsage(row.usage_json)),
        createdAt: row.created_at,
        lastStartedAt: row.last_started_at,
        lastStoppedAt: row.last_stopped_at,
      });
      return Option.isSome(decoded) ? [decoded.value] : [];
    });
    return {
      account:
        account === null
          ? { status: "missing" as const, label: null }
          : {
              status: account.status,
              label: account.label,
              ...(account.boat_environment === null
                ? {}
                : { environment: account.boat_environment }),
            },
      rates: RATES,
      servers,
      createAvailable: bootstrap.available,
      forgetAvailable: true,
      providerStale,
    } satisfies BoatSnapshot;
  });

  const snapshotRef = yield* SubscriptionRef.make<BoatSnapshot>(
    yield* buildSnapshot.pipe(Effect.orDie),
  );
  const publish = Semaphore.makeUnsafe(1).withPermits(1)(
    buildSnapshot.pipe(
      Effect.flatMap((snapshot) => SubscriptionRef.set(snapshotRef, snapshot)),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not refresh the Boat snapshot.").pipe(
          Effect.annotateLogs({ cause }),
        ),
      ),
    ),
  );

  const readStoredKey = (name: string) =>
    secrets
      .get(name)
      .pipe(
        Effect.map(Option.map((bytes): BoatKey => Redacted.make(new TextDecoder().decode(bytes)))),
      );

  const locks = new Map<string, Semaphore.Semaphore>();
  // Key changes and create acceptance take turns, so no create binds to a key being replaced.
  const accountLock = Semaphore.makeUnsafe(1);
  const credentialLock = Semaphore.makeUnsafe(1);
  let keyGeneration = 0;
  const readCredentials = credentialLock.withPermits(1)(
    Effect.gen(function* () {
      const [primary, recovery, account] = yield* Effect.all([
        readStoredKey(API_KEY_SECRET),
        readStoredKey(RECOVERY_KEY_SECRET),
        readAccount,
      ]);
      return {
        key: Option.orElse(recovery, () => primary),
        fallback: Option.isSome(recovery)
          ? Option.filter(primary, (key) => Redacted.value(key) !== Redacted.value(recovery.value))
          : Option.none<BoatKey>(),
        recovery,
        account,
        generation: keyGeneration,
      };
    }),
  );
  const checkCredential = Effect.fn("BoatService.checkCredential")(function* (
    key: Option.Option<BoatKey>,
  ) {
    if (Option.isNone(key)) return { status: "missing" as const };
    return yield* api.account(key.value).pipe(
      Effect.map((account) => ({ status: "configured" as const, account })),
      Effect.catchIf(isRejectedKey, () => Effect.succeed({ status: "invalid" as const })),
    );
  });
  const recordCredentialStatus = Effect.fn("BoatService.recordCredentialStatus")(function* (
    status: BoatAccountStatus,
    generation: number,
    notify: Effect.Effect<void> = publish,
  ) {
    const changed = yield* credentialLock.withPermits(1)(
      Effect.suspend(() =>
        generation === keyGeneration
          ? sql`UPDATE boat_account SET status = ${status} WHERE id = 1 AND status <> ${status} RETURNING id`
          : Effect.succeed([]),
      ),
    );
    if (changed.length > 0) yield* notify;
  });
  const storeCredentials = Effect.fn("BoatService.storeCredentials")(
    function* (
      key: string | null,
      updateAccount: Effect.Effect<unknown, SqlError.SqlError>,
      stage = false,
    ) {
      const value = key === null ? undefined : new TextEncoder().encode(key);
      const write = (name: string, bytes: Uint8Array | undefined) =>
        bytes === undefined ? secrets.remove(name) : secrets.set(name, bytes);
      const changes = stage
        ? ([[RECOVERY_KEY_SECRET, value]] as const)
        : ([
            [API_KEY_SECRET, value],
            [RECOVERY_KEY_SECRET, undefined],
          ] as const);
      let commit: Effect.Effect<
        unknown,
        SqlError.SqlError | Effect.Error<ReturnType<typeof write>>
      > = updateAccount;
      for (const [name, bytes] of changes) {
        const prior = yield* secrets.get(name);
        if (bytes === undefined && Option.isNone(prior)) continue;
        commit = write(name, bytes).pipe(
          Effect.andThen(commit),
          Effect.onError(() => write(name, Option.getOrUndefined(prior)).pipe(Effect.orDie)),
        );
      }
      yield* commit;
      keyGeneration += 1;
    },
    (effect) => credentialLock.withPermits(1)(persistence(Effect.uninterruptible(effect))),
  );
  // Scoped credentials can pass /me while sandbox access fails. Record only the endpoint
  // that was denied and let a successful retry of that endpoint clear the evidence.
  const trackCleanupAccess = <A>(
    request: Effect.Effect<A, BoatApiError>,
    server: ServerRow,
    generation: number,
    access: (typeof CLEANUP_ACCESS)[keyof typeof CLEANUP_ACCESS],
    visible: (value: A) => boolean = () => true,
  ) => {
    const record = (denied: boolean) =>
      ((server.cleanup_denied & access) !== 0) === denied
        ? Effect.void
        : credentialLock.withPermits(1)(
            Effect.suspend(() =>
              generation !== keyGeneration
                ? Effect.void
                : sql`
                  UPDATE boat_servers
                  SET cleanup_denied = (cleanup_denied & ${~access}) | ${denied ? access : 0}
                  WHERE managed_id = ${server.managed_id} AND deleted_at IS NULL
                `.pipe(Effect.asVoid),
            ),
          );
    return request.pipe(
      Effect.tapError((error) =>
        isRejectedKey(error) ||
        error.category === "forbidden" ||
        (access !== CLEANUP_ACCESS.retention && error.category === "not-found")
          ? record(true)
          : Effect.void,
      ),
      Effect.tap((value) => record(!visible(value))),
    );
  };
  const withCleanupFallback = <A, E, E2>(
    request: Effect.Effect<A, BoatApiError | E>,
    fallback: Option.Option<BoatKey>,
    retry: (key: BoatKey) => Effect.Effect<A, E2>,
    missing: (result: A) => boolean = () => false,
  ): Effect.Effect<A, E | E2 | BoatApiError> => {
    if (Option.isNone(fallback)) return request;
    return request.pipe(
      Effect.matchEffect({
        onFailure: (error): Effect.Effect<A, E | E2 | BoatApiError> =>
          isBoatApiError(error) && (isRejectedKey(error) || isHiddenMachine(error))
            ? retry(fallback.value)
            : Effect.fail(error),
        onSuccess: (result): Effect.Effect<A, E2> =>
          missing(result) ? retry(fallback.value) : Effect.succeed(result),
      }),
    );
  };
  const lockFor = (managedId: string) => {
    let lock = locks.get(managedId);
    if (lock === undefined) {
      lock = Semaphore.makeUnsafe(1);
      locks.set(managedId, lock);
    }
    return lock;
  };
  const fieldsChanged = (fields: Record<string, unknown>) =>
    sql.or(Object.entries(fields).map(([field, value]) => sql`${sql(field)} IS NOT ${value}`));

  const setServer = Effect.fn("BoatService.setServer")(function* (
    managedId: string,
    fields: Partial<Omit<ServerRow, "managed_id">>,
    notify: Effect.Effect<void> = publish,
  ) {
    const changed = yield* sql`
      UPDATE boat_servers SET ${sql.update(fields)} WHERE managed_id = ${managedId}
        AND ${fieldsChanged(fields)}
      RETURNING managed_id
    `;
    if (changed.length > 0) yield* notify;
  });

  const setStage = Effect.fn("BoatService.setStage")(function* (
    requestId: string,
    stage: BoatOperationStage,
    extra: {
      readonly failure?: BoatFailureCode;
      readonly provider_operation_id?: OperationRow["provider_operation_id"];
    } = {},
  ) {
    const updatedAt = yield* nowIso;
    const fields = { stage, ...extra };
    const changed = yield* sql`
      UPDATE boat_operations SET ${sql.update({ ...fields, updated_at: updatedAt })}
      WHERE request_id = ${requestId} AND ${fieldsChanged(fields)}
      RETURNING request_id
    `;
    if (changed.length > 0) yield* publish;
  });

  const observe = Effect.fn("BoatService.observe")(function* (
    managedId: string,
    sandbox: BoatSandbox,
    notify: Effect.Effect<void> = publish,
  ) {
    const observedAt = yield* nowIso;
    const expired =
      sandbox.dataExpiredAt !== null && Date.parse(sandbox.dataExpiredAt) <= Date.parse(observedAt);
    const power = isLiveState(sandbox.state)
      ? "running"
      : sandbox.state === "archived"
        ? "stopped"
        : sandbox.state === "archiving"
          ? "stopping"
          : null;
    const retention =
      sandbox.state !== "archived"
        ? "unknown"
        : expired || sandbox.snapshotAvailable === false
          ? "expired"
          : sandbox.snapshotAvailable === true
            ? "available"
            : "unknown";
    const startedAt =
      power === "running" || power === "stopping"
        ? sql`CASE WHEN last_started_at IS NULL OR last_started_at < last_stopped_at OR observed_power = 'stopped'
            THEN ${observedAt} ELSE last_started_at END`
        : sql`last_started_at`;
    const stoppedAt =
      power === "stopped"
        ? sql`COALESCE(${sandbox.stoppedAt}, CASE WHEN observed_power = 'stopped' THEN last_stopped_at END, ${observedAt})`
        : sql`last_stopped_at`;
    const changed = yield* sql`
      UPDATE boat_servers SET observed_power = ${power}, observed_at = ${observedAt},
        auto_stop_at = ${sandbox.archiveAfter}, retention = ${retention},
        last_started_at = ${startedAt}, last_stopped_at = ${stoppedAt}
      WHERE managed_id = ${managedId} AND deleted_at IS NULL AND (
        observed_at IS NULL OR observed_power IS NOT ${power}
        OR auto_stop_at IS NOT ${sandbox.archiveAfter} OR retention IS NOT ${retention}
        OR last_started_at IS NOT (${startedAt}) OR last_stopped_at IS NOT (${stoppedAt})
      ) RETURNING managed_id
    `;
    if (changed.length > 0) yield* notify;
  });

  /** Polls one sandbox until `done`, recording each observation. None when polling ran out. */
  const pollUntil = Effect.fn("BoatService.pollUntil")(function* (
    key: BoatKey,
    managedId: string,
    sandboxId: string,
    done: (sandbox: BoatSandbox) => boolean,
    options: {
      readonly yieldTo?: Effect.Effect<boolean, SqlError.SqlError>;
      readonly fallback?: Option.Option<BoatKey>;
    } = {},
  ) {
    for (let attempt = 0; ; attempt++) {
      const sandbox = yield* withCleanupFallback(
        readSandbox(key, sandboxId),
        options.fallback ?? Option.none(),
        (previous) => readSandbox(previous, sandboxId),
      );
      yield* observe(managedId, sandbox);
      if (done(sandbox)) return Option.some(sandbox);
      // Returns the unfinished observation when other queued work should go first.
      if (options.yieldTo !== undefined && (yield* options.yieldTo)) return Option.some(sandbox);
      if (sandbox.state === "error" || sandbox.state === "cancelled") {
        return yield* new OperationFailed({ code: "provider-rejected" });
      }
      if (attempt >= POLL_ATTEMPTS) return Option.none<BoatSandbox>();
      yield* Effect.sleep(POLL_INTERVAL);
    }
  });

  /** Usage is informational; a failed read keeps the last sample and its timestamp. */
  const updateUsage = Effect.fn("BoatService.updateUsage")(
    function* (
      key: BoatKey,
      managedId: string,
      sandboxId: string,
      notify: Effect.Effect<void> = publish,
    ) {
      const usage = yield* trackProvider(api.usage(key, sandboxId), () => false);
      const current = (yield* readServer(managedId))?.usage_json;
      const previous = current == null ? null : Option.getOrNull(decodeUsage(current));
      if (
        previous !== null &&
        previous.machineSeconds === usage.seconds &&
        previous.listPriceUsd === usage.dollars &&
        previous.windowStart === usage.since &&
        previous.windowEnd === usage.until
      )
        return true;
      const usageJson = yield* encodeUsage({
        machineSeconds: usage.seconds,
        listPriceUsd: usage.dollars,
        windowStart: usage.since,
        windowEnd: usage.until,
        observedAt: yield* nowIso,
      });
      yield* setServer(managedId, { usage_json: usageJson }, notify);
      return true;
    },
    (effect) => effect.pipe(Effect.orElseSucceed(() => false)),
  );

  const guestActivity = Effect.fn("BoatService.guestActivity")(function* (
    key: BoatKey,
    sandboxId: string,
    fallback: Option.Option<BoatKey>,
    fence?: BoatGuestIdleFence,
  ) {
    const activity = yield* bootstrap.activity(key, sandboxId, fence);
    if (activity === null && Option.isSome(fallback))
      return yield* bootstrap.activity(fallback.value, sandboxId, fence);
    return activity;
  });

  const clearPriorIdleFence = Effect.fn("BoatService.clearPriorIdleFence")(function* (
    key: BoatKey,
    server: ServerRow,
    sandboxId: string,
    fallback = Option.none<BoatKey>(),
    resumedBy?: BoatRequestId,
  ) {
    const priorStops = yield* sql<Pick<OperationRow, "request_id">>`
      SELECT request_id FROM boat_operations
      WHERE managed_id = ${server.managed_id} AND kind = 'stop'
        AND payload_json = ${IDLE_STOP_PAYLOAD} AND stage IN ('completed', 'failed')
        AND provider_operation_id IS NOT NULL
      ORDER BY rowid DESC
    `;
    // A warm resume can retain /run. A newer settled stop may have been refused by an older
    // reservation, so try each possible owner. The guest rejects releases from other IDs.
    for (const stop of priorStops) {
      const result = yield* guestActivity(key, sandboxId, fallback, {
        release: BoatRequestId.make(stop.request_id),
      });
      if (result !== null) return true;
    }
    if (priorStops.length > 0) return false;
    if (resumedBy !== undefined) {
      yield* guestActivity(key, sandboxId, fallback, { release: resumedBy });
    }
    return true;
  });

  const bootstrapGuest = Effect.fn("BoatService.bootstrapGuest")(function* (
    key: BoatKey,
    op: OperationRow,
    server: ServerRow,
    sandboxId: string,
  ) {
    yield* setStage(op.request_id, "bootstrapping");
    const guest = yield* bootstrap.ensure({
      key,
      sandboxId,
      expected: server.guest_environment_id as EnvironmentId | null,
    });
    if (
      op.kind === "resume" &&
      !(yield* clearPriorIdleFence(
        key,
        server,
        sandboxId,
        Option.none(),
        BoatRequestId.make(op.request_id),
      ))
    )
      return false;
    yield* setServer(server.managed_id, {
      guest_environment_id: guest.environmentId,
      origin: guest.origin,
    });
    // One statement, so a stop accepted during bootstrap is never overwritten by Running.
    yield* sql`
      UPDATE boat_servers SET lifecycle = 'running'
      WHERE managed_id = ${server.managed_id} AND NOT EXISTS (
        SELECT 1 FROM boat_operations
        WHERE managed_id = ${server.managed_id} AND kind = 'stop'
          AND stage NOT IN ('completed', 'failed')
      )
    `;
    yield* publish;
    yield* updateUsage(key, server.managed_id, sandboxId);
    return true;
  });

  const allocationLabels = (managedId: string) => ({
    "t3.role": "environment",
    "t3.controller": controllerId,
    "t3.managed": managedId,
  });

  const findAllocation = Effect.fn("BoatService.findAllocation")(function* (
    key: BoatKey,
    managedId: string,
  ) {
    const labels = allocationLabels(managedId);
    return yield* trackProvider(
      retryTransient(api.list(key, labels)).pipe(
        Effect.map((matches) => {
          const [only] = matches;
          return matches.length === 1 &&
            only !== undefined &&
            Object.entries(labels).every(([name, value]) => only.labels[name] === value)
            ? only
            : null;
        }),
      ),
      (match) => match !== null,
    );
  });

  // Each run returns false when it must wait for a later pass (Boat still settling).

  const runCreate = Effect.fn("BoatService.runCreate")(function* (
    key: BoatKey,
    op: OperationRow,
    server: ServerRow,
    generation: number,
  ) {
    // A create this server cannot finish is refused before Boat sees it. One that may already
    // have been sent (it left "queued") is only discovered, so an accepted machine is not lost.
    const discoverOnly = server.sandbox_id === null && !bootstrap.available;
    const unsent = isUnsentCreate(server, op);
    if (op.provider_operation_id === NO_ALLOCATION) {
      return yield* new OperationFailed({ code: "provider-rejected" });
    }
    if (discoverOnly && unsent) {
      yield* setStage(op.request_id, "allocating", { provider_operation_id: NO_ALLOCATION });
      return yield* new OperationRefused({ code: "bootstrap-unavailable" });
    }
    let sandboxId = server.sandbox_id;
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const firstSentAt = op.provider_operation_id?.startsWith(CREATE_SENT_AT)
      ? Number(op.provider_operation_id.slice(CREATE_SENT_AT.length))
      : Date.parse(op.created_at);
    const canReplay =
      sandboxId === null && !discoverOnly && (unsent || now - firstSentAt < IDEMPOTENCY_WINDOW_MS);
    const retention = canReplay
      ? yield* ensureDiskRetention(trackProvider(api.account(key), () => false)).pipe(Effect.result)
      : null;
    const canAllocate = retention?._tag === "Success";
    if (canReplay && !canAllocate && unsent) {
      const error =
        retention?._tag === "Failure"
          ? retention.failure
          : new OperationRefused({ code: "provider-rejected" });
      if (error._tag === "BoatApiError") {
        if (isTransient(error)) return false;
        if (isRejectedKey(error)) return yield* error;
      }
      yield* setStage(op.request_id, "allocating", { provider_operation_id: NO_ALLOCATION });
      return yield* error;
    }
    yield* setStage(
      op.request_id,
      "allocating",
      canAllocate && unsent
        ? { provider_operation_id: CREATE_SENT_AT + DateTime.toEpochMillis(yield* DateTime.now) }
        : {},
    );
    if (sandboxId === null) {
      let sandbox: BoatSandbox;
      if (canAllocate) {
        const created = yield* trackProvider(
          api.create(key, {
            idempotencyKey: op.request_id,
            name: server.display_name,
            size: server.size,
            ttlSeconds: server.ttl_seconds,
            labels: allocationLabels(server.managed_id),
            environment: server.boat_environment,
          }),
        ).pipe(Effect.result);
        if (created._tag === "Failure") {
          const error = created.failure;
          // An earlier attempt might have allocated even if the current key is refused.
          if (isTransient(error) || error.code === "decode") return false;
          if (!unsent) {
            return yield* new OperationFailed({ code: "unresolved-create" });
          }
          yield* setStage(op.request_id, "allocating", { provider_operation_id: NO_ALLOCATION });
          return yield* error;
        }
        sandbox = created.success;
      } else {
        // If sending is unsafe, only adopt an exact match from an earlier attempt.
        const listed = yield* trackCleanupAccess(
          findAllocation(key, server.managed_id),
          server,
          generation,
          CLEANUP_ACCESS.lookup,
          (match) => match !== null,
        ).pipe(
          Effect.asSome,
          Effect.catchIf(
            (error) => error._tag === "BoatApiError" && isTransient(error),
            () => Effect.succeedNone,
          ),
        );
        if (Option.isNone(listed)) return false;
        if (listed.value === null) {
          if (now - firstSentAt < DISCOVERY_GRACE_MS) return false;
          return yield* new OperationFailed({ code: "unresolved-create" });
        }
        sandbox = listed.value;
      }
      sandboxId = sandbox.id;
      yield* setServer(server.managed_id, { sandbox_id: sandboxId });
    }
    const settledState = yield* pollUntil(
      key,
      server.managed_id,
      sandboxId,
      (s) => isLiveState(s.state) || s.state === "archived",
      { yieldTo: hasPendingStop(server.managed_id) },
    );
    if (Option.isNone(settledState)) return false;
    // A stop requested during provisioning wins before the guest is exposed.
    if (yield* hasPendingStop(server.managed_id)) return true;
    if (settledState.value.state === "archived") {
      // Boat's TTL archived it while the controller was away; nothing is billing.
      yield* setServer(server.managed_id, { lifecycle: "stopped" });
      return true;
    }
    yield* bootstrapGuest(key, op, server, sandboxId);
    return true;
  });

  const refuseForbidden = <A, E extends SqlError.SqlError | OperationRefused>(
    request: Effect.Effect<A, BoatApiError | E>,
  ) =>
    request.pipe(
      Effect.catchIf(
        (error) =>
          error._tag === "BoatApiError" && error.category === "forbidden" && !isRejectedKey(error),
        () => new OperationRefused({ code: "provider-rejected" }),
      ),
    );

  const ensureDiskRetention = Effect.fn("BoatService.ensureDiskRetention")(function* (
    account: Effect.Effect<BoatAccount, BoatApiError | SqlError.SqlError>,
  ) {
    const policy = yield* refuseForbidden(account);
    if (policy.zeroDataRetention !== false) {
      return yield* new OperationRefused({ code: "provider-rejected" });
    }
  });

  const reportsRetention = (account: BoatAccount) => account.zeroDataRetention !== null;
  const checkStopRetention = (
    key: BoatKey,
    server: ServerRow,
    generation: number,
    fallback: Option.Option<BoatKey>,
  ) =>
    ensureDiskRetention(
      withCleanupFallback(
        trackCleanupAccess(
          trackProvider(api.account(key), () => false),
          server,
          generation,
          CLEANUP_ACCESS.retention,
          reportsRetention,
        ),
        fallback,
        (previous) => api.account(previous),
        (account) => !reportsRetention(account),
      ),
    );
  const requestStop = (
    key: BoatKey,
    sandboxId: string,
    server: ServerRow,
    generation: number,
    fallback: Option.Option<BoatKey>,
  ) =>
    withCleanupFallback(
      trackCleanupAccess(
        trackProvider(api.stop(key, sandboxId)),
        server,
        generation,
        CLEANUP_ACCESS.stop,
      ),
      fallback,
      (previous) =>
        ensureDiskRetention(
          api.account(previous).pipe(Effect.filterOrElse(reportsRetention, () => api.account(key))),
        ).pipe(Effect.andThen(trackProvider(api.stop(previous, sandboxId)))),
    );
  const cleanupStop = Effect.fn("BoatService.cleanupStop")(
    function* (
      key: BoatKey,
      sandboxId: string,
      server: ServerRow,
      generation: number,
      fallback: Option.Option<BoatKey>,
    ) {
      yield* checkStopRetention(key, server, generation, fallback);
      yield* requestStop(key, sandboxId, server, generation, fallback);
    },
    (effect) => Effect.ignore(effect),
  );

  const runStop = Effect.fn("BoatService.runStop")(function* (
    key: BoatKey,
    op: OperationRow,
    server: ServerRow,
    generation: number,
    fallback: Option.Option<BoatKey>,
  ) {
    const sandboxId = server.sandbox_id;
    if (sandboxId === null) {
      // The create never allocated a machine, so there is nothing to stop; leave it settled.
      yield* setServer(server.managed_id, { lifecycle: "failed" });
      return true;
    }
    // Marker: "sending:<before>" until Boat answers, then "stop:<ours>|<before>", where <before>
    // is the stop ID Boat showed before sending ("" when none) and <ours> may be "" if Boat
    // answered without one.
    const marker = op.provider_operation_id ?? "";
    const idleStop = op.payload_json === IDLE_STOP_PAYLOAD;
    const idleFenceId = BoatRequestId.make(op.request_id);
    const releaseIdleFence = guestActivity(key, sandboxId, fallback, { release: idleFenceId });
    const uncertainSend = marker.startsWith(SENDING);
    const leaveRunning = setServer(server.managed_id, { lifecycle: "running" }).pipe(
      Effect.as(true),
    );
    const sentEarlier = marker.startsWith(SENT);
    const [ourPart = "", beforePart = ""] = sentEarlier ? marker.slice(SENT.length).split("|") : [];
    let ourStopId = sentEarlier ? ourPart || null : null;
    let before = sentEarlier
      ? beforePart || null
      : uncertainSend
        ? marker.slice(SENDING.length) || null
        : null;
    const record = (id: string | null) =>
      setStage(op.request_id, "stopping", {
        provider_operation_id: `${SENT}${id ?? ""}|${before ?? ""}`,
      });
    yield* setStage(op.request_id, "stopping");
    yield* setServer(server.managed_id, { lifecycle: "stopping" });
    const current = yield* withCleanupFallback(
      trackCleanupAccess(readSandbox(key, sandboxId), server, generation, CLEANUP_ACCESS.lookup),
      fallback,
      (previous) => readSandbox(previous, sandboxId),
    ).pipe(
      Effect.asSome,
      Effect.catchIf(
        (error) => error._tag === "BoatApiError" && isTransient(error),
        () => Effect.succeedNone,
      ),
    );
    // Never act unseen: without a fresh read the stop waits for the next pass.
    if (Option.isNone(current)) return false;
    const seen = current.value;
    yield* observe(server.managed_id, seen);
    // A stop newer than the one seen before sending is ours (a lost reply, or an ID-less answer).
    const newer = seen.stopId !== null && seen.stopId !== before;
    if ((uncertainSend || (sentEarlier && ourStopId === null)) && newer) {
      ourStopId = seen.stopId;
      yield* record(ourStopId);
    }
    if (!sentEarlier && ourStopId === null) {
      if (
        seen.stopId !== null &&
        (seen.stopStatus === "pending" || seen.stopStatus === "failing")
      ) {
        // Boat is already stopping it; another send would only coalesce into that stop.
        ourStopId = seen.stopId;
        yield* record(ourStopId);
      } else if (seen.state !== "archived" && (!idleStop || isLiveState(seen.state))) {
        const retention = yield* checkStopRetention(key, server, generation, fallback).pipe(
          Effect.result,
        );
        if (retention._tag === "Failure") {
          if (idleStop && uncertainSend) return false;
          if (idleStop && marker === IDLE_FENCING && (yield* releaseIdleFence) === null)
            return false;
          return yield* retention.failure;
        }
        if (idleStop) {
          const policy = yield* readServer(server.managed_id);
          const timeout = policy?.idle_timeout_seconds ?? null;
          if (timeout === null && !uncertainSend) {
            if (marker === IDLE_FENCING && (yield* releaseIdleFence) === null) return false;
            return yield* leaveRunning;
          }
          if (!uncertainSend)
            yield* setStage(op.request_id, "stopping", { provider_operation_id: IDLE_FENCING });
          // Re-check on every possible send, including after a controller crash or lost Boat reply.
          // The guest's reservation excludes new work until Boat stops it or this operation releases it.
          const activity = yield* guestActivity(key, sandboxId, fallback, {
            reserve: idleFenceId,
            minimumIdleMs: (timeout ?? BOAT_DEFAULT_IDLE_TIMEOUT_SECONDS) * 1000,
          });
          if (activity === null) return false;
          if (!activity.reserved) return yield* leaveRunning;
          if (activity.busy) return false;
          if (!uncertainSend) {
            const currentPolicy = (yield* readServer(server.managed_id))?.idle_timeout_seconds;
            if (timeout !== currentPolicy) {
              if ((yield* releaseIdleFence) === null) return false;
              return yield* leaveRunning;
            }
          }
        }
        before = seen.stopId;
        yield* setStage(op.request_id, "stopping", {
          provider_operation_id: SENDING + (before ?? ""),
        });
        // Sent once per pass: a lost reply leaves the operation pending for the next look.
        const outcome = yield* requestStop(key, sandboxId, server, generation, fallback).pipe(
          Effect.result,
        );
        if (outcome._tag === "Failure") {
          const error = outcome.failure;
          // A timeout or retryable error can hide an accepted stop. Do not re-admit work until
          // that stop is known not to be in flight.
          if (idleStop) {
            if (uncertainSend || (error._tag === "BoatApiError" && isTransient(error)))
              return false;
            if ((yield* releaseIdleFence) === null) return false;
            return yield* new OperationRefused({ code: "provider-rejected" });
          }
          return yield* refuseForbidden(Effect.fail(error));
        }
        ourStopId = outcome.success;
        yield* record(ourStopId);
      }
    }
    // Only our own stop being over, or a stop newer than both ours and the one before it, says
    // an outside start overtook it; a stale read still showing the older stop does not.
    const overtaken = (sandbox: BoatSandbox) =>
      startedAfterStop(sandbox, ourStopId) ||
      (sentEarlier &&
        ourStopId !== null &&
        isLiveState(sandbox.state) &&
        sandbox.stopId !== null &&
        sandbox.stopId !== ourStopId &&
        sandbox.stopId !== before);
    if (overtaken(seen)) {
      if (idleStop && (yield* releaseIdleFence) === null) return false;
      return yield* new OperationRefused({ code: "provider-rejected" });
    }
    const archived = yield* pollUntil(
      key,
      server.managed_id,
      sandboxId,
      (s) => s.state === "archived" || overtaken(s),
      { fallback },
    );
    if (Option.isNone(archived)) return false;
    if (archived.value.state !== "archived") {
      if (idleStop && (yield* releaseIdleFence) === null) return false;
      return yield* new OperationRefused({ code: "provider-rejected" });
    }
    yield* setServer(server.managed_id, { lifecycle: "stopped" });
    yield* updateUsage(key, server.managed_id, sandboxId);
    return true;
  });

  const runResume = Effect.fn("BoatService.runResume")(function* (
    key: BoatKey,
    op: OperationRow,
    server: ServerRow,
    recovering: boolean,
  ) {
    const sandboxId = server.sandbox_id;
    if (sandboxId === null) return yield* new OperationFailed({ code: "not-found" });
    const unsent = op.stage === "queued" && op.provider_operation_id === null;
    if (!bootstrap.available && unsent) {
      return yield* new OperationRefused({ code: "bootstrap-unavailable" });
    }
    // A stop queued behind this resume wins rather than waiting on Boat to accept a wake.
    if (unsent && (yield* hasPendingStop(server.managed_id))) {
      return yield* new OperationRefused({ code: "provider-unavailable" });
    }
    yield* setServer(server.managed_id, { lifecycle: "provisioning" });
    // Only an archived machine is woken; one already waking or live is just watched, since a
    // resume whose reply was lost may have been accepted.
    const current = yield* readSandbox(key, sandboxId);
    yield* observe(server.managed_id, current);
    // A stop is waiting and the machine is not up: never wake it again, hand off to the stop.
    if (!isLiveState(current.state) && (yield* hasPendingStop(server.managed_id))) {
      return yield* new OperationRefused({ code: "provider-unavailable" });
    }
    // An older in-flight row with no marker may also have sent a wake. An archive can mean
    // that run already ended, so only a provably unsent request may wake an archived sandbox.
    if (!unsent && current.state === "archived") {
      // One statement, so a stop accepted meanwhile keeps the row Stopping.
      yield* sql`
        UPDATE boat_servers SET lifecycle = CASE WHEN EXISTS (
          SELECT 1 FROM boat_operations
          WHERE managed_id = ${server.managed_id} AND kind = 'stop'
            AND stage NOT IN ('completed', 'failed')
        ) THEN 'stopping' ELSE 'stopped' END
        WHERE managed_id = ${server.managed_id}
      `;
      yield* publish;
      return true;
    }
    // This build cannot verify a guest: never wake one; one already woken is failed below.
    if (!bootstrap.available && current.state === "archived") {
      return yield* new OperationRefused({ code: "bootstrap-unavailable" });
    }
    if (current.state === "archived") {
      if (recovering || server.cleanup_denied !== 0) {
        return yield* new OperationRefused({ code: "provider-rejected" });
      }
      yield* ensureDiskRetention(trackProvider(api.account(key), () => false));
      yield* setStage(op.request_id, "resuming", { provider_operation_id: SENDING });
      // Last look before waking it: a stop accepted since the check above still wins.
      if (yield* hasPendingStop(server.managed_id)) {
        return yield* new OperationRefused({ code: "provider-unavailable" });
      }
      const markUnsent = setStage(op.request_id, "queued", { provider_operation_id: null });
      const sent = yield* trackProvider(
        api.resume(key, sandboxId, server.ttl_seconds, server.boat_environment),
      ).pipe(
        Effect.as("sent" as const),
        Effect.catchIf(isTransient, () => Effect.succeed("unknown" as const)),
        Effect.catchIf(
          (error) => error.category === "conflict",
          () => markUnsent.pipe(Effect.as("refused" as const)),
        ),
        Effect.tapError((error) =>
          error._tag === "BoatApiError" && isRejectedKey(error) ? markUnsent : Effect.void,
        ),
        refuseForbidden,
      );
      if (sent === "sent") {
        yield* setStage(op.request_id, "resuming", { provider_operation_id: ACKNOWLEDGED });
      }
      if (sent === "unknown") {
        if (!(yield* hasPendingStop(server.managed_id))) return false;
        // A stop is waiting: look once. Only a machine already live continues (the stop then
        // runs); anything else, including a failed look, hands off to the stop.
        const after = yield* readSandbox(key, sandboxId).pipe(
          Effect.asSome,
          Effect.catch(() => Effect.succeedNone),
        );
        if (Option.isSome(after)) yield* observe(server.managed_id, after.value);
        if (Option.isNone(after) || !isLiveState(after.value.state)) {
          return yield* new OperationRefused({ code: "provider-unavailable" });
        }
      }
      if (sent === "refused") {
        const after = yield* readSandbox(key, sandboxId);
        yield* observe(server.managed_id, after);
        if (after.state === "archiving") return false;
        // Still archived after a refusal is a definite no: nothing woke, so nothing to stop.
        if (after.state === "archived") {
          return yield* new OperationRefused({ code: "provider-rejected" });
        }
      }
    }
    // A machine that has not come up yet hands off as soon as a stop is waiting.
    const live = yield* pollUntil(key, server.managed_id, sandboxId, (s) => isLiveState(s.state), {
      yieldTo: hasPendingStop(server.managed_id),
    });
    if (Option.isNone(live)) return false;
    if (!isLiveState(live.value.state)) {
      return yield* new OperationRefused({ code: "provider-unavailable" });
    }
    if (yield* hasPendingStop(server.managed_id)) return true;
    // This build cannot verify a guest. Nothing proves this controller woke it (it may have been
    // started from Boat's dashboard), so refuse without a cleanup stop; the row shows it live.
    if (!bootstrap.available) return yield* new OperationRefused({ code: "bootstrap-unavailable" });
    return yield* bootstrapGuest(key, op, server, sandboxId);
  });

  const runDelete = Effect.fn("BoatService.runDelete")(function* (
    key: BoatKey,
    op: OperationRow,
    server: ServerRow,
    generation: number,
    fallback: Option.Option<BoatKey>,
  ) {
    yield* setStage(op.request_id, "deleting");
    yield* setServer(server.managed_id, { lifecycle: "deleting" });
    const target = server.sandbox_id;
    if (target === null) {
      const create = yield* readCreate(server.managed_id);
      if (create?.provider_operation_id !== NO_ALLOCATION) {
        return yield* new OperationFailed({ code: "unresolved-create" });
      }
    } else {
      let operationId = op.provider_operation_id;
      if (operationId === null) {
        // A scoped key can miss a live machine in both GET and list. Without a purge receipt,
        // neither 404 nor inventory under that key releases the controller's cleanup obligation.
        const current = yield* withCleanupFallback(
          trackCleanupAccess(readSandbox(key, target), server, generation, CLEANUP_ACCESS.lookup),
          fallback,
          (previous) => readSandbox(previous, target),
        );
        if (
          current.state !== "archived" &&
          current.state !== "error" &&
          current.state !== "cancelled"
        ) {
          yield* observe(server.managed_id, current);
          if (current.state === "archiving") return false;
          return yield* new OperationFailed({ code: "machine-running" });
        }
        operationId = yield* withCleanupFallback(
          trackCleanupAccess(
            trackProvider(api.delete(key, target)),
            server,
            generation,
            CLEANUP_ACCESS.delete,
          ),
          fallback,
          (previous) => trackProvider(api.delete(previous, target)),
        );
        yield* setStage(op.request_id, "deleting", { provider_operation_id: operationId });
      }
      let completed = false;
      for (let attempt = 0; !completed && attempt < POLL_ATTEMPTS; attempt++) {
        if (attempt > 0) yield* Effect.sleep(POLL_INTERVAL);
        const status = yield* withCleanupFallback(
          trackProvider(retryTransient(api.deletionCompleted(key, operationId, target))),
          fallback,
          (previous) =>
            trackProvider(retryTransient(api.deletionCompleted(previous, operationId, target))),
        ).pipe(
          // Boat documents that accepting a purge irreversibly removes the sandbox from use.
          // Organization keys cannot read purge status, but we already persisted its receipt.
          Effect.catchIf(
            (error) => error.code === "api_key_org_forbidden",
            () => Effect.succeed(true),
          ),
          Effect.asSome,
          Effect.catchIf(
            (error) => error.category === "not-found" || error.code === "decode",
            () => Effect.succeedNone,
          ),
        );
        if (Option.isNone(status)) return false;
        completed = status.value;
      }
      if (!completed) return false;
    }
    return true;
  });

  const completeDelete = Effect.fn("BoatService.completeDelete")(function* (op: OperationRow) {
    const now = yield* nowIso;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`
          UPDATE boat_servers SET observed_power = 'missing', observed_at = ${now}, deleted_at = ${now}
          WHERE managed_id = ${op.managed_id}
        `;
        yield* sql`
          UPDATE boat_operations SET stage = 'completed', updated_at = ${now}
          WHERE request_id = ${op.request_id}
        `;
      }),
    );
    yield* publish;
  });

  const settleFailure = Effect.fn("BoatService.settleFailure")(function* (
    op: OperationRow,
    failure: BoatFailureCode,
  ) {
    yield* Effect.logWarning("Boat operation failed.").pipe(
      Effect.annotateLogs({ "boat.operation": op.kind, "boat.failure": failure }),
    );
    const server = yield* readServer(op.managed_id);
    if (server !== null) {
      yield* setServer(
        op.managed_id,
        op.kind === "resume" && failure === "snapshot-expired"
          ? { lifecycle: "stopped", retention: "expired" }
          : failure === "machine-running"
            ? // Restarted outside T3 after it stopped; show it running so Stop comes first.
              { lifecycle: "running" }
            : { lifecycle: "failed" },
      );
      // Stop billing for a failed create or resume when Boat can keep its disk.
      if ((op.kind === "create" || op.kind === "resume") && server.sandbox_id !== null) {
        const { key, generation, fallback } = yield* readCredentials;
        if (Option.isSome(key))
          yield* cleanupStop(key.value, server.sandbox_id, server, generation, fallback);
      }
    }
    yield* setStage(op.request_id, "failed", { failure });
    return true;
  });

  const settleRefusal = Effect.fn("BoatService.settleRefusal")(function* (
    op: OperationRow,
    failure: OperationRefused["code"],
  ) {
    // No cleanup stop. The row shows what Boat last reported (a create that never allocated is
    // Failed), or Stopping while another accepted stop waits, so nothing acts on a stale state.
    const server = yield* readServer(op.managed_id);
    const lifecycle: BoatLifecycle =
      op.kind === "create" && server?.sandbox_id == null
        ? "failed"
        : server?.observed_power === "running"
          ? "running"
          : "stopped";
    // One statement, so a stop accepted meanwhile keeps the row Stopping.
    yield* sql`
      UPDATE boat_servers SET lifecycle = CASE WHEN EXISTS (
        SELECT 1 FROM boat_operations
        WHERE managed_id = ${op.managed_id} AND kind = 'stop' AND request_id != ${op.request_id}
          AND stage NOT IN ('completed', 'failed')
      ) THEN 'stopping' ELSE ${lifecycle} END
      WHERE managed_id = ${op.managed_id}
    `;
    yield* publish;
    yield* setStage(op.request_id, "failed", { failure });
    return true;
  });

  const runOperation = Effect.fn("BoatService.runOperation")(
    function* (op: OperationRow) {
      const server = yield* readServer(op.managed_id);
      if (server === null) return yield* new OperationFailed({ code: "not-found" });
      const { key, account, generation, recovery, fallback } = yield* readCredentials;
      if (Option.isNone(key) && isUnsentCreate(server, op)) {
        yield* recordCredentialStatus("missing", generation);
        return false;
      }
      // A record is managed only with the account that created it.
      if (Option.isNone(key) || account === null || account.account_id !== server.account_id) {
        return yield* new OperationFailed({ code: "unauthorized" });
      }
      const run =
        op.kind === "create"
          ? runCreate(key.value, op, server, generation)
          : op.kind === "stop"
            ? runStop(key.value, op, server, generation, fallback)
            : op.kind === "resume"
              ? runResume(key.value, op, server, Option.isSome(recovery))
              : runDelete(key.value, op, server, generation, fallback);
      const done = yield* run.pipe(
        Effect.catchIf(
          (error) => error._tag === "BoatApiError" && isRejectedKey(error),
          (error) =>
            Effect.gen(function* () {
              yield* recordCredentialStatus("invalid", generation);
              // Reload the operation and its provider marker before retrying with the new key.
              if (generation !== keyGeneration) return "retry" as const;
              if (
                op.kind === "create" &&
                isUnsentCreate(server, yield* readOperation(op.request_id))
              ) {
                return false;
              }
              return yield* error;
            }),
        ),
      );
      if (done === true) {
        if (op.kind === "delete") yield* completeDelete(op);
        else yield* setStage(op.request_id, "completed");
      }
      return done;
    },
    (effect, op) =>
      effect.pipe(
        Effect.catchTags({
          OperationRefused: (refusal) => settleRefusal(op, refusal.code),
          BoatApiError: (error) =>
            isTransient(error)
              ? // Boat did not answer: keep the operation for the next pass rather than fail it.
                // A resume with a stop waiting hands off instead, so the stop is not held up.
                op.kind === "resume" || op.kind === "create"
                ? Effect.all([hasPendingStop(op.managed_id), readServer(op.managed_id)]).pipe(
                    Effect.flatMap(([stopWaiting, row]) =>
                      // A create hands off only once its machine is known, so the stop can act.
                      stopWaiting && (op.kind === "resume" || row?.sandbox_id != null)
                        ? settleRefusal(op, "provider-unavailable")
                        : Effect.succeed(false),
                    ),
                  )
                : Effect.succeed(false)
              : settleFailure(op, failureCode(error)),
          BoatBootstrapError: (error) => settleFailure(op, failureCode(error)),
          OperationFailed: (error) => settleFailure(op, error.code as BoatFailureCode),
        }),
      ),
  );

  /** Runs one machine's pending operations in order; concurrent calls queue on its lock. */
  const drain = (managedId: string) =>
    lockFor(managedId)
      .withPermits(1)(
        Effect.gen(function* () {
          let attempted = false;
          const evidence = { observed: false, failed: false };
          const record = (observed: boolean) => {
            if (observed) evidence.observed = true;
            else evidence.failed = true;
          };
          for (;;) {
            const op = yield* nextPending(managedId);
            if (op === null) break;
            attempted = true;
            if (
              (yield* runOperation(op).pipe(Effect.provideService(ProviderRead, record))) === false
            ) {
              break;
            }
          }
          return attempted ? evidence.observed && !evidence.failed : null;
        }),
      )
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logError("Boat worker stopped on an unexpected error.").pipe(
            Effect.annotateLogs({ cause }),
            Effect.as(false),
          ),
        ),
      );

  // Starting immediately takes the lock before the command returns, so a later reconcile waits.
  const kick = (managedId: string) =>
    drain(managedId).pipe(Effect.forkIn(scope, { startImmediately: true }), Effect.asVoid);

  /** A repeated request returns its first operation; reusing its ID otherwise conflicts. */
  const existingReceipt = Effect.fn("BoatService.existingReceipt")(function* (
    requestId: BoatRequestId,
    kind: BoatOperationKind,
    payload: string,
  ) {
    const row = yield* readOperation(requestId);
    if (row === null) return Option.none<BoatOperationReceipt>();
    if (row.kind !== kind || row.payload_json !== payload) {
      return yield* fail("conflict", "This request ID was already used for another action.");
    }
    return Option.some({ managedId: BoatManagedId.make(row.managed_id), requestId, kind });
  });

  const insertOperation = (
    requestId: string,
    managedId: string,
    kind: BoatOperationKind,
    payload: string,
    now: string,
  ) => sql`
    INSERT INTO boat_operations (request_id, managed_id, kind, payload_json, stage, created_at, updated_at)
    VALUES (${requestId}, ${managedId}, ${kind}, ${payload}, 'queued', ${now}, ${now})
  `;

  /** BoatErrors reach the caller; any other failure is a persistence error. */
  const accept = Effect.fn("BoatService.accept")(function* <E, R>(
    effect: Effect.Effect<BoatOperationReceipt | BoatError, E, R>,
  ) {
    const outcome = yield* effect.pipe(Effect.result);
    if (outcome._tag === "Failure") {
      if (isBoatError(outcome.failure)) return yield* outcome.failure;
      return yield* persistence(Effect.fail(outcome.failure));
    }
    yield* publish;
    // A rejection returned as a value has state changes to publish.
    if (isBoatError(outcome.success)) return yield* outcome.success;
    yield* kick(outcome.success.managedId);
    return outcome.success;
  });

  const create = Effect.fn("BoatService.create")(function* (input: BoatCreateInput) {
    const payload = createPayload(input);
    return yield* accountLock.withPermits(1)(
      accept(
        Effect.gen(function* () {
          const lookup = existingReceipt(input.requestId, "create", payload);
          const existing = yield* lookup;
          if (Option.isSome(existing)) return existing.value;
          if (!bootstrap.available) {
            return yield* fail(
              "invalid-state",
              `This server cannot set up ${PRODUCT_NAME} on a Boat machine yet, so it does not create one.`,
            );
          }
          const account = yield* readAccount;
          if (account === null || account.status !== "configured") {
            return yield* fail(
              "not-configured",
              "Add a working Boat API key on this server first.",
            );
          }
          const denied = yield* sql`
            SELECT managed_id FROM boat_servers
            WHERE deleted_at IS NULL AND cleanup_denied <> 0 LIMIT 1
          `;
          if (denied.length > 0) {
            return yield* fail(
              "invalid-state",
              "The saved Boat key could not manage an existing machine. Restore its access or replace it before creating another machine.",
            );
          }
          const { key, recovery } = yield* readCredentials;
          if (Option.isSome(recovery) && (yield* readServers).length > 0) {
            return yield* fail(
              "invalid-state",
              "Clean up this server's Boat machines before creating another one with a recovery key.",
            );
          }
          if (Option.isNone(key)) {
            yield* sql`UPDATE boat_account SET status = 'missing' WHERE id = 1`;
            return new BoatError({
              code: "not-configured",
              message:
                "The saved Boat API key is missing. Enter it again in Settings → Environments → Boat machines.",
            });
          }
          const accountResult = yield* api.account(key.value).pipe(Effect.result);
          if (accountResult._tag === "Failure") {
            if (
              isRejectedKey(accountResult.failure) ||
              accountResult.failure.category === "forbidden"
            ) {
              yield* sql`UPDATE boat_account SET status = 'invalid' WHERE id = 1`;
              return new BoatError({
                code: "unauthorized",
                message:
                  "The saved Boat API key is invalid. Replace it in Settings → Environments → Boat machines.",
              });
            }
            return yield* fail("provider-unavailable", "Could not reach Boat.");
          }
          if (accountResult.success.zeroDataRetention !== false) {
            return yield* fail(
              "invalid-state",
              "Boat did not confirm that this account keeps stopped disks, so a stopped machine might not resume.",
            );
          }
          if (Option.isSome(recovery)) {
            yield* storeCredentials(Redacted.value(recovery.value), Effect.void);
          }
          return yield* sql.withTransaction(
            Effect.gen(function* () {
              // A lifecycle command could have claimed this request ID during the account read.
              const existing = yield* lookup;
              if (Option.isSome(existing)) return existing.value;
              const managedId = BoatManagedId.make(`boat_${input.requestId}`);
              const now = yield* nowIso;
              yield* sql`
                INSERT INTO boat_servers (managed_id, account_id, display_name, size, ttl_seconds, idle_timeout_seconds, lifecycle, retention, created_at, boat_environment)
                VALUES (${managedId}, ${account.account_id}, ${input.displayName}, ${input.size}, ${input.ttlSeconds}, ${idleTimeoutForCreate(input)}, 'provisioning', 'unknown', ${now}, ${account.boat_environment})
              `;
              yield* insertOperation(input.requestId, managedId, "create", payload, now);
              return { managedId, requestId: input.requestId, kind: "create" as const };
            }),
          );
        }),
      ),
    );
  });

  const LIFECYCLE_ON_ACCEPT = {
    stop: "stopping",
    resume: "provisioning",
    delete: "deleting",
  } as const satisfies Record<Exclude<BoatOperationKind, "create">, BoatLifecycle>;

  const lifecycleCommand = (kind: Exclude<BoatOperationKind, "create">) =>
    Effect.fn(`BoatService.${kind}`)(function* (input: BoatLifecycleInput) {
      return yield* accept(
        Effect.gen(function* () {
          const existing = yield* existingReceipt(input.requestId, kind, input.managedId);
          if (Option.isSome(existing)) return existing.value;
          const server = yield* readServer(input.managedId);
          if (server === null) {
            return yield* fail("not-found", "This Boat machine no longer exists.");
          }
          const allowed = boatAllowedActions({
            lifecycle: server.lifecycle,
            sandboxId: server.sandbox_id,
            retention: server.retention,
            operation: null,
          });
          if (!allowed.has(kind) || (kind === "resume" && !bootstrap.available)) {
            return yield* fail("invalid-state", `This Boat machine cannot ${kind} right now.`);
          }
          const now = yield* nowIso;
          yield* insertOperation(input.requestId, input.managedId, kind, input.managedId, now);
          yield* sql`
            UPDATE boat_servers SET lifecycle = ${LIFECYCLE_ON_ACCEPT[kind]}
            WHERE managed_id = ${input.managedId}
          `;
          return { managedId: input.managedId, requestId: input.requestId, kind };
        }).pipe(sql.withTransaction),
      );
    });

  const resume = lifecycleCommand("resume");
  const wake = Effect.fn("BoatService.wake")(function* (input: BoatLifecycleInput) {
    yield* resume(input).pipe(
      Effect.catchIf(
        (error) => error.code === "invalid-state",
        (error) =>
          persistence(readServer(input.managedId)).pipe(
            Effect.flatMap((row) =>
              row?.lifecycle === "running" || row?.lifecycle === "provisioning"
                ? Effect.void
                : Effect.fail(error),
            ),
          ),
      ),
    );
  });

  const setIdleTimeout = Effect.fn("BoatService.setIdleTimeout")(function* (
    input: BoatSetIdleTimeoutInput,
  ) {
    const changed = yield* persistence(sql`
      UPDATE boat_servers SET idle_timeout_seconds = ${input.idleTimeoutSeconds}
      WHERE managed_id = ${input.managedId} AND deleted_at IS NULL
      RETURNING managed_id
    `);
    if (changed.length === 0)
      return yield* fail("not-found", "This Boat machine no longer exists.");
    yield* publish;
  });

  const refreshActivity = Effect.fn("BoatService.refreshActivity")(function* (
    key: BoatKey,
    fallback: Option.Option<BoatKey>,
    server: ServerRow,
    sandboxId: string,
    notify: Effect.Effect<void>,
  ) {
    const activity = yield* guestActivity(key, sandboxId, fallback);
    if (activity === null) return;
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const observedActivityAt = Math.max(0, now - activity.idleForMs);
    const previous = server.last_activity_at === null ? NaN : Date.parse(server.last_activity_at);
    if (!Number.isFinite(previous) || Math.abs(observedActivityAt - previous) >= 5000) {
      yield* setServer(
        server.managed_id,
        { last_activity_at: DateTime.formatIso(DateTime.makeUnsafe(observedActivityAt)) },
        notify,
      );
    }
    const timeout = server.idle_timeout_seconds;
    if (timeout === null || activity.busy || activity.idleForMs < timeout * 1000) return;
    const queued = yield* sql.withTransaction(
      Effect.gen(function* () {
        const current = yield* readServer(server.managed_id);
        if (
          current?.lifecycle !== "running" ||
          current.idle_timeout_seconds !== timeout ||
          (yield* nextPending(server.managed_id)) !== null
        ) {
          return false;
        }
        yield* insertOperation(
          BoatRequestId.make(yield* random.uuidV4()),
          server.managed_id,
          "stop",
          IDLE_STOP_PAYLOAD,
          yield* nowIso,
        );
        yield* sql`
          UPDATE boat_servers SET lifecycle = 'stopping' WHERE managed_id = ${server.managed_id}
        `;
        return true;
      }),
    );
    if (queued) {
      yield* notify;
      yield* kick(server.managed_id);
    }
  });

  const setApiKey = Effect.fn("BoatService.setApiKey")(function* (input: BoatSetApiKeyInput) {
    return yield* accountLock.withPermits(1)(replaceApiKey(input));
  });

  const replaceApiKey = Effect.fn("BoatService.replaceApiKey")(function* (
    input: BoatSetApiKeyInput,
  ) {
    const servers = yield* persistence(readServers);
    if (input.apiKey === null) {
      if (servers.length > 0) {
        return yield* fail(
          "invalid-state",
          "Delete this server's Boat machines before removing the key that manages them.",
        );
      }
      yield* storeCredentials(null, sql`DELETE FROM boat_account WHERE id = 1`);
      yield* publish;
      return { status: "missing" as const };
    }
    const credentials = yield* persistence(readCredentials);
    const replacing =
      Option.isNone(credentials.key) || Redacted.value(credentials.key.value) !== input.apiKey;
    if (
      servers.length > 0 &&
      replacing &&
      Option.isNone(credentials.recovery) &&
      servers.every((server) => server.cleanup_denied === 0)
    ) {
      const previous = yield* checkCredential(credentials.key).pipe(
        Effect.mapError(providerUnavailable),
      );
      yield* persistence(recordCredentialStatus(previous.status, credentials.generation));
      if (previous.status === "configured") {
        return yield* fail(
          "conflict",
          "Delete this server's Boat machines before replacing the key that manages them.",
        );
      }
    }
    const key = Redacted.make(input.apiKey);
    const account = yield* checkCredential(Option.some(key)).pipe(
      Effect.catchIf(
        (error) => error.category === "forbidden",
        () => Effect.succeed({ status: "invalid" as const }),
      ),
      Effect.mapError(providerUnavailable),
    );
    if (account.status !== "configured") return { status: "invalid" as const };
    const next = account.account;
    const previousAccountId = servers[0]?.account_id;
    const rebind = previousAccountId !== undefined && previousAccountId !== next.accountId;
    const previousIsLogin = previousAccountId?.startsWith(BOAT_LOGIN_ACCOUNT_ID_PREFIX) === true;
    if (
      servers.some((server) => server.account_id !== previousAccountId) ||
      (rebind &&
        ((!previousIsLogin && !next.accountId.startsWith(BOAT_LOGIN_ACCOUNT_ID_PREFIX)) ||
          !servers.some((server) => server.sandbox_id !== null)))
    ) {
      return yield* fail(
        "conflict",
        "This key belongs to a different Boat account than the machines this server manages.",
      );
    }
    const accountId = rebind && !previousIsLogin ? previousAccountId : next.accountId;
    const recovered = new Map<string, string>();
    if (replacing || rebind) {
      for (const server of servers) {
        if (server.sandbox_id === null) {
          const create = yield* persistence(readCreate(server.managed_id));
          if (hasNoAllocation(server, create)) continue;
        }
        // Boat lists sandboxes in the candidate key's pinned wallet. A shared machine is
        // insufficient evidence of ownership.
        const match = yield* findAllocation(key, server.managed_id).pipe(
          Effect.catchIf(isHiddenMachine, () => Effect.succeed(null)),
          Effect.mapError(providerUnavailable),
        );
        if (
          match === null ||
          (match.access !== undefined && match.access !== "owner") ||
          (server.sandbox_id !== null && match.id !== server.sandbox_id)
        ) {
          return yield* fail(
            "conflict",
            "The replacement key must see every managed machine in the same Boat wallet.",
          );
        }
        const sandbox = yield* api.get(key, match.id).pipe(
          Effect.catchIf(isHiddenMachine, () => Effect.succeed(null)),
          Effect.mapError(providerUnavailable),
        );
        if (sandbox?.id !== match.id) {
          return yield* fail(
            "conflict",
            "The replacement key must be able to read every managed machine.",
          );
        }
        // A changed login must be tied to the original provider resources.
        if (
          rebind &&
          ((sandbox.access !== undefined && sandbox.access !== "owner") ||
            (match.access !== "owner" && sandbox.access !== "owner"))
        ) {
          return yield* fail(
            "conflict",
            "The replacement key must prove it owns every managed machine.",
          );
        }
        if (server.sandbox_id === null) recovered.set(server.managed_id, match.id);
      }
    }
    const environment =
      input.environment === undefined
        ? (credentials.account?.boat_environment ?? null)
        : input.environment;
    // Boat does not expose a scoped key's lifecycle permissions. Keep the original key
    // available for cleanup and let actual lifecycle calls verify the recovery key's access.
    const stage = servers.length > 0 && (replacing || Option.isSome(credentials.recovery));
    // 0 only when Boat says it keeps stopped disks; an unreported policy blocks create like 1.
    yield* storeCredentials(
      input.apiKey,
      Effect.gen(function* () {
        if (rebind && previousAccountId !== accountId)
          yield* sql`UPDATE boat_servers SET account_id = ${accountId}
            WHERE deleted_at IS NULL AND account_id = ${previousAccountId}`;
        for (const [managedId, sandboxId] of recovered) {
          yield* sql`UPDATE boat_servers SET sandbox_id = ${sandboxId}
            WHERE managed_id = ${managedId} AND sandbox_id IS NULL AND deleted_at IS NULL`;
        }
        yield* sql`
      INSERT INTO boat_account (id, account_id, label, status, zero_data_retention, boat_environment)
      VALUES (1, ${accountId}, ${next.label}, 'configured', ${
        next.zeroDataRetention === false ? 0 : 1
      }, ${environment})
      ON CONFLICT (id) DO UPDATE SET account_id = excluded.account_id, label = excluded.label,
        status = excluded.status, zero_data_retention = excluded.zero_data_retention,
        boat_environment = excluded.boat_environment
        `;
      }).pipe(sql.withTransaction),
      stage,
    );
    yield* publish;
    return { status: "configured" as const };
  });

  const forget = Effect.fn("BoatService.forget")(function* (input: BoatForgetInput) {
    yield* lockFor(input.managedId).withPermits(1)(
      accountLock.withPermits(1)(
        Effect.gen(function* () {
          const server = yield* persistence(readServer(input.managedId));
          if (server === null) return;
          const { key, fallback } = yield* persistence(readCredentials);
          const noAllocation =
            server.sandbox_id === null &&
            hasNoAllocation(server, yield* persistence(readCreate(server.managed_id)));
          if (Option.isSome(key) && !noAllocation) {
            const sandboxId = server.sandbox_id;
            const visible = (credential: BoatKey) =>
              (sandboxId === null
                ? api
                    .list(credential, allocationLabels(server.managed_id))
                    .pipe(Effect.map((matches) => matches.length > 0))
                : api.get(credential, sandboxId).pipe(Effect.as(true))
              ).pipe(
                Effect.catchIf(
                  (error) => isRejectedKey(error) || isHiddenMachine(error),
                  () => Effect.succeed(false),
                ),
              );
            const reported = yield* withCleanupFallback(
              visible(key.value),
              fallback,
              visible,
              (found) => !found,
            ).pipe(Effect.mapError(providerUnavailable));
            if (reported)
              return yield* fail(
                "invalid-state",
                "Boat still reports this machine. Delete it before forgetting its record.",
              );
          }
          const now = yield* nowIso;
          yield* persistence(
            sql.withTransaction(
              Effect.gen(function* () {
                yield* sql`UPDATE boat_servers SET deleted_at = ${now} WHERE managed_id = ${server.managed_id}`;
                yield* sql`UPDATE boat_operations SET stage = 'failed', failure = 'not-found', updated_at = ${now}
          WHERE managed_id = ${server.managed_id} AND stage NOT IN ('completed', 'failed')`;
              }),
            ),
          );
          yield* publish;
        }),
      ),
    );
  });

  const pair = Effect.fn("BoatService.pair")(function* (input: BoatPairInput) {
    const server = yield* persistence(readServer(input.managedId));
    if (server === null) return yield* fail("not-found", "This Boat machine is not managed here.");
    if (
      server.lifecycle !== "running" ||
      server.sandbox_id === null ||
      server.guest_environment_id === null ||
      server.origin === null
    ) {
      return yield* fail("invalid-state", "Connect once the Boat machine is running.");
    }
    const { key } = yield* persistence(readCredentials);
    if (Option.isNone(key)) return yield* fail("not-configured", "Add a Boat API key first.");
    const credential = yield* bootstrap.pair({ key: key.value, sandboxId: server.sandbox_id }).pipe(
      Effect.mapError((error) =>
        error._tag === "BoatApiError" && isTransient(error)
          ? providerUnavailable()
          : new BoatError({
              code: "pairing-failed",
              message: "The Boat machine could not issue a pairing code. Try Connect again.",
            }),
      ),
      Effect.tapError(() =>
        Effect.logWarning("Boat pairing failed.").pipe(
          Effect.annotateLogs({ managedId: server.managed_id }),
        ),
      ),
    );
    return {
      environmentId: server.guest_environment_id as EnvironmentId,
      origin: server.origin,
      credential: credential.credential,
      expiresAt: credential.expiresAt,
    };
  });

  /** Refreshes one settled machine: an external archive, restart, or deletion shows up here. */
  const refresh = Effect.fn("BoatService.refresh")(
    function* (
      key: BoatKey,
      generation: number,
      fallback: Option.Option<BoatKey>,
      managedId: string,
      notify: typeof publish,
    ) {
      // Read under the machine's lock; the list read before it may be stale.
      const server = yield* readServer(managedId);
      if (server === null || (yield* nextPending(managedId)) !== null) return null;
      if (server.sandbox_id === null) {
        const create = yield* readCreate(managedId);
        if (create?.stage !== "failed" || create.provider_operation_id === NO_ALLOCATION)
          return null;
        // Empty scoped inventory leaves ownership intact. A later exact match can be recovered.
        const recovered = yield* withCleanupFallback(
          trackCleanupAccess(
            findAllocation(key, managedId),
            server,
            generation,
            CLEANUP_ACCESS.lookup,
            (match) => match !== null,
          ),
          fallback,
          (previous) => findAllocation(previous, managedId),
          (match) => match === null,
        );
        if (recovered === null) return null;
        yield* setServer(managedId, { sandbox_id: recovered.id }, notify);
        yield* observe(managedId, recovered, notify);
        if (isLiveState(recovered.state))
          yield* cleanupStop(key, recovered.id, server, generation, fallback);
        return true;
      }
      const sandboxId = server.sandbox_id;
      const sandbox = yield* withCleanupFallback(
        trackCleanupAccess(api.get(key, sandboxId), server, generation, CLEANUP_ACCESS.lookup),
        fallback,
        (previous) => api.get(previous, sandboxId),
      ).pipe(
        Effect.asSome,
        Effect.catchIf(
          (error) =>
            error._tag === "BoatApiError" && isHiddenMachine(error) && !isRejectedKey(error),
          () => Effect.succeedNone,
        ),
      );
      if (Option.isNone(sandbox)) {
        if (server.observed_power !== "missing") {
          yield* setServer(
            managedId,
            { observed_power: "missing", observed_at: yield* nowIso },
            notify,
          );
        }
        return null;
      }
      const seen = sandbox.value;
      yield* observe(server.managed_id, seen, notify);
      if (server.lifecycle === "running" && seen.state === "archived") {
        yield* setServer(server.managed_id, { lifecycle: "stopped" }, notify);
      } else if (server.lifecycle === "failed" && isLiveState(seen.state)) {
        const latest = yield* latestOperation(managedId);
        if (
          latest?.stage === "failed" &&
          (latest.kind === "create" ||
            latest.kind === "resume" ||
            (latest.kind === "delete" && latest.failure === "unresolved-create"))
        ) {
          yield* cleanupStop(key, sandboxId, server, generation, fallback);
        }
      } else if (server.lifecycle === "stopped" && isLiveState(seen.state)) {
        // Restarted outside T3; show it with its new deadline rather than hiding it.
        if (!(yield* clearPriorIdleFence(key, server, sandboxId, fallback))) return false;
        yield* setServer(server.managed_id, { lifecycle: "running" }, notify);
      }
      if (server.lifecycle === "running" && isLiveState(seen.state)) {
        yield* refreshActivity(key, fallback, server, sandboxId, notify);
      }
      if (server.lifecycle === "running" || isLiveState(seen.state)) {
        return yield* updateUsage(key, server.managed_id, server.sandbox_id, notify);
      }
      return true;
    },
    (effect) => effect.pipe(Effect.orElseSucceed(() => false)),
  );

  const reconcile = Effect.gen(function* () {
    const pass = ++reconcilePass;
    const servers = yield* readServers;
    const { key, generation, fallback } = yield* readCredentials;
    let changed = false;
    const notify = Effect.sync(() => {
      changed = true;
    });
    const setProviderStale = (stale: boolean) => {
      if (pass === reconcilePass && generation === keyGeneration && stale !== providerStale) {
        providerStale = stale;
        changed = true;
      }
    };
    const publishChanges = Effect.suspend(() => {
      if (!changed) return Effect.void;
      changed = false;
      return publish;
    });
    const checked = yield* checkCredential(key).pipe(Effect.option);
    if (Option.isSome(checked)) {
      yield* recordCredentialStatus(checked.value.status, generation, notify);
      if (checked.value.status !== "configured" && Option.isNone(fallback)) {
        setProviderStale(true);
        yield* publishChanges;
        return;
      }
    }
    if (generation !== keyGeneration || Option.isNone(key)) {
      yield* publishChanges;
      return;
    }
    const accountReadFailed = !Option.exists(checked, (result) => result.status === "configured");
    if (accountReadFailed) setProviderStale(true);
    const credential = key.value;
    const pending: string[] = [];
    const settled: string[] = [];
    for (const { managed_id } of servers) {
      ((yield* nextPending(managed_id)) === null ? settled : pending).push(managed_id);
    }
    const [drained, refreshed] = yield* Effect.all(
      [
        Effect.forEach(pending, drain, { concurrency: 4 }),
        Effect.forEach(
          settled,
          (id) => lockFor(id).withPermits(1)(refresh(credential, generation, fallback, id, notify)),
          {
            concurrency: 4,
          },
        ).pipe(
          Effect.tap((reads) =>
            Effect.sync(() => {
              if (reads.includes(false)) setProviderStale(true);
            }),
          ),
          Effect.ensuring(publishChanges),
        ),
      ],
      { concurrency: 2 },
    );
    if (accountReadFailed || drained.includes(false) || refreshed.includes(false)) {
      setProviderStale(true);
    } else if (drained.includes(true) || refreshed.includes(true)) {
      setProviderStale(false);
    }
    yield* publishChanges;
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Boat reconcile failed.").pipe(Effect.annotateLogs({ cause })),
    ),
  );

  return BoatService.of({
    snapshots: SubscriptionRef.changes(snapshotRef),
    create,
    stop: lifecycleCommand("stop"),
    resume,
    wake,
    setIdleTimeout,
    delete: lifecycleCommand("delete"),
    forget,
    pair,
    setApiKey,
    reconcile,
  });
});

const layer = Layer.effect(
  BoatService,
  Effect.gen(function* () {
    const service = yield* make;
    // Startup recovery, then a jittered pass about once a minute.
    yield* service.reconcile.pipe(
      Effect.repeat(Schedule.spaced("60 seconds").pipe(Schedule.jittered)),
      Effect.forkScoped,
    );
    return service;
  }),
);

// Source builds may swap Boat for an in-memory fake (key `boat_fake_valid_key`) so the clients can
// be exercised without a wallet. Release builds always talk to Boat.
const layerProvider = Layer.unwrap(
  Effect.gen(function* () {
    const fake =
      telemetryChannel === "dev" &&
      (yield* Config.Boolean("T3CODE_DEV_BOAT_FAKE").pipe(
        Config.withDefault(false),
        Effect.orElseSucceed(() => false),
      ));
    if (fake)
      return makeFakeBoat({ latency: Effect.sleep("1500 millis"), trackActivity: true }).layer;
    return BOAT_GUEST_RELEASE === null
      ? Layer.merge(BoatHttpApi.layer, BoatHttpApi.layerBootstrapUnavailable)
      : BoatGuest.layer(BOAT_GUEST_RELEASE).pipe(Layer.provideMerge(BoatHttpApi.layer));
  }),
);

export const layerLive = layer.pipe(Layer.provide(layerProvider));
