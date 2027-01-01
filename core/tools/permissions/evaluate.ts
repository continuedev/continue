import type { ToolPolicy } from "@continuedev/terminal-security";
import type { Tool } from "../..";
import { isPrivateFetchTarget } from "../../util/networkAddress";
import type { ResolvedPath } from "../../util/pathResolver";
import type { ShellKind } from "../../util/shell";
import {
  ApprovalSettings,
  approvalLoosening,
  areaLabelOf,
  isManualCall,
  levelOfCall,
} from "./approval";
import { askProtectionHit } from "./askProtections";
import type { ExemptableRule } from "./builtinExemptions";
import { protectionsWithCheckOff } from "./checkOfProtection";
import { hasUnsafeShellConstruct } from "./command";
import { hiddenCommandName } from "./commandName";
import {
  DecisionSource,
  decideToolCall,
  findRuleMatch,
  rulesForTool,
  type DecideInput,
  type ToolDecision,
} from "./decide";
import { deputyCallHit, type DeputyCallInput } from "./deputyCall";
import { envAssignmentHit } from "./envAssignments";
import { maskAssignmentValues } from "./envMask";
import type { EnvNameOptions } from "./envNames";
import {
  annotateExemptions,
  exemptionsFor,
  trustedFetchAllow,
} from "./evaluateExtras";
import { isGuardSource } from "./guardSources";
import { parsePermissions, uriToPath } from "./names";
import { outsideTargetReason } from "./outsideEdits";
import { onlyReads, planModeVerdict } from "./planMode";
import { builtinRuleOn } from "./policy";
import {
  ARGS_TOO_LARGE_AUTOMATIC_REASON,
  type ProtectedHit,
  type ProtectedKind,
  TOO_LARGE_AUTOMATIC_REASON,
  TOO_LARGE_REASON,
  TOO_LARGE_REFUSED_REASON,
} from "./protected";
import {
  notePassedSize,
  takePassedSize,
  tooNestedToRead,
} from "./candidateStore";
import { levelReadsRules } from "./removals";
import { findProtected } from "./protectedCall";
import type { ParsedRule, RuleSource, ToolPermissions } from "./rules";
import { runtimeWriteTarget } from "./runtimeWriteTarget";
import {
  POLICY_FILE_REASON,
  policyFileHit,
  profileWriteHit,
} from "./selfProtect";
import { shellHintDecision } from "./shellHints";
import {
  applySecretEgressRule,
  applyTaintedSessionRule,
  type TaintedSessionInput,
} from "./taint/taintRule";
import type { Sink } from "./taint/taintSinks";
import {
  applyWebArea,
  effectiveWebLevel,
  isWebToolName,
  type WebEvaluateInput,
} from "./webPolicy";

/**
 * Brace expansion or `$IFS`: the safety floor never sees the command that will
 * actually run, so the text is refused when that floor is on. PowerShell and
 * cmd have neither (`{ $_.a, $_.b }` is a script block there, `$IFS` an
 * ordinary variable), so they are not refused for it.
 *
 * A variable where the command name is does not refuse: it asks, at every
 * level (hiddenCommandName).
 */
export function floorMustRefuse(
  command: string | undefined,
  shell?: ShellKind,
): boolean {
  if (command === undefined) return false;
  if (shell === "powershell" || shell === "cmd") return false;
  if (unquotedBraceWithComma(command)) return true;
  return /\$\{?IFS\b/.test(command);
}

/** A level must not run a command the floor could not see through. */
function hidesTheCommand(
  command: string | undefined,
  shell?: ShellKind,
  envNames?: EnvNameOptions,
): boolean {
  if (command === undefined) return false;
  return (
    floorMustRefuse(command, shell) ||
    hasUnsafeShellConstruct(command, shell) ||
    hiddenCommandName(command, shell) !== undefined ||
    envAssignmentHit(command, shell, envNames)?.severity === "dangerous"
  );
}

function unquotedBraceWithComma(command: string): boolean {
  let quote: "'" | '"' | null = null;
  let body = "";
  let open = false;
  const flush = () => {
    open = false;
    body = "";
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      flush();
      continue;
    }
    if (c === "\\") {
      i++;
      flush();
      continue;
    }
    if (c === "{") {
      open = true;
      body = "";
      continue;
    }
    if (c === "}" && open) {
      if (body.includes(",")) return true;
      flush();
      continue;
    }
    if (open) body += c;
  }
  return false;
}

export interface ToolPolicyResult {
  policy: ToolPolicy;
  displayValue?: string;
  /** Present only when the user has rules, so existing callers see no change. */
  source?: DecisionSource;
  /** A sentence a person can read, for the prompt or the refusal. */
  reason?: string;
  /** What kind of protected call asked (source "protected-path") */
  protection?: ProtectedKind;
  /** Built-in rules the person's own exact Always rule exempted this call from (source "allow-rule") */
  exempts?: ExemptableRule[];
  /** A command the parser vouched as only reading: why it is Context use */
  readOnly?: string;
  /** The rule that decided, as written in config.yaml. */
  rule?: string;
  /** Set only in a tainted session: the sink class the call is (taint/taintSinks.ts) */
  taintSink?: Sink;
  /**
   * IDGAF ran a call the permission layer would have refused or held: what it
   * would have decided, for the audit trail and the "would have objected"
   * count. Never shown to the model.
   */
  idgafOverride?: IdgafOverride;
  /**
   * A refused call that comes back (or comes back rewritten a little): what the
   * model is told in the refusal text, from tools/permissions/repeatGuard.ts.
   */
  repeatNote?: string;
}

/** What the permission layer would have decided for a call IDGAF ran anyway. */
export interface IdgafOverride {
  /** "disabled" (refused) or "allowedWithPermission" (asked) */
  policy: Exclude<ToolPolicy, "allowedWithoutPermission">;
  source?: DecisionSource;
  reason?: string;
  protection?: ProtectedKind;
  rule?: string;
}

export interface EvaluateInput extends TaintedSessionInput, WebEvaluateInput {
  tool:
    | (Pick<
        Tool,
        | "group"
        | "originalFunctionName"
        | "uri"
        | "evaluateToolCallPolicy"
        | "readonly"
        | "mcpDefinitionChange"
        | "mcpFromWorkspace"
        | "mcpServerTrusted"
      > & { function?: Pick<Tool["function"], "parameters"> })
    | undefined;
  toolName: string;
  basePolicy: ToolPolicy;
  parsedArgs: Record<string, unknown>;
  processedArgs?: Record<string, unknown>;
  permissions: ToolPermissions | undefined;
  /**
   * The same rules by where each was written. When given, these are the rules
   * that run (`permissions` still carries the reviewer's settings) and each
   * reason names the file its rule came from.
   */
  permissionSources?: Partial<Record<RuleSource, ToolPermissions>>;
  /** The folder a command runs in; lets git be vouched read-only */
  cwd?: string;
  /** Every workspace folder as a path (the first is `cwd`); a path in any is inside */
  workspaceDirs?: readonly string[];
  /** Follows links for an MCP path argument; set only for a local workspace (realPath.ts) */
  resolvePath?: DeputyCallInput["resolvePath"];
  /** The shell that runs it (resolveShell); without one no command is vouched read-only */
  shell?: ShellKind;
  /** The level chosen for each area; absent means Cautious everywhere. */
  approval?: ApprovalSettings;
  /**
   * Domains the person trusts, read from their own config file and nothing
   * else (never a workspace file or an assistant). `ask-unknown-host` acts
   * only when this is non-empty.
   */
  trustedDomains?: readonly string[];
  /** The person's own `largeChangeLines` (default 300); `ask-large-change` asks above it */
  largeChangeLines?: number;
  /** As AskProtectionInput.sentLines */
  sentLines?: number;
  /**
   * Environment variable names the person added to or took off the lists of
   * names that change what a command does (envNames.ts), from their own
   * config file and nothing else.
   */
  envNames?: EnvNameOptions;
  /**
   * The turn is a Plan turn: a call that would run waits for the person
   * unless it only reads (planMode.ts). Every surface sets it from its mode.
   */
  planMode?: boolean;
  /**
   * The surface's word that the tool only reads, for a caller whose `tool`
   * carries no `readonly` flag (the CLI's tools). Read in Plan mode only.
   */
  readOnlyTool?: boolean;
  /** Path syntax to judge file paths by; the host's when absent. Tests set it. */
  platform?: "win32" | "posix";
  /** The home folder; the host's when absent. Tests set it. */
  home?: string;
}

/**
 * The policy for one tool call: the tool's own check first (command safety
 * floor, workspace-only reads), then the user's `toolPermissions` rules on top.
 * Without rules this returns exactly what it did before rules existed. At
 * IDGAF on the call's area the person's deny, ask and floor rules are not
 * read; every safety check that is on applies as at any other level. The
 * secret-read plus network pair asks while its check is on
 * (applySecretEgressRule). In a Plan turn a call all of that would run waits
 * unless it only reads (holdInPlanMode, the last step).
 */
export function evaluateToolPolicyWithRules(
  input: EvaluateInput,
): ToolPolicyResult {
  takePassedSize();
  const unread = tooNestedToCheck(input);
  if (unread) return refuseTooLargeAtAutomatic(input, unread);
  const result = applyWebArea(
    input,
    applyTaintedSessionRule(
      input,
      lockRuntimeWrites(
        input,
        lockPolicyFiles(
          input,
          refuseProfileWrites(
            input,
            trustedFetchAllow(input, evaluateRules(input)),
          ),
        ),
      ),
    ),
  );
  return refuseTooLargeAtAutomatic(
    input,
    holdInPlanMode(
      input,
      applyShellHints(
        input,
        annotateExemptions(input, applySecretEgressRule(input, result)),
      ),
    ),
  );
}

/**
 * At Automatic nobody is there to answer, so a command some check could not
 * read in full is refused rather than asked about: what was not read may be
 * something that check refuses.
 */
function refuseTooLargeAtAutomatic(
  input: EvaluateInput,
  result: ToolPolicyResult,
): ToolPolicyResult {
  // Read and cleared for every call, so that one never sees another's
  const passed = takePassedSize() || result.reason === TOO_LARGE_REASON;
  if (!passed || result.policy === "disabled") return result;
  if (input.toolName !== "run_terminal_command") return result;
  if (callLevel(input) !== "automatic") return result;
  const { rule: _rule, idgafOverride: _override, ...rest } = result;
  return {
    ...rest,
    policy: "disabled",
    source: "floor",
    reason: TOO_LARGE_AUTOMATIC_REASON,
  };
}

/**
 * A command the scanners cannot read in bounded time (`tooNestedToRead`) asks
 * the person. It is refused where something here would have refused: the tool
 * is off, the floor (the tool's own check reads the whole command, and
 * refuses one too long for its tokeniser), or a deny rule on commands, which
 * may be what it breaks. Automatic refuses it whatever it holds.
 */
function tooNestedToCheck(input: EvaluateInput): ToolPolicyResult | undefined {
  const command = input.parsedArgs.command;
  if (input.toolName !== "run_terminal_command" || !input.tool) return;
  if (typeof command !== "string" || !tooNestedToRead(command)) return;
  // A later check that rewrites the reason (a shell hint) must not hide that
  // the command was not read: Automatic refuses it on this flag
  notePassedSize();
  // Any deny rule on the tool may be what the command breaks
  const denies = rulesForTool(
    [
      ...personRules(input),
      ...parsePermissions({ deny: input.approval?.floor }, "floor"),
    ],
    input.toolName,
  ).some((r) => r.decision === "deny");
  const floorRefuses =
    builtinRuleOn(input.approval, "refuse-dangerous-commands") &&
    (floorMustRefuse(command, input.shell) ||
      input.tool.evaluateToolCallPolicy?.(
        input.basePolicy,
        input.parsedArgs,
        input.processedArgs,
      ) === "disabled");
  const refused =
    input.basePolicy === "disabled" ||
    floorRefuses ||
    (builtinRuleOn(input.approval, "apply-rules") && denies);
  return applyShellHints(input, {
    policy: refused ? "disabled" : "allowedWithPermission",
    source: "floor",
    reason: refused ? TOO_LARGE_REFUSED_REASON : TOO_LARGE_REASON,
  });
}

/**
 * Plan mode, after everything else: whatever would have run the call (the
 * tool's setting, a level, the person's allow rule), it waits unless it only
 * reads. It follows the `hold-plan-mode` switch at every level, IDGAF
 * included.
 */
function holdInPlanMode(
  input: EvaluateInput,
  result: ToolPolicyResult,
): ToolPolicyResult {
  if (!input.planMode || result.policy !== "allowedWithoutPermission") {
    return result;
  }
  if (!builtinRuleOn(input.approval, "hold-plan-mode")) return result;
  const call = {
    parsedArgs: input.parsedArgs,
    cwd: input.cwd,
    shell: input.shell,
  };
  if (input.readOnlyTool || onlyReads(input.toolName, input.tool, call)) {
    return result;
  }
  return planModeVerdict(result, { readOnly: false });
}

/**
 * A command written for another shell than the one that will read it.
 * Certain findings are a pre-flight reject and stand at IDGAF: the shell
 * cannot run them, and the model is told the fix instead of being asked
 * (env-windows-shells-and-wsl.md §6.2(b), §6.4). A warning asks, so the
 * person sees it, at IDGAF too.
 */
function applyShellHints(
  input: EvaluateInput,
  result: ToolPolicyResult,
): ToolPolicyResult {
  if (input.toolName !== "run_terminal_command") return result;
  if (!builtinRuleOn(input.approval, "check-shell-commands")) return result;
  const command = input.parsedArgs.command;
  if (typeof command !== "string") return result;
  const found = shellHintDecision(command, input.shell);
  if (!found) return result;
  if (found.certain) {
    if (result.policy === "disabled") return result;
    const { idgafOverride: _dropped, ...rest } = result;
    return {
      ...rest,
      policy: "disabled",
      source: "shell-hint",
      reason: found.reason,
    };
  }
  if (result.policy === "disabled") return result;
  const shown =
    result.source === "protected-path" ||
    result.source === "tainted-session" ||
    result.source === "secret-egress" ||
    result.source === "ask-rule" ||
    result.source === "manual";
  return {
    ...result,
    policy: "allowedWithPermission",
    source: shown ? result.source : "shell-hint",
    reason: result.reason ? `${result.reason} ${found.reason}` : found.reason,
  };
}

/** The level of the call's area, from its arguments; undefined without levels. */
function callLevel(input: EvaluateInput): string | undefined {
  // A Web call is read at the Web level decideWebCall uses: levels.web, else
  // the web.policy alias, else Tool use's. Other areas read their own level.
  if (isWebToolName(input.toolName) && (input.approval || input.web)) {
    return effectiveWebLevel(input.approval?.levels, input.web).level;
  }
  return levelOfCall(input.approval, input.toolName, input.tool, {
    parsedArgs: input.parsedArgs,
    cwd: input.cwd,
    shell: input.shell,
  })?.level;
}

/** Protections the call skips: those whose safety check is off. */
function protectionsToSkip(input: EvaluateInput): ProtectedKind[] {
  return protectionsWithCheckOff(input.approval);
}

/**
 * ROADMAP B31. The path guards read a path as it is written, so a terminal
 * command whose write target is built when it runs (`$d`, a wildcard, a
 * backtick, a bare name after a `cd` into the home folder) is not covered by
 * them. While `ask-runtime-writes` is on, such a command asks at any level
 * that would otherwise run it, IDGAF included. The sandbox that denies writes
 * to the policy folders (W8) is what holds for certain.
 */
export const RUNTIME_WRITE_REASON =
  "This command writes to a path built when it runs, which the path guards cannot read.";

function lockRuntimeWrites(
  input: EvaluateInput,
  result: ToolPolicyResult,
): ToolPolicyResult {
  const { tool, toolName, parsedArgs } = input;
  const command = parsedArgs.command;
  if (!tool || toolName !== "run_terminal_command") return result;
  if (
    typeof command !== "string" ||
    result.policy !== "allowedWithoutPermission"
  ) {
    return result;
  }
  // Opt-in: it asks only when the person turned it on, at any level that
  // would otherwise run the call (a level that asks has already asked)
  if (!builtinRuleOn(input.approval, "ask-runtime-writes")) return result;
  // Every folder of the workspace counts, the ones the person added too
  const why = runtimeWriteTarget(command, input.shell, input.cwd, {
    roots: input.workspaceDirs,
  });
  if (!why) return result;
  return {
    ...result,
    policy: "allowedWithPermission",
    source: "floor",
    reason: `${RUNTIME_WRITE_REASON} (${why})`,
  };
}

/**
 * The locked floor (selfProtect.ts): a call that would write or delete a
 * permission or policy file asks, and is refused at Automatic, where nobody
 * is there to say yes to a change that undoes the other protections. That
 * holds for a path the call names. No rule or level loosens it, IDGAF
 * included: only its own switch, `protect-policy-files`, turns it off. A call
 * that already asks for an ordinary reason (the person's ask rule) is named
 * the floor's too, since the editor lets its diff review stand in for an
 * ordinary ask and applies that diff by itself at the open levels.
 */
function lockPolicyFiles(
  input: EvaluateInput,
  result: ToolPolicyResult,
): ToolPolicyResult {
  const { tool, toolName } = input;
  if (!tool || result.policy === "disabled") return result;
  if (!builtinRuleOn(input.approval, "protect-policy-files")) return result;
  const resolved = input.processedArgs?.resolvedPath as
    ResolvedPath | null | undefined;
  const isMcp = !!tool.uri?.startsWith("mcp:") && !!tool.originalFunctionName;
  const hit = policyFileHit({
    toolName,
    parsedArgs: input.parsedArgs,
    resolvedPath: resolved ? uriToPath(resolved.uri) : undefined,
    mcp: isMcp ? { readonly: !!tool.readonly } : undefined,
    cwd: input.cwd,
    roots: input.workspaceDirs,
    shell: input.shell,
  });
  if (!hit) return result;
  const level = levelOfCall(input.approval, toolName, tool, {
    parsedArgs: input.parsedArgs,
    cwd: input.cwd,
    shell: input.shell,
  })?.level;
  // Nobody is there to say yes at Automatic, and that holds for a scan that
  // gave up too: what it did not read may be the write, so padding the
  // arguments must not turn the refusal into a prompt
  const refuse = level === "automatic";
  const asks = result.policy === "allowedWithPermission";
  if (!refuse && asks && isGuardSource(result.source)) return result;
  // An ask rule that matched would read as a contradiction beside the new reason
  const { rule: _rule, ...rest } = result;
  return {
    ...rest,
    policy: refuse ? "disabled" : "allowedWithPermission",
    source: "floor",
    reason: cappedReason(hit, refuse),
  };
}

function cappedReason(
  hit: NonNullable<ReturnType<typeof policyFileHit>>,
  refuse: boolean,
): string {
  if (hit.tooLarge) {
    return refuse ? TOO_LARGE_AUTOMATIC_REASON : TOO_LARGE_REASON;
  }
  if (hit.capped && refuse) return ARGS_TOO_LARGE_AUTOMATIC_REASON;
  return `${POLICY_FILE_REASON} (${hit.path})`;
}

/**
 * D-012: a write to a PowerShell profile (`Documents/WindowsPowerShell` or
 * `Documents/PowerShell`, under the home folder or a OneDrive-redirected
 * Documents, and `$PROFILE`) runs in every PowerShell session that starts
 * later. It asks at every level as part of `protect-config`; Automatic,
 * where nobody is there to say yes, refuses it. At IDGAF it asks, as at the
 * other levels. With `protect-config` off it is not refused.
 */
export const PROFILE_WRITE_REASON =
  "This writes a PowerShell profile, which runs in every PowerShell session that starts later, so Automatic refuses it. At the other levels it asks.";

function refuseProfileWrites(
  input: EvaluateInput,
  result: ToolPolicyResult,
): ToolPolicyResult {
  const { tool, toolName } = input;
  if (!tool || result.policy === "disabled") return result;
  if (protectionsToSkip(input).includes("config")) return result;
  const level = callLevel(input);
  if (level !== "automatic") return result;
  const resolved = input.processedArgs?.resolvedPath as
    ResolvedPath | null | undefined;
  const isMcp = !!tool.uri?.startsWith("mcp:") && !!tool.originalFunctionName;
  const hit = profileWriteHit({
    toolName,
    parsedArgs: input.parsedArgs,
    resolvedPath: resolved ? uriToPath(resolved.uri) : undefined,
    mcp: isMcp ? { readonly: !!tool.readonly } : undefined,
    cwd: input.cwd,
    shell: input.shell,
    home: input.home,
  });
  // A command too large to read is refused by refuseTooLargeAtAutomatic. An
  // MCP call whose arguments were not all read is refused here, at Automatic
  if (!hit || hit.tooLarge) return result;
  if (hit.capped && !isMcp) return result;
  if (hit.capped) {
    return {
      ...result,
      policy: "disabled",
      source: "floor",
      reason: ARGS_TOO_LARGE_AUTOMATIC_REASON,
    };
  }
  return {
    ...result,
    policy: "disabled",
    source: "protected-path",
    protection: "config",
    reason: `${PROFILE_WRITE_REASON} (${hit.path})`,
  };
}

interface ProtectedHitParts {
  resolved: ResolvedPath | null | undefined;
  resolvedPath: string | undefined;
  privateUrl: ProtectedHit | undefined;
  changedDefinition: ProtectedHit | undefined;
  hiddenName: ProtectedHit | undefined;
  envHit: ProtectedHit | undefined;
}

/**
 * The first protection that applies, in the order the checks run. Kept apart
 * from evaluateRules so each new protection does not push that function over
 * the complexity limit.
 */
function firstProtectedHit(
  input: EvaluateInput,
  parts: ProtectedHitParts,
): ProtectedHit | undefined {
  const { tool, toolName, parsedArgs } = input;
  const { resolved, resolvedPath } = parts;
  const skip = protectionsToSkip(input);
  // A hit worked out beforehand still belongs to one check: with that check
  // off it is dropped, like the ones findProtected skips itself
  const kept = (hit: ProtectedHit | undefined) =>
    hit && !skip.includes(hit.kind) ? hit : undefined;
  return [
    findProtected({
      toolName,
      parsedArgs,
      resolvedPath,
      skip,
      cwd: input.cwd,
      roots: input.workspaceDirs,
      shell: input.shell,
    }),
    kept(parts.privateUrl),
    kept(parts.changedDefinition),
    kept(parts.hiddenName),
    kept(parts.envHit),
    askProtectionHit({
      toolName,
      parsedArgs,
      resolvedPath,
      shell: input.shell,
      approval: input.approval,
      trustedDomains: input.trustedDomains,
      largeChangeLines: input.largeChangeLines,
      sentLines: input.sentLines,
      cwd: input.cwd,
      exempt: exemptionsFor(input),
    }),
    deputyCallHit(deputyInputOf(input, resolved, resolvedPath)),
  ].find((hit) => hit !== undefined);
}

function deputyInputOf(
  input: EvaluateInput,
  resolved: ResolvedPath | null | undefined,
  resolvedPath: string | undefined,
): DeputyCallInput {
  const { tool, toolName, parsedArgs } = input;
  return {
    toolName,
    parsedArgs,
    resolved: resolved
      ? {
          path: resolvedPath,
          withinWorkspace: resolved.isWithinWorkspace,
        }
      : undefined,
    cwd: input.cwd,
    workspaceDirs: input.workspaceDirs,
    resolvePath: input.resolvePath,
    schema: tool?.function?.parameters,
    approval: input.approval,
    flavor: input.platform,
    home: input.home,
    mcp: !!tool?.uri?.startsWith("mcp:") && !!tool?.originalFunctionName,
  };
}

/**
 * The decision's reason; for an allowed File edits call it also names a target
 * outside the workspace. That only happens when the outside-paths check is off
 * (otherwise the call asked), and the audit trail and the transcript then say
 * where the file landed.
 */
function reasonWithOutsideTarget(
  input: EvaluateInput,
  decision: { source?: DecisionSource; policy: ToolPolicy; reason?: string },
  area: string | undefined,
  resolved: ResolvedPath | null | undefined,
  resolvedPath: string | undefined,
): string | undefined {
  if (decision.policy !== "allowedWithoutPermission" || area !== "edits") {
    return decision.reason;
  }
  const note = outsideTargetNote(input, resolved, resolvedPath);
  return note ? `${decision.reason ?? ""} ${note}`.trim() : decision.reason;
}

/**
 * The absolute path a File edits call reaches outside the workspace, when it
 * is let through: said in the decision, so the audit trail and the transcript
 * name the place. The built-in rule is not consulted for the
 * judgement (it may be switched off, and the fact stays true).
 */
function outsideTargetNote(
  input: EvaluateInput,
  resolved: ResolvedPath | null | undefined,
  resolvedPath: string | undefined,
): string | undefined {
  const hit = deputyCallHit({
    ...deputyInputOf(input, resolved, resolvedPath),
    approval: undefined,
  });
  const suffix = ", outside the workspace";
  if (!hit?.path.endsWith(suffix)) return undefined;
  return outsideTargetReason(hit.path.slice(0, -suffix.length));
}

/**
 * The safety floor's effect on the tool's own verdict. With the floor off
 * (safety checks off, or the dangerous-command check off), a refusal becomes
 * an ask. With it on, a command the floor cannot see through is refused.
 */
function applySafetyFloor(
  input: EvaluateInput,
  evaluated: ToolPolicy,
  basePolicy: ToolPolicy,
  commandText: string | undefined,
): { evaluated: ToolPolicy; floorOn: boolean } {
  const floorOn = builtinRuleOn(input.approval, "refuse-dangerous-commands");
  if (
    evaluated === "disabled" &&
    basePolicy !== "disabled" &&
    commandText !== undefined &&
    !floorOn
  ) {
    return { evaluated: "allowedWithPermission", floorOn };
  }
  if (
    floorOn &&
    basePolicy !== "disabled" &&
    evaluated !== "disabled" &&
    floorMustRefuse(commandText, input.shell)
  ) {
    return { evaluated: "disabled", floorOn };
  }
  return { evaluated, floorOn };
}

/** The person's rules that run for this call, floor rules apart. */
function personRules(input: EvaluateInput): ParsedRule[] {
  return input.permissionSources
    ? Object.entries(input.permissionSources).flatMap(([origin, perms]) =>
        parsePermissions(perms, origin as RuleSource),
      )
    : parsePermissions(input.permissions);
}

function evaluateRules(input: EvaluateInput): ToolPolicyResult {
  const { tool, toolName, basePolicy, parsedArgs, processedArgs } = input;

  // A tool we do not know has nothing to check, as before.
  if (!tool) return { policy: basePolicy };

  // The command, so a refusal can show what was refused. (This used to compare
  // against "runTerminalCommand", which is never the tool's real name, so the
  // command was never shown.)
  let displayValue: string | undefined;
  if (toolName === "run_terminal_command" && parsedArgs.command) {
    // A secret in an assignment (`API_KEY=sk-... curl`) is not shown
    displayValue = maskAssignmentValues(parsedArgs.command as string);
  }

  // The tool's own check of where a file is reads the same switch as the
  // evaluator's outside-paths protection
  const outsideCheckOff = !builtinRuleOn(input.approval, "ask-outside-paths");
  let evaluated = tool.evaluateToolCallPolicy
    ? tool.evaluateToolCallPolicy(basePolicy, parsedArgs, processedArgs, {
        outsideCheckOff,
      })
    : basePolicy;
  const commandText =
    toolName === "run_terminal_command" &&
    typeof parsedArgs.command === "string"
      ? parsedArgs.command
      : undefined;
  // Kept apart from this function: the floor's branches put it over the
  // complexity limit.
  const floor = applySafetyFloor(input, evaluated, basePolicy, commandText);
  evaluated = floor.evaluated;
  const floorOn = floor.floorOn;

  const resolved = processedArgs?.resolvedPath as
    ResolvedPath | null | undefined;
  const resolvedPath = resolved ? uriToPath(resolved.uri) : undefined;

  // Credentials and files that change what runs later always ask, with or
  // without rules, so this runs for every user and not only those with rules.
  // It only ever tightens: a call that is already refused stays refused.
  // A private or local URL always asks. Permissive (Hands-off) and an allow
  // rule can loosen the tool's own "ask", so this is a protection, like a
  // protected path. It asks at IDGAF too.
  const privateUrl =
    toolName === "fetch_url_content" &&
    isPrivateFetchTarget(parsedArgs.url, processedArgs)
      ? ({
          kind: "private-url",
          path: fetchHost(parsedArgs.url),
        } satisfies ProtectedHit)
      : undefined;
  // A tool whose MCP definition changed since approval asks again, at IDGAF
  // too, while `approve-mcp-tools` is on.
  const changedDefinition = changedDefinitionHit(
    tool.mcpDefinitionChange,
    basePolicy,
  );
  const hiddenName = floorOn
    ? hiddenNameHit(commandText, input.shell)
    : undefined;
  const envHit = floorOn
    ? envAssignmentProtection(commandText, input.shell, input.envNames)
    : undefined;
  const protectedHit = firstProtectedHit(input, {
    resolved,
    resolvedPath,
    privateUrl,
    changedDefinition,
    hiddenName,
    envHit,
  });

  // The person's rules are not read with their switch off, nor in an area at
  // IDGAF, which is what that level adds to Permissive. Safety checks are not
  // rules: each follows its own switch at every level.
  // The floor: deny rules the person wrote that bind at every other level
  const rulesOn =
    builtinRuleOn(input.approval, "apply-rules") &&
    levelReadsRules(callLevel(input));
  const floorRules = rulesOn
    ? parsePermissions({ deny: input.approval?.floor }, "floor")
    : [];
  if (floorRules.length) {
    const isMcpCall =
      !!tool.uri?.startsWith("mcp:") && !!tool.originalFunctionName;
    const floorMatch = findRuleMatch({
      toolName,
      mcp: isMcpCall
        ? { serverName: tool.group, toolName: tool.originalFunctionName! }
        : undefined,
      parsedArgs,
      resolvedPath,
      base: basePolicy,
      evaluated,
      rules: floorRules,
      shell: input.shell,
    });
    if (floorMatch?.decision === "deny") {
      return {
        policy: "disabled",
        displayValue,
        source: "floor",
        rule: floorMatch.rule.raw,
        reason: `Blocked by your floor rule ${floorMatch.rule.raw}, which binds at every level below IDGAF.`,
      };
    }
  }

  const allRules = personRules(input);
  // Then only Always rules are read
  const rules = rulesOn
    ? allRules
    : allRules.filter((r) => r.decision === "allow");
  const call = { parsedArgs, cwd: input.cwd, shell: input.shell };
  const found = levelOfCall(input.approval, toolName, tool, call);
  // A hidden command is not loosened by a level here. Permissive acts only on
  // a call that would otherwise ask; nothing here reads a preset name.
  const hidden =
    floorOn && hidesTheCommand(commandText, input.shell, input.envNames);
  const loosening = hidden
    ? undefined
    : evaluated === "allowedWithPermission"
      ? approvalLoosening({
          approval: input.approval,
          tool,
          toolName,
          parsedArgs,
          processedArgs,
          cwd: input.cwd,
          shell: input.shell,
        })
      : undefined;
  const manual =
    isManualCall(input.approval, toolName, tool, call) &&
    basePolicy !== "disabled" &&
    !loosening;
  if (rules.length === 0 && !protectedHit && !loosening && !manual) {
    return {
      policy: evaluated,
      displayValue,
      ...(found?.readOnly ? { readOnly: found.readOnly } : {}),
    };
  }

  const isMcp = !!tool.uri?.startsWith("mcp:") && !!tool.originalFunctionName;

  const decideInput: DecideInput = {
    toolName,
    mcp: isMcp
      ? { serverName: tool.group, toolName: tool.originalFunctionName! }
      : undefined,
    parsedArgs,
    resolvedPath,
    base: basePolicy,
    evaluated,
    rules,
    protectedHit,
    loosening,
    manual,
    shell: input.shell,
  };
  const decision = decideToolCall(decideInput);

  const reason = reasonWithOutsideTarget(
    input,
    decision,
    found?.area,
    resolved,
    resolvedPath,
  );
  return {
    policy: decision.policy,
    displayValue,
    source: decision.source,
    ...(reason ? { reason } : {}),
    ...(decision.protection ? { protection: decision.protection } : {}),
    ...(decision.rule ? { rule: decision.rule } : {}),
    ...(found?.readOnly ? { readOnly: found.readOnly } : {}),
  };
}

/** A command whose program is a variable asks, whatever else is said about it. */
function hiddenNameHit(
  command: string | undefined,
  shell: ShellKind | undefined,
): ProtectedHit | undefined {
  const why =
    command === undefined ? undefined : hiddenCommandName(command, shell);
  return why ? { kind: "hidden-command", path: why } : undefined;
}

/** A variable set in front of the command that changes what it does: the name, never the value. */
function envAssignmentProtection(
  command: string | undefined,
  shell: ShellKind | undefined,
  names: EnvNameOptions | undefined,
): ProtectedHit | undefined {
  const hit =
    command === undefined ? undefined : envAssignmentHit(command, shell, names);
  return hit ? { kind: "env-assignment", path: hit.reason } : undefined;
}

function changedDefinitionHit(
  change: { kind: "changed" | "added" | "launch"; summary: string } | undefined,
  basePolicy: ToolPolicy,
): ProtectedHit | undefined {
  if (!change || basePolicy === "disabled") return undefined;
  return {
    kind: "mcp-definition-changed",
    path:
      change.kind === "launch"
        ? change.summary
        : `${change.kind === "added" ? "new tool" : "changed"}, ${change.summary}`,
  };
}

function fetchHost(raw: unknown): string {
  if (typeof raw !== "string") return "";
  try {
    return new URL(raw).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return raw;
  }
}
