// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
/**
 * Global configuration for tools system.
 * This stores command-line flags that affect tool availability.
 */

let betaSubagentToolEnabled = false;

export function setBetaSubagentToolEnabled(enabled: boolean): void {
  betaSubagentToolEnabled = enabled;
}

export function isBetaSubagentToolEnabled(): boolean {
  return betaSubagentToolEnabled;
}
