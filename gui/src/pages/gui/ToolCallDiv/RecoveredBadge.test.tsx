import { fireEvent, screen } from "@testing-library/react";
import { ToolCallState } from "core";
import { toolNameRecovery } from "core/tools/callRecovery";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearKeptOpenState,
  KeptOpenScope,
} from "../../../hooks/useKeptOpenState";
import { renderWithProviders } from "../../../util/test/render";
import { ToolCallDiv } from "./index";

const call = (extra: Partial<ToolCallState> = {}): ToolCallState => ({
  toolCallId: "c1",
  status: "done",
  toolCall: {
    id: "c1",
    type: "function",
    function: { name: "read_file", arguments: '{"filepath":"a.ts"}' },
  },
  parsedArgs: { filepath: "a.ts" },
  ...extra,
});

const show = (state: ToolCallState) =>
  renderWithProviders(
    <KeptOpenScope id="row">
      <ToolCallDiv toolCallStates={[state]} historyIndex={1} />
    </KeptOpenScope>,
  );

const SENTENCE =
  "The model asked for Read, which is not a tool here. It was taken as read_file.";

describe("the Recovered badge", () => {
  afterEach(() => clearKeptOpenState());

  it("is on a repaired call, says what changed, and is in the Arguments view", async () => {
    await show(call({ recoveries: [toolNameRecovery("Read", "read_file")] }));
    const badge = screen.getByTestId("recovered-badge");
    expect(badge.textContent).toBe("Recovered");
    expect(badge.getAttribute("title")).toBe(SENTENCE);
    expect(screen.queryByTestId("recovery-list")).toBeNull();

    fireEvent.click(badge);
    expect(screen.getByTestId("recovery-list").textContent).toBe(SENTENCE);

    fireEvent.click(badge);
    fireEvent.click(screen.getByTestId("tool-call-arguments-toggle"));
    expect(screen.getByTestId("tool-call-arguments").textContent).toContain(
      SENTENCE,
    );
  });

  it("is not on a call that ran as it was sent", async () => {
    await show(call());
    expect(screen.queryByTestId("recovered-badge")).toBeNull();
  });
});
