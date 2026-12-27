import type { LoopState, TaskItem, TaskPlan } from "core/index.js";
import { taskPlanWithLoop } from "core/util/loopMode.js";
import { TASK_STATUS_MARKERS } from "core/util/taskPlan.js";

/** How many lines the checklist above the prompt shows before folding. */
export const LOOP_CHECKLIST_LINES = 8;

/**
 * The loop's items as a checklist (the task list's markers): what the TUI
 * shows above the prompt while a loop runs, and in full in the inbox.
 * Compact folds the finished items but the last into a count and shows the
 * next open items up to LOOP_CHECKLIST_LINES, with notes only for items
 * that wait on the person or failed. In full, every item has its note (what
 * its run reported, or the questions it waits on) and the model its to-do
 * names (TaskItem.model).
 */
export function loopChecklist(
  loop: LoopState,
  plan: TaskPlan,
  { compact = false }: { compact?: boolean } = {},
): string {
  const items: TaskItem[] = taskPlanWithLoop(plan, loop).items;
  const line = (item: TaskItem) => {
    const showNote = !!item.note && (!compact || item.status === "blocked");
    const model = !compact && item.model ? ` [model: ${item.model}]` : "";
    return `- ${TASK_STATUS_MARKERS[item.status]} ${item.text}${model}${showNote ? ` (${item.note})` : ""}`;
  };
  if (!compact) return items.map(line).join("\n");

  const finished = items.filter(
    (i) => i.status === "completed" || i.status === "cancelled",
  );
  const folded = new Set(finished.slice(0, -1).map((i) => i.id));
  const shown = items.filter((i) => !folded.has(i.id));
  const lines: string[] = [];
  if (folded.size > 0) {
    lines.push(
      `${folded.size} earlier item${folded.size === 1 ? "" : "s"} done`,
    );
  }
  const room = Math.max(1, LOOP_CHECKLIST_LINES - lines.length);
  for (const item of shown.slice(0, room)) lines.push(line(item));
  if (shown.length > room) lines.push(`… ${shown.length - room} more`);
  return lines.join("\n");
}
