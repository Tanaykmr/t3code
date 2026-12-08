// @effect-diagnostics globalTimers:off -- The client wake coordinator owns its Promise timeout.
import * as Schema from "effect/Schema";
import {
  BOAT_DEFAULT_IDLE_TIMEOUT_SECONDS,
  boatAllowedActions,
  BoatCreateInput,
  type BoatOperationReceipt,
  type BoatOperationKind,
  type BoatServer,
  type BoatSnapshot,
  EnvironmentId,
} from "@t3tools/contracts";

export { BOAT_DEFAULT_IDLE_TIMEOUT_SECONDS, BOAT_IDLE_CHOICES_SECONDS } from "@t3tools/contracts";

export function boatIdleTimeoutSeconds(server: BoatServer) {
  return server.idleTimeoutSeconds === undefined
    ? BOAT_DEFAULT_IDLE_TIMEOUT_SECONDS
    : server.idleTimeoutSeconds;
}

export class BoatWakeError extends Schema.TaggedError<BoatWakeError>()("BoatWakeError", {
  reason: Schema.Literals(["unavailable", "timeout"]),
}) {
  override get message() {
    return this.reason;
  }
}

interface BoatWakeTarget {
  readonly key: string;
  readonly afterFence?: boolean;
  readonly read: () => {
    readonly lifecycle: BoatServer["lifecycle"];
    readonly operation?: BoatServer["operation"];
    readonly connected: boolean;
  } | null;
  readonly subscribe: (onChange: () => void) => () => void;
  readonly wake: () => Promise<unknown>;
}

export function createBoatWakeCoordinator(timeoutMs = 120_000) {
  const listeners = new Set<() => void>();
  const pending = new Map<string, Promise<void>>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    isPending: (key: string) => pending.has(key),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    ensure(target: BoatWakeTarget): Promise<void> {
      const current = pending.get(target.key);
      if (current !== undefined) return current;
      const initial = target.read();
      if (!target.afterFence && initial?.lifecycle === "running" && initial.connected)
        return Promise.resolve();

      const promise = Promise.withResolvers<void>();
      let settled = false;
      let wakeRequested = false;
      let requestInFlight = false;
      let previousOperationId = initial?.operation?.requestId;
      let waitingForFence = Boolean(target.afterFence && initial?.lifecycle === "running");
      let unsubscribe = () => {};
      const settle = (error?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        unsubscribe();
        pending.delete(target.key);
        if (error === undefined) promise.resolve();
        else promise.reject(error);
        notify();
      };
      const timeout = setTimeout(() => settle(new BoatWakeError({ reason: "timeout" })), timeoutMs);
      const check = () => {
        if (settled) return;
        const state = target.read();
        if (state === null) return;
        if (waitingForFence) {
          const operation = state.operation;
          if (
            state.lifecycle === "running" &&
            !(
              operation?.kind === "stop" &&
              (operation.stage === "completed" || operation.stage === "failed") &&
              (operation.requestId !== initial?.operation?.requestId ||
                operation.stage !== initial?.operation?.stage)
            )
          )
            return;
          waitingForFence = false;
        }
        if (state.lifecycle === "running" && state.connected) return settle();
        if (state.lifecycle === "failed" || state.lifecycle === "deleting")
          return settle(new BoatWakeError({ reason: "unavailable" }));
        if (state.lifecycle === "stopping" && !requestInFlight) wakeRequested = false;
        if (state.lifecycle !== "stopped") return;
        if (
          wakeRequested &&
          state.operation?.kind === "resume" &&
          state.operation.stage === "failed" &&
          state.operation.requestId !== previousOperationId
        )
          return settle(new BoatWakeError({ reason: "unavailable" }));
        if (wakeRequested || requestInFlight) return;
        wakeRequested = requestInFlight = true;
        previousOperationId = state.operation?.requestId;
        void Promise.resolve()
          .then(target.wake)
          .then(
            () => {
              requestInFlight = false;
              check();
            },
            (error: unknown) => {
              requestInFlight = false;
              const lifecycle = target.read()?.lifecycle;
              if (
                lifecycle === "stopping" ||
                lifecycle === "provisioning" ||
                lifecycle === "running"
              ) {
                check();
              } else {
                settle(error);
              }
            },
          );
      };
      pending.set(target.key, promise.promise);
      unsubscribe = target.subscribe(check);
      if (settled) unsubscribe();
      else {
        notify();
        check();
      }
      return promise.promise;
    },
  };
}

export type BoatAction = Exclude<BoatOperationKind, "create"> | "forget";

/** Only a small accent; rows stay neutral otherwise. */
export type BoatTone = "neutral" | "progress" | "success" | "warning" | "danger";

export interface BoatRow {
  /** Controller and managed ID: unique across controllers, stable before the guest exists. */
  readonly key: string;
  readonly controllerEnvironmentId: EnvironmentId;
  readonly server: BoatServer;
  readonly tone: BoatTone;
  readonly actions: ReadonlySet<BoatAction>;
  /** The row displays last known provider state. */
  readonly stale: boolean;
  readonly staleReason: "controller-offline" | "provider" | null;
  /** This device already has a saved connection to the guest. */
  readonly paired: boolean;
  /** The guest is up and this device may ask its controller for a pairing credential. */
  readonly connectable: boolean;
  readonly cost: BoatCost | null;
}

export interface BoatCost {
  readonly usd: number;
  /** "usage" is Boat's reported list-price cost; "estimate" includes wall time at the list rate. */
  readonly source: "usage" | "estimate";
  /** When Boat reported the usage; null for an estimate. */
  readonly asOf: string | null;
}

export interface BoatControllerSnapshot {
  readonly environmentId: EnvironmentId;
  readonly snapshot: BoatSnapshot;
  readonly connected: boolean;
  readonly subscriptionStale?: boolean;
}

const TONES: Record<BoatServer["lifecycle"], BoatTone> = {
  provisioning: "progress",
  running: "success",
  stopping: "progress",
  stopped: "neutral",
  failed: "danger",
  deleting: "progress",
};

export function boatCost(
  server: BoatServer,
  rates: BoatSnapshot["rates"],
  nowMs: number,
  stale = false,
): BoatCost | null {
  const rate = rates.find((entry) => entry.size === server.size);
  const powered =
    server.observedPower === "running" ||
    server.observedPower === "stopping" ||
    (server.observedPower === null && server.lifecycle === "running");
  const lastStartedAt = server.lastStartedAt === null ? null : Date.parse(server.lastStartedAt);
  const lastStoppedAt = server.lastStoppedAt === null ? null : Date.parse(server.lastStoppedAt);
  const startedAt =
    powered &&
    (lastStartedAt === null || (lastStoppedAt !== null && lastStartedAt <= lastStoppedAt))
      ? server.observedAt === null
        ? null
        : Date.parse(server.observedAt)
      : lastStartedAt;
  const canEstimate = powered
    ? !stale && (startedAt !== null || lastStoppedAt === null)
    : server.observedPower !== "missing";
  const end = powered ? nowMs : lastStoppedAt;
  if (server.usage !== null) {
    if (canEstimate && rate !== undefined && end !== null) {
      const windowEnd = Date.parse(server.usage.windowEnd);
      const since = Math.max(windowEnd, startedAt ?? windowEnd);
      if (end > since) {
        return {
          usd: server.usage.listPriceUsd + ((end - since) / 3_600_000) * rate.usdPerHour,
          source: "estimate",
          asOf: null,
        };
      }
    }
    return { usd: server.usage.listPriceUsd, source: "usage", asOf: server.usage.observedAt };
  }
  if (!canEstimate || rate === undefined || startedAt === null) return null;
  const hours = Math.max(0, (end ?? startedAt) - startedAt) / 3_600_000;
  return { usd: hours * rate.usdPerHour, source: "estimate", asOf: null };
}

function actionsFor(server: BoatServer, snapshot: BoatSnapshot): ReadonlySet<BoatAction> {
  const actions = new Set<BoatAction>(boatAllowedActions(server));
  // A controller that cannot install T3 refuses Resume, so the button would only fail.
  if (snapshot.createAvailable === false) actions.delete("resume");
  if (
    snapshot.forgetAvailable === true &&
    (snapshot.account.status !== "configured" ||
      server.observedPower === "missing" ||
      server.lifecycle === "deleting" ||
      server.operation?.failure === "not-found" ||
      server.operation?.failure === "unresolved-create")
  ) {
    actions.add("forget");
  }
  return actions;
}

/**
 * Managed rows from every controller that advertises Boat, joined to the guests this device has
 * already paired so a paired guest is one row, not two.
 */
export function boatRows(input: {
  readonly controllers: ReadonlyArray<BoatControllerSnapshot>;
  readonly pairedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly canManage: (controller: EnvironmentId) => boolean;
  readonly nowMs: number;
}): ReadonlyArray<BoatRow> {
  return input.controllers.flatMap(({ environmentId, snapshot, connected, subscriptionStale }) =>
    snapshot.servers.map((server) => {
      const staleReason = !connected
        ? "controller-offline"
        : subscriptionStale === true ||
            snapshot.providerStale === true ||
            snapshot.account.status !== "configured" ||
            server.observedPower === "missing"
          ? "provider"
          : null;
      const paired =
        server.guestEnvironmentId !== null &&
        input.pairedEnvironmentIds.has(server.guestEnvironmentId);
      return {
        key: `${environmentId}:${server.managedId}`,
        controllerEnvironmentId: environmentId,
        server,
        tone: TONES[server.lifecycle],
        actions:
          connected && input.canManage(environmentId) ? actionsFor(server, snapshot) : new Set(),
        stale: staleReason !== null,
        staleReason,
        paired,
        connectable:
          connected &&
          input.canManage(environmentId) &&
          !paired &&
          server.lifecycle === "running" &&
          server.guestEnvironmentId !== null &&
          server.origin !== null,
        cost: boatCost(server, snapshot.rates, input.nowMs, staleReason !== null),
      };
    }),
  );
}

/**
 * Whether a Boat key may be sent over the active connection's socket: TLS or this machine (an
 * SSH tunnel's local forward counts). A plain-HTTP LAN route would carry the key in clear text.
 */
export function boatKeyRouteIsPrivate(socketUrl: string | null): boolean {
  if (socketUrl === null) return false;
  try {
    const url = new URL(socketUrl);
    if (url.protocol === "https:" || url.protocol === "wss:") return true;
    return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(url.hostname);
  } catch {
    return false;
  }
}

const SavedBoatCreate = Schema.Struct({
  kind: Schema.Literal("create"),
  environmentId: EnvironmentId,
  input: BoatCreateInput,
  savedAt: Schema.Number,
});
export type SavedBoatCreate = typeof SavedBoatCreate.Type;
export type BoatCreateRequest = Omit<SavedBoatCreate, "savedAt">;

const decodeSavedBoatCreate = Schema.decodeUnknownSync(SavedBoatCreate);

export const decodeSavedBoatCreates = (value: unknown): ReadonlyArray<SavedBoatCreate> => {
  if (!Array.isArray(value)) throw new Error("Invalid Boat create journal");
  return value.flatMap((entry: unknown) =>
    typeof entry === "object" && entry !== null && "kind" in entry && entry.kind === "create"
      ? [decodeSavedBoatCreate({ savedAt: 0, ...entry })]
      : [],
  );
};

type BoatRequestOutcome =
  | { readonly ok: true; readonly receipt: BoatOperationReceipt }
  | { readonly ok: false; readonly error: string | null; readonly answered: boolean };

export function boatRequestAnswered(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    (error._tag === "EnvironmentAuthorizationError" ||
      (error._tag === "BoatError" && "code" in error && error.code !== "persistence"))
  );
}

/** Storage updates must serialize the read, comparison and write, including across browser tabs. */
export function createBoatCreateJournal(
  update: (
    change: (saved: ReadonlyArray<SavedBoatCreate>) => ReadonlyArray<SavedBoatCreate>,
  ) => Promise<ReadonlyArray<SavedBoatCreate>>,
  storageError: () => string,
  now: () => number,
) {
  let snapshot: {
    readonly entries: ReadonlyArray<SavedBoatCreate> | undefined;
    readonly busy: boolean;
  } = { entries: undefined, busy: false };
  const listeners = new Set<() => void>();
  let refreshRequested = false;
  let refreshVersion = 0;

  const publish = (next: typeof snapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };

  async function refresh() {
    if (snapshot.busy) {
      refreshRequested = true;
      return;
    }
    const previous = snapshot;
    const version = ++refreshVersion;
    try {
      const entries = await update((saved) => saved);
      if (snapshot === previous && version === refreshVersion) publish({ entries, busy: false });
    } catch {
      // Admission will check storage again before sending.
    }
  }

  const finish = () => {
    publish({ ...snapshot, busy: false });
    if (refreshRequested) {
      refreshRequested = false;
      void refresh();
    }
  };

  async function discard(entry: SavedBoatCreate) {
    if (snapshot.busy) return;
    publish({ ...snapshot, busy: true });
    try {
      const entries = await update((saved) => {
        const index = saved.findIndex(
          (candidate) =>
            candidate.environmentId === entry.environmentId &&
            candidate.input.requestId === entry.input.requestId &&
            candidate.savedAt === entry.savedAt,
        );
        return index === -1 ? saved : saved.filter((_, position) => position !== index);
      });
      publish({ entries, busy: true });
      return { ok: true as const };
    } catch {
      return { ok: false as const, error: storageError() };
    } finally {
      finish();
    }
  }

  async function submit(
    request: BoatCreateRequest,
    retry: boolean,
    send: (request: BoatCreateRequest) => Promise<BoatRequestOutcome>,
  ): Promise<BoatRequestOutcome | undefined> {
    if (snapshot.busy) return;
    publish({ ...snapshot, busy: true });
    let dispatched: SavedBoatCreate | undefined;
    try {
      const entries = await update((saved) => {
        if (retry) {
          dispatched = saved.find(
            (entry) =>
              entry.input.requestId === request.input.requestId &&
              entry.environmentId === request.environmentId,
          );
        } else if (saved.length === 0) {
          dispatched = { ...request, savedAt: now() };
          return [dispatched];
        }
        return saved;
      });
      publish({ entries, busy: true });
      if (dispatched === undefined) return;
      const { savedAt: _savedAt, ...original } = dispatched;
      const outcome = await send(original);
      if (outcome.ok || outcome.answered) {
        const remaining = await update((saved) =>
          saved.filter(
            (entry) =>
              entry.input.requestId !== original.input.requestId ||
              entry.environmentId !== original.environmentId,
          ),
        );
        publish({ entries: remaining, busy: true });
      }
      return outcome;
    } catch {
      return { ok: false, error: storageError(), answered: false };
    } finally {
      finish();
    }
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      void refresh();
      return () => void listeners.delete(listener);
    },
    refresh,
    submit,
    discard,
  };
}

export const BOAT_TTL_CHOICES_SECONDS = [3600, 2 * 3600, 4 * 3600, 8 * 3600] as const;

/**
 * Whether to offer key setup on a controller. A Boat guest reports the Boat capability too, but
 * offering it a key of its own beside the machine's row only confuses, until it has one.
 */
export function boatOffersKeySetup(
  controller: { readonly environmentId: EnvironmentId; readonly snapshot: BoatSnapshot },
  controllers: ReadonlyArray<{ readonly snapshot: BoatSnapshot }>,
): boolean {
  if (controller.snapshot.account.status !== "missing") return true;
  return !controllers.some(({ snapshot }) =>
    snapshot.servers.some((server) => server.guestEnvironmentId === controller.environmentId),
  );
}

/**
 * Machines this device created while it stays open. Each is connected once, as soon as its row
 * becomes connectable; anything else uses the row's Connect action. Nothing is persisted.
 */
export function createBoatAutoConnect() {
  const wanted = new Set<string>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    request(receipt: Pick<BoatOperationReceipt, "managedId">, controller: EnvironmentId) {
      wanted.add(`${controller}:${receipt.managedId}`);
      notify();
    },
    /** Lets an app-level owner watch Boat state only while a request is waiting. */
    hasPending: () => wanted.size > 0,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Rows to connect now; each is handed out once, and settled or failed rows are dropped. */
    take(rows: ReadonlyArray<BoatRow>): ReadonlyArray<BoatRow> {
      const before = wanted.size;
      const ready: Array<BoatRow> = [];
      for (const row of rows) {
        if (!wanted.has(row.key)) continue;
        if (row.connectable) ready.push(row);
        if (row.connectable || row.paired || row.server.lifecycle !== "provisioning") {
          wanted.delete(row.key);
        }
      }
      if (wanted.size !== before) notify();
      return ready;
    },
  };
}
