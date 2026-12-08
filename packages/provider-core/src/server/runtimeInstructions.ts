import type { AgentFeedbackMode } from "@t3tools/contracts/settings";

import { isAnyMcpToolAllowed, isMcpToolAllowed } from "./mcpSession.ts";
import type { ProviderAdapterRuntimePolicy } from "./ProviderAdapter.ts";

/** Omit feedback instructions when the tool is disabled. */
export const AGENT_FEEDBACK_INSTRUCTIONS = {
  off: "",
  "on-request": "Use `t3_feedback` only when the user asks you to send T3 feedback.",
  auto: "`t3_feedback` reports are wanted and cheap. Send one, then continue, when a T3 tool or `t3` command fails or gives a wrong result, the user corrects how you use T3 Code, or a T3 capability you looked for is missing. Once per problem; also when the user asks. Only about T3 Code, never the user's code or other tools.",
} satisfies Record<AgentFeedbackMode, string>;

const PULL_REQUEST_LINKING_LINE =
  "Link each PR you create, take over, or push to: link_pull_request, or link_pull_requests for several, full URL, every stack layer, as your next call. Host tools don't link for you. If linking fails, say so. Skip PRs you only read or review and PRs named only as background. Call watch_pull_request when asked to monitor or babysit, or when work you were asked to do, such as a merge, still waits on checks or reviews, even after an earlier unwatch. Finish any needed branch update and push first, then watch and end your turn. Otherwise act now or hand back. Delegated children never watch, even if the brief says babysit. After PR work, a child's last line is: PR <full URL>, head <SHA>, checks and reviews <state>. Links and watches persist across pushes. For PR waits, no sleep, loops, gh --watch, Monitor or ScheduleWakeup. Before handback, call unwatch_pull_request on any PR you watch. When pull_request_* tools are listed, use them, ci_logs and ci_rerun for PRs and checks, not forge CLIs, unless the user asks. pull_request_create links for you.";
const ISSUE_LINKING_LINE =
  "If available, call link_issue for each issue you take on or file, even via CLI; skip issues you only read.";

const PR_FORGE_TOOLS = [
  "pull_request_read",
  "pull_request_list",
  "pull_request_create",
  "pull_request_update",
  "pull_request_respond",
  "pull_request_review",
  "pull_request_merge",
] as const;

/** Session-invariant; harnesses with a native system-prompt append can carry it once per session. */
export const PULL_REQUEST_LINKING_INSTRUCTIONS = `<pull_request_linking>\n${PULL_REQUEST_LINKING_LINE}\n${ISSUE_LINKING_LINE}\n</pull_request_linking>`;

function joinWithAnd(items: ReadonlyArray<string>): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

function buildPullRequestLinkingLine(allowedTools: ReadonlySet<string>): string | undefined {
  const parts: Array<string> = [];
  const canLinkOne = isMcpToolAllowed(allowedTools, "link_pull_request");
  const canLinkMany = isMcpToolAllowed(allowedTools, "link_pull_requests");
  if (canLinkOne && canLinkMany) {
    parts.push(
      "Link each PR you create, take over, or push to: link_pull_request, or link_pull_requests for several, full URL, every stack layer, as your next call. Host tools don't link for you. If linking fails, say so. Skip PRs you only read or review and PRs named only as background.",
    );
  } else if (canLinkOne) {
    parts.push(
      "Link each PR you create, take over, or push to: link_pull_request, full URL, every stack layer, as your next call. Host tools don't link for you. If linking fails, say so. Skip PRs you only read or review and PRs named only as background.",
    );
  } else if (canLinkMany) {
    parts.push(
      "Link each PR you create, take over, or push to: link_pull_requests, full URL, every stack layer, as your next call. Host tools don't link for you. If linking fails, say so. Skip PRs you only read or review and PRs named only as background.",
    );
  }
  if (isMcpToolAllowed(allowedTools, "watch_pull_request")) {
    parts.push(
      "Call watch_pull_request when asked to monitor or babysit, or when work you were asked to do, such as a merge, still waits on checks or reviews, even after an earlier unwatch. Finish any needed branch update and push first, then watch and end your turn. Otherwise act now or hand back. Delegated children never watch, even if the brief says babysit. After PR work, a child's last line is: PR <full URL>, head <SHA>, checks and reviews <state>. Links and watches persist across pushes. For PR waits, no sleep, loops, gh --watch, Monitor or ScheduleWakeup.",
    );
  }
  if (isMcpToolAllowed(allowedTools, "unwatch_pull_request")) {
    parts.push("Before handback, call unwatch_pull_request on any PR you watch.");
  }
  const forgeTools = [
    ...(isAnyMcpToolAllowed(allowedTools, PR_FORGE_TOOLS) ? ["pull_request_* tools"] : []),
    ...(isMcpToolAllowed(allowedTools, "ci_logs") ? ["ci_logs"] : []),
    ...(isMcpToolAllowed(allowedTools, "ci_rerun") ? ["ci_rerun"] : []),
  ];
  if (forgeTools.length > 0) {
    parts.push(
      `For PRs and their checks, prefer ${joinWithAnd(forgeTools)} over forge CLIs; if the user asks for a CLI, use it.`,
    );
  }
  if (isMcpToolAllowed(allowedTools, "pull_request_create")) {
    parts.push("pull_request_create links for you.");
  }
  return parts.length === 0 ? undefined : parts.join(" ");
}

export function buildPullRequestLinkingInstructions(
  allowedTools: ReadonlySet<string> | undefined,
): string {
  if (allowedTools === undefined) return PULL_REQUEST_LINKING_INSTRUCTIONS;
  const prLine = buildPullRequestLinkingLine(allowedTools);
  const lines = [
    ...(prLine === undefined ? [] : [prLine]),
    ...(isMcpToolAllowed(allowedTools, "link_issue") ? [ISSUE_LINKING_LINE] : []),
  ];
  return lines.length === 0
    ? ""
    : `<pull_request_linking>\n${lines.join("\n")}\n</pull_request_linking>`;
}

/** Omit model and effort when the harness can change them without resending this text. */
export function buildRuntimeInstructions(runtime: {
  readonly harness: string;
  readonly agentFeedback?: AgentFeedbackMode;
  readonly model?: string | undefined;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  /** False when the session's system prompt already carries the linking instructions. */
  readonly pullRequestLinking?: boolean;
  /** When an MCP policy is active, omits guidance for disallowed PR/issue/feedback tools. */
  readonly allowedTools?: ReadonlySet<string>;
  /** Adds the folder list of a multi-folder thread. */
  readonly runtimePolicy?: Pick<ProviderAdapterRuntimePolicy, "cwd" | "workspace"> | undefined;
}): string {
  const harness = toSingleLine(runtime.harness);
  const model = toSingleLine(runtime.model ?? "");
  const modelName = toSingleLine(runtime.modelName ?? "");
  const effort = toSingleLine(runtime.reasoningEffort ?? "");
  const modelLabel =
    modelName && modelName !== model ? `${modelName} (model slug: ${model})` : model;
  const modelInfo = model && !isUnnamedSetting(model) ? `, as ${modelLabel}` : "";
  const effortInfo = effort && !isUnnamedSetting(effort) ? ` with ${effort} reasoning effort` : "";
  const runtimeInfo = `<runtime_info>In case you're asked: you are running in T3 Code through the ${harness} harness${modelInfo}${effortInfo}. No need to mention this otherwise. You can embed images, video, and audio using Markdown image syntax with absolute file paths. Link every other file you cite or produce by its absolute path, as in [http.ts:42](/abs/path/http.ts:42), so the user can open it in T3 Code's files viewer.</runtime_info>`;
  const feedbackAllowed = isMcpToolAllowed(runtime.allowedTools, "t3_feedback");
  const feedbackLine = feedbackAllowed
    ? AGENT_FEEDBACK_INSTRUCTIONS[runtime.agentFeedback ?? "off"]
    : "";
  const feedback = feedbackLine ? `\n${feedbackLine}` : "";
  const workspace =
    runtime.runtimePolicy === undefined ? "" : buildWorkspaceInstructions(runtime.runtimePolicy);
  const prLinking =
    runtime.pullRequestLinking === false
      ? ""
      : buildPullRequestLinkingInstructions(runtime.allowedTools);
  const linked = prLinking === "" ? runtimeInfo : `${runtimeInfo}\n\n${prLinking}`;
  return [linked + feedback, ...(workspace === "" ? [] : [workspace])].join("\n\n");
}

const isUnnamedSetting = (value: string) => /^(auto|default)$/i.test(value);

function toSingleLine(value: string): string {
  return value.replaceAll(/\s+/g, " ").trim();
}

// Codex truncates context entries over 4,000 bytes, and this block is sent as its own entry.
const WORKSPACE_INSTRUCTIONS_MAX_BYTES = 3_600;
const FOLDER_NAME_MAX_LENGTH = 64;
// Control characters and Unicode line separators would let a name or path add lines.
const LINE_BREAKING = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const textEncoder = new TextEncoder();

const byteLength = (value: string) => textEncoder.encode(value).length;

/** Names come from users and disk; keep each one a short label that cannot close the block. */
function folderLabel(name: string): string {
  const label = Array.from(
    name.replaceAll(LINE_BREAKING, " ").replaceAll(/[<>`]/g, " ").replaceAll(/\s+/g, " ").trim(),
  );
  if (label.length === 0) return "folder";
  return label.length > FOLDER_NAME_MAX_LENGTH
    ? `${label.slice(0, FOLDER_NAME_MAX_LENGTH - 1).join("")}…`
    : label.join("");
}

const folderPath = (value: string) =>
  value.replaceAll(LINE_BREAKING, "?").replaceAll("<", "‹").replaceAll(">", "›");

/** Lists a multi-folder thread's folders. Empty for single-folder threads, so their text is unchanged. */
export function buildWorkspaceInstructions(
  runtimePolicy: Pick<ProviderAdapterRuntimePolicy, "cwd" | "workspace">,
): string {
  const workspace = runtimePolicy.workspace;
  if (workspace === undefined || workspace.folders.length === 0) return "";
  const head = [
    "<workspace_folders>",
    "This project spans several folders. Each Git repository has its own history and branches: run Git commands inside the repository you change, and commit each one separately.",
    ...(runtimePolicy.cwd === null
      ? []
      : [`- Your working directory: ${folderPath(runtimePolicy.cwd)}`]),
  ];
  const tail = ["</workspace_folders>"];
  const entries = workspace.folders.map(
    (folder) =>
      `- ${folderLabel(folder.name)} (${folder.isGitRepository ? "Git repository" : "folder"}): ${folderPath(folder.path)}`,
  );
  // Reserve room for the line that counts folders left out.
  let budget = WORKSPACE_INSTRUCTIONS_MAX_BYTES - byteLength([...head, ...tail].join("\n")) - 32;
  const shown: Array<string> = [];
  for (const entry of entries) {
    budget -= byteLength(entry) + 1;
    if (budget < 0) break;
    shown.push(entry);
  }
  const hidden = entries.length - shown.length;
  return [...head, ...shown, ...(hidden > 0 ? [`- Not listed: ${hidden} more`] : []), ...tail].join(
    "\n",
  );
}
