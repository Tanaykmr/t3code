// @effect-diagnostics nodeBuiltinImport:off -- Exercise the Unix socket and its on-disk reservation.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { BoatGuestStoppingError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import {
  BOAT_GUEST_TERMINAL_ENV,
  BoatGuestActivity,
  hasBoatGuestTerminalProcesses,
  makeBoatGuestActivity,
  noteBoatGuestPresence,
  reservationFile,
  startBoatGuestActivitySocket,
} from "./BoatGuestActivity.ts";

const ID = "00000000-0000-4000-8000-000000000001";
const OTHER_ID = "00000000-0000-4000-8000-000000000002";
const read = { kind: "read" } as const;
const reserve = { kind: "reserve", idleForMs: 100, id: ID } as const;

const setup = () => {
  let now = 0;
  let id: string | null = null;
  const activity = makeBoatGuestActivity(
    {
      load: () => id,
      reserve: (next) => {
        id = next;
      },
      release: () => {
        id = null;
      },
    },
    () => now,
  );
  return { activity, advance: (ms: number) => (now += ms) };
};

const tempDirectory = Effect.acquireRelease(
  Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-boat-"))),
  (path) => Effect.sync(() => NodeFS.rmSync(path, { force: true, recursive: true })),
);

const socketRequest = (socketPath: string, path: string, method = "POST") =>
  Effect.promise(
    () =>
      new Promise<{ readonly status: number | undefined; readonly body: string }>(
        (resolve, reject) => {
          const request = NodeHttp.request({ socketPath, method, path }, (response) => {
            response.setEncoding("utf8");
            let body = "";
            response.on("data", (chunk: string) => (body += chunk));
            response.on("end", () => resolve({ status: response.statusCode, body }));
            response.on("error", reject);
          });
          request.on("error", reject);
          request.end();
        },
      ),
  );

describe("Boat guest activity", () => {
  it.effect("begins idle only after recovery and uses time since the last trusted presence", () =>
    Effect.gen(function* () {
      const { activity, advance } = setup();
      advance(10_000);
      expect(yield* activity.report(reserve)).toEqual({
        idleForMs: 0,
        busy: true,
        reserved: false,
      });
      activity.markReady();
      advance(500);
      yield* noteBoatGuestPresence.pipe(Effect.provideService(BoatGuestActivity, activity));
      advance(75);
      expect(yield* activity.report(reserve)).toEqual({
        idleForMs: 75,
        busy: false,
        reserved: false,
      });
      expect(yield* activity.report({ kind: "release", id: OTHER_ID })).toEqual({
        idleForMs: 0,
        busy: false,
        reserved: false,
      });
      advance(75);
      advance(25);
      expect(yield* activity.report(reserve)).toEqual({
        idleForMs: 100,
        busy: false,
        reserved: true,
      });
    }),
  );

  it.effect(
    "waits for a resource to exit even after the operation that opened it has returned",
    () =>
      Effect.gen(function* () {
        const { activity, advance } = setup();
        activity.markReady();
        const exit = yield* Effect.sync(activity.trackResource).pipe(
          activity.admit(() => new BoatGuestStoppingError()),
        );
        advance(1_000);
        expect(yield* activity.report(reserve)).toMatchObject({ busy: true, reserved: false });
        advance(1_000);
        exit();
        expect(yield* activity.report(reserve)).toEqual({
          idleForMs: 0,
          busy: false,
          reserved: false,
        });
        advance(100);
        expect(yield* activity.report(reserve)).toMatchObject({ busy: false, reserved: true });
      }),
  );

  it.effect(
    "rejects a stale idle read when work started and finished before the read returned",
    () =>
      Effect.gen(function* () {
        const { activity, advance } = setup();
        const reading = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        activity.registerCheck(
          Deferred.succeed(reading, undefined).pipe(
            Effect.andThen(Deferred.await(resume)),
            Effect.as(false),
          ),
        );
        activity.markReady();
        advance(200);
        const probe = yield* activity.report(reserve).pipe(Effect.forkChild);
        yield* Deferred.await(reading);
        yield* Effect.void.pipe(activity.admit(() => new BoatGuestStoppingError()));
        yield* Deferred.succeed(resume, undefined);
        expect(yield* Fiber.join(probe)).toMatchObject({ reserved: false });
      }),
  );

  it.effect(
    "persists the exclusive reservation across a process restart and releases only its owner",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDirectory;
        const store = reservationFile(NodePath.join(dir, "reservation"));
        let now = 0;
        const first = makeBoatGuestActivity(store, () => now);
        first.markReady();
        now = 100;
        expect(yield* first.report(reserve)).toMatchObject({ reserved: true });

        const restarted = makeBoatGuestActivity(store, () => now);
        expect(yield* restarted.report(reserve)).toMatchObject({ busy: true, reserved: true });
        expect(yield* restarted.report({ ...reserve, id: OTHER_ID })).toMatchObject({
          reserved: false,
        });
        expect(
          yield* restarted.report({ kind: "release", id: OTHER_ID }).pipe(Effect.flip),
        ).toMatchObject({
          _tag: "BoatGuestReservationConflict",
        });
        const admitted = Effect.void.pipe(restarted.admit(() => new BoatGuestStoppingError()));
        expect(yield* admitted.pipe(Effect.flip)).toMatchObject({ _tag: "BoatGuestStoppingError" });
        yield* restarted.report({ kind: "release", id: ID });
        yield* admitted;
      }),
  );

  it.effect("does not acknowledge a release when the reservation could not be removed", () =>
    Effect.gen(function* () {
      const activity = makeBoatGuestActivity({
        load: () => ID,
        reserve: () => undefined,
        release: () => {
          throw new Error("read-only filesystem");
        },
      });
      expect(yield* activity.report({ kind: "release", id: ID }).pipe(Effect.flip)).toMatchObject({
        _tag: "BoatGuestReservationStorageError",
      });
      expect(yield* activity.report(read).pipe(Effect.flip)).toMatchObject({
        _tag: "BoatGuestReservationStorageError",
      });
      expect(activity.stopping()).toBe(true);
    }),
  );

  it.effect("serves the exact activity protocol over the private Unix socket", () =>
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) === "win32") return;
      const dir = yield* tempDirectory;
      const socket = NodePath.join(dir, "activity.sock");
      const { activity, advance } = setup();
      activity.markReady();
      yield* startBoatGuestActivitySocket(socket, activity);
      expect(NodeFS.statSync(socket).mode & 0o777).toBe(0o600);
      advance(100);
      expect(yield* socketRequest(socket, "/activity", "GET")).toMatchObject({ status: 400 });
      expect(
        yield* socketRequest(socket, `/activity?reserveIdleForMs=1e2&reservationId=${ID}`),
      ).toMatchObject({ status: 400 });
      expect(
        yield* socketRequest(socket, `/activity?reserveIdleForMs=100&reservationId=${ID}`),
      ).toEqual({ status: 200, body: '{"idleForMs":100,"busy":false,"reserved":true}' });
      expect(
        yield* socketRequest(socket, `/activity?releaseReservationId=${OTHER_ID}`),
      ).toMatchObject({
        status: 503,
      });
      expect(yield* socketRequest(socket, `/activity?releaseReservationId=${ID}`)).toEqual({
        status: 200,
        body: '{"idleForMs":0,"busy":false,"reserved":false}',
      });
    }),
  );

  it.effect("finds independently surviving terminal processes without the PTY registry", () =>
    Effect.gen(function* () {
      if (process.getuid === undefined) return;
      const root = yield* tempDirectory;
      const processDir = NodePath.join(root, "4321");
      const environ = NodePath.join(processDir, "environ");
      NodeFS.mkdirSync(processDir);
      NodeFS.writeFileSync(environ, `USER=t3\0${BOAT_GUEST_TERMINAL_ENV}=1\0`);
      expect(yield* Effect.promise(() => hasBoatGuestTerminalProcesses(root))).toBe(true);
      NodeFS.rmSync(environ);
      expect(yield* Effect.promise(() => hasBoatGuestTerminalProcesses(root))).toBe(false);
    }),
  );
});
