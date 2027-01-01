import { isSecretName } from "../../util/secretScan/secretNames";
import { replaceValues, type SecretMatch } from "./audit/commandBoundaries";
import { maskText, PS_ENV_ASSIGN, PS_SET_ENV, SETX } from "./audit/mask";
import { looksSecret } from "./secretCommands";

/**
 * The command as a person reads it in a prompt or a refusal: the value of an
 * environment variable assignment is replaced when the variable is named like a
 * secret (`API_KEY`, `GITHUB_TOKEN`, `AWS_*`) or the value itself has the shape
 * of a credential. The NAME stays, so the person sees what is being set and
 * never the secret. The same masker as the audit trail decides the shapes
 * (`maskText`), so a key never shows in one place and hides in another.
 *
 * Display only: the command that runs, and the text every rule reads, is the
 * original. A command with nothing to hide comes back unchanged.
 */
const MASK = "«masked:secret-variable»";

/** `NAME=value` and `NAME+=value` in a POSIX command or a cmd `set`: value quoted or bare. */
const POSIX_ASSIGN =
  /(^|[\s;&|({]|\bset\s+"?|\bexport\s+)([A-Za-z_][A-Za-z0-9_]*)(\+?=)("(?:[^"\\]|\\.)*"|'[^']*'|[^\s;&|)"']+)/gi;

function shouldMask(name: string, value: string): boolean {
  if (value.includes("«masked:")) return false;
  const bare = value.replace(/^(["'])([\s\S]*)\1$/, "$2");
  return (
    isSecretName(name) || looksSecret(name) || maskText(bare).kinds.length > 0
  );
}

function read(head: string, name: string, value: string): SecretMatch {
  return {
    head,
    value,
    mask: () => (shouldMask(name, value) ? MASK : undefined),
  };
}

/** The command with the values of secret-looking assignments masked. */
export function maskAssignmentValues(command: string): string {
  let out = replaceValues(command, POSIX_ASSIGN, ([, lead, name, op, value]) =>
    read(`${lead}${name}${op}`, name, value),
  );
  out = replaceValues(out, PS_ENV_ASSIGN, ([, head, a, b, value]) =>
    read(head, a || b, value),
  );
  for (const re of [PS_SET_ENV, SETX]) {
    out = replaceValues(out, re, ([, head, name, value]) =>
      read(head, name, value),
    );
  }
  return out;
}
