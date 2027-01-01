import { ConfigResult, ConfigValidationError } from "@continuedev/config-yaml";
import { createSlice, PayloadAction } from "@reduxjs/toolkit";
import { BrowserSerializedContinueConfig } from "core";
import type { McpShownState } from "core/context/mcp/MCPManagerSingleton";
import { DEFAULT_CONTEXT_LENGTH } from "core/llm/constants";
import { chatModelFor } from "../sessions/modelPin";

export type ConfigState = {
  configError: ConfigValidationError[] | undefined;
  config: BrowserSerializedContinueConfig;
  loading: boolean;
};

export const EMPTY_CONFIG: BrowserSerializedContinueConfig = {
  slashCommands: [],
  contextProviders: [],
  tools: [],
  mcpServerStatuses: [],
  modelsByRole: {
    chat: [],
    apply: [],
    edit: [],
    summarize: [],
    autocomplete: [],
    rerank: [],
    embed: [],
    subagent: [],
    reviewer: [],
  },
  selectedModelByRole: {
    chat: null,
    apply: null,
    edit: null,
    summarize: null,
    autocomplete: null,
    rerank: null,
    embed: null,
    subagent: null,
    reviewer: null,
  },
  rules: [],
};

export const INITIAL_CONFIG_SLICE: ConfigState = {
  configError: undefined,
  config: EMPTY_CONFIG,
  loading: false,
};

export const configSlice = createSlice({
  name: "config",
  initialState: INITIAL_CONFIG_SLICE,
  reducers: {
    setConfigResult: (
      state,
      {
        payload: result,
      }: PayloadAction<ConfigResult<BrowserSerializedContinueConfig>>,
    ) => {
      const { config, errors } = result;
      if (!errors || errors.length === 0) {
        state.configError = undefined;
      } else {
        state.configError = errors;
      }

      // If an error is found in config on save,
      // We must invalidate the GUI config too,
      // Since core won't be able to load config
      // Don't invalidate the loaded config
      if (!config) {
        state.config = EMPTY_CONFIG;
      } else {
        state.config = config;
      }
      state.loading = false;
    },
    updateConfig: (
      state,
      { payload: config }: PayloadAction<BrowserSerializedContinueConfig>,
    ) => {
      state.config = config;
    },
    setConfigLoading: (state, { payload: loading }: PayloadAction<boolean>) => {
      state.loading = loading;
    },
    /**
     * Core says how the MCP servers are now (`mcp/states`): their state,
     * messages and counts. Sent between config loads, because a server that
     * drops inside its grace reloads nothing; the lists stay as loaded.
     */
    setMcpShownStates: (
      state,
      { payload: shown }: PayloadAction<McpShownState[]>,
    ) => {
      for (const next of shown) {
        const server = state.config.mcpServerStatuses.find(
          (s) => s.id === next.id,
        );
        if (!server) continue;
        server.status = next.status;
        server.errors = next.errors;
        server.infos = next.infos;
        server.health = next.health;
        server.statusSince = next.statusSince;
      }
    },
  },
  selectors: {
    selectSelectedChatModelContextLength: (state): number => {
      return (
        state.config.selectedModelByRole.chat?.contextLength ||
        DEFAULT_CONTEXT_LENGTH
      );
    },
    selectUIConfig: (state) => {
      return state.config?.ui ?? null;
    },
  },
});

export const {
  updateConfig,
  setConfigResult,
  setConfigLoading,
  setMcpShownStates,
} = configSlice.actions;

export const { selectSelectedChatModelContextLength, selectUIConfig } =
  configSlice.selectors;

/**
 * The chat model of the session `state.session` holds: that session's pinned
 * model when it has one that is still configured, else the window's
 * selection. Under `withSession` the session slot holds the scoped runtime,
 * so a thunk gets its own session's model, not the one on screen.
 */
export const selectSelectedChatModel = (state: {
  config: ConfigState;
  session: { modelTitle?: string };
}) => chatModelFor(state.config.config, state.session.modelTitle);

export default configSlice.reducer;
