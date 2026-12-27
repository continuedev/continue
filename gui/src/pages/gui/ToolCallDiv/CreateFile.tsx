import { getMarkdownLanguageTagForFile } from "core/util";
import StyledMarkdownPreview from "../../../components/StyledMarkdownPreview";
import { CardPatchContext } from "../../../components/StyledMarkdownPreview/StepContainerPreToolbar/cardPatch";

interface CreateFileToolCallProps {
  relativeFilepath: string;
  /** A JSON value when the model sent one in place of text */
  fileContents: unknown;
  historyIndex: number;
  /**
   * The call creates the file and has all its contents: a patch of a new
   * file can be copied. Not for an overwrite or an append.
   */
  patchable?: boolean;
}

/** The text the file gets: a JSON value is written indented (create_new_file) */
export function createFileText(contents: unknown): string {
  if (typeof contents === "string") {
    return contents;
  }
  if (typeof contents === "object" && contents !== null) {
    return JSON.stringify(contents, null, 2);
  }
  return "";
}

export function CreateFile(props: CreateFileToolCallProps) {
  const fileContents = createFileText(props.fileContents);
  if (!fileContents) {
    return null;
  }

  const src = `\`\`\`${getMarkdownLanguageTagForFile(props.relativeFilepath ?? "output.txt")} ${props.relativeFilepath}\n${fileContents}\n\`\`\``;

  const patchFile = props.patchable
    ? {
        relativePath: props.relativeFilepath,
        before: null,
        after: fileContents,
      }
    : undefined;

  return props.relativeFilepath ? (
    <CardPatchContext.Provider value={patchFile}>
      <StyledMarkdownPreview
        isRenderingInStepContainer
        disableManualApply
        source={src}
        itemIndex={props.historyIndex}
      />
    </CardPatchContext.Provider>
  ) : null;
}
