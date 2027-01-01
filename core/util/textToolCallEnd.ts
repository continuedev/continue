/**
 * Whether a reply runs to its end as a tool call written as text. A true
 * answer fails a headless run and marks the message, so every rule here says
 * no when unsure: prose, code or anything else after the markup means the call
 * was shown, not attempted. Used by endsInTextToolCall (toolDialectLeak.ts),
 * which has already established that the reply holds a leaked call.
 */
import { CALL_CLOSERS } from "./toolDialectDetect.js";

/** Stands for code, so that code after a call still counts as something after it. */
const CODE = "\u0001";
const FENCED = /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g;
const INLINE = /(`+)[^\n]*?\1/g;
/** A Markdown indented code block that begins with call markup. */
const INDENTED_MARKUP =
  /(?<=\n[ \t]*\n)(?: {4}|\t)[ \t]*(?:<tool_call>|<function=|\[TOOL_CALLS\])[^\n]*(?:\n(?: {4}|\t)[^\n]*)*/g;

/** Stop tokens some servers pass through as text after a finished reply. */
const END_TOKENS =
  /(?:\s*(?:<\|(?:im_end|eot_id|eom_id|endoftext|end_of_text|end|return|END_OF_TURN_TOKEN|END_RESPONSE)\|>|<[｜|]end▁of▁sentence[｜|]>|<\/s>|<end_of_turn>|<eos>))+$/;

/** CALL_CLOSERS, and the two section ends that may be the last thing written. */
const CLOSERS = new RegExp(
  `${CALL_CLOSERS.source}|<\\|tool_calls_section_end\\|>|<[｜|]tool▁call▁end[｜|]>`,
  "g",
);

const FUNCTION_TAG = /<function=([^>\s]+)>/g;
/** Markers followed by JSON arguments or by a call expression. */
const VALUE_OPENERS =
  /<tool_call>|<longcat_tool_call>|<TOOLCALL>|<\|tool_call\|>|<\|tool_call_start\|>|<\|python_tag\|>|<\|START_ACTION\|>|\[TOOL_CALLS\]|<function_calls>|<start_function_call>|<[｜|]tool▁sep[｜|]>|<\|tool_call_argument_begin\|>|<\|tool_call:args\|>|<\|message\|>/g;
/** Markers that open a block of XML tags. */
const BLOCK_OPENERS =
  /<minimax:tool_call>|<[｜|]DSML[｜|](?:function_calls|tool_calls)>|<function_calls>|<tool_calls:opensource>/g;

/** What may sit between a marker and its value: a tool name, a Mistral call id. */
const VALUE_PREFIX =
  /^\s*(?:call:[\w.-]+|[\w.-]+(?:\[CALL_ID\]\w+)?\[ARGS\])?\s*/;
/** Outside its strings, JSON that was cut off holds only these. */
const JSON_ONLY =
  /^(?:[{}[\]:,\s\d+\-.eE]|true|false|null)*(?:tr?u?|fa?l?s?|nu?l?)?$/;

/** A tag the reply was cut off in the middle of. */
const PARTIAL_TAG = /^\s*(?:<\/?[\w:=.-]*)?$/;

/**
 * Where the bracketed value opening at `start` ends (one past it), or the text
 * between its strings when the reply ends before it closes.
 */
function bracketed(
  s: string,
  start: number,
): { end: number } | { bare: string; inString: boolean } {
  let depth = 0;
  let quote = "";
  let bare = "";
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    bare += ch;
    if (ch === "{" || ch === "[" || ch === "(") depth++;
    else if (ch === "}" || ch === "]" || ch === ")") {
      if (--depth === 0) return { end: i + 1 };
    }
  }
  return { bare, inString: quote !== "" };
}

/** `s` is one JSON value, finished or cut off, and nothing else. */
function jsonToEnd(s: string): boolean {
  if (!/^[{[]/.test(s)) return false;
  const v = bracketed(s, 0);
  if ("end" in v) return PARTIAL_TAG.test(s.slice(v.end));
  return JSON_ONLY.test(v.bare);
}

/** `s` is call expressions, `[a(x=1), b()]`, and nothing else. */
function expressionsToEnd(s: string, known: string[]): boolean {
  const listed = s.startsWith("[");
  let at = listed ? 1 : 0;
  let calls = 0;
  for (;;) {
    const head = /^[\s,;]*([A-Za-z_][\w.-]*)\(/.exec(s.slice(at));
    if (!head || !known.some((n) => head[1] === n || head[1] === `${n}.call`)) {
      break;
    }
    const v = bracketed(s, at + head[0].length - 1);
    // cut off: only a list, inside a string, is surely still a call
    if (!("end" in v)) return listed && v.inString;
    at = v.end;
    calls++;
  }
  return calls > 0 && (listed ? /^[\s,]*\]?$/ : /^[\s;]*$/).test(s.slice(at));
}

function startsLine(s: string, index: number): boolean {
  const line = s.slice(s.lastIndexOf("\n", index - 1) + 1, index);
  return /^\s*(?:<(?:seed:)?tool_call>\s*)?$/.test(line);
}

/**
 * `after` is tags and parameter values only: every finished value is followed
 * by nothing but markup, and only the last one may be unfinished.
 */
function parametersToEnd(after: string): boolean {
  const rest = after.replace(
    /<[^<>\n]*parameter[^<>\n]*>(?:(?!<[^<>\n]*parameter)[\s\S])*?<\/[^<>\n]*parameter>/g,
    "<done>",
  );
  const open = rest.search(/<(?!\/)[^<>\n]*parameter[^<>\n]*>/);
  const tags = open < 0 ? rest : rest.slice(0, open);
  return /^(?:\s*<[^<>\n]+>)*\s*(?:<\/?[\w:=.-]*)?$/.test(tags);
}

export function replyEndsWithCall(content: string, known: string[]): boolean {
  const text = content
    .replace(FENCED, CODE)
    .replace(INLINE, CODE)
    .replace(INDENTED_MARKUP, CODE)
    .trim()
    .replace(END_TOKENS, "")
    .trimEnd();
  // A form with no markers: the whole reply is the call
  if (text.startsWith("{") && jsonToEnd(text)) return true;
  if (expressionsToEnd(text, known)) return true;

  const closer = [...text.matchAll(CLOSERS)].at(-1);
  const from = closer ? closer.index + closer[0].length : 0;
  if (closer && text.slice(from).trim() === "") return true;

  // Otherwise a call that begins after the last finished one must run to the end
  const after = (m: RegExpExecArray) => text.slice(m.index + m[0].length);
  const opened = (re: RegExp) =>
    [...text.matchAll(re)].filter((m) => m.index >= from);
  return (
    opened(FUNCTION_TAG).some((m) => {
      if (!known.includes(m[1])) return false;
      const rest = after(m).trimStart();
      if (rest.startsWith("{")) return jsonToEnd(rest);
      return startsLine(text, m.index) && parametersToEnd(rest);
    }) ||
    opened(VALUE_OPENERS).some((m) => {
      const value = after(m).replace(VALUE_PREFIX, "");
      return jsonToEnd(value) || expressionsToEnd(value, known);
    }) ||
    opened(BLOCK_OPENERS).some(
      (m) => startsLine(text, m.index) && parametersToEnd(after(m)),
    )
  );
}
