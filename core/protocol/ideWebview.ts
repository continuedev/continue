import { ToIdeFromWebviewOrCoreProtocol } from "./ide";
import { ToWebviewFromIdeOrCoreProtocol } from "./webview";

import {
  AcceptOrRejectDiffPayload,
  AddToChatPayload,
  ApplyState,
  ApplyToFilePayload,
  HighlightedCodePayload,
  MessageContent,
  RangeInFileWithContents,
  SetCodeToEditPayload,
  ShowFilePayload,
} from "../";
import type { InstructionFilesState } from "../config/markdown/instructionFiles";
import type { EditNotAppliedReason } from "../edit/editFailure";
import type { AttentionKind } from "../util/attention";

export type ToIdeFromWebviewProtocol = ToIdeFromWebviewOrCoreProtocol & {
  /**
   * What the last config load did with instruction files (hidden characters,
   * secrets, the cap, an `AGENTS.md` withheld in Restricted Mode). `load`
   * reads the withheld agent files for this window's session and reloads. A
   * host without it answers with an error, read as nothing to show.
   */
  "instructionFiles/state": [{ load?: boolean }, InstructionFilesState];
  /**
   * Show the editor's own question about this folder's configuration again
   * ("Trust this folder"), or its workspace trust page in Restricted Mode.
   * The page cannot answer for the person: the editor asks.
   */
  "projectTrust/ask": [undefined, { shown: "config" | "workspace" | "none" }];
  /**
   * The page's listeners are registered and its first load has settled: the
   * host may send now. Sent once per load; anything posted to the page before
   * it listens is lost.
   */
  "gui/ready": [undefined, void];
  openUrl: [string, void];
  /** A folder the person picks in the editor's dialog; undefined if closed. */
  pickFolder: [undefined, string | undefined];
  // An apply that stopped without writing answers with the reason (VS Code);
  // any other failure is an error response
  applyToFile: [
    ApplyToFilePayload,
    void | { notApplied: EditNotAppliedReason },
  ];
  overwriteFile: [{ filepath: string; prevFileContent: string | null }, void];
  showTutorial: [undefined, void];
  showFile: [ShowFilePayload, void];
  toggleDevTools: [undefined, void];
  reloadWindow: [undefined, void];
  focusEditor: [undefined, void];
  toggleFullScreen: [{ newWindow?: boolean } | undefined, void];
  insertAtCursor: [{ text: string }, void];
  /**
   * Show text as a document that is not a file. VS Code opens an untitled
   * document in `languageId`; JetBrains reads the language from `name`.
   */
  openUntitledDocument: [
    { content: string; languageId: string; name: string },
    void,
  ];
  /** `html`, when set, is written beside the text as formatted text. */
  copyText: [{ text: string; html?: string }, void];
  "jetbrains/isOSREnabled": [undefined, boolean];
  "jetbrains/onLoad": [
    undefined,
    {
      windowId: string;
      serverUrl: string;
      workspacePaths: string[];
      vscMachineId: string;
      vscMediaUrl: string;
    },
  ];
  "jetbrains/getColors": [undefined, Record<string, string | null | undefined>];
  "vscode/openMoveRightMarkdown": [undefined, void];
  acceptDiff: [AcceptOrRejectDiffPayload, void];
  rejectDiff: [AcceptOrRejectDiffPayload, void];
  "edit/sendPrompt": [
    {
      prompt: MessageContent;
      range: RangeInFileWithContents;
    },
    string | undefined,
  ];
  "edit/addCurrentSelection": [undefined, void];
  "edit/clearDecorations": [undefined, void];
  "session/share": [{ sessionId: string }, void];
};

export type ToWebviewFromIdeProtocol = ToWebviewFromIdeOrCoreProtocol & {
  setInactive: [undefined, void];
  newSessionWithPrompt: [{ prompt: string }, void];
  userInput: [{ input: string }, void];
  /** "Show" on an `attention/notify` notification: go to what is waiting. */
  focusWaitingPrompt: [{ sessionId: string; kind: AttentionKind }, void];
  /**
   * Whether the person can see this page's panel, on every change and once
   * after `gui/ready`. VS Code only: there the page cannot tell, because a
   * hidden panel's `document.visibilityState` stays "visible". Without it the
   * page goes by its own state (gui/src/util/panelVisibility.ts).
   */
  panelVisibility: [{ visible: boolean }, void];
  focusContinueInput: [undefined, void];
  focusContinueInputWithoutClear: [undefined, void];
  focusContinueInputWithNewSession: [undefined, void];
  highlightedCode: [HighlightedCodePayload, void];
  setCodeToEdit: [SetCodeToEditPayload, void];
  navigateTo: [{ path: string; toggle?: boolean }, void];
  addModel: [undefined, void];

  focusContinueSessionId: [{ sessionId: string | undefined }, void];
  newSession: [undefined, void];
  /**
   * "Open in new window": the chat on screen is left for the other panel.
   * False when the person chose to stay with its running work.
   */
  leaveForNewWindow: [undefined, boolean];
  setTheme: [{ theme: any }, void];
  setColors: [{ [key: string]: string }, void];
  "jetbrains/editorInsetRefresh": [undefined, void];
  "jetbrains/isOSREnabled": [boolean, void];
  setupApiKey: [undefined, void];
  setupLocalConfig: [undefined, void];
  incrementFtc: [undefined, void];
  openOnboardingCard: [undefined, void];
  applyCodeFromChat: [undefined, void];
  updateApplyState: [ApplyState, void];
  exitEditMode: [undefined, void];
  focusEdit: [undefined, void];
  addToChat: [AddToChatPayload, void];
  // Command Palette actions (NI13); each answers whether it applied
  stopResponse: [undefined, boolean];
  resumeResponse: [undefined, boolean];
  startLoop: [undefined, "resumed" | "chosen" | "running" | "needs-limit"];
  stopLoop: [undefined, boolean];
  showAgents: [undefined, boolean];
  testConnection: [undefined, boolean];
  /** Copy the focused chat message as Markdown. False when none is focused. */
  copyMessageAsMarkdown: [undefined, boolean];
};
