// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { Box, Text, useInput } from "ink";
import React, { ReactNode, useMemo } from "react";

import { t } from "../i18n.js";
import { useTerminalSize } from "./hooks/useTerminalSize.js";

import { defaultBoxStyles } from "./styles.js";

export interface SelectorOption {
  id: string;
  name: string;
  displaySuffix?: string;
}

interface SelectorProps<T extends SelectorOption> {
  title: string;
  options: T[];
  selectedIndex: number;
  loading: boolean;
  error: string | null;
  loadingMessage?: string;
  currentId?: string | null;
  onSelect: (option: T) => void;
  onCancel: () => void;
  onNavigate: (newIndex: number) => void;
  renderOption?: (
    option: T,
    isSelected: boolean,
    isCurrent: boolean,
  ) => ReactNode;
}

export function Selector<T extends SelectorOption>({
  title,
  options,
  selectedIndex,
  loading,
  error,
  loadingMessage = t("Loading...", "読み込み中..."),
  currentId,
  onSelect,
  onCancel,
  onNavigate,
  renderOption,
}: SelectorProps<T>) {
  const { rows: terminalHeight } = useTerminalSize();

  // Handle input for loading and error states
  useInput((input, key) => {
    if (loading || error) {
      if (key.escape || (key.ctrl && input === "c")) {
        onCancel();
        return;
      }
    }
  });

  useInput((input, key) => {
    if (loading || error) return; // Skip normal input handling during loading/error

    if (key.escape || (key.ctrl && input === "c")) {
      onCancel();
      return;
    }

    if (key.return) {
      const selectedOption = options[selectedIndex];
      if (selectedOption) {
        onSelect(selectedOption);
      }
      return;
    }

    // loop back to the first option after the last option, and vice versa
    if (key.upArrow) {
      onNavigate(selectedIndex === 0 ? options.length - 1 : selectedIndex - 1);
    } else if (key.downArrow) {
      onNavigate(selectedIndex === options.length - 1 ? 0 : selectedIndex + 1);
    }
  });

  const { displayOptions, scrollOffset } = useMemo(() => {
    // Same dynamic-area budget as SessionSelector: rows minus the chrome
    // around the selector in TUIChat. Overhead: border 2 + padding 2 +
    // title 1 + options marginTop 1 + footer margin 1 + footer 1 +
    // up/down indicators 2 = 10; each option takes 1 line.
    const budget = Math.max(12, terminalHeight - 6);
    const maxDisplayable = Math.max(1, Math.min(12, budget - 10));

    if (options.length <= maxDisplayable) {
      return { displayOptions: options, scrollOffset: 0 };
    }

    let offset = 0;
    if (selectedIndex >= maxDisplayable) {
      offset = Math.min(
        selectedIndex - maxDisplayable + 1,
        options.length - maxDisplayable,
      );
    }

    return {
      displayOptions: options.slice(offset, offset + maxDisplayable),
      scrollOffset: offset,
    };
  }, [options, terminalHeight, selectedIndex]);

  if (loading) {
    return (
      <Box {...defaultBoxStyles("blue")}>
        <Text color="blue" bold>
          {title}
        </Text>
        <Text> </Text>
        <Text italic color="gray">
          {loadingMessage}
        </Text>
      </Box>
    );
  }

  if (error) {
    return (
      <Box {...defaultBoxStyles("blue")}>
        <Text color="red" bold>
          {t("Error", "エラー")}
        </Text>
        <Text color="red">{error}</Text>
        <Text color="gray" dimColor>
          {t("Press Esc to cancel", "Esc でキャンセルします")}
        </Text>
      </Box>
    );
  }

  const defaultRenderOption = (
    option: T,
    isSelected: boolean,
    isCurrent: boolean,
  ) => (
    <>
      <Text
        color={isSelected ? "blue" : isCurrent ? "green" : "white"}
        bold={isSelected}
      >
        {isSelected ? "➤ " : "  "}
        {option.name}
        {option.displaySuffix || ""}
      </Text>
      {isCurrent && (
        <Text bold color="green">
          {" ✔"}
        </Text>
      )}
    </>
  );

  return (
    <Box {...defaultBoxStyles("blue")}>
      <Text color="blue" bold>
        {title}
      </Text>
      <Box flexDirection="column" marginTop={1}>
        {scrollOffset > 0 && (
          <Text color="gray" italic>
            ⬆{" "}
            {t(
              `${scrollOffset} more above...`,
              `${scrollOffset}件上にあります…`,
            )}
          </Text>
        )}
        {displayOptions.map((option, index) => {
          const globalIndex = index + scrollOffset;
          const isSelected = globalIndex === selectedIndex;
          const isCurrent = currentId === option.id;
          const render = renderOption ?? defaultRenderOption;

          return (
            <Box key={option.id}>{render(option, isSelected, isCurrent)}</Box>
          );
        })}
        {scrollOffset + displayOptions.length < options.length && (
          <Text color="gray" italic>
            ⬇{" "}
            {t(
              `${options.length - scrollOffset - displayOptions.length} more below...`,
              `${options.length - scrollOffset - displayOptions.length}件下にあります…`,
            )}
          </Text>
        )}
      </Box>
      <Box marginTop={1}>
        <Text color="gray" dimColor>
          {t(
            "↑/↓ to navigate, Enter to select, Esc to cancel",
            "↑/↓ で移動、Enter で選択、Esc でキャンセル",
          )}
        </Text>
      </Box>
    </Box>
  );
}
