// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { generatePolicyRule } from "./policyWriter.js";

describe("policyWriter", () => {
  describe("generatePolicyRule", () => {
    it("should return display name for regular tools", () => {
      expect(generatePolicyRule("Read", { file_path: "/test" })).toBe("Read");
      expect(
        generatePolicyRule("Write", { file_path: "/test", content: "test" }),
      ).toBe("Write");
      expect(generatePolicyRule("List", { path: "/test" })).toBe("List");
      expect(generatePolicyRule("Search", { pattern: "test" })).toBe("Search");
      expect(generatePolicyRule("Grep", { pattern: "test" })).toBe("Grep"); // Unknown tool, passes through
    });

    it("should generate command-specific patterns for Terminal tool", () => {
      expect(generatePolicyRule("Terminal", { command: "ls -la" })).toBe(
        "Terminal(ls*)",
      );
      expect(generatePolicyRule("Terminal", { command: "git status" })).toBe(
        "Terminal(git*)",
      );
      expect(generatePolicyRule("Terminal", { command: "npm install" })).toBe(
        "Terminal(npm*)",
      );
    });

    it("should handle complex terminal commands", () => {
      expect(
        generatePolicyRule("Terminal", { command: "ls -la && echo test" }),
      ).toBe("Terminal(ls*)");
      expect(
        generatePolicyRule("Terminal", {
          command: "find . -name '*.ts' | head -10",
        }),
      ).toBe("Terminal(find*)");
      expect(
        generatePolicyRule("Terminal", { command: "  grep -r test .  " }),
      ).toBe("Terminal(grep*)");
    });

    it("should fallback to display name for terminal tools without command", () => {
      expect(generatePolicyRule("Terminal", {})).toBe("Terminal");
      expect(generatePolicyRule("Terminal", { command: "" })).toBe("Terminal");
      expect(generatePolicyRule("Terminal", { command: "   " })).toBe(
        "Terminal",
      );
    });

    it("should use exact tool names without normalization", () => {
      expect(generatePolicyRule("terminal", { command: "ls" })).toBe(
        "terminal",
      );
      expect(generatePolicyRule("BASH", { command: "pwd" })).toBe("BASH");
      expect(generatePolicyRule("read", { file_path: "/test" })).toBe("read");
      expect(
        generatePolicyRule("write", { file_path: "/test", content: "test" }),
      ).toBe("write");
    });
  });
});
