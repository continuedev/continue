import { ArrowTopRightOnSquareIcon } from "@heroicons/react/24/outline";
import { useContext } from "react";
import { IdeMessengerContext } from "../../../context/IdeMessenger";
import { untitledDocument } from "../../../util/untitledDocument";
import { ToolTip } from "../../gui/Tooltip";
import HoverItem from "../../mainInput/InputToolbar/HoverItem";

interface OpenInEditorButtonProps {
  content: string;
  language: string | null;
  filepath?: string;
}

/** Opens the block as an unsaved document: nothing is written to disk. */
export function OpenInEditorButton({
  content,
  language,
  filepath,
}: OpenInEditorButtonProps) {
  const ideMessenger = useContext(IdeMessengerContext);

  return (
    <ToolTip place="top" content="Open in editor">
      <HoverItem className="!p-0">
        <button
          type="button"
          aria-label="Open in editor"
          className="flex min-h-6 min-w-6 cursor-pointer items-center justify-center border-none bg-transparent p-0 text-xs text-lightgray hover:brightness-125 focus-visible:outline focus-visible:outline-1 focus-visible:outline-border-focus"
          onClick={() =>
            ideMessenger.post(
              "openUntitledDocument",
              untitledDocument(content, language, filepath),
            )
          }
        >
          <ArrowTopRightOnSquareIcon
            className="h-3.5 w-3.5"
            aria-hidden="true"
          />
        </button>
      </HoverItem>
    </ToolTip>
  );
}
