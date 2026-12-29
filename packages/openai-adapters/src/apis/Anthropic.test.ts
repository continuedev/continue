// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { describe, expect, it } from "vitest";

import { AnthropicApi } from "./Anthropic.js";
import { CACHING_STRATEGIES } from "./AnthropicCachingStrategies.js";
import { addCacheControlToLastTwoUserMessages } from "./AnthropicUtils.js";

describe("AnthropicApi", () => {
  describe("_convertBody applies cache_control to last two user messages", () => {
    const api = new AnthropicApi({
      provider: "anthropic",
      apiKey: "test-key",
      cachingStrategy: "systemAndTools",
    });

    it("adds cache_control to the last two user messages", () => {
      const body = api._convertToCleanAnthropicBody({
        model: "claude-sonnet-4-20250514",
        messages: [
          { role: "system", content: "You are helpful." },
          { role: "user", content: "First user message" },
          { role: "assistant", content: "First response" },
          { role: "user", content: "Second user message" },
          { role: "assistant", content: "Second response" },
          { role: "user", content: "Third user message" },
        ],
      });

      const result = CACHING_STRATEGIES["systemAndTools"](body);
      addCacheControlToLastTwoUserMessages(result.messages);

      // The last user message (index 4 = "Third user message") should have cache_control
      const lastUserMsg = result.messages[4];
      expect(lastUserMsg.role).toBe("user");
      expect(Array.isArray(lastUserMsg.content)).toBe(true);
      if (Array.isArray(lastUserMsg.content)) {
        const textPart = lastUserMsg.content.find(
          (p: any) => p.type === "text",
        );
        expect((textPart as any)?.cache_control).toEqual({ type: "ephemeral" });
      }

      // The second-to-last user message (index 2 = "Second user message") should also have cache_control
      const secondLastUserMsg = result.messages[2];
      expect(secondLastUserMsg.role).toBe("user");
      expect(Array.isArray(secondLastUserMsg.content)).toBe(true);
      if (Array.isArray(secondLastUserMsg.content)) {
        const textPart = secondLastUserMsg.content.find(
          (p: any) => p.type === "text",
        );
        expect((textPart as any)?.cache_control).toEqual({ type: "ephemeral" });
      }

      // The first user message (index 0 = "First user message") should NOT have cache_control
      const firstUserMsg = result.messages[0];
      expect(firstUserMsg.role).toBe("user");
      expect(Array.isArray(firstUserMsg.content)).toBe(true);
      if (Array.isArray(firstUserMsg.content)) {
        const textPart = firstUserMsg.content.find(
          (p: any) => p.type === "text",
        );
        expect((textPart as any)?.cache_control).toBeUndefined();
      }
    });

    it("handles conversations with only one user message", () => {
      const body = api._convertToCleanAnthropicBody({
        model: "claude-sonnet-4-20250514",
        messages: [
          { role: "system", content: "You are helpful." },
          { role: "user", content: "Only user message" },
        ],
      });

      const result = CACHING_STRATEGIES["systemAndTools"](body);
      addCacheControlToLastTwoUserMessages(result.messages);

      const userMsg = result.messages[0];
      expect(userMsg.role).toBe("user");
      expect(Array.isArray(userMsg.content)).toBe(true);
      if (Array.isArray(userMsg.content)) {
        const textPart = userMsg.content.find((p: any) => p.type === "text");
        expect((textPart as any)?.cache_control).toEqual({ type: "ephemeral" });
      }
    });

    it("does not cache user messages when caching strategy is none", () => {
      const api = new AnthropicApi({
        provider: "anthropic",
        apiKey: "test-key",
        cachingStrategy: "none",
      });

      const result = (api as any)._convertBody({
        model: "claude-sonnet-4-20250514",
        messages: [
          { role: "user", content: "Hello" },
          { role: "assistant", content: "Hi" },
          { role: "user", content: "How are you?" },
        ],
      });

      // No cache_control should be added when strategy is "none"
      const lastUserMsg = result.messages[2];
      expect(lastUserMsg.role).toBe("user");
      if (Array.isArray(lastUserMsg.content)) {
        const textPart = lastUserMsg.content.find(
          (p: any) => p.type === "text",
        );
        expect((textPart as any)?.cache_control).toBeUndefined();
      }
    });
  });

  describe("reasoning_effort maps to thinking/output_config", () => {
    const plainApi = new AnthropicApi({
      provider: "anthropic",
      apiKey: "test-key",
    });

    const baseBody = {
      model: "claude-sonnet-4-5",
      messages: [{ role: "user" as const, content: "Hello" }],
    };

    it("maps an effort to adaptive thinking with output_config.effort", () => {
      const body = { ...baseBody };
      (body as { reasoning_effort?: string }).reasoning_effort = "low";

      const result = plainApi._convertToCleanAnthropicBody(body as any);

      expect(result.thinking).toEqual({
        type: "adaptive",
        display: "summarized",
      });
      expect((result as any).output_config).toEqual({ effort: "low" });
    });

    it('maps "none" to thinking disabled without output_config', () => {
      const body = { ...baseBody };
      (body as { reasoning_effort?: string }).reasoning_effort = "none";

      const result = plainApi._convertToCleanAnthropicBody(body as any);

      expect(result.thinking).toEqual({ type: "disabled" });
      expect((result as any).output_config).toBeUndefined();
    });

    it("omits thinking/output_config when reasoning_effort is unset", () => {
      const result = plainApi._convertToCleanAnthropicBody(baseBody as any);

      expect(result.thinking).toBeUndefined();
      expect((result as any).output_config).toBeUndefined();
    });
  });

  describe("thinking block replay in messages", () => {
    const plainApi = new AnthropicApi({
      provider: "anthropic",
      apiKey: "test-key",
    });

    it("replays assistant reasoning as a signed thinking block first", () => {
      const result = plainApi._convertToCleanAnthropicBody({
        model: "claude-sonnet-4-5",
        messages: [
          { role: "user", content: "q" },
          {
            role: "assistant",
            content: "a",
            reasoning_content: "熟考の記録",
            reasoning_signature: "sig_abc",
          },
        ],
      } as any);

      const assistant = result.messages[1];
      expect(assistant.role).toBe("assistant");
      expect(assistant.content).toEqual([
        { type: "thinking", thinking: "熟考の記録", signature: "sig_abc" },
        { type: "text", text: "a" },
      ]);
    });

    it("strips assistant reasoning that has no signature", () => {
      const result = plainApi._convertToCleanAnthropicBody({
        model: "claude-sonnet-4-5",
        messages: [
          { role: "user", content: "q" },
          {
            role: "assistant",
            content: "a",
            reasoning_content: "signatureのない思考",
          },
        ],
      } as any);

      const assistant = result.messages[1];
      expect(assistant.content).toEqual([{ type: "text", text: "a" }]);
    });
  });

  describe("streaming emits thinking and signature deltas", () => {
    const plainApi = new AnthropicApi({
      provider: "anthropic",
      apiKey: "test-key",
    });

    async function collectStreamChunks(events: unknown[]) {
      const sse = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
      const response = new Response(sse, { status: 200 });
      const chunks: any[] = [];
      for await (const chunk of plainApi.handleStreamResponse(
        response,
        "claude-sonnet-4-5",
      )) {
        chunks.push(chunk);
      }
      return chunks;
    }

    it("emits reasoning_content for thinking_delta and reasoning_signature for signature_delta", async () => {
      const chunks = await collectStreamChunks([
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "thinking", thinking: "" },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "thinking_delta", thinking: "まず検討" },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "signature_delta", signature: "sig_abc" },
        },
        { type: "content_block_stop", index: 0 },
        {
          type: "content_block_start",
          index: 1,
          content_block: { type: "text", text: "" },
        },
        {
          type: "content_block_delta",
          index: 1,
          delta: { type: "text_delta", text: "回答" },
        },
        { type: "content_block_stop", index: 1 },
      ]);

      const deltas = chunks.map((c) => c.choices?.[0]?.delta).filter(Boolean);
      expect(deltas).toContainEqual({ reasoning_content: "まず検討" });
      expect(deltas).toContainEqual({ reasoning_signature: "sig_abc" });
      // text_delta は chatChunk 経由(role 付き)
      expect(deltas.some((d) => d.content === "回答")).toBe(true);
    });

    it("emits tool_call deltas for input_json_delta", async () => {
      const chunks = await collectStreamChunks([
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "tool_use", id: "toolu_1", name: "read_file" },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: {
            type: "input_json_delta",
            partial_json: '{"filepath":"a.ts"}',
          },
        },
        { type: "content_block_stop", index: 0 },
      ]);

      const deltas = chunks.map((c) => c.choices?.[0]?.delta).filter(Boolean);
      expect(deltas[0]).toMatchObject({
        tool_calls: [
          {
            id: "toolu_1",
            function: { name: "read_file", arguments: '{"filepath":"a.ts"}' },
          },
        ],
      });
    });
  });
});
