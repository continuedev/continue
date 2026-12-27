import fs from "node:fs";
import path from "node:path";

import { readOwnEnvNames } from "core/config/mcpWizard/envPassthrough.js";
import { DEFAULT_ENV_PASSTHROUGH } from "core/context/mcp/envDefaults.js";
import { stdioServerEnv } from "core/context/mcp/stdioEnv.js";
import { StdioMcpServer } from "node_modules/@continuedev/config-yaml/dist/schemas/mcp/index.js";
import * as YAML from "yaml";

import { mcpStdioEnv } from "../childEnv.js";
import { env as cliEnv } from "../env.js";

/*
  The environment of a local MCP server in `cn`. `cn` hands its own
  environment on (childEnv.ts), where the editor builds one from nothing, so
  the two settings about the standard proxy, certificate, locale and cache
  variables (core/context/mcp/envDefaults.ts) work here by taking names out:
  `envDefaults: false` takes all of them from that server, and the person's
  `mcpEnvPassthrough` takes the ones it does not list from every server. What
  a server names itself (`envPassthrough`, `envFile`, `env`) is added after,
  by the editor's own code.
*/

const ownConfigFile = () => path.join(cliEnv.continueHome, "config.yaml");

/**
 * The person's own list. Read from their own config.yaml only, as the editor
 * does: a list in a file passed with `--config` can be a folder's.
 */
export function ownStandardNames(): string[] | undefined {
  return readOwnEnvNames(ownConfigFile());
}

/** Whether the person's own config.yaml writes this server: same name and command. */
function isOwnServer(server: StdioMcpServer): boolean {
  try {
    const config = YAML.parse(fs.readFileSync(ownConfigFile(), "utf8"));
    return !!config?.mcpServers?.some(
      (s: { name?: unknown; command?: unknown } | null) =>
        s?.name === server.name && s?.command === server.command,
    );
  } catch {
    return false;
  }
}

/** The standard names this server does not get from `cn`'s environment. */
function namesKeptBack(
  server: StdioMcpServer,
  own: string[] | undefined,
  key: (name: string) => string,
): string[] {
  // Beside the server's own CA bundle, `cn`'s folder of certificates is not
  // handed on, as in the editor; the server gets it back by naming it
  const besideBundle = [server.requestOptions?.caBundlePath ?? []]
    .flat()
    .some((entry) => entry)
    ? ["SSL_CERT_DIR"]
    : [];
  if (server.envDefaults === false) {
    return [...DEFAULT_ENV_PASSTHROUGH, ...(own ?? [])];
  }
  if (!own) return besideBundle;
  // The built-in list has both spellings of the proxy names
  const listed = new Set(own.map(key));
  return [
    ...DEFAULT_ENV_PASSTHROUGH.filter((name) => !listed.has(key(name))),
    ...besideBundle,
  ];
}

export function mcpServerEnvironment(
  server: StdioMcpServer,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const own = ownStandardNames();
  // On Windows names ignore case
  const key = (name: string) =>
    platform === "win32" ? name.toLowerCase() : name;
  const keptBack = new Set(namesKeptBack(server, own, key).map(key));
  const inherited = Object.fromEntries(
    Object.entries(mcpStdioEnv(undefined)).filter(
      ([name]) => !keptBack.has(key(name)),
    ),
  );
  // For a server of the person's own, a name they listed is copied even where
  // `cn` withholds it from a command (a proxy address with a password)
  return {
    ...inherited,
    ...stdioServerEnv(
      {
        ...server,
        ...(own && isOwnServer(server)
          ? { configSource: "user" as const, envDefaultNames: own }
          : {}),
      },
      { cwd: server.cwd, commonNames: [], platform },
    ),
  };
}
