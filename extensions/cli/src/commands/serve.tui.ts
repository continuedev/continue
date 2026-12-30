// File name: serve.tui.ts
// © 2026 Schwarzemona All rights reserved.
import type { Session } from "core/index.js";

import { startTUIChat } from "../ui/index.js";
import { isTTYless } from "../util/cli.js";
import { formatError } from "../util/formatError.js";
import { logger } from "../util/logger.js";

interface StartServeTuiOptions {
  session: Session;
  onStreamStart: (controller: AbortController) => void;
  onStreamEnd: (controller: AbortController) => void;
}

export async function startServeTui(
  options: StartServeTuiOptions,
): Promise<(() => void) | null> {
  if (isTTYless()) {
    logger.warn(
      "No TTY available; continuing cn serve without the interactive TUI.",
    );
    return null;
  }

  try {
    const { unmount } = await startTUIChat({
      skipOnboarding: true,
      initialSession: options.session,
      isServeMode: true,
      manageSigint: false,
      onStreamStart: options.onStreamStart,
      onStreamEnd: options.onStreamEnd,
    });
    return unmount;
  } catch (error) {
    logger.warn(
      `Failed to start the serve TUI; continuing in server-only mode: ${formatError(error)}`,
    );
    return null;
  }
}
