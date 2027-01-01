/**
 * `continuous doctor <topic>`: read-only diagnostics.
 *
 * `network [url...]`: why does a request fail behind a proxy or a
 * TLS-inspecting gateway? Shows the proxy and CA settings the CLI would use
 * (credentials masked) and the hosts the terminal agent contacts on its own
 * (the two public model lists, with when and how to turn them off), then
 * tests each URL the way the CLI sends requests and prints the certificate
 * chain it was given.
 *
 * `config`: which settings files exist and parse, and each main control's
 * value and source (see doctorConfig.ts).
 *
 * Nothing here prints a secret: proxy URLs have their user name and password
 * replaced, and only certificate subjects, issuers, dates and short
 * fingerprints are shown, never the certificate bodies.
 */

import http from "node:http";
import https from "node:https";
import type { DetailedPeerCertificate, TLSSocket } from "node:tls";

import {
  CertsCache,
  createAgentForUrl,
  defaultUseSystemCa,
  getProxy,
  getTlsErrorHint,
  shouldBypassProxy,
} from "@continuedev/fetch";
import { MODELS_DEV_URL } from "core/llm/communityCatalog.js";
import {
  modelInfoUpdatesOf,
  readModelCatalogSettings,
  type ModelCatalogSettings,
} from "core/llm/modelCatalogStore.js";
import { OPENROUTER_MODELS_URL } from "core/llm/openRouterCatalog.js";

import type { NetworkRequestOptions } from "../util/networkFetch.js";

import { doctorConfigCommand, type DoctorFlags } from "./doctorConfig.js";
import { doctorEnvCommand, type DoctorEnvOptions } from "./doctorEnv.js";

const PROXY_VARS = [
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "NO_PROXY",
  "no_proxy",
];

/** `scheme://***@host:port` for a proxy URL; the user name and password never appear. */
export function maskProxyUrl(value: string): string {
  try {
    const url = new URL(value);
    const auth = url.username || url.password ? "***@" : "";
    return `${url.protocol}//${auth}${url.host}`;
  } catch {
    // Not a URL: show nothing that could be a credential.
    return "(not a valid URL)";
  }
}

export interface ChainEntry {
  subject: string;
  issuer: string;
  validTo: string;
  fingerprint: string;
}

function name(field: unknown): string {
  const record = (field ?? {}) as Record<string, string | string[]>;
  const value = record.CN ?? record.O ?? "";
  return Array.isArray(value) ? value.join(",") : value || "(no name)";
}

/** The chain from the leaf up, as short lines; stops at a self-signed root or a repeat. */
export function chainSummary(
  leaf: DetailedPeerCertificate | undefined,
): ChainEntry[] {
  const chain: ChainEntry[] = [];
  const seen = new Set<string>();
  let cert: DetailedPeerCertificate | undefined = leaf;
  while (cert && cert.fingerprint256 && !seen.has(cert.fingerprint256)) {
    seen.add(cert.fingerprint256);
    chain.push({
      subject: name(cert.subject),
      issuer: name(cert.issuer),
      validTo: cert.valid_to,
      fingerprint: cert.fingerprint256.slice(0, 23),
    });
    cert = cert.issuerCertificate;
  }
  return chain;
}

export interface HostReport {
  url: string;
  route: string;
  ok: boolean;
  status?: number;
  error?: string;
  hint?: string;
  chain: ChainEntry[];
}

function route(url: URL, options?: NetworkRequestOptions): string {
  const proxy = getProxy(url.protocol, options as never);
  if (!proxy) return "direct (no proxy configured for this scheme)";
  if (shouldBypassProxy(url.hostname, options as never)) {
    return "direct (matched NO_PROXY / noProxy)";
  }
  return `via proxy ${maskProxyUrl(proxy)}`;
}

/** Send one HEAD request the way the CLI does and report what happened. */
export async function checkHost(
  rawUrl: string,
  options?: NetworkRequestOptions,
  timeoutMs = 10_000,
): Promise<HostReport> {
  const url = new URL(rawUrl);
  const report: HostReport = {
    url: `${url.protocol}//${url.host}`,
    route: route(url, options),
    ok: false,
    chain: [],
  };
  try {
    const { agent } = await createAgentForUrl(url, options as never);
    const transport = url.protocol === "https:" ? https : http;
    await new Promise<void>((resolve, reject) => {
      const req = transport.request(
        url,
        { method: "HEAD", agent, timeout: timeoutMs },
        (res) => {
          report.status = res.statusCode;
          report.ok = true;
          const socket = res.socket as TLSSocket;
          if (typeof socket.getPeerCertificate === "function") {
            report.chain = chainSummary(socket.getPeerCertificate(true));
          }
          res.resume();
          resolve();
        },
      );
      req.on("timeout", () => req.destroy(new Error("timed out")));
      req.on("error", reject);
      req.end();
    });
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error);
    report.hint = getTlsErrorHint(error);
  }
  return report;
}

function settingsLines(options?: NetworkRequestOptions): string[] {
  const lines = [`Node ${process.version} on ${process.platform}`];
  for (const key of PROXY_VARS) {
    const value = process.env[key];
    if (!value) continue;
    lines.push(
      `${key}=${key.toLowerCase() === "no_proxy" ? value : maskProxyUrl(value)}`,
    );
  }
  if (options?.proxy) {
    lines.push(`requestOptions.proxy=${maskProxyUrl(options.proxy)}`);
  }
  const extra = process.env.NODE_EXTRA_CA_CERTS;
  if (extra) lines.push(`NODE_EXTRA_CA_CERTS=${extra}`);
  const useSystem = options?.useSystemCa ?? defaultUseSystemCa();
  const cache = CertsCache.getInstance();
  lines.push(
    `system CA store: ${useSystem ? "used" : "not used"}${
      useSystem ? ` (${cache.systemCa.length} certificates readable)` : ""
    }`,
  );
  if (options?.caBundlePath) {
    lines.push(`caBundlePath=${[options.caBundlePath].flat().join(", ")}`);
  }
  if (options?.verifySsl === false) {
    lines.push("verifySsl=false (certificates are NOT checked)");
  }
  return lines;
}

/**
 * The requests the terminal agent makes without being asked: the two public
 * model lists behind "model information updates", with when each is made
 * under the setting in force and how to turn them off. Everything else it
 * contacts is something the person configured or asked for.
 */
export function ownRequestLines(settings: ModelCatalogSettings): string[] {
  const updates = modelInfoUpdatesOf(settings.policy);
  const older = `the copy on this computer is missing or older than ${settings.refreshHours} hours`;
  const when = {
    openRouter:
      updates === "automatic"
        ? `only while a configured model uses the openrouter provider and ${older}`
        : updates === "manual"
          ? "only when you run `continuous models refresh`"
          : "never",
    community:
      updates === "automatic"
        ? `only while the run's model has no price from its provider or the price tables, models.dev lists its provider, it is not a local server, and ${older}`
        : "never",
  };
  const host = (url: string) => new URL(url).host.padEnd(14);
  return [
    `Model information updates: ${updates}${updates === "off" ? "" : ` (refresh interval ${settings.refreshHours} hours)`}`,
    `${host(OPENROUTER_MODELS_URL)} GET ${OPENROUTER_MODELS_URL}`,
    `  when: ${when.openRouter}`,
    "  for: the prices of OpenRouter models (cost figures, --max-budget-usd)",
    `${host(MODELS_DEV_URL)} GET ${MODELS_DEV_URL}`,
    `  when: ${when.community}`,
    "  for: a price estimate for a model nothing else prices",
    "Each is one GET with no key, body, model name or machine id (headers: accept, user-agent: continuous). A run never waits for either, and one that ends first makes no request.",
    "Turn both off: modelCatalog: off in config.yaml, or CONTINUOUS_MODEL_INFO_UPDATES=off.",
    "Everything else is contacted because you configured or asked for it: model endpoints, MCP servers, web search and fetch, hooks, an OpenTelemetry exporter. PRIVACY.md lists every host.",
  ];
}

export interface DoctorOptions {
  /** Where to write; defaults to stdout. */
  write?: (line: string) => void;
  requestOptions?: NetworkRequestOptions;
  /** Tests: the model information setting, instead of the one on disk. */
  modelInfo?: ModelCatalogSettings;
  /** `--json`, for the topics that have a machine-readable form. */
  json?: boolean;
  /** The root flags of this invocation, for `config`. */
  flags?: DoctorFlags;
  /** `doctor env`: --surface and --detail (`--json` is the shared one). */
  env?: Omit<DoctorEnvOptions, "write" | "json">;
}

/**
 * The topics, in the order the usage line lists them. A new topic is one
 * entry here and one `case` in `doctorCommand`.
 */
export const DOCTOR_TOPICS: Readonly<Record<string, string>> = {
  config: "settings files (do they parse) and each control's value and source",
  env: "what the agent is told about this machine and folder (nothing is sent)",
  network: "proxy and certificate settings, and a TLS test per URL",
};

function usage(write: (line: string) => void): number {
  write("Usage: continuous doctor <topic>");
  for (const [topic, what] of Object.entries(DOCTOR_TOPICS)) {
    write(`  ${topic.padEnd(8)} ${what}`);
  }
  return 1;
}

/** Returns the process exit code: 0 when nothing is wrong. */
export async function doctorCommand(
  topic: string | undefined,
  urls: string[],
  options: DoctorOptions = {},
): Promise<number> {
  const write = options.write ?? ((line) => process.stdout.write(`${line}\n`));
  switch (topic) {
    case "config":
      return doctorConfigCommand({
        json: options.json,
        flags: options.flags,
        write,
      });
    case "env":
      return doctorEnvCommand({ ...options.env, json: options.json, write });
    case "network":
      return doctorNetwork(urls, options, write);
    default:
      return usage(write);
  }
}

/** 0 when every URL answered. */
async function doctorNetwork(
  urls: string[],
  options: DoctorOptions,
  write: (line: string) => void,
): Promise<number> {
  write("Network settings");
  for (const line of settingsLines(options.requestOptions)) {
    write(`  ${line}`);
  }
  write("");
  write("Requests the terminal agent makes on its own");
  for (const line of ownRequestLines(
    options.modelInfo ?? readModelCatalogSettings(),
  )) {
    write(`  ${line}`);
  }

  if (urls.length === 0) {
    write("");
    write("Usage: continuous doctor network <url...>");
    write("Pass the address you want to reach, such as your model endpoint.");
    return 0;
  }
  const targets = urls;
  let failed = 0;
  for (const target of targets) {
    write("");
    let report: HostReport;
    try {
      report = await checkHost(target, options.requestOptions);
    } catch {
      write(`${target}: not a valid URL`);
      failed++;
      continue;
    }
    write(report.url);
    write(`  route: ${report.route}`);
    if (report.ok) {
      write(`  result: HTTP ${report.status}`);
    } else {
      failed++;
      write(`  result: failed (${report.error})`);
      if (report.hint) write(`  hint: ${report.hint}`);
    }
    report.chain.forEach((entry, index) => {
      write(
        `  cert ${index}: ${entry.subject} (issuer ${entry.issuer}, expires ${entry.validTo}, sha256 ${entry.fingerprint}...)`,
      );
    });
  }
  return failed === 0 ? 0 : 1;
}
