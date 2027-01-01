import type { TerminalOptions } from "core";
import * as vscode from "vscode";

function isOpenShell(
  terminal: vscode.Terminal | undefined,
): terminal is vscode.Terminal {
  return !!terminal && terminal.exitStatus === undefined;
}

/**
 * Put `command` in a VS Code terminal and leave Enter to the person.
 * Opens a terminal when none is usable.
 */
export async function typeCommandInTerminal(
  command: string,
  options: TerminalOptions = { reuseTerminal: true },
): Promise<void> {
  const reuse = options.reuseTerminal !== false;
  let terminal: vscode.Terminal | undefined;
  if (reuse && vscode.window.terminals.length) {
    if (options.terminalName) {
      terminal = vscode.window.terminals.find(
        (t) => t?.name === options.terminalName && isOpenShell(t),
      );
    } else {
      const active = vscode.window.activeTerminal;
      terminal = isOpenShell(active)
        ? active
        : vscode.window.terminals.find((t) => isOpenShell(t));
    }
  }

  if (!terminal) {
    terminal = vscode.window.createTerminal(options.terminalName);
  }
  terminal.show();
  terminal.sendText(command, false);
}
