import { Editor } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { UndoRedo } from "@tiptap/extensions";
import { closeHistory } from "@tiptap/pm/history";
import { EditorContent } from "@tiptap/react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEditorEventHandlers } from "./keyHandlers";

/**
 * The input as the chat mounts it: the editor's own keymap on the editor
 * element, and the wrapper's key handler around it.
 */
function Input(props: { editor: Editor; focused: boolean }) {
  const { handleKeyDown } = useEditorEventHandlers({
    editor: props.editor,
    isOSREnabled: false,
    editorFocusedRef: { current: props.focused },
    setActiveKey: () => {},
  });
  return (
    <div onKeyDown={handleKeyDown}>
      <EditorContent editor={props.editor} />
    </div>
  );
}

/** Each call is one undo step, as typing with a pause between is. */
function typeStep(editor: Editor, text: string) {
  editor.commands.insertContent(text);
  editor.view.dispatch(closeHistory(editor.state.tr));
}

function press(editor: Editor, key: string, shiftKey = false) {
  const event = new KeyboardEvent("keydown", {
    key,
    // A browser sends the key's code too, and the keymap reads it with Shift
    keyCode: key.toUpperCase().charCodeAt(0),
    ctrlKey: true,
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    editor.view.dom.dispatchEvent(event);
  });
  return event;
}

describe("undo and redo keys in the chat input (VS Code)", () => {
  let editor: Editor;
  // Stands in for VS Code's own key listener on the webview's window, which
  // answers Ctrl+Z by sending an undo back to the page
  const hostListener = vi.fn();
  let platform: PropertyDescriptor | undefined;

  beforeEach(() => {
    platform = Object.getOwnPropertyDescriptor(window.navigator, "platform");
    Object.defineProperty(window.navigator, "platform", {
      value: "Linux x86_64",
      configurable: true,
    });
    editor = new Editor({
      extensions: [Document, Paragraph, Text, UndoRedo],
    });
    window.addEventListener("keydown", hostListener);
  });

  afterEach(() => {
    window.removeEventListener("keydown", hostListener);
    hostListener.mockClear();
    cleanup();
    editor.destroy();
    if (platform) {
      Object.defineProperty(window.navigator, "platform", platform);
    } else {
      delete (window.navigator as { platform?: string }).platform;
    }
  });

  function mount(focused: boolean) {
    render(<Input editor={editor} focused={focused} />);
    act(() => {
      typeStep(editor, "HELLO ");
      typeStep(editor, "WORLD ");
      typeStep(editor, "AGAIN");
    });
    expect(editor.getText()).toBe("HELLO WORLD AGAIN");
  }

  it.each([true, false])(
    "Ctrl+Z takes one step back and is kept from the host (editor focus known: %s)",
    (focused) => {
      mount(focused);

      press(editor, "z");
      expect(editor.getText()).toBe("HELLO WORLD ");
      press(editor, "z");
      expect(editor.getText()).toBe("HELLO ");
      expect(hostListener).not.toHaveBeenCalled();
    },
  );

  it.each([true, false])(
    "Ctrl+Shift+Z and Ctrl+Y take one step forward and are kept from the host (editor focus known: %s)",
    (focused) => {
      mount(focused);
      press(editor, "z");
      press(editor, "z");
      press(editor, "z");
      expect(editor.getText()).toBe("");

      // With Shift held the key arrives as a capital
      press(editor, "Z", true);
      expect(editor.getText()).toBe("HELLO ");
      press(editor, "y");
      expect(editor.getText()).toBe("HELLO WORLD ");
      expect(hostListener).not.toHaveBeenCalled();
    },
  );

  it("leaves other Ctrl keys to the host", () => {
    mount(true);
    press(editor, "l");
    expect(hostListener).toHaveBeenCalledTimes(1);
    expect(editor.getText()).toBe("HELLO WORLD AGAIN");
  });
});
