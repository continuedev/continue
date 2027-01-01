import { describe, expect, it } from "vitest";
import { exitCodeOf, terminalStatusType } from "./terminalStatus";

describe("exitCodeOf", () => {
  it("reads a non-zero code", () => {
    expect(exitCodeOf("Command failed with exit code 1")).toBe(1);
    expect(exitCodeOf("Command failed with exit code 127")).toBe(127);
    expect(exitCodeOf("Command failed with exit code -1")).toBe(-1);
  });
  it("is undefined for zero, other messages and nothing", () => {
    expect(exitCodeOf("Command failed with exit code 0")).toBeUndefined();
    expect(exitCodeOf("Command completed")).toBeUndefined();
    expect(exitCodeOf("Command timed out")).toBeUndefined();
    expect(exitCodeOf("")).toBeUndefined();
    expect(exitCodeOf(undefined)).toBeUndefined();
  });
  it("needs the message to start with it", () => {
    expect(exitCodeOf("note: Command failed with exit code 2")).toBeUndefined();
  });
});

describe("terminalStatusType", () => {
  it("a non-zero exit is exited, not failed", () => {
    expect(
      terminalStatusType("Command failed with exit code 2", "completed"),
    ).toBe("exited");
  });
  it("a non-zero exit stays exited when the call itself is errored", () => {
    expect(
      terminalStatusType("Command failed with exit code 2", "failed"),
    ).toBe("exited");
  });
  it("a command that did not finish normally is failed", () => {
    expect(terminalStatusType("Command timed out", "completed")).toBe("failed");
    expect(
      terminalStatusType(
        "Command stopped: its output looked like a runaway",
        "failed",
      ),
    ).toBe("failed");
    expect(terminalStatusType("Command failed to start", "completed")).toBe(
      "failed",
    );
  });
  it("running wins", () => {
    expect(
      terminalStatusType("Command failed with exit code 1", "completed", true),
    ).toBe("running");
  });
  it("background and completed are kept", () => {
    expect(terminalStatusType("Command moved to background", "completed")).toBe(
      "background",
    );
    expect(terminalStatusType("Command completed", "completed")).toBe(
      "completed",
    );
    expect(terminalStatusType("Command finished", "background")).toBe(
      "completed",
    );
    expect(terminalStatusType(undefined, "failed")).toBe("failed");
  });
});
