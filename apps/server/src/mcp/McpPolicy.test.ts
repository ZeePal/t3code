import { assert, it } from "@effect/vitest";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import { HttpClient, HttpClientRequest, type HttpClientResponse, HttpRouter } from "effect/http";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { MCP_TOOL_EXPOSURE_HEADER } from "@t3tools/provider-core/server/mcpSession";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpPolicy from "./McpPolicy.ts";
import * as McpPolicyAccess from "./McpPolicyAccess.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as McpToolAccess from "./McpToolAccess.ts";

const ProbeToolA = Tool.make("orchestrator_capabilities", {
  description: "Allowed probe tool.",
  parameters: Schema.Struct({ note: Schema.optional(Schema.String) }),
  success: Schema.Struct({ ok: Schema.Boolean }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
});

const ProbeToolB = Tool.make("t3_project_delete", {
  description: "Disabled destructive probe tool.",
  parameters: Schema.Struct({ note: Schema.optional(Schema.String) }),
  success: Schema.Struct({ ok: Schema.Boolean }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
});

const ProbeToolkit = Toolkit.make(ProbeToolA, ProbeToolB);

const environmentId = EnvironmentId.make("env-policy-test");
const threadId = ThreadId.make("thread-policy-test");

const makeProbeServer = (options: {
  readonly policy: McpPolicy.McpPolicyDocument | undefined;
  readonly onA?: () => void;
  readonly onB?: () => void;
  readonly clientAuth?: McpInvocationContext.McpInvocationScope | undefined;
}) => {
  const handlers = McpToolAccess.toLayer(ProbeToolkit, {
    orchestrator_capabilities: McpToolAccess.reads(() =>
      Effect.sync(() => {
        options.onA?.();
        return { ok: true };
      }),
    ),
    t3_project_delete: McpToolAccess.reads(() =>
      Effect.sync(() => {
        options.onB?.();
        return { ok: true };
      }),
    ),
  });
  const mcpLayer = McpHttpServer.layerMcpTransport(
    Layer.mergeAll(
      McpHttpServer.toolkitRegistration(ProbeToolkit, handlers),
      McpHttpServer.layerToolSearch,
    ),
  ).pipe(
    Layer.provide(
      Layer.mock(McpSessionRegistry.McpSessionRegistry)({
        resolve: (token) =>
          Effect.succeed(
            token === "thread-token"
              ? {
                  environmentId,
                  requestNamespace: "session-policy-test",
                  thread: {
                    threadId,
                    providerSessionId: "session-policy-test",
                    providerInstanceId: ProviderInstanceId.make("codex"),
                  },
                  client: undefined,
                  capabilities: new Set(["orchestration"] as const),
                  issuedAt: 1,
                }
              : undefined,
          ),
      }),
    ),
    Layer.provide(
      Layer.succeed(McpHttpServer.McpClientAuthenticator, {
        authenticate: () => Effect.succeed(options.clientAuth),
      }),
    ),
  );
  return HttpRouter.serve(mcpLayer, { disableLogger: true }).pipe(
    Layer.provideMerge(NodeHttpServer.layerTest),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-policy-http-" })),
    Layer.provide(McpPolicy.layerTest(options.policy)),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(NodeServices.layer),
  );
};

const mcpPost = (
  token: string,
  body: Record<string, unknown>,
  sessionId?: string,
  extraHeaders?: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    let request = HttpClientRequest.post("/mcp").pipe(
      HttpClientRequest.setHeader("authorization", `Bearer ${token}`),
      HttpClientRequest.setHeader("accept", "application/json, text/event-stream"),
      HttpClientRequest.setHeader("mcp-protocol-version", "2025-06-18"),
    );
    if (sessionId !== undefined) {
      request = HttpClientRequest.setHeader(request, "mcp-session-id", sessionId);
    }
    if (extraHeaders !== undefined) {
      for (const [key, value] of Object.entries(extraHeaders)) {
        request = HttpClientRequest.setHeader(request, key, value);
      }
    }
    return yield* client.execute(HttpClientRequest.bodyJsonUnsafe(request, body));
  });

const mcpInitialize = (token: string) =>
  Effect.gen(function* () {
    const resp = yield* mcpPost(token, {
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "mcp-policy-test", version: "1.0.0" },
      },
    });
    assert.equal(resp.status, 200);
    const sessionId = resp.headers["mcp-session-id"];
    assert.isDefined(sessionId);
    return sessionId!;
  });

const parseMcpBody = (resp: HttpClientResponse.HttpClientResponse) =>
  Effect.gen(function* () {
    const text = yield* resp.text;
    const dataLine = text
      .split("\n")
      .find((line) => line.startsWith("data:"))
      ?.slice("data:".length)
      .trim();
    return JSON.parse(dataLine ?? text) as Record<string, unknown>;
  });

it.layer(NodeServices.layer)("McpPolicy loader and containment", (it) => {
  it.effect("defaults to deny-all when policy file is missing or empty", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcp-policy-" });

      const missing = yield* McpPolicy.loadFromFile(path.join(dir, "does-not-exist.json"));
      assert.isFalse(missing.hasEnabledTools);
      assert.isFalse(missing.isToolAllowed("orchestrator_capabilities"));
      assert.isFalse(missing.allowOAuth);
      assert.isFalse(missing.allowPeerLinks);
      assert.isFalse(missing.allowEvents);
      assert.isFalse(missing.allowScratch);
      assert.isTrue(missing.restrictThreadAccessToLineage);

      const emptyFile = path.join(dir, "empty.json");
      yield* fs.writeFileString(emptyFile, "   \n  ");
      const empty = yield* McpPolicy.loadFromFile(emptyFile);
      assert.isFalse(empty.hasEnabledTools);
      assert.isFalse(empty.isToolAllowed("delegate_task"));
    }),
  );

  it.effect("rejects unknown tool names and unknown policy fields at startup", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcp-policy-bad-" });

      const unknownToolFile = path.join(dir, "unknown-tool.json");
      yield* fs.writeFileString(
        unknownToolFile,
        JSON.stringify({
          version: 1,
          allowTools: ["orchestrator_capabilities", "not_a_real_tool"],
        }),
      );
      const badTool = yield* McpPolicy.loadFromFile(unknownToolFile).pipe(Effect.result);
      assert.equal(badTool._tag, "Failure");
      if (badTool._tag === "Failure") {
        assert.include(badTool.failure.message, "not_a_real_tool");
      }

      const unknownFieldFile = path.join(dir, "unknown-field.json");
      yield* fs.writeFileString(
        unknownFieldFile,
        JSON.stringify({ version: 1, allowedTools: ["delegate_task"] }),
      );
      const badField = yield* McpPolicy.loadFromFile(unknownFieldFile).pipe(Effect.result);
      assert.equal(badField._tag, "Failure");
      if (badField._tag === "Failure") {
        assert.include(badField.failure.message, "allowedTools");
      }
    }),
  );

  it.effect("enforces canonical containment against lexical prefixes and symlinks", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const base = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcp-roots-" });
      const approved = path.join(base, "proj");
      const siblingPrefix = path.join(base, "proj-evil");
      const outside = path.join(base, "outside");
      const worktrees = path.join(base, "worktrees");
      yield* fs.makeDirectory(approved, { recursive: true });
      yield* fs.makeDirectory(siblingPrefix, { recursive: true });
      yield* fs.makeDirectory(outside, { recursive: true });
      yield* fs.makeDirectory(worktrees, { recursive: true });
      const symlinkEscape = path.join(approved, "escape");
      yield* fs.symlink(outside, symlinkEscape);

      const policy = yield* McpPolicy.fromDocument({
        version: 1,
        allowTools: ["delegate_task", "t3_thread_launch", "t3_worktree_handoff"],
        allowedProjectIds: ["proj-1"],
        allowedWorkspaceRoots: [approved],
        allowedWorktreeRoots: [worktrees],
      });

      // Approved project inside approved root succeeds
      yield* policy.assertProjectAllowed({ projectId: "proj-1", workspaceRoot: approved });

      // Wrong project ID rejected even inside approved root
      const wrongId = yield* policy
        .assertProjectAllowed({ projectId: "proj-2", workspaceRoot: approved })
        .pipe(Effect.result);
      assert.equal(wrongId._tag, "Failure");

      // Lexical prefix sibling rejected
      const prefixFail = yield* policy
        .assertProjectAllowed({ projectId: "proj-1", workspaceRoot: siblingPrefix })
        .pipe(Effect.result);
      assert.equal(prefixFail._tag, "Failure");

      // Symlink escaping approved root rejected
      const symlinkFail = yield* policy
        .assertProjectAllowed({ projectId: "proj-1", workspaceRoot: symlinkEscape })
        .pipe(Effect.result);
      assert.equal(symlinkFail._tag, "Failure");

      // Scratch project rejected by default
      const scratchFail = yield* policy
        .assertProjectAllowed({ projectId: "proj-1", workspaceRoot: approved, isScratch: true })
        .pipe(Effect.result);
      assert.equal(scratchFail._tag, "Failure");

      // Scratch project allowed when allowScratch: true, even when workspaceRoot is outside allowedWorkspaceRoots
      const scratchAllowedPolicy = yield* McpPolicy.fromDocument({
        version: 1,
        allowTools: ["t3_thread_launch"],
        allowScratch: true,
        allowedWorkspaceRoots: [approved],
      });
      yield* scratchAllowedPolicy.assertProjectAllowed({
        projectId: "scratch-proj",
        workspaceRoot: path.join(base, "scratch"),
        isScratch: true,
      });

      // Worktree destination inside approved worktree root (not yet created) allowed
      yield* policy.assertWorktreePathAllowed(path.join(worktrees, "new-branch"));

      // Worktree traversal escaping approved worktree root rejected
      const wtTraversal = yield* policy
        .assertWorktreePathAllowed(path.join(worktrees, "..", "outside", "branch"))
        .pipe(Effect.result);
      assert.equal(wtTraversal._tag, "Failure");

      // Launched thread creator tracking
      yield* policy.recordLaunchedThread("child-1", "parent-1");
      assert.equal(policy.getLaunchedParent("child-1"), "parent-1");
      yield* policy.recordLaunchedThread("same", "same");
      assert.isUndefined(policy.getLaunchedParent("same"));
    }),
  );

  it.effect(
    "expands ~ in workspace/worktree roots, validates listener, and resolves default path",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fakeHome = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcp-home-" });
        const gitDir = path.join(fakeHome, "git");
        const wtDir = path.join(fakeHome, ".t3", "worktrees");
        yield* fs.makeDirectory(gitDir, { recursive: true });
        yield* fs.makeDirectory(wtDir, { recursive: true });

        const policy = yield* McpPolicy.fromDocument({
          version: 1,
          allowTools: ["delegate_task"],
          allowedWorkspaceRoots: ["~/git"],
          allowedWorktreeRoots: ["~/.t3/worktrees"],
          listener: {
            host: "169.254.100.1",
            port: 4100,
            advertiseUrl: "http://169.254.100.1:4100/mcp",
          },
        }).pipe(Effect.provideService(HostProcess.HomeDirectory, fakeHome));

        yield* policy.assertProjectAllowed({
          projectId: "proj-home",
          workspaceRoot: path.join(gitDir, "repo"),
        });
        yield* policy.assertWorktreePathAllowed(path.join(wtDir, "branch-1"));
        assert.equal(policy.listener?.host, "169.254.100.1");
        assert.equal(policy.listener?.port, 4100);
        assert.equal(policy.listener?.advertiseUrl, "http://169.254.100.1:4100/mcp");

        const badUrl = yield* McpPolicy.fromDocument({
          version: 1,
          listener: { advertiseUrl: "file:///etc/passwd" },
        }).pipe(Effect.result);
        assert.equal(badUrl._tag, "Failure");

        const stateDir = path.join(fakeHome, ".t3", "userdata");
        const defaultPath = yield* McpPolicy.defaultMcpPolicyPath(stateDir);
        assert.equal(defaultPath, path.join(stateDir, "mcp-policy.json"));
      }),
  );
});

it.effect("default-deny hides all tools and blocks direct calls before handlers run", () =>
  Effect.gen(function* () {
    let calledA = 0;
    let calledB = 0;
    yield* Effect.gen(function* () {
      const sessionId = yield* mcpInitialize("thread-token");
      const listResp = yield* mcpPost(
        "thread-token",
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {},
        },
        sessionId,
      );
      assert.equal(listResp.status, 200);
      const listed = (yield* parseMcpBody(listResp)) as {
        result?: { tools?: ReadonlyArray<{ name: string }> };
      };
      assert.deepEqual(listed.result?.tools ?? [], []);

      // Even deferred-proxy mode exposes no tool_search or tool_call under default-deny.
      const proxyListResp = yield* mcpPost(
        "thread-token",
        {
          jsonrpc: "2.0",
          id: 11,
          method: "tools/list",
          params: {},
        },
        sessionId,
        { [MCP_TOOL_EXPOSURE_HEADER]: "deferred-proxy" },
      );
      const proxyListed = (yield* parseMcpBody(proxyListResp)) as {
        result?: { tools?: ReadonlyArray<{ name: string }> };
      };
      assert.deepEqual(proxyListed.result?.tools ?? [], []);

      const callResp = yield* mcpPost(
        "thread-token",
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "t3_project_delete", arguments: {} },
        },
        sessionId,
      );
      const callJson = (yield* parseMcpBody(callResp)) as {
        error?: unknown;
        result?: { isError?: boolean };
      };
      assert.isTrue(callJson.error !== undefined || callJson.result?.isError === true);
      assert.equal(calledA, 0);
      assert.equal(calledB, 0);
    }).pipe(
      Effect.provide(
        makeProbeServer({
          policy: undefined,
          onA: () => {
            calledA += 1;
          },
          onB: () => {
            calledB += 1;
          },
        }),
      ),
    );
  }),
);

it.effect(
  "allowlist exposes only enabled tools and blocks disabled tools even via tool_search",
  () =>
    Effect.gen(function* () {
      let calledA = 0;
      let calledB = 0;
      yield* Effect.gen(function* () {
        const sessionId = yield* mcpInitialize("thread-token");
        const listResp = yield* mcpPost(
          "thread-token",
          {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/list",
            params: {},
          },
          sessionId,
        );
        const listed = (yield* parseMcpBody(listResp)) as {
          result?: { tools?: ReadonlyArray<{ name: string }> };
        };
        assert.deepEqual(
          (listed.result?.tools ?? []).map((t) => t.name),
          ["orchestrator_capabilities"],
        );

        // Deferred-proxy lists tool_search with a policy-filtered description (no disallowed categories).
        const proxyListResp = yield* mcpPost(
          "thread-token",
          {
            jsonrpc: "2.0",
            id: 12,
            method: "tools/list",
            params: {},
          },
          sessionId,
          { [MCP_TOOL_EXPOSURE_HEADER]: "deferred-proxy" },
        );
        const proxyListed = (yield* parseMcpBody(proxyListResp)) as {
          result?: { tools?: ReadonlyArray<{ name: string; description?: string }> };
        };
        const toolSearchEntry = (proxyListed.result?.tools ?? []).find(
          (t) => t.name === "tool_search",
        );
        assert.isDefined(toolSearchEntry);
        const searchDesc = toolSearchEntry?.description ?? "";
        assert.include(searchDesc, "threads (t3_thread_*)");
        assert.include(searchDesc, "html_preview");
        assert.notInclude(searchDesc, "html_render");
        assert.notInclude(searchDesc, "preview_*");
        assert.notInclude(searchDesc, "device_*");
        assert.notInclude(searchDesc, "schedule_task");
        assert.notInclude(searchDesc, "pull requests");
        assert.notInclude(searchDesc, "request_secret");
        assert.notInclude(searchDesc, "environment links");
        assert.notInclude(searchDesc, "t3_project_*");
        assert.notInclude(searchDesc, "worktrees");
        assert.notInclude(searchDesc, "attachments");

        // tool_search finds only allowed tools, never t3_project_delete
        const searchResp = yield* mcpPost(
          "thread-token",
          {
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "tool_search", arguments: { query: "project delete" } },
          },
          sessionId,
        );
        const searchJson = (yield* parseMcpBody(searchResp)) as {
          result?: { structuredContent?: { tools?: ReadonlyArray<{ name: string }> } };
        };
        assert.deepEqual(searchJson.result?.structuredContent?.tools ?? [], []);

        // Direct call to disabled tool fails and never reaches handler
        const disabledCall = yield* mcpPost(
          "thread-token",
          {
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: "t3_project_delete", arguments: {} },
          },
          sessionId,
        );
        const disabledJson = (yield* parseMcpBody(disabledCall)) as {
          error?: unknown;
          result?: { isError?: boolean };
        };
        assert.isTrue(disabledJson.error !== undefined || disabledJson.result?.isError === true);
        assert.equal(calledB, 0);

        // Direct call to allowed tool succeeds
        const allowedCall = yield* mcpPost(
          "thread-token",
          {
            jsonrpc: "2.0",
            id: 4,
            method: "tools/call",
            params: { name: "orchestrator_capabilities", arguments: {} },
          },
          sessionId,
        );
        assert.equal(allowedCall.status, 200);
        assert.equal(calledA, 1);
      }).pipe(
        Effect.provide(
          makeProbeServer({
            policy: {
              version: 1,
              allowTools: [
                "orchestrator_capabilities",
                "t3_thread_read",
                "html_preview",
                "tool_search",
              ],
            },
            onA: () => {
              calledA += 1;
            },
            onB: () => {
              calledB += 1;
            },
          }),
        ),
      );
    }),
);

it.effect("blocks outside OAuth and linked peer callers unless explicitly enabled in policy", () =>
  Effect.gen(function* () {
    const outsideClient: McpInvocationContext.McpInvocationScope = {
      environmentId,
      requestNamespace: "oauth-session",
      thread: undefined,
      client: {
        sessionId: "oauth-session",
        label: "test-oauth-client",
        access: "read-only",
        linked: false,
      },
      capabilities: new Set(["orchestration"] as const),
      issuedAt: 1,
    };
    const peerClient: McpInvocationContext.McpInvocationScope = {
      ...outsideClient,
      client: { ...outsideClient.client!, linked: true },
    };

    // Outside OAuth rejected when allowOAuth is false
    yield* Effect.gen(function* () {
      const resp = yield* mcpPost("oauth-token.sig", {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "oauth-test", version: "1.0.0" },
        },
      });
      assert.equal(resp.status, 403);
    }).pipe(
      Effect.provide(
        makeProbeServer({
          policy: { version: 1, allowTools: ["orchestrator_capabilities"], allowOAuth: false },
          clientAuth: outsideClient,
        }),
      ),
    );

    // Linked peer rejected when allowPeerLinks is false
    yield* Effect.gen(function* () {
      const resp = yield* mcpPost("peer-token.sig", {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "peer-test", version: "1.0.0" },
        },
      });
      assert.equal(resp.status, 403);
    }).pipe(
      Effect.provide(
        makeProbeServer({
          policy: {
            version: 1,
            allowTools: ["orchestrator_capabilities"],
            allowOAuth: true,
            allowPeerLinks: false,
          },
          clientAuth: peerClient,
        }),
      ),
    );
  }),
);

it.effect("McpSessionRegistry prefers mcpAdvertiseUrl, then McpListenerEndpoint", () =>
  Effect.gen(function* () {
    const makeRegistryLayer = <E>(
      configLayer: Layer.Layer<ServerConfig.ServerConfig, E, FileSystem.FileSystem | Path.Path>,
    ) =>
      McpSessionRegistry.layer.pipe(
        Layer.provide(
          Layer.succeed(McpSessionRegistry.McpListenerEndpoint, {
            url: "http://169.254.100.1:4100/mcp",
          }),
        ),
        Layer.provide(
          ServerEnvironment.layer.pipe(
            Layer.provide(ServerSecretStore.layer),
            Layer.provide(ServerSettings.layerTest()),
          ),
        ),
        Layer.provide(configLayer),
        Layer.provide(NodeHttpServer.layerTest),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(NodeServices.layer),
      );

    // Listener endpoint overrides main HTTP server address
    const fromListener = yield* Effect.gen(function* () {
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const issued = yield* registry.issue({
        threadId,
        providerInstanceId: ProviderInstanceId.make("codex"),
      });
      return issued.config.endpoint;
    }).pipe(
      Effect.provide(
        makeRegistryLayer(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-listener-" })),
      ),
    );
    assert.equal(fromListener, "http://169.254.100.1:4100/mcp");

    // Explicit mcpAdvertiseUrl overrides listener endpoint
    const fromAdvertise = yield* Effect.gen(function* () {
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const issued = yield* registry.issue({
        threadId,
        providerInstanceId: ProviderInstanceId.make("codex"),
      });
      return issued.config.endpoint;
    }).pipe(
      Effect.provide(
        makeRegistryLayer(
          Layer.unwrap(
            Effect.map(ServerConfig.ServerConfig, (cfg) =>
              Layer.succeed(ServerConfig.ServerConfig, {
                ...cfg,
                mcpAdvertiseUrl: "http://169.254.100.1:4999/mcp",
              }),
            ),
          ).pipe(
            Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-advertise-" })),
          ),
        ),
      ),
    );
    assert.equal(fromAdvertise, "http://169.254.100.1:4999/mcp");
  }),
);

it.layer(NodeServices.layer)("McpPolicy hardened path and resource access", (it) => {
  it.effect("fails closed on symlink loops and enforces workspace/host-read paths", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcp-hardened-" });
      const approved = path.join(root, "approved");
      const outside = path.join(root, "outside");
      const extraRead = path.join(root, "attachments");
      yield* fs.makeDirectory(approved, { recursive: true });
      yield* fs.makeDirectory(outside, { recursive: true });
      yield* fs.makeDirectory(extraRead, { recursive: true });

      const loopA = path.join(approved, "loop-a");
      const loopB = path.join(approved, "loop-b");
      yield* fs.symlink(loopB, loopA);
      yield* fs.symlink(loopA, loopB);

      const policy = yield* McpPolicy.fromDocument({
        version: 1,
        allowedWorkspaceRoots: [approved],
      });

      // Valid workspace path allowed; outside denied
      yield* policy.assertWorkspacePathAllowed(path.join(approved, "sub", "repo"));
      const outsideWorkspace = yield* policy
        .assertWorkspacePathAllowed(path.join(outside, "repo"))
        .pipe(Effect.result);
      assert.isTrue(outsideWorkspace._tag === "Failure");

      // Symlink loop fails closed (ELOOP is not NotFound)
      const loopResult = yield* policy
        .assertWorkspacePathAllowed(path.join(loopA, "child"))
        .pipe(Effect.result);
      assert.isTrue(loopResult._tag === "Failure");

      // Host read allows approved workspace and explicit extra roots, denies outside
      yield* policy.assertHostReadPathAllowed(path.join(approved, "page.html"), [extraRead]);
      yield* policy.assertHostReadPathAllowed(path.join(extraRead, "img.png"), [extraRead]);
      const outsideRead = yield* policy
        .assertHostReadPathAllowed(path.join(outside, "secret.png"), [extraRead])
        .pipe(Effect.result);
      assert.isTrue(outsideRead._tag === "Failure");
    }),
  );

  it.effect("McpPolicyAccess enforces lineage, project, worktree, and fails closed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcp-access-" });
      const approved = path.join(root, "approved");
      const forbidden = path.join(root, "forbidden");
      const worktrees = path.join(root, "worktrees");
      yield* fs.makeDirectory(approved, { recursive: true });
      yield* fs.makeDirectory(forbidden, { recursive: true });
      yield* fs.makeDirectory(worktrees, { recursive: true });

      const allowedProjectId = ProjectId.make("proj-allowed");
      const forbiddenProjectId = ProjectId.make("proj-forbidden");
      const callerId = ThreadId.make("thread-caller");
      const parentId = ThreadId.make("thread-parent");
      const childId = ThreadId.make("thread-child");
      const unrelatedId = ThreadId.make("thread-unrelated");
      const badProjectThreadId = ThreadId.make("thread-bad-project");
      const badWorktreeThreadId = ThreadId.make("thread-bad-worktree");

      const makeShell = (
        id: ThreadId,
        projectId: ProjectId,
        parentThreadId: ThreadId | null,
        worktreePath: string | null = null,
      ) =>
        ({
          id,
          projectId,
          worktreePath,
          lineage: { parentThreadId, relationshipToParent: parentThreadId ? "subagent" : null },
        }) as unknown as Awaited<
          ReturnType<
            (
              id: ThreadId,
            ) => Promise<
              Effect.Success<
                ReturnType<
                  ThreadManagementService.ThreadManagementService["Service"]["getThreadShell"]
                >
              >
            >
          >
        >;

      const shells = new Map([
        [parentId, makeShell(parentId, allowedProjectId, null)],
        [callerId, makeShell(callerId, allowedProjectId, parentId)],
        [childId, makeShell(childId, allowedProjectId, callerId)],
        [unrelatedId, makeShell(unrelatedId, allowedProjectId, null)],
        [badProjectThreadId, makeShell(badProjectThreadId, forbiddenProjectId, callerId)],
        [
          badWorktreeThreadId,
          makeShell(badWorktreeThreadId, allowedProjectId, callerId, path.join(forbidden, "wt")),
        ],
      ]);

      const mockThreads = {
        getThreadShell: (id: ThreadId) => Effect.succeed(shells.get(id) ?? null),
      } as unknown as ThreadManagementService.ThreadManagementService["Service"];

      const mockProjects = {
        getById: (id: ProjectId) =>
          Effect.succeed(
            id === allowedProjectId
              ? Option.some({ id, workspaceRoot: approved })
              : id === forbiddenProjectId
                ? Option.some({ id, workspaceRoot: forbidden })
                : Option.none(),
          ),
      } as unknown as ProjectService.ProjectService["Service"];

      const policy = yield* McpPolicy.fromDocument({
        version: 1,
        allowedWorkspaceRoots: [approved],
        allowedWorktreeRoots: [worktrees],
        restrictThreadAccessToLineage: true,
      });

      const scope: McpInvocationContext.McpInvocationScope = {
        environmentId,
        requestNamespace: "caller-session",
        thread: {
          threadId: callerId,
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerSessionId: "session-caller",
        },
        client: undefined,
        capabilities: new Set(["orchestration"] as const),
        issuedAt: 1,
      };

      const withServices = <A, E, R>(eff: Effect.Effect<A, E, R>) =>
        eff.pipe(
          Effect.provideService(McpPolicy.McpPolicy, policy),
          Effect.provideService(ThreadManagementService.ThreadManagementService, mockThreads),
          Effect.provideService(ProjectService.ProjectService, mockProjects),
        );

      // Descendant in allowed project passes
      yield* withServices(McpPolicyAccess.assertPolicyThreadAccess(scope, shells.get(childId)!));

      // Unrelated thread outside lineage is denied
      const unrelatedResult = yield* withServices(
        McpPolicyAccess.assertPolicyThreadAccess(scope, shells.get(unrelatedId)!),
      ).pipe(Effect.result);
      assert.isTrue(unrelatedResult._tag === "Failure");

      // Direct parent denied by default, allowed with allowDirectParent
      const parentDefault = yield* withServices(
        McpPolicyAccess.assertPolicyThreadAccess(scope, shells.get(parentId)!),
      ).pipe(Effect.result);
      assert.isTrue(parentDefault._tag === "Failure");
      yield* withServices(
        McpPolicyAccess.assertPolicyThreadAccess(scope, shells.get(parentId)!, {
          allowDirectParent: true,
        }),
      );

      // Descendant in forbidden project is denied
      const badProjResult = yield* withServices(
        McpPolicyAccess.assertPolicyThreadAccess(scope, shells.get(badProjectThreadId)!),
      ).pipe(Effect.result);
      assert.isTrue(badProjResult._tag === "Failure");

      // Descendant with worktree outside allowedWorktreeRoots is denied
      const badWtResult = yield* withServices(
        McpPolicyAccess.assertPolicyThreadAccess(scope, shells.get(badWorktreeThreadId)!),
      ).pipe(Effect.result);
      assert.isTrue(badWtResult._tag === "Failure");

      // Fails closed when ProjectService is unavailable while McpPolicy is active
      const missingService = yield* McpPolicyAccess.assertPolicyProjectAllowed(
        allowedProjectId,
      ).pipe(Effect.provideService(McpPolicy.McpPolicy, policy), Effect.result);
      assert.isTrue(missingService._tag === "Failure");
    }),
  );

  it.effect("persists launched thread lineage to disk across restarts", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcp-lineage-" });
      const lineagePath = yield* McpPolicy.defaultMcpLineagePath(dir);

      const first = yield* McpPolicy.fromDocument({ version: 1 }, undefined, lineagePath);
      yield* first.recordLaunchedThread("mcp:child-a", "thread-parent");
      yield* first.recordLaunchedThread("mcp:child-b", "mcp:child-a");
      assert.isTrue(yield* fs.exists(lineagePath));

      // Simulate server restart by loading a fresh McpPolicy from the same lineage file
      const reloaded = yield* McpPolicy.fromDocument({ version: 1 }, undefined, lineagePath);
      assert.equal(reloaded.getLaunchedParent("mcp:child-a"), "thread-parent");
      assert.equal(reloaded.getLaunchedParent("mcp:child-b"), "mcp:child-a");
    }),
  );
});
