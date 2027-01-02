import type { ChatCompletionCreateParams } from "openai/resources/index";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sent: { path: string; body: any }[] = [];

vi.mock("@continuedev/fetch", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchwithRequestOptions: async (url: URL, init: any) => {
    const path = new URL(url).pathname;
    sent.push({ path, body: init?.body ? JSON.parse(init.body) : undefined });
    return new Response(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
  },
}));

import { reasoningOptionsForEffort } from "../util/modelUse";
import OpenAI from "./llms/OpenAI";
import { effortForServer } from "./localReasoning";
import { withLocalThinking } from "./localThinking";
import {
  resetPromptProgressSupport,
  resetStrataServers,
  STRATA_REASONING_EFFORTS,
} from "./localServers";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** Strata as it answers the probes: no `/props`, `/v1/status` names it. */
function strata(url: string | URL) {
  const path = new URL(String(url)).pathname;
  if (path.endsWith("/status")) return json({ service: "strata" });
  return json({ error: "not found" }, 404);
}

let port = 9300;
const body = (): ChatCompletionCreateParams => ({
  model: "Qwen3.8-Flash-Next",
  messages: [{ role: "user", content: "hi" }],
});

beforeEach(() => {
  sent.length = 0;
  resetPromptProgressSupport();
  resetStrataServers();
});
afterEach(() => vi.unstubAllGlobals());

describe("the level the Thinking menu sends to a local server (issue #1049)", () => {
  it("picks the server's own level, or the nearest it lists", () => {
    expect(effortForServer("low", STRATA_REASONING_EFFORTS)).toBe("low");
    expect(effortForServer("none", STRATA_REASONING_EFFORTS)).toBe("none");
    expect(effortForServer("medium", ["low", "high"])).toBe("low");
    expect(effortForServer("high", ["none", "low"])).toBe("low");
    // Asking for thinking never turns it off
    expect(effortForServer("low", ["none"])).toBeUndefined();
    expect(effortForServer("none", ["low", "high"])).toBeUndefined();
  });

  it("sends each menu level to Strata as Strata names it", async () => {
    const fetchFn = vi.fn(async (url: string | URL) => strata(url));
    const apiBase = `http://127.0.0.1:${port++}/v1/`;
    const got: unknown[] = [];
    for (const effort of ["off", "low", "medium", "high"] as const) {
      const options = reasoningOptionsForEffort(effort)!;
      const out = await withLocalThinking(body(), options, {
        apiBase,
        fetchFn: fetchFn as unknown as typeof fetch,
      });
      got.push(out.reasoning_effort);
    }
    expect(got).toEqual(["none", "low", "medium", "high"]);
    // Asked once per address
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("uses the levels a llama.cpp template lists in /props", async () => {
    const fetchFn = vi.fn(async () =>
      json({
        chat_template_caps: {
          supports_reasoning_effort: true,
          reasoning_effort_levels: ["low", "high"],
        },
      }),
    );
    const out = await withLocalThinking(
      body(),
      reasoningOptionsForEffort("medium")!,
      {
        apiBase: `http://127.0.0.1:${port++}/v1/`,
        fetchFn: fetchFn as unknown as typeof fetch,
      },
    );
    expect(out.reasoning_effort).toBe("low");
  });

  it("leaves the body alone for a hosted API, a server that names no levels, an explicit field, or no choice", async () => {
    const fetchFn = vi.fn(async () => json({}, 404));
    const high = reasoningOptionsForEffort("high")!;
    expect(
      await withLocalThinking(body(), high, {
        apiBase: "https://api.example.com/v1/",
        fetchFn: fetchFn as unknown as typeof fetch,
      }),
    ).toEqual(body());
    expect(fetchFn).not.toHaveBeenCalled();

    expect(
      await withLocalThinking(body(), high, {
        apiBase: `http://127.0.0.1:${port++}/v1/`,
        fetchFn: fetchFn as unknown as typeof fetch,
      }),
    ).toEqual(body());

    const strataFetch = vi.fn(async (url: string | URL) => strata(url));
    const apiBase = `http://127.0.0.1:${port++}/v1/`;
    expect(
      await withLocalThinking(body(), high, {
        apiBase,
        fetchFn: strataFetch as unknown as typeof fetch,
        requestOptions: { extraBodyProperties: { reasoning_effort: "low" } },
      }),
    ).toEqual(body());
    expect(
      await withLocalThinking(
        { ...body() },
        {},
        {
          apiBase,
          fetchFn: strataFetch as unknown as typeof fetch,
        },
      ),
    ).toEqual(body());
  });

  it("reaches the request a Qwen3.8-Flash-Next on Strata is sent", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => strata(url)),
    );
    const llm = new OpenAI({
      model: "Qwen3.8-Flash-Next",
      apiBase: `http://127.0.0.1:${port++}/v1/`,
      apiKey: "k",
    });
    for await (const _ of llm.streamChat(
      [{ role: "user", content: "hi" }],
      new AbortController().signal,
      reasoningOptionsForEffort("low"),
    )) {
      // drain
    }
    const chat = sent.find((r) => r.path.endsWith("/chat/completions"));
    expect(chat?.body.reasoning_effort).toBe("low");
  });

  it("sends a hosted OpenAI-compatible API no new field", async () => {
    const globalFetch = vi.fn(async (url: string | URL) => strata(url));
    vi.stubGlobal("fetch", globalFetch);
    const llm = new OpenAI({
      model: "Qwen3.8-Flash-Next",
      apiBase: "https://api.example.com/v1/",
      apiKey: "k",
    });
    for await (const _ of llm.streamChat(
      [{ role: "user", content: "hi" }],
      new AbortController().signal,
      reasoningOptionsForEffort("low"),
    )) {
      // drain
    }
    const chat = sent.find((r) => r.path.endsWith("/chat/completions"));
    expect(chat?.body).toBeDefined();
    expect(chat?.body.reasoning_effort).toBeUndefined();
    expect(chat?.body.chat_template_kwargs).toBeUndefined();
    expect(globalFetch).not.toHaveBeenCalled();
  });
});
