import { ConfigResult } from "@continuedev/config-yaml";
import type {
  BrowserSerializedContinueConfig,
  ContextItemWithId,
  ContextProviderName,
  IndexingProgressUpdate,
  IndexingStatus,
} from "../index.js";
import type { McpElicitRequest } from "../context/mcp/mcpElicitationIde.js";
import type { McpShownState } from "../context/mcp/MCPManagerSingleton.js";
import type { ProfileDescription } from "../config/ProfileLifecycleManager.js";

export type ToWebviewFromIdeOrCoreProtocol = {
  configUpdate: [
    {
      result: ConfigResult<BrowserSerializedContinueConfig>;
      profileId: string | null;
      profiles: ProfileDescription[];
    },
    void,
  ];
  getDefaultModelTitle: [undefined, string | undefined];
  indexProgress: [IndexingProgressUpdate, void]; // Codebase
  "indexing/statusUpdate": [IndexingStatus, void]; // Docs, etc.
  refreshSubmenuItems: [
    {
      providers: "all" | "dependsOnIndexing" | ContextProviderName[];
    },
    void,
  ];
  didCloseFiles: [{ uris: string[] }, void];
  isContinueInputFocused: [undefined, boolean];
  addContextItem: [
    {
      historyIndex: number;
      item: ContextItemWithId;
    },
    void,
  ];
  setTTSActive: [boolean, void];
  getWebviewHistoryLength: [undefined, number];
  getCurrentSessionId: [undefined, string];
  "jetbrains/setColors": [Record<string, string | null | undefined>, void];
  sessionUpdate: [{ sessionInfo: any | undefined }, void];
  toolCallPartialOutput: [{ toolCallId: string; contextItems: any[] }, void];
  /**
   * The selected model's facts were refreshed from its provider (window,
   * output cap, deprecation); the model chip asks for its notice again.
   */
  "model/infoUpdated": [{ provider: string; model: string }, void];
  /**
   * An MCP server asks the person a question (a form). The chat shows it and
   * answers with `mcp/elicit/answer`; nothing is returned along this request.
   */
  "mcp/elicit": [McpElicitRequest, void | "undelivered"];
  /**
   * A question from an MCP server was answered without asking the person
   * (nobody to ask, a timeout, a level that never asks): say so.
   */
  "mcp/elicit/notice": [{ server: string; text: string }, void];
  /**
   * An MCP server's state changed (reconnecting, stopped, connected again).
   * Sent beside the config, which is not reloaded for it: the server list
   * replaces the state, messages and counts of the servers named.
   */
  "mcp/states": [McpShownState[], void];
  /** The server stopped waiting (or core did): take the form down */
  "mcp/elicit/withdraw": [{ requestId: string }, void];
  /**
   * Another window changed a session while this one had turns for it: they
   * were saved as a new session (`copyId`), where this window's later turns
   * go too. `text` is the sentence to show.
   */
  /** A command of this window started, ended or moved to the background: list again. */
  "commands/changed": [undefined, void];
  "history/diverged": [
    { sessionId: string; copyId: string; copyTitle: string; text: string },
    void,
  ];
};
