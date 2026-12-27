// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { ToWebviewProtocol } from "core/protocol/index.js";
import type { Message } from "core/protocol/messenger";
import { use, useEffect, useRef } from "react";
import { IdeMessengerContext } from "../context/IdeMessenger";

export function useWebviewListener<T extends keyof ToWebviewProtocol>(
  messageType: T,
  // handleEvent が await して respond に渡すため、同期戻り値も許容する
  // （core の IMessenger#on の handler 型と同じ形）。async を強制すると
  // await を含まない handler を生むことになる。
  handler: (
    data: ToWebviewProtocol[T][0],
  ) => ToWebviewProtocol[T][1] | Promise<ToWebviewProtocol[T][1]>,
  _dependencies?: unknown[],
  skip?: boolean,
) {
  const ideMessenger = use(IdeMessengerContext);
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (skip) {
      return;
    }

    const handleEvent = async (event: {
      data: Message<ToWebviewProtocol[T][0]>;
    }) => {
      if (event.data.messageType !== messageType) {
        return;
      }

      try {
        const result = await handlerRef.current(event.data.data);
        ideMessenger.respond(messageType, result, event.data.messageId);
      } catch (error) {
        console.error(`Error handling webview message: ${messageType}`, error);
        ideMessenger.respond(messageType, undefined, event.data.messageId);
      }
    };

    const listener = (event: { data: Message<ToWebviewProtocol[T][0]> }) => {
      void handleEvent(event);
    };

    window.addEventListener("message", listener);
    return () => {
      window.removeEventListener("message", listener);
    };
    // ideMessenger は context の singleton、messageType は呼び出し側の固定文字列で参照安定
  }, [skip, ideMessenger, messageType]);
}
