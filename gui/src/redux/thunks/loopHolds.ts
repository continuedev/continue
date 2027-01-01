import {
  maskCommandForDisplay,
  maskNamedForDisplay,
} from "core/tools/permissions/displayMask";
import { BuiltInToolNames } from "core/tools/builtIn";
import {
  itemBudgetNoteDue,
  itemBudgetStatus,
  overBudgetReport,
} from "core/util/itemBudget";
import { isEditTool } from "../../util/toolCallState";
import {
  approvalHeldResult,
  consumeLoopGrant,
  describeHeldCall,
  endRunAtQuestionCap,
  heldCallText,
  loopGrantScope,
  FINISH_ITEM_TOOL_NAME,
  HOLD_QUESTION_TOOL_NAME,
  REMIND_ME_TOOL_NAME,
  itemTurnLimitReport,
  itemTurnLimitResult,
  itemTurnState,
  holdQuestion,
  loopBudgetStop,
  loopTokensFromUsage,
  LOOP_LIMITS,
  LOOP_REPEAT_LIMIT,
  loopGrantKey,
  REPLAN_HOLD_RESULT,
  repeatCount,
  repeatedCallReport,
  repeatedCallResult,
  stopLoop,
} from "core/util/loopMode";
import { costMarkOf } from "core/util/loopCost";
import { grantKey } from "../slices/blockedCallsSlice";
import { errorToolCall, updateToolCallOutput } from "../slices/sessionSlice";
import { AppThunkDispatch, RootState } from "../store";
import { commitLoop } from "../util/loopCommit";
import { EvaluatedPolicy } from "./evaluateToolPolicies";

// Shared with `cn` (extensions/cli/src/loop/loopHolds.ts)
export { HELD_SUMMARY_LENGTH, heldCallSummary } from "core/util/loopMode";

function refuse(
  dispatch: AppThunkDispatch,
  toolCallId: string,
  description: string,
  content: string,
) {
  dispatch(errorToolCall({ toolCallId }));
  dispatch(
    updateToolCallOutput({
      toolCallId,
      contextItems: [
        {
          icon: "problems",
          name: "Loop mode",
          description,
          content,
          hidden: false,
        },
      ],
    }),
  );
}

/**
 * The text of a held call, secrets masked: the command, or every argument. A
 * file's grant is keyed on the tool and the path, whatever is written, so
 * arguments too long to show leave the path alone rather than a call that
 * cannot be allowed (`cn` shows only the path: loopCallText).
 */
function heldDisplayText(
  name: string,
  args: Record<string, unknown> | undefined,
  displayValue: string | undefined,
): string {
  const text = maskCommandForDisplay(
    displayValue?.trim()
      ? displayValue
      : describeHeldCall(name, maskNamedForDisplay(args)),
  );
  const over = text.length - LOOP_LIMITS.maxHeldDetailLength;
  if (over <= 0 || loopGrantScope(args) !== "file") return text;
  const file = [args?.filepath, args?.file_path, args?.path].find(
    (value): value is string => typeof value === "string" && !!value.trim(),
  )!;
  return maskCommandForDisplay(
    `${name}: ${file.trim()} (the rest of the call, ${text.length.toLocaleString("en-US")} characters in all, is not shown)`,
  );
}

/** Model requests the running item has made so far. */
function itemTurns(state: RootState, historyIndex: number): number {
  return state.session.history
    .slice(historyIndex)
    .filter((item) => item.message.role === "assistant").length;
}

/**
 * True when the running item has gone past its turn limit and kept calling
 * tools: records the run as stuck, and the caller ends the turn.
 */
export function endRunAtTurnLimit(
  dispatch: AppThunkDispatch,
  getState: () => RootState,
): boolean {
  const { loop } = getState().session;
  if (loop?.current?.kind !== "item") return false;
  const turns = itemTurns(getState(), loop.current.historyIndex);
  const state = getState();
  // The loop's own limits (tokens, time, cost, requests) are tested before
  // each request, as `cn` does: the loop stops here instead of after the item
  const loopStop = loopBudgetStop(loop, {
    now: new Date(),
    sessionTokens: state.session.usage
      ? loopTokensFromUsage(state.session.usage)
      : 0,
    costMark: costMarkOf(state.session.usage),
  });
  if (loopStop) {
    commitLoop(
      dispatch,
      getState,
      stopLoop(loop, loopStop.reason, loopStop.detail, loopStop.budget),
    );
    return true;
  }
  // Over the item's own budget: the run ends here, its work kept
  const item = state.session.taskPlan?.items.find(
    (i) => i.id === loop.current?.itemId,
  );
  if (item?.budget && !loop.current.report) {
    const status = itemBudgetStatus(loop, item, {
      sessionTokens: state.session.usage
        ? loopTokensFromUsage(state.session.usage)
        : 0,
      costMark: costMarkOf(state.session.usage),
      now: new Date(),
      turns,
    });
    if (status.state === "over") {
      const breach = {
        which: status.which,
        used: status.used,
        limit: status.limit,
      };
      commitLoop(dispatch, getState, {
        ...loop,
        current: {
          ...loop.current,
          overBudget: breach,
          report: overBudgetReport(breach),
        },
      });
      return true;
    }
  }
  if (itemTurnState(loop, turns) !== "end") return false;
  commitLoop(dispatch, getState, {
    ...loop,
    current: { ...loop.current, report: itemTurnLimitReport(turns) },
  });
  return true;
}

/**
 * The 80% note (plans/loop-budgets.md): when the running item has used 80% of
 * one of its own limits, a one-line note goes at the end of the last tool
 * result of the batch just finished, once per limit per run. The system
 * prompt is untouched, so the cached prefix holds. Returns whether it added one.
 */
export function addItemBudgetNote(
  dispatch: AppThunkDispatch,
  getState: () => RootState,
  lastToolCallId: string,
): boolean {
  const state = getState();
  const { loop } = state.session;
  const current = loop?.current;
  if (!loop || current?.kind !== "item" || current.report) return false;
  const item = state.session.taskPlan?.items.find(
    (i) => i.id === current.itemId,
  );
  if (!item?.budget) return false;
  const status = itemBudgetStatus(loop, item, {
    sessionTokens: state.session.usage
      ? loopTokensFromUsage(state.session.usage)
      : 0,
    costMark: costMarkOf(state.session.usage),
    now: new Date(),
    turns: itemTurns(state, current.historyIndex),
    told: current.budgetWarned,
  });
  const due = itemBudgetNoteDue(status);
  if (!due) return false;
  const toolCall = state.session.history
    .flatMap((h) => h.toolCallStates ?? [])
    .find((tc) => tc.toolCallId === lastToolCallId);
  if (!toolCall) return false;
  dispatch(
    updateToolCallOutput({
      toolCallId: lastToolCallId,
      contextItems: [
        ...(toolCall.output ?? []),
        {
          icon: "problems",
          name: "Loop mode",
          description: "Item budget",
          content: due.note,
          hidden: false,
        },
      ],
      mcpUiState: toolCall.mcpUiState,
    }),
  );
  commitLoop(dispatch, getState, {
    ...loop,
    current: {
      ...current,
      budgetWarned: [...(current.budgetWarned ?? []), due.kind],
    },
  });
  return true;
}

/**
 * Loop mode's changes to the policy results, so the loop never stalls on a
 * prompt:
 *
 * - a call the person allowed from an approval question runs, once;
 * - any other call that would wait for approval is held as an approval
 *   question in the inbox and refused for now, so the item goes on (or
 *   reports waiting) and other items run;
 * - in a re-plan turn, which only reads, such a call is refused;
 * - a call that would be held when the item can hold no more questions ends
 *   the run as waiting, with one result, and the rest of the reply is not run;
 * - a call repeated LOOP_REPEAT_LIMIT times with no file change between is
 *   refused, and a second refusal ends the run as stuck;
 * - past the item's turn limit, tools that only read are refused.
 *
 * Refused calls come back as "disabled", which the caller treats as done.
 */
export function applyLoopHolds(
  dispatch: AppThunkDispatch,
  getState: () => RootState,
  policies: EvaluatedPolicy[],
): EvaluatedPolicy[] {
  let loop = getState().session.loop;
  const current = loop?.current;
  if (!loop || !current) return policies;

  const newIds = new Set(policies.map((p) => p.toolCallState.toolCallId));
  // Only calls since the last file change count: running the tests again
  // after an edit is progress, and its result can differ
  const previous: string[] = [];
  for (const tc of getState()
    .session.history.slice(current.historyIndex)
    .flatMap((item) => item.toolCallStates ?? [])) {
    if (newIds.has(tc.toolCallId)) continue;
    const called = tc.toolCall.function.name;
    if (
      tc.status === "done" &&
      (isEditTool(called) || called === BuiltInToolNames.CreateNewFile)
    ) {
      previous.length = 0;
      continue;
    }
    previous.push(grantKey(called, tc.parsedArgs ?? {}));
  }

  const turns = itemTurns(getState(), current.historyIndex);
  const startLoop = loop;
  const result = policies.map((p): EvaluatedPolicy => {
    if (p.policy === "disabled") return p;
    // The run ended at an earlier call of this reply: the caller ends the
    // turn, and this call is cancelled with it
    if (loop?.current?.questionCap) return p;
    const { toolCallState } = p;
    const name = toolCallState.toolCall.function.name;
    const key = grantKey(name, toolCallState.parsedArgs ?? {});

    if (
      current.kind === "item" &&
      name !== HOLD_QUESTION_TOOL_NAME &&
      name !== FINISH_ITEM_TOOL_NAME &&
      // Saving what it found is what a run out of turns should do
      name !== REMIND_ME_TOOL_NAME &&
      // Only reading stops: research already done must still get written
      toolCallState.tool?.readonly &&
      startLoop &&
      itemTurnState(startLoop, turns) === "wrap-up"
    ) {
      refuse(
        dispatch,
        toolCallState.toolCallId,
        "Turn limit reached",
        itemTurnLimitResult(turns),
      );
      return { ...p, policy: "disabled" };
    }
    if (current.kind === "item") {
      const count = repeatCount(previous, key);
      previous.push(key);
      if (count >= LOOP_REPEAT_LIMIT) {
        refuse(
          dispatch,
          toolCallState.toolCallId,
          "Repeated call",
          repeatedCallResult(name, count),
        );
        // A second refusal of the same call ends the run, rather than
        // refusing until the turn limit
        if (count > LOOP_REPEAT_LIMIT && loop?.current) {
          loop = {
            ...loop,
            current: { ...loop.current, report: repeatedCallReport(name) },
          };
        }
        return { ...p, policy: "disabled" };
      }
    }
    // Edits are reviewed as a diff outside a loop. A loop cannot wait on one,
    // so at the level that keeps the person in charge they ask first.
    const heldEdit =
      p.policy === "allowedWithoutPermission" &&
      isEditTool(name) &&
      current.kind === "item" &&
      loop?.autonomy === "supervised";
    if ((p.policy !== "allowedWithPermission" && !heldEdit) || !loop) return p;

    if (current.kind === "replan") {
      refuse(
        dispatch,
        toolCallState.toolCallId,
        "Not run while re-planning",
        REPLAN_HOLD_RESULT,
      );
      return { ...p, policy: "disabled" };
    }
    // A grant covers what the question names (the file, the command)
    const grantFor = loopGrantKey(name, toolCallState.parsedArgs ?? {});
    const grant = consumeLoopGrant(loop, grantFor);
    if (grant.granted) {
      loop = grant.loop;
      return {
        ...p,
        policy: "allowedWithoutPermission",
        source: "once",
        reason: "You allowed this call from the loop's inbox.",
      };
    }
    // Shown to the person in the inbox: the masked text is what is stored,
    // in full when the question has to cut it
    const shown = heldCallText(
      heldDisplayText(name, toolCallState.parsedArgs, p.displayValue),
    );
    const { summary } = shown;
    const held = holdQuestion(
      loop,
      {
        itemId: current.itemId,
        question: `Allow this call? ${summary}${p.reason ? ` (${p.reason})` : ""}`,
        kind: "approval",
        approval: {
          toolName: name,
          grantKey: grantFor,
          scope: loopGrantScope(toolCallState.parsedArgs),
          ...shown,
        },
      },
      new Date(),
    );
    if (held.ok) loop = held.loop;
    // No more questions can be held: the run ends here, rather than each
    // further call being answered with the same refusal
    if (!held.ok && held.cap && current.kind === "item") {
      const ended = endRunAtQuestionCap(loop, name);
      loop = ended.loop;
      refuse(
        dispatch,
        toolCallState.toolCallId,
        "Question limit reached",
        ended.result,
      );
      return { ...p, policy: "disabled" };
    }
    refuse(
      dispatch,
      toolCallState.toolCallId,
      "Held for your approval",
      held.ok
        ? approvalHeldResult(held.question)
        : `This call needs the person's approval and was not run. ${held.error}`,
    );
    return { ...p, policy: "disabled" };
  });
  if (loop !== getState().session.loop) commitLoop(dispatch, getState, loop);
  return result;
}
