import { boatRows, type BoatRow } from "@t3tools/client-runtime/boat";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { BoatRequestId, type BoatOperationReceipt, type EnvironmentId } from "@t3tools/contracts";
import { PRODUCT_NAME } from "@t3tools/shared/productBrand";
import { useGT } from "gt-react";
import { ShipIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useAddProjectTargets } from "../hooks/useAddProjectTargets";
import { useStableCallback } from "../hooks/useStableCallback";
import { randomUUID } from "../lib/utils";
import { useEnvironments } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { openAddProjectToMachine } from "./AddProjectToMachineDialog";
import type { EnvironmentOption } from "./BranchToolbar.logic";
import { BoatCreateForm, useBoatControllers } from "./settings/BoatEnvironmentsSettings";
import { boatAutoConnect, useBoatConnect } from "./settings/boatConnect";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { toastManager } from "./ui/toast";

export function useBoatMachinePicker({
  draftId,
  environmentId,
  project,
  scratch,
  availableEnvironments,
  onEnvironmentChange,
}: {
  draftId: string | null;
  environmentId: EnvironmentId;
  project: EnvironmentProject | null;
  scratch: boolean;
  availableEnvironments: readonly EnvironmentOption[];
  onEnvironmentChange: (id: EnvironmentId) => void;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const { controllers, manageable } = useBoatControllers(draftId ? environments : []);
  const configured = controllers.filter(({ snapshot }) => snapshot.account.status === "configured");
  const canSetUpProject = Boolean(project?.repositoryIdentity?.locator.remoteUrl);
  const addTargets = useAddProjectTargets(
    draftId && !scratch ? project : null,
    availableEnvironments,
  );
  const [createDraft, setCreateDraft] = useState<string | null>(null);
  const [pending, setPending] = useState<{
    key: string;
    draftId: string;
    from: EnvironmentId;
  } | null>(null);
  const selection = pending?.draftId === draftId && pending.from === environmentId ? pending : null;
  const connect = useBoatConnect();
  const wake = useAtomCommand(serverEnvironment.wakeBoat, {
    label: "boat wake",
    reportFailure: false,
  });

  const rows = boatRows({
    controllers: configured.map((entry) => ({
      environmentId: entry.environment.environmentId,
      snapshot: entry.snapshot,
      connected: entry.connected,
      subscriptionStale: entry.subscriptionStale,
    })),
    pairedEnvironmentIds: new Set(
      environments.filter(({ entry }) => entry.enabled).map((env) => env.environmentId),
    ),
    canManage: (id) => manageable.has(id),
    nowMs: 0,
  });
  const managedIds = new Set<EnvironmentId>();
  if (draftId !== null) {
    for (const entry of environments) {
      if (entry.serverConfig?.boatGuestIdle === true) managedIds.add(entry.environmentId);
    }
    for (const { snapshot } of controllers) {
      for (const { guestEnvironmentId } of snapshot.servers) {
        if (guestEnvironmentId !== null) managedIds.add(guestEnvironmentId);
      }
    }
  }
  const canCreate =
    (scratch || canSetUpProject) &&
    configured.some(
      ({ environment, connected, snapshot }) =>
        connected &&
        manageable.has(environment.environmentId) &&
        snapshot.createAvailable !== false,
    );
  const canRoute = (id: EnvironmentId) =>
    availableEnvironments.some((entry) => entry.environmentId === id);
  const canAddProject = (id: EnvironmentId) =>
    addTargets.some((entry) => entry.environmentId === id);
  const select = (id: EnvironmentId) => {
    if (canRoute(id)) {
      onEnvironmentChange(id);
    } else if (project && canAddProject(id)) {
      openAddProjectToMachine({
        projectRef: { environmentId: project.environmentId, projectId: project.id },
        targetEnvironmentId: id,
      });
    }
  };
  const selectedRow = rows.find((row) => row.key === selection?.key);
  const selectedGuest = selectedRow?.server.guestEnvironmentId ?? null;
  const readyGuest =
    selectedGuest !== null &&
    selectedRow?.paired &&
    selectedRow.server.lifecycle === "running" &&
    environments.some(
      (entry) =>
        entry.environmentId === selectedGuest &&
        entry.connection.phase === "connected" &&
        entry.serverConfig !== null,
    ) &&
    (canRoute(selectedGuest) || canAddProject(selectedGuest))
      ? selectedGuest
      : null;
  const finishSelection = useStableCallback((id: EnvironmentId) => {
    setPending(null);
    select(id);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the controller stream and guest connection after a requested create or connect
  useEffect(() => {
    if (readyGuest !== null) finishSelection(readyGuest);
  }, [readyGuest, finishSelection]);

  const remember = (key: string) => {
    if (draftId === null) return;
    setPending({ key, draftId, from: environmentId });
  };
  const canChoose = (row: BoatRow) => {
    const id = row.server.guestEnvironmentId;
    if (row.paired && id !== null) {
      return row.server.lifecycle === "running"
        ? canRoute(id) || canAddProject(id)
        : !row.stale &&
            row.server.lifecycle === "stopped" &&
            canRoute(id) &&
            row.actions.has("resume");
    }
    return (
      !row.stale && (scratch || canSetUpProject) && (row.connectable || row.actions.has("resume"))
    );
  };
  const choose = async (row: BoatRow) => {
    if (!canChoose(row)) return;
    if (row.paired && row.server.guestEnvironmentId !== null) {
      setPending(null);
      select(row.server.guestEnvironmentId);
      return;
    }
    remember(row.key);
    if (row.connectable) {
      if (!(await connect(row)))
        setPending((current) => (current?.key === row.key ? null : current));
      return;
    }
    const result = await wake({
      environmentId: row.controllerEnvironmentId,
      input: { managedId: row.server.managedId, requestId: BoatRequestId.make(randomUUID()) },
    });
    if (result._tag === "Success") {
      boatAutoConnect.request({ managedId: row.server.managedId }, row.controllerEnvironmentId);
    } else {
      setPending((current) => (current?.key === row.key ? null : current));
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt("Could not wake {name}", { name: row.server.displayName }),
          description: String(squashAtomCommandFailure(result)),
        });
      }
    }
  };
  return {
    canCreate,
    rows,
    managedIds,
    choose,
    canChoose,
    pendingKey: selection?.key,
    clearSelection: () => setPending(null),
    openCreate: () => setCreateDraft(draftId),
    dialogOpen: draftId !== null && draftId === createDraft,
    closeCreate: () => setCreateDraft(null),
    onCreated: (receipt: BoatOperationReceipt, controller: EnvironmentId) => {
      remember(`${controller}:${receipt.managedId}`);
      setCreateDraft(null);
    },
  };
}

export type BoatMachinePicker = ReturnType<typeof useBoatMachinePicker>;

export function useBoatPickerAction() {
  const requested = useRef<(() => void) | undefined>(undefined);
  return {
    request: (action: (() => void) | undefined) => {
      requested.current = action;
    },
    onOpenChangeComplete: (open: boolean) => {
      if (open || !requested.current) return;
      const action = requested.current;
      requested.current = undefined;
      action();
    },
  };
}

export function NewBoatMachineDialog({
  picker,
  scratch,
}: {
  picker: BoatMachinePicker;
  scratch: boolean;
}) {
  const gt = useGT();
  return (
    <Dialog open={picker.dialogOpen} onOpenChange={(open) => !open && picker.closeCreate()}>
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{gt("New Boat machine")}</DialogTitle>
          {!scratch && (
            <DialogDescription>
              {gt(
                "After {product} connects to the machine, add this project to keep working on your draft.",
                { product: PRODUCT_NAME },
              )}
            </DialogDescription>
          )}
        </DialogHeader>
        <DialogPanel>
          <BoatCreateForm onCreated={picker.onCreated} />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

export function BoatMachineLabel({ row, pending }: { row: BoatRow; pending: boolean }) {
  const gt = useGT();
  const status = row.stale
    ? gt("Last known state")
    : {
        provisioning: row.server.operation?.kind === "resume" ? gt("Waking…") : gt("Creating…"),
        running: gt("Running"),
        stopping: gt("Stopping"),
        stopped: pending ? gt("Waking…") : gt("Stopped"),
        failed: gt("Needs attention"),
        deleting: gt("Deleting"),
      }[row.server.lifecycle];
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <ShipIcon aria-hidden="true" className="size-3 shrink-0" />
      <span className="min-w-0 truncate">{row.server.displayName}</span>
      <span className="shrink-0 text-xs text-muted-foreground">{status}</span>
    </span>
  );
}
