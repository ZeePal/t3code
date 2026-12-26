import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as McpPolicy from "./McpPolicy.ts";

const MAX_LINEAGE_DEPTH = 32;

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

export interface PolicyProjectTarget {
  readonly id: ProjectId;
  readonly workspaceRoot: string;
}

export interface PolicyThreadTarget {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly worktreePath: string | null;
}

export interface ThreadAccessPolicyOptions {
  readonly allowDirectParent?: boolean;
}

const isScratchProject = (projectId: ProjectId) =>
  Effect.serviceOption(ManagedProjectFolders.ManagedProjectFolders).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(false),
        onSome: (folders) =>
          folders.isScratchProject(projectId).pipe(Effect.orElseSucceed(() => false)),
      }),
    ),
  );

const resolveAndAssertPolicyProjectAllowed = Effect.fn(
  "McpPolicyAccess.resolveAndAssertPolicyProjectAllowed",
)(function* (mcpPolicy: McpPolicy.McpPolicyShape, projectOrId: ProjectId | PolicyProjectTarget) {
  let project: PolicyProjectTarget;
  if (typeof projectOrId === "string") {
    const projects = Option.getOrUndefined(
      yield* Effect.serviceOption(ProjectService.ProjectService),
    );
    if (projects === undefined) {
      return yield* denied(
        "MCP policy could not verify project access because ProjectService is unavailable.",
      );
    }
    const found = yield* projects
      .getById(projectOrId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(found)) {
      return yield* denied(
        `MCP policy could not verify project '${projectOrId}' because it was not found.`,
      );
    }
    project = found.value;
  } else {
    project = projectOrId;
  }

  const isScratch = yield* isScratchProject(project.id);
  yield* mcpPolicy.assertProjectAllowed({
    projectId: project.id,
    workspaceRoot: project.workspaceRoot,
    isScratch,
  });
  return { project, isScratch };
});

/**
 * Enforces `McpPolicy.assertProjectAllowed` for a loaded project or by project id.
 * Fails closed when `McpPolicy` is active and the project cannot be verified.
 */
export const assertPolicyProjectAllowed = Effect.fn("McpPolicyAccess.assertPolicyProjectAllowed")(
  function* (projectOrId: ProjectId | PolicyProjectTarget) {
    const mcpPolicy = Option.getOrUndefined(yield* Effect.serviceOption(McpPolicy.McpPolicy));
    if (mcpPolicy === undefined) return;
    yield* resolveAndAssertPolicyProjectAllowed(mcpPolicy, projectOrId);
  },
);

/**
 * Enforces project and worktree containment for a thread target.
 */
const assertPolicyThreadTargetAllowed = Effect.fn(
  "McpPolicyAccess.assertPolicyThreadTargetAllowed",
)(function* (target: Pick<PolicyThreadTarget, "projectId" | "worktreePath">) {
  const mcpPolicy = Option.getOrUndefined(yield* Effect.serviceOption(McpPolicy.McpPolicy));
  if (mcpPolicy === undefined) return;

  const { project, isScratch } = yield* resolveAndAssertPolicyProjectAllowed(
    mcpPolicy,
    target.projectId,
  );
  if (target.worktreePath !== null) {
    const serverConfig = Option.getOrUndefined(
      yield* Effect.serviceOption(ServerConfig.ServerConfig),
    );
    yield* mcpPolicy.assertWorktreePathAllowed(
      target.worktreePath,
      serverConfig?.worktreesDir,
      isScratch && mcpPolicy.allowScratch ? [project.workspaceRoot] : undefined,
    );
  }
});

type ThreadShellReader = Pick<
  ThreadManagementService.ThreadManagementService["Service"],
  "getThreadShell"
>;

const readShell = Effect.fn("McpPolicyAccess.readShell")(function* (
  threads: ThreadShellReader,
  threadId: ThreadId,
) {
  return yield* threads.getThreadShell(threadId).pipe(
    Effect.tapError((cause) =>
      Effect.logWarning("Unable to read thread shell for MCP policy check.", { threadId, cause }),
    ),
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: `Unable to verify group or lineage for thread '${threadId}'.`,
        }),
    ),
  );
});

const isNativeDescendantOf = Effect.fn("McpPolicyAccess.isNativeDescendantOf")(function* (
  threads: ThreadShellReader,
  targetThreadId: ThreadId,
  initialParentId: ThreadId | null,
  ancestorId: ThreadId,
): Effect.fn.Return<boolean, OrchestratorMcpFailure> {
  const visited = new Set<string>([targetThreadId]);
  let parentId: ThreadId | null = initialParentId;
  for (let depth = 0; depth < MAX_LINEAGE_DEPTH && parentId !== null; depth += 1) {
    if (parentId === ancestorId) return true;
    if (visited.has(parentId)) return false;
    visited.add(parentId);
    const parentShell = yield* readShell(threads, parentId);
    parentId = parentShell?.lineage.parentThreadId ?? null;
  }
  return false;
});

/**
 * Enforces `restrictThreadAccessToGroup` using live thread group membership (when Thread groups
 * is enabled) and native subagent `shell.lineage.parentThreadId` relationships.
 */
export const assertPolicyThreadInCallerGroupWith = Effect.fn(
  "McpPolicyAccess.assertPolicyThreadInCallerGroupWith",
)(function* (
  threads: ThreadShellReader,
  mcpPolicy: McpPolicy.McpPolicyShape | undefined,
  scope: McpInvocationScope,
  targetThreadId: ThreadId,
  options?: ThreadAccessPolicyOptions,
) {
  if (mcpPolicy === undefined || !mcpPolicy.restrictThreadAccessToGroup) return;
  const callerThreadId = scope.thread?.threadId;
  if (callerThreadId === undefined || callerThreadId === targetThreadId) return;

  const [callerShell, targetShell] = yield* Effect.all([
    readShell(threads, callerThreadId),
    readShell(threads, targetThreadId),
  ]);

  if (scope.threadGroups === true) {
    const callerGroupId = callerShell?.group?.id ?? null;
    const targetGroupId = targetShell?.group?.id ?? null;
    if (callerGroupId !== null && targetGroupId !== null && callerGroupId === targetGroupId) {
      return;
    }
  }

  if (
    yield* isNativeDescendantOf(
      threads,
      targetThreadId,
      targetShell?.lineage.parentThreadId ?? null,
      callerThreadId,
    )
  ) {
    return;
  }

  if (
    options?.allowDirectParent === true &&
    callerShell?.lineage.parentThreadId === targetThreadId
  ) {
    return;
  }

  return yield* denied(
    `MCP policy restricts thread access to the caller's thread group and native subagents; thread '${targetThreadId}' is outside this caller's group and lineage.`,
  );
});

const assertPolicyThreadInCallerGroup = Effect.fn(
  "McpPolicyAccess.assertPolicyThreadInCallerGroup",
)(function* (
  scope: McpInvocationScope,
  targetThreadId: ThreadId,
  options?: ThreadAccessPolicyOptions,
) {
  const mcpPolicy = Option.getOrUndefined(yield* Effect.serviceOption(McpPolicy.McpPolicy));
  if (mcpPolicy === undefined || !mcpPolicy.restrictThreadAccessToGroup) return;
  const callerThreadId = scope.thread?.threadId;
  if (callerThreadId === undefined || callerThreadId === targetThreadId) return;

  const threads = Option.getOrUndefined(
    yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService),
  );
  if (threads === undefined) {
    return yield* denied(
      "MCP policy could not verify thread access because ThreadManagementService is unavailable.",
    );
  }
  yield* assertPolicyThreadInCallerGroupWith(threads, mcpPolicy, scope, targetThreadId, options);
});

/**
 * Enforces both group/subagent restriction and project/worktree containment for a target thread.
 */
export const assertPolicyThreadAccess = Effect.fn("McpPolicyAccess.assertPolicyThreadAccess")(
  function* (
    scope: McpInvocationScope,
    target: PolicyThreadTarget,
    options?: ThreadAccessPolicyOptions,
  ) {
    yield* assertPolicyThreadInCallerGroup(scope, target.id, options);
    yield* assertPolicyThreadTargetAllowed(target);
  },
);

export const isPolicyProjectAllowed = (projectOrId: ProjectId | PolicyProjectTarget) =>
  assertPolicyProjectAllowed(projectOrId).pipe(Effect.isSuccess);

export const isPolicyThreadAllowed = (
  scope: McpInvocationScope,
  target: PolicyThreadTarget,
  options?: ThreadAccessPolicyOptions,
) => assertPolicyThreadAccess(scope, target, options).pipe(Effect.isSuccess);
