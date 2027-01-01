import { PayloadAction, createSlice } from "@reduxjs/toolkit";

export interface Tab {
  id: string;
  title: string;
  isActive: boolean;
  sessionId?: string;
  /**
   * Added while tabs show by themselves (two or more live sessions, with the
   * tabs setting off): it goes when its session is no longer live.
   */
  auto?: boolean;
}

interface TabsState {
  tabs: Tab[];
  /**
   * Live sessions whose tab the person closed while they worked: they go on, and
   * the tab does not come back by itself. Opening one gives it a tab again.
   */
  closedLive?: string[];
}

export const INITIAL_TABS_STATE: TabsState = {
  tabs: [
    {
      id: Date.now().toString(36) + Math.random().toString(36).substring(2),
      title: "Chat 1",
      isActive: true,
    },
  ],
};

export const tabsSlice = createSlice({
  name: "tabs",
  initialState: INITIAL_TABS_STATE,
  reducers: {
    setTabs: (state, action: PayloadAction<Tab[]>) => {
      state.tabs = action.payload;
    },
    updateTab: (
      state,
      action: PayloadAction<{ id: string; updates: Partial<Tab> }>,
    ) => {
      const { id, updates } = action.payload;
      state.tabs = state.tabs.map((tab) =>
        tab.id === id ? { ...tab, ...updates } : tab,
      );
    },
    addTab: (state, action: PayloadAction<Tab>) => {
      state.tabs = state.tabs
        .map((tab) => ({
          ...tab,
          isActive: action.payload.isActive ? false : tab.isActive,
        }))
        .concat(action.payload);
    },
    removeTab: (state, action: PayloadAction<string>) => {
      state.tabs = state.tabs.filter((tab) => tab.id !== action.payload);
    },
    /** The person closed this session's tab, whatever becomes of the session */
    noteTabClosed: (state, { payload }: PayloadAction<string>) => {
      state.closedLive = [...(state.closedLive ?? []), payload];
    },
    setActiveTab: (state, action: PayloadAction<string>) => {
      state.tabs = state.tabs.map((tab) => ({
        ...tab,
        isActive: tab.id === action.payload,
      }));
    },
    handleSessionChange: (
      state,
      action: PayloadAction<{
        currentSessionId: string;
        currentSessionTitle: string;
        newTabId?: string;
        auto?: boolean;
      }>,
    ) => {
      const { currentSessionId, currentSessionTitle, newTabId, auto } =
        action.payload;

      if (state.closedLive?.includes(currentSessionId)) {
        state.closedLive = state.closedLive.filter(
          (id) => id !== currentSessionId,
        );
      }

      const activeTab = state.tabs.find((tab) => tab.isActive);
      if (!activeTab) return;

      // Current session matches active tab's session
      if (activeTab.sessionId === currentSessionId) {
        state.tabs = state.tabs.map((tab) =>
          tab.id === activeTab.id
            ? { ...tab, title: currentSessionTitle }
            : tab,
        );
        return;
      }

      // Check if there's another tab with the same session ID
      const existingTabWithSession = state.tabs.find(
        (tab) => tab.sessionId === currentSessionId,
      );
      if (existingTabWithSession) {
        // Activate the existing tab and update its title
        // Remove any unassigned tabs
        state.tabs = state.tabs
          .filter(
            (tab) => tab.sessionId || tab.id === existingTabWithSession.id,
          )
          .map((tab) => ({
            ...tab,
            isActive: tab.id === existingTabWithSession.id,
            title:
              tab.sessionId === currentSessionId
                ? currentSessionTitle
                : tab.title,
          }));
        return;
      }

      // Active tab has no session ID
      if (!activeTab.sessionId) {
        state.tabs = state.tabs.map((tab) =>
          tab.id === activeTab.id
            ? {
                ...tab,
                sessionId: currentSessionId,
                title: currentSessionTitle,
              }
            : tab,
        );
      } else {
        // Active tab has a session ID, create new tab
        state.tabs = state.tabs
          .map((tab) => ({ ...tab, isActive: false }))
          .concat({
            id:
              newTabId ||
              Date.now().toString(36) + Math.random().toString(36).substring(2),
            title: currentSessionTitle,
            isActive: true,
            sessionId: currentSessionId,
            ...(auto && { auto }),
          });
      }
    },
    /**
     * The sessions that are alive but not on screen: each has a tab, unless the
     * person closed it, with its present title. With `auto`, tabs that were
     * added by themselves go when their session is not `live` any more.
     */
    syncLiveTabs: (
      state,
      {
        payload: { hidden, live, auto },
      }: PayloadAction<{
        hidden: { id: string; title: string }[];
        live: string[];
        auto: boolean;
      }>,
    ) => {
      if (state.closedLive?.some((id) => !live.includes(id))) {
        state.closedLive = state.closedLive.filter((id) => live.includes(id));
      }
      for (const { id, title } of hidden) {
        const tab = state.tabs.find((t) => t.sessionId === id);
        if (tab) {
          tab.title = title;
        } else if (!state.closedLive?.includes(id)) {
          state.tabs.push({
            id: `live-${id}`,
            title,
            isActive: false,
            sessionId: id,
            ...(auto && { auto }),
          });
        }
      }
      if (!auto) return;
      const gone = (t: Tab) =>
        t.auto && !t.isActive && !(t.sessionId && live.includes(t.sessionId));
      if (state.tabs.some(gone)) {
        state.tabs = state.tabs.filter((t) => !gone(t));
      }
    },
  },
});

export const {
  setTabs,
  updateTab,
  addTab,
  removeTab,
  setActiveTab,
  handleSessionChange,
  noteTabClosed,
  syncLiveTabs,
} = tabsSlice.actions;

export default tabsSlice.reducer;
