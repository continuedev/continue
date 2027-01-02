import { ChevronDownIcon } from "@heroicons/react/24/outline";
import { ApplyState } from "core";
import { trimEmptyLines } from "core/edit/searchAndReplace/findAndReplaceUtils";
import { executeFindAndReplace } from "core/edit/searchAndReplace/performReplace";
import { EditOperation } from "core/tools/definitions/multiEdit";
import { renderContextItems } from "core/util/messageContent";
import { getLastNPathParts, getUriPathBasename } from "core/util/uri";
import { diffLines } from "diff";
import { useContext, useMemo } from "react";
import { ApplyActions } from "../../../components/StyledMarkdownPreview/StepContainerPreToolbar/ApplyActions";
import { CopyPatchButton } from "../../../components/StyledMarkdownPreview/StepContainerPreToolbar/CopyPatchButton";
import { FileInfo } from "../../../components/StyledMarkdownPreview/StepContainerPreToolbar/FileInfo";
import { IdeMessengerContext } from "../../../context/IdeMessenger";
import { useKeptOpenState } from "../../../hooks/useKeptOpenState";
import { useAppSelector } from "../../../redux/hooks";
import {
  selectApplyStateByToolCallId,
  selectToolCallById,
} from "../../../redux/selectors/selectToolCalls";
import { cn } from "../../../util/cn";
import { getStatusIcon } from "./utils";

interface FindAndReplaceDisplayProps {
  fileUri?: string; // Added during args preprocessing
  newFileContents?: string; // Added during args preprocessing
  editingFileContents?: string; // Added args preprocessing
  relativeFilePath?: string;
  edits: EditOperation[];
  toolCallId: string;
  historyIndex: number;
}

const MAX_SAME_LINES = 2;

function EllipsisLine() {
  return (
    <div className="px-3 py-1 text-left font-mono text-description-muted">
      ⋯
    </div>
  );
}

function DiffLines({
  lines,
  className = "",
  diffChar = " ",
  diffCharClass = "text-description-muted",
}: {
  lines: string[];
  diffChar?: string;
  diffCharClass?: string;
  className?: string;
}) {
  return (
    <>
      {lines.map((line, lineIndex) => {
        const isLastPartLine = lineIndex === lines.length - 1;
        if (line === "" && isLastPartLine) return null;
        return (
          <div
            key={lineIndex}
            className={cn("px-3 py-px font-mono text-foreground", className)}
          >
            <span className={cn("mr-2 select-none", diffCharClass)}>
              {diffChar}
            </span>
            {line}
          </div>
        );
      })}
    </>
  );
}

function DiffStats({ added, removed }: { added: number; removed: number }) {
  if (added === 0 && removed === 0) {
    return null;
  }

  return (
    <div className="flex items-center gap-1 font-mono text-xs">
      {added > 0 && <span className="text-success">+{added}</span>}
      {removed > 0 && <span className="text-error">-{removed}</span>}
    </div>
  );
}

export function FindAndReplaceDisplay({
  fileUri,
  newFileContents,
  relativeFilePath,
  editingFileContents,
  edits,
  toolCallId,
  historyIndex,
}: FindAndReplaceDisplayProps) {
  const ideMessenger = useContext(IdeMessengerContext);
  const applyState: ApplyState | undefined = useAppSelector((state) =>
    selectApplyStateByToolCallId(state, toolCallId),
  );

  const toolCallState = useAppSelector((state) =>
    selectToolCallById(state, toolCallId),
  );
  // Open while the edit waits for approval, until the person chooses
  const [showContent, setShowContent] = useKeptOpenState(
    "diff",
    toolCallState?.status === "generated",
  );
  const config = useAppSelector((state) => state.config.config);

  const displayName = useMemo(() => {
    if (fileUri) {
      return getUriPathBasename(fileUri);
    }
    if (relativeFilePath) {
      return getLastNPathParts(relativeFilePath, 1);
    }
    return "";
  }, [fileUri, relativeFilePath]);

  // Get file content from tool call state instead of reading file
  const currentFileContent = useMemo(() => {
    if (editingFileContents) {
      return editingFileContents;
    }
    if (Array.isArray(edits)) {
      return edits.map((edit) => edit.old_string ?? "").join("\n");
    }
    return "";
  }, [editingFileContents, edits]);

  const diffResult = useMemo(() => {
    try {
      let contentsAfterReplace = newFileContents;
      if (typeof contentsAfterReplace === "undefined") {
        // Apply all edits sequentially
        contentsAfterReplace = currentFileContent;
        for (let i = 0; i < edits.length; i++) {
          const {
            old_string: oldString,
            new_string: newString,
            replace_all: replaceAll,
          } = edits[i];
          contentsAfterReplace = executeFindAndReplace(
            contentsAfterReplace,
            oldString,
            newString,
            !!replaceAll,
            i,
          );
        }
      }

      // Generate diff between original and final content
      const diff = diffLines(currentFileContent, contentsAfterReplace);
      return { diff, after: contentsAfterReplace, error: null };
    } catch (error) {
      return {
        diff: null,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  }, [currentFileContent, newFileContents, edits]);

  const diffStats = useMemo(() => {
    if (!diffResult?.diff) {
      return { added: 0, removed: 0 };
    }

    let added = 0;
    let removed = 0;

    diffResult.diff.forEach((part) => {
      const lines = part.value.split("\n");
      // Exclude empty line at the end (similar to DiffLines component logic)
      const lineCount =
        lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;

      if (part.added) {
        added += lineCount;
      } else if (part.removed) {
        removed += lineCount;
      }
    });

    return { added, removed };
  }, [diffResult?.diff]);

  // A patch needs the whole file: without it the card shows a diff of the
  // searched text alone, which git could not apply. An edit that failed or was
  // rejected has no patch.
  const notWritten =
    toolCallState?.status === "errored" ||
    toolCallState?.status === "canceled" ||
    (applyState?.status === "closed" && applyState.fileWritten !== true);
  // Once the diff closed written, the editor's own account of the file is
  // the patch: the arguments hold the whole edit, and the file only the
  // blocks the person kept. JetBrains does not say when some were rejected.
  const written =
    applyState?.status === "closed" &&
    typeof applyState.originalFileContent === "string" &&
    typeof applyState.fileContent === "string"
      ? {
          before: applyState.originalFileContent,
          after: applyState.fileContent,
        }
      : undefined;
  const asked =
    !applyState?.partlyRejected &&
    typeof editingFileContents === "string" &&
    typeof diffResult.after === "string"
      ? { before: editingFileContents, after: diffResult.after }
      : undefined;
  const change = written ?? asked;
  const patchFile =
    !notWritten && change && change.before !== change.after
      ? { fileUri, relativePath: relativeFilePath, ...change }
      : undefined;

  const statusIcon = useMemo(() => {
    const status = toolCallState?.status;
    if (status) {
      return (
        <div
          className={`mr-1 h-4 w-4 shrink-0 ${toolCallState.output ? "cursor-pointer" : ""}`}
          onClick={(e) => {
            if (toolCallState.output) {
              e.stopPropagation();
              ideMessenger.post("showVirtualFile", {
                name: "Edit output",
                content: renderContextItems(toolCallState.output),
              });
            }
          }}
        >
          {getStatusIcon(status)}
        </div>
      );
    }
  }, [toolCallState?.status, toolCallState?.output]);

  // Unified container component that always renders the same structure
  const renderContainer = (content: React.ReactNode) => (
    <div className="mx-2 my-1 flex min-w-0 flex-col rounded-default bg-editor outline outline-1 -outline-offset-0.5 outline-command-border">
      <div
        className={`find-widget-skip sticky -top-2 z-10 m-0 flex cursor-pointer items-center justify-between gap-3 bg-editor px-1.5 py-1 ${showContent ? "rounded-t-default border-b border-command-border" : "rounded-default"}`}
        onClick={() => {
          setShowContent(!showContent);
        }}
      >
        <div className="flex min-w-0 flex-1 flex-row items-center gap-2 text-xs">
          <div className="flex min-w-0 flex-row items-center">
            {statusIcon}
            <ChevronDownIcon
              data-testid="toggle-find-and-replace-diff"
              className={`h-3.5 w-3.5 shrink-0 cursor-pointer text-lightgray transition-all select-none hover:brightness-125 ${
                showContent ? "rotate-0" : "-rotate-90"
              }`}
            />
            <FileInfo
              filepath={displayName || "..."}
              onClick={(e) => {
                if (!fileUri) {
                  return;
                }
                e.stopPropagation();
                ideMessenger.post("openFile", { path: fileUri });
              }}
            />
          </div>
          <DiffStats added={diffStats.added} removed={diffStats.removed} />
        </div>

        <div className="flex items-center gap-2.5">
          {patchFile && <CopyPatchButton file={patchFile} />}
          {applyState && (
            <ApplyActions
              onClickAccept={() => {
                ideMessenger.post(`acceptDiff`, {
                  filepath: fileUri,
                  streamId: applyState.streamId,
                });
              }}
              onClickReject={() => {
                ideMessenger.post("cancelApply", undefined);
                ideMessenger.post(`rejectDiff`, {
                  filepath: fileUri,
                  streamId: applyState.streamId,
                });
              }}
              disableManualApply={true}
              applyState={applyState}
            />
          )}
        </div>
      </div>
      {showContent ? content : null}
    </div>
  );

  if (diffResult?.error) {
    return (
      <div className="mt-2 px-3 text-description">
        The searched string was not found in the file
      </div>
    );
  }

  if (
    !diffResult?.diff ||
    (diffResult.diff.length === 1 &&
      !diffResult.diff[0].added &&
      !diffResult.diff[0].removed)
  ) {
    return renderContainer(
      <div className="p-3 text-description-muted">No changes to display</div>,
    );
  }

  return renderContainer(
    <div
      className={`${config?.ui?.showChatScrollbar ? "thin-scrollbar" : "no-scrollbar"} max-h-72 overflow-auto`}
    >
      <pre
        className={`m-0 w-fit min-w-full bg-editor text-xs leading-tight ${config?.ui?.codeWrap ? "whitespace-pre-wrap" : "whitespace-pre"}`}
      >
        {diffResult.diff?.map((part, index) => {
          if (part.removed) {
            return (
              <DiffLines
                key={index}
                lines={part.value.split("\n")}
                className="border-l-4 border-red-900 bg-red-900/30"
                diffCharClass="text-red-600"
                diffChar="-"
              />
            );
          } else if (part.added) {
            return (
              <DiffLines
                key={index}
                lines={part.value.split("\n")}
                diffCharClass="text-green-600"
                className="border-l-4 border-green-600 bg-green-600/20"
                diffChar="+"
              />
            );
          } else {
            const isFirst = index === 0;
            const isLast = index === diffResult.diff.length - 1;
            const lines = part.value.split("\n");
            const showStartEllipsis = isFirst && lines.length > MAX_SAME_LINES;
            const showEndEllipsis = isLast && lines.length > MAX_SAME_LINES;
            const showMiddleEllipses =
              !isFirst && !isLast && lines.length > MAX_SAME_LINES * 2 + 1;

            let startLines = showStartEllipsis
              ? lines.slice(-MAX_SAME_LINES)
              : showMiddleEllipses || showEndEllipsis
                ? lines.slice(0, MAX_SAME_LINES)
                : lines;
            startLines = trimEmptyLines({ lines: startLines, fromEnd: false });
            let endLines = showMiddleEllipses
              ? lines.slice(-MAX_SAME_LINES)
              : [];
            endLines = trimEmptyLines({ lines: endLines, fromEnd: true });

            return (
              <div key={index}>
                {showStartEllipsis && <EllipsisLine />}
                <DiffLines lines={startLines} />
                {showMiddleEllipses && <EllipsisLine />}
                <DiffLines lines={endLines} />
                {showEndEllipsis && <EllipsisLine />}
              </div>
            );
          }
        })}
      </pre>
    </div>,
  );
}
