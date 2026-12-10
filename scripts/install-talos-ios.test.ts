import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";

import { installTalosIos, TalosIosInstallStepFailedError } from "./install-talos-ios.ts";

const DEVICE = "00008110-000A1B2C3D4E5F6A";
const TEAM_ID = "ABCDE12345";

const exited = (exitCode: number) =>
  ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
    exitStatus: Effect.succeed({
      _tag: "Exited",
      code: ChildProcessSpawner.ExitCode(exitCode),
    }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.empty,
    stderr: Stream.empty,
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });

type Spawned = {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly options: {
    readonly cwd?: string;
    readonly env?: Record<string, string>;
    readonly extendEnv?: boolean;
  };
};

const recordSpawns = (failing?: string) => {
  const spawned: Array<Spawned> = [];
  const layer = Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make((command) => {
      const spawn = command as unknown as Spawned;
      spawned.push(spawn);
      return Effect.succeed(exited(spawn.command === failing ? 65 : 0));
    }),
  );
  return { spawned, layer };
};

it.layer(NodeServices.layer)("install-talos-ios", (it) => {
  it.effect("prebuilds, builds, and installs Talos on the device in apps/mobile", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const mobileDir = yield* path.fromFileUrl(new URL("../apps/mobile", import.meta.url));
      const { spawned, layer } = recordSpawns();

      yield* installTalosIos({ device: DEVICE, teamId: TEAM_ID }).pipe(Effect.provide(layer));

      assert.deepStrictEqual(
        spawned.map(({ command, args, options }) => [command, args[0], options.cwd]),
        [
          ["expo", "prebuild", mobileDir],
          ["pod", "install", path.join(mobileDir, "ios")],
          ["xcodebuild", "-workspace", mobileDir],
          ["xcrun", "devicectl", mobileDir],
        ],
      );
      assert.include(spawned[2]!.args.join(" "), `-destination id=${DEVICE}`);
      assert.include(spawned[2]!.args, `DEVELOPMENT_TEAM=${TEAM_ID}`);
      assert.deepStrictEqual(spawned[3]!.args.slice(-2), [
        DEVICE,
        "ios/build/Build/Products/Release-iphoneos/Talos.app",
      ]);
      for (const { options } of spawned) {
        assert.isTrue(options.extendEnv, "keeps PATH and the caller's environment");
        assert.strictEqual(options.env?.T3CODE_NATIVE_BRAND, "talos");
        assert.strictEqual(options.env?.T3CODE_IOS_PERSONAL_TEAM, "1");
        assert.strictEqual(options.env?.T3CODE_MOBILE_UPDATES_ENABLED, "0");
      }
    }),
  );

  it.effect("stops at the first failing step with a typed error", () =>
    Effect.gen(function* () {
      const { spawned, layer } = recordSpawns("pod");

      const error = yield* installTalosIos({ device: DEVICE, teamId: TEAM_ID }).pipe(
        Effect.provide(layer),
        Effect.flip,
      );

      assert.instanceOf(error, TalosIosInstallStepFailedError);
      assert.strictEqual(error.exitCode, 65);
      assert.deepStrictEqual(
        spawned.map(({ command }) => command),
        ["expo", "pod"],
      );
    }),
  );
});
