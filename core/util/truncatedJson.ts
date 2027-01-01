/**
 * True when `raw` stops part-way through a JSON value: inside a string or with
 * an object or array still open. That is what a tool call looks like when the
 * model hit its output limit while writing the arguments. Complete but
 * malformed JSON is not truncated, so the lenient parser can still repair it.
 */
export function isTruncatedJson(raw: string): boolean {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (const ch of raw) {
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === "{" || ch === "[") {
      depth++;
    } else if (ch === "}" || ch === "]") {
      depth--;
    }
  }
  return inString || depth > 0;
}

/**
 * The object `raw` spells when the only faults in it are ones with a single
 * reading: a comma before a closing brace or bracket, or a control character
 * (a line break, a tab) written as itself inside a string. Undefined for
 * anything else: a lenient parser would leave part of it out, and a call must
 * not run with less than the model wrote.
 */
export function losslessJsonObject(
  raw: string,
): Record<string, unknown> | undefined {
  let text = "";
  let inString = false;
  let escaped = false;
  /** The last character outside whitespace, before this one */
  let last = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (!escaped && ch < " ") {
        text += JSON.stringify(ch).slice(1, -1);
        continue;
      }
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else {
      // A comma with a value before it and only the close after it
      if (
        ch === "," &&
        !["{", "[", ",", ""].includes(last) &&
        /^\s*[}\]]/.test(raw.slice(i + 1))
      ) {
        continue;
      }
      if (ch === '"') inString = true;
      if (ch.trim()) last = ch;
    }
    text += ch;
  }
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Stop reasons that mean the reply hit its output limit. Bedrock's
 * `max_tokens` and `model_context_window_exceeded`, OpenAI's `length`,
 * Anthropic's `max_tokens`.
 */
const LENGTH_STOP_REASONS = new Set([
  "max_tokens",
  "length",
  "model_context_window_exceeded",
]);

/**
 * Whether the reply stopped because it ran out of output: true or false when
 * the provider reported a stop reason, undefined when it reported none.
 */
export function stoppedForLength(
  stopReason: string | null | undefined,
): boolean | undefined {
  if (!stopReason) return undefined;
  return LENGTH_STOP_REASONS.has(stopReason.toLowerCase());
}

function ordinal(n: number): string {
  const suffix =
    n % 100 >= 11 && n % 100 <= 13
      ? "th"
      : (({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ??
        "th");
  return `${n}${suffix}`;
}

/**
 * How to make a call of this tool smaller, by tool: the IDE's names and the
 * CLI's. A broken call is never handed back to be sent as it was: these say
 * what to change.
 */
export function smallerCall(toolName: string): string {
  switch (toolName) {
    case "multi_edit":
    case "MultiEdit":
      return `put fewer edits in each ${toolName} call, each with a short old_string (a few lines)`;
    case "single_find_and_replace":
    case "Edit":
      return "use a short old_string and new_string (a few lines each), and split a large change into several calls";
    case "edit_existing_file":
      return "write only the changed lines, with placeholders for the rest, or make the change with single_find_and_replace";
    case "create_new_file":
      return "create the file with its first part, then call create_new_file with append set to true for each further part";
    case "Write":
      return "write the file's first part, then add the rest with your edit tool (old_string: the last lines written; new_string: those lines and the next part)";
    default:
      return "split the work into several smaller calls";
  }
}

/** A step that differs from the call shape that keeps arriving broken. */
function otherShape(toolName: string): string {
  switch (toolName) {
    case "multi_edit":
    case "MultiEdit":
      return `Send one edit per ${toolName} call, with an old_string of a few lines.`;
    case "single_find_and_replace":
    case "Edit":
      return "Split the change into several calls, each with an old_string of one to three lines.";
    case "edit_existing_file":
      return "Make the change with single_find_and_replace instead: old_string a few exact lines of the file, new_string their replacement.";
    case "create_new_file":
      return "Create the file with only its first 50 lines, then add the rest 50 lines at a time with append set to true.";
    default:
      return `Split the work into much smaller calls, or do it with another tool than ${toolName}.`;
  }
}

/** Starts every result of `incompleteToolCallResult`, so a caller can count them. */
export function incompleteResultPrefix(toolName: string): string {
  return `Your ${toolName} call's arguments arrived incomplete`;
}

/**
 * What the model sees when its tool call's arguments arrived incomplete but
 * the reply did not hit the output limit (it stopped for a tool call or
 * ended normally). Seen when argument fragments were attached to the wrong
 * call of a reply with several. The harness cannot make the same call
 * arrive whole, so the result says what to change: make it the only call of
 * the reply, and smaller. `count` is how many calls to this tool in a row
 * arrived incomplete, this one included: the second says to change the
 * call's shape, and from the third to stop and tell the person.
 */
export function incompleteToolCallResult(toolName: string, count = 1): string {
  const head = `${incompleteResultPrefix(toolName)}, so it was not run and nothing was written.`;
  if (count >= 3) {
    return `${head} This is the ${ordinal(count)} ${toolName} call in a row to arrive incomplete. Stop calling ${toolName}: tell the person that its calls keep arriving incomplete, and what you were trying to do.`;
  }
  if (count === 2) {
    return `${head} This is the 2nd ${toolName} call in a row to arrive incomplete, so calls of this shape are not arriving whole. ${otherShape(toolName)} If that arrives incomplete too, stop and tell the person.`;
  }
  return `${head} This was not the output limit: the reply ended normally, but part of the call's arguments did not arrive. Build the call differently: make it the only tool call in the reply, and ${smallerCall(toolName)}.`;
}

/** Starts every result of `invalidArgumentsResult`. */
export function invalidArgumentsPrefix(toolName: string): string {
  return `Your ${toolName} call's arguments were not valid JSON`;
}

/**
 * What the model sees when its arguments are whole but are not JSON, so no
 * reading of them is certain to be what it meant. `count` is as for
 * `incompleteToolCallResult`.
 */
export function invalidArgumentsResult(toolName: string, count = 1): string {
  const head = `${invalidArgumentsPrefix(toolName)}, so it was not run and nothing was written.`;
  const form =
    "Send one JSON object with nothing before or after it: double quotes around every name and string, true, false and null in lower case, and a line break inside a string written as \\n.";
  if (count >= 3) {
    return `${head} This is the ${ordinal(count)} ${toolName} call in a row with arguments that were not valid JSON. Stop calling ${toolName}: tell the person that you could not write its arguments as JSON, and what you were trying to do.`;
  }
  if (count === 2) {
    return `${head} This is the 2nd ${toolName} call in a row like this. ${form} ${otherShape(toolName)} If that is not valid JSON either, stop and tell the person.`;
  }
  return `${head} ${form}`;
}

/** Starts every result of `interruptedToolCallResult`, so a caller can count them. */
export function interruptedResultPrefix(toolName: string): string {
  return `Your ${toolName} call was cut off: the connection closed`;
}

/**
 * What the model sees when the connection closed while its tool call's
 * arguments were still arriving. The harness cannot resend the model's call,
 * and a long call is the one most exposed to a closed connection, so the
 * result says how to make it shorter; `count` (calls in a row cut off this
 * way) from the second says to stop and tell the person.
 */
export function interruptedToolCallResult(toolName: string, count = 1): string {
  const head = `${interruptedResultPrefix(toolName)} while its arguments were arriving, so it was not run and nothing was written.`;
  if (count >= 2) {
    return `${head} This is the ${ordinal(count)} call in a row cut off this way. Stop and tell the person that the connection keeps closing in the middle of a reply, and what you were about to do.`;
  }
  return `${head} A long call is the one most exposed to a closed connection: ${smallerCall(toolName)}.`;
}

/** What the model sees when its tool call was cut off and not run. */
export function truncatedToolCallResult(
  toolName: string,
  maxTokens: number | undefined,
): string {
  const limit = maxTokens ? ` of ${maxTokens} tokens` : "";
  return `Your ${toolName} call was cut off at the output limit${limit}, so it was not run and nothing was written. Make each call well under the limit: ${smallerCall(toolName)}.`;
}
