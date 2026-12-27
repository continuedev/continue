import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { ConfigYaml } from "@continuedev/config-yaml";
import * as YAML from "yaml";

import type { IDE } from "..";
import { mcpRuleName } from "../tools/permissions/names";
import { getConfigYamlPath } from "../util/paths";
import { envFileHasValue, ensureSecretPlaceholder } from "../util/secretsFile";
import { isValidSecretName } from "../util/unresolvedSecrets";

import { analyzeLaunch } from "./mcpWizard/analyzeLaunch";
import {
  foreignVariablesIn,
  looksLikeSecretValue,
  secretLookingArgs,
} from "./mcpWizard/valueHints";
import { isWithheldName, withheldReferences } from "./mcpImport/variables";
import { SecretStorageKind, storeSecret } from "./secretStorage";

/*
  Import MCP servers from other tools into config.yaml, so servers do not have
  to be configured twice. Cline and Roo Code settings files are found here; the
  other tools' files are found and read by ./mcpImport/sources.ts.

  Secret values (in env vars, headers and the address) are never written to
  config.yaml. They become `${{ secrets.NAME }}` references and the values go
  to the secret store; a server with a credential that cannot be moved is not
  imported and says where it is. The values also never reach the webview: the
  preview lists only names, and the import re-reads the file in core.
*/

export type McpImportSourceKind =
  | "cline"
  | "roo"
  | "claude-desktop"
  | "claude-code"
  | "cursor"
  | "vscode"
  | "opencode";

export interface McpImportSource {
  kind: McpImportSourceKind;
  label: string;
  /** Names the source; the first of `files` when a tool keeps several. */
  path: string;
  files?: string[];
  /** How the files are read; a source without it is one Cline-format file. */
  convert?: (
    existingNames: string[],
    readText: (p: string) => string,
  ) => ConvertedSettings;
}

export interface ConvertedSettings {
  servers: ConvertedServer[];
  skipped: SkippedServer[];
  error?: string;
}

export interface SettingsEnv {
  platform: NodeJS.Platform;
  home: string;
  /** %APPDATA% on Windows */
  appData?: string;
}

export function currentSettingsEnv(): SettingsEnv {
  return {
    platform: process.platform,
    home: os.homedir(),
    appData: process.env.APPDATA,
  };
}

const EDITORS = ["Code", "Code - Insiders", "VSCodium", "Cursor", "Windsurf"];

/**
 * Paths in the form of the OS they are for, whichever OS this runs on: the
 * environment can describe another one (tests, or a remote host).
 */
function pathFor(env: SettingsEnv): typeof path.posix {
  return env.platform === "win32" ? path.win32 : path.posix;
}

/** Where VS Code-family editors keep extension globalStorage on this OS. */
function userDataDirs(env: SettingsEnv): { editor: string; dir: string }[] {
  const p = pathFor(env);
  return EDITORS.map((editor) => {
    switch (env.platform) {
      case "darwin":
        return {
          editor,
          dir: p.join(env.home, "Library", "Application Support", editor),
        };
      case "win32":
        return {
          editor,
          dir: p.join(
            env.appData ?? p.join(env.home, "AppData", "Roaming"),
            editor,
          ),
        };
      default:
        return { editor, dir: p.join(env.home, ".config", editor) };
    }
  });
}

/**
 * Every place the settings file could be. Cline: `cline_mcp_settings.json` in
 * the globalStorage of `saoudrizwan.claude-dev`. Roo Code
 * (`rooveterinaryinc.roo-cline`) uses the same format; newer versions name the
 * file `mcp_settings.json`.
 */
export function candidateSettingsPaths(env: SettingsEnv): McpImportSource[] {
  const p = pathFor(env);
  const out: McpImportSource[] = [];
  for (const { editor, dir } of userDataDirs(env)) {
    const storage = p.join(dir, "User", "globalStorage");
    out.push({
      kind: "cline",
      label: `Cline (${editor})`,
      path: p.join(
        storage,
        "saoudrizwan.claude-dev",
        "settings",
        "cline_mcp_settings.json",
      ),
    });
    for (const file of ["mcp_settings.json", "cline_mcp_settings.json"]) {
      out.push({
        kind: "roo",
        label: `Roo Code (${editor})`,
        path: p.join(storage, "rooveterinaryinc.roo-cline", "settings", file),
      });
    }
  }
  // Cline's standalone CLI
  out.push({
    kind: "cline",
    label: "Cline (CLI)",
    path: p.join(
      env.home,
      ".cline",
      "data",
      "settings",
      "cline_mcp_settings.json",
    ),
  });
  return out;
}

/** The candidate files that exist. */
export function findSettingsFiles(
  env: SettingsEnv = currentSettingsEnv(),
  exists: (p: string) => boolean = fs.existsSync,
): McpImportSource[] {
  return candidateSettingsPaths(env).filter((s) => exists(s.path));
}

// ---------------------------------------------------------------------------
// Conversion

export type McpTransport = "stdio" | "sse" | "streamable-http";

export interface PendingSecret {
  name: string;
  value: string;
}

/** A value taken out of the entry into the secret store, by place and name. */
export interface MovedSecret {
  where: string;
  secretName: string;
}

export interface ConvertedServer {
  name: string;
  transport: McpTransport;
  /** Entry for `mcpServers`, with secrets already replaced by references. */
  yaml: Record<string, unknown>;
  secrets: PendingSecret[];
  moved: MovedSecret[];
  /** `toolPermissions.allow` rules from Cline's alwaysAllow / autoApprove. */
  allowRules: string[];
  /** Secrets the other tool's file already reads by name; nothing is copied. */
  references?: string[];
  /** What was left behind, in words. */
  notes?: string[];
  /** The file in the open folder it comes from, not the person's own file. */
  folderFile?: string;
  /** The other tool's file does not say SSE or streamable HTTP. */
  transportUnnamed?: boolean;
}

export type SkipReason =
  | "duplicate"
  | "disabled"
  | "invalid"
  | "needs-attention"
  | "blocked"
  | "unsupported-transport";

export interface SkippedServer {
  name: string;
  reason: SkipReason;
  detail?: string;
}

const SECRET_KEY =
  /key|token|secret|passw|credential|auth|bearer|cookie|session/i;
const SECRET_VALUE =
  /^(ghp_|gho_|github_pat_|sk-|xox[abprs]-|AKIA|AIza|glpat-)/;
const TEMPLATE = /\$\{/;

function isSecretLike(key: string, value: string): boolean {
  if (value === "" || TEMPLATE.test(value)) return false;
  return SECRET_KEY.test(key) || SECRET_VALUE.test(value);
}

function sanitizeNamePart(s: string): string {
  return s
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase();
}

/**
 * `<SERVER>_<KEY>`, without repeating the server name when the key has it. For
 * a remote server, never the name of a credential of this computer: a value
 * already stored under it is kept, and would be what the server receives.
 */
function secretNameFor(
  server: string,
  key: string,
  taken: Set<string>,
  remote: boolean,
) {
  const s = sanitizeNamePart(server);
  const k = sanitizeNamePart(key);
  let base = k.startsWith(`${s}_`) || !s ? k : `${s}_${k}`;
  if (!base) base = "MCP_SECRET";
  if (/^[0-9]/.test(base) || (remote && isWithheldName(base))) {
    base = `MCP_${base}`;
  }
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}_${i}`;
  taken.add(name);
  return name;
}

const ref = (name: string) => `\${{ secrets.${name} }}`;

const URL_USERINFO = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i;
/** A query parameter named like a credential, whatever its value looks like. */
const CREDENTIAL_PARAM = /key|token|secret|auth|passw/i;
const SCHEME = /^(Bearer|Basic|Token)\s+(\S.*)$/i;

function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * A user name counts too: it is often a token. The URL parser reads the forms
 * a connection accepts (backslashes, stray newlines); the pattern covers an
 * address it cannot parse, such as one with a variable for the host.
 */
function hasUserInfo(url: string): boolean {
  try {
    const { username, password } = new URL(url);
    if (username || password) return true;
  } catch {
    // Not parseable: the pattern below decides
  }
  return URL_USERINFO.test(url);
}

/**
 * What in a url or its headers can be neither moved to a secret nor written
 * as it stands. Names places and variables, never a value.
 */
function unmovable(url: string, headers: Record<string, string>): string[] {
  const out: string[] = [];
  if (hasUserInfo(url)) {
    out.push(
      "Could not move the user name or password in the address: a connection cannot use a password in the address. Add the server with Add MCP server and send it as an Authorization header",
    );
  }
  for (const [where, text] of [
    ["url", url],
    ...Object.entries(headers).map(([k, v]) => [`header ${k}`, v]),
  ]) {
    // `where` holds the header's name, which the loader fills in as well
    out.push(...withheldReferences(where, `${where} ${text}`));
    for (const variable of foreignVariablesIn(text)) {
      // A `:-default` can itself be a credential: only the name is shown
      const name = variable.split(":-")[0];
      out.push(
        `Could not move ${where}: it reads \${${name}}, which this product does not fill in. Add the server with Add MCP server and enter the value there`,
      );
    }
  }
  return out;
}

function stringRecord(v: unknown): Record<string, string> | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) {
    if (typeof val === "string") out[k] = val;
    else if (typeof val === "number" || typeof val === "boolean")
      out[k] = String(val);
  }
  return Object.keys(out).length ? out : undefined;
}

function transportOf(entry: Record<string, any>): McpTransport | undefined {
  const type = typeof entry.type === "string" ? entry.type.toLowerCase() : "";
  if (type === "sse") return "sse";
  if (["streamable-http", "streamablehttp", "http"].includes(type)) {
    return "streamable-http";
  }
  if (type === "stdio") return "stdio";
  if (type) return undefined;
  if (typeof entry.command === "string") return "stdio";
  if (typeof entry.url === "string") return "sse";
  return undefined;
}

/** Convert one Cline / Roo server entry. Never throws. */
export function convertServer(
  name: string,
  entry: unknown,
  takenSecretNames: Set<string> = new Set(),
): ConvertedServer | SkippedServer {
  if (!name.trim() || !entry || typeof entry !== "object") {
    return { name, reason: "invalid", detail: "not an object" };
  }
  const e = entry as Record<string, any>;
  if (e.disabled === true) {
    return { name, reason: "disabled" };
  }
  const transport = transportOf(e);
  if (!transport) {
    return {
      name,
      reason: "unsupported-transport",
      detail: `type ${JSON.stringify(e.type)}`,
    };
  }

  const secrets: PendingSecret[] = [];
  const moved: MovedSecret[] = [];
  const addSecret = (key: string, value: string, where: string) => {
    const secretName = secretNameFor(
      name,
      key,
      takenSecretNames,
      transport !== "stdio",
    );
    secrets.push({ name: secretName, value });
    moved.push({ where, secretName });
    return secretName;
  };

  const yaml: Record<string, unknown> = { name };

  if (transport === "stdio") {
    if (typeof e.command !== "string" || !e.command.trim()) {
      return { name, reason: "invalid", detail: "missing command" };
    }
    yaml.command = e.command;
    if (Array.isArray(e.args)) {
      const args: string[] = e.args.filter(
        (a: unknown) => typeof a === "string",
      );
      // A credential given as an argument, as the add form stores it
      const secretArgs = new Set(secretLookingArgs(args));
      if (args.length) {
        yaml.args = args.map((a, i) => {
          if (!secretArgs.has(i)) return a;
          const flag = /^--?[A-Za-z]/.test(args[i - 1] ?? "")
            ? args[i - 1]
            : `arg${i + 1}`;
          return ref(addSecret(flag, a, `argument ${i + 1}`));
        });
      }
    }
    const env = stringRecord(e.env);
    if (env) {
      yaml.env = Object.fromEntries(
        Object.entries(env).map(([k, v]) => [
          k,
          isSecretLike(k, v) ? ref(addSecret(k, v, `env ${k}`)) : v,
        ]),
      );
    }
    if (typeof e.cwd === "string" && e.cwd) yaml.cwd = e.cwd;
  } else {
    if (typeof e.url !== "string" || !e.url.trim()) {
      return { name, reason: "invalid", detail: "missing url" };
    }
    const headers = stringRecord(e.headers) ?? {};
    // Surrounding space would hide the start of the address from the passes
    const address = e.url.trim();
    const attention = unmovable(address, headers);
    if (attention.length) {
      return {
        name,
        reason: "needs-attention",
        detail: [...new Set(attention)].join("; "),
      };
    }
    // Credentials in the query string, such as ?api_key=...
    let url = address.replace(
      /([?&])([^=&#]+)=([^&#]+)/g,
      (m, sep: string, key: string, value: string) =>
        !TEMPLATE.test(value) &&
        (CREDENTIAL_PARAM.test(key) ||
          looksLikeSecretValue(key, decoded(value)))
          ? `${sep}${key}=${ref(addSecret(key, value, `url parameter ${key}`))}`
          : m,
    );
    // A token that is a part of the path, such as a webhook address
    url = url.replace(
      /^([a-z]+:\/\/[^/?#]*)([^?#]*)/i,
      (_m, origin: string, pathPart: string) =>
        origin +
        pathPart
          .split("/")
          .map((part) =>
            !TEMPLATE.test(part) && looksLikeSecretValue("url", part)
              ? ref(addSecret("url_token", part, "url path"))
              : part,
          )
          .join("/"),
    );
    yaml.url = url;
    yaml.type = transport;
    if (Object.keys(headers).length) {
      const converted: Record<string, string> = {};
      for (const [k, v] of Object.entries(headers)) {
        // Keep the scheme (Bearer, Basic) in the file; only the token is secret
        const scheme = SCHEME.exec(v);
        const token = scheme ? scheme[2] : v;
        const secret =
          isSecretLike(k, v) ||
          (!TEMPLATE.test(v) && looksLikeSecretValue(k, token));
        if (!secret) {
          converted[k] = v;
          continue;
        }
        const moveTo = ref(addSecret(k, token, `header ${k}`));
        converted[k] = scheme ? `${scheme[1]} ${moveTo}` : moveTo;
      }
      yaml.requestOptions = { headers: converted };
    }
  }

  // Cline's timeout is in seconds, ours is milliseconds
  if (typeof e.timeout === "number" && e.timeout > 0) {
    yaml.connectionTimeout = Math.round(e.timeout * 1000);
  }

  const allowed = [e.alwaysAllow, e.autoApprove]
    .filter(Array.isArray)
    .flat()
    .filter((t: unknown): t is string => typeof t === "string" && !!t);
  const allowRules = [...new Set(allowed)].map((tool) =>
    mcpRuleName(name, tool),
  );

  return { name, transport, yaml, secrets, moved, allowRules };
}

export function isSkipped(
  r: ConvertedServer | SkippedServer,
): r is SkippedServer {
  return "reason" in r;
}

/** The launch of a converted entry, as the add dialog's safety check reads it. */
export function analyzeConverted(server: ConvertedServer) {
  const y = server.yaml as {
    command?: string;
    args?: string[];
    cwd?: string;
    url?: string;
    env?: Record<string, string>;
    requestOptions?: { headers?: Record<string, string> };
  };
  const values = (record: Record<string, string> | undefined) =>
    Object.entries(record ?? {}).map(([name, value]) => ({
      name,
      value,
      secret: false,
    }));
  return analyzeLaunch(
    {
      name: server.name,
      transport:
        server.transport === "stdio"
          ? "stdio"
          : server.transport === "sse"
            ? "sse"
            : "http",
      command: y.command,
      args: y.args,
      ...(y.cwd ? { cwd: y.cwd } : {}),
      url: y.url,
      env: values(y.env),
      headers: values(y.requestOptions?.headers),
    },
    { platform: process.platform, homeDir: os.homedir() },
  );
}

/**
 * Read one source. A server the add dialog would refuse to save is refused
 * here too, for the preview and for the import alike.
 */
export function readSource(
  source: McpImportSource,
  existingNames: string[],
  readText: (p: string) => string,
): ConvertedSettings {
  let converted: ConvertedSettings;
  if (source.convert) {
    converted = source.convert(existingNames, readText);
  } else {
    let text: string;
    try {
      text = readText(source.path);
    } catch {
      return { servers: [], skipped: [], error: "Could not read the file" };
    }
    converted = convertSettings(text, existingNames);
  }
  const servers: ConvertedServer[] = [];
  const skipped = [...converted.skipped];
  for (const server of converted.servers) {
    const analysis = analyzeConverted(server);
    if (!analysis.blocked) {
      servers.push(server);
      continue;
    }
    skipped.push({
      name: server.name,
      reason: "blocked",
      detail: analysis.findings
        .filter((f) => f.level === "block")
        .map((f) => f.message.replace(/\.$/, ""))
        .join("; "),
    });
  }
  return { ...converted, servers, skipped };
}

/** Parse a settings file and convert every server, marking duplicates. */
export function convertSettings(
  text: string,
  existingNames: Iterable<string>,
): { servers: ConvertedServer[]; skipped: SkippedServer[]; error?: string } {
  let json: any;
  try {
    json = JSON.parse(text.replace(/^﻿/, ""));
  } catch (e) {
    return { servers: [], skipped: [], error: "The file is not valid JSON" };
  }
  const entries = json?.mcpServers;
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
    return { servers: [], skipped: [], error: "The file has no mcpServers" };
  }

  const seen = new Set([...existingNames].map((n) => n.trim().toLowerCase()));
  const takenSecretNames = new Set<string>();
  const servers: ConvertedServer[] = [];
  const skipped: SkippedServer[] = [];
  for (const [name, entry] of Object.entries(entries)) {
    if (seen.has(name.trim().toLowerCase())) {
      skipped.push({ name, reason: "duplicate" });
      continue;
    }
    const result = convertServer(name, entry, takenSecretNames);
    if (isSkipped(result)) {
      skipped.push(result);
    } else {
      seen.add(name.trim().toLowerCase());
      servers.push(result);
    }
  }
  return { servers, skipped };
}

// ---------------------------------------------------------------------------
// Preview (safe to send to the webview: no secret values)

export interface McpImportPreviewServer {
  name: string;
  transport?: McpTransport;
  status: "new" | SkipReason;
  detail?: string;
  /** Names of the secrets that would be created */
  secretNames: string[];
  /** Where each of them is taken from */
  moved: MovedSecret[];
  allowedToolCount: number;
  /** The command line or address as it would be saved, credentials hidden. */
  launch?: string;
  /** The add dialog's safety warnings for that launch. */
  warnings?: string[];
  /** It runs a package with no fixed version. */
  unpinned?: boolean;
  /** Stored secrets the file already refers to by name. */
  references?: string[];
  notes?: string[];
  folderFile?: string;
}

export interface McpImportPreviewSource extends Omit<
  McpImportSource,
  "convert"
> {
  servers: McpImportPreviewServer[];
  error?: string;
}

export interface McpImportPreview {
  sources: McpImportPreviewSource[];
}

export function existingMcpServerNames(config: ConfigYaml | undefined) {
  return (config?.mcpServers ?? [])
    .map((s) => (s && typeof s === "object" && "name" in s ? s.name : ""))
    .filter((n): n is string => typeof n === "string" && n !== "");
}

/** The global config.yaml, or undefined when there is none or it does not parse. */
export function readGlobalConfigYaml(): ConfigYaml | undefined {
  try {
    const file = getConfigYamlPath();
    if (!fs.existsSync(file)) return undefined;
    const parsed = YAML.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : ({} as ConfigYaml);
  } catch {
    return undefined;
  }
}

export function previewImport(
  sources: McpImportSource[],
  existingNames: string[],
  readText: (p: string) => string = (p) => fs.readFileSync(p, "utf8"),
): McpImportPreview {
  return {
    sources: sources.map((source) => {
      const { servers, skipped, error } = readSource(
        source,
        existingNames,
        readText,
      );
      const { convert: _convert, ...shown } = source;
      return {
        ...shown,
        error,
        servers: [
          ...servers.map((s): McpImportPreviewServer => {
            const analysis = analyzeConverted(s);
            return {
              name: s.name,
              transport: s.transportUnnamed ? undefined : s.transport,
              status: "new",
              secretNames: s.secrets.map((x) => x.name),
              moved: s.moved,
              allowedToolCount: s.allowRules.length,
              launch: analysis.display,
              warnings: analysis.findings
                .filter((f) => f.level === "warn")
                .map((f) => f.message),
              unpinned: analysis.findings.some(
                (f) => f.code === "unpinned-package",
              ),
              references: s.references ?? [],
              notes: s.notes ?? [],
              folderFile: s.folderFile,
            };
          }),
          ...skipped.map((s): McpImportPreviewServer => ({
            name: s.name,
            status: s.reason,
            detail: s.detail,
            secretNames: [],
            moved: [],
            allowedToolCount: 0,
          })),
        ],
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Import

/** Add servers and allow rules to a config; entries already there are kept. */
export function applyServers(
  config: ConfigYaml,
  servers: ConvertedServer[],
): ConfigYaml {
  const have = new Set(
    existingMcpServerNames(config).map((n) => n.trim().toLowerCase()),
  );
  const fresh = servers.filter((s) => !have.has(s.name.trim().toLowerCase()));
  if (fresh.length === 0) return config;

  const next: ConfigYaml = {
    ...config,
    mcpServers: [
      ...(config.mcpServers ?? []),
      ...fresh.map((s) => s.yaml as any),
    ],
  };
  const rules = fresh.flatMap((s) => s.allowRules);
  if (rules.length) {
    const current = config.toolPermissions ?? {};
    const allow = current.allow ?? [];
    const added = rules.filter((r) => !allow.includes(r));
    if (added.length) {
      next.toolPermissions = { ...current, allow: [...allow, ...added] };
    }
  }
  return next;
}

export interface McpImportRequest {
  /** Must be one of the detected settings files */
  sourcePath: string;
  /** Servers to import; the names shown in the preview */
  names: string[];
  /** Store the secret values; if false the references are written empty */
  storeSecrets: boolean;
  storage: SecretStorageKind;
}

export interface McpImportResult {
  imported: string[];
  skipped: SkippedServer[];
  secretsStored: string[];
  /** Referenced but without a value; the user has to set them */
  secretsPending: string[];
  warnings: string[];
  error?: string;
}

export interface McpImportDeps {
  ide: Pick<IDE, "readSecrets" | "writeSecrets">;
  /** ~/.continuous */
  continueDir: string;
  sources: McpImportSource[];
  readText?: (p: string) => string;
  readConfig: () => ConfigYaml | undefined;
  /** Edit config.yaml in place with comments kept; false if there is none. */
  editConfig: (cb: (c: ConfigYaml) => ConfigYaml) => boolean;
}

export async function importMcpServers(
  req: McpImportRequest,
  deps: McpImportDeps,
): Promise<McpImportResult> {
  const result: McpImportResult = {
    imported: [],
    skipped: [],
    secretsStored: [],
    secretsPending: [],
    warnings: [],
  };
  const fail = (error: string) => ({ ...result, error });

  const source = deps.sources.find((s) => s.path === req.sourcePath);
  if (!source) return fail("That is not a settings file we found");

  const config = deps.readConfig();
  if (!config) return fail("There is no config.yaml to add the servers to");

  const converted = readSource(
    source,
    existingMcpServerNames(config),
    deps.readText ?? ((p) => fs.readFileSync(p, "utf8")),
  );
  // One unreadable file of several does not stop the others
  if (converted.error && converted.servers.length === 0) {
    return fail(converted.error);
  }
  result.skipped = converted.skipped;

  const wanted = new Set(req.names);
  const servers = converted.servers.filter((s) => wanted.has(s.name));
  if (servers.length === 0) return fail("No servers to import");

  // Secrets first, so a failure to store never leaves a server pointing at
  // a value we meant to save.
  for (const { name, value } of servers.flatMap((s) => s.secrets)) {
    if (!isValidSecretName(name)) {
      result.secretsPending.push(name);
      continue;
    }
    if (!req.storeSecrets) {
      result.secretsPending.push(name);
      continue;
    }
    let existing = envFileHasValue(deps.continueDir, name);
    if (!existing) {
      try {
        existing = !!(await deps.ide.readSecrets([name]))?.[name];
      } catch {
        // treat as absent
      }
    }
    if (existing) {
      result.warnings.push(
        `${name} already has a value, so it was kept and not overwritten.`,
      );
      continue;
    }
    const stored = await storeSecret({
      ide: deps.ide,
      name,
      value,
      storage: req.storage,
      continueDir: deps.continueDir,
    });
    if (stored.stored) {
      result.secretsStored.push(name);
      if (stored.envShadowed) {
        result.warnings.push(
          `${name} is now in secure storage; ~/.continuous/.env still has an unused copy you can remove.`,
        );
      }
    } else {
      result.secretsPending.push(name);
      result.warnings.push(`${name} was not stored: ${stored.error}`);
    }
  }

  // Names the other tool read from the environment: say which have no value yet
  for (const name of new Set(servers.flatMap((s) => s.references ?? []))) {
    let has = envFileHasValue(deps.continueDir, name);
    if (!has) {
      try {
        has = !!(await deps.ide.readSecrets([name]))?.[name];
      } catch {
        // treat as absent
      }
    }
    if (!has && !result.secretsPending.includes(name)) {
      result.secretsPending.push(name);
    }
  }

  // Make pending names easy to fill in: an empty NAME= line in ~/.continuous/.env
  for (const name of result.secretsPending) {
    try {
      ensureSecretPlaceholder(deps.continueDir, name);
    } catch {
      // not fatal
    }
  }

  const edited = deps.editConfig((c) => applyServers(c, servers));
  if (!edited) return fail("There is no config.yaml to add the servers to");
  result.imported = servers.map((s) => s.name);
  return result;
}
