// @effect-diagnostics nodeBuiltinImport:off - checks the generated guest script with a real shell.
import * as NodeChildProcess from "node:child_process";

import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { TestClock } from "effect/testing";
import { FetchHttpClient } from "effect/http";

import {
  BoatApi,
  BoatApiError,
  type BoatCommand,
  type BoatCommandResult,
  BoatGuestBootstrap,
} from "./BoatApi.ts";
import * as BoatGuest from "./BoatGuest.ts";
import { sealTo } from "./BoatPairingSeal.ts";

const KEY = Redacted.make("boat_test_key");
const SANDBOX_ID = "bx_23456789";
const GUEST_ID = EnvironmentId.make("env-guest-1");
const ORIGIN = "https://quiet-otter-1234-3773.on.boat.dev";
const RELEASE = {
  version: "0.1.12-talos.1",
  url: "https://github.com/Tanaykmr/t3code/releases/download/talos-guest-v0.1.12-talos.1/t3-0.1.12-talos.1-linux-x64.tar.gz",
  sha256: "a".repeat(64),
};
const NOW = Date.parse("2026-12-07T10:00:00.000Z");
const isoAt = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));

interface Script {
  exec?: (command: BoatCommand) => Effect.Effect<BoatCommandResult, BoatApiError>;
  host?: () => Effect.Effect<string, BoatApiError>;
  descriptor?: () => Response;
}

function harness(script: Script) {
  const commands: Array<BoatCommand> = [];
  const hosted: Array<number> = [];
  const routed: Array<string> = [];
  const unused = () => Effect.die("not used by the bootstrap");
  const api = BoatApi.of({
    account: unused,
    create: unused,
    get: unused,
    list: unused,
    stop: unused,
    resume: unused,
    delete: unused,
    deletionCompleted: unused,
    usage: unused,
    exec: (_key, _sandboxId, command) => {
      commands.push(command);
      return script.exec?.(command) ?? Effect.die("unexpected exec");
    },
    host: (_key, _sandboxId, port) => {
      hosted.push(port);
      return script.host?.() ?? Effect.succeed(ORIGIN);
    },
  });
  const fetch = (async (input: Request | string | URL) => {
    routed.push(String(input instanceof Request ? input.url : input));
    return (
      script.descriptor?.() ??
      new Response(JSON.stringify({ environmentId: GUEST_ID }), {
        headers: { "content-type": "application/json" },
      })
    );
  }) as typeof globalThis.fetch;
  const layer = BoatGuest.layer(RELEASE).pipe(
    Layer.provide(Layer.succeed(BoatApi, api)),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
  );
  return { commands, hosted, routed, layer };
}

const ok = (stdout: string): BoatCommandResult => ({ exitCode: 0, timedOut: false, stdout });

/** Stands in for `t3 auth pairing create --seal-to` on the guest. */
const guestPairs =
  (payload: { credential: string; expiresAt: string }, tamper = false) =>
  (command: BoatCommand) => {
    const recipient = command.env?.T3_BOAT_SEAL_TO ?? "";
    const envelope = sealTo(recipient, Buffer.from(JSON.stringify({ id: "pl_1", ...payload })));
    const ct = Buffer.from(envelope.ct, "base64url");
    if (tamper) ct[3] = ct[3]! ^ 0x40;
    return Effect.succeed(ok(JSON.stringify({ ...envelope, ct: ct.toString("base64url") })));
  };

const run = <A, E>(
  layer: Layer.Layer<BoatGuestBootstrap>,
  body: (bootstrap: BoatGuestBootstrap["Service"]) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    return yield* body(yield* BoatGuestBootstrap);
  }).pipe(Effect.provide(layer));

describe("BoatGuest bootstrap", () => {
  it.effect(
    "installs, publishes the port and verifies the guest's identity through the route",
    () =>
      Effect.gen(function* () {
        const h = harness({
          exec: () => Effect.succeed(ok(`installing\nT3BOAT ok ${GUEST_ID}\n`)),
        });
        const guest = yield* run(h.layer, (b) =>
          b.ensure({ key: KEY, sandboxId: SANDBOX_ID, expected: null }),
        );
        expect(guest).toEqual({ environmentId: GUEST_ID, origin: ORIGIN });
        expect(h.commands).toHaveLength(1);
        expect(h.commands[0]).toMatchObject({ command: "/bin/sh -s", user: "root" });
        expect(h.commands[0]!.stdin).toContain(RELEASE.sha256);
        expect(h.commands[0]!.stdin).toContain(RELEASE.url);
        expect(h.hosted).toEqual([BoatGuest.GUEST_PORT]);
        expect(h.routed).toEqual([`${ORIGIN}/.well-known/t3/environment`]);
      }),
  );

  it.effect("reports the guest's failed step and never publishes a broken install", () =>
    Effect.gen(function* () {
      const h = harness({
        exec: () =>
          Effect.succeed({ exitCode: 3, timedOut: false, stdout: "T3BOAT error checksum\n" }),
      });
      const error = yield* run(h.layer, (b) =>
        b.ensure({ key: KEY, sandboxId: SANDBOX_ID, expected: null }),
      ).pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "BoatBootstrapError",
        reason: "failed",
        step: "checksum",
      });
      expect(h.hosted).toEqual([]);
    }),
  );

  it.effect("treats a command without an outcome line, or a timeout, as failed", () =>
    Effect.gen(function* () {
      const silent = harness({ exec: () => Effect.succeed(ok("T3BOAT ok has spaces\n")) });
      expect(
        yield* run(silent.layer, (b) =>
          b.ensure({ key: KEY, sandboxId: SANDBOX_ID, expected: null }),
        ).pipe(Effect.flip),
      ).toMatchObject({ reason: "failed", step: "no-outcome" });
      const slow = harness({
        exec: () => Effect.succeed({ exitCode: null, timedOut: true, stdout: "" }),
      });
      expect(
        yield* run(slow.layer, (b) =>
          b.ensure({ key: KEY, sandboxId: SANDBOX_ID, expected: null }),
        ).pipe(Effect.flip),
      ).toMatchObject({ reason: "failed", step: "timeout" });
    }),
  );

  it.effect("refuses a resumed guest with another identity before reopening its route", () =>
    Effect.gen(function* () {
      const h = harness({ exec: () => Effect.succeed(ok("T3BOAT ok env-impostor\n")) });
      const error = yield* run(h.layer, (b) =>
        b.ensure({ key: KEY, sandboxId: SANDBOX_ID, expected: GUEST_ID }),
      ).pipe(Effect.flip);
      expect(error).toMatchObject({ reason: "identity-mismatch", step: "guest" });
      expect(h.hosted).toEqual([]);
    }),
  );

  it.effect("refuses a hosted URL that carries a token or another host", () =>
    Effect.gen(function* () {
      for (const url of [
        `${ORIGIN}?_token=secret`,
        "https://quiet-otter-1234-8080.on.boat.dev",
        "http://quiet-otter-1234-3773.on.boat.dev",
        "https://evil.example/quiet-otter-1234-3773.on.boat.dev",
      ]) {
        const h = harness({
          exec: () => Effect.succeed(ok(`T3BOAT ok ${GUEST_ID}`)),
          host: () => Effect.succeed(url),
        });
        const error = yield* run(h.layer, (b) =>
          b.ensure({ key: KEY, sandboxId: SANDBOX_ID, expected: null }),
        ).pipe(Effect.flip);
        expect(error).toMatchObject({ reason: "failed", step: "hosted-url" });
        expect(h.routed).toEqual([]);
      }
    }),
  );

  it.effect("refuses a route that answers as another environment", () =>
    Effect.gen(function* () {
      const h = harness({
        exec: () => Effect.succeed(ok(`T3BOAT ok ${GUEST_ID}`)),
        descriptor: () => Response.json({ environmentId: "env-someone-else" }),
      });
      const error = yield* run(h.layer, (b) =>
        b.ensure({ key: KEY, sandboxId: SANDBOX_ID, expected: null }),
      ).pipe(Effect.flip);
      expect(error).toMatchObject({ reason: "identity-mismatch", step: "route" });
    }),
  );

  it.effect(
    "surfaces a lost bootstrap reply without resending, and a repeat repairs the same guest",
    () =>
      Effect.gen(function* () {
        let attempts = 0;
        const h = harness({
          exec: () => {
            attempts += 1;
            return attempts === 1
              ? Effect.fail(
                  new BoatApiError({ category: "unavailable", code: "boat_direct_failed" }),
                )
              : Effect.succeed(ok(`T3BOAT ok ${GUEST_ID}`));
          },
        });
        const lost = yield* run(h.layer, (b) =>
          b.ensure({ key: KEY, sandboxId: SANDBOX_ID, expected: null }),
        ).pipe(Effect.flip);
        expect(lost).toMatchObject({ _tag: "BoatApiError", category: "unavailable" });
        expect(h.commands).toHaveLength(1);
        const guest = yield* run(h.layer, (b) =>
          b.ensure({ key: KEY, sandboxId: SANDBOX_ID, expected: GUEST_ID }),
        );
        expect(guest.environmentId).toBe(GUEST_ID);
        expect(h.commands.map((command) => command.stdin)).toEqual([
          h.commands[0]!.stdin,
          h.commands[0]!.stdin,
        ]);
      }),
  );
});

describe("BoatGuest pairing", () => {
  const fresh = { credential: "pairing-secret-1", expiresAt: isoAt(NOW + 5 * 60_000) };

  it.effect("opens the guest's sealed credential; Boat sees only ciphertext", () =>
    Effect.gen(function* () {
      let stdout = "";
      const h = harness({
        exec: (command) =>
          guestPairs(fresh)(command).pipe(
            Effect.tap((result) => Effect.sync(() => (stdout = result.stdout))),
          ),
      });
      const paired = yield* run(h.layer, (b) => b.pair({ key: KEY, sandboxId: SANDBOX_ID }));
      expect(paired).toEqual(fresh);
      const [command] = h.commands;
      expect(command).toMatchObject({
        command: BoatGuest.GUEST_PAIR_COMMAND,
        user: BoatGuest.GUEST_USER,
      });
      expect(command!.command).not.toContain(command!.env!.T3_BOAT_SEAL_TO);
      expect(stdout).not.toContain(fresh.credential);
    }),
  );

  it.effect("rejects a tampered envelope", () =>
    Effect.gen(function* () {
      const h = harness({ exec: guestPairs(fresh, true) });
      const error = yield* run(h.layer, (b) => b.pair({ key: KEY, sandboxId: SANDBOX_ID })).pipe(
        Effect.flip,
      );
      expect(error).toMatchObject({ reason: "failed", step: "pair-seal" });
    }),
  );

  it.effect("rejects a credential that has expired or is about to", () =>
    Effect.gen(function* () {
      for (const expiresAt of [isoAt(NOW - 1000), isoAt(NOW + 10_000), "soon"]) {
        const h = harness({ exec: guestPairs({ credential: "x", expiresAt }) });
        const error = yield* run(h.layer, (b) => b.pair({ key: KEY, sandboxId: SANDBOX_ID })).pipe(
          Effect.flip,
        );
        expect(error).toMatchObject({ reason: "failed", step: "pair-expired" });
      }
    }),
  );

  it.effect("rejects a failed command and output that is not an envelope", () =>
    Effect.gen(function* () {
      const failedCommand = harness({
        exec: () => Effect.succeed({ exitCode: 1, timedOut: false, stdout: "" }),
      });
      expect(
        yield* run(failedCommand.layer, (b) => b.pair({ key: KEY, sandboxId: SANDBOX_ID })).pipe(
          Effect.flip,
        ),
      ).toMatchObject({ step: "pair-command" });
      const plaintext = harness({ exec: () => Effect.succeed(ok("pairing-secret-1")) });
      expect(
        yield* run(plaintext.layer, (b) => b.pair({ key: KEY, sandboxId: SANDBOX_ID })).pipe(
          Effect.flip,
        ),
      ).toMatchObject({ step: "pair-envelope" });
    }),
  );

  it.effect("a retry after a lost reply mints anew; the late reply cannot be opened", () =>
    Effect.gen(function* () {
      const lateReplies: Array<string> = [];
      let attempts = 0;
      const h = harness({
        exec: (command) =>
          guestPairs({ ...fresh, credential: `pairing-secret-${++attempts}` })(command).pipe(
            Effect.flatMap((result) => {
              if (attempts > 1) return Effect.succeed(result);
              lateReplies.push(result.stdout);
              return Effect.fail(new BoatApiError({ category: "unavailable" }));
            }),
          ),
      });
      const lost = yield* run(h.layer, (b) => b.pair({ key: KEY, sandboxId: SANDBOX_ID })).pipe(
        Effect.flip,
      );
      expect(lost).toMatchObject({ _tag: "BoatApiError" });
      const retried = yield* run(h.layer, (b) => b.pair({ key: KEY, sandboxId: SANDBOX_ID }));
      expect(retried.credential).toBe("pairing-secret-2");
      expect(h.commands[0]!.env!.T3_BOAT_SEAL_TO).not.toBe(h.commands[1]!.env!.T3_BOAT_SEAL_TO);
      const replay = harness({ exec: () => Effect.succeed(ok(lateReplies[0]!)) });
      expect(
        yield* run(replay.layer, (b) => b.pair({ key: KEY, sandboxId: SANDBOX_ID })).pipe(
          Effect.flip,
        ),
      ).toMatchObject({ step: "pair-seal" });
    }),
  );
});

describe("guest bootstrap script", () => {
  it("is valid POSIX shell and refuses release pins that would become shell source", () => {
    const script = BoatGuest.guestBootstrapScript(RELEASE);
    const check = NodeChildProcess.spawnSync("sh", ["-n"], { input: script });
    expect(check.status).toBe(0);
    expect(script).toContain("StandardOutput=null");
    expect(script).toContain(`--host 127.0.0.1 --port ${BoatGuest.GUEST_PORT}`);
    for (const bad of [
      { ...RELEASE, url: `${RELEASE.url}'; rm -rf /; '` },
      { ...RELEASE, url: "https://example.com/t3-1.0.0-linux-x64.tar.gz" },
      { ...RELEASE, sha256: "z".repeat(64) },
      { ...RELEASE, version: "1.0.0 && reboot" },
    ]) {
      expect(() => BoatGuest.guestBootstrapScript(bad)).toThrow();
    }
  });

  it("parses only the last outcome line", () => {
    expect(BoatGuest.parseBootstrapOutcome("T3BOAT error download\nT3BOAT ok env-1\n")).toEqual({
      ok: true,
      environmentId: "env-1",
    });
    expect(BoatGuest.parseBootstrapOutcome("garbage")).toEqual({ ok: false, step: "no-outcome" });
  });
});
