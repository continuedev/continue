import { describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import {
  newSession,
  setToolCallCalling,
  updateApplyState,
} from "../slices/sessionSlice";
import { setupStore } from "../store";
import { findToolCallById } from "../util";
import {
  applyForEditTool,
  handleApplyStateUpdate,
} from "./handleApplyStateUpdate";
import { streamResponseAfterToolCall } from "./streamResponseAfterToolCall";

vi.mock("./streamResponseAfterToolCall", () => ({
  streamResponseAfterToolCall: vi.fn(() => ({
    type: "test/streamResponseAfterToolCall",
  })),
}));

const ORIGINAL = "a\nb\nc\n";
const ids = { streamId: "stream", toolCallId: "call", filepath: "src/a.ts" };

function setup(tool = "edit_existing_file") {
  const ideMessenger = new MockIdeMessenger();
  const store = setupStore({ ideMessenger });
  store.dispatch(
    newSession({
      sessionId: "s",
      title: "t",
      workspaceDirectory: "",
      history: [
        {
          message: { role: "assistant", content: "" },
          contextItems: [],
          toolCallStates: [
            {
              toolCallId: "call",
              toolCall: {
                id: "call",
                type: "function",
                function: { name: tool, arguments: "{}" },
              },
              parsedArgs: { filepath: "src/a.ts" },
              status: "generated",
            },
          ],
        },
      ],
    } as any),
  );
  store.dispatch(setToolCallCalling({ toolCallId: "call" }));
  return { store, ideMessenger };
}

/**
 * The IDE's side of an apply whose diff stream throws: it says streaming,
 * reverts and closes the diff, and only then answers the request with the error.
 */
async function applyThatStops(fileLeft: string, tool?: string) {
  const { store, ideMessenger } = setup(tool);
  ideMessenger.responseHandlers["applyToFile"] = (async () => {
    store.dispatch(
      updateApplyState({
        ...ids,
        status: "streaming",
        originalFileContent: ORIGINAL,
        fileContent: "the proposed change",
      }),
    );
    await store.dispatch(
      handleApplyStateUpdate({
        ...ids,
        status: "closed",
        numDiffs: 0,
        fileContent: fileLeft,
        failed: true,
      }),
    );
    throw new Error("Error streaming diffs: socket hang up");
  }) as never;

  await store.dispatch(
    applyForEditTool({ ...ids, text: "the proposed change" }),
  );
  const state = findToolCallById(store.getState().session.history, "call")!;
  return {
    status: state.status,
    result: state.output?.map((item) => item.content).join("\n") ?? "",
  };
}

describe("a diff that stops with an error is not a successful edit", () => {
  it("tells the model the edit failed and the file is as it was", async () => {
    const { status, result } = await applyThatStops(ORIGINAL);

    expect(status).toBe("errored");
    expect(result).not.toMatch(/Successfully edited/);
    expect(result).toContain(
      "edit_existing_file did not change src/a.ts: the apply step failed.",
    );
    expect(result).toContain("socket hang up");
    expect(result).toContain("src/a.ts is as it was before this call.");
    expect(result).not.toContain("single_find_and_replace");
    expect(result).toContain(
      "Tell the person that the edit could not be applied",
    );
  });

  it("tells the model when the file was left partly changed", async () => {
    const { status, result } = await applyThatStops("a\n");

    expect(status).toBe("errored");
    expect(result).toContain("edit_existing_file did not finish editing");
    expect(result).toContain(
      "src/a.ts is not as it was before this call: it may hold part of this edit and be missing lines it had.",
    );
    expect(result).toContain(
      "Tell the person that the apply step failed part-way",
    );
    expect(result).not.toContain("read_file");
    expect(result).not.toContain("create_new_file");
  });

  it("does not tell a find-and-replace to use itself again", async () => {
    const { result } = await applyThatStops(
      ORIGINAL,
      "single_find_and_replace",
    );

    expect(result).not.toContain("with single_find_and_replace");
    expect(result).not.toContain("create_new_file");
    expect(result).toContain(
      "Tell the person that the editor could not apply the edit",
    );
  });

  it("waits for the retry: a failed first diff does not end the call", async () => {
    const { store } = setup();
    vi.mocked(streamResponseAfterToolCall).mockClear();
    await store.dispatch(
      handleApplyStateUpdate({ ...ids, status: "closed", failed: true }),
    );

    expect(
      findToolCallById(store.getState().session.history, "call")!.status,
    ).toBe("calling");
    expect(streamResponseAfterToolCall).not.toHaveBeenCalled();

    // The second model's diff arrives and is accepted
    await store.dispatch(handleApplyStateUpdate({ ...ids, status: "done" }));
    await store.dispatch(handleApplyStateUpdate({ ...ids, status: "closed" }));

    expect(
      findToolCallById(store.getState().session.history, "call")!.status,
    ).toBe("done");
    expect(
      store.getState().session.codeBlockApplyStates.states[0].failed,
    ).toBeUndefined();
  });
});

describe("a diff rejected in a JetBrains or VS Code editor", () => {
  it("cancels the call and says nothing was successfully edited", async () => {
    const { store } = setup();
    vi.mocked(streamResponseAfterToolCall).mockClear();
    // What the IDE sends: no file content to go by, only the flag
    await store.dispatch(
      handleApplyStateUpdate({
        ...ids,
        status: "closed",
        numDiffs: 0,
        fileContent: "not implemented",
        rejected: true,
      }),
    );

    const state = findToolCallById(store.getState().session.history, "call")!;
    expect(state.status).toBe("canceled");
    expect(
      state.output?.map((item) => item.content).join("\n") ?? "",
    ).not.toMatch(/Successfully edited/);
    expect(streamResponseAfterToolCall).not.toHaveBeenCalled();
  });
});

describe("a diff accepted in part", () => {
  const said = () =>
    "The person accepted part of this edit of src/a.ts and rejected the rest";

  it("says so, not that the file was edited, on both of the diff's closes", async () => {
    const { store } = setup();
    const close = { ...ids, status: "closed" as const, numDiffs: 0 };
    const result = () =>
      findToolCallById(store.getState().session.history, "call")!
        .output?.map((item) => item.content)
        .join("\n") ?? "";

    await store.dispatch(
      handleApplyStateUpdate({ ...close, partlyRejected: true }),
    );
    expect(result()).toContain(said());
    expect(result()).toContain("read_file");
    expect(result()).not.toMatch(/Successfully edited/);

    // The second close races the first and may not carry the flag
    await store.dispatch(handleApplyStateUpdate(close));
    expect(result()).toContain(said());
    expect(result()).not.toMatch(/Successfully edited/);
  });
});

/**
 * JetBrains: an apply that fails before a diff opens closes with `failed`,
 * and `applyToFile` is answered without an error message.
 */
describe("an apply that fails before a diff opens", () => {
  const failedClose = { ...ids, status: "closed" as const, failed: true };
  const stateOf = (store: ReturnType<typeof setup>["store"]) => {
    const state = findToolCallById(store.getState().session.history, "call")!;
    return {
      status: state.status,
      result: state.output?.map((item) => item.content).join("\n") ?? "",
    };
  };

  it("names the reason the response gives", async () => {
    const { store, ideMessenger } = setup();
    ideMessenger.responseHandlers["applyToFile"] = (async () => {
      await store.dispatch(handleApplyStateUpdate(failedClose));
      return { notApplied: "no-apply-model" };
    }) as never;

    await store.dispatch(applyForEditTool({ ...ids, text: "x" }));

    expect(stateOf(store).status).toBe("errored");
    expect(stateOf(store).result).toContain("No model is available");
  });

  it.each(["before", "after"])(
    "ends the call when the close arrives %s a response that names no error",
    async (order) => {
      const { store, ideMessenger } = setup();
      vi.mocked(streamResponseAfterToolCall).mockClear();
      ideMessenger.responseHandlers["applyToFile"] = (async () => {
        if (order === "before") {
          await store.dispatch(handleApplyStateUpdate(failedClose));
        }
      }) as never;

      await store.dispatch(applyForEditTool({ ...ids, text: "x" }));
      if (order === "after") {
        await store.dispatch(handleApplyStateUpdate(failedClose));
      }

      expect(stateOf(store).status).toBe("errored");
      expect(stateOf(store).result).toContain(
        "edit_existing_file did not change src/a.ts: the apply step failed.",
      );
      expect(stateOf(store).result).toContain(
        "Tell the person that the apply step failed",
      );
      expect(stateOf(store).result).not.toContain("read_file");
      expect(stateOf(store).result).not.toContain("create_new_file");
      expect(streamResponseAfterToolCall).toHaveBeenCalledTimes(1);
    },
  );
});
