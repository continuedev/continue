// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { generatePolicyRule } from "./policyWriter.js";

describe("policyWriter verification", () => {
  it("should return display names for all tools", () => {
    // Test Edit tool
    expect(generatePolicyRule("Edit", { filepath: "test.txt" })).toBe("Edit");

    // Test Write tool
    expect(generatePolicyRule("Write", { filepath: "test.txt" })).toBe("Write");

    // Test Read tool
    expect(generatePolicyRule("Read", { filepath: "test.txt" })).toBe("Read");

    // Test Terminal tool with commands
    expect(generatePolicyRule("Terminal", { command: "ls -la" })).toBe(
      "Terminal(ls*)",
    );
  });

  it("should use exact tool names without case normalization", () => {
    expect(generatePolicyRule("edit", { filepath: "test.txt" })).toBe("edit");
    expect(generatePolicyRule("EDIT", { filepath: "test.txt" })).toBe("EDIT");
    expect(generatePolicyRule("Edit", { filepath: "test.txt" })).toBe("Edit");
  });
});
