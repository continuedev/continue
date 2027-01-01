/**
 * Finds advice to do the same thing again in text a model reads after a
 * failure. The owner's rule: never tell the agent to repeat a call unless
 * something detects the repeat and acts on it, or the harness changed
 * something that makes another outcome likely and the text says what. "Send
 * the same call again" taught models to loop; the failure texts now say what
 * to do differently (core/edit/editFailure.ts, core/util/truncatedJson.ts).
 *
 * Used by the tests that hold every failure-path text to that rule
 * (core/edit/noRepeatAdvice.vitest.ts and the CLI's). A sentence is flagged
 * when it tells the reader to repeat, and passes when it forbids repeating,
 * says a repeat is futile, or is on the explicit allow-list below with the
 * reason it is not a plain repeat.
 */

/** Words that tell the reader to do it again. */
const REPEAT = [
  /\b(send|resend|call|run|try|retry|repeat|issue|redo|fetch|submit|make)\b[^.;:]{0,40}\bagain\b/i,
  /\bre-?(send|submit|attempt|issue)\b/i,
  /\bretry\b/i,
  /\btry once more\b/i,
  /\bsame (call|edit|command|request|arguments)\b/i,
];

/** A sentence that forbids the repeat, or says it cannot help. */
const NOT_ADVICE = [
  // forbids it: the negation comes before the repeat
  /\b(do not|don't|never|no need to)\b[^.]*\b(again|retry|resend|repeat|same)\b/i,
  /^not \w+ again\b/i,
  // says it is futile
  /\b(will|would|cannot|can't|does) not (fail|be refused|change|help|get|return|work)\b/i,
  /\bwill (fail|be refused)\b/i,
  /\b(returns|gets|fails|loops|is refused|are refused) the same\b/i,
  /\bfails? the same way\b/i,
  /\balready failed\b/i,
  /\bgot the same\b/i,
  /\b(was|were) not run\b/i,
  // the repeat notices say what was repeated
  /\bidentical\b/i,
];

/**
 * Sentences that do say "again" and are not a plain repeat, each with why.
 * A new one is added here on purpose, with its reason, or not at all.
 */
export const REPEAT_ADVICE_ALLOWED: readonly { text: RegExp; why: string }[] = [
  {
    text: /Wait until .* before fetching it again/,
    why: "rate-limited: the site's Retry-After says when; the time is the change",
  },
  {
    text: /Try again in .*, or use what you already have/,
    why: "host-limit: the session's own per-host window, which the harness enforces and counts",
  },
  {
    text: /Fetch the URL again; that does not count as a repeat/,
    why: "expired: the stored copy was evicted, so a fetch returns content the session no longer has",
  },
  {
    text: /Sending it again, or a small rewrite of it, will be refused the same way/,
    why: "core repeat guard: says a repeat is futile",
  },
  {
    text: /before the command, in the same call/,
    why: "commandLint: 'the same call' is where to put an environment variable, not a repeat",
  },
];

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The sentences of `text` that advise repeating, or [] when there are none. */
export function repeatAdvice(text: string): string[] {
  return sentences(text).filter(
    (s) =>
      REPEAT.some((r) => r.test(s)) &&
      !NOT_ADVICE.some((r) => r.test(s)) &&
      !REPEAT_ADVICE_ALLOWED.some((a) => a.text.test(s)),
  );
}

/**
 * The string and template literals of a TypeScript source, comments left
 * out: the text a module can hand a model. Approximate (a template's nested
 * expressions are kept as they are), which is enough to read its sentences.
 */
export function sourceLiterals(source: string): string[] {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .map((line) => line.replace(/\s\/\/\s.*$/, ""))
    .join("\n")
    // A template's expressions hold quotes of their own; they read as a word
    .replace(/\$\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}/g, "X");
  const out: string[] = [];
  const literal = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
  for (const m of code.matchAll(literal)) {
    const body = m[0].slice(1, -1);
    // Prose, not the code the scan picks up between two strings
    if (
      /[a-z]{3,}\s+[a-z]{3,}/i.test(body) &&
      !/[=;]\s*$|=>|: \w+\[|=\s*\{|<\w+</m.test(body)
    ) {
      out.push(body);
    }
  }
  return out;
}
