// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { IndexingProgressUpdate } from "core";
import { use, useEffect, useRef, useState } from "react";
import { useDispatch } from "react-redux";

import ConfirmationDialog from "../../../../components/dialogs/ConfirmationDialog";
import { IdeMessengerContext } from "../../../../context/IdeMessenger";
import { useWebviewListener } from "../../../../hooks/useWebviewListener";
import {
  setDialogMessage,
  setShowDialog,
} from "../../../../redux/slices/uiSlice";

import IndexingProgressBar from "./IndexingProgressBar";
import IndexingProgressErrorText from "./IndexingProgressErrorText";
import IndexingProgressIndicator from "./IndexingProgressIndicator";
import IndexingProgressSubtext from "./IndexingProgressSubtext";
import IndexingProgressTitleText from "./IndexingProgressTitleText";

export function getProgressPercentage(
  progress: IndexingProgressUpdate["progress"],
) {
  return Math.min(100, Math.max(0, progress * 100));
}

function IndexingProgress() {
  const ideMessenger = use(IdeMessengerContext);
  const dispatch = useDispatch();
  const [paused, setPaused] = useState<boolean | undefined>(undefined);
  const [update, setUpdate] = useState<IndexingProgressUpdate>({
    desc: "索引設定を読み込み中",
    progress: 0.0,
    status: "loading",
  });

  // If sidebar is opened after extension initializes, retrieve saved states.
  // render 変数だと毎 render で false に戻り意味がないため ref で保持する。
  const initializedRef = useRef(false);

  useWebviewListener("indexProgress", (data) => {
    setUpdate(data);
  });

  useEffect(() => {
    if (!initializedRef.current) {
      // Triggers retrieval for possible non-default states set prior to IndexingProgressBar initialization
      ideMessenger.post("index/indexingProgressBarInitialized", undefined);
      initializedRef.current = true;
    }
    // ideMessenger は context の singleton で参照安定。マウント時のみ実行する意図を保つ
  }, [ideMessenger, initializedRef]);

  useEffect(() => {
    if (paused === undefined) return;
    ideMessenger.post("index/setPaused", paused);
    // ideMessenger は context の singleton で参照安定
  }, [paused, ideMessenger]);

  function onClickRetry() {
    if (update.shouldClearIndexes) {
      dispatch(setShowDialog(true));
      dispatch(
        setDialogMessage(
          <ConfirmationDialog
            title="コードベースの索引を再構築"
            confirmText="再構築"
            text={
              "索引が破損しているようです。クリアして再構築することを推奨しますが、" +
              "大規模なコードベースでは時間がかかる場合があります。\n\n" +
              "データをクリアせずに高速に再構築するには、'Shift + Command + P' で" +
              "コマンドパレットを開き、'Continue: コードベースの強制再索引' と入力してください"
            }
            onConfirm={() => {
              ideMessenger.post("index/forceReIndex", {
                shouldClearIndexes: true,
              });
            }}
          />,
        ),
      );
    } else {
      ideMessenger.post("index/forceReIndex", undefined);
    }
  }

  function onClick() {
    switch (update.status) {
      case "failed":
        onClickRetry();
        break;
      case "indexing":
      case "loading":
      case "paused":
        if (update.progress < 1 && update.progress >= 0) {
          setPaused((prev) => !prev);
        } else {
          ideMessenger.post("index/forceReIndex", undefined);
        }
        break;
      case "disabled":
        ideMessenger.post("config/openProfile", {
          profileId: undefined,
        });
        break;
      case "done":
        ideMessenger.post("index/forceReIndex", undefined);
        break;
      default:
        break;
    }
  }

  return (
    <div className="flex flex-col">
      <div className="mb-0 flex justify-between">
        <IndexingProgressTitleText update={update} />
        {!["loading", "waiting"].includes(update.status) && (
          <IndexingProgressIndicator update={update} />
        )}
      </div>

      <IndexingProgressBar update={update} />

      <IndexingProgressSubtext update={update} onClick={onClick} />

      {(update.status === "failed" ||
        (update.warnings && update.warnings.length > 0)) && (
        <div className="mt-4">
          <IndexingProgressErrorText update={update} />
        </div>
      )}
    </div>
  );
}

export default IndexingProgress;
