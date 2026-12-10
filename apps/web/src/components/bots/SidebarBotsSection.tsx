import { useAtomValue } from "@effect/atom-react";
import { Link, useLocation } from "@tanstack/react-router";
import { connectionCatalogDisplayUrl } from "@t3tools/client-runtime/connection";
import { type EnvironmentBot, botActivity } from "@t3tools/client-runtime/state/bots";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { type ThreadFamilyRead, threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  Clock3Icon,
  MessagesSquareIcon,
  PlayIcon,
  PlusIcon,
} from "lucide-react";
import { part, plural, T, useGT } from "gt-react";
import { memo, useEffect, useState } from "react";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../../connection/catalog";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { attachSidebarTree } from "../../lib/sidebarTree";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useBotEnvironmentIds, useEnvironmentBotRooms, useEnvironmentBots } from "../../state/bots";
import { useQuietThreadShell, useQuietThreadShells } from "../../state/entities";
import { threadFamilies } from "../../state/threads";
import { serverEnvironment } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { BotAvatarIcon } from "./BotAvatarIcon";
import { openBotEditor } from "./BotEditorDialog";
import { openBotRoomEditor } from "./BotRoomDialog";
import {
  BOT_THREAD_PREVIEW_COUNT,
  type BotThreadRow,
  botThreadParents,
  indexBotThreads,
} from "./sidebarBotThreads";
import { RelativeTimeLabel } from "../sidebar/RelativeTimeLabel";

const BOTS_ROW = "section:bots";
const ARCHIVED_BOTS_ROW = "section:archived-bots";
const NO_THREADS: ReadonlyArray<BotThreadRow> = [];
const NO_PARENTS: ReadonlyArray<ThreadId> = [];

const botThreadFamilies = Atom.family((scope: string) => {
  const [environmentId, parents] = JSON.parse(scope) as [EnvironmentId, ReadonlyArray<ThreadId>];
  return {
    reads: Atom.make((get) =>
      parents.map((id) => threadFamilyRead(get(threadFamilies.familyAtom(environmentId, id)))),
    ),
    mount: () => {
      const releases = parents.map((id) =>
        threadFamilies.mount(appAtomRegistry, environmentId, id),
      );
      return () => releases.forEach((release) => release());
    },
    retry: (reads: ReadonlyArray<ThreadFamilyRead>) => {
      for (const [index, id] of parents.entries()) {
        if (reads[index] === "failed") threadFamilies.refresh(appAtomRegistry, environmentId, id);
      }
    },
  };
});

function attachBotsTree(node: HTMLElement | null) {
  return attachSidebarTree(node, BOTS_ROW);
}

export function SidebarBotsSection(props: { readonly routeThreadKey: string | null }) {
  const gt = useGT();
  const bots = useEnvironmentBots();
  const rooms = useEnvironmentBotRooms();
  const threads = useQuietThreadShells();
  const [collapsed, setCollapsed] = useLocalStorage(
    "t3code:sidebar-bots-collapsed",
    false,
    Schema.Boolean,
  );
  const environmentIds = useBotEnvironmentIds();
  const [archivedOpen, setArchivedOpen] = useState(false);
  const active = bots.filter((entry) => entry.bot.archivedAt === null);
  const archived = bots.filter((entry) => entry.bot.archivedAt !== null);
  const parentsByBot = botThreadParents(bots, rooms);
  const childrenByBot =
    collapsed || bots.length === 0 ? null : indexBotThreads(parentsByBot, bots, threads);
  const renderBot = (entry: EnvironmentBot) => {
    const key = `${entry.environmentId}:${entry.bot.id}`;
    return (
      <SidebarBotRow
        key={key}
        botKey={key}
        entry={entry}
        parents={parentsByBot.get(key) ?? NO_PARENTS}
        threads={childrenByBot?.get(key) ?? NO_THREADS}
        routeThreadKey={props.routeThreadKey}
      />
    );
  };
  if (environmentIds.length === 0) return null;
  return (
    <section aria-label={gt`Bots`} className="mb-2" ref={attachBotsTree}>
      <div className="group/bots-header relative flex h-8 items-center">
        <button
          type="button"
          data-sidebar-row={BOTS_ROW}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
          className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left text-xs font-medium text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <T>Bots</T>
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 shrink-0 transition-transform", collapsed && "-rotate-90")}
          />
        </button>
        <NewBotResourceButton kind="bot" environmentIds={environmentIds} />
      </div>
      {collapsed ? null : (
        <ul className="flex flex-col gap-px">
          {active.map(renderBot)}
          {active.length === 0 ? (
            <li className="px-(--sidebar-row-content-inset) py-1 text-xs text-sidebar-muted-foreground">
              <T>No bots yet.</T>
            </li>
          ) : null}
          {archived.length > 0 ? (
            <li className="list-none">
              <button
                type="button"
                data-sidebar-row={ARCHIVED_BOTS_ROW}
                aria-expanded={archivedOpen}
                onClick={() => setArchivedOpen(!archivedOpen)}
                className="flex h-7 w-full items-center gap-1.5 rounded-md px-(--sidebar-row-content-inset) text-left text-xs text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                {gt`Archived · ${{ count: String(archived.length) }}`}
              </button>
            </li>
          ) : null}
          {archivedOpen ? archived.map(renderBot) : null}
        </ul>
      )}
      {collapsed ? null : <SidebarRooms environmentIds={environmentIds} />}
    </section>
  );
}

/** Rooms sit under the bots: shared chats where @-chips pick who answers. */
function SidebarRooms(props: { readonly environmentIds: ReadonlyArray<EnvironmentId> }) {
  const gt = useGT();
  const pathname = useLocation({ select: (location) => location.pathname });
  const rooms = useEnvironmentBotRooms();
  const shown = rooms.filter((entry) => entry.room.archivedAt === null);
  const archived = rooms.length - shown.length;
  return (
    <div className="mt-1">
      <div className="flex h-7 items-center">
        <span className="flex-1 px-(--sidebar-row-content-inset) text-xs text-sidebar-muted-foreground">
          <T>Rooms</T>
        </span>
        <NewBotResourceButton kind="room" environmentIds={props.environmentIds} />
      </div>
      <ul className="flex flex-col gap-px">
        {[...shown, ...rooms.filter((entry) => entry.room.archivedAt !== null)].map((entry) => {
          const href = `/rooms/${entry.environmentId}/${entry.room.id}`;
          const isActive = pathname === href;
          const count = entry.room.memberBotIds.length;
          return (
            <li key={href} className="list-none">
              <Link
                to="/rooms/$environmentId/$roomId"
                params={{ environmentId: entry.environmentId, roomId: entry.room.id }}
                data-sidebar-row={href}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-md px-(--sidebar-row-content-inset) py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  isActive
                    ? "bg-sidebar-row-active text-sidebar-foreground"
                    : "text-sidebar-foreground hover:bg-sidebar-row-hover",
                  entry.room.archivedAt !== null && !isActive && "text-sidebar-muted-foreground",
                )}
              >
                <MessagesSquareIcon
                  aria-hidden
                  strokeWidth={1.75}
                  className="size-4 shrink-0 text-(--sidebar-icon-color)"
                />
                <span className="min-w-0 flex-1 truncate">{entry.room.name}</span>
                <span className="shrink-0 text-xs text-sidebar-muted-foreground">
                  {entry.room.archivedAt !== null
                    ? gt`Archived`
                    : gt`${plural(
                        { count },
                        { one: part`${{ count }} bot`, other: part`${{ count }} bots` },
                      )}`}
                </span>
              </Link>
            </li>
          );
        })}
        {rooms.length === 0 || (shown.length === 0 && archived === 0) ? (
          <li className="px-(--sidebar-row-content-inset) py-1 text-xs text-sidebar-muted-foreground">
            <T>No rooms yet.</T>
          </li>
        ) : null}
      </ul>
    </div>
  );
}

const creationEnvironmentIdsAtom = Atom.family((ids: ReadonlyArray<EnvironmentId>) =>
  Atom.make((get) => ({
    bot: ids.filter((id) => get(serverEnvironment.createBot.permissionAtom(id))),
    room: ids.filter((id) => get(serverEnvironment.createBotRoom.permissionAtom(id))),
  })),
);

function NewBotResourceButton(props: {
  readonly kind: "bot" | "room";
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
}) {
  const gt = useGT();
  const { entries } = useAtomValue(environmentCatalog.catalogValueAtom);
  const { kind, environmentIds } = props;
  const writable = useAtomValue(creationEnvironmentIdsAtom(environmentIds))[kind];
  const label = kind === "bot" ? gt`New bot` : gt`New room`;
  const openEditor = kind === "bot" ? openBotEditor : openBotRoomEditor;
  const canCreate = writable.length > 0;
  if (kind === "bot" && !canCreate) return null;
  const chooseEnvironment = environmentIds.length > 1 && canCreate;
  const [firstWritable] = writable;
  const button = (
    <Button
      size="icon-xs"
      variant="ghost-muted"
      aria-label={label}
      disabled={!canCreate}
      onClick={
        chooseEnvironment || firstWritable === undefined
          ? undefined
          : () => openEditor({ mode: "create", environmentId: firstWritable })
      }
    >
      <PlusIcon aria-hidden />
    </Button>
  );
  const trigger = chooseEnvironment ? <MenuTrigger render={button} /> : button;
  const action =
    kind === "bot" ? (
      <Tooltip>
        <TooltipTrigger render={trigger} />
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
    ) : (
      trigger
    );
  if (!chooseEnvironment) return action;
  return (
    <Menu>
      {action}
      <MenuPopup align="end" aria-label={label}>
        {writable.map((environmentId) => {
          const environment = entries.get(environmentId);
          const name = environment?.target.label ?? environmentId;
          const sharedName = writable.some(
            (id) => id !== environmentId && entries.get(id)?.target.label === name,
          );
          const detail =
            sharedName && environment !== undefined
              ? (connectionCatalogDisplayUrl(environment) ?? environmentId)
              : null;
          return (
            <MenuItem
              key={environmentId}
              onClick={() => openEditor({ mode: "create", environmentId })}
            >
              {name}
              {detail === null ? null : (
                <span className="text-xs text-muted-foreground">{detail}</span>
              )}
            </MenuItem>
          );
        })}
      </MenuPopup>
    </Menu>
  );
}

const SidebarBotRow = memo(function SidebarBotRow(props: {
  readonly entry: EnvironmentBot;
  readonly botKey: string;
  readonly parents: ReadonlyArray<ThreadId>;
  readonly threads: ReadonlyArray<BotThreadRow>;
  readonly routeThreadKey: string | null;
}) {
  const gt = useGT();
  const { environmentId, bot } = props.entry;
  const ref = scopeThreadRef(environmentId, bot.dmThreadId);
  const shell = useQuietThreadShell(ref);
  const activity = botActivity(shell);
  const isActive = props.routeThreadKey === scopedThreadKey(ref);
  const rowId = `bot:${props.botKey}`;
  const [expanded, setExpanded] = useLocalStorage(
    `t3code:sidebar-bot-threads-expanded:${props.botKey}`,
    false,
    Schema.Boolean,
  );
  return (
    <Collapsible open={expanded} onOpenChange={setExpanded} render={<li className="list-none" />}>
      <div className="relative">
        <Link
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(ref)}
          aria-current={isActive ? "page" : undefined}
          data-sidebar-row={rowId}
          data-sidebar-parent={bot.archivedAt === null ? BOTS_ROW : ARCHIVED_BOTS_ROW}
          className={cn(
            "flex w-full items-center gap-2.5 rounded-md px-(--sidebar-row-content-inset) py-1.5 text-left outline-none before:w-2 before:shrink-0 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            isActive
              ? "bg-sidebar-row-active text-sidebar-foreground"
              : "text-sidebar-foreground hover:bg-sidebar-row-hover",
            bot.archivedAt !== null && !isActive && "text-sidebar-muted-foreground",
          )}
        >
          <BotAvatarIcon
            avatar={bot.avatar}
            className="size-4 shrink-0 text-(--sidebar-icon-color)"
          />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-medium">{bot.name}</span>
            {bot.title === "" ? null : (
              <span className="truncate text-xs text-sidebar-muted-foreground">{bot.title}</span>
            )}
          </span>
          {activity === "idle" ? null : (
            <span
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                activity === "unread" ? "bg-primary" : "bg-sidebar-muted-foreground/60",
              )}
            >
              <span className="sr-only">
                {activity === "unread" ? gt`, unread reply` : gt`, working`}
              </span>
            </span>
          )}
        </Link>
        <CollapsibleTrigger
          aria-label={gt`Threads started by ${{ name: bot.name }}`}
          data-sidebar-action-for={rowId}
          className="absolute left-0 top-1/2 grid h-6 w-[calc(var(--sidebar-row-content-inset)+--spacing(4))] -translate-y-1/2 place-items-center rounded-md text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronDownIcon aria-hidden className={cn("size-3", !expanded && "-rotate-90")} />
        </CollapsibleTrigger>
      </div>
      <CollapsiblePanel inert={!expanded} motion="fall">
        <SidebarBotThreadList {...props} environmentId={environmentId} parentRowId={rowId} />
      </CollapsiblePanel>
    </Collapsible>
  );
});

function SidebarBotThreadList(props: {
  readonly environmentId: EnvironmentId;
  readonly parentRowId: string;
  readonly parents: ReadonlyArray<ThreadId>;
  readonly threads: ReadonlyArray<BotThreadRow>;
  readonly routeThreadKey: string | null;
}) {
  const gt = useGT();
  const [showAll, setShowAll] = useState(false);
  const families = botThreadFamilies(JSON.stringify([props.environmentId, props.parents]));
  const familyReads = useAtomValue(families.reads);
  const loading = familyReads.includes("pending");
  const failed = familyReads.includes("failed");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retains registry entries for families with idle subagents while this bot's list is mounted
  useEffect(() => families.mount(), [families]);
  const hiddenCount = Math.max(0, props.threads.length - BOT_THREAD_PREVIEW_COUNT);
  const renderThread = (item: BotThreadRow) => (
    <SidebarBotThreadLink
      key={item.thread.id}
      item={item}
      routeThreadKey={props.routeThreadKey}
      parentRowId={props.parentRowId}
    />
  );
  return (
    <Collapsible
      open={showAll}
      render={<ul className="ml-[calc(var(--sidebar-row-content-inset)+--spacing(3.5))]" />}
    >
      {!failed && props.threads.length === 0 ? (
        <li className="px-2 py-1 text-xs text-sidebar-muted-foreground">
          {loading ? gt`Loading…` : gt`No delegated threads yet.`}
        </li>
      ) : null}
      {props.threads.slice(0, BOT_THREAD_PREVIEW_COUNT).map(renderThread)}
      {hiddenCount > 0 ? (
        <>
          <CollapsiblePanel render={<li className="list-none" />} inert={!showAll} motion="fall">
            <ul>{props.threads.slice(BOT_THREAD_PREVIEW_COUNT).map(renderThread)}</ul>
          </CollapsiblePanel>
          <li>
            <button
              type="button"
              data-sidebar-row={`${props.parentRowId}:more`}
              data-sidebar-parent={props.parentRowId}
              onClick={() => setShowAll((value) => !value)}
              className="w-full rounded-md px-2 py-1 text-left text-xs text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {showAll ? gt`Show less` : gt`Show ${{ count: hiddenCount }} more`}
            </button>
          </li>
        </>
      ) : null}
      {failed ? (
        <li>
          <button
            type="button"
            data-sidebar-row={`${props.parentRowId}:retry`}
            data-sidebar-parent={props.parentRowId}
            onClick={() => families.retry(familyReads)}
            className="w-full rounded-md px-2 py-1 text-left text-xs text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <T>Retry loading delegated threads</T>
          </button>
        </li>
      ) : null}
    </Collapsible>
  );
}

function SidebarBotThreadLink(props: {
  readonly item: BotThreadRow;
  readonly routeThreadKey: string | null;
  readonly parentRowId: string;
}) {
  const gt = useGT();
  const { thread, timestamp } = props.item;
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const threadKey = scopedThreadKey(ref);
  const isActive = props.routeThreadKey === threadKey;
  const status = resolveThreadListStatus(thread);
  const running = status === "working" || status === "preparing";
  const waiting =
    status === "input" ||
    status === "approval" ||
    status === "request" ||
    (status === "waiting" &&
      (thread.blockedOnThreadWait === true || thread.pendingBackgroundTasks.length > 0));
  const failed = status === "failed" || status === "limited";
  const disconnected = status === "offline" || status === "connecting" || status === "reconnecting";
  const StatusIcon = running
    ? PlayIcon
    : waiting || disconnected
      ? Clock3Icon
      : failed
        ? CircleAlertIcon
        : CheckIcon;
  const statusLabel = running
    ? gt`Running`
    : waiting
      ? gt`Waiting`
      : failed
        ? gt`Failed`
        : status === "offline"
          ? gt`Offline`
          : status === "connecting"
            ? gt`Connecting…`
            : status === "reconnecting"
              ? gt`Reconnecting…`
              : gt`Done`;
  const unread = !isActive && botActivity(thread) === "unread";
  return (
    <li>
      <SharedTooltipTrigger
        side="right"
        label={
          <>
            <div>{thread.title}</div>
            <div className="opacity-70">{statusLabel}</div>
          </>
        }
        render={
          <Link
            to="/$environmentId/$threadId"
            params={buildThreadRouteParams(ref)}
            aria-current={isActive ? "page" : undefined}
            data-sidebar-row={threadKey}
            data-sidebar-parent={props.parentRowId}
            className={cn(
              "flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              isActive
                ? "bg-sidebar-row-active text-sidebar-foreground"
                : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
              unread && "font-medium text-sidebar-foreground",
            )}
          />
        }
      >
        <span className="shrink-0">
          <StatusIcon
            aria-hidden
            className={cn(
              "size-3.5",
              running && "text-primary",
              waiting && "text-warning",
              failed && "text-error",
            )}
          />
          <span className="sr-only">{statusLabel}</span>
        </span>
        <span className="min-w-0 flex-1 truncate">{thread.title}</span>
        {unread ? (
          <span className="size-1.5 shrink-0 rounded-full bg-primary">
            <span className="sr-only">{gt`Unread`}</span>
          </span>
        ) : null}
        <span className="shrink-0 tabular-nums text-sidebar-muted-foreground">
          <RelativeTimeLabel timestamp={timestamp} />
        </span>
      </SharedTooltipTrigger>
    </li>
  );
}
