import { screen } from "@testing-library/react";
import { Tool, ToolCallState } from "core";
import {
  holdQuestionTool,
  remindMeTool,
} from "core/tools/definitions/loopTools";
import { readFileTool } from "core/tools/definitions/readFile";
import { searchToolsTool } from "core/tools/definitions/searchTools";
import { describe, expect, it } from "vitest";
import { renderWithProviders } from "../../../util/test/render";
import { SimpleToolCallUI } from "./SimpleToolCallUI";
import { ToolCallDisplay } from "./ToolCallDisplay";
import { ToolCallStatusMessage, toolCallTitle } from "./ToolCallStatusMessage";

function call(
  name: string,
  parsedArgs: Record<string, unknown>,
  status: ToolCallState["status"] = "generated",
): ToolCallState {
  return {
    toolCallId: "t1",
    status,
    parsedArgs,
    toolCall: {
      id: "t1",
      type: "function",
      function: { name, arguments: JSON.stringify(parsedArgs) },
    },
  };
}

describe("tool card titles and leftover arguments", () => {
  it("draws a title argument in code type, still masked", async () => {
    const fake = `ghp_${"a".repeat(36)}`;
    const state = call("read_file", {
      filepath: `src/${fake}.ts`,
    });
    const { container } = await renderWithProviders(
      <ToolCallStatusMessage tool={readFileTool} toolCallState={state} />,
    );
    const arg = screen.getByTestId("tool-call-title-arg");
    expect(arg.tagName).toBe("CODE");
    expect(arg.textContent).toContain("src/");
    expect(container.textContent).not.toContain(fake);
    expect(state.parsedArgs.filepath).toContain(fake);
  });

  it("puts search_tools query in the title", () => {
    expect(
      toolCallTitle(
        searchToolsTool,
        call("search_tools", { query: "github pull request" }),
      ),
    ).toContain("github pull request");
  });

  it("puts a loop question and a reminder note in the title", () => {
    expect(
      toolCallTitle(
        holdQuestionTool,
        call("hold_question", { question: "Ship the migration?" }),
      ),
    ).toContain("Ship the migration?");
    expect(
      toolCallTitle(
        remindMeTool,
        call("remind_me", { note: "The lock file is generated." }),
      ),
    ).toContain("The lock file is generated.");
  });

  it("shows leftover arguments under a simple card, without repeating the path", async () => {
    await renderWithProviders(
      <SimpleToolCallUI
        tool={readFileTool}
        toolCallState={call("read_file", {
          filepath: "src/auth.ts",
          startLine: 10,
        })}
        historyIndex={0}
      />,
    );
    const summary = screen.getByTestId("tool-arg-summary");
    expect(summary.textContent).toContain("startLine:");
    expect(summary.textContent).toContain("10");
    expect(summary.textContent).not.toContain("src/auth.ts");
    expect(summary.querySelector("code")?.textContent).toBe("10");
  });

  it("shows an MCP tool's arguments, not a bare tool name", async () => {
    const mcp = {
      type: "function",
      displayTitle: "GitHub search_issues",
      function: { name: "mcp_github_search_issues" },
    } as Tool;
    await renderWithProviders(
      <ToolCallDisplay
        tool={mcp}
        toolCallState={call("mcp_github_search_issues", {
          query: "login bug",
          repo: "acme/app",
        })}
        icon={<span />}
        historyIndex={0}
      >
        <div />
      </ToolCallDisplay>,
    );
    expect(screen.getByTestId("tool-call-title").textContent).toContain(
      "GitHub search_issues",
    );
    const summary = screen.getByTestId("tool-arg-summary");
    expect(summary.textContent).toContain("query:");
    expect(summary.textContent).toContain("login bug");
    expect(summary.textContent).toContain("repo:");
    expect(summary.textContent).toContain("acme/app");
    expect(summary.innerHTML).not.toContain('"login bug"');
  });

  it("shows an unknown tool's name and arguments", async () => {
    await renderWithProviders(
      <ToolCallDisplay
        tool={undefined}
        toolCallState={call("mystery_tool", {
          id: "abc-9",
          url: "https://ex.test",
        })}
        icon={<span />}
        historyIndex={0}
      >
        <div />
      </ToolCallDisplay>,
    );
    expect(screen.getByTestId("tool-call-title").textContent).toContain(
      "mystery_tool",
    );
    const summary = screen.getByTestId("tool-arg-summary");
    expect(summary.textContent).toContain("id:");
    expect(summary.textContent).toContain("abc-9");
    expect(summary.textContent).toContain("url:");
    expect(summary.textContent).toContain("https://ex.test");
  });

  it("hides leftover arguments while they are still streaming", async () => {
    await renderWithProviders(
      <ToolCallDisplay
        tool={undefined}
        toolCallState={call("mystery_tool", { query: "partial" }, "generating")}
        icon={<span />}
        historyIndex={0}
      >
        <div />
      </ToolCallDisplay>,
    );
    expect(screen.queryByTestId("tool-arg-summary")).toBeNull();
  });
});
