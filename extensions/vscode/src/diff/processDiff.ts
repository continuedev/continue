// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { Core } from "core/core";

import type { ContinueGUIWebviewViewProvider } from "../ContinueGUIWebviewViewProvider";
import type { VsCodeIde } from "../VsCodeIde";

import type { VerticalDiffManager } from "./vertical/manager";

export async function processDiff(
  action: "accept" | "reject",
  sidebar: ContinueGUIWebviewViewProvider,
  ide: VsCodeIde,
  core: Core,
  verticalDiffManager: VerticalDiffManager,
  newFileUri?: string,
  streamId?: string,
  toolCallId?: string,
) {
  let newOrCurrentUri = newFileUri;
  if (!newOrCurrentUri) {
    const currentFile = await ide.getCurrentFile();
    newOrCurrentUri = currentFile?.path;
  }
  if (!newOrCurrentUri) {
    console.warn(
      `No file provided or current file open while attempting to resolve diff`,
    );
    return;
  }

  await ide.openFile(newOrCurrentUri);

  // If streamId is not provided, try to get it from the VerticalDiffManager
  if (!streamId) {
    streamId = verticalDiffManager.getStreamIdForFile(newOrCurrentUri);
  }
  // Restore toolCallId the same way, before clearing (clear deletes the handler).
  // Without it the post-save "closed" update cannot release the serialized
  // edit-tool lock, so the agent turn would hang.
  if (!toolCallId) {
    toolCallId = verticalDiffManager.getToolCallIdForFile(newOrCurrentUri);
  }

  // Clear vertical diffs depending on action. On accept, skip the handler's
  // own "closed" update: it fires before the file is saved, which would
  // release the serialized edit-tool lock and advance the agent turn
  // prematurely. The single "closed" update is emitted below, after saving.
  await verticalDiffManager.clearForfileUri(
    newOrCurrentUri,
    action === "accept",
    action === "accept",
  );
  if (action === "reject") {
    // this is so that IDE reject diff command can also cancel apply
    core.invoke("cancelApply", undefined);
  }

  if (streamId) {
    // Capture file content before save to detect autoformatting
    const preSaveContent = await ide.readFile(newOrCurrentUri);

    // Save the file
    await ide.saveFile(newOrCurrentUri);

    // Capture file content after save to detect autoformatting
    const postSaveContent = await ide.readFile(newOrCurrentUri);

    // Detect autoformatting by comparing normalized content.
    // Only the boolean outcome is reported: the diff body was essentially a
    // copy of the file (unchanged lines included), which inflated the agent's
    // context window. The GUI only needs to know that a formatter ran.
    const autoFormatted = preSaveContent.trim() !== postSaveContent.trim();

    await sidebar.webviewProtocol.request("updateApplyState", {
      fileContent: postSaveContent, // Use post-save content
      filepath: newOrCurrentUri,
      streamId,
      status: "closed",
      numDiffs: 0,
      toolCallId,
      autoFormatted, // Whether the editor's formatter modified the file
    });
  } else {
    // Save the file even if no streamId
    await ide.saveFile(newOrCurrentUri);
  }
}
