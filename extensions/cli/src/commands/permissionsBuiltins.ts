import type {
  AreaReport,
  BuiltinProtection,
} from "core/tools/permissions/effectiveRules.js";
import { PRESET_FREE_RULES } from "core/tools/permissions/policy.js";

/** "on, default", "off - loosened, set in your permissions.yaml". */
function switchState(b: BuiltinProtection): string {
  // A rule no preset sets (opt-in, or only a note on a result) loosens nothing
  const state = b.on
    ? "on"
    : PRESET_FREE_RULES.has(b.id)
      ? "off"
      : "off - loosened";
  const where =
    b.setBy === "default" ? "default" : "set in your permissions.yaml";
  return `${state}, ${where}`;
}

/**
 * The built-in rules of one area for `continuous permissions list`: each rule's
 * id, its switch, what it asks about, and the exact-command Always rules that
 * exempt a command from it (ROADMAP B55, B60).
 */
export function printBuiltins(
  builtins: AreaReport["builtins"],
  out: (line: string) => void,
): void {
  if (builtins.length === 0) return;
  out(
    "  Built-in rules (switch: builtin.<id> in permissions.yaml; a workspace file cannot switch them)",
  );
  for (const b of builtins) {
    out(`    ${b.id} [${switchState(b)}] ${b.label}`);
    out(`        ${b.description}`);
    for (const rule of b.exemptedBy ?? []) {
      out(`        exempts ${b.id}: ${rule}`);
    }
  }
}
