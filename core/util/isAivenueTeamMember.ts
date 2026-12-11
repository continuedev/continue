/**
 * Utility to check if a user is a Aivenue team member
 */
export function isAivenueTeamMember(email?: string): boolean {
  if (!email) return false;
  return email.endsWith("@aivenue.dev");
}
