import { act } from "@testing-library/react";
import { readFileTool } from "core/tools/definitions/readFile";
import { LEAKED_CALL_NUDGE } from "core/util/turnEnd";
import {
  addAndSelectMockLlm,
  triggerConfigUpdate,
} from "../../../util/test/config";
import { renderWithProviders } from "../../../util/test/render";
import {
  getElementByTestId,
  sendInputWithMockedResponse,
  verifyNotPresentByTestId,
} from "../../../util/test/utils";
import { Chat } from "../Chat";

// The reply seen from Qwen3 Coder on Bedrock, with this surface's tool name
const REPLY = `I need to use the correct tool call format. Let me read the file first to see its contents.

<function=read_file>
<parameter=filepath>
notes.txt
</parameter>
</function>
</tool_call>`;

async function send(reply: string) {
  const rendered = await renderWithProviders(<Chat />);
  const { ideMessenger, store } = rendered;
  ideMessenger.responses["getWorkspaceDirs"] = ["file:///workspace"];
  ideMessenger.responses["getOpenFiles"] = [] as any;
  ideMessenger.responses["context/getSymbolsForFiles"] = {};
  await act(async () => {
    addAndSelectMockLlm(store, ideMessenger);
    triggerConfigUpdate({
      store,
      ideMessenger,
      editConfig: (config) => ({ ...config, tools: [readFileTool] }),
    });
  });
  await sendInputWithMockedResponse(ideMessenger, "read notes.txt", [
    { role: "assistant", content: reply },
  ]);
  return rendered;
}

test("a reply that is still a tool call in text after the nudge says so on the message", async () => {
  const { store } = await send(REPLY);
  const notice = await getElementByTestId("text-tool-call-not-run");
  expect(notice.textContent).toContain("nothing ran");
  const history = store.getState().session.history;
  // one corrective round, then the notice on the last reply only
  expect(
    history.filter((h) => String(h.message.content).includes(LEAKED_CALL_NUDGE))
      .length,
  ).toBeLessThanOrEqual(1);
  expect(history.filter((h) => h.textToolCallNotRun)).toHaveLength(1);
  expect(history.at(-1)?.textToolCallNotRun).toBe(true);
}, 20000);

test("an ordinary reply carries no such notice", async () => {
  await send("I read notes.txt.");
  await getElementByTestId("continue-input-box-main-editor-input");
  await verifyNotPresentByTestId("text-tool-call-not-run");
}, 20000);
