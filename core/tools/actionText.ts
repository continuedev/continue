import type { ToolCallState } from "../index.js";
import { BUILT_IN_GROUP_NAME, BuiltInToolNames } from "./builtIn.js";

/** The step of the check a written call goes through before it runs. */
export type ToolCheckStep =
  "arguments" | "edit-file" | "rules" | "reviewer" | "audit";

/**
 * The actions line above the input (IDE and `cn`): one entry for each action of the current
 * turn that is being written, checked, waiting for the person or running, and
 * for a moment after it ends. An entry is a glyph for the kind of action and
 * a line of the form
 *
 *     <kind> · <what it acts on> · <state>
 *
 * "Terminal · npm test · running 12 s". The kind is a word a person uses,
 * not a tool's id; before the object is readable its place says what is being
 * written ("Terminal · writing a command"). Every string of the line is in
 * ACTION_TEXT below, and every value from the arguments is masked for display
 * (permissions/displayMask.ts).
 */

export type ActionKind =
  | "terminal"
  | "edit"
  | "create"
  | "read"
  | "search"
  | "list"
  | "web"
  | "mcp"
  | "subagent"
  | "plan"
  | "other";

export type ActionState =
  | "arriving"
  | "checking"
  | "waiting"
  | "running"
  | "done"
  | "exited"
  | "failed"
  | "refused"
  | "cancelled";

/** Every word of the actions line, in one place. */
export const ACTION_TEXT = {
  separator: " · ",
  /**
   * Per kind: the label, the heroicon when the tool names none of its own
   * (`toolCallIcon`, which the card uses), and what stands in for the object
   * while it is not readable yet. An MCP tool's label is its server's name and
   * any other tool's is its display title.
   */
  kind: {
    terminal: {
      label: "Terminal",
      icon: "CommandLineIcon",
      glyph: "$",
      composing: "writing a command",
    },
    edit: {
      label: "Edit",
      icon: "PencilSquareIcon",
      glyph: "~",
      composing: "writing an edit",
    },
    create: {
      label: "New file",
      icon: "DocumentPlusIcon",
      glyph: "+",
      composing: "writing a file",
    },
    read: {
      label: "Read",
      icon: "DocumentIcon",
      glyph: "<",
      composing: "choosing a file",
    },
    search: {
      label: "Search",
      icon: "MagnifyingGlassIcon",
      glyph: "?",
      composing: "writing a query",
    },
    list: {
      label: "List",
      icon: "FolderIcon",
      glyph: "=",
      composing: "choosing a folder",
    },
    web: {
      label: "Web",
      icon: "GlobeAltIcon",
      glyph: "@",
      composing: "writing an address",
    },
    mcp: {
      label: "MCP",
      icon: "PuzzlePieceIcon",
      glyph: "*",
      composing: "writing the request",
    },
    subagent: {
      label: "Subagent",
      icon: "UserGroupIcon",
      glyph: "&",
      composing: "writing the task",
    },
    plan: {
      label: "Plan",
      icon: "ClipboardDocumentListIcon",
      glyph: "#",
      composing: "writing the plan",
    },
    other: {
      label: "Action",
      icon: "WrenchIcon",
      glyph: "*",
      composing: "writing the request",
    },
  } satisfies Record<
    ActionKind,
    { label: string; icon: string; glyph: string; composing: string }
  >,
  /** Objects that are not an argument's value */
  workspaceFolder: "the workspace folder",
  openFile: "the open file",
  commandOutput: "command output",
  stopCommand: "stopping a command",
  lines: (from: unknown, to: unknown) =>
    `lines ${String(from ?? "start")} to ${String(to ?? "end")}`,
  /** The state, last on the line */
  arriving: (size: string) => `${size} so far`,
  received: (size: string) => `${size} received`,
  checking: "being checked",
  check: {
    arguments: "checking the arguments",
    "edit-file": "reading the file",
    rules: "checking your rules",
    reviewer: "asking the reviewer model",
    audit: "recording the refusal",
  } satisfies Record<ToolCheckStep, string>,
  waiting: "waiting for you",
  running: (elapsed: string) => (elapsed ? `running ${elapsed}` : "running"),
  waitingUpTo: (wait: string, elapsed: string) =>
    elapsed ? `waiting up to ${wait}, ${elapsed}` : `waiting up to ${wait}`,
  done: "done",
  failed: "failed",
  /** A program that ran and ended with this code, as its card warns */
  exited: (code: number) => `exit code ${code}`,
  refused: "not run",
  cancelled: "cancelled",
  /** After the entries that fit: how many more there are */
  more: (n: number) => `+${n}`,
  /** The name of the button that lists them, for assistive technology */
  moreLabel: (n: number) => (n === 1 ? "1 more action" : `${n} more actions`),
  /** The row's name for assistive technology */
  rowLabel: "Current actions",
  /** An entry's tooltip ends with what pressing it does */
  entryHint: "Press to see the arguments",
  close: "Close",
  /** `cn`: how to open the arguments of what the line names */
  argumentsKey: "ctrl+o for arguments",
  /** The activity line beside Stop, for the two phases this line details */
  activity: {
    receiving: (n: number) =>
      n === 1 ? "Receiving an action" : `Receiving ${n} actions`,
    received: (n: number) =>
      n === 1 ? "Received an action" : `Received ${n} actions`,
    running: (n: number) =>
      n === 1 ? "Running an action" : `Running ${n} actions`,
    arriveWhole: "actions arrive whole",
    arriveWholeDetail:
      "This provider sends an action only when it is complete, so the model may be writing one: it shows when it arrives.",
    arriveWholeSaid:
      "No new data. This provider sends an action only when it is whole.",
    checkStep: {
      arguments: (n: string) =>
        n === "the action"
          ? "Checking the action's arguments"
          : `Checking the arguments of ${n}`,
      "edit-file": () => "Reading the file for the edit",
      rules: (n: string) => `Checking your rules for ${n}`,
      reviewer: (n: string) => `Asking the reviewer model about ${n}`,
      audit: () => "Recording the refused action",
    } satisfies Record<ToolCheckStep, (n: string) => string>,
    theAction: "the action",
    actions: (count: string) => `${count} actions`,
    checkingBeforeRun: (n: number) =>
      n === 1
        ? "Checking the action before it runs"
        : "Checking the actions before they run",
    announceWriting: (label: string, composing: string) =>
      `${label}, ${composing}`,
  },
};

const KIND_BY_TOOL: Partial<Record<string, ActionKind>> = {
  // `cn`'s names for the same actions
  Bash: "terminal",
  CheckBackgroundJob: "terminal",
  Edit: "edit",
  MultiEdit: "edit",
  Write: "create",
  Read: "read",
  Search: "search",
  SearchHistory: "search",
  List: "list",
  Fetch: "web",
  Subagent: "subagent",
  Checklist: "plan",
  [BuiltInToolNames.RunTerminalCommand]: "terminal",
  read_command_output: "terminal",
  stop_command: "terminal",
  [BuiltInToolNames.EditExistingFile]: "edit",
  [BuiltInToolNames.SingleFindAndReplace]: "edit",
  [BuiltInToolNames.MultiEdit]: "edit",
  [BuiltInToolNames.CreateNewFile]: "create",
  [BuiltInToolNames.ReadFile]: "read",
  [BuiltInToolNames.ReadFileRange]: "read",
  [BuiltInToolNames.ReadCurrentlyOpenFile]: "read",
  [BuiltInToolNames.GrepSearch]: "search",
  [BuiltInToolNames.FileGlobSearch]: "search",
  [BuiltInToolNames.CodebaseTool]: "search",
  [BuiltInToolNames.CodeNavigation]: "search",
  [BuiltInToolNames.SearchHistory]: "search",
  [BuiltInToolNames.SearchTools]: "search",
  [BuiltInToolNames.LSTool]: "list",
  [BuiltInToolNames.ViewSubdirectory]: "list",
  [BuiltInToolNames.FetchUrlContent]: "web",
  [BuiltInToolNames.SearchWeb]: "web",
  [BuiltInToolNames.Subagent]: "subagent",
  [BuiltInToolNames.PresentPlan]: "plan",
  [BuiltInToolNames.TaskList]: "plan",
};

/** What names a call: `cn` keeps no `tool` on its calls. */
type NamedCall = {
  toolCall: ToolCallState["toolCall"];
  tool?: ToolCallState["tool"];
};

export function actionKind(call: NamedCall): ActionKind {
  const group = call.tool?.group;
  if (group && group !== BUILT_IN_GROUP_NAME) return "mcp";
  return KIND_BY_TOOL[call.toolCall.function?.name ?? ""] ?? "other";
}

/** The kind's name on the line: an MCP tool's server, another tool's title. */
export function actionLabel(
  call: NamedCall,
  kind: ActionKind = actionKind(call),
): string {
  const words = ACTION_TEXT.kind[kind];
  if (kind === "mcp") return call.tool?.group ?? words.label;
  if (kind === "other") {
    return (
      call.tool?.displayTitle ?? (call.toolCall.function?.name || words.label)
    );
  }
  return words.label;
}

const OBJECT_MAX = 60;

/** The first line, cut to what fits beside a kind and a state. */
export function shortenObject(text: string): string {
  const line = text.trim().split("\n")[0];
  return line.length > OBJECT_MAX ? `${line.slice(0, OBJECT_MAX - 1)}…` : line;
}

/** A path's end: its last two parts when the whole is long. */
export function shortPath(path: string): string {
  if (path.length <= 40) return path;
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 2
    ? `…/${parts.slice(-2).join("/")}`
    : shortenObject(path);
}

/** The host of a URL, or the text when it is not one. Never the credentials. */
export function urlHost(url: string): string {
  try {
    return new URL(url).host || shortenObject(url);
  } catch {
    return shortenObject(url);
  }
}

/** An elapsed time is shown from this long on. */
export const SHOW_SECONDS_AFTER_MS = 3_000;

/** "12 s", "2 min 5 s". */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `${m} min ${rest} s` : `${m} min`;
}
