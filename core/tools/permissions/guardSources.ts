import type { DecisionSource } from "./decide";

/**
 * Whether an ask with this source is a built-in guard's, which only a person
 * can answer, or an ordinary one (the person's own rule or level, or the
 * tool's setting). A surface whose usual ask is something else, such as the
 * editor's diff review, asks up front for a guard. Every source is listed, so
 * a new one does not type check until it is classified.
 */
const SOURCE_KIND: Record<DecisionSource, "guard" | "ordinary"> = {
  "protected-path": "guard",
  floor: "guard",
  "safety-floor": "guard",
  "tainted-session": "guard",
  "secret-egress": "guard",
  "web-secret": "guard",
  "shell-hint": "guard",
  "plan-mode": "guard",
  "deny-rule": "ordinary",
  "ask-rule": "ordinary",
  "allow-rule": "ordinary",
  permissive: "ordinary",
  idgaf: "ordinary",
  "trusted-host": "ordinary",
  manual: "ordinary",
  "tool-setting": "ordinary",
  default: "ordinary",
};

/** A source that is missing or not in the table counts as a guard. */
export function isGuardSource(source: string | undefined): boolean {
  return SOURCE_KIND[source as DecisionSource] !== "ordinary";
}
