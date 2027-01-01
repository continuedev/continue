import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { IdeMessengerContext } from "../context/IdeMessenger";
import { useOpenRouterPrices } from "./useOpenRouterPrices";

import { FromCoreProtocol } from "core/protocol";
import { useAppDispatch, useAppSelector } from "../redux/hooks";
import { setConfigLoading, setConfigResult } from "../redux/slices/configSlice";
import { setLastNonEditSessionEmpty } from "../redux/slices/editState";
import { updateIndexingStatus } from "../redux/slices/indexingSlice";
import {
  initializeProfilePreferences,
  setProfiles,
  setSelectedProfile,
} from "../redux/slices/profilesSlice";
import {
  addContextItemsAtIndex,
  setHasReasoningEnabled,
  setIsSessionMetadataLoading,
  setLoadingSessionId,
} from "../redux/slices/sessionSlice";
import { setTTSActive } from "../redux/slices/uiSlice";

import {
  modelSupportsReasoning,
  modelThinksByDefault,
  serverThinkingDefault,
} from "core/llm/autodetect";
import { selectModelUse } from "../redux/selectors/selectModelUse";
import { getModeReasoningEffort } from "../util/modeModels";
import { sessionReasoningAfterConfig } from "../util/sessionReasoning";
import { expectsStartupResume } from "../pages/gui/resumingSession";
import { cancelStream } from "../redux/thunks/cancelStream";
import { handleApplyStateUpdate } from "../redux/thunks/handleApplyStateUpdate";
import {
  migrateArchivedSessions,
  refreshSessionMetadata,
  restoreWorkspaceSession,
  saveCurrentSession,
} from "../redux/thunks/session";
import { updateFileSymbolsFromHistory } from "../redux/thunks/updateFileSymbols";
import {
  setDocumentStylesFromLocalStorage,
  setDocumentStylesFromTheme,
} from "../styles/theme";
import { isJetBrains } from "../util";
import { listenForPageHideAbort, postAbortAll } from "../util/abortOnReload";
import { setLocalStorage } from "../util/localStorage";
import { mcpElicitationQueue } from "../util/mcpElicitationQueue";
import { migrateLocalStorage } from "../util/migrateLocalStorage";
import { currentWorkspaceDirs } from "../util/sessionWorkspace";
import { useWebviewListener } from "./useWebviewListener";

/** Coalesces quick queue edits into one save */
const QUEUE_SAVE_DELAY_MS = 250;

function ParallelListeners() {
  const dispatch = useAppDispatch();
  const ideMessenger = useContext(IdeMessengerContext);
  useOpenRouterPrices();
  const history = useAppSelector((store) => store.session.history);
  const isInEdit = useAppSelector((store) => store.session.isInEdit);
  const selectedProfileId = useAppSelector(
    (store) => store.profiles.selectedProfileId,
  );
  const reasoningSettings = useAppSelector(
    (store) => store.ui.reasoningSettings,
  );
  const modelUse = useAppSelector(selectModelUse);
  const hasDoneInitialConfigLoad = useRef(false);

  // Load symbols for chat on any session change
  const sessionId = useAppSelector((state) => state.session.id);
  const lastSessionId = useAppSelector((store) => store.session.lastSessionId);
  const [initialSessionId] = useState(sessionId || lastSessionId);
  const persistedTitle = useAppSelector((store) => store.session.title);
  const sessionWorkspaceDirectory = useAppSelector(
    (store) => store.session.sessionWorkspaceDirectory,
  );

  // The saved session is only fetched once the config has loaded, which can
  // take a while. When this window will reopen it (a session of this
  // workspace, restoreWorkspaceSession), mark it as loading before the first
  // paint, so the chat shows that rather than the conversation starters.
  useLayoutEffect(() => {
    if (
      sessionId &&
      initialSessionId === sessionId &&
      expectsStartupResume({
        persistedTitle,
        sessionWorkspaceDirectory,
        workspaceDirs: currentWorkspaceDirs(),
      })
    ) {
      dispatch(setLoadingSessionId(sessionId));
    }
  }, []);

  // Save queued messages with the session as soon as they change, not at the
  // end of the turn, so a reload or crash mid-turn does not lose them
  const queuedMessages = useAppSelector(
    (state) => state.session.queuedMessages,
  );
  const lastQueuedMessages = useRef(queuedMessages);
  // Read at save time: a dependency would let streaming cancel the save
  const historyLength = useRef(history.length);
  historyLength.current = history.length;
  useEffect(() => {
    if (lastQueuedMessages.current === queuedMessages) return;
    lastQueuedMessages.current = queuedMessages;
    const timer = setTimeout(() => {
      if (historyLength.current === 0) return;
      void dispatch(
        saveCurrentSession({ openNewSession: false, generateTitle: false }),
      );
    }, QUEUE_SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [queuedMessages, dispatch]);

  const handleConfigUpdate = useCallback(
    async (isInitial: boolean, result: FromCoreProtocol["configUpdate"][0]) => {
      const { result: configResult, profileId, profiles } = result;
      if (isInitial && hasDoneInitialConfigLoad.current) {
        return;
      }
      if (configResult.configLoadInterrupted || !configResult.config) {
        return;
      }
      hasDoneInitialConfigLoad.current = true;
      dispatch(setProfiles(profiles));
      dispatch(setSelectedProfile(profileId));
      dispatch(setConfigResult(configResult));

      const isNewProfileId = profileId && profileId !== selectedProfileId;

      if (isNewProfileId) {
        dispatch(
          initializeProfilePreferences({
            defaultSlashCommands: [],
            profileId,
          }),
        );
      }

      // Perform any actions needed with the config
      if (configResult.config?.ui?.fontSize) {
        setLocalStorage("fontSize", configResult.config.ui.fontSize);
        document.body.style.fontSize = `${configResult.config.ui.fontSize}px`;
      }

      const chatModel = configResult.config?.selectedModelByRole.chat;
      const supportsReasoning = modelSupportsReasoning(chatModel);
      const modeEffort =
        configResult.config && modelUse
          ? getModeReasoningEffort(configResult.config, modelUse)
          : undefined;
      dispatch(
        setHasReasoningEnabled(
          sessionReasoningAfterConfig({
            supportsReasoning,
            thinksByDefault: modelThinksByDefault(chatModel),
            reasoningDisabledOnModel:
              chatModel?.completionOptions?.reasoning === false,
            storedToggle: chatModel?.title
              ? reasoningSettings[chatModel.title]
              : undefined,
            modeEffort,
            serverDefault: serverThinkingDefault(chatModel) !== undefined,
          }),
        ),
      );
    },
    [
      dispatch,
      hasDoneInitialConfigLoad,
      selectedProfileId,
      reasoningSettings,
      modelUse,
    ],
  );

  // Load config from the IDE
  useEffect(() => {
    async function initialLoadConfig() {
      dispatch(setIsSessionMetadataLoading(true));
      dispatch(setConfigLoading(true));
      const result = await ideMessenger.request(
        "config/getSerializedProfileInfo",
        undefined,
      );
      if (result.status === "success") {
        await handleConfigUpdate(true, result.content);
      }
      dispatch(setConfigLoading(false));
      if (initialSessionId) {
        // Only a session of this window's workspace: the stored id is
        // shared by every window
        await dispatch(
          restoreWorkspaceSession({ preferredId: initialSessionId }),
        );
      }
    }
    void initialLoadConfig();
    const interval = setInterval(() => {
      if (hasDoneInitialConfigLoad.current) {
        // Init to run on initial config load
        ideMessenger.post("docs/initStatuses", undefined);
        void dispatch(updateFileSymbolsFromHistory());
        void dispatch(refreshSessionMetadata({}));
        // Sessions archived only in this webview's storage move to core once
        void dispatch(migrateArchivedSessions());

        // This triggers sending pending status to the GUI for relevant docs indexes
        clearInterval(interval);
      } else {
        void initialLoadConfig();
      }
    }, 2_000);

    return () => clearInterval(interval);
  }, [hasDoneInitialConfigLoad, ideMessenger, initialSessionId]);

  useWebviewListener(
    "configUpdate",
    async (update) => {
      if (!update) {
        return;
      }
      await handleConfigUpdate(false, update);
    },
    [handleConfigUpdate],
  );

  useEffect(() => {
    if (sessionId) {
      void dispatch(updateFileSymbolsFromHistory());
    }
  }, [sessionId]);

  // A session no longer open here (a new one, or another one loaded) keeps
  // no fetched pages in the web content store
  const openSessionId = useRef(sessionId);
  useEffect(() => {
    const previous = openSessionId.current;
    openSessionId.current = sessionId;
    if (previous && previous !== sessionId) {
      ideMessenger.post("web/closeSession", { sessionId: previous });
    }
  }, [sessionId]);

  // ON LOAD
  useEffect(() => {
    // Override persisted state
    void dispatch(cancelStream());
    // After a same-webview reload Redux is empty, so cancelStream cannot
    // name the old core message ids. abortAll stops leftover streams.
    postAbortAll(ideMessenger);
    const stopPageHideAbort = listenForPageHideAbort(ideMessenger);

    const jetbrains = isJetBrains();
    setDocumentStylesFromLocalStorage(jetbrains);

    if (jetbrains) {
      // Save theme colors to local storage for immediate loading in JetBrains
      void ideMessenger
        .request("jetbrains/getColors", undefined)
        .then((result) => {
          if (result.status === "success") {
            setDocumentStylesFromTheme(result.content);
          }
        });

      // Tell JetBrains the webview is ready
      void ideMessenger
        .request("jetbrains/onLoad", undefined)
        .then((result) => {
          if (result.status === "error") {
            return;
          }

          const msg = result.content;
          (window as any).windowId = msg.windowId;
          (window as any).serverUrl = msg.serverUrl;
          (window as any).workspacePaths = msg.workspacePaths;
          (window as any).vscMachineId = msg.vscMachineId;
          (window as any).vscMediaUrl = msg.vscMediaUrl;
        });
    }

    return stopPageHideAbort;
  }, []);

  useWebviewListener(
    "jetbrains/setColors",
    async (data) => {
      setDocumentStylesFromTheme(data);
    },
    [],
  );

  // IDE event listeners
  useWebviewListener(
    "getWebviewHistoryLength",
    async () => {
      return history.length;
    },
    [history],
  );

  useWebviewListener(
    "getCurrentSessionId",
    async () => {
      return sessionId;
    },
    [sessionId],
  );

  // An MCP server's form. The chat shows the oldest and answers it with
  // `mcp/elicit/answer`; this listener is always mounted, so a request that
  // arrives while another page is open waits in the queue (and core cancels
  // it if no chat shows it in time).
  useWebviewListener(
    "mcp/elicit",
    async (request) => {
      mcpElicitationQueue.add(request);
      // Queued here, where the listener is always mounted: another page shows
      // a banner that says a server is waiting. Core's clock stops on this ack.
      ideMessenger.post("mcp/elicit/ack", { requestId: request.requestId });
    },
    [ideMessenger],
  );
  // A server's question that was declined without asking the person
  useWebviewListener(
    "mcp/elicit/notice",
    async ({ text }) => {
      ideMessenger.post("showToast", ["warning", text]);
    },
    [ideMessenger],
  );
  // Another window changed this session while this one had turns for it:
  // they were saved as a copy (core/util/sessionLog.ts). One sentence, and
  // the copy appears in the session list.
  useWebviewListener(
    "history/diverged",
    async ({ text }) => {
      ideMessenger.post("showToast", ["warning", text]);
      void dispatch(refreshSessionMetadata({}));
    },
    [ideMessenger, dispatch],
  );
  useWebviewListener(
    "mcp/elicit/withdraw",
    async ({ requestId }) => {
      mcpElicitationQueue.remove(requestId);
    },
    [],
  );

  useWebviewListener("setInactive", async () => {
    void dispatch(cancelStream());
  });

  useWebviewListener("setTTSActive", async (status) => {
    dispatch(setTTSActive(status));
  });

  useWebviewListener("addContextItem", async (data) => {
    dispatch(
      addContextItemsAtIndex({
        index: data.historyIndex,
        contextItems: [data.item],
      }),
    );
  });

  useWebviewListener("indexing/statusUpdate", async (data) => {
    dispatch(updateIndexingStatus(data));
  });

  useWebviewListener(
    "updateApplyState",
    async (state) => {
      void dispatch(handleApplyStateUpdate(state));
    },
    [],
  );

  useEffect(() => {
    if (!isInEdit) {
      dispatch(setLastNonEditSessionEmpty(history.length === 0));
    }
  }, [isInEdit, history]);

  useEffect(() => {
    migrateLocalStorage(dispatch);
  }, []);

  return <></>;
}

export default ParallelListeners;
