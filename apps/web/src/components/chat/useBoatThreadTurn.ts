import { CommandId } from "@t3tools/contracts";

import { randomUUID } from "~/lib/utils";
import { retryAfterBoatStop } from "../../state/boat";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";

export function useBoatThreadTurn() {
  const run = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  return (target: Parameters<typeof run>[0]) => {
    const command = {
      ...target,
      input: { ...target.input, commandId: target.input.commandId ?? CommandId.make(randomUUID()) },
    };
    return retryAfterBoatStop(target.environmentId, () => run(command));
  };
}
