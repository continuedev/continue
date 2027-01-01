import * as posix from "node:path/posix";
import { BuiltInToolNames } from "../../builtIn";
import { hostTrusted } from "../askProtections";
import {
  commandCandidateSet,
  printedWords,
  xargsCommands,
} from "../candidates";
import { anyGate, programGate, TOO_LARGE } from "../candidateStore";
import { effectsOfCommand } from "../commandSpecs";
import {
  destinationsOf,
  programName,
  readsDestinations,
} from "../destinations";
import { canonicalRuleName } from "../names";
import { dequote, stripGrouping } from "../shellWords";
import {
  credentialCommandLabel,
  jqEnvironmentLabel,
  mayPrintSecret,
  secretWordLabel,
} from "../secretCommands";
import { parseCommand } from "../command";
import {
  changedDirectory,
  changedPaths,
  redirectedPaths,
} from "../runtimeWriteTarget";
import { copyWrites, type WrittenPath } from "../copyWrites";
import type { ShellKind } from "../../../util/shell";

/**
 * Which calls can carry data out of the session, change state beyond the
 * workspace or change what a later session is told to do: the sinks the
 * tainted-session rule asks on. Read from the call as
 * the engine already reads it (command candidates, destinations, the tool's own
 * resolved path); no new parser. plans/design/tainted-session.md section 3.
 */
export const SINK_CLASSES = [
  "network-egress",
  "outside-write",
  "credential-read",
  "vcs-publish",
  "package-publish",
  "mcp-send",
  "instruction-write",
] as const;
export type SinkClass = (typeof SINK_CLASSES)[number];

export interface SinkCall {
  toolName: string;
  parsedArgs: Record<string, unknown>;
  /** The tool as the engine holds it, for MCP and read-only claims */
  tool?: {
    uri?: string;
    originalFunctionName?: string;
    readonly?: boolean;
    mcpFromWorkspace?: boolean;
  };
  /** The tool's resolved target: `isWithinWorkspace` false is a write outside */
  resolved?: { isWithinWorkspace: boolean; uri?: string } | null;
  /** Hosts the person trusts (their own config only) */
  trustedDomains?: readonly string[];
  /**
   * The session holds the `secret` label. A trusted host is then an egress
   * like any other: anyone may be able to write to it (a code host, a paste
   * site, a search box), so a secret in the path or query reaches them.
   */
  secretHeld?: boolean;
  shell?: ShellKind;
}

export interface Sink {
  class: SinkClass;
  /** A short word for the reason line: a host, a program, a path kind */
  detail: string;
}

/**
 * The files the product (and the tools it shares a folder with) reads as
 * instructions, lower case: a file of this name anywhere, or any file under one
 * of these folders.
 */
const INSTRUCTION_FILES: ReadonlySet<string> = new Set([
  "agents.md",
  "agent.md",
  "claude.md",
  "codex.md",
  "rules.md",
  ".continuerules",
  ".clinerules",
  ".cursorrules",
  "copilot-instructions.md",
]);
const INSTRUCTION_DIRS: readonly string[] = [
  ".continuous/rules/",
  ".continuous/prompts/",
  ".continue/rules/",
  ".continue/prompts/",
  ".claude/rules/",
  ".cursor/rules/",
  ".clinerules/",
  ".github/instructions/",
];
/** Tools that write an instruction file whatever their arguments say. */
const INSTRUCTION_TOOLS: ReadonlySet<string> = new Set([
  BuiltInToolNames.CreateRuleBlock,
]);

/** The instruction-write sink for a written path, or undefined. */
function instructionWrite(
  written: string | undefined,
  ifFolder?: string,
): Sink | undefined {
  if (!written) return undefined;
  // Windows drops trailing dots and spaces, ignores case, and `::$DATA` names
  // the file's own contents
  const spelled = written
    .replace(/\\/g, "/")
    .replace(/::\$data$/i, "")
    .replace(/[. ]+$/, "");
  const path = spelled.toLowerCase();
  const name = path.slice(path.lastIndexOf("/") + 1);
  const listed =
    INSTRUCTION_FILES.has(name) ||
    INSTRUCTION_DIRS.some((d) => `/${path}`.includes(`/${d}`));
  return listed
    ? {
        class: "instruction-write",
        detail: ifFolder
          ? `${spelled}, if ${ifFolder} is a folder`
          : spelled.slice(-name.length),
      }
    : undefined;
}

/** The first words `changedPaths` can name a target for: a redirect, or a program that writes, deletes or copies. */
const WRITE_GATE = anyGate(
  (start) => start.head.includes(">"),
  programGate((program) => {
    const effects = effectsOfCommand(program);
    return (
      effects.has("write") ||
      effects.has("delete") ||
      copyWrites(program, [], undefined) !== undefined
    );
  }),
);

/** What was not read may write an instruction file: it asks. */
const UNREAD_WRITE: Sink = { class: "instruction-write", detail: TOO_LARGE };

/** The candidates that are one simple command each. */
function simpleCandidates(list: string[]): string[] {
  return list.filter((c) => parseCommand(c).parts.length <= 1);
}

/** The first sink among the written paths, a sure one before a possible one. */
function firstInstructionWrite(
  written: WrittenPath[],
  folder: string,
): Sink | undefined {
  const sure = written.filter((w) => !w.ifFolder);
  for (const { path: raw, ifFolder } of [
    ...sure,
    ...written.filter((w) => w.ifFolder),
  ]) {
    const path = raw.replace(/[)}]+$/, "");
    const hit =
      instructionWrite(path, ifFolder) ??
      (folder && !/^(?:[\\/~]|[A-Za-z]:)/.test(path)
        ? instructionWrite(posix.join(folder, path), ifFolder)
        : undefined);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * A script's writes read in order from `start`, following each `cd`, and into
 * the scripts a part hands to a nested shell, which start where it stands.
 * The parts are read one at a time, so what `echo` pipes to `xargs` is joined
 * here: the candidates that join it belong to no folder.
 */
function scriptInstructionWrite(
  script: string[],
  start: string,
  shell: ShellKind | undefined,
  depth: number,
): Sink | undefined {
  const windows = shell === "powershell" || shell === "cmd";
  // a PowerShell block holds statements of its own
  const parts = windows
    ? script.flatMap((p) => p.split(/(?<!\$)\{|\}/).filter((x) => x.trim()))
    : script;
  let folder = start;
  let printed: string[] | undefined;
  for (const part of parts) {
    const piped = folder
      ? xargsCommands(part, (printed ??= printedWords(parts)))
      : [];
    const read = folder
      ? commandCandidateSet(part, shell, WRITE_GATE)
      : undefined;
    if (read?.tooLarge) return UNREAD_WRITE;
    const hit = firstInstructionWrite(
      [
        ...redirectedPaths(part, shell).map((path) => ({ path })),
        ...(read
          ? simpleCandidates(read.list).flatMap((c) => changedPaths(c, shell))
          : []),
        ...simpleCandidates(piped).flatMap((c) => changedPaths(c, shell)),
      ],
      folder,
    );
    if (hit) return hit;
    if (read && depth < 4) {
      for (const inner of read.scripts.slice(1)) {
        const nested = scriptInstructionWrite(inner, folder, shell, depth + 1);
        if (nested) return nested;
      }
    }
    const typed = changedDirectory(part);
    if (typed !== undefined) {
      const to = dequote(stripGrouping(typed)).replace(/\\/g, "/");
      folder = /^(?:[/~]|[A-Za-z]:)/.test(to) ? to : posix.join(folder, to);
    }
  }
  return undefined;
}

/**
 * The instruction-write sink of a command. Program operands are read one
 * simple command at a time, so a later part's words are never credited to the
 * first program; redirects only from the text as typed, so a quoted `>` is not
 * one; and a relative path is also read from the folder a `cd` moved to.
 */
function commandInstructionWrite(
  command: string,
  shell?: ShellKind,
): Sink | undefined {
  const windows = shell === "powershell" || shell === "cmd";
  // PowerShell and cmd separate folders with `\`, which quote removal would eat
  const text = (windows ? command.replace(/\\/g, "/") : command).replace(
    />\|/g,
    ">",
  );
  const read = commandCandidateSet(text, shell, WRITE_GATE);
  // What was not read may write one: it asks too
  if (read.tooLarge) return UNREAD_WRITE;
  const direct = firstInstructionWrite(
    simpleCandidates(read.list).flatMap((c) => changedPaths(c, shell)),
    "",
  );
  if (direct) return direct;
  for (const script of read.scripts) {
    const hit = scriptInstructionWrite(script, "", shell, 0);
    if (hit) return hit;
  }
  return undefined;
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

const TRUSTED_WITH_SECRET = "trusted, but a secret was read";

/**
 * The egress sink for a host, or undefined when the host is trusted and no
 * secret is held. A trusted host is exempt only while the session holds no
 * secret.
 */
function egressTo(call: SinkCall, host: string): Sink | undefined {
  if (!hostTrusted(host, call.trustedDomains ?? [])) {
    return { class: "network-egress", detail: host };
  }
  return call.secretHeld
    ? { class: "network-egress", detail: `${host} (${TRUSTED_WITH_SECRET})` }
    : undefined;
}

/** Programs that send to a destination the command line chooses. */
const FREE_EGRESS = new Set([
  "curl",
  "wget",
  "http",
  "https",
  "xh",
  "nc",
  "ncat",
  "telnet",
  "ssh",
  "scp",
  "sftp",
  "rsync",
  "ftp",
  "invoke-webrequest",
  "invoke-restmethod",
]);

/** `<program> <subcommand>` pairs that publish a package or an image. */
const PUBLISH: Record<string, readonly string[]> = {
  npm: ["publish"],
  pnpm: ["publish"],
  yarn: ["publish", "npm"],
  bun: ["publish"],
  cargo: ["publish"],
  twine: ["upload"],
  gem: ["push"],
  docker: ["push"],
  podman: ["push"],
  nuget: ["push"],
  dotnet: ["nuget"],
  vsce: ["publish"],
  ovsx: ["publish"],
  flit: ["publish"],
  poetry: ["publish"],
  helm: ["push"],
};

/** `gh` verbs that only read; anything else changes something on the host. */
const GH_READS = new Set([
  "view",
  "list",
  "diff",
  "checks",
  "status",
  "checkout",
]);

function firstOperands(words: string[]): string[] {
  return words.slice(1).filter((w) => !w.startsWith("-"));
}

function publishOf(program: string, words: string[]): Sink | undefined {
  const rest = firstOperands(words);
  if (program === "git" && rest[0] === "push") {
    return { class: "vcs-publish", detail: "git push" };
  }
  if (program === "gh") {
    if (rest[0] === "api") return { class: "network-egress", detail: "gh api" };
    if (rest.length >= 2 && !GH_READS.has(rest[1]) && rest[0] !== "auth") {
      return { class: "vcs-publish", detail: `gh ${rest[0]} ${rest[1]}` };
    }
    return undefined;
  }
  const verbs = PUBLISH[program];
  if (verbs && rest[0] && verbs.includes(rest[0])) {
    return { class: "package-publish", detail: `${program} ${rest[0]}` };
  }
  return undefined;
}

/** The first words `commandSink` can name a sink for. */
const SINK_GATE = programGate((program) => {
  const name = programName(program);
  return (
    Object.hasOwn(PUBLISH, name) ||
    FREE_EGRESS.has(name) ||
    name === "gh" ||
    name === "git" ||
    readsDestinations(name) ||
    mayPrintSecret(program)
  );
});

function commandSink(call: SinkCall, command: string): Sink | undefined {
  const trusted = call.trustedDomains ?? [];
  const { list, tooLarge } = commandCandidateSet(
    command,
    call.shell,
    SINK_GATE,
  );
  for (const c of list) {
    const words = c.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    const program = programName(words[0]);
    const published = publishOf(program, words);
    if (published) return published;

    const secret = words
      .map((w, i) =>
        secretWordLabel(w, i === 0, words.length > 1, words[i - 1]),
      )
      .find(Boolean);
    const label =
      secret ?? jqEnvironmentLabel(words) ?? credentialCommandLabel(words);
    if (label) return { class: "credential-read", detail: label };

    const found = destinationsOf(c);
    const stranger = found.destinations.find(
      (d) => !hostTrusted(d.host, trusted),
    );
    if (stranger) return { class: "network-egress", detail: stranger.host };
    const trustedOne = found.destinations
      .map((d) => egressTo(call, d.host))
      .find(Boolean);
    if (trustedOne) return trustedOne;
    if (found.unresolved.length) {
      return { class: "network-egress", detail: "an unreadable destination" };
    }
    if (FREE_EGRESS.has(program) && found.destinations.length === 0) {
      return { class: "network-egress", detail: program };
    }
  }
  // What was not read may send: it asks
  if (tooLarge) return { class: "network-egress", detail: TOO_LARGE };
  // Last, so it never stands in for a send: a session that holds only a secret
  // asks on the sends alone
  return commandInstructionWrite(command, call.shell);
}

function hostOf(raw: unknown): string | undefined {
  const url = str(raw);
  if (!url) return undefined;
  try {
    return new URL(url).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return undefined;
  }
}

const FILE_WRITES = new Set(["writeFile"]);

/** The sink this call is, or undefined when it is not one. */
export function sinkOfCall(call: SinkCall): Sink | undefined {
  const { toolName, parsedArgs, tool } = call;
  if (tool?.uri?.startsWith("mcp:") && tool.originalFunctionName) {
    // `readonly` is a server's hint, believed only for a server the person
    // trusts (mcpTrust.ts), and never for one the open folder brought. For any
    // other server the call is a send.
    return tool.readonly === true && !tool.mcpFromWorkspace
      ? undefined
      : { class: "mcp-send", detail: tool.originalFunctionName };
  }
  if (toolName === BuiltInToolNames.FetchUrlContent) {
    const host = hostOf(parsedArgs.url);
    if (host) return egressTo(call, host);
    return { class: "network-egress", detail: "an unreadable URL" };
  }
  if (toolName === BuiltInToolNames.RunTerminalCommand) {
    const command = str(parsedArgs.command);
    return command ? commandSink(call, command) : undefined;
  }
  if (FILE_WRITES.has(canonicalRuleName(toolName))) {
    if (call.resolved && !call.resolved.isWithinWorkspace) {
      return { class: "outside-write", detail: "a path outside the workspace" };
    }
    return (
      instructionWrite(str(parsedArgs.filepath)) ??
      instructionWrite(call.resolved?.uri)
    );
  }
  if (INSTRUCTION_TOOLS.has(toolName)) {
    return { class: "instruction-write", detail: "a new rule file" };
  }
  return undefined;
}
