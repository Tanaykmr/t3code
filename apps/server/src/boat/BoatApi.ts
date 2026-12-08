// The environment-provider driver for Boat. Callers pass a resolved key and an immutable resource
// or operation ID; lifecycle policy stays in BoatService.
import type { BoatMachineSize, BoatRequestId, EnvironmentId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

export const BoatApiErrorCategory = Schema.Literals([
  "unauthorized",
  "forbidden",
  "not-found",
  /** Idempotency key still in flight, a stop in progress, or a state conflict. */
  "conflict",
  "rate-limited",
  "quota-exceeded",
  "snapshot-expired",
  "unavailable",
  "rejected",
]);
export type BoatApiErrorCategory = typeof BoatApiErrorCategory.Type;

/** Carries a safe category and Boat's error code only, never a body or header. */
export class BoatApiError extends Schema.TaggedError<BoatApiError>()("BoatApiError", {
  category: BoatApiErrorCategory,
  code: Schema.optional(Schema.String),
}) {}

export const BoatSandboxState = Schema.Literals([
  "init",
  "provisioning",
  "provisioned",
  "cloning",
  "ready",
  "idle",
  "running",
  "archiving",
  "archived",
  "error",
  "cancelled",
]);
export type BoatSandboxState = typeof BoatSandboxState.Type;

export interface BoatSandbox {
  readonly id: string;
  readonly access?: "owner" | "use" | "view";
  readonly state: BoatSandboxState;
  readonly labels: Readonly<Record<string, string>>;
  readonly archiveAfter: string | null;
  readonly stoppedAt: string | null;
  readonly dataExpiredAt: string | null;
  /** Null when Boat's reply left it out, which says nothing about the disk. */
  readonly snapshotAvailable: boolean | null;
  /** Boat's latest stop for this sandbox; "failing" retries archival, "superseded" lost to a start. */
  readonly stopId: string | null;
  readonly stopStatus: "pending" | "failing" | "completed" | "superseded" | null;
}

export const BOAT_LOGIN_ACCOUNT_ID_PREFIX = "login:";

export interface BoatAccount {
  readonly accountId: string;
  readonly label: string;
  /** Null when Boat does not report the policy. */
  readonly zeroDataRetention: boolean | null;
}

export interface BoatUsage {
  readonly seconds: number;
  readonly dollars: number;
  readonly since: string;
  readonly until: string;
}

export interface BoatCreateRequest {
  /** The durable create request ID, sent as Boat's `Idempotency-Key`. */
  readonly idempotencyKey: string;
  readonly name: string;
  readonly size: BoatMachineSize;
  readonly ttlSeconds: number;
  readonly labels: Readonly<Record<string, string>>;
  /** Boat environment to create in; a scoped key may allow only its own. Null sends none. */
  readonly environment: string | null;
}

export type BoatKey = Redacted.Redacted<string>;

/** A fixed command; Boat keeps `command` and its output, never `stdin` or `env`. */
export interface BoatCommand {
  readonly command: string;
  readonly user: string;
  readonly timeoutSeconds: number;
  readonly stdin?: string;
  readonly env?: Readonly<Record<string, string>>;
}

export interface BoatCommandResult {
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  /** Parsed by the caller only; never logged. */
  readonly stdout: string;
}

export class BoatApi extends Context.Service<
  BoatApi,
  {
    readonly account: (key: BoatKey) => Effect.Effect<BoatAccount, BoatApiError>;
    readonly create: (
      key: BoatKey,
      request: BoatCreateRequest,
    ) => Effect.Effect<BoatSandbox, BoatApiError>;
    readonly get: (key: BoatKey, sandboxId: string) => Effect.Effect<BoatSandbox, BoatApiError>;
    /** Every page, filtered by all of `labels`. */
    readonly list: (
      key: BoatKey,
      labels: Readonly<Record<string, string>>,
    ) => Effect.Effect<ReadonlyArray<BoatSandbox>, BoatApiError>;
    /** Graceful stop; Boat coalesces repeats. Returns Boat's stop operation ID when it gives one. */
    readonly stop: (key: BoatKey, sandboxId: string) => Effect.Effect<string | null, BoatApiError>;
    readonly resume: (
      key: BoatKey,
      sandboxId: string,
      ttlSeconds: number,
      environment: string | null,
    ) => Effect.Effect<void, BoatApiError>;
    /** Returns the deletion operation ID to poll. */
    readonly delete: (key: BoatKey, sandboxId: string) => Effect.Effect<string, BoatApiError>;
    readonly deletionCompleted: (
      key: BoatKey,
      operationId: string,
      sandboxId: string,
    ) => Effect.Effect<boolean, BoatApiError>;
    readonly usage: (key: BoatKey, sandboxId: string) => Effect.Effect<BoatUsage, BoatApiError>;
    /** Never retried: a lost reply may mean the command ran. */
    readonly exec: (
      key: BoatKey,
      sandboxId: string,
      command: BoatCommand,
    ) => Effect.Effect<BoatCommandResult, BoatApiError>;
    /** Publishes a localhost-only port without a token and returns Boat's URL for it. */
    readonly host: (
      key: BoatKey,
      sandboxId: string,
      port: number,
    ) => Effect.Effect<string, BoatApiError>;
  }
>()("t3/boat/BoatApi") {}

export class BoatBootstrapError extends Schema.TaggedError<BoatBootstrapError>()(
  "BoatBootstrapError",
  {
    reason: Schema.Literals(["unavailable", "identity-mismatch", "failed"]),
    /** A fixed step code from the guest or controller, such as `checksum`; never command output. */
    step: Schema.optional(Schema.String),
  },
) {}

export interface BoatPairingCredential {
  readonly credential: string;
  readonly expiresAt: string;
}

export interface BoatGuest {
  readonly environmentId: EnvironmentId;
  readonly origin: string;
}

export const BoatGuestActivity = Schema.Struct({
  idleForMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  busy: Schema.Boolean,
  reserved: Schema.Boolean,
});
export type BoatGuestActivity = typeof BoatGuestActivity.Type;

export type BoatGuestIdleFence =
  | { readonly reserve: BoatRequestId; readonly minimumIdleMs: number }
  | { readonly release: BoatRequestId };

/**
 * Installs or verifies T3 on an owned sandbox through fixed operations and returns the guest's
 * own identity. With `expected`, a guest that answers with another ID is a mismatch.
 */
export class BoatGuestBootstrap extends Context.Service<
  BoatGuestBootstrap,
  {
    /** False until guest installation is proven on a live Boat; Create and Resume wait for it. */
    readonly available: boolean;
    readonly ensure: (input: {
      readonly key: BoatKey;
      readonly sandboxId: string;
      readonly expected: EnvironmentId | null;
    }) => Effect.Effect<BoatGuest, BoatBootstrapError | BoatApiError>;
    /** Mints a short-lived one-time credential on the guest, sealed until it reaches the controller. */
    readonly pair: (input: {
      readonly key: BoatKey;
      readonly sandboxId: string;
    }) => Effect.Effect<BoatPairingCredential, BoatBootstrapError | BoatApiError>;
    readonly activity: (
      key: BoatKey,
      sandboxId: string,
      fence?: BoatGuestIdleFence,
    ) => Effect.Effect<BoatGuestActivity | null>;
  }
>()("t3/boat/BoatApi/BoatGuestBootstrap") {}

export const isLiveState = (state: BoatSandboxState) =>
  state === "ready" || state === "idle" || state === "running";
