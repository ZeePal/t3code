import { assert, describe, it } from "@effect/vitest";

import {
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3AcpPromptWithInstructions,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";

describe("T3 device instructions", () => {
  it("reach OpenCode and Cursor only when the session holds device access", () => {
    assert.include(t3OrchestrationSystemPrompt(true, true), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(t3OrchestrationSystemPrompt(true, false), "## T3 Code devices");
    assert.isUndefined(t3OrchestrationSystemPrompt(false, true));

    const firstRun = (hasDeviceTools: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
      });
    assert.include(firstRun(true), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(firstRun(false), "## T3 Code devices");

    const laterRun = (deviceInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools: true,
        orchestrationDelivered: true,
        deviceInstructionsDelivered,
      });
    assert.include(laterRun(false), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(laterRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(laterRun(true), "Check the login screen.");

    // A provider's own guidance reaches a conversation that already had the rest.
    const providerRun = (providerInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = { interactionMode: "default", hasT3Mcp: true, hasDeviceTools: false } as const;
    const withDevices = t3AcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    assert.include(withDevices, T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.equal(
      t3AcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "## T3 Code devices");
    const withProxy = t3AcpPromptWithInstructions({
      prompt: "Render a chart.",
      state: { ...state, toolExposure: "deferred-proxy" },
    });
    assert.include(withProxy, "including `delegate_task`");
    assert.include(withProxy, "tool_call({ name, arguments })");
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "tool_call(");
  });

  it("omits guidance for tools disallowed by MCP policy", () => {
    const allowedTools = new Set([
      "orchestrator_capabilities",
      "delegate_task",
      "task_status",
      "task_cancel",
      "t3_thread_read",
      "html_preview",
      "html_render",
    ]);
    const acp = t3AcpPromptWithInstructions({
      prompt: "Hi.",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: true,
        allowedTools,
      },
    });
    assert.include(acp, "`delegate_task`");
    assert.include(acp, "`t3_thread_read`");
    assert.include(acp, "`html_render`");
    assert.notInclude(acp, "## T3 Code browser");
    assert.notInclude(acp, "## T3 Code devices");
    assert.notInclude(acp, "`preview_*`");
    assert.notInclude(acp, "`t3_thread_organize`");
    assert.notInclude(acp, "`request_secret`");
    assert.notInclude(acp, "`schedule_task`");
    assert.notInclude(acp, "`t3_environment_links`");
    assert.notInclude(acp, "`t3_environment_link`");
    assert.notInclude(acp, "`t3_thread_send`");
    assert.notInclude(acp, "`t3_thread_interrupt`");
    assert.notInclude(acp, "`t3_thread_launch`");
    assert.notInclude(acp, "`create_threads`");
    assert.notInclude(acp, "`t3_thread_handoff`");

    // Deferred-proxy instructions omit disallowed tool categories and tools.
    const deferredAllowed = new Set([
      "delegate_task",
      "t3_thread_read",
      "html_preview",
      "tool_search",
    ]);
    const acpDeferred = t3AcpPromptWithInstructions({
      prompt: "Hi.",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: true,
        toolExposure: "deferred-proxy",
        allowedTools: deferredAllowed,
      },
    });
    assert.include(acpDeferred, "Deferred T3 tools:");
    assert.include(acpDeferred, "`delegate_task`");
    assert.include(acpDeferred, "`t3_thread_*`");
    assert.include(acpDeferred, "`html_preview`");
    assert.notInclude(acpDeferred, "`html_render`");
    assert.notInclude(acpDeferred, "`preview_*`");
    assert.notInclude(acpDeferred, "`device_*`");
    assert.notInclude(acpDeferred, "`t3_project_*`");
    assert.notInclude(acpDeferred, "`t3_worktree_*`");
    assert.notInclude(acpDeferred, "pull requests");
    assert.notInclude(acpDeferred, "`schedule_task`");
    assert.notInclude(acpDeferred, "`request_secret`");
    assert.notInclude(acpDeferred, "orchestrator_capabilities");

    // Without tool_search, deferred-proxy instructions are omitted.
    const acpNoSearch = t3AcpPromptWithInstructions({
      prompt: "Hi.",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        toolExposure: "deferred-proxy",
        allowedTools: new Set(["t3_thread_read"]),
      },
    });
    assert.notInclude(acpNoSearch, "Deferred T3 tools:");
    assert.notInclude(acpNoSearch, "tool_call");
    assert.include(acpNoSearch, "acp-mcp-call t3_thread_read");
    assert.notInclude(acpNoSearch, "delegate_task");

    // Empty allowlist omits ACP fallback entirely.
    const acpEmpty = t3AcpPromptWithInstructions({
      prompt: "Hi.",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: true,
        toolExposure: "deferred-proxy",
        allowedTools: new Set(),
      },
    });
    assert.notInclude(acpEmpty, "ACP fallback:");
    assert.notInclude(acpEmpty, "Deferred T3 tools:");
    assert.notInclude(acpEmpty, "orchestrator_capabilities");
    assert.notInclude(acpEmpty, "delegate_task");
  });
});
