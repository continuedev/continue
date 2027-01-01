// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { use, useCallback, useEffect, useRef, useState } from "react";
import { IdeMessengerContext } from "../context/IdeMessenger";

import type { FromCoreProtocol } from "core/protocol";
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
  setReasoningEffort,
} from "../redux/slices/sessionSlice";
import { setTTSActive } from "../redux/slices/uiSlice";

import { modelSupportsReasoning } from "core/llm/autodetect";
import { getSupportedReasoningEfforts } from "core/llm/reasoningEfforts";
import { toggleHistorySidebar } from "../pages/gui/historySidebar";
import { cancelStream } from "../redux/thunks/cancelStream";
import { handleApplyStateUpdate } from "../redux/thunks/handleApplyStateUpdate";
import { loadSession, refreshSessionMetadata } from "../redux/thunks/session";
import {
  updateFileSymbolsFromHistory,
  updateFileSymbolsFromToolOutputs,
} from "../redux/thunks/updateFileSymbols";
import { setDocumentStylesFromLocalStorage } from "../styles/theme";
import { setLocalStorage } from "../util/localStorage";
import { migrateLocalStorage } from "../util/migrateLocalStorage";
import useUpdatingRef from "./useUpdatingRef";
import { useWebviewListener } from "./useWebviewListener";

function ParallelListeners() {
  const dispatch = useAppDispatch();
  const ideMessenger = use(IdeMessengerContext);
  const history = useAppSelector((store) => store.session.history);
  const isInEdit = useAppSelector((store) => store.session.isInEdit);
  const selectedProfileId = useAppSelector(
    (store) => store.profiles.selectedProfileId,
  );
  const reasoningSettings = useAppSelector(
    (store) => store.ui.reasoningSettings,
  );
  const reasoningEffortSettings = useAppSelector(
    (store) => store.ui.reasoningEffortSettings,
  );
  const hasDoneInitialConfigLoadRef = useRef(false);

  // Load symbols for chat on any session change
  const sessionId = useAppSelector((state) => state.session.id);
  const lastSessionId = useAppSelector((store) => store.session.lastSessionId);
  const [initialSessionId] = useState(sessionId || lastSessionId);

  const handleConfigUpdate = useCallback(
    (isInitial: boolean, result: FromCoreProtocol["configUpdate"][0]) => {
      const { result: configResult, profileId, profiles } = result;
      if (isInitial && hasDoneInitialConfigLoadRef.current) {
        return;
      }
      if (configResult.configLoadInterrupted || !configResult.config) {
        return;
      }
      hasDoneInitialConfigLoadRef.current = true;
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
      const isReasoningDisabled =
        chatModel?.completionOptions?.reasoning === false;
      const wasReasoningPreviouslyEnabled = chatModel?.title
        ? (reasoningSettings[chatModel.title] ?? true)
        : true;
      dispatch(
        setHasReasoningEnabled(
          supportsReasoning &&
            !isReasoningDisabled &&
            wasReasoningPreviouslyEnabled,
        ),
      );

      // 強度はモデル単位で永続化しており、対応外の値に戻さない
      const supportedEfforts = getSupportedReasoningEfforts(chatModel);
      const savedEffort = chatModel?.title
        ? reasoningEffortSettings[chatModel.title]
        : undefined;
      dispatch(
        setReasoningEffort(
          savedEffort && supportedEfforts.includes(savedEffort)
            ? savedEffort
            : undefined,
        ),
      );
    },
    [
      dispatch,
      hasDoneInitialConfigLoadRef,
      selectedProfileId,
      reasoningSettings,
      reasoningEffortSettings,
    ],
  );

  // handleConfigUpdate の identity は設定更新で変化するが、初期ロード effect は
  // マウント時のみ実行したい。ref で常に最新を参照させ、再実行は起きないよう保つ。
  const handleConfigUpdateRef = useUpdatingRef(handleConfigUpdate);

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
        handleConfigUpdateRef.current(true, result.content);
      }
      dispatch(setConfigLoading(false));
      if (initialSessionId) {
        await dispatch(
          loadSession({
            sessionId: initialSessionId,
            saveCurrentSession: false,
          }),
        );
      }
    }
    void initialLoadConfig();
    const interval = setInterval(() => {
      if (hasDoneInitialConfigLoadRef.current) {
        // Init to run on initial config load
        ideMessenger.post("docs/initStatuses", undefined);
        void dispatch(updateFileSymbolsFromHistory());
        void dispatch(refreshSessionMetadata({}));

        // This triggers sending pending status to the GUI for relevant docs indexes
        clearInterval(interval);
      } else {
        void initialLoadConfig();
      }
    }, 2_000);

    return () => {
      clearInterval(interval);
    };
    // dispatch は参照安定。handleConfigUpdate は ref 経由で最新を参照するため deps 不要
  }, [
    hasDoneInitialConfigLoadRef,
    ideMessenger,
    initialSessionId,
    dispatch,
    handleConfigUpdateRef,
  ]);

  useWebviewListener(
    "configUpdate",
    (update) => {
      if (!update) {
        return;
      }
      handleConfigUpdate(false, update);
    },
    [handleConfigUpdate],
  );

  useEffect(() => {
    if (sessionId) {
      void dispatch(updateFileSymbolsFromHistory());
    }
    // dispatch は参照安定
  }, [sessionId, dispatch]);

  // セッション途中でツール出力（assistant アイテムの toolCallStates[].output）が
  // 増えたときだけ、ツールが触れたファイルのシンボル取得を追加実行する。
  // role "tool" の history item には contextItems が載らない（実体は output にある）
  // ため、こちらを数える。マウント時は上の sessionId 側が担う。
  const toolOutputCount = useAppSelector((state) => {
    let count = 0;
    for (const item of state.session.history) {
      for (const toolCallState of item.toolCallStates ?? []) {
        if ((toolCallState.output?.length ?? 0) > 0) {
          count++;
        }
      }
    }
    return count;
  });
  const prevToolOutputCountRef = useRef<number | null>(null);
  useEffect(() => {
    const prev = prevToolOutputCountRef.current;
    prevToolOutputCountRef.current = toolOutputCount;
    if (prev !== null && toolOutputCount > prev) {
      void dispatch(updateFileSymbolsFromToolOutputs());
    }
    // dispatch は参照安定
  }, [toolOutputCount, dispatch]);

  // ON LOAD
  useEffect(() => {
    // Override persisted state
    void dispatch(cancelStream());

    setDocumentStylesFromLocalStorage(false);
    // dispatch は参照安定。マウント時のみ実行する意図は deps [] のまま保つ
  }, [dispatch]);

  // IDE event listeners
  useWebviewListener(
    "getWebviewHistoryLength",
    () => {
      return history.length;
    },
    [history],
  );

  useWebviewListener(
    "getCurrentSessionId",
    () => {
      return sessionId;
    },
    [sessionId],
  );

  useWebviewListener("setInactive", () => {
    void dispatch(cancelStream());
  });

  useWebviewListener("setTTSActive", (status) => {
    dispatch(setTTSActive(status));
  });

  useWebviewListener("toggleHistorySidebar", () => {
    toggleHistorySidebar();
  });

  useWebviewListener("addContextItem", (data) => {
    dispatch(
      addContextItemsAtIndex({
        index: data.historyIndex,
        contextItems: [data.item],
      }),
    );
  });

  useWebviewListener("indexing/statusUpdate", (data) => {
    dispatch(updateIndexingStatus(data));
  });

  useWebviewListener(
    "updateApplyState",
    (state) => {
      void dispatch(handleApplyStateUpdate(state));
    },
    [],
  );

  useEffect(() => {
    if (!isInEdit) {
      dispatch(setLastNonEditSessionEmpty(history.length === 0));
    }
    // dispatch は参照安定
  }, [isInEdit, history, dispatch]);

  useEffect(() => {
    migrateLocalStorage(dispatch);
    // dispatch は参照安定。マウント時のみ実行する意図は deps のまま保つ
  }, [dispatch]);

  return <></>;
}

export default ParallelListeners;
