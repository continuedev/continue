import {
  ConverseCommand,
  ConverseStreamCommand,
} from "@aws-sdk/client-bedrock-runtime";
import {
  ChatMessage,
  Chunk,
  CompletionOptions,
  UserChatMessage,
} from "../../index.js";
import Bedrock from "./Bedrock.js";

// Mock AWS SDK
jest.mock("@aws-sdk/client-bedrock-runtime", () => ({
  BedrockRuntimeClient: jest.fn().mockImplementation(() => ({
    send: jest.fn(),
    middlewareStack: { add: jest.fn() },
  })),
  ConverseStreamCommand: jest.fn(),
  // Keeps its input so a test can tell a Converse call from a stream call
  ConverseCommand: jest
    .fn()
    .mockImplementation((input: any) => ({ input, converse: true })),
  InvokeModelCommand: jest.fn(),
}));

// Mock credential provider
jest.mock("@aws-sdk/credential-providers", () => ({
  fromNodeProviderChain: jest.fn().mockImplementation(() => async () => ({
    accessKeyId: "test-access-key",
    secretAccessKey: "test-secret-key",
    sessionToken: "test-session-token",
  })),
}));

// Extend CompletionOptions for testing
interface TestCompletionOptions extends CompletionOptions {
  mockError?: string;
  mockToolUse?: boolean;
}

// Create a test class that overrides the protected methods
class TestBedrock extends Bedrock {
  // Make _streamChat public for testing
  public async *streamChat(
    messages: ChatMessage[],
    signal: AbortSignal,
    options: TestCompletionOptions,
  ): AsyncGenerator<ChatMessage> {
    if (options.mockError) {
      throw new Error(options.mockError);
    }

    if (options.mockToolUse) {
      yield {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "tool-1",
            type: "function",
            function: {
              name: "test_tool",
              arguments: '{"arg1":"value1"}',
            },
          },
        ],
      };
      return;
    }

    yield { role: "assistant", content: "Hello" };
    yield { role: "assistant", content: " world" };
  }

  // Override embed to avoid making real API calls
  async embed(chunks: string[]): Promise<number[][]> {
    if (chunks[0] === "error") {
      throw new Error("Embedding Error");
    }
    return [[0.1, 0.2, 0.3]];
  }

  // Override rerank to avoid making real API calls
  async rerank(query: string, chunks: Chunk[]): Promise<number[]> {
    if (!query || !chunks.length) {
      throw new Error("Query and chunks must not be empty");
    }

    if (query === "error") {
      throw new Error("Reranking Error");
    }

    return chunks.map((_, i) => 0.8 - i * 0.3);
  }
}

describe("Bedrock", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("constructor", () => {
    it("should initialize with default options", () => {
      const bedrock = new TestBedrock({
        apiKey: "test-key",
        model: "anthropic.claude-3-sonnet-20240229-v1:0",
        region: "us-east-1",
      });

      expect(bedrock.region).toBe("us-east-1");
      expect(bedrock.profile).toBe("bedrock");
      expect(bedrock.apiBase).toBe(
        "https://bedrock-runtime.us-east-1.amazonaws.com",
      );
    });

    it("should use custom options when provided", () => {
      const bedrock = new TestBedrock({
        apiKey: "test-key",
        model: "anthropic.claude-3-sonnet-20240229-v1:0",
        region: "us-west-2",
        profile: "custom-profile",
        apiBase: "https://custom-endpoint.amazonaws.com/",
      });

      expect(bedrock.region).toBe("us-west-2");
      expect(bedrock.profile).toBe("custom-profile");
      expect(bedrock.apiBase).toBe("https://custom-endpoint.amazonaws.com/");
    });
  });

  describe("credentials", () => {
    const base = { model: "anthropic.claude-3-sonnet-20240229-v1:0" };
    const calls: Array<string | undefined> = [];
    let chainImpl: (profile: string | undefined) => Promise<any>;

    class ChainBedrock extends TestBedrock {
      protected async _credentialChain(profile: string | undefined) {
        calls.push(profile);
        return chainImpl(profile);
      }
    }
    const make = (o: any = {}) => new ChainBedrock({ ...base, ...o }) as any;

    beforeEach(() => {
      calls.length = 0;
      chainImpl = async () => ({
        accessKeyId: "chain-key",
        secretAccessKey: "chain-secret",
      });
    });

    it("passes the proxy/CA request handler to the credential chain only when configured", async () => {
      const saved = { ...process.env };
      for (const k of ["HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy"]) {
        delete process.env[k];
      }
      try {
        const proxied = await new TestBedrock({
          ...base,
          requestOptions: { proxy: "http://127.0.0.1:9", useSystemCa: false },
        } as any)["_credentialChainInit"]("p");
        expect((proxied as any).clientConfig.requestHandler).toBeDefined();

        const plain = await new TestBedrock({
          ...base,
          requestOptions: { useSystemCa: false },
        } as any)["_credentialChainInit"]("p");
        expect((plain as any).clientConfig).toBeUndefined();
      } finally {
        process.env = saved;
      }
    });

    it("selects bearer auth for an API key and never asks for IAM credentials", async () => {
      // Without authSchemePreference the AWS SDK may choose SigV4 and fail with "Could not
      // load credentials" on machines that only have a Bedrock API key.
      const b = make({ apiKey: "bedrock-api-key" });
      const auth = await b._clientAuth();

      expect(auth.authSchemePreference).toEqual(["httpBearerAuth"]);
      expect(await auth.token()).toEqual({ token: "bedrock-api-key" });
      expect(auth.credentials).toBeUndefined();
      expect(calls).toEqual([]); // the credential chain was not consulted
    });

    it("passes sessionToken through with explicit keys", async () => {
      const b = make({
        accessKeyId: "AKIA",
        secretAccessKey: "secret",
        sessionToken: "tok",
      });
      await expect(b._getCredentials()).resolves.toEqual({
        accessKeyId: "AKIA",
        secretAccessKey: "secret",
        sessionToken: "tok",
      });
      expect(calls).toEqual([]);
    });

    it("omits sessionToken when not provided", async () => {
      const b = make({ accessKeyId: "AKIA", secretAccessKey: "secret" });
      expect(await b._getCredentials()).not.toHaveProperty("sessionToken");
    });

    it("uses an explicitly configured profile strictly (no fallback)", async () => {
      chainImpl = async () => {
        throw new Error(
          "The SSO session associated with this profile has expired",
        );
      };
      const b = make({ profile: "work" });
      await expect(b._getCredentials()).rejects.toThrow(
        /aws sso login --profile work/,
      );
      expect(calls).toEqual(["work"]);
    });

    it("falls back from the legacy 'bedrock' profile to the default chain when unconfigured", async () => {
      chainImpl = async (profile) => {
        if (profile === "bedrock") throw new Error("profile not found");
        return { accessKeyId: "default-key", secretAccessKey: "s" };
      };
      const b = make();
      const creds = await b._getCredentials();
      expect(creds.accessKeyId).toBe("default-key");
      expect(calls).toEqual(["bedrock", undefined]);
    });

    it("reads AWS_BEARER_TOKEN_BEDROCK only when nothing else is configured", () => {
      process.env.AWS_BEARER_TOKEN_BEDROCK = "env-token";
      try {
        expect((new TestBedrock(base) as any)._resolveApiKey()).toBe(
          "env-token",
        );
        expect(
          (
            new TestBedrock({ ...base, profile: "work" }) as any
          )._resolveApiKey(),
        ).toBeUndefined();
        expect(
          (new TestBedrock({ ...base, apiKey: "cfg" }) as any)._resolveApiKey(),
        ).toBe("cfg");
      } finally {
        delete process.env.AWS_BEARER_TOKEN_BEDROCK;
      }
    });

    it("adds service tier, latency mode and guardrail settings to the request", () => {
      const b: any = new TestBedrock({
        ...base,
        serviceTier: "priority",
        latency: "optimized",
        guardrailIdentifier: "gr-123",
      });
      const input = b._generateConverseInput(
        [{ role: "user", content: "hi" }],
        { model: base.model },
      );
      expect(input.serviceTier).toEqual({ type: "priority" });
      expect(input.performanceConfig).toEqual({ latency: "optimized" });
      expect(input.guardrailConfig).toEqual({
        guardrailIdentifier: "gr-123",
        guardrailVersion: "DRAFT",
      });
    });

    it("omits those fields by default", () => {
      const b: any = new TestBedrock(base);
      const input = b._generateConverseInput(
        [{ role: "user", content: "hi" }],
        { model: base.model },
      );
      expect(input).not.toHaveProperty("serviceTier");
      expect(input).not.toHaveProperty("performanceConfig");
      expect(input).not.toHaveProperty("guardrailConfig");
    });

    it("applies crossRegionInference to the Converse modelId", () => {
      const b: any = new TestBedrock({
        ...base,
        region: "eu-west-1",
        crossRegionInference: "auto",
      });
      const input = b._generateConverseInput(
        [{ role: "user", content: "hi" }],
        { model: base.model },
      );
      expect(input.modelId).toBe(`eu.${base.model}`);
    });

    describe("sampling and reasoning per model family (probed live 2026-11-08)", () => {
      const request = (model: string, options: any, tools?: any[]) => {
        const b: any = new TestBedrock({ ...base, model });
        b.capabilities = { tools: true };
        return b._generateConverseInput([{ role: "user", content: "hi" }], {
          model,
          ...options,
          ...(tools ? { tools } : {}),
        });
      };
      const haiku45 = "us.anthropic.claude-haiku-4-5-20251001-v1:0";
      const nova2 = "us.amazon.nova-2-lite-v1:0";

      it("sends Claude temperature or topP, never both", () => {
        const both = request(haiku45, { temperature: 0.5, topP: 0.9 });
        expect(both.inferenceConfig.temperature).toBe(0.5);
        expect(both.inferenceConfig.topP).toBeUndefined();
        const topOnly = request(haiku45, { topP: 0.9 });
        expect(topOnly.inferenceConfig.topP).toBe(0.9);
        expect(topOnly.inferenceConfig.temperature).toBeUndefined();
      });

      it("sends Claude neither when thinking is on", () => {
        const input = request(haiku45, {
          temperature: 0.5,
          topP: 0.9,
          reasoning: true,
          reasoningBudgetTokens: 1024,
        });
        expect(input.inferenceConfig.temperature).toBeUndefined();
        expect(input.inferenceConfig.topP).toBeUndefined();
        expect(input.additionalModelRequestFields.thinking).toEqual({
          type: "enabled",
          budget_tokens: 1024,
        });
        expect(JSON.stringify(input)).not.toContain("top_k");
      });

      it("raises a maxTokens that is not above Claude's thinking budget", () => {
        const input = request(haiku45, {
          reasoning: true,
          reasoningBudgetTokens: 1024,
          maxTokens: 300,
        });
        expect(input.inferenceConfig.maxTokens).toBe(5120);
        const room = request(haiku45, {
          reasoning: true,
          reasoningBudgetTokens: 1024,
          maxTokens: 8192,
        });
        expect(room.inferenceConfig.maxTokens).toBe(8192);
      });

      it("sends Nova both sampling fields", () => {
        const input = request(nova2, { temperature: 0.5, topP: 0.9 });
        expect(input.inferenceConfig).toMatchObject({
          temperature: 0.5,
          topP: 0.9,
        });
      });

      it("turns Nova 2 reasoning on with reasoningConfig, not thinking", () => {
        const input = request(nova2, {
          reasoning: true,
          reasoningBudgetTokens: 4096,
          maxTokens: 900,
        });
        expect(input.additionalModelRequestFields).toEqual({
          reasoningConfig: { type: "enabled", maxReasoningEffort: "medium" },
        });
        expect(input.inferenceConfig.maxTokens).toBe(900);
      });

      it("turns Nova 2 reasoning on at low when the config says nothing, and off on reasoning: false", () => {
        const silent = request(nova2, { maxTokens: 900 });
        expect(silent.additionalModelRequestFields).toEqual({
          reasoningConfig: { type: "enabled", maxReasoningEffort: "low" },
        });
        expect(silent.inferenceConfig.maxTokens).toBe(900);
        const off = request(nova2, { reasoning: false, maxTokens: 900 });
        expect(off.additionalModelRequestFields ?? {}).toEqual({});
      });

      it("omits maxTokens for Nova 2 at high effort, which refuses it", () => {
        const input = request(nova2, {
          reasoning: true,
          reasoningBudgetTokens: 16384,
          maxTokens: 900,
        });
        expect(
          input.additionalModelRequestFields.reasoningConfig.maxReasoningEffort,
        ).toBe("high");
        expect(input.inferenceConfig.maxTokens).toBeUndefined();
      });

      it("sends Qwen3 and DeepSeek V3.2 reasoning_effort, and none only when told off", () => {
        const on = request("qwen.qwen3-32b-v1:0", {
          reasoning: true,
          reasoningBudgetTokens: 16384,
        });
        expect(on.additionalModelRequestFields).toEqual({
          reasoning_effort: "high",
        });
        const off = request("deepseek.v3.2", { reasoning: false });
        expect(off.additionalModelRequestFields).toEqual({
          reasoning_effort: "none",
        });
        const unset = request("qwen.qwen3-coder-30b-a3b-v1:0", {});
        expect(unset.additionalModelRequestFields).toEqual({});
      });

      it.each([
        "us.deepseek.r1-v1:0",
        "us.amazon.nova-pro-v1:0",
        "us.meta.llama3-3-70b-instruct-v1:0",
        "mistral.mistral-large-3-675b-instruct",
      ])("sends %s no reasoning field even with reasoning on", (model) => {
        const input = request(model, {
          reasoning: true,
          reasoningBudgetTokens: 16384,
          maxTokens: 900,
        });
        expect(input.additionalModelRequestFields).toEqual({});
        expect(input.inferenceConfig.maxTokens).toBe(900);
      });

      it("asks for toolChoice auto whenever tools are sent", () => {
        const tools = [
          {
            type: "function" as const,
            function: { name: "ls", description: "List", parameters: {} },
          },
        ];
        expect(request(nova2, {}, tools).toolConfig.toolChoice).toEqual({
          auto: {},
        });
        expect(request(nova2, {}).toolConfig).toBeUndefined();
      });
    });
  });

  describe("stream handling", () => {
    const signal = new AbortController().signal;
    /** The Converse input of a (real or mocked) ConverseStreamCommand. */
    const inputOf = (command: any) =>
      command?.input ?? (ConverseStreamCommand as any).mock?.calls?.at(-1)?.[0];

    function streaming(
      model: string,
      events: any[],
      ctor: any = {},
      sends: Array<(input: any) => void> = [],
    ) {
      const b: any = new TestBedrock({ apiKey: "k", model, ...ctor });
      const sent: any[] = [];
      b._getClient = async () => ({
        middlewareStack: { add() {} },
        send: async (command: any) => {
          const input = inputOf(command);
          sent.push(JSON.parse(JSON.stringify(input)));
          sends[sent.length - 1]?.(input);
          return {
            $metadata: { requestId: "req-1" },
            stream: (async function* () {
              for (const e of events) yield e;
              if (!events.some((e) => e.messageStop)) {
                yield { messageStop: { stopReason: "end_turn" } };
              }
            })(),
          };
        },
      });
      const collect = async (options: any = {}) => {
        const out: any[] = [];
        for await (const m of b._streamChatInner(
          [{ role: "user", content: "hi" }],
          signal,
          { model, ...options },
        )) {
          out.push(m);
        }
        return out;
      };
      return { collect, sent };
    }

    it("reads redacted thinking from reasoningContent.redactedContent as base64", async () => {
      const bytes = new Uint8Array([1, 2, 3, 250]);
      const { collect } = streaming("us.anthropic.claude-haiku-4-5", [
        {
          contentBlockDelta: {
            delta: { reasoningContent: { redactedContent: bytes } },
          },
        },
        {
          contentBlockDelta: {
            delta: { reasoningContent: { text: "visible" } },
          },
        },
        {
          contentBlockDelta: {
            delta: { reasoningContent: { signature: "sig" } },
          },
        },
        { contentBlockDelta: { delta: { text: "4" } } },
      ]);
      expect(await collect()).toEqual([
        {
          role: "thinking",
          content: "",
          redactedThinking: Buffer.from(bytes).toString("base64"),
        },
        { role: "thinking", content: "visible" },
        { role: "thinking", content: "", signature: "sig" },
        { role: "assistant", content: "4" },
      ]);
    });

    it("treats Nova 2's [REDACTED]. reasoning text as redacted thinking", async () => {
      const { collect } = streaming("us.amazon.nova-2-lite-v1:0", [
        {
          contentBlockDelta: {
            delta: { reasoningContent: { text: "[REDACTED]." } },
          },
        },
        { contentBlockDelta: { delta: { text: "4" } } },
      ]);
      expect(await collect({ reasoning: true })).toEqual([
        { role: "thinking", content: "", redactedThinking: "[REDACTED]." },
        { role: "assistant", content: "4" },
      ]);
    });

    it("records the stop reason, so max_tokens is visible as truncation", async () => {
      const { collect } = streaming("us.anthropic.claude-haiku-4-5", [
        { contentBlockDelta: { delta: { text: "partial" } } },
        { messageStop: { stopReason: "max_tokens" } },
        { metadata: { usage: { inputTokens: 5, outputTokens: 40 } } },
      ]);
      const out = await collect();
      expect(out.at(-1).usage.response.stopReason).toBe("max_tokens");
    });

    // Bedrock sends a toolUse block's id only with its start; the fragments
    // carry the contentBlockIndex. Without the id, the GUI attached each
    // fragment to whichever call it saw last, mixing parallel calls' input.
    it("stamps each tool input fragment with its own call's id, by block index", async () => {
      const { collect } = streaming("us.anthropic.claude-opus-5-5", [
        {
          contentBlockStart: {
            contentBlockIndex: 0,
            start: { toolUse: { toolUseId: "call_a", name: "read_file" } },
          },
        },
        {
          contentBlockStart: {
            contentBlockIndex: 1,
            start: { toolUse: { toolUseId: "call_b", name: "ls" } },
          },
        },
        {
          contentBlockDelta: {
            contentBlockIndex: 1,
            delta: { toolUse: { input: '{"dirPath":' } },
          },
        },
        {
          contentBlockDelta: {
            contentBlockIndex: 0,
            delta: { toolUse: { input: '{"filepath":"a.ts"}' } },
          },
        },
        {
          contentBlockDelta: {
            contentBlockIndex: 1,
            delta: { toolUse: { input: '"src"}' } },
          },
        },
        { contentBlockStop: { contentBlockIndex: 0 } },
        { contentBlockStop: { contentBlockIndex: 1 } },
        { messageStop: { stopReason: "tool_use" } },
      ]);
      const out = await collect();
      const byId: Record<string, string> = {};
      for (const m of out) {
        for (const tc of m.toolCalls ?? []) {
          expect(tc.id).toBeTruthy();
          byId[tc.id] = (byId[tc.id] ?? "") + (tc.function?.arguments ?? "");
        }
      }
      expect(byId).toEqual({
        call_a: '{"filepath":"a.ts"}',
        call_b: '{"dirPath":"src"}',
      });
    });

    it("drops DeepSeek V3.2's leaked tool-call marker, even split across deltas", async () => {
      const { collect } = streaming("deepseek.v3.2", [
        { contentBlockDelta: { delta: { text: "I will echo it." } } },
        { contentBlockDelta: { delta: { text: "<\uFF5CDS" } } },
        { contentBlockDelta: { delta: { text: "ML\uFF5Cfunction_calls" } } },
        { contentBlockStop: {} },
        {
          contentBlockStart: {
            start: { toolUse: { toolUseId: "t1", name: "echo" } },
          },
        },
        { contentBlockDelta: { delta: { toolUse: { input: "{}" } } } },
        { contentBlockStop: {} },
      ]);
      const out = await collect();
      const text = out
        .filter((m) => m.role === "assistant" && !m.toolCalls)
        .map((m) => m.content)
        .join("");
      expect(text).toBe("I will echo it.");
      expect(out.some((m) => m.toolCalls?.[0]?.function.name === "echo")).toBe(
        true,
      );
    });

    it("keeps a trailing < that was not the marker", async () => {
      const { collect } = streaming("deepseek.v3.2", [
        { contentBlockDelta: { delta: { text: "a <" } } },
        { contentBlockDelta: { delta: { text: " b" } } },
        { contentBlockStop: {} },
      ]);
      const out = await collect();
      expect(out.map((m) => m.content).join("")).toBe("a < b");
    });

    it("retries once without the auto prefix when Bedrock calls the ID invalid, and remembers", async () => {
      const refuse = () => {
        throw new Error(
          "ValidationException: The provided model identifier is invalid.",
        );
      };
      const { collect, sent } = streaming(
        "qwen.qwen3-32b-v1:0",
        [{ contentBlockDelta: { delta: { text: "ok" } } }],
        { region: "us-east-1", crossRegionInference: "auto" },
        [refuse],
      );
      expect(await collect()).toEqual([{ role: "assistant", content: "ok" }]);
      expect(sent.map((i) => i.modelId)).toEqual([
        "us.qwen.qwen3-32b-v1:0",
        "qwen.qwen3-32b-v1:0",
      ]);
      // The next request goes straight to the bare ID.
      await collect();
      expect(sent.at(-1).modelId).toBe("qwen.qwen3-32b-v1:0");
    });

    it("does not second-guess an explicit prefix", async () => {
      const { collect } = streaming(
        "qwen.qwen3-coder-30b-a3b-v1:0",
        [],
        { region: "us-east-1", crossRegionInference: "us" },
        [
          () => {
            throw new Error("The provided model identifier is invalid.");
          },
        ],
      );
      await expect(collect()).rejects.toThrow(/model identifier is invalid/);
    });
  });

  describe("prompt cache points", () => {
    const sonnet46 = "anthropic.claude-sonnet-4-6";
    const old = "anthropic.claude-3-7-sonnet-20250219-v1:0";
    const tools = [
      {
        type: "function" as const,
        function: { name: "ls", description: "List", parameters: {} },
      },
    ];
    const msgs: ChatMessage[] = [
      { role: "system", content: "You are an agent." },
      { role: "user", content: "fix it" },
      { role: "assistant", content: "ok" },
      { role: "user", content: "and this" },
    ];

    function build(model: string, options: any, ctor: any = {}) {
      const b: any = new TestBedrock({
        apiKey: "k",
        model,
        region: "us-east-1",
        ...ctor,
      });
      b.capabilities = { tools: true };
      return b._generateConverseInput(msgs, { model, tools, ...options });
    }

    const points = (input: any) => ({
      tools: input.toolConfig.tools.filter((t: any) => t.cachePoint),
      system: input.system.filter((s: any) => s.cachePoint),
      messages: input.messages.flatMap((m: any) =>
        m.content.filter((c: any) => c.cachePoint),
      ),
    });

    it("adds no cache points unless caching is asked for", () => {
      const p = points(build(sonnet46, {}));
      expect(p.tools).toHaveLength(0);
      expect(p.system).toHaveLength(0);
      expect(p.messages).toHaveLength(0);
    });

    it("adds cache points to tools, system and the last two user messages", () => {
      const p = points(build(sonnet46, { promptCaching: true }));
      expect(p.tools).toHaveLength(1);
      expect(p.system).toHaveLength(1);
      expect(p.messages).toHaveLength(2);
      expect(p.system[0].cachePoint).toEqual({ type: "default" });
    });

    it("sends ttl 1h on every cache point for a model that supports it", () => {
      const p = points(
        build(sonnet46, { promptCaching: true, promptCacheTtl: "1h" }),
      );
      const all = [...p.tools, ...p.system, ...p.messages];
      expect(all).toHaveLength(4);
      for (const c of all) {
        expect(c.cachePoint).toEqual({ type: "default", ttl: "1h" });
      }
    });

    it("uses cacheBehavior.ttl when the request does not choose", () => {
      const cfg = { cacheBehavior: { ttl: "1h" } };
      const p = points(build(sonnet46, { promptCaching: true }, cfg));
      for (const c of [...p.tools, ...p.system, ...p.messages]) {
        expect(c.cachePoint).toEqual({ type: "default", ttl: "1h" });
      }
      // The request's choice wins over config.
      const q = points(
        build(sonnet46, { promptCaching: true, promptCacheTtl: "5m" }, cfg),
      );
      expect(q.system[0].cachePoint).toEqual({ type: "default" });
      // Config "1h" still never reaches a 5-minute-only model.
      const o = points(build(old, { promptCaching: true }, cfg));
      expect(o.system[0].cachePoint).toEqual({ type: "default" });
    });

    it("never sends ttl to a model that only takes 5 minutes", () => {
      const p = points(
        build(old, { promptCaching: true, promptCacheTtl: "1h" }),
      );
      for (const c of [...p.tools, ...p.system, ...p.messages]) {
        expect(c.cachePoint).toEqual({ type: "default" });
      }
    });

    it.each([
      "openai.gpt-6.1-sol",
      "us.openai.gpt-5.6-sol",
      "amazon.nova-premier-v1:0",
      "us.amazon.nova-2-pro-v1:0",
      "us.xai.grok-4.7",
    ])("never sends a cache point to %s, even with caching on", (model) => {
      const input = build(
        model,
        { promptCaching: true, promptCacheTtl: "1h" },
        {
          cacheBehavior: { cacheConversation: true, cacheSystemMessage: true },
        },
      );
      expect(JSON.stringify(input)).not.toContain("cachePoint");
      expect(JSON.stringify(input)).not.toContain("SID:");
    });

    // The AWS table lists these Nova models with checkpoints in `system` and
    // `messages` only, 5 minutes only; a cache point in the tool list is
    // refused (seen live), and so is a ttl.
    it.each([
      "us.amazon.nova-2-lite-v1:0",
      "amazon.nova-pro-v1:0",
      "amazon.nova-lite-v1:0",
      "amazon.nova-micro-v1:0",
    ])(
      "caches the system prompt and messages, never the tools or a ttl, on %s",
      (model) => {
        const input = build(model, {
          promptCaching: true,
          promptCacheTtl: "1h",
        });
        const p = points(input);
        expect(p.tools).toHaveLength(0);
        expect(p.system).toEqual([{ cachePoint: { type: "default" } }]);
        expect(p.messages).toHaveLength(2);
        for (const c of p.messages) {
          expect(c.cachePoint).toEqual({ type: "default" });
        }
        expect(JSON.stringify(input)).not.toContain("SID:");
      },
    );

    it("an explicit false overrides cacheBehavior", () => {
      const p = points(
        build(
          sonnet46,
          { promptCaching: false },
          {
            cacheBehavior: {
              cacheConversation: true,
              cacheSystemMessage: true,
            },
          },
        ),
      );
      expect(p.tools).toHaveLength(0);
      expect(p.system).toHaveLength(0);
      expect(p.messages).toHaveLength(0);
    });

    it("keeps earlier messages byte-identical from one request to the next", () => {
      const model = sonnet46;
      const b: any = new TestBedrock({
        apiKey: "k",
        model,
        region: "us-east-1",
      });
      const turn = (n: number): ChatMessage[] => {
        const out: ChatMessage[] = [{ role: "system", content: "sys" }];
        for (let i = 1; i <= n; i++) {
          out.push({ role: "user", content: `question ${i}` });
          if (i < n) out.push({ role: "assistant", content: `answer ${i}` });
        }
        return out;
      };
      const convert = (n: number) =>
        b._generateConverseInput(turn(n), { model, promptCaching: true })
          .messages;
      const strip = (m: any) => ({
        ...m,
        content: m.content.filter((c: any) => !c.cachePoint),
      });

      // Everything before the newest user message must match what the
      // previous request sent, apart from where the cache points sit. This is
      // what lets the cached conversation be read back (measured live: with
      // the ID moving between messages, reads stopped growing on turn 3).
      for (let n = 2; n <= 5; n++) {
        const prev = convert(n - 1).map(strip);
        const next = convert(n).map(strip);
        expect(next.slice(0, prev.length - 1)).toEqual(prev.slice(0, -1));
      }
    });

    it("adds no per-process marker to the prompt, so another process reads the same prefix", () => {
      const b: any = new TestBedrock({
        apiKey: "k",
        model: sonnet46,
        region: "us-east-1",
      });
      const input = b._generateConverseInput(
        [
          { role: "system", content: "sys" },
          { role: "user", content: "one" },
          { role: "assistant", content: "a" },
          { role: "user", content: "two" },
          { role: "assistant", content: "b" },
          { role: "user", content: "three" },
        ],
        { model: sonnet46, promptCaching: true },
      );
      const texts = input.messages.flatMap((m: any) =>
        m.content.map((c: any) => c.text).filter(Boolean),
      );
      expect(texts).toEqual(["one", "a", "two", "b", "three"]);
      expect(JSON.stringify(input)).not.toContain("SID:");
    });

    describe("on Nova, which refuses a cache point next to a toolResult", () => {
      // Seen live on 2026-11-08: "#/messages/2/content/0: extraneous key
      // [cachePoint]" on the second request of every multi-turn run, when the
      // newest user message held only tool results. Claude takes it there.
      const nova = "us.amazon.nova-2-lite-v1:0";
      const toolCall = (id: string) => ({
        id,
        type: "function" as const,
        function: { name: "ls", arguments: "{}" },
      });
      const history: ChatMessage[] = [
        { role: "system", content: "You are an agent." },
        { role: "user", content: "fix it" },
        { role: "assistant", content: "", toolCalls: [toolCall("a")] },
        { role: "tool", content: "out a", toolCallId: "a" },
        { role: "assistant", content: "", toolCalls: [toolCall("b")] },
        { role: "tool", content: "out b", toolCallId: "b" },
      ];
      const convert = (model: string, h: ChatMessage[]) => {
        const b: any = new TestBedrock({ apiKey: "k", model });
        b.capabilities = { tools: true };
        return b._generateConverseInput(h, {
          model,
          tools,
          promptCaching: true,
        }).messages as any[];
      };
      const pointsAt = (messages: any[]) =>
        messages.flatMap((m, i) =>
          m.content.some((c: any) => c.cachePoint) ? [i] : [],
        );

      it("skips user messages made of tool results and uses the earlier text message", () => {
        const messages = convert(nova, history);
        expect(messages.map((m) => m.role)).toEqual([
          "user",
          "assistant",
          "user",
          "assistant",
          "user",
        ]);
        expect(pointsAt(messages)).toEqual([0]);
        for (const m of messages) {
          for (const c of m.content) {
            if (c.toolResult) {
              expect(JSON.stringify(c.toolResult)).not.toContain("cachePoint");
            }
          }
        }
      });

      it("puts the point right after a text block that follows a tool result", () => {
        const messages = convert(nova, [
          ...history,
          { role: "user", content: "also check the tests" },
        ]);
        const last = messages.at(-1).content;
        expect(last[0].toolResult).toBeDefined();
        expect(last[1].text).toBe("also check the tests");
        expect(last[2].cachePoint).toEqual({ type: "default" });
        expect(pointsAt(messages)).toEqual([0, 4]);
      });

      it("still marks tool-result messages for Claude", () => {
        expect(pointsAt(convert(sonnet46, history))).toEqual([2, 4]);
      });
    });

    describe("on rewritten messages (agent loop)", () => {
      const toolCall = (id: string) => ({
        id,
        type: "function" as const,
        function: { name: "ls", arguments: "{}" },
      });
      // Bedrock rewrites this history: consecutive tool results are folded
      // into ONE user message, so Continue has 9 messages and Bedrock gets 8.
      const loop: ChatMessage[] = [
        { role: "system", content: "You are an agent." },
        { role: "user", content: "fix it" },
        {
          role: "assistant",
          content: "",
          toolCalls: [toolCall("a"), toolCall("b")],
        },
        { role: "tool", content: "out a", toolCallId: "a" },
        { role: "tool", content: "out b", toolCallId: "b" },
        { role: "assistant", content: "", toolCalls: [toolCall("c")] },
        { role: "tool", content: "out c", toolCallId: "c" },
        { role: "assistant", content: "done" },
        { role: "user", content: "next" },
      ];

      function convert(history: ChatMessage[]) {
        const b: any = new TestBedrock({
          apiKey: "k",
          model: sonnet46,
          region: "us-east-1",
        });
        b.capabilities = { tools: true };
        return b._generateConverseInput(history, {
          model: sonnet46,
          tools,
          promptCaching: true,
        }).messages as any[];
      }
      const markerIndexes = (messages: any[]) =>
        messages.flatMap((m, i) =>
          m.content.some((c: any) => c.cachePoint) ? [i] : [],
        );

      it("marks the last two Bedrock user messages, not Continue messages", () => {
        const messages = convert(loop);
        expect(messages.map((m) => m.role)).toEqual([
          "user",
          "assistant",
          "user", // tool results a and b, merged
          "assistant",
          "user", // tool result c
          "assistant",
          "user", // "next"
        ]);
        // Markers on the tool-result message for c and on "next". Not on the
        // merged a+b message, and never on an assistant message.
        expect(markerIndexes(messages)).toEqual([4, 6]);
      });

      it("puts the marker after the last block of the message, outside toolResult", () => {
        const messages = convert(loop);
        for (const i of [4, 6]) {
          const blocks = messages[i].content;
          expect(blocks.filter((c: any) => c.cachePoint)).toHaveLength(1);
          expect(blocks[blocks.length - 1].cachePoint).toEqual({
            type: "default",
          });
        }
        const toolResultMessage = messages[4].content;
        expect(toolResultMessage[0].toolResult.toolUseId).toBe("c");
        expect(JSON.stringify(toolResultMessage[0].toolResult)).not.toContain(
          "cachePoint",
        );
      });

      it("moves the marker to the new last two user messages when the loop grows", () => {
        const grown = convert([
          ...loop,
          { role: "assistant", content: "", toolCalls: [toolCall("d")] },
          { role: "tool", content: "out d", toolCallId: "d" },
        ]);
        // user messages are now 0, 2, 4, 6, 8; the last two are 6 and 8
        expect(markerIndexes(grown)).toEqual([6, 8]);
        // A message that left the window is unchanged except for the marker.
        const before = convert(loop);
        const strip = (m: any) => m.content.filter((c: any) => !c.cachePoint);
        expect(strip(grown[4])).toEqual(strip(before[4]));
      });

      it("counts a single tool-only user message as one marker", () => {
        const messages = convert([
          { role: "system", content: "s" },
          { role: "user", content: "go" },
          { role: "assistant", content: "", toolCalls: [toolCall("a")] },
          { role: "tool", content: "out a", toolCallId: "a" },
        ]);
        expect(markerIndexes(messages)).toEqual([0, 2]);
        expect(messages[2].content.at(-1).cachePoint).toBeDefined();
        expect(messages[2].content[0].toolResult).toBeDefined();
      });
    });

    describe("with the task list block at the tail", () => {
      const toolCall = (id: string) => ({
        id,
        type: "function" as const,
        function: { name: "ls", arguments: "{}" },
      });
      const list = (text: string): ChatMessage => ({
        role: "user",
        content: `<task_list>\n[>] 1. ${text}\n</task_list>`,
      });
      const step1: ChatMessage[] = [
        { role: "system", content: "You are an agent." },
        { role: "user", content: "fix it" },
        { role: "assistant", content: "", toolCalls: [toolCall("a")] },
        { role: "tool", content: "out a", toolCallId: "a" },
      ];
      const step2: ChatMessage[] = [
        ...step1,
        { role: "assistant", content: "", toolCalls: [toolCall("b")] },
        { role: "tool", content: "out b", toolCallId: "b" },
      ];

      function convert(history: ChatMessage[]) {
        const b: any = new TestBedrock({
          apiKey: "k",
          model: sonnet46,
          region: "us-east-1",
        });
        b.capabilities = { tools: true };
        return b._generateConverseInput(history, {
          model: sonnet46,
          tools,
          promptCaching: true,
        });
      }
      // The conversation blocks a request cached: everything before its last
      // cache point, as (role, block) pairs. Cache points are markers, not
      // content, so they are left out.
      const cachedBlocks = (input: any) => {
        const flat: string[] = [];
        let lastPoint = 0;
        for (const m of input.messages) {
          for (const c of m.content) {
            if (c.cachePoint) {
              lastPoint = flat.length;
            } else {
              flat.push(JSON.stringify([m.role, c]));
            }
          }
        }
        return { cached: flat.slice(0, lastPoint), all: flat };
      };

      it("puts the cache point before the block", () => {
        const messages = convert([...step1, list("Run ls")]).messages;
        const last = messages.at(-1).content;
        expect(last.at(-1).text).toMatch(/^<task_list>/);
        expect(last.at(-2).cachePoint).toBeDefined();
        expect(last.at(-1).text).not.toContain("SID:");
      });

      it("keeps the cached prefix byte-identical when the list changes", () => {
        const a = convert([...step1, list("Run ls")]);
        const b = convert([...step2, list("Run ls again")]);
        expect(JSON.stringify(b.toolConfig)).toBe(JSON.stringify(a.toolConfig));
        expect(JSON.stringify(b.system)).toBe(JSON.stringify(a.system));
        const { cached } = cachedBlocks(a);
        const { all } = cachedBlocks(b);
        expect(cached.length).toBeGreaterThan(0);
        expect(all.slice(0, cached.length)).toEqual(cached);
      });

      it("keeps it on the first turn, when the block shares the first user message", () => {
        const a = convert([step1[0], step1[1], list("Start")]);
        const b = convert([...step1, list("Start, then ls")]);
        const { cached } = cachedBlocks(a);
        expect(cached).toHaveLength(1);
        expect(cachedBlocks(b).all.slice(0, 1)).toEqual(cached);
      });

      it("would lose it if the block sat before the cache point (control)", () => {
        // The same text without the tag is treated as ordinary content.
        const plain = (text: string): ChatMessage => ({
          role: "user",
          content: `tasks:\n[>] 1. ${text}`,
        });
        const a = convert([...step1, plain("Run ls")]);
        const b = convert([...step2, plain("Run ls again")]);
        const { cached } = cachedBlocks(a);
        expect(cachedBlocks(b).all.slice(0, cached.length)).not.toEqual(cached);
      });
    });

    it("turns the caching header on only when something is cached", () => {
      const on: any = new TestBedrock({ apiKey: "k", model: sonnet46 });
      on._generateConverseInput(msgs, { model: sonnet46, promptCaching: true });
      expect(on.requestOptions.headers).toMatchObject({
        "x-amzn-bedrock-enablepromptcaching": "true",
      });
      const off: any = new TestBedrock({ apiKey: "k", model: sonnet46 });
      off._generateConverseInput(msgs, { model: sonnet46 });
      expect(off.requestOptions.headers ?? {}).not.toHaveProperty(
        "x-amzn-bedrock-enablepromptcaching",
      );
    });
  });

  describe("streamChat", () => {
    let bedrock: TestBedrock;
    const mockAbortSignal = new AbortController().signal;
    const defaultOptions: TestCompletionOptions = {
      model: "anthropic.claude-3-sonnet-20240229-v1:0",
    };

    beforeEach(() => {
      bedrock = new TestBedrock({
        apiKey: "test-key",
        model: "anthropic.claude-3-sonnet-20240229-v1:0",
        region: "us-east-1",
      });
    });

    it("should handle text streaming correctly", async () => {
      const messages: ChatMessage[] = [
        {
          role: "user",
          content: "Hi",
        } as UserChatMessage,
      ];

      const results = [];

      for await (const message of bedrock.streamChat(
        messages,
        mockAbortSignal,
        defaultOptions,
      )) {
        results.push(message);
      }

      expect(results).toEqual([
        { role: "assistant", content: "Hello" },
        { role: "assistant", content: " world" },
      ]);
    });

    it("should handle tool use streaming correctly", async () => {
      const messages: ChatMessage[] = [
        {
          role: "user",
          content: "Use a tool",
        } as UserChatMessage,
      ];

      const results = [];
      const options: TestCompletionOptions = {
        ...defaultOptions,
        mockToolUse: true,
      };

      for await (const message of bedrock.streamChat(
        messages,
        mockAbortSignal,
        options,
      )) {
        results.push(message);
      }

      expect(results).toEqual([
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "tool-1",
              type: "function",
              function: {
                name: "test_tool",
                arguments: '{"arg1":"value1"}',
              },
            },
          ],
        },
      ]);
    });

    it("should handle API errors", async () => {
      const messages: ChatMessage[] = [
        {
          role: "user",
          content: "Hi",
        } as UserChatMessage,
      ];

      const options: TestCompletionOptions = {
        ...defaultOptions,
        mockError: "API Error",
      };

      await expect(async () => {
        for await (const _ of bedrock.streamChat(
          messages,
          mockAbortSignal,
          options,
        )) {
          // consume generator
        }
      }).rejects.toThrow("API Error");
    });
  });

  describe("embed", () => {
    let bedrock: TestBedrock;

    beforeEach(() => {
      bedrock = new TestBedrock({
        apiKey: "test-key",
        model: "cohere.embed-english-v3",
        region: "us-east-1",
      });
    });

    it("should handle embedding requests correctly", async () => {
      const result = await bedrock.embed(["test text"]);
      expect(result).toEqual([[0.1, 0.2, 0.3]]);
    });

    it("should handle embedding errors", async () => {
      await expect(bedrock.embed(["error"])).rejects.toThrow("Embedding Error");
    });
  });

  describe("rerank", () => {
    let bedrock: TestBedrock;

    beforeEach(() => {
      bedrock = new TestBedrock({
        apiKey: "test-key",
        model: "cohere.rerank-english-v2.0",
        region: "us-east-1",
      });
    });

    it("should handle reranking requests correctly", async () => {
      const chunks: Chunk[] = [
        {
          content: "doc1",
          digest: "digest1",
          filepath: "file1",
          index: 0,
          startLine: 1,
          endLine: 1,
        },
        {
          content: "doc2",
          digest: "digest2",
          filepath: "file2",
          index: 1,
          startLine: 1,
          endLine: 1,
        },
      ];

      const result = await bedrock.rerank("query", chunks);
      expect(result).toEqual([0.8, 0.5]);
    });

    it("should handle reranking errors", async () => {
      const chunk: Chunk = {
        content: "doc1",
        digest: "digest1",
        filepath: "file1",
        index: 0,
        startLine: 1,
        endLine: 1,
      };

      await expect(bedrock.rerank("error", [chunk])).rejects.toThrow(
        "Reranking Error",
      );
    });

    it("should throw error for empty input", async () => {
      await expect(bedrock.rerank("", [])).rejects.toThrow(
        "Query and chunks must not be empty",
      );
    });
  });

  describe("message conversion", () => {
    let bedrock: TestBedrock;

    beforeEach(() => {
      bedrock = new TestBedrock({
        apiKey: "test-key",
        model: "anthropic.claude-3-sonnet-20240229-v1:0",
        region: "us-east-1",
      });
    });

    it("should convert simple user and assistant messages correctly", () => {
      const messages: ChatMessage[] = [
        { role: "user", content: "Hello" } as UserChatMessage,
        { role: "assistant", content: "Hi there" },
      ];

      const availableTools = new Set<string>();
      const converted = bedrock["_convertMessages"](messages, availableTools);

      expect(converted).toEqual([
        { role: "user", content: [{ text: "Hello" }] },
        { role: "assistant", content: [{ text: "Hi there" }] },
      ]);
    });

    it("should handle tool responses correctly", () => {
      const messages: ChatMessage[] = [
        { role: "user", content: "Use a tool" } as UserChatMessage,
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "tool-1",
              type: "function",
              function: {
                name: "test_tool",
                arguments: '{"arg":"value"}',
              },
            },
          ],
        },
        {
          role: "tool",
          content: "Tool result",
          toolCallId: "tool-1",
        },
      ];

      const availableTools = new Set(["test_tool"]);
      const converted = bedrock["_convertMessages"](messages, availableTools);

      expect(converted).toEqual([
        { role: "user", content: [{ text: "Use a tool" }] },
        {
          role: "assistant",
          content: [
            {
              toolUse: {
                toolUseId: "tool-1",
                name: "test_tool",
                input: { arg: "value" },
              },
            },
          ],
        },
        {
          role: "user",
          content: [
            {
              toolResult: {
                toolUseId: "tool-1",
                content: [{ text: "Tool result" }],
              },
            },
          ],
        },
      ]);
    });

    it("puts a message sent while tools ran in the same user turn as their results (steering)", () => {
      const messages: ChatMessage[] = [
        { role: "user", content: "Use a tool" } as UserChatMessage,
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "tool-1",
              type: "function",
              function: { name: "test_tool", arguments: "{}" },
            },
          ],
        },
        { role: "tool", content: "Tool result", toolCallId: "tool-1" },
        { role: "user", content: "Also check the tests" } as UserChatMessage,
      ];

      const converted = bedrock["_convertMessages"](
        messages,
        new Set(["test_tool"]),
      );

      // Roles still alternate, and the results come before the text
      expect(converted.map((m: any) => m.role)).toEqual([
        "user",
        "assistant",
        "user",
      ]);
      expect(converted[2].content).toEqual([
        {
          toolResult: {
            toolUseId: "tool-1",
            content: [{ text: "Tool result" }],
          },
        },
        { text: "Also check the tests" },
      ]);
    });

    it("should handle tool calls with unavailable tools as text", () => {
      const messages: ChatMessage[] = [
        { role: "user", content: "Use a tool" } as UserChatMessage,
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "tool-1",
              type: "function",
              function: {
                name: "unavailable_tool",
                arguments: '{"arg":"value"}',
              },
            },
          ],
        },
      ];

      // Empty set means no tools are available
      const availableTools = new Set<string>();
      const converted = bedrock["_convertMessages"](messages, availableTools);

      // A note in the past tense: no "Tool name:" or id for the model to copy
      const text = (converted[1] as unknown as { content: { text: string }[] })
        .content[0].text;
      expect(text).toContain('called the tool "unavailable_tool"');
      expect(text).toContain('{"arg":"value"}');
      expect(text).not.toContain("Tool name:");
      expect(text).not.toContain("Tool Call ID");
      expect(text).not.toContain("tool-1");
      expect(converted).toEqual([
        { role: "user", content: [{ text: "Use a tool" }] },
        {
          role: "assistant",
          content: [
            {
              text: expect.stringContaining("is not offered in this request"),
            },
          ],
        },
      ]);
    });

    it("sends Claude's signed thinking back with its signature", () => {
      const messages: ChatMessage[] = [
        { role: "user", content: "Think about this" } as UserChatMessage,
        {
          role: "thinking",
          content: "I am thinking about the solution",
          signature: "sig-abc",
        },
        { role: "assistant", content: "Here's my answer" },
      ];

      const availableTools = new Set<string>();
      const converted = bedrock["_convertMessages"](messages, availableTools);

      expect(converted).toEqual([
        { role: "user", content: [{ text: "Think about this" }] },
        {
          role: "assistant",
          content: [
            {
              reasoningContent: {
                reasoningText: {
                  text: "I am thinking about the solution",
                  signature: "sig-abc",
                },
              },
            },
            { text: "Here's my answer" },
          ],
        },
      ]);
    });

    // Bedrock refused the whole request: "messages.249.content.0.thinking.
    // signature: Field required" (2026-11-14). A reply stopped before its
    // signature arrived, or thinking from a model that does not sign.
    it("leaves out Claude thinking without a signature, which fails the whole request", () => {
      const messages: ChatMessage[] = [
        { role: "user", content: "Think about this" } as UserChatMessage,
        { role: "thinking", content: "I am thinking about the solution" },
        { role: "assistant", content: "Here's my answer" },
      ];
      const converted = bedrock["_convertMessages"](messages, new Set());
      expect(converted).toEqual([
        { role: "user", content: [{ text: "Think about this" }] },
        { role: "assistant", content: [{ text: "Here's my answer" }] },
      ]);
    });

    it("keeps the signed block when an unsigned one is beside it", () => {
      const messages: ChatMessage[] = [
        { role: "user", content: "Think about this" } as UserChatMessage,
        { role: "thinking", content: "signed", signature: "sig-1" },
        { role: "thinking", content: "cut off" },
        { role: "assistant", content: "Here's my answer" },
      ];
      const converted = bedrock["_convertMessages"](messages, new Set());
      expect(converted[1].content).toEqual([
        {
          reasoningContent: {
            reasoningText: { text: "signed", signature: "sig-1" },
          },
        },
        { text: "Here's my answer" },
      ]);
    });

    it("in a tool-use turn, leaves out the unsigned thinking and keeps the call", () => {
      const messages: ChatMessage[] = [
        { role: "user", content: "Weather in Paris?" } as UserChatMessage,
        { role: "thinking", content: "I should call the tool." },
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "tooluse_1",
              type: "function",
              function: { name: "get_weather", arguments: '{"city":"Paris"}' },
            },
          ],
        },
        { role: "tool", toolCallId: "tooluse_1", content: "Sunny" },
      ];
      const converted = bedrock["_convertMessages"](
        messages,
        new Set(["get_weather"]),
      );
      expect(converted[1]).toEqual({
        role: "assistant",
        content: [
          {
            toolUse: {
              toolUseId: "tooluse_1",
              name: "get_weather",
              input: { city: "Paris" },
            },
          },
        ],
      });
    });

    it("another family's unsigned reasoning still goes back (it never signs)", () => {
      const messages: ChatMessage[] = [
        { role: "user", content: "Think about this" } as UserChatMessage,
        { role: "thinking", content: "reasoning" },
        { role: "assistant", content: "Answer" },
      ];
      const converted = bedrock["_convertMessages"](
        messages,
        new Set(),
        undefined,
        "openai.gpt-oss-120b-1:0",
      );
      expect(converted[1].content?.[0]).toEqual({
        reasoningContent: { reasoningText: { text: "reasoning" } },
      });
    });

    it("should handle redacted thinking messages", () => {
      const messages: ChatMessage[] = [
        { role: "user", content: "Think about this" } as UserChatMessage,
        {
          role: "thinking",
          content: "",
          redactedThinking: Buffer.from("redacted-content-bytes").toString(
            "base64",
          ),
        },
        { role: "assistant", content: "Here's my answer" },
      ];

      const availableTools = new Set<string>();
      const converted = bedrock["_convertMessages"](messages, availableTools);

      expect(converted).toEqual([
        { role: "user", content: [{ text: "Think about this" }] },
        {
          role: "assistant",
          content: [
            {
              reasoningContent: {
                redactedContent: expect.any(Uint8Array),
              },
            },
            { text: "Here's my answer" },
          ],
        },
      ]);

      // The message holds base64 (as the stream handler and Anthropic's own
      // API do); the request carries the bytes.
      const redactedContent =
        converted[1].content?.[0].reasoningContent?.redactedContent;
      expect(redactedContent).toBeInstanceOf(Uint8Array);
      expect(Buffer.from(redactedContent!).toString()).toBe(
        "redacted-content-bytes",
      );
    });

    it("does not replay Nova's redacted placeholder, which carries nothing", () => {
      const messages: ChatMessage[] = [
        { role: "user", content: "Think about this" } as UserChatMessage,
        { role: "thinking", content: "", redactedThinking: "[REDACTED]." },
        { role: "assistant", content: "Four" },
      ];
      const converted = bedrock["_convertMessages"](
        messages,
        new Set<string>(),
        undefined,
        "us.amazon.nova-2-lite-v1:0",
      );
      expect(converted).toEqual([
        { role: "user", content: [{ text: "Think about this" }] },
        { role: "assistant", content: [{ text: "Four" }] },
      ]);
    });

    it("should convert multimodal content correctly", () => {
      const messages: ChatMessage[] = [
        {
          role: "user",
          content: [
            { type: "text", text: "Look at this image:" },
            {
              type: "imageUrl",
              imageUrl: {
                url: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
              },
            },
          ],
        } as UserChatMessage,
      ];

      const availableTools = new Set<string>();
      const converted = bedrock["_convertMessages"](messages, availableTools);

      expect(converted).toEqual([
        {
          role: "user",
          content: [
            { text: "Look at this image:" },
            {
              image: {
                format: "jpeg",
                source: {
                  bytes: expect.any(Uint8Array),
                },
              },
            },
          ],
        },
      ]);

      // Check that the image bytes were processed correctly
      const imageBytes = converted[0].content?.[1].image?.source?.bytes;
      expect(imageBytes).toBeInstanceOf(Uint8Array);
      expect(Buffer.from(imageBytes!).toString("base64")).toBe(
        "/9j/4AAQSkZJRg==",
      );
    });

    it("should add cache points when cacheBehavior.cacheConversation is enabled", () => {
      // Create a test instance with caching behavior enabled
      const bedrockWithCaching = new TestBedrock({
        apiKey: "test-key",
        model: "anthropic.claude-3-sonnet-20240229-v1:0",
        region: "us-east-1",
      });

      // Set caching behavior
      bedrockWithCaching.cacheBehavior = {
        cacheConversation: true,
        cacheSystemMessage: true,
      };

      const messages: ChatMessage[] = [
        { role: "system", content: "You are a helpful assistant" },
        { role: "user", content: "First message" } as UserChatMessage,
        { role: "assistant", content: "First response" },
        { role: "user", content: "Second message" } as UserChatMessage,
      ];

      const availableTools = new Set<string>();
      const converted = bedrockWithCaching["_convertMessages"](
        messages,
        availableTools,
      );

      // The last two user messages should have cache points
      // But we're not testing the system message here since it's handled separately
      expect(converted.length).toBe(3);
      expect(converted[0].role).toBe("user");
      expect(converted[0].content?.some((block) => block.cachePoint)).toBe(
        true,
      );
      expect(converted[1].role).toBe("assistant");
      expect(converted[2].role).toBe("user");
      expect(converted[2].content?.some((block) => block.cachePoint)).toBe(
        true,
      );

      // No per-process marker on the text
      const userMessageText = converted[0].content?.[0].text;
      expect(userMessageText).toBe("First message");
    });

    it("should add cache points when completionOptions.promptCaching is enabled", () => {
      // Create a test instance with prompt caching enabled via completionOptions
      const bedrockWithPromptCaching = new TestBedrock({
        apiKey: "test-key",
        model: "anthropic.claude-3-sonnet-20240229-v1:0",
        region: "us-east-1",
      });

      // Set completionOptions.promptCaching (without cacheBehavior)
      bedrockWithPromptCaching.completionOptions = {
        ...bedrockWithPromptCaching.completionOptions,
        promptCaching: true,
      };

      const messages: ChatMessage[] = [
        { role: "user", content: "First message" } as UserChatMessage,
        { role: "assistant", content: "First response" },
        { role: "user", content: "Second message" } as UserChatMessage,
      ];

      const availableTools = new Set<string>();
      const converted = bedrockWithPromptCaching["_convertMessages"](
        messages,
        availableTools,
      );

      // The last two user messages should have cache points
      expect(converted.length).toBe(3);
      expect(converted[0].role).toBe("user");
      expect(converted[0].content?.some((block) => block.cachePoint)).toBe(
        true,
      );
      expect(converted[1].role).toBe("assistant");
      expect(converted[2].role).toBe("user");
      expect(converted[2].content?.some((block) => block.cachePoint)).toBe(
        true,
      );

      const userMessageText = converted[0].content?.[0].text;
      expect(userMessageText).toBe("First message");
    });

    it("should not add cache points when both caching options are disabled", () => {
      // Create a test instance with no caching enabled
      const bedrockNoCaching = new TestBedrock({
        apiKey: "test-key",
        model: "anthropic.claude-3-sonnet-20240229-v1:0",
        region: "us-east-1",
      });

      // Explicitly set no caching
      bedrockNoCaching.cacheBehavior = {
        cacheConversation: false,
        cacheSystemMessage: false,
      };
      bedrockNoCaching.completionOptions = {
        ...bedrockNoCaching.completionOptions,
        promptCaching: false,
      };

      const messages: ChatMessage[] = [
        { role: "user", content: "First message" } as UserChatMessage,
        { role: "assistant", content: "First response" },
        { role: "user", content: "Second message" } as UserChatMessage,
      ];

      const availableTools = new Set<string>();
      const converted = bedrockNoCaching["_convertMessages"](
        messages,
        availableTools,
      );

      // No cache points should be added
      expect(converted.length).toBe(3);
      expect(converted[0].role).toBe("user");
      expect(converted[0].content?.some((block) => block.cachePoint)).toBe(
        false,
      );
      expect(converted[1].role).toBe("assistant");
      expect(converted[2].role).toBe("user");
      expect(converted[2].content?.some((block) => block.cachePoint)).toBe(
        false,
      );

      // Verify that text content doesn't include a cache ID suffix
      const userMessageText = converted[0].content?.[0].text;
      expect(userMessageText).toBe("First message");
    });
  });
});

describe("Bedrock tools through Converse and Nova <thinking> tags", () => {
  const signal = new AbortController().signal;
  const tools = [
    {
      type: "function" as const,
      function: { name: "Read", parameters: { type: "object" } },
    },
  ];
  const converseReply = {
    $metadata: { requestId: "req-c" },
    output: {
      message: {
        role: "assistant",
        content: [
          { text: "Reading it." },
          {
            toolUse: {
              toolUseId: "tooluse_1",
              name: "Read",
              input: { filepath: "a.ts" },
            },
          },
        ],
      },
    },
    stopReason: "tool_use",
    usage: { inputTokens: 12, outputTokens: 34 },
    metrics: { latencyMs: 250 },
  };

  /** Answers Converse with `reply`; ConverseStream with `events`, or throws `streamError`. */
  function routed(
    model: string,
    reply: any,
    events: any[] = [],
    streamError?: Error,
  ) {
    const b: any = new TestBedrock({ apiKey: "k", model });
    const sent: string[] = [];
    b._getClient = async () => ({
      middlewareStack: { add() {} },
      send: async (command: any) => {
        // The mock's implementation may have been reset by an earlier suite,
        // so a Converse call is recognised by either form
        if (command?.converse || command instanceof ConverseCommand) {
          sent.push("Converse");
          return reply;
        }
        sent.push("ConverseStream");
        if (streamError) throw streamError;
        return {
          $metadata: { requestId: "req-s" },
          stream: (async function* () {
            for (const e of events) yield e;
            if (!events.some((e) => e.messageStop)) {
              yield { messageStop: { stopReason: "end_turn" } };
            }
          })(),
        };
      },
    });
    const collect = async (options: any = {}) => {
      const out: any[] = [];
      for await (const m of b._streamChatInner(
        [{ role: "user", content: "hi" }],
        signal,
        { model, ...options },
      )) {
        out.push(m);
      }
      return out;
    };
    return { collect, sent };
  }

  it("sends a Llama 4 request with tools through Converse and yields the whole reply", async () => {
    const { collect, sent } = routed(
      "us.meta.llama4-maverick-17b-instruct-v1:0",
      converseReply,
    );
    const out = await collect({ tools });
    expect(sent).toEqual(["Converse"]);
    expect(out[0]).toEqual({ role: "assistant", content: "Reading it." });
    expect(out[1]).toEqual({
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "tooluse_1",
          type: "function",
          function: { name: "Read", arguments: '{"filepath":"a.ts"}' },
        },
      ],
    });
    expect(out[2].usage).toMatchObject({
      promptTokens: 12,
      completionTokens: 34,
      response: { stopReason: "tool_use", requestId: "req-c", latencyMs: 250 },
    });
  });

  it("streams a Llama 4 request without tools", async () => {
    const { collect, sent } = routed(
      "us.meta.llama4-maverick-17b-instruct-v1:0",
      converseReply,
      [{ contentBlockDelta: { delta: { text: "hi" } } }],
    );
    expect(await collect()).toEqual([{ role: "assistant", content: "hi" }]);
    expect(sent).toEqual(["ConverseStream"]);
  });

  it("retries once through Converse when ConverseStream refuses tools, and remembers the model", async () => {
    const refusal = new Error(
      "This model doesn't support tool use in streaming mode.",
    );
    const first = routed(
      "mistral.some-future-model",
      converseReply,
      [],
      refusal,
    );
    const out = await first.collect({ tools });
    expect(first.sent).toEqual(["ConverseStream", "Converse"]);
    expect(out[1].toolCalls).toHaveLength(1);
    const second = routed("mistral.some-future-model", converseReply);
    await second.collect({ tools });
    expect(second.sent).toEqual(["Converse"]);
  });

  const toolBlock = (...fragments: string[]) => [
    {
      contentBlockStart: {
        start: { toolUse: { toolUseId: "t1", name: "Read" } },
      },
    },
    ...fragments.map((input) => ({
      contentBlockDelta: { delta: { toolUse: { input } } },
    })),
    { contentBlockStop: {} },
  ];
  const stopped = { messageStop: { stopReason: "tool_use" } };
  const argsOf = (out: any[]) =>
    out
      .flatMap((m) => m.toolCalls ?? [])
      .map((c) => c.function.arguments)
      .join("");

  it.each([
    // Qwen3 32B, measured 2026-11-10: opening `{"` missing (4 of 8)
    ["opening brace missing", ['path": "a.ts"}']],
    // Qwen3 Coder 30B, measured 2026-11-10: cut off at the brace (1 of 8)
    ["truncated to {", ["{"]],
  ])(
    "retries once through Converse when the streamed tool input is broken (%s), and remembers the model",
    async (name, fragments) => {
      const model = `mistral.broken-${name.replace(/\W/g, "")}`;
      const first = routed(model, converseReply, [
        ...toolBlock(...fragments),
        stopped,
      ]);
      const out = await first.collect({ tools });
      expect(first.sent).toEqual(["ConverseStream", "Converse"]);
      // only the complete call from Converse; the broken fragment is dropped
      expect(argsOf(out)).toBe('{"filepath":"a.ts"}');
      const second = routed(model, converseReply);
      await second.collect({ tools });
      expect(second.sent).toEqual(["Converse"]);
    },
  );

  it("streams a tool input that parses as before, in order", async () => {
    const { collect, sent } = routed("mistral.clean-streamer", converseReply, [
      ...toolBlock('{"file', 'path": "a.ts"}'),
      stopped,
    ]);
    const out = await collect({ tools });
    expect(sent).toEqual(["ConverseStream"]);
    expect(out[0].toolCalls[0].function).toEqual({
      name: "Read",
      arguments: "",
    });
    expect(argsOf(out)).toBe('{"filepath": "a.ts"}');
  });

  it("does not retry when text was already shown, but remembers the model", async () => {
    const model = "mistral.late-breaker";
    const first = routed(model, converseReply, [
      { contentBlockDelta: { delta: { text: "Let me look." } } },
      { contentBlockStop: {} },
      ...toolBlock('path": "a.ts"}'),
      stopped,
    ]);
    const out = await first.collect({ tools });
    expect(first.sent).toEqual(["ConverseStream"]);
    expect(out[0]).toEqual({ role: "assistant", content: "Let me look." });
    expect(argsOf(out)).toBe('path": "a.ts"}');
    const second = routed(model, converseReply);
    await second.collect({ tools });
    expect(second.sent).toEqual(["Converse"]);
  });

  it("does not retry once an earlier tool call was released, so no call runs twice", async () => {
    const first = routed("mistral.second-call-broken", converseReply, [
      ...toolBlock('{"filepath": "a.ts"}'),
      ...toolBlock("{"),
      stopped,
    ]);
    const out = await first.collect({ tools });
    expect(first.sent).toEqual(["ConverseStream"]);
    expect(argsOf(out)).toBe('{"filepath": "a.ts"}{');
  });

  it("treats a tool without arguments (no input fragment) as valid", async () => {
    const { collect, sent } = routed("mistral.no-args", converseReply, [
      ...toolBlock(),
      stopped,
    ]);
    const out = await collect({ tools });
    expect(sent).toEqual(["ConverseStream"]);
    expect(out.flatMap((m) => m.toolCalls ?? [])).toHaveLength(1);
  });

  describe("repairing streamed tool input (opt-in, CONTINUE_BEDROCK_REPAIR_STREAMED_TOOL_INPUT)", () => {
    const qwen = "qwen.qwen3-coder-30b-a3b-v1:0";
    const readTools = [
      {
        type: "function" as const,
        function: {
          name: "Read",
          parameters: {
            type: "object",
            properties: { filepath: { type: "string" } },
          },
        },
      },
    ];
    const withEnv = async (
      value: string | undefined,
      run: () => Promise<void>,
    ) => {
      const saved = process.env.CONTINUE_BEDROCK_REPAIR_STREAMED_TOOL_INPUT;
      if (value === undefined) {
        delete process.env.CONTINUE_BEDROCK_REPAIR_STREAMED_TOOL_INPUT;
      } else {
        process.env.CONTINUE_BEDROCK_REPAIR_STREAMED_TOOL_INPUT = value;
      }
      try {
        await run();
      } finally {
        if (saved === undefined) {
          delete process.env.CONTINUE_BEDROCK_REPAIR_STREAMED_TOOL_INPUT;
        } else {
          process.env.CONTINUE_BEDROCK_REPAIR_STREAMED_TOOL_INPUT = saved;
        }
      }
    };
    const idsOf = (out: any[]) =>
      out.flatMap((m) => m.toolCalls ?? []).map((c) => c.id);

    it("is off by default: a broken input is retried, and only the retry's id reaches the caller", async () => {
      await withEnv(undefined, async () => {
        const first = routed(`${qwen}-off`, converseReply, [
          ...toolBlock('filepath": "a.ts"}'),
          stopped,
        ]);
        const out = await first.collect({ tools: readTools });
        expect(first.sent).toEqual(["ConverseStream", "Converse"]);
        expect(argsOf(out)).toBe('{"filepath":"a.ts"}');
        // Q47: the id the history and the tool result use is the retry's
        expect(idsOf(out)).toEqual(["tooluse_1"]);
        expect(JSON.stringify(out)).not.toContain('"t1"');
      });
    });

    it("repairs the missing opening when on, without a second request, and keeps the streamed id", async () => {
      await withEnv("1", async () => {
        const { collect, sent } = routed(`${qwen}-on`, converseReply, [
          ...toolBlock('filepath": "a.ts"}'),
          stopped,
        ]);
        const out = await collect({ tools: readTools });
        expect(sent).toEqual(["ConverseStream"]);
        expect(argsOf(out)).toBe('{"filepath": "a.ts"}');
        expect(idsOf(out).filter(Boolean)).toEqual(["t1"]);
      });
    });

    it("still retries what is not safe to repair, and other families", async () => {
      await withEnv("1", async () => {
        const cut = routed(qwen + "-cut", converseReply, [
          ...toolBlock("{"),
          stopped,
        ]);
        await cut.collect({ tools: readTools });
        expect(cut.sent).toEqual(["ConverseStream", "Converse"]);
        const other = routed("mistral.repair-not-listed", converseReply, [
          ...toolBlock('filepath": "a.ts"}'),
          stopped,
        ]);
        await other.collect({ tools: readTools });
        expect(other.sent).toEqual(["ConverseStream", "Converse"]);
        const unknownKey = routed(qwen + "-key", converseReply, [
          ...toolBlock('path": "a.ts"}'),
          stopped,
        ]);
        await unknownKey.collect({ tools: readTools });
        expect(unknownKey.sent).toEqual(["ConverseStream", "Converse"]);
      });
    });
  });

  it("streams a Claude tool input progressively, not held to block end", async () => {
    const { collect, sent } = routed(
      "us.anthropic.claude-haiku-4-5",
      converseReply,
      [
        toolBlock()[0],
        { contentBlockDelta: { delta: { toolUse: { input: '{"file' } } } },
      ],
    );
    const out = await collect({ tools });
    expect(sent).toEqual(["ConverseStream"]);
    // the start and the first fragment came out although the block never closed
    expect(out).toHaveLength(2);
    expect(argsOf(out)).toBe('{"file');
  });

  it("does not check the input of a Claude stream, so no retry", async () => {
    const { collect, sent } = routed(
      "us.anthropic.claude-haiku-4-5",
      converseReply,
      [...toolBlock("{"), stopped],
    );
    await collect({ tools });
    expect(sent).toEqual(["ConverseStream"]);
  });

  it("does not retry other stream errors", async () => {
    const { collect, sent } = routed(
      "mistral.other-model",
      converseReply,
      [],
      new Error("ThrottlingException"),
    );
    await expect(collect({ tools })).rejects.toThrow(/ThrottlingException/);
    expect(sent).toEqual(["ConverseStream"]);
  });

  it("lifts Nova Pro's <thinking> tags into thinking messages, across split deltas", async () => {
    const text = (t: string) => ({ contentBlockDelta: { delta: { text: t } } });
    const { collect } = routed("us.amazon.nova-pro-v1:0", undefined, [
      text("<thin"),
      text("king>Let me read the file.</thi"),
      text("nking>\n\nThe file has 3 lines."),
      { contentBlockStop: {} },
      { messageStop: { stopReason: "end_turn" } },
    ]);
    const out = await collect();
    const thinking = out
      .filter((m) => m.role === "thinking")
      .map((m) => m.content)
      .join("");
    const answer = out
      .filter((m) => m.role === "assistant")
      .map((m) => m.content)
      .join("");
    expect(thinking).toBe("Let me read the file.");
    expect(answer).toBe("The file has 3 lines.");
  });

  it("leaves the tags in the text of other models", async () => {
    const { collect } = routed("us.anthropic.claude-haiku-4-5", undefined, [
      { contentBlockDelta: { delta: { text: "<thinking>kept</thinking>" } } },
      { contentBlockStop: {} },
    ]);
    expect(await collect()).toEqual([
      { role: "assistant", content: "<thinking>kept</thinking>" },
    ]);
  });
});
