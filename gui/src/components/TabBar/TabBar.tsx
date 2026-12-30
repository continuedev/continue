import {
  ArchiveBoxIcon,
  PlusIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import { normalizeSessionTitle } from "core/util/sessionTitle";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useDispatch, useSelector } from "react-redux";
import styled from "styled-components";
import { defaultBorderRadius } from "..";
import { shownTitle } from "../../redux/sessions/sessionView";
import {
  closeIfIdle,
  decideLeave,
  switchTo,
  type Leave,
} from "../../redux/sessions/switch";
import {
  addTab,
  handleSessionChange,
  noteTabClosed,
  removeTab,
  setActiveTab,
  setTabs,
  syncLiveTabs,
  updateTab,
  type Tab as TabRecord,
} from "../../redux/slices/tabsSlice";
import { AppDispatch, RootState } from "../../redux/store";
import { confirmSessionSwitch } from "../../redux/thunks/interruptConfirm";
import {
  archiveSession,
  renameSession,
  saveCurrentSession,
} from "../../redux/thunks/session";
import { varWithFallback } from "../../styles/theme";
import { archiveFailureNotice } from "../History/util";
import {
  SessionStatusBadge,
  useSessionStatus,
} from "../sessions/SessionStatusBadge";
import { useStopBeforeArchive } from "../sessions/useStopBeforeArchive";
import { TabActionsMenu } from "./TabActionsMenu";

// Haven't set up theme colors for tabs yet
// Will keep it simple and choose from existing ones. Comments show vars we could use
const tabBorderVar = varWithFallback("border"); // --vscode-tab-border
const tabBackgroundVar = varWithFallback("background"); // --vscode-tab-inactiveBackground
const tabForegroundVar = varWithFallback("foreground"); // --vscode-tab-inactiveForeground
const tabHoverBackgroundVar = varWithFallback("list-hover"); // --vscode-tab-hoverBackground
const tabHoverForegroundVar = varWithFallback("foreground"); // --vscode-tab-hoverForeground
const tabSelectedBackgroundVar = varWithFallback("background"); // --vscode-tab-activeBackground
const tabSelectedForegroundVar = varWithFallback("foreground"); // --vscode-tab-activeForeground
const tabAccentVar = varWithFallback("accent"); // --vscode-tab-activeBorderTop

const TabBarContainer = styled.div`
  display: flex;
  flex-wrap: wrap;
  flex-shrink: 0;
  flex-grow: 0;
  background-color: ${tabBackgroundVar};
  border-bottom: none;
  position: relative;
  margin-top: 2px;
  max-height: 100px;
  overflow: auto;

  /* Hide scrollbar but keep functionality */
  scrollbar-width: none;
  &::-webkit-scrollbar {
    display: none;
  }
`;

const Tab = styled.div<{ isActive: boolean }>`
  display: flex;
  align-items: center;
  box-sizing: border-box;
  padding: 0 5px 0 12px;
  flex-grow: 1;
  width: 100px;
  max-width: 150px;
  height: 25px;
  background-color: ${(props) =>
    props.isActive ? tabSelectedBackgroundVar : tabBackgroundVar};
  color: ${(props) =>
    props.isActive ? tabSelectedForegroundVar : tabForegroundVar};
  cursor: pointer;
  border: 1px solid ${tabBorderVar};
  border-bottom: ${(props) =>
    props.isActive ? "none" : `1px solid ${tabBorderVar}`};
  user-select: none;
  position: relative;
  transition: background-color 0.2s;
  border-top: ${(props) =>
    props.isActive ? `1px solid ${tabAccentVar}` : `1px solid ${tabBorderVar}`};
  &:first-child {
    border-left: none;
  }
  & + & {
    border-left: none;
  }

  &:hover {
    background-color: ${(props) =>
      props.isActive ? tabSelectedBackgroundVar : tabHoverBackgroundVar};
    color: ${(props) =>
      props.isActive ? tabSelectedForegroundVar : tabHoverForegroundVar};
  }
`;

const TabTitle = styled.span`
  flex: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 13px;

  &:focus-visible {
    outline: 1px solid ${varWithFallback("border-focus")};
    outline-offset: -1px;
  }
`;

const TabTitleInput = styled.input`
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: inherit;
  background: transparent;
  border: 1px solid ${tabBorderVar};
  padding: 0 2px;
`;

const CloseButton = styled.button`
  display: flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  margin-left: 4px;
  border: none;
  background: transparent;
  color: inherit;
  opacity: 0.7;
  cursor: pointer;
  border-radius: ${defaultBorderRadius};
  padding: 2px;
  visibility: hidden;

  &:hover {
    opacity: 1;
    background-color: ${tabHoverBackgroundVar};
  }

  ${Tab}:hover & {
    visibility: visible;
  }

  &[disabled] {
    display: none !important;
  }
`;

/**
 * Archive shows on hover like Close, but stays focusable (opacity, not
 * visibility), so a keyboard can reach it.
 */
const ArchiveButton = styled.button`
  display: flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  margin-left: 4px;
  border: none;
  background: transparent;
  color: inherit;
  opacity: 0;
  cursor: pointer;
  border-radius: ${defaultBorderRadius};
  padding: 2px;

  ${Tab}:hover &,
  &:focus-visible {
    opacity: 0.7;
  }

  &:hover {
    opacity: 1;
    background-color: ${tabHoverBackgroundVar};
  }
`;

const NewSessionButton = styled.button`
  display: flex;
  align-items: center;
  justify-content: center;
  height: 25px;
  padding: 0 8px;
  border: none;
  background: transparent;
  color: ${tabForegroundVar};
  opacity: 0.7;
  cursor: pointer;

  &:hover,
  &:focus-visible {
    opacity: 1;
    background-color: ${tabHoverBackgroundVar};
  }
`;

const TabBarSpace = styled.div`
  flex: 1;
  display: flex;
  border-bottom: 1px solid ${tabBorderVar};
  background-color: ${tabBackgroundVar};
`;

/** A tab's title: a button, so the keyboard can reach and open the chat. */
function TabLabel({
  tab,
  sessionId,
  onOpen,
  onRename,
}: {
  tab: TabRecord;
  sessionId?: string;
  onOpen: () => void;
  onRename: () => void;
}) {
  const stored = useSelector(
    (state: RootState) =>
      state.session.allSessionMetadata.find((m) => m.sessionId === sessionId)
        ?.status,
  );
  const view = useSessionStatus(sessionId, stored);
  return (
    <>
      <SessionStatusBadge view={view} compact />
      <TabTitle
        role="button"
        tabIndex={0}
        aria-current={tab.isActive ? "true" : undefined}
        aria-label={view?.label ? `${tab.title}, ${view.label}` : tab.title}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || e.repeat) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onOpen();
          }
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          onRename();
        }}
      >
        {tab.title}
      </TabTitle>
    </>
  );
}

interface Props {
  /**
   * The tabs setting is off and they show because two or more sessions are
   * alive, so only those have a tab
   */
  onlyLive?: boolean;
}

export const TabBar = React.forwardRef<HTMLDivElement, Props>((props, ref) => {
  const { onlyLive = false } = props;
  const dispatch = useDispatch<AppDispatch>();
  const currentSessionId = useSelector((state: RootState) => state.session.id);
  const currentSessionTitle = useSelector((state: RootState) =>
    shownTitle(state.session),
  );
  const hasHistory = useSelector(
    (state: RootState) => state.session.history.length > 0,
  );
  const tabs = useSelector((state: RootState) => state.tabs.tabs);
  // As text, so that only a new title or session renders this
  const hiddenSessions = useSelector((state: RootState) =>
    JSON.stringify(
      Object.values(state.runtimes.parked).map((runtime) => ({
        id: runtime.id,
        title: shownTitle(runtime),
      })),
    ),
  );
  const hidden = useMemo(
    () => JSON.parse(hiddenSessions) as { id: string; title: string }[],
    [hiddenSessions],
  );
  const visibleTabs = onlyLive
    ? tabs.filter(
        (t) =>
          t.isActive || hidden.some((session) => session.id === t.sessionId),
      )
    : tabs;
  // Why the last Archive did not happen (the tab stays open)
  const [archiveNotice, setArchiveNotice] = useState<string | undefined>();
  const stopBeforeArchive = useStopBeforeArchive();

  // Simple UUID generator for our needs
  const generateId = useCallback(() => {
    return Date.now().toString(36) + Math.random().toString(36).substring(2);
  }, []);

  useEffect(() => {
    if (!currentSessionId) return;

    dispatch(
      handleSessionChange({
        currentSessionId,
        currentSessionTitle,
        newTabId: generateId(), // Pass the ID generator result
        auto: onlyLive,
      }),
    );
  }, [currentSessionId, currentSessionTitle]);

  useEffect(() => {
    if (!hidden.length && !onlyLive) return;
    dispatch(
      syncLiveTabs({
        hidden,
        live: [currentSessionId, ...hidden.map((session) => session.id)],
        auto: onlyLive,
      }),
    );
  }, [hidden, currentSessionId, onlyLive]);

  /** `leave`: already decided (or nobody clicked: there are no tabs) */
  const handleNewTab = async (leave?: Leave) => {
    // Running work is stopped only when the person says so (NI1)
    await dispatch(
      switchTo({
        action: "newSession",
        leave,
        freshTab: true,
        // With the new session, not after it: the tab takes its id
        onShown: () => {
          dispatch(
            addTab({
              id: generateId(),
              title: `Chat ${tabs.length + 1}`,
              isActive: true,
              sessionId: undefined,
              ...(onlyLive && { auto: true }),
            }),
          );
        },
      }),
    );
  };

  useEffect(() => {
    if (!tabs.length) {
      void handleNewTab("stop");
    }
  }, [tabs.map((t) => t.id).join(",")]);

  const handleTabClick = async (id: string, leave?: Leave) => {
    const targetTab = tabs.find((tab) => tab.id === id);
    if (!targetTab || targetTab.isActive) return;
    if (targetTab.sessionId) {
      // Switch to existing session
      const outcome = await dispatch(
        switchTo({
          to: targetTab.sessionId,
          action: "switchTab",
          leave,
          save: hasHistory,
        }),
      );
      if (outcome === "stayed") return;
    } else if (
      !leave &&
      (await dispatch(decideLeave("switchTab"))) === "stay"
    ) {
      return;
    }

    dispatch(setActiveTab(id));
  };

  const handleTabClose = async (id: string, decided?: Leave) => {
    //if (tabs.length <= 1) return;

    const closing = tabs.find((t) => t.id === id);
    const isClosingActive = closing?.isActive;
    // Closing a tab leaves its session: it goes on or ends as any other switch
    const leave =
      decided ??
      (isClosingActive ? await dispatch(decideLeave("switchTab")) : "stop");
    if (leave === "stay") return;
    const filtered = tabs.filter((t) => t.id !== id);
    if (closing?.sessionId) dispatch(noteTabClosed(closing.sessionId));

    if (isClosingActive) {
      const lastTab = visibleTabs.filter((t) => t.id !== id).at(-1);
      if (lastTab) {
        await handleTabClick(lastTab.id, leave);
        dispatch(
          setTabs(
            filtered.map((tab) => ({
              ...tab,
              isActive: tab.id === lastTab.id,
            })),
          ),
        );
      } else {
        await dispatch(
          switchTo({
            action: "newSession",
            leave,
            save: false,
            freshTab: true,
            onShown: () => dispatch(setTabs([])),
          }),
        );
      }
    } else {
      dispatch(removeTab(id));
    }
    if (closing?.sessionId) await dispatch(closeIfIdle(closing.sessionId));
  };

  // Archive: hide the tab's session from the history list (kept on disk,
  // Restore in History brings it back), then close the tab. One that works is
  // stopped first, whatever the setting for switching is: archived, it would go
  // on where nobody looks
  const handleTabArchive = async (id: string) => {
    const tab = tabs.find((t) => t.id === id);
    if (!tab) return;
    if (tab.isActive) {
      if (await dispatch(confirmSessionSwitch("switchTab")).unwrap()) {
        await archiveTab(tab);
      }
    } else if (tab.sessionId) {
      stopBeforeArchive(tab.sessionId, tab.title, () => archiveTab(tab));
    } else {
      await archiveTab(tab);
    }
  };

  const archiveTab = async (tab: TabRecord) => {
    setArchiveNotice(undefined);
    const sessionId = tab.isActive ? currentSessionId : tab.sessionId;
    if (tab.isActive && hasHistory) {
      await dispatch(
        saveCurrentSession({ openNewSession: false, generateTitle: true }),
      );
    }
    if (sessionId && (!tab.isActive || hasHistory)) {
      try {
        await dispatch(archiveSession({ sessionId, archived: true })).unwrap();
      } catch (error) {
        // Not archived, so the tab stays: closing it would look like success
        console.error("Could not archive the session", error);
        setArchiveNotice(archiveFailureNotice(tab.title, true, error, "tab"));
        return;
      }
    }
    await handleTabClose(tab.id, "stop");
  };

  // Rename: double-click the title or choose Rename in the tab's menu. Enter
  // and leaving the box save, Escape does not; an empty title changes nothing.
  const [editingTabId, setEditingTabId] = useState<string | undefined>();
  const renameDone = useRef(false);
  // The title the box opened with: a generated one can arrive while it is open
  const renameFrom = useRef<string | undefined>(undefined);
  const startTabRename = (id: string) => {
    const tab = tabs.find((t) => t.id === id);
    if (!tab?.sessionId) return; // nothing to name yet
    renameDone.current = false;
    renameFrom.current = tab.title;
    setEditingTabId(id);
  };
  const commitTabRename = async (id: string, value: string) => {
    if (renameDone.current) return;
    renameDone.current = true;
    setEditingTabId(undefined);
    const tab = tabs.find((t) => t.id === id);
    const title = normalizeSessionTitle(value);
    if (!tab?.sessionId || title === undefined || title === tab.title) return;
    if (title === renameFrom.current) return;
    dispatch(updateTab({ id, updates: { title } }));
    try {
      await dispatch(
        renameSession({ sessionId: tab.sessionId, title }),
      ).unwrap();
    } catch (error) {
      console.error("Could not rename the session", error);
      dispatch(updateTab({ id, updates: { title: tab.title } }));
    }
  };

  return (
    <TabBarContainer
      ref={ref}
      style={{
        display: visibleTabs.length === 1 && !archiveNotice ? "none" : "flex",
      }}
    >
      {visibleTabs.map((tab) => (
        <Tab
          key={tab.id}
          isActive={tab.isActive}
          onClick={() => handleTabClick(tab.id)}
          onAuxClick={(e) => {
            // Middle mouse button
            if (e.button === 1) {
              e.preventDefault();
              handleTabClose(tab.id);
            }
          }}
        >
          {editingTabId === tab.id ? (
            <TabTitleInput
              autoFocus
              aria-label={`Rename ${tab.title}`}
              data-testid="tab-rename-input"
              defaultValue={tab.title}
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") {
                  void commitTabRename(tab.id, e.currentTarget.value);
                } else if (e.key === "Escape") {
                  renameDone.current = true;
                  setEditingTabId(undefined);
                }
              }}
              onBlur={(e) =>
                void commitTabRename(tab.id, e.currentTarget.value)
              }
            />
          ) : (
            <TabLabel
              tab={tab}
              sessionId={tab.isActive ? currentSessionId : tab.sessionId}
              onOpen={() => void handleTabClick(tab.id)}
              onRename={() => startTabRename(tab.id)}
            />
          )}
          {/* The menu's clicks (its items are in a portal, but React events
              still bubble through it) must not also switch tabs */}
          <span
            className="flex"
            onClick={(e) => e.stopPropagation()}
            onAuxClick={(e) => e.stopPropagation()}
          >
            <TabActionsMenu
              title={tab.title}
              sessionId={tab.sessionId}
              isActive={tab.isActive}
              onRename={() => startTabRename(tab.id)}
              onOpen={() => void handleTabClick(tab.id)}
            />
          </span>
          <ArchiveButton
            type="button"
            aria-label={`Archive ${tab.title}`}
            title="Archive session"
            data-testid="tab-archive"
            onClick={(e) => {
              e.stopPropagation();
              void handleTabArchive(tab.id);
            }}
          >
            <ArchiveBoxIcon width={12} height={12} />
          </ArchiveButton>
          <CloseButton
            aria-label={`Close ${tab.title}`}
            /* disabled={tabs.length === 1} */
            onClick={(e) => {
              e.stopPropagation();
              handleTabClose(tab.id);
            }}
          >
            <XMarkIcon width={12} height={12} />
          </CloseButton>
        </Tab>
      ))}
      {archiveNotice && (
        <div
          role="alert"
          data-testid="tab-archive-notice"
          className="flex w-full basis-full items-center gap-2 bg-input px-2 py-1 text-xs"
        >
          <span className="min-w-0 flex-1 break-words">{archiveNotice}</span>
          <button
            type="button"
            aria-label="Dismiss"
            className="cursor-pointer border-none bg-transparent p-0 text-description"
            onClick={() => setArchiveNotice(undefined)}
          >
            <XMarkIcon width={12} height={12} />
          </button>
        </div>
      )}
      <TabBarSpace>
        <NewSessionButton
          type="button"
          aria-label="New session"
          title="New session"
          data-testid="tab-new-session"
          onClick={() => void handleNewTab()}
        >
          <PlusIcon width={14} height={14} />
        </NewSessionButton>
      </TabBarSpace>
    </TabBarContainer>
  );
});
