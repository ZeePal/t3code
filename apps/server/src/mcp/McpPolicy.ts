import { OrchestratorMcpFailure, PortSchema, TrimmedNonEmptyString } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import { expandHomePath } from "../os-jank.ts";
import { TOOL_SEARCH } from "./McpToolExposure.ts";

/** All built-in T3 MCP tool names; unknown names in policy config fail startup. */
const KNOWN_MCP_TOOL_NAMES: ReadonlySet<string> = new Set([
  // Orchestrator
  "orchestrator_capabilities",
  "delegate_task",
  "task_status",
  "task_cancel",
  "t3_workflow_stop",
  "t3_background_wait",
  "schedule_task",
  "list_scheduled_tasks",
  "delete_scheduled_task",
  "request_secret",
  "create_threads",
  "t3_thread_list",
  "t3_thread_read",
  "t3_thread_update",
  "t3_thread_send",
  "t3_thread_wait",
  "t3_thread_interrupt",
  "t3_environment_links",
  "t3_environment_link",
  "t3_environment_unlink",
  // Project
  "t3_project_list",
  "t3_project_read",
  "t3_project_create",
  "t3_project_update",
  "t3_project_delete",
  "t3_project_clone",
  "t3_thread_launch",
  // Thread
  "t3_thread_organize",
  "t3_queue",
  "t3_pending_request",
  "t3_thread_configure",
  "t3_thread_transfer",
  "t3_thread_search",
  "run_scheduled_task_now",
  "t3_submit_output",
  // Worktree
  "t3_worktree_handoff",
  "t3_worktree_status",
  "t3_worktree_list",
  // Workflow, Attachment, Environment, Feedback, Theme, Message, HTML
  "t3_workflow",
  "t3_attachment_prepare_upload",
  "t3_attachment_discard",
  "t3_thread_send_attachments",
  "t3_environment_read",
  "t3_environment_preferences_update",
  "t3_feedback",
  "t3_theme_read",
  "t3_theme_set",
  "send_to_user",
  "html_preview",
  "html_render",
  // Preview & Preview controls
  "preview_status",
  "preview_open",
  "preview_dialog",
  "preview_navigate",
  "preview_resize",
  "preview_set_appearance",
  "preview_snapshot",
  "preview_act",
  "preview_evaluate",
  "preview_wait_for",
  "preview_recording_start",
  "preview_recording_stop",
  "t3_preview_list",
  "t3_preview_close",
  // Devices
  "device_list",
  "device_open",
  "device_screenshot",
  "device_close",
  // Pull requests & CI
  "link_pull_request",
  "link_pull_requests",
  "unlink_pull_request",
  "unlink_pull_requests",
  "list_thread_pull_requests",
  "watch_pull_request",
  "unwatch_pull_request",
  "write_pull_request_guides",
  "read_pull_request_guide",
  "pull_request_read",
  "pull_request_list",
  "pull_request_create",
  "pull_request_update",
  "pull_request_respond",
  "pull_request_review",
  "pull_request_merge",
  "ci_logs",
  "ci_rerun",
  // Issues
  "list_issues",
  "read_issue",
  "create_issue",
  "comment_on_issue",
  "set_issue_state",
  "link_issue",
  "unlink_issue",
  "list_thread_issues",
  // Deferred search
  TOOL_SEARCH,
]);

export const McpPolicyListenerConfig = Schema.Struct({
  host: Schema.optionalKey(TrimmedNonEmptyString),
  port: Schema.optionalKey(PortSchema),
  advertiseUrl: Schema.optionalKey(TrimmedNonEmptyString),
});
export type McpPolicyListenerConfig = typeof McpPolicyListenerConfig.Type;

export const McpPolicyDocument = Schema.Struct({
  version: Schema.optionalKey(Schema.Literal(1)),
  allowTools: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  allowOAuth: Schema.optionalKey(Schema.Boolean),
  allowPeerLinks: Schema.optionalKey(Schema.Boolean),
  allowEvents: Schema.optionalKey(Schema.Boolean),
  allowScratch: Schema.optionalKey(Schema.Boolean),
  allowedProjectIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  allowedWorkspaceRoots: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  allowedWorktreeRoots: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  restrictThreadAccessToLineage: Schema.optionalKey(Schema.Boolean),
  listener: Schema.optionalKey(McpPolicyListenerConfig),
});
export type McpPolicyDocument = typeof McpPolicyDocument.Type;

export class McpPolicyError extends Schema.TaggedError<McpPolicyError>()("McpPolicyError", {
  path: Schema.String,
  reason: Schema.String,
}) {
  override get message(): string {
    return `Invalid MCP policy at ${this.path}: ${this.reason}`;
  }
}

export interface McpPolicyShape {
  readonly sourcePath: string | undefined;
  readonly hasEnabledTools: boolean;
  readonly allowedTools: ReadonlySet<string>;
  readonly allowOAuth: boolean;
  readonly allowPeerLinks: boolean;
  readonly allowEvents: boolean;
  readonly allowScratch: boolean;
  readonly allowedProjectIds: ReadonlySet<string>;
  readonly allowedWorkspaceRoots: ReadonlyArray<string>;
  readonly allowedWorktreeRoots: ReadonlyArray<string>;
  readonly restrictThreadAccessToLineage: boolean;
  readonly listener: McpPolicyListenerConfig | undefined;
  readonly isToolAllowed: (name: string) => boolean;
  readonly assertToolAllowed: (name: string) => Effect.Effect<void, OrchestratorMcpFailure>;
  readonly assertRemoteEnvironmentAllowed: (
    environmentId: string | undefined,
  ) => Effect.Effect<void, OrchestratorMcpFailure>;
  readonly assertProjectAllowed: (input: {
    readonly projectId: string;
    readonly workspaceRoot: string;
    readonly isScratch?: boolean;
  }) => Effect.Effect<void, OrchestratorMcpFailure>;
  readonly assertWorktreePathAllowed: (
    worktreePath: string,
    managedWorktreesDir?: string,
  ) => Effect.Effect<void, OrchestratorMcpFailure>;
  readonly assertWorkspacePathAllowed: (
    workspacePath: string,
  ) => Effect.Effect<void, OrchestratorMcpFailure>;
  readonly assertHostReadPathAllowed: (
    filePath: string,
    extraAllowedRoots?: ReadonlyArray<string>,
  ) => Effect.Effect<void, OrchestratorMcpFailure>;
  readonly recordLaunchedThread: (
    childThreadId: string,
    parentThreadId: string,
  ) => Effect.Effect<void>;
  readonly getLaunchedParent: (childThreadId: string) => string | undefined;
}

export class McpPolicy extends Context.Service<McpPolicy, McpPolicyShape>()("t3/mcp/McpPolicy") {}

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const isNotFoundError = (error: unknown): boolean =>
  PlatformError.isPlatformError(error) && error.reason._tag === "NotFound";

/**
 * Resolves `targetPath` to a canonical absolute path by resolving symlinks on the
 * deepest existing ancestor and appending any not-yet-created trailing segments.
 * Fails closed on any realPath error other than NotFound (e.g. EACCES, ELOOP).
 */
const resolveCanonicalPath = Effect.fn("McpPolicy.resolveCanonicalPath")(function* (
  targetPath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const resolved = path.resolve(targetPath);
  const tryRealPath = (candidate: string) =>
    fs.realPath(candidate).pipe(
      Effect.asSome,
      Effect.catchIf(isNotFoundError, () => Effect.succeed(Option.none<string>())),
      Effect.mapError((error) =>
        denied(`MCP policy could not resolve path '${targetPath}': ${error.message}`),
      ),
    );
  const direct = yield* tryRealPath(resolved);
  if (Option.isSome(direct)) {
    return direct.value;
  }
  const trailing: Array<string> = [];
  let cursor = resolved;
  while (true) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return yield* denied(`MCP policy could not verify an existing ancestor for '${targetPath}'.`);
    }
    trailing.unshift(path.basename(cursor));
    cursor = parent;
    const ancestor = yield* tryRealPath(cursor);
    if (Option.isSome(ancestor)) {
      return path.resolve(ancestor.value, ...trailing);
    }
  }
});

/** True iff `candidate` is equal to or strictly inside `root` (never lexical prefix matching). */
const isPathContainedIn = (path: Path.Path, root: string, candidate: string): boolean => {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

const canonicalizeRoots = Effect.fn("McpPolicy.canonicalizeRoots")(function* (
  sourcePath: string | undefined,
  roots: ReadonlyArray<string>,
) {
  const resolved: Array<string> = [];
  for (const root of roots) {
    const expanded = yield* expandHomePath(root);
    resolved.push(
      yield* resolveCanonicalPath(expanded).pipe(
        Effect.mapError(
          (error) => new McpPolicyError({ path: sourcePath ?? "<inline>", reason: error.message }),
        ),
      ),
    );
  }
  return resolved;
});

const validateListenerConfig = Effect.fn("McpPolicy.validateListenerConfig")(function* (
  sourcePath: string | undefined,
  listener: McpPolicyListenerConfig | undefined,
) {
  if (listener === undefined) return undefined;
  if (listener.advertiseUrl === undefined) return listener;
  const parsed = yield* Effect.try({
    try: () => new URL(listener.advertiseUrl!),
    catch: () =>
      new McpPolicyError({
        path: sourcePath ?? "<inline>",
        reason: `Invalid listener.advertiseUrl '${listener.advertiseUrl}'.`,
      }),
  });
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return yield* new McpPolicyError({
      path: sourcePath ?? "<inline>",
      reason: "listener.advertiseUrl must use http:// or https://.",
    });
  }
  return { ...listener, advertiseUrl: parsed.toString() };
});

const MAX_LAUNCHED_PARENTS = 10_000;

const LineageFileSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const decodeLineageFile = Schema.decodeUnknownEffect(LineageFileSchema);
const encodeLineageFile = Schema.encodeEffect(LineageFileSchema);

const loadLaunchedParents = Effect.fn("McpPolicy.loadLaunchedParents")(function* (
  lineageStorePath: string | undefined,
) {
  const map = new Map<string, string>();
  if (lineageStorePath === undefined) return map;
  const fs = yield* FileSystem.FileSystem;
  const raw = yield* fs.readFileString(lineageStorePath).pipe(
    Effect.catchIf(isNotFoundError, () => Effect.undefined),
    Effect.catch((cause) =>
      Effect.logWarning("Unable to read MCP lineage file; starting with empty lineage store.", {
        path: lineageStorePath,
        cause,
      }).pipe(Effect.as(undefined)),
    ),
  );
  if (raw === undefined || raw.trim().length === 0) return map;
  const decoded = yield* decodeLineageFile(raw).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Malformed MCP lineage file; starting with empty lineage store.", {
        path: lineageStorePath,
        cause,
      }).pipe(Effect.as(undefined)),
    ),
  );
  if (decoded === undefined) return map;
  for (const [child, parent] of Object.entries(decoded)) {
    if (child.length > 0 && parent.length > 0 && child !== parent) {
      map.set(child, parent);
    }
  }
  return map;
});

const makePolicy = Effect.fn("McpPolicy.makePolicy")(function* (
  sourcePath: string | undefined,
  document: McpPolicyDocument | undefined,
  lineageStorePath?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const rawTools = document?.allowTools ?? [];
  const unknownTools = rawTools.filter((name) => !KNOWN_MCP_TOOL_NAMES.has(name));
  if (unknownTools.length > 0) {
    return yield* new McpPolicyError({
      path: sourcePath ?? "<inline>",
      reason: `Unknown MCP tool name(s) in allowTools: ${unknownTools.join(", ")}.`,
    });
  }

  const allowedTools: ReadonlySet<string> = new Set(rawTools);
  const allowOAuth = document?.allowOAuth === true;
  const allowPeerLinks = document?.allowPeerLinks === true;
  const allowEvents = document?.allowEvents === true;
  const allowScratch = document?.allowScratch === true;
  const allowedProjectIds: ReadonlySet<string> = new Set(document?.allowedProjectIds ?? []);
  const allowedWorkspaceRoots = yield* canonicalizeRoots(
    sourcePath,
    document?.allowedWorkspaceRoots ?? [],
  );
  const allowedWorktreeRoots = yield* canonicalizeRoots(
    sourcePath,
    document?.allowedWorktreeRoots ?? [],
  );
  const restrictThreadAccessToLineage = document?.restrictThreadAccessToLineage !== false;
  const listener = yield* validateListenerConfig(sourcePath, document?.listener);

  const launchedParents = yield* loadLaunchedParents(lineageStorePath);
  const lineageWriteLock = yield* Semaphore.make(1);
  const isToolAllowed = (name: string) => allowedTools.has(name);

  const persistLaunchedParents = (snapshot: Readonly<Record<string, string>>) =>
    lineageStorePath === undefined
      ? Effect.void
      : lineageWriteLock.withPermits(1)(
          Effect.gen(function* () {
            const tmpPath = `${lineageStorePath}.tmp`;
            const encoded = yield* encodeLineageFile(snapshot);
            yield* fs.makeDirectory(path.dirname(lineageStorePath), { recursive: true });
            yield* fs.writeFileString(tmpPath, `${encoded}\n`);
            yield* fs.chmod(tmpPath, 0o600).pipe(Effect.ignore);
            yield* fs.rename(tmpPath, lineageStorePath);
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Unable to persist MCP lineage file.", {
                path: lineageStorePath,
                cause,
              }),
            ),
          ),
        );

  const resolvePath = (targetPath: string) =>
    resolveCanonicalPath(targetPath).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );

  const assertProjectAllowed: McpPolicyShape["assertProjectAllowed"] = Effect.fn(
    "McpPolicy.assertProjectAllowed",
  )(function* ({ projectId, workspaceRoot, isScratch }) {
    if (isScratch === true) {
      if (!allowScratch) {
        return yield* denied("MCP policy does not allow targeting scratch projects.");
      }
      return;
    }
    if (allowedProjectIds.size === 0 && allowedWorkspaceRoots.length === 0) {
      return yield* denied(
        "MCP policy denies targeting local projects because no allowedProjectIds or allowedWorkspaceRoots are configured.",
      );
    }
    if (allowedProjectIds.size > 0 && !allowedProjectIds.has(projectId)) {
      return yield* denied(`MCP policy does not allow targeting project '${projectId}'.`);
    }
    if (allowedWorkspaceRoots.length > 0) {
      const canonical = yield* resolvePath(workspaceRoot);
      const contained = allowedWorkspaceRoots.some((root) =>
        isPathContainedIn(path, root, canonical),
      );
      if (!contained) {
        return yield* denied(
          `MCP policy does not allow targeting workspace root '${workspaceRoot}'.`,
        );
      }
    }
  });

  const assertWorktreePathAllowed: McpPolicyShape["assertWorktreePathAllowed"] = Effect.fn(
    "McpPolicy.assertWorktreePathAllowed",
  )(function* (worktreePath, managedWorktreesDir) {
    const canonical = yield* resolvePath(worktreePath);
    const roots: Array<string> =
      allowedWorktreeRoots.length > 0
        ? [...allowedWorktreeRoots]
        : [
            ...allowedWorkspaceRoots,
            ...(managedWorktreesDir === undefined ? [] : [yield* resolvePath(managedWorktreesDir)]),
          ];
    if (roots.length === 0) {
      return yield* denied(
        "MCP policy denies worktree targeting because no approved worktree or workspace roots are configured.",
      );
    }
    const contained = roots.some((root) => isPathContainedIn(path, root, canonical));
    if (!contained) {
      return yield* denied(
        `MCP policy does not allow worktree path '${worktreePath}' outside approved roots.`,
      );
    }
  });

  const assertWorkspacePathAllowed: McpPolicyShape["assertWorkspacePathAllowed"] = Effect.fn(
    "McpPolicy.assertWorkspacePathAllowed",
  )(function* (workspacePath) {
    if (allowedWorkspaceRoots.length === 0) {
      return yield* denied(
        "MCP policy denies targeting workspace paths because no allowedWorkspaceRoots are configured.",
      );
    }
    const canonical = yield* resolvePath(workspacePath);
    const contained = allowedWorkspaceRoots.some((root) =>
      isPathContainedIn(path, root, canonical),
    );
    if (!contained) {
      return yield* denied(
        `MCP policy does not allow workspace path '${workspacePath}' outside approved roots.`,
      );
    }
  });

  const assertHostReadPathAllowed: McpPolicyShape["assertHostReadPathAllowed"] = Effect.fn(
    "McpPolicy.assertHostReadPathAllowed",
  )(function* (filePath, extraAllowedRoots = []) {
    const canonical = yield* resolvePath(filePath);
    const extraCanonical = yield* Effect.forEach(extraAllowedRoots, resolvePath);
    const roots = [...allowedWorkspaceRoots, ...allowedWorktreeRoots, ...extraCanonical];
    if (roots.length === 0) {
      return yield* denied(
        "MCP policy denies reading host files because no approved roots are configured.",
      );
    }
    const contained = roots.some((root) => isPathContainedIn(path, root, canonical));
    if (!contained) {
      return yield* denied(
        `MCP policy does not allow reading host path '${filePath}' outside approved roots.`,
      );
    }
  });

  const assertToolAllowed: McpPolicyShape["assertToolAllowed"] = Effect.fn(
    "McpPolicy.assertToolAllowed",
  )(function* (name: string) {
    if (!isToolAllowed(name)) {
      return yield* denied(`MCP tool '${name}' is disabled by server MCP policy.`);
    }
  });

  const assertRemoteEnvironmentAllowed: McpPolicyShape["assertRemoteEnvironmentAllowed"] =
    Effect.fn("McpPolicy.assertRemoteEnvironmentAllowed")(function* (
      environmentId: string | undefined,
    ) {
      if (environmentId !== undefined && !allowPeerLinks) {
        return yield* denied("MCP policy does not allow targeting linked remote environments.");
      }
    });

  return McpPolicy.of({
    sourcePath,
    hasEnabledTools: allowedTools.size > 0,
    allowedTools,
    allowOAuth,
    allowPeerLinks,
    allowEvents,
    allowScratch,
    allowedProjectIds,
    allowedWorkspaceRoots,
    allowedWorktreeRoots,
    restrictThreadAccessToLineage,
    listener,
    isToolAllowed,
    assertToolAllowed,
    assertRemoteEnvironmentAllowed,
    assertProjectAllowed,
    assertWorktreePathAllowed,
    assertWorkspacePathAllowed,
    assertHostReadPathAllowed,
    recordLaunchedThread: Effect.fn("McpPolicy.recordLaunchedThread")(function* (
      childThreadId: string,
      parentThreadId: string,
    ) {
      if (childThreadId === parentThreadId) return;
      launchedParents.delete(childThreadId);
      launchedParents.set(childThreadId, parentThreadId);
      while (launchedParents.size > MAX_LAUNCHED_PARENTS) {
        const oldest = launchedParents.keys().next().value;
        if (oldest === undefined) break;
        launchedParents.delete(oldest);
      }
      yield* persistLaunchedParents(Object.fromEntries(launchedParents));
    }),
    getLaunchedParent: (childThreadId) => launchedParents.get(childThreadId),
  });
});

const KNOWN_POLICY_KEYS: ReadonlySet<string> = new Set(Object.keys(McpPolicyDocument.fields));
const KNOWN_LISTENER_KEYS: ReadonlySet<string> = new Set(
  Object.keys(McpPolicyListenerConfig.fields),
);
const decodeRawJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodePolicyObject = Schema.decodeUnknownEffect(McpPolicyDocument);

export const defaultMcpPolicyPath = Effect.fn("McpPolicy.defaultMcpPolicyPath")(function* (
  stateDir: string,
) {
  const path = yield* Path.Path;
  return path.join(stateDir, "mcp-policy.json");
});

export const defaultMcpLineagePath = Effect.fn("McpPolicy.defaultMcpLineagePath")(function* (
  stateDir: string,
) {
  const path = yield* Path.Path;
  return path.join(stateDir, "zeepal-mcp-lineage.json");
});

/**
 * Loads an owner-managed MCP policy from disk.
 * Missing or empty files result in default-deny (zero tools enabled).
 * Malformed JSON, unknown fields, schema mismatches, or unknown tool names fail startup.
 */
export const loadFromFile = Effect.fn("McpPolicy.loadFromFile")(function* (
  policyPath: string,
  options?: { readonly lineageStorePath?: string },
) {
  const fs = yield* FileSystem.FileSystem;
  const raw = yield* fs.readFileString(policyPath).pipe(
    Effect.catchIf(
      (error) => PlatformError.isPlatformError(error) && error.reason._tag === "NotFound",
      () =>
        Effect.logWarning("MCP policy file not found; defaulting to deny-all.", {
          path: policyPath,
        }).pipe(Effect.as(undefined)),
    ),
    Effect.mapError(
      (cause) =>
        new McpPolicyError({
          path: policyPath,
          reason: `Unable to read policy file: ${cause.message}`,
        }),
    ),
  );
  if (raw === undefined || raw.trim().length === 0) {
    return yield* makePolicy(policyPath, undefined, options?.lineageStorePath);
  }
  const parsed = yield* decodeRawJson(raw).pipe(
    Effect.mapError(
      (cause) =>
        new McpPolicyError({
          path: policyPath,
          reason: cause.message,
        }),
    ),
  );
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return yield* new McpPolicyError({
      path: policyPath,
      reason: "Policy document must be a JSON object.",
    });
  }
  const unknownKeys = Object.keys(parsed).filter((key) => !KNOWN_POLICY_KEYS.has(key));
  if (unknownKeys.length > 0) {
    return yield* new McpPolicyError({
      path: policyPath,
      reason: `Unknown MCP policy field(s): ${unknownKeys.join(", ")}.`,
    });
  }
  const rawListener = (parsed as Record<string, unknown>).listener;
  if (typeof rawListener === "object" && rawListener !== null && !Array.isArray(rawListener)) {
    const unknownListenerKeys = Object.keys(rawListener).filter(
      (key) => !KNOWN_LISTENER_KEYS.has(key),
    );
    if (unknownListenerKeys.length > 0) {
      return yield* new McpPolicyError({
        path: policyPath,
        reason: `Unknown MCP policy listener field(s): ${unknownListenerKeys.join(", ")}.`,
      });
    }
  }
  const document = yield* decodePolicyObject(parsed).pipe(
    Effect.mapError(
      (cause) =>
        new McpPolicyError({
          path: policyPath,
          reason: cause.message,
        }),
    ),
  );
  return yield* makePolicy(policyPath, document, options?.lineageStorePath);
});

export const fromDocument = (
  document: McpPolicyDocument | undefined,
  sourcePath?: string,
  lineageStorePath?: string,
) => makePolicy(sourcePath, document, lineageStorePath);

export const layer = Layer.effect(
  McpPolicy,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const policyPath = config.mcpPolicyPath ?? (yield* defaultMcpPolicyPath(config.stateDir));
    const lineageStorePath = yield* defaultMcpLineagePath(config.stateDir);
    const policy = yield* loadFromFile(policyPath, { lineageStorePath });
    if (policy.hasEnabledTools || config.mcpPolicyPath !== undefined) {
      yield* Effect.logInfo("Loaded MCP policy.", {
        path: policy.sourcePath,
        allowedTools: [...policy.allowedTools],
        allowOAuth: policy.allowOAuth,
        allowPeerLinks: policy.allowPeerLinks,
        allowEvents: policy.allowEvents,
        allowScratch: policy.allowScratch,
        listener: policy.listener,
      });
    }
    return policy;
  }),
);

export const layerTest = (document?: McpPolicyDocument, sourcePath = "/test/mcp-policy.json") =>
  Layer.effect(McpPolicy, makePolicy(sourcePath, document));
