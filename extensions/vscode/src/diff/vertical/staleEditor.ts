/**
 * VS Code refuses a call on a TextEditor that is no longer live (the tab was
 * closed, moved to another group or replaced) with
 * "Illegal argument: TextEditor(vs.editor.ICodeEditor:1,$model35)". An apply
 * holds one editor for its whole run, so it met this when the person or the
 * editor moved the tab meanwhile, and the edit failed with no way to know the
 * file was fine. The same call on the live editor works.
 */
export const STALE_EDITOR_ATTEMPTS = 3;
export const STALE_EDITOR_PAUSE_MS = 150;

/**
 * Runs `run`; each time VS Code says the editor is gone, waits a moment (a
 * tab being moved or reopened takes a beat to settle), calls `refresh` to get
 * the live editor, and runs it again, up to `attempts` runs in all. One retry
 * was not enough: the retry met the same error and the edit failed on files
 * that were fine. Any other error, or the last stale one, is thrown as it came.
 */
export async function retryOnStaleEditor<T>(
  run: () => PromiseLike<T>,
  refresh: () => Promise<void>,
  attempts = STALE_EDITOR_ATTEMPTS,
  pauseMs = STALE_EDITOR_PAUSE_MS,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (!isStaleEditorError(error) || attempt >= attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
      await refresh();
    }
  }
}

export function isStaleEditorError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /illegal argument:\s*TextEditor\(/i.test(message);
}
