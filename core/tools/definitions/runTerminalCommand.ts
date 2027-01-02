import {
  evaluateTerminalCommandSecurity,
  ToolPolicy,
} from "@continuedev/terminal-security";
import os from "os";
import { Tool } from "../..";
import { resolveShell } from "../../util/shell";
import { BUILT_IN_GROUP_NAME, BuiltInToolNames } from "../builtIn";
import {
  terminalToolDescription,
  terminalToolSystemPrefix,
  type OutputFilterShell,
} from "./terminalToolText";

/**
 * The host's shell, as the executor starts it (resolveShell), so the sentence
 * and the program that runs the command cannot disagree: they did on macOS
 * with no `$SHELL`, where this said /bin/zsh and the command ran in /bin/bash.
 * A WSL or container preference is left out on purpose: the text stays what it
 * was for them.
 */
export function getPreferredShell(
  opts: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {},
): string {
  return resolveShell({
    platform: opts.platform ?? os.platform(),
    env: opts.env ?? process.env,
    terminalShell: "default",
  }).executable;
}

/**
 * The definition's text is the one from before the environment disclosure,
 * byte for byte: it is what a request carries when the disclosure is off
 * (`environment.detail: off`, `CONTINUOUS_ENV_DISCLOSURE=legacy`). A session
 * with an environment replaces the sentence below with the renderer's shell
 * sentence (`withTerminalToolSentence`, core/util/environmentSession.ts).
 */
export const PLATFORM_INFO = `Choose terminal commands and scripts optimized for ${os.platform()} and ${os.arch()} and shell ${getPreferredShell()}.`;

const HOST_FILTER: OutputFilterShell =
  os.platform() === "win32" ? "powershell" : "posix";

export { withTerminalToolSentence } from "./terminalToolText";

export const runTerminalCommandTool: Tool = {
  type: "function",
  displayTitle: "Run Terminal Command",
  wouldLikeTo: "run the following terminal command:",
  isCurrently: "running the following terminal command:",
  hasAlready: "ran the following terminal command:",
  readonly: false,
  group: BUILT_IN_GROUP_NAME,
  function: {
    name: BuiltInToolNames.RunTerminalCommand,
    description: terminalToolDescription(PLATFORM_INFO, HOST_FILTER),
    parameters: {
      type: "object",
      required: ["command"],
      properties: {
        command: {
          type: "string",
          description:
            "The command to run. This will be passed directly into the IDE shell.",
        },
        waitForCompletion: {
          type: "boolean",
          description:
            "Whether to wait for the command to complete before returning. Default is true. A waiting command still running after 2 minutes moves to the background. Set to false only for a command that will not exit, such as a server or a watcher.",
        },
        cwd: {
          type: "string",
          description:
            "The folder to run the command in: a workspace folder or a folder inside it, relative to the workspace root. The shell keeps nothing between calls, so use this instead of starting the command with cd. Default is the workspace root.",
        },
      },
    },
  },
  defaultToolPolicy: "allowedWithPermission",
  evaluateToolCallPolicy: (
    basePolicy: ToolPolicy,
    parsedArgs: Record<string, unknown>,
  ): ToolPolicy => {
    return evaluateTerminalCommandSecurity(
      basePolicy,
      parsedArgs.command as string,
    );
  },
  systemMessageDescription: {
    prefix: terminalToolSystemPrefix(PLATFORM_INFO, HOST_FILTER),
    exampleArgs: [["command", "git log"]],
  },
};
