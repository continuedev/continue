export const EXTENSION_NAME = "continuous";

export const NEW_SESSION_TITLE = "New Session";

export const GITHUB_LINK =
  "https://github.com/b1tninja/continuous/issues/new/choose";
export const DISCUSSIONS_LINK = "https://github.com/b1tninja/continuous/issues";

/**
 * The IDE's default for the `sessionLogStorage` setting: sessions saved as an
 * append-only log (core/util/sessionLog.ts). The CLI writes `.json` regardless.
 */
export const SESSION_LOG_STORAGE_DEFAULT = true;

/**
 * The default for `ui.dedupFileReads` (the CLI: `CONTINUE_DEDUP_READS`): a
 * read of a file the chat already holds unchanged points at that copy
 * (core/tools/readDedup.ts).
 */
export const DEDUP_FILE_READS_DEFAULT = true;

/**
 * The default for `ui.showMessageTimes`: the chat shows when each message
 * and tool call happened. The times are kept in the session either way.
 */
export const SHOW_MESSAGE_TIMES_DEFAULT = true;

/**
 * The default for `ui.notifyOnApproval`: when a tool call waits for approval
 * and the chat panel is hidden, the IDE shows a notice naming the tool.
 */
export const NOTIFY_ON_APPROVAL_DEFAULT = true;

/**
 * The default for `ui.notifyWhenWaiting`: off, the person opts in. On, the
 * editor raises a notification when an approval, a question or a loop has
 * waited while the person is away, and when a long turn or a loop ends.
 */
export const NOTIFY_WHEN_WAITING_DEFAULT = false;
