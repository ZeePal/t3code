import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";

const TOOL_SEARCH_PREFIX =
  "Find T3 Code tools you do not have yet. If tool_call is available, pass it the returned tool's name and your arguments. Otherwise search loads the tools so you can call them by name.";

const TOOL_SEARCH_DEFAULT_DESCRIPTION = `${TOOL_SEARCH_PREFIX} Search by name or purpose: threads (t3_thread_*), projects (t3_project_*), worktrees, preview_* browser, device_*, html_preview/html_render, schedule_task, pull requests and guides, attachments, request_secret, environment links. Exact names work too.`;

const hasAny = (allowed: ReadonlySet<string>, names: ReadonlyArray<string>): boolean =>
  names.some((name) => allowed.has(name));

const hasPrefix = (allowed: ReadonlySet<string>, prefix: string): boolean => {
  for (const name of allowed) {
    if (name.startsWith(prefix)) return true;
  }
  return false;
};

const PR_TOOLS = [
  "link_pull_request",
  "link_pull_requests",
  "unlink_pull_request",
  "unlink_pull_requests",
  "list_thread_pull_requests",
  "watch_pull_request",
  "unwatch_pull_request",
  "ci_logs",
  "ci_rerun",
] as const;

const PR_GUIDE_TOOLS = ["write_pull_request_guides", "read_pull_request_guide"] as const;

/** Builds the `tool_search` description, omitting categories disallowed by MCP policy. */
export function buildToolSearchDescription(allowedTools?: ReadonlySet<string>): string {
  if (allowedTools === undefined) return TOOL_SEARCH_DEFAULT_DESCRIPTION;

  const categories: Array<string> = [];
  if (
    hasPrefix(allowedTools, "t3_thread_") ||
    hasAny(allowedTools, ["create_threads", "t3_queue", "t3_pending_request", "t3_submit_output"])
  ) {
    categories.push(hasPrefix(allowedTools, "t3_thread_") ? "threads (t3_thread_*)" : "threads");
  }
  if (hasPrefix(allowedTools, "t3_project_")) {
    categories.push("projects (t3_project_*)");
  }
  if (hasPrefix(allowedTools, "t3_worktree_")) {
    categories.push("worktrees");
  }
  if (hasPrefix(allowedTools, "preview_") || hasPrefix(allowedTools, "t3_preview_")) {
    categories.push(hasPrefix(allowedTools, "preview_") ? "preview_* browser" : "browser tabs");
  }
  if (hasPrefix(allowedTools, "device_")) {
    categories.push("device_*");
  }
  const allowHtmlPreview = allowedTools.has("html_preview");
  const allowHtmlRender = allowedTools.has("html_render");
  if (allowHtmlPreview && allowHtmlRender) {
    categories.push("html_preview/html_render");
  } else if (allowHtmlPreview) {
    categories.push("html_preview");
  } else if (allowHtmlRender) {
    categories.push("html_render");
  }
  if (allowedTools.has("schedule_task")) {
    categories.push("schedule_task");
  } else if (
    hasAny(allowedTools, [
      "list_scheduled_tasks",
      "delete_scheduled_task",
      "run_scheduled_task_now",
    ])
  ) {
    categories.push("scheduled tasks");
  }
  const allowPr = hasPrefix(allowedTools, "pull_request_") || hasAny(allowedTools, PR_TOOLS);
  const allowGuides = hasAny(allowedTools, PR_GUIDE_TOOLS);
  if (allowPr && allowGuides) {
    categories.push("pull requests and guides");
  } else if (allowPr) {
    categories.push("pull requests");
  } else if (allowGuides) {
    categories.push("pull request guides");
  }
  if (
    hasAny(allowedTools, [
      "t3_attachment_prepare_upload",
      "t3_attachment_discard",
      "t3_thread_send_attachments",
    ])
  ) {
    categories.push("attachments");
  }
  if (allowedTools.has("request_secret")) {
    categories.push("request_secret");
  }
  if (
    hasAny(allowedTools, ["t3_environment_links", "t3_environment_link", "t3_environment_unlink"])
  ) {
    categories.push("environment links");
  }

  if (categories.length === 0) {
    return `${TOOL_SEARCH_PREFIX} Search by tool name or purpose.`;
  }
  return `${TOOL_SEARCH_PREFIX} Search by name or purpose: ${categories.join(", ")}. Exact names work too.`;
}

const ToolSearchTool = Tool.make(McpToolExposure.TOOL_SEARCH, {
  description: TOOL_SEARCH_DEFAULT_DESCRIPTION,
  parameters: Schema.Struct({ query: Schema.String.check(Schema.isMaxLength(500)) }),
  success: Schema.Struct({
    tools: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.String,
        inputSchema: Schema.optional(Schema.Unknown),
      }),
    ),
    notice: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [McpInvocationContext.McpInvocationContext, McpToolExposure.McpToolExposure],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ToolSearchToolkit = Toolkit.make(ToolSearchTool);
