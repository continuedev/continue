import { act, screen, waitFor } from "@testing-library/react";
import type { ToolCallState } from "core";
import { beforeEach, describe, expect, it } from "vitest";
import { MockIdeMessenger } from "../../../context/MockIdeMessenger";
import { clearKeptOpenState } from "../../../hooks/useKeptOpenState";
import {
  newSession,
  setToolCallCalling,
  updateApplyState,
} from "../../../redux/slices/sessionSlice";
import { applyForEditTool } from "../../../redux/thunks/handleApplyStateUpdate";
import { renderWithProviders } from "../../../util/test/render";
import { CreateFile } from "./CreateFile";
import { EditFile } from "./EditFile";
import { FindAndReplaceDisplay } from "./FindAndReplace";
import FunctionSpecificToolCallDiv from "./FunctionSpecificToolCallDiv";

const ROOT = "file:///Users/user/workspace1";

function messenger() {
  const ide = new MockIdeMessenger();
  ide.responses["getGitRootPath"] = ROOT;
  return ide;
}

const replace = {
  fileUri: `${ROOT}/src/a.ts`,
  relativeFilePath: "src/a.ts",
  editingFileContents: "one\r\ntwo\r\n",
  newFileContents: "one\r\n2\r\n",
  edits: [{ old_string: "two", new_string: "2" }],
  toolCallId: "call-1",
  historyIndex: 0,
};

const PATCH =
  "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,2 @@\n one\r\n-two\r\n+2\r\n";

const patchButton = () =>
  screen.queryByRole("button", { name: "Copy as patch" });

const edit = {
  relativeFilePath: "src/a.ts",
  changes: "// ... existing code ...\n2",
  toolCallId: "call-1",
  historyIndex: 0,
};

const applied = {
  streamId: "s",
  toolCallId: "call-1",
  filepath: `${ROOT}/src/a.ts`,
  originalFileContent: "one\r\ntwo\r\n",
};

describe("Copy as patch", () => {
  beforeEach(() => clearKeptOpenState());

  it("copies a find-and-replace card's change from the keyboard", async () => {
    const { user } = await renderWithProviders(
      <FindAndReplaceDisplay {...replace} />,
      { mockIdeMessenger: messenger() },
    );
    const button = patchButton()!;
    button.focus();
    await user.keyboard("{Enter}");

    await screen.findByRole("button", { name: "Copied" });
    expect(await navigator.clipboard.readText()).toBe(PATCH);
  });

  it("is not offered when the card has only the searched text", async () => {
    await renderWithProviders(
      <FindAndReplaceDisplay
        {...replace}
        editingFileContents={undefined}
        newFileContents={undefined}
      />,
      { mockIdeMessenger: messenger() },
    );
    expect(patchButton()).toBeNull();
  });

  it("names the repository root, not the workspace folder, when there is one", async () => {
    const ide = messenger();
    ide.responses["getGitRootPath"] = "file:///Users/user";
    const { user } = await renderWithProviders(
      <FindAndReplaceDisplay {...replace} />,
      { mockIdeMessenger: ide },
    );
    await user.click(patchButton()!);
    await screen.findByRole("button", { name: "Copied" });
    expect(await navigator.clipboard.readText()).toContain(
      "diff --git a/workspace1/src/a.ts b/workspace1/src/a.ts\n",
    );
  });

  it("copies nothing for a file outside the workspace, and says what to do", async () => {
    const ide = messenger();
    ide.responses["getGitRootPath"] = undefined;
    const toasts: unknown[] = [];
    ide.responseHandlers["showToast"] = async (data) => {
      toasts.push(data);
      return undefined as never;
    };
    const { user } = await renderWithProviders(
      <FindAndReplaceDisplay {...replace} fileUri="file:///elsewhere/a.ts" />,
      { mockIdeMessenger: ide },
    );
    await navigator.clipboard.writeText("untouched");
    await user.click(patchButton()!);

    await waitFor(() => expect(toasts).toHaveLength(1));
    expect(JSON.stringify(toasts[0])).toContain("Open its folder");
    expect(await navigator.clipboard.readText()).toBe("untouched");
  });

  it("copies a created file as a new file", async () => {
    const { user } = await renderWithProviders(
      <CreateFile
        relativeFilepath="docs/n.md"
        fileContents={"a\nb"}
        historyIndex={0}
        patchable
      />,
      { mockIdeMessenger: messenger() },
    );
    await user.click(
      await screen.findByRole("button", { name: "Copy as patch" }),
    );
    await screen.findByRole("button", { name: "Copied" });
    expect(await navigator.clipboard.readText()).toBe(
      "diff --git a/docs/n.md b/docs/n.md\nnew file mode 100644\n--- /dev/null\n+++ b/docs/n.md\n@@ -0,0 +1,2 @@\n+a\n+b\n\\ No newline at end of file\n",
    );
  });

  it("is not offered for an overwrite or an append", async () => {
    await renderWithProviders(
      <CreateFile
        relativeFilepath="docs/n.md"
        fileContents="a"
        historyIndex={0}
        patchable={false}
      />,
      { mockIdeMessenger: messenger() },
    );
    await screen.findByRole("button", { name: "Copy code" });
    expect(patchButton()).toBeNull();
  });

  it("copies an edit_existing_file card's change once it is written", async () => {
    const { user, store } = await renderWithProviders(
      <EditFile
        relativeFilePath="src/a.ts"
        changes="// ... existing code ...\n2"
        toolCallId="call-1"
        historyIndex={0}
      />,
      { mockIdeMessenger: messenger() },
    );
    const state = {
      streamId: "s",
      toolCallId: "call-1",
      filepath: `${ROOT}/src/a.ts`,
      originalFileContent: "one\r\ntwo\r\n",
    };
    // While the change is still being written there is only its sketch
    await act(async () => {
      store.dispatch(
        updateApplyState({
          ...state,
          status: "streaming",
          fileContent: "sketch",
        }),
      );
    });
    expect(patchButton()).toBeNull();

    await act(async () => {
      store.dispatch(
        updateApplyState({
          ...state,
          status: "closed",
          fileWritten: true,
          fileContent: "one\r\n2\r\n",
        }),
      );
    });
    await user.click(patchButton()!);
    await screen.findByRole("button", { name: "Copied" });
    expect(await navigator.clipboard.readText()).toBe(PATCH);

    await act(async () => {
      store.dispatch(
        updateApplyState({
          ...state,
          status: "closed",
          rejected: true,
          fileContent: state.originalFileContent,
        }),
      );
    });
    expect(patchButton()).toBeNull();
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
  });

  // VS Code's vertical diff keeps the removed lines in the document until
  // the person accepts, and "done" carries that text
  it("is not offered while the diff waits to be accepted or rejected", async () => {
    const { store } = await renderWithProviders(<EditFile {...edit} />, {
      mockIdeMessenger: messenger(),
    });
    await act(async () => {
      store.dispatch(
        updateApplyState({
          ...applied,
          status: "done",
          fileContent: "one\r\ntwo\r\n2\r\n",
        }),
      );
    });
    expect(patchButton()).toBeNull();
    // Accepting one block of several keeps "done" with a half-resolved text
    await act(async () => {
      store.dispatch(
        updateApplyState({ streamId: "s", fileContent: "one\r\n2\r\n3" }),
      );
    });
    expect(patchButton()).toBeNull();
  });

  it("copies a file edit_existing_file created as a new file", async () => {
    const { user, store } = await renderWithProviders(<EditFile {...edit} />, {
      mockIdeMessenger: messenger(),
    });
    const created = { ...applied, originalFileContent: "" };
    await act(async () => {
      store.dispatch(
        updateApplyState({
          ...created,
          status: "streaming",
          createsFile: true,
          fileContent: "sketch",
        }),
      );
      // Later updates do not repeat the flag
      store.dispatch(
        updateApplyState({
          streamId: "s",
          status: "closed",
          fileWritten: true,
          fileContent: "a\n",
        }),
      );
    });
    await user.click(patchButton()!);
    await screen.findByRole("button", { name: "Copied" });
    expect(await navigator.clipboard.readText()).toBe(
      "diff --git a/src/a.ts b/src/a.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/a.ts\n@@ -0,0 +1,1 @@\n+a\n",
    );

    // Rejected: nothing was created, so there is nothing to copy
    await act(async () => {
      store.dispatch(
        updateApplyState({
          streamId: "s",
          status: "closed",
          rejected: true,
          fileContent: "",
        }),
      );
    });
    expect(patchButton()).toBeNull();
  });

  /** A session whose one tool call is in the given state. */
  const sessionWith = (status: ToolCallState["status"], name: string) =>
    newSession({
      sessionId: "session",
      title: "t",
      workspaceDirectory: "",
      history: [
        {
          message: { role: "assistant", content: "" },
          contextItems: [],
          toolCallStates: [
            {
              toolCallId: "call-1",
              status,
              parsedArgs: { filepath: "src/a.ts" },
              toolCall: {
                id: "call-1",
                type: "function",
                function: { name, arguments: "{}" },
              },
            },
          ],
        },
      ],
    });

  // The sketch of the first update is all the GUI holds of the file then
  it("offers no patch of an edit that failed to apply", async () => {
    const ide = messenger();
    const { store } = await renderWithProviders(<EditFile {...edit} />, {
      mockIdeMessenger: ide,
    });
    ide.responseHandlers["applyToFile"] = async () => {
      store.dispatch(
        updateApplyState({
          ...applied,
          status: "streaming",
          fileContent: "// ... existing code ...\n2",
        }),
      );
      return { notApplied: "file-changed" } as any;
    };
    await act(async () => {
      store.dispatch(sessionWith("generated", "edit_existing_file"));
      store.dispatch(setToolCallCalling({ toolCallId: "call-1" }));
      await store.dispatch(
        applyForEditTool({
          streamId: "s",
          toolCallId: "call-1",
          filepath: applied.filepath,
          text: "// ... existing code ...\n2",
        }),
      );
    });
    expect(store.getState().session.codeBlockApplyStates.states[0].status).toBe(
      "closed",
    );
    expect(patchButton()).toBeNull();
  });

  it("offers no patch of a close that does not say the file was written", async () => {
    const { store } = await renderWithProviders(<EditFile {...edit} />, {
      mockIdeMessenger: messenger(),
    });
    await act(async () => {
      store.dispatch(
        updateApplyState({
          ...applied,
          status: "closed",
          fileContent: "one\r\nsketch\r\n",
        }),
      );
    });
    expect(patchButton()).toBeNull();
  });

  // Saving after a reject can reformat the file: that is not the model's edit
  it("offers no patch of a rejected diff whose saved file differs", async () => {
    const { store } = await renderWithProviders(<EditFile {...edit} />, {
      mockIdeMessenger: messenger(),
    });
    await act(async () => {
      store.dispatch(
        updateApplyState({
          ...applied,
          status: "closed",
          fileWritten: true,
          fileContent: "one\r\n2\r\n",
        }),
      );
      store.dispatch(
        updateApplyState({
          streamId: "s",
          status: "closed",
          rejected: true,
          fileContent: "one\ntwo\n",
        }),
      );
    });
    expect(patchButton()).toBeNull();
  });

  it.each(["canceled", "errored"] as const)(
    "offers no find-and-replace patch for a %s call",
    async (status) => {
      const { store } = await renderWithProviders(
        <FindAndReplaceDisplay {...replace} />,
        { mockIdeMessenger: messenger() },
      );
      await act(async () => {
        store.dispatch(sessionWith(status, "single_find_and_replace"));
      });
      expect(patchButton()).toBeNull();
    },
  );

  // JetBrains does not say "rejected": the close only lacks the written file
  it("offers no find-and-replace patch once its diff closed unwritten", async () => {
    const { store } = await renderWithProviders(
      <FindAndReplaceDisplay {...replace} />,
      { mockIdeMessenger: messenger() },
    );
    await act(async () => {
      store.dispatch(updateApplyState({ ...applied, status: "closed" }));
    });
    expect(patchButton()).toBeNull();
  });

  // The card's arguments hold the whole edit: the file holds what was kept.
  // JetBrains sends no partlyRejected, only the file as it was written
  it.each([{ partlyRejected: true }, {}])(
    "copies only the accepted part of a find-and-replace edit (%o)",
    async (said) => {
      const before =
        "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n";
      const { user, store } = await renderWithProviders(
        <FindAndReplaceDisplay
          {...replace}
          editingFileContents={before}
          newFileContents={undefined}
          edits={[
            { old_string: "one", new_string: "1" },
            { old_string: "ten", new_string: "10" },
          ]}
        />,
        { mockIdeMessenger: messenger() },
      );
      await act(async () => {
        store.dispatch(
          updateApplyState({
            ...applied,
            ...said,
            status: "closed",
            numDiffs: 0,
            originalFileContent: before,
            fileContent: before.replace("one", "1"),
            fileWritten: true,
          }),
        );
      });
      await user.click(patchButton()!);
      await screen.findByRole("button", { name: "Copied" });
      expect(await navigator.clipboard.readText()).toBe(
        "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,4 +1,4 @@\n-one\n+1\n two\n three\n four\n",
      );
    },
  );

  it("offers no find-and-replace patch of a partly rejected edit whose file is not known", async () => {
    const { store } = await renderWithProviders(
      <FindAndReplaceDisplay {...replace} />,
      { mockIdeMessenger: messenger() },
    );
    await act(async () => {
      store.dispatch(
        updateApplyState({
          streamId: "s",
          toolCallId: "call-1",
          status: "closed",
          partlyRejected: true,
          fileWritten: true,
        }),
      );
    });
    expect(patchButton()).toBeNull();
  });

  it("offers no new-file patch for a rejected create call", async () => {
    await renderWithProviders(
      <FunctionSpecificToolCallDiv
        toolCallState={{
          toolCallId: "call-1",
          status: "canceled",
          parsedArgs: { filepath: "docs/n.md", contents: "a" },
          toolCall: {
            id: "call-1",
            type: "function",
            function: { name: "create_new_file", arguments: "{}" },
          },
        }}
        historyIndex={0}
      />,
      { mockIdeMessenger: messenger() },
    );
    await screen.findByRole("button", { name: "Copy code" });
    expect(patchButton()).toBeNull();
  });

  it("says git could not be reached when asking for the root fails", async () => {
    const ide = messenger();
    ide.responseHandlers["getGitRootPath"] = async () => {
      throw new Error("Cannot run program git");
    };
    const toasts: unknown[] = [];
    ide.responseHandlers["showToast"] = async (data) => {
      toasts.push(data);
      return undefined as never;
    };
    const { user } = await renderWithProviders(
      <FindAndReplaceDisplay {...replace} />,
      { mockIdeMessenger: ide },
    );
    await navigator.clipboard.writeText("untouched");
    await user.click(patchButton()!);

    await waitFor(() => expect(toasts).toHaveLength(1));
    expect(JSON.stringify(toasts[0])).toContain("git could not be reached");
    expect(JSON.stringify(toasts[0])).not.toContain("not in the open");
    expect(await navigator.clipboard.readText()).toBe("untouched");
  });

  // git cannot be run in a folder that is not there yet
  it("asks for the root from the nearest folder that exists", async () => {
    const ide = messenger();
    const asked: string[] = [];
    ide.responseHandlers["fileExists"] = async ({ filepath }) =>
      filepath === ROOT;
    ide.responseHandlers["getGitRootPath"] = async ({ dir }) => {
      asked.push(dir);
      return ROOT;
    };
    const { user } = await renderWithProviders(
      <CreateFile
        relativeFilepath="new/deep/n.md"
        fileContents="a"
        historyIndex={0}
        patchable
      />,
      { mockIdeMessenger: ide },
    );
    await user.click(
      await screen.findByRole("button", { name: "Copy as patch" }),
    );
    await screen.findByRole("button", { name: "Copied" });
    expect(asked).toEqual([ROOT]);
  });

  // The JetBrains document holds "\n" whatever the file on disk has
  it("says in JetBrains that the patch has LF line endings", async () => {
    localStorage.setItem("ide", JSON.stringify("jetbrains"));
    // Where ToolTip draws its text
    const portal = document.body.appendChild(document.createElement("div"));
    portal.id = "tooltip-portal-div";
    // What the webview asks JetBrains for when it starts
    const ide = messenger();
    ide.responses["jetbrains/getColors"] = {};
    ide.responses["jetbrains/onLoad"] = {
      windowId: "w",
      serverUrl: "",
      workspacePaths: [],
      vscMachineId: "",
      vscMediaUrl: "",
    };
    try {
      const { user } = await renderWithProviders(
        <FindAndReplaceDisplay {...replace} />,
        { mockIdeMessenger: ide },
      );
      await user.hover(patchButton()!);
      expect(
        await screen.findByText(/git apply --ignore-whitespace/),
      ).toBeTruthy();
    } finally {
      localStorage.removeItem("ide");
      portal.remove();
    }
  });
});
