import { boatRows } from "@t3tools/client-runtime/boat";
import { useEffect, useSyncExternalStore } from "react";

import { useNowMinuteMs } from "../../lib/clock";
import { useBoatControllers } from "./BoatMachines";
import { boatAutoConnect, useBoatConnect } from "./boatConnect";

/** Pairs this phone with a Boat machine it created once the machine runs, on any screen. */
export function BoatAutoConnectCoordinator() {
  const pending = useSyncExternalStore(boatAutoConnect.subscribe, boatAutoConnect.hasPending);
  // Boat state is watched only while a create from this app waits, so idle apps subscribe to nothing.
  return pending ? <BoatAutoConnectWatcher /> : null;
}

function BoatAutoConnectWatcher() {
  const { controllers, manageable, environments } = useBoatControllers();
  const connectGuest = useBoatConnect();
  const nowMs = useNowMinuteMs();
  const rows = boatRows({
    controllers: controllers.map((entry) => ({
      environmentId: entry.environment.environmentId,
      snapshot: entry.snapshot,
      connected: entry.connected,
      subscriptionStale: entry.subscriptionStale,
    })),
    pairedEnvironmentIds: new Set(environments.map((entry) => entry.environmentId)),
    canManage: (environmentId) => manageable.has(environmentId),
    nowMs,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pairs with a guest the controller just reported running
  useEffect(() => {
    for (const row of boatAutoConnect.take(rows)) void connectGuest(row);
  }, [rows, connectGuest]);
  return null;
}
