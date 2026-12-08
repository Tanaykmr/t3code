import { type BoatRow, createBoatAutoConnect } from "@t3tools/client-runtime/boat";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";

import { connectPairing } from "../../connection/onboarding";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";

/** Machines created from this tab; each connects once when it comes up, wherever the user is. */
export const boatAutoConnect = createBoatAutoConnect();

/** Asks the controller for a one-time credential and redeems it directly with the guest. */
export function useBoatConnect() {
  const gt = useGT();
  const pair = useAtomCommand(serverEnvironment.pairBoat, {
    label: "boat pair",
    reportFailure: false,
  });
  const connect = useAtomCommand(connectPairing, { reportFailure: false });
  return async (row: BoatRow) => {
    const failed = (error: unknown) =>
      toastManager.add({
        type: "error",
        title: gt("Could not connect to {name}", { name: row.server.displayName }),
        description: String(error),
      });
    const paired = await pair({
      environmentId: row.controllerEnvironmentId,
      input: { managedId: row.server.managedId },
    });
    if (paired._tag === "Failure") {
      if (!isAtomCommandInterrupted(paired)) failed(squashAtomCommandFailure(paired));
      return false;
    }
    const connected = await connect({
      host: paired.value.origin,
      pairingCode: paired.value.credential,
      expectedEnvironmentId: paired.value.environmentId,
    });
    if (connected._tag === "Failure") {
      if (!isAtomCommandInterrupted(connected)) failed(squashAtomCommandFailure(connected));
      return false;
    }
    toastManager.add({
      type: "success",
      title: gt("Connected to {name}", { name: row.server.displayName }),
      description: gt("Start threads on it from the environment picker."),
    });
    return true;
  };
}
