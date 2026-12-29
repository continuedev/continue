// File name: writeChecklist.ts
// © 2026 Schwarzemona All rights reserved.
import type { ToolImpl } from ".";
import type { WriteChecklistArgs } from "../definitions/writeChecklist";

export const writeChecklistImpl: ToolImpl = (args: WriteChecklistArgs) => {
  const checklist = args?.checklist ?? "";
  return Promise.resolve([
    {
      name: "Checklist",
      description: "タスクリスト",
      content: checklist,
    },
  ]);
};
