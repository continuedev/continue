/**
 * The result text for a search that ripgrep refused (exit code 2).
 *
 * Exit 2 covers any error, not only a bad pattern. It used to be reported as
 * "an invalid regex pattern" every time, so a search that failed for another
 * reason (a file ripgrep could not open) sent the model rewriting a correct
 * regex. The reason is now ripgrep's own first line. A failed search stays an
 * error: the text names the failure and does not tell the model to rewrite
 * the query.
 */

/** Words ripgrep uses when it rejects the pattern itself. */
const PATTERN_ERROR =
  /regex parse error|error parsing regex|unrecognized escape|unclosed group|unopened group|repetition operator|look-around|backreferences? (?:are )?not supported|unclosed character class/i;

export function isPatternError(errorMessage: string): boolean {
  return PATTERN_ERROR.test(errorMessage);
}

export function searchFailureText(
  rawQuery: string,
  query: string,
  errorMessage: string,
): string {
  const queries =
    rawQuery === query
      ? `Query: ${rawQuery}`
      : `Original query: ${rawQuery}\nProcessed query: ${query}`;
  if (isPatternError(errorMessage)) {
    return `The search failed because the pattern is not a valid regex.\n\n${queries}\n\nError: ${errorMessage}`;
  }
  return `The search could not run.\n\n${queries}\n\nError: ${errorMessage}\n\nThe pattern was not reported as invalid, so it is probably fine. Read the error above.`;
}
