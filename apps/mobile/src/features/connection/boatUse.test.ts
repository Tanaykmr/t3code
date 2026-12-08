import {
  AuthEnvironmentMaintainScope,
  type AuthEnvironmentScope,
  type AuthSessionState,
  BoatManagedId,
  type BoatServer,
  EnvironmentId,
  MessageId,
  sessionGrantsScope,
} from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const { active, appStateChanges, alert, run } = vi.hoisted(() => ({
  active: { value: true },
  appStateChanges: new Set<() => void>(),
  alert: vi.fn(),
  run: vi.fn(),
}));

vi.mock("../../lib/appState", () => ({
  isAppActive: () => active.value,
  subscribeAppState: (listener: () => void) => {
    appStateChanges.add(listener);
    return () => appStateChanges.delete(listener);
  },
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "00000000-0000-4000-8000-000000000018" }));
vi.mock("../../components/ui/Dialog", () => ({ alert }));
vi.mock("../../state/session", () => ({
  environmentSession: { sessionStateAtom: () => session },
  sessionHasScope: (
    result: AsyncResult.AsyncResult<AuthSessionState>,
    scope: AuthEnvironmentScope,
  ) => result._tag === "Success" && sessionGrantsScope(result.value, scope),
}));
vi.mock("../../state/atom-registry", () => ({
  get appAtomRegistry() {
    return registry;
  },
}));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: {
    get presentationsAtom() {
      return presentations;
    },
    presentationAtom: (id: EnvironmentId) => Atom.make((get) => get(presentations).get(id)),
  },
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: { boatLive: () => snapshot, boatPresence: "presence", wakeBoat: "wake" },
}));
vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: run,
}));

import { beginBoatUse, noteBoatActivity, rememberBoatSendIntent } from "./boatUse";
import { resolveBoatSendIntent } from "./boatSendIntents";

const controller = EnvironmentId.make("controller");
const guest = EnvironmentId.make("guest");
const native = EnvironmentId.make("native");
const managedId = BoatManagedId.make("boat_machine");
const registry = AtomRegistry.make();
const presentations = Atom.make(buildPresentations(false));
const session = Atom.make<AsyncResult.AsyncResult<AuthSessionState>>(AsyncResult.initial());
const snapshot = Atom.make<
  AsyncResult.AsyncResult<{
    servers: Array<
      Pick<
        BoatServer,
        "managedId" | "displayName" | "guestEnvironmentId" | "lifecycle" | "idleTimeoutSeconds"
      >
    >;
  }>
>(buildSnapshot("stopped"));

function buildPresentations(
  guestConnected: boolean,
  controllerPaired = true,
  configCached = true,
  controllerPhase = configCached ? "connected" : "connecting",
) {
  const entry = { enabled: true, target: { label: "Scratch" } };
  const environments = new Map<
    EnvironmentId,
    {
      entry: typeof entry;
      connection: { phase: string };
      serverConfig: { boatGuestIdle?: true; boatEnvironments?: true } | null;
    }
  >([
    [
      guest,
      {
        entry,
        connection: { phase: guestConnected ? "connected" : "reconnecting" },
        serverConfig: configCached ? { boatGuestIdle: true } : null,
      },
    ],
    [native, { entry, connection: { phase: "connected" }, serverConfig: {} }],
  ]);
  if (controllerPaired) {
    environments.set(controller, {
      entry,
      connection: { phase: controllerPhase },
      serverConfig: configCached ? { boatEnvironments: true } : null,
    });
  }
  return environments;
}

function buildSnapshot(lifecycle: BoatServer["lifecycle"], legacy = false) {
  return AsyncResult.success({
    servers: [
      {
        managedId,
        displayName: "Scratch",
        guestEnvironmentId: guest,
        lifecycle,
        ...(legacy ? {} : { idleTimeoutSeconds: null }),
      },
    ],
  });
}

function setActive(value: boolean) {
  active.value = value;
  for (const listener of appStateChanges) listener();
}

function setPermission(allowed: boolean, waiting = false) {
  registry.set(
    session,
    AsyncResult.success(
      {
        authenticated: true,
        auth: {
          policy: "loopback-browser",
          bootstrapMethods: [],
          sessionMethods: [],
          sessionCookieName: "session",
        },
        permissions: allowed ? [AuthEnvironmentMaintainScope] : [],
      },
      { waiting },
    ),
  );
}

beforeEach(() => {
  setActive(true);
  registry.set(presentations, buildPresentations(false));
  registry.set(snapshot, buildSnapshot("stopped"));
  setPermission(true);
  run.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  alert.mockReset();
});

it("coalesces explicit intents, waits through stopping and releases only when the guest is connected and the app is active", async () => {
  registry.set(snapshot, buildSnapshot("stopping"));
  const continuation = vi.fn();
  const request = beginBoatUse(guest)!;
  void request.then(continuation);
  expect(beginBoatUse(guest)).toBe(request);
  expect(run).not.toHaveBeenCalled();

  registry.set(snapshot, buildSnapshot("stopped"));
  await Promise.resolve();
  expect(run).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledWith(
    registry,
    "wake",
    {
      environmentId: controller,
      input: { managedId, requestId: "00000000-0000-4000-8000-000000000018" },
    },
    { reportFailure: false },
  );
  registry.set(snapshot, buildSnapshot("running"));
  await Promise.resolve();
  expect(continuation).not.toHaveBeenCalled();

  setActive(false);
  registry.set(presentations, buildPresentations(true));
  await Promise.resolve();
  expect(continuation).not.toHaveBeenCalled();
  expect(run).toHaveBeenCalledTimes(1);

  setActive(true);
  expect(await request).toBe(true);
  expect(continuation).toHaveBeenCalledWith(true);
  expect(appStateChanges.size).toBe(0);
});

it("returns failure instead of releasing a queued action when the machine fails", async () => {
  const request = beginBoatUse(guest)!;
  registry.set(snapshot, buildSnapshot("failed"));
  expect(await request).toBe(false);
  expect(alert).toHaveBeenCalledWith("Could not wake Scratch", expect.any(String));
  expect(appStateChanges.size).toBe(0);
});

it("keeps a cached stopped guest's wake queued until the controller and permission are ready", async () => {
  registry.set(presentations, buildPresentations(false, true, true, "reconnecting"));
  const sent = Promise.withResolvers<void>();
  run.mockImplementationOnce(() => {
    sent.resolve();
    return Promise.resolve(AsyncResult.success(undefined));
  });
  const continuation = vi.fn();
  const request = beginBoatUse(guest)!;
  void request.then(continuation);
  await Promise.resolve();
  expect(run).not.toHaveBeenCalled();

  setPermission(true, true);
  registry.set(presentations, buildPresentations(false));
  await Promise.resolve();
  expect(run).not.toHaveBeenCalled();
  expect(continuation).not.toHaveBeenCalled();

  setPermission(true);
  await expect(Promise.race([sent.promise.then(() => true), request])).resolves.toBe(true);
  expect(run).toHaveBeenCalledExactlyOnceWith(
    registry,
    "wake",
    {
      environmentId: controller,
      input: { managedId, requestId: "00000000-0000-4000-8000-000000000018" },
    },
    { reportFailure: false },
  );
  registry.set(snapshot, buildSnapshot("running"));
  registry.set(presentations, buildPresentations(true));
  expect(await request).toBe(true);
  expect(appStateChanges.size).toBe(0);
});

it("does not send a queued wake if the controller denies maintenance permission", async () => {
  registry.set(session, AsyncResult.initial());
  const request = beginBoatUse(guest)!;
  await Promise.resolve();
  expect(run).not.toHaveBeenCalled();

  setPermission(false);
  expect(await request).toBe(false);
  expect(run).not.toHaveBeenCalled();
  expect(alert).toHaveBeenCalledWith("Could not wake Scratch", expect.any(String));
  expect(appStateChanges.size).toBe(0);
});

it("discovers an uncached stopped guest before releasing a foreground intent", async () => {
  registry.set(presentations, buildPresentations(false, true, false));
  registry.set(snapshot, AsyncResult.initial());
  const sent = Promise.withResolvers<void>();
  run.mockImplementationOnce(() => {
    sent.resolve();
    return Promise.resolve(AsyncResult.success(undefined));
  });
  const request = beginBoatUse(guest)!;
  expect(request).not.toBeNull();
  expect(beginBoatUse(guest)).toBe(request);
  registry.set(presentations, buildPresentations(false));
  expect(run).not.toHaveBeenCalled();
  registry.set(snapshot, buildSnapshot("stopped"));
  await sent.promise;
  expect(run.mock.calls[0]?.[1]).toBe("wake");
  registry.set(snapshot, buildSnapshot("running"));
  registry.set(presentations, buildPresentations(true));
  expect(await request).toBe(true);
});

it("leaves older controller rows on the existing manual resume flow", async () => {
  registry.set(snapshot, buildSnapshot("stopped", true));
  expect(beginBoatUse(guest)).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

it("bounds cold discovery for an unknown offline environment without waking it", async () => {
  vi.useFakeTimers();
  try {
    registry.set(presentations, buildPresentations(false, true, false));
    registry.set(snapshot, AsyncResult.initial());
    const request = beginBoatUse(guest)!;
    expect(request).not.toBeNull();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await request).toBe(true);
    expect(run).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("does not wake in the background when a machine finishes stopping", async () => {
  registry.set(snapshot, buildSnapshot("stopping"));
  const request = beginBoatUse(guest)!;
  setActive(false);
  registry.set(snapshot, buildSnapshot("stopped"));
  await Promise.resolve();
  expect(run).not.toHaveBeenCalled();
  setActive(true);
  await Promise.resolve();
  expect(run).toHaveBeenCalledTimes(1);
  registry.set(snapshot, buildSnapshot("running"));
  registry.set(presentations, buildPresentations(true));
  expect(await request).toBe(true);
});

it("reports presence for an actively used guest without its controller, not for inactive or unrelated environments", async () => {
  expect(beginBoatUse(native)).toBeNull();
  noteBoatActivity(native);
  noteBoatActivity(guest);
  setActive(false);
  registry.set(snapshot, buildSnapshot("running"));
  registry.set(presentations, buildPresentations(true));
  expect(await beginBoatUse(guest)).toBe(false);
  registry.set(presentations, buildPresentations(true, false));
  noteBoatActivity(guest);
  setActive(true);
  expect(run).not.toHaveBeenCalled();
  vi.spyOn(performance, "now").mockReturnValue(performance.now() + 60_000);
  try {
    noteBoatActivity(guest);
    noteBoatActivity(guest);
    expect(run).toHaveBeenCalledExactlyOnceWith(
      registry,
      "presence",
      { environmentId: guest, input: {} },
      { reportFailure: false, reportDefect: false },
    );
  } finally {
    vi.restoreAllMocks();
  }
});

it("retries exactly one definitely rejected foreground send after the stop fence clears", async () => {
  const messageId = MessageId.make("fenced");
  registry.set(snapshot, buildSnapshot("running"));
  registry.set(presentations, buildPresentations(true));
  rememberBoatSendIntent(guest, messageId, () => true);
  const wake = resolveBoatSendIntent(messageId, true)!;
  expect(wake).not.toBeNull();
  expect(resolveBoatSendIntent(messageId, true)).toBeNull();
  expect(run).not.toHaveBeenCalled();
  registry.set(snapshot, buildSnapshot("stopping"));
  registry.set(presentations, buildPresentations(false));
  registry.set(snapshot, buildSnapshot("stopped"));
  await Promise.resolve();
  expect(run.mock.calls[0]?.[1]).toBe("wake");
  registry.set(snapshot, buildSnapshot("running"));
  registry.set(presentations, buildPresentations(true));
  expect(await wake).toBe(true);
});

it("does not inherit a wake intent after an ambiguous failure or background transition", () => {
  const ambiguous = MessageId.make("ambiguous");
  const suspended = MessageId.make("suspended");
  rememberBoatSendIntent(guest, ambiguous, () => true);
  expect(resolveBoatSendIntent(ambiguous, false)).toBeNull();
  expect(resolveBoatSendIntent(ambiguous, true)).toBeNull();
  rememberBoatSendIntent(guest, suspended, () => true);
  setActive(false);
  setActive(true);
  expect(resolveBoatSendIntent(suspended, true)).toBeNull();
  expect(run).not.toHaveBeenCalled();
});
