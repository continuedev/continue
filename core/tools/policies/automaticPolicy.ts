import { ToolPolicy } from "@continuedev/terminal-security";

/**
 * Decides whether a per-call check may downgrade a tool the user set to
 * "Automatic" back to asking for permission.
 *
 * @param basePolicy - The policy from user settings or the tool definition
 * @param evaluatedPolicy - The policy after the tool's per-call checks
 * @param skipAutomaticToolChecks - Whether the user opted out of those prompts
 * @returns The policy to apply. "disabled" is always preserved.
 */
export function resolveAutomaticPolicy(
  basePolicy: ToolPolicy,
  evaluatedPolicy: ToolPolicy,
  skipAutomaticToolChecks: boolean,
): ToolPolicy {
  if (
    skipAutomaticToolChecks &&
    basePolicy === "allowedWithoutPermission" &&
    evaluatedPolicy === "allowedWithPermission"
  ) {
    return "allowedWithoutPermission";
  }
  return evaluatedPolicy;
}
