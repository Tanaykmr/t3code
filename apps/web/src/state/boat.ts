import { useAtomValue } from "@effect/atom-react";
import { BoatWakeError, createBoatWakeCoordinator } from "@t3tools/client-runtime/boat";
import {
  type AtomCommandResult,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthEnvironmentMaintainScope,
  type AuthEnvironmentScope,
  AuthOrchestrationReadScope,
  BoatGuestStoppingError,
  BoatRequestId,
  type BoatServer,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { m } from "../i18n/messages";
import { randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentSession, readEnvironmentScope, readEnvironmentScopeDenied } from "./session";

export const boatSnapshotAtom = (environmentId: EnvironmentId) =>
  serverEnvironment.boatLive({ environmentId, input: {} });

const boatGuestsAtom = Atom.make((get) => {
  const guests = new Map<EnvironmentId, BoatGuest>();
  const discoverySources = new Set<EnvironmentId>();
  for (const [controllerId, environment] of get(environmentPresentations.presentationsAtom)) {
    if (!environment.entry.enabled) continue;
    const { phase } = environment.connection;
    const connected = phase === "connected";
    const canDiscover = connected || phase === "connecting" || phase === "reconnecting";
    if (canDiscover && environment.serverConfig === null) discoverySources.add(controllerId);
    if (environment.serverConfig?.boatEnvironments !== true) continue;

    const result = get(boatSnapshotAtom(controllerId));
    const snapshot = Option.getOrNull(AsyncResult.value(result));
    if (canDiscover && snapshot === null && result._tag !== "Failure") {
      discoverySources.add(controllerId);
    }
    for (const server of snapshot?.servers ?? []) {
      if (server.guestEnvironmentId !== null && server.idleTimeoutSeconds !== undefined) {
        guests.set(server.guestEnvironmentId, {
          controllerId,
          server,
          controllerReady: connected && result._tag === "Success",
        });
      }
    }
  }
  return { guests, discoverySources };
});

interface BoatGuest {
  readonly controllerId: EnvironmentId;
  readonly server: BoatServer;
  readonly controllerReady: boolean;
}

const noGuestAtom = Atom.make<BoatGuest | null>(null);
const noGuestIds = new Set<EnvironmentId>();
const noGuestIdsAtom = Atom.make<ReadonlySet<EnvironmentId>>(noGuestIds);
const boatGuestIdsAtom = Atom.make((get): ReadonlySet<EnvironmentId> => {
  const { guests } = get(boatGuestsAtom);
  const previous = Option.getOrElse(get.self<ReadonlySet<EnvironmentId>>(), () => noGuestIds);
  return previous.size === guests.size && [...previous].every((id) => guests.has(id))
    ? previous
    : new Set(guests.keys());
});
const boatGuestAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => get(boatGuestsAtom).guests.get(environmentId) ?? null),
);

export function useBoatGuestLifecycle(environmentId: EnvironmentId | null) {
  return useAtomValue(
    environmentId === null ? noGuestAtom : boatGuestAtom(environmentId),
    (guest) => guest?.server.lifecycle ?? null,
  );
}

export function useBoatGuestIds(enabled: boolean) {
  return useAtomValue(enabled ? boatGuestIdsAtom : noGuestIdsAtom);
}

const wakeCoordinator = createBoatWakeCoordinator();
const isBoatWakeError = Schema.is(BoatWakeError);
const pending = new Map<EnvironmentId, Promise<boolean>>();
const DISCOVERY_TIMEOUT_MS = 4_000;

function waitForAtom<A, B>(
  atom: Atom.Atom<A>,
  read: (value: A) => B | undefined,
  timeoutMs: number,
) {
  return new Promise<B | undefined>((resolve) => {
    const finish = (value: B | undefined) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(value);
    };
    const check = (value: A) => {
      const ready = read(value);
      if (ready !== undefined) finish(ready);
    };
    const timer = setTimeout(() => finish(undefined), timeoutMs);
    const unsubscribe = appAtomRegistry.subscribe(atom, check);
    check(appAtomRegistry.get(atom));
  });
}

function canDiscoverGuest(sources: ReadonlySet<EnvironmentId>, environmentId: EnvironmentId) {
  return sources.size > (sources.has(environmentId) ? 1 : 0);
}

function discoverGuest(environmentId: EnvironmentId) {
  return waitForAtom(
    boatGuestsAtom,
    ({ guests, discoverySources }) => {
      const guest = guests.get(environmentId);
      return guest ?? (canDiscoverGuest(discoverySources, environmentId) ? undefined : null);
    },
    DISCOVERY_TIMEOUT_MS,
  );
}

export async function waitForBoatScope(
  environmentId: EnvironmentId,
  scope: AuthEnvironmentScope,
): Promise<boolean> {
  const allowed = await waitForAtom(
    environmentSession.sessionStateAtom(environmentId),
    () => {
      if (readEnvironmentScope(environmentId, scope)) return true;
      if (readEnvironmentScopeDenied(environmentId, scope)) return false;
    },
    10_000,
  );
  return allowed === true;
}

function guestConnected(environmentId: EnvironmentId) {
  return (
    appAtomRegistry.get(environmentPresentations.presentationAtom(environmentId))?.connection
      .phase === "connected"
  );
}

export function hasBoatGuest(environmentId: EnvironmentId) {
  return appAtomRegistry.get(boatGuestAtom(environmentId)) !== null;
}

async function waitForBoatGuest(
  environmentId: EnvironmentId,
  guest: BoatGuest,
  afterFence: boolean,
) {
  const { controllerId, server } = guest;
  const toastId = toastManager.add({
    type: "loading",
    timeout: 0,
    title: m(msg("Waking {name}…", { name: server.displayName })),
  });
  try {
    await wakeCoordinator.ensure({
      key: `${controllerId}:${server.managedId}`,
      afterFence,
      read: () => {
        const current = appAtomRegistry.get(boatGuestAtom(environmentId));
        if (!current || !current.controllerReady) return null;
        return {
          lifecycle: current.server.lifecycle,
          operation: current.server.operation,
          connected: guestConnected(environmentId),
        };
      },
      subscribe: (onChange) => {
        const removeGuest = appAtomRegistry.subscribe(boatGuestAtom(environmentId), onChange, {
          immediate: true,
        });
        const removeConnection = appAtomRegistry.subscribe(
          environmentPresentations.presentationAtom(environmentId),
          onChange,
          { immediate: true },
        );
        return () => {
          removeGuest();
          removeConnection();
        };
      },
      wake: async () => {
        if (!(await waitForBoatScope(controllerId, AuthEnvironmentMaintainScope))) {
          throw new Error(m(msg("This connection cannot manage Boat machines.")));
        }
        const outcome = await runAtomCommand(
          appAtomRegistry,
          serverEnvironment.wakeBoat,
          {
            environmentId: controllerId,
            input: { managedId: server.managedId, requestId: BoatRequestId.make(randomUUID()) },
          },
          { reportFailure: false },
        );
        if (outcome._tag === "Failure") throw squashAtomCommandFailure(outcome);
      },
    });
    return true;
  } catch (error) {
    toastManager.add({
      type: "error",
      title: m(msg("Could not wake {name}", { name: server.displayName })),
      description: isBoatWakeError(error)
        ? error.reason === "timeout"
          ? m(msg("The machine did not come online in time."))
          : m(msg("The machine is no longer available."))
        : error instanceof Error
          ? error.message
          : String(error),
    });
    return false;
  } finally {
    toastManager.close(toastId);
  }
}

/** Only call from explicit user actions. A normal environment needs no Boat gate. */
export function requestBoatEnvironment(
  environmentId: EnvironmentId,
  afterFence = false,
): Promise<boolean> | null {
  const existing = pending.get(environmentId);
  if (existing !== undefined) return existing;
  const { guests, discoverySources } = appAtomRegistry.get(boatGuestsAtom);
  const guest = guests.get(environmentId);
  if (
    !guest &&
    (!canDiscoverGuest(discoverySources, environmentId) ||
      (!afterFence && guestConnected(environmentId)))
  ) {
    return null;
  }
  if (!afterFence && guest?.server.lifecycle === "running" && guestConnected(environmentId)) {
    return null;
  }
  const request = (guest ? Promise.resolve(guest) : discoverGuest(environmentId))
    .then((found) => (found ? waitForBoatGuest(environmentId, found, afterFence) : !afterFence))
    .finally(() => pending.delete(environmentId));
  pending.set(environmentId, request);
  return request;
}

const isBoatGuestStoppingError = Schema.is(BoatGuestStoppingError);

export async function retryAfterBoatStop<A, E>(
  environmentId: EnvironmentId,
  run: () => Promise<AtomCommandResult<A, E>>,
): Promise<AtomCommandResult<A, E>> {
  const outcome = await run();
  if (outcome._tag === "Failure" && isBoatGuestStoppingError(squashAtomCommandFailure(outcome))) {
    const wake = requestBoatEnvironment(environmentId, true);
    if (wake !== null && (await wake)) return run();
  }
  return outcome;
}

const lastPresenceByEnvironment = new Map<EnvironmentId, number>();
const PRESENCE_INTERVAL_MS = 15_000;

export function noteBoatInteraction(environmentId: EnvironmentId, event: Event) {
  if (
    !event.isTrusted ||
    document.visibilityState !== "visible" ||
    !document.hasFocus() ||
    !guestConnected(environmentId)
  ) {
    return;
  }
  const presentation = appAtomRegistry.get(
    environmentPresentations.presentationAtom(environmentId),
  );
  if (!presentation?.serverConfig?.boatGuestIdle && !hasBoatGuest(environmentId)) return;
  const now = performance.now();
  const previous = lastPresenceByEnvironment.get(environmentId);
  if (previous !== undefined && now - previous < PRESENCE_INTERVAL_MS) return;
  if (!readEnvironmentScope(environmentId, AuthOrchestrationReadScope)) return;
  lastPresenceByEnvironment.set(environmentId, now);
  void runAtomCommand(
    appAtomRegistry,
    serverEnvironment.boatPresence,
    { environmentId, input: {} },
    { reportFailure: false },
  );
}
