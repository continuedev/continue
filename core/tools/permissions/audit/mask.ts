import { scanText } from "../../../util/secretScan";
import { sha256Hex } from "../../../util/secretScan/sha256";
import { looksSecret } from "../secretCommands";
import { isSecretFieldName } from "../secretFields";
import {
  maskableEnd,
  replaceValues,
  showsWholeCommand,
} from "./commandBoundaries";
import { masksSecrets } from "../maskSecrets";

/**
 * Masking for the audit trail (plans/reviewer-audit.md, section 6). Text is
 * masked before anything is written or hashed, so the file never holds a value
 * this module recognised as a credential. It is best effort: a secret in a
 * shape nobody listed passes through, and the audit file is local and private
 * for that reason.
 *
 * Two layers: the hand-written passes below know the shapes of commands
 * (flags, headers, assignments, URL userinfo). Then the shared rule set
 * (`core/util/secretScan`, the at-rest profile) runs over what is left, so a
 * provider key or a contextual match that no pass below listed is masked too.
 *
 * A masked value becomes `«masked:<kind>»`, so a reader still sees what kind
 * of thing was there. Masking is idempotent: running it again on its own
 * output changes nothing.
 *
 * A mask never reaches past a command boundary (`commandBoundaries.ts`): the
 * same text is what a person reads before approving a command. The person can
 * turn that off (`show-whole-command`): the patterns marked GREEDY then apply
 * and a value is masked whole.
 */
export interface MaskResult {
  text: string;
  /** The kinds that were masked, in order of first appearance */
  kinds: string[];
}

const mark = (kind: string) => `«masked:${kind}»`;
const MASK_PREFIX = "«masked:";

/** The words that stop a command, and the names a field is shown by. */
function namesSecret(name: string, value: string): boolean {
  return looksSecret(name) || isSecretFieldName(name, unquoted(value).v);
}

/**
 * A private key, header to footer. Its lines are separate lines to a shell
 * too, so the body must look like one: armor headers, then base64 lines, and
 * only the line before the footer may be short. Text that stops looking like
 * that is shown.
 */
const PEM_BREAK = String.raw`(?:[ \t]*(?:(?:\\+r)?\\+n|\r?\n)[ \t]*|[ \t]+(?![ \t\r\n]))`;
// A header line, or the empty line that follows the headers
const PEM_HEADERS = String.raw`(?:${PEM_BREAK}(?:(?:Proc-Type|DEK-Info|Version|Comment|Charset|MessageID|Hash):[^\r\n"'\\;&|$\x60]*|(?=${PEM_BREAK})))*`;
const PEM_LINES = String.raw`(?:${PEM_BREAK}[A-Za-z0-9+/=]{16,}(?![A-Za-z0-9+/=]))*`;
const PEM_FOOTER = String.raw`(?:${PEM_BREAK}[A-Za-z0-9+/=]+)?(?:${PEM_BREAK})?-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----`;
// A key written on one line, with nothing between the header and the body
const PEM_INLINE = String.raw`(?:[A-Za-z0-9+/=]{16,}(?![A-Za-z0-9+/=])|[A-Za-z0-9+/=]+(?=-----END ))?`;
const PRIVATE_KEY = new RegExp(
  String.raw`-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----${PEM_INLINE}${PEM_HEADERS}${PEM_LINES}(?:${PEM_FOOTER})?`,
  "g",
);
const GREEDY_PRIVATE_KEY =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;

/** Credential shapes that are recognisable on their own */
const SHAPES: [kind: string, re: RegExp][] = [
  ["private-key", PRIVATE_KEY],
  ["anthropic-key", /\bsk-ant-[A-Za-z0-9_-]{16,}/g],
  ["api-key", /\bsk[-_](?:live|proj|test)?[-_]?[A-Za-z0-9_-]{20,}/g],
  ["aws-access-key", /\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[A-Z0-9]{16}\b/g],
  [
    "github-token",
    /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g,
  ],
  ["slack-token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ["google-key", /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ["npm-token", /\bnpm_[A-Za-z0-9]{36}\b/g],
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g],
];

/** `Authorization: Bearer x`, `Cookie: a=b`, `X-Api-Key: x` */
const HEADER =
  /\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token)(\s*:\s*)((?:bearer|basic|token|digest)\s+)?([^\s"'\\;]+(?:[ \t]*;[ \t]*[^\s"'\\;]+)*)/gi;

const GREEDY_HEADER =
  /\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token)(\s*:\s*)((?:bearer|basic|token|digest)\s+)?([^\s"'\\]+(?:[ \t]*;[ \t]*[^\s"'\\;]+)*)/gi;

/** `scheme://user:password@host` */
const URL_USERINFO = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@"']+:)([^\s/@"']+)(@)/gi;

/**
 * The patterns for a quoted value, in two forms. A value is normally masked
 * only when its closing quote is there: a quote of the other kind, inside a
 * whole command (`echo "--password 'x" ; rm -rf ~`), would otherwise hide
 * the rest of it from the person approving it. The `open` form, for text
 * that is still arriving, also hides from an opening quote to the end.
 */
function quotedPatterns(open: boolean) {
  const end = (quote: string, escape = "") =>
    open ? `(?:${quote}|${escape}$)` : quote;
  const double = `"(?:[^"\\\\]|\\\\.)*${end('"', "\\\\?")}`;
  return {
    /** `"api_key": "value"` in a JSON argument */
    jsonPair: new RegExp(
      `("([^"\\\\]{1,60})"\\s*:\\s*)"((?:[^"\\\\]|\\\\.)*)${end('"', "\\\\?")}`,
      "g",
    ),
    /** `NAME=value`, with the value quoted or bare */
    assign: new RegExp(
      `(\\b[A-Za-z_][A-Za-z0-9_.-]*=)(${double}|'[^']*${end("'")}|[^\\s;&|"'\`)]+)`,
      "g",
    ),
    /** `--password hunter2`, `--api-key=x`, `-H` is handled by HEADER */
    flag: new RegExp(
      `(--[A-Za-z][A-Za-z0-9-]*)([= ]+)("[^"]*${end('"')}|'[^']*${end("'")}|[^\\s"';&|-][^\\s"';&|]*)`,
      "g",
    ),
  };
}

const CLOSED = quotedPatterns(false);
const OPEN = quotedPatterns(true);

/** `$env:NAME = 'value'` and `${env:NAME} += "value"` (PowerShell) */
export const PS_ENV_ASSIGN =
  /(\$(?:env:([A-Za-z_]\w*)|\{env:([^}]+)\})\s*\+?=\s*)("(?:[^"`]|`.)*"|'(?:[^']|'')*'|[^\s;]+)/gi;

/** `SetEnvironmentVariable('NAME', 'value'` (.NET, from PowerShell) */
export const PS_SET_ENV =
  /(SetEnvironmentVariable\(\s*['"]([^'"]+)['"]\s*,\s*)("[^"]*"|'[^']*')/gi;

/** `setx NAME value` (cmd) */
export const SETX =
  /(\bsetx\s+(?:\/\w+\s+\S+\s+)*([A-Za-z_]\w*)\s+)("[^"]*"|[^\s&|;]+)/gi;

/** `https://token@host`: a web address has no user name worth showing */
const WEB_USERINFO = /(\bhttps?:\/\/)([^\s/?#:@"'«»*]+)(@)/gi;

/** `curl -u user:password` */
const CURL_USER =
  /(\bcurl(?:\.exe)?\b[^\n|;&]*?\s(?:-u|--user|--proxy-user)(?:\s+|=)?["']?[^\s:"']+:)([^\s"'«]+)/g;

/** `?token=abc&x=1` */
const QUERY = /([?&])([A-Za-z0-9_.-]{1,40})=([^&\s"'#]+)/g;

function alreadyMasked(value: string): boolean {
  return value.replace(/^["']/, "").startsWith(MASK_PREFIX);
}

function unquoted(value: string): { q: string; v: string } {
  const q = value[0] === '"' || value[0] === "'" ? value[0] : "";
  return {
    q,
    v: q ? value.slice(1, value.endsWith(q) ? -1 : undefined) : value,
  };
}

export interface MaskOptions {
  /** The text is still arriving: a quote left open hides what follows it */
  open?: boolean;
}

/** Mask the credentials in `text`. */
export function maskText(
  text: string,
  { open = false }: MaskOptions = {},
): MaskResult {
  if (!masksSecrets()) return { text, kinds: [] };
  const patterns = open ? OPEN : CLOSED;
  const kinds: string[] = [];
  const seen = (k: string) => {
    if (!kinds.includes(k)) kinds.push(k);
  };
  let out = text;

  const whole = showsWholeCommand();
  for (const [kind, re] of SHAPES) {
    const shape = !whole && kind === "private-key" ? GREEDY_PRIVATE_KEY : re;
    out = out.replace(shape, () => {
      seen(kind);
      return mark(kind);
    });
  }

  /** The mask of one kind, unless the value needs none */
  const masked = (kind: string, needed: boolean) => () => {
    if (!needed) return undefined;
    seen(kind);
    return mark(kind);
  };
  /** A value that is a secret because of the name it is given */
  const named = (kind: string, head: string, name: string, value: string) => ({
    head,
    value,
    mask: masked(kind, namesSecret(name, value) && !alreadyMasked(value)),
  });

  out = replaceValues(
    out,
    whole ? HEADER : GREEDY_HEADER,
    ([, name, sep, scheme, value]) => ({
      head: `${name}${sep}${scheme}`,
      value,
      mask: masked("header", !alreadyMasked(value)),
    }),
  );

  out = replaceValues(out, URL_USERINFO, ([, head, pw]) => ({
    head,
    value: pw,
    // A user name that is itself a mask (`WEB_USERINFO`) ends in no password
    mask: masked(
      "url-password",
      !alreadyMasked(pw) && !head.includes(MASK_PREFIX),
    ),
  }));

  out = replaceValues(out, WEB_USERINFO, ([, head, user]) => ({
    head,
    value: user,
    mask: masked("url-password", true),
  }));

  out = replaceValues(out, CURL_USER, ([, head, pw]) => ({
    head,
    value: pw,
    mask: masked("url-password", true),
  }));

  out = replaceValues(out, patterns.jsonPair, ([all, head, key]) =>
    named("secret-field", head, key, all.slice(head.length)),
  );

  out = replaceValues(out, patterns.assign, ([, head, value]) =>
    named("secret-variable", head, head.slice(0, -1), value),
  );

  out = replaceValues(out, PS_ENV_ASSIGN, ([, head, a, b, value]) =>
    named("secret-variable", head, a || b, value),
  );
  for (const re of [PS_SET_ENV, SETX]) {
    out = replaceValues(out, re, ([, head, name, value]) =>
      named("secret-variable", head, name, value),
    );
  }

  out = replaceValues(out, patterns.flag, ([, flag, sep, value]) =>
    named("secret-flag", `${flag}${sep}`, flag.slice(2), value),
  );

  out = replaceValues(out, QUERY, ([, lead, name, value]) =>
    named("secret-query", `${lead}${name}=`, name, value),
  );

  out = maskWithRuleSet(out, seen);

  return { text: out, kinds };
}

/** Mask what the shared at-rest rule set finds in text the passes above left. */
function maskWithRuleSet(text: string, seen: (kind: string) => void): string {
  const findings = scanText(text, "at-rest");
  let out = "";
  let at = 0;
  for (const f of findings) {
    // Never mask a mask: the passes above already did their part.
    if (text.slice(f.start, f.end).includes("«")) continue;
    const end = maskableEnd(text, f.start, f.end);
    if (end === f.start) continue;
    out += text.slice(at, f.start) + mark(f.kind);
    at = end;
    seen(f.kind);
  }
  return out + text.slice(at);
}

/**
 * Clip text that is already masked. A cut never lands inside a masked span:
 * if it would, it moves back to the start of that span.
 */
export function clipMasked(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = max;
  const open = text.lastIndexOf("«", cut - 1);
  const close = text.lastIndexOf("»", cut - 1);
  if (open > close) cut = open;
  return `${text.slice(0, cut)} [cut]`;
}

/** SHA-256 of masked text. Never hash the raw text: a hash of a low-entropy secret can be guessed. */
export function hashMasked(masked: string): string {
  return sha256Hex(masked);
}

/** Mask, then clip, then hash the masked full text: what a call's arguments become in a record. */
export function maskForAudit(
  text: string,
  max: number,
): { masked: string; hash: string; length: number; kinds: string[] } {
  const { text: full, kinds } = maskText(text);
  return {
    masked: clipMasked(full, max),
    hash: hashMasked(full),
    length: text.length,
    kinds,
  };
}

/** Masked strings by input, so a history polled over and over is scanned once. */
const DEEP_CACHE = new Map<string, string>();
const DEEP_CACHE_MAX = 4000;

function maskCached(text: string): string {
  const key = `${masksSecrets() ? 1 : 0}${showsWholeCommand() ? 1 : 0}${text}`;
  const hit = DEEP_CACHE.get(key);
  if (hit !== undefined) return hit;
  const out = maskText(text).text;
  if (text.length <= 20000) {
    if (DEEP_CACHE.size >= DEEP_CACHE_MAX) DEEP_CACHE.clear();
    DEEP_CACHE.set(key, out);
  }
  return out;
}

/** Mask every string in a JSON-like value (a second pass the writer applies). */
export function maskDeep<T>(value: T): T {
  if (typeof value === "string") return maskCached(value) as unknown as T;
  if (Array.isArray(value))
    return value.map((v) => maskDeep(v)) as unknown as T;
  if (value && typeof value === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      o[k] = maskDeep(v);
    }
    return o as T;
  }
  return value;
}
