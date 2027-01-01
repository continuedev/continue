/**
 * Telling the person that a hook failed. A failed guard or logger is otherwise
 * only a line in the log file, so nobody knows it is not doing its job. Shown
 * once per hook and reason in a process, through userNotice (the chat while
 * the terminal UI is up, stderr otherwise). The model is not told: history
 * items with the role `system` are not sent to it.
 */

import { scrubForDisk } from "core/util/secretScan/scrubForDisk.js";

import { userNotice } from "../util/userNotice.js";

import { commandLine, effectiveHandler } from "./commandInvocation.js";
import { buildSampleInput } from "./hooksTest.js";
import { BLOCKING_EVENTS, MATCHER_FIELD_MAP } from "./types.js";
import type {
  HookEventName,
  HookExecutionResult,
  HookHandler,
  HookInput,
} from "./types.js";

/** How much of a hook's stderr a notice can show, from its end. */
const MAX_TAIL_CHARS = 200;
/** How much of the end is masked, so the cut does not split a secret. */
const SCRUBBED_CHARS = 4000;
const MAX_NAME_CHARS = 80;

const mask = (text: string) => scrubForDisk(text, "outbound");

/** One printable line: no escape sequences or control characters. */
function oneLine(text: string): string {
  return text
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The masked end of what a hook wrote to stderr. */
export function errorTail(stderr: string): string {
  const masked = oneLine(mask(stderr.slice(-SCRUBBED_CHARS)));
  return masked.length > MAX_TAIL_CHARS
    ? `...${masked.slice(-MAX_TAIL_CHARS)}`
    : masked;
}

function nameOf(handler: HookHandler): string {
  let name: string;
  switch (handler.type) {
    case "command":
      name = commandLine(effectiveHandler(handler));
      break;
    case "http":
      // Not the query or the user part, where tokens go.
      try {
        const url = new URL(handler.url);
        name = `${url.origin}${url.pathname}`;
      } catch {
        name = "with an invalid URL";
      }
      break;
    default:
      name = `of type "${(handler as { type?: string }).type}"`;
  }
  const clean = oneLine(mask(name));
  // Cut in the middle: the script's name is at the end of a long command.
  const half = (MAX_NAME_CHARS - 3) / 2;
  return clean.length > MAX_NAME_CHARS
    ? `${clean.slice(0, Math.floor(half))}...${clean.slice(-Math.ceil(half))}`
    : clean;
}

/** A name as one word of the suggested command, or what to put in its place. */
function argument(name: string): string {
  if (/^[\w.:-]+$/.test(name)) return name;
  return /^[\w .:-]+$/.test(name) ? `"${name}"` : "<name>";
}

/**
 * How to run `hooks test` so that the hook that failed is among those that
 * match: its sample is a Bash call, a session starting up, and so on.
 */
function testAdvice(event: HookEventName, input: HookInput): string {
  const field = MATCHER_FIELD_MAP[event];
  const fields = input as unknown as Record<string, unknown>;
  const value = field ? fields[field] : undefined;
  const sample = buildSampleInput(event, "", {}) as unknown as Record<
    string,
    unknown
  >;
  const differs = typeof value === "string" && value !== sample[field!];
  let command = `continuous hooks test ${event}`;
  if (field !== "tool_name") {
    // JSON is quoted differently by each shell, so it is described instead.
    return differs
      ? `run \`${command}\` with \`--input\` JSON that sets "${field}" to "${oneLine(value)}"`
      : `run \`${command}\``;
  }
  const server = typeof fields.server === "string" ? fields.server : "";
  if (differs || server) command += ` --tool ${argument(String(value))}`;
  if (server) command += ` --server ${argument(server)}`;
  return `run \`${command}\``;
}

function whatToDo(
  kind: string,
  event: HookEventName,
  input: HookInput,
): string {
  if (kind === "timeout") {
    return `Raise its "timeout" in the hook settings, or make it finish sooner.`;
  }
  if (kind === "start") {
    return `Check that the program it names exists and is on PATH${
      process.platform === "win32"
        ? " (with `args` it must be an .exe, not a .cmd or .bat file)"
        : ""
    }.`;
  }
  if (kind.startsWith("http")) {
    return "Check that the server at its URL is running and answers with a 2xx status.";
  }
  if (kind === "type") return 'Replace it with a "command" or "http" hook.';
  if (kind === "output") return "Make the hook print less.";
  return `To see its output, ${testAdvice(event, input)}, then fix the hook.`;
}

/**
 * Shows the notice for a failed hook. `ran` says how the hook ran, which
 * decides what to tell the person about the action it was watching.
 */
export function noticeHookFailure(
  handler: HookHandler,
  event: HookEventName,
  result: HookExecutionResult,
  ran: "blocking" | "background",
  input: HookInput,
): void {
  if (!result.failed) return;
  const kind = result.failureKind ?? "error";
  const name = nameOf(handler);
  const effect = result.blocked
    ? "The action was blocked."
    : ran === "background"
      ? "It runs in the background (async), so it blocked nothing."
      : BLOCKING_EVENTS.includes(event)
        ? "The action went ahead without it."
        : "Nothing was blocked.";
  const tail = result.errorOutput ? errorTail(result.errorOutput) : "";
  const text = [
    `Hook failed (${event}): "${name}" ${result.failureSummary}.`,
    effect,
    whatToDo(kind, event, input),
    ...(tail ? [`Its error output ends: ${tail}`] : []),
  ].join(" ");
  const key =
    handler.type === "command"
      ? JSON.stringify(effectiveHandler(handler))
      : JSON.stringify(handler);
  userNotice(text, `hook-failure:${key}:${kind}`);
}
