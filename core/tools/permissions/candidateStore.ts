/**
 * How the candidates of one command are kept (candidates.ts).
 *
 * A rule is tried against every suffix of a command's words. Written out, the
 * suffixes of n words are n²/2 words, so they are kept as a start in one
 * shared string and written out only when a check reads them. A small command
 * is written out whole. A large one is written out where the check asking
 * says a suffix starting with that word can matter to it (`SuffixGate`): a
 * check that looks a program up by the first word has nothing to find in the
 * other suffixes, and every word is still in a longer candidate it does read.
 * What still does not fit is `tooLarge`, and the check then asks the person.
 */

import { COMMAND_LIMITS } from "./commandLimits";

let passedSize = false;

/** Some check could not read all of a command since the last call of this. */
export function takePassedSize(): boolean {
  const was = passedSize;
  passedSize = false;
  return was;
}

export function notePassedSize(): void {
  passedSize = true;
}

/** The reason a check gives when it could not read the whole command. */
export const TOO_LARGE = "a command too large to check";

/**
 * Some of the scanners read on from every bracket they meet, or from every
 * `=` in a word, so their time grows with the square of those. A command with
 * more than this many is not read at all.
 */
export function tooNestedToRead(command: string): boolean {
  let brackets = 0;
  let equals = 0;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "(" || c === "{") {
      if (++brackets > COMMAND_LIMITS.openers) return true;
    } else if (c === "=") {
      if (++equals > COMMAND_LIMITS.openers) return true;
    } else if (c === " " || c === "\n" || c === "\t") {
      equals = 0;
    }
  }
  return false;
}

/** One part's words after quote removal, joined, and where each one starts. */
export interface WordRun {
  text: string;
  starts: number[];
}

export function wordRun(words: string[]): WordRun {
  const starts: number[] = [];
  let at = 0;
  for (const w of words) {
    starts.push(at);
    at += w.length + 1;
  }
  return { text: words.join(" "), starts };
}

export interface Suffix {
  run: WordRun;
  /** The first word as this reading names it */
  head: string;
  /** The index of the first word after `head` */
  from: number;
  /** The word `head` was read from, after quote removal */
  word: string;
  /** Words were left out after `head` (`git -C x push` read as `git push`) */
  rewritten: boolean;
  /** It starts at the first word of its part: always written out */
  first: boolean;
}

export interface SuffixStart {
  head: string;
  word: string;
  /** Nothing follows the head */
  alone: boolean;
  rewritten: boolean;
  /** The first `length` characters of the suffix */
  startOfText(length: number): string;
}

/** Whether a suffix that starts like this can change what a check answers. */
export type SuffixGate = (start: SuffixStart) => boolean;

export type Entry = string | Suffix;

const lengthOf = (s: Suffix) =>
  s.head.length +
  (s.from < s.run.starts.length
    ? 1 + s.run.text.length - s.run.starts[s.from]
    : 0);

const textOf = (s: Suffix) =>
  s.from < s.run.starts.length
    ? `${s.head} ${s.run.text.slice(s.run.starts[s.from])}`
    : s.head;

function startOf(s: Suffix): SuffixStart {
  const alone = s.from >= s.run.starts.length;
  return {
    head: s.head,
    word: s.word,
    alone,
    rewritten: s.rewritten,
    startOfText: (length) => {
      if (alone) return s.head.slice(0, length);
      const at = s.run.starts[s.from];
      return `${s.head} ${s.run.text.slice(at, at + length)}`.slice(0, length);
    },
  };
}

/** A head holding a blank or a separator is not one word to any check. */
const ODD_HEAD = /[\s;&|]/;

export interface WrittenCandidates {
  list: string[];
  /** The first words of the suffixes that were not written out */
  heads: string[];
  /** Some suffix a check asked for did not fit */
  tooLarge: boolean;
}

export function writeCandidates(
  entries: readonly Entry[],
  gate: SuffixGate | undefined,
): WrittenCandidates {
  let all = 0;
  for (const e of entries) if (typeof e !== "string") all += lengthOf(e);
  const whole = all <= COMMAND_LIMITS.fullChars;
  const out = new Set<string>();
  const heads = new Set<string>();
  let written = 0;
  let tooLarge = false;
  for (const e of entries) {
    if (typeof e === "string") {
      out.add(e);
    } else if (whole) {
      out.add(textOf(e));
    } else if (
      !e.first &&
      gate &&
      !ODD_HEAD.test(e.head) &&
      !gate(startOf(e))
    ) {
      heads.add(e.head);
    } else if (written + lengthOf(e) > COMMAND_LIMITS.gatedChars) {
      tooLarge = true;
      heads.add(e.head);
    } else {
      const text = textOf(e);
      if (!out.has(text)) written += text.length;
      out.add(text);
    }
  }
  return { list: [...out], heads: [...heads], tooLarge };
}

/** The gate for a check that looks a program up by the first word. */
export const programGate =
  (wanted: (program: string, start: SuffixStart) => boolean): SuffixGate =>
  (start) => {
    // The same quotes and brackets the checks strip from a word
    const word = start.head.replace(/^[<>&|'"({]+|['")}]+$/g, "");
    const base = word.split(/[\\/]/).pop() ?? word;
    return wanted(
      base.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, ""),
      start,
    );
  };

export const anyGate =
  (...gates: SuffixGate[]): SuffixGate =>
  (start) =>
    gates.some((g) => g(start));
