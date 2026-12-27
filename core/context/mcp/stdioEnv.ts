import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import dotenv from "dotenv";

import { DEFAULT_ENV_PASSTHROUGH } from "./envDefaults";

/**
 * The environment a local MCP server is started with, apart from PATH and the
 * system certificate store, which MCPConnection adds. A later source wins:
 * the few common user variables, the standard ones (envDefaults.ts, for the
 * person's own servers only), the editor variables named in `envPassthrough`,
 * the `envFile`, then `env`. A CA bundle replaces what the first two gave and
 * yields to a variable named in any of the last three. Beside a bundle the
 * inherited `SSL_CERT_DIR` goes too: OpenSSL reads the folder as well as the
 * file, so the server would trust more than the bundle.
 */

/** What a CA bundle is put in: OpenSSL and Python, requests, Node, curl. */
export const CA_BUNDLE_VARS = [
  "SSL_CERT_FILE",
  "REQUESTS_CA_BUNDLE",
  "NODE_EXTRA_CA_CERTS",
  "CURL_CA_BUNDLE",
] as const;

/** A variable of `source` by name; names ignore case on Windows. */
function lookup(
  source: NodeJS.ProcessEnv,
  name: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (platform !== "win32") return source[name];
  const wanted = name.toLowerCase();
  const key = Object.keys(source).find((k) => k.toLowerCase() === wanted);
  return key === undefined ? undefined : source[key];
}

/** Whether `target` has `name`; on Windows a name of another case counts. */
function hasNamed(
  target: Record<string, string>,
  name: string,
  platform: NodeJS.Platform,
): boolean {
  if (platform !== "win32") return target[name] !== undefined;
  const wanted = name.toLowerCase();
  return Object.keys(target).some((k) => k.toLowerCase() === wanted);
}

/**
 * Sets `name`, keeping this spelling. On Windows a name of another case is the
 * same variable, so it goes: the child never gets both.
 */
function setNamed(
  target: Record<string, string>,
  name: string,
  value: string,
  platform: NodeJS.Platform,
): void {
  if (platform === "win32") {
    const wanted = name.toLowerCase();
    for (const k of Object.keys(target)) {
      if (k !== name && k.toLowerCase() === wanted) delete target[k];
    }
  }
  target[name] = value;
}

/**
 * A path a person wrote for a server: a leading `~` is the home folder, and a
 * relative one is under the server's working directory.
 */
function serverFilePath(
  file: string,
  cwd: string | undefined,
  platform: NodeJS.Platform,
): string {
  const tilde =
    file === "~" ||
    file.startsWith("~/") ||
    (platform === "win32" && file.startsWith("~\\"));
  const expanded = tilde ? join(homedir(), file.slice(2)) : file;
  return isAbsolute(expanded)
    ? expanded
    : resolve(cwd ?? process.cwd(), expanded);
}

/** Where an `envFile` is read from: `~` is the home folder, a relative one is under the working directory. */
export function envFilePath(
  file: string,
  cwd: string | undefined,
  platform: NodeJS.Platform = process.platform,
): string {
  return serverFilePath(file, cwd, platform);
}

/**
 * The one CA bundle file of a local server, as a full path. The variables it
 * goes in each take one file, so a list of several is refused, not cut short.
 */
function caBundleFile(
  caBundlePath: string | string[] | undefined,
  cwd: string | undefined,
  platform: NodeJS.Platform,
): string | undefined {
  const listed = [caBundlePath ?? []].flat().filter((entry) => entry);
  if (listed.length > 1) {
    throw new Error(
      `A local MCP server takes one CA bundle file, and caBundlePath lists ${listed.length}. Put the certificates in one PEM file and name that file.`,
    );
  }
  return listed.length ? serverFilePath(listed[0], cwd, platform) : undefined;
}

/**
 * Changes when the file at `full` is written, replaced or removed. Time and
 * size, not the content: this is asked on every config reload.
 */
export function envFileStamp(full: string): string {
  try {
    const { mtimeMs, size } = statSync(full);
    return `${mtimeMs}:${size}`;
  } catch {
    return "missing";
  }
}

function readEnvFile(
  file: string,
  cwd: string | undefined,
  platform: NodeJS.Platform,
): Record<string, string> {
  const full = envFilePath(file, cwd, platform);
  try {
    return dotenv.parse(readFileSync(full));
  } catch (error) {
    // The path and the reason are said, the content never is
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    const reason =
      code === "EISDIR"
        ? "is a folder, not a file"
        : code === "ENOENT"
          ? "was not found"
          : "is not readable";
    throw new Error(`The environment file of this server ${reason}: ${full}`);
  }
}

/**
 * What of a server's options decides its environment. Written out rather than
 * picked from InternalStdioMcpOptions: the terminal agent compiles this file
 * and cannot resolve core's index types.
 */
export interface StdioEnvOptions {
  env?: Record<string, string>;
  envFile?: string;
  envPassthrough?: string[];
  envDefaults?: boolean;
  envDefaultNames?: string[];
  requestOptions?: { caBundlePath?: string | string[] };
  configSource?: "user" | "workspace";
  projectTrust?: "required";
}

export function stdioServerEnv(
  options: StdioEnvOptions,
  context: {
    cwd?: string;
    commonNames: readonly string[];
    source?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
  },
): Record<string, string> {
  const source = context.source ?? process.env;
  const platform = context.platform ?? process.platform;
  const out: Record<string, string> = {};
  const taken = new Set<string>();
  const copy = (name: string) => {
    const value = lookup(source, name, platform);
    // On Windows `https_proxy` and `HTTPS_PROXY` are one variable
    const key = platform === "win32" ? name.toLowerCase() : name;
    if (value === undefined || taken.has(key)) return false;
    taken.add(key);
    out[name] = value;
    return true;
  };
  context.commonNames.forEach(copy);
  // Only a server known to be the person's own: unknown is not
  if (
    options.configSource === "user" &&
    options.projectTrust !== "required" &&
    options.envDefaults !== false
  ) {
    (options.envDefaultNames ?? DEFAULT_ENV_PASSTHROUGH).forEach(copy);
  }

  /** What the person wrote for this server, which nothing below replaces. */
  const chosen: Record<string, string> = {};
  for (const name of options.envPassthrough ?? []) {
    const value = lookup(source, name, platform);
    if (value !== undefined) chosen[name] = value;
  }
  if (options.envFile) {
    Object.assign(chosen, readEnvFile(options.envFile, context.cwd, platform));
  }
  Object.assign(chosen, options.env ?? {});
  for (const [name, value] of Object.entries(chosen)) {
    setNamed(out, name, value, platform);
  }

  const bundle = caBundleFile(
    options.requestOptions?.caBundlePath,
    context.cwd,
    platform,
  );
  if (bundle) {
    // The folder of certificates is not the bundle's: only the person's own stays
    if (!hasNamed(chosen, "SSL_CERT_DIR", platform)) {
      const wanted = "ssl_cert_dir";
      for (const k of Object.keys(out)) {
        if (
          k === "SSL_CERT_DIR" ||
          (platform === "win32" && k.toLowerCase() === wanted)
        ) {
          delete out[k];
        }
      }
    }
    for (const name of CA_BUNDLE_VARS) {
      if (!hasNamed(chosen, name, platform)) {
        setNamed(out, name, bundle, platform);
      }
    }
  }
  return out;
}
