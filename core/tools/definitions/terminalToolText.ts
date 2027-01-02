/**
 * The terminal tool's text, apart from its definition so the editor's
 * webview can put the session's shell sentence in (ENV13) without bundling
 * the gatherer. No node module is imported here.
 */
import { TERMINAL_ENV_NOTICE } from "../../util/terminalEnvironment";
import { BuiltInToolNames } from "../builtIn";

/**
 * Which filter the output note suggests: PowerShell's `Select-Object` or a
 * POSIX shell's `tail`. It follows the shell that reads the command.
 */
export type OutputFilterShell = "powershell" | "posix";

/** The filter for a shell kind (`ExecutionShell.kind`). */
export function outputFilterShellOf(
  kind: string | undefined,
): OutputFilterShell {
  return kind === "powershell" ? "powershell" : "posix";
}

/** How long output is handled (plans/research/runaway-command-output.md). */
function outputNote(): string {
  return `Output longer than about 30,000 characters is cut to its start and end; the full output is kept, and read_command_output reads more of it (the end, or the lines matching a pattern). A command that floods output or prints the same lines over and over is stopped. Do not pipe through head, tail, or sleep to limit or wait. Wait for the command: one still running after 2 minutes moves to the background with the output so far. Then read more with read_command_output (lines, a pattern, or waitSeconds) and end it with stop_command. Set waitForCompletion false only for a command that will not exit, such as a server or a watcher.`;
}

// Main's text ends this line with six spaces; kept, so the bytes are main's
const TRAILING = "      ";

function runCommandNotes(): string {
  return `The shell is not stateful and will not remember any previous commands.\
      When a command is run in the background, end it with stop_command, or suggest shell commands to stop it; NEVER suggest using Ctrl+C.\
      ${outputNote()}\
      When suggesting subsequent shell commands ALWAYS format them in shell command blocks.\
      Do NOT perform actions requiring special/admin privileges.\
      IMPORTANT: To edit files, use Edit/MultiEdit tools instead of bash commands (sed, awk, etc). A command that writes a file (redirection, Set-Content, node -e or python -c calling a write) counts as a file edit: use the edit tools for it, and if an edit was refused, the command is refused too.\
      ${TERMINAL_ENV_NOTICE}`;
}

/** The tool's description with a given shell sentence (empty: none). */
export function terminalToolDescription(
  shellSentence: string,
  _filter: OutputFilterShell,
): string {
  return `Run a terminal command in the current directory.\n${runCommandNotes()}${shellSentence ? `      ${shellSentence}` : ""}`;
}

/** The text-tools prefix (models without native tools) with a given shell sentence. */
export function terminalToolSystemPrefix(
  shellSentence: string,
  _filter: OutputFilterShell,
): string {
  return `To run a terminal command, use the ${BuiltInToolNames.RunTerminalCommand} tool
${runCommandNotes()}${shellSentence ? `      ${shellSentence}` : ""}
You can also optionally include the waitForCompletion argument set to false to run the command in the background.${TRAILING}
For example, to see the git log, you could respond with:`;
}

/**
 * The tools with the terminal tool's shell sentence (and the output note's
 * filter) replaced by the session's. Other tools, and a list without the
 * terminal tool, come back as they are.
 */
export function withTerminalToolSentence<
  T extends {
    function: { name: string; description?: string };
    systemMessageDescription?: { prefix: string; exampleArgs?: unknown };
  },
>(tools: T[], shellSentence: string, filter: OutputFilterShell): T[] {
  return tools.map((tool) =>
    tool.function.name === BuiltInToolNames.RunTerminalCommand
      ? {
          ...tool,
          function: {
            ...tool.function,
            description: terminalToolDescription(shellSentence, filter),
          },
          ...(tool.systemMessageDescription
            ? {
                systemMessageDescription: {
                  ...tool.systemMessageDescription,
                  prefix: terminalToolSystemPrefix(shellSentence, filter),
                },
              }
            : {}),
        }
      : tool,
  );
}
