/**
 * Where a mask must stop. A masked span replaces text the person approving a
 * command would read, so it may not reach past the point where a shell would
 * start another command. The shell that will read the text is not known here,
 * so it is read three ways (POSIX, PowerShell, cmd) and a boundary in any of
 * them counts: where the quoting is ambiguous, the text is shown.
 *
 * Pure, so the GUI bundles it.
 */

/**
 * The person's `show-whole-command` switch. Pure code cannot read it, so each
 * process says where it is: the chat page from its store, Node processes from
 * permissions.yaml (`secretSwitch.ts`). Until then it is on, its default.
 */
let showWhole: () => boolean = () => true;

export function setShowWholeCommandSource(source: () => boolean): void {
  showWhole = source;
}

/** On: a mask stops at a command boundary. Off: the whole value is masked. */
export function showsWholeCommand(): boolean {
  return showWhole();
}

/** POSIX: `'` is literal, `\` escapes, and `$(` and backticks run inside `"` */
function posix(text: string, out: Set<number>): void {
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === "'") {
      if (c === "'") quote = "";
    } else if (c === "\\") {
      i++;
    } else if (c === "`" || (c === "$" && text[i + 1] === "(")) {
      out.add(i);
    } else if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (";&|\n\r(<>".includes(c)) {
      out.add(i);
    }
  }
}

/** PowerShell: a backtick escapes, a doubled quote is a quote, `$(` runs inside `"` */
function powershell(text: string, out: Set<number>): void {
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "`" && quote !== "'") {
      i++;
    } else if (quote) {
      if (c === quote) {
        if (text[i + 1] === quote) i++;
        else quote = "";
      } else if (quote === '"' && c === "$" && text[i + 1] === "(") {
        out.add(i);
      }
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === "$" && text[i + 1] === "(") {
      out.add(i);
    } else if (";&|\n\r(<>".includes(c)) {
      out.add(i);
    }
  }
}

/** cmd: only `"` quotes, `^` escapes, and a line ends whatever was open */
function cmd(text: string, out: Set<number>): void {
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\n" || c === "\r") {
      quoted = false;
      out.add(i);
    } else if (c === '"') {
      quoted = !quoted;
    } else if (quoted) {
      continue;
    } else if (c === "^") {
      i++;
    } else if (c === "&" || c === "|") {
      out.add(i);
    }
  }
}

/** The last text read, so several findings in one text scan it once */
let last: { text: string; stops: number[] } = { text: "", stops: [] };

function boundaries(text: string): number[] {
  if (text !== last.text) {
    const out = new Set<number>();
    posix(text, out);
    powershell(text, out);
    cmd(text, out);
    last = { text, stops: [...out].sort((a, b) => a - b) };
  }
  return last.stops;
}

export interface SecretMatch {
  /** The part of the match before the value */
  head: string;
  /** The value as written, quotes included */
  value: string;
  /** What stands for it, or undefined when it is not a secret */
  mask: () => string | undefined;
}

/**
 * Replace the values `pattern` finds. A value with a command boundary inside is
 * not one value to every shell: only what stands before the boundary (and
 * before a quote of the other kind, which may close an outer string) is
 * masked, and the search goes on right after it, so nothing the refused span
 * covered is skipped.
 */
export function replaceValues(
  text: string,
  pattern: RegExp,
  read: (match: string[]) => SecretMatch,
): string {
  const re = new RegExp(pattern.source, pattern.flags);
  let out = "";
  let at = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const { head, value, mask } = read(Array.from(m, (g) => g ?? ""));
    const start = m.index + head.length;
    const end = start + value.length;
    const quote = value[0] === '"' || value[0] === "'" ? value[0] : "";
    const stop = showWhole()
      ? boundaries(text).find((s) => s >= start && s < end)
      : undefined;
    if (stop === undefined) {
      const masked = mask();
      if (masked === undefined) continue;
      out += text.slice(at, start) + quote + masked + quote;
      at = end;
      continue;
    }
    const from = start + quote.length;
    let piece = text.slice(from, Math.max(from, stop));
    if (quote) piece = piece.split(quote === '"' ? "'" : '"')[0];
    piece = piece.trimEnd();
    const masked = piece ? mask() : undefined;
    if (masked !== undefined) {
      out += text.slice(at, start) + quote + masked;
      at = from + piece.length;
    }
    re.lastIndex = masked !== undefined ? at : start + 1;
  }
  return out + text.slice(at);
}

/** How much of `text[start, end)` may be masked: up to the first boundary. */
export function maskableEnd(text: string, start: number, end: number): number {
  if (!showWhole()) return end;
  return boundaries(text).find((s) => s >= start && s < end) ?? end;
}
