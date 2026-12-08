import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { createBoatWakeCoordinator } from "@t3tools/client-runtime/boat";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import {
  AuthEnvironmentMaintainScope,
  BoatRequestId,
  type EnvironmentId,
  type MessageId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg, useGT } from "gt-react-native";
import { useSyncExternalStore } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { isAppActive, subscribeAppState, useAppForeground } from "../../lib/appState";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentSession, sessionHasScope } from "../../state/session";
import { m } from "../../i18n/messages";
import { boatSendIntents } from "./boatSendIntents";

const boatInventoryAtom = Atom.make((get) => {
  const environments = get(environmentPresentations.presentationsAtom);
  const presenceCapable = new Set<EnvironmentId>();
  const legacyGuests = new Set<EnvironmentId>();
  const discoverySources = new Set<EnvironmentId>();
  const guests = new Map(
    [...environments].flatMap(([controllerId, controller]) => {
      if (controller.serverConfig?.boatGuestIdle === true) presenceCapable.add(controllerId);
      const { phase } = controller.connection;
      const connecting =
        phase === "connected" || phase === "connecting" || phase === "reconnecting";
      if (!controller.entry.enabled) return [];
      if (connecting && controller.serverConfig === null) discoverySources.add(controllerId);
      if (controller.serverConfig?.boatEnvironments !== true) return [];
      const result = get(serverEnvironment.boatLive({ environmentId: controllerId, input: {} }));
      const snapshot = Option.getOrNull(AsyncResult.value(result));
      if (connecting && snapshot === null && result._tag !== "Failure") {
        discoverySources.add(controllerId);
      }
      return (snapshot?.servers ?? []).flatMap((server) => {
        const environmentId = server.guestEnvironmentId;
        if (environmentId === null || !environments.has(environmentId)) return [];
        if (server.idleTimeoutSeconds === undefined) {
          legacyGuests.add(environmentId);
          return [];
        }
        return [
          [
            environmentId,
            {
              controllerId,
              server,
              controllerReady: phase === "connected" && result._tag === "Success",
              connected: environments.get(environmentId)?.connection.phase === "connected",
            },
          ] as const,
        ];
      });
    }),
  );
  return { guests, legacyGuests, discoverySources, presenceCapable };
});

const wakeCoordinator = createBoatWakeCoordinator();
const activeUses = new Map<EnvironmentId, Promise<boolean>>();
const lastPresence = new Map<EnvironmentId, number>();
const BOAT_PRESENCE_INTERVAL_MS = 30_000;
const BOAT_DISCOVERY_TIMEOUT_MS = 4_000;

export function useIsBoatGuest(environmentId: EnvironmentId | null) {
  return useAtomValue(
    boatInventoryAtom,
    ({ guests, legacyGuests, presenceCapable }) =>
      environmentId !== null &&
      (guests.has(environmentId) ||
        (!legacyGuests.has(environmentId) && presenceCapable.has(environmentId))),
  );
}

function BoatGuestObserver() {
  useAtomMount(boatInventoryAtom);
  return null;
}

export function BoatForegroundGuestObserver() {
  return useAppForeground() ? <BoatGuestObserver /> : null;
}

export function noteBoatActivity(environmentId: EnvironmentId) {
  if (!isAppActive()) return;
  const environment = appAtomRegistry.get(environmentPresentations.presentationAtom(environmentId));
  if (
    environment?.connection.phase !== "connected" ||
    (environment.serverConfig?.boatGuestIdle !== true &&
      !appAtomRegistry.get(boatInventoryAtom).guests.has(environmentId))
  )
    return;
  const now = performance.now();
  if (now - (lastPresence.get(environmentId) ?? -Infinity) < BOAT_PRESENCE_INTERVAL_MS) return;
  lastPresence.set(environmentId, now);
  void runAtomCommand(
    appAtomRegistry,
    serverEnvironment.boatPresence,
    { environmentId, input: {} },
    { reportFailure: false, reportDefect: false },
  );
}

function canDiscoverBoatGuest(environmentId: EnvironmentId) {
  const { discoverySources } = appAtomRegistry.get(boatInventoryAtom);
  return discoverySources.size > (discoverySources.has(environmentId) ? 1 : 0);
}

function awaitBoatDiscovery(environmentId: EnvironmentId) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timeout);
      unsubscribe();
      resolve();
    };
    const check = () => {
      const { guests, legacyGuests } = appAtomRegistry.get(boatInventoryAtom);
      if (
        guests.has(environmentId) ||
        legacyGuests.has(environmentId) ||
        !canDiscoverBoatGuest(environmentId)
      )
        finish();
    };
    const timeout = setTimeout(finish, BOAT_DISCOVERY_TIMEOUT_MS);
    const unsubscribe = appAtomRegistry.subscribe(boatInventoryAtom, check);
    check();
  });
}

type BoatUseOptions = { readonly afterFence?: boolean; readonly canWake?: () => boolean };

/** Starts or joins a user-requested wake. Null leaves non-Boat offline behavior unchanged. */
export function beginBoatUse(
  environmentId: EnvironmentId,
  options?: BoatUseOptions,
): Promise<boolean> | null {
  const existing = activeUses.get(environmentId);
  if (existing) return existing;
  const { guests, legacyGuests, presenceCapable } = appAtomRegistry.get(boatInventoryAtom);
  const guest = guests.get(environmentId);
  const environment = appAtomRegistry.get(environmentPresentations.presentationAtom(environmentId));
  const legacy = legacyGuests.has(environmentId);
  const offline = environment?.connection.phase !== "connected";
  const discover = !guest && !legacy && offline && canDiscoverBoatGuest(environmentId);
  if (!guest && !discover && (legacy || !offline || !presenceCapable.has(environmentId))) {
    noteBoatActivity(environmentId);
    return null;
  }
  if (!isAppActive()) return Promise.resolve(false);
  if (!options?.afterFence && guest?.connected && guest.server.lifecycle === "running") {
    noteBoatActivity(environmentId);
    return null;
  }
  const request = (
    discover
      ? awaitBoatDiscovery(environmentId).then(() => {
          if (!isAppActive() || options?.canWake?.() === false) return false;
          const inventory = appAtomRegistry.get(boatInventoryAtom);
          if (
            !inventory.guests.has(environmentId) &&
            (inventory.legacyGuests.has(environmentId) ||
              !inventory.presenceCapable.has(environmentId))
          )
            return true;
          return wakeBoatGuest(environmentId, options);
        })
      : wakeBoatGuest(environmentId, options)
  ).finally(() => activeUses.delete(environmentId));
  activeUses.set(environmentId, request);
  return request;
}

function wakeBoatGuest(environmentId: EnvironmentId, options?: BoatUseOptions): Promise<boolean> {
  const guest = appAtomRegistry.get(boatInventoryAtom).guests.get(environmentId);
  const environment = appAtomRegistry.get(environmentPresentations.presentationAtom(environmentId));
  const wakeState = Atom.make((get) => {
    const current = get(boatInventoryAtom).guests.get(environmentId);
    if (!current) return { lifecycle: "failed" as const, connected: false, canWake: false };
    const state = {
      lifecycle: current.server.lifecycle,
      operation: current.server.operation,
      connected: current.connected,
      canWake: false,
    };
    if (state.lifecycle !== "stopped") return state;
    if (!current.controllerReady) return null;
    const session = get(environmentSession.sessionStateAtom(current.controllerId));
    if (session.waiting) return null;
    if (sessionHasScope(session, AuthEnvironmentMaintainScope)) {
      return { ...state, canWake: true };
    }
    return sessionDeniesScope(session, AuthEnvironmentMaintainScope) ? state : null;
  });
  return wakeCoordinator
    .ensure({
      key: environmentId,
      afterFence: options?.afterFence ?? false,
      read: () => (isAppActive() ? appAtomRegistry.get(wakeState) : null),
      subscribe: (onChange) => {
        const releaseGuest = appAtomRegistry.subscribe(wakeState, onChange);
        const releaseApp = subscribeAppState(onChange);
        return () => {
          releaseApp();
          releaseGuest();
        };
      },
      wake: async () => {
        if (!isAppActive() || options?.canWake?.() === false)
          throw new Error("Boat wake intent expired");
        const current = appAtomRegistry.get(boatInventoryAtom).guests.get(environmentId);
        if (!current || !appAtomRegistry.get(wakeState)?.canWake) {
          throw new Error("Boat controller is unavailable");
        }
        const result = await runAtomCommand(
          appAtomRegistry,
          serverEnvironment.wakeBoat,
          {
            environmentId: current.controllerId,
            input: { requestId: BoatRequestId.make(uuidv4()), managedId: current.server.managedId },
          },
          { reportFailure: false },
        );
        if (result._tag === "Failure") {
          throw squashAtomCommandFailure(result);
        }
      },
    })
    .then(
      () => {
        noteBoatActivity(environmentId);
        return isAppActive();
      },
      () => {
        if (isAppActive() && options?.canWake?.() !== false) {
          Dialog.alert(
            m(
              msg("Could not wake {name}", {
                name: guest?.server.displayName ?? environment?.entry.target.label ?? environmentId,
              }),
            ),
            m(msg("Check that the Boat controller is connected, then try again.")),
          );
        }
        return false;
      },
    );
}

/** A durable retry does not inherit the foreground gesture that enqueued the message. */
export function rememberBoatSendIntent(
  environmentId: EnvironmentId,
  messageId: MessageId,
  isRelevant: () => boolean,
): void {
  if (!isAppActive() || !appAtomRegistry.get(boatInventoryAtom).guests.has(environmentId)) return;
  let inactive = false;
  const canWake = () => !inactive && isAppActive() && isRelevant();
  const cancel = () => {
    inactive = true;
    boatSendIntents.delete(messageId);
    clearTimeout(expiry);
    unsubscribe();
  };
  const expiry = setTimeout(cancel, 30_000);
  const unsubscribe = subscribeAppState(() => {
    if (!isAppActive()) cancel();
  });
  boatSendIntents.set(messageId, (fenced) => {
    if (!fenced || !canWake()) {
      cancel();
      return null;
    }
    boatSendIntents.delete(messageId);
    clearTimeout(expiry);
    const wake = beginBoatUse(environmentId, { afterFence: true, canWake });
    if (wake === null) {
      cancel();
      return null;
    }
    return wake.then((ready) => ready && canWake()).finally(cancel);
  });
}

export function useBoatWakeLabel(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const pending = useSyncExternalStore(
    wakeCoordinator.subscribe,
    () => environmentId !== null && wakeCoordinator.isPending(environmentId),
  );
  if (!pending || environmentId === null) return null;
  const guest = appAtomRegistry.get(boatInventoryAtom).guests.get(environmentId);
  const environment = appAtomRegistry.get(environmentPresentations.presentationAtom(environmentId));
  return gt("Waking {name}…", {
    name: guest?.server.displayName ?? environment?.entry.target.label ?? environmentId,
  });
}
