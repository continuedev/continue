import { BaseSessionMetadata } from "core";
import type { FromWebviewProtocol } from "core/protocol";
import type { SessionSearchResult } from "core/util/sessionSearch";
import type { TrashedSession } from "core/util/sessionTrash";
import MiniSearch from "minisearch";
import React, {
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useStore } from "react-redux";
import Shortcut from "../gui/Shortcut";

import { ChevronDownIcon, ChevronRightIcon } from "@heroicons/react/24/outline";
import { XMarkIcon } from "@heroicons/react/24/solid";
import { useNavigate } from "react-router-dom";
import { IdeMessengerContext } from "../../context/IdeMessenger";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import { closeRuntime } from "../../redux/sessions/runtimesSlice";
import type { RootState } from "../../redux/store";
import {
  newSession,
  setAllSessionMetadata,
} from "../../redux/slices/sessionSlice";
import { setDialogMessage, setShowDialog } from "../../redux/slices/uiSlice";
import {
  archiveSession,
  refreshSessionMetadata,
  restoreTrashedSession,
  trashSession,
} from "../../redux/thunks/session";
import { getFontSize, getPlatform } from "../../util";
import { clearDraftsExcept } from "../../util/drafts";
import { ROUTES } from "../../util/navigation";
import {
  currentWorkspaceDirs,
  groupHistoryByWorkspace,
} from "../../util/sessionWorkspace";
import ConfirmationDialog from "../dialogs/ConfirmationDialog";
import { useStopBeforeArchive } from "../sessions/useStopBeforeArchive";
import { Button } from "../ui";
import { HistoryTableRow } from "./HistoryTableRow";
import { TrashSection } from "./TrashSection";
import {
  archiveFailureNotice,
  clearFailureNotice,
  deleteFromTrashFailureNotice,
  emptyTrashFailureNotice,
  restoreTrashFailureNotice,
  trashFailureNotice,
  groupSessionsByDate,
  HistorySort,
  parseDate,
  sortSessions,
  splitArchivedSessions,
  splitPinnedSessions,
} from "./util";

/** Message text is searched (in core) from this many characters on. */
export const MESSAGE_SEARCH_MIN_CHARS = 3;
const MESSAGE_SEARCH_DEBOUNCE_MS = 250;

export function History() {
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  const navigate = useNavigate();
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  const ideMessenger = useContext(IdeMessengerContext);

  const [searchTerm, setSearchTerm] = useState("");

  // Opening History is usually to find a session: the cursor starts in the
  // search box, so typing searches at once
  useEffect(() => {
    searchInputRef.current?.focus();
  }, []);

  const minisearch = useRef<MiniSearch>(
    new MiniSearch({
      fields: ["title"],
      storeFields: ["title", "sessionId", "id"],
    }),
  ).current;

  const allSessionMetadata = useAppSelector(
    (state) => state.session.allSessionMetadata,
  );
  const isSessionMetadataLoading = useAppSelector(
    (state) => state.session.isSessionMetadataLoading,
  );

  useEffect(() => {
    try {
      minisearch.removeAll();
      minisearch.addAll(
        allSessionMetadata.map((session) => ({
          title: session.title,
          sessionId: session.sessionId,
          id: session.sessionId,
        })),
      );
    } catch (e) {
      console.log("error adding sessions to minisearch", e);
    }
  }, [allSessionMetadata]);

  const platform = useMemo(() => getPlatform(), []);

  // Titles are searched here at once; message text is searched in core
  // over the newest sessions (core/util/sessionSearch.ts), a moment later
  const [messageSearch, setMessageSearch] = useState<{
    query: string;
    result?: SessionSearchResult;
    searching: boolean;
  } | null>(null);
  useEffect(() => {
    const query = searchTerm.trim();
    if (query.length < MESSAGE_SEARCH_MIN_CHARS) {
      setMessageSearch(null);
      return;
    }
    let cancelled = false;
    setMessageSearch((prev) => ({
      query,
      result: prev?.query === query ? prev.result : undefined,
      searching: true,
    }));
    const timer = setTimeout(async () => {
      try {
        const response = await ideMessenger.request("history/search", {
          query,
        });
        if (cancelled) return;
        setMessageSearch({
          query,
          result: response.status === "success" ? response.content : undefined,
          searching: false,
        });
      } catch {
        if (!cancelled) setMessageSearch({ query, searching: false });
      }
    }, MESSAGE_SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchTerm, ideMessenger]);
  const messageMatches = useMemo(
    () =>
      new Map(
        (messageSearch?.result?.hits ?? []).map((hit) => [
          hit.sessionId,
          hit.snippet,
        ]),
      ),
    [messageSearch],
  );

  const filteredAndSortedSessions: BaseSessionMetadata[] = useMemo(() => {
    // 1. Exact phrase matching
    const exactResults = minisearch.search(searchTerm, {
      fuzzy: false,
    });

    // 2. Fuzzy matching with higher tolerance
    const fuzzyResults = minisearch.search(searchTerm, {
      fuzzy: 0.3,
    });

    // 3. Prefix matching for partial words
    const prefixResults = minisearch.search(searchTerm, {
      prefix: true,
      fuzzy: 0.2,
    });

    // Combine results, with exact matches having higher priority
    const allResults = [
      ...exactResults.map((r) => ({ ...r, priority: 3 })),
      ...fuzzyResults.map((r) => ({ ...r, priority: 2 })),
      ...prefixResults.map((r) => ({ ...r, priority: 1 })),
    ];

    // Remove duplicates while preserving highest priority
    const uniqueResultsMap = new Map<string, any>();
    allResults.forEach((result) => {
      const existing = uniqueResultsMap.get(result.id);
      if (!existing || existing.priority < result.priority) {
        uniqueResultsMap.set(result.id, result);
      }
    });
    const uniqueResults = Array.from(uniqueResultsMap.values());

    const sessionIds = uniqueResults
      .sort((a, b) => b.priority - a.priority || b.score - a.score)
      .map((result) => result.id);

    return allSessionMetadata
      .filter((session) => {
        return (
          searchTerm === "" ||
          sessionIds.includes(session.sessionId) ||
          messageMatches.has(session.sessionId)
        );
      })
      .sort(
        (a, b) =>
          parseDate(b.dateCreated).getTime() -
          parseDate(a.dateCreated).getTime(),
      );
  }, [allSessionMetadata, searchTerm, minisearch, messageMatches]);

  // Archived sessions leave the date groups for a group of their own,
  // collapsed until opened; a search looks through both. Core's flag
  // decides; the webview's own list counts until it is moved to core
  const archivedIds = useAppSelector((state) => state.ui.archivedSessions);
  const [showArchived, setShowArchived] = useState(false);
  const { active, archived } = useMemo(
    () => splitArchivedSessions(filteredAndSortedSessions, archivedIds),
    [filteredAndSortedSessions, archivedIds],
  );
  // Pinned sessions come first, in a group of their own; the rest follow
  // the chosen order (a pinned session is not repeated in its date or folder)
  const [sort, setSort] = useState<HistorySort>(HistorySort.Recent);
  const { pinned, rest } = useMemo(
    () => splitPinnedSessions(sortSessions(active, sort)),
    [active, sort],
  );

  const sessionGroups = useMemo(() => {
    return groupSessionsByDate(rest);
  }, [rest]);

  // The default view: one group per workspace folder, this window's first
  // with its newest session on top (util/sessionWorkspace.ts). By date is
  // the list as it was before.
  const [groupBy, setGroupBy] = useState<"workspace" | "date">("workspace");
  const workspaceGroups = useMemo(
    () => groupHistoryByWorkspace(rest, currentWorkspaceDirs()),
    [rest],
  );
  // This workspace's group starts open, the others closed (the first one
  // open when this window has no session of its own); a search opens all
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const hasCurrentGroup = workspaceGroups[0]?.isCurrent ?? false;
  const isGroupOpen = (key: string, isCurrent: boolean, index: number) =>
    searchTerm !== "" ||
    (openGroups[key] ?? (isCurrent || (!hasCurrentGroup && index === 0)));

  // Delete moves a session to the trash; the line below the search box
  // offers Undo, and the Trash group at the bottom keeps it 7 days
  const [trash, setTrash] = useState<TrashedSession[]>([]);
  const [undo, setUndo] = useState<{ sessionId: string; title: string } | null>(
    null,
  );
  const [actionError, setActionError] = useState<string | undefined>();
  const undoButtonRef = useRef<HTMLButtonElement>(null);
  const refreshTrash = useCallback(async () => {
    try {
      const response = await ideMessenger.request(
        "history/listTrash",
        undefined,
      );
      if (response.status === "success") setTrash(response.content ?? []);
    } catch {
      // the trash is shown again on the next change
    }
  }, [ideMessenger]);
  useEffect(() => {
    void refreshTrash();
  }, [refreshTrash]);
  useEffect(() => {
    // The deleted row had focus: Undo takes it, so the keyboard is not lost
    if (undo) undoButtonRef.current?.focus();
  }, [undo]);

  const deleteToTrash = async (
    session: BaseSessionMetadata,
    force = false,
  ): Promise<void> => {
    setActionError(undefined);
    let result;
    try {
      result = await dispatch(
        trashSession({ id: session.sessionId, force }),
      ).unwrap();
    } catch (error) {
      setActionError(trashFailureNotice(session.title, error));
      return;
    }
    if (result.status === "open-elsewhere") {
      dispatch(
        setDialogMessage(
          <ConfirmationDialog
            title="Session open elsewhere"
            text={`“${session.title}” is open in another window or terminal agent (process ${result.pid}). If it is moved to the trash, that window may save it again. Move it to the trash anyway?`}
            confirmText="Move to trash"
            onConfirm={() => void deleteToTrash(session, true)}
          />,
        ),
      );
      dispatch(setShowDialog(true));
      return;
    }
    setUndo({ sessionId: session.sessionId, title: session.title });
    void refreshTrash();
  };

  const restoreFromTrash = async (sessionId: string): Promise<void> => {
    setActionError(undefined);
    try {
      await dispatch(restoreTrashedSession(sessionId)).unwrap();
    } catch (error) {
      const title =
        trash.find((t) => t.sessionId === sessionId)?.metadata.title ??
        (undo?.sessionId === sessionId ? undo.title : undefined);
      setActionError(restoreTrashFailureNotice(title, error));
    }
    setUndo((u) => (u?.sessionId === sessionId ? null : u));
    void refreshTrash();
  };

  const stopBeforeArchive = useStopBeforeArchive();
  // Archive and Restore: core may refuse, and then the row stays where it
  // was and the line below the search box says why
  const archiveOrRestore = (session: BaseSessionMetadata, archive: boolean) => {
    if (!archive) return void setArchived(session, false);
    stopBeforeArchive(session.sessionId, session.title, () =>
      setArchived(session, true),
    );
  };
  const setArchived = async (
    session: BaseSessionMetadata,
    archive: boolean,
  ): Promise<void> => {
    setActionError(undefined);
    try {
      await dispatch(
        archiveSession({ sessionId: session.sessionId, archived: archive }),
      ).unwrap();
    } catch (error) {
      setActionError(
        archiveFailureNotice(session.title, archive, error, "history"),
      );
    }
  };

  /** A direct request to core, thrown when core answers with an error */
  const requestOrThrow = async <T extends keyof FromWebviewProtocol>(
    type: T,
    data: FromWebviewProtocol[T][0],
  ): Promise<void> => {
    const response = await ideMessenger.request(type, data);
    if (response.status === "error") throw new Error(response.error);
  };

  const confirmDeletePermanently = (entry: TrashedSession) => {
    dispatch(
      setDialogMessage(
        <ConfirmationDialog
          title="Delete permanently"
          text={`Delete “${entry.metadata.title || "Untitled session"}” permanently? It cannot be restored.`}
          confirmText="Delete permanently"
          onConfirm={async () => {
            setActionError(undefined);
            try {
              await requestOrThrow("history/deleteFromTrash", {
                id: entry.sessionId,
              });
            } catch (error) {
              setActionError(
                deleteFromTrashFailureNotice(entry.metadata.title, error),
              );
              void refreshTrash();
              return;
            }
            setUndo((u) => (u?.sessionId === entry.sessionId ? null : u));
            void refreshTrash();
          }}
        />,
      ),
    );
    dispatch(setShowDialog(true));
  };

  const confirmEmptyTrash = () => {
    dispatch(
      setDialogMessage(
        <ConfirmationDialog
          title="Empty trash"
          text={`Delete the ${trash.length} session(s) in the trash permanently? They cannot be restored.`}
          confirmText="Empty trash"
          onConfirm={async () => {
            setActionError(undefined);
            try {
              await requestOrThrow("history/emptyTrash", undefined);
            } catch (error) {
              setActionError(emptyTrashFailureNotice(error));
              void refreshTrash();
              return;
            }
            setUndo(null);
            void refreshTrash();
          }}
        />,
      ),
    );
    dispatch(setShowDialog(true));
  };

  const showClearSessionsDialog = () => {
    dispatch(
      setDialogMessage(
        <ConfirmationDialog
          title={`Clear sessions`}
          text={`Are you sure you want to permanently delete all chat sessions, including the current chat session and the trash?`}
          onConfirm={async () => {
            // optimistic update
            dispatch(setAllSessionMetadata([]));

            // actual update + refresh
            setActionError(undefined);
            try {
              await requestOrThrow("history/clear", undefined);
            } catch (error) {
              // Show what is really left, and stay on this page
              setActionError(clearFailureNotice(error));
              void dispatch(refreshSessionMetadata({}));
              void refreshTrash();
              return;
            }
            // Sessions still alive in this window would save themselves again
            for (const id of Object.keys(store.getState().runtimes.parked)) {
              dispatch(closeRuntime(id, "All sessions were deleted"));
            }
            // The sessions' unsent drafts go with them
            clearDraftsExcept([]);
            void dispatch(refreshSessionMetadata({}));
            setUndo(null);
            void refreshTrash();

            // start a new session
            dispatch(newSession());
            navigate(ROUTES.HOME);
          }}
        />,
      ),
    );
    dispatch(setShowDialog(true));
  };

  return (
    <div
      style={{ fontSize: getFontSize() }}
      className="flex flex-1 flex-col overflow-auto overflow-x-hidden px-1"
    >
      <div className="relative my-2 mt-4 flex justify-center space-x-2">
        <input
          className="min-w-0 flex-1 rounded-md border border-none bg-vsc-input-background py-1 pr-8 pl-2 text-sm text-vsc-foreground"
          ref={searchInputRef}
          placeholder="Search past sessions"
          type="text"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
        />
        {searchTerm && (
          <button
            type="button"
            aria-label="Clear search"
            className="absolute top-1/2 right-3 flex h-6 w-6 -translate-y-1/2 transform cursor-pointer items-center justify-center rounded-full border-none bg-transparent p-0.5 text-vsc-foreground transition-colors duration-50 hover:bg-vsc-background"
            onClick={() => {
              setSearchTerm("");
              if (searchInputRef.current) {
                searchInputRef.current.focus();
              }
            }}
          >
            <XMarkIcon className="h-5 w-5" aria-hidden="true" />
          </button>
        )}
      </div>

      <div
        role="status"
        aria-live="polite"
        className="mx-1 text-xs text-description"
        data-testid="history-message-search-status"
      >
        {messageSearch &&
          (messageSearch.searching
            ? "Searching message text…"
            : messageSearch.result
              ? `Message text: ${messageSearch.result.hits.length} session(s) match${
                  messageSearch.result.stoppedBy
                    ? ` (searched the newest ${messageSearch.result.scanned} of ${messageSearch.result.total})`
                    : ""
                }`
              : "")}
      </div>

      {(undo || actionError) && (
        <div
          role="status"
          className="mx-1 my-1 flex items-center gap-2 rounded-md bg-input px-2 py-1 text-xs"
          data-testid="history-undo"
        >
          <span className="min-w-0 flex-1 break-all">
            {actionError ?? `“${undo!.title}” moved to the trash.`}
          </span>
          {undo && !actionError && (
            <button
              type="button"
              ref={undoButtonRef}
              className="cursor-pointer rounded border-none bg-transparent px-1 text-xs font-semibold text-link underline"
              onClick={() => void restoreFromTrash(undo.sessionId)}
              data-testid="history-undo-button"
            >
              Undo
            </button>
          )}
          <button
            type="button"
            aria-label="Dismiss"
            className="cursor-pointer border-none bg-transparent p-0 text-description"
            onClick={() => {
              setUndo(null);
              setActionError(undefined);
            }}
          >
            <XMarkIcon className="h-4 w-4" />
          </button>
        </div>
      )}

      <div className="thin-scrollbar flex w-full flex-1 flex-col overflow-y-auto">
        {active.length === 0 && archived.length === 0 && (
          <div className="m-3 text-center">
            {isSessionMetadataLoading ? (
              "Loading Sessions..."
            ) : (
              <>
                No past sessions found. To start a new session, either click the
                "+" button or use the keyboard shortcut:{" "}
                <Shortcut>meta L</Shortcut>
              </>
            )}
          </div>
        )}

        {active.length > 0 && (
          <div
            className="mt-1 ml-2 flex items-center gap-2 text-xs text-description"
            role="group"
            aria-label="Group sessions"
          >
            <span>Group by</span>
            {(["workspace", "date"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={groupBy === mode}
                data-testid={`history-group-by-${mode}`}
                onClick={() => setGroupBy(mode)}
                className={`cursor-pointer rounded border-none px-1.5 py-0.5 text-xs ${
                  groupBy === mode
                    ? "bg-input text-foreground"
                    : "bg-transparent text-description"
                }`}
              >
                {mode === "workspace" ? "Folder" : "Date"}
              </button>
            ))}
            <span className="ml-2">Sort by</span>
            {(
              [
                [HistorySort.Recent, "Recent"],
                [HistorySort.Title, "Title"],
                [HistorySort.Messages, "Messages"],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                aria-pressed={sort === mode}
                data-testid={`history-sort-${mode}`}
                onClick={() => setSort(mode)}
                className={`cursor-pointer rounded border-none px-1.5 py-0.5 text-xs ${
                  sort === mode
                    ? "bg-input text-foreground"
                    : "bg-transparent text-description"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {pinned.length > 0 && (
          <table className="flex w-full flex-col" data-testid="history-pinned">
            <tbody>
              <tr className="user-select-none sticky mt-2 mb-3 ml-2 flex h-6 justify-start text-left text-base font-bold opacity-75">
                <td colSpan={3}>Pinned ({pinned.length})</td>
              </tr>
              {pinned.map((session, i) => (
                <HistoryTableRow
                  key={session.sessionId}
                  sessionMetadata={session}
                  index={i}
                  onDelete={deleteToTrash}
                  onArchive={archiveOrRestore}
                  match={messageMatches.get(session.sessionId)}
                />
              ))}
            </tbody>
          </table>
        )}

        <table className="flex w-full flex-1 flex-col">
          <tbody className="">
            {groupBy === "date" &&
              sessionGroups.map((group, groupIndex) => (
                <Fragment key={group.label}>
                  <tr
                    className={`user-select-none sticky mb-3 ml-2 flex h-6 justify-start text-left text-base font-bold opacity-75 ${
                      groupIndex === 0 ? "mt-2" : "mt-8"
                    }`}
                  >
                    <td colSpan={3}>{group.label}</td>
                  </tr>
                  {group.sessions.map((session, sessionIndex) => (
                    <HistoryTableRow
                      key={session.sessionId}
                      sessionMetadata={session}
                      index={sessionIndex}
                      onDelete={deleteToTrash}
                      onArchive={archiveOrRestore}
                      match={messageMatches.get(session.sessionId)}
                    />
                  ))}
                </Fragment>
              ))}
            {groupBy === "workspace" &&
              (() => {
                let rowIndex = pinned.length;
                return workspaceGroups.map((group, groupIndex) => {
                  const open = isGroupOpen(
                    group.key,
                    group.isCurrent,
                    groupIndex,
                  );
                  const first = rowIndex;
                  rowIndex += group.sessions.length;
                  return (
                    <Fragment key={`workspace-${group.key}`}>
                      <tr
                        className={`user-select-none sticky mb-3 ml-2 flex h-6 justify-start text-left text-base font-bold ${
                          groupIndex === 0 ? "mt-2" : "mt-6"
                        }`}
                        data-testid="history-workspace-group"
                      >
                        <td colSpan={3} className="min-w-0 flex-1">
                          <button
                            type="button"
                            aria-expanded={open}
                            title={
                              group.path || "Sessions saved without a folder"
                            }
                            data-testid={`history-workspace-toggle-${groupIndex}`}
                            onClick={() =>
                              setOpenGroups((groups) => ({
                                ...groups,
                                [group.key]: !open,
                              }))
                            }
                            className="flex max-w-full cursor-pointer items-center gap-1 border-none bg-transparent p-0 text-left text-base font-bold text-foreground opacity-75"
                          >
                            {open ? (
                              <ChevronDownIcon className="h-3 w-3 flex-shrink-0" />
                            ) : (
                              <ChevronRightIcon className="h-3 w-3 flex-shrink-0" />
                            )}
                            <span className="truncate">{group.label}</span>
                            {group.isCurrent && (
                              <span className="flex-shrink-0 text-xs font-normal text-description">
                                this workspace
                              </span>
                            )}
                            <span className="flex-shrink-0 text-xs font-normal text-description">
                              ({group.sessions.length})
                            </span>
                          </button>
                        </td>
                      </tr>
                      {open &&
                        group.sessions.map((session, i) => (
                          <HistoryTableRow
                            key={session.sessionId}
                            sessionMetadata={session}
                            index={first + i}
                            onDelete={deleteToTrash}
                            onArchive={archiveOrRestore}
                            match={messageMatches.get(session.sessionId)}
                          />
                        ))}
                    </Fragment>
                  );
                });
              })()}
          </tbody>
        </table>
        {archived.length > 0 && (
          <div className="mt-6 flex flex-col" data-testid="history-archived">
            <button
              type="button"
              className="mb-2 ml-2 flex cursor-pointer items-center gap-1 border-none bg-transparent p-0 text-left text-base font-bold text-foreground opacity-75"
              aria-expanded={showArchived}
              onClick={() => setShowArchived((open) => !open)}
              data-testid="history-archived-toggle"
            >
              Archived ({archived.length})
            </button>
            {showArchived && (
              <table className="flex w-full flex-col">
                <tbody>
                  {archived.map((session, i) => (
                    <HistoryTableRow
                      key={session.sessionId}
                      sessionMetadata={session}
                      index={active.length + i}
                      archived
                      onDelete={deleteToTrash}
                      onArchive={archiveOrRestore}
                      match={messageMatches.get(session.sessionId)}
                    />
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
        <TrashSection
          entries={trash}
          onRestore={(entry) => void restoreFromTrash(entry.sessionId)}
          onDeletePermanently={confirmDeletePermanently}
          onEmpty={confirmEmptyTrash}
        />
      </div>

      <div className="flex flex-col items-end justify-center border-0 border-t border-solid border-border px-2 py-3 text-xs">
        <Button variant="secondary" size="sm" onClick={showClearSessionsDialog}>
          Clear chats
        </Button>
        <span
          className="text-2xs text-description"
          data-testid="history-sessions-note"
        >
          Chat history is saved to{" "}
          <span className="italic">
            {platform === "windows"
              ? "%USERPROFILE%/.continuous"
              : "~/.continuous/sessions"}
          </span>
        </span>
      </div>
    </div>
  );
}
