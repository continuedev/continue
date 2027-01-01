// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { CheckIcon, PlayIcon, XMarkIcon } from "@heroicons/react/24/outline";
import type { ApplyState } from "core";
import { getMetaKeyLabel } from "../../../util";
import Spinner from "../../gui/Spinner";
import { ToolTip } from "../../gui/Tooltip";
import HoverItem from "../../mainInput/InputToolbar/HoverItem";
import { ToolbarButtonWithTooltip } from "./ToolbarButtonWithTooltip";

interface ApplyActionsProps {
  disableManualApply?: boolean;
  applyState?: ApplyState;
  onClickAccept: () => void;
  onClickReject: () => void;
  onClickApply?: () => void;
}

export function ApplyActions(props: ApplyActionsProps) {
  function onClickReject() {
    props.onClickReject();
  }

  switch (props.applyState ? props.applyState.status : null) {
    case "streaming":
      return (
        <div className="bg-badge flex items-center rounded pr-1 pl-2 select-none">
          <span className="text-lightgray inline-flex items-center gap-2 text-center">
            適用中
            <Spinner />
          </span>
        </div>
      );
    case "done":
      // When manual apply is disabled (e.g. auto-approved edit tools), do not
      // show accept/reject buttons. The apply is already progressing toward
      // its post-save "closed", so keep showing the in-progress state instead
      // of a manual decision window.
      if (props.disableManualApply) {
        return (
          <div className="bg-badge flex items-center rounded pr-1 pl-2 select-none">
            <span className="text-lightgray inline-flex items-center gap-2 text-center">
              適用中
              <Spinner />
            </span>
          </div>
        );
      }

      return (
        <div className="bg-badge flex items-center rounded select-none sm:gap-1 md:px-1.5">
          <span className="text-lightgray flex items-center text-center max-md:hidden">
            {props.applyState?.numDiffs === 1
              ? "差分1つ"
              : `差分${props.applyState?.numDiffs}つ`}
          </span>

          <div className="flex items-center">
            <ToolbarButtonWithTooltip
              data-testid="codeblock-toolbar-reject"
              onClick={onClickReject}
              tooltipContent={`全て却下(${getMetaKeyLabel()}+⇧+⌫)`}
            >
              <XMarkIcon className="text-error h-3.5 w-3.5 shrink-0 hover:brightness-125" />
            </ToolbarButtonWithTooltip>

            <ToolbarButtonWithTooltip
              data-testid="codeblock-toolbar-accept"
              onClick={props.onClickAccept}
              tooltipContent={`全て承認(${getMetaKeyLabel()}+⇧+⏎)`}
            >
              <CheckIcon className="text-success h-3.5 w-3.5 shrink-0 hover:brightness-125" />
            </ToolbarButtonWithTooltip>
          </div>
        </div>
      );
    case "closed":
    default:
      if (props.disableManualApply) {
        return null;
      }

      return (
        <ToolTip place="top" content="コードを適用">
          <HoverItem
            data-tooltip-id="codeblock-apply-code-button-tooltip"
            className="p-0!"
          >
            <button
              data-testid="codeblock-toolbar-apply"
              className="text-lightgray flex cursor-pointer items-center border-none bg-transparent pl-0 outline-none hover:brightness-125"
              onClick={props.onClickApply}
            >
              <div className="text-lightgray flex items-center gap-1">
                <PlayIcon className="h-3.5 w-3.5" />
                <span className="xs:inline hidden">適用</span>
              </div>
            </button>
          </HoverItem>
        </ToolTip>
      );
  }
}
