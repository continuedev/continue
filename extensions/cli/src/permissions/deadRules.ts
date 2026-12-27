/**
 * Saved rules that can never decide a call, for `permissions list`: an unknown
 * tool name, a pattern that cannot work, or a rule an earlier one covers.
 * `permissions.yaml` is read as cn reads it (exclude, then ask, then allow,
 * first match). config.yaml and `floor:` rules are weighed by decision (deny,
 * ask, allow), whatever their order.
 */

import { parseCommand } from "core/tools/permissions/command.js";
import type { EffectiveRule } from "core/tools/permissions/effectiveRules.js";
import {
  canonicalRuleName,
  isKnownRuleName,
} from "core/tools/permissions/names.js";
import {
  globMatch,
  isDestinationPattern,
  matchTerminalCommand,
  parseRule,
} from "core/tools/permissions/rules.js";
import { resolveShell } from "core/util/shell.js";

import { ALL_BUILT_IN_TOOLS } from "../tools/allBuiltIns.js";

import { allowCoversCommand, matchesToolPattern } from "./permissionChecker.js";
import { parseToolPattern, TOOL_ARG_KEYS } from "./permissionsYamlLoader.js";

export interface DeadMark {
  kind: "never" | "maybe" | "shadowed";
  reason: string;
}

export type ListedRule = EffectiveRule & { dead?: DeadMark };

export const DEAD_WORDS: Record<DeadMark["kind"], string> = {
  never: "never matches",
  maybe: "may never match",
  shadowed: "shadowed",
};

/** config.yaml's names and the CLI's, for a rule written in the wrong file. */
const CLI_NAME_OF: Record<string, string> = {
  runTerminalCommand: "Bash",
  readFile: "Read",
  writeFile: "Write",
  listDirectory: "List",
  fetchUrl: "Fetch",
  grepSearch: "Search",
  globSearch: "Search",
};
const CORE_NAME_OF: Record<string, string> = {
  Bash: "runTerminalCommand",
  Read: "readFile",
  Write: "writeFile",
  Edit: "writeFile",
  MultiEdit: "writeFile",
  List: "listDirectory",
  Fetch: "fetchUrl",
  Search: "grepSearch",
};
/** CLI names that are all of their config.yaml name (Write is only part of writeFile). */
const WHOLE_CORE_NAME: Record<string, string> = {
  Bash: "runTerminalCommand",
  Read: "readFile",
  List: "listDirectory",
  Fetch: "fetchUrl",
};

const isCli = (r: ListedRule) => r.dialect === "cli";
const hasWildcard = (text: string) => /[*?]/.test(text);

function split(raw: string): { head: string; pattern?: string } {
  const m = /^([^(]*)(?:\((.*)\))?$/s.exec(raw.trim());
  const pattern = m?.[2]?.trim();
  return {
    head: (m?.[1] ?? raw).trim(),
    ...(pattern ? { pattern } : {}),
  };
}

/** `bash` for `Bash`: the name in this list that differs only in its case. */
function sameButCase(name: string, names: string[]): string | undefined {
  return names.find((n) => n.toLowerCase() === name.toLowerCase());
}

const never = (reason: string): DeadMark => ({ kind: "never", reason });

function cliNameProblem(head: string): DeadMark | undefined {
  if (hasWildcard(head)) return undefined;
  const known = ALL_BUILT_IN_TOOLS.map((t) => t.name);
  if (known.includes(head)) return undefined;
  const meant = CLI_NAME_OF[head] ?? sameButCase(head, known);
  if (meant) {
    return never(
      `cn calls this tool "${meant}" (names are case-sensitive), so write ${meant} in permissions.yaml.`,
    );
  }
  if (head.startsWith("mcp__")) {
    return never(
      "In permissions.yaml, cn calls an MCP tool server_tool, not mcp__server__tool. Write the name that way.",
    );
  }
  return {
    kind: "maybe",
    reason: `"${head}" is not one of cn's own tools. It matches only if an MCP server offers a tool with exactly this name.`,
  };
}

function coreNameProblem(
  head: string,
  pattern: string | undefined,
): DeadMark | undefined {
  if (head.startsWith("mcp__")) {
    return pattern === undefined
      ? undefined
      : never(
          "A pattern after an MCP tool name never matches. Write the tool name alone.",
        );
  }
  if (isKnownRuleName(canonicalRuleName(head)) || isKnownRuleName(head)) {
    return undefined;
  }
  const cliName = sameButCase(head, Object.keys(CORE_NAME_OF));
  const meant = cliName
    ? CORE_NAME_OF[cliName]
    : sameButCase(head, Object.keys(CLI_NAME_OF));
  if (meant) {
    return never(
      `config.yaml calls this tool "${meant}", so write that name instead.`,
    );
  }
  return {
    kind: "maybe",
    reason: `"${head}" is not a tool name this version knows. It matches only if a tool has exactly this name.`,
  };
}

/** An allow rule's command pattern that no command could ever satisfy. */
function allowPatternProblem(
  cli: boolean,
  pattern: string,
): DeadMark | undefined {
  // cn's own lists cover one command at a time; a rule holding more is dead
  const covers = cli
    ? allowCoversCommand(
        pattern,
        pattern,
        hasWildcard(pattern) ? "bash" : resolveShell().kind,
      )
    : (() => {
        const parsed = parseCommand(pattern);
        return (
          parsed.parts.length === 1 &&
          !parsed.hasFileRedirect &&
          !/\$\(|`|<\(|>\(/.test(pattern)
        );
      })();
  if (covers) return undefined;
  return never(
    parseCommand(pattern).parts.length > 1
      ? "It holds more than one command, and each command is matched on its own. Write one rule for each command."
      : "It holds a redirect, substitution or unusual quoting, which an allow rule never covers. Write the plain command.",
  );
}

function patternProblem(rule: ListedRule): DeadMark | undefined {
  const { head, pattern } = split(rule.raw);
  if (pattern === undefined) return undefined;
  const cli = isCli(rule);
  const allow = rule.decision === "allow";
  const terminal = cli
    ? head === "Bash"
    : canonicalRuleName(head) === "runTerminalCommand";
  if (cli && !terminal && !hasWildcard(head) && !(head in TOOL_ARG_KEYS)) {
    return never(
      `cn does not read brackets after ${head}. Write ${head} alone.`,
    );
  }
  if (!terminal) return undefined;
  if (isDestinationPattern(pattern) || /^effect:/i.test(pattern)) {
    if (allow) {
      return never(
        "An allow rule written this way never allows anything: host:, net: and effect: work only in deny and ask rules of config.yaml and floor:.",
      );
    }
    return cli
      ? never(
          "cn reads this as the text of a command: host:, net: and effect: work only in config.yaml and floor:.",
        )
      : undefined;
  }
  return allow ? allowPatternProblem(cli, pattern) : undefined;
}

/** What is wrong with a rule taken alone. */
function ownProblem(rule: ListedRule): DeadMark | undefined {
  if (isCli(rule)) {
    try {
      parseToolPattern(rule.raw, "allow");
    } catch {
      return never(
        "cn cannot read this entry, so it is skipped. Write it as Tool or Tool(pattern), with no ) inside the brackets.",
      );
    }
  } else if (!parseRule(rule.raw, rule.decision)) {
    return never(
      "It cannot be read. Write it as toolName(pattern) or toolName.",
    );
  }
  const { head, pattern } = split(rule.raw);
  const name = isCli(rule)
    ? cliNameProblem(head)
    : coreNameProblem(head, pattern);
  return name ?? patternProblem(rule);
}

const RANK: Record<ListedRule["decision"], number> = {
  deny: 0,
  ask: 1,
  allow: 2,
};
/** The place in the reading order, from the report's `source:decision:index` */
const order = (r: ListedRule) => Number(r.id.slice(r.id.lastIndexOf(":") + 1));

/** Whether `a` is weighed before `b` and takes the call from it. */
function beats(a: ListedRule, b: ListedRule): boolean {
  if (isCli(a) && isCli(b)) return order(a) < order(b);
  // An exclude in permissions.yaml always stands
  if (isCli(a)) return a.decision === "deny" && b.decision !== "deny";
  // A cn ask does not stop a config.yaml allow; a config.yaml ask beats both
  if (RANK[a.decision] < RANK[b.decision]) return true;
  return (
    !isCli(b) &&
    a.decision === b.decision &&
    a.raw === b.raw &&
    order(a) < order(b)
  );
}

function sameTool(a: ListedRule, b: ListedRule): boolean {
  const [ah, bh] = [split(a.raw).head, split(b.raw).head];
  if (isCli(a)) {
    if (hasWildcard(ah)) return ah === "*" || matchesToolPattern(bh, ah);
    return isCli(b) ? ah === bh : WHOLE_CORE_NAME[ah] === canonicalRuleName(bh);
  }
  const core = canonicalRuleName(ah);
  return isCli(b)
    ? core === CORE_NAME_OF[bh] || ah === bh
    : core === canonicalRuleName(bh);
}

/** Whether `a` matches every call `b` matches. Unsure counts as no. */
function covers(a: ListedRule, b: ListedRule): boolean {
  if (!sameTool(a, b)) return false;
  const [ap, bp] = [split(a.raw).pattern, split(b.raw).pattern];
  if (ap === undefined || ap === bp) return true;
  if (bp === undefined) return false;
  const head = split(b.raw).head;
  const terminal = head === "Bash" || head === "runTerminalCommand";
  const anyRun = () =>
    matchesToolPattern("Bash", `Bash(${ap})`, { command: bp });
  // Two wildcards: only `*` against the text of the other is certain
  if (hasWildcard(bp)) {
    return terminal ? !ap.includes("?") && anyRun() : ap === "**";
  }
  if (isCli(a)) return anyRun();
  if (!terminal) return globMatch(ap, bp);
  const parsed = parseRule(`runTerminalCommand(${ap})`, a.decision);
  return (
    a.decision !== "allow" && !!parsed && !!matchTerminalCommand([parsed], bp)
  );
}

function shadowedBy(
  rule: ListedRule,
  rules: ListedRule[],
): DeadMark | undefined {
  const other = rules.find(
    (a) =>
      a !== rule &&
      a.state === "effective" &&
      a.dead?.kind !== "never" &&
      beats(a, rule) &&
      covers(a, rule),
  );
  if (!other) return undefined;
  const word =
    isCli(other) && other.decision === "deny" ? "exclude" : other.decision;
  return {
    kind: "shadowed",
    reason:
      other.raw === rule.raw && other.decision === rule.decision
        ? "the same rule is listed before it. Remove one of them."
        : `the ${word} rule ${other.raw} decides every call this one would match. Remove this rule, or narrow that one.`,
  };
}

/**
 * Mark the dead rules of a report, in place (its areas hold the same objects).
 * The warnings core wrote are replaced: they read every name as config.yaml's.
 */
export function markDeadRules(rules: ListedRule[]): void {
  for (const rule of rules) {
    const own = ownProblem(rule);
    // cn reads `*`, `name_*` and `Bash()`, which core's reader does not
    if (isCli(rule) && rule.ignoredCause === "unreadable" && !own) {
      rule.state = "effective";
      delete rule.ignoredCause;
      delete rule.ignoredReason;
    }
    rule.warnings = /\(\s*\)$/.test(rule.raw)
      ? [
          `Empty brackets are read as no pattern, so this matches every ${split(rule.raw).head} call.`,
        ]
      : [];
    if (own) rule.dead = own;
  }
  for (const rule of rules) {
    if (rule.dead?.kind === "never" || rule.state !== "effective") continue;
    const shadow = shadowedBy(rule, rules);
    if (shadow) rule.dead = shadow;
  }
}
