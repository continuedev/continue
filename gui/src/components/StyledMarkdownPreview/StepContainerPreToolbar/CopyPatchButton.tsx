import { CheckIcon, DocumentDuplicateIcon } from "@heroicons/react/24/outline";
import { useContext, useState } from "react";
import { IdeMessengerContext } from "../../../context/IdeMessenger";
import { isJetBrains } from "../../../util";
import { asPatch } from "../../../util/asPatch";
import { writeClipboardText } from "../../../util/copyAsMarkdown";
import { GitUnreachableError, patchPath } from "../../../util/patchPath";
import { announce } from "../../a11y/announcer";
import { ToolTip } from "../../gui/Tooltip";
import HoverItem from "../../mainInput/InputToolbar/HoverItem";
import type { CardPatch } from "./cardPatch";

export function CopyPatchButton({ file }: { file: CardPatch }) {
  const ideMessenger = useContext(IdeMessengerContext);
  const [copied, setCopied] = useState(false);

  async function copy() {
    let path: string | null;
    let problem =
      "No patch copied: this file is not in the open repository or workspace folder. Open its folder, then copy the patch.";
    try {
      path = await patchPath(ideMessenger.ide, file);
    } catch (e) {
      path = null;
      if (e instanceof GitUnreachableError) {
        problem =
          "No patch copied: git could not be reached, so the repository root is not known. Check that git is installed and on the PATH, restart the IDE, then copy the patch.";
      }
    }
    if (!path) {
      announce(problem);
      void ideMessenger.ide.showToast("warning", problem);
      return;
    }
    const patch = asPatch([{ path, before: file.before, after: file.after }]);
    const ok = await writeClipboardText(patch, {
      jetBrains: isJetBrains(),
      post: (text) => ideMessenger.post("copyText", { text }),
    });
    if (!ok) {
      announce("Could not copy. The clipboard is blocked.");
      return;
    }
    announce("Copied");
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  // The JetBrains document holds "\n" whatever the file on disk has
  const hint = isJetBrains()
    ? "Copy as patch. Lines end in LF: apply to a CRLF file with git apply --ignore-whitespace (added lines stay LF)."
    : "Copy as patch";

  return (
    <ToolTip place="top" content={copied ? "Copied" : hint}>
      <HoverItem className="!p-0">
        <button
          type="button"
          aria-label={copied ? "Copied" : "Copy as patch"}
          className="flex min-h-6 min-w-6 cursor-pointer items-center justify-center border-none bg-transparent p-0 text-xs text-lightgray hover:brightness-125 focus-visible:outline focus-visible:outline-1 focus-visible:outline-border-focus"
          onClick={(e) => {
            // The card's header opens and closes the card on click
            e.stopPropagation();
            void copy();
          }}
        >
          {copied ? (
            <CheckIcon
              className="h-3.5 w-3.5 text-green-500"
              aria-hidden="true"
            />
          ) : (
            <DocumentDuplicateIcon className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      </HoverItem>
    </ToolTip>
  );
}
