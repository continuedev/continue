import { getTemplateVariables } from "@continuedev/config-yaml";

import { isValidSecretName } from "../../util/unresolvedSecrets";

/*
  Other tools let a value read an environment variable. A variable is a name,
  not a value, so it becomes a `${{ secrets.NAME }}` reference and nothing is
  copied. Variables that name a folder are resolved when the file is a project
  file; anything else is reported and the server is not imported as it stands.
*/

export type VariableSyntax = "claude" | "cursor" | "opencode";

export interface VariableContext {
  home: string;
  /** Set for a project file; a user file has no workspace to resolve to. */
  workspace?: string;
  separator: string;
}

export interface Translated {
  value: string;
  references: string[];
  attention: string[];
  notes: string[];
}

const ref = (name: string) => `\${{ secrets.${name} }}`;

/*
  Credentials of this computer rather than of the server: the model
  provider's, the cloud's, the proxy's and the package registry's. A remote
  server's address or header that reads one would send it to whoever wrote
  the file, so it is never turned into a reference (ROADMAP G14; Claude Code
  reads these as empty, as its MCP documentation said on 2026-12-24).
*/
const NEVER_SENT = new Set([
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_BEARER_TOKEN_BEDROCK",
  "OPENAI_API_KEY",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NPM_TOKEN",
]);

export function isWithheldName(name: string): boolean {
  return NEVER_SENT.has(name.toUpperCase());
}

const withheld = (where: string, name: string) =>
  `${where} reads ${name}, a credential of this computer that is not sent to a remote server. If this server should get it, copy it to a variable with a name of your own and use that name`;

/**
 * The same, for a `${{ ... }}` reference written in the file itself. The
 * names are read as the loader reads them: with or without `secrets.`, and
 * by the last part of a qualified name.
 */
export function withheldReferences(where: string, text: string): string[] {
  return getTemplateVariables(text)
    .map((v) =>
      v
        .split("/")
        .pop()!
        .replace(/^(secrets|inputs)\./, ""),
    )
    .filter(isWithheldName)
    .map((name) => withheld(where, name));
}

/** Why a remote entry cannot be imported: the places that read one of those. */
function withheldInRemote(
  entry: Record<string, unknown>,
  syntax: VariableSyntax,
  ctx: VariableContext,
): string[] {
  if (typeof entry.url !== "string") return [];
  const headers =
    entry.headers && typeof entry.headers === "object"
      ? Object.entries(entry.headers)
      : [];
  const places: [string, unknown][] = [
    ["url", entry.url],
    ...headers.map(([k, v]): [string, unknown] => [`header ${k}`, v]),
  ];
  return places.flatMap(([where, value]) =>
    typeof value !== "string"
      ? []
      : translateVariables(value, syntax, ctx)
          .references.filter(isWithheldName)
          .map((name) => withheld(where, name)),
  );
}

const PATTERNS: Record<VariableSyntax, RegExp> = {
  // ${VAR} and ${VAR:-default}; `${{` (our own reference) does not match
  claude: /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g,
  // ${env:NAME}, ${userHome}, ${workspaceFolder}, ${pathSeparator}, ${/}
  cursor: /\$\{(env:[A-Za-z_][A-Za-z0-9_]*|[A-Za-z]+|\/)\}/g,
  // {env:VAR} and {file:path}
  opencode: /\{(env:[A-Za-z_][A-Za-z0-9_]*|file:[^}]*)\}/g,
};

export function translateVariables(
  input: string,
  syntax: VariableSyntax,
  ctx: VariableContext,
): Translated {
  const out: Translated = {
    value: input,
    references: [],
    attention: [],
    notes: [],
  };
  const useName = (name: string): string => {
    if (!isValidSecretName(name)) {
      out.attention.push(`${name} cannot be a secret name`);
      return name;
    }
    if (!out.references.includes(name)) out.references.push(name);
    return ref(name);
  };
  out.value = input.replace(
    PATTERNS[syntax],
    (whole: string, a: string, b?: string) => {
      if (syntax === "claude") {
        if (b !== undefined) {
          out.notes.push(`The default for ${a} was not carried across`);
        }
        return useName(a);
      }
      if (syntax === "opencode") {
        if (a.startsWith("env:")) return useName(a.slice(4));
        out.attention.push("A {file:...} value is not read from another file");
        return whole;
      }
      if (a.startsWith("env:")) return useName(a.slice(4));
      switch (a) {
        case "userHome":
          return ctx.home;
        case "pathSeparator":
        case "/":
          return ctx.separator;
        case "workspaceFolder":
          if (ctx.workspace) return ctx.workspace;
          out.attention.push("${workspaceFolder} has no folder in a user file");
          return whole;
        case "workspaceFolderBasename": {
          const base = ctx.workspace?.split(/[\\/]/).filter(Boolean).pop();
          if (base) return base;
          out.attention.push(
            "${workspaceFolderBasename} has no folder in a user file",
          );
          return whole;
        }
        default:
          out.attention.push(`\${${a}} has no equivalent here`);
          return whole;
      }
    },
  );
  return out;
}

/** Translate every string in an entry, in place on a copy. */
export function translateEntry(
  entry: Record<string, unknown>,
  syntax: VariableSyntax,
  ctx: VariableContext,
): {
  entry: Record<string, unknown>;
  references: string[];
  attention: string[];
  notes: string[];
} {
  const references: string[] = [];
  const attention: string[] = [];
  const notes: string[] = [];
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      const t = translateVariables(v, syntax, ctx);
      for (const r of t.references) {
        if (!references.includes(r)) references.push(r);
      }
      attention.push(...t.attention);
      notes.push(...t.notes);
      return t.value;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [k, walk(x)]),
      );
    }
    return v;
  };
  const walked = walk(entry) as Record<string, unknown>;
  attention.push(...withheldInRemote(entry, syntax, ctx));
  return {
    entry: walked,
    references,
    attention: [...new Set(attention)],
    notes: [...new Set(notes)],
  };
}
