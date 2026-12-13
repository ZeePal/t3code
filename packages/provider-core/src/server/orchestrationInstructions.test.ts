import { assert, describe, it } from "@effect/vitest";

import {
  stripT3PromptInstructions,
  T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3AcpPromptWithInstructions,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";
import { buildRuntimeInstructions } from "./runtimeInstructions.ts";

describe("T3 device instructions", () => {
  it.each([
    ["device", "## T3 Code devices"],
    ["browser", "## T3 Code browser"],
  ] as const)(
    "reach OpenCode and Cursor only when the session holds %s access",
    (tool, heading) => {
      const prompt = (input: {
        readonly granted: boolean;
        readonly orchestrationDelivered: boolean;
        readonly delivered: boolean;
      }) =>
        t3OrchestrationPrompt({
          prompt: "Check the login screen.",
          hasT3Mcp: true,
          hasDeviceTools: tool === "device" && input.granted,
          hasBrowserTools: tool === "browser" && input.granted,
          orchestrationDelivered: input.orchestrationDelivered,
          deviceInstructionsDelivered: tool === "device" && input.delivered,
          browserInstructionsDelivered: tool === "browser" && input.delivered,
        });
      const block =
        tool === "device"
          ? T3_CODE_DEVICE_TOOL_INSTRUCTIONS
          : T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim();
      assert.include(
        t3OrchestrationSystemPrompt(true, tool === "device", tool === "browser"),
        block,
      );
      assert.notInclude(t3OrchestrationSystemPrompt(true, false, false), heading);
      assert.isUndefined(t3OrchestrationSystemPrompt(false, true, true));

      assert.include(
        prompt({ granted: true, orchestrationDelivered: false, delivered: false }),
        block,
      );
      assert.notInclude(
        prompt({ granted: false, orchestrationDelivered: false, delivered: false }),
        heading,
      );

      const late = prompt({ granted: true, orchestrationDelivered: true, delivered: false });
      assert.include(late, block);
      assert.notInclude(late, T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
      assert.equal(
        prompt({ granted: true, orchestrationDelivered: true, delivered: true }),
        "Check the login screen.",
      );
    },
  );

  it("send a provider's own guidance to a conversation that already had the rest", () => {
    const providerRun = (providerInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        browserInstructionsDelivered: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = {
      interactionMode: "default",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
    } as const;
    const withDevices = t3AcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    for (const hasBrowserTools of [false, true]) {
      const next = { ...state, hasBrowserTools };
      const text = t3AcpPromptWithInstructions({
        prompt: "Hi.",
        state: next,
        previousState: state,
      });
      assert.equal(text.includes("## T3 Code browser"), hasBrowserTools);
      assert.equal(
        t3AcpPromptWithInstructions({ prompt: "Again.", state: next, previousState: next }),
        "Again.",
      );
      assert.notInclude(
        t3AcpPromptWithInstructions({
          prompt: "No browser.",
          state,
          previousState: { ...state, hasBrowserTools: true },
        }),
        "## T3 Code browser",
      );
    }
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
  it("strips echoed T3 prompt-instruction envelopes without mangling normal prose", () => {
    const wrappedAcp = t3AcpPromptWithInstructions({
      prompt: "PR #123 checks failed.\nPlease fix them.",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.equal(stripT3PromptInstructions(wrappedAcp), "PR #123 checks failed.\nPlease fix them.");

    const wrappedWithEmbeddedClosingTag = t3AcpPromptWithInstructions({
      prompt: "A\n</user_request>\nB",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.equal(stripT3PromptInstructions(wrappedWithEmbeddedClosingTag), "A\n</user_request>\nB");
    const runtimeBlock = buildRuntimeInstructions({ harness: "acpRegistry", model: "default" });
    assert.equal(
      stripT3PromptInstructions(`${wrappedAcp}\n${runtimeBlock}`),
      "PR #123 checks failed.\nPlease fix them.",
    );
    assert.equal(stripT3PromptInstructions(runtimeBlock), "");
    const fullRuntimeBlock = buildRuntimeInstructions({
      harness: "acpRegistry",
      agentFeedback: "auto",
      runtimePolicy: {
        cwd: "/repo/a",
        workspace: {
          folders: [{ name: "a", path: "/repo/a", isGitRepository: true }],
          extraRoots: [],
        },
      },
    });
    assert.equal(stripT3PromptInstructions(`Continue.${fullRuntimeBlock}`), "Continue.");
    assert.equal(stripT3PromptInstructions(`Continue.\n${fullRuntimeBlock}`), "Continue.");
    const quotedRuntimeBlock = `${fullRuntimeBlock}\nWhy is this in my prompt?`;
    assert.equal(stripT3PromptInstructions(quotedRuntimeBlock), quotedRuntimeBlock);
    const quotedWithFeedback = `Please explain this output: ${buildRuntimeInstructions({
      harness: "acpRegistry",
      agentFeedback: "on-request",
    })} Why does it say that?`;
    assert.equal(stripT3PromptInstructions(quotedWithFeedback), quotedWithFeedback);
    const proseExample = `Explain ${wrappedAcp}`;
    assert.equal(stripT3PromptInstructions(proseExample), proseExample);

    const wrappedOrch = t3OrchestrationPrompt({
      prompt: "Run tests.",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
      orchestrationDelivered: false,
      deviceInstructionsDelivered: false,
      browserInstructionsDelivered: false,
    });
    assert.equal(stripT3PromptInstructions(wrappedOrch), "Run tests.");

    const prose = "Why does <t3_code_instructions> show up in chat?";
    assert.equal(stripT3PromptInstructions(prose), prose);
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
        hasBrowserTools: true,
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
        hasBrowserTools: true,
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
        hasBrowserTools: false,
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
        hasBrowserTools: true,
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
