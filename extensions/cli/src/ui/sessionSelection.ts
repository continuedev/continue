// File name: sessionSelection.ts
// © 2026 Schwarzemona All rights reserved.
import type { ChatHistoryItem, Session } from "core/index.js";
import React from "react";

import { t } from "../i18n.js";
import { logger } from "../util/logger.js";

export async function loadAndSetSession(
  sessionId: string,
  closeCurrentScreen: () => void,
  setChatHistory: React.Dispatch<React.SetStateAction<ChatHistoryItem[]>>,
  setShowIntroMessage: (show: boolean) => void,
  onSessionLoaded?: (session: Session) => void,
): Promise<void> {
  try {
    closeCurrentScreen();

    const { loadSessionById, loadOrCreateSessionById } =
      await import("../session.js");
    const session = loadSessionById(sessionId);
    if (!session) {
      logger.error(`Session ${sessionId} could not be loaded.`);
      return;
    }

    // Activate the selected session before persisting any further history.
    const activeSession = loadOrCreateSessionById(sessionId, session.history);

    const { services: cliServices } = await import("../services/index.js");
    await cliServices.chatHistory.initialize(activeSession, false);
    onSessionLoaded?.(activeSession);
    setChatHistory(activeSession.history);
    setShowIntroMessage(false);
  } catch (error) {
    console.error(
      t("Error loading session:", "セッションの読み込みに失敗しました:"),
      error,
    );
  }
}
