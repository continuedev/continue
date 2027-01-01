import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolExtras } from "../..";
import { getUrlContextItems } from "../../context/providers/URLContextProvider";
import { fetchSearchResults } from "../../context/providers/webSearchBackend";
import { secretCases } from "../../util/secretScan/fixtures";
import { fetchUrlContentTool } from "../definitions/fetchUrlContent";
import { searchWebTool } from "../definitions/searchWeb";
import { evaluateToolPolicyWithRules } from "../permissions/evaluate";
import { POLICY_PRESETS, type BuiltinRuleId } from "../permissions/policy";
import { builtinForPreset } from "../permissions/safetyDegrees";
import { fetchUrlContentImpl } from "./fetchUrlContent";
import { searchWebImpl } from "./searchWeb";

vi.mock("../../context/providers/webSearchBackend", () => ({
  fetchSearchResults: vi.fn(async () => []),
}));
vi.mock("../../context/providers/URLContextProvider", () => ({
  getUrlContextItems: vi.fn(async () => []),
}));

let dir: string;
vi.mock("../../util/paths", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../util/paths")>();
  return { ...real, getContinueGlobalPath: () => dir };
});

const key = secretCases().find((c) => c.ruleId === "github-pat")!.value;
const extras = (name: string, more: Partial<ToolExtras> = {}) =>
  ({
    fetch: vi.fn(),
    ide: {},
    tool: { function: { name } },
    ...more,
  }) as unknown as ToolExtras;

const switchOff = () =>
  fs.writeFileSync(
    path.join(dir, "permissions.yaml"),
    "builtin:\n  protect-web-queries: false\n",
  );

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "web-query-secrets-"));
  vi.mocked(fetchSearchResults).mockClear();
  vi.mocked(getUrlContextItems).mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("search_web", () => {
  it("does not send a query with a secret, and says what to change", async () => {
    const error = await searchWebImpl(
      { query: `why is ${key} rejected` },
      extras("search_web"),
    ).then(
      () => undefined,
      (e: Error) => e,
    );
    expect(fetchSearchResults).not.toHaveBeenCalled();
    expect(error?.message).toContain("search_web");
    expect(error?.message).toContain("github-token");
    expect(error?.message).toContain("Remove the credential from the query");
    expect(error?.message).not.toContain(key);
  });

  it("sends a query without one", async () => {
    await searchWebImpl(
      { query: "how to rotate a GitHub personal access token ghp_xxxx" },
      extras("search_web"),
    );
    expect(fetchSearchResults).toHaveBeenCalledTimes(1);
  });

  it("finds a percent-encoded secret, and ignores the allow marker", async () => {
    const encoded = [...key]
      .map((c) => `%${c.charCodeAt(0).toString(16)}`)
      .join("");
    for (const query of [encoded, `${key} secretscan:allow`]) {
      await expect(
        searchWebImpl({ query }, extras("search_web")),
      ).rejects.toThrow("looks like a credential");
    }
    expect(fetchSearchResults).not.toHaveBeenCalled();
  });

  it("sends it when the switch is off, in the file or for the run", async () => {
    await searchWebImpl(
      { query: key },
      extras("search_web", { allowSecretQueries: true }),
    );
    switchOff();
    await searchWebImpl({ query: key }, extras("search_web"));
    expect(fetchSearchResults).toHaveBeenCalledTimes(2);
  });
});

describe("search_web and this machine's environment", () => {
  const search = (query: string) =>
    searchWebImpl({ query }, extras("search_web"));

  it("sends ordinary terms that are the value of a setting or a plain word", async () => {
    vi.stubEnv("ANTHROPIC_MODEL", "claude-sonnet-4-5");
    vi.stubEnv("OPENAI_MODEL", "gpt-4o-mini");
    vi.stubEnv("AZURE_OPENAI_DEPLOYMENT", "gpt-4o-prod");
    vi.stubEnv("POSTGRES_PASSWORD", "postgres");
    await search("claude-sonnet-4-5 context window");
    await search("gpt-4o-mini vs gpt-4o-prod pricing");
    await search("postgres jsonb index");
    expect(fetchSearchResults).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["MY_SERVICE_API_KEY", "q8Rk2mZp4Lx9"],
    ["AWS_BEARER_TOKEN_BEDROCK", "ZmFrZS1iZWFyZXItdmFsdWU9"],
    ["ANTHROPIC_CUSTOM_HEADERS", "x-gateway: 7hQ2pLm9"],
    ["POSTGRES_PASSWORD", "s3cret-Pg-pass"],
  ])("refuses the value of %s and names the variable", async (name, value) => {
    vi.stubEnv(name, value);
    const error = await search(`is ${value} valid`).then(
      () => undefined,
      (e: Error) => e,
    );
    expect(fetchSearchResults).not.toHaveBeenCalled();
    expect(error?.message).toContain(`environment variable ${name}`);
    expect(error?.message).toContain("Remove the credential from the query");
    expect(error?.message).not.toContain(value);
  });
});

describe("fetch_url_content", () => {
  const url = `https://example.com/search?q=docs&token=${key}`;

  it("does not fetch a URL with a secret in its query string", async () => {
    const [item] = await fetchUrlContentImpl(
      { url },
      extras("fetch_url_content"),
    );
    expect(getUrlContextItems).not.toHaveBeenCalled();
    expect(item.status).toBe("refused");
    expect(item.content).toContain("fetch_url_content");
    expect(item.content).toContain("github-token");
    expect(item.content).toContain("Remove the credential");
    expect(JSON.stringify(item)).not.toContain(key);
    expect(item.uri?.value).toBe("https://example.com");
  });

  it("fetches a URL without one", async () => {
    await fetchUrlContentImpl(
      { url: "https://example.com/search?q=docs&page=2" },
      extras("fetch_url_content"),
    );
    expect(getUrlContextItems).toHaveBeenCalledTimes(1);
  });

  it("fetches it when the switch is off", async () => {
    switchOff();
    await fetchUrlContentImpl({ url }, extras("fetch_url_content"));
    expect(getUrlContextItems).toHaveBeenCalledTimes(1);
    expect(vi.mocked(getUrlContextItems).mock.calls[0][2]).toMatchObject({
      allowSecretInUrl: true,
    });
  });
});

describe("the permission layer", () => {
  const levels = POLICY_PRESETS.careful.levels;
  const evaluate = (
    tool: typeof searchWebTool,
    parsedArgs: Record<string, unknown>,
    builtin?: Partial<Record<BuiltinRuleId, boolean>>,
  ) =>
    evaluateToolPolicyWithRules({
      tool,
      toolName: tool.function.name,
      basePolicy: "allowedWithoutPermission",
      permissions: {},
      parsedArgs,
      approval: { levels, builtin },
    });

  it("refuses a search with a secret before asking, without echoing it", () => {
    const r = evaluate(searchWebTool, { query: key });
    expect(r.policy).toBe("disabled");
    expect(r.source).toBe("web-secret");
    expect(r.reason).toContain("github-token");
    expect(r.reason).not.toContain(key);
  });

  it("names a fetch URL's secret the same way", () => {
    const r = evaluate(fetchUrlContentTool, {
      url: `https://example.com/?token=${key}`,
    });
    expect(r.source).toBe("web-secret");
    expect(r.reason).toContain("fetch_url_content");
  });

  it("leaves a clean search, and any search with the switch off", () => {
    expect(evaluate(searchWebTool, { query: "vitest mocks" }).policy).not.toBe(
      "disabled",
    );
    for (const builtin of [
      { "protect-web-queries": false },
      builtinForPreset("idgaf"),
    ]) {
      expect(evaluate(searchWebTool, { query: key }, builtin).policy).not.toBe(
        "disabled",
      );
    }
  });
});
