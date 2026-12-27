// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { Editor } from "@tiptap/react";
import type { InputModifiers } from "core";
import { rifWithContentsToContextItem } from "core/commands/util";
import type { RefObject } from "react";
import { useWebviewListener } from "../../../hooks/useWebviewListener";
import { useAppSelector } from "../../../redux/hooks";
import { clearCodeToEdit } from "../../../redux/slices/editState";
import { setNewestToolbarPreviewForInput } from "../../../redux/slices/sessionSlice";
import type { AppDispatch } from "../../../redux/store";
import { loadSession, saveCurrentSession } from "../../../redux/thunks/session";
import { CodeBlock } from "./extensions/CodeBlock/CodeBlock";
import { PromptBlock } from "./extensions/Prompt/PromptBlock";
import { insertCurrentFileContextMention } from "./utils/insertCurrentFileContextMention";

function focusWhenReady(
  editor: Editor | null,
  position: "start" | "end" | undefined,
  { blurFirst = false }: { blurFirst?: boolean } = {},
): void {
  if (!editor) {
    return;
  }

  const tryFocus = (attempt: number) => {
    if (editor.isDestroyed) {
      return;
    }
    const dom = editor.view?.dom;
    if (dom?.isConnected) {
      if (blurFirst) {
        editor.commands.blur();
      }
      editor.commands.focus(position);
      return;
    }
    if (attempt < 20) {
      setTimeout(() => {
        tryFocus(attempt + 1);
      }, 20);
    }
  };

  tryFocus(0);
}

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
  onEnterRef: RefObject<(modifiers: InputModifiers) => void>;
  dispatch: AppDispatch;
  historyLength: number;
  inputId: string;
  editorFocusedRef: RefObject<boolean | undefined>;
}) {
  const activeContextProviders = useAppSelector(
    (state) => state.config.config.contextProviders,
  );
  const useCurrentFileAsContext = useAppSelector(
    (state) => state.config.config.experimental?.useCurrentFileAsContext,
  );
  const isInEdit = useAppSelector((state) => state.session.isInEdit);

  useWebviewListener(
    "isContinueInputFocused",
    () => {
      return !!editorFocusedRef.current;
    },
    [editorFocusedRef],
  );

  useWebviewListener(
    "userInput",
    (data) => {
      if (!editor) return;
      editor.commands.insertContent(data.input);
      onEnterRef.current({ useCodebase: false, noContext: true });
    },
    [editor, onEnterRef.current],
  );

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

      focusWhenReady(editor, "end", { blurFirst: true });
    },
    [historyLength, editor, dispatch],
  );

  useWebviewListener(
    "focusContinueInputWithoutClear",
    () => {
      focusWhenReady(editor, "end");
    },
    [editor],
  );

  useWebviewListener(
    "focusContinueInputWithNewSession",
    async () => {
      await dispatch(
        saveCurrentSession({
          openNewSession: true,
          generateTitle: true,
        }),
      );

      focusWhenReady(editor, "end");
    },
    [editor, dispatch],
  );

  useWebviewListener(
    "highlightedCode",
    (data) => {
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

      focusWhenReady(editor, "end", { blurFirst: true });
    },
    [editor, inputId, onEnterRef.current],
  );

  useWebviewListener(
    "isContinueInputFocused",
    () => {
      return !!editorFocusedRef.current;
    },
    [editorFocusedRef],
  );

  useWebviewListener(
    "focusContinueSessionId",
    async (data) => {
      if (!data.sessionId) return;

      await dispatch(
        loadSession({
          sessionId: data.sessionId,
          saveCurrentSession: true,
        }),
      );
    },
    [],
  );

  useWebviewListener(
    "newSession",
    () => {
      // do not insert current file context mention if we are in edit mode or if addFileContext is disabled
      if (!editor || isInEdit || !useCurrentFileAsContext) return;
      insertCurrentFileContextMention(editor, activeContextProviders);
    },
    [editor, activeContextProviders, isInEdit, useCurrentFileAsContext],
  );

  useWebviewListener(
    "addToChat",
    (data) => {
      if (!editor) return;
      const chain = editor.chain();

      for (const mention of data.data) {
        chain
          .insertContent({
            type: "mention",
            attrs: {
              id: mention.fullPath,
              query: mention.fullPath,
              itemType: mention.type,
              label: mention.name,
            },
          })
          .insertContent(" ");
      }

      chain.run();
    },
    [editor],
  );
}
