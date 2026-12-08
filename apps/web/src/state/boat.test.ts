import { BoatGuestStoppingError, EnvironmentId, type BoatServer } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  command: vi.fn(),
  addToast: vi.fn(),
  closeToast: vi.fn(),
}));

vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: mocks.command,
}));

vi.mock("./server", async () => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  const snapshot = Atom.make(AsyncResult.initial());
  return {
    serverEnvironment: { boatLive: () => snapshot, wakeBoat: "wake", boatPresence: "presence" },
  };
});

vi.mock("./presentation", async () => {
  const { Atom } = await import("effect/reactivity");
  const presentationsAtom = Atom.make(new Map());
  return {
    environmentPresentations: {
      presentationsAtom,
      presentationAtom: Atom.family((id: string) =>
        Atom.make((get) => get(presentationsAtom).get(id) ?? null),
      ),
    },
  };
});

vi.mock("./session", async () => {
  const { Atom } = await import("effect/reactivity");
  const scope = Atom.make(null);
  return {
    environmentSession: { sessionStateAtom: () => scope },
    readEnvironmentScope: () => true,
    readEnvironmentScopeDenied: () => false,
  };
});

vi.mock("../components/ui/toast", () => ({
  toastManager: { add: mocks.addToast, close: mocks.closeToast },
}));

import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  hasBoatGuest,
  noteBoatInteraction,
  requestBoatEnvironment,
  retryAfterBoatStop,
} from "./boat";
import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";

const controllerId = EnvironmentId.make("controller");
const guestId = EnvironmentId.make("guest");
const snapshot = serverEnvironment.boatLive({ environmentId: controllerId, input: {} });

function setLifecycle(lifecycle: BoatServer["lifecycle"], supportsIdle = true) {
  const value = {
    servers: [
      {
        guestEnvironmentId: guestId,
        managedId: "managed",
        displayName: "Dev machine",
        lifecycle,
        operation: null,
        ...(supportsIdle ? { idleTimeoutSeconds: 900 } : {}),
      },
    ],
  };
  appAtomRegistry.set(snapshot as never, AsyncResult.success(value, { waiting: true }) as never);
}

function setConnection(
  phase: "connected" | "reconnecting",
  directGuest = false,
  controller: {
    phase: "connected" | "connecting" | "reconnecting";
    serverConfig: { boatEnvironments: boolean } | null;
  } = { phase: "connected", serverConfig: { boatEnvironments: true } },
) {
  appAtomRegistry.set(
    environmentPresentations.presentationsAtom as never,
    new Map([
      [
        controllerId,
        {
          entry: { enabled: true },
          connection: { phase: controller.phase },
          serverConfig: controller.serverConfig,
        },
      ],
      [
        guestId,
        {
          entry: { enabled: true },
          connection: { phase },
          serverConfig: directGuest ? { boatGuestIdle: true } : null,
        },
      ],
    ]) as never,
  );
}

describe("web Boat actions", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.command.mockReset().mockResolvedValue(AsyncResult.success(undefined));
    mocks.addToast.mockReset().mockReturnValue("wake-toast");
    mocks.closeToast.mockReset();
    setConnection("reconnecting");
    setLifecycle("stopping");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("reads cached Boat state without waking and shares an explicit wake until the guest socket is live", async () => {
    expect(hasBoatGuest(guestId)).toBe(true);
    expect(mocks.command).not.toHaveBeenCalled();

    const wake = requestBoatEnvironment(guestId);
    expect(wake).not.toBeNull();
    expect(requestBoatEnvironment(guestId)).toBe(wake);
    const released = vi.fn();
    void wake?.then(released);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.command).not.toHaveBeenCalled();
    expect(mocks.addToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Waking Dev machine…" }),
    );

    setLifecycle("stopped");
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.command).toHaveBeenCalledExactlyOnceWith(
      appAtomRegistry,
      "wake",
      {
        environmentId: controllerId,
        input: { managedId: "managed", requestId: expect.any(String) },
      },
      { reportFailure: false },
    );
    setLifecycle("running");
    await vi.advanceTimersByTimeAsync(0);
    expect(released).not.toHaveBeenCalled();

    setConnection("connected");
    await expect(wake).resolves.toBe(true);
    expect(released).toHaveBeenCalledExactlyOnceWith(true);
    expect(mocks.closeToast).toHaveBeenCalledWith("wake-toast");
  });

  it("does not release actions after a refused wake", async () => {
    setLifecycle("stopped");
    mocks.command.mockResolvedValue(AsyncResult.fail(new Error("Controller refused wake")));

    await expect(requestBoatEnvironment(guestId)).resolves.toBe(false);
    expect(mocks.addToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Could not wake Dev machine",
        description: "Controller refused wake",
      }),
    );
  });

  it("keeps an explicit wake pending while the controller connects and loads its inventory", async () => {
    appAtomRegistry.set(snapshot as never, AsyncResult.initial() as never);
    setConnection("reconnecting", false, { phase: "connecting", serverConfig: null });
    expect(hasBoatGuest(guestId)).toBe(false);
    const wake = requestBoatEnvironment(guestId);
    expect(wake).not.toBeNull();
    expect(requestBoatEnvironment(guestId)).toBe(wake);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.command).not.toHaveBeenCalled();

    setConnection("reconnecting");
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.command).not.toHaveBeenCalled();

    setLifecycle("stopped");
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.command).toHaveBeenCalledExactlyOnceWith(
      appAtomRegistry,
      "wake",
      {
        environmentId: controllerId,
        input: { managedId: "managed", requestId: expect.any(String) },
      },
      { reportFailure: false },
    );

    setLifecycle("running");
    setConnection("connected");
    await expect(wake).resolves.toBe(true);
  });

  it("does not wake an environment when the only candidate reports no Boat support", async () => {
    setConnection("reconnecting", false, { phase: "connecting", serverConfig: null });
    const wake = requestBoatEnvironment(guestId);
    expect(wake).not.toBeNull();

    setConnection("reconnecting", false, {
      phase: "connected",
      serverConfig: { boatEnvironments: false },
    });
    await vi.advanceTimersByTimeAsync(0);
    await expect(wake).resolves.toBe(true);
    expect(requestBoatEnvironment(guestId)).toBeNull();
    expect(mocks.command).not.toHaveBeenCalled();
  });

  it("does not wake through a legacy controller", () => {
    setLifecycle("stopped", false);
    expect(hasBoatGuest(guestId)).toBe(false);
    expect(requestBoatEnvironment(guestId)).toBeNull();
    expect(mocks.command).not.toHaveBeenCalled();
  });

  it("retries only a definitive Boat stop rejection after a fresh lifecycle transition", async () => {
    setConnection("connected");
    setLifecycle("running");
    const fence = AsyncResult.failure(Cause.fail(new BoatGuestStoppingError()));
    const success = AsyncResult.success("sent");
    const run = vi.fn().mockResolvedValueOnce(fence).mockResolvedValueOnce(success);
    const send = retryAfterBoatStop(guestId, run);
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);

    setLifecycle("stopping");
    setConnection("reconnecting");
    setLifecycle("stopped");
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);

    setLifecycle("running");
    setConnection("connected");
    await expect(send).resolves.toBe(success);
    expect(run).toHaveBeenCalledTimes(2);

    const ambiguous = AsyncResult.fail(new Error("Socket closed"));
    const uncertainSend = vi.fn().mockResolvedValue(ambiguous);
    await expect(retryAfterBoatStop(guestId, uncertainSend)).resolves.toBe(ambiguous);
    expect(uncertainSend).toHaveBeenCalledTimes(1);
  });

  it("only sends presence from trusted interaction while visible, focused, and connected", () => {
    setConnection("connected", true);
    setLifecycle("running", false);
    const doc = { visibilityState: "hidden", hasFocus: vi.fn().mockReturnValue(false) };
    vi.stubGlobal("document", doc);
    const event = { isTrusted: true } as Event;
    noteBoatInteraction(guestId, event);
    doc.visibilityState = "visible";
    noteBoatInteraction(guestId, event);
    doc.hasFocus.mockReturnValue(true);
    noteBoatInteraction(guestId, { isTrusted: false } as Event);
    expect(mocks.command).not.toHaveBeenCalled();

    noteBoatInteraction(guestId, event);
    noteBoatInteraction(guestId, event);
    expect(mocks.command).toHaveBeenCalledExactlyOnceWith(
      appAtomRegistry,
      "presence",
      { environmentId: guestId, input: {} },
      { reportFailure: false },
    );
  });
});
