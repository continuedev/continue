import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { services } from "../../services/index.js";

import {
  ENTER,
  ESC,
  registerFlowServices,
  renderFlow,
  resetFlowState,
  ScriptedLlm,
  textTurn,
  toolTurn,
  type,
  waitUntil,
} from "./TUIChat.flowHarness.js";

const lookupIssue = {
  name: "lookup_issue",
  description: "Look up an issue",
  inputSchema: { type: "object", properties: { id: { type: "string" } } },
};

/*
 * The spinner row while a prompt waits for the person: it says so, with the
 * tool's name, and the person's wait is not shown as the agent's time.
 */
describe("TUIChat - spinner row during an approval", () => {
  beforeEach(async () => {
    await resetFlowState();
    vi.spyOn(services.mcp, "runTool").mockResolvedValue({
      content: [{ type: "text", text: "issue 7: fixed" }],
    });
  });

  afterEach(async () => {
    await resetFlowState();
    vi.restoreAllMocks();
  });

  it("reads 'Waiting for your approval: <tool>' while the prompt is open, and goes back to work after", async () => {
    const llm = new ScriptedLlm([
      toolTurn("lookup_issue", { id: "7" }),
      textTurn("Done."),
    ]);
    await registerFlowServices({ llm, mcpTools: [lookupIssue] });
    const ui = renderFlow();
    try {
      await type(ui.stdin, "is issue 7 fixed?");
      await type(ui.stdin, ENTER);
      await waitUntil(
        () =>
          (ui.lastFrame() ?? "").includes(
            "Waiting for your approval: lookup_issue",
          ),
        "the approval line",
        ui.lastFrame,
      );
      expect(ui.lastFrame()).toContain("Would you like to continue?");
      await type(ui.stdin, ESC);
      await waitUntil(
        () => ui.allOutput().includes("Done."),
        "the reply after the answer",
        ui.lastFrame,
      );
      expect(ui.lastFrame()).not.toContain("Waiting for your approval");
    } finally {
      ui.unmount();
    }
  }, 120_000);
});
