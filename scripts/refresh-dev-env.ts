#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeOS from "node:os";
import * as NodeURL from "node:url";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcess } from "effect/process";

const CONFIG_FILES = ["settings.json", "client-settings.json", "keybindings.json"] as const;

class RefreshDevEnvError extends Schema.TaggedError<RefreshDevEnvError>()("RefreshDevEnvError", {
  message: Schema.String,
}) {}

interface ParsedArgs {
  readonly baseDir: string;
  readonly sourceHome: string;
  readonly migrateArgs: ReadonlyArray<string>;
}

const expandHome = (path: Path.Path, inputPath: string, homeDir: string): string => {
  if (inputPath === "~") return homeDir;
  if (inputPath.startsWith("~/") || inputPath.startsWith("~\\")) {
    return path.join(homeDir, inputPath.slice(2));
  }
  return inputPath;
};

const parseArgs = Effect.fn("refreshDevEnv.parseArgs")(function* (
  argv: ReadonlyArray<string>,
  homeDir: string,
) {
  const path = yield* Path.Path;
  let baseDir = path.join(homeDir, ".t3", "dev");
  let sourceHome = path.join(homeDir, ".t3");
  const migrateArgs: Array<string> = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (arg === "--base-dir") {
      const value = argv[++index];
      if (!value) return yield* new RefreshDevEnvError({ message: "--base-dir requires a path." });
      baseDir = path.resolve(expandHome(path, value, homeDir));
      continue;
    }
    if (arg.startsWith("--base-dir=")) {
      baseDir = path.resolve(expandHome(path, arg.slice("--base-dir=".length), homeDir));
      continue;
    }
    if (arg === "--source-home") {
      const value = argv[++index];
      if (!value) {
        return yield* new RefreshDevEnvError({ message: "--source-home requires a path." });
      }
      sourceHome = path.resolve(expandHome(path, value, homeDir));
      continue;
    }
    if (arg.startsWith("--source-home=")) {
      sourceHome = path.resolve(expandHome(path, arg.slice("--source-home=".length), homeDir));
      continue;
    }
    migrateArgs.push(arg);
  }

  return { baseDir, sourceHome, migrateArgs } satisfies ParsedArgs;
});

const canonicalPath = Effect.fn("refreshDevEnv.canonicalPath")(function* (targetPath: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fs.realPath(targetPath).pipe(Effect.orElseSucceed(() => path.resolve(targetPath)));
});

const copyConfigFile = Effect.fn("refreshDevEnv.copyConfigFile")(function* (
  sourcePath: string,
  targetPath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(sourcePath))) return false;
  yield* fs.makeDirectory(path.dirname(targetPath), { recursive: true });
  // Remove any pre-existing symlink so copying writes a real isolated file.
  yield* fs.remove(targetPath, { force: true });
  yield* fs.copyFile(sourcePath, targetPath);
  return true;
});

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDir = NodeOS.homedir();
  const { baseDir, sourceHome, migrateArgs } = yield* parseArgs(process.argv.slice(2), homeDir);
  const liveHome = path.join(homeDir, ".t3");

  if ((yield* canonicalPath(baseDir)) === (yield* canonicalPath(liveHome))) {
    return yield* new RefreshDevEnvError({
      message: `Refusing to overwrite live home (${liveHome}). Pass an isolated --base-dir.`,
    });
  }

  const sourceStateDir = path.join(sourceHome, "userdata");
  const targetStateDir = path.join(baseDir, "userdata");
  const sourceDb = path.join(sourceStateDir, "statev2.sqlite");

  if (yield* fs.exists(sourceDb)) {
    const repoRoot = path.resolve(path.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
    const migrateScript = path.join(repoRoot, "apps", "server", "scripts", "migrate-dev-db.ts");
    const exitCode = yield* ChildProcess.make(
      process.execPath,
      [migrateScript, "--base-dir", baseDir, "--source", sourceDb, ...migrateArgs],
      { stdout: "inherit", stderr: "inherit" },
    ).pipe(
      Effect.flatMap((child) => child.exitCode),
      Effect.scoped,
    );
    if (exitCode !== 0) {
      return yield* new RefreshDevEnvError({
        message: `migrate-dev-db exited with status ${String(exitCode)}.`,
      });
    }
  } else {
    yield* Console.warn(
      `[refresh-dev-env] Source DB not found at ${sourceDb}; skipping migrate-dev-db.`,
    );
  }

  const copied: Array<string> = [];
  for (const fileName of CONFIG_FILES) {
    if (
      yield* copyConfigFile(
        path.join(sourceStateDir, fileName),
        path.join(targetStateDir, fileName),
      )
    ) {
      copied.push(fileName);
    }
  }

  yield* Console.log(
    `[refresh-dev-env] Ready: ${targetStateDir} (copied: ${copied.length > 0 ? copied.join(", ") : "none"})`,
  );
});

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)));
