import { Editor } from "@tiptap/react";
import { InputModifiers } from "core";
import { rifWithContentsToContextItem } from "core/commands/util";
import { MutableRefObject, useContext } from "react";
import { announce } from "../../a11y/announcer";
import { IdeMessengerContext } from "../../../context/IdeMessenger";
import { useWebviewListener } from "../../../hooks/useWebviewListener";
import { useAppSelector } from "../../../redux/hooks";
import { clearCodeToEdit } from "../../../redux/slices/editState";
import { setNewestToolbarPreviewForInput } from "../../../redux/slices/sessionSlice";
import { AppDispatch } from "../../../redux/store";
import { switchTo } from "../../../redux/sessions/switch";
import { saveCurrentSession } from "../../../redux/thunks/session";
import { CodeBlock, PromptBlock } from "./extensions";
import {
  describeAddToChat,
  describeAddToChatRefusals,
  planAddToChat,
} from "./utils/addToChat";
import { insertCurrentFileContextMention } from "./utils/insertCurrentFileContextMention";

/**
 * Hook for setting up main editor specific webview listeners
 */
export function useMainEditorWebviewListeners({
  editor,
  onEnterRef,
  dispatch,
  historyLength,
  inputId,
  editorFocusedRef,
}: {
  editor: Editor | null;
  onEnterRef: MutableRefObject<(modifiers: InputModifiers) => void>;
  dispatch: AppDispatch;
  historyLength: number;
  inputId: string;
  editorFocusedRef: MutableRefObject<boolean | undefined>;
}) {
  const activeContextProviders = useAppSelector(
    (state) => state.config.config.contextProviders,
  );
  const useCurrentFileAsContext = useAppSelector(
    (state) => state.config.config.experimental?.useCurrentFileAsContext,
  );
  const isInEdit = useAppSelector((state) => state.session.isInEdit);
  const ideMessenger = useContext(IdeMessengerContext);

  useWebviewListener(
    "isContinueInputFocused",
    async () => {
      return !!editorFocusedRef.current;
    },
    [editorFocusedRef],
  );

  useWebviewListener(
    "userInput",
    async (data) => {
      if (!editor) return;
      editor.commands.insertContent(data.input);
      onEnterRef.current({ useCodebase: false, noContext: true });
    },
    [editor, onEnterRef.current],
  );

  useWebviewListener("jetbrains/editorInsetRefresh", async () => {
    editor?.chain().clearContent(false).focus().run();
  });

  useWebviewListener(
    "focusContinueInput",
    async () => {
      dispatch(clearCodeToEdit());

      if (historyLength > 0) {
        await dispatch(
          saveCurrentSession({
            openNewSession: false,
            generateTitle: true,
          }),
        );
      }

      setTimeout(() => {
        // The editor may be gone by then (a session switch, an unmount)
        if (!editor || editor.isDestroyed) return;
        editor.commands.blur();
        editor.commands.focus("end");
      }, 20);
    },
    [historyLength, editor, dispatch],
  );

  useWebviewListener(
    "focusContinueInputWithoutClear",
    async () => {
      setTimeout(() => {
        if (!editor || editor.isDestroyed) return;
        editor.commands.focus("end");
      }, 20);
    },
    [editor],
  );

  useWebviewListener(
    "focusContinueInputWithNewSession",
    async () => {
      // Ctrl+L: running work is stopped only when the person says so (NI1)
      const outcome = await dispatch(switchTo({ action: "newSession" }));
      if (outcome === "stayed") return;

      setTimeout(() => {
        if (!editor || editor.isDestroyed) return;
        editor.commands.focus("end");
      }, 20);
    },
    [editor, dispatch],
  );

  useWebviewListener(
    "highlightedCode",
    async (data) => {
      if (!editor) return;

      const contextItem = rifWithContentsToContextItem(
        data.rangeInFileWithContents,
      );

      let index = 0;
      for (const el of editor.getJSON()?.content ?? []) {
        // Prevent exact duplicate code blocks
        if (el.attrs?.item?.name === contextItem.name) {
          return;
        }

        if (el.type === CodeBlock.name || el.type === PromptBlock.name) {
          index += 2;
        } else {
          break;
        }
      }

      editor
        .chain()
        .insertContentAt(index, {
          type: CodeBlock.name,
          attrs: {
            item: contextItem,
            inputId,
          },
        })
        .run();

      dispatch(
        setNewestToolbarPreviewForInput({
          inputId,
          contextItemId: contextItem.id.itemId,
        }),
      );

      if (data.prompt) {
        editor.commands.focus("end");
        editor.commands.insertContent(data.prompt);
      }

      if (data.shouldRun) {
        onEnterRef.current({ useCodebase: false, noContext: true });
      }

      setTimeout(() => {
        if (editor.isDestroyed) return;
        editor.commands.blur();
        editor.commands.focus("end");
      }, 20);
    },
    [editor, inputId, onEnterRef.current],
  );

  useWebviewListener(
    "isContinueInputFocused",
    async () => {
      return !!editorFocusedRef.current;
    },
    [editorFocusedRef],
  );

  useWebviewListener(
    "focusContinueSessionId",
    async (data) => {
      if (!data.sessionId) return;
      await dispatch(switchTo({ to: data.sessionId, action: "openSession" }));
    },
    [],
  );

  useWebviewListener(
    "newSession",
    async () => {
      // do not insert current file context mention if we are in edit mode or if addFileContext is disabled
      if (!editor || isInEdit || !useCurrentFileAsContext) return;
      insertCurrentFileContextMention(editor, activeContextProviders);
    },
    [editor, activeContextProviders, isInEdit, useCurrentFileAsContext],
  );

  useWebviewListener(
    "addToChat",
    async (data) => {
      if (!editor || editor.isDestroyed) return;
      const plan = planAddToChat(data, editor.getJSON(), {
        file: activeContextProviders.some((p) => p.title === "file"),
        folder: activeContextProviders.some((p) => p.title === "folder"),
      });

      // At the cursor when the input already has focus, otherwise at the end;
      // either way the input is focused afterwards.
      const chain = editor
        .chain()
        .focus(editorFocusedRef.current ? undefined : "end");
      if (plan.content.length) {
        chain.insertContent(plan.content);
      }
      chain.run();

      announce(describeAddToChat(plan));
      const refusals = describeAddToChatRefusals(plan);
      if (refusals) {
        ideMessenger.post("showToast", ["warning", refusals]);
      }
    },
    [editor, activeContextProviders, editorFocusedRef, ideMessenger],
  );
}
