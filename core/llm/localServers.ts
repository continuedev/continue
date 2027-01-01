import type { RequestOptions } from "@continuedev/config-types";

import { limitsOfEntry } from "../util/listedModelLimits.js";
import type { FetchedModel } from "./fetchModels.js";
import {
  type ServerThinking,
  thinkingFromLmStudio,
  thinkingFromOllamaShow,
} from "./serverThinking.js";

/** An OpenAI-compatible server that usually runs on this machine. */
export interface LocalServerPreset {
  title: string;
  /** Includes the `/v1/` path the server serves the OpenAI API under. */
  apiBase: string;
}

/**
 * The default address of each common local server. llama.cpp's
 * `llama-server` (and Strata, llamafile and LocalAI, which keep its port)
 * comes first: 8080 is the most common local default.
 */
export const LOCAL_SERVER_PRESETS: LocalServerPreset[] = [
  { title: "llama.cpp / Strata", apiBase: "http://127.0.0.1:8080/v1/" },
  { title: "vLLM", apiBase: "http://127.0.0.1:8000/v1/" },
  { title: "LM Studio", apiBase: "http://127.0.0.1:1234/v1/" },
  { title: "Ollama", apiBase: "http://127.0.0.1:11434/v1/" },
  { title: "Lemonade", apiBase: "http://127.0.0.1:8000/api/v1/" },
  { title: "SGLang", apiBase: "http://127.0.0.1:30000/v1/" },
  { title: "text-generation-webui", apiBase: "http://127.0.0.1:5000/v1/" },
  { title: "KoboldCpp", apiBase: "http://127.0.0.1:5001/v1/" },
  { title: "Jan", apiBase: "http://127.0.0.1:1337/v1/" },
];

/**
 * Ports a second llama.cpp-style server usually takes: the next ones after
 * 8080. Detection tries them too, so a server moved off 8080 is still found.
 */
const EXTRA_LLAMACPP_PORTS = [
  8081, 8082, 8083, 8084, 8085, 8086, 8087, 8088, 8089,
];

/** Every port detection asks on this computer, lowest first. */
export function detectedPorts(): number[] {
  const usual = LOCAL_SERVER_PRESETS.map((p) =>
    Number(new URL(p.apiBase).port),
  );
  return [...new Set([...usual, ...EXTRA_LLAMACPP_PORTS])].sort(
    (a, b) => a - b,
  );
}

export interface DetectedLocalServer {
  title: string;
  apiBase: string;
  /** Empty when the server is up but has no model loaded, or needs a key. */
  models: FetchedModel[];
  /** The server refused the request without an API key. */
  needsKey?: boolean;
}

type FetchFn = typeof fetch;

/**
 * The context window a server reports for one `/v1/models` entry. Each
 * server names it differently: llama.cpp, Basalt and Strata `meta.n_ctx`,
 * vLLM `max_model_len`, LM Studio `max_context_length` (or the loaded
 * `loaded_context_length`), OpenRouter and others `context_length`. One
 * parser reads them all (core/util/listedModelLimits.ts), runtime first.
 */
export function contextLengthOf(entry: unknown): number | undefined {
  return limitsOfEntry(entry).contextLength;
}

/** False for entries that only produce something other than text (image models). */
function producesText(entry: any): boolean {
  const outputs = entry?.architecture?.output_modalities;
  return !Array.isArray(outputs) || outputs.includes("text");
}

/** True when an entry says it takes images (Strata, OpenRouter-style `architecture`). */
function takesImages(entry: any): boolean {
  const inputs = entry?.architecture?.input_modalities;
  return Array.isArray(inputs) && inputs.includes("image");
}

/** What a llama.cpp-style server's `/props` says the loaded model can do. */
export interface ServerCapabilities {
  /** The chat template takes tools (`chat_template_caps`). */
  tools?: boolean;
  /** The server has a vision projector loaded (`modalities.vision`). */
  images?: boolean;
  /**
   * One slot's context (`default_generation_settings.n_ctx`). A server with
   * several slots (`-np`) gives each a share of `-c`, so this, not the
   * model's or the server's whole window, is what one conversation gets.
   */
  contextLength?: number;
  /**
   * `/props` answered as llama.cpp's does, so the server takes llama.cpp's
   * request fields, such as `return_progress`.
   */
  llamaCppStyle?: boolean;
  /**
   * The reasoning efforts the chat template takes, when it says
   * (`chat_template_caps.supports_reasoning_effort` with
   * `reasoning_effort_levels`, llama.cpp). On Basalt, which reports the flag
   * with no list, the levels it accepts (`BASALT_REASONING_EFFORTS`).
   */
  reasoningEfforts?: string[];
  /** `/props` is Basalt's (`isBasaltProps`). */
  basalt?: boolean;
  /**
   * The model thinks, when the server says (`supports_reasoning_effort` in
   * `/props`; Ollama's `thinking` capability and LM Studio's `reasoning`
   * through `nativeModelInfo`). Undefined: it did not say.
   */
  thinking?: boolean;
  /** The named thinking levels it takes; `[]` when only on or off. */
  thinkingLevels?: string[];
  /** What the server does when a request names none: "on", "off" or a level. */
  thinkingDefault?: string;
}

/**
 * A llama.cpp-style `/props`: `chat_template_caps.supports_reasoning_effort`
 * says the template takes a reasoning effort, so the model thinks, with its
 * `reasoning_effort_levels` (or Basalt's accepted levels). Anything else
 * says nothing: a template without the flag may still think.
 */
export function thinkingFromProps(props: unknown): ServerThinking | undefined {
  const caps = (props as { chat_template_caps?: unknown } | null)
    ?.chat_template_caps as Record<string, unknown> | undefined;
  if (!caps || typeof caps !== "object") return undefined;
  if (caps.supports_reasoning_effort !== true) return undefined;
  const listed = Array.isArray(caps.reasoning_effort_levels)
    ? caps.reasoning_effort_levels.filter(
        (l): l is string => typeof l === "string" && l.length > 0,
      )
    : [];
  if (listed.length > 0) return { thinks: true, levels: listed };
  return isBasaltProps(props)
    ? { thinks: true, levels: [...BASALT_REASONING_EFFORTS] }
    : { thinks: true };
}

/** The thinking fields of capabilities, from what a server said. */
function thinkingCaps(
  said: ServerThinking | undefined,
): Pick<ServerCapabilities, "thinking" | "thinkingLevels" | "thinkingDefault"> {
  if (!said || said.thinks === undefined) return {};
  return {
    thinking: said.thinks,
    ...(said.levels ? { thinkingLevels: said.levels } : {}),
    ...(said.default ? { thinkingDefault: said.default } : {}),
  };
}

/** The levels Strata documents for `reasoning_effort` (docs/DETAILS.md). */
export const STRATA_REASONING_EFFORTS = ["none", "low", "medium", "high"];

/**
 * The levels Basalt names when it refuses one ("use none, low, medium, high
 * or max"). Its `/props` says only whether the template takes an effort
 * (`supports_reasoning_effort`), with no list, so this set stands in until
 * the server sends `reasoning_effort_levels`. A model may treat two of them
 * alike (Qwen4 takes medium as high); the server does not say which.
 */
export const BASALT_REASONING_EFFORTS = [
  "none",
  "low",
  "medium",
  "high",
  "max",
];

/**
 * True when a `/props` body is Basalt's: its `build_info` reads "basalt
 * <version>", or it carries Basalt's own `basalt` block.
 */
export function isBasaltProps(props: unknown): boolean {
  const p = props as { build_info?: unknown; basalt?: unknown } | null;
  if (!p || typeof p !== "object") return false;
  if (typeof p.build_info === "string" && /^basalt\b/i.test(p.build_info)) {
    return true;
  }
  return !!p.basalt && typeof p.basalt === "object";
}

/**
 * Read `/props` at the server's root, as llama.cpp's `llama-server` and
 * Strata serve it. `chat_template_caps` comes from rendering the template
 * with tools, so it says whether tool calls can work, not whether the model
 * is good at them. Servers without `/props` (vLLM, LM Studio, Ollama) answer
 * nothing usable, and nothing is assumed.
 */
/**
 * llama.cpp serves `/props` and `/slots` beside `/v1`, not under it. A base of
 * `http://box/llama/v1/` is probed at `http://box/llama/props`, not `http://box/props`.
 */
export function localServerEndpoint(apiBase: string, name: string): URL {
  const root = withSlash(apiBase).replace(/\/v1\/$/i, "/");
  return new URL(name, root);
}

export function capsFromProps(props: any): ServerCapabilities {
  const caps = props?.chat_template_caps;
  const result: ServerCapabilities = {};
  if (caps && typeof caps === "object") {
    const tools = caps.supports_tools ?? caps.supports_tool_calls;
    if (typeof tools === "boolean") result.tools = tools;
    const levels = caps.reasoning_effort_levels;
    if (
      caps.supports_reasoning_effort === true &&
      Array.isArray(levels) &&
      levels.length > 0 &&
      levels.every((l: unknown) => typeof l === "string")
    ) {
      result.reasoningEfforts = levels;
    } else if (
      caps.supports_reasoning_effort === true &&
      isBasaltProps(props)
    ) {
      // The flag with no list: the levels Basalt itself accepts
      result.reasoningEfforts = [...BASALT_REASONING_EFFORTS];
    }
  }
  if (typeof props?.modalities?.vision === "boolean") {
    result.images = props.modalities.vision;
  }
  const slotContext = Number(props?.default_generation_settings?.n_ctx);
  if (slotContext > 0) result.contextLength = slotContext;
  if (props?.default_generation_settings || props?.total_slots) {
    result.llamaCppStyle = true;
  }
  if (isBasaltProps(props)) result.basalt = true;
  return { ...result, ...thinkingCaps(thinkingFromProps(props)) };
}

async function probeCapabilities(
  apiBase: string,
  apiKey: string | undefined,
  fetchFn: FetchFn,
  timeoutMs: number,
  requestOptions?: RequestOptions,
): Promise<{ caps: ServerCapabilities; answered: boolean }> {
  const url = localServerEndpoint(apiBase, "props");
  const headers: Record<string, string> = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  // Not typed as RequestInit: the DOM type and node-fetch's type disagree
  // on `body`, and this call has to satisfy both.
  const init = {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  };
  try {
    // requestOptions carries a custom CA, proxy and headers. Global fetch
    // would send the bearer key without them. Imported only when needed:
    // this module is also loaded by the webview, and @continuedev/fetch
    // pulls in node-fetch, which crashes that page before the chat input exists.
    const response = requestOptions
      ? await (
          await import("@continuedev/fetch")
        ).fetchwithRequestOptions(url, init, requestOptions)
      : await fetchFn(url, init);
    if (!response.ok) {
      // 4xx: the server is up and has no /props. 5xx may be temporary.
      return { caps: {}, answered: response.status < 500 };
    }
    return { caps: capsFromProps(await response.json()), answered: true };
  } catch {
    return { caps: {}, answered: false };
  }
}

export async function serverCapabilities(
  apiBase: string,
  apiKey?: string,
  fetchFn: FetchFn = fetch,
  timeoutMs = 3000,
  requestOptions?: RequestOptions,
): Promise<ServerCapabilities> {
  const { caps } = await probeCapabilities(
    apiBase,
    apiKey,
    fetchFn,
    timeoutMs,
    requestOptions,
  );
  return caps;
}

/** Addresses on this machine or the local network. */
export function isLocalApiBase(apiBase: string): boolean {
  let host: string;
  try {
    host = new URL(apiBase).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return false;
  }
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "host.docker.internal" ||
    host === "::1" ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    // Tailscale CGNAT (100.64.0.0/10) and IPv4 link-local
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ||
    /^169\.254\./.test(host) ||
    isIpv6UlaOrLinkLocal(host)
  );
}

/** fc00::/7 (ULA, including Tailscale) and fe80::/10 (link-local). */
function isIpv6UlaOrLinkLocal(host: string): boolean {
  if (!host.includes(":")) return false;
  const halves = host.split("::");
  if (halves.length > 2) return false;
  const head = halves[0] ? halves[0].split(":") : [];
  const first = head.length === 0 ? 0 : Number.parseInt(head[0], 16);
  if (!Number.isFinite(first)) return false;
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  return false;
}

const capabilityAnswers = new Map<string, Promise<ServerCapabilities>>();

/**
 * What a local server's `/props` says, asked once per address and only for
 * local addresses, so a cloud API is never asked. A server that was not up
 * yet is asked again next time; one that answered (including "no /props")
 * is remembered for the session.
 */
export function localServerCapabilities(
  apiBase: string | undefined,
  apiKey?: string,
  fetchFn: FetchFn = fetch,
  requestOptions?: RequestOptions,
): Promise<ServerCapabilities> {
  if (!apiBase || !isLocalApiBase(apiBase)) return Promise.resolve({});
  const known = capabilityAnswers.get(apiBase);
  if (known) return known;
  const pending = probeCapabilities(
    apiBase,
    apiKey,
    fetchFn,
    3000,
    requestOptions,
  ).then(({ caps, answered }) => {
    if (!answered) capabilityAnswers.delete(apiBase);
    return caps;
  });
  capabilityAnswers.set(apiBase, pending);
  return pending;
}

/**
 * Whether the server at this address streams llama.cpp's `prompt_progress`
 * when a request asks with `return_progress: true` (llama.cpp, Strata).
 */
export async function streamsPromptProgress(
  apiBase: string | undefined,
  apiKey?: string,
  fetchFn: FetchFn = fetch,
  requestOptions?: RequestOptions,
): Promise<boolean> {
  const caps = await localServerCapabilities(
    apiBase,
    apiKey,
    fetchFn,
    requestOptions,
  );
  return !!caps.llamaCppStyle;
}

/** Forget what was learned about servers (tests). */
export function resetPromptProgressSupport(): void {
  capabilityAnswers.clear();
}

/**
 * Turn the model's thinking off for one request to a local server:
 * `chat_template_kwargs.enable_thinking`, which llama.cpp, vLLM, SGLang and
 * Strata hand to the chat template (Qwen 3 and its successors read it).
 * Tab and Apply want code at once, not a minute of reasoning first. Only
 * local addresses get the field, as a cloud API may refuse one it does not
 * know; kwargs the body already has are kept.
 */
export function withThinkingOff<T extends object>(
  body: T,
  apiBase: string | undefined,
): T {
  if (!apiBase || !isLocalApiBase(apiBase)) return body;
  const kwargs = (body as { chat_template_kwargs?: object })
    .chat_template_kwargs;
  return {
    ...body,
    chat_template_kwargs: { enable_thinking: false, ...kwargs },
  };
}

/**
 * True when a request failed because the server has no such endpoint, as
 * Strata answers `/v1/completions` (it serves only chat).
 */
export function isMissingEndpointError(e: unknown): boolean {
  const message = e instanceof Error ? e.message : String(e ?? "");
  return /^HTTP (404|405|501)\b/.test(message);
}

/** llama.cpp's `prompt_progress`, as a streamed chunk carries it. */
export function promptProgressOf(
  chunk: any,
): import("../index.js").PromptProgress | undefined {
  const p = chunk?.prompt_progress;
  const total = Number(p?.total);
  if (!p || !(total > 0)) return undefined;
  return {
    total,
    cache: Number(p.cache) || 0,
    processed: Number(p.processed) || 0,
    timeMs: Number(p.time_ms) || 0,
  };
}

function withSlash(apiBase: string): string {
  return apiBase.endsWith("/") ? apiBase : `${apiBase}/`;
}

class LocalServerError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

async function getModels(
  apiBase: string,
  apiKey: string | undefined,
  fetchFn: FetchFn,
  timeoutMs?: number,
): Promise<FetchedModel[]> {
  const listed = await getListedModels(apiBase, apiKey, fetchFn, timeoutMs);
  if (listed.length === 0) return listed;
  const [caps, native, service] = await Promise.all([
    serverCapabilities(apiBase, apiKey, fetchFn, timeoutMs),
    nativeModelInfo(apiBase, listed, fetchFn, timeoutMs),
    statusService(apiBase, apiKey, fetchFn, timeoutMs ?? 3000),
  ]);
  const strata = service === "strata";
  const basalt = service === "basalt" || !!caps.basalt;
  // A variant per reasoning effort the server takes (C4)
  const efforts =
    caps.reasoningEfforts ?? (strata ? STRATA_REASONING_EFFORTS : undefined);
  return listed.map((m) => {
    const info = native.get(m.name) ?? {};
    const tools = info.tools ?? caps.tools;
    // One slot's context first: what a conversation gets on that server
    const contextLength =
      caps.contextLength ?? m.contextLength ?? info.contextLength;
    const thinking = info.thinking ?? caps.thinking;
    const thinkingLevels = info.thinkingLevels ?? caps.thinkingLevels;
    const thinkingDefault = info.thinkingDefault ?? caps.thinkingDefault;
    return {
      ...m,
      ...(contextLength ? { contextLength } : {}),
      ...(thinking === undefined ? {} : { thinking }),
      ...(thinkingLevels ? { thinkingLevels } : {}),
      ...(thinkingDefault ? { thinkingDefault } : {}),
      ...(tools === undefined ? {} : { supportsTools: tools }),
      ...(m.supportsImages || caps.images || info.images
        ? { supportsImages: true }
        : {}),
      ...(efforts && efforts.length > 0 ? { reasoningEfforts: efforts } : {}),
      ...(strata ? { server: "Strata" } : basalt ? { server: "Basalt" } : {}),
    };
  });
}

interface NativeInfo extends Pick<
  ServerCapabilities,
  "thinking" | "thinkingLevels" | "thinkingDefault"
> {
  contextLength?: number;
  tools?: boolean;
  images?: boolean;
}

async function getJson(
  url: URL,
  fetchFn: FetchFn,
  timeoutMs: number,
  init: RequestInit = {},
): Promise<any> {
  try {
    const response = await fetchFn(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
    return response.ok ? await response.json() : undefined;
  } catch {
    return undefined;
  }
}

/** Most models one Detect or refresh asks Ollama about, one request each. */
const OLLAMA_SHOW_LIMIT = 20;

/**
 * What a server's own API adds to its OpenAI-compatible list, keyed by model
 * id. LM Studio (`/api/v0/models`): the context it loaded the model with, a
 * vision model (`type: "vlm"`) and tool use. Ollama (`/api/show`, `/api/ps`):
 * its `capabilities`, and the context of a model that is loaded. Ollama's
 * `model_info` context length is the trained maximum, not what Ollama will
 * run with (`num_ctx` is often much smaller), so it is not used: a window
 * larger than the server's would have prompts cut short without notice.
 */
async function nativeModelInfo(
  apiBase: string,
  models: FetchedModel[],
  fetchFn: FetchFn,
  timeoutMs = 3000,
): Promise<Map<string, NativeInfo>> {
  const info = new Map<string, NativeInfo>();
  const lmStudio = await getJson(
    new URL("/api/v0/models", apiBase),
    fetchFn,
    timeoutMs,
  );
  if (Array.isArray(lmStudio?.data)) {
    // The newer REST list says what each model's reasoning allows (one
    // request for all of them; absent on LM Studio before 0.4)
    const v1 = await getJson(
      new URL("/api/v1/models", apiBase),
      fetchFn,
      timeoutMs,
    );
    for (const m of lmStudio.data) {
      if (typeof m?.id !== "string") continue;
      const loaded = Number(m.loaded_context_length);
      const caps = Array.isArray(m.capabilities) ? m.capabilities : [];
      info.set(m.id, {
        ...(loaded > 0 ? { contextLength: loaded } : {}),
        ...(caps.includes("tool_use") ? { tools: true } : {}),
        ...(m.type === "vlm" ? { images: true } : {}),
        ...thinkingCaps(thinkingFromLmStudio(v1, m.id)),
      });
    }
    return info;
  }

  const running = await getJson(
    new URL("/api/ps", apiBase),
    fetchFn,
    timeoutMs,
  );
  if (!Array.isArray(running?.models)) return info; // not Ollama
  const loaded = new Map<string, number>();
  for (const m of running.models) {
    const n = Number(m?.context_length);
    if (typeof m?.name === "string" && n > 0) loaded.set(m.name, n);
  }
  await Promise.all(
    models.slice(0, OLLAMA_SHOW_LIMIT).map(async (m) => {
      const shown = await getJson(
        new URL("/api/show", apiBase),
        fetchFn,
        timeoutMs,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: m.name }),
        },
      );
      const caps: unknown[] = Array.isArray(shown?.capabilities)
        ? shown.capabilities
        : [];
      const contextLength = loaded.get(m.name);
      info.set(m.name, {
        ...(contextLength ? { contextLength } : {}),
        ...(shown ? { tools: caps.includes("tools") } : {}),
        ...(caps.includes("vision") ? { images: true } : {}),
        ...thinkingCaps(thinkingFromOllamaShow(shown)),
      });
    }),
  );
  return info;
}

async function getListedModels(
  apiBase: string,
  apiKey: string | undefined,
  fetchFn: FetchFn,
  timeoutMs?: number,
): Promise<FetchedModel[]> {
  const response = await fetchFn(new URL("models", withSlash(apiBase)), {
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
  });
  if (!response.ok) {
    throw new LocalServerError(
      `${response.status} ${response.statusText} from ${apiBase}models`,
      response.status,
    );
  }
  const data = await response.json();
  const entries: any[] = Array.isArray(data) ? data : (data?.data ?? []);
  return entries
    .filter((m) => typeof m?.id === "string" && producesText(m))
    .map((m) => {
      const contextLength = contextLengthOf(m);
      return {
        name: m.id,
        modelId: m.id,
        ...(contextLength ? { contextLength } : {}),
        ...(takesImages(m) ? { supportsImages: true } : {}),
      };
    });
}

/**
 * The models an OpenAI-compatible server lists at `<apiBase>models`, with the
 * context window it reports for each, and tool and image support where the
 * server reports them (`/props` on llama.cpp-style servers).
 */
export async function listOpenAICompatibleModels(
  apiBase: string,
  apiKey?: string,
  fetchFn: FetchFn = fetch,
): Promise<FetchedModel[]> {
  return getModels(apiBase, apiKey, fetchFn);
}

/** The servers that name themselves in `/v1/status` (`service`). */
export type StatusService = "strata" | "basalt";

/**
 * Which server answers `/v1/status` at this address, by the `service` it
 * names: Strata or Basalt. Undefined for any other server or no answer.
 * Basalt answers only with the key, so the key is sent when there is one.
 */
async function statusService(
  apiBase: string,
  apiKey: string | undefined,
  fetchFn: FetchFn,
  timeoutMs: number,
): Promise<StatusService | undefined> {
  const data = await getJson(
    new URL("status", withSlash(apiBase)),
    fetchFn,
    timeoutMs,
    apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : {},
  );
  const service = data?.service;
  return service === "strata" || service === "basalt" ? service : undefined;
}

const SERVICE_TITLES: Record<StatusService, string> = {
  strata: "Strata",
  basalt: "Basalt",
};

async function probe(
  preset: LocalServerPreset,
  fetchFn: FetchFn,
  timeoutMs: number,
): Promise<DetectedLocalServer | undefined> {
  try {
    const models = await getModels(
      preset.apiBase,
      undefined,
      fetchFn,
      timeoutMs,
    );
    const service = await statusService(
      preset.apiBase,
      undefined,
      fetchFn,
      timeoutMs,
    );
    const title = service ? SERVICE_TITLES[service] : preset.title;
    return { ...preset, title, models };
  } catch (e) {
    if (
      e instanceof LocalServerError &&
      (e.status === 401 || e.status === 403)
    ) {
      return { ...preset, models: [], needsKey: true };
    }
    return undefined; // nothing listening, or not an OpenAI-compatible server
  }
}

/**
 * Look for OpenAI-compatible servers on this machine: every preset address,
 * plus ports 8081-8089 for a llama.cpp-style server moved off 8080. A port is
 * reported once, under the first preset that answers on it.
 */
export async function detectLocalServers(
  options: { fetchFn?: FetchFn; timeoutMs?: number } = {},
): Promise<DetectedLocalServer[]> {
  const { fetchFn = fetch, timeoutMs = 1500 } = options;
  const candidates: LocalServerPreset[] = [
    ...LOCAL_SERVER_PRESETS,
    ...EXTRA_LLAMACPP_PORTS.map((port) => ({
      title: "llama.cpp / Strata",
      apiBase: `http://127.0.0.1:${port}/v1/`,
    })),
  ];
  const results = await Promise.all(
    candidates.map((c) => probe(c, fetchFn, timeoutMs)),
  );
  const seenPorts = new Set<string>();
  const found: DetectedLocalServer[] = [];
  for (const server of results) {
    if (!server) continue;
    const port = new URL(server.apiBase).port;
    if (seenPorts.has(port)) continue;
    seenPorts.add(port);
    found.push(server);
  }
  return found;
}

/**
 * How many requests the server at this address serves at once, when it says:
 * Strata's or Basalt's `/v1/status` (`concurrency.serving`), else llama.cpp's `/props`
 * (`total_slots`). Requests past that wait in the server's queue, and on a
 * server whose cache holds one conversation per slot they also push each
 * other's prompts out of the cache. Undefined when the server does not say
 * (vLLM, LM Studio, Ollama, cloud APIs).
 */
export async function serverConcurrency(
  apiBase: string,
  apiKey?: string,
  fetchFn: FetchFn = fetch,
  timeoutMs = 2000,
): Promise<number | undefined> {
  const init: RequestInit = apiKey
    ? { headers: { Authorization: `Bearer ${apiKey}` } }
    : {};
  const status = await getJson(
    new URL("status", withSlash(apiBase)),
    fetchFn,
    timeoutMs,
    init,
  );
  const serving = Number(status?.concurrency?.serving);
  if (
    (status?.service === "strata" || status?.service === "basalt") &&
    serving > 0
  ) {
    return serving;
  }
  const props = await getJson(
    localServerEndpoint(apiBase, "props"),
    fetchFn,
    timeoutMs,
    init,
  );
  const slots = Number(props?.total_slots);
  return slots > 0 ? slots : undefined;
}

const slotsUnsupported = new Set<string>();
const busyAnswers = new Map<string, { at: number; busy: Promise<boolean> }>();
const ownRequests = new Map<string, number>();

/** How long a finished or cancelled request still counts as this client's */
const OWN_REQUEST_GRACE_MS = 1000;
/** How long one `/slots` answer is reused, so fast typing asks once */
const BUSY_ANSWER_MS = 300;

/**
 * Mark a request of this client's (Tab) as running on the server at
 * `apiBase`, until the returned function is called and a short grace after
 * it, while the server may still be cancelling it. `serverBusyElsewhere`
 * does not count such a request as the server being busy.
 */
export function markOwnRequest(apiBase: string | undefined): () => void {
  if (!apiBase) return () => {};
  ownRequests.set(apiBase, (ownRequests.get(apiBase) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    setTimeout(() => {
      const left = (ownRequests.get(apiBase) ?? 1) - 1;
      if (left > 0) ownRequests.set(apiBase, left);
      else ownRequests.delete(apiBase);
    }, OWN_REQUEST_GRACE_MS);
  };
}

/**
 * True when every slot of a local llama.cpp-style server (llama.cpp, Strata)
 * is busy with something other than this client's own Tab requests: an
 * agent turn from the chat, the CLI or another tool. A Tab request sent then
 * waits for that work to finish (22.5 s behind a 25 s agent reply on
 * Strata, which has one slot), long after Tab gives up, so it is better not
 * sent. Asks `/slots` (`is_processing`), reusing one answer for a moment;
 * false for cloud APIs and for servers without `/slots`.
 */
export async function serverBusyElsewhere(
  apiBase: string | undefined,
  apiKey?: string,
  fetchFn: FetchFn = fetch,
  timeoutMs = 500,
): Promise<boolean> {
  if (!apiBase || !isLocalApiBase(apiBase) || slotsUnsupported.has(apiBase)) {
    return false;
  }
  if (ownRequests.has(apiBase)) return false;
  const now = Date.now();
  const cached = busyAnswers.get(apiBase);
  if (cached && now - cached.at < BUSY_ANSWER_MS) return cached.busy;

  const busy = (async () => {
    try {
      const response = await fetchFn(localServerEndpoint(apiBase, "slots"), {
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        // llama.cpp started with --no-slots, Ollama, vLLM...: never ask again
        if (response.status !== 503) slotsUnsupported.add(apiBase);
        return false;
      }
      const slots = await response.json();
      if (!Array.isArray(slots) || slots.length === 0) {
        slotsUnsupported.add(apiBase);
        return false;
      }
      return slots.every((slot) => slot?.is_processing === true);
    } catch {
      return false;
    }
  })();
  busyAnswers.set(apiBase, { at: now, busy });
  return busy;
}

/** Forget what was learned about servers' slots (tests). */
export function resetServerBusy(): void {
  slotsUnsupported.clear();
  busyAnswers.clear();
  ownRequests.clear();
}

/**
 * What Strata's `/metrics` says about one request: the prompt size, how much
 * of it came from its cache (`reused`) and how much was read (`prompt_read`).
 * K4: the cache-miss check reads it when the stream's usage gave no cached
 * count. No text, only counts.
 */
export interface StrataRequestCache {
  id?: string;
  /** Seconds since the epoch, when the request started (Strata's `time`). */
  time?: number;
  promptTokens: number;
  reused: number;
  promptRead?: number;
  promptMs?: number;
  outputTokens?: number;
}

/** The `requests` list of a `/metrics` answer, newest first, as Strata lists it. */
export function parseStrataMetrics(body: unknown): StrataRequestCache[] {
  const requests = (body as { requests?: unknown })?.requests;
  if (!Array.isArray(requests)) return [];
  const out: StrataRequestCache[] = [];
  for (const r of requests) {
    const promptTokens = Number(r?.prompt_tokens);
    const reused = Number(r?.reused);
    if (!Number.isFinite(promptTokens) || !Number.isFinite(reused)) continue;
    const num = (v: unknown) =>
      typeof v === "number" && Number.isFinite(v) ? v : undefined;
    out.push({
      ...(typeof r?.id === "string" && { id: r.id }),
      ...(num(r?.time) !== undefined && { time: num(r.time) }),
      promptTokens,
      reused,
      ...(num(r?.prompt_read) !== undefined && {
        promptRead: num(r.prompt_read),
      }),
      ...(num(r?.prompt_ms) !== undefined && { promptMs: num(r.prompt_ms) }),
      ...(num(r?.output_tokens) !== undefined && {
        outputTokens: num(r.output_tokens),
      }),
    });
  }
  return out;
}

/**
 * The entry for a request that started at `startedAt` (ms) with
 * `promptTokens`: the newest one that started after it (a second of clock
 * slack) and, when the size is known, has that size.
 */
export function strataEntryFor(
  entries: StrataRequestCache[],
  request: { startedAt: number; promptTokens?: number },
): StrataRequestCache | undefined {
  const since = request.startedAt / 1000 - 1;
  return entries.find(
    (e) =>
      (e.time === undefined || e.time >= since) &&
      (request.promptTokens === undefined ||
        e.promptTokens === request.promptTokens),
  );
}

const strataServers = new Map<string, Promise<boolean>>();

/**
 * Whether the server at `apiBase` is Strata, asked once per address. A
 * server that gave no answer (not up yet, or a 5xx) is asked again next
 * time: remembering "not Strata" for it would keep a Strata started after
 * the editor from ever being told its thinking level.
 */
export function isStrataServer(
  apiBase: string,
  fetchFn: FetchFn = fetch,
): Promise<boolean> {
  const known = strataServers.get(apiBase);
  if (known) return known;
  const pending = strataAnswer(apiBase, fetchFn, 3000).then(
    ({ strata, answered }) => {
      if (!answered) strataServers.delete(apiBase);
      return strata;
    },
  );
  strataServers.set(apiBase, pending);
  return pending;
}

/** `/v1/status` names Strata; `answered` is false for no reply or a 5xx. */
async function strataAnswer(
  apiBase: string,
  fetchFn: FetchFn,
  timeoutMs: number,
): Promise<{ strata: boolean; answered: boolean }> {
  try {
    const response = await fetchFn(new URL("status", withSlash(apiBase)), {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return { strata: false, answered: response.status < 500 };
    const data = await response.json().catch(() => undefined);
    return { strata: data?.service === "strata", answered: true };
  } catch {
    return { strata: false, answered: false };
  }
}

/** Forget which servers are Strata (tests). */
export function resetStrataServers(): void {
  strataServers.clear();
}

/**
 * True when `/v1/models` answers as vLLM does: entries `owned_by: "vllm"`, or
 * with vLLM's `max_model_len`.
 */
async function isVllm(
  apiBase: string,
  apiKey: string | undefined,
  fetchFn: FetchFn,
  timeoutMs: number,
): Promise<boolean> {
  const data = await getJson(
    new URL("models", withSlash(apiBase)),
    fetchFn,
    timeoutMs,
    apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : {},
  );
  const entries: any[] = Array.isArray(data?.data) ? data.data : [];
  return entries.some(
    (m) => m?.owned_by === "vllm" || typeof m?.max_model_len === "number",
  );
}

const fullPromptCountServers = new Map<string, Promise<boolean>>();

/**
 * Whether the server at `apiBase` reports the whole prompt, the cached part
 * included, in the usage's `prompt_tokens`: Strata (`/v1/status`), llama.cpp's
 * `llama-server` (`/props`) and vLLM (`/v1/models`). Other servers are not
 * assumed to: Ollama's native `prompt_eval_count` leaves out cached tokens,
 * and LM Studio and the rest are unmeasured. Asked once per address.
 */
export function reportsFullPromptTokens(
  apiBase: string,
  apiKey?: string,
  fetchFn: FetchFn = fetch,
): Promise<boolean> {
  const known = fullPromptCountServers.get(apiBase);
  if (known) return known;
  const pending = (async () => {
    if (!isLocalApiBase(apiBase)) return false;
    if (await isStrataServer(apiBase, fetchFn)) return true;
    const caps = await serverCapabilities(apiBase, apiKey, fetchFn);
    if (caps.llamaCppStyle) return true;
    return isVllm(apiBase, apiKey, fetchFn, 3000);
  })().catch(() => false);
  fullPromptCountServers.set(apiBase, pending);
  return pending;
}

/** Forget which servers report the whole prompt (tests). */
export function resetFullPromptCountServers(): void {
  fullPromptCountServers.clear();
}

/**
 * After a request to a local Strata server, its own record of the request
 * from `/metrics`. Undefined for any other server, a cloud address or no
 * answer. Read once per request, never polled.
 */
export async function strataRequestCache(
  apiBase: string | undefined,
  request: { startedAt: number; promptTokens?: number },
  fetchFn: FetchFn = fetch,
  timeoutMs = 2000,
): Promise<StrataRequestCache | undefined> {
  if (!apiBase || !isLocalApiBase(apiBase)) return undefined;
  if (!(await isStrataServer(apiBase, fetchFn))) return undefined;
  try {
    const response = await fetchFn(localServerEndpoint(apiBase, "metrics"), {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return undefined;
    return strataEntryFor(parseStrataMetrics(await response.json()), request);
  } catch {
    return undefined;
  }
}
