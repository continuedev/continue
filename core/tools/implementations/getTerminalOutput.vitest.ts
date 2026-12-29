// File name: getTerminalOutput.vitest.ts
// © 2026 Schwarzemona All rights reserved.
import type { ChildProcess } from "child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ToolExtras } from "../..";
import { ContinueErrorReason } from "../../util/errors";
import {
  appendBackgroundOutput,
  clearAllBackgroundProcesses,
  completeBackgroundProcess,
  getAllRunningProcessIds,
  markProcessAsBackgrounded,
  markProcessAsRunning,
  removeRunningProcess,
} from "../../util/processTerminalStates";
import { getTerminalOutputImpl } from "./getTerminalOutput";

const extras = {} as unknown as ToolExtras;

function contentOf(result: Awaited<ReturnType<typeof getTerminalOutputImpl>>) {
  return result[0].content;
}

beforeEach(() => {
  clearAllBackgroundProcesses();
});

afterEach(() => {
  // foreground 側は clearAllBackgroundProcesses の対象外なので個別に消す
  for (const id of getAllRunningProcessIds()) {
    removeRunningProcess(id);
  }
  clearAllBackgroundProcesses();
});

describe("getTerminalOutputImpl", () => {
  it("lists nothing when no terminal run is recorded", async () => {
    const result = await getTerminalOutputImpl({}, extras);
    expect(contentOf(result)).toBe("記録中のターミナル実行はありません");
  });

  it("returns kept output for a backgrounded run", async () => {
    markProcessAsBackgrounded("tc-1");
    appendBackgroundOutput("tc-1", "line A\nline B");

    const result = await getTerminalOutputImpl({ toolCallId: "tc-1" }, extras);
    const content = contentOf(result);
    expect(content).toContain("状態: 実行中");
    expect(content).toContain("--- 出力 ---\nline A\nline B");
  });

  it("reports completion state and elapsed time once finished", async () => {
    markProcessAsBackgrounded("tc-2");
    appendBackgroundOutput("tc-2", "done");
    completeBackgroundProcess("tc-2", {
      succeeded: true,
      status: "成功",
      reason: "完了",
    });

    const content = contentOf(
      await getTerminalOutputImpl({ toolCallId: "tc-2" }, extras),
    );
    expect(content).toContain("状態: 完了 (成功)");
    expect(content).toContain("経過:");
  });

  it("notes dropped leading bytes when output exceeded the cap", async () => {
    markProcessAsBackgrounded("tc-3");
    appendBackgroundOutput("tc-3", "x".repeat(9_000));

    const content = contentOf(
      await getTerminalOutputImpl({ toolCallId: "tc-3" }, extras),
    );
    expect(content).toContain("上限により省略");
  });

  it("points at a foreground run without reading kept output", async () => {
    markProcessAsRunning("tc-4", {} as ChildProcess);

    const content = contentOf(
      await getTerminalOutputImpl({ toolCallId: "tc-4" }, extras),
    );
    expect(content).toContain("前面(foreground)");
  });

  it("fails with the known ids when the toolCallId is unknown", async () => {
    markProcessAsBackgrounded("tc-5");

    await expect(
      getTerminalOutputImpl({ toolCallId: "missing" }, extras),
    ).rejects.toMatchObject({
      reason: ContinueErrorReason.Unspecified,
      message: expect.stringContaining("tc-5"),
    });
  });

  it("lists recorded ids when called without toolCallId", async () => {
    markProcessAsBackgrounded("tc-6");
    markProcessAsRunning("tc-7", {} as ChildProcess);

    const content = contentOf(await getTerminalOutputImpl({}, extras));
    expect(content).toContain("前面実行中: tc-7");
    expect(content).toContain("バックグラウンド: tc-6");
  });
});
