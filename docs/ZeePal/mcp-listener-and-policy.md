# MCP Listener, Policy & Dynamic Instructions

## Dedicated MCP-Only HTTP Listener

Exposes T3 Code's `/mcp` endpoint on a separate bindable HTTP listener without exposing the main web/WebSocket control plane (for isolated VMs/containers over a link-local bridge).

- Configured via `--mcp-host`, `--mcp-port`, `--mcp-advertise-url`, or `listener` in `mcp-policy.json`.
- Shares route services once across the main and dedicated MCP routers.

## Default-Deny Policy (`mcp-policy.json`)

Loaded from `<stateDir>/mcp-policy.json` (e.g. `~/.t3/userdata/mcp-policy.json`, or `~/.t3/dev/mcp-policy.json` in dev; override via `--mcp-policy` / `T3CODE_MCP_POLICY_PATH`). Missing or empty files default to deny-all; invalid JSON, unknown keys, or unknown tool names fail startup.

Supported fields:

- `version`: `1`
- `allowTools`: explicit list of built-in T3 MCP tool names (hidden and enforced pre-handler)
- `allowedWorkspaceRoots` / `allowedWorktreeRoots`: canonicalized root paths (`~` expanded; symlink-safe containment, fail-closed on symlink loops/unresolvable paths). Managed scratch thread folders under `<baseDir>/scratch/` are automatically approved when `allowScratch` is enabled.
- `allowedProjectIds`: optional explicit project ID allowlist
- `allowScratch`: allow targeting managed scratch projects and their `<baseDir>/scratch/` thread folders (default `true`; set `false` to block scratch). Cross-thread scratch access is still gated by `restrictThreadAccessToGroup`.
- `allowOAuth`, `allowPeerLinks`, `allowEvents`: default `false`
- `restrictThreadAccessToGroup`: default `true`
  - **Self**: always allowed.
  - **Same thread group**: when **Settings → Labs → Thread groups** (`threadGroupsEnabled`) is enabled and both caller and target share a non-null `group.id`, grants bidirectional read and send (dragging threads in or out of a group in the sidebar dynamically grants or revokes access). Upstream `SpawnGroup` automatically groups threads spawned via `t3_thread_launch`, `create_threads`, and `thread.fork`.
  - **Native subagent lineage**: continues allowing native `shell.lineage.parentThreadId` relationships (`delegate_task` parent→descendant access and direct subagent→parent `t3_thread_send`).
  - **Fail-closed when Labs toggle is off**: when `threadGroupsEnabled` is off, thread-group grants are disabled and access fails closed to self + native subagents.
  - **Group forgery prevented**: `t3_thread_group` is excluded by default-deny unless explicitly listed in `allowTools`.
  - **Containment & attribution**: workspace/project/worktree containment (`allowedWorkspaceRoots`, `allowedWorktreeRoots`, `allowedProjectIds`, `allowScratch`) is always enforced alongside group membership, and `t3_thread_send` keeps the forced peer-agent attribution prefix.
- `listener`: `{ host, port, advertiseUrl }`

Host file reads in `HtmlRender` and MCP tool handlers are also restricted to approved workspace/worktree roots (`McpPolicyAccess`).

### Example `mcp-policy.json`

```json
{
  "version": 1,
  "allowTools": [
    "orchestrator_capabilities",
    "delegate_task",
    "task_status",
    "task_cancel",
    "create_threads",
    "t3_thread_launch",
    "t3_thread_read",
    "t3_thread_send",
    "t3_worktree_handoff",
    "html_preview",
    "html_render"
  ],
  "allowedWorkspaceRoots": ["~/git"],
  "allowedWorktreeRoots": ["~/.t3/worktrees"],
  "allowScratch": true,
  "listener": {
    "host": "169.254.100.1",
    "port": 4100,
    "advertiseUrl": "http://169.254.100.1:4100/mcp"
  }
}
```

## Dynamic MCP Instructions & Tool Schemas

When `mcp-policy.json` is active, `McpSessionRegistry` attaches `allowedTools` to each provider's `McpProviderSessionConfig`:

- **Instruction builders** (`orchestrationInstructions.ts`, `runtimeInstructions.ts`, and provider adapters including Antigravity, Claude, Codex, Copilot, Cursor, Muse, OpenCode, and Pi) filter out guidance for disallowed tools (including ACP deferred-proxy/fallback guidance, `<pull_request_linking>`, browser/device guidance, `t3_feedback`, `t3_background_wait`, and `send_to_user`) so agents only receive instructions for tools they can actually call. Pi bakes the policy-filtered instructions directly into its materialized `pi-t3-mcp-extension.ts` file (keeping the upstream filename and spawned-process env var interface unchanged).
- **`tool_search` & `tool_call`**: `McpHttpServer` dynamically builds the `tool_search` schema description from `policy.allowedTools` so disallowed categories/tools are never listed as examples, and omits `tool_call` when `tool_search` is disallowed by policy.
