/* eslint-disable max-lines */

import type { AssistantUnrolled as AssistantConfig } from "@continuedev/config-yaml";
import { Box, Text, useApp, useInput } from "ink";
import React, { useCallback, useEffect, useRef, useState } from "react";

import {
  getAllSlashCommands,
  type SlashCommand,
} from "../commands/commands.js";
import { useServices } from "../hooks/useService.js";
import { cycleModeEntry } from "../loop/loopSession.js";
import type { FileIndexServiceState } from "../services/FileIndexService.js";
import { isSideQuestion } from "../sideQuestion.js";
import { messageQueue, renamePlaceholders } from "../stream/messageQueue.js";
import { escapeEvents } from "../util/cli.js";
import { InputHistory } from "../util/inputHistory.js";
import { logger } from "../util/logger.js";

import type { LoopFrameInfo } from "./components/loopFrame.js";
import { LoopFrameTop } from "./components/LoopFrameTop.js";
import { FileSearchUI } from "./FileSearchUI.js";
import { useClipboardMonitor } from "./hooks/useClipboardMonitor.js";
import { useExitGuards } from "./hooks/useExitGuards.js";
import {
  CONFIRM_TEXT,
  confirmKeyAction,
  useInterruptConfirm,
} from "./hooks/useInterruptConfirm.js";
import {
  handleControlKeys,
  updateTextBufferState,
} from "./hooks/useUserInput.js";
import { SlashCommandUI } from "./SlashCommandUI.js";
import { TextBuffer } from "./TextBuffer.js";

// Small presentational helpers to reduce cyclomatic complexity in UserInput
const InterruptedBanner: React.FC<{ wasInterrupted: boolean }> = ({
  wasInterrupted,
}) => {
  if (!wasInterrupted) return null;
  return (
    <Box paddingX={1} marginBottom={0}>
      <Text color="yellow">Interrupted by user - Press enter to continue</Text>
    </Box>
  );
};

const SlashCommandsMaybe: React.FC<{
  show: boolean;
  inputMode: boolean;
  hideNormalUI: boolean;
  isRemoteMode: boolean;
  assistant?: AssistantConfig;
  filter: string;
  selectedIndex: number;
}> = ({
  show,
  inputMode,
  hideNormalUI,
  isRemoteMode: _isRemoteMode,
  assistant,
  filter,
  selectedIndex,
}) => {
  if (!show || !inputMode || hideNormalUI || !assistant) return null;
  return (
    <SlashCommandUI
      assistant={assistant}
      filter={filter}
      selectedIndex={selectedIndex}
    />
  );
};

const FileSearchMaybe: React.FC<{
  show: boolean;
  inputMode: boolean;
  hideNormalUI: boolean;
  isRemoteMode: boolean;
  filter: string;
  selectedIndex: number;
  onSelect: (path: string) => void | Promise<void>;
  onFilesUpdated: (files: Array<{ path: string; displayName: string }>) => void;
}> = ({
  show,
  inputMode,
  hideNormalUI,
  isRemoteMode,
  filter,
  selectedIndex,
  onSelect,
  onFilesUpdated,
}) => {
  if (!show || !inputMode || hideNormalUI || isRemoteMode) return null;
  return (
    <FileSearchUI
      filter={filter}
      selectedIndex={selectedIndex}
      onSelect={onSelect}
      onFilesUpdated={onFilesUpdated}
    />
  );
};

interface UserInputProps {
  onSubmit: (message: string, imageMap?: Map<string, Buffer>) => void;
  isWaitingForResponse: boolean;
  isCompacting?: boolean;
  inputMode: boolean;
  onInterrupt?: () => void;
  /** Steer now (a second Enter on an empty prompt); false when it did nothing */
  onSteerNow?: () => boolean;
  assistant?: AssistantConfig;
  wasInterrupted?: boolean;
  onFileAttached?: (filePath: string, content: string) => void;
  disabled?: boolean;
  placeholder?: string;
  hideNormalUI?: boolean;
  isRemoteMode?: boolean;
  onImageInClipboardChange?: (hasImage: boolean) => void;
  onShowEditSelector?: () => void;
  /** While a loop is on: the prompt box takes its state colour, icon and word */
  loopFrame?: LoopFrameInfo;
  /** A `/btw` answer is on screen and Esc dismisses it */
  sideQuestionVisible?: boolean;
  onDismissSideQuestion?: () => void;
}

const UserInput: React.FC<UserInputProps> = ({
  onSubmit,
  isWaitingForResponse,
  isCompacting = false,
  inputMode,
  onInterrupt,
  onSteerNow,
  assistant,
  wasInterrupted = false,
  onFileAttached,
  disabled = false,
  placeholder,
  hideNormalUI = false,
  isRemoteMode = false,
  onImageInClipboardChange,
  onShowEditSelector,
  loopFrame,
  sideQuestionVisible = false,
  onDismissSideQuestion,
}) => {
  const [textBuffer] = useState(() => new TextBuffer());
  const [inputHistory] = useState(() => new InputHistory());
  const lastEscapePressRef = useRef<number>(0);
  // Esc or Ctrl+C asks before stopping or clearing (useInterruptConfirm)
  const confirm = useInterruptConfirm(isWaitingForResponse || isCompacting);

  // Stable callback for TextBuffer state changes to prevent race conditions
  const onStateChange = useCallback(() => {
    setInputText(textBuffer.text);
    setCursorPosition(textBuffer.cursor);
  }, [textBuffer]);

  // Set up callback for when TextBuffer state changes (e.g., rapid input finalized)
  React.useEffect(() => {
    textBuffer.setStateChangeCallback(onStateChange);

    // Cleanup on unmount: clear any pending timers
    return () => {
      textBuffer.clear();
    };
  }, [textBuffer, onStateChange]);
  const [inputText, setInputText] = useState("");
  const [cursorPosition, setCursorPosition] = useState(0);
  const [showSlashCommands, setShowSlashCommands] = useState(false);

  // The prompt holds messages Up took back from the queue (until sent)
  const takenBackRef = useRef(false);

  // Clear input function for Ctrl+C
  const clearInput = useCallback(() => {
    // Messages taken back from the queue are not thrown away by a Ctrl+C:
    // the prompt, edits included, goes back to the front of the queue
    const text = textBuffer.text.trim();
    if (takenBackRef.current && text && !isRemoteMode) {
      const images = textBuffer.getAllImages();
      textBuffer.expandAllPasteBlocks();
      const restored = textBuffer.text.trim();
      messageQueue.putBack(restored, images.size > 0 ? images : undefined);
    }
    takenBackRef.current = false;
    textBuffer.clear();
    setInputText("");
    setCursorPosition(0);
    setShowSlashCommands(false);
    setShowFileSearch(false);
    setShowBashMode(false);
    inputHistory.resetNavigation();
  }, [textBuffer, isRemoteMode]);

  const [slashCommandFilter, setSlashCommandFilter] = useState("");
  const [selectedCommandIndex, setSelectedCommandIndex] = useState(0);
  const [showBashMode, setShowBashMode] = useState(false);
  const [showFileSearch, setShowFileSearch] = useState(false);
  const [fileSearchFilter, setFileSearchFilter] = useState("");
  const [selectedFileIndex, setSelectedFileIndex] = useState(0);
  const [currentFiles, setCurrentFiles] = useState<
    Array<{ path: string; displayName: string }>
  >([]);
  const { exit } = useApp();

  // Get file index service state for reactive updates (unused but needed for service initialization)
  useServices<{
    fileIndex: FileIndexServiceState;
  }>(["fileIndex"]);

  const [slashCommands, setSlashCommands] = useState<SlashCommand[]>([
    { name: "help", description: "Show help message", category: "system" },
    {
      name: "clear",
      description: "Clear the chat history",
      category: "system",
    },
    { name: "exit", description: "Exit the chat", category: "system" },
  ]);

  useEffect(() => {
    const loadCommands = async () => {
      if (assistant) {
        const commands = await getAllSlashCommands(assistant);
        setSlashCommands(commands);
      }
    };

    void loadCommands();
  }, [assistant?.prompts, assistant?.rules]);

  // Cycle through the modes, forward (Shift+Tab, Right) or back (Left):
  // normal, plan, loop (plan mode plus the loop entry,
  // src/loop/loopSession.ts) and auto
  const cycleModes = async (step: 1 | -1 = 1) => cycleModeEntry(step);

  // Update shell mode state based on input
  const updateBashModeState = (text: string) => {
    const trimmed = text.trimStart();
    const isBash = trimmed.startsWith("!");
    setShowBashMode(isBash);
    if (isBash) {
      // Disable other helpers while in shell mode
      setShowSlashCommands(false);
      setShowFileSearch(false);
    }
  };

  // Update slash command UI state based on input
  const updateSlashCommandState = (text: string, cursor: number) => {
    // Only show slash commands if slash is the very first character
    if (!text.trimStart().startsWith("/")) {
      setShowSlashCommands(false);
      return;
    }

    // When using slash commands, disable file search
    setShowFileSearch(false);

    const trimmedText = text.trimStart();
    const beforeCursor = trimmedText.slice(
      0,
      cursor - (text.length - trimmedText.length),
    );

    // Only show if cursor is after the slash and before any whitespace
    if (beforeCursor.length === 0 || !beforeCursor.startsWith("/")) {
      setShowSlashCommands(false);
      return;
    }

    // Get the complete slash command from the text (not just before cursor)
    const afterSlash = trimmedText.slice(1).split(/[\s\n]/)[0];

    // We're in a slash command context - check if it's a complete command
    const exactMatch = slashCommands.find((cmd) => cmd.name === afterSlash);

    // Hide selector if we have an exact match and there's any additional content
    if (exactMatch) {
      // Check if there's anything after the command name (space + args)
      const commandWithSlash = "/" + exactMatch.name;
      const textAfterCommand = trimmedText.slice(commandWithSlash.length);

      // If there's any content after the command name (space + args), hide dropdown
      if (
        textAfterCommand.trim().length > 0 &&
        beforeCursor.length >= commandWithSlash.length
      ) {
        setShowSlashCommands(false);
        return;
      }
    }

    // Check if there are any matching commands
    const filteredCommands = slashCommands.filter((cmd) =>
      cmd.name.toLowerCase().includes(afterSlash.toLowerCase()),
    );

    // If no commands match, hide the dropdown to allow normal Enter behavior
    if (filteredCommands.length === 0) {
      setShowSlashCommands(false);
      return;
    }

    // Show selector for partial matches
    setShowSlashCommands(true);
    setSlashCommandFilter(afterSlash);
    setSelectedCommandIndex(0);
    setShowFileSearch(false);
  };

  // Update file search UI state based on input
  const updateFileSearchState = (text: string, cursor: number) => {
    // Don't show file search in remote mode
    if (isRemoteMode) {
      setShowFileSearch(false);
      return;
    }

    // Disable file search if we're in shell mode or slash command mode
    const trimmed = text.trimStart();
    if (trimmed.startsWith("!") || trimmed.startsWith("/")) {
      setShowFileSearch(false);
      return;
    }

    // Check if we're in a file search context
    const beforeCursor = text.slice(0, cursor);

    // Find the first @ symbol that starts a file search context
    // We need to find the last @ that has no space before it (or is at word boundary)
    let firstAtIndex = -1;
    for (let i = beforeCursor.length - 1; i >= 0; i--) {
      if (beforeCursor[i] === "@") {
        // Check if this @ is at the start of a word (preceded by space/newline or start of string)
        const beforeAt = beforeCursor.slice(0, i);
        const lastChar = beforeAt[beforeAt.length - 1];
        if (i === 0 || lastChar === " " || lastChar === "\n") {
          // Check if there's any space/newline between this @ and cursor
          const afterThis = beforeCursor.slice(i + 1);
          if (!afterThis.includes(" ") && !afterThis.includes("\n")) {
            firstAtIndex = i;
            break;
          }
        }
      }
    }

    if (firstAtIndex === -1) {
      setShowFileSearch(false);
    } else {
      // Get ALL text after the @ symbol (including subsequent @ symbols)
      const afterAt = beforeCursor.slice(firstAtIndex + 1);

      // We're in a file search context
      setShowFileSearch(true);
      setFileSearchFilter(afterAt);
      setSelectedFileIndex(0);
      setShowSlashCommands(false);
      setShowBashMode(false);
    }
  };

  // Get filtered commands for navigation - using the same sorting logic as SlashCommandUI
  const getFilteredCommands = () => {
    return slashCommands
      .filter((cmd) =>
        cmd.name.toLowerCase().includes(slashCommandFilter.toLowerCase()),
      )
      .sort((a, b) => {
        const aStartsWith = a.name
          .toLowerCase()
          .startsWith(slashCommandFilter.toLowerCase());
        const bStartsWith = b.name
          .toLowerCase()
          .startsWith(slashCommandFilter.toLowerCase());

        if (aStartsWith && !bStartsWith) return -1;
        if (!aStartsWith && bStartsWith) return 1;

        return a.name.localeCompare(b.name);
      });
  };

  // Handle slash command selection
  const selectSlashCommand = (commandName: string) => {
    const beforeCursor = inputText.slice(0, cursorPosition);
    const lastSlashIndex = beforeCursor.lastIndexOf("/");

    if (lastSlashIndex !== -1) {
      const beforeSlash = inputText.slice(0, lastSlashIndex);
      const afterCursor = inputText.slice(cursorPosition);

      // Replace the partial command with the full command
      const newText = beforeSlash + "/" + commandName + " " + afterCursor;
      const newCursorPos = lastSlashIndex + 1 + commandName.length + 1;

      textBuffer.setText(newText);
      textBuffer.setCursor(newCursorPos);
      setInputText(newText);
      setCursorPosition(newCursorPos);
      setShowSlashCommands(false);
      setShowBashMode(false);
    }
  };

  // Handle file selection
  const selectFile = async (filePath: string) => {
    const beforeCursor = inputText.slice(0, cursorPosition);

    // Find the first @ symbol that starts a file search context (same logic as updateFileSearchState)
    let firstAtIndex = -1;
    for (let i = beforeCursor.length - 1; i >= 0; i--) {
      if (beforeCursor[i] === "@") {
        // Check if this @ is at the start of a word (preceded by space/newline or start of string)
        const beforeAt = beforeCursor.slice(0, i);
        const lastChar = beforeAt[beforeAt.length - 1];
        if (i === 0 || lastChar === " " || lastChar === "\n") {
          // Check if there's any space/newline between this @ and cursor
          const afterThis = beforeCursor.slice(i + 1);
          if (!afterThis.includes(" ") && !afterThis.includes("\n")) {
            firstAtIndex = i;
            break;
          }
        }
      }
    }

    if (firstAtIndex !== -1) {
      const beforeAt = inputText.slice(0, firstAtIndex);
      const afterCursor = inputText.slice(cursorPosition);

      // Replace the partial file reference with the full file path
      const newText = beforeAt + "@" + filePath + " " + afterCursor;
      const newCursorPos = firstAtIndex + 1 + filePath.length + 1;

      textBuffer.setText(newText);
      textBuffer.setCursor(newCursorPos);
      setInputText(newText);
      setCursorPosition(newCursorPos);
      setShowFileSearch(false);

      // Read the file content and notify parent component
      if (onFileAttached) {
        try {
          const fs = await import("fs/promises");
          const path = await import("path");
          const absolutePath = path.resolve(filePath);
          const content = await fs.readFile(absolutePath, "utf-8");
          onFileAttached(absolutePath, content);
        } catch (error) {
          // If file doesn't exist, just attach the filename without content
          if (error instanceof Error && (error as any).code === "ENOENT") {
            const path = await import("path");
            const absolutePath = path.resolve(filePath);
            onFileAttached(absolutePath, filePath);
          } else {
            console.error(`Error reading file ${filePath}:`, error);
          }
        }
      }
    }
  };

  const handleSlashCommandNavigation = (key: any): boolean => {
    const filteredCommands = getFilteredCommands();

    if (key.upArrow) {
      setSelectedCommandIndex((prev) =>
        prev > 0 ? prev - 1 : filteredCommands.length - 1,
      );
      return true;
    }

    if (key.downArrow) {
      setSelectedCommandIndex((prev) =>
        prev < filteredCommands.length - 1 ? prev + 1 : 0,
      );
      return true;
    }

    if ((key.return && !key.shift) || key.tab) {
      if (filteredCommands.length > 0) {
        const commandName = filteredCommands[selectedCommandIndex].name;
        if (key.return && commandName !== "title") {
          // select and submit the command
          const commandText = "/" + commandName;
          inputHistory.addEntry(commandText);

          // `/btw` is answered now, even while the agent works; it is not queued
          if (
            !isSideQuestion(commandText) &&
            !isRemoteMode &&
            (isWaitingForResponse || isCompacting)
          ) {
            void messageQueue.enqueueMessage(commandText);
          } else {
            onSubmit(commandText);
          }

          // reset after submitting command
          textBuffer.clear();
          setInputText("");
          setCursorPosition(0);
          setShowSlashCommands(false);
          setShowBashMode(false);
        } else {
          selectSlashCommand(commandName);
        }
      }
      return true;
    }

    return false;
  };

  const handleFileSearchNavigation = (key: any): boolean => {
    if (key.upArrow) {
      setSelectedFileIndex((prev) =>
        prev > 0 ? prev - 1 : Math.max(0, Math.min(currentFiles.length - 1, 9)),
      );
      return true;
    }

    if (key.downArrow) {
      setSelectedFileIndex((prev) =>
        prev < Math.min(currentFiles.length - 1, 9) ? prev + 1 : 0,
      );
      return true;
    }

    if ((key.return && !key.shift) || key.tab) {
      if (currentFiles.length > 0 && selectedFileIndex < currentFiles.length) {
        selectFile(currentFiles[selectedFileIndex].path);
      }
      return true;
    }

    return false;
  };

  // Up with messages queued takes them back into the input (as Claude Code
  // does): out of the queue, one per line, ahead of any draft. Enter then
  // queues the edited text again as one message, or sends it when idle.
  // With `onlyId`, just that message comes back (Enter on a selected line).
  const takeBackQueuedMessages = (onlyId?: string): boolean => {
    if (isRemoteMode || messageQueue.getQueueLength() === 0) return false;

    const one = onlyId
      ? messageQueue.list().find((m) => m.id === onlyId)
      : undefined;
    if (onlyId && !one) return false;
    if (one) messageQueue.remove(one.id);
    const items = one ? [one] : messageQueue.takeAll();
    const parts = items.map((item) => {
      if (!item.imageMap || item.imageMap.size === 0) return item.message;
      const renames = new Map<string, string>();
      for (const [placeholder, buffer] of item.imageMap) {
        try {
          renames.set(placeholder, textBuffer.adoptImage(buffer));
        } catch (error) {
          logger.warn("Could not restore a queued image", { error });
        }
      }
      return renamePlaceholders(item.message, renames);
    });

    const taken = parts.join("\n");
    const draft = textBuffer.text;
    const newText = draft ? `${taken}\n${draft}` : taken;
    textBuffer.setText(newText);
    textBuffer.setCursor(taken.length);
    setInputText(newText);
    setCursorPosition(taken.length);
    updateSlashCommandState(newText, taken.length);
    updateFileSearchState(newText, taken.length);
    updateBashModeState(newText);
    inputHistory.resetNavigation();
    takenBackRef.current = true;
    return true;
  };

  /**
   * Reordering the queue: Down on an empty prompt highlights the first
   * queued message; Up and Down move the highlight (past either end, or Esc,
   * returns to the prompt); + and - move the message up and down, Delete
   * removes it and Enter takes it back into the prompt. Any other key leaves
   * the queue and is handled as usual.
   */
  const handleQueueSelection = (input: string, key: any): boolean => {
    if (isRemoteMode) return false;
    const items = messageQueue.list();
    const selectedId = messageQueue.getSelectedId();
    if (!selectedId) {
      if (
        key.downArrow &&
        !key.ctrl &&
        !key.meta &&
        items.length > 0 &&
        !textBuffer.text &&
        !showSlashCommands &&
        !showFileSearch
      ) {
        messageQueue.select(items[0].id);
        return true;
      }
      return false;
    }

    const index = items.findIndex((m) => m.id === selectedId);
    if (key.escape) {
      messageQueue.select(null);
      return true;
    }
    if (key.upArrow) {
      messageQueue.select(index > 0 ? items[index - 1].id : null);
      return true;
    }
    if (key.downArrow) {
      messageQueue.select(
        index < items.length - 1 ? items[index + 1].id : null,
      );
      return true;
    }
    if (input === "+" || input === "=") {
      messageQueue.move(selectedId, index - 1);
      return true;
    }
    if (input === "-" || input === "_") {
      messageQueue.move(selectedId, index + 1);
      return true;
    }
    if (key.delete || key.backspace) {
      // The highlight stays at this place in the queue
      const next = items[index + 1] ?? items[index - 1];
      messageQueue.remove(selectedId);
      messageQueue.select(next?.id ?? null);
      return true;
    }
    if (key.return) {
      takeBackQueuedMessages(selectedId);
      return true;
    }
    messageQueue.select(null);
    return false;
  };

  const handleHistoryNavigation = (key: any): boolean => {
    if (!showSlashCommands && !showFileSearch) {
      if (key.upArrow && takeBackQueuedMessages()) {
        return true;
      }

      if (key.upArrow) {
        const historyEntry = inputHistory.navigateUp(inputText);
        if (historyEntry !== null) {
          textBuffer.setText(historyEntry);
          textBuffer.setCursor(historyEntry.length);
          setInputText(historyEntry);
          setCursorPosition(historyEntry.length);
        }
        return true;
      }

      if (key.downArrow) {
        const historyEntry = inputHistory.navigateDown();
        if (historyEntry !== null) {
          textBuffer.setText(historyEntry);
          textBuffer.setCursor(historyEntry.length);
          setInputText(historyEntry);
          setCursorPosition(historyEntry.length);
        }
        return true;
      }
    }
    return false;
  };

  const handleEnterKey = (key: any): boolean => {
    if (key.return && !key.shift) {
      // Check for backslash continuation
      const beforeCursor = textBuffer.text.slice(0, cursorPosition);
      const trimmedBeforeCursor = beforeCursor.trimEnd();

      if (trimmedBeforeCursor.endsWith("\\")) {
        // Handle backslash continuation: remove the trailing "\" and add newline
        const beforeBackslash = trimmedBeforeCursor.slice(0, -1);
        const afterCursor = textBuffer.text.slice(cursorPosition);
        const newText = beforeBackslash + "\n" + afterCursor;
        const newCursorPos = beforeBackslash.length + 1;

        textBuffer.setText(newText);
        textBuffer.setCursor(newCursorPos);
        setInputText(newText);
        setCursorPosition(newCursorPos);
        updateSlashCommandState(newText, newCursorPos);
        updateFileSearchState(newText, newCursorPos);
        return true;
      }

      // Enter on an empty prompt with messages queued
      if (!textBuffer.text.trim() && !isRemoteMode) {
        if (isWaitingForResponse || isCompacting) {
          // A second Enter steers now: the model's reply ends where it is
          // and the queue goes at once (not while a tool runs).
          if (
            isWaitingForResponse &&
            messageQueue.isSteerRequested() &&
            onSteerNow?.()
          ) {
            return true;
          }
          // Steer: deliver the queue at the next tool boundary, inside the
          // running turn. Without tool calls it goes when the reply ends.
          messageQueue.requestSteer();
          return true;
        }
        if (!wasInterrupted && messageQueue.getQueueLength() > 0) {
          // The queue was paused by Stop or an error: send it now
          onSubmit("");
          return true;
        }
      }

      // Normal Enter behavior - submit if there's content
      if (textBuffer.text.trim() || wasInterrupted) {
        // Get images before expanding paste blocks
        const imageMap = textBuffer.getAllImages();

        // Expand all paste blocks before submitting
        textBuffer.expandAllPasteBlocks();
        const submittedText = textBuffer.text.trim();

        inputHistory.addEntry(submittedText);
        takenBackRef.current = false;

        // We don't queue, we just send in remote mode because the server handles queueing
        // `/btw` is answered now, even while the agent works; it is not queued
        if (
          !isSideQuestion(submittedText) &&
          !isRemoteMode &&
          (isWaitingForResponse || isCompacting)
        ) {
          // Process message later when LLM has responded or compaction is complete
          void messageQueue.enqueueMessage(submittedText, imageMap);
        } else {
          // Submit with images
          onSubmit(submittedText, imageMap);
        }

        textBuffer.clear();
        setInputText("");
        setCursorPosition(0);
        setShowSlashCommands(false);
        setShowBashMode(false);
      }
      return true;
    }
    return false;
  };

  const handleNewLine = (input: string, key: any): boolean => {
    if (input === "\r" || input === "\\\r") {
      const handled = textBuffer.handleInput("\n", key);
      if (handled) {
        const newText = textBuffer.text;
        const newCursor = textBuffer.cursor;
        setInputText(newText);
        setCursorPosition(newCursor);
        updateSlashCommandState(newText, newCursor);
        updateFileSearchState(newText, newCursor);
      }
      return true;
    }
    return false;
  };

  const handleEscapeKey = (key: any): boolean => {
    if (!key.escape) return false;

    // A side question is dismissed first, without stopping the running turn
    if (
      sideQuestionVisible &&
      onDismissSideQuestion &&
      !showSlashCommands &&
      !showFileSearch
    ) {
      onDismissSideQuestion();
      return true;
    }

    // If only "!" is present, clear shell mode
    if (inputMode && showBashMode && inputText.trim() === "!") {
      textBuffer.clear();
      setInputText("");
      setCursorPosition(0);
      setShowBashMode(false);
      return true;
    }

    // Esc during compaction or a reply asks before it stops (Enter stops)
    if ((isCompacting || isWaitingForResponse) && onInterrupt) {
      confirm.open("stop");
      return true;
    }

    // Handle escape key to close slash command UI
    if (showSlashCommands && inputMode) {
      setShowSlashCommands(false);
      return true;
    }

    // Handle escape key to close file search UI
    if (showFileSearch && inputMode) {
      setShowFileSearch(false);
      return true;
    }

    // Handle double Esc to open edit message selector
    const now = Date.now();
    if (
      inputMode &&
      !showSlashCommands &&
      !showFileSearch &&
      !showBashMode &&
      onShowEditSelector &&
      now - lastEscapePressRef.current < 500
    ) {
      // Double escape detected
      onShowEditSelector();
      lastEscapePressRef.current = 0; // Reset to prevent triple-escape
      return true;
    }

    // Track single escape press
    lastEscapePressRef.current = now;

    return false;
  };

  // Handle text buffer updates for async operations like image pasting
  const handleTextBufferUpdate = () => {
    const newText = textBuffer.text;
    const newCursor = textBuffer.cursor;
    setInputText(newText);
    setCursorPosition(newCursor);
    updateSlashCommandState(newText, newCursor);
    updateFileSearchState(newText, newCursor);
    updateBashModeState(newText);
    inputHistory.resetNavigation();
  };

  // State for showing image paste hint
  const [_hasImageInClipboard, _setHasImageInClipboard] = useState(false);

  // Stable, so a keystroke's render does not restart the clipboard poll
  const handleImageStatusChange = useCallback(
    (hasImage: boolean) => {
      _setHasImageInClipboard(hasImage);
      // Also notify parent component
      if (onImageInClipboardChange) {
        onImageInClipboardChange(hasImage);
      }
    },
    [onImageInClipboardChange],
  );

  // Monitor clipboard for images and show helpful hints
  const { checkNow: _checkClipboardNow } = useClipboardMonitor({
    onImageStatusChange: handleImageStatusChange,
    enabled: !disabled && inputMode,
    pollInterval: 2000,
  });

  /**
   * The open question takes Enter (yes) and Esc (no); any other key closes it
   * and is handled as usual.
   */
  const handlePendingConfirm = (key: any): boolean => {
    const kind = confirm.current();
    if (!kind) return false;
    const action = confirmKeyAction(confirm.openedAt.current, Date.now(), key);
    if (action === "ignore") return true;
    confirm.close();
    if (action === "pass") return false;
    if (action === "confirm" && kind === "stop") {
      // A running subagent stops with the turn (subagent/executor.ts)
      escapeEvents.emit("user-escape");
      onInterrupt?.();
    }
    if (action === "confirm" && kind === "exit") exitNow();
    if (action === "confirm" && kind === "clear") {
      // Up brings it back
      if (textBuffer.text.trim()) inputHistory.addEntry(textBuffer.text);
      clearInput();
    }
    return true;
  };

  // Ctrl+C and Ctrl+D ask before they clear, stop or exit (useExitGuards)
  const { handleCtrlC, handleCtrlD, exitNow } = useExitGuards({
    confirm,
    text: () => textBuffer.text,
    isWaitingForResponse,
    isCompacting,
    onInterrupt,
    exit,
  });

  useInput((input, key) => {
    // Don't handle any input when disabled
    if (disabled) {
      return;
    }

    if (handlePendingConfirm(key)) {
      return;
    }

    // Handle control keys
    if (
      handleControlKeys({
        input,
        key,
        exit,
        showSlashCommands,
        showFileSearch,
        cycleModes,
        onCtrlC: handleCtrlC,
        onCtrlD: handleCtrlD,
        textBuffer,
        onTextBufferUpdate: handleTextBufferUpdate,
      })
    ) {
      return;
    }

    // A highlighted queued message takes the keys first (Esc included, so
    // leaving the queue does not also stop the agent)
    if (handleQueueSelection(input, key)) {
      return;
    }

    // Handle escape key variations
    if (handleEscapeKey(key)) {
      return;
    }

    // Handle slash command navigation
    if (showSlashCommands) {
      if (handleSlashCommandNavigation(key)) {
        return;
      }
    }

    // Handle file search navigation
    if (showFileSearch) {
      if (handleFileSearchNavigation(key)) {
        return;
      }
    }

    // Handle input history navigation
    if (handleHistoryNavigation(key)) {
      return;
    }

    // Handle Enter key
    if (handleEnterKey(key)) {
      return;
    }

    // Handle Shift+Enter (new line)
    if (handleNewLine(input, key)) {
      return;
    }

    // Let TextBuffer handle the input
    const handled = textBuffer.handleInput(input, key);

    // Update React state to trigger re-render
    updateTextBufferState({
      handled,
      textBuffer,
      setInputText,
      setCursorPosition,
      updateSlashCommandState,
      updateFileSearchState,
      updateBashModeState,
      inputHistory,
    });
  });

  const renderInputText = () => {
    const placeholderText = isRemoteMode
      ? "Ask anything, / for slash commands, ! for shell mode"
      : placeholder ||
        "Ask anything, @ for context, / for slash commands, ! for shell mode";
    if (inputText.length === 0) {
      return (
        <>
          {(inputMode || isWaitingForResponse) && (
            <Text italic color="gray">
              ▋{placeholderText}
            </Text>
          )}
          {!inputMode && !isWaitingForResponse && (
            <Text italic color="gray">
              {placeholderText}
            </Text>
          )}
        </>
      );
    }

    if (inputMode || isWaitingForResponse) {
      // Handle multi-line text with cursor
      const lines = inputText.split("\n");
      let charCount = 0;
      let cursorLine = 0;
      let cursorCol = 0;

      // Find which line and column the cursor is on
      for (let i = 0; i < lines.length; i++) {
        if (cursorPosition <= charCount + lines[i].length) {
          cursorLine = i;
          cursorCol = cursorPosition - charCount;
          break;
        }
        charCount += lines[i].length + 1; // +1 for the newline character
      }

      // Handle cursor at the very end
      if (cursorPosition >= inputText.length) {
        cursorLine = lines.length - 1;
        cursorCol = lines[cursorLine].length;
      }

      return (
        <Box flexDirection="column">
          {lines.map((line, lineIndex) => {
            if (lineIndex === cursorLine) {
              // Line with cursor
              const beforeCursor = line.slice(0, cursorCol);
              const atCursor = line.slice(cursorCol, cursorCol + 1);
              const afterCursor = line.slice(cursorCol + 1);

              return (
                <Text key={lineIndex}>
                  {beforeCursor}
                  <Text inverse>{atCursor || " "}</Text>
                  {afterCursor}
                </Text>
              );
            } else {
              // Regular line - ensure empty lines still render
              return <Text key={lineIndex}>{line || " "}</Text>;
            }
          })}
        </Box>
      );
    } else {
      // Not in input mode, just display the text
      return (
        <Box flexDirection="column">
          {inputText.split("\n").map((line, index) => (
            <Text key={index}>{line || " "}</Text>
          ))}
        </Box>
      );
    }
  };

  // Don't render anything when disabled
  if (disabled) {
    return null;
  }

  return (
    <Box flexDirection="column">
      <InterruptedBanner wasInterrupted={!!wasInterrupted} />
      {confirm.pending && (
        <Box paddingX={1}>
          <Text color="yellow">{CONFIRM_TEXT[confirm.pending]}</Text>
        </Box>
      )}

      {/* The loop's state is the box's top border (label) and colour */}
      {loopFrame && <LoopFrameTop info={loopFrame} />}

      {/* Input box */}
      <Box
        borderStyle="round"
        borderTop={!loopFrame}
        paddingX={1}
        borderColor={
          loopFrame
            ? loopFrame.color
            : showBashMode
              ? "yellow"
              : isRemoteMode
                ? "cyan"
                : "gray"
        }
      >
        <Text
          color={showBashMode ? "yellow" : isRemoteMode ? "cyan" : "blue"}
          bold
        >
          {showBashMode ? "$ " : isRemoteMode ? "◉ " : "● "}
        </Text>
        {renderInputText()}
      </Box>

      <SlashCommandsMaybe
        show={showSlashCommands}
        inputMode={inputMode}
        hideNormalUI={!!hideNormalUI}
        isRemoteMode={!!isRemoteMode}
        assistant={assistant}
        filter={slashCommandFilter}
        selectedIndex={selectedCommandIndex}
      />

      <FileSearchMaybe
        show={showFileSearch}
        inputMode={inputMode}
        hideNormalUI={!!hideNormalUI}
        isRemoteMode={!!isRemoteMode}
        filter={fileSearchFilter}
        selectedIndex={selectedFileIndex}
        onSelect={selectFile}
        onFilesUpdated={setCurrentFiles}
      />
    </Box>
  );
};

export { UserInput };
