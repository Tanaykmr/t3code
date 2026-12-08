import { RegistryProvider } from "@effect/atom-react";
import { BoatManagedId, BoatRequestId, type BoatSnapshot, EnvironmentId } from "@t3tools/contracts";
import { createBoatCreateJournal, type SavedBoatCreate } from "@t3tools/client-runtime/boat";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { setKey, setIdle, sendRequest, alert, confirm, selectDefault } = vi.hoisted(() => ({
  setKey: vi.fn(),
  setIdle: vi.fn(),
  sendRequest: vi.fn(),
  alert: vi.fn(),
  selectDefault: { value: false },
  confirm: vi.fn<(request: { message?: string; onConfirm: () => void }) => void>(({ onConfirm }) =>
    onConfirm(),
  ),
}));

vi.mock("react-native", () => ({
  Pressable: ({ children, onPress }: { children: ReactNode; onPress?: () => void }) => (
    <button onClick={onPress}>{children}</button>
  ),
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children, numberOfLines }: { children: ReactNode; numberOfLines?: number }) => (
    <span data-number-of-lines={numberOfLines}>{children}</span>
  ),
  AppTextInput: ({
    value,
    onChangeText,
  }: {
    value: string;
    onChangeText: (value: string) => void;
  }) => <input value={value} onInput={(event) => onChangeText(event.currentTarget.value)} />,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button onClick={onPress} disabled={disabled}>
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({
  alert,
  confirm,
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({
    actions,
    children,
    onPressAction,
  }: {
    actions: Array<{ id: string; title: string }>;
    children: ReactNode;
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) => (
    <>
      {children}
      {actions.map(({ id, title }) => (
        <button key={id} onClick={() => onPressAction({ nativeEvent: { event: id } })}>
          {title}
        </button>
      ))}
    </>
  ),
}));
vi.mock("../../components/ui/SecretTextInput", () => ({
  SecretTextInput: ({ onSubmitEditing }: { onSubmitEditing: (value: string) => void }) => (
    <input
      aria-label="Boat API key"
      onKeyDown={(event) => {
        if (event.key === "Enter") onSubmitEditing(event.currentTarget.value);
      }}
    />
  ),
}));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: ({
    options,
    selected,
    onSelect,
  }: {
    options: ReadonlyArray<{ value: string | number; label: string }>;
    selected: string | number;
    onSelect: (value: string | number) => void;
  }) =>
    options.map(({ value, label }) => (
      <button key={value} aria-pressed={value === selected} onClick={() => onSelect(value)}>
        {label}
      </button>
    )),
}));
vi.mock("../settings/components/SettingsSection", () => ({
  SettingsSection: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../connection/onboarding", () => ({ connectPairingCode: {} }));
vi.mock("../../lib/clock", () => ({ useNowMinuteMs: () => 0 }));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "00000000-0000-4000-8000-000000000013" }));
vi.mock("./boatPendingRequests", () => ({
  get boatCreateJournal() {
    return journal;
  },
  selectBoatCreateController: (
    entries: ReadonlyArray<{ environment: { environmentId: EnvironmentId } }>,
    _id: EnvironmentId | null,
    pending: SavedBoatCreate | null,
  ) =>
    pending === null
      ? selectDefault.value
        ? entries[0]
        : undefined
      : entries.find((entry) => entry.environment.environmentId === pending.environmentId),
  sendBoatRequest: sendRequest,
}));
vi.mock("../../state/atom-registry", () => ({
  appAtomRegistry: { get: () => privateRoute },
}));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({
    environments: [
      {
        environmentId,
        label: "Controller",
        serverConfig: { boatEnvironments: true },
        connection: { phase: "connected" },
      },
      { environmentId: guestId, label: "Guest", serverConfig: null },
    ],
  }),
}));
vi.mock("../../state/session", () => ({
  environmentSession: { preparedConnectionValueAtom: () => routeAtom },
  useEnvironmentsWithScope: () => new Set([environmentId]),
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: { boatLive: () => snapshotAtom, setBoatIdleTimeout: "set-idle" },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => (command === "set-idle" ? setIdle : setKey),
}));

import { BoatCreateSection, BoatMachinesSection, useBoatControllers } from "./BoatMachines";

let saved: ReadonlyArray<SavedBoatCreate> = [];
const journal = createBoatCreateJournal(
  async (change) => (saved = change(saved)),
  () => "Storage error",
  () => 0,
);

const environmentId = EnvironmentId.make("controller");
const guestId = EnvironmentId.make("paired-boat");
const privateRoute = Option.some({ socketUrl: "wss://controller.example/ws" });
const routeAtom = Atom.make(privateRoute);
const snapshotAtom = Atom.make(
  AsyncResult.success<BoatSnapshot>({
    account: { status: "configured", label: "Boat", environment: "existing" },
    rates: [],
    servers: [],
  }),
);

function BoatSettings({
  controllerSnapshot,
  onOpenEnvironment = () => {},
}: {
  readonly controllerSnapshot?: BoatSnapshot;
  readonly onOpenEnvironment?: (environmentId: EnvironmentId) => void;
}) {
  const boat = useBoatControllers();
  return (
    <BoatMachinesSection
      boat={
        controllerSnapshot === undefined
          ? boat
          : {
              ...boat,
              controllers: boat.controllers.map((entry) => ({
                ...entry,
                snapshot: controllerSnapshot,
              })),
            }
      }
      onOpenEnvironment={onOpenEnvironment}
    />
  );
}

it.each([false, true])("warns about automatic stop when providerStale is %s", (providerStale) => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const element = document.createElement("div");
  const root = createRoot(element);
  const controllerSnapshot: BoatSnapshot = {
    account: { status: "configured", label: "Boat" },
    rates: [],
    providerStale,
    servers: [
      {
        managedId: BoatManagedId.make("boat_machine"),
        displayName: "Test machine",
        size: "small",
        ttlSeconds: 3600,
        lifecycle: "running",
        operation: null,
        sandboxId: "bx_22222222",
        guestEnvironmentId: null,
        origin: null,
        observedPower: "running",
        observedAt: null,
        autoStopAt: "1970-01-01T00:30:00.000Z",
        retention: "unknown",
        usage: null,
        createdAt: "1970-01-01T00:00:00.000Z",
        lastStartedAt: null,
        lastStoppedAt: null,
      },
    ],
  };
  try {
    act(() =>
      root.render(
        <RegistryProvider>
          <BoatSettings controllerSnapshot={controllerSnapshot} />
        </RegistryProvider>,
      ),
    );
    const warning = Array.from(element.querySelectorAll("span")).find(
      (node) => node.textContent === "Boat data is stale. Showing last known state.",
    );
    if (providerStale) {
      expect(warning?.getAttribute("data-number-of-lines")).toBeNull();
      expect(element.textContent).not.toContain("Stops in");
    } else {
      expect(element.textContent).toContain("Stops in 30 min");
    }
    expect(element.textContent).not.toContain("Stops when idle");
    expect(element.textContent).not.toContain("Last active");
    const retentionWarning = Array.from(element.querySelectorAll("span")).find((node) =>
      node.textContent?.includes("Boat may discard the workspace at automatic stop"),
    );
    expect(retentionWarning?.getAttribute("data-number-of-lines")).toBeNull();
  } finally {
    act(() => root.unmount());
  }
});

it.each([false, true])(
  "creates with the server default or an explicit Off setting (%s)",
  async (off) => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    selectDefault.value = true;
    sendRequest.mockClear().mockResolvedValue({ ok: false, error: null });
    const element = document.createElement("div");
    const root = createRoot(element);
    const button = (label: string) =>
      Array.from(element.querySelectorAll("button")).find((node) => node.textContent === label)!;
    try {
      await act(async () =>
        root.render(
          <RegistryProvider>
            <BoatCreateSection onCreated={() => {}} />
          </RegistryProvider>,
        ),
      );
      expect(button("15 min").getAttribute("aria-pressed")).toBe("true");
      act(() => {
        const name = element.querySelector<HTMLInputElement>("input")!;
        name.value = "Scratch";
        name.dispatchEvent(new Event("input", { bubbles: true }));
      });
      if (off) act(() => button("Off").click());
      await act(async () => button("Create machine").click());
      expect(sendRequest).toHaveBeenCalledTimes(1);
      const request = sendRequest.mock.lastCall?.[0];
      expect(request.input.displayName).toBe("Scratch");
      if (off) expect(request.input.idleTimeoutSeconds).toBeNull();
      else expect(request.input).not.toHaveProperty("idleTimeoutSeconds");
    } finally {
      act(() => root.unmount());
      selectDefault.value = false;
    }
  },
);

it.each([null, 900] as const)(
  "keeps all paired machine actions reachable while editing idle timeout (%s)",
  async (idleTimeoutSeconds) => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    alert.mockClear();
    sendRequest.mockClear();
    setIdle.mockClear().mockResolvedValue(AsyncResult.success(undefined));
    const onOpenEnvironment = vi.fn();
    const managedId = BoatManagedId.make("stopped_machine");
    const lastActivityAt = "2026-12-07T16:35:00.000Z";
    const controllerSnapshot: BoatSnapshot = {
      account: { status: "configured", label: "Boat" },
      rates: [],
      servers: [
        {
          managedId,
          displayName: "Sleeping machine",
          size: "small",
          ttlSeconds: 3600,
          lifecycle: "stopped",
          operation: null,
          sandboxId: "bx_22222222",
          guestEnvironmentId: guestId,
          origin: null,
          observedPower: "stopped",
          observedAt: null,
          autoStopAt: null,
          retention: "unknown",
          usage: null,
          createdAt: "2026-12-07T00:00:00.000Z",
          lastStartedAt: null,
          lastStoppedAt: null,
          idleTimeoutSeconds,
          lastActivityAt,
        },
      ],
    };
    const element = document.createElement("div");
    const root = createRoot(element);
    const button = (label: string) =>
      Array.from(element.querySelectorAll("button")).find((node) => node.textContent === label);
    try {
      act(() =>
        root.render(
          <RegistryProvider>
            <BoatSettings
              controllerSnapshot={controllerSnapshot}
              onOpenEnvironment={onOpenEnvironment}
            />
          </RegistryProvider>,
        ),
      );
      expect(element.textContent).toContain(
        idleTimeoutSeconds === null ? "Idle stop is off" : "Stops when idle after 15 min",
      );
      const localTime = new Intl.DateTimeFormat("en", {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(Date.parse(lastActivityAt));
      expect(element.textContent).toContain(`Last active ${localTime}`);
      expect(button("Resume")).toBeDefined();
      expect(button("Delete")).toBeDefined();
      act(() => button("Manage Sleeping machine")!.click());
      expect(onOpenEnvironment).toHaveBeenCalledExactlyOnceWith(guestId);
      act(() => button("Idle timeout")!.click());
      const idleOption = Array.from(element.querySelectorAll("button")).find(
        (node) => node.textContent === (idleTimeoutSeconds === null ? "Off" : "15 min"),
      );
      expect(idleOption?.getAttribute("aria-pressed")).toBe("true");
      const fiveMinutes = Array.from(element.querySelectorAll("button")).find(
        (node) => node.textContent === "5 min",
      );
      await act(async () => fiveMinutes!.click());
      expect(setIdle).toHaveBeenCalledExactlyOnceWith({
        environmentId,
        input: { managedId, idleTimeoutSeconds: 300 },
      });
      expect(sendRequest).not.toHaveBeenCalled();
      expect(alert).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
    }
  },
);

it("requires confirmation to discard a create for the removed controller", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  confirm.mockImplementationOnce(() => {});
  await journal.submit(
    {
      kind: "create",
      environmentId: EnvironmentId.make("removed-controller"),
      input: {
        requestId: BoatRequestId.make("00000000-0000-4000-8000-000000000011"),
        displayName: "Scratch",
        size: "small",
        ttlSeconds: 3600,
      },
    },
    false,
    async () => ({ ok: false, error: null, answered: false }),
  );
  const element = document.createElement("div");
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(
        <RegistryProvider>
          <BoatCreateSection onCreated={() => {}} />
        </RegistryProvider>,
      ),
    );
    act(() => element.querySelector("button")!.click());
    const prompt = confirm.mock.lastCall?.[0];
    expect(prompt?.message).toContain("may already exist and incur charges");
    expect(saved).toHaveLength(1);

    await act(async () => prompt?.onConfirm());
    expect(saved).toEqual([]);
    expect(element.querySelector("button")).toBeNull();
  } finally {
    act(() => root.unmount());
  }
});

it("replaces a configured key and can remove it once no machines remain", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setKey
    .mockReset()
    .mockResolvedValueOnce(AsyncResult.success({ status: "configured" }))
    .mockResolvedValueOnce(AsyncResult.success({ status: "missing" }));
  const element = document.createElement("div");
  const root = createRoot(element);
  try {
    act(() =>
      root.render(
        <RegistryProvider>
          <BoatSettings />
        </RegistryProvider>,
      ),
    );
    const button = (label: string) =>
      Array.from(element.querySelectorAll("button")).find((node) => node.textContent === label);
    expect(button("Replace key")).toBeDefined();
    act(() => button("Replace key")!.click());

    const apiKeyInput = element.querySelector<HTMLInputElement>(
      'input[aria-label="Boat API key"]',
    )!;
    const syntheticInput = "test-only input";
    apiKeyInput.value = syntheticInput;
    await act(async () => {
      apiKeyInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(setKey).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { apiKey: syntheticInput, environment: "existing" },
    });
    expect(element.contains(apiKeyInput)).toBe(false);

    expect(button("Remove key")).toBeDefined();
    await act(async () => button("Remove key")!.click());
    expect(setKey).toHaveBeenNthCalledWith(2, { environmentId, input: { apiKey: null } });
  } finally {
    act(() => root.unmount());
  }
});
