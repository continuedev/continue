// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import type { IDE, Position } from "../..";
import type { GetLspDefinitionsFunction } from "../../autocomplete/types";
import type { ConfigHandler } from "../../config/ConfigHandler";
import { isSecurityConcern } from "../../indexing/ignore.js";
import { NextEditProvider } from "../NextEditProvider";
import { EditAggregator } from "./aggregateEdits";
import type { BeforeAfterDiff } from "./diffFormatting";
import { createDiff, DiffFormatType } from "./diffFormatting";
import { processNextEditData } from "./processNextEditData";

// core.ts の EditAggregator コールバックから呼ばれる fire-and-forget である。
// 同期例外は呼び出し側で捕捉するため、ここでは async 境界を作らない。
export const processSmallEdit = (
  beforeAfterdiff: BeforeAfterDiff,
  cursorPosBeforeEdit: Position,
  cursorPosAfterPrevEdit: Position,
  configHandler: ConfigHandler,
  getDefsFromLspFunction: GetLspDefinitionsFunction,
  ide: IDE,
) => {
  // Get the current context data from the most recent message
  const currentData = EditAggregator.getInstance().latestContextData ?? {
    configHandler: configHandler,
    getDefsFromLspFunction: getDefsFromLspFunction,
    recentlyEditedRanges: [],
    recentlyVisitedRanges: [],
  };

  if (!isSecurityConcern(beforeAfterdiff.filePath)) {
    NextEditProvider.getInstance().addDiffToContext(
      createDiff({
        beforeContent: beforeAfterdiff.beforeContent,
        afterContent: beforeAfterdiff.afterContent,
        filePath: beforeAfterdiff.filePath,
        diffType: DiffFormatType.Unified,
        contextLines: 3, // NOTE: This can change depending on experiments!
        workspaceDir: currentData.workspaceDir,
      }),
    );
  }

  // processNextEditData 側で失敗を捕捉済みの fire-and-forget。
  void processNextEditData({
    filePath: beforeAfterdiff.filePath,
    beforeContent: beforeAfterdiff.beforeContent,
    afterContent: beforeAfterdiff.afterContent,
    cursorPosBeforeEdit: cursorPosBeforeEdit,
    cursorPosAfterPrevEdit: cursorPosAfterPrevEdit,
    ide: ide,
    configHandler: currentData.configHandler,
    getDefinitionsFromLsp: currentData.getDefsFromLspFunction,
    recentlyEditedRanges: currentData.recentlyEditedRanges,
    recentlyVisitedRanges: currentData.recentlyVisitedRanges,
    workspaceDir: currentData.workspaceDir,
  });
};
