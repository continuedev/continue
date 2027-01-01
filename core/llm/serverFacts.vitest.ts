import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import props from "./__fixtures__/basalt/props-2026-12-10.json";
import models from "./__fixtures__/basalt/v1-models-2026-12-10.json";
import status from "./__fixtures__/basalt/v1-status-2026-12-10.json";
import { configChecks } from "./configChecks";
import OpenAI from "./llms/OpenAI";
import { describeServerFacts, parseServerFacts } from "./serverFacts";
import {
  onServerFacts,
  refreshServerFacts,
  resetServerFacts,
  serverBase,
  serverEndpoint,
  storedServerFacts,
  usableServerFacts,
} from "./serverFactsStore";

const BASE = "http://127.0.0.1:8088/v1/";
const MODEL = "qwen4-35b-a3b";
const json = (body: unknown, code = 200) =>
  new Response(JSON.stringify(body), { status: code });

let dir: string;
let file: string;
beforeEach(() => {
  resetServerFacts();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "server-facts-"));
  file = path.join(dir, "server-facts.json");
});
afterEach(() => {
  resetServerFacts();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Basalt as served on 2026-12-10; `seen` collects the requests. */
function basalt(seen: { url: string; auth?: string }[] = [], p = props) {
  return (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seen.push({ url: url.pathname, auth: headers.Authorization });
    // Under any path prefix, as behind a proxy
    if (url.pathname.endsWith("/v1/models")) return json(models);
    if (url.pathname.endsWith("/props")) return json(p);
    if (url.pathname.endsWith("/v1/status")) return json(status);
    return json({}, 404);
  }) as typeof fetch;
}

const offline = (async () => {
  throw new Error("ECONNREFUSED");
}) as typeof fetch;

describe("parseServerFacts on Basalt's answers", () => {
  const facts = parseServerFacts({ models, props, status }, MODEL);

  it("reads every value with the field it came from", () => {
    expect(facts.server).toBe("basalt");
    expect(facts.contextLength).toEqual({
      value: 1_048_576,
      from: "/props n_ctx",
    });
    expect(facts.outputLimit).toEqual({
      value: "server-fills",
      from: "/props params.n_predict -1",
    });
    expect(facts.sampling).toMatchObject({
      temperature: 1,
      topP: 0.95,
      topK: 20,
    });
    expect(facts.tools?.value).toBe(true);
    expect(facts.parallelTools?.value).toBe(true);
    expect(facts.images?.value).toBe(false);
    expect(facts.systemRole?.value).toBe(true);
    expect(facts.reasoningEfforts?.value).toEqual([
      "none",
      "low",
      "medium",
      "high",
      "max",
    ]);
    expect(facts.concurrency).toEqual({
      value: 64,
      from: "/v1/status concurrency.serving",
    });
    expect(facts.structuredOutput?.value).toEqual([
      "json_object",
      "json_schema",
    ]);
  });

  it("falls back to the model list when /props does not answer", () => {
    const listed = parseServerFacts({ models }, MODEL);
    expect(listed.contextLength).toEqual({
      value: 1_048_576,
      from: "/v1/models meta.n_ctx",
    });
    expect(listed.images?.from).toBe(
      "/v1/models architecture.input_modalities",
    );
  });

  it("changes its fingerprint with the build, the model file or the window", () => {
    const other = parseServerFacts(
      { models, props: { ...props, build_info: "basalt 0.6.3" }, status },
      MODEL,
    );
    expect(other.fingerprint).not.toBe(facts.fingerprint);
    expect(parseServerFacts({ models, props, status }, MODEL).fingerprint).toBe(
      facts.fingerprint,
    );
  });

  it("drops values out of range", () => {
    const odd = parseServerFacts(
      {
        props: {
          default_generation_settings: {
            n_ctx: -5,
            params: { temperature: "hot", top_k: 1e9, n_predict: 0 },
          },
          total_slots: 0,
        },
      },
      MODEL,
    );
    expect(odd.contextLength).toBeUndefined();
    const huge = parseServerFacts(
      {
        props: {
          default_generation_settings: { n_ctx: 1e12 },
          chat_template_caps: {
            supports_reasoning_effort: true,
            reasoning_effort_levels: [
              ...Array.from({ length: 40 }, (_, i) => `level${i}`),
              "x".repeat(500),
            ],
          },
        },
        models: { data: [{ id: MODEL, meta: { n_ctx: 33554432 } }] },
      },
      MODEL,
    );
    expect(huge.contextLength).toBeUndefined();
    expect(huge.reasoningEfforts?.value.length).toBeLessThanOrEqual(16);
    expect(huge.reasoningEfforts?.value.every((l) => l.length <= 32)).toBe(
      true,
    );
    expect(odd.sampling).toBeUndefined();
    expect(odd.outputLimit).toBeUndefined();
    expect(odd.concurrency).toBeUndefined();
  });

  it("describes itself with sources", () => {
    expect(describeServerFacts(facts)).toContain(
      "Context window: 1,048,576 (/props n_ctx)",
    );
    expect(describeServerFacts(facts)).toContain(
      "Output limit: none sent; the server fills the room left (/props params.n_predict -1)",
    );
  });
});

describe("the server-facts store", () => {
  it("asks the three status endpoints with the model's key, and keeps the answer", async () => {
    const seen: { url: string; auth?: string }[] = [];
    const entry = await refreshServerFacts(
      { apiBase: BASE, apiKey: "test-key", model: MODEL },
      { fetchFn: basalt(seen), file },
    );
    expect(seen.map((s) => s.url).sort()).toEqual([
      "/props",
      "/v1/models",
      "/v1/status",
    ]);
    expect(seen.every((s) => s.auth === "Bearer test-key")).toBe(true);
    expect(entry?.endpoint).toBe("127.0.0.1:8088");
    // The file holds no key and no template text
    const text = fs.readFileSync(file, "utf8");
    expect(text).not.toContain("test-key");
    expect(text).not.toContain('chat_template"');
    resetServerFacts();
    expect(
      storedServerFacts(BASE, MODEL, file)?.facts.contextLength?.value,
    ).toBe(1_048_576);
  });

  it("keeps the facts last seen when the server is down, marked stale", async () => {
    await refreshServerFacts(
      { apiBase: BASE, model: MODEL },
      { fetchFn: basalt(), file },
    );
    const after = await refreshServerFacts(
      { apiBase: BASE, model: MODEL },
      { fetchFn: offline, file },
    );
    expect(after?.stale).toBe(true);
    expect(after?.facts.contextLength?.value).toBe(1_048_576);
    // Shown with their date, never used to size a request
    expect(usableServerFacts(after)).toBeUndefined();
  });

  it("uses facts only while they are fresh", async () => {
    const at = new Date("2026-12-10T00:00:00Z");
    const entry = await refreshServerFacts(
      { apiBase: BASE, model: MODEL },
      { fetchFn: basalt(), file, now: () => at },
    );
    expect(usableServerFacts(entry, at)).toBe(entry);
    const later = new Date("2026-12-20T00:00:00Z");
    expect(usableServerFacts(entry, later)).toBeUndefined();
  });

  it("tells listeners when aged facts are confirmed, so the window comes back", async () => {
    const heard: string[] = [];
    onServerFacts((e) => heard.push(e.seenAt));
    await refreshServerFacts(
      { apiBase: BASE, model: MODEL },
      {
        fetchFn: basalt(),
        file,
        now: () => new Date("2026-12-01T00:00:00Z"),
      },
    );
    // The same answer ten days later: the model was built without the
    // aged window and must be rebuilt with it
    const again = await refreshServerFacts(
      { apiBase: BASE, model: MODEL },
      {
        fetchFn: basalt(),
        file,
        now: () => new Date("2026-12-11T00:00:00Z"),
      },
    );
    expect(heard).toEqual([
      "2026-12-01T00:00:00.000Z",
      "2026-12-11T00:00:00.000Z",
    ]);
    expect(
      usableServerFacts(again, new Date("2026-12-11T00:00:00Z")),
    ).toBeDefined();
  });

  it("drops the old window when the server answers without one", async () => {
    await refreshServerFacts(
      { apiBase: BASE, model: MODEL },
      { fetchFn: basalt(), file },
    );
    const bare = (async () =>
      json({ data: [{ id: MODEL, object: "model" }] })) as typeof fetch;
    const after = await refreshServerFacts(
      { apiBase: BASE, model: MODEL },
      { fetchFn: bare, file },
    );
    expect(after?.facts.contextLength).toBeUndefined();
    resetServerFacts();
    expect(
      storedServerFacts(BASE, MODEL, file)?.facts.contextLength,
    ).toBeUndefined();
  });

  it("tells listeners only of a change", async () => {
    const heard: string[] = [];
    onServerFacts((e) => heard.push(e.facts.fingerprint));
    await refreshServerFacts(
      { apiBase: BASE, model: MODEL },
      { fetchFn: basalt(), file },
    );
    await refreshServerFacts(
      { apiBase: BASE, model: MODEL },
      { fetchFn: basalt(), file },
    );
    expect(heard).toHaveLength(1);
    await refreshServerFacts(
      { apiBase: BASE, model: MODEL },
      {
        fetchFn: basalt([], { ...props, build_info: "basalt 0.6.3" }),
        file,
      },
    );
    expect(heard).toHaveLength(2);
  });

  it("never asks a hosted address", async () => {
    const seen: { url: string }[] = [];
    await expect(
      refreshServerFacts(
        { apiBase: "https://api.openai.com/v1/", model: MODEL },
        { fetchFn: basalt(seen), file },
      ),
    ).resolves.toBeUndefined();
    expect(seen).toEqual([]);
  });

  it("keys by scheme, host, port and path, never by user info", async () => {
    expect(serverEndpoint("http://127.0.0.1:8088/v1/")).toBe("127.0.0.1:8088");
    expect(serverEndpoint("http://localhost/v1")).toBe("localhost:80");
    expect(serverEndpoint("http://u:p@127.0.0.1:8088/v1")).toBeUndefined();
    expect(serverBase("http://127.0.0.1:8088/v1/")).toBe(
      "http://127.0.0.1:8088/v1",
    );
    // Two servers behind one proxy at different paths are kept apart
    await refreshServerFacts(
      { apiBase: "http://127.0.0.1:8088/a/v1", model: MODEL },
      { fetchFn: basalt(), file },
    );
    expect(
      storedServerFacts("http://127.0.0.1:8088/a/v1", MODEL, file),
    ).toBeDefined();
    expect(
      storedServerFacts("http://127.0.0.1:8088/b/v1", MODEL, file),
    ).toBeUndefined();
    expect(
      storedServerFacts("https://127.0.0.1:8088/a/v1", MODEL, file),
    ).toBeUndefined();
  });

  it("does not write over a file it cannot read", async () => {
    fs.writeFileSync(file, "x".repeat(2 * 1024 * 1024));
    await refreshServerFacts(
      { apiBase: BASE, model: MODEL },
      { fetchFn: basalt(), file },
    );
    expect(fs.statSync(file).size).toBe(2 * 1024 * 1024);
  });
});

describe("a model on a server whose facts are stored", () => {
  // Its own address and model id: the store is the test run's global one,
  // shared with other test files
  const OWN = "http://127.0.0.1:18088/v1/";
  const OWN_MODEL = "server-facts-test-model";
  async function stored() {
    await refreshServerFacts(
      { apiBase: OWN, model: OWN_MODEL },
      { fetchFn: basalt() },
    );
  }

  it("gets the server's window when the config sets none", async () => {
    await stored();
    const llm = new OpenAI({ model: OWN_MODEL, apiBase: OWN });
    expect(llm.contextLength).toBe(1_048_576);
    expect(llm.contextLengthSource).toBe("provider");
    expect(llm.maxTokensSource).toBe("none");
    expect(llm.configChecks).toEqual([]);
  });

  it("uses the server's window over a larger configured one, and says so", async () => {
    await stored();
    const llm = new OpenAI({
      model: OWN_MODEL,
      apiBase: OWN,
      contextLength: 2_000_000,
    });
    expect(llm.contextLength).toBe(1_048_576);
    expect(llm.configChecks[0]).toMatchObject({
      severity: "error",
      text: "contextLength is 2,000,000 but the server at 127.0.0.1:18088 runs server-facts-test-model with 1,048,576; requests past that would be refused, so 1,048,576 is used. Set contextLength to 1,048,576 or remove it.",
    });
  });

  it("keeps a smaller configured window, and says the server allows more", async () => {
    await stored();
    const llm = new OpenAI({
      model: OWN_MODEL,
      apiBase: OWN,
      contextLength: 32_768,
    });
    expect(llm.contextLength).toBe(32_768);
    expect(llm.configChecks.map((c) => c.severity)).toEqual(["info"]);
  });
});

describe("configChecks", () => {
  const server = {
    endpoint: "127.0.0.1:8088",
    base: "http://127.0.0.1:8088/v1",
    model: MODEL,
    seenAt: "2026-12-10T05:38:00.000Z",
    facts: parseServerFacts({ models, props, status }, MODEL),
  };
  const base = { model: MODEL, endpoint: "127.0.0.1:8088", server };

  it("a maxTokens sent to a server that fills the room", () => {
    expect(configChecks({ ...base, configured: { maxTokens: 4096 } })).toEqual([
      {
        id: "max-on-filling-server:4096",
        severity: "info",
        text: "maxTokens 4,096 is sent to a server that needs no limit; replies stop at 4,096 tokens. Remove it to let the server decide.",
      },
    ]);
  });

  it("a maxTokens too small for agent work, and one larger than the window", () => {
    expect(
      configChecks({ ...base, configured: { maxTokens: 512 } })[0].text,
    ).toBe(
      "maxTokens is 512 on a 1,048,576 window; tool calls and edits will be cut off. Remove maxTokens (this server needs none) or raise it.",
    );
    expect(
      configChecks({ ...base, configured: { maxTokens: 2_000_000 } })[0],
    ).toMatchObject({ severity: "error" });
  });

  it("image input the server cannot take", () => {
    expect(
      configChecks({ ...base, configured: { images: true } })[0].text,
    ).toBe(
      "Image input is on, but the server at 127.0.0.1:8088 reports no vision model loaded; images will be refused. Turn image input off or load a projector.",
    );
  });

  it("a configured window above what the server ran out of room at", () => {
    const checks = configChecks({
      ...base,
      server: undefined,
      configured: { contextLength: 1_048_576 },
      capacity: {
        limit: 562_500,
        failedAt: 625_000,
        readOn: "2026-12-09",
        expires: "2026-12-16",
      },
    });
    expect(checks[0].text).toBe(
      "contextLength is 1,048,576 but this server ran out of room at 625,000 on 2026-12-09; Continuous plans for 562,500 until 2026-12-16. Apply the configured window in the context meter, or Clear the measurement in model settings, if the server now has more memory.",
    );
  });

  it("an assumed window, when the server never answered", () => {
    expect(
      configChecks({
        model: MODEL,
        configured: {},
        windowUnknown: true,
        contextLength: 128_000,
      })[0].text,
    ).toBe(
      "No window is reported or configured for qwen4-35b-a3b; Continuous assumes 128,000. Set contextLength, or start the server so it can be asked.",
    );
  });

  it("nothing when the config agrees with the server", () => {
    expect(
      configChecks({ ...base, configured: { contextLength: 1_048_576 } }),
    ).toEqual([]);
  });
});
