import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  BoatManagedId,
  EnvironmentId,
  type BoatCreateInput,
  type BoatSnapshot,
} from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { type EnvironmentPresentation } from "../state/environments";
import { NewBoatMachineDialog, useBoatMachinePicker } from "./BoatMachinePicker";
import { BranchToolbarEnvironmentSelector } from "./BranchToolbarEnvironmentSelector";
import { SharedTooltipProvider } from "./ui/shared-tooltip";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  environmentChange: vi.fn(),
  canManage: true,
}));

const owner = EnvironmentId.make("boat-picker-controller");
const running = EnvironmentId.make("running");
const stopped = EnvironmentId.make("stopped");
const created = EnvironmentId.make("new");
const createId = BoatManagedId.make("new-machine");
const option = (environmentId: EnvironmentId, label: string) => ({
  environmentId,
  projectId: null,
  label,
  isPrimary: environmentId === owner,
  machine: "server" as const,
});
const machine = (
  name: string,
  lifecycle: BoatSnapshot["servers"][number]["lifecycle"],
  id: EnvironmentId | null,
  managedId = BoatManagedId.make(name),
): BoatSnapshot["servers"][number] => ({
  managedId,
  displayName: name,
  size: "small",
  ttlSeconds: 3600,
  lifecycle,
  operation: null,
  sandboxId: "bx_22222222",
  guestEnvironmentId: id,
  origin: id === null ? null : `https://${id}.example.com`,
  observedPower: lifecycle === "running" ? "running" : lifecycle === "stopped" ? "stopped" : null,
  observedAt: null,
  autoStopAt: null,
  retention: "available",
  usage: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  lastStartedAt: null,
  lastStoppedAt: null,
});

vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({ environments: useAtomValue(environmentsAtom) })) as never,
}));
vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentsWithScope: (environments, scope) =>
    new Set(
      scope === "environment:maintain" && mocks.canManage
        ? environments.map(({ environmentId }) => environmentId)
        : [],
    ),
}));
vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    primaryServerKeybindingsAtom: Atom.make([]),
    serverEnvironment: {
      ...actual.serverEnvironment,
      boatLive: (() => liveSnapshot) as never,
    },
  };
});
vi.mock(import("../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((_command: unknown, options?: { label?: string }) =>
    options?.label === "boat create" ? mocks.create : vi.fn()) as never,
}));

const liveSnapshot = Atom.make<AsyncResult.AsyncResult<BoatSnapshot, never>>(AsyncResult.initial());
const environmentsAtom = Atom.make<ReadonlyArray<EnvironmentPresentation>>([]);
const controller = {
  environmentId: owner,
  label: "Local",
  entry: { enabled: true },
  serverConfig: { boatEnvironments: true },
  connection: { phase: "connected" },
} as EnvironmentPresentation;
const guest = (id: EnvironmentId, phase = "connected") =>
  ({
    environmentId: id,
    entry: { enabled: true },
    serverConfig: { boatGuestIdle: true },
    connection: { phase },
  }) as EnvironmentPresentation;
const title = "New Boat machine…";
const pickerTrigger = () => page.getByRole("combobox", { name: "Run on" });

function Picker() {
  const [environmentId, setEnvironmentId] = useState(owner);
  const environments = useAtomValue(environmentsAtom);
  const options = [
    option(owner, "Local"),
    ...environments
      .filter((entry) => entry.environmentId !== owner)
      .map((entry) => option(entry.environmentId, entry.environmentId)),
  ];
  const picker = useBoatMachinePicker({
    draftId: "boat-picker-draft",
    environmentId,
    project: null,
    scratch: true,
    availableEnvironments: options,
    onEnvironmentChange: (id) => {
      mocks.environmentChange(id);
      setEnvironmentId(id);
    },
  });
  return (
    <>
      <input aria-label="Draft prompt" />
      <BranchToolbarEnvironmentSelector
        envLocked={false}
        environmentId={environmentId}
        availableEnvironments={options}
        boatPicker={picker}
        onEnvironmentChange={setEnvironmentId}
      />
      {picker.dialogOpen && <NewBoatMachineDialog picker={picker} scratch />}
    </>
  );
}

const app = (registry: AtomRegistry.AtomRegistry) => (
  <RegistryContext.Provider value={registry}>
    <SharedTooltipProvider>
      <Picker />
    </SharedTooltipProvider>
  </RegistryContext.Provider>
);

function setup({ configured = true, canManage = true } = {}) {
  mocks.canManage = canManage;
  mocks.create.mockReset();
  mocks.environmentChange.mockReset();
  const registry = AtomRegistry.make();
  registry.set(environmentsAtom, [controller, guest(running), guest(stopped, "offline")]);
  registry.set(
    liveSnapshot,
    AsyncResult.success({
      account: configured
        ? { status: "configured", label: "Boat" }
        : { status: "missing", label: null },
      rates: [{ size: "small", usdPerHour: 0.018, asOf: "2026-11-01T00:00:00.000Z" }],
      servers: [
        machine("Build box", "running", running),
        machine("Sleep box", "stopped", stopped),
        machine("Fresh box", "provisioning", null),
      ],
    }),
  );
  return { registry, view: () => app(registry), [Symbol.dispose]: () => registry.dispose() };
}

it("lists running, stopped and creating Boat machines in the environment picker", async () => {
  using fixture = setup();
  await using screen = await render(fixture.view());
  await pickerTrigger().click();
  await expect.element(page.getByRole("option", { name: /Build box.*Running/ })).toBeEnabled();
  await expect.element(page.getByRole("option", { name: /Fresh box.*Creating…/ })).toBeDisabled();
  await page.getByRole("option", { name: /Sleep box.*Stopped/ }).click();
  await expect
    .element(screen.getByRole("combobox", { name: "Run on" }))
    .toHaveTextContent("Sleep box");
  expect(mocks.environmentChange).toHaveBeenCalledExactlyOnceWith(stopped);
});

it("creates from the picker and selects only once the guest is running and connected", async () => {
  using fixture = setup();
  mocks.create.mockImplementation(async ({ input }: { input: BoatCreateInput }) =>
    AsyncResult.success({ managedId: createId, requestId: input.requestId, kind: "create" }),
  );
  await using screen = await render(fixture.view());
  const prompt = screen.getByRole("textbox", { name: "Draft prompt" });
  await prompt.fill("Keep this prompt");
  await pickerTrigger().click();
  await userEvent.keyboard("{End}{Enter}");
  const dialog = page.getByRole("dialog", { name: "New Boat machine" });
  await expect.element(dialog.getByText(/list price, billed by Boat/)).toBeVisible();
  await dialog.getByRole("textbox", { name: "Name" }).fill("My new box");
  await dialog.getByRole("button", { name: "Create machine" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith({
    environmentId: owner,
    input: {
      requestId: expect.any(String),
      displayName: "My new box",
      size: "small",
      ttlSeconds: 3600,
    },
  });
  fixture.registry.set(
    liveSnapshot,
    AsyncResult.success({
      account: { status: "configured", label: "Boat" },
      rates: [],
      servers: [machine("My new box", "running", created, createId)],
    }),
  );
  await screen.rerender(fixture.view());
  expect(mocks.environmentChange).not.toHaveBeenCalled();
  fixture.registry.set(environmentsAtom, [controller, guest(created)]);
  await expect.element(pickerTrigger()).toHaveTextContent("My new box");
  expect(mocks.environmentChange).toHaveBeenCalledExactlyOnceWith(created);
  await expect.element(prompt).toHaveValue("Keep this prompt");
});

it("hides Boat rows and creation when the controller has no configured key", async () => {
  using fixture = setup({ configured: false });
  await using screen = await render(fixture.view());
  await screen.getByRole("combobox", { name: "Run on" }).click();
  await expect.element(page.getByRole("option", { name: "Local" })).toBeVisible();
  expect(page.getByRole("option", { name: title }).query()).toBeNull();
  expect(page.getByText("Boat machines").query()).toBeNull();
  expect(page.getByText("Sleep box").query()).toBeNull();
  await expect.element(page.getByRole("option", { name: "running" })).toBeEnabled();
});

it("keeps a directly paired guest selectable without a controller connection", async () => {
  using fixture = setup();
  fixture.registry.set(environmentsAtom, [guest(running)]);
  await using screen = await render(fixture.view());
  await screen.getByRole("combobox", { name: "Run on" }).click();
  await page.getByRole("option", { name: "running" }).click();
  await expect.element(pickerTrigger()).toHaveTextContent("running");
  expect(page.getByText("Boat machines").query()).toBeNull();
});

it("does not offer creation or waking a stopped machine without maintenance access", async () => {
  using fixture = setup({ canManage: false });
  await using screen = await render(fixture.view());
  await screen.getByRole("combobox", { name: "Run on" }).click();
  await expect.element(page.getByRole("option", { name: /Build box.*Running/ })).toBeEnabled();
  await expect.element(page.getByRole("option", { name: /Sleep box.*Stopped/ })).toBeDisabled();
  expect(page.getByRole("option", { name: title }).query()).toBeNull();
});
