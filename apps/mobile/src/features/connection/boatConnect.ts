import { type BoatRow, createBoatAutoConnect } from "@t3tools/client-runtime/boat";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { connectPairingCode } from "../../connection/onboarding";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

/** Machines created from this app session; each connects once when it comes up, on any screen. */
export const boatAutoConnect = createBoatAutoConnect();

/** Asks the controller for a one-time credential and redeems it directly with the guest. */
export function useBoatConnect() {
  const gt = useGT();
  const pair = useAtomCommand(serverEnvironment.pairBoat, {
    label: "boat pair",
    reportFailure: false,
  });
  const connect = useAtomCommand(connectPairingCode, { reportFailure: false });
  return async (row: BoatRow) => {
    const failed = (error: unknown) =>
      Dialog.alert(
        gt("Could not connect to {name}", { name: row.server.displayName }),
        String(error),
      );
    const paired = await pair({
      environmentId: row.controllerEnvironmentId,
      input: { managedId: row.server.managedId },
    });
    if (paired._tag === "Failure") {
      if (!isAtomCommandInterrupted(paired)) failed(squashAtomCommandFailure(paired));
      return;
    }
    const connected = await connect({
      host: paired.value.origin,
      pairingCode: paired.value.credential,
      expectedEnvironmentId: paired.value.environmentId,
    });
    if (connected._tag === "Failure" && !isAtomCommandInterrupted(connected)) {
      failed(squashAtomCommandFailure(connected));
    }
  };
}
