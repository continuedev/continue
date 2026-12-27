import { fireUserPromptSubmit } from "./fireHook.js";
import { takeSessionStartContext } from "./sessionStartContext.js";
import { HOOKS_NOT_RUN } from "./types.js";

/** Starts every message about a prompt that was held, whatever held it. */
export const PROMPT_NOT_SENT = "Your message was not sent:";

export interface PromptHookOutcome {
  /** The prompt to send: the original, plus any context the hooks added. */
  prompt: string;
  /** Set when a hook stopped the prompt; it is not sent to the model. */
  blockedReason?: string;
}

/**
 * Runs UserPromptSubmit hooks on a prompt before it joins the conversation.
 * A hook can stop it (exit 2, or a block decision) or add context, which is
 * appended to the prompt so the model sees it with the question.
 */
export async function runUserPromptSubmitHooks(
  prompt: string,
): Promise<PromptHookOutcome> {
  const result = await fireUserPromptSubmit(prompt);
  if (result.blocked) {
    return { prompt, blockedReason: result.blockReason ?? "Blocked by hook" };
  }
  // Taken only now, so a blocked prompt leaves it for the next one.
  const parts = [takeSessionStartContext(), result.additionalContext].filter(
    (part): part is string => !!part,
  );
  if (parts.length > 0) {
    return { prompt: `${prompt}\n\n[Hook context]\n${parts.join("\n")}` };
  }
  return { prompt };
}

/** The message shown to the person when their prompt is held. */
export function describePromptBlocked(reason: string): string {
  const by = reason.startsWith(HOOKS_NOT_RUN) ? "" : "a hook blocked it. ";
  return `${PROMPT_NOT_SENT} ${by}${reason}`;
}
