import { act, fireEvent, screen, within } from "@testing-library/react";
import { ToolCallState } from "core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearKeptOpenState,
  KeptOpenScope,
} from "../../../hooks/useKeptOpenState";
import { renderWithProviders } from "../../../util/test/render";
import * as toolCallArguments from "../../../util/toolCallArguments";
import { STREAMING_CARD_UPDATE_MS, ToolCallDiv } from "./index";

const SECRET = "sk-abcdefghijklmnopqrstuvwx";

function call(
  name: string,
  args: Record<string, unknown> | string,
  status: ToolCallState["status"],
  extra: Partial<ToolCallState> = {},
): ToolCallState {
  const raw = typeof args === "string" ? args : JSON.stringify(args);
  return {
    toolCallId: extra.toolCallId ?? "c1",
    status,
    toolCall: {
      id: extra.toolCallId ?? "c1",
      type: "function",
      function: { name, arguments: raw },
    },
    parsedArgs: typeof args === "string" ? {} : args,
    ...extra,
  };
}

const show = (states: ToolCallState[]) =>
  renderWithProviders(
    <KeptOpenScope id="row">
      <ToolCallDiv toolCallStates={states} historyIndex={1} />
    </KeptOpenScope>,
  );

const toggle = () => screen.getByTestId("tool-call-arguments-toggle");
const open = () => fireEvent.click(toggle());
const argument = (name: string) =>
  screen.getByTestId(`tool-call-argument-${name}`);

describe("the Arguments disclosure of a tool call card", () => {
  afterEach(() => {
    clearKeptOpenState();
    vi.restoreAllMocks();
  });

  it.each<[string, ToolCallState]>([
    [
      "arguments streaming",
      call("read_file", '{"filepath": "src/foo.ts', "generating", {
        parsedArgs: { filepath: "src/foo.ts" },
      }),
    ],
    [
      "waiting for approval",
      call("read_file", { filepath: "src/foo.ts" }, "generated"),
    ],
    ["running", call("read_file", { filepath: "src/foo.ts" }, "calling")],
    ["done", call("read_file", { filepath: "src/foo.ts" }, "done")],
    ["failed", call("read_file", { filepath: "src/foo.ts" }, "errored")],
    [
      "refused",
      call("read_file", { filepath: "src/foo.ts" }, "errored", {
        decision: { outcome: "refused" } as any,
      }),
    ],
    ["cancelled", call("read_file", { filepath: "src/foo.ts" }, "canceled")],
  ])(
    "is on the card while the call is %s, closed until opened",
    async (_, state) => {
      await show([state]);
      const button = toggle();
      expect(button.tagName).toBe("BUTTON");
      expect(button.textContent).toBe("Arguments");
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(screen.queryByTestId("tool-call-arguments")).toBeNull();

      // A button: Tab reaches it and Enter or Space presses it
      button.focus();
      expect(document.activeElement).toBe(button);
      open();
      expect(button.getAttribute("aria-expanded")).toBe("true");
      const panel = screen.getByTestId("tool-call-arguments");
      expect(button.getAttribute("aria-controls")).toBe(panel.id);
      expect(argument("filepath").textContent).toContain("src/foo.ts");
      // Not a live region: a screen reader does not hear every update
      expect(panel.closest("[aria-live]")).toBeNull();
    },
  );

  it.each<[string, ToolCallState]>([
    [
      "a terminal command",
      call("run_terminal_command", { command: "npm test" }, "done"),
    ],
    [
      "an edit",
      call(
        "single_find_and_replace",
        { filepath: "a.ts", old_string: "a", new_string: "b" },
        "done",
      ),
    ],
    [
      "a new file",
      call("create_new_file", { filepath: "a.ts", contents: "x" }, "done"),
    ],
    [
      "an MCP tool",
      call("mcp_ghidra_decompile", { address: "0x401000" }, "done"),
    ],
    [
      "a subagent",
      call("subagent", { agent: "explore", prompt: "Find it" }, "calling"),
    ],
    [
      "a failed plan",
      call("present_plan", { title: "Plan", steps: ["one"] }, "errored"),
    ],
  ])("is on the card of %s", async (_, state) => {
    await show([state]);
    open();
    const names = Object.keys(state.parsedArgs);
    for (const name of names) expect(argument(name)).toBeTruthy();
  });

  it("is on each card of a group of parallel calls", async () => {
    await show([
      call("read_file", { filepath: "a.ts" }, "done", { toolCallId: "a" }),
      call("read_file", { filepath: "b.ts" }, "done", { toolCallId: "b" }),
    ]);
    const toggles = screen.getAllByTestId("tool-call-arguments-toggle");
    expect(toggles).toHaveLength(2);
    fireEvent.click(toggles[1]);
    // Only the one that was opened
    expect(screen.getAllByTestId("tool-call-arguments")).toHaveLength(1);
    expect(argument("filepath").textContent).toContain("b.ts");
  });

  it("stays open for that call when its row is drawn again", async () => {
    const state = call("read_file", { filepath: "src/foo.ts" }, "done");
    const first = await show([state]);
    open();
    first.unmount();
    await show([state]);
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(argument("filepath")).toBeTruthy();
  });

  it("shows a string with its line breaks and any other value as JSON", async () => {
    await show([
      call(
        "create_new_file",
        { filepath: "a.ts", contents: "one\ntwo", options: { deep: [1, 2] } },
        "done",
        { toolCallId: "values" },
      ),
    ]);
    open();
    const contents = within(argument("contents")).getByTestId(
      "tool-call-argument-value",
    );
    expect(contents.textContent).toBe("one\ntwo");
    expect(contents.className).toContain("whitespace-pre-wrap");
    expect(contents.className).toContain("overflow-y-auto");
    expect(
      JSON.parse(
        within(argument("options")).getByTestId("tool-call-argument-value")
          .textContent!,
      ),
    ).toEqual({ deep: [1, 2] });
  });

  it("shows the start of a 5,000-line value with a count, and all of it on request", async () => {
    const body = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join("\n");
    await show([
      call("create_new_file", { filepath: "a.ts", contents: body }, "done", {
        toolCallId: "long",
      }),
    ]);
    open();
    const value = () =>
      within(argument("contents")).getByTestId("tool-call-argument-value");
    expect(value().textContent!.split("\n")).toHaveLength(40);
    const all = screen.getByTestId("tool-call-argument-show-all");
    expect(all.textContent).toBe("Show all (4,960 more lines)");
    expect(all.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(all);
    expect(value().textContent).toBe(body);
    expect(all.textContent).toBe("Show less");
  });

  it("hides a credential in the values, in the raw text and in what Copy copies", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    await show([
      call(
        "run_terminal_command",
        { command: `API_TOKEN=${SECRET} npm test` },
        "generated",
        { toolCallId: "secret" },
      ),
    ]);
    // After the render: the test setup installs a clipboard of its own
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    open();
    const panel = screen.getByTestId("tool-call-arguments");
    expect(panel.textContent).toContain("npm test");
    expect(panel.textContent).not.toContain(SECRET);

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toContain("command: API_TOKEN=");
    expect(writeText.mock.calls[0][0]).not.toContain(SECRET);
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();

    const raw = screen.getByRole("switch", { name: "Raw" });
    expect(raw.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(raw);
    expect(raw.getAttribute("aria-checked")).toBe("true");
    expect(panel.textContent).toContain('{"command":"API_TOKEN=');
    expect(panel.textContent).not.toContain(SECRET);
    fireEvent.click(screen.getByTestId("tool-call-arguments-copy"));
    expect(writeText.mock.calls[1][0]).toContain('{"command":"API_TOKEN=');
    expect(writeText.mock.calls[1][0]).not.toContain(SECRET);
  });

  it("stops saying Copied once what is shown is something else", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    await show([call("read_file", { filepath: "src/foo.ts" }, "done")]);
    open();
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Raw" }));
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
  });

  it("shows the exact text of arguments that are not JSON under Raw", async () => {
    const text = "{filepath: 'src/foo.ts'}";
    await show([call("read_file", text, "errored", { toolCallId: "bad" })]);
    open();
    expect(screen.getByTestId("tool-call-arguments-note").textContent).toBe(
      "The arguments are not valid JSON. Raw shows the text as the model sent it.",
    );
    fireEvent.click(screen.getByRole("switch", { name: "Raw" }));
    expect(screen.getByTestId("tool-call-argument-value").textContent).toBe(
      text,
    );
  });

  it("shows what the model sent for a call that was cut off and emptied", async () => {
    const sent = '{"filepath": "a.ts", "contents": "abc';
    await show([
      call("create_new_file", {}, "errored", {
        toolCallId: "cut",
        sentArguments: sent,
      }),
    ]);
    open();
    expect(screen.getByTestId("tool-call-arguments-note").textContent).toBe(
      "The arguments stop part-way, so the call was not run. Raw shows the text as it arrived.",
    );
    expect(argument("contents").textContent).toContain("abc");
    fireEvent.click(screen.getByRole("switch", { name: "Raw" }));
    expect(screen.getByTestId("tool-call-argument-value").textContent).toBe(
      sent,
    );
  });

  it("shows one block when the tool used what was sent, and both where they differ", async () => {
    await show([
      call("ls", { dirPath: "src", recursive: "true" }, "done", {
        toolCallId: "same",
      }),
    ]);
    open();
    expect(screen.queryByText("Sent by the model")).toBeNull();
    expect(screen.queryByText("Used")).toBeNull();
    document.body.innerHTML = "";

    await show([
      {
        ...call("ls", { dirPath: "src", recursive: "true" }, "done", {
          toolCallId: "differs",
        }),
        parsedArgs: { dirPath: "src", recursive: true },
        processedArgs: { dirUri: "file:///w/src" },
      },
    ]);
    open();
    expect(screen.getByText("Sent by the model")).toBeTruthy();
    expect(screen.getByText("Used")).toBeTruthy();
    const used = screen.getByTestId("tool-call-arguments-used");
    expect(within(used).getByTestId("tool-call-argument-dirUri")).toBeTruthy();
    expect(
      within(used).getByTestId("tool-call-argument-recursive"),
    ).toBeTruthy();
    // What was used as sent is not listed twice
    expect(within(used).queryByTestId("tool-call-argument-dirPath")).toBeNull();
  });

  it("says so when there is nothing to show", async () => {
    await show([call("read_file", "", "generating", { toolCallId: "none" })]);
    open();
    expect(screen.getByTestId("tool-call-arguments-note").textContent).toBe(
      "Waiting for the arguments.",
    );
    expect(screen.queryByRole("switch", { name: "Raw" })).toBeNull();
  });
});

describe("the Arguments view while a call streams", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    clearKeptOpenState();
    vi.restoreAllMocks();
  });

  const streaming = (contents: string): ToolCallState => {
    const args = { filepath: "src/foo.ts", contents };
    return {
      toolCallId: "stream",
      status: "generating",
      toolCall: {
        id: "stream",
        type: "function",
        // Cut before the closing quote and brace while it streams
        function: {
          name: "create_new_file",
          arguments: JSON.stringify(args).slice(0, -2),
        },
      },
      parsedArgs: args,
    };
  };
  const div = (contents: string) => (
    <KeptOpenScope id="row">
      <ToolCallDiv toolCallStates={[streaming(contents)]} historyIndex={1} />
    </KeptOpenScope>
  );

  it("shows whole values and marks the one being written, a few times a second and not per delta", async () => {
    const read = vi.spyOn(toolCallArguments, "describeArguments");
    const { rerender } = await renderWithProviders(div("l0"));
    // Closed, it reads nothing of the arguments
    expect(read).not.toHaveBeenCalled();
    open();
    expect(argument("filepath").getAttribute("data-arriving")).toBeNull();
    expect(argument("contents").getAttribute("data-arriving")).toBe("true");
    expect(
      within(argument("contents")).getByTestId("tool-call-argument-arriving")
        .textContent,
    ).toBe("still arriving");
    const before = read.mock.calls.length;

    // Twenty deltas inside one update window
    for (let n = 1; n <= 20; n++) {
      await act(async () => {
        rerender(
          div(Array.from({ length: n + 1 }, (_, i) => `l${i}`).join("\n")),
        );
      });
    }
    expect(read.mock.calls.length - before).toBeLessThanOrEqual(1);
    await act(async () => {
      vi.advanceTimersByTime(STREAMING_CARD_UPDATE_MS);
    });
    expect(read.mock.calls.length - before).toBeLessThanOrEqual(2);
    expect(
      within(argument("contents")).getByTestId("tool-call-argument-value")
        .textContent,
    ).toContain("l20");
  });
});
