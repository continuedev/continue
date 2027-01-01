/**
 * Which protections a level or a preset removes (ROADMAP B88), as data. The
 * Permissions page, the IDE's approval prompt, the CLI's `permissions list`
 * and its prompt all read this, and the evaluator asks it whether a level
 * reads the person's rules (`levelReadsRules`), so the words and the
 * behaviour cannot drift apart. IDGAF is a row here, not a special case.
 *
 * A level removes only what `LEVEL_REMOVES` says. The built-in safety checks
 * are switches: a level never turns one off, a preset can (safetyDegrees.ts).
 */
import {
  BUILTIN_AREAS,
  BUILTIN_RULES,
  builtinIsOn,
  POLICY_AREA_LABELS,
  POLICY_PRESETS,
  policyLevelLabel,
  PRESET_FREE_RULES,
  type BuiltinRuleId,
  type PolicyArea,
  type PolicyLevel,
  type PolicyLevels,
  type PolicyPresetName,
} from "./policy";
import { builtinForPreset } from "./safetyDegrees";
import { levelsInForce, type WebLevelOptions } from "./webLevel";

export type RemovedProtectionId = "your-answer" | "asking" | "your-rules";

/** The order they are listed in, and the sentence for each. */
export const REMOVED_PROTECTION_TEXT: Record<RemovedProtectionId, string> = {
  "your-answer":
    "a reviewer model answers instead of you for calls that no rule decides",
  asking: "calls that no rule or safety check stops run without asking you",
  "your-rules": "your Never, Ask and floor rules are not read",
};

/** What each level removes compared with asking you about every call. */
export const LEVEL_REMOVES: Record<
  PolicyLevel,
  readonly RemovedProtectionId[]
> = {
  manual: [],
  cautious: [],
  automatic: ["your-answer"],
  permissive: ["asking"],
  idgaf: ["asking", "your-rules"],
  // A Questions level only: it changes who answers a question, not a call
  delegate: [],
};

/** False where a call at this level is decided without the person's deny, ask and floor rules. */
export function levelReadsRules(level: string | undefined): boolean {
  return !LEVEL_REMOVES[level as PolicyLevel]?.includes("your-rules");
}

/**
 * True where the person's deny, ask and floor rules are not read for a call:
 * their switch is off, or the call's level leaves them unread.
 */
export function rulesUnread(
  builtin: Partial<Record<BuiltinRuleId, boolean>> | undefined,
  level: string | undefined,
): boolean {
  return !builtinIsOn(builtin, "apply-rules") || !levelReadsRules(level);
}

/**
 * The sandbox skip (ROADMAP W8c) is not built: `sandboxAutoApproval` has no
 * caller, so no level or preset removes a question that way. Whoever wires it
 * replaces this sentence with a row in the table.
 */
export const SANDBOX_SKIP_TEXT =
  "Sandbox: no level or preset skips a question because a command is sandboxed. That skip is not built.";

/** The areas whose level decides a tool call. */
export type RemovalArea = "context" | "tools" | "edits" | "web";

export interface Removals {
  levels: {
    id: RemovedProtectionId;
    text: string;
    /** "Tool use (Permissive)" */
    areas: string[];
  }[];
  /** Safety checks that are switched off */
  checksOff: { id: BuiltinRuleId; label: string }[];
  /** Set when `checksOff` holds only those that act on a waiting call */
  forCall?: boolean;
}

const AREA_LABELS: Record<RemovalArea, string> = {
  context: POLICY_AREA_LABELS.context,
  tools: POLICY_AREA_LABELS.tools,
  edits: POLICY_AREA_LABELS.edits,
  web: "Web",
};

/**
 * The web tools by the names a call carries. webPolicy.ts has the same list
 * (`isWebToolName`); it reads files, so the webview asks here instead.
 */
const WEB_CALL_NAMES = new Set<string>([
  "fetch_url_content",
  "search_web",
  "read_web_content",
  "Fetch",
  "SearchWeb",
  "ReadWebContent",
]);

/** True for a call of a web tool, for `removedProtections`'s `web`. */
export function isWebCallName(name: string): boolean {
  return WEB_CALL_NAMES.has(name);
}

/**
 * Whether a check acts on a call of these areas. A web call counts as Tool
 * use. Some checks reach further than the areas the page lists them under: a
 * network path can be named by an edit, and the path guards also read an MCP
 * call's arguments, whatever its area. The two web checks act on a web tool
 * only, so `web` says whether one of the calls is a web tool's.
 */
function actsOnCall(
  id: BuiltinRuleId,
  areas: readonly RemovalArea[],
  mcp: boolean,
  web: boolean,
): boolean {
  if (id === "approve-mcp-tools") return mcp;
  if (id === "protect-web-queries" || id === "refuse-unsafe-urls") return web;
  if (
    mcp &&
    (id === "ask-outside-paths" ||
      id === "protect-network-paths" ||
      id === "protect-policy-files")
  ) {
    return true;
  }
  const acts: readonly PolicyArea[] =
    id === "protect-network-paths"
      ? [...BUILTIN_AREAS[id], "edits"]
      : BUILTIN_AREAS[id];
  return areas.some((a) => acts.includes(a === "web" ? "tools" : a));
}

/**
 * What the levels and switches in force remove. `areas`, with `mcp` when one
 * is an MCP call and `web` when one is a web tool's, narrows both to the calls
 * that are waiting. The levels are those in force (`levelsInForce`).
 */
export function removedProtections(
  levels: PolicyLevels,
  builtin: Partial<Record<BuiltinRuleId, boolean>> | undefined,
  areas?: readonly RemovalArea[],
  mcp = false,
  web = false,
): Removals {
  const removed = new Map<RemovedProtectionId, string[]>();
  for (const area of areas ?? (Object.keys(AREA_LABELS) as RemovalArea[])) {
    // Web follows Tool use while it has no level of its own
    const level = area === "web" ? levels.web : levels[area];
    if (!level || level === "off" || level === "listed") continue;
    const label = `${AREA_LABELS[area]} (${policyLevelLabel("tools", level)})`;
    for (const id of LEVEL_REMOVES[level]) {
      removed.set(id, [...(removed.get(id) ?? []), label]);
    }
  }
  return {
    levels: (Object.keys(REMOVED_PROTECTION_TEXT) as RemovedProtectionId[])
      .filter((id) => removed.has(id))
      .map((id) => ({
        id,
        text: REMOVED_PROTECTION_TEXT[id],
        areas: removed.get(id)!,
      })),
    checksOff: BUILTIN_RULES.filter(
      (r) =>
        !PRESET_FREE_RULES.has(r.id) &&
        !builtinIsOn(builtin, r.id) &&
        (!areas || actsOnCall(r.id, areas, mcp, web)),
    ).map((r) => ({ id: r.id, label: r.label })),
    ...(areas ? { forCall: true } : {}),
  };
}

/**
 * What choosing a preset removes: its levels and the checks it switches off.
 * A preset leaves `levels.web` unset, so `web` still applies after it.
 */
export function presetRemovals(
  name: PolicyPresetName,
  web?: WebLevelOptions,
): Removals {
  return removedProtections(
    levelsInForce(POLICY_PRESETS[name].levels, web),
    builtinForPreset(name),
  );
}

/** The whole list, one sentence a line: the page and `permissions list`. */
export function removalLines(removals: Removals): string[] {
  const off = removals.checksOff;
  const which = removals.forCall ? " that act on this kind of call" : "";
  return [
    ...removals.levels.map((l) => `${l.areas.join(", ")}: ${l.text}.`),
    off.length
      ? `Safety checks switched off${which} (${off.length}): ${off.map((c) => c.label).join("; ")}.`
      : removals.forCall
        ? "Safety checks: none that acts on this kind of call is switched off."
        : "Safety checks: none is switched off.",
    SANDBOX_SKIP_TEXT,
  ];
}

/** Names are written out up to this many switched-off checks, then counted. */
const NAMED_CHECKS = 3;

/**
 * One line for an approval prompt: the unread rules and the checks that are
 * off. A level that does not ask is left out, since the person is being asked.
 * Undefined when nothing is removed.
 */
export function removalNote(removals: Removals): string | undefined {
  const off = removals.checksOff;
  const parts = [
    ...removals.levels
      .filter((l) => l.id === "your-rules")
      .map(() => "your Never, Ask and floor rules"),
    ...(off.length
      ? [
          off.length > NAMED_CHECKS
            ? `${off.length} safety checks`
            : `safety check${off.length === 1 ? "" : "s"}: ${off.map((c) => c.label).join(", ")}`,
        ]
      : []),
  ];
  return parts.length
    ? `Removed by your settings: ${parts.join("; ")}.`
    : undefined;
}
