import { screen, waitFor } from "@testing-library/react";
import { BuiltInToolNames } from "core/tools/builtIn";
import { describe, expect, it } from "vitest";
import {
  createMockStore,
  getEmptyRootState,
} from "../../../../util/test/mockStore";
import { renderWithProviders } from "../../../../util/test/render";
import { LumpToolbar } from "./LumpToolbar";

const backgroundedCall = {
  toolCallId: "t1",
  status: "done" as const,
  parsedArgs: { command: "npm run dev" },
  toolCall: {
    id: "t1",
    type: "function" as const,
    function: {
      name: BuiltInToolNames.RunTerminalCommand,
      arguments: '{"command":"npm run dev"}',
    },
  },
  output: [
    {
      name: "Terminal",
      description: "Terminal command output",
      content: "ready on :3000\n",
      status:
        "Command moved to background. It keeps running. Output is still captured; read it with read_command_output and end it with stop_command.",
    },
  ],
};

async function setup(options: {
  calling?: boolean;
  backgrounded?: boolean;
  stillRunning?: boolean;
  laterUserTurn?: boolean;
}) {
  const base = getEmptyRootState();
  const call = options.calling
    ? { ...backgroundedCall, status: "calling" as const, output: [] }
    : backgroundedCall;
  const history: typeof base.session.history = [
    {
      message: { id: "u1", role: "user", content: "run it" },
      contextItems: [],
    },
    {
      message: { id: "a1", role: "assistant", content: "" },
      contextItems: [],
      toolCallStates: options.backgrounded || options.calling ? [call] : [],
    },
  ];
  if (options.laterUserTurn) {
    history.push({
      message: { id: "u2", role: "user", content: "next" },
      contextItems: [],
    });
  }
  const store = createMockStore({
    session: { ...base.session, history },
  });
  store.mockIdeMessenger.responses["process/isBackgrounded"] =
    options.stillRunning !== false;
  const view = await renderWithProviders(<LumpToolbar />, {
    store: store as never,
    mockIdeMessenger: store.mockIdeMessenger,
  });
  return { ...view, store };
}

describe("LumpToolbar terminal Stop", () => {
  it("shows Stop Terminal while a command is calling", async () => {
    await setup({ calling: true });
    expect(screen.getByText("Stop Terminal")).toBeInTheDocument();
  });

  it("keeps Stop Terminal after Move to background while the process is still running", async () => {
    await setup({ backgrounded: true, stillRunning: true });
    await waitFor(() =>
      expect(screen.getByText("Stop Terminal")).toBeInTheDocument(),
    );
  });

  it("keeps Stop Terminal for a backgrounded command from an earlier turn", async () => {
    await setup({
      backgrounded: true,
      stillRunning: true,
      laterUserTurn: true,
    });
    await waitFor(() =>
      expect(screen.getByText("Stop Terminal")).toBeInTheDocument(),
    );
  });

  it("hides Stop Terminal once core says the backgrounded process has ended", async () => {
    await setup({ backgrounded: true, stillRunning: false });
    await waitFor(() =>
      expect(screen.queryByText("Stop Terminal")).not.toBeInTheDocument(),
    );
  });

  it("hides Stop Terminal when the poll fails and the tool result already says the command finished", async () => {
    const finished = {
      ...backgroundedCall,
      output: [
        {
          ...backgroundedCall.output[0],
          status: "Command completed",
        },
      ],
    };
    const base = getEmptyRootState();
    const store = createMockStore({
      session: {
        ...base.session,
        history: [
          {
            message: { id: "u1", role: "user", content: "run it" },
            contextItems: [],
          },
          {
            message: { id: "a1", role: "assistant", content: "" },
            contextItems: [],
            toolCallStates: [finished],
          },
        ],
      },
    });
    store.mockIdeMessenger.responseHandlers["process/isBackgrounded"] =
      async () => {
        throw new Error("host did not answer");
      };
    await renderWithProviders(<LumpToolbar />, {
      store: store as never,
      mockIdeMessenger: store.mockIdeMessenger,
    });
    await waitFor(() =>
      expect(screen.queryByText("Stop Terminal")).not.toBeInTheDocument(),
    );
  });

  it("keeps Stop Terminal for a command started in the background", async () => {
    const started = {
      ...backgroundedCall,
      output: [
        {
          ...backgroundedCall.output[0],
          status: "Command is running in the background...",
        },
      ],
    };
    const base = getEmptyRootState();
    const store = createMockStore({
      session: {
        ...base.session,
        history: [
          {
            message: { id: "u1", role: "user", content: "run it" },
            contextItems: [],
          },
          {
            message: { id: "a1", role: "assistant", content: "" },
            contextItems: [],
            toolCallStates: [started],
          },
        ],
      },
    });
    store.mockIdeMessenger.responses["process/isBackgrounded"] = true;
    await renderWithProviders(<LumpToolbar />, {
      store: store as never,
      mockIdeMessenger: store.mockIdeMessenger,
    });
    await waitFor(() =>
      expect(screen.getByText("Stop Terminal")).toBeInTheDocument(),
    );
  });
});
