import { CommandLineIcon } from "@heroicons/react/24/outline";
import { useContext } from "react";
import { lightGray, vscForeground } from "../..";
import {
  IdeMessengerContext,
  type IIdeMessenger,
} from "../../../context/IdeMessenger";
import { extractCommand } from "../utils/commandExtractor";

/** Shown when Run is pressed and the block has no command to type. */
export const EMPTY_RUN_TOAST = "This block has no command to run.";

/**
 * Types the block's command into the terminal, or tells the person when
 * extractCommand found nothing. An empty `runCommand` is not posted.
 */
export function postRunCommand(
  ideMessenger: IIdeMessenger,
  block: string,
): void {
  const command = extractCommand(block);
  if (!command) {
    ideMessenger.post("showToast", ["warning", EMPTY_RUN_TOAST]);
    return;
  }
  void ideMessenger.post("runCommand", { command });
}

interface RunInTerminalButtonProps {
  command: string;
}

export function RunInTerminalButton({ command }: RunInTerminalButtonProps) {
  const ideMessenger = useContext(IdeMessengerContext);

  function runInTerminal() {
    postRunCommand(ideMessenger, command);
  }

  return (
    <button
      type="button"
      aria-label="Run"
      className={`flex items-center border-none bg-transparent text-xs text-lightgray text-[${vscForeground}] cursor-pointer hover:brightness-125`}
      onClick={runInTerminal}
    >
      <div
        className="flex items-center gap-1 transition-colors duration-200 hover:brightness-125 max-2xs:hidden"
        style={{ color: lightGray }}
      >
        <>
          <CommandLineIcon
            className="h-3 w-3 hover:brightness-125"
            aria-hidden="true"
          />
          <span className="text-lightgray max-sm:hidden">Run</span>
        </>
      </div>
    </button>
  );
}
