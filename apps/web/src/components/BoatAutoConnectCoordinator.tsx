import { boatRows } from "@t3tools/client-runtime/boat";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useSyncExternalStore } from "react";

import { useNowMinute } from "../hooks/useNowMinute";
import { useEnvironments } from "../state/environments";
import { useBoatControllers } from "./settings/BoatEnvironmentsSettings";
import { boatAutoConnect, useBoatConnect } from "./settings/boatConnect";

/** Pairs this tab with a Boat machine it created once the machine runs, on any screen. */
export function BoatAutoConnectCoordinator() {
  const pending = useSyncExternalStore(boatAutoConnect.subscribe, boatAutoConnect.hasPending);
  // Boat state is watched only while a create from this tab waits, so idle apps subscribe to nothing.
  return pending ? <BoatAutoConnectWatcher /> : null;
}

function BoatAutoConnectWatcher() {
  const { environments } = useEnvironments();
  const { controllers, manageable } = useBoatControllers(environments);
  const connectGuest = useBoatConnect();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const rows = boatRows({
    controllers: controllers.map((entry) => ({
      environmentId: entry.environment.environmentId,
      snapshot: entry.snapshot,
      connected: entry.connected,
      subscriptionStale: entry.subscriptionStale,
    })),
    pairedEnvironmentIds: new Set<EnvironmentId>(environments.map((entry) => entry.environmentId)),
    canManage: (environmentId) => manageable.has(environmentId),
    nowMs,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pairs with a guest the controller just reported running
  useEffect(() => {
    for (const row of boatAutoConnect.take(rows)) void connectGuest(row);
  }, [rows, connectGuest]);
  return null;
}
