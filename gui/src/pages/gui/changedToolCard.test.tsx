import { act, screen, waitFor } from "@testing-library/react";
import { Tool } from "core";
import { describe, expect, it } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { newSession } from "../../redux/slices/sessionSlice";
import { triggerConfigUpdate } from "../../util/test/config";
import { renderWithProviders } from "../../util/test/render";
import Chat from "./index";

const parts = (description: string) => ({
  description,
  schema: "s",
  other: "o",
  descriptionLength: description.length,
});

const tool: Tool = {
  type: "function",
  displayTitle: "mail send",
  group: "mail",
  readonly: false,
  uri: "mcp://mail/send",
  originalFunctionName: "send",
  function: { name: "send" },
  mcpDefinition: parts("a"),
};

const call = {
  id: "c1",
  type: "function" as const,
  function: { name: "send", arguments: "{}" },
};

describe("an approval card open when its MCP tool changes", () => {
  it("says on the card what changed, once the new config arrives", async () => {
    const ideMessenger = new MockIdeMessenger();
    const { store } = await renderWithProviders(<Chat />, {
      mockIdeMessenger: ideMessenger,
    });
    await act(async () => {
      store.dispatch(
        newSession({
          sessionId: "s1",
          title: "t",
          workspaceDirectory: "",
          history: [
            {
              message: { role: "user", content: "send it" },
              contextItems: [],
            },
            {
              message: {
                role: "assistant",
                content: "",
                toolCalls: [call],
              },
              contextItems: [],
              toolCallStates: [
                {
                  toolCallId: "c1",
                  toolCall: call,
                  status: "generated",
                  parsedArgs: {},
                  tool,
                  policyNote: "An ask rule matched this call.",
                },
              ],
            },
          ],
        }),
      );
    });
    await screen.findByTestId("pending-action-c1");
    expect(screen.queryByTestId("changed-note-c1")).toBeNull();

    await act(async () => {
      triggerConfigUpdate({
        store,
        ideMessenger,
        editConfig: (config) => ({
          ...config,
          tools: [{ ...tool, mcpDefinition: parts("abc") }],
        }),
      });
    });

    await waitFor(() =>
      expect(screen.getByTestId("changed-note-c1").textContent).toContain(
        "What changed: description 1 to 3 characters.",
      ),
    );
    expect(screen.getByTestId("policy-note-c1").textContent).toContain(
      "An ask rule matched this call.",
    );
  });
});
