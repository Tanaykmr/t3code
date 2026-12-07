#!/usr/bin/env node
// Builds Talos in Release and installs it on a connected iPhone signed by a free Personal Team.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const TeamId = Schema.String.check(Schema.isPattern(/^[A-Z0-9]{10}$/));

const TALOS_IOS_ENV = {
  T3CODE_NATIVE_BRAND: "talos",
  APP_VARIANT: "production",
  T3CODE_IOS_PERSONAL_TEAM: "1",
  T3CODE_MOBILE_UPDATES_ENABLED: "0",
  EXPO_NO_GIT_STATUS: "1",
};

export class TalosIosInstallStepFailedError extends Schema.TaggedError<TalosIosInstallStepFailedError>()(
  "TalosIosInstallStepFailedError",
  { command: Schema.String, exitCode: Schema.Int },
) {
  override get message(): string {
    return `${this.command} exited with code ${this.exitCode}.`;
  }
}

export const installTalosIos = Effect.fn("installTalosIos")(function* (input: {
  readonly device: string;
  readonly teamId: string;
}) {
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const mobileDir = yield* path.fromFileUrl(new URL("../apps/mobile", import.meta.url));
  const steps = [
    ["expo", ["prebuild", "--clean", "--platform", "ios", "--no-install"], mobileDir],
    ["pod", ["install"], path.join(mobileDir, "ios")],
    [
      "xcodebuild",
      [
        "-workspace",
        "ios/Talos.xcworkspace",
        "-scheme",
        "Talos",
        "-configuration",
        "Release",
        "-destination",
        `id=${input.device}`,
        "-derivedDataPath",
        "ios/build",
        "-allowProvisioningUpdates",
        "-allowProvisioningDeviceRegistration",
        "CODE_SIGN_STYLE=Automatic",
        `DEVELOPMENT_TEAM=${input.teamId}`,
        "build",
      ],
      mobileDir,
    ],
    [
      "xcrun",
      [
        "devicectl",
        "device",
        "install",
        "app",
        "--device",
        input.device,
        "ios/build/Build/Products/Release-iphoneos/Talos.app",
      ],
      mobileDir,
    ],
  ] as const;
  for (const [command, args, cwd] of steps) {
    const exitCode = yield* spawner
      .spawn(
        ChildProcess.make(command, [...args], {
          cwd,
          env: TALOS_IOS_ENV,
          extendEnv: true,
          stdin: "inherit",
          stdout: "inherit",
          stderr: "inherit",
        }),
      )
      .pipe(
        Effect.flatMap((child) => child.exitCode),
        Effect.map(Number),
        Effect.scoped,
      );
    if (exitCode !== 0) {
      return yield* new TalosIosInstallStepFailedError({ command, exitCode });
    }
  }
});

const command = Command.make(
  "install-talos-ios",
  {
    device: Argument.String("device").pipe(
      Argument.withDescription("iPhone UDID from `xcrun xctrace list devices`."),
    ),
    teamId: Flag.String("team-id").pipe(
      Flag.withSchema(TeamId),
      Flag.withFallbackConfig(Config.schema(TeamId, "T3CODE_IOS_TEAM_ID")),
      Flag.withDescription("Personal Team ID: 10 uppercase letters or digits."),
    ),
  },
  installTalosIos,
).pipe(Command.withDescription("Build Talos in Release and install it on an iPhone."));

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
