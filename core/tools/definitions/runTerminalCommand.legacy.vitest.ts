import os from "os";

import { describe, expect, it } from "vitest";

import { TERMINAL_ENV_NOTICE } from "../../util/terminalEnvironment";
import { BuiltInToolNames } from "../builtIn";
import {
  getPreferredShell,
  runTerminalCommandTool,
} from "./runTerminalCommand";

/*
 * The rollback switch (environment.detail: off, CONTINUOUS_ENV_DISCLOSURE=legacy)
 * sends the terminal tool's definition as it is. The constants below are
 * copied verbatim from core/tools/definitions/runTerminalCommand.ts on main
 * before the environment disclosure (9d4b6521a), so this proves the
 * definition's bytes are main's on the machine running the test.
 */
const PLATFORM_INFO = `Choose terminal commands and scripts optimized for ${os.platform()} and ${os.arch()} and shell ${getPreferredShell()}.`;

/** How long output is handled (plans/research/runaway-command-output.md). */
const OUTPUT_NOTE = `Output longer than about 30,000 characters is cut to its start and end; the full output is kept, and read_command_output reads more of it (the end, or the lines matching a pattern). A command that floods output or prints the same lines over and over is stopped. Do not pipe through head, tail, or sleep to limit or wait. Wait for the command: one still running after 2 minutes moves to the background with the output so far. Then read more with read_command_output (lines, a pattern, or waitSeconds) and end it with stop_command. Set waitForCompletion false only for a command that will not exit, such as a server or a watcher.`;

const RUN_COMMAND_NOTES = `The shell is not stateful and will not remember any previous commands.\
      When a command is run in the background, end it with stop_command, or suggest shell commands to stop it; NEVER suggest using Ctrl+C.\
      ${OUTPUT_NOTE}\
      When suggesting subsequent shell commands ALWAYS format them in shell command blocks.\
      Do NOT perform actions requiring special/admin privileges.\
      IMPORTANT: To edit files, use Edit/MultiEdit tools instead of bash commands (sed, awk, etc). A command that writes a file (redirection, Set-Content, node -e or python -c calling a write) counts as a file edit: use the edit tools for it, and if an edit was refused, the command is refused too.\
      ${TERMINAL_ENV_NOTICE}      ${PLATFORM_INFO}`;

describe("the terminal tool's definition is main's text (rollback switch)", () => {
  it("description", () => {
    expect(runTerminalCommandTool.function.description).toBe(
      `Run a terminal command in the current directory.\n${RUN_COMMAND_NOTES}`,
    );
  });

  it("text-tools prefix", () => {
    expect(runTerminalCommandTool.systemMessageDescription?.prefix).toBe(
      `To run a terminal command, use the ${BuiltInToolNames.RunTerminalCommand} tool
${RUN_COMMAND_NOTES}
You can also optionally include the waitForCompletion argument set to false to run the command in the background.      
For example, to see the git log, you could respond with:`,
    );
  });
});
