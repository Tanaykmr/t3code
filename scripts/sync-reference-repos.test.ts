import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { referenceRepos } from "./lib/reference-repos.ts";
import {
  applyReferenceRepoSync,
  planReferenceRepoSync,
  resolveReferenceRepoRef,
} from "./sync-reference-repos.ts";

const effectRepo = referenceRepos[0]!;
const alchemyEffect = referenceRepos[1]!;
const gitlinkSha = "e02e9d405b8848909f4f746b61b12a663f631c7c";

const git = Effect.fn("git")(function* (cwd: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(ChildProcess.make("git", [...args], { cwd }));
  const [stdout, exitCode] = yield* Effect.all(
    [
      child.stdout.pipe(
        Stream.decodeText(),
        Stream.runFold(
          () => "",
          (acc, chunk) => acc + chunk,
        ),
      ),
      child.exitCode,
    ],
    { concurrency: "unbounded" },
  );
  assert.equal(Number(exitCode), 0, `git ${args.join(" ")} failed in ${cwd}`);
  return stdout;
});

const initRepo = Effect.fn("initRepo")(function* (dir: string) {
  yield* git(dir, ["init", "--quiet"]);
  yield* git(dir, ["config", "user.name", "Test"]);
  yield* git(dir, ["config", "user.email", "test@example.com"]);
  yield* git(dir, ["config", "commit.gpgsign", "false"]);
});

it.layer(NodeServices.layer)("sync-reference-repos", (it) => {
  it.effect("resolves reference tags from the root catalog", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const rootDir = yield* fs.makeTempDirectoryScoped({
        prefix: "sync-reference-repos-version-",
      });
      yield* fs.writeFileString(
        path.join(rootDir, "pnpm-workspace.yaml"),
        "catalog:\n  alchemy: 2.0.0-beta.84\n  effect: 4.0.0-beta.73\n",
      );

      assert.equal(
        yield* resolveReferenceRepoRef(effectRepo, rootDir, false),
        "effect@4.0.0-beta.73",
      );
      assert.equal(yield* resolveReferenceRepoRef(alchemyEffect, rootDir, false), "v2.0.0-beta.84");
    }),
  );

  it.effect("plans a shallow, tagless clone of the resolved ref", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const rootDir = yield* fs.makeTempDirectoryScoped({
        prefix: "sync-reference-repos-plan-",
      });
      yield* fs.writeFileString(
        path.join(rootDir, "pnpm-workspace.yaml"),
        "catalog:\n  effect: 4.0.0-beta.73\n",
      );

      const plan = yield* planReferenceRepoSync(effectRepo, rootDir, false);
      assert.equal(plan.ref, "effect@4.0.0-beta.73");
      assert.deepStrictEqual(plan.cloneArgs, [
        "clone",
        "--quiet",
        "--depth=1",
        "--no-tags",
        "--single-branch",
        "--branch=effect@4.0.0-beta.73",
        "https://github.com/Effect-TS/effect.git",
      ]);
    }),
  );

  it.effect("drops submodule gitlinks instead of keeping them across syncs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({
        prefix: "sync-reference-repos-gitlink-",
      });
      const upstreamDir = path.join(baseDir, "upstream");
      const rootDir = path.join(baseDir, "root");
      const prefix = ".repos/fixture";

      yield* fs.makeDirectory(upstreamDir);
      yield* initRepo(upstreamDir);
      yield* fs.writeFileString(path.join(upstreamDir, "README.md"), "upstream\n");
      yield* fs.writeFileString(
        path.join(upstreamDir, ".gitmodules"),
        '[submodule "dep"]\n\tpath = submodules/dep\n\turl = https://example.com/dep.git\n',
      );
      yield* git(upstreamDir, ["add", "--all"]);
      yield* git(upstreamDir, [
        "update-index",
        "--add",
        "--cacheinfo",
        `160000,${gitlinkSha},submodules/dep`,
      ]);
      yield* git(upstreamDir, ["commit", "--quiet", "--message", "upstream"]);
      yield* git(upstreamDir, ["tag", "v1"]);

      yield* fs.makeDirectory(path.join(rootDir, prefix), { recursive: true });
      yield* initRepo(rootDir);
      yield* fs.writeFileString(path.join(rootDir, prefix, "README.md"), "old\n");
      yield* git(rootDir, ["add", "--all"]);
      yield* git(rootDir, [
        "update-index",
        "--add",
        "--cacheinfo",
        `160000,${gitlinkSha},${prefix}/submodules/dep`,
      ]);
      yield* git(rootDir, ["commit", "--quiet", "--message", "seed"]);

      const plan = yield* planReferenceRepoSync(
        {
          ...alchemyEffect,
          id: "fixture",
          prefix,
          repository: `file://${upstreamDir}`,
          latestRef: "v1",
        },
        rootDir,
        true,
      );
      yield* applyReferenceRepoSync(rootDir, plan).pipe(Effect.scoped);

      const tracked = yield* git(rootDir, ["ls-files", "--stage"]);
      assert.notInclude(tracked, "160000 ");
      assert.include(tracked, `${prefix}/README.md`);
      assert.equal(yield* git(rootDir, ["status", "--porcelain"]), "");
    }),
  );
});
