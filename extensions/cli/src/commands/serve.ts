// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import chalk from "chalk";
import type { ChatHistoryItem } from "core/index.js";
import express, { Request, Response } from "express";
import http from "http";
import https from "https";
import { ToolPermissionServiceState } from "src/services/ToolPermissionService.js";
import { prependPrompt } from "src/util/promptProcessor.js";

import { runEnvironmentInstallSafe } from "../environment/environmentHandler.js";
import { processCommandFlags } from "../flags/flagProcessor.js";
import { setAgentId } from "../index.js";
import { toolPermissionManager } from "../permissions/permissionManager.js";
import {
  getService,
  initializeServices,
  SERVICE_NAMES,
  services,
} from "../services/index.js";
import {
  AgentFileServiceState,
  ConfigServiceState,
  ModelServiceState,
} from "../services/types.js";
import {
  createSession,
  getCompleteStateSnapshot,
  loadOrCreateSessionById,
} from "../session.js";
import { messageQueue } from "../stream/messageQueue.js";
import { constructSystemMessage } from "../systemMessage.js";
import { reportFailureTool } from "../tools/reportFailure.js";
import { gracefulExit, updateAgentMetadata } from "../util/exit.js";
import { formatError } from "../util/formatError.js";
import { getGitDiffSnapshot } from "../util/git.js";
import { logger } from "../util/logger.js";
import { readStdinSync } from "../util/stdin.js";

import { ExtendedCommandOptions } from "./BaseCommandOptions.js";
import {
  API_KEY_ENV_VAR,
  applyServeHttpGuard,
  createJsonBodyErrorHandler,
  formatListenUrl,
  resolveServeNetwork,
  ServeConfigurationError,
  type ResolvedServeNetwork,
} from "./serve.auth.js";
import {
  checkAgentComplete,
  removePartialAssistantMessage,
  streamChatResponseWithInterruption,
  type ServerState,
} from "./serve.helpers.js";
import {
  loadServeTlsMaterial,
  MIN_TLS_VERSION,
  resolveServeTlsPaths,
  startCertificateReloadWatcher,
  type CertificateReloadHandle,
  type ServeTlsMaterial,
} from "./serve.tls.js";

interface ServeOptions extends ExtendedCommandOptions {
  timeout?: string;
  port?: string;
  /** Host/interface to bind the HTTP server to (default: loopback) */
  host?: string;
  /** TLS certificate chain PEM file (enables HTTPS) */
  tlsCert?: string;
  /** TLS private key PEM file (required together with --tls-cert) */
  tlsKey?: string;
  /** Explicit opt-in to serve plain HTTP on a non-loopback bind */
  allowInsecureHttp?: boolean;
  /** Storage identifier for remote sync */
  id?: string;
}

/**
 * Decide whether to enqueue the initial prompt on server startup.
 * We only want to send it when starting a brand-new session; if any non-system
 * messages already exist (e.g., after resume), skip to avoid replaying.
 */
export function shouldQueueInitialPrompt(
  history: ChatHistoryItem[],
  prompt?: string | null,
): boolean {
  if (!prompt) {
    return false;
  }

  // If there are any non-system messages, we already have conversation context
  const hasConversation = history.some(
    (item) => item.message.role !== "system",
  );
  return !hasConversation;
}

export async function serve(prompt?: string, options: ServeOptions = {}) {
  // Set agent ID for error reporting if provided
  setAgentId(options.id);

  // Check if prompt should come from stdin instead of parameter
  let actualPrompt = prompt;
  if (!prompt) {
    // Try to read from stdin (for piped input like: cat file | cn serve)
    const stdinInput = readStdinSync();
    if (stdinInput) {
      actualPrompt = stdinInput;
    }
  }

  const timeoutSeconds = parseInt(options.timeout || "300", 10);
  const timeoutMs = timeoutSeconds * 1000;

  // Resolve the listen configuration before any heavy initialization, so that an
  // unsafe combination (non-loopback bind without an API key, or a broken TLS
  // pair) fails fast and never falls back to plain HTTP.
  let network: ResolvedServeNetwork;
  let resolvedTls: ServeTlsMaterial | null;
  try {
    const tlsPaths = resolveServeTlsPaths({
      tlsCert: options.tlsCert,
      tlsKey: options.tlsKey,
    });
    resolvedTls = tlsPaths ? loadServeTlsMaterial(tlsPaths) : null;
    network = resolveServeNetwork({
      host: options.host,
      port: options.port,
      tlsConfigured: resolvedTls !== null,
      allowInsecureHttp: Boolean(options.allowInsecureHttp),
    });
  } catch (error) {
    const message =
      error instanceof ServeConfigurationError
        ? error.message
        : formatError(error);
    console.error(chalk.red(message));
    logger.error("Refusing to start the server", message);
    await gracefulExit(1);
    return;
  }

  // The const alias is what closures see, so TLS stays narrowed to non-null where
  // it is used later.
  const tlsMaterial = resolvedTls;

  // Environment install script will be deferred until after server startup to avoid blocking

  // Initialize services with tool permission overrides
  const { permissionOverrides } = processCommandFlags(options);

  await initializeServices({
    options,
    toolPermissionOverrides: permissionOverrides,
    headless: true, // Skip onboarding in serve mode
  });

  // Get initialized services from the service container
  const [configState, modelState, permissionsState, agentFileState] =
    await Promise.all([
      getService<ConfigServiceState>(SERVICE_NAMES.CONFIG),
      getService<ModelServiceState>(SERVICE_NAMES.MODEL),
      getService<ToolPermissionServiceState>(SERVICE_NAMES.TOOL_PERMISSIONS),
      getService<AgentFileServiceState>(SERVICE_NAMES.AGENT_FILE),
    ]);

  if (!configState.config || !modelState.llmApi || !modelState.model) {
    throw new Error("Failed to initialize required services");
  }

  const { config, llmApi, model } = {
    config: configState.config,
    llmApi: modelState.llmApi,
    model: modelState.model,
  };

  // Log configuration information
  const assistantName = config.name;
  const modelProvider = model.provider;
  const modelName = model.model;

  console.log(chalk.blue(`\nConfiguration:`));
  console.log(chalk.dim(`  Assistant: ${assistantName}`));
  console.log(chalk.dim(`  Model: ${modelProvider}/${modelName}`));
  if (options.config) {
    console.log(chalk.dim(`  Config file: ${options.config}`));
  }

  // Initialize session with system message
  const systemMessage = await constructSystemMessage(
    permissionsState.currentMode,
    options.rule,
    undefined,
    true,
  );

  const initialHistory: ChatHistoryItem[] = [];
  if (systemMessage) {
    initialHistory.push({
      message: { role: "system" as const, content: systemMessage },
      contextItems: [],
    });
  }

  const trimmedId = options.id?.trim();
  const session =
    trimmedId && trimmedId.length > 0
      ? loadOrCreateSessionById(trimmedId, initialHistory)
      : createSession(initialHistory);

  // Align ChatHistoryService with server session and enable remote mode
  try {
    await services.chatHistory.initialize(session, false);
  } catch {
    // Fallback: continue even if service init fails; stream will still work with arrays
  }

  // Initialize server state
  const state: ServerState = {
    session,
    config,
    model,
    isProcessing: false,
    lastActivity: Date.now(),
    currentAbortController: null,
    serverRunning: true,
    pendingPermission: null,
  };

  const syncSessionHistory = () => {
    try {
      state.session.history = services.chatHistory.getHistory();
    } catch (e) {
      logger.debug(
        `Failed to sync session history from ChatHistoryService: ${formatError(e)}`,
      );
    }
  };

  const storageSyncService = services.storageSync;
  let storageSyncActive = await storageSyncService.startFromOptions({
    storageOption: options.id,
    accessToken: null,
    syncSessionHistory,
    getCompleteStateSnapshot: () =>
      getCompleteStateSnapshot(
        state.session,
        state.isProcessing,
        messageQueue.getQueueLength(),
        state.pendingPermission,
      ),
    isActive: () => state.serverRunning,
  });

  const stopStorageSync = () => {
    if (storageSyncActive) {
      storageSyncService.stop();
      storageSyncActive = false;
    }
  };

  // Certificate renewal must not require a restart, so the files are watched and
  // the secure context is swapped in place. Started after the server is created.
  let certificateWatcher: CertificateReloadHandle | null = null;
  const stopCertificateWatcher = () => {
    if (certificateWatcher) {
      certificateWatcher.close();
      certificateWatcher = null;
    }
  };

  const app = express();

  // Unauthenticated GET /health, the bearer-token gate for every route registered
  // below, and the JSON body size limit.
  applyServeHttpGuard(app, {
    apiKey: network.apiKey,
    onAuthFailure: ({ method, path, failures }) =>
      logger.debug(
        `Rejected unauthenticated request: ${method} ${path} (authFailures=${failures})`,
      ),
  });

  // GET /state - Return the current state
  app.get("/state", (_req: Request, res: Response) => {
    state.lastActivity = Date.now();
    syncSessionHistory();
    const stateSnapshot = getCompleteStateSnapshot(
      state.session,
      state.isProcessing,
      messageQueue.getQueueLength(),
      state.pendingPermission,
    );
    res.json(stateSnapshot);
  });

  // POST /message - Queue a message and potentially interrupt
  app.post("/message", async (req: Request, res: Response) => {
    state.lastActivity = Date.now();

    const { message } = req.body;
    if (!message) {
      return res.status(400).json({ error: "Message field is required" });
    }

    // Queue the message
    await messageQueue.enqueueMessage(message);

    res.json({
      queued: true,
      position: messageQueue.getQueueLength(),
    });

    // Process messages if not already processing
    if (!state.isProcessing) {
      void processMessages(state, llmApi);
    }
  });

  // POST /permission - Approve or reject pending tool permission
  app.post("/permission", async (req: Request, res: Response) => {
    state.lastActivity = Date.now();

    const { requestId, approved } = req.body;

    if (!state.pendingPermission) {
      return res.status(400).json({ error: "No pending permission request" });
    }

    if (state.pendingPermission.requestId !== requestId) {
      return res.status(400).json({ error: "Invalid request ID" });
    }

    // Remove the permission request message if it exists
    // Permission requests are handled separately in unified format

    // Send the permission response to the toolPermissionManager
    if (approved) {
      toolPermissionManager.approveRequest(requestId);
    } else {
      toolPermissionManager.rejectRequest(requestId);
    }

    // Clear pending permission state
    state.pendingPermission = null;

    res.json({
      success: true,
      approved,
    });
  });

  // POST /pause - Pause the current agent run (like pressing escape in TUI)
  app.post("/pause", async (_req: Request, res: Response) => {
    state.lastActivity = Date.now();

    // Check if there's anything to pause
    if (!state.isProcessing) {
      return res.json({
        success: false,
        message: "No active processing to pause",
      });
    }

    // Abort the current processing
    if (state.currentAbortController) {
      state.currentAbortController.abort();
    }

    // Set isProcessing to false
    state.isProcessing = false;

    res.json({
      success: true,
      message: "Agent run paused",
    });
  });

  // GET /diff - Return git diff against main branch
  app.get("/diff", async (_req: Request, res: Response) => {
    state.lastActivity = Date.now();

    try {
      const diffResult = await getGitDiffSnapshot();

      if (!diffResult.repoFound) {
        res.status(404).json({
          error: "Not in a git repository or main branch doesn't exist",
          diff: "",
        });
        return;
      }

      res.json({
        diff: diffResult.diff,
      });
    } catch (error) {
      logger.error(`Git diff error: ${formatError(error)}`);
      res.status(500).json({
        error: `Failed to get git diff: ${formatError(error)}`,
        diff: "",
      });
    }
  });

  // Track intervals for cleanup
  let inactivityChecker: NodeJS.Timeout | null = null;

  // POST /exit - Gracefully shut down the server
  app.post("/exit", async (_req: Request, res: Response) => {
    console.log(
      chalk.yellow("\nReceived exit request, shutting down server..."),
    );

    // Respond immediately before shutting down
    res.json({
      message: "Server shutting down",
      success: true,
    });

    // Set server running flag to false to stop processing
    state.serverRunning = false;
    stopStorageSync();
    stopCertificateWatcher();

    // Abort any current processing
    if (state.currentAbortController) {
      state.currentAbortController.abort();
    }

    // Clean up intervals
    if (inactivityChecker) {
      clearInterval(inactivityChecker);
      inactivityChecker = null;
    }

    const handleExitResponse = () => {
      server.close(() => {
        void (async () => {
          // Update metadata one final time before exiting (with completion flag)
          try {
            const history = services.chatHistory?.getHistory();
            await updateAgentMetadata({ history, isComplete: true });
          } catch (err) {
            logger.debug(
              "Failed to update metadata (non-critical)",
              err as any,
            );
          }

          gracefulExit(0).catch((err) => {
            logger.error(`Graceful exit failed: ${formatError(err)}`);
            process.exit(1);
          });
        })();
      });
    };
    setTimeout(() => {
      handleExitResponse();
    }, 100);
  });

  // Surface body-parser failures as JSON instead of an HTML error page.
  app.use(createJsonBodyErrorHandler());

  // TLS is terminated here when a certificate/key pair was configured; otherwise
  // the server stays plain HTTP exactly as before. No second plain HTTP listener
  // is started for redirects.
  const httpsServer = tlsMaterial
    ? https.createServer(tlsMaterial.serverOptions, app)
    : null;
  const server: http.Server = httpsServer ?? http.createServer(app);

  server.listen(network.port, network.host, () => {
    void (async () => {
      console.log(
        chalk.green(
          `Server started on ${formatListenUrl(network.scheme, network.host, network.port)}`,
        ),
      );
      console.log(chalk.dim("Endpoints:"));
      console.log(
        chalk.dim("  GET  /health     - Health check (no authentication)"),
      );
      console.log(chalk.dim("  GET  /state      - Get current agent state"));
      console.log(
        chalk.dim(
          "  POST /message    - Send a message (body: { message: string })",
        ),
      );
      console.log(
        chalk.dim(
          "  POST /permission - Approve/reject tool (body: { requestId, approved })",
        ),
      );
      console.log(
        chalk.dim("  POST /pause      - Pause the current agent run"),
      );
      console.log(
        chalk.dim("  GET  /diff       - Get git diff against main branch"),
      );
      console.log(
        chalk.dim("  POST /exit       - Gracefully shut down the server"),
      );
      if (network.apiKey) {
        console.log(
          chalk.dim(
            `\nAuthentication: required (header: Authorization: Bearer <${API_KEY_ENV_VAR}>)`,
          ),
        );
      } else {
        console.log(chalk.yellow("\nAuthentication: not required"));
      }
      if (tlsMaterial) {
        console.log(
          chalk.dim(
            `\nTransport: TLS (minimum ${MIN_TLS_VERSION}), no HTTP redirect listener`,
          ),
        );
        console.log(chalk.dim(`  Certificate: ${tlsMaterial.certPath}`));
        console.log(chalk.dim(`  Private key: ${tlsMaterial.keyPath}`));
        console.log(
          chalk.dim(`  Served leaf: ${tlsMaterial.certificateSummary.subject}`),
        );
        console.log(
          chalk.dim(
            `  Valid to:    ${tlsMaterial.certificateSummary.expiresAt}`,
          ),
        );
        console.log(
          chalk.dim(
            "  Reload:      edited certificate/key files are picked up without a restart",
          ),
        );
        console.log(
          chalk.dim(
            "  Trust:       clients must trust the issuing CA; a self-signed certificate is not trusted by default",
          ),
        );
        if (tlsMaterial.certificateSummary.isExpired) {
          console.log(
            chalk.yellow(
              `Warning: the served certificate is already expired (${tlsMaterial.certificateSummary.expiresAt}); clients will reject the handshake.`,
            ),
          );
        }
      }
      for (const warning of network.warnings) {
        console.log(chalk.yellow(`Warning: ${warning}`));
      }
      console.log(
        chalk.dim(
          `\nServer will shut down after ${timeoutSeconds} seconds of inactivity`,
        ),
      );

      // Run environment install script after server startup
      void runEnvironmentInstallSafe();

      // If initial prompt provided, queue it for processing
      const initialPrompt = prependPrompt(
        agentFileState?.agentFile?.prompt,
        actualPrompt,
      );

      if (initialPrompt) {
        const existingHistory =
          (() => {
            try {
              return services.chatHistory.getHistory();
            } catch {
              return state.session.history;
            }
          })() ?? [];

        if (shouldQueueInitialPrompt(existingHistory, initialPrompt)) {
          logger.info(chalk.dim("\nProcessing initial prompt..."));
          await messageQueue.enqueueMessage(initialPrompt);
          void processMessages(state, llmApi);
        } else {
          logger.info(
            chalk.dim(
              "Skipping initial prompt because existing conversation history was found.",
            ),
          );
        }
      }
    })();
  });

  // Watch the certificate files so a renewal needs no restart. Only the file names
  // are watched, and a failed reload keeps the previous context serving.
  if (tlsMaterial && httpsServer) {
    certificateWatcher = startCertificateReloadWatcher({
      paths: { certPath: tlsMaterial.certPath, keyPath: tlsMaterial.keyPath },
      applyOptions: (tlsOptions) => {
        httpsServer.setSecureContext(tlsOptions);
      },
      onReloaded: (summary) => {
        // Visible in the terminal as well as the log file: the banner promised a
        // restart is unnecessary, so the operator should see it happen.
        console.log(
          chalk.cyan(
            `TLS certificate reloaded: ${summary.subject} (expires ${summary.expiresAt})`,
          ),
        );
        logger.info(
          `TLS certificate reloaded: ${summary.subject} (expires ${summary.expiresAt})`,
        );
      },
      onReloadError: (message) => {
        console.log(
          chalk.yellow(
            `Warning: TLS certificate reload failed, continuing with the certificate already loaded. ${message}`,
          ),
        );
        logger.warn(
          `TLS certificate reload failed, continuing with the certificate already loaded. ${message}`,
        );
      },
    });
  }

  async function processMessages(state: ServerState, llmApi: any) {
    let processedMessage = false;
    while (state.serverRunning) {
      const queuedMessage = messageQueue.getNextMessage();
      if (!queuedMessage) {
        break;
      }

      const userMessage = queuedMessage.message;
      state.isProcessing = true;
      state.lastActivity = Date.now();
      processedMessage = true;

      // Add user message via ChatHistoryService (single source of truth)
      try {
        services.chatHistory.addUserMessage(userMessage);
      } catch {
        // Fallback to local array if service unavailable
        state.session.history.push({
          message: { role: "user", content: userMessage },
          contextItems: [],
        });
      }

      try {
        // Create new abort controller for this response
        state.currentAbortController = new AbortController();

        // Stream the response with interruption support
        await streamChatResponseWithInterruption(
          state,
          llmApi,
          state.currentAbortController,
          () => false,
        );

        // No direct persistence here; ChatHistoryService handles persistence when appropriate

        state.lastActivity = Date.now();

        // Update metadata after successful agent turn
        try {
          const history = services.chatHistory?.getHistory();
          await updateAgentMetadata({
            history,
            isComplete: checkAgentComplete(history),
          });
        } catch (metadataErr) {
          logger.debug(
            "Failed to update metadata after turn (non-critical)",
            metadataErr as any,
          );
        }
      } catch (e: any) {
        if (e.name === "AbortError") {
          logger.debug("Response interrupted");
          removePartialAssistantMessage(state.session.history);
        } else {
          logger.error(`Error: ${formatError(e)}`);

          // Add error message via ChatHistoryService
          const errorMessage = `Error: ${formatError(e)}`;
          try {
            services.chatHistory.addAssistantMessage(errorMessage);
          } catch {
            state.session.history.push({
              message: { role: "assistant", content: errorMessage },
              contextItems: [],
            });
          }

          // Report failure to control plane (retries exhausted or non-retryable error)
          try {
            await reportFailureTool.run({
              errorMessage: formatError(e),
            });
          } catch (reportError) {
            logger.error(
              `Failed to report agent failure: ${formatError(reportError)}`,
            );
            // Don't block on reporting failure
          }
        }
      } finally {
        state.currentAbortController = null;
        state.isProcessing = false;
      }
    }

    if (
      processedMessage &&
      state.serverRunning &&
      messageQueue.getQueueLength() === 0
    ) {
      await storageSyncService.markAgentStatusUnread();
    }
  }

  // Check for inactivity and shutdown
  inactivityChecker = setInterval(() => {
    if (!state.isProcessing && Date.now() - state.lastActivity > timeoutMs) {
      console.log(
        chalk.yellow(
          `\nShutting down due to ${timeoutSeconds} seconds of inactivity`,
        ),
      );
      state.serverRunning = false;
      stopStorageSync();
      stopCertificateWatcher();
      server.close(() => {
        void (async () => {
          // Update metadata one final time before exiting (with completion flag)
          try {
            const history = services.chatHistory?.getHistory();
            await updateAgentMetadata({ history, isComplete: true });
          } catch (err) {
            logger.debug(
              "Failed to update metadata (non-critical)",
              err as any,
            );
          }

          gracefulExit(0).catch((err) => {
            logger.error(`Graceful exit failed: ${formatError(err)}`);
            process.exit(1);
          });
        })();
      });
      if (inactivityChecker) {
        clearInterval(inactivityChecker);
        inactivityChecker = null;
      }
    }
  }, 1000);

  // Handle graceful shutdown
  process.on("SIGINT", () => {
    console.log(chalk.yellow("\nShutting down server..."));
    state.serverRunning = false;
    stopStorageSync();
    stopCertificateWatcher();
    if (inactivityChecker) {
      clearInterval(inactivityChecker);
      inactivityChecker = null;
    }
    server.close(() => {
      void (async () => {
        // Update metadata one final time before exiting (with completion flag)
        try {
          const history = services.chatHistory?.getHistory();
          await updateAgentMetadata({ history, isComplete: true });
        } catch (err) {
          logger.debug("Failed to update metadata (non-critical)", err as any);
        }

        gracefulExit(0).catch((err) => {
          logger.error(`Graceful exit failed: ${formatError(err)}`);
          process.exit(1);
        });
      })();
    });
  });
}
