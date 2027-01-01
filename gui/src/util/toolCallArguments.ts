import type { ToolCallState } from "core";
import { maskJsonTextForDisplay } from "core/tools/permissions/displayJsonText";
import { maskNamedForDisplay } from "core/tools/permissions/displayMask";
import { revealHidden } from "core/util/hiddenCharacters";
import { incrementalParseJson } from "core/util/incrementalParseJson";

/**
 * A tool call's arguments for the "Arguments" view of its card: each argument
 * with its value, what has arrived of them while the call streams, the text
 * exactly as the model sent it, and what the tool ran with where that
 * differs. Every string here is masked for display
 * (core/tools/permissions/displayMask.ts) and has its hidden and bidirectional
 * characters written out (core/util/hiddenCharacters.ts), so the view and its
 * Copy button show the same thing.
 */

/** How far the raw argument text has got; see `readArgumentArrival`. */
export interface ArgumentArrival {
  /** The text is one whole JSON value */
  complete: boolean;
  /** The text stops inside a string, an object or an array */
  truncated: boolean;
  /** The text is closed but is not JSON */
  malformed: boolean;
  /** The top-level argument whose value is being written, when there is one */
  arrivingKey?: string;
}

/**
 * Reads the raw argument text once, as `isTruncatedJson` does, and also says
 * which top-level argument is still being written: the one whose value has
 * opened and has not closed. A string value is whole at its closing quote and
 * an object or array at its closing bracket; a number or a literal is whole
 * only at the comma or brace after it. It does not parse values: the values
 * come from the partial parse the stream already keeps (`parsedArgs`).
 */
export function readArgumentArrival(raw: string): ArgumentArrival {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let stringStart = -1;
  // At depth 1: a key has been read and its value has not closed
  let valueOpen = false;
  let key: string | undefined;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') {
        inString = false;
        if (depth === 1) {
          if (valueOpen) {
            valueOpen = false;
          } else {
            try {
              key = JSON.parse(raw.slice(stringStart, i + 1));
            } catch {
              key = raw.slice(stringStart + 1, i);
            }
          }
        }
      }
    } else if (ch === '"') {
      inString = true;
      stringStart = i;
    } else if (ch === "{" || ch === "[") {
      depth++;
    } else if (ch === "}" || ch === "]") {
      depth--;
      if (depth <= 1) valueOpen = false;
    } else if (depth === 1) {
      if (ch === ":") valueOpen = true;
      else if (ch === ",") valueOpen = false;
    }
  }

  const truncated = inString || depth > 0;
  let malformed = false;
  if (!truncated && raw.trim() !== "") {
    try {
      JSON.parse(raw);
    } catch {
      malformed = true;
    }
  }
  return {
    complete: raw.trim() !== "" && !truncated,
    truncated,
    malformed,
    arrivingKey: truncated && valueOpen ? key : undefined,
  };
}

export interface ArgumentEntry {
  name: string;
  /** The value, masked: a string as it is, anything else as indented JSON */
  text: string;
  /** The value is a string (shown as text, with its line breaks) */
  isText: boolean;
  /** The value is still being written */
  arriving: boolean;
}

export type ArgumentsState =
  /** Nothing has arrived yet */
  | "waiting"
  /** The call streams and its arguments are not whole */
  | "arriving"
  /** The call has no arguments */
  | "none"
  | "complete"
  /** The call ended with arguments that stop part-way */
  | "cut-off"
  /** The text is not JSON */
  | "malformed";

export interface ArgumentsView {
  state: ArgumentsState;
  /** The argument text exactly as the model sent it, masked */
  raw: string;
  /** The arguments as the model sent them */
  sent: ArgumentEntry[];
  /**
   * The arguments the tool ran with that differ from what was sent (read as
   * the tool's schema declares them, or resolved before the call). Absent
   * when the tool used what was sent.
   */
  used?: ArgumentEntry[];
}

type CallForArguments = Pick<
  ToolCallState,
  "toolCall" | "parsedArgs" | "processedArgs" | "status" | "sentArguments"
>;

const shownText = (text: string) => revealHidden(text).text;

/** `value` is already masked: see `describeArguments`. */
function entry(name: string, value: unknown, arriving = false): ArgumentEntry {
  if (typeof value === "string") {
    return {
      name: shownText(name),
      text: shownText(value),
      isText: true,
      arriving,
    };
  }
  let text: string;
  try {
    text = JSON.stringify(value, null, 2) ?? "undefined";
  } catch {
    text = String(value);
  }
  return {
    name: shownText(name),
    text: shownText(text),
    isText: false,
    arriving,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/** The whole view. Not cheap for a long call: build it only when it is open. */
export function describeArguments(call: CallForArguments): ArgumentsView {
  // A call that was cut off has its arguments emptied in the history, which
  // is sent back to the model; what the model sent is kept beside them
  const rawText = call.sentArguments ?? call.toolCall.function?.arguments ?? "";
  const arrival = readArgumentArrival(rawText);
  const streaming = call.status === "generating";
  const sentValue: unknown =
    rawText.trim() === "" ? {} : incrementalParseJson(rawText)[1];

  // A value that stops part-way may have opened a quote and not closed it
  const maskEntry = (name: string, value: unknown) =>
    name === arrival.arrivingKey && isRecord(sentValue)
      ? maskNamedForDisplay({ [name]: sentValue[name] }, "", { open: true })[
          name
        ]
      : value;

  const sent: ArgumentEntry[] = isRecord(sentValue)
    ? // Masked as one object, so that a name beside a value counts
      Object.entries(maskNamedForDisplay(sentValue)).map(([name, value]) =>
        entry(
          name,
          maskEntry(name, value),
          streaming && name === arrival.arrivingKey,
        ),
      )
    : // Arguments that are not an object: one value without a name
      [
        entry(
          "",
          maskNamedForDisplay(sentValue, "", { open: arrival.truncated }),
          streaming && arrival.truncated,
        ),
      ];

  // The name has arrived and nothing of its value yet: the parser of a call
  // written as text (tools in the system message) hands over a value only
  // when it is whole
  if (
    streaming &&
    isRecord(sentValue) &&
    arrival.arrivingKey !== undefined &&
    !(arrival.arrivingKey in sentValue)
  ) {
    sent.push(entry(arrival.arrivingKey, "", true));
  }

  let state: ArgumentsState;
  if (rawText.trim() === "") state = streaming ? "waiting" : "none";
  else if (arrival.malformed) state = "malformed";
  else if (arrival.truncated) state = streaming ? "arriving" : "cut-off";
  else state = sent.length === 0 ? "none" : "complete";

  let used: ArgumentEntry[] | undefined;
  if (!streaming && isRecord(sentValue)) {
    const usedArgs: Record<string, unknown> = {
      ...(isRecord(call.parsedArgs) ? call.parsedArgs : {}),
      ...(isRecord(call.processedArgs) ? call.processedArgs : {}),
    };
    // A call that was not run has no arguments left here; one bound to
    // another tool has the ones that tool was given
    const differing = Object.entries(usedArgs).filter(
      ([name, value]) => !same(sentValue[name], value),
    );
    if (differing.length > 0) {
      const shown = maskNamedForDisplay(usedArgs);
      used = differing.map(([name]) => entry(name, shown[name]));
    }
  }

  const raw = shownText(maskJsonTextForDisplay(rawText));
  return { state, raw, sent, used };
}

function entriesText(entries: ArgumentEntry[]): string {
  return entries
    .map((e) =>
      e.name
        ? e.text.includes("\n")
          ? `${e.name}:\n${e.text}`
          : `${e.name}: ${e.text}`
        : e.text,
    )
    .join("\n\n");
}

/** What Copy puts on the clipboard: what the view shows, in full, masked. */
export function argumentsCopyText(view: ArgumentsView, raw: boolean): string {
  if (raw) return view.raw;
  if (!view.used) return entriesText(view.sent);
  return `${ARGUMENTS_TEXT.sent}\n${entriesText(view.sent)}\n\n${ARGUMENTS_TEXT.used}\n${entriesText(view.used)}`;
}

/** A long value shows this much until "Show all" is pressed. */
export const VISIBLE_LINES = 40;
export const VISIBLE_CHARS = 4_000;

export interface CappedText {
  shown: string;
  /** What "Show all" would add; both zero when nothing is hidden */
  hiddenLines: number;
  hiddenChars: number;
}

/**
 * The start of a long text: at most `maxLines` lines and `maxChars`
 * characters, with a count of what is left out. A 5,000-line file body is one
 * argument; drawing all of it on every update is what this avoids.
 */
export function capText(
  text: string,
  maxLines = VISIBLE_LINES,
  maxChars = VISIBLE_CHARS,
): CappedText {
  let end = 0;
  let lines = 0;
  while (lines < maxLines) {
    const next = text.indexOf("\n", end);
    if (next === -1) {
      end = text.length;
      break;
    }
    lines++;
    end = lines < maxLines ? next + 1 : next;
  }
  end = Math.min(end, maxChars);
  if (end >= text.length)
    return { shown: text, hiddenLines: 0, hiddenChars: 0 };
  let hiddenLines = 0;
  for (
    let i = text.indexOf("\n", end);
    i !== -1;
    i = text.indexOf("\n", i + 1)
  ) {
    hiddenLines++;
  }
  return {
    shown: text.slice(0, end),
    hiddenLines,
    hiddenChars: text.length - end,
  };
}

const count = (n: number) => n.toLocaleString("en-US");

/** Every sentence of the Arguments view, in one place. */
export const ARGUMENTS_TEXT = {
  toggle: "Arguments",
  raw: "Raw",
  rawHint: "Show the argument text exactly as the model sent it",
  copy: "Copy",
  copied: "Copied",
  copyHint: "Copy what is shown here. Credentials stay hidden in the copy",
  arriving: "still arriving",
  sent: "Sent by the model",
  used: "Used",
  usedNote: "Every other argument was used as sent.",
  noName: "Value",
  state: {
    waiting: "Waiting for the arguments.",
    arriving: "The arguments are still arriving.",
    none: "This call has no arguments.",
    complete: "",
    "cut-off":
      "The arguments stop part-way, so the call was not run. Raw shows the text as it arrived.",
    malformed:
      "The arguments are not valid JSON. Raw shows the text as the model sent it.",
  } satisfies Record<ArgumentsState, string>,
  showAll: (hidden: CappedText) =>
    hidden.hiddenLines > 0
      ? `Show all (${count(hidden.hiddenLines)} more ${hidden.hiddenLines === 1 ? "line" : "lines"})`
      : `Show all (${count(hidden.hiddenChars)} more ${hidden.hiddenChars === 1 ? "character" : "characters"})`,
  showLess: "Show less",
};
