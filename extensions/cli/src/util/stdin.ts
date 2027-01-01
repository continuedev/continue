// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import * as fs from "fs";

import { hasSuppliedPrompt, isHeadlessMode } from "./cli.js";

/**
 * Reads input from stdin if available (when data is piped in)
 * Returns null if stdin is a TTY (interactive terminal) or if no data available
 */
export function readStdinSync(): string | null {
  try {
    // In test environments, don't attempt to read stdin to avoid hanging
    // But allow CI environments to read stdin when it's clearly piped
    if (
      process.env.NODE_ENV === "test" ||
      process.env.VITEST === "true" ||
      process.env.JEST_WORKER_ID !== undefined ||
      process.env.CONTINUE_CLI_TEST === "true"
    ) {
      return null;
    }

    // Skip stdin reading in headless mode when a prompt is supplied
    // This prevents blocking on TTY-less environments (like VSCode/IntelliJ terminal tools)
    if (isHeadlessMode() && hasSuppliedPrompt()) {
      return null;
    }

    // Special handling for CI environments - allow reading if stdin is clearly not a TTY
    if (process.env.CI === "true" && process.stdin.isTTY) {
      return null;
    }

    // In TTY-less environments (Docker, CI, VSCode/IntelliJ terminal tools),
    // attempting to read stdin can hang or fail
    // Only attempt to read if we're confident there's piped input
    if (process.env.FORCE_NO_TTY === "true") {
      return null;
    }

    // Check if stdin is a TTY (interactive terminal)
    if (process.stdin.isTTY) {
      // Definitely a TTY, don't read
      return null;
    }

    // isTTY が false / undefined の場合はパイプ入力の可能性が高い。
    // 読めない場合（EAGAIN, EWOULDBLOCK など）は入力なしとして扱う。
    try {
      const stdinData = fs.readFileSync(0, "utf8");
      return stdinData.trim();
    } catch {
      return null;
    }
  } catch {
    return null;
  }
}
