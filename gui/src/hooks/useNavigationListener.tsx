// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { useLocation, useNavigate } from "react-router-dom";
import { v4 as uuidv4 } from "uuid";
import { isChatVisiblePath } from "../util/navigation";
import { useWebviewListener } from "./useWebviewListener";

// GUI への遷移(会話欄表示)をトリガーするメッセージ種別。
type OpenGUIType =
  | "highlightedCode"
  | "focusContinueInput"
  | "focusContinueInputWithoutClear"
  | "newSession";

/** 会話欄を表示し、元のメッセージを再送信する listener を 1 種分登録する Hook。 */
function useOpenGUIListener(messageType: OpenGUIType) {
  const navigate = useNavigate();
  const location = useLocation();

  useWebviewListener(
    messageType,
    (data) => {
      // 既に会話欄(設定パネル併存を含む)が表示されている場合は遷移不要
      if (isChatVisiblePath(location.pathname)) {
        return;
      }
      void navigate("/");
      setTimeout(() => {
        window.postMessage(
          {
            messageType,
            data,
            messageId: uuidv4(),
          },
          "*",
        );
      }, 200);
    },
    [navigate, location.pathname],
  );
}

export const useNavigationListener = () => {
  // Hook はループ内で呼べないため、固定の 4 種を展開して登録する。
  useOpenGUIListener("highlightedCode");
  useOpenGUIListener("focusContinueInput");
  useOpenGUIListener("focusContinueInputWithoutClear");
  useOpenGUIListener("newSession");
};
