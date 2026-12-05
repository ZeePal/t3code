import { OrchestratorMcpFailure, type ProjectId, type ThreadId } from "@t3tools/contracts";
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

export interface LineagePolicyOptions {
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

/**
 * Enforces `McpPolicy.assertProjectAllowed` for a loaded project or by project id.
 * Fails closed when `McpPolicy` is active and the project cannot be verified.
 */
export const assertPolicyProjectAllowed = Effect.fn("McpPolicyAccess.assertPolicyProjectAllowed")(
  function* (projectOrId: ProjectId | PolicyProjectTarget) {
    const mcpPolicy = Option.getOrUndefined(yield* Effect.serviceOption(McpPolicy.McpPolicy));
    if (mcpPolicy === undefined) return;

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

  yield* assertPolicyProjectAllowed(target.projectId);
  if (target.worktreePath !== null) {
    const serverConfig = Option.getOrUndefined(
      yield* Effect.serviceOption(ServerConfig.ServerConfig),
    );
    yield* mcpPolicy.assertWorktreePathAllowed(target.worktreePath, serverConfig?.worktreesDir);
  }
});

/**
 * Resolves immutable parentage for lineage checks. Never infers parentage from message
 * authorship (`senderThreadId`), because sending a message does not establish ancestry.
 */
const resolveImmutableParentThreadId = Effect.fn("McpPolicyAccess.resolveImmutableParentThreadId")(
  function* (
    threads: Pick<ThreadManagementService.ThreadManagementService["Service"], "getThreadShell">,
    mcpPolicy: McpPolicy.McpPolicyShape,
    threadId: ThreadId,
  ): Effect.fn.Return<ThreadId | null, OrchestratorMcpFailure> {
    const shell = yield* threads.getThreadShell(threadId).pipe(
      Effect.mapError(
        () =>
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: `Unable to verify lineage for thread '${threadId}'.`,
          }),
      ),
    );
    if (shell?.lineage.parentThreadId != null) {
      return shell.lineage.parentThreadId;
    }
    const recorded = mcpPolicy.getLaunchedParent(threadId);
    if (recorded !== undefined) {
      return recorded as ThreadId;
    }
    return null;
  },
);

const isDescendantOf = Effect.fn("McpPolicyAccess.isDescendantOf")(function* (
  threads: Pick<ThreadManagementService.ThreadManagementService["Service"], "getThreadShell">,
  mcpPolicy: McpPolicy.McpPolicyShape,
  descendantId: ThreadId,
  ancestorId: ThreadId,
): Effect.fn.Return<boolean, OrchestratorMcpFailure> {
  const visited = new Set<string>([descendantId]);
  let cursor: ThreadId | null = descendantId;
  for (let depth = 0; depth < MAX_LINEAGE_DEPTH && cursor !== null; depth += 1) {
    const parentId: ThreadId | null = yield* resolveImmutableParentThreadId(
      threads,
      mcpPolicy,
      cursor,
    );
    if (parentId === null) return false;
    if (parentId === ancestorId) return true;
    if (visited.has(parentId)) return false;
    visited.add(parentId);
    cursor = parentId;
  }
  return false;
});

/**
 * Enforces `restrictThreadAccessToLineage` for a target thread.
 */
const assertPolicyThreadInCallerLineage = Effect.fn(
  "McpPolicyAccess.assertPolicyThreadInCallerLineage",
)(function* (scope: McpInvocationScope, targetThreadId: ThreadId, options?: LineagePolicyOptions) {
  const mcpPolicy = Option.getOrUndefined(yield* Effect.serviceOption(McpPolicy.McpPolicy));
  if (mcpPolicy === undefined || !mcpPolicy.restrictThreadAccessToLineage) return;
  const callerThreadId = scope.thread?.threadId;
  if (callerThreadId === undefined || callerThreadId === targetThreadId) return;

  const threads = Option.getOrUndefined(
    yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService),
  );
  if (threads === undefined) {
    return yield* denied(
      "MCP policy could not verify thread lineage because ThreadManagementService is unavailable.",
    );
  }
  if (yield* isDescendantOf(threads, mcpPolicy, targetThreadId, callerThreadId)) {
    return;
  }
  if (options?.allowDirectParent === true) {
    const callerParent = yield* resolveImmutableParentThreadId(threads, mcpPolicy, callerThreadId);
    if (callerParent === targetThreadId) {
      return;
    }
  }
  return yield* denied(
    `MCP policy restricts thread access to the caller and its descendant threads; thread '${targetThreadId}' is outside this caller's lineage.`,
  );
});

/**
 * Enforces both lineage restriction and project/worktree containment for a target thread.
 */
export const assertPolicyThreadAccess = Effect.fn("McpPolicyAccess.assertPolicyThreadAccess")(
  function* (
    scope: McpInvocationScope,
    target: PolicyThreadTarget,
    options?: LineagePolicyOptions,
  ) {
    yield* assertPolicyThreadInCallerLineage(scope, target.id, options);
    yield* assertPolicyThreadTargetAllowed(target);
  },
);

export const isPolicyProjectAllowed = (projectOrId: ProjectId | PolicyProjectTarget) =>
  assertPolicyProjectAllowed(projectOrId).pipe(Effect.isSuccess);

export const isPolicyThreadAllowed = (
  scope: McpInvocationScope,
  target: PolicyThreadTarget,
  options?: LineagePolicyOptions,
) => assertPolicyThreadAccess(scope, target, options).pipe(Effect.isSuccess);
