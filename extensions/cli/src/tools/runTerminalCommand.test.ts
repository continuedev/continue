// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
// File name: runTerminalCommand.test.ts
// © 2026 Schwarzemona All rights reserved.
import { runTerminalCommandTool } from "./runTerminalCommand.js";

describe("runTerminalCommandTool", () => {
  const isWindows = process.platform === "win32";
  const isMac = process.platform === "darwin";
  const isLinux = process.platform === "linux";

  describe("basic platform-specific terminal execution", () => {
    it("should execute a simple echo command", async () => {
      const command = isWindows
        ? 'Write-Output "hello world"'
        : 'echo "hello world"';

      const result = await runTerminalCommandTool.run({ command });
      expect(result).toContain("hello world");
    });

    it("should get current directory", async () => {
      const command = isWindows
        ? "Get-Location | Select-Object -ExpandProperty Path"
        : "pwd";

      const result = await runTerminalCommandTool.run({ command });

      if (isWindows) {
        expect(result).toMatch(/[A-Za-z]:\\/);
      } else {
        expect(result).toContain("/");
      }
    });

    it("should list directory contents", async () => {
      const command = isWindows
        ? "Get-ChildItem | Select-Object -ExpandProperty Name"
        : "ls";

      const result = await runTerminalCommandTool.run({ command });
      expect(result.length).toBeGreaterThan(0);
    });

    it("should handle command that produces version info", async () => {
      const result = await runTerminalCommandTool.run({
        command: "node --version",
      });

      expect(result).toMatch(/v\d+\.\d+\.\d+/);
    });
  });

  describe("basic error handling", () => {
    it("should return the terminal failure state for non-existent commands", async () => {
      const command = "definitely-not-a-real-command-xyz123";
      const result = await runTerminalCommandTool.run({ command });

      expect(result).toMatch(
        /not found|not recognized|認識されません|用語|コマンドが|終了コード|タイムアウト/,
      );
    });
  });

  describe("platform-specific features", () => {
    if (isWindows) {
      it("should work with Windows commands", async () => {
        const result = await runTerminalCommandTool.run({
          command: "Write-Output $env:OS",
        });
        expect(result).toContain("Windows_NT");
      });
    }

    if (isMac) {
      it("should work with macOS commands", async () => {
        const result = await runTerminalCommandTool.run({
          command: "uname -s",
        });
        expect(result).toContain("Darwin");
      });
    }

    if (isLinux) {
      it("should work with Linux commands", async () => {
        const result = await runTerminalCommandTool.run({
          command: "uname -s",
        });
        expect(result).toContain("Linux");
      });
    }
  });
});
