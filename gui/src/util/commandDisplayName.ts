import type { CommandSummary } from "core/util/commandSummary";
import type { ChatHistoryItemWithMessageId } from "../redux/slices/sessionSlice";

const WRAPPERS = new Set(["npx", "pnpx", "bunx", "sudo", "command", "exec"]);

/**
 * The program a command starts: `npm` for `npm test`, `git` for
 * `C:\Program Files\Git\cmd\git.exe status`. Display only.
 */
export function commandProgramName(command: string): string {
  const line = command.trim().split(/\r?\n/, 1)[0] ?? "";
  const tokens =
    line.match(/(?:[^\s"'\\]+|\\.|"(?:\\.|[^"])*"|'(?:\\.|[^'])*')+/g) ?? [];
  let i = 0;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]!)) {
    i += 1;
  }
  const raw = (tokens[i] ?? "").replace(/^['"]|['"]$/g, "");
  const base = raw.split(/[/\\]/).pop() ?? raw;
  const name = base.replace(/\.(exe|cmd|bat|com)$/i, "");
  if (
    WRAPPERS.has(name.toLowerCase()) &&
    tokens[i + 1] &&
    !tokens[i + 1]!.startsWith("-")
  ) {
    return commandProgramName(tokens.slice(i + 1).join(" "));
  }
  return name || command.trim();
}

function terminalCommandOf(
  call: NonNullable<ChatHistoryItemWithMessageId["toolCallStates"]>[number],
): { id?: string; command: string } | undefined {
  if (call.toolCall.function?.name !== "run_terminal_command") return undefined;
  const command =
    typeof call.parsedArgs?.command === "string" ? call.parsedArgs.command : "";
  if (!command) return undefined;
  const id = call.output?.find((item) => item.commandOutput?.id)?.commandOutput
    ?.id;
  return { id, command };
}

/**
 * The command a read or stop call names. The agent still uses the id; the
 * person sees the program. With no id, the newest terminal command.
 */
export function commandTextForId(
  id: string | undefined,
  history: readonly ChatHistoryItemWithMessageId[],
  commands: readonly CommandSummary[] = [],
): string | undefined {
  if (id) {
    const listed = commands.find((row) => row.id === id);
    if (listed?.command) return listed.command;
  }
  const runs: { id?: string; command: string }[] = [];
  for (const item of history) {
    for (const call of item.toolCallStates ?? []) {
      const run = terminalCommandOf(call);
      if (run) runs.push(run);
    }
  }
  if (id) return runs.find((run) => run.id === id)?.command;
  return runs.at(-1)?.command;
}

export function commandLabelForId(
  id: string | undefined,
  history: readonly ChatHistoryItemWithMessageId[],
  commands: readonly CommandSummary[] = [],
): string | undefined {
  const command = commandTextForId(id, history, commands);
  return command ? commandProgramName(command) : undefined;
}

export function isCommandFollowUp(toolName: string | undefined): boolean {
  return toolName === "read_command_output" || toolName === "stop_command";
}
