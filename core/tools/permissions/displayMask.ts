import { maskText, type MaskOptions } from "./audit/mask";
import { masksSecrets } from "./maskSecrets";
import { showsWholeCommand } from "./audit/commandBoundaries";
import { maskAssignmentValues } from "./envMask";
import {
  genericSecretName,
  isSecretFieldName,
  looksLikeCredential,
  secretItems,
  secretMembers,
} from "./secretFields";

/**
 * What a person is shown of a command or of a tool call's arguments, in an
 * approval card, a prompt, a title or a "try a call" result: the value of an
 * environment variable assignment is hidden when the variable is named like a
 * secret or the value has the shape of a credential (`maskAssignmentValues`),
 * and every other credential shape the shared masker knows is hidden too
 * (`maskText`). The variable NAME stays visible.
 *
 * Display only. The tool is always called with the real arguments; nothing
 * here may feed a rule, a decision, the clipboard of a copy for running, or
 * the call itself. Idempotent, and pure, so the GUI bundles it.
 */
export function maskCommandForDisplay(
  text: string,
  options?: MaskOptions,
): string {
  if (!text || !masksSecrets()) return text;
  return maskText(maskAssignmentValues(text), options).text;
}

const CACHE = new Map<string, string>();
const CACHE_MAX = 2000;

function cached(text: string): string {
  const key = `${masksSecrets() ? 1 : 0}${showsWholeCommand() ? 1 : 0}${text}`;
  const hit = CACHE.get(key);
  if (hit !== undefined) return hit;
  const out = maskCommandForDisplay(text);
  if (text.length <= 20000) {
    if (CACHE.size >= CACHE_MAX) CACHE.clear();
    CACHE.set(key, out);
  }
  return out;
}

/**
 * A copy of a JSON-like value with every string run through
 * `maskCommandForDisplay`. The input is not changed.
 */
export function maskArgsForDisplay<T>(value: T): T {
  if (typeof value === "string") return cached(value) as unknown as T;
  if (Array.isArray(value)) {
    return value.map((v) => maskArgsForDisplay(v)) as unknown as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = maskArgsForDisplay(v);
    }
    return out as T;
  }
  return value;
}

/** What stands for the value of an argument whose name says it is a secret. */
export const MASKED_FIELD = "«masked:secret-field»";

/**
 * A leaf of a secret field: hidden, a number too. Nothing to show stays, and
 * so does a boolean, which is never a credential.
 */
function hidden(value: unknown): unknown {
  if (value === null || value === undefined || value === "") return value;
  if (typeof value === "boolean") return value;
  if (typeof value === "string" && value.startsWith("\u00abmasked:"))
    return value;
  return MASKED_FIELD;
}

/** `generic` is the bare name (`key`, `session`) the value sits under. */
function walk(
  value: unknown,
  secret: boolean,
  generic: string | undefined,
  options: MaskOptions | undefined,
): unknown {
  if (Array.isArray(value)) {
    const flags = secretItems(value);
    return value.map((v, i) => walk(v, secret || flags[i], generic, options));
  }
  if (value && typeof value === "object") {
    const members = Object.entries(value as Record<string, unknown>);
    const flags = secretMembers(members);
    // fromEntries defines the property, so a field named __proto__ stays one
    return Object.fromEntries(
      members.map(([k, v], i) => [
        k,
        walk(v, secret || flags[i], genericSecretName(k) ?? generic, options),
      ]),
    );
  }
  if (secret) return hidden(value);
  if (typeof value !== "string") return value;
  if (generic && looksLikeCredential(generic, value)) return hidden(value);
  return options?.open ? maskCommandForDisplay(value, options) : cached(value);
}

/**
 * What a person is shown of a tool call's arguments: `maskArgsForDisplay`,
 * also hiding everything under a name that says it is a secret
 * (`secretFields.ts`): strings, numbers, and every leaf of an object or a
 * list. The shape and the names are kept. Every view a person reads goes
 * through this one, or through `maskJsonTextForDisplay` for their text.
 */
export function maskNamedForDisplay<T>(
  value: T,
  name = "",
  options?: MaskOptions,
): T {
  if (!masksSecrets()) return value;
  return walk(
    value,
    isSecretFieldName(name, value),
    genericSecretName(name),
    options,
  ) as T;
}
