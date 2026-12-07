import { BoatManagedId, type BoatSnapshot, EnvironmentId } from "@t3tools/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { controllers, connectGuest } = vi.hoisted(() => ({
  controllers: vi.fn(),
  connectGuest: vi.fn(async (_row: unknown) => {}),
}));

vi.mock("../../lib/clock", () => ({ useNowMinuteMs: () => 0 }));
vi.mock("./BoatMachines", () => ({ useBoatControllers: controllers }));
vi.mock("./boatConnect", async () => {
  const { createBoatAutoConnect } = await import("@t3tools/client-runtime/boat");
  return { boatAutoConnect: createBoatAutoConnect(), useBoatConnect: () => connectGuest };
});

import { BoatAutoConnectCoordinator } from "./BoatAutoConnectCoordinator";
import { boatAutoConnect } from "./boatConnect";

const controller = EnvironmentId.make("controller");
const managedId = BoatManagedId.make("boat_machine");

const boat = (lifecycle: "provisioning" | "running") => {
  const snapshot: BoatSnapshot = {
    account: { status: "configured", label: "Boat" },
    rates: [],
    servers: [
      {
        managedId,
        displayName: "Scratch",
        size: "small",
        ttlSeconds: 3600,
        lifecycle,
        operation: null,
        sandboxId: "bx_22222222",
        guestEnvironmentId: lifecycle === "running" ? EnvironmentId.make("guest") : null,
        origin: lifecycle === "running" ? "https://scratch-3773.on.boat.dev" : null,
        observedPower: "running",
        observedAt: null,
        autoStopAt: null,
        retention: "unknown",
        usage: null,
        createdAt: "2026-12-07T00:00:00.000Z",
        lastStartedAt: null,
        lastStoppedAt: null,
      },
    ],
  };
  return {
    environments: [],
    manageable: new Set([controller]),
    controllers: [{ environment: { environmentId: controller }, snapshot, connected: true }],
  };
};

it("connects a machine this app created once it runs, without the machine list on screen", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<BoatAutoConnectCoordinator />));
  // Nothing waits, so no Boat state is read.
  expect(controllers).not.toHaveBeenCalled();

  controllers.mockReturnValue(boat("provisioning"));
  await act(async () => boatAutoConnect.request({ managedId }, controller));
  expect(controllers).toHaveBeenCalled();
  expect(connectGuest).not.toHaveBeenCalled();

  controllers.mockReturnValue(boat("running"));
  await act(async () => root.render(<BoatAutoConnectCoordinator key="rerender" />));
  expect(connectGuest).toHaveBeenCalledTimes(1);
  expect(connectGuest.mock.calls[0]?.[0]).toMatchObject({ server: { managedId } });
  expect(boatAutoConnect.hasPending()).toBe(false);

  controllers.mockClear();
  await act(async () => root.render(<BoatAutoConnectCoordinator key="idle" />));
  expect(controllers).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
