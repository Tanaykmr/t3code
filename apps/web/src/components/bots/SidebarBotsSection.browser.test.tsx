import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentBot } from "@t3tools/client-runtime/state/bots";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { BotId, EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { serverEnvironment } from "../../state/server";
import { makeThreadFixture } from "../../test-fixtures";
import { SidebarBotsSection } from "./SidebarBotsSection";

const mocks = vi.hoisted(() => ({
  environmentIds: [] as ReadonlyArray<EnvironmentId>,
  bots: [] as ReadonlyArray<EnvironmentBot>,
  threads: [] as ReadonlyArray<EnvironmentThreadShell>,
  openBotEditor: vi.fn(),
  openBotRoomEditor: vi.fn(),
}));

vi.mock("../../state/bots", () => ({
  useBotEnvironmentIds: () => mocks.environmentIds,
  useEnvironmentBots: () => mocks.bots,
  useEnvironmentBotRooms: () => [],
}));

vi.mock("../../state/entities", () => ({
  useQuietThreadShell: () => null,
  useQuietThreadShells: () => mocks.threads,
}));

vi.mock("../../state/threads", () => {
  const family = Atom.make(AsyncResult.success({ snapshotSequence: 1, threads: [] }));
  return { threadFamilies: { familyAtom: () => family, mount: () => () => {} } };
});

vi.mock("../../connection/catalog", () => ({
  environmentCatalog: {
    catalogValueAtom: Atom.make({
      entries: new Map([
        [EnvironmentId.make("local"), { target: { label: "Local" } }],
        [EnvironmentId.make("build"), { target: { label: "Build server" } }],
      ]),
    }),
  },
}));

vi.mock("../../state/server", () => {
  const permissionAtom = Atom.family((_id: EnvironmentId) => Atom.make(false));
  return {
    serverEnvironment: {
      createBot: { permissionAtom },
      createBotRoom: { permissionAtom },
    },
  };
});

vi.mock("./BotEditorDialog", () => ({ openBotEditor: mocks.openBotEditor }));
vi.mock("./BotRoomDialog", () => ({ openBotRoomEditor: mocks.openBotRoomEditor }));

const local = EnvironmentId.make("local");
const build = EnvironmentId.make("build");

function setup(
  environmentIds: ReadonlyArray<EnvironmentId>,
  writable: ReadonlyArray<EnvironmentId>,
) {
  mocks.environmentIds = environmentIds;
  const registry = AtomRegistry.make();
  for (const id of writable) {
    registry.set(serverEnvironment.createBot.permissionAtom(id) as Atom.Writable<boolean>, true);
  }
  mocks.openBotEditor.mockClear();
  mocks.openBotRoomEditor.mockClear();
  return {
    registry,
    [Symbol.dispose]: () => registry.dispose(),
  };
}

it.each([false, true])(
  "routes creation to the selected environment when the first host is writable=%s",
  async (localWritable) => {
    using fixture = setup([local, build], localWritable ? [local, build] : [build]);
    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarBotsSection routeThreadKey={null} />
      </RegistryContext.Provider>,
    );
    for (const [label, openEditor] of [
      ["New bot", mocks.openBotEditor],
      ["New room", mocks.openBotRoomEditor],
    ] as const) {
      await screen.getByRole("button", { name: label }).click();
      const localOption = page.getByRole("menuitem", { name: "Local" });
      if (localWritable) {
        await expect.element(localOption).toBeVisible();
      } else {
        await expect.element(localOption).not.toBeInTheDocument();
      }
      await page.getByRole("menuitem", { name: "Build server" }).click();
      expect(openEditor).toHaveBeenCalledExactlyOnceWith({ mode: "create", environmentId: build });
    }
  },
);

it("opens both editors directly when there is one environment", async () => {
  using fixture = setup([local], [local]);
  await using screen = await render(
    <RegistryContext.Provider value={fixture.registry}>
      <SidebarBotsSection routeThreadKey={null} />
    </RegistryContext.Provider>,
  );
  await screen.getByRole("button", { name: "New bot" }).click();
  await screen.getByRole("button", { name: "New room" }).click();
  expect(mocks.openBotEditor).toHaveBeenCalledExactlyOnceWith({
    mode: "create",
    environmentId: local,
  });
  expect(mocks.openBotRoomEditor).toHaveBeenCalledExactlyOnceWith({
    mode: "create",
    environmentId: local,
  });
});

it("reveals five child rows, supports keyboard navigation, and remembers collapse on remount", async () => {
  using fixture = setup([local], []);
  const date = "2026-01-01T00:00:00.000Z";
  const dm = ThreadId.make("atlas-dm");
  const projectId = makeThreadFixture().projectId;
  mocks.bots = [
    {
      environmentId: local,
      bot: {
        id: BotId.make("atlas-test"),
        name: "Atlas",
        title: "",
        avatar: "bot",
        persona: "",
        personaRevision: 1,
        dmThreadId: dm,
        peerThreadId: null,
        projectId,
        allowedProjectIds: [],
        createdAt: date,
        updatedAt: date,
        archivedAt: null,
      },
    },
  ];
  mocks.threads = Array.from({ length: 7 }, (_, index) => {
    const thread = makeThreadFixture({
      environmentId: local,
      id: ThreadId.make(`task-${index + 1}`),
      title: `Task ${index + 1}`,
      lineage: { rootThreadId: dm, parentThreadId: dm, relationshipToParent: "subagent" },
      latestRun: {
        runId: RunId.make(`run-${index}`),
        status: "completed",
        requestedAt: date,
        startedAt: date,
        completedAt: `2026-01-01T00:00:0${index}.000Z`,
        assistantMessageId: null,
      },
    });
    return { ...thread, source: { ...thread.source, creationSource: "mcp" } };
  });
  const section = (
    <RegistryContext.Provider value={fixture.registry}>
      <SidebarBotsSection routeThreadKey={null} />
    </RegistryContext.Provider>
  );
  const chevronName = "Threads started by Atlas";
  await using screen = await render(section);
  const chevron = screen.getByRole("button", { name: chevronName });
  const bot = screen.getByRole("link", { name: "Atlas" });
  await expect.element(chevron).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByText("Task 7")).not.toBeInTheDocument();
  (bot.element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(chevron).toHaveAttribute("aria-expanded", "true");
  const newest = screen.getByRole("link", { name: /Task 7/ });
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(newest).toHaveFocus();
  expect(newest.element().textContent).toContain("Done");
  expect(newest.element().textContent).toContain("Unread");
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(bot).toHaveFocus();
  await expect.element(screen.getByText("Task 3")).toBeVisible();
  await expect.element(screen.getByText("Task 2")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Show 2 more" }));
  await expect.element(screen.getByText("Task 1")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Show less" }));
  await expect.element(screen.getByText("Task 2")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Show 2 more" }));
  (bot.element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowLeft}{ArrowDown}");
  await expect.element(chevron).toHaveAttribute("aria-expanded", "false");
  await expect.element(bot).toHaveFocus();
  await expect.element(screen.getByText("Task 7")).not.toBeInTheDocument();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(screen.getByRole("button", { name: "Show 2 more" })).toBeVisible();
  await screen.unmount();
  await using restored = await render(section);
  const restoredChevron = restored.getByRole("button", { name: chevronName });
  await expect.element(restoredChevron).toHaveAttribute("aria-expanded", "true");
  await userEvent.click(restoredChevron);
  await restored.unmount();
  await using collapsed = await render(section);
  await expect
    .element(collapsed.getByRole("button", { name: chevronName }))
    .toHaveAttribute("aria-expanded", "false");
});
