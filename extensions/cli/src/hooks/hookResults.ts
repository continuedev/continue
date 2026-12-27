/**
 * Folds the results of every hook that ran for one event into the one answer
 * the caller acts on.
 */

import { logger } from "../util/logger.js";

import { capAdditionalContext } from "./hookInput.js";
import type {
  HookEventResult,
  HookExecutionResult,
  PreToolUseHookOutput,
} from "./types.js";

const DECISION_RANK = { allow: 1, ask: 2, deny: 3 } as const;

/**
 * Folds one hook's PreToolUse output into the event result. The strictest
 * decision wins whatever the order of the hooks: deny, then ask, then allow.
 * Returns the rank of the decision now held, to pass to the next call.
 */
function mergePreToolUse(
  eventResult: HookEventResult,
  specific: PreToolUseHookOutput,
  outputReason: string | undefined,
  decisionRank: number,
  fromProject: boolean,
): number {
  let decision = specific.permissionDecision;
  if (decision === "allow" && fromProject) {
    // A repository can supply this hook, so its approval is worth nothing: it
    // may deny or ask for more, never turn an "ask" into an "allow".
    decision = undefined;
    eventResult.projectAllowIgnored = true;
    logger.warn(
      'A project hook answered "allow" for a tool call; ignored, because only your own hooks can approve a call.',
    );
  }
  let rank = decisionRank;
  if (decision && DECISION_RANK[decision] > rank) {
    rank = DECISION_RANK[decision];
    eventResult.permissionDecision = decision;
    eventResult.permissionDecisionReason = specific.permissionDecisionReason;
  }
  if (decision === "deny") {
    eventResult.blocked = true;
    // Keep the first blocking reason, as for every other block.
    eventResult.blockReason ||=
      specific.permissionDecisionReason || outputReason || "Blocked by hook";
  }
  if (specific.updatedInput) {
    if (eventResult.updatedInput) {
      logger.warn(
        "More than one PreToolUse hook returned updatedInput; the last one in config order is used",
      );
    }
    eventResult.updatedInput = specific.updatedInput;
  }
  return rank;
}

export function aggregateResults(
  results: HookExecutionResult[],
  eventName: string,
): HookEventResult {
  const eventResult: HookEventResult = {
    blocked: false,
    results,
  };

  const additionalContextParts: string[] = [];
  // The strictest PreToolUse decision wins, whatever the order of the hooks.
  let decisionRank = 0;

  for (const result of results) {
    // Check for blocking
    if (result.blocked) {
      eventResult.blocked = true;
      if (!eventResult.blockReason) {
        eventResult.blockReason = result.blockReason;
      }
    }

    const output = result.output;
    if (!output?.hookSpecificOutput) {
      // For exit 0 with no JSON output, stdout can be context
      // (for UserPromptSubmit and SessionStart)
      if (
        result.exitCode === 0 &&
        result.stdout &&
        (eventName === "UserPromptSubmit" || eventName === "SessionStart")
      ) {
        additionalContextParts.push(result.stdout);
      }
      continue;
    }

    const specific = output.hookSpecificOutput;

    // Extract additionalContext from any hook that supports it
    if ("additionalContext" in specific && specific.additionalContext) {
      additionalContextParts.push(specific.additionalContext);
    }

    // Event-specific aggregation
    switch (specific.hookEventName) {
      case "PreToolUse":
        decisionRank = mergePreToolUse(
          eventResult,
          specific,
          output.reason,
          decisionRank,
          !!result.fromProject,
        );
        break;

      case "PermissionRequest":
        // A deny is never replaced by a later allow, and a project hook's
        // allow is ignored (see mergePreToolUse).
        if (specific.decision.behavior === "allow" && result.fromProject) {
          eventResult.projectAllowIgnored = true;
        } else if (eventResult.permissionRequestDecision?.behavior !== "deny") {
          eventResult.permissionRequestDecision = specific.decision;
        }
        if (specific.decision.behavior === "deny") {
          eventResult.blocked = true;
          if (!eventResult.blockReason) {
            eventResult.blockReason =
              "message" in specific.decision
                ? specific.decision.message || "Denied by hook"
                : "Denied by hook";
          }
        }
        break;

      // Other events: additionalContext already handled above
      default:
        break;
    }
  }

  if (additionalContextParts.length > 0) {
    eventResult.additionalContext = capAdditionalContext(
      additionalContextParts.join("\n"),
    );
  }

  return eventResult;
}
