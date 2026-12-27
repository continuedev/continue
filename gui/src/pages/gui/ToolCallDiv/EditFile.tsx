import { ContextItem, ToolCallState } from "core";
import { getMarkdownLanguageTagForFile } from "core/util";
import StyledMarkdownPreview from "../../../components/StyledMarkdownPreview";
import { CardPatchContext } from "../../../components/StyledMarkdownPreview/StepContainerPreToolbar/cardPatch";
import { useAppSelector } from "../../../redux/hooks";
import { selectApplyStateByToolCallId } from "../../../redux/selectors/selectToolCalls";

type EditToolCallProps = {
  showToolCallStatusIcon?: boolean;
  relativeFilePath: string;
  changes: string;
  historyIndex: number;
  toolCallId?: string;
  output?: undefined | ContextItem[];
  status?: ToolCallState["status"];
};

export function EditFile(props: EditToolCallProps) {
  const applyState = useAppSelector((state) =>
    selectApplyStateByToolCallId(state, props.toolCallId ?? ""),
  );
  if (!props.relativeFilePath) {
    return null;
  }

  const src = `\`\`\`${getMarkdownLanguageTagForFile(props.relativeFilePath)} ${props.relativeFilePath}${props.changes ? "\n" + props.changes + "\n" : "\n"}\`\`\``;

  // The card holds a sketch of the change. The file after it is known only
  // from a close that says it was written: at "done" the editor's text can
  // still hold the removed lines, and a failed edit closes with the sketch.
  const written =
    applyState?.status === "closed" && applyState.fileWritten === true;
  const { originalFileContent: before, fileContent: after } = applyState ?? {};
  const patchFile =
    written && before !== undefined && after !== undefined && before !== after
      ? {
          fileUri: applyState?.filepath,
          relativePath: props.relativeFilePath,
          // null writes a new-file patch; an existing empty file stays ""
          before: applyState?.createsFile ? null : before,
          after,
        }
      : undefined;

  return (
    <CardPatchContext.Provider value={patchFile}>
      <StyledMarkdownPreview
        showToolCallStatusIcon={props.showToolCallStatusIcon}
        expandCodeblocks={false}
        isRenderingInStepContainer
        disableManualApply
        source={src}
        toolCallId={props.toolCallId}
        itemIndex={props.historyIndex}
        collapsible={true}
      />
    </CardPatchContext.Provider>
  );
}
