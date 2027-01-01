import { describe, expect, test } from "vitest";
import {
  containerInstallHint,
  containerUnavailableMessage,
} from "../util/containerStatus";
import { ACT_TURN_NUDGE } from "../util/turnEnd";
import { NO_TOOL_CALL_OUTPUT_MESSAGE } from "./constants";
import { globSearchTool } from "./definitions/globSearch";
import { grepSearchTool } from "./definitions/grepSearch";
import { fileGlobSearchImpl } from "./implementations/globSearch";
import { grepSearchImpl } from "./implementations/grepSearch";
import { formatLint } from "./permissions/commandLint";
import { unfinishedToolCallOutput } from "./unfinishedCall";

/**
 * More of the wordings in section 3 of
 * plans/research/agent-guidance-review-2026-11-21.md, one test per point, the
 * name starting with the point's number. Points 5-9, 11, 15, 19, 20, 22 and
 * 35-37 are in guidanceWordings.vitest.ts.
 */

describe("3.1 shared wordings", () => {
  test("#14 a command with a mistake is not run, and each finding carries its advice", () => {
    const text = formatLint([
      {
        code: "CL020",
        severity: "error",
        line: 3,
        message: "The heredoc never ends.",
        advice: "End it with a line that holds only EOF.",
      },
    ]);
    expect(text).toContain(
      "The command was not run: it has a mistake the shell would only report after running.",
    );
    expect(text).toContain(
      "- CL020 (line 3): The heredoc never ends. End it with a line that holds only EOF.",
    );
  });

  test("#14 a warning alone is not called a refusal", () => {
    const text = formatLint([
      {
        code: "CL001",
        severity: "warn",
        message: "Pattern.",
        advice: "Check it.",
      },
    ]);
    expect(text).toContain("This command has a pattern that often goes wrong.");
    expect(text).not.toContain("was not run");
  });
});

describe("3.2 IDE-only wordings produced in core", () => {
  test("#42 a glob that hit the cap says the results were cut", async () => {
    const files = Array.from({ length: 100 }, (_, i) => `f${i}.ts`);
    const ide = { getFileResults: async () => files } as any;
    const items = await fileGlobSearchImpl({ pattern: "*.ts" }, { ide } as any);
    expect(items).toHaveLength(2);
    expect(items[1].content).toContain(
      "the results above were truncated to the first 100 files",
    );
    expect(items[1].content).toContain(
      "The rest of the matches were left out.",
    );
    expect(items[1].content).not.toMatch(/refine|try /i);
  });

  test("#42 a grep with too many results says why and that the rest were left out", async () => {
    const lines = Array.from({ length: 100 }, (_, i) => `./a.ts\n${i}: hit`);
    const ide = { getSearchResults: async () => lines.join("\n") } as any;
    const items = await grepSearchImpl({ query: "hit" }, { ide } as any);
    const notice = items.find((i) => i.name === "Truncation warning");
    expect(notice?.content).toMatch(
      /^The above search results were truncated because .*\. The rest of the matches were left out\.$/,
    );
  });

  test("an empty grep says the search ran and found nothing", async () => {
    const ide = { getSearchResults: async () => "" } as any;
    const items = await grepSearchImpl({ query: "missing" }, { ide } as any);
    expect(items).toHaveLength(1);
    expect(items[0].content).toContain('Query: "missing"');
    expect(items[0].content).toContain("No matches.");
    expect(items[0].content).toContain("This is not an error: the search ran.");
    expect(items[0].content).not.toMatch(/try |refine/i);
  });

  test("an empty glob says the search ran and found nothing", async () => {
    const ide = { getFileResults: async () => [] } as any;
    const items = await fileGlobSearchImpl({ pattern: "**/*.dvcf" }, {
      ide,
    } as any);
    expect(items).toHaveLength(1);
    expect(items[0].content).toContain('Pattern: "**/*.dvcf"');
    expect(items[0].content).toContain("No files matched.");
    expect(items[0].content).toContain("This is not an error: the search ran.");
    expect(items[0].content).not.toMatch(/try |refine/i);
  });

  test("a finished tool call with no output says it finished and is not an error", () => {
    expect(unfinishedToolCallOutput("done")).toBe(NO_TOOL_CALL_OUTPUT_MESSAGE);
    expect(NO_TOOL_CALL_OUTPUT_MESSAGE).toContain(
      "The tool finished and returned no output.",
    );
    expect(NO_TOOL_CALL_OUTPUT_MESSAGE).toContain("This is not an error.");
    expect(NO_TOOL_CALL_OUTPUT_MESSAGE).not.toMatch(
      /try |retry|different|change/i,
    );
  });

  test("grep and glob descriptions say ignored paths are omitted and output may be truncated", () => {
    const grep = grepSearchTool.function.description ?? "";
    const glob = globSearchTool.function.description ?? "";
    expect(grep).toMatch(/ignored paths/i);
    expect(grep).toMatch(/omitted/i);
    expect(grep).toMatch(/output may be truncated/i);
    expect(grep).not.toMatch(/use targeted/i);
    expect(glob).toMatch(/ignored paths/i);
    expect(glob).toMatch(/omitted/i);
    expect(glob).toMatch(/output may be truncated/i);
    expect(glob).not.toMatch(/use targeted|ls tool instead/i);
  });

  test("#44 a missing container runtime says how to get it, that the command was not run, and the way back", () => {
    const text = containerUnavailableMessage({
      state: "not-installed",
      runtime: "docker",
    });
    expect(text).toContain("`docker` is not installed");
    expect(text).toContain(containerInstallHint("docker"));
    expect(text).toContain("continuous.terminal.shell back to default");
    expect(text).toMatch(/The command was not run\.$/);
  });

  test("#44 a daemon that is not answering says how to start it", () => {
    const text = containerUnavailableMessage({
      state: "installed-but-unusable",
      runtime: "podman",
    });
    expect(text).toContain("`podman machine start`");
    // The agent cannot start the daemon: the person is told, never a rerun
    expect(text).toContain(
      "The command was not run, and every command fails this way until the person starts it: tell them to run `podman machine start`",
    );
    expect(
      containerUnavailableMessage({ state: "ready", runtime: "docker" }),
    ).toBeUndefined();
  });
});

describe("3.3 CLI-only wordings produced in core", () => {
  test("#66 a reply that names a step and stops is told to call the tool now", () => {
    expect(ACT_TURN_NUDGE).toContain(
      "You named the next step and then stopped. Take it now: call the tool.",
    );
    expect(ACT_TURN_NUDGE).toContain("say exactly what");
  });
});
