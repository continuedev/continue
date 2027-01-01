import { maskCommandForDisplay, MASKED_FIELD } from "./displayMask";
import {
  genericSecretName,
  isSecretFieldName,
  looksLikeCredential,
  secretItems,
  secretMembers,
} from "./secretFields";

/**
 * The text of a call's arguments as a person is shown it: the same text, with
 * what `maskNamedForDisplay` hides replaced in place. It reads the text
 * itself rather than a parsed value, so the spacing and repeated keys are
 * kept, and a text that stops part-way (a call still streaming, or cut off)
 * or is not quite JSON is hidden just the same: a secret field's value is
 * hidden from its first character.
 */

interface Node {
  /** "stray": what a secret member's value is when it is not one value */
  kind: "object" | "array" | "string" | "literal" | "stray";
  start: number;
  end: number;
  /** A string's closing quote, or a container's bracket, has arrived */
  complete: boolean;
  text: string;
  members?: [Node, Node | undefined][];
  items?: Node[];
}

const MAX_DEPTH = 100;

function decode(body: string): string {
  // A cut can land inside an escape
  const whole = body.replace(/(?<!\\)((?:\\\\)*)\\(u[0-9a-fA-F]{0,3})?$/, "$1");
  try {
    return JSON.parse(`"${whole}"`);
  } catch {
    return body;
  }
}

/** A forgiving reader: it never throws, and `irregular` says it had to guess. */
class Reader {
  at = 0;
  irregular = false;
  /** How many members with a secret name are being read */
  private underSecret = 0;

  constructor(private readonly raw: string) {}

  skip(commas = false): void {
    while (
      this.at < this.raw.length &&
      (/\s/.test(this.raw[this.at]) || (commas && this.raw[this.at] === ","))
    ) {
      this.at++;
    }
  }

  done(): boolean {
    return this.at >= this.raw.length;
  }

  value(depth: number): Node {
    this.skip();
    const start = this.at;
    const ch = this.raw[start];
    if (depth < MAX_DEPTH && ch === "{") return this.object(depth);
    if (depth < MAX_DEPTH && ch === "[") return this.array(depth);
    if (ch === '"' || ch === "'") return this.string(ch);
    if (depth >= MAX_DEPTH) this.at = this.raw.length;
    else {
      while (!this.done() && !/[,:{}[\]\s"']/.test(this.raw[this.at]))
        this.at++;
      // A stray bracket or colon: step over it
      if (this.at === start && !this.done()) this.at++;
    }
    const text = this.raw.slice(start, this.at);
    if (!/^(true|false|null|-?\d[\d.eE+-]*)?$/.test(text) && !this.done()) {
      this.irregular = true;
    }
    return { kind: "literal", start, end: this.at, complete: true, text };
  }

  private string(quote: string): Node {
    const start = this.at++;
    while (!this.done() && this.raw[this.at] !== quote) {
      this.at += this.raw[this.at] === "\\" ? 2 : 1;
    }
    const complete = !this.done();
    const body = this.raw.slice(start + 1, this.at);
    this.at = Math.min(this.at + 1, this.raw.length);
    if (quote === "'") this.irregular = true;
    return {
      kind: "string",
      start,
      end: this.at,
      complete,
      text: decode(body),
    };
  }

  private object(depth: number): Node {
    const start = this.at++;
    const members: [Node, Node | undefined][] = [];
    let complete = false;
    for (;;) {
      this.skip(true);
      if (this.done()) break;
      if (this.raw[this.at] === "}") {
        this.at++;
        complete = true;
        break;
      }
      const key = this.value(depth + 1);
      if (key.kind !== "string") this.irregular = true;
      this.skip();
      if (this.raw[this.at] === ":") this.at++;
      else if (!this.done()) this.irregular = true;
      this.skip();
      const next = this.raw[this.at];
      const value =
        this.done() || next === "}" || next === ","
          ? undefined
          : this.member(key.text, depth);
      members.push([key, value]);
    }
    return {
      kind: "object",
      start,
      end: this.at,
      complete,
      text: "",
      members,
    };
  }

  private member(name: string, depth: number): Node {
    // A bare generic name is judged with its text, so not here
    const secret = isSecretFieldName(name, "") ? 1 : 0;
    this.underSecret += secret;
    const value = this.withStray(name, this.value(depth + 1));
    this.underSecret -= secret;
    return value;
  }

  /**
   * A comment or a stray token between a secret name and its value leaves the
   * value to be read as the next name. Take all of it, up to the next member,
   * as the value.
   */
  private withStray(name: string, value: Node): Node {
    if (!value.complete) return value;
    const rest = this.raw.slice(value.start, this.memberEnd(value.start));
    const end = value.start + rest.trimEnd().length;
    if (end <= value.end) return value;
    if (!this.underSecret && !isSecretFieldName(name, rest)) return value;
    this.irregular = true;
    this.at = end;
    return { kind: "stray", start: value.start, end, complete: true, text: "" };
  }

  /**
   * Where the member that starts at `from` ends: the next comma or bracket
   * that is not inside a string, a comment or brackets, or the next name.
   */
  private memberEnd(from: number): number {
    const token =
      /"(?:[^"\\]|\\.)*"?(\s*:)?|'(?:[^'\\]|\\.)*'?|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|[{}[\],]/g;
    token.lastIndex = from;
    let depth = 0;
    for (let m = token.exec(this.raw); m; m = token.exec(this.raw)) {
      if (m[0] === "{" || m[0] === "[") depth++;
      else if (m[0] === "}" || m[0] === "]") {
        if (depth === 0) return m.index;
        depth--;
      } else if (depth === 0 && (m[0] === "," || (m[1] && m.index > from))) {
        return m.index;
      }
    }
    return this.raw.length;
  }

  private array(depth: number): Node {
    const start = this.at++;
    const items: Node[] = [];
    let complete = false;
    for (;;) {
      this.skip(true);
      if (this.done()) break;
      if (this.raw[this.at] === "]") {
        this.at++;
        complete = true;
        break;
      }
      items.push(this.value(depth + 1));
    }
    return { kind: "array", start, end: this.at, complete, text: "", items };
  }
}

/** A node's plain value, as far as the rules about its siblings need it. */
function plain(node: Node | undefined): unknown {
  if (!node) return undefined;
  if (node.kind === "string") return node.text;
  if (node.kind === "literal") {
    return /^-?\d/.test(node.text) ? Number(node.text) : node.text;
  }
  return node.kind === "array" ? [] : {};
}

type Replacement = { start: number; end: number; text: string };

function replacements(
  node: Node,
  secret: boolean,
  generic: string | undefined,
  out: Replacement[],
): void {
  const put = (shown: string) => {
    // A string still open stays open
    const text =
      node.kind === "string" && !node.complete ? shown.slice(0, -1) : shown;
    out.push({ start: node.start, end: node.end, text });
  };
  if (node.kind === "object") {
    const flags = secretMembers(
      node.members!.map(([k, v]) => [k.text, plain(v)] as const),
    );
    node.members!.forEach(([key, value], i) => {
      replacements(key, false, undefined, out);
      if (!value) return;
      replacements(
        value,
        secret || flags[i],
        genericSecretName(key.text) ?? generic,
        out,
      );
    });
  } else if (node.kind === "array") {
    const flags = secretItems(node.items!.map(plain));
    node.items!.forEach((v, i) =>
      replacements(v, secret || flags[i], generic, out),
    );
  } else if (node.kind === "stray") {
    put(JSON.stringify(MASKED_FIELD));
  } else if (node.kind === "string") {
    const hide =
      secret || (!!generic && looksLikeCredential(generic, node.text));
    if (hide) {
      if (node.text && !node.text.startsWith("\u00abmasked:")) {
        put(JSON.stringify(MASKED_FIELD));
      }
    } else {
      const masked = maskCommandForDisplay(node.text, { open: !node.complete });
      if (masked !== node.text) put(JSON.stringify(masked));
    }
  } else if (node.text && !/^(null|true|false)$/.test(node.text)) {
    if (secret) put(JSON.stringify(MASKED_FIELD));
    else {
      const masked = maskCommandForDisplay(node.text);
      if (masked !== node.text) put(masked);
    }
  }
}

export function maskJsonTextForDisplay(raw: string): string {
  if (!/^\s*[{["]/.test(raw)) return maskCommandForDisplay(raw);
  const reader = new Reader(raw);
  const found: Replacement[] = [];
  let values = 0;
  while (!reader.done()) {
    replacements(reader.value(0), false, undefined, found);
    values++;
    reader.skip(true);
  }
  let out = "";
  let at = 0;
  for (const r of found) {
    out += raw.slice(at, r.start) + r.text;
    at = r.end;
  }
  out += raw.slice(at);
  // Text that is not one JSON value is also read as plain text
  return reader.irregular || values > 1 ? maskCommandForDisplay(out) : out;
}
